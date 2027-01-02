import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SwarmRuntime, type WorkerExecutor } from "../src/coordinator.js";
import { createSwarmTools } from "../src/tools.js";

function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => { open = resolve; });
  return { open, wait };
}

let runtime: SwarmRuntime;
async function setup(workerExecutor: WorkerExecutor, maxConcurrentWorkers = 3) {
  const repoRoot = await fs.mkdtemp(path.join(os.tmpdir(), "swarm-admission-"));
  runtime = new SwarmRuntime({
    repoRoot, stateDir: path.join(repoRoot, "state"), sessionId: "test", maxConcurrentWorkers, workerExecutor,
  });
  await runtime.init();
  const tool = createSwarmTools(runtime).find((t) => t.schema.name === "swarm")!;
  return (args: Record<string, unknown>) => tool.execute({ action: "add", ...args }, { cwd: repoRoot });
}

afterEach(async () => {
  vi.restoreAllMocks();
  await runtime.dispose();
  await fs.rm(runtime.repoRoot, { recursive: true, force: true, maxRetries: 3 });
});

describe("#219 live worker budget", () => {
  it("limits new work on idle members, wakes the next waiter on a raise and drains a reduction", async () => {
    const started = [gate(), gate(), gate()];
    const finish = [gate(), gate(), gate()];
    const signals: AbortSignal[] = [];
    await setup(async ({ brief, signal }) => {
      if (brief === "initial") return;
      const index = signals.push(signal) - 1;
      started[index]!.open();
      signal.addEventListener("abort", finish[index]!.open, { once: true });
      await finish[index]!.wait;
    });
    await runtime.addMember({ name: "review", n: 3, brief: "initial" });
    await runtime.waitForAllWorkers();
    runtime.setMaxConcurrentWorkers(1);
    await runtime.queueWork("review", ["A", "B", "C"]);
    await started[0]!.wait;
    expect(runtime.getWorkStatus().active).toEqual(["review-1"]);
    expect(runtime.getPendingCount()).toBe(2);
    runtime.setMaxConcurrentWorkers(2);
    await started[1]!.wait;
    runtime.setMaxConcurrentWorkers(1);
    expect(signals.map((s) => s.aborted)).toEqual([false, false]);
    finish[0]!.open();
    await runtime.waitForWorker("review-1");
    expect(runtime.getWorkStatus().active).toEqual(["review-2"]);
    expect(runtime.getPendingCount()).toBe(1);
    finish[1]!.open();
    await started[2]!.wait;
    finish[2]!.open();
    await runtime.waitForAllWorkers();
    expect(runtime.getPendingCount()).toBe(0);
    expect(signals.every((signal) => !signal.aborted)).toBe(true);
  });

  it("applies a higher cap to paused work only after an explicit resume", async () => {
    const finish = gate();
    const started = vi.fn<WorkerExecutor>(async ({ signal }) => {
      signal.addEventListener("abort", finish.open, { once: true });
      await finish.wait;
    });
    await setup(started, 1);
    await runtime.pauseAll();
    await runtime.addMember({ name: "parked", brief: "wait", n: 3 });
    runtime.setMaxConcurrentWorkers(2);
    expect(runtime.isPaused()).toBe(true);
    expect(runtime.getPendingCount()).toBe(3);
    expect(started).not.toHaveBeenCalled();
    await runtime.resumeAll();
    expect(runtime.getWorkStatus().active).toEqual(["parked-1", "parked-2"]);
    expect(runtime.getPendingCount()).toBe(1);
    finish.open();
    await runtime.waitForAllWorkers();
    expect(started).toHaveBeenCalledTimes(3);
  });

  it("retains model cooldown and capacity when raising the global cap to unlimited", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    const finish = gate();
    await setup(async ({ name, signal }) => {
      if (name === "probe") throw new Error("HTTP 429 retry-after: 30");
      signal.addEventListener("abort", finish.open, { once: true });
      await finish.wait;
    }, 1);
    await runtime.addMember({ name: "probe", brief: "limit", model: "slow" });
    await runtime.waitForAllWorkers();
    const throttle = runtime.getModelThrottle("slow")!;
    expect(throttle.cap).toBe(1);
    await runtime.addMember({ name: "slow", brief: "limited", model: "slow", n: 2 });
    await runtime.addMember({ name: "fast", brief: "other model", model: "fast", n: 3 });
    runtime.setMaxConcurrentWorkers(2);
    expect(runtime.getWorkStatus().active).toEqual(["fast-1", "fast-2"]);
    clock.mockReturnValue(throttle.cooldownUntil + 1);
    runtime.setMaxConcurrentWorkers(0);
    expect(runtime.getWorkStatus().active).toEqual(["slow-1", "fast-1", "fast-2", "fast-3"]);
    expect(runtime.getWorkStatus().pending).toEqual([{ target: "slow-2", brief: "limited" }]);
    finish.open();
    await runtime.waitForAllWorkers();
  });
});

describe("#220 all-name preflight", () => {
  it.each([
    { state: "waiting", batch: { tasks: ["A", "B", "C"] } },
    { state: "killed", batch: { n: 3 } },
  ])("rejects repeated adds with a $state second member before any side effects", async ({ state, batch }) => {
    const execute = vi.fn<WorkerExecutor>(async (ctx) => { await ctx.postMessage("[done] complete"); });
    const add = await setup(execute);
    await add({ name: "review-2", brief: "original" });
    await runtime.waitForAllWorkers();
    if (state === "killed") await runtime.killMember("review-2");
    const before = await runtime.getStatus();
    const snapshot = () => fs.readFile(path.join(runtime.stateDir, "runtime.json"), "utf8");
    const saved = await snapshot();
    const provision = vi.spyOn(runtime.worktrees, "provision");
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await add({ name: "review", brief: "batch", ...batch, channels: ["audit"] })).toMatchObject({
        isError: true, content: `Swarm member "review-2" already exists (state: ${state}).`,
      });
      expect(await runtime.getStatus()).toEqual(before);
      expect(await snapshot()).toBe(saved);
    }
    expect(provision).not.toHaveBeenCalled();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(runtime.getWorkspaceHandle("review-1")).toBeUndefined();
    expect((await add({ name: "review-1", brief: "still free" })).isError).toBe(false);
    await runtime.waitForAllWorkers();
  });

  it.each([true, false])("reserves every generated name during concurrent adds (batch first: %s)", async (batchFirst) => {
    const add = await setup(async () => {});
    const entered = gate(), release = gate();
    const provision = runtime.worktrees.provision.bind(runtime.worktrees);
    const spy = vi.spyOn(runtime.worktrees, "provision").mockImplementationOnce(async (opts) => {
      entered.open();
      await release.wait;
      return provision(opts);
    });
    const single = { name: "review-2", brief: "one" };
    const batch = { name: "review", brief: "batch", tasks: ["A", "B", "C"] };
    const winner = add(batchFirst ? batch : single);
    await entered.wait;
    try {
      const conflict = await add(batchFirst ? single : batch);
      expect(conflict).toMatchObject({ isError: true, content: expect.stringContaining('"review-2"') });
      expect(spy).toHaveBeenCalledTimes(1);
      expect(await runtime.board.getHead()).toBe(0);
      expect((await runtime.roster.listMembers()).map((m) => m.name)).toEqual(["coordinator"]);
    } finally {
      release.open();
      await winner;
    }
    const names = batchFirst ? ["review-1", "review-2", "review-3"] : ["review-2"];
    expect((await winner).metadata?.added).toEqual(names);
    await runtime.waitForAllWorkers();
    expect(await runtime.board.getHead()).toBe(names.length);
  });
});
