import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { createTokenUsage } from "@zenshi/ai";
import { startRpcServer } from "../src/rpc-server.js";
import { createOrchestrationToolset, type SwarmDispatchState } from "../src/orchestration-tools.js";

vi.mock("../../../bundles/swarm/dist/index.js", () => import("../../../bundles/swarm/src/index.js"));

function latch() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => { open = resolve; });
  return { open, wait };
}
const usage = createTokenUsage({ input: 2, output: 1 });

it("isolates two swarms sharing a project and keeps the paused worker's next task until explicit resume", async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "swarm-scope-"));
  function setup(parentSessionId: string) {
    const first = latch(), done = latch(), release = latch();
    let state: SwarmDispatchState | undefined;
    const calls: string[] = [];
    const handle = createOrchestrationToolset({
      cwd, parentSessionId, getModel: () => "mock", searchTools: [],
      onSwarmUpdate: (_, next) => { state = next; },
      streamFn: async function* (request, opts) {
        calls.push(JSON.stringify(request.messages.at(-1)));
        if (calls.length === 1) {
          first.open();
          opts?.signal?.addEventListener("abort", release.open, { once: true });
          await release.wait;
        } else if (calls.at(-1)?.includes(`${parentSessionId}-second`)) done.open();
        yield { type: "text_delta", text: "Complete" };
        yield { type: "done", stopReason: "end_turn", usage };
      },
    });
    const tool = handle.tools.find((item) => item.schema.name === "swarm")!;
    const start = async () => {
      expect((await tool.execute({ action: "add", name: "worker", brief: `${parentSessionId}-first` }, { cwd })).isError).toBe(false);
      await first.wait;
      expect((await tool.execute({ action: "queue", name: "worker", tasks: [`${parentSessionId}-second`] }, { cwd })).isError).toBe(false);
    };
    return { start, calls, handle, state: () => state, done, release };
  }
  const a = setup("left"), b = setup("right");
  try {
    await a.start();
    await b.start();
    expect(a.state()?.scope).not.toEqual(b.state()?.scope);
    await a.handle.pauseSwarmWorkers();
    expect(a.state()).toMatchObject({ paused: true, pendingCount: 1 });
    expect(b.state()).toMatchObject({ paused: false, pendingCount: 1 });
    await a.handle.getSwarmStatus();
    b.release.open();
    await b.done.wait;
    expect(b.calls[1]).toContain("right-second");
    expect(a.calls).toHaveLength(1);
    await a.handle.resumeSwarmWorkers();
    await a.done.wait;
    expect(a.calls).toHaveLength(3);
    expect(a.calls[1]).toContain("left-first");
    expect(a.calls[2]).toContain("left-second");
    expect(a.state()?.paused).toBe(false);
  } finally {
    a.release.open(); b.release.open();
    await Promise.all([a.handle.dispose(), b.handle.dispose()]);
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

it.each(["resume", "discard"])("keeps session.abort pause through coordinator cancellation until %s", async (decision) => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "swarm-stop-rpc-"));
  const input = new PassThrough(), output = new PassThrough();
  const main = latch(), first = latch(), second = latch(), release = latch();
  const calls: string[] = [];
  const states: SwarmDispatchState[] = [];
  const responses = new Map<number, (data: Record<string, unknown>) => void>();
  let id = 0, step = 0, remainder = "";
  output.on("data", (chunk: Buffer) => {
    const lines = (remainder + chunk.toString()).split("\n");
    remainder = lines.pop()!;
    for (const line of lines) {
      const msg = JSON.parse(line);
      if (msg.method === "swarm.updated") states.push(msg.params);
      if (msg.id) responses.get(msg.id)?.(msg.result ?? { error: msg.error });
    }
  });
  const call = (method: string, params: Record<string, unknown>) => new Promise<Record<string, unknown>>((resolve) => {
    responses.set(++id, resolve);
    input.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  const server = startRpcServer({ input, output, defaultSessionOptions: {
    cwd, homeDir: cwd, model: "mock", autoMemory: false, enableLocalPlugins: false, enableLifecycleHooks: false,
    enableMcpTools: false, enableSkills: false, enableOrchestrationTools: true,
    streamFn: async function* (request, opts) {
      if (request.routingRole === "worker") {
        calls.push(JSON.stringify(request.messages.at(-1)));
        if (calls.length === 1) {
          first.open();
          const hold = latch();
          opts?.signal?.addEventListener("abort", hold.open, { once: true });
          await Promise.race([hold.wait, release.wait]);
        } else if (calls.at(-1)?.includes("queued")) second.open();
      } else if (step < 2) {
        const args = step++ === 0 ? { action: "add", name: "worker", brief: "running" } :
          { action: "queue", name: "worker", tasks: ["queued"] };
        yield { type: "tool_call_end", name: "swarm", id: `step-${step}`, arguments: args, argumentsJson: JSON.stringify(args) };
        yield { type: "done", stopReason: "tool_use", usage };
        return;
      } else if (step++ === 2) {
        main.open();
        const hold = latch();
        opts?.signal?.addEventListener("abort", hold.open, { once: true });
        await Promise.race([hold.wait, release.wait]);
      }
      yield { type: "text_delta", text: "Complete" };
      yield { type: "done", stopReason: "end_turn", usage };
    },
  } });
  try {
    const { sessionId } = await call("session.create", { cwd, enableMcpTools: false, enableLocalPlugins: false });
    const turn = call("session.prompt", { sessionId, prompt: "/swarm check queue" });
    await Promise.all([first.wait, main.wait]);
    expect(await call("session.abort", { sessionId, swarm: "pause" })).toMatchObject({ ok: true });
    expect(await turn).toMatchObject({ stopReason: "cancelled" });
    expect(states.at(-1)).toMatchObject({ paused: true, pendingCount: 1 });
    await call("session.prompt", { sessionId, prompt: "Review only" });
    expect(calls).toHaveLength(1);
    expect(await call("swarm.resume", {})).toHaveProperty("error");
    if (decision === "resume") {
      expect(await call("swarm.resume", { sessionId })).toMatchObject({ ok: true });
      await second.wait;
      expect(calls).toHaveLength(3);
      expect(calls[1]).toContain("running");
      expect(calls[2]).toContain("queued");
      expect(step).toBe(4); // A newer interactive turn superseded the interrupted coordinator.
    } else {
      await call("session.abort", { sessionId, swarm: "discard" });
      expect(await call("swarm.resume", { sessionId })).toHaveProperty("error");
      expect(calls).toHaveLength(1);
      expect(states.at(-1)).toMatchObject({ paused: false, pendingCount: 0 });
    }
  } finally {
    release.open();
    input.end();
    await server.closed;
    await server.stop();
    await fs.rm(cwd, { recursive: true, force: true, maxRetries: 3 });
  }
});
