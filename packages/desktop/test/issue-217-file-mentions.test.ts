import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GenerationRequest } from "@zenshi/ai";
import { startRpcServer } from "../../cli/src/rpc-server.js";
import { createAgentSession } from "../../cli/src/sdk.js";
import { DesktopMainRuntime } from "../src/main/index.js";
import type { DesktopIpcBus } from "../src/main/ipc-bus.js";
import { encodeJsonRpcRequest, JsonRpcLineBuffer } from "../src/main/sidecar.js";
import { createDefaultSettings, WorkspaceService } from "../src/main/workspace-service.js";
import type { ConversationAttachment, SessionDetail } from "../src/shared/contracts.js";

const host = vi.hoisted(() => ({ dir: "", request: vi.fn() }));
vi.mock("electron", () => ({
  app: {
    setName: vi.fn(), setPath: vi.fn(), setAppUserModelId: vi.fn(), disableHardwareAcceleration: vi.fn(),
    getPath: () => host.dir || os.tmpdir(), getVersion: () => "0.0.0", getLocale: () => "en-US",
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
    getStatus() { return { state: "ready" }; }
    request = host.request;
  },
}));

let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
  await stop?.();
  stop = undefined;
  vi.restoreAllMocks();
  fs.rmSync(host.dir, { recursive: true, force: true, maxRetries: 3 });
});

// Keep the real desktop prompt handler, wire serialization, SDK and model request builder.
async function launch() {
  const homeDir = host.dir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-mentions-"));
  const cwd = path.join(homeDir, "project");
  fs.mkdirSync(cwd);
  vi.spyOn(os, "homedir").mockReturnValue(homeDir);
  vi.spyOn(WorkspaceService.prototype, "getGitStatus").mockRejectedValue(new Error("No repository"));
  const state = path.join(homeDir, "zenshi-state");
  fs.mkdirSync(state);
  const defaults = createDefaultSettings();
  fs.writeFileSync(path.join(state, "settings.json"), JSON.stringify({
    ...defaults, appearance: { ...defaults.appearance, desktopNotifications: false },
    routing: { ...defaults.routing, activeGroupId: "group/mock",
      groups: [{ id: "group/mock", label: "Mock", strategy: "sequential", endpointIds: ["mock"] }],
      endpoints: [{ id: "mock", model: "mock", label: "Mock", baseUrl: "http://localhost", enabled: true, billing: "local", dialect: "openai-chat" }] },
  }));
  const requests: GenerationRequest[] = [];
  const input = new PassThrough(), output = new PassThrough();
  const server = startRpcServer({
    input, output,
    sessionFactory: () => createAgentSession({
      cwd, homeDir, model: "mock", autoMemory: false, persistGoalState: false,
      enableLocalPlugins: false, enableLifecycleHooks: false, enableMcpTools: false,
      enableSearchTools: false, enableWebTools: false, enableKnowledgeTools: false, enableOrchestrationTools: false,
      streamFn: async function* (request) {
        const judge = JSON.stringify(request.system).includes("strict verification judge");
        if (!judge) requests.push(request);
        yield { type: "text_delta", text: judge ? JSON.stringify({ verdict: "done", reason: "Verified" }) : "ok" };
        yield { type: "done", stopReason: "end_turn" };
      },
    }),
  });
  const lines = new JsonRpcLineBuffer();
  const replies = new Map<number, (frame: { result?: unknown; error?: { message: string } }) => void>();
  output.on("data", (chunk: Buffer) => {
    for (const msg of lines.push(chunk)) {
      if (msg.kind !== "response") continue;
      const id = Number(msg.frame.id);
      replies.get(id)?.(msg.frame);
      replies.delete(id);
    }
  });
  let seq = 0;
  const rpc = (method: string, params: Record<string, unknown>) => new Promise<unknown>((resolve, reject) => {
    const id = ++seq;
    replies.set(id, ({ result, error }) => error ? reject(new Error(error.message)) : resolve(result));
    input.write(encodeJsonRpcRequest(id, method, params));
  });
  let promptResult: Promise<unknown> | undefined;
  host.request.mockReset().mockImplementation((method: string, params: Record<string, unknown>) => {
    if (!method.startsWith("session.")) return Promise.resolve({});
    const result = rpc(method, params);
    if (method === "session.prompt") promptResult = result;
    return result;
  });
  const runtime = new DesktopMainRuntime();
  stop = async () => { await server.stop(); runtime.shutdownSyncCleanup(); };
  const { ipcBus } = runtime as unknown as { ipcBus: DesktopIpcBus };
  const invoke = async (method: string, params: object) => {
    const result = await ipcBus.handleRpcInvoke("file:///desktop/index.html", { method, params });
    if (!result.ok) throw new Error(result.message);
    return result.data as SessionDetail;
  };
  const sessionId = (await invoke("session.create", { cwd })).summary.id;
  const send = async (prompt: string, attachments?: ConversationAttachment[]) => {
    promptResult = undefined;
    await invoke("session.prompt", { sessionId, prompt, attachments });
    expect(promptResult).toBeDefined();
    await promptResult;
    const detail = await invoke("session.get", { sessionId });
    expect(detail.summary.status).toBe("done");
    expect(detail.messages.filter((m) => m.role === "user").at(-1)?.content).toBe(prompt);
    return lastInput();
  };
  const lastInput = () => {
    const parts = requests.at(-1)?.messages.findLast((m) => m.role === "user")?.content;
    if (!parts) throw new Error("Missing user message in model request");
    return { text: parts.flatMap((p) => p.type === "text" ? [p.text] : []).join("\n"), images: parts.filter((p) => p.type === "image") };
  };
  const write = (rel: string, content: string) => {
    const abs = path.join(cwd, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  };
  return { cwd, write, send, rpc, lastInput };
}

describe("#217 workspace file mentions", () => {
  it("sends one copy of all 30 lines on an idle desktop turn", async () => {
    const { send, write } = await launch();
    const lines = Array.from({ length: 30 }, (_, i) => `unique-marker-${i + 1}`);
    write("source.md", lines.join("\n"));
    const { text } = await send("Count all lines supplied from source.md, counting repeated copies of the file excerpt. Do not call another tool. @source.md");
    expect(text.match(/^\[Referenced File /gm)).toHaveLength(1);
    expect(text.match(/^unique-marker-\d+$/gm)).toEqual(lines);
  });

  it("keeps ranges, folders, non-file context and images without expanding references inside excerpts or attachments", async () => {
    const { send, write } = await launch();
    write("文档/(路由)/[id].md", "before-range\nselected-one\nselected-two @nested.md\nafter-range");
    write("nested.md", "nested-marker");
    write("attachment-only.md", "attachment-only-marker");
    write("more.md", "skip-first\nsecond-marker\nskip-third");
    write("AGENTS.md", "rule-marker");
    const { text, images } = await send("请看@文档/(路由)/[id].md:2-3。 @./文档/(路由)/[id].md @文档/ @more.md#L2-L2 @rule:workspace-agents", [
      { id: "file", kind: "file", name: "note.txt", textContent: "attached-marker @attachment-only.md" },
      { id: "image", kind: "image", name: "icon.png", previewDataUrl: "data:image/png;base64,AAAA" },
    ]);
    expect(text.match(/selected-one/g)).toHaveLength(1);
    expect(text).toContain("selected-two @nested.md");
    expect(text).toContain("[Referenced Directory @文档/]");
    expect(text).toContain("second-marker");
    expect(text).toContain("[Referenced Rule ");
    expect(text).toContain("rule-marker");
    expect(text).toContain("attached-marker @attachment-only.md");
    expect(text).not.toMatch(/before-range|after-range|skip-first|skip-third|nested-marker|attachment-only-marker/);
    expect(images).toMatchObject([{ source: { data: "AAAA" } }]);
  });

  it("keeps the desktop truncation notice and rejects workspace escapes", async () => {
    const { cwd, send, write } = await launch();
    write("long.md", "start-marker\n" + "x".repeat(48_000) + "end-marker");
    write("../outside/private.md", "outside-marker");
    fs.symlinkSync(path.resolve(cwd, "../outside"), path.join(cwd, "linked"), "junction");
    const { text } = await send("Read @long.md @../outside/private.md @linked/private.md");
    expect(text.match(/start-marker/g)).toHaveLength(1);
    expect(text).toContain("[Truncated at ");
    expect(text).not.toMatch(/end-marker|outside-marker/);
  });

  it("reads a file only once through two workspace paths to the same target", async () => {
    const { cwd, send, write } = await launch();
    write("original/source.md", "same-target-marker");
    fs.symlinkSync(path.join(cwd, "original"), path.join(cwd, "alias"), "junction");
    const reads = vi.spyOn(WorkspaceService.prototype, "readWorkspaceFile");
    const { text } = await send("Compare @original/source.md and @alias/source.md");
    expect(text.match(/same-target-marker/g)).toHaveLength(1);
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it("respects a binary file decision even when no text block was appended", async () => {
    const { send, write } = await launch();
    write("binary.dat", "binary-marker\0data");
    const { text } = await send("Inspect @binary.dat");
    expect(text).toBe("Inspect @binary.dat");
  });

  it("hydrates files introduced by a prompt template separately from desktop arguments", async () => {
    const { send, write } = await launch();
    write(".zenshi/prompts/inspect.md", "Compare $ARGUMENTS with @guide.md");
    write("source.md", "argument-marker\n@nested.md");
    write("guide.md", "guide-marker");
    write("nested.md", "unrequested-marker");
    const { text } = await send("/inspect @source.md");
    expect(text).toContain("Compare @source.md with @guide.md");
    expect(text.match(/argument-marker/g)).toHaveLength(1);
    expect(text.match(/guide-marker/g)).toHaveLength(1);
    expect(text).not.toContain("unrequested-marker");
  });

  it("keeps standalone RPC hydration even when user text looks like a file header", async () => {
    const { cwd, write, rpc, lastInput } = await launch();
    write("source.md", "standalone-marker");
    const { sessionId } = await rpc("session.create", { cwd }) as { sessionId: string };
    await rpc("session.prompt", { sessionId, prompt: "[Referenced File source.md]\n@source.md @source.md" });
    expect(lastInput().text.match(/standalone-marker/g)).toHaveLength(1);
  });

  it("includes a desktop goal's file once", async () => {
    const { send, write } = await launch();
    write("source.md", "goal-file-marker");
    const { text } = await send("/goal Verify @source.md");
    expect(text).toContain("Standing Autonomous Goal Activated");
    expect(text.match(/goal-file-marker/g)).toHaveLength(1);
  });
});
