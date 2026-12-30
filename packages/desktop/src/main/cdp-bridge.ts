import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { BrowserConsoleEntry } from "../shared/contracts.js";

export interface CdpTargetInfo {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly type: string;
  readonly webSocketDebuggerUrl?: string;
}

export interface CdpVersionInfo {
  readonly Browser?: string;
  readonly webSocketDebuggerUrl?: string;
}

function findInstalledSystemChromiumExecutable(): string | null {
  if (process.platform === "win32") {
    const pf = process.env["ProgramFiles"] ?? "C:\\Program Files";
    const pfx86 = process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
    const localApp = process.env["LOCALAPPDATA"] ?? "";
    const candidates = [
      path.join(pf, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(pfx86, "Google", "Chrome", "Application", "chrome.exe"),
      ...(localApp ? [path.join(localApp, "Google", "Chrome", "Application", "chrome.exe")] : []),
      path.join(pfx86, "Microsoft", "Edge", "Application", "msedge.exe"),
      path.join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
      ...(localApp ? [path.join(localApp, "Microsoft", "Edge", "Application", "msedge.exe")] : []),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return null;
  }

  if (process.platform === "darwin") {
    const candidates = [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return null;
  }

  const linuxCandidates = [
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/microsoft-edge",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ];
  for (const c of linuxCandidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function allocateFreeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function fetchJsonDirect<T>(url: string, method = "GET", timeoutMs = 2_500): Promise<T> {
  const parsed = new URL(url);
  if (parsed.protocol === "http:") {
    return new Promise<T>((resolve, reject) => {
      const req = http.request(
        {
          hostname: parsed.hostname,
          port: parsed.port || 80,
          path: `${parsed.pathname}${parsed.search}`,
          method,
          agent: false,
          timeout: timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => {
            const status = res.statusCode ?? 0;
            const body = Buffer.concat(chunks).toString("utf8");
            if (status < 200 || status >= 300) {
              reject(new Error(`CDP HTTP ${status} from ${url}`));
              return;
            }
            try {
              resolve(JSON.parse(body) as T);
            } catch (err) {
              reject(err instanceof Error ? err : new Error(String(err)));
            }
          });
        },
      );
      req.on("timeout", () => {
        req.destroy(new Error(`CDP HTTP timeout after ${timeoutMs}ms: ${url}`));
      });
      req.on("error", reject);
      req.end();
    });
  }

  const res = await fetch(url, {
    method,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`CDP HTTP ${res.status} from ${url}`);
  }
  return (await res.json()) as T;
}

interface PendingCdpCommand {
  readonly resolve: (val: Record<string, unknown>) => void;
  readonly reject: (err: Error) => void;
  readonly timer: NodeJS.Timeout;
}

/**
 * Single CDP page target session backed by native Node 24 WebSocket.
 * Automatically intercepts JS alert/confirm/prompt dialogs so evaluation never deadlocks.
 */
export class CdpPageSession {
  private ws: WebSocket | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingCdpCommand>();
  public url = "about:blank";
  public title = "CDP Tab";
  public readonly consoleEntries: BrowserConsoleEntry[] = [];

  constructor(
    public readonly targetId: string,
    private readonly wsUrl: string,
    private readonly onNavigateOrLoad?: () => void,
  ) {}

  async connect(width: number, height: number, mobile: boolean): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return;

    await new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(this.wsUrl);
      const connectTimer = setTimeout(() => {
        try {
          socket.close();
        } catch {
          // Ignore
        }
        reject(new Error(`CDP WebSocket connect timed out: ${this.wsUrl}`));
      }, 6_000);
      connectTimer.unref();

      socket.addEventListener("open", () => {
        clearTimeout(connectTimer);
        this.ws = socket;
        resolve();
      });

      socket.addEventListener("error", () => {
        clearTimeout(connectTimer);
        reject(new Error(`CDP WebSocket connection failed: ${this.wsUrl}`));
      });

      socket.addEventListener("message", (ev) => {
        const text = typeof ev.data === "string" ? ev.data : String(ev.data ?? "");
        if (!text) return;
        try {
          const msg = JSON.parse(text) as {
            id?: number;
            method?: string;
            params?: Record<string, unknown>;
            result?: Record<string, unknown>;
            error?: { message?: string };
          };

          if (typeof msg.id === "number") {
            const slot = this.pending.get(msg.id);
            if (slot) {
              this.pending.delete(msg.id);
              clearTimeout(slot.timer);
              if (msg.error) {
                slot.reject(new Error(msg.error.message ?? "CDP command error"));
              } else {
                slot.resolve(msg.result ?? {});
              }
            }
            return;
          }

          if (msg.method === "Page.javascriptDialogOpening" && msg.params) {
            const dlgType = String(msg.params["type"] ?? "alert");
            const dlgMsg = String(msg.params["message"] ?? "").slice(0, 240);
            this.pushConsole("warn", `[dialog:${dlgType}] ${dlgMsg}`);
            void this.send("Page.handleJavaScriptDialog", { accept: true }).catch(() => undefined);
            return;
          }

          if (msg.method === "Runtime.consoleAPICalled" && msg.params) {
            const cType = String(msg.params["type"] ?? "log");
            const args = Array.isArray(msg.params["args"]) ? msg.params["args"] : [];
            const rendered = args
              .map((a) => {
                if (a && typeof a === "object") {
                  const rec = a as Record<string, unknown>;
                  return String(rec["value"] ?? rec["description"] ?? "");
                }
                return String(a ?? "");
              })
              .filter(Boolean)
              .join(" ");
            if (rendered) {
              const lvl: BrowserConsoleEntry["level"] =
                cType === "error" ? "error" : cType === "warning" ? "warn" : "info";
              this.pushConsole(lvl, rendered);
            }
            return;
          }

          if (msg.method === "Runtime.exceptionThrown" && msg.params) {
            const details = (msg.params["exceptionDetails"] ?? {}) as Record<string, unknown>;
            this.pushConsole("error", String(details["text"] ?? "Uncaught exception"));
            return;
          }

          if (msg.method === "Page.loadEventFired" || msg.method === "Page.frameNavigated") {
            if (msg.method === "Page.frameNavigated" && msg.params) {
              const frame = (msg.params["frame"] ?? {}) as Record<string, unknown>;
              if (!frame["parentId"] && typeof frame["url"] === "string") {
                this.url = frame["url"];
              }
            }
            this.onNavigateOrLoad?.();
          }
        } catch {
          // Ignore malformed CDP event
        }
      });

      socket.addEventListener("close", () => {
        if (this.ws === socket) {
          this.ws = null;
        }
        for (const [id, slot] of this.pending.entries()) {
          this.pending.delete(id);
          clearTimeout(slot.timer);
          slot.reject(new Error("CDP WebSocket closed"));
        }
      });
    });

    await this.send("Page.enable", {});
    await this.send("Runtime.enable", {});
    await this.setViewport(width, height, mobile);
  }

  private pushConsole(level: BrowserConsoleEntry["level"], message: string): void {
    this.consoleEntries.push({
      level,
      message: message.slice(0, 400),
      timestamp: Date.now(),
    });
    if (this.consoleEntries.length > 80) {
      this.consoleEntries.splice(0, this.consoleEntries.length - 80);
    }
  }

  send(
    method: string,
    params: Readonly<Record<string, unknown>> = {},
    timeoutMs = 10_000,
  ): Promise<Record<string, unknown>> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("CDP WebSocket is not connected."));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws!.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async setViewport(width: number, height: number, mobile: boolean): Promise<void> {
    await this.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile,
    }).catch(() => undefined);
  }

  async navigate(url: string): Promise<void> {
    this.url = url;
    await this.send("Page.navigate", { url }, 12_000);
    await new Promise((r) => setTimeout(r, 220));
  }

  async evaluate<T>(expression: string): Promise<T | null> {
    const res = await this.send(
      "Runtime.evaluate",
      {
        expression,
        returnByValue: true,
        awaitPromise: true,
      },
      8_000,
    );
    const resultObj = (res["result"] ?? {}) as Record<string, unknown>;
    return (resultObj["value"] as T | undefined) ?? null;
  }

  async refreshMeta(): Promise<void> {
    const meta = await this.evaluate<{ url: string; title: string }>(
      `({ url: location.href, title: document.title })`,
    ).catch(() => null);
    if (meta) {
      if (meta.url) this.url = meta.url;
      if (meta.title) this.title = meta.title;
    }
  }

  async dispatchClick(x: number, y: number): Promise<void> {
    const rx = Math.round(x);
    const ry = Math.round(y);
    await this.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: rx,
      y: ry,
    });
    await this.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: rx,
      y: ry,
      button: "left",
      clickCount: 1,
    });
    await this.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: rx,
      y: ry,
      button: "left",
      clickCount: 1,
    });
  }

  async dispatchKey(key: string): Promise<void> {
    const k = key.trim() || "Enter";
    await this.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: k,
      text: k.length === 1 ? k : undefined,
    });
    await this.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: k,
    });
  }

  async captureScreenshotDataUrl(): Promise<string | null> {
    const res = await this.send("Page.captureScreenshot", { format: "png" }, 8_000);
    const b64 = typeof res["data"] === "string" ? res["data"] : "";
    return b64 ? `data:image/png;base64,${b64}` : null;
  }

  close(): void {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore
      }
      this.ws = null;
    }
  }
}

/**
 * Manages connection to an external or auto-launched real Chrome/Edge instance via CDP.
 */
export class CdpBrowserBridge {
  private httpBaseUrl: string | null = null;
  private browserName: string | undefined;
  private spawnedBrowser: ChildProcess | null = null;
  private readonly sessions = new Map<string, CdpPageSession>();

  constructor(private readonly userDataDir?: string) {}

  get endpoint(): string | undefined {
    return this.httpBaseUrl ?? undefined;
  }

  get connectedBrowserName(): string | undefined {
    return this.browserName;
  }

  async ensureConnected(explicitEndpoint?: string): Promise<string> {
    if (explicitEndpoint && explicitEndpoint.trim()) {
      const normalized = explicitEndpoint.trim().replace(/\/+$/, "");
      const ver = await fetchJsonDirect<CdpVersionInfo>(`${normalized}/json/version`);
      this.httpBaseUrl = normalized;
      this.browserName = ver.Browser ?? "Chromium (CDP)";
      return normalized;
    }

    if (this.httpBaseUrl) {
      try {
        await fetchJsonDirect<CdpVersionInfo>(`${this.httpBaseUrl}/json/version`, "GET", 1_500);
        return this.httpBaseUrl;
      } catch {
        this.httpBaseUrl = null;
      }
    }

    // 1. Probe standard user Chrome/Edge remote-debugging port 9222 if already open
    try {
      const ver = await fetchJsonDirect<CdpVersionInfo>(
        "http://127.0.0.1:9222/json/version",
        "GET",
        1_200,
      );
      this.httpBaseUrl = "http://127.0.0.1:9222";
      this.browserName = ver.Browser ?? "Chrome/Edge (:9222)";
      return this.httpBaseUrl;
    } catch {
      // Not open on 9222; auto-launch installed Chrome/Edge
    }

    // 2. Auto-launch installed Chrome or Microsoft Edge with dedicated CDP profile
    const exe = findInstalledSystemChromiumExecutable();
    if (!exe) {
      throw new Error(
        "No local Chrome/Edge found and port 9222 is not active. Launch Chrome/Edge with --remote-debugging-port=9222 or install Chrome/Edge.",
      );
    }

    const port = await allocateFreeLoopbackPort();
    const profileDir = path.join(
      this.userDataDir ?? path.join(os.tmpdir(), "zenshi-cdp"),
      "cdp-browser-profile",
    );
    fs.mkdirSync(profileDir, { recursive: true });

    const visible = process.env["ZENSHI_CDP_VISIBLE"] === "1";
    const launchArgs = [
      `--remote-debugging-port=${port}`,
      "--remote-debugging-address=127.0.0.1",
      `--user-data-dir=${profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-sync",
      ...(visible ? [] : ["--headless=new"]),
      "about:blank",
    ];

    const child = spawn(exe, launchArgs, {
      stdio: "ignore",
      windowsHide: !visible,
    });
    child.unref();
    this.spawnedBrowser = child;

    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 40; i += 1) {
      try {
        const ver = await fetchJsonDirect<CdpVersionInfo>(`${base}/json/version`, "GET", 1_000);
        this.httpBaseUrl = base;
        this.browserName = ver.Browser ?? path.basename(exe);
        return base;
      } catch {
        await new Promise((r) => setTimeout(r, 150));
      }
    }

    throw new Error(`Timed out waiting for ${path.basename(exe)} CDP endpoint on ${base}`);
  }

  async openTab(
    initialUrl: string,
    width: number,
    height: number,
    mobile: boolean,
    onLoad?: () => void,
  ): Promise<CdpPageSession> {
    const base = await this.ensureConnected();
    const encoded = encodeURIComponent(initialUrl || "about:blank");
    let target: CdpTargetInfo | undefined;
    try {
      target = await fetchJsonDirect<CdpTargetInfo>(`${base}/json/new?${encoded}`, "PUT", 4_000);
    } catch {
      const list = await fetchJsonDirect<CdpTargetInfo[]>(`${base}/json/list`, "GET", 3_000);
      target = list.find((t) => t.type === "page" && Boolean(t.webSocketDebuggerUrl));
    }
    if (!target || !target.webSocketDebuggerUrl) {
      throw new Error("CDP endpoint did not return a debuggable page target.");
    }

    const sess = new CdpPageSession(target.id, target.webSocketDebuggerUrl, onLoad);
    sess.url = target.url || initialUrl;
    sess.title = target.title || initialUrl;
    await sess.connect(width, height, mobile);
    if (initialUrl && initialUrl !== "about:blank" && target.url !== initialUrl) {
      await sess.navigate(initialUrl);
    }
    this.sessions.set(target.id, sess);
    return sess;
  }

  async closeTab(targetId: string): Promise<void> {
    const sess = this.sessions.get(targetId);
    if (sess) {
      sess.close();
      this.sessions.delete(targetId);
    }
    if (this.httpBaseUrl) {
      await fetch(`${this.httpBaseUrl}/json/close/${targetId}`, {
        signal: AbortSignal.timeout(1_500),
      }).catch(() => undefined);
    }
  }

  dispose(): void {
    for (const sess of this.sessions.values()) {
      sess.close();
    }
    this.sessions.clear();
    if (this.spawnedBrowser) {
      const pid = this.spawnedBrowser.pid;
      if (process.platform === "win32" && typeof pid === "number" && pid > 0) {
        try {
          spawnSync("taskkill.exe", ["/T", "/F", "/PID", String(pid)], {
            stdio: "ignore",
            windowsHide: true,
          });
        } catch {
          // Ignore
        }
      } else if (!this.spawnedBrowser.killed) {
        try {
          this.spawnedBrowser.kill();
        } catch {
          // Ignore
        }
      }
      this.spawnedBrowser = null;
    }
    this.httpBaseUrl = null;
  }
}
