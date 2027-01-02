import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DesktopMainRuntime } from "../src/main/index.js";
import { createDefaultSettings, WorkspaceService } from "../src/main/workspace-service.js";
import type { SidecarSupervisorOptions } from "../src/main/sidecar.js";
import type { DesktopIpcBus } from "../src/main/ipc-bus.js";
import type { PeerSnapshot, PeerCommand } from "../src/shared/peer-messages.js";

const fixture = vi.hoisted(() => ({
  dir: "", options: undefined as SidecarSupervisorOptions | undefined,
  request: vi.fn(), ready: false,
}));
vi.mock("electron", async () => ({
  app: {
    setName: vi.fn(), setPath: vi.fn(), setAppUserModelId: vi.fn(), disableHardwareAcceleration: vi.fn(),
    getPath: () => fixture.dir || os.tmpdir(), getVersion: () => "0.1.44", getLocale: () => "en-US",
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
    constructor(options: SidecarSupervisorOptions) { fixture.options = options; }
    getStatus() { return { state: fixture.ready ? "ready" : "stopped" }; }
    request = fixture.request;
  },
}));

const runtimes: DesktopMainRuntime[] = [];
function launch() {
  const runtime = new DesktopMainRuntime();
  runtimes.push(runtime);
  const { ipcBus } = runtime as unknown as { ipcBus: DesktopIpcBus };
  const call = async (method: string, params: object) => {
    const res = await ipcBus.handleRpcInvoke("file:///desktop/index.html", { method, params });
    if (!res.ok) throw new Error(res.message);
    return res.data;
  };
  const manage = (cmd: PeerCommand) => call("peer.manage", cmd) as Promise<PeerSnapshot>;
  return { runtime, call, manage };
}

beforeEach(() => {
  fixture.dir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-desktop-peers-"));
  const state = path.join(fixture.dir, "zenshi-state");
  fs.mkdirSync(state);
  const settings = createDefaultSettings();
  fs.writeFileSync(path.join(state, "settings.json"), JSON.stringify({
    ...settings, appearance: { ...settings.appearance, desktopNotifications: false },
    execution: { ...settings.execution, policy: "always-proceed" },
    routing: { ...settings.routing, activeGroupId: "group/demo", groups: [{ id: "group/demo", label: "Demo", strategy: "sequential", endpointIds: ["demo"] }],
      endpoints: [{ id: "demo", model: "mock", label: "Demo", baseUrl: "http://localhost", enabled: true, billing: "local", dialect: "openai-chat" }] },
  }));
  fixture.ready = false;
  fixture.request.mockReset();
});
afterEach(() => {
  for (const r of runtimes.splice(0)) r.shutdownSyncCleanup();
  fs.rmSync(fixture.dir, { recursive: true, force: true });
});

async function send() {
  const ctx = launch();
  const other = await ctx.call("session.create", { title: "Team" }) as { summary: { id: string } };
  const to = other.summary.id;
  const response = await ctx.manage({
    action: "send", requestId: "first", sessionId: "sess-main", to, kind: "task", confirmTask: true, message: "Review @conversation:sess-main",
  });
  return { ...ctx, to, id: response.messages[0]!.id };
}

describe("Archive selection and pending questions", () => {
  it("#214 moves off the last archived chat, persists the selection and deletes only the confirmed row", async () => {
    const state = path.join(fixture.dir, "zenshi-state");
    const project = { id: "one", name: "Demo", path: fixture.dir, worktrees: [], lastOpenedAt: 1 };
    fs.writeFileSync(path.join(state, "projects.json"), JSON.stringify([project]));
    const summary = { id: "only", title: "Old notes", cwd: fixture.dir, projectId: "one", model: "mock",
      groupId: "group/demo", pinned: false, archived: false, status: "idle", unreadCount: 0, updatedAt: 1,
      messageCount: 1, leafId: "user", branchCount: 1, contextUsedTokens: 0, estimatedCostUsd: 0 };
    fs.writeFileSync(path.join(state, "sessions-index.json"), JSON.stringify({ schemaVersion: 1, activeSessionId: "only",
      sessions: [{ summary, messages: [{ id: "user", parentId: null, role: "user", createdAt: 1, content: "text" }], queuedTurns: [], branches: [] }] }));
    const first = launch();
    const outcome = await first.call("projects.archiveAllSessions", { projectId: "one" }) as { nextSessionId: string };
    expect(outcome).toMatchObject({ archivedCount: 1, archivedIds: ["only"], nextSessionId: expect.any(String) });
    expect(outcome.nextSessionId).not.toBe("only");
    first.runtime.shutdownSyncCleanup(); runtimes.pop();
    const { call } = launch();
    const rows = await call("session.list", {}) as Array<typeof summary>;
    expect(rows).toHaveLength(2);
    const selected = rows.find((r) => r.id === "only")!;
    expect(selected).toMatchObject({ archived: true, messageCount: 1 });
    expect(await call("quickEntry.target", {})).toMatchObject({ sessionId: outcome.nextSessionId });
    const remove = (row: typeof summary) => call("session.manage", { projectId: row.projectId, cwd: row.cwd,
      archived: true, action: "delete", selected: [row], emptyOnly: false });
    expect(await remove({ ...selected, title: "Changed" })).toMatchObject({ deleted: [] });
    expect(await remove(selected)).toMatchObject({ deleted: ["only"] });
    expect(await call("session.list", {})).toMatchObject([{ id: outcome.nextSessionId, projectId: "one", messageCount: 0 }]);
  });

  it("#214 keeps an unrelated active chat and reuses it as a fallback without creating a blank", async () => {
    const { call } = launch();
    const { id } = await call("projects.open", { path: fixture.dir }) as { id: string };
    const created = await call("session.create", { projectId: id }) as { summary: { id: string } };
    expect(await call("projects.archiveAllSessions", { projectId: id })).toMatchObject({
      archivedIds: [created.summary.id], nextSessionId: "sess-main",
    });
    expect(await call("projects.archiveAllSessions", { projectId: id })).toEqual({ archivedIds: [], archivedCount: 0 });
    expect(await call("session.list", {})).toHaveLength(2);
  });

  it("#223 retires the matching timed-out question only and refuses a late submit", async () => {
    const { runtime, call } = launch();
    const events = vi.spyOn((runtime as unknown as { ipcBus: DesktopIpcBus }).ipcBus, "broadcast");
    fixture.ready = true;
    fixture.request.mockImplementation(async (name: string) => name === "session.create" ? { sessionId: "remote", model: "group/demo" } : {});
    const { summary } = await call("session.create", { title: "Question" }) as { summary: { id: string } };
    await new Promise<void>((resolve) => setImmediate(resolve));
    const request = { requestId: "q1", sessionId: "remote", expiresAt: Date.now() + 10_000,
      questions: [{ id: "choice", question: "Choose", options: ["a", "b"] }] };
    const question = fixture.options!.onServerRequest!("question.request", request);
    const expire = (sessionId: string, expiresAt: number) => fixture.options!.onNotification!("question.expired", { requestId: "q1", sessionId, expiresAt });
    expire("elsewhere", request.expiresAt); expire("remote", request.expiresAt - 1);
    const resolved = () => events.mock.calls.filter(([event]) => event.type === "question:resolved");
    expect(resolved()).toHaveLength(0);
    expire("remote", request.expiresAt);
    expect(await question).toEqual({ answers: {} });
    expire("remote", request.expiresAt);
    expect(resolved()).toMatchObject([[{ payload: { sessionId: summary.id, requestId: "q1" } }]]);
    expect(await call("session.respondQuestion", { requestId: "q1", answers: { choice: ["a"] } })).toEqual({ ok: false });
    const early = fixture.options!.onServerRequest!("question.request", { ...request, requestId: "q2" });
    expect(await call("session.respondQuestion", { requestId: "q2", answers: { choice: ["a"] } })).toEqual({ ok: true });
    expect(await early).toEqual({ answers: { choice: ["a"] } });
    expect(await fixture.options!.onServerRequest!("question.request", { ...request, expiresAt: Date.now() - 1 })).toEqual({ answers: {} });
    expect(events.mock.calls.filter(([e]) => e.type === "question:requested")).toHaveLength(2);
    events.mockRestore();
  });
});

describe("#177 and #181 desktop catalog migration", () => {
  it("restores the 83rd chat and exports a paste-only prompt after two restarts", async () => {
    const catalog = path.join(fixture.dir, "zenshi-state", "sessions-index.json");
    const paste = Array.from({ length: 25 }, (_, i) => `  sample line ${i + 1}`).join("\r\n");
    const sessions = Array.from({ length: 83 }, (_, i) => ({
      summary: { id: `sess-${i}`, title: `Thread ${i}`, cwd: fixture.dir, projectId: "", model: "mock", groupId: "group/demo",
        pinned: i === 82, archived: i === 1, status: "idle", unreadCount: 0, updatedAt: i, messageCount: 1,
        leafId: "user", branchCount: 1, contextUsedTokens: 0, estimatedCostUsd: 0 },
      messages: [{ id: "user", parentId: null, role: "user", createdAt: i, content: i === 82 ? "" : `message ${i}`,
        ...(i === 82 ? { attachments: [{ id: "paste", name: "clip", kind: "context", chipKind: "paste", textContent: paste }] } : {}) }],
      queuedTurns: [], branches: [],
    }));
    fs.writeFileSync(catalog, JSON.stringify({ schemaVersion: 1, activeSessionId: "sess-82", sessions }));
    const first = launch();
    expect(await first.call("session.list", {})).toHaveLength(83);
    first.runtime.shutdownSyncCleanup();
    runtimes.pop();
    const restored = launch();
    expect(JSON.parse(fs.readFileSync(catalog, "utf8")).activeSessionId).toBe("sess-82");
    expect(await restored.call("session.get", { sessionId: "sess-82" })).toMatchObject({ summary: { pinned: true },
      messages: [{ attachments: [{ textContent: paste }] }] });
    expect(await restored.call("session.get", { sessionId: "sess-1" })).toMatchObject({ summary: { archived: true } });
    expect(await restored.call("session.delete", { sessionId: "sess-3" })).toMatchObject({ ok: true });
    restored.runtime.shutdownSyncCleanup();
    runtimes.pop();
    const { call } = launch();
    expect(await call("session.list", {})).toHaveLength(82);
    expect(await call("session.search", { query: "sample line 25" })).toMatchObject([{ sessionId: "sess-82" }]);
    const targetPath = path.join(fixture.dir, "export.md");
    expect(await call("session.exportMarkdown", { sessionId: "sess-82", targetPath })).toMatchObject({ ok: true });
    expect(fs.readFileSync(targetPath, "utf8")).toContain(paste);
    expect(await call("session.duplicate", { sessionId: "sess-82" })).toMatchObject({ messages: [{ attachments: [{ textContent: paste }] }] });
  });
});

describe("#154 desktop blank conversations", () => {
  it("reuses startup and workspace blanks atomically without changing explicit creation", async () => {
    const { call } = launch();
    const open = async (projectId?: string, protectedIds: string[] = []) =>
      (await call("session.openBlank", { projectId, protectedIds }) as { summary: { id: string } }).summary.id;
    expect(await open()).toBe("sess-main");
    const project = await call("projects.open", { path: fixture.dir }) as { id: string };
    const burst = await Promise.all(Array.from({ length: 8 }, () => open(project.id)));
    expect(new Set(burst).size).toBe(1);
    expect(burst[0]).not.toBe("sess-main");
    expect(await open()).toBe("sess-main");
    const draft = burst[0]!;
    const other = await open(project.id, [draft]);
    expect(other).not.toBe(draft);
    expect(await open(project.id, [draft])).toBe(other);
    expect(await call("session.list", { projectId: project.id })).toHaveLength(2);
    expect(await call("session.create", { projectId: project.id })).not.toMatchObject({ summary: { id: other } });
    expect(await call("session.list", { projectId: project.id })).toHaveLength(3);
  });

  it("reopens the selected workspace blank after restart while keeping renamed scratch records", async () => {
    const { call, runtime } = launch();
    await call("session.rename", { sessionId: "sess-main", title: "Research" });
    const project = await call("projects.open", { path: fixture.dir }) as { id: string };
    const { summary } = await call("session.create", { projectId: project.id }) as { summary: { id: string } };
    await call("session.create", { projectId: project.id });
    await call("session.get", { sessionId: summary.id });
    runtime.shutdownSyncCleanup();
    runtimes.pop();
    const restored = launch();
    expect(await restored.call("session.openBlank", { projectId: project.id, protectedIds: [] }))
      .toMatchObject({ summary: { id: summary.id } });
    expect(await restored.call("session.list", { projectId: project.id })).toHaveLength(2);
    expect(await restored.call("session.get", { sessionId: "sess-main" }))
      .toMatchObject({ summary: { title: "Research" } });
  });

  it("lets the user remove an offline queue entry after restart, before engine replay", async () => {
    const first = launch();
    const pending = await first.call("session.followUp", { sessionId: "sess-main", instruction: "offline draft" }) as { queuedTurns: { id: string }[] };
    first.runtime.shutdownSyncCleanup();
    runtimes.pop();
    const second = launch();
    expect(await second.call("session.cancelQueued", { sessionId: "sess-main", turnId: pending.queuedTurns[0]!.id }))
      .toEqual({ ok: true, queuedTurns: [] });
    expect(fixture.request).not.toHaveBeenCalledWith("session.cancelQueued", expect.anything());
  });

  it("preserves pending peer conversations and queues before the first message", async () => {
    const { call } = await send();
    const next = await call("session.openBlank", { protectedIds: [] }) as { summary: { id: string } };
    expect(next.summary.id).not.toBe("sess-main");
    await call("session.steer", { sessionId: next.summary.id, instruction: "keep queued" });
    const blank = await call("session.openBlank", { protectedIds: [] }) as { summary: { id: string } };
    expect(["sess-main", next.summary.id]).not.toContain(blank.summary.id);
    expect(await call("session.get", { sessionId: next.summary.id })).toMatchObject({ queuedTurns: [{ text: "keep queued" }] });
  });
});

describe("desktop session creation and plugin IPC", () => {
  it("#147 resolves sidebar targets from desktop records without creating a remote chat", async () => {
    const { call } = launch();
    const project = await call("projects.open", { path: fixture.dir }) as { id: string };
    const { summary } = await call("session.create", { title: "Other", projectId: project.id }) as { summary: { id: string; projectId: string; cwd: string } };
    expect(summary.projectId).toBe(project.id);
    fixture.ready = true;
    fixture.request.mockReset().mockImplementation(async (method: string) => method === "plugins.listComposerActions"
      ? { actions: [{ id: "private" }], slots: [{ slot: "composer.above" }, { slot: "sidebar.footer", pluginId: "example" }] }
      : { action: "replaceAll", text: "unwanted" });
    expect(await call("plugins.listComposerActions", { globalSidebar: true })).toMatchObject({
      actions: [], slots: [{ slot: "sidebar.footer" }],
    });
    const invoke = (target: object, sessionId?: string) => call("plugins.invokeSidebarAction", {
      revision: 0, slotId: "example:row", actionId: "example:run", target, sessionId,
    });
    const target = { slot: "sidebar.session.actions", sessionId: summary.id, cwd: "forged" };
    expect(await invoke(target)).toEqual({ action: "noop" });
    expect(fixture.request).toHaveBeenLastCalledWith("plugins.invokeSidebarAction", {
      actionId: "example:run", sidebar: { ...target, slotId: "example:row", cwd: summary.cwd, projectId: summary.projectId },
    });
    await invoke({ slot: "sidebar.project.actions", projectId: summary.projectId });
    expect(fixture.request).toHaveBeenLastCalledWith("plugins.invokeSidebarAction", {
      actionId: "example:run", sidebar: { slot: "sidebar.project.actions", slotId: "example:row", projectId: summary.projectId, cwd: summary.cwd },
    });
    await invoke(target, "sess-main");
    await invoke({ ...target, sessionId: "gone" });
    expect(fixture.request.mock.calls.map(([method]) => method)).toEqual([
      "plugins.listComposerActions", "plugins.invokeSidebarAction", "plugins.invokeSidebarAction",
    ]);
  });

  it("#147 validates the workspace binding and translates only the clicked session ID", async () => {
    const { call } = launch();
    const project = await call("projects.open", { path: fixture.dir }) as { id: string; path: string };
    const other = await call("projects.open", { path: path.join(fixture.dir, "zenshi-state") }) as { id: string };
    const { summary } = await call("session.create", { projectId: project.id }) as { summary: { id: string } };
    fixture.ready = true;
    fixture.request.mockImplementation(async (method: string) => method === "session.create"
      ? { sessionId: "bound", model: "group/demo" } : { action: "noop" });
    await call("plugins.listComposerActions", { sessionId: summary.id });
    fixture.request.mockClear();
    const invoke = (target: object) => call("plugins.invokeSidebarAction", {
      revision: 0, slotId: "example:row", actionId: "example:run", target, sessionId: summary.id,
    });
    await invoke({ slot: "sidebar.project.actions", projectId: other.id });
    await invoke({ slot: "sidebar.session.actions", sessionId: "sess-main" });
    expect(fixture.request).not.toHaveBeenCalled();
    await invoke({ slot: "sidebar.project.actions", projectId: project.id });
    expect(fixture.request).toHaveBeenLastCalledWith("plugins.invokeSidebarAction", {
      sessionId: "bound", actionId: "example:run",
      sidebar: { slotId: "example:row", slot: "sidebar.project.actions", projectId: project.id, cwd: project.path },
    });
    await invoke({ slot: "sidebar.session.actions", sessionId: summary.id });
    expect(fixture.request).toHaveBeenLastCalledWith("plugins.invokeSidebarAction", {
      sessionId: "bound", actionId: "example:run",
      sidebar: { slotId: "example:row", slot: "sidebar.session.actions", projectId: project.id, cwd: project.path, sessionId: "bound" },
    });
  });

  it("#130 retains disabled manifest IDs when another project is active", () => {
    const cwd = path.join(fixture.dir, "second");
    const dir = path.join(cwd, ".zenshi", "plugins", "folder");
    fs.mkdirSync(dir, { recursive: true });
    const id = "test.other-project";
    fs.writeFileSync(path.join(dir, "zenshi-plugin.json"), JSON.stringify({
      schemaVersion: 1, apiVersion: "1.0", id, name: "Other", version: "1.0.0",
      engines: { zenshi: "*" }, kind: "code", entry: "./index.mjs",
    }));
    fs.writeFileSync(path.join(dir, "index.mjs"), "export default () => {};");
    const open = () => new WorkspaceService({ dataDir: path.join(fixture.dir, "zenshi-state"), defaultWorkspacePath: fixture.dir });
    const workspace = open();
    workspace.togglePlugin(id, false, cwd);
    expect(workspace.getDisabledPluginIds()).toContain(id);
    expect(open().getDisabledPluginIds()).toContain(id);
    workspace.togglePlugin(id, true, cwd);
    expect(open().getDisabledPluginIds()).not.toContain(id);
  });

  it("#130 waits for the live reload, drops late UI and keeps the same remote session", async () => {
    const { call } = launch();
    const sessionId = "sess-main";
    const pluginId = "zenshi.bundle.swarm";
    const actionId = `${pluginId}:show`;
    const invoke = { sessionId, actionId, draft: { text: "", sessionId } };
    const extension = {
      actions: [{ pluginId, id: actionId, label: "Show" }],
      slots: [{ pluginId, id: "status" }], mascots: [{ pluginId, id: "idle" }],
    };
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let started!: () => void;
    const running = new Promise<void>((resolve) => { started = resolve; });
    fixture.ready = true;
    fixture.request.mockImplementation(async (method: string) => {
      if (method === "session.create") return { sessionId: "remote", model: "group/demo" };
      if (method === "plugins.listComposerActions") return extension;
      if (method === "plugins.invokeComposerAction") {
        started();
        await gate;
        return { action: "openPanel", html: "old" };
      }
      if (method === "plugins.reload") await gate;
      return {};
    });
    expect(await call("plugins.listComposerActions", { sessionId })).toEqual(extension);
    const late = call("plugins.invokeComposerAction", invoke);
    await running;
    const toggle = call("plugins.toggle", { id: pluginId, enabled: false });
    await vi.waitFor(() => expect(fixture.request).toHaveBeenCalledWith("plugins.reload", expect.objectContaining({
      disabledCapabilities: expect.arrayContaining([pluginId]), preserveMounted: true,
    })));
    expect(await call("plugins.invokeComposerAction", invoke)).toEqual({ action: "noop" });
    release();
    await toggle;
    expect(await late).toEqual({ action: "noop" });
    expect(await call("plugins.listComposerActions", { sessionId })).toMatchObject({ actions: [], slots: [], mascots: [] });
    await call("plugins.toggle", { id: pluginId, enabled: true });
    expect(await call("plugins.invokeComposerAction", invoke)).toEqual({ action: "noop" });
    const fresh = await call("plugins.listComposerActions", { sessionId }) as { revision: number };
    expect(fresh).toMatchObject(extension);
    expect(await call("plugins.invokeComposerAction", { ...invoke, revision: fresh.revision })).toMatchObject({ action: "openPanel" });
    expect(fixture.request.mock.calls.filter(([name]) => name === "session.create")).toHaveLength(1);
  });

  it("#143 saves member edits using the restored remote session and surfaces failures", async () => {
    const { call } = launch();
    const sessionId = "sess-main";
    const updates = [{ name: "coordinator", model: null }, { name: "a", reasoningEffort: "high" }];
    fixture.ready = true;
    fixture.request.mockImplementation(async (method: string) =>
      method === "session.create" ? { sessionId: "remote-demo", model: "group/demo" } : { ok: true });
    await call("swarm.updateMemberModels", { sessionId, updates });
    expect(fixture.request).toHaveBeenCalledWith("swarm.updateMemberModels", { sessionId: "remote-demo", updates });
    expect(fixture.request.mock.calls.some(([method]) => method === "session.setAgentModels")).toBe(false);
    fixture.request.mockRejectedValueOnce(new Error("Cannot update working member"));
    await expect(call("swarm.updateMemberModels", { sessionId, updates })).rejects.toThrow(/working member/);
  });

  it.each([true, false])("forwards global delegation, per-session models and action metadata (default configured: %s)", async (configured) => {
    const file = path.join(fixture.dir, "zenshi-state", "settings.json");
    const settings = JSON.parse(fs.readFileSync(file, "utf8"));
    if (configured) settings.routing.delegationEndpointId = "demo";
    fs.writeFileSync(file, JSON.stringify(settings));
    const { call } = launch();
    const sessionId = "sess-main";
    const extension = {
      actions: [{ id: "test:rewrite", pluginId: "test", label: "Rewrite", settingsActionId: "prefs", hideMenuWhenPinned: true }],
      slots: [{ id: "test:slot", pluginId: "test", label: "Info" }],
      mascots: [{ id: "test:avatar", pluginId: "test", label: "Avatar" }],
    };
    await call("session.setAgentModels", { sessionId, subagentModel: "model/worker", swarmModel: "model/team" });
    expect(await call("plugins.listComposerActions", { sessionId })).toEqual({ actions: [], slots: [], mascots: [] });
    fixture.request.mockImplementation(async (method: string) => {
      if (method === "session.create") return { sessionId: "remote-demo", model: "group/demo" };
      if (method === "plugins.listComposerActions") return extension;
      return {};
    });
    fixture.ready = true;
    expect(await call("plugins.listComposerActions", { sessionId })).toEqual(extension);
    const payload = (name: string) => fixture.request.mock.calls.find(([method]) => name === method)?.[1];
    expect(payload("router.configure").delegationEndpointId).toBe(configured ? "demo" : "");
    expect(payload("session.create")).toMatchObject({ subagentModel: "model/worker", swarmModel: "model/team" });
    expect(payload("session.create").delegationEndpointId).toBe(configured ? "demo" : undefined);
    expect(payload("plugins.listComposerActions")).toEqual({ sessionId: "remote-demo" });
  });
});

describe("desktop collaboration through the main IPC registry", () => {
  it("retains a held request between empty scratch sessions across restart and refuses an older engine", async () => {
    const { runtime, to, id } = await send();
    runtime.shutdownSyncCleanup(); runtimes.pop();
    const { manage } = launch();
    expect((await manage({ action: "list", sessionId: to })).messages[0]).toMatchObject({ id, status: "held" });
    fixture.ready = true;
    fixture.request.mockImplementation(async (m: string) => m === "session.create" ? { sessionId: "old", model: "group/demo" } : {});
    await manage({ action: "accept", sessionId: to, id });
    await new Promise<void>((r) => setImmediate(r));
    expect(fixture.request.mock.calls.some(([name]) => name === "session.prompt")).toBe(false);
    expect((await manage({ action: "list", sessionId: to })).messages[0]?.status).toBe("failed");
  });

  it("#211 shares one live operation with the sender and rejects stale actions after a block", async () => {
    const { call, runtime, manage, to, id } = await send();
    fixture.ready = true;
    const events = vi.spyOn((runtime as unknown as { ipcBus: DesktopIpcBus }).ipcBus, "broadcast");
    const remote = "task-recipient";
    fixture.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "session.create") return { sessionId: remote, model: params.group, peerMessaging: params.enablePeerMessaging };
      if (method === "session.prompt") return new Promise(() => {});
      return {};
    });
    await manage({ action: "accept", sessionId: to, id });
    await new Promise<void>((r) => setImmediate(r));
    const frame = fixture.request.mock.calls.find(([method]) => method === "session.prompt")?.[1];
    expect(frame.peer).toMatchObject({ taskConfirmed: true, taskReviewed: true });
    fixture.options!.onNotification!("peer.started", { sessionId: remote, id });
    const request = (requestId: string) => fixture.options!.onServerRequest!("approval.request", {
      requestId, sessionId: remote, peerMessageId: id, toolName: "edit", args: { path: "notes.md" },
    });
    const first = request("review-1");
    expect(events.mock.calls.filter(([event]) => event.type === "approval:requested")).toMatchObject([[{
      payload: { sessionId: to, requestId: "review-1", oneTimeOnly: true, peerTask: { senderId: "sess-main", messageId: id, recipientTitle: "Team" } },
    }]]);
    expect(await request("review-1")).toMatchObject({ decision: "decline" });
    const respond = (requestId: string) => call("session.respondApproval", { requestId, decision: "accept" });
    expect(await respond("review-1")).toEqual({ ok: true });
    expect(await first).toMatchObject({ decision: "accept" });
    expect(await respond("review-1")).toEqual({ ok: false });
    const blocked = request("review-2");
    await manage({ action: "block", sessionId: to, peerId: "sess-main" });
    expect(await blocked).toMatchObject({ decision: "decline" });
    expect(await respond("review-2")).toEqual({ ok: false });
    events.mockRestore();
  });

  it("keeps peer text literal, separates prompts, and drops all old approval requests when the engine exits", async () => {
    const { call, manage, to, id } = await send();
    fixture.ready = true;
    const remote = "recipient-engine";
    fixture.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "session.create") return { sessionId: remote, model: params.group, peerMessaging: params.enablePeerMessaging };
      if (method === "session.prompt") return new Promise(() => {});
      return {};
    });
    await manage({ action: "accept", sessionId: to, id });
    await new Promise<void>((r) => setImmediate(r));
    const frame = fixture.request.mock.calls.find(([method]) => method === "session.prompt")?.[1];
    expect(frame).toMatchObject({ sessionId: remote, prompt: "Review @conversation:sess-main", peer: { id, from: "sess-main", taskConfirmed: true } });
    expect(frame).not.toHaveProperty("computerTurnId");
    fixture.options!.onNotification!("peer.started", { sessionId: remote, id });
    const prompt = fixture.options!.onServerRequest!("approval.request", {
      sessionId: remote, peerMessageId: id, requestId: "test-approval", toolName: "edit", args: { path: "demo" },
    });
    const unrelated = await fixture.options!.onServerRequest!("peer.request", { sessionId: "unknown", action: "list" });
    expect(unrelated).toEqual(expect.objectContaining({ ok: false }));
    for (const method of ["session.followUp", "session.steer", "session.prompt", "session.promoteQueued", "session.reorderQueued"]) {
      await expect(call(method, { sessionId: to, prompt: "human", instruction: "human" })).rejects.toThrow(/incoming message/);
    }
    expect(await call("session.respondApproval", { requestId: "test-approval", decision: "acceptForSession" })).toEqual({ ok: false });
    fixture.ready = false;
    fixture.options!.onStatusChange!({ state: "restarting", mode: "stdio-rpc", pid: null, restartCount: 1, updatedAt: Date.now() });
    expect(await prompt).toMatchObject({ decision: "decline" });
    expect(await call("session.respondApproval", { requestId: "test-approval", decision: "accept" })).toEqual({ ok: false });
    expect((await manage({ action: "list", sessionId: to })).messages[0]).toMatchObject({ status: "unconfirmed" });
  });
});
