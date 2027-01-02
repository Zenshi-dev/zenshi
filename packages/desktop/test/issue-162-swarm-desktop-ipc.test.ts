import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { DesktopMainRuntime } from "../src/main/index.js";
import type { SidecarSupervisorOptions } from "../src/main/sidecar.js";
import type { DesktopIpcBus } from "../src/main/ipc-bus.js";
import type { DesktopEvent, SwarmOverviewSnapshot } from "../src/shared/contracts.js";

const engine = vi.hoisted(() => ({
  dir: "", options: undefined as SidecarSupervisorOptions | undefined, request: vi.fn(),
}));
vi.mock("electron", () => ({
  app: {
    setName: vi.fn(), setPath: vi.fn(), setAppUserModelId: vi.fn(), disableHardwareAcceleration: vi.fn(),
    getPath: () => engine.dir || os.tmpdir(), getVersion: () => "0.0.0", getLocale: () => "en-US",
    isPackaged: true, commandLine: { appendSwitch: vi.fn() }, requestSingleInstanceLock: () => false,
    quit: vi.fn(), on: vi.fn(),
  },
  BrowserWindow: vi.fn(), clipboard: {}, dialog: {}, globalShortcut: { unregisterAll: vi.fn() },
  ipcMain: {}, Menu: {}, MenuItem: {}, nativeImage: {}, nativeTheme: {}, net: {},
  Notification: { isSupported: () => false }, powerSaveBlocker: {}, protocol: { registerSchemesAsPrivileged: vi.fn() },
  safeStorage: { isEncryptionAvailable: () => false }, screen: {}, session: {}, shell: {}, Tray: vi.fn(), WebContentsView: vi.fn(),
}));
vi.mock("../src/main/sidecar.js", async (original) => ({
  ...await original<typeof import("../src/main/sidecar.js")>(),
  SidecarSupervisor: class {
    constructor(options: SidecarSupervisorOptions) { engine.options = options; }
    getStatus() { return { state: "ready" }; }
    request = engine.request;
  },
}));

it("routes live updates, board history, refresh and explicit controls to the same chat", async () => {
  engine.dir = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-swarm-ipc-"));
  const runtime = new DesktopMainRuntime();
  const main = runtime as unknown as {
    sessions: Map<string, unknown>; ipcBus: DesktopIpcBus; emitEvent(event: DesktopEvent): void;
  };
  const events: SwarmOverviewSnapshot[] = [];
  vi.spyOn(main, "emitEvent").mockImplementation((ev) => { if (ev.type === "swarm:updated") events.push(ev.payload); });
  const scope = "a".repeat(64);
  const dir = path.join(engine.dir, ".zenshi", "swarm", "sessions", scope);
  const notify = (paused: boolean, pendingCount: number) => engine.options!.onNotification!("swarm.updated", {
    cwd: engine.dir, sessionId: "remote-left", scope, paused, pendingCount,
  });
  engine.request.mockImplementation(async (method: string, params: { swarm?: string }) => {
    if (method === "session.abort") notify(params.swarm === "pause", params.swarm === "pause" ? 2 : 0);
    if (method === "swarm.resume") notify(false, 0);
    return { ok: true, idle: true };
  });
  const invoke = async (method: string, params: object = {}) => {
    const reply = await main.ipcBus.handleRpcInvoke("file:///desktop/index.html", { method, params: { sessionId: "left", ...params } });
    if (!reply.ok) throw new Error(reply.message);
    return reply.data;
  };
  try {
    for (const id of ["left", "right"]) main.sessions.set(id, {
      summary: { id, cwd: engine.dir, status: "working" }, remoteSessionId: `remote-${id}`, messages: [], queuedTurns: [], branches: [],
    });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "members.json"), JSON.stringify({ sessionId: "remote-left", members: [] }));
    const file = path.join(dir, "board.jsonl");
    const records = Array.from({ length: 300 }, (_, i) => JSON.stringify({ seq: i + 1, text: `result-${i} ${"文".repeat(300)}` }));
    fs.writeFileSync(file, records.join("\n") + "\n");
    notify(false, 2);
    expect(events.at(-1)).toMatchObject({ sessionId: "left", paused: false, boardTotal: 300 });
    fs.appendFileSync(file, '{"seq":301,"text":"[done] FINAL-REPORT"}\n');
    notify(false, 2);
    expect(events.at(-1)?.messages.at(-1)?.seq).toBe(301);
    await invoke("session.abort");
    expect(engine.request).toHaveBeenCalledWith("session.abort", { sessionId: "remote-left", swarm: "pause" });
    const paused = await invoke("swarm.getOverview", { cwd: engine.dir }) as SwarmOverviewSnapshot;
    expect(paused).toMatchObject({ paused: true, pendingCount: 2, sessionId: "left", boardTotal: 301 });
    expect(paused.rawFiles?.boardJsonl).toContain("FINAL-REPORT");
    expect(await invoke("swarm.readBoard", { search: "result-0 " })).toMatchObject({ messages: [{ seq: 1 }] });
    await expect(invoke("swarm.resume", { sessionId: "right" })).rejects.toThrow(/paused swarm/);
    expect(await invoke("swarm.resume")).toMatchObject({ sessionId: "left", paused: false });
    expect(engine.request).toHaveBeenCalledWith("swarm.resume", { sessionId: "remote-left" });
    await invoke("session.abort", { discardSwarm: true });
    expect(engine.request).toHaveBeenCalledWith("session.abort", { sessionId: "remote-left", swarm: "discard" });
  } finally {
    main.sessions.clear();
    runtime.shutdownSyncCleanup();
    vi.restoreAllMocks();
    fs.rmSync(engine.dir, { recursive: true, force: true, maxRetries: 3 });
  }
});
