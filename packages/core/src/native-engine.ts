import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const currentDir = path.dirname(fileURLToPath(import.meta.url));

export interface NativeEngineHealth {
  readonly available: boolean;
  readonly binaryPath: string | null;
  readonly version?: string;
  readonly platform?: string;
  readonly arch?: string;
  readonly capabilities?: readonly string[];
}

export interface NativeGlobParams {
  readonly cwd: string;
  readonly pattern: string;
  readonly path?: string;
  readonly maxResults?: number;
  readonly dot?: boolean;
  readonly includeIgnored?: boolean;
}

export interface NativeGlobResponse {
  readonly matches: readonly {
    readonly relativePath: string;
    readonly absolutePath: string;
    readonly bytes: number;
  }[];
  readonly truncated: boolean;
  readonly scannedDirs: number;
}

export interface NativeGrepParams {
  readonly cwd: string;
  readonly pattern: string;
  readonly path?: string;
  readonly include?: string;
  readonly fixedStrings?: boolean;
  readonly caseInsensitive?: boolean;
  readonly contextLines?: number;
  readonly maxMatches?: number;
  readonly maxMatchesPerFile?: number;
  readonly maxFileBytes?: number;
  readonly includeIgnored?: boolean;
}

export interface NativeGrepResponse {
  readonly matches: readonly {
    readonly file: string;
    readonly absolutePath: string;
    readonly line: number;
    readonly column: number;
    readonly text: string;
    readonly before?: readonly string[];
    readonly after?: readonly string[];
  }[];
  readonly truncated: boolean;
  readonly filesSearched: number;
  readonly filesSkippedBinary: number;
}

export interface NativeSymbolsParams {
  readonly cwd: string;
  readonly path?: string;
  readonly query?: string;
  readonly maxSymbols?: number;
}

export interface NativeSymbolsResponse {
  readonly symbols: readonly {
    readonly file: string;
    readonly line: number;
    readonly kind: string;
    readonly name: string;
    readonly signature: string;
  }[];
  readonly filesScanned: number;
  readonly truncated: boolean;
}

export interface NativeSandboxExecParams {
  readonly mode: "read-only" | "workspace-write";
  readonly workspaceDir: string;
  readonly cwd?: string;
  readonly command: string;
  readonly args?: readonly string[];
  readonly envOverrides?: Readonly<Record<string, string | null>>;
  readonly timeoutMs?: number;
  readonly maxProcesses?: number;
}

export interface NativeSandboxExecResponse {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly durationMs: number;
  readonly enforcement: string;
}

let cachedBinaryPath: string | null | undefined;

export function resolveNativeEngineBinaryPath(): string | null {
  if (cachedBinaryPath !== undefined) {
    return cachedBinaryPath;
  }
  const exeName = process.platform === "win32" ? "zenshi-native.exe" : "zenshi-native";
  const envOverride = process.env["ZENSHI_NATIVE_BIN"]?.trim();
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;

  const candidates = [
    ...(envOverride ? [path.resolve(envOverride)] : []),
    path.resolve(currentDir, `../../../crates/zenshi-native/target/release/${exeName}`),
    path.resolve(currentDir, `../../../../crates/zenshi-native/target/release/${exeName}`),
    path.resolve(process.cwd(), `crates/zenshi-native/target/release/${exeName}`),
    ...(resourcesPath
      ? [
          path.resolve(resourcesPath, "native", exeName),
          path.resolve(resourcesPath, exeName),
          path.resolve(resourcesPath, "app.asar.unpacked", "native", exeName),
        ]
      : []),
  ];

  for (const cand of candidates) {
    try {
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
        cachedBinaryPath = cand;
        return cand;
      }
    } catch {
      // Try next candidate
    }
  }
  cachedBinaryPath = null;
  return null;
}

interface PendingRpc {
  readonly resolve: (val: unknown) => void;
  readonly reject: (err: Error) => void;
  readonly timer: NodeJS.Timeout;
  readonly cleanupAbort?: () => void;
}

class NativeEngineClient {
  private child: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private stdoutBuffer = "";
  private readonly pending = new Map<number, PendingRpc>();
  private disabledUntil = 0;

  constructor(private readonly binPath: string) {}

  private ensureProcess(): ChildProcessWithoutNullStreams {
    if (this.child && !this.child.killed && this.child.exitCode === null) {
      return this.child;
    }
    if (Date.now() < this.disabledUntil) {
      throw new Error("zenshi-native worker temporarily cooling down after unexpected exit.");
    }

    const proc = spawn(this.binPath, ["rpc"], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    proc.unref();
    proc.stdout.setEncoding("utf8");
    proc.stderr.setEncoding("utf8");

    proc.stdout.on("data", (chunk: string) => {
      this.stdoutBuffer += chunk;
      let nl = this.stdoutBuffer.indexOf("\n");
      while (nl !== -1) {
        const line = this.stdoutBuffer.slice(0, nl).trim();
        this.stdoutBuffer = this.stdoutBuffer.slice(nl + 1);
        nl = this.stdoutBuffer.indexOf("\n");
        if (!line) continue;
        try {
          const frame = JSON.parse(line) as {
            id?: number;
            result?: unknown;
            error?: { code?: number; message?: string };
          };
          if (typeof frame.id === "number") {
            const slot = this.pending.get(frame.id);
            if (slot) {
              this.pending.delete(frame.id);
              clearTimeout(slot.timer);
              slot.cleanupAbort?.();
              if (frame.error) {
                slot.reject(new Error(frame.error.message ?? "zenshi-native RPC error"));
              } else {
                slot.resolve(frame.result);
              }
            }
          }
        } catch {
          // Ignore malformed line
        }
      }
    });

    const failAll = (reason: string): void => {
      for (const [id, slot] of this.pending.entries()) {
        this.pending.delete(id);
        clearTimeout(slot.timer);
        slot.cleanupAbort?.();
        slot.reject(new Error(reason));
      }
    };

    proc.on("error", (err) => {
      this.child = null;
      this.disabledUntil = Date.now() + 2_000;
      failAll(`zenshi-native spawn error: ${err.message}`);
    });

    proc.on("close", (code) => {
      if (this.child === proc) {
        this.child = null;
      }
      this.stdoutBuffer = "";
      if (this.pending.size > 0) {
        failAll(`zenshi-native exited unexpectedly (code ${String(code)})`);
      }
    });

    this.child = proc;
    return proc;
  }

  request<T>(
    method: string,
    params: unknown,
    timeoutMs = 30_000,
    signal?: AbortSignal,
  ): Promise<T> {
    if (signal?.aborted) {
      return Promise.reject(new Error(`zenshi-native ${method} aborted.`));
    }

    let proc: ChildProcessWithoutNullStreams;
    try {
      proc = this.ensureProcess();
    } catch (err) {
      return Promise.reject(err);
    }

    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        cleanupAbort?.();
        reject(new Error(`zenshi-native ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref();

      let cleanupAbort: (() => void) | undefined;
      if (signal) {
        const onAbort = (): void => {
          this.pending.delete(id);
          clearTimeout(timer);
          if (method === "sandbox.exec") {
            // Restart worker so its Job Object immediately terminates the running sandboxed tree!
            this.dispose();
          }
          reject(new Error(`zenshi-native ${method} aborted.`));
        };
        signal.addEventListener("abort", onAbort, { once: true });
        cleanupAbort = () => signal.removeEventListener("abort", onAbort);
      }

      this.pending.set(id, {
        resolve: (v) => resolve(v as T),
        reject,
        timer,
        ...(cleanupAbort ? { cleanupAbort } : {}),
      });

      try {
        proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`, "utf8");
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        cleanupAbort?.();
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  dispose(): void {
    const cur = this.child;
    this.child = null;
    this.stdoutBuffer = "";
    if (cur) {
      try {
        cur.stdin.destroy();
        cur.kill();
      } catch {
        // Ignore
      }
    }
  }
}

let sharedClient: NativeEngineClient | null = null;

function getSharedNativeClient(): NativeEngineClient | null {
  const bin = resolveNativeEngineBinaryPath();
  if (!bin) return null;
  if (!sharedClient) {
    sharedClient = new NativeEngineClient(bin);
  }
  return sharedClient;
}

export async function getNativeEngineStatus(): Promise<NativeEngineHealth> {
  const bin = resolveNativeEngineBinaryPath();
  if (!bin) {
    return { available: false, binaryPath: null };
  }
  const client = getSharedNativeClient();
  if (!client) {
    return { available: false, binaryPath: bin };
  }
  try {
    const res = await client.request<{
      ok: boolean;
      version?: string;
      platform?: string;
      arch?: string;
      capabilities?: readonly string[];
    }>("health", {}, 3_000);
    return {
      available: Boolean(res.ok),
      binaryPath: bin,
      ...(res.version ? { version: res.version } : {}),
      ...(res.platform ? { platform: res.platform } : {}),
      ...(res.arch ? { arch: res.arch } : {}),
      ...(res.capabilities ? { capabilities: res.capabilities } : {}),
    };
  } catch {
    return { available: false, binaryPath: bin };
  }
}

export async function nativeGlob(
  params: NativeGlobParams,
  signal?: AbortSignal,
): Promise<NativeGlobResponse | null> {
  const client = getSharedNativeClient();
  if (!client) return null;
  return await client.request<NativeGlobResponse>("glob", params, 15_000, signal);
}

export async function nativeGrep(
  params: NativeGrepParams,
  signal?: AbortSignal,
): Promise<NativeGrepResponse | null> {
  const client = getSharedNativeClient();
  if (!client) return null;
  return await client.request<NativeGrepResponse>("grep", params, 20_000, signal);
}

export async function nativeSymbols(
  params: NativeSymbolsParams,
  signal?: AbortSignal,
): Promise<NativeSymbolsResponse | null> {
  const client = getSharedNativeClient();
  if (!client) return null;
  return await client.request<NativeSymbolsResponse>("symbols", params, 20_000, signal);
}

export async function nativeSandboxExec(
  params: NativeSandboxExecParams,
  signal?: AbortSignal,
): Promise<NativeSandboxExecResponse | null> {
  const client = getSharedNativeClient();
  if (!client) return null;
  const rpcTimeout = (params.timeoutMs ?? 120_000) + 5_000;
  return await client.request<NativeSandboxExecResponse>(
    "sandbox.exec",
    params,
    rpcTimeout,
    signal,
  );
}

export function disposeNativeEngine(): void {
  sharedClient?.dispose();
  sharedClient = null;
}
