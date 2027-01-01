import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { pathToFileURL } from "node:url";
import type { SidecarStatusSnapshot } from "../shared/contracts.js";
import type { ComputerActionRequest, ComputerActionResult } from "../shared/computer-types.js";

/** Only a live, interactive desktop turn can direct managed input to this host. */
export function dispatchComputerRequest(
  sessions: Iterable<{
    readonly remoteSessionId?: string;
    readonly activeRunToken?: string;
    readonly summary: { readonly id: string };
  }>,
  params: Record<string, unknown>,
  controller: { executeAction(request: ComputerActionRequest): Promise<ComputerActionResult> },
): Promise<ComputerActionResult> {
  const request = params as unknown as ComputerActionRequest;
  const owner = request.sessionId && request.turnId && [...sessions].find(
    (session) => session.remoteSessionId === request.sessionId && session.activeRunToken === request.turnId,
  );
  if (!owner) {
    return Promise.resolve({ ok: false, action: request.action, error: "Computer Use turn is no longer active." });
  }
  return controller.executeAction({ ...request, sessionId: owner.summary.id });
}

export interface SidecarJsonRpcRequest {
  readonly jsonrpc: "2.0";
  readonly id: number | string;
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

export interface SidecarJsonRpcResponse {
  readonly jsonrpc: "2.0";
  readonly id: number | string | null;
  readonly result?: unknown;
  readonly error?: {
    readonly code: number;
    readonly message: string;
    readonly data?: unknown;
  };
}

export interface SidecarJsonRpcNotification {
  readonly jsonrpc: "2.0";
  readonly method: string;
  readonly params?: unknown;
}

export type ParsedSidecarFrame =
  | { readonly kind: "response"; readonly frame: SidecarJsonRpcResponse }
  | { readonly kind: "notification"; readonly frame: SidecarJsonRpcNotification }
  | { readonly kind: "server-request"; readonly frame: SidecarJsonRpcRequest }
  | { readonly kind: "invalid"; readonly raw: string; readonly reason: string };

export function encodeJsonRpcRequest(
  id: number | string,
  method: string,
  params?: Record<string, unknown>,
): string {
  const payload: SidecarJsonRpcRequest = {
    jsonrpc: "2.0",
    id,
    method,
    ...(params !== undefined ? { params } : {}),
  };
  return `${JSON.stringify(payload)}\n`;
}

export function encodeJsonRpcResponse(
  id: number | string | null,
  result?: unknown,
  error?: { readonly code: number; readonly message: string },
): string {
  const payload: SidecarJsonRpcResponse = {
    jsonrpc: "2.0",
    id,
    ...(error !== undefined ? { error } : { result }),
  };
  return `${JSON.stringify(payload)}\n`;
}

export function parseJsonRpcFrame(line: string): ParsedSidecarFrame {
  const trimmed = line.trim();
  if (trimmed.length === 0) {
    return { kind: "invalid", raw: line, reason: "empty" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    return {
      kind: "invalid",
      raw: trimmed,
      reason: err instanceof Error ? err.message : String(err),
    };
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { kind: "invalid", raw: trimmed, reason: "not-an-object" };
  }

  const obj = parsed as Record<string, unknown>;
  if (obj["jsonrpc"] !== "2.0") {
    return { kind: "invalid", raw: trimmed, reason: "missing-jsonrpc-2.0" };
  }

  const hasValidId =
    "id" in obj &&
    (typeof obj["id"] === "number" || typeof obj["id"] === "string" || obj["id"] === null);
  const hasMethod = typeof obj["method"] === "string" && obj["method"].length > 0;

  if (hasValidId && hasMethod && (typeof obj["id"] === "number" || typeof obj["id"] === "string")) {
    const rawParams = obj["params"];
    const params =
      typeof rawParams === "object" && rawParams !== null && !Array.isArray(rawParams)
        ? (rawParams as Record<string, unknown>)
        : undefined;
    return {
      kind: "server-request",
      frame: {
        jsonrpc: "2.0",
        id: obj["id"],
        method: obj["method"] as string,
        ...(params !== undefined ? { params } : {}),
      },
    };
  }

  if (hasValidId && !hasMethod) {
    const errRaw = obj["error"];
    const error =
      typeof errRaw === "object" && errRaw !== null && !Array.isArray(errRaw)
        ? {
            code:
              typeof (errRaw as Record<string, unknown>)["code"] === "number"
                ? ((errRaw as Record<string, unknown>)["code"] as number)
                : -32603,
            message:
              typeof (errRaw as Record<string, unknown>)["message"] === "string"
                ? ((errRaw as Record<string, unknown>)["message"] as string)
                : "Unknown sidecar RPC error",
            ...("data" in (errRaw as Record<string, unknown>)
              ? { data: (errRaw as Record<string, unknown>)["data"] }
              : {}),
          }
        : undefined;

    return {
      kind: "response",
      frame: {
        jsonrpc: "2.0",
        id: obj["id"] as number | string | null,
        ...("result" in obj ? { result: obj["result"] } : {}),
        ...(error !== undefined ? { error } : {}),
      },
    };
  }

  if (hasMethod) {
    return {
      kind: "notification",
      frame: {
        jsonrpc: "2.0",
        method: obj["method"] as string,
        ...("params" in obj ? { params: obj["params"] } : {}),
      },
    };
  }

  return { kind: "invalid", raw: trimmed, reason: "neither-response-nor-notification" };
}

/**
 * Incremental UTF-8 newline-delimited JSON-RPC frame buffer.
 */
export class JsonRpcLineBuffer {
  private readonly decoder = new StringDecoder("utf8");
  private buffer = "";

  push(chunk: Buffer | string): ParsedSidecarFrame[] {
    this.buffer += typeof chunk === "string" ? chunk : this.decoder.write(chunk);
    const frames: ParsedSidecarFrame[] = [];
    let nl = this.buffer.indexOf("\n");
    while (nl !== -1) {
      const line = this.buffer.slice(0, nl);
      this.buffer = this.buffer.slice(nl + 1);
      if (line.trim().length > 0) {
        frames.push(parseJsonRpcFrame(line));
      }
      nl = this.buffer.indexOf("\n");
    }
    return frames;
  }

  flush(): ParsedSidecarFrame[] {
    this.buffer += this.decoder.end();
    const trimmed = this.buffer.trim();
    this.buffer = "";
    if (trimmed.length === 0) return [];
    return [parseJsonRpcFrame(trimmed)];
  }
}

export type SidecarSpawnFn = (
  command: string,
  args: readonly string[],
  options: { readonly cwd: string; readonly env: NodeJS.ProcessEnv },
) => ChildProcess;

export type ServerRequestHandler = (
  method: string,
  params: Record<string, unknown>,
) => Promise<unknown>;

export interface SidecarSupervisorOptions {
  readonly cliBinPath?: string;
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly requestTimeoutMs?: number;
  readonly maxRestarts?: number;
  readonly baseBackoffMs?: number;
  /** Run the JSON-RPC 2.0 App-Server directly in-process over memory streams (zero extra OS process). */
  readonly preferEmbedded?: boolean;
  readonly spawnImpl?: SidecarSpawnFn;
  readonly onNotification?: (method: string, params: unknown) => void;
  readonly onServerRequest?: ServerRequestHandler;
  readonly onStatusChange?: (status: SidecarStatusSnapshot) => void;
}

interface PendingRpcCall {
  readonly resolve: (value: unknown) => void;
  readonly reject: (err: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

interface EmbeddedAppServerHandle {
  readonly input: PassThrough;
  readonly output: PassThrough;
  stop(): Promise<void>;
}

/**
 * Resolve the compiled `@zenshi/cli` binary path relative to the desktop package
 * or monorepo root.
 */
export function resolveDefaultCliBinPath(startDir: string): string | null {
  const candidates: string[] = [];
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resourcesPath) {
    candidates.push(path.resolve(resourcesPath, "sidecar/cli/dist/bin.js"));
    candidates.push(path.resolve(resourcesPath, "sidecar/bin.js"));
  }
  candidates.push(
    path.resolve(startDir, "../../../cli/dist/bin.js"),
    path.resolve(startDir, "../../cli/dist/bin.js"),
    path.resolve(startDir, "../cli/dist/bin.js"),
    path.resolve(process.cwd(), "packages/cli/dist/bin.js"),
  );
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function resolveEmbeddedCliIndexPath(cliBinPath: string | null): string | null {
  if (!cliBinPath) return null;
  const siblingIndex = path.resolve(path.dirname(cliBinPath), "index.js");
  if (fs.existsSync(siblingIndex)) return siblingIndex;
  return null;
}

export function killProcessTree(pid: number): void {
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === "win32") {
    try {
      spawnSync("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      return;
    } catch {
      // Fall through to process.kill
    }
  }
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // Process may already have exited.
  }
}

/**
 * Supervises the bidirectional JSON-RPC 2.0 App-Server in either:
 * 1. Zero-process embedded stream mode (`preferEmbedded: true`, ~0ms boot, ~0MB extra V8 heap), or
 * 2. Supervised child-process stdio mode (`zenshi --mode rpc`) with bounded restart backoff.
 */
const LONG_RUNNING_SIDECAR_METHODS: ReadonlySet<string> = new Set([
  "session.prompt",
  "session.compact",
  "session.followUp",
]);

export class SidecarSupervisor {
  private readonly cwd: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly requestTimeoutMs: number;
  private readonly maxRestarts: number;
  private readonly baseBackoffMs: number;
  private readonly preferEmbedded: boolean;
  private readonly hasCustomSpawn: boolean;
  private readonly spawnImpl: SidecarSpawnFn;
  private readonly onNotification?: (method: string, params: unknown) => void;
  private readonly onServerRequest?: ServerRequestHandler;
  private readonly onStatusChange?: (status: SidecarStatusSnapshot) => void;

  private cliBinPath: string | null;
  private child: ChildProcess | null = null;
  private embedded: EmbeddedAppServerHandle | null = null;
  private embeddedBootPromise: Promise<void> | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingRpcCall>();
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;

  private status: SidecarStatusSnapshot;

  constructor(options: SidecarSupervisorOptions = {}) {
    this.cwd = options.cwd ?? process.cwd();
    this.env = options.env ?? process.env;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 120_000;
    this.maxRestarts = options.maxRestarts ?? 4;
    this.baseBackoffMs = options.baseBackoffMs ?? 500;
    this.preferEmbedded = options.preferEmbedded ?? false;
    this.hasCustomSpawn = options.spawnImpl !== undefined;
    this.onNotification = options.onNotification;
    this.onServerRequest = options.onServerRequest;
    this.onStatusChange = options.onStatusChange;
    this.cliBinPath =
      options.cliBinPath ??
      resolveDefaultCliBinPath(
        path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")),
      );
    this.spawnImpl =
      options.spawnImpl ??
      ((command, args, opts) =>
        spawn(command, [...args], {
          cwd: opts.cwd,
          env: opts.env,
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
        }));

    this.status = {
      state: "stopped",
      pid: null,
      restartCount: 0,
      mode: this.preferEmbedded && !this.hasCustomSpawn ? "embedded-app-server" : "stdio-rpc",
      ...(this.cliBinPath ? { cliPath: this.cliBinPath } : {}),
      updatedAt: Date.now(),
    };
  }

  getStatus(): SidecarStatusSnapshot {
    return this.status;
  }

  private setStatus(patch: Partial<SidecarStatusSnapshot>): void {
    this.status = {
      ...this.status,
      ...patch,
      updatedAt: Date.now(),
    };
    this.onStatusChange?.(this.status);
  }

  private writeOutboundWire(
    wire: string,
    onError?: (err: Error) => void,
    source = this.embedded ?? this.child,
  ): void {
    const input = source && ("input" in source ? source.input : source.stdin);
    const output = source && ("output" in source ? source.output : source.stdout);
    if (this.stopped || source !== (this.embedded ?? this.child) || !input?.writable || !output?.readable) {
      onError?.(new Error(`App-Server transport not writable (state=${this.status.state}).`));
      return;
    }
    input.write(wire, "utf8", (err) => { if (err) onError?.(err); });
  }

  start(): SidecarStatusSnapshot {
    this.stopped = false;
    if (this.embedded || (this.child && this.child.exitCode === null && !this.child.killed)) {
      return this.status;
    }

    if (!this.cliBinPath || !fs.existsSync(this.cliBinPath)) {
      this.setStatus({
        state: "fallback",
        pid: null,
        mode: "in-process-fallback",
        lastError: "CLI sidecar binary not found; running in local fallback mode.",
      });
      return this.status;
    }

    const embeddedIndexPath =
      this.preferEmbedded && !this.hasCustomSpawn
        ? resolveEmbeddedCliIndexPath(this.cliBinPath)
        : null;

    if (embeddedIndexPath) {
      const lineBuffer = new JsonRpcLineBuffer();
      const input = new PassThrough();
      const output = new PassThrough();
      let serverStop: (() => Promise<void>) | null = null;

      const embedded: EmbeddedAppServerHandle = {
        input,
        output,
        async stop() {
          input.end();
          if (serverStop) {
            await serverStop();
          }
          output.end();
        },
      };

      this.embedded = embedded;
      output.on("data", (chunk: Buffer | string) => {
        if (this.embedded !== embedded) return;
        for (const parsed of lineBuffer.push(chunk)) this.handleParsedFrame(parsed, embedded);
      });

      this.setStatus({
        state: "ready",
        pid: process.pid,
        mode: "embedded-app-server",
        cliPath: embeddedIndexPath,
        lastError: undefined,
      });

      this.embeddedBootPromise = import(pathToFileURL(embeddedIndexPath).href)
        .then((mod: { startRpcServer?: (opts: unknown) => { stop(): Promise<void> } }) => {
          if (this.stopped || this.embedded !== embedded) return;
          if (typeof mod.startRpcServer !== "function") {
            throw new Error("Embedded CLI index does not export startRpcServer.");
          }
          const srv = mod.startRpcServer({
            input,
            output,
            defaultSessionOptions: { cwd: this.cwd, enableSearchTools: true },
          });
          serverStop = () => srv.stop();
        })
        .catch((err: unknown) => {
          if (this.embedded !== embedded) return;
          this.embedded = null;
          this.embeddedBootPromise = null;
          const msg = err instanceof Error ? err.message : String(err);
          this.setStatus({
            state: "fallback",
            pid: null,
            mode: "in-process-fallback",
            lastError: `Embedded App-Server boot failed: ${msg}`,
          });
        });

      return this.status;
    }

    this.setStatus({
      state: "starting",
      mode: "stdio-rpc",
      cliPath: this.cliBinPath,
    });

    const lineBuffer = new JsonRpcLineBuffer();
    const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
    const spawnEnv: NodeJS.ProcessEnv =
      typeof resourcesPath === "string" &&
      resourcesPath.trim().length > 0 &&
      !this.env["ZENSHI_RESOURCES_PATH"]
        ? { ...this.env, ZENSHI_RESOURCES_PATH: resourcesPath }
        : this.env;
    let proc: ChildProcess;
    try {
      proc = this.spawnImpl(process.execPath, [this.cliBinPath, "--mode", "rpc"], {
        cwd: this.cwd,
        env: spawnEnv,
      });
    } catch (err) {
      this.setStatus({
        state: "fallback",
        pid: null,
        mode: "in-process-fallback",
        lastError: err instanceof Error ? err.message : String(err),
      });
      return this.status;
    }

    this.child = proc;
    this.setStatus({
      state: "ready",
      pid: proc.pid ?? null,
      mode: "stdio-rpc",
      lastError: undefined,
    });

    proc.stdout?.on("data", (chunk: Buffer | string) => {
      if (this.child !== proc) return;
      for (const parsed of lineBuffer.push(chunk)) this.handleParsedFrame(parsed, proc);
    });

    proc.stderr?.on("data", (chunk: Buffer | string) => {
      if (this.child !== proc) return;
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      const trimmed = text.trim();
      if (trimmed.length > 0) {
        this.setStatus({ lastError: trimmed.slice(0, 400) });
      }
    });

    proc.once("error", (err) => {
      if (this.child !== proc) return;
      this.child = null;
      this.rejectAllPending(new Error(`Sidecar process error: ${err.message}`));
      if (!this.stopped) {
        this.scheduleRestart(err.message);
      }
    });

    proc.once("exit", (code, signal) => {
      if (this.child !== proc) return;
      for (const parsed of lineBuffer.flush()) {
        // A final reply can satisfy an outstanding request, but a dead child cannot request work.
        if (parsed.kind === "response") this.handleParsedFrame(parsed, proc);
      }
      this.child = null;
      this.rejectAllPending(
        new Error(`Sidecar exited unexpectedly (code=${String(code)}, signal=${String(signal)}).`),
      );
      if (!this.stopped) {
        this.scheduleRestart(`exit code=${String(code)} signal=${String(signal)}`);
      }
    });

    return this.status;
  }

  private handleParsedFrame(parsed: ParsedSidecarFrame, source: ChildProcess | EmbeddedAppServerHandle): void {
    if (this.stopped || (this.embedded ?? this.child) !== source) return;
    if (parsed.kind === "notification") {
      this.onNotification?.(parsed.frame.method, parsed.frame.params);
      return;
    }
    if (parsed.kind === "server-request") {
      const reqFrame = parsed.frame;
      // Reverse RPC ids restart at srv_1 on every engine. Never forward a late approval
      // or error to a replacement transport, even if it has a request with the same id.
      const reply = (wire: string) => this.writeOutboundWire(wire, undefined, source);
      if (!this.onServerRequest) {
        reply(
          encodeJsonRpcResponse(reqFrame.id, undefined, {
            code: -32601,
            message: `No client handler registered for "${reqFrame.method}".`,
          }),
        );
        return;
      }
      void this.onServerRequest(reqFrame.method, reqFrame.params ?? {})
        .then((result) => {
          reply(encodeJsonRpcResponse(reqFrame.id, result));
        })
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          reply(encodeJsonRpcResponse(reqFrame.id, undefined, { code: -32603, message: msg }));
        });
      return;
    }
    if (parsed.kind === "response" && typeof parsed.frame.id === "number") {
      const entry = this.pending.get(parsed.frame.id);
      if (!entry) return;
      this.pending.delete(parsed.frame.id);
      clearTimeout(entry.timer);
      if (parsed.frame.error) {
        entry.reject(new Error(`[${parsed.frame.error.code}] ${parsed.frame.error.message}`));
      } else {
        entry.resolve(parsed.frame.result);
      }
    }
  }

  private scheduleRestart(reason: string): void {
    if (this.stopped) return;
    const nextCount = this.status.restartCount + 1;
    if (nextCount > this.maxRestarts) {
      this.setStatus({
        state: "fallback",
        pid: null,
        mode: "in-process-fallback",
        restartCount: this.status.restartCount,
        lastError: `Sidecar restart budget exhausted (${reason}); switched to fallback.`,
      });
      return;
    }

    const delayMs = this.baseBackoffMs * Math.pow(2, nextCount - 1);
    this.setStatus({
      state: "restarting",
      pid: null,
      restartCount: nextCount,
      lastError: reason,
    });

    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (!this.stopped) {
        this.start();
      }
    }, delayMs);
  }

  private rejectAllPending(error: Error): void {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(error);
      this.pending.delete(id);
    }
  }

  async request<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
    if (this.embeddedBootPromise) {
      const source = this.embedded;
      await this.embeddedBootPromise;
      if (this.embedded !== source) throw new Error("Sidecar changed during startup.");
    }
    const isEmbeddedReady = Boolean(this.embedded && !this.embedded.input.writableEnded);
    const isChildReady = Boolean(this.child?.stdin && !this.child.stdin.writableEnded);

    if ((!isEmbeddedReady && !isChildReady) || this.status.state !== "ready") {
      throw new Error(`Sidecar unavailable (state=${this.status.state}).`);
    }

    const id = this.nextId;
    this.nextId += 1;
    const wire = encodeJsonRpcRequest(id, method, params);

    return new Promise<T>((resolve, reject) => {
      // Agent turns can legitimately run for hours (tool loops, human approvals); short RPCs keep the bounded timeout.
      const timeoutMs = LONG_RUNNING_SIDECAR_METHODS.has(method)
        ? 6 * 60 * 60 * 1000
        : this.requestTimeoutMs;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Sidecar RPC timeout after ${timeoutMs}ms for "${method}".`));
      }, timeoutMs);

      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });

      this.writeOutboundWire(wire, (err) => {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  setCliBinPath(nextPath: string | null): void {
    this.cliBinPath = nextPath;
    this.setStatus({
      ...(nextPath ? { cliPath: nextPath } : { cliPath: undefined }),
    });
  }

  async restart(): Promise<SidecarStatusSnapshot> {
    await this.stop();
    this.setStatus({ restartCount: 0, lastError: undefined });
    return this.start();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    this.rejectAllPending(new Error("Sidecar stopped."));

    const emb = this.embedded;
    this.embedded = null;
    this.embeddedBootPromise = null;
    if (emb) {
      await emb.stop().catch(() => undefined);
    }

    const proc = this.child;
    this.child = null;
    if (proc) {
      try {
        proc.stdin?.end();
      } catch {
        // Ignore stream shutdown races.
      }
      if (proc.pid !== undefined && proc.exitCode === null) {
        killProcessTree(proc.pid);
      }
    }

    this.setStatus({
      state: "stopped",
      pid: null,
    });
  }
}
