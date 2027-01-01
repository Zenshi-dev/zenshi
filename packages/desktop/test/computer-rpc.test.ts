import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTokenUsage } from "@zenshi/ai";
import type { StreamGeneratorFn } from "@zenshi/core";
import { createAgentSession, type AgentSessionHandle } from "../../cli/src/sdk.js";
import { startRpcServer } from "../../cli/src/rpc-server.js";
import { ComputerController } from "../src/main/computer-controller.js";
import {
  dispatchComputerRequest,
  encodeJsonRpcRequest,
  encodeJsonRpcResponse,
  JsonRpcLineBuffer,
} from "../src/main/sidecar.js";
import { COMPUTER_ERROR_CODES, type ComputerActionRequest, type ComputerActionResult } from "../src/shared/computer-types.js";

const dirs: string[] = [];
function workspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-computer-rpc-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

// All dispatches terminate here. Never issue a native command or take a real screenshot.
function mockDesktop(dir: string) {
  const controller = new ComputerController({ configPath: path.join(dir, "computer.json"), platform: "win32" });
  const backend = vi.spyOn(controller as unknown as {
    dispatchBackendAction(req: ComputerActionRequest, signal: AbortSignal): Promise<ComputerActionResult>;
  }, "dispatchBackendAction").mockImplementation(async ({ action }) => ({ ok: true, action }));
  return { controller, backend };
}

const click = { action: "click", app: "editor", x: 50, y: 75 } as const;
const localId = "desktop-thread";

describe("Managed computer turns", () => {
  it("binds real deferred Agent calls to the interactive RPC owner, stops retries and accepts a new prompt", async () => {
    const cwd = workspace();
    const { controller, backend } = mockDesktop(cwd);
    const record = { summary: { id: localId }, remoteSessionId: "", activeRunToken: "" };
    const requests: Record<string, unknown>[] = [];
    const actions: ComputerActionResult[] = [];
    const externalApprovals: Record<string, unknown>[] = [];
    const cancellations: unknown[] = [];
    const shell = vi.fn(async () => ({ content: "mock", isError: false }));
    let pendingAbort!: () => void;
    const waitingForApproval = new Promise<void>((resolve) => { pendingAbort = resolve; });
    const input = new PassThrough();
    const output = new PassThrough();
    const lines = new JsonRpcLineBuffer();
    const replies = new Map<number, (result: Record<string, unknown>) => void>();
    let agent: AgentSessionHandle | undefined;
    let step = 0;
    let script: ("click" | "shell")[] = [];
    const streamFn: StreamGeneratorFn = async function* () {
      step++;
      const action = script.shift();
      if (!action) {
        yield { type: "text_delta", text: "Finished" };
        yield { type: "done", stopReason: "end_turn", usage: createTokenUsage({ input: 10, output: 1 }) };
        return;
      }
      // Fake model tries to supply its own scope, then repeats despite Stop in the next model step.
      const args = action === "click" ? { ...click, turnId: "forged", sessionId: "other" } : { command: "xdotool click 1" };
      yield { type: "tool_call_end", id: `call-${step}`, name: action === "click" ? "computer" : "bash", arguments: args, argumentsJson: JSON.stringify(args) };
      yield { type: "done", stopReason: "tool_use", usage: createTokenUsage({ input: 10, output: 4 }) };
    };
    const rpc = startRpcServer({
      input, output,
      sessionFactory: async (options) => {
        agent = await createAgentSession({
          ...options, cwd, homeDir: cwd, streamFn, autoMemory: false, autoCompact: false,
          extraTools: [{ schema: { name: "bash", description: "Mock", parameters: { type: "object", properties: { command: { type: "string" } } } }, execute: shell }],
          enableSkills: false, enableLifecycleHooks: false, enableLocalPlugins: false,
          enableSearchTools: false, enableWebTools: false, enableMcpTools: false, enableKnowledgeTools: false,
        });
        return agent;
      },
    });
    output.on("data", (chunk: Buffer) => {
      for (const message of lines.push(chunk)) {
        if (message.kind === "response") {
          const frame = message.frame;
          replies.get(Number(frame.id))?.((frame.result ?? { error: frame.error }) as Record<string, unknown>);
        } else if (message.kind === "notification" && message.frame.method === "computer.cancel") {
          cancellations.push(message.frame.params);
          controller.stop(localId);
        } else if (message.kind === "server-request") {
          const { method, id, params = {} } = message.frame;
          if (method === "approval.request") {
            externalApprovals.push(params);
            input.write(encodeJsonRpcResponse(id, { decision: "decline" }));
            continue;
          }
          if (method !== "computer.request") throw new Error(`Unexpected method ${method}`);
          requests.push(params);
          const result = dispatchComputerRequest([record], params, controller);
          const pending = controller.getSnapshot().pendingApprovals[0];
          if (pending && record.activeRunToken === "run-abort") {
            pendingAbort();
          } else if (pending) {
            controller.resolveApproval(pending.requestId, "allow_once");
            if (step === 1) controller.stop(); // Stop wins in the same tick as approval.
          }
          void result.then((value) => {
            actions.push(value);
            input.write(encodeJsonRpcResponse(id, value));
          });
        }
      }
    });
    let id = 0;
    const call = (method: string, params: Record<string, unknown>) => new Promise<Record<string, unknown>>((resolve) => {
      replies.set(++id, resolve);
      input.write(encodeJsonRpcRequest(id, method, params));
    });
    const prompt = async (turnId: string, ...steps: typeof script) => {
      script = steps;
      controller.beginTurn(localId, turnId);
      record.activeRunToken = turnId;
      const result = await call("session.prompt", { sessionId: record.remoteSessionId, computerTurnId: turnId, prompt: "Click the desktop window" });
      controller.endTurn(localId);
      record.activeRunToken = "";
      if (turnId === "run-abort") expect(result.stopReason).toBe("cancelled");
      else expect(result).toMatchObject({ finalText: "Finished" });
    };
    try {
      const standalone = await call("session.create", { cwd });
      expect(standalone.sessionId).toBeTruthy();
      expect(agent!.agent.getDeferredToolSchemas().map((tool) => tool.name)).not.toContain("computer");
      const created = await call("session.create", { cwd, enableComputerTool: true, enableBrowserTool: true });
      record.remoteSessionId = String(created.sessionId);
      expect(record.remoteSessionId).not.toBe(localId);
      expect(agent!.agent.getDeferredToolSchemas().map((tool) => tool.name)).toEqual(expect.arrayContaining(["computer", "browser"]));
      expect(agent!.agent.getActiveToolSchemas().map((tool) => tool.name)).not.toContain("computer");
      controller.updateSettings({ enabled: true });
      await prompt("run-a", "click", "click", "shell");
      expect(externalApprovals).toEqual([]);
      expect(shell).not.toHaveBeenCalled();
      expect(requests).toHaveLength(2);
      expect(requests[0]).toMatchObject({ sessionId: record.remoteSessionId, turnId: "run-a" });
      expect(actions.map((action) => action.ok)).toEqual([false, false]);
      expect(actions[1]?.error).toMatch(/stopped/i);
      expect(backend).not.toHaveBeenCalled();
      expect(controller.getSnapshot().pendingApprovals).toEqual([]);
      await prompt("run-b", "click");
      expect(backend).toHaveBeenCalledTimes(1);
      expect(backend.mock.calls[0]?.[0]).toMatchObject({ ...click, sessionId: localId, turnId: "run-b" });
      expect(controller.getSnapshot()).toMatchObject({ busy: false, active: false, overlay: { phase: "ended" } });
      controller.updateSettings({ enabled: false });
      await prompt("run-c", "click", "shell");
      expect(externalApprovals).toEqual([]);
      expect(actions.at(-1)?.error).toMatch(/disabled/i);
      expect(backend).toHaveBeenCalledTimes(1);
      expect((await dispatchComputerRequest([record], requests[0]!, controller)).ok).toBe(false);
      controller.updateSettings({ enabled: true });
      await prompt("run-review", "shell", "shell", "click");
      expect(backend).toHaveBeenCalledTimes(1);
      expect(externalApprovals).toHaveLength(1);
      expect(externalApprovals[0]).toMatchObject({ externalDesktopInput: true, computerTurnId: "run-review" });
      expect(shell).not.toHaveBeenCalled();
      const aborted = prompt("run-abort", "click");
      await waitingForApproval;
      await call("session.abort", { sessionId: record.remoteSessionId });
      await aborted;
      expect(cancellations).toEqual([{ sessionId: record.remoteSessionId, turnId: "run-abort" }]);
      expect(controller.getSnapshot()).toMatchObject({ active: false, busy: false, pendingApprovals: [] });
    } finally {
      controller.dispose();
      await rpc.stop();
    }
  });

  it("keeps a pending request exclusive, rejects a late approval and honors a live disable", async () => {
    const { controller, backend } = mockDesktop(workspace());
    controller.updateSettings({ enabled: true });
    controller.beginTurn(localId, "a");
    const request = { ...click, sessionId: localId, turnId: "a" };
    const first = controller.executeAction(request);
    const pending = controller.getSnapshot().pendingApprovals[0]!;
    expect(pending.sessionId).toBe(localId);
    expect(controller.getSnapshot()).toMatchObject({ active: true, busy: true, overlay: { phase: "waiting" } });
    expect((await controller.executeAction(request)).errorCode).toBe(COMPUTER_ERROR_CODES.BUSY);
    controller.stop("another-session");
    expect(controller.getSnapshot().pendingApprovals).toHaveLength(1);
    expect(controller.canReviewExternalInput(localId, "a")).toBe(true);
    controller.updateSettings({ enabled: false });
    controller.updateSettings({ enabled: true });
    expect(controller.canReviewExternalInput(localId, "a")).toBe(false);
    expect(controller.resolveApproval(pending.requestId, "always_allow").ok).toBe(false);
    expect((await first).ok).toBe(false);
    expect(controller.getSnapshot()).toMatchObject({ active: false, busy: false, overlay: { phase: "stopped" } });
    controller.beginTurn(localId, "a");
    expect((await controller.executeAction(request)).ok).toBe(false);
    controller.endTurn(localId);
    expect((await controller.executeAction(request)).ok).toBe(false);
    expect(backend).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("cancels a running action and ignores its late success without unlocking a new owner", async () => {
    const { controller, backend } = mockDesktop(workspace());
    controller.updateSettings({ enabled: true, alwaysAllowedAppIds: [click.app] });
    controller.beginTurn(localId, "a");
    let complete!: () => void;
    let started!: () => void;
    const running = new Promise<void>((resolve) => { started = resolve; });
    backend.mockImplementationOnce(({ action }) => new Promise((resolve) => {
      complete = () => resolve({ ok: true, action });
      started();
    }));
    const first = controller.executeAction({ ...click, sessionId: localId, turnId: "a" });
    await running;
    expect(controller.getSnapshot().overlay.phase).toBe("operating");
    controller.stop();
    expect(backend.mock.calls[0]?.[1].aborted).toBe(true);
    expect((await first).ok).toBe(false); // Stop never waits on a non-cancellable OS API.
    controller.beginTurn(localId, "b");
    const second = controller.executeAction({ ...click, app: "editor2", sessionId: localId, turnId: "b" });
    complete();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(controller.getSnapshot()).toMatchObject({ busy: true, active: true, overlay: { phase: "waiting" } });
    controller.endTurn(localId);
    expect((await second).ok).toBe(false);
    expect(backend).toHaveBeenCalledTimes(1);
    controller.dispose();
  });

  it("requires live permissions and a visible stop control, including managed discovery", async () => {
    const { controller, backend } = mockDesktop(workspace());
    const request = { action: "list_windows", sessionId: localId } as const;
    expect((await controller.executeAction(request)).ok).toBe(false);
    controller.updateSettings({ enabled: true });
    vi.spyOn(controller, "getPermissionState").mockReturnValueOnce("pending");
    expect((await controller.executeAction(request)).errorCode).toBe(COMPUTER_ERROR_CODES.PENDING_PERMISSION);
    vi.spyOn(controller as unknown as { waitForOverlay(): Promise<boolean> }, "waitForOverlay").mockResolvedValueOnce(false);
    expect((await controller.executeAction(request)).ok).toBe(false);
    expect(backend).not.toHaveBeenCalled();
    controller.dispose();
  });
});
