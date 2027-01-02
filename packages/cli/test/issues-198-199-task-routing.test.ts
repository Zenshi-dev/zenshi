import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createOrchestrationToolset } from "../src/orchestration-tools.js";
import { startRpcServer } from "../src/rpc-server.js";
import type { AgentSessionHandle, CreateAgentSessionOptions } from "../src/sdk.js";

const mocks = vi.hoisted(() => ({ spawn: vi.fn(), terminate: vi.fn() }));
vi.mock("node:child_process", async (load) => ({
  ...await load<typeof import("node:child_process")>(), spawn: mocks.spawn,
}));
vi.mock("@zenshi/core", async (load) => ({
  ...await load<typeof import("@zenshi/core")>(), terminateProcessTree: mocks.terminate,
}));

function child(pid: number) {
  return Object.assign(new EventEmitter(), {
    pid, stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(),
  });
}

function session(sessionId: string, opts: CreateAgentSessionOptions) {
  const tools = createOrchestrationToolset({
    parentSessionId: sessionId, cwd: ".", getModel: () => "test", searchTools: [],
    streamFn: async function* () { throw new Error("Unexpected model call"); },
    onBackgroundTaskUpdate: opts.onBackgroundTaskUpdate,
  });
  return {
    sessionId, tools, cwd: ".", agent: { model: "test", stablePrefix: { prefixHash: "test" }, isRunning: false },
    session: { getLeafId: () => null }, subscribe: () => () => {}, getStats: () => ({}), listBranches: () => [],
    listBackgroundTasks: vi.fn(tools.listBackgroundTasks),
    sendBackgroundTaskInput: vi.fn(tools.sendTaskInput), killBackgroundTask: vi.fn(tools.killTask),
    prompt: vi.fn(), abort: vi.fn(), close: vi.fn(async () => {}), waitForIdle: async () => true,
  };
}

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const dispose of cleanup.splice(0)) await dispose();
  vi.resetAllMocks();
});

function harness() {
  const input = new PassThrough(), output = new PassThrough();
  const handles: ReturnType<typeof session>[] = [];
  const updates: object[] = [];
  const replies = new Map<number, (result: Record<string, unknown>) => void>();
  const server = startRpcServer({ input, output, sessionFactory: async (opts) => {
    const handle = session(`chat-${handles.length}`, opts);
    handles.push(handle);
    return handle as unknown as AgentSessionHandle;
  } });
  cleanup.push(() => server.stop());
  output.on("data", (chunk) => {
    const frame = JSON.parse(chunk.toString());
    if (frame.method === "task.updated") updates.push(frame.params);
    if (frame.id) replies.get(frame.id)?.(frame.result ?? { error: frame.error });
  });
  let seq = 0;
  const call = (method: string, params = {}) => new Promise<Record<string, unknown>>((resolve) => {
    const id = ++seq;
    replies.set(id, resolve);
    input.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  const create = async (params = {}) => {
    const result = await call("session.create", params);
    expect(result.error).toBeUndefined();
    return handles.at(-1)!;
  };
  return { call, create, updates };
}

describe("shared background task controls", () => {
  it("routes an update, input and stop to one owner across chats and rejects stale controls", async () => {
    const { create, call, updates } = harness();
    const a = await create(), b = await create();
    const left = child(101), right = child(102), other = child(103);
    mocks.spawn.mockReturnValueOnce(left).mockReturnValueOnce(right).mockReturnValueOnce(other);
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const started = Promise.all([a, b, b].map((s) => s.tools.spawnTask({ cwd: ".", command: s.sessionId })));
    await vi.advanceTimersByTimeAsync(150);
    const tasks = await started;
    vi.useRealTimers();
    expect(new Set(tasks.map((t) => t.taskId)).size).toBe(3);
    const { taskId } = tasks[1]!;
    const owner = { taskId, sessionId: b.sessionId };
    expect(updates[1]).toMatchObject({ id: taskId, sessionId: b.sessionId });
    expect((await call("tasks.list")).tasks).toMatchObject(updates);
    a.listBackgroundTasks.mockClear();
    expect(await call("tasks.sendInput", { ...owner, input: "only B" })).toEqual({ ok: true });
    expect(right.stdin.read().toString()).toBe("only B\n");
    expect(left.stdin.read()).toBeNull();
    expect(other.stdin.read()).toBeNull();
    expect(updates.at(-1)).toMatchObject({ id: taskId, logLines: ["> only B"] });
    expect(await call("tasks.kill", { ...owner, sessionId: "missing" })).toEqual({ ok: false });
    mocks.terminate.mockResolvedValueOnce(undefined);
    expect(await call("tasks.kill", owner)).toEqual({ ok: false });
    expect(b.tools.listBackgroundTasks()[0]?.status).toBe("running");
    mocks.terminate.mockImplementationOnce(async (pid: number) => {
      expect(pid).toBe(right.pid);
      right.emit("close", null);
    });
    expect(await call("tasks.kill", owner)).toEqual({ ok: true });
    expect(await call("tasks.kill", owner)).toEqual({ ok: false });
    expect(updates.at(-1)).toMatchObject({ id: taskId, status: "stopped" });
    expect(a.listBackgroundTasks).not.toHaveBeenCalled();
    expect(a.sendBackgroundTaskInput).not.toHaveBeenCalled();
    expect(a.killBackgroundTask).not.toHaveBeenCalled();
    expect(await call("tasks.sendInput", { taskId: tasks[2]!.taskId, input: "third" })).toEqual({ ok: true });
    expect(other.stdin.read().toString()).toBe("third\n");
    left.emit("close", 0);
    other.emit("close", 0);
    expect(await b.tools.killTask(tasks[2]!.taskId)).toBe(false);
    expect(mocks.terminate).toHaveBeenCalledTimes(2);
  });

  it("refuses ambiguous legacy IDs without probing either process", async () => {
    const { create, call } = harness();
    const a = await create(), b = await create();
    for (const s of [a, b]) s.listBackgroundTasks.mockReturnValue([{
      id: "task_1", title: "test", command: "test", cwd: ".", startedAt: 1, source: "command", status: "running", logLines: [],
    }]);
    for (const method of ["tasks.kill", "tasks.sendInput"]) {
      expect(await call(method, { taskId: "task_1", input: "x" })).toEqual({ ok: false });
    }
    for (const s of [a, b]) {
      expect(s.sendBackgroundTaskInput).not.toHaveBeenCalled();
      expect(s.killBackgroundTask).not.toHaveBeenCalled();
    }
  });

  it("cancels a preparing scheduled prompt by run ID without changing the active chat", async () => {
    const { create, call } = harness();
    const chat = await create();
    const scheduledRunId = "run-new";
    const run = await create({ scheduledRunId });
    const target = { sessionId: run.sessionId, scheduledRunId };
    expect((await call("session.list")).activeSessionId).toBe(chat.sessionId);
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => { release = resolve; });
    run.prompt.mockImplementation(async (_text: string, opts: { signal: AbortSignal }) => {
      await waiting;
      return { stopReason: opts.signal.aborted ? "cancelled" : "end_turn" };
    });
    const prompt = call("session.prompt", { ...target, prompt: "automation" });
    try {
      for (const method of ["session.abort", "session.dispose"]) {
        expect(await call(method, { ...target, scheduledRunId: "run-old" })).toMatchObject({ ok: false });
        expect(await call(method, { ...target, sessionId: chat.sessionId })).toMatchObject({ ok: false });
      }
      expect(run.abort).not.toHaveBeenCalled();
      expect(await call("session.abort", target)).toMatchObject({ ok: true, idle: true });
      expect(run.abort).toHaveBeenCalledOnce();
      expect(chat.abort).not.toHaveBeenCalled();
      expect(chat.close).not.toHaveBeenCalled();
    } finally { release(); }
    expect(await prompt).toEqual({ stopReason: "cancelled" });
    expect(await call("session.abort", target)).toMatchObject({ ok: false });
    expect(await call("session.dispose", target)).toMatchObject({ disposed: true });
    expect(run.close).toHaveBeenCalledOnce();
  });
});
