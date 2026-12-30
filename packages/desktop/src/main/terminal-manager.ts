import { execFile, spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import type { TerminalChunkEvent, TerminalSessionInfo } from "../shared/contracts.js";
import { killProcessTree } from "./sidecar.js";

const MAX_SCROLLBACK_CHARS = 64_000;

export interface TerminalManagerOptions {
  readonly defaultCwd?: string;
  readonly onData?: (event: TerminalChunkEvent) => void;
  readonly onExit?: (event: {
    readonly terminalId: string;
    readonly exitCode: number | null;
    readonly signal: string | null;
  }) => void;
}

interface ManagedTerminal {
  info: TerminalSessionInfo;
  readonly process: ChildProcess;
  scrollback: string;
}

function interruptChildProcessesOnly(shellPid: number): void {
  if (process.platform === "win32") {
    execFile(
      "powershell.exe",
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `Get-CimInstance Win32_Process -Filter "ParentProcessId=${shellPid}" | ForEach-Object { taskkill /PID $_.ProcessId /T /F | Out-Null }`,
      ],
      { windowsHide: true, timeout: 2500 },
      () => undefined,
    );
    return;
  }
  execFile("pkill", ["-INT", "-P", String(shellPid)], { timeout: 1500 }, () => undefined);
}

function resolveDefaultShell(): { readonly command: string; readonly args: readonly string[]; readonly label: string } {
  if (process.platform === "win32") {
    return {
      command: "powershell.exe",
      args: [
        "-NoLogo",
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-NoExit",
        "-Command",
        "[Console]::InputEncoding = [System.Text.Encoding]::UTF8; [Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
      ],
      label: "PowerShell",
    };
  }
  const sh = process.env["SHELL"] && fs.existsSync(process.env["SHELL"]) ? process.env["SHELL"] : "/bin/sh";
  return {
    command: sh,
    args: ["-i"],
    label: sh,
  };
}

/**
 * Pure Node.js cross-platform interactive shell session manager (zero native
 * C++ addon dependencies) with UTF-8 chunk streaming and full process-tree cleanup.
 */
export class TerminalManager {
  private readonly defaultCwd: string;
  private readonly onData?: (event: TerminalChunkEvent) => void;
  private readonly onExit?: (event: {
    readonly terminalId: string;
    readonly exitCode: number | null;
    readonly signal: string | null;
  }) => void;

  private readonly sessions = new Map<string, ManagedTerminal>();
  private counter = 1;

  constructor(options: TerminalManagerOptions = {}) {
    this.defaultCwd = options.defaultCwd ?? process.cwd();
    this.onData = options.onData;
    this.onExit = options.onExit;
  }

  list(): readonly TerminalSessionInfo[] {
    return [...this.sessions.values()].map((entry) => entry.info);
  }

  create(input: {
    readonly cwd?: string;
    readonly title?: string;
    readonly cols?: number;
    readonly rows?: number;
  } = {}): TerminalSessionInfo {
    const cwd = input.cwd && fs.existsSync(input.cwd) ? input.cwd : this.defaultCwd;
    const cols = Math.max(20, Math.min(400, Math.round(input.cols ?? 100)));
    const rows = Math.max(8, Math.min(120, Math.round(input.rows ?? 28)));
    const shell = resolveDefaultShell();
    const id = `term-${crypto.randomUUID().slice(0, 8)}`;
    const title = input.title?.trim() || `${shell.label} ${this.counter}`;
    this.counter += 1;

    const proc = spawn(shell.command, [...shell.args], {
      cwd,
      env: {
        ...process.env,
        TERM: "xterm-256color",
        COLUMNS: String(cols),
        LINES: String(rows),
      },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    const info: TerminalSessionInfo = {
      id,
      title,
      shell: shell.label,
      cwd,
      status: "running",
      cols,
      rows,
      createdAt: Date.now(),
    };

    const managed: ManagedTerminal = { info, process: proc, scrollback: "" };
    this.sessions.set(id, managed);

    const appendScrollback = (chunk: string): void => {
      managed.scrollback = `${managed.scrollback}${chunk}`;
      if (managed.scrollback.length > MAX_SCROLLBACK_CHARS) {
        managed.scrollback = managed.scrollback.slice(-MAX_SCROLLBACK_CHARS);
      }
    };

    proc.stdout?.setEncoding("utf8");
    proc.stderr?.setEncoding("utf8");

    proc.stdout?.on("data", (chunk: string) => {
      appendScrollback(chunk);
      this.onData?.({
        terminalId: id,
        stream: "stdout",
        data: chunk,
        timestamp: Date.now(),
      });
    });

    proc.stderr?.on("data", (chunk: string) => {
      appendScrollback(chunk);
      this.onData?.({
        terminalId: id,
        stream: "stderr",
        data: chunk,
        timestamp: Date.now(),
      });
    });

    proc.once("error", (err) => {
      managed.info = {
        ...managed.info,
        status: "exited",
        exitCode: 1,
      };
      this.onData?.({
        terminalId: id,
        stream: "system",
        data: `Shell error: ${err.message}\n`,
        timestamp: Date.now(),
      });
      this.onExit?.({ terminalId: id, exitCode: 1, signal: null });
    });

    proc.once("exit", (exitCode, signal) => {
      managed.info = {
        ...managed.info,
        status: "exited",
        ...(exitCode !== null ? { exitCode } : {}),
      };
      this.onExit?.({ terminalId: id, exitCode, signal });
    });

    return info;
  }

  write(terminalId: string, data: string): boolean {
    const entry = this.sessions.get(terminalId);
    if (!entry || entry.info.status !== "running" || !entry.process.stdin || entry.process.stdin.writableEnded) {
      return false;
    }
    if (data === "\u0003") {
      if (entry.process.pid !== undefined) {
        interruptChildProcessesOnly(entry.process.pid);
      }
      this.onData?.({
        terminalId,
        stream: "system",
        data: "^C\n",
        timestamp: Date.now(),
      });
      entry.process.stdin.write("\n", "utf8");
      return true;
    }
    entry.process.stdin.write(data, "utf8");
    return true;
  }

  getScrollback(terminalId: string, maxChars = 12_000): string {
    const entry = this.sessions.get(terminalId);
    if (!entry) return "";
    return entry.scrollback.slice(-maxChars);
  }

  resize(terminalId: string, cols: number, rows: number): boolean {
    const entry = this.sessions.get(terminalId);
    if (!entry) return false;
    entry.info = {
      ...entry.info,
      cols: Math.max(20, Math.min(400, Math.round(cols))),
      rows: Math.max(8, Math.min(120, Math.round(rows))),
    };
    return true;
  }

  kill(terminalId: string): boolean {
    const entry = this.sessions.get(terminalId);
    if (!entry) return false;
    this.sessions.delete(terminalId);
    try {
      entry.process.stdin?.end();
    } catch {
      // Ignore already-closed stdin.
    }
    if (entry.process.pid !== undefined && entry.process.exitCode === null) {
      killProcessTree(entry.process.pid);
    }
    return true;
  }

  killAll(): void {
    for (const id of [...this.sessions.keys()]) {
      this.kill(id);
    }
  }
}
