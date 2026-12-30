import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const currentDir = path.dirname(fileURLToPath(import.meta.url));

let resolvedBinCache: string | null | undefined;

function findNativeBinary(): string | null {
  if (resolvedBinCache !== undefined) return resolvedBinCache;
  const exe = process.platform === "win32" ? "zenshi-native.exe" : "zenshi-native";
  const envBin = process.env["ZENSHI_NATIVE_BIN"]?.trim();
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;

  const candidates = [
    ...(envBin ? [path.resolve(envBin)] : []),
    path.resolve(currentDir, `../../../crates/zenshi-native/target/release/${exe}`),
    path.resolve(currentDir, `../../../../crates/zenshi-native/target/release/${exe}`),
    path.resolve(process.cwd(), `crates/zenshi-native/target/release/${exe}`),
    ...(resourcesPath
      ? [
          path.resolve(resourcesPath, "native", exe),
          path.resolve(resourcesPath, exe),
          path.resolve(resourcesPath, "app.asar.unpacked", "native", exe),
        ]
      : []),
  ];

  for (const c of candidates) {
    try {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) {
        resolvedBinCache = c;
        return c;
      }
    } catch {
      // Try next
    }
  }
  resolvedBinCache = null;
  return null;
}

interface PendingCall {
  readonly resolve: (val: unknown) => void;
  readonly reject: (err: Error) => void;
  readonly timer: NodeJS.Timeout;
  readonly cleanup?: () => void;
}

let workerProc: ChildProcessWithoutNullStreams | null = null;
let nextRpcId = 1;
let stdoutBuf = "";
let cooldownUntil = 0;
const pendingMap = new Map<number, PendingCall>();

function ensureWorker(binPath: string): ChildProcessWithoutNullStreams {
  if (workerProc && !workerProc.killed && workerProc.exitCode === null) {
    return workerProc;
  }
  if (Date.now() < cooldownUntil) {
    throw new Error("zenshi-native search worker in cooldown");
  }

  const proc = spawn(binPath, ["rpc"], {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  proc.unref();
  proc.stdout.setEncoding("utf8");

  proc.stdout.on("data", (chunk: string) => {
    stdoutBuf += chunk;
    let nl = stdoutBuf.indexOf("\n");
    while (nl !== -1) {
      const line = stdoutBuf.slice(0, nl).trim();
      stdoutBuf = stdoutBuf.slice(nl + 1);
      nl = stdoutBuf.indexOf("\n");
      if (!line) continue;
      try {
        const msg = JSON.parse(line) as {
          id?: number;
          result?: unknown;
          error?: { message?: string };
        };
        if (typeof msg.id === "number") {
          const slot = pendingMap.get(msg.id);
          if (slot) {
            pendingMap.delete(msg.id);
            clearTimeout(slot.timer);
            slot.cleanup?.();
            if (msg.error) slot.reject(new Error(msg.error.message ?? "native rpc error"));
            else slot.resolve(msg.result);
          }
        }
      } catch {
        // Ignore malformed frame
      }
    }
  });

  const rejectAll = (reason: string): void => {
    for (const [id, slot] of pendingMap.entries()) {
      pendingMap.delete(id);
      clearTimeout(slot.timer);
      slot.cleanup?.();
      slot.reject(new Error(reason));
    }
  };

  proc.on("error", (err) => {
    workerProc = null;
    cooldownUntil = Date.now() + 2_000;
    rejectAll(err.message);
  });

  proc.on("close", () => {
    if (workerProc === proc) workerProc = null;
    stdoutBuf = "";
    rejectAll("zenshi-native search worker closed");
  });

  workerProc = proc;
  return proc;
}

export async function callNativeSearchRpc<T>(
  method: "glob" | "grep",
  params: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<T | null> {
  const bin = findNativeBinary();
  if (!bin) return null;
  if (signal?.aborted) throw new Error(`${method} search aborted.`);

  let proc: ChildProcessWithoutNullStreams;
  try {
    proc = ensureWorker(bin);
  } catch {
    return null;
  }

  const id = nextRpcId++;
  return await new Promise<T | null>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingMap.delete(id);
      cleanup?.();
      resolve(null);
    }, 10_000);
    timer.unref();

    let cleanup: (() => void) | undefined;
    if (signal) {
      const onAbort = (): void => {
        pendingMap.delete(id);
        clearTimeout(timer);
        reject(new Error(`${method} search aborted.`));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      cleanup = () => signal.removeEventListener("abort", onAbort);
    }

    pendingMap.set(id, {
      resolve: (v) => resolve(v as T),
      reject,
      timer,
      ...(cleanup ? { cleanup } : {}),
    });

    try {
      proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`, "utf8");
    } catch {
      pendingMap.delete(id);
      clearTimeout(timer);
      cleanup?.();
      resolve(null);
    }
  });
}
