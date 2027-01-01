import { type ChildProcess, spawn } from "node:child_process";
import crypto from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { nativeSandboxExec } from "../native-engine.js";
import { truncateToolOutput } from "../output-budget.js";
import type { CoreTool, ToolExecutionContext, ToolResult, ToolSchema } from "./types.js";

const DEFAULT_BASH_TIMEOUT_MS = 120_000;
const MAX_BASH_TIMEOUT_MS = 600_000;
const KILL_GRACE_MS = 3_500;
const MAX_WARM_SHELLS = 2;
const WARM_BOOT_MARKER = "__ZENSHI_WARM_BOOT_READY__";

interface BashArgs extends Record<string, unknown> {
  command: string;
  toolSummary?: string;
  cwd?: string;
  timeoutMs?: number;
  run_in_background?: boolean;
}

function buildChildEnv(
  overrides?: Readonly<Record<string, string | undefined>>,
): NodeJS.ProcessEnv {
  if (!overrides) return process.env;
  const merged: NodeJS.ProcessEnv = { ...process.env };
  for (const [key, val] of Object.entries(overrides)) {
    if (val === undefined) {
      delete merged[key];
    } else {
      merged[key] = val;
    }
  }
  return merged;
}

/**
 * Terminate an entire child process tree cleanly on Windows (`taskkill /T /F`)
 * and POSIX (`process.kill(-pid)`). Resolves once tree termination completes
 * so child file/directory locks are released before returning.
 */
export function terminateProcessTree(
  pid: number | undefined,
  hasAllHandlesClosed?: () => boolean,
): Promise<void> {
  if (pid === undefined || pid <= 0) return Promise.resolve();

  if (process.platform === "win32") {
    return new Promise<void>((resolve) => {
      let done = false;
      const finish = (): void => {
        if (done) return;
        done = true;
        clearTimeout(guardTimer);
        resolve();
      };

      const guardTimer = setTimeout(finish, 3_200);
      guardTimer.unref();

      const sweepOrphanedChildren = (): void => {
        try {
          const sweeper = spawn(
            "powershell.exe",
            [
              "-NoLogo",
              "-NoProfile",
              "-NonInteractive",
              "-ExecutionPolicy",
              "Bypass",
              "-Command",
              `Get-CimInstance Win32_Process -Filter "ParentProcessId = ${pid}" -ErrorAction SilentlyContinue | ForEach-Object { & taskkill.exe /PID $_.ProcessId /T /F 2>$null | Out-Null }`,
            ],
            { windowsHide: true, stdio: "ignore" },
          );
          sweeper.on("close", () => {
            setTimeout(finish, 25);
          });
          sweeper.on("error", finish);
        } catch {
          finish();
        }
      };

      const waitForHandleReleaseOrSweep = (): void => {
        if (!hasAllHandlesClosed || hasAllHandlesClosed()) {
          setTimeout(finish, 20);
          return;
        }
        let checks = 0;
        const poll = (): void => {
          if (done) return;
          if (hasAllHandlesClosed()) {
            setTimeout(finish, 20);
            return;
          }
          checks += 1;
          if (checks >= 6) {
            // Grandchild survived taskkill snapshot and still holds stdio/cwd handles; sweep by ParentProcessId
            sweepOrphanedChildren();
            return;
          }
          setTimeout(poll, 12);
        };
        setTimeout(poll, 12);
      };

      try {
        const killer = spawn("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
          windowsHide: true,
          stdio: "ignore",
        });
        killer.on("close", waitForHandleReleaseOrSweep);
        killer.on("error", () => {
          try {
            process.kill(pid, "SIGKILL");
          } catch {
            // Already exited
          }
          waitForHandleReleaseOrSweep();
        });
      } catch {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // Process already exited
        }
        waitForHandleReleaseOrSweep();
      }
    });
  }

  return new Promise<void>((resolve) => {
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        resolve();
        return;
      }
    }

    const forceTimer = setTimeout(() => {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // Already exited
        }
      }
      resolve();
    }, 250);
    forceTimer.unref();
  });
}

interface RawShellOutcome {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
  readonly signalName: NodeJS.Signals | null;
  readonly timedOut: boolean;
  readonly aborted: boolean;
  readonly durationMs: number;
  readonly spawnError?: Error;
  readonly spillPath?: string;
  readonly sandboxEnforcement?: string;
}

function formatShellOutcome(
  outcome: RawShellOutcome,
  workDir: string,
  timeoutMs: number,
  shellLabel: string,
  ctx: ToolExecutionContext,
): ToolResult {
  if (outcome.spawnError) {
    return {
      content: `Failed to spawn shell (${shellLabel}): ${outcome.spawnError.message}`,
      isError: true,
      metadata: { exitCode: -1, durationMs: outcome.durationMs, cwd: workDir },
    };
  }

  const parts: string[] = [];
  if (outcome.stdout.length > 0) {
    parts.push(outcome.stdout.replace(/\r\n/g, "\n"));
  }
  if (outcome.stderr.length > 0) {
    const cleanErr = outcome.stderr.replace(/\r\n/g, "\n");
    parts.push(outcome.stdout.length > 0 ? `[stderr]\n${cleanErr}` : cleanErr);
  }

  let statusLine = "";
  if (outcome.aborted) {
    statusLine = `[aborted after ${outcome.durationMs}ms]`;
  } else if (outcome.timedOut) {
    statusLine = `[timed out after ${timeoutMs}ms]`;
  } else if (outcome.exitCode !== 0 && outcome.exitCode !== null) {
    statusLine = `[exit code ${outcome.exitCode}]`;
  } else if (outcome.signalName) {
    statusLine = `[terminated by ${outcome.signalName}]`;
  }

  let combined = parts.join("\n").trimEnd();
  if (statusLine) {
    combined = combined.length > 0 ? `${combined}\n${statusLine}` : statusLine;
  } else if (combined.length === 0) {
    combined = "(command succeeded with no output)";
  }

  const budgeted = truncateToolOutput(combined, {
    ...ctx.outputBudget,
    spillPrefix: "bash",
  });

  const isError = outcome.aborted || outcome.timedOut || (outcome.exitCode !== 0 && outcome.exitCode !== null) || outcome.signalName !== null;
  const effectiveSpill = budgeted.spillPath ?? outcome.spillPath;
  return {
    content: budgeted.text,
    isError,
    truncated: budgeted.truncated || Boolean(outcome.spillPath),
    ...(effectiveSpill !== undefined ? { spillPath: effectiveSpill } : {}),
    metadata: {
      exitCode: outcome.exitCode ?? (outcome.aborted || outcome.timedOut ? -1 : 0),
      timedOut: outcome.timedOut,
      aborted: outcome.aborted,
      durationMs: outcome.durationMs,
      cwd: workDir,
      ...(outcome.sandboxEnforcement ? { sandboxEnforcement: outcome.sandboxEnforcement } : {}),
    },
  };
}

// ---------------------------------------------------------------------------
// Persistent Warm Shell Session Pool (Zero directory locking, ~1.5ms dispatch)
// ---------------------------------------------------------------------------

interface ActiveWarmJob {
  readonly id: string;
  readonly outMarkerPrefix: string;
  readonly errMarker: string;
  readonly startedAt: number;
  readonly onOutputDelta?: (chunk: string, stream: "stdout" | "stderr") => void;
  outBuffer: string;
  errBuffer: string;
  outDone: boolean;
  errDone: boolean;
  exitCode: number;
  timedOut: boolean;
  aborted: boolean;
  readonly resolve: (outcome: RawShellOutcome) => void;
}

class WarmShellWorker {
  private readonly child: ChildProcess;
  private readonly stdoutDecoder = new StringDecoder("utf8");
  private readonly stderrDecoder = new StringDecoder("utf8");
  private readonly isWin = process.platform === "win32";
  private readonly anchorDir = os.tmpdir();
  private activeJob: ActiveWarmJob | null = null;
  private killInFlight: Promise<void> | null = null;
  private bootReady = false;
  private bootOutBuffer = "";
  private readonly readyPromise: Promise<void>;
  private resolveReady!: () => void;
  private childClosed = false;
  private dead = false;

  constructor() {
    this.readyPromise = new Promise<void>((resolve) => {
      this.resolveReady = resolve;
    });

    const cmd = this.isWin ? "powershell.exe" : "/bin/sh";
    const args = this.isWin
      ? ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", "-"]
      : [];

    this.child = spawn(cmd, args, {
      cwd: this.anchorDir,
      env: process.env,
      detached: !this.isWin,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });

    if (this.child.stdin) {
      if (this.isWin) {
        this.child.stdin.write(
          "[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false); " +
            "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); " +
            "$OutputEncoding = [System.Text.UTF8Encoding]::new($false); " +
            `[Console]::Out.WriteLine("${WARM_BOOT_MARKER}"); [Console]::Out.Flush()\n\n`,
        );
      } else {
        this.child.stdin.write(`printf '${WARM_BOOT_MARKER}\\n'\n`);
      }
    }

    this.child.stdout?.on("data", (chunk: Buffer) => {
      this.onStreamData(this.stdoutDecoder.write(chunk), "stdout");
    });
    this.child.stderr?.on("data", (chunk: Buffer) => {
      this.onStreamData(this.stderrDecoder.write(chunk), "stderr");
    });

    this.child.on("error", (err) => {
      this.dead = true;
      this.childClosed = true;
      this.resolveReady();
      const job = this.activeJob;
      this.activeJob = null;
      if (job) {
        job.resolve({
          stdout: job.outBuffer,
          stderr: job.errBuffer,
          exitCode: -1,
          signalName: null,
          timedOut: job.timedOut,
          aborted: job.aborted,
          durationMs: Date.now() - job.startedAt,
          spawnError: err,
        });
      }
    });

    this.child.on("close", (code, sig) => {
      this.dead = true;
      this.childClosed = true;
      this.resolveReady();
      const job = this.activeJob;
      this.activeJob = null;
      if (job) {
        const finalizeClose = (): void => {
          const tailOut = this.stdoutDecoder.end();
          if (tailOut) job.outBuffer += tailOut;
          const tailErr = this.stderrDecoder.end();
          if (tailErr) job.errBuffer += tailErr;
          job.resolve({
            stdout: this.stripMarkers(job.outBuffer, job.outMarkerPrefix).trimEnd(),
            stderr: job.errBuffer.replace(job.errMarker, "").trimEnd(),
            exitCode: code,
            signalName: sig,
            timedOut: job.timedOut,
            aborted: job.aborted,
            durationMs: Date.now() - job.startedAt,
          });
        };
        if (this.killInFlight) {
          void this.killInFlight.finally(finalizeClose);
        } else {
          finalizeClose();
        }
      }
    });

    this.setIdleUnref(true);
  }

  get isUsable(): boolean {
    return !this.dead && this.activeJob === null && this.child.exitCode === null && !this.child.killed;
  }

  private setIdleUnref(idle: boolean): void {
    const toggle = (target: unknown): void => {
      if (!target || typeof target !== "object") return;
      const fn = idle ? (target as { unref?: () => void }).unref : (target as { ref?: () => void }).ref;
      if (typeof fn === "function") {
        fn.call(target);
      }
    };
    toggle(this.child);
    toggle(this.child.stdin);
    toggle(this.child.stdout);
    toggle(this.child.stderr);
  }

  private stripMarkers(raw: string, prefix: string): string {
    const idx = raw.indexOf(prefix);
    if (idx === -1) return raw;
    const before = raw.slice(0, idx);
    return before.endsWith("\r\n")
      ? before.slice(0, -2)
      : before.endsWith("\n")
        ? before.slice(0, -1)
        : before;
  }

  private onStreamData(text: string, stream: "stdout" | "stderr"): void {
    if (text.length === 0) return;

    if (!this.bootReady && stream === "stdout") {
      this.bootOutBuffer += text;
      const bootIdx = this.bootOutBuffer.indexOf(WARM_BOOT_MARKER);
      if (bootIdx === -1) return;
      const nlIdx = this.bootOutBuffer.indexOf("\n", bootIdx);
      if (nlIdx === -1) return;
      const remainder = this.bootOutBuffer.slice(nlIdx + 1);
      this.bootOutBuffer = "";
      this.bootReady = true;
      this.resolveReady();
      if (remainder.length === 0) return;
      text = remainder;
    }

    const job = this.activeJob;
    if (!job) return;

    if (stream === "stdout") {
      const prevLen = job.outBuffer.length;
      job.outBuffer += text;
      const markerIdx = job.outBuffer.indexOf(job.outMarkerPrefix);
      if (markerIdx !== -1) {
        const nlAfter = job.outBuffer.indexOf("\n", markerIdx);
        if (nlAfter !== -1) {
          const codeSlice = job.outBuffer
            .slice(markerIdx + job.outMarkerPrefix.length, nlAfter)
            .trim();
          const parsedCode = Number.parseInt(codeSlice, 10);
          job.exitCode = Number.isFinite(parsedCode) ? parsedCode : 0;
          if (job.onOutputDelta && markerIdx > prevLen) {
            job.onOutputDelta(job.outBuffer.slice(prevLen, markerIdx), "stdout");
          }
          job.outBuffer = this.stripMarkers(job.outBuffer, job.outMarkerPrefix);
          job.outDone = true;
        }
      } else if (job.onOutputDelta) {
        // Hold back potential partial marker suffix cleanly
        job.onOutputDelta(text, "stdout");
      }
    } else {
      const prevLen = job.errBuffer.length;
      job.errBuffer += text;
      const markerIdx = job.errBuffer.indexOf(job.errMarker);
      if (markerIdx !== -1) {
        const nlAfter = job.errBuffer.indexOf("\n", markerIdx);
        if (nlAfter !== -1) {
          if (job.onOutputDelta && markerIdx > prevLen) {
            job.onOutputDelta(job.errBuffer.slice(prevLen, markerIdx), "stderr");
          }
          const before = job.errBuffer.slice(0, markerIdx);
          job.errBuffer = before.endsWith("\r\n")
            ? before.slice(0, -2)
            : before.endsWith("\n")
              ? before.slice(0, -1)
              : before;
          job.errDone = true;
        }
      } else if (job.onOutputDelta) {
        job.onOutputDelta(text, "stderr");
      }
    }

    if (job.outDone && job.errDone) {
      this.activeJob = null;
      this.setIdleUnref(true);
      job.resolve({
        stdout: job.outBuffer,
        stderr: job.errBuffer,
        exitCode: job.exitCode,
        signalName: null,
        timedOut: false,
        aborted: false,
        durationMs: Date.now() - job.startedAt,
      });
    }
  }

  run(
    command: string,
    workDir: string,
    timeoutMs: number,
    ctx: ToolExecutionContext,
  ): Promise<RawShellOutcome> {
    if (!this.isUsable || !this.child.stdin) {
      return Promise.reject(new Error("Warm shell unavailable"));
    }

    this.setIdleUnref(false);
    const id = crypto.randomBytes(10).toString("hex");
    const outMarkerPrefix = `__ZENSHI_OUT_${id}:`;
    const errMarker = `__ZENSHI_ERR_${id}__`;
    const startedAt = Date.now();

    return new Promise<RawShellOutcome>((resolve) => {
      let finished = false;
      let postKillTimer: ReturnType<typeof setTimeout> | undefined;

      const settle = (outcome: RawShellOutcome): void => {
        if (finished) return;
        finished = true;
        clearTimeout(timeoutTimer);
        if (postKillTimer) clearTimeout(postKillTimer);
        if (ctx.signal) ctx.signal.removeEventListener("abort", onAbort);
        resolve(outcome);
      };

      const job: ActiveWarmJob = {
        id,
        outMarkerPrefix,
        errMarker,
        startedAt,
        onOutputDelta: ctx.onOutputDelta,
        outBuffer: "",
        errBuffer: "",
        outDone: false,
        errDone: false,
        exitCode: 0,
        timedOut: false,
        aborted: false,
        resolve: settle,
      };
      this.activeJob = job;

      const killAndEvict = (reason: "timeout" | "abort"): void => {
        if (reason === "timeout") job.timedOut = true;
        else job.aborted = true;
        this.dead = true;

        try {
          this.child.stdin?.destroy();
        } catch {
          // Ignore
        }

        if (!this.killInFlight) {
          this.killInFlight = terminateProcessTree(this.child.pid, () => this.childClosed).finally(() => {
            try {
              this.child.kill("SIGKILL");
            } catch {
              // Already dead
            }
          });
        }

        if (!postKillTimer) {
          postKillTimer = setTimeout(() => {
            const forceSettle = (): void => {
              this.activeJob = null;
              this.child.stdout?.destroy();
              this.child.stderr?.destroy();
              settle({
                stdout: this.stripMarkers(job.outBuffer, outMarkerPrefix),
                stderr: job.errBuffer.replace(errMarker, ""),
                exitCode: -1,
                signalName: "SIGKILL",
                timedOut: job.timedOut,
                aborted: job.aborted,
                durationMs: Date.now() - startedAt,
              });
            };
            if (this.killInFlight) {
              void this.killInFlight.finally(forceSettle);
            } else {
              forceSettle();
            }
          }, KILL_GRACE_MS);
          postKillTimer.unref();
        }
      };

      const onAbort = (): void => killAndEvict("abort");
      const timeoutTimer = setTimeout(() => killAndEvict("timeout"), timeoutMs);

      if (ctx.signal) {
        if (ctx.signal.aborted) {
          killAndEvict("abort");
          return;
        }
        ctx.signal.addEventListener("abort", onAbort, { once: true });
      }

      const dispatchPayload = (): void => {
        if (finished || this.dead || !this.child.stdin || this.child.stdin.destroyed) {
          return;
        }
        const remainingMs = timeoutMs - (Date.now() - startedAt);
        if (remainingMs <= 20) {
          killAndEvict("timeout");
          return;
        }
        if (this.isWin) {
          const cwdB64 = Buffer.from(workDir, "utf8").toString("base64");
          const anchorB64 = Buffer.from(this.anchorDir, "utf8").toString("base64");
          const cmdB64 = Buffer.from(command, "utf8").toString("base64");
          const oneLine = [
            `$__latCwd=[System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${cwdB64}'))`,
            `$__latAnchor=[System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${anchorB64}'))`,
            `$__latCmd=[System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${cmdB64}'))`,
            `$__latEc=0`,
            `try { Set-Location -LiteralPath $__latCwd; $global:LASTEXITCODE=0; & ([ScriptBlock]::Create($__latCmd)); if (-not $?) { if ($global:LASTEXITCODE -is [int] -and $global:LASTEXITCODE -ne 0) { $__latEc=$global:LASTEXITCODE } else { $__latEc=1 } } elseif ($global:LASTEXITCODE -is [int] -and $global:LASTEXITCODE -ne 0) { $__latEc=$global:LASTEXITCODE } } catch { [Console]::Error.WriteLine($_.ToString()); $__latEc=1 } finally { try { Set-Location -LiteralPath $__latAnchor } catch {}; [Console]::Out.WriteLine("${outMarkerPrefix}$__latEc"); [Console]::Out.Flush(); [Console]::Error.WriteLine("${errMarker}"); [Console]::Error.Flush() }`,
          ].join("; ");
          this.child.stdin.write(`${oneLine}\n\n`, "utf8");
        } else {
          const escapedCwd = `'${workDir.replace(/'/g, `'\\''`)}'`;
          const escapedAnchor = `'${this.anchorDir.replace(/'/g, `'\\''`)}'`;
          const payload = [
            `cd ${escapedCwd} && {`,
            command,
            `}`,
            `__lat_ec=$?`,
            `cd ${escapedAnchor} >/dev/null 2>&1 || true`,
            `printf '\\n${outMarkerPrefix}%s\\n' "$__lat_ec"`,
            `printf '\\n${errMarker}\\n' >&2`,
            ``,
          ].join("\n");
          this.child.stdin.write(payload, "utf8");
        }
      };

      if (this.bootReady) {
        dispatchPayload();
      } else {
        void this.readyPromise.then(dispatchPayload);
      }
    });
  }

  async dispose(): Promise<void> {
    if (this.dead) return;
    this.dead = true;
    try {
      this.child.stdin?.destroy();
    } catch {
      // Ignore
    }
    await terminateProcessTree(this.child.pid, () => this.childClosed);
  }
}

const warmPool: WarmShellWorker[] = [];

function acquireWarmShell(): WarmShellWorker | null {
  for (let i = warmPool.length - 1; i >= 0; i -= 1) {
    const w = warmPool[i]!;
    if (!w.isUsable && w["dead" as keyof WarmShellWorker]) {
      warmPool.splice(i, 1);
    }
  }
  const idle = warmPool.find((w) => w.isUsable);
  if (idle) return idle;
  if (warmPool.length < MAX_WARM_SHELLS) {
    try {
      const created = new WarmShellWorker();
      warmPool.push(created);
      return created;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Dispose all pooled warm shell workers (optional cleanup hook for tests/shutdown).
 */
export async function disposeWarmShells(): Promise<void> {
  const workers = warmPool.splice(0, warmPool.length);
  await Promise.all(workers.map((w) => w.dispose()));
}

const MAX_ROLLING_HEAP_CHARS = 131_072; // 128 KiB bounded rolling tail per stream (OOM-proof)
const POST_EXIT_PIPE_IDLE_GRACE_MS = 120; // Release quiet inherited background-child pipes after exit

class BoundedRollingStreamBuffer {
  private head = "";
  private tail = "";
  private totalChars = 0;
  private spillStream: fsSync.WriteStream | null = null;
  public spillFilePath: string | undefined;

  push(chunk: string): void {
    if (chunk.length === 0) return;
    this.totalChars += chunk.length;

    if (this.totalChars > MAX_ROLLING_HEAP_CHARS && !this.spillStream) {
      try {
        const dir = path.join(os.tmpdir(), "zenshi-bash-spills");
        fsSync.mkdirSync(dir, { recursive: true });
        const fp = path.join(dir, `bash-${Date.now()}-${crypto.randomBytes(3).toString("hex")}.log`);
        const ws = fsSync.createWriteStream(fp, { encoding: "utf8" });
        ws.on("error", () => undefined);
        if (this.head.length > 0) ws.write(this.head);
        if (this.tail.length > 0) ws.write(this.tail);
        this.spillStream = ws;
        this.spillFilePath = fp;
      } catch {
        // Ignore temp spill creation error; bounded rolling buffer still prevents OOM
      }
    }

    if (this.spillStream) {
      this.spillStream.write(chunk);
    }

    const headCap = 32_768;
    const tailCap = MAX_ROLLING_HEAP_CHARS - headCap;
    if (this.head.length < headCap) {
      const need = headCap - this.head.length;
      this.head += chunk.slice(0, need);
      const rest = chunk.slice(need);
      if (rest.length > 0) {
        this.tail = (this.tail + rest).slice(-tailCap);
      }
    } else {
      this.tail = (this.tail + chunk).slice(-tailCap);
    }
  }

  finish(): string {
    if (this.spillStream) {
      try {
        this.spillStream.end();
      } catch {
        // Ignore
      }
      this.spillStream = null;
    }
    if (this.totalChars <= this.head.length + this.tail.length) {
      return this.head + this.tail;
    }
    const omitted = this.totalChars - (this.head.length + this.tail.length);
    return `${this.head}\n...[omitted ${omitted} chars from middle of stream]...\n${this.tail}`;
  }
}

function runColdShellFallback(
  command: string,
  workDir: string,
  timeoutMs: number,
  ctx: ToolExecutionContext,
): Promise<RawShellOutcome> {
  const isWin = process.platform === "win32";
  const shellCmd = isWin ? "powershell.exe" : "/bin/sh";
  const shellArgs = isWin
    ? [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        [
          "[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)",
          "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
          "$OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
          "$global:LASTEXITCODE = 0",
          command,
          "if ($LASTEXITCODE -is [int] -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }",
          "if (-not $? -and ($null -eq $LASTEXITCODE)) { exit 1 }",
        ].join("\n"),
      ]
    : ["-c", command];

  const startedAt = Date.now();

  return new Promise<RawShellOutcome>((resolve) => {
    let settled = false;
    let childClosed = false;
    let childExited = false;
    let exitedCode: number | null = null;
    let exitedSignal: NodeJS.Signals | null = null;
    let timedOut = false;
    let aborted = false;
    let spawnError: Error | undefined;
    let postKillTimer: ReturnType<typeof setTimeout> | undefined;
    let postExitIdleTimer: ReturnType<typeof setTimeout> | undefined;
    let killInFlight: Promise<void> | undefined;

    const stdoutDecoder = new StringDecoder("utf8");
    const stderrDecoder = new StringDecoder("utf8");
    const stdoutAcc = new BoundedRollingStreamBuffer();
    const stderrAcc = new BoundedRollingStreamBuffer();

    const child = spawn(shellCmd, shellArgs, {
      cwd: workDir,
      env: buildChildEnv(ctx.envOverrides),
      detached: !isWin,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const finalize = (exitCode: number | null, signalName: NodeJS.Signals | null): void => {
      if (settled) return;
      settled = true;

      clearTimeout(timeoutTimer);
      if (postKillTimer) clearTimeout(postKillTimer);
      if (postExitIdleTimer) clearTimeout(postExitIdleTimer);
      if (ctx.signal) ctx.signal.removeEventListener("abort", onAbort);

      const complete = (): void => {
        const tailOut = stdoutDecoder.end();
        if (tailOut.length > 0) stdoutAcc.push(tailOut);
        const tailErr = stderrDecoder.end();
        if (tailErr.length > 0) stderrAcc.push(tailErr);

        const outText = stdoutAcc.finish();
        const errText = stderrAcc.finish();
        const spillPath = stdoutAcc.spillFilePath ?? stderrAcc.spillFilePath;

        resolve({
          stdout: outText,
          stderr: errText,
          exitCode,
          signalName,
          timedOut,
          aborted,
          durationMs: Date.now() - startedAt,
          ...(spawnError !== undefined ? { spawnError } : {}),
          ...(spillPath !== undefined ? { spillPath } : {}),
        });
      };

      if (killInFlight) void killInFlight.finally(complete);
      else complete();
    };

    const rearmPostExitIdleTimer = (): void => {
      if (!childExited || settled) return;
      if (postExitIdleTimer) clearTimeout(postExitIdleTimer);
      postExitIdleTimer = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        finalize(exitedCode, exitedSignal);
      }, POST_EXIT_PIPE_IDLE_GRACE_MS);
      postExitIdleTimer.unref();
    };

    const triggerKill = (reason: "timeout" | "abort"): void => {
      if (reason === "timeout") timedOut = true;
      else aborted = true;

      if (!killInFlight) {
        killInFlight = terminateProcessTree(child.pid, () => childClosed).finally(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // Already dead
          }
        });
      }

      if (!postKillTimer) {
        postKillTimer = setTimeout(() => {
          child.stdout?.destroy();
          child.stderr?.destroy();
          finalize(-1, "SIGKILL");
        }, KILL_GRACE_MS);
        postKillTimer.unref();
      }
    };

    const onAbort = (): void => triggerKill("abort");
    const timeoutTimer = setTimeout(() => triggerKill("timeout"), timeoutMs);
    timeoutTimer.unref();

    if (ctx.signal) {
      if (ctx.signal.aborted) triggerKill("abort");
      else ctx.signal.addEventListener("abort", onAbort, { once: true });
    }

    child.stdout?.on("data", (chunk: Buffer) => {
      const text = stdoutDecoder.write(chunk);
      if (text.length > 0) {
        stdoutAcc.push(text);
        ctx.onOutputDelta?.(text, "stdout");
      }
      rearmPostExitIdleTimer();
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      const text = stderrDecoder.write(chunk);
      if (text.length > 0) {
        stderrAcc.push(text);
        ctx.onOutputDelta?.(text, "stderr");
      }
      rearmPostExitIdleTimer();
    });

    child.on("error", (err) => {
      childClosed = true;
      spawnError = err;
      finalize(-1, null);
    });

    child.on("exit", (code, sig) => {
      childExited = true;
      exitedCode = code;
      exitedSignal = sig;
      rearmPostExitIdleTimer();
    });

    child.on("close", (code, sig) => {
      childClosed = true;
      finalize(code ?? exitedCode, sig ?? exitedSignal);
    });
  });
}

export const BASH_TOOL_SCHEMA: ToolSchema = {
  name: "bash",
  description: "Run shell command (PowerShell on Windows, sh on POSIX).",
  parameters: {
    type: "object",
    properties: {
      command: { type: "string", description: "Command string." },
      toolSummary: {
        type: "string",
        description: "Brief 2-5 word summary of this command task.",
      },
      cwd: { type: "string", description: "Working directory." },
      timeoutMs: {
        type: "integer",
        description: "Timeout ms (default 120000).",
      },
      run_in_background: {
        type: "boolean",
        description: "Run asynchronously and return taskId.",
      },
    },
    required: ["command"],
    additionalProperties: false,
  },
};

const WARM_SHELL_MUTATING_RE =
  /^\s*exit(?:\s+\d+)?\s*$|(?:\bset\s+-[euxo]\b)|(?:(?:^|[;\r\n])\s*export\s+[A-Za-z_])|(?:\$env:[A-Za-z_])|(?:\b(?:Set-Location|Push-Location|Pop-Location)\b)/im;

export const bashTool: CoreTool<BashArgs> = {
  schema: BASH_TOOL_SCHEMA,
  concurrency: "sequential",
  isReadOnly: false,

  async execute(args: BashArgs, ctx: ToolExecutionContext): Promise<ToolResult> {
    if (ctx.signal?.aborted) {
      return { content: "Command aborted before execution.", isError: true };
    }
    if (typeof args.command !== "string" || args.command.trim().length === 0) {
      return {
        content: "Invalid argument: 'command' must be a non-empty string.",
        isError: true,
      };
    }

    const workDir =
      typeof args.cwd === "string" && args.cwd.trim().length > 0
        ? path.resolve(ctx.cwd, args.cwd)
        : ctx.cwd;

    try {
      const stat = await fs.stat(workDir);
      if (!stat.isDirectory()) {
        return { content: `Working directory is not a directory: ${workDir}`, isError: true };
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { content: `Invalid working directory "${workDir}": ${msg}`, isError: true };
    }

    if (args.run_in_background === true && ctx.spawnBackgroundTask) {
      const spawned = await ctx.spawnBackgroundTask({
        command: args.command,
        cwd: workDir,
      });
      const taskId = typeof spawned === "string" ? spawned : spawned.taskId;
      return {
        content: `Started background task ${taskId} in ${workDir}.\nUse manage_background_task (action="status" or "kill", taskId="${taskId}") to inspect logs or stop it.`,
        isError: false,
        metadata: {
          taskId,
          cwd: workDir,
          background: true,
        },
      };
    }

    const requestedTimeout =
      typeof args.timeoutMs === "number" && Number.isFinite(args.timeoutMs)
        ? Math.floor(args.timeoutMs)
        : DEFAULT_BASH_TIMEOUT_MS;
    const timeoutMs = Math.max(100, Math.min(MAX_BASH_TIMEOUT_MS, requestedTimeout));
    const shellLabel = process.platform === "win32" ? "powershell.exe" : "/bin/sh";

    // Enforced OS Kernel Sandbox path via `zenshi-native` (Win32 Restricted Token + Low-IL + Capability SID + Job Object)
    if (ctx.kernelSandbox) {
      try {
        const envMap: Record<string, string | null> = {};
        if (ctx.envOverrides) {
          for (const [k, v] of Object.entries(ctx.envOverrides)) {
            envMap[k] = v ?? null;
          }
        }
        const sbxRes = await nativeSandboxExec(
          {
            mode: ctx.kernelSandbox.mode,
            workspaceDir: ctx.kernelSandbox.workspaceDir,
            cwd: workDir,
            command: args.command,
            ...(Object.keys(envMap).length > 0 ? { envOverrides: envMap } : {}),
            timeoutMs,
          },
          ctx.signal,
        );
        if (sbxRes) {
          if (sbxRes.stdout.length > 0) ctx.onOutputDelta?.(sbxRes.stdout, "stdout");
          if (sbxRes.stderr.length > 0) ctx.onOutputDelta?.(sbxRes.stderr, "stderr");
          return formatShellOutcome(
            {
              stdout: sbxRes.stdout,
              stderr: sbxRes.stderr,
              exitCode: sbxRes.exitCode,
              signalName: null,
              timedOut: sbxRes.timedOut,
              aborted: Boolean(ctx.signal?.aborted),
              durationMs: sbxRes.durationMs,
              sandboxEnforcement: sbxRes.enforcement,
            },
            workDir,
            timeoutMs,
            shellLabel,
            ctx,
          );
        }
      } catch (err) {
        if (ctx.signal?.aborted) {
          return formatShellOutcome(
            {
              stdout: "",
              stderr: "",
              exitCode: -1,
              signalName: null,
              timedOut: false,
              aborted: true,
              durationMs: 0,
            },
            workDir,
            timeoutMs,
            shellLabel,
            ctx,
          );
        }
        // Fall through to isolated cold-shell env sandbox only if native binary is absent/errored
      }
    }

    // Bypass pooled warm shell when process isolation, env overrides, or shell-state-mutating commands are present
    const bypassWarmShell =
      ctx.isolateProcess === true ||
      Boolean(ctx.kernelSandbox) ||
      ctx.envOverrides !== undefined ||
      WARM_SHELL_MUTATING_RE.test(args.command);
    const warm = !bypassWarmShell ? acquireWarmShell() : null;

    if (warm) {
      try {
        const outcome = await warm.run(args.command, workDir, timeoutMs, ctx);
        return formatShellOutcome(outcome, workDir, timeoutMs, shellLabel, ctx);
      } catch {
        // Transparently fall back to cold shell spawn if warm worker was unavailable
      }
    }

    const coldOutcome = await runColdShellFallback(args.command, workDir, timeoutMs, ctx);
    return formatShellOutcome(coldOutcome, workDir, timeoutMs, shellLabel, ctx);
  },
};
