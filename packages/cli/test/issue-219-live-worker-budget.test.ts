import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { createTokenUsage } from "@zenshi/ai";
import { SwarmRuntime } from "../../../bundles/swarm/src/index.js";
import { startRpcServer } from "../src/rpc-server.js";
import { createAgentSession } from "../src/sdk.js";

vi.mock("../../../bundles/swarm/dist/index.js", () => import("../../../bundles/swarm/src/index.js"));

function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => { open = resolve; });
  return { open, wait };
}

it.each(["open", "lazy", "initializing", "creating", "future"])(
  "#219 updates the worker budget during the %s phase and wakes queued prompts in the same session",
  async (phase) => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "swarm-live-budget-"));
    const input = new PassThrough(), output = new PassThrough();
    const loading = gate(), resume = gate(), finish = gate();
    const entered = [gate(), gate(), gate()];
    const workers: string[] = [];
    let pendingCount: number | undefined;
    let sequence = 0, shouldAdd = false;
    const calls = new Map<number, (result: Record<string, unknown>) => void>();
    output.on("data", (chunk: Buffer) => {
      const frame = JSON.parse(chunk.toString());
      if (frame.method === "swarm.updated") pendingCount = frame.params.pendingCount;
      if (frame.id) {
        calls.get(frame.id)?.(frame);
        calls.delete(frame.id);
      }
    });
    async function call(method: string, params: Record<string, unknown>) {
      const id = ++sequence;
      const frame = await new Promise<Record<string, unknown>>((resolve) => {
        calls.set(id, resolve);
        input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });
      expect(frame.error).toBeUndefined();
      return frame.result as Record<string, unknown>;
    }
    const configure = (maxParallelWorkers?: number) =>
      call("router.configure", { endpoints: [], groups: [], maxParallelWorkers });
    const usage = createTokenUsage({ input: 2, output: 1 });
    const server = startRpcServer({
      input, output,
      sessionFactory: async (options) => {
        const handle = await createAgentSession(options);
        if (phase === "creating") {
          loading.open();
          await resume.wait;
        }
        return handle;
      },
      defaultSessionOptions: {
        cwd, homeDir: cwd, model: "mock", autoMemory: false, autoCompact: false, enableLocalPlugins: false,
        enableLifecycleHooks: false, enableMcpTools: false, enableSkills: false, enableOrchestrationTools: true,
        streamFn: async function* (request, options) {
          if (request.routingRole === "worker") {
            const index = workers.push(JSON.stringify(request.messages.at(-1))) - 1;
            entered[index]!.open();
            options?.signal?.addEventListener("abort", finish.open, { once: true });
            await finish.wait;
          } else if (shouldAdd) {
            shouldAdd = false;
            const args = { action: "add", name: "review", brief: "Review", tasks: ["A", "B", "C"] };
            yield { type: "tool_call_end", name: "swarm", id: "add", arguments: args, argumentsJson: JSON.stringify(args) };
            yield { type: "done", stopReason: "tool_use", usage };
            return;
          }
          yield { type: "text_delta", text: "Complete" };
          yield { type: "done", stopReason: "end_turn", usage };
        },
      },
    });
    try {
      if (phase === "future") await configure(1);
      const creating = call("session.create", phase === "future" ? {} : { maxParallelWorkers: 3 });
      if (phase === "creating") {
        await loading.wait;
        await configure(1);
        resume.open();
      }
      const { sessionId } = await creating;
      const prompt = () => call("session.prompt", { sessionId, prompt: "/swarm review" });
      if (phase === "open") await prompt();
      if (phase === "initializing") {
        const init = SwarmRuntime.prototype.init;
        vi.spyOn(SwarmRuntime.prototype, "init").mockImplementationOnce(async function (this: SwarmRuntime) {
          loading.open();
          await resume.wait;
          return init.call(this);
        });
        const boot = prompt();
        await loading.wait;
        await configure(1);
        resume.open();
        await boot;
      }
      if (phase === "open" || phase === "lazy") await configure(1);
      await configure(); // Older clients can send unrelated router changes without a budget.
      shouldAdd = true;
      await prompt();
      await entered[0]!.wait;
      expect(pendingCount).toBe(2);
      expect(workers).toHaveLength(1);
      await configure(2.5);
      await entered[1]!.wait;
      expect(pendingCount).toBe(1);
      expect(workers).toHaveLength(2);
      await configure(0);
      await entered[2]!.wait;
      expect(pendingCount).toBe(0);
      expect(workers).toEqual(["A", "B", "C"].map((slice) => expect.stringContaining(`Slice target: ${slice}`)));
    } finally {
      resume.open();
      finish.open();
      vi.restoreAllMocks();
      await server.stop();
      await fs.rm(cwd, { recursive: true, force: true, maxRetries: 3 });
    }
  },
);
