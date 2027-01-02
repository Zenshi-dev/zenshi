import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DesktopMainRuntime } from "../src/main/index.js";
import { createDefaultSettings, WorkspaceService } from "../src/main/workspace-service.js";
import type { SidecarSupervisorOptions } from "../src/main/sidecar.js";
import type { DesktopIpcBus } from "../src/main/ipc-bus.js";
import type { SessionDetail } from "../src/shared/contracts.js";
import { goalCommandKind } from "../src/shared/goal-command.js";

const engine = vi.hoisted(() => ({
  dir: "", options: undefined as SidecarSupervisorOptions | undefined, request: vi.fn(), ready: true,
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
    getStatus() { return { state: engine.ready ? "ready" : "stopped" }; }
    request = engine.request;
  },
}));

const remote = "remote-goal";
const attachments = [
  { id: "a", kind: "file", name: "spec.txt", textContent: "acceptance criteria" },
  { id: "b", kind: "image", name: "icon.png", previewDataUrl: "data:image/png;base64,AAAA" },
];
let runtime: DesktopMainRuntime;
let finish: (result: object) => void;
let fail: (err: Error) => void;
const calls = (name: string) => engine.request.mock.calls.filter(([method]) => method === name);
const notify = (event: object) => engine.options!.onNotification!("session.event", { sessionId: remote, event });

beforeEach(() => {
  engine.dir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-goal-turn-"));
  engine.ready = true;
  vi.spyOn(WorkspaceService.prototype, "getGitStatus").mockRejectedValue(new Error("No repository"));
  engine.request.mockReset().mockImplementation(async (method: string, params: Record<string, unknown>) => {
    if (method === "session.create") return { sessionId: remote, model: params.group };
    if (method === "session.prompt") return new Promise((resolve, reject) => { finish = resolve; fail = reject; });
    if (method === "session.goalCommand") return { ok: true, handled: true };
    return {};
  });
});
afterEach(() => {
  runtime?.shutdownSyncCleanup();
  vi.restoreAllMocks();
  fs.rmSync(engine.dir, { recursive: true, force: true, maxRetries: 3 });
});

async function launch(configured = true) {
  const state = path.join(engine.dir, "zenshi-state");
  fs.mkdirSync(state);
  const settings = createDefaultSettings();
  fs.writeFileSync(path.join(state, "settings.json"), JSON.stringify({
    ...settings, appearance: { ...settings.appearance, desktopNotifications: false },
    routing: { ...settings.routing, activeGroupId: "group/demo",
      groups: [{ id: "group/demo", label: "Demo", strategy: "sequential", endpointIds: ["demo"] }],
      endpoints: configured ? [{ id: "demo", model: "mock", label: "Demo", baseUrl: "http://localhost", enabled: true, billing: "local", dialect: "openai-chat" }] : [] },
  }));
  runtime = new DesktopMainRuntime();
  const { ipcBus } = runtime as unknown as { ipcBus: DesktopIpcBus };
  const invoke = async (method: string, params: object) => {
    const res = await ipcBus.handleRpcInvoke("file:///desktop/index.html", { method, params });
    if (!res.ok) throw new Error(res.message);
    return res.data;
  };
  const sessionId = (await invoke("session.create", { cwd: engine.dir }) as SessionDetail).summary.id;
  const call = (method: string, params = {}) => invoke(method, { sessionId, ...params });
  return { call, detail: () => call("session.get") as Promise<SessionDetail> };
}

describe("desktop goal turns", () => {
  it("keeps only management commands on the immediate path", () => {
    for (const args of ["", "show", "status", "pause", "clear", "stop", "max 10", "edit test", "draft test", "gate list", "gate clear", "gate add check"]) {
      expect(goalCommandKind(`/goal ${args}`)).toBe("control");
    }
    for (const args of ["resume", "-- pause", "gate the release", "status report", "修复测试\n并验证"]) {
      expect(goalCommandKind(` /GOAL ${args} `)).toBe("prompt");
    }
    expect(goalCommandKind("/goalkeeper")).toBeUndefined();
  });

  it.each(["/goal ship", "/goal resume"])("owns one visible prompt and its approvals for %s", async (prompt) => {
    const { call, detail } = await launch();
    await call("session.prompt", { prompt, attachments });
    const active = await detail();
    expect(active.summary.status).toBe("working");
    expect(active.messages).toMatchObject([{ role: "user", content: prompt, attachments }, { role: "assistant", content: "" }]);
    expect(calls("session.create")).toHaveLength(1);
    expect(calls("session.goalCommand")).toHaveLength(0);
    expect(calls("session.prompt")).toHaveLength(1);
    expect(calls("session.prompt")[0]![1]).toMatchObject({
      sessionId: remote, prompt, computerTurnId: active.messages[1]!.id,
      goalContext: expect.stringContaining("acceptance criteria"), images: [{ mimeType: "image/png", base64: "AAAA" }],
    });
    notify({ type: "text_delta", text: "Checking" });
    notify({ type: "tool_call_start", id: "t", name: "edit" });
    const requestId = "approval";
    const approval = engine.options!.onServerRequest!("approval.request", {
      sessionId: remote, requestId, toolName: "exit_plan_mode", toolCallId: "t", args: {},
    });
    expect((await detail()).summary.status).toBe("waiting");
    await expect(call("session.prompt", { prompt: "/goal replace" })).rejects.toThrow(/current turn/);
    await call("session.respondApproval", { requestId, decision: "accept" });
    expect(await approval).toMatchObject({ decision: "accept" });
    for (const command of ["/goal max 40", "/goal edit revise", "/goal pause", "/goal clear"]) {
      await call("session.goalCommand", { command });
    }
    expect(calls("session.goalCommand")).toHaveLength(4);
    expect(calls("session.prompt")).toHaveLength(1);
    finish({ finalText: "Checking", leafId: "remote-leaf", stopReason: "end_turn" });
    await vi.waitFor(async () => expect((await detail()).summary.status).toBe("done"));
    expect((await detail()).messages).toMatchObject([
      { role: "user", content: prompt }, { role: "assistant", content: "Checking", toolCalls: [{ id: "t", status: "done" }] },
    ]);
  });

  it("shows a single actionable pause notice for repeated MCP errors without replaying the goal", async () => {
    const { call, detail } = await launch();
    await call("session.prompt", { prompt: "/goal check" });
    const message = "Stopped after mcp_demo_check returned the same error 5 times in a row.";
    notify({ type: "error", error: { code: "MCP_REPEATED_FAILURE", message, retryable: false } });
    finish({ stopReason: "error", finalText: message });
    await vi.waitFor(async () => expect((await detail()).summary.status).toBe("error"));
    expect((await detail()).messages[1]).toMatchObject({
      content: "", turnError: { code: "MCP_REPEATED_FAILURE", rawMessage: message, retryable: false, modelSwitchHelps: false },
    });
    expect(calls("session.prompt")).toHaveLength(1);
  });

  it("routes a direct goal RPC through the same abortable turn", async () => {
    const { call, detail } = await launch();
    await call("session.goalCommand", { command: "resume", attachments });
    expect(calls("session.prompt")[0]![1]).toMatchObject({ prompt: "/goal resume", sessionId: remote, images: [{ base64: "AAAA" }] });
    expect(calls("session.goalCommand")).toHaveLength(0);
    notify({ type: "tool_call_start", id: "tool", name: "edit" });
    await call("session.abort");
    finish({ stopReason: "cancelled" });
    expect(calls("session.abort")).toHaveLength(1);
    expect(await detail()).toMatchObject({ summary: { status: "idle" }, messages: [{}, { toolCalls: [{ status: "cancelled" }] }] });
  });

  it("does not start a stopped goal after session warmup", async () => {
    let ready!: (result: object) => void;
    const warmup = new Promise((resolve) => { ready = resolve; });
    engine.request.mockImplementation(async (method: string) => method === "session.create" ? warmup : {});
    const { call, detail } = await launch();
    const pending = call("session.prompt", { prompt: "/goal test" });
    await call("session.abort");
    ready({ sessionId: remote, model: "group/demo" });
    await pending;
    expect(calls("session.prompt")).toHaveLength(0);
    expect((await detail()).summary.status).toBe("idle");
  });

  it.each(["no model", "offline", "create failed"])("settles %s without a local goal fallback", async (failure) => {
    if (failure === "offline") engine.ready = false;
    if (failure === "create failed") engine.request.mockImplementation(async (method: string) => {
      if (method === "session.create") throw new Error("Cannot create");
      return {};
    });
    const { call, detail } = await launch(failure !== "no model");
    await call("session.prompt", { prompt: "/goal test" });
    expect(calls("session.prompt")).toHaveLength(0);
    expect(calls("session.goalCommand")).toHaveLength(0);
    expect(await detail()).toMatchObject({ summary: { status: "error" }, messages: [{ role: "user" }, { role: "assistant", turnError: expect.any(Object) }] });
  });

  it("keeps the local control fallback literal and settles a rejected request", async () => {
    const { call, detail } = await launch(false);
    await call("session.prompt", { prompt: "/goal pause", attachments });
    expect(calls("session.prompt")[0]![1]).toMatchObject({ prompt: "/goal pause", sessionId: remote });
    expect(calls("session.prompt")[0]![1]).not.toHaveProperty("images");
    fail(new Error("Engine unavailable"));
    await vi.waitFor(async () => expect((await detail()).summary.status).toBe("error"));
  });

  it("releases the turn after an engine rejection and permits retry", async () => {
    const { call, detail } = await launch();
    await call("session.prompt", { prompt: "/goal test" });
    fail(new Error("Startup failed"));
    await vi.waitFor(async () => expect((await detail()).summary.status).toBe("error"));
    expect((await detail()).messages[1]?.turnError).toBeDefined();
    await call("session.prompt", { prompt: "/goal resume" });
    finish({ finalText: "Recovered" });
    await vi.waitFor(async () => expect((await detail()).messages[3]?.content).toBe("Recovered"));
    expect(calls("session.prompt")).toHaveLength(2);
  });
});
