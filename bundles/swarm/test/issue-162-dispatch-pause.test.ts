import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { SwarmRuntime, type WorkerExecutor } from "../src/coordinator.js";

const runtimes: SwarmRuntime[] = [];
async function create(workerExecutor: WorkerExecutor) {
  const repoRoot = await fs.mkdtemp(path.join(os.tmpdir(), "dispatch-pause-"));
  const runtime = new SwarmRuntime({ repoRoot, stateDir: path.join(repoRoot, "state"), maxConcurrentWorkers: 1, workerExecutor });
  runtimes.push(runtime);
  return runtime;
}

afterEach(async () => {
  for (const runtime of runtimes.splice(0)) {
    await runtime.dispose();
    await fs.rm(runtime.repoRoot, { recursive: true, force: true });
  }
});

it("retains a slot waiter, its brief and FIFO assignments while interrupting only started work", async () => {
  const runs: string[] = [];
  let started!: () => void;
  const first = new Promise<void>((resolve) => { started = resolve; });
  const runtime = await create(async ({ name, brief, signal, model, resuming }) => {
    runs.push(`${name}:${brief}:${model}${resuming ? ":resumed" : ""}`);
    if (name === "first" && !resuming) {
      started();
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    }
  });
  await runtime.addMember({ name: "first", brief: "running" });
  await first;
  await runtime.addMember({ name: "second", brief: "waiting" });
  await runtime.queueWork("second", ["later", "last"]);
  expect(runtime.getWorkStatus().active).toEqual(["first"]);
  await runtime.pauseAll();
  await runtime.waitForAllWorkers();
  expect(runtime.isPaused()).toBe(true);
  expect(runtime.getWorkStatus()).toMatchObject({ active: [], frozen: ["first"] });
  expect(runtime.getPendingCount()).toBe(3);
  expect(runtime.getWorkStatus().pending.map((job) => job.brief)).toEqual(["waiting", "later", "last"]);
  await runtime.updateMemberModels([{ name: "second", model: "updated" }]);
  await runtime.queueWork("second", ["paused", "later"]);
  expect(runs).toEqual(["first:running:default"]);
  await Promise.all([runtime.resumeAll(), runtime.resumeAll()]);
  await runtime.waitForAllWorkers();
  expect(runs.slice(1)).toEqual([
    "first:running:default:resumed", "second:waiting:updated", "second:later:updated", "second:last:updated", "second:paused:updated",
  ]);
  const board = await runtime.board.readBoard({ limit: 50 });
  expect(board.messages.filter((m) => m.kind === "brief" && m.text.includes("waiting"))).toHaveLength(1);
});

it("a hard stop clears paused slot waiters and prevents a concurrent resume from reviving them", async () => {
  const runs: string[] = [];
  const runtime = await create(async (ctx) => { runs.push(ctx.brief); });
  await runtime.init();
  await runtime.pauseAll();
  await runtime.addMember({ name: "second", brief: "parked" });
  await runtime.queueWork("second", ["queued"]);
  const resume = runtime.resumeAll();
  runtime.cancelWorkers();
  await resume;
  await runtime.waitForAllWorkers();
  expect(runtime.isPaused()).toBe(false);
  expect(runtime.getPendingCount()).toBe(0);
  expect(runs).toEqual([]);
  await runtime.resumeAll();
  expect(runs).toEqual([]);
});
