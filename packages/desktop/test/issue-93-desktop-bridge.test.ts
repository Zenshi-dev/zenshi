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
    action: "send", requestId: "first", sessionId: "sess-main", to, kind: "task", message: "Review @conversation:sess-main",
  });
  return { ...ctx, to, id: response.messages[0]!.id };
}

describe("desktop session creation and plugin IPC", () => {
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
