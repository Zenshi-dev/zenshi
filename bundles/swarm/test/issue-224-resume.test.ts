import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SwarmRuntime, type WorkerExecutor } from "../src/coordinator.js";

let root: string;
const runtimes: SwarmRuntime[] = [];
function setup(workerExecutor: WorkerExecutor, maxConcurrentWorkers = 0, onStateChange?: () => void) {
  const runtime = new SwarmRuntime({
    repoRoot: root, stateDir: path.join(root, "state"), sessionId: "session", workerExecutor, maxConcurrentWorkers, onStateChange,
  });
  runtimes.push(runtime);
  return runtime;
}
function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => { open = resolve; });
  return { wait, open };
}
function untilAborted(signal: AbortSignal) {
  return new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
}

beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), "swarm-resume-")); });
afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.dispose();
  await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
});

it("resumes interrupted workers once, before queued work, with their current model and the live cap", async () => {
  const ready = gate(), resumed = gate(), release = gate();
  const calls: string[] = [];
  const paused: boolean[] = [];
  let active = 0, peak = 0;
  const runtime = setup(async ({ name, brief, signal, model, resuming, isPaused }) => {
    calls.push(`${name}:${brief}:${model}:${!!resuming}`);
    if (calls.length <= 2) {
      if (calls.length === 2) ready.open();
      await untilAborted(signal);
      paused.push(!!isPaused?.());
      return;
    }
    peak = Math.max(peak, ++active);
    if (calls.length === 3) {
      signal.addEventListener("abort", release.open, { once: true });
      resumed.open();
      await release.wait;
    }
    active--;
  }, 2);
  await runtime.addMember({ name: "worker", n: 2, brief: "current" });
  await ready.wait;
  await runtime.queueWork("worker-1", ["next"]);
  const pause = runtime.pauseAll();
  runtime.setMaxConcurrentWorkers(1);
  await pause;
  expect(paused).toEqual([true, true]);
  expect(runtime.getWorkStatus().frozen).toEqual(["worker-1", "worker-2"]);
  expect(runtime.getPendingCount()).toBe(1);
  await runtime.updateMemberModels([{ name: "worker-1", model: "new" }]);
  await Promise.all([runtime.resumeAll(), runtime.resumeAll()]);
  await resumed.wait;
  expect(calls.slice(2)).toEqual(["worker-1:current:new:true"]);
  release.open();
  await runtime.waitForAllWorkers();
  expect(peak).toBe(1);
  expect(calls.slice(2)).toEqual(["worker-1:current:new:true", "worker-2:current:default:true", "worker-1:next:new:false"]);
  const briefs = (await runtime.board.readBoard()).messages.filter((m) => m.kind === "brief");
  expect(briefs.map((m) => m.text)).toEqual(["@worker-1 current", "@worker-2 current", "@worker-1 next"]);
  expect(runtime.getWorkStatus()).toMatchObject({ active: [], frozen: [], pending: [] });
});

it("excludes idle, board-waiting, done and stalled workers even before their executors unwind", async () => {
  const ready = gate();
  const calls: string[] = [];
  let entered = 0;
  const runtime = setup(async (ctx) => {
    calls.push(ctx.name);
    if (ctx.name === "idle" || ctx.resuming || ctx.brief === "later") return;
    if (ctx.name === "done" || ctx.name === "stall") await ctx.postMessage(`@coordinator [${ctx.name}] reported`);
    const hold = ctx.name === "waiting" ? ctx.waitForMention(await ctx.board.getHead()) : untilAborted(ctx.signal);
    if (++entered === 3) ready.open();
    await hold;
  });
  await runtime.addMember({ name: "idle", brief: "finished" });
  await runtime.waitForAllWorkers();
  for (const name of ["waiting", "done", "stall"]) await runtime.addMember({ name, brief: "original" });
  await ready.wait;
  await runtime.queueWork("stall", ["later"]);
  await runtime.captureSnapshot();
  expect(JSON.parse(await fs.readFile(path.join(runtime.stateDir, "runtime.json"), "utf8")))
    .toMatchObject({ frozen: [], blocked: ["stall"] });
  await runtime.pauseAll();
  expect(runtime.getWorkStatus()).toMatchObject({ frozen: [], blocked: ["stall"] });
  await runtime.resumeAll();
  await runtime.waitForAllWorkers();
  expect(calls.sort()).toEqual(["done", "idle", "stall", "waiting"]);
  expect(runtime.getWorkStatus().pending).toEqual([{ target: "stall", brief: "later" }]);
});

it("keeps an admitted brief fresh when paused at the last pre-execution notification", async () => {
  const execute = vi.fn<WorkerExecutor>(async () => {});
  const pausing = gate();
  let admitted = false;
  const runtime = setup(execute, 1, () => {
    if (!admitted) return;
    admitted = false;
    void runtime.pauseAll().then(pausing.open);
  });
  const update = runtime.roster.updateState.bind(runtime.roster);
  const spy = vi.spyOn(runtime.roster, "updateState").mockImplementation(async (...args) => {
    const member = await update(...args);
    if (member.state === "working" && member.name === "worker") admitted = true;
    return member;
  });
  await runtime.addMember({ name: "worker", brief: "fresh" });
  await pausing.wait;
  expect(execute).not.toHaveBeenCalled();
  expect(runtime.getWorkStatus()).toMatchObject({ frozen: [], pending: [{ target: "worker", brief: "fresh" }] });
  spy.mockRestore();
  await runtime.resumeAll();
  await runtime.waitForAllWorkers();
  expect(execute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ brief: "fresh", resuming: false }));
});

it("drops a frozen brief if its completion post was already in progress at pause", async () => {
  const posting = gate(), release = gate();
  const execute = vi.fn<WorkerExecutor>(async (ctx) => { await ctx.postMessage("@coordinator [done] complete"); });
  const runtime = setup(execute);
  const markPosted = runtime.roster.markPosted.bind(runtime.roster);
  vi.spyOn(runtime.roster, "markPosted").mockImplementationOnce(async (...args) => {
    posting.open();
    await release.wait;
    return markPosted(...args);
  });
  await runtime.addMember({ name: "worker", brief: "check" });
  await posting.wait;
  const pause = runtime.pauseAll();
  release.open();
  await pause;
  await runtime.resumeAll();
  await runtime.waitForAllWorkers();
  expect(execute).toHaveBeenCalledTimes(1);
});

it("skips a completed executor while its workspace checkpoint is pending", async () => {
  const checkpoint = gate(), finish = gate();
  const execute = vi.fn<WorkerExecutor>(async () => {});
  const runtime = setup(execute);
  vi.spyOn(runtime.worktrees, "checkpointOnTurn").mockImplementationOnce(async () => {
    checkpoint.open();
    await finish.wait;
  });
  await runtime.addMember({ name: "done", brief: "complete" });
  await checkpoint.wait;
  const pause = runtime.pauseAll();
  finish.open();
  await pause;
  await runtime.resumeAll();
  await runtime.waitForAllWorkers();
  expect(execute).toHaveBeenCalledTimes(1);
});

it("keeps paused work across reopen, with the latest resume winning over a stale one", async () => {
  const started = gate();
  const runtime = setup(async ({ signal }) => { started.open(); await untilAborted(signal); });
  await runtime.addMember({ name: "worker", brief: "original" });
  await started.wait;
  await runtime.pauseAll();
  await runtime.dispose();
  const execute = vi.fn<WorkerExecutor>(async () => {});
  const restored = setup(execute);
  await restored.init();
  expect(restored.getWorkStatus().frozen).toEqual(["worker"]);
  expect(execute).not.toHaveBeenCalled();
  await Promise.all([restored.resumeAll(), restored.pauseAll(), restored.resumeAll()]);
  await restored.waitForAllWorkers();
  expect(restored.isPaused()).toBe(false);
  expect(execute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ brief: "original", resuming: true }));
});

it("preserves resumed and fresh reservations across a second pause and reopen at a lower cap", async () => {
  const started = gate(), resumed = gate();
  let active = 0;
  const runtime = setup(async ({ resuming, signal }) => {
    if (resuming) resumed.open();
    else if (++active === 2) started.open();
    await untilAborted(signal);
  }, 2);
  await runtime.addMember({ name: "worker", n: 3, brief: "original" });
  await started.wait;
  await runtime.pauseAll();
  runtime.setMaxConcurrentWorkers(1);
  await runtime.resumeAll();
  await resumed.wait;
  await runtime.pauseAll();
  await runtime.dispose();
  const calls: string[] = [];
  const restored = setup(async ({ name, resuming }) => { calls.push(`${name}:${!!resuming}`); }, 1);
  await restored.init();
  await restored.resumeAll();
  await restored.waitForAllWorkers();
  expect(calls.sort()).toEqual(["worker-1:true", "worker-2:true", "worker-3:false"]);
});

it("revokes checkpoint ownership immediately when a hard stop supersedes pause", async () => {
  const entered = gate(), interrupted = gate(), release = gate();
  const checks: boolean[] = [];
  const runtime = setup(async ({ signal, isPaused }) => {
    entered.open();
    await untilAborted(signal);
    checks.push(!!isPaused?.());
    interrupted.open();
    await release.wait;
    checks.push(!!isPaused?.());
  });
  await runtime.addMember({ name: "worker", brief: "original" });
  await entered.wait;
  const pause = runtime.pauseAll();
  await interrupted.wait;
  runtime.cancelWorkers();
  release.open();
  await pause;
  await runtime.resumeAll();
  expect(checks).toEqual([true, false]);
  expect(runtime.isPaused()).toBe(false);
  expect(runtime.getWorkStatus()).toMatchObject({ active: [], frozen: [], pending: [] });
});

it.each(["discard", "kill"])("does not revive interrupted work after %s or a subsequent reopen", async (decision) => {
  const started = gate();
  const runtime = setup(async ({ signal }) => { started.open(); await untilAborted(signal); });
  await runtime.addMember({ name: "worker", brief: "original" });
  await started.wait;
  await runtime.pauseAll();
  expect(runtime.getWorkStatus().frozen).toEqual(["worker"]);
  if (decision === "discard") await runtime.discardPaused();
  else await runtime.killMember("worker");
  await runtime.dispose();
  const execute = vi.fn<WorkerExecutor>(async () => {});
  const restored = setup(execute);
  await restored.resumeAll();
  await restored.waitForAllWorkers();
  expect(restored.getWorkStatus().frozen).toEqual([]);
  expect(execute).not.toHaveBeenCalled();
});
