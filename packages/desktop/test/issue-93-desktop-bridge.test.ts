import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DesktopMainRuntime } from "../src/main/index.js";
import { createDefaultSettings } from "../src/main/workspace-service.js";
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
