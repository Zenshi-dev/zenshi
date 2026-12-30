import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

export interface DetectedDevServer {
  readonly id: string;
  readonly name: string;
  readonly port: number;
  readonly url: string;
  readonly status: "running" | "starting" | "stopped";
  readonly source: "launch-config" | "package-script" | "listening-port";
  readonly command?: string;
  readonly managed?: boolean;
  readonly recentLogs?: readonly string[];
}

interface LaunchServerSpec {
  readonly id: string;
  readonly name: string;
  readonly command: string;
  readonly port: number;
}

interface ManagedServerProcess {
  readonly id: string;
  readonly name: string;
  readonly cwd: string;
  readonly command: string;
  port: number;
  readonly child: ChildProcess;
  readonly startedAt: number;
  readonly logs: string[];
}

const COMMON_DEV_PORTS = [3000, 5173, 5174, 4173, 4321, 8080, 8000, 8787, 3001, 4000] as const;

const SCRIPT_PORT_HINT_RE = /(?:--port|-p|PORT=)\s*(\d{3,5})/i;
const STDOUT_URL_RE = /https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):(\d{2,5})(?:\/[^\s]*)?/i;

function probeTcpPort(port: number, timeoutMs = 140): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const socket = new net.Socket();
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
    try {
      socket.connect(port, "127.0.0.1");
    } catch {
      finish(false);
    }
  });
}

function inferPortForScript(scriptName: string, scriptBody: string): number {
  const explicit = SCRIPT_PORT_HINT_RE.exec(scriptBody);
  if (explicit?.[1]) {
    const n = Number.parseInt(explicit[1], 10);
    if (n >= 80 && n <= 65535) return n;
  }
  const lower = `${scriptName} ${scriptBody}`.toLowerCase();
  if (lower.includes("vite") && lower.includes("preview")) return 4173;
  if (lower.includes("vite") || lower.includes("svelte") || lower.includes("nuxt")) return 5173;
  if (lower.includes("astro")) return 4321;
  if (lower.includes("wrangler")) return 8787;
  if (lower.includes("uvicorn") || lower.includes("django") || lower.includes("mkdocs")) return 8000;
  if (lower.includes("webpack") || lower.includes("vue-cli")) return 8080;
  return 3000;
}

function detectPackageManagerCmd(cwd: string): string {
  if (fs.existsSync(path.join(cwd, "pnpm-lock.yaml"))) return "pnpm";
  if (fs.existsSync(path.join(cwd, "yarn.lock"))) return "yarn";
  if (fs.existsSync(path.join(cwd, "bun.lockb")) || fs.existsSync(path.join(cwd, "bun.lock"))) {
    return "bun";
  }
  return "npm";
}

function readWorkspaceLaunchSpecs(cwd: string | undefined): LaunchServerSpec[] {
  if (!cwd || !fs.existsSync(cwd)) return [];
  const specs: LaunchServerSpec[] = [];
  const seenIds = new Set<string>();

  // 1. Check `.zenshi/launch.json`
  const launchFile = path.join(cwd, ".zenshi", "launch.json");
  if (fs.existsSync(launchFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(launchFile, "utf8")) as Record<string, unknown>;
      const rawList = Array.isArray(parsed["configurations"])
        ? parsed["configurations"]
        : Array.isArray(parsed["servers"])
          ? parsed["servers"]
          : [];
      for (const item of rawList) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const name = typeof rec["name"] === "string" ? rec["name"].trim() : "";
        const runtimeExec = typeof rec["runtimeExecutable"] === "string" ? rec["runtimeExecutable"].trim() : "";
        const runtimeArgs = Array.isArray(rec["runtimeArgs"])
          ? rec["runtimeArgs"].filter((a): a is string => typeof a === "string").join(" ")
          : "";
        const command =
          typeof rec["command"] === "string" && rec["command"].trim()
            ? rec["command"].trim()
            : [runtimeExec, runtimeArgs].filter(Boolean).join(" ").trim();
        const port =
          typeof rec["port"] === "number" && rec["port"] >= 80 && rec["port"] <= 65535
            ? Math.floor(rec["port"])
            : inferPortForScript(name, command);
        if (!name || !command) continue;
        const id = `launch:${name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-")}`;
        if (seenIds.has(id)) continue;
        seenIds.add(id);
        specs.push({ id, name, command, port });
      }
    } catch {
      // Ignore malformed launch.json
    }
  }

  // 2. Check `package.json` dev/start/preview/serve scripts
  const pkgPath = path.join(cwd, "package.json");
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as Record<string, unknown>;
      const scripts =
        pkg["scripts"] && typeof pkg["scripts"] === "object"
          ? (pkg["scripts"] as Record<string, unknown>)
          : {};
      const pm = detectPackageManagerCmd(cwd);
      const candidates = ["dev", "start", "preview", "serve", "web"] as const;
      for (const key of candidates) {
        const body = scripts[key];
        if (typeof body !== "string" || !body.trim()) continue;
        // Skip pure electron/tsc/node CLI build scripts that aren't web servers unless dev/preview/serve
        if (key === "start" && /\b(?:tsc|vitest|jest)\b/.test(body)) continue;
        const id = `script:${key}`;
        if (seenIds.has(id)) continue;
        seenIds.add(id);
        const runCmd = pm === "npm" ? `npm run ${key}` : `${pm} ${key}`;
        specs.push({
          id,
          name: `${pkg["name"] && typeof pkg["name"] === "string" ? `${String(pkg["name"]).split("/").pop()} · ` : ""}${key}`,
          command: runCmd,
          port: inferPortForScript(key, body),
        });
      }
    } catch {
      // Ignore malformed package.json
    }
  }

  return specs.slice(0, 6);
}

export class DevServerManager {
  private readonly managed = new Map<string, ManagedServerProcess>();

  async detectServers(cwd?: string): Promise<readonly DetectedDevServer[]> {
    const specs = readWorkspaceLaunchSpecs(cwd);
    const portsToProbe = new Set<number>(COMMON_DEV_PORTS);
    for (const s of specs) portsToProbe.add(s.port);
    for (const m of this.managed.values()) portsToProbe.add(m.port);

    const portList = [...portsToProbe];
    const probeResults = await Promise.all(
      portList.map(async (port) => ({ port, alive: await probeTcpPort(port) })),
    );
    const alivePorts = new Set<number>(
      probeResults.filter((r) => r.alive).map((r) => r.port),
    );

    const out: DetectedDevServer[] = [];
    const coveredPorts = new Set<number>();

    for (const spec of specs) {
      const proc = this.managed.get(spec.id);
      const effectivePort = proc?.port ?? spec.port;
      coveredPorts.add(effectivePort);
      const isListening = alivePorts.has(effectivePort);
      const status: DetectedDevServer["status"] = isListening
        ? "running"
        : proc
          ? "starting"
          : "stopped";
      out.push({
        id: spec.id,
        name: spec.name,
        port: effectivePort,
        url: `http://localhost:${effectivePort}`,
        status,
        source: spec.id.startsWith("launch:") ? "launch-config" : "package-script",
        command: spec.command,
        managed: Boolean(proc),
        ...(proc ? { recentLogs: proc.logs.slice(-40) } : {}),
      });
    }

    // Include any other managed processes not in current specs
    for (const proc of this.managed.values()) {
      if (out.some((item) => item.id === proc.id)) continue;
      coveredPorts.add(proc.port);
      out.push({
        id: proc.id,
        name: proc.name,
        port: proc.port,
        url: `http://localhost:${proc.port}`,
        status: alivePorts.has(proc.port) ? "running" : "starting",
        source: "package-script",
        command: proc.command,
        managed: true,
        recentLogs: proc.logs.slice(-40),
      });
    }

    // Surface any live unmanaged localhost servers listening on common dev ports!
    for (const port of COMMON_DEV_PORTS) {
      if (coveredPorts.has(port) || !alivePorts.has(port)) continue;
      out.push({
        id: `port:${port}`,
        name: `localhost:${port}`,
        port,
        url: `http://localhost:${port}`,
        status: "running",
        source: "listening-port",
        managed: false,
      });
    }

    // Sort running servers first
    return out.sort((a, b) => {
      const rank = (s: DetectedDevServer["status"]) =>
        s === "running" ? 0 : s === "starting" ? 1 : 2;
      return rank(a.status) - rank(b.status) || a.port - b.port;
    });
  }

  async toggleServer(input: {
    readonly id: string;
    readonly action: "start" | "stop";
    readonly cwd?: string;
  }): Promise<{
    readonly ok: boolean;
    readonly server?: DetectedDevServer;
    readonly servers: readonly DetectedDevServer[];
  }> {
    const workDir = input.cwd && fs.existsSync(input.cwd) ? path.resolve(input.cwd) : process.cwd();

    if (input.action === "stop") {
      const proc = this.managed.get(input.id);
      if (proc && path.resolve(proc.cwd) === workDir) {
        this.killManagedProcess(proc);
        this.managed.delete(input.id);
      }
      const servers = await this.detectServers(workDir);
      return { ok: true, servers };
    }

    const specs = readWorkspaceLaunchSpecs(workDir);
    const spec = specs.find((s) => s.id === input.id);
    if (!spec) {
      const servers = await this.detectServers(workDir);
      return { ok: false, servers };
    }

    const existing = this.managed.get(spec.id);
    if (existing && path.resolve(existing.cwd) === workDir) {
      this.killManagedProcess(existing);
      this.managed.delete(spec.id);
    }

    const child = spawn(spec.command, {
      cwd: workDir,
      shell: true,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const record: ManagedServerProcess = {
      id: spec.id,
      name: spec.name,
      cwd: workDir,
      command: spec.command,
      port: spec.port,
      child,
      startedAt: Date.now(),
      logs: [],
    };

    const appendLog = (chunk: Buffer): void => {
      const text = chunk.toString("utf8");
      for (const rawLine of text.split(/\r?\n/)) {
        const clean = rawLine.replace(/\x1b\[[0-9;]*m/g, "").trim();
        if (!clean) continue;
        record.logs.push(clean.slice(0, 300));
        if (record.logs.length > 120) record.logs.shift();
        const urlMatch = STDOUT_URL_RE.exec(clean);
        if (urlMatch?.[1]) {
          const parsedPort = Number.parseInt(urlMatch[1], 10);
          if (parsedPort >= 80 && parsedPort <= 65535) {
            record.port = parsedPort;
          }
        }
      }
    };

    child.stdout?.on("data", appendLog);
    child.stderr?.on("data", appendLog);
    child.once("exit", () => {
      if (this.managed.get(spec.id) === record) {
        this.managed.delete(spec.id);
      }
    });

    this.managed.set(spec.id, record);

    // Wait up to 1.6s for fast dev servers (Vite/Bun) to bind TCP port
    for (let attempt = 0; attempt < 8; attempt += 1) {
      await new Promise((r) => setTimeout(r, 200));
      if (await probeTcpPort(record.port)) break;
    }

    const servers = await this.detectServers(workDir);
    const matched = servers.find((s) => s.id === spec.id);
    return {
      ok: true,
      ...(matched ? { server: matched } : {}),
      servers,
    };
  }

  private killManagedProcess(proc: ManagedServerProcess): void {
    const pid = proc.child.pid;
    if (!pid) return;
    try {
      if (process.platform === "win32") {
        spawn("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
          windowsHide: true,
          stdio: "ignore",
        });
      } else {
        proc.child.kill("SIGTERM");
      }
    } catch {
      // Ignore already exited child
    }
  }

  dispose(): void {
    for (const proc of this.managed.values()) {
      this.killManagedProcess(proc);
    }
    this.managed.clear();
  }
}
