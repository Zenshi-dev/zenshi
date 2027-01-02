import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StreamGeneratorFn } from "@zenshi/core";
import { startRpcServer } from "../../cli/src/rpc-server.js";
import { createAgentSession } from "../../cli/src/sdk.js";
import { DesktopMainRuntime } from "../src/main/index.js";
import type { DesktopIpcBus } from "../src/main/ipc-bus.js";
import type { SidecarSupervisorOptions } from "../src/main/sidecar.js";
import { createDefaultSettings, WorkspaceService } from "../src/main/workspace-service.js";
import type { QueuedTurnItem, SessionDetail } from "../src/shared/contracts.js";

const transport = vi.hoisted(() => ({
  dir: "", options: undefined as SidecarSupervisorOptions | undefined, request: vi.fn(), ready: false,
}));
vi.mock("electron", () => ({
  app: {
    setName: vi.fn(), setPath: vi.fn(), setAppUserModelId: vi.fn(), disableHardwareAcceleration: vi.fn(),
    getPath: () => transport.dir || os.tmpdir(), getVersion: () => "0.0.0", getLocale: () => "en-US",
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
    constructor(options: SidecarSupervisorOptions) { transport.options = options; }
    getStatus() { return { state: transport.ready ? "ready" : "stopped" }; }
    request = transport.request;
  },
}));

const base64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const image = { id: "img", kind: "image", name: "image.png", previewDataUrl: `data:image/png;base64,${base64}` };
const imagePart = { type: "image", source: { type: "base64", mediaType: "image/png", data: base64 } };
const paste = { id: "paste", kind: "context", chipKind: "paste", name: "Snippet", textContent: "local_marker\n" + "line\n".repeat(24) };
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
  vi.restoreAllMocks();
});

function latch() {
  let open!: () => void;
  const ready = new Promise<void>((resolve) => { open = resolve; });
  return { open, ready };
}

type Result = { ok: boolean; queuedTurns: QueuedTurnItem[]; mode?: string };
async function launch() {
  const cwd = transport.dir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-queue-bridge-"));
  transport.ready = false;
  const state = path.join(cwd, "zenshi-state");
  fs.mkdirSync(state);
  const defaults = createDefaultSettings();
  fs.writeFileSync(path.join(state, "settings.json"), JSON.stringify({
    ...defaults, appearance: { ...defaults.appearance, desktopNotifications: false },
    routing: { ...defaults.routing, activeGroupId: "group/mock",
      groups: [{ id: "group/mock", label: "Mock", strategy: "sequential", endpointIds: ["mock"] }],
      endpoints: [{ id: "mock", model: "mock", label: "Mock", baseUrl: "http://localhost", enabled: true, billing: "local", dialect: "openai-chat" }] },
  }));
  vi.spyOn(WorkspaceService.prototype, "getGitStatus").mockRejectedValue(new Error("No repository"));
  const first = latch(), release = latch(), interrupted = latch();
  const requests: Parameters<StreamGeneratorFn>[0][] = [];
  const input = new PassThrough(), output = new PassThrough();
  const replies = new Map<number, (result: Record<string, unknown>) => void>();
  let seq = 0, remote = "";
  const rpc = (method: string, params: object) => new Promise<Record<string, unknown>>((resolve) => {
    const id = ++seq;
    replies.set(id, resolve);
    input.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  createInterface({ input: output }).on("line", (line) => {
    const frame = JSON.parse(line);
    if (frame.method) transport.options!.onNotification?.(frame.method, frame.params);
    else {
      replies.get(frame.id)?.(frame.result ?? { error: frame.error });
      replies.delete(frame.id);
    }
  });
  const server = startRpcServer({
    input, output,
    sessionFactory: () => createAgentSession({
      cwd, homeDir: cwd, model: "mock", autoMemory: false, enableLocalPlugins: false, enableSearchTools: false,
      enableMcpTools: false, enableWebTools: false, enableOrchestrationTools: false, enableKnowledgeTools: false,
      streamFn: async function* (req, opts) {
        requests.push(req);
        if (requests.length === 1) {
          opts?.signal?.addEventListener("abort", interrupted.open, { once: true });
          first.open();
          await Promise.race([release.ready, interrupted.ready]);
        }
        yield { type: "text_delta", text: "ok" };
        yield { type: "done", stopReason: "end_turn" };
      },
    }),
  });
  transport.request.mockReset().mockImplementation(async (method: string, params: object) => {
    if (!method.startsWith("session.")) return {};
    const result = await rpc(method, params);
    if (result.error) throw new Error(JSON.stringify(result.error));
    if (method === "session.create") remote = String(result.sessionId);
    return result;
  });
  const runtime = new DesktopMainRuntime();
  cleanup.push(async () => {
    release.open();
    await server.stop();
    runtime.shutdownSyncCleanup();
    fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
  });
  const { ipcBus } = runtime as unknown as { ipcBus: DesktopIpcBus };
  const invoke = async (method: string, params: object) => {
    const result = await ipcBus.handleRpcInvoke("file:///desktop/index.html", { method, params });
    if (!result.ok) throw new Error(result.message);
    return result.data;
  };
  const sessionId = (await invoke("session.create", { cwd }) as SessionDetail).summary.id;
  const call = (method: string, params = {}) => invoke(method, { sessionId, ...params }) as Promise<Result>;
  const detail = () => invoke("session.get", { sessionId }) as Promise<SessionDetail>;
  const start = async () => {
    transport.ready = true;
    await call("session.prompt", { prompt: "start" });
    await first.ready;
  };
  const finish = async () => {
    release.open();
    await vi.waitFor(async () => expect((await detail()).summary.status).toBe("done"));
    return detail();
  };
  return {
    start, finish, call, detail, requests, interrupted,
    engine: (method: string, params = {}) => rpc(method, { sessionId: remote, ...params }),
    notify: (event: object) => transport.options!.onNotification!("session.event", { sessionId: remote, event }),
    approval: () => transport.options!.onServerRequest!("approval.request", {
      sessionId: remote, requestId: "decision", toolName: "edit", toolCallId: "tool", args: {},
    }),
  };
}

describe("desktop queue through the in-memory RPC and model loop", () => {
  it("replays original IDs, orders attachment-only rows, and cancels just the selected paste", async () => {
    const h = await launch();
    const local = await h.call("session.followUp", { instruction: "same", attachments: [image] });
    const photo = local.queuedTurns[0]!;
    const unsent = await h.call("session.followUp", { instruction: "remove before startup" });
    expect((await h.call("session.cancelQueued", { turnId: unsent.queuedTurns[1]!.id })).ok).toBe(true);
    await h.start();
    const cancelled = (await h.call("session.followUp", { instruction: "same", attachments: [paste] })).queuedTurns.at(-1)!;
    const only = (await h.call("session.followUp", { instruction: "", attachments: [image] })).queuedTurns.at(-1)!;
    const kept = (await h.call("session.followUp", { instruction: "", attachments: [paste] })).queuedTurns.at(-1)!;
    expect((await h.call("session.reorderQueued", { orderedIds: [only.id, cancelled.id, kept.id, photo.id] })).ok).toBe(true);
    expect((await h.call("session.cancelQueued", { turnId: cancelled.id })).ok).toBe(true);
    expect(await h.engine("session.cancelQueued", { turnId: cancelled.id, text: "same" })).toMatchObject({ removed: false });
    await h.engine("session.followUp", { turnId: photo.id, instruction: "duplicate" });
    const result = await h.finish();
    expect(result.queuedTurns).toEqual([]);
    expect(h.requests).toHaveLength(4);
    expect(h.requests[1]!.messages.at(-1)?.content).toEqual([imagePart]);
    const snippet = JSON.stringify(h.requests[2]!.messages.at(-1)?.content);
    expect(snippet.match(/local_marker/g)).toHaveLength(1);
    expect(snippet).not.toContain("same");
    expect(h.requests[3]!.messages.at(-1)?.content).toEqual([{ type: "text", text: "same" }, imagePart]);
    expect(result.messages.filter((m) => m.role === "user").slice(1)).toMatchObject([
      { content: "", attachments: [image] }, { content: "", attachments: [paste] }, { content: "same", attachments: [image] },
    ]);
    expect(await h.engine("session.promoteQueued", { turnId: photo.id, instruction: "same" })).toMatchObject({ ok: false });
    expect(await h.engine("session.cancelQueued", { turnId: photo.id })).toMatchObject({ removed: false });
  });

  it.each(["steer", "promoteQueued"])("delivers the image once on %s with immediate interruption", async (method) => {
    const h = await launch();
    await h.start();
    const input = { instruction: "", attachments: [image] };
    if (method === "steer") {
      expect((await h.call("session.steer", { ...input, interrupt: true })).ok).toBe(true);
    } else {
      const turnId = (await h.call("session.followUp", input)).queuedTurns[0]!.id;
      const promoted = await h.call("session.promoteQueued", { turnId });
      expect(promoted).toMatchObject({ ok: true, mode: "steered" });
      expect(await h.engine("session.promoteQueued", { turnId })).toMatchObject({ ok: false });
    }
    await h.interrupted.ready;
    const result = await h.finish();
    expect(h.requests).toHaveLength(2);
    expect(h.requests[1]!.messages.at(-1)?.content).toEqual([imagePart]);
    expect(result.queuedTurns).toEqual([]);
    expect(result.messages.filter((m) => m.role === "user").slice(1)).toMatchObject([{ content: "", attachments: [image] }]);
  });

  it("requires a positive remove ACK and retains rows on failed requests and unrelated events", async () => {
    const h = await launch();
    await h.start();
    const row = (await h.call("session.followUp", { instruction: "same", attachments: [paste] })).queuedTurns[0]!;
    h.notify({ type: "followup_started", text: "same", turnId: "other" });
    h.notify({ type: "followup_started", text: "internal continuation" });
    h.notify({ type: "followup_started", text: "same", internal: true });
    for (const ack of [{ ok: true, removed: false }, { ok: true }, { ok: false, removed: true }, undefined]) {
      transport.request.mockResolvedValueOnce(ack);
      expect(await h.call("session.cancelQueued", { turnId: row.id })).toEqual({ ok: false, queuedTurns: [row] });
    }
    transport.request.mockRejectedValueOnce(new Error("offline"));
    expect((await h.call("session.promoteQueued", { turnId: row.id })).queuedTurns).toEqual([row]);
    const approval = h.approval();
    expect((await h.call("session.promoteQueued", { turnId: row.id })).ok).toBe(false);
    await h.call("session.respondApproval", { requestId: "decision", decision: "decline" });
    expect(await approval).toMatchObject({ decision: "decline" });
    expect((await h.call("session.cancelQueued", { turnId: row.id })).ok).toBe(true);
    transport.request.mockRejectedValueOnce(new Error("offline"));
    const failed = await h.call("session.followUp", { instruction: "retained", attachments: [image] });
    expect(failed.ok).toBe(false);
    expect((await h.finish()).queuedTurns).toMatchObject([{ text: "retained", attachments: [image] }]);
    expect(h.requests).toHaveLength(1);
  });

  it("accepts legacy raw attachments without duplicating hydrated content or images", async () => {
    const h = await launch();
    await h.start();
    await h.engine("session.followUp", {
      instruction: `review\n\n[Attached File: Snippet]\n${paste.textContent}`, attachments: [paste, image],
    });
    await h.engine("session.followUp", { instruction: "", attachments: [image], images: [{ mimeType: "image/png", base64 }] });
    await h.finish();
    expect(h.requests).toHaveLength(3);
    const parts = h.requests[1]!.messages.at(-1)?.content;
    expect(JSON.stringify(parts).match(/local_marker/g)).toHaveLength(1);
    expect(parts?.at(-1)).toEqual(imagePart);
    expect(h.requests[2]!.messages.at(-1)?.content).toEqual([imagePart]);
  });

  it("promotes an idle image with a single visible run and rejects missing image data", async () => {
    const h = await launch();
    await h.start();
    await h.finish();
    await expect(h.call("session.followUp", { instruction: "read", attachments: [{ ...image, previewDataUrl: "" }] })).rejects.toThrow(/image/);
    const turnId = (await h.call("session.followUp", { instruction: "", attachments: [image] })).queuedTurns[0]!.id;
    expect(await h.call("session.promoteQueued", { turnId })).toMatchObject({ ok: true, mode: "prompted" });
    const result = await h.finish();
    expect(h.requests).toHaveLength(2);
    expect(h.requests[1]!.messages.at(-1)?.content).toEqual([imagePart]);
    expect(result.messages.filter((m) => m.role === "user")).toHaveLength(2);
    expect(result.queuedTurns).toEqual([]);
  });
});
