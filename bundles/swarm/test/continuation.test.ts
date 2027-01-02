import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SwarmRuntime, type WorkerExecutor } from "../src/coordinator.js";
import { createSwarmTools } from "../src/tools.js";

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

const runtimes: SwarmRuntime[] = [];
async function setup(workerExecutor: WorkerExecutor, maxConcurrentWorkers = 2) {
  const repoRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "swarm-waves-"));
  const runtime = new SwarmRuntime({
    repoRoot, stateDir: path.join(repoRoot, "state"), workerExecutor, maxConcurrentWorkers,
  });
  runtimes.push(runtime);
  await runtime.init();
  const tools = createSwarmTools(runtime);
  const run = (name: string, args: Record<string, unknown>, agentName = "coordinator") =>
    tools.find((tool) => tool.schema.name === name)!.execute(args, { cwd: repoRoot, agentName });
  return { runtime, run };
}

afterEach(async () => {
  for (const runtime of runtimes.splice(0)) {
    await runtime.dispose();
    await fsp.rm(runtime.repoRoot, { recursive: true, force: true });
  }
});

describe("swarm follow-up assignments", () => {
  it("fills multiple waves on the first free worker without duplicating concurrent queue submissions", async () => {
    const slow = gate();
    const fast = gate();
    const calls: string[] = [];
    const { runtime, run } = await setup(async (ctx) => {
      calls.push(`${ctx.name}:${ctx.brief}`);
      if (ctx.brief === "first") {
        ctx.signal.addEventListener("abort", slow.release, { once: true });
        ctx.signal.addEventListener("abort", fast.release, { once: true });
        await (ctx.name === "team-1" ? slow : fast).promise;
      }
      await ctx.postMessage(`[done] ${ctx.brief}`);
    });
    await runtime.addMember({ name: "team", n: 2, brief: "first" });
    const args = { action: "queue", name: "team", tasks: ["second", "third", "fourth", "third"] };
    const results = await Promise.all([run("swarm", args), run("swarm", args)]);
    expect(results.map((res) => res.metadata?.accepted).sort()).toEqual([0, 3]);
    expect(runtime.getWorkStatus().pending).toHaveLength(3);
    const waiting = run("swarm_wait", { since: await runtime.board.getHead(), timeout_ms: 2000 });
    fast.release();
    expect((await waiting).content).toContain("[done] first");
    await runtime.waitForWorker("team-2");
    expect(calls.filter((c) => c.startsWith("team-2"))).toEqual([
      "team-2:first", "team-2:second", "team-2:third", "team-2:fourth",
    ]);
    expect(runtime.getWorkStatus().active).toEqual(["team-1"]);
    slow.release();
    await runtime.waitForAllWorkers();
    expect((await run("swarm", args)).metadata?.accepted).toBe(0);
    await runtime.postMessage("coordinator", "@team @all Thanks!");
    await runtime.postMessage("team-2", "@team-1 [done] repeated notice");
    await runtime.waitForAllWorkers();
    expect(calls).toHaveLength(5);
    expect((await runtime.getStatus()).work.pending).toEqual([]);
    const drained = await run("swarm_wait", {});
    expect(JSON.parse(drained.content).since).toBe(await runtime.board.getHead());
    expect(JSON.parse((await run("swarm_wait", {})).content).messages).toEqual([]);
  });

  it("reuses all 20 members for the next 20 independent assignments", async () => {
    const calls = new Map<string, string[]>();
    const { runtime, run } = await setup(async (ctx) => {
      const assignments = calls.get(ctx.name) ?? [];
      assignments.push(ctx.brief);
      calls.set(ctx.name, assignments);
      await ctx.postMessage(`@coordinator [done] ${ctx.brief}`);
    }, 20);
    const tasks = Array.from({ length: 20 }, (_, index) => `unit-${index}`);
    await runtime.addMember({ name: "batch", brief: "first", tasks });
    await runtime.waitForAllWorkers();
    const next = { action: "queue", name: "batch", brief: "second", tasks };
    expect((await run("swarm", next)).metadata?.accepted).toBe(20);
    await runtime.waitForAllWorkers();
    expect(calls.size).toBe(20);
    expect([...calls.values()].every((briefs) => briefs.length === 2)).toBe(true);
    expect(new Set([...calls.values()].flat()).size).toBe(40);
    expect((await run("swarm", next)).metadata?.accepted).toBe(0);
    expect(runtime.getWorkStatus().idle).toHaveLength(20);
  }, 15_000);

  it("serializes a follow-up arriving between the done post and executor cleanup", async () => {
    const done = gate();
    const release = gate();
    const calls: string[] = [];
    const { runtime, run } = await setup(async (ctx) => {
      calls.push(ctx.brief);
      if (ctx.brief === "initial") {
        ctx.signal.addEventListener("abort", release.release, { once: true });
        await ctx.postMessage("@coordinator [done] ready");
        done.release();
        await release.promise;
      }
    });
    await runtime.addMember({ name: "editor", brief: "initial" });
    await done.promise;
    const follow = { action: "continue", name: "editor", brief: "verify" };
    expect((await run("swarm", follow, "other")).isError).toBe(true);
    expect((await run("swarm", follow)).metadata?.accepted).toBe(1);
    expect(calls).toEqual(["initial"]);
    release.release();
    await runtime.waitForAllWorkers();
    expect(calls).toEqual(["initial", "verify"]);
    expect((await runtime.roster.getMember("editor"))?.brief).toBe("verify");
    expect((await run("swarm", follow)).metadata?.accepted).toBe(0);
    expect((await run("swarm", { ...follow, brief: " " })).isError).toBe(true);
    await runtime.killMember("editor");
    expect((await run("swarm", { ...follow, brief: "again" })).isError).toBe(true);
  });

  it("reuses the workspace, executor and updated model under the original parallel cap", async () => {
    const calls: string[] = [];
    let active = 0;
    let peak = 0;
    const { runtime } = await setup(async () => { throw new Error("wrong executor"); }, 1);
    const provision = vi.spyOn(runtime.worktrees, "provision");
    await runtime.addMember({ name: "review", n: 2, brief: "begin", model: "old", executor: async (ctx) => {
      peak = Math.max(peak, ++active);
      calls.push(`${ctx.model}:${ctx.workspacePath}:${ctx.brief}`);
      await ctx.postMessage("@coordinator [done] reviewed");
      active--;
    } });
    await runtime.waitForAllWorkers();
    await runtime.switchModel("review", "new");
    await runtime.queueWork("review", ["a", "b", "c", "d"]);
    await runtime.waitForAllWorkers();
    expect(peak).toBe(1);
    expect(provision).toHaveBeenCalledTimes(2);
    expect(calls.slice(2).sort()).toEqual(["a", "b", "c", "d"].map((brief) => `new:${runtime.repoRoot}:${brief}`));
  });

  it("holds the backlog after a stall until an explicit follow-up succeeds", async () => {
    const calls: string[] = [];
    const { runtime, run } = await setup(async (ctx) => {
      calls.push(ctx.brief);
      if (ctx.brief === "blocked") await ctx.postMessage("@coordinator [stall] missing approval");
    });
    await runtime.addMember({ name: "worker", brief: "start" });
    await runtime.queueWork("worker", ["blocked", "next"]);
    await runtime.waitForAllWorkers();
    expect(calls).toEqual(["start", "blocked"]);
    expect(runtime.getWorkStatus().blocked).toEqual(["worker"]);
    await runtime.postMessage("coordinator", "@worker status?");
    expect(calls).toEqual(["start", "blocked"]);
    await run("swarm", { action: "continue", name: "worker", brief: "check approval" });
    await runtime.waitForAllWorkers();
    expect(calls).toEqual(["start", "blocked", "check approval", "next"]);
    expect(runtime.getWorkStatus().blocked).toEqual([]);
  });

  it("keeps queued work paused, drops it on stop, and wakes a wait even without a board post", async () => {
    const entered = gate();
    const calls: string[] = [];
    const { runtime, run } = await setup(async (ctx) => {
      calls.push(ctx.brief);
      if (ctx.brief === "hold") {
        entered.release();
        await new Promise<void>((resolve) => ctx.signal.addEventListener("abort", () => resolve(), { once: true }));
      }
    });
    await runtime.addMember({ name: "worker", brief: "begin" });
    await runtime.waitForAllWorkers();
    await runtime.pauseAll();
    await runtime.queueWork("worker", ["hold", "discard"]);
    expect(calls).toEqual(["begin"]);
    await runtime.resumeAll();
    await entered.promise;
    const waiting = run("swarm_wait", { since: await runtime.board.getHead() });
    runtime.cancelWorkers();
    await runtime.waitForAllWorkers();
    expect(JSON.parse((await waiting).content).messages).toEqual([]);
    expect(calls).toEqual(["begin", "hold"]);
    expect(runtime.getWorkStatus().pending).toHaveLength(0);
  });
});
