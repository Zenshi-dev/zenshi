import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { DesktopMainRuntime } from "../src/main/index.js";
import { MemberRosterStore } from "../../../bundles/swarm/src/members.js";
import { PlanStateStore } from "../../../bundles/swarm/src/plan-state.js";
import { saveRuntimeSnapshot } from "../../../bundles/swarm/src/snapshot.js";
import { swarmScope } from "../src/main/swarm-snapshot.js";
import type { DesktopRpcMap, DesktopRpcMethod } from "../src/shared/contracts.js";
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

it.each([true, false])("#202 keeps forked histories, settings and queues isolated after restart, project=%s", async (project) => {
  engine.dir = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-swarm-fork-"));
  engine.request.mockReset();
  let runtime: DesktopMainRuntime;
  function launch() {
    runtime = new DesktopMainRuntime();
    const main = runtime as unknown as { ipcBus: DesktopIpcBus; sessions: Map<string, { remoteSessionId?: string }> };
    return { main, call: async <M extends DesktopRpcMethod>(method: M, params: DesktopRpcMap[M]["params"]) => {
      const reply = await main.ipcBus.handleRpcInvoke("file:///desktop/index.html", { method, params });
      if (!reply.ok) throw new Error(reply.message);
      return reply.data as DesktopRpcMap[M]["result"];
    } };
  }
  const dir = (s: { cwd: string; id: string }) => path.join(s.cwd, ".zenshi", "swarm", "sessions", swarmScope(s.id));
  try {
    const { main, call } = launch();
    const ws = project ? await call("projects.open", { path: engine.dir }) : undefined;
    const parent = (await call("session.create", { projectId: ws?.id, title: "Original" })).summary;
    const src = dir(parent);
    const roster = new MemberRosterStore(path.join(src, "members.json"));
    await roster.init("Review", parent.id);
    await roster.upsertMember({ name: "review", state: "working", model: "model/one", modelSource: "fixed",
      workspaceMode: "inherit", workspacePath: parent.cwd, brief: "active" });
    await new PlanStateStore(path.join(src, "plan.json")).init({ title: "First plan", line: "Review" }, parent.id);
    await saveRuntimeSnapshot(src, { schemaVersion: 1, sessionId: parent.id, paused: false, pausedWorkers: [], blocked: [],
      frozen: [{ name: "review", brief: "active" }], reservations: [], pendingCount: 1, nextAssignmentOrder: 2,
      pending: [{ target: "review", candidates: ["review"], brief: "queued", order: 1, caller: "coordinator" }], seenAssignments: [] });
    fs.writeFileSync(path.join(src, "board.jsonl"), '{"seq":1,"agent":"review","text":"initial report"}\n');
    fs.mkdirSync(path.join(src, "workers"));
    const history = path.join("workers", `${swarmScope("review")}.json`);
    fs.writeFileSync(path.join(src, history), JSON.stringify({ text: "saved history" }));
    main.sessions.get(parent.id)!.remoteSessionId = "remote-parent";
    engine.request.mockImplementation(async (method) => method === "swarm.captureSnapshot"
      ? { ok: true, scope: swarmScope(parent.id) } : { ok: true });
    const child = (await call("session.duplicate", { sessionId: parent.id })).summary;
    expect(engine.request).toHaveBeenCalledWith("swarm.captureSnapshot", { sessionId: "remote-parent", sourceOwnerId: parent.id });
    expect(child.cwd === parent.cwd).toBe(project);
    expect(dir(child)).not.toBe(src);
    const get = (id: string) => call("swarm.getOverview", { sessionId: id, cwd: engine.dir });
    expect(await get(child.id)).toMatchObject({ sessionId: child.id, goal: "First plan", paused: true, active: false,
      pendingCount: 1, members: [{ name: "review", state: "frozen", model: "model/one" }] });
    expect(await get(parent.id)).toMatchObject({ sessionId: parent.id, active: true, members: [{ state: "working" }] });
    expect(JSON.parse(fs.readFileSync(path.join(dir(child), "members.json"), "utf8")).members.review.workspacePath).toBe(child.cwd);
    fs.appendFileSync(path.join(src, "board.jsonl"), '{"seq":2,"agent":"review","text":"parent only"}\n');
    fs.writeFileSync(path.join(src, history), "changed");
    expect(fs.readFileSync(path.join(dir(child), history), "utf8")).toContain("saved history");
    const update = new MemberRosterStore(path.join(dir(child), "members.json"));
    await update.updateState("review", "frozen", { model: "model/two" });
    expect((await get(parent.id)).members[0]!.model).toBe("model/one");
    runtime!.shutdownSyncCleanup();
    const next = launch();
    const saved = await next.call("swarm.getOverview", { sessionId: child.id });
    expect(saved).toMatchObject({ paused: true, pendingCount: 1, members: [{ state: "frozen", model: "model/two" }] });
    expect((await next.call("swarm.readBoard", { sessionId: child.id })).messages.map((post) => post.text)).toEqual(["initial report"]);
    expect((await next.call("swarm.readBoard", { sessionId: parent.id })).messages).toHaveLength(2);
    const sibling = (await next.call("session.create", { projectId: ws?.id, title: "Unrelated" })).summary;
    expect((await next.call("swarm.getOverview", { sessionId: sibling.id })).members).toEqual([]);
    expect((await next.call("swarm.readBoard", { sessionId: sibling.id })).messages).toEqual([]);
    // A partial or foreign snapshot cannot become this chat's data or block ordinary navigation.
    fs.mkdirSync(dir(sibling), { recursive: true });
    fs.writeFileSync(path.join(dir(sibling), "members.json"), JSON.stringify({ sessionId: parent.id, members: {} }));
    expect((await next.call("swarm.getOverview", { sessionId: sibling.id })).members).toEqual([]);
    await expect(next.call("session.duplicate", { sessionId: sibling.id })).rejects.toThrow(/owner/);
    expect((await next.call("session.get", { sessionId: sibling.id })).summary.title).toBe("Unrelated");
    expect(engine.request.mock.calls.some(([method]) => method === "swarm.resume")).toBe(false);
    next.main.sessions.get(child.id)!.remoteSessionId = "remote-child";
    engine.request.mockResolvedValueOnce({ ok: false });
    await expect(next.call("swarm.discard", { sessionId: child.id })).rejects.toThrow(/confirm/);
    expect(engine.request).toHaveBeenCalledWith("swarm.discard", { sessionId: "remote-child" });
    expect(engine.request).not.toHaveBeenCalledWith("session.abort", expect.anything());
  } finally {
    runtime!?.shutdownSyncCleanup();
    vi.restoreAllMocks();
    fs.rmSync(engine.dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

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
