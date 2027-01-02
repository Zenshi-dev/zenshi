import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SwarmRuntime, type WorkerExecutor } from "../src/coordinator.js";
import { forkSwarmSnapshot } from "../src/snapshot.js";

let root: string;
const runtimes: SwarmRuntime[] = [];
const dir = (id: string) => path.join(root, id);
const history = (name: string) => `${createHash("sha256").update(name).digest("hex")}.json`;

function runtime(sessionId: string, workerExecutor: WorkerExecutor, maxConcurrentWorkers = 1) {
  const swarm = new SwarmRuntime({ repoRoot: root, stateDir: dir(sessionId), sessionId, workerExecutor, maxConcurrentWorkers });
  runtimes.push(swarm);
  return swarm;
}

function fork(sourceSessionId = "parent", targetSessionId = "child") {
  return forkSwarmSnapshot({ sourceDir: dir(sourceSessionId), targetDir: dir(targetSessionId), sourceSessionId, targetSessionId });
}

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), "swarm-snapshot-")); });

afterEach(async () => {
  for (const swarm of runtimes.splice(0)) await swarm.dispose();
  await fs.rm(root, { force: true, recursive: true });
});

describe("session-owned swarm snapshots (#202)", () => {
  it("freezes a live worker, copies only its completed history and keeps branch changes independent", async () => {
    const entered = gate();
    const release = gate();
    const parent = runtime("parent", async ({ signal }) => {
      signal.addEventListener("abort", release.release, { once: true });
      entered.release();
      await release.promise;
    });
    await parent.init("Research", { title: "Ship", line: "Verify" });
    await parent.addMember({ name: "review", brief: "first", channels: ["api"], model: "old", reasoningEffort: "high" });
    await entered.promise;
    await parent.addMember({ name: "second", brief: "parked" });
    await parent.queueWork("review", ["later"], "coordinator", true);
    await parent.plan.upsertTask({ id: "1", title: "Review", owner: "review", status: "in_progress" });
    await parent.postMessage("review", "@coordinator checkpoint");
    await fs.mkdir(path.join(parent.stateDir, "workers"));
    const file = path.join(parent.stateDir, "workers", history("review"));
    await fs.writeFile(file, "[1]");
    await fs.writeFile(path.join(parent.stateDir, "workers", history("unrelated")), "[2]");
    await parent.captureSnapshot();
    expect(await fork()).toBe(true);
    const calls: string[] = [];
    const child = runtime("child", async (ctx) => { calls.push(`${ctx.name}:${ctx.brief}:${ctx.model}`); });
    await Promise.all([child.init(), child.init()]);
    expect(await child.getStatus()).toMatchObject({
      title: "Research", sessionId: "child", paused: true,
      plan: { sessionId: "child", goal: { title: "Ship" }, tasks: [{ id: "1", owner: "review" }] },
      work: { active: [], frozen: ["review"], pending: [{ target: "second", brief: "parked" }, { target: "review", brief: "later" }] },
    });
    expect(await child.roster.getMember("review")).toMatchObject({
      state: "frozen", brief: "first", model: "old", reasoningEffort: "high", channels: ["api"], lastPostSeq: 3,
    });
    expect(await child.board.readBoard()).toEqual(await parent.board.readBoard());
    expect(await fs.readdir(path.join(child.stateDir, "workers"))).toEqual([history("review")]);
    await fs.writeFile(file, "[3]");
    expect(await fs.readFile(path.join(child.stateDir, "workers", history("review")), "utf8")).toBe("[1]");
    await child.updateMemberModels([{ name: "review", model: "new" }]);
    await child.plan.setGoal({ title: "Fork", line: "Independent" });
    expect((await child.queueWork("review", ["later"], "coordinator", true)).duplicates).toBe(1);
    expect(calls).toEqual([]);
    expect(child.getPendingCount()).toBe(2);
    await Promise.all([child.resumeAll(), child.resumeAll()]);
    await child.waitForAllWorkers();
    expect(calls).toEqual(["review:first:new", "second:parked:default", "review:later:new"]);
    expect((await child.board.readBoard()).messages.filter((m) => m.kind === "brief").map((m) => m.text))
      .toEqual(["@review first", "@second parked", "@review later"]);
    expect((await parent.plan.load()).goal.title).toBe("Ship");
    expect(await parent.board.getHead()).toBe(3);
    expect(await parent.roster.getMember("review")).toMatchObject({ model: "old", state: "working" });
    expect(parent.getPendingCount()).toBe(2);
    release.release();
  });

  it("keeps reserved group work FIFO when a forked waiter is killed before resume (#188)", async () => {
    const entered = gate();
    const parent = runtime("parent", async ({ brief, signal }) => {
      if (brief !== "A") return;
      entered.release();
      await new Promise<void>((done) => signal.addEventListener("abort", () => done(), { once: true }));
    });
    await parent.addMember({ name: "team", n: 3, brief: "init" });
    await parent.waitForAllWorkers();
    await parent.queueWork("team", ["A", "B", "C", "D"]);
    await entered.promise;
    await fork();
    const runs: string[] = [];
    const child = runtime("child", async ({ brief }) => { runs.push(brief); });
    await child.init();
    expect(await child.queueWork("team-1", ["B"], "coordinator", true)).toMatchObject({ duplicates: 1 });
    await child.killMember("team-2");
    expect(child.getWorkStatus().pending.map((task) => task.brief)).toEqual(["B", "C", "D"]);
    await child.dispose();
    const reopened = runtime("child", async ({ brief }) => { runs.push(brief); });
    await reopened.init();
    expect(runs).toEqual([]);
    expect(reopened.getPendingCount()).toBe(3);
    await reopened.resumeAll();
    await reopened.waitForAllWorkers();
    expect(runs).toEqual(["A", "B", "C", "D"]);
    expect((await parent.roster.getMember("team-2"))?.state).toBe("waiting");
    expect(parent.getWorkStatus().active).toEqual(["team-1"]);
  });

  it("preserves work on close, wakes only on resume and never replays completed work", async () => {
    const entered = gate();
    const live = runtime("session", async ({ signal }) => {
      entered.release();
      await new Promise<void>((done) => signal.addEventListener("abort", () => done(), { once: true }));
    });
    await live.addMember({ name: "worker", brief: "running" });
    await entered.promise;
    await live.queueWork("worker", ["follow"]);
    await live.dispose();
    const runs: string[] = [];
    const execute: WorkerExecutor = async ({ brief }) => { runs.push(brief); };
    const reopened = runtime("session", execute);
    await reopened.init();
    expect(reopened.isPaused()).toBe(true);
    expect((await reopened.roster.getMember("worker"))?.state).toBe("frozen");
    expect(runs).toEqual([]);
    await reopened.resumeAll();
    await reopened.waitForAllWorkers();
    await reopened.dispose();
    const again = runtime("session", execute);
    await again.init();
    expect(again.isPaused()).toBe(false);
    expect(again.getPendingCount()).toBe(0);
    await again.queueWork("worker", ["follow", "next"]);
    await again.waitForAllWorkers();
    expect(runs).toEqual(["running", "follow", "next"]);
  });

  it.each(["share", "branch"] as const)("allocates a distinct %s checkout only on dispatch and never cleans the source", async (mode) => {
    const parent = runtime("parent", async () => {});
    function mockGit(swarm: SwarmRuntime) {
      const isolate = swarm.worktrees;
      return vi.spyOn(isolate, "provision").mockImplementation(async ({ name }) => ({
        name, mode, repoRoot: root, workspacePath: path.join(mode === "share" ? isolate.worktreesDir : isolate.branchesDir, name),
        branchName: `${isolate.branchPrefix}/${name}`, includedFiles: [], rejectedIncludePatterns: [],
      }));
    }
    mockGit(parent);
    await parent.init();
    await parent.pauseAll();
    await parent.addMember({ name: "dev", brief: "build", workspace: mode });
    await fork();
    const execute = vi.fn<WorkerExecutor>(async () => {});
    const child = runtime("child", execute);
    const provision = mockGit(child);
    const cleanup = vi.spyOn(child.worktrees, "cleanup").mockResolvedValue({} as never);
    await child.init();
    expect(provision).not.toHaveBeenCalled();
    expect(await child.roster.getMember("dev")).toMatchObject({ workspaceMode: mode, workspacePath: "" });
    expect((await child.roster.getMember("dev"))?.branchName).toBeUndefined();
    await child.resumeAll();
    await child.waitForAllWorkers();
    expect(provision).toHaveBeenCalledTimes(1);
    const local = child.getWorkspaceHandle("dev")!;
    const source = parent.getWorkspaceHandle("dev")!;
    expect(local.workspacePath).not.toBe(source.workspacePath);
    expect(local.branchName).not.toBe(source.branchName);
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ workspacePath: local.workspacePath, branchName: local.branchName }));
    await child.killMember("dev");
    expect(cleanup).toHaveBeenCalledWith(local, {});
    await fork("parent", "other");
    const other = runtime("other", execute);
    const unused = vi.spyOn(other.worktrees, "cleanup");
    await other.killMember("dev");
    expect(unused).not.toHaveBeenCalled();
    expect(parent.getWorkspaceHandle("dev")).toEqual(source);
  });

  it("holds a failed checkout for an explicit retry without executing in the shared project", async () => {
    const parent = runtime("parent", async () => {});
    await parent.init();
    await parent.roster.upsertMember({ name: "dev", state: "waiting", workspaceMode: "share",
      workspacePath: dir("original"), branchName: "original/dev", brief: "done" });
    await fork();
    const execute = vi.fn<WorkerExecutor>(async () => {});
    const child = runtime("child", execute);
    const local = path.join(child.worktrees.worktreesDir, "dev");
    vi.spyOn(child.worktrees, "provision").mockRejectedValueOnce(new Error("checkout unavailable"))
      .mockResolvedValueOnce({ name: "dev", mode: "share", repoRoot: root, workspacePath: local,
        branchName: `${child.worktrees.branchPrefix}/dev`, includedFiles: [], rejectedIncludePatterns: [] });
    await child.queueWork("dev", ["next"], "coordinator", true);
    await child.waitForAllWorkers();
    expect(child.isPaused()).toBe(true);
    expect(child.getWorkStatus().pending).toEqual([{ target: "dev", brief: "next" }]);
    expect(execute).not.toHaveBeenCalled();
    await child.resumeAll();
    await child.waitForAllWorkers();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ workspacePath: local, brief: "next" }));
    expect(child.getPendingCount()).toBe(0);
  });

  it("uses the child working directory and durably discards frozen and reserved work", async () => {
    const entered = gate();
    const parent = runtime("parent", async ({ signal }) => {
      entered.release();
      await new Promise<void>((done) => signal.addEventListener("abort", () => done(), { once: true }));
    });
    await parent.addMember({ name: "active", brief: "running" });
    await entered.promise;
    await parent.addMember({ name: "other", brief: "parked" });
    await parent.queueWork("active", ["later"]);
    const targetCwd = dir("other-project");
    await forkSwarmSnapshot({ sourceDir: parent.stateDir, targetDir: dir("child"), targetCwd,
      sourceSessionId: "parent", targetSessionId: "child" });
    const execute = vi.fn<WorkerExecutor>(async () => {});
    const child = runtime("child", execute);
    await child.discardPaused();
    expect((await child.roster.listMembers()).every((m) => m.workspacePath === targetCwd && m.state === "waiting")).toBe(true);
    expect(JSON.parse(await fs.readFile(path.join(child.stateDir, "runtime.json"), "utf8")))
      .toMatchObject({ paused: false, frozen: [], reservations: [], pending: [], pendingCount: 0 });
    await expect(child.discardPaused()).rejects.toThrow(/No paused swarm/);
    await child.dispose();
    const reopened = runtime("child", execute);
    await reopened.resumeAll();
    expect(execute).not.toHaveBeenCalled();
    expect(parent.getPendingCount()).toBe(2);
  });

  it("aborts a mixed-revision copy without publishing or leaving a staging directory", async () => {
    const parent = runtime("parent", async () => {});
    await parent.init();
    const copyFile = fs.copyFile;
    const copy = vi.spyOn(fs, "copyFile").mockImplementationOnce(async (...args) => {
      await copyFile(...args);
      await parent.plan.setGoal({ title: "new revision", line: "independent" });
    });
    try {
      await expect(fork()).rejects.toThrow(/changed while copying/);
      expect(await fs.readdir(root)).toEqual(["parent"]);
    } finally {
      copy.mockRestore();
    }
  });

  it("rejects stale owners and invalid dispatch files without replacing either session", async () => {
    expect(await fork()).toBe(false);
    const parent = runtime("parent", async () => {});
    await parent.init();
    const opts = { sourceDir: parent.stateDir, targetDir: dir("child"), sourceSessionId: "parent", targetSessionId: "child" };
    await expect(forkSwarmSnapshot({ ...opts, sourceSessionId: "wrong" })).rejects.toThrow(/different session/);
    await expect(parent.roster.init("Overwrite", "wrong")).rejects.toThrow(/different session/);
    await expect(parent.plan.init(undefined, "wrong")).rejects.toThrow(/different session/);
    expect(await fork()).toBe(true);
    await expect(fork()).rejects.toThrow(/already exists/);
    await fs.writeFile(path.join(parent.stateDir, "runtime.json"), JSON.stringify({ schemaVersion: 9 }));
    await expect(fork("parent", "broken")).rejects.toThrow(/Invalid swarm/);
    await expect(fs.stat(dir("broken"))).rejects.toMatchObject({ code: "ENOENT" });
  });
});
