import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildSessionContext, SessionStore } from "@zenshi/session";
import { startRpcServer } from "../../cli/src/rpc-server.js";
import { createAgentSession } from "../../cli/src/sdk.js";
import { DesktopMainRuntime } from "../src/main/index.js";
import type { DesktopIpcBus } from "../src/main/ipc-bus.js";
import type { SidecarSupervisorOptions } from "../src/main/sidecar.js";
import { createDefaultSettings, WorkspaceService } from "../src/main/workspace-service.js";
import type { SessionDetail } from "../src/shared/contracts.js";

const engine = vi.hoisted(() => ({
  dir: "", ready: true, options: undefined as SidecarSupervisorOptions | undefined, request: vi.fn(),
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

let state: string;
let stop: (() => Promise<void>) | undefined;
beforeEach(() => {
  engine.dir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-branch-"));
  state = path.join(engine.dir, "zenshi-state");
  fs.mkdirSync(state);
  const defaults = createDefaultSettings();
  fs.writeFileSync(path.join(state, "settings.json"), JSON.stringify({
    ...defaults, appearance: { ...defaults.appearance, desktopNotifications: false },
    routing: { ...defaults.routing, activeGroupId: "group/mock",
      groups: [{ id: "group/mock", label: "Mock", strategy: "sequential", endpointIds: ["mock"] }],
      endpoints: [{ id: "mock", model: "mock", label: "Mock", baseUrl: "http://localhost", enabled: true, billing: "local", dialect: "openai-chat" }] },
  }));
  vi.spyOn(WorkspaceService.prototype, "getGitStatus").mockRejectedValue(new Error("No repository"));
});
afterEach(async () => {
  await stop?.();
  vi.restoreAllMocks();
  fs.rmSync(engine.dir, { force: true, recursive: true, maxRetries: 3 });
});

// Restart both processes and retain only the fixture's index, snapshots and journal.
async function launch(id?: string, ready = true) {
  await stop?.();
  engine.ready = ready;
  const input = new PassThrough(), output = new PassThrough();
  const replies = new Map<number, (frame: { result?: unknown; error?: { message: string } }) => void>();
  const requests: string[][] = [];
  const prompts: string[] = [];
  const server = startRpcServer({
    input, output,
    sessionFactory: ({ sessionFile }) => createAgentSession({
      sessionFile, cwd: engine.dir, homeDir: engine.dir, model: "group/mock", autoMemory: false,
      enableLocalPlugins: false, enableMcpTools: false, enableSearchTools: false, enableWebTools: false,
      enableKnowledgeTools: false, enableOrchestrationTools: false,
      streamFn: async function* (request) {
        requests.push(request.messages.flatMap((m) => m.role === "user" || m.role === "assistant"
          ? typeof m.content === "string" ? [m.content] : m.content.flatMap((p) => p.type === "text" ? [p.text] : []) : []));
        yield { type: "text_delta", text: `A${requests.length}` };
        yield { type: "done", stopReason: "end_turn" };
      },
    }),
  });
  createInterface({ input: output }).on("line", (line) => {
    const frame = JSON.parse(line);
    if (frame.method) engine.options!.onNotification?.(frame.method, frame.params);
    else { replies.get(frame.id)?.(frame); replies.delete(frame.id); }
  });
  let seq = 0;
  engine.request.mockReset().mockImplementation((method: string, params: object) => {
    if (!method.startsWith("session.")) return Promise.resolve({});
    return new Promise((resolve, reject) => {
      const rpcId = ++seq;
      replies.set(rpcId, ({ result, error }) => {
        if (error) return reject(new Error(error.message));
        if (method === "session.prompt") prompts.push((result as { userEntryId: string }).userEntryId);
        resolve(result);
      });
      input.write(JSON.stringify({ jsonrpc: "2.0", id: rpcId, method, params }) + "\n");
    });
  });
  const runtime = new DesktopMainRuntime();
  stop = async () => { stop = undefined; await server.stop(); runtime.shutdownSyncCleanup(); };
  const { ipcBus } = runtime as unknown as { ipcBus: DesktopIpcBus };
  async function invoke(method: string, params: object) {
    const result = await ipcBus.handleRpcInvoke("file:///desktop/index.html", { method, params });
    if (!result.ok) throw new Error(result.message);
    return result.data as SessionDetail;
  }
  const sessionId = id ?? (await invoke("session.create", { cwd: engine.dir })).summary.id;
  const detail = () => invoke("session.get", { sessionId });
  const fork = (entryId: string | null) => invoke("session.fork", { sessionId, entryId });
  const send = async (prompt: string) => {
    await invoke("session.prompt", { sessionId, prompt });
    await vi.waitFor(async () => expect((await detail()).summary.status).toBe("done"));
    return detail();
  };
  const journal = path.join(state, "sessions", `${sessionId}.jsonl`);
  return { send, detail, fork, journal, sessionId, requests, prompts };
}

const read = (file: string) => JSON.parse(fs.readFileSync(file, "utf8"));
function snapshot(id: string) {
  const index = read(path.join(state, "sessions-index.json"));
  const row = index.sessions.find((item: SessionDetail) => item.summary.id === id);
  return path.join(state, "conversation-data", row.snapshot);
}

describe("#189 / #190 forked desktop view and engine context", () => {
  it.each([1, 2, 0, -1])("continues from selected row %i after restart before sending", async (index) => {
    const first = await launch();
    await first.send("Q1");
    const { messages } = await first.send("Q2");
    const expected = messages.slice(0, index + 1);
    const original = fs.readFileSync(first.journal);
    const selected = await first.fork(messages[index]?.id ?? null);
    expect(selected.messages).toEqual(expected);
    const { remoteLeafMap } = read(snapshot(first.sessionId));
    expect([remoteLeafMap[messages[0]!.id], remoteLeafMap[messages[2]!.id]]).toEqual(first.prompts);
    expect(first.prompts).toHaveLength(2);
    expect(first.prompts.every(Boolean)).toBe(true);
    const restored = await launch(first.sessionId);
    expect((await restored.detail()).messages).toEqual(expected);
    await restored.send("follow");
    expect(restored.requests[0]).toEqual([...expected.map((m) => m.content), "follow"]);
    expect(fs.readFileSync(first.journal).subarray(0, original.length)).toEqual(original);
    const store = await SessionStore.open(first.journal, { readOnly: true });
    const old = buildSessionContext(store, remoteLeafMap[messages[3]!.id]);
    expect(old.messages.map((m) => m.content[0])).toEqual(["Q1", "A1", "Q2", "A2"].map((text) => ({ type: "text", text })));
    await store.close();
  });

  it.each([1, 2, 0, -1])("repairs a fork saved by an older desktop at row %i before sending", async (index) => {
    const first = await launch();
    await first.send("Q1");
    const { messages } = await first.send("Q2");
    await stop!();
    const original = fs.readFileSync(first.journal);
    const file = snapshot(first.sessionId);
    const body = read(file);
    body.messages = messages.slice(0, index + 1);
    for (const msg of messages) if (msg.role === "user") delete body.remoteLeafMap[msg.id];
    fs.writeFileSync(file, JSON.stringify(body));
    const catalog = path.join(state, "sessions-index.json");
    const saved = read(catalog);
    const row = saved.sessions.find((item: SessionDetail) => item.summary.id === first.sessionId);
    const leafId = messages[index]?.id ?? null;
    row.summary = { ...row.summary, leafId, messageCount: index + 1, branchCount: 2 };
    row.branches.push({ branchId: "branch-2", label: "fork-2", leafId: leafId ?? "root", messageCount: index + 1, updatedAt: 1 });
    fs.writeFileSync(catalog, JSON.stringify(saved));
    const restored = await launch(first.sessionId);
    await restored.send("next");
    expect(restored.requests[0]).toEqual([...body.messages.map((msg: { content: string }) => msg.content), "next"]);
    expect(fs.readFileSync(first.journal).subarray(0, original.length)).toEqual(original);
  });

  it("keeps earlier fork snapshots when moving again and restores the last selection", async () => {
    const first = await launch();
    await first.send("Q1");
    const { messages } = await first.send("Q2");
    const selection = await first.fork(messages[2]!.id);
    const snapshot = selection.branches.find((branch) => branch.leafId === messages[2]!.id);
    expect(snapshot).toBeDefined();
    await first.send("alternate");
    expect(first.requests[2]).toEqual(["Q1", "A1", "Q2", "alternate"]);
    const earlier = await first.fork(messages[1]!.id);
    expect(earlier.branches).toContainEqual(snapshot);
    expect(new Set(earlier.branches.map((branch) => branch.branchId)).size).toBe(earlier.branches.length);
    const restored = await launch(first.sessionId);
    expect((await restored.detail()).branches).toEqual(earlier.branches);
    await restored.send("fresh");
    expect(restored.requests[0]).toEqual(["Q1", "A1", "fresh"]);
  });

  it.each([true, false])("recovers a legacy prompt between mapped replies with sidecar ready = %s", async (ready) => {
    const first = await launch();
    await first.send("same");
    const { messages } = await first.send("same");
    await stop!();
    const file = snapshot(first.sessionId);
    const body = read(file);
    for (const msg of messages) if (msg.role === "user") delete body.remoteLeafMap[msg.id];
    fs.writeFileSync(file, JSON.stringify(body));
    const cold = await launch(first.sessionId, ready);
    const forked = await cold.fork(messages[2]!.id);
    expect(forked.messages).toEqual(messages.slice(0, 3));
    expect(read(snapshot(first.sessionId)).remoteLeafMap[messages[2]!.id]).toBe(first.prompts[1]);
    const next = await launch(first.sessionId);
    await next.send("continue");
    expect(next.requests[0]).toEqual(["same", "A1", "same", "continue"]);
  });

  it("preserves the full view and journal on ambiguous legacy history, then forks to root offline", async () => {
    const first = await launch();
    await first.send("Q1");
    const { messages } = await first.send("Q2");
    await stop!();
    const file = snapshot(first.sessionId);
    const body = read(file);
    delete body.remoteLeafMap[messages[0]!.id];
    body.remoteLeafMap[messages[1]!.id] = body.remoteLeafMap[messages[3]!.id];
    fs.writeFileSync(file, JSON.stringify(body));
    const original = fs.readFileSync(first.journal);
    const restored = await launch(first.sessionId);
    await expect(restored.fork(messages[0]!.id)).rejects.toThrow(/single prompt/);
    expect((await restored.detail()).messages).toEqual(messages);
    expect(fs.readFileSync(first.journal)).toEqual(original);
    const offline = await launch(first.sessionId, false);
    expect((await offline.fork(null)).messages).toEqual([]);
    const next = await launch(first.sessionId);
    await next.send("fresh");
    expect(next.requests[0]).toEqual(["fresh"]);
    expect(fs.readFileSync(first.journal).subarray(0, original.length)).toEqual(original);
  });
});
