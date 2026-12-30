import { execFile } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { SwarmRuntime } from "../src/coordinator.js";
import { retryWindowsIo } from "../src/fs-utils.js";
import { PlanStateStore, validatePlanState } from "../src/plan-state.js";
import { GitWorktreeIsolator, validateIncludePattern } from "../src/worktree.js";

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

async function runGit(args: readonly string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync("git", [...args], {
    cwd,
    windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  return stdout.trim();
}

async function createTempGitRepo(): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "zenshi-swarm-git-"));
  tempDirs.push(dir);

  await runGit(["init"], dir);
  await runGit(["config", "user.name", "koko"], dir);
  await runGit(["config", "user.email", "kokozenshii0308@gmail.com"], dir);

  await fsp.mkdir(path.join(dir, "src"), { recursive: true });
  await fsp.writeFile(path.join(dir, "src", "main.ts"), "export const version = 1;\n", "utf8");
  await fsp.writeFile(
    path.join(dir, ".gitignore"),
    ".env.local\nconfig/*.local.json\n.zenshi/\n",
    "utf8",
  );
  await fsp.writeFile(
    path.join(dir, ".worktreeinclude"),
    [
      "# Untracked local config files to copy into isolated worktrees",
      ".env.local",
      "config/*.local.json",
      "# Malicious traversal patterns that must be blocked",
      "../escape.txt",
      "/etc/passwd",
      "C:\\Windows\\win.ini",
      ".git/config",
    ].join("\n") + "\n",
    "utf8",
  );

  await runGit(["add", "."], dir);
  await runGit(["commit", "-m", "initial commit"], dir);

  // Create untracked local config files matching .worktreeinclude
  await fsp.writeFile(path.join(dir, ".env.local"), "ZENSHI_LOCAL_TOKEN=dev-secret\n", "utf8");
  await fsp.mkdir(path.join(dir, "config"), { recursive: true });
  await fsp.writeFile(
    path.join(dir, "config", "dev.local.json"),
    JSON.stringify({ mode: "local" }),
    "utf8",
  );

  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fsp.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
  }
});

describe("GitWorktreeIsolator & SwarmRuntime full git worktree collaboration", () => {
  it("validates .worktreeinclude patterns against path traversal", () => {
    expect(validateIncludePattern(".env.local")).toBe(".env.local");
    expect(validateIncludePattern("./config/*.local.json")).toBe("config/*.local.json");
    expect(validateIncludePattern("../secret.env")).toBeNull();
    expect(validateIncludePattern("a/../../escape")).toBeNull();
    expect(validateIncludePattern("/etc/passwd")).toBeNull();
    expect(validateIncludePattern("C:\\secret.txt")).toBeNull();
    expect(validateIncludePattern(".git/config")).toBeNull();
  });

  it("runs 2 isolated share worktrees concurrently, copies .worktreeinclude, coordinates via board, verifies plan/members, merges, and leaves zero leftovers", async () => {
    const repoRoot = await createTempGitRepo();
    const stateDir = path.join(repoRoot, ".zenshi", "swarm-state");

    const runtime = new SwarmRuntime({
      repoRoot,
      stateDir,
      title: "Worktree Integration Test",
      initialGoal: {
        title: "Parallel module authoring",
        line: "Two workers edit non-overlapping modules in isolated git worktrees",
      },
      boardPollIntervalMs: 25,
    });

    await runtime.init("Worktree Integration Test", {
      title: "Parallel module authoring",
      line: "Two workers edit non-overlapping modules in isolated git worktrees",
    });

    await runtime.plan.upsertThread({
      id: "thread-core",
      title: "Core Modules",
      goal: "Add alpha and beta modules in parallel",
      members: ["worker-a", "worker-b"],
      tasks: [
        { id: "t-alpha", title: "Write alpha.ts", owner: "worker-a", status: "in_progress" },
        { id: "t-beta", title: "Write beta.ts", owner: "worker-b", status: "in_progress" },
      ],
    });

    // Spawn worker-b first so it parks reactively waiting for @worker-b from worker-a.
    let workerBSawAlphaInOwnWorktree = true;
    const workerErrors: string[] = [];
    await runtime.addMember({
      name: "worker-b",
      brief: "Wait for handoff from worker-a, then implement src/beta.ts in your share worktree.",
      workspace: "share",
      executor: async (ctx) => {
        try {
          // Verify .worktreeinclude copied untracked files cleanly.
          const envText = await fsp.readFile(path.join(ctx.workspacePath, ".env.local"), "utf8");
          expect(envText).toContain("ZENSHI_LOCAL_TOKEN=dev-secret");
          const cfgText = await fsp.readFile(
            path.join(ctx.workspacePath, "config", "dev.local.json"),
            "utf8",
          );
          expect(JSON.parse(cfgText)).toEqual({ mode: "local" });

          // Wait starting after our own brief (#1) so we never miss worker-a's handoff.
          const wakeMessages = await ctx.waitForMention(1);
          expect(wakeMessages.some((m) => m.agent === "worker-a")).toBe(true);

          // Confirm isolation: worker-a's committed file is NOT in worker-b's worktree!
          workerBSawAlphaInOwnWorktree = fs.existsSync(
            path.join(ctx.workspacePath, "src", "alpha.ts"),
          );

          await fsp.writeFile(
            path.join(ctx.workspacePath, "src", "beta.ts"),
            "export const beta = 'from-worker-b';\n",
            "utf8",
          );
          await runGit(["add", "src/beta.ts"], ctx.workspacePath);
          await runGit(["commit", "-m", "feat: add beta module"], ctx.workspacePath);

          await ctx.plan.upsertTask({
            id: "t-beta",
            title: "Write beta.ts",
            owner: "worker-b",
            status: "done",
          });
          await ctx.postMessage("@coordinator [done] beta.ts committed in isolated share worktree");
        } catch (err) {
          workerErrors.push(`worker-b: ${err instanceof Error ? err.message : String(err)}`);
          throw err;
        }
      },
    });

    await runtime.addMember({
      name: "worker-a",
      brief: "Implement src/alpha.ts in your share worktree and hand off to worker-b.",
      workspace: "share",
      executor: async (ctx) => {
        try {
          const envText = await fsp.readFile(path.join(ctx.workspacePath, ".env.local"), "utf8");
          expect(envText).toContain("ZENSHI_LOCAL_TOKEN=dev-secret");

          await fsp.writeFile(
            path.join(ctx.workspacePath, "src", "alpha.ts"),
            "export const alpha = 'from-worker-a';\n",
            "utf8",
          );
          await runGit(["add", "src/alpha.ts"], ctx.workspacePath);
          await runGit(["commit", "-m", "feat: add alpha module"], ctx.workspacePath);

          await ctx.plan.upsertTask({
            id: "t-alpha",
            title: "Write alpha.ts",
            owner: "worker-a",
            status: "done",
          });
          await ctx.plan.addScreenshot({
            path: "artifacts/alpha-proof.png",
            caption: "Alpha module built",
            agent: "worker-a",
          });

          await ctx.postMessage("@worker-b alpha.ts committed on share branch, proceed with beta.ts");
        } catch (err) {
          workerErrors.push(`worker-a: ${err instanceof Error ? err.message : String(err)}`);
          throw err;
        }
      },
    });

    await runtime.waitForAllWorkers();

    expect(workerErrors).toEqual([]);
    // Verify worktree isolation and blocked traversal patterns.
    expect(workerBSawAlphaInOwnWorktree).toBe(false);

    const handleA = runtime.getWorkspaceHandle("worker-a")!;
    const handleB = runtime.getWorkspaceHandle("worker-b")!;
    expect(handleA.includedFiles).toEqual([".env.local", "config/dev.local.json"]);
    expect(handleA.rejectedIncludePatterns).toEqual([
      "../escape.txt",
      "/etc/passwd",
      "C:\\Windows\\win.ini",
      ".git/config",
    ]);
    expect(handleA.branchName).toBe("zenshi-swarm/worker-a");
    expect(handleB.branchName).toBe("zenshi-swarm/worker-b");

    // Verify active git worktrees before teardown (main + worker-a + worker-b = 3).
    const activeWorktrees = await runtime.worktrees.listWorktrees();
    expect(activeWorktrees.length).toBe(3);

    // Verify persisted plan.json & members.json truth.
    const planSnapshot = await runtime.plan.readSnapshot();
    expect(planSnapshot.goal.title).toBe("Parallel module authoring");
    expect(planSnapshot.tasks.map((t) => `${t.id}:${t.status}`).sort()).toEqual([
      "t-alpha:done",
      "t-beta:done",
    ]);
    expect(planSnapshot.threads).toHaveLength(1);
    expect(planSnapshot.screenshots).toHaveLength(1);

    const membersBeforeKill = await runtime.roster.load();
    expect(membersBeforeKill.members["worker-a"]?.workspaceMode).toBe("share");
    expect(membersBeforeKill.members["worker-a"]?.lastPostSeq).toBeGreaterThan(0);
    expect(membersBeforeKill.members["worker-b"]?.lastReadSeq).toBeGreaterThan(0);

    // Merge both branches cleanly back to main and tear down worktrees on Windows.
    const cleanupA = await runtime.killMember("worker-a", { mergeBack: "merge" });
    const cleanupB = await runtime.killMember("worker-b", { mergeBack: "cherry-pick" });

    expect(cleanupA?.mergedCommits).toBe(1);
    expect(cleanupA?.worktreeRemoved).toBe(true);
    expect(cleanupA?.branchDeleted).toBe(true);
    expect(cleanupA?.pruned).toBe(true);

    expect(cleanupB?.mergedCommits).toBe(1);
    expect(cleanupB?.worktreeRemoved).toBe(true);
    expect(cleanupB?.branchDeleted).toBe(true);

    // Verify merged files exist in main repo root.
    expect(await fsp.readFile(path.join(repoRoot, "src", "alpha.ts"), "utf8")).toContain(
      "from-worker-a",
    );
    expect(await fsp.readFile(path.join(repoRoot, "src", "beta.ts"), "utf8")).toContain(
      "from-worker-b",
    );

    // Verify ZERO leftover worktrees or branches!
    expect(fs.existsSync(handleA.workspacePath)).toBe(false);
    expect(fs.existsSync(handleB.workspacePath)).toBe(false);

    const remainingWorktrees = await runtime.worktrees.listWorktrees();
    expect(remainingWorktrees.length).toBe(1);

    const branches = await runGit(["branch", "--list", "zenshi-swarm/*"], repoRoot);
    expect(branches).toBe("");

    // Killed members cannot be revived.
    await expect(runtime.roster.updateState("worker-a", "working")).rejects.toThrow(
      /permanently killed/i,
    );

    await runtime.dispose();
  }, 30_000);

  it("supports isolated local clone (`branch` mode) with merge-back and clean teardown", async () => {
    const repoRoot = await createTempGitRepo();
    const isolator = new GitWorktreeIsolator(repoRoot);

    const handle = await isolator.provision({ name: "exp-branch", mode: "branch" });
    expect(handle.mode).toBe("branch");
    expect(handle.includedFiles).toEqual([".env.local", "config/dev.local.json"]);
    expect(fs.existsSync(path.join(handle.workspacePath, ".git"))).toBe(true);

    await runGit(["config", "user.name", "koko"], handle.workspacePath);
    await runGit(["config", "user.email", "kokozenshii0308@gmail.com"], handle.workspacePath);
    await fsp.writeFile(
      path.join(handle.workspacePath, "src", "gamma.ts"),
      "export const gamma = 42;\n",
      "utf8",
    );
    await runGit(["add", "src/gamma.ts"], handle.workspacePath);
    await runGit(["commit", "-m", "feat: add gamma in isolated clone"], handle.workspacePath);

    const cleanup = await isolator.cleanup(handle, { mergeBack: "merge" });
    expect(cleanup.mergedCommits).toBe(1);
    expect(cleanup.worktreeRemoved).toBe(true);
    expect(fs.existsSync(handle.workspacePath)).toBe(false);
    expect(await fsp.readFile(path.join(repoRoot, "src", "gamma.ts"), "utf8")).toContain("42");
  }, 30_000);

  it("retries transient Windows EBUSY/EPERM lock errors with bounded backoff and validates plan.json", async () => {
    let attempts = 0;
    const value = await retryWindowsIo(
      async () => {
        attempts += 1;
        if (attempts < 3) {
          const err = new Error("EBUSY: resource busy or locked") as NodeJS.ErrnoException;
          err.code = "EBUSY";
          throw err;
        }
        return "unlocked";
      },
      { maxAttempts: 5, initialDelayMs: 10, maxDelayMs: 30 },
    );
    expect(value).toBe("unlocked");
    expect(attempts).toBe(3);

    expect(() => validatePlanState({ goal: { title: 123 } })).toThrow(/plan\.json/i);

    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "zenshi-plan-"));
    tempDirs.push(dir);
    const planStore = new PlanStateStore(path.join(dir, "plan.json"));
    await planStore.save({
      goal: { title: "Overview", line: "Verify plan schema" },
      tasks: [{ id: "t1", title: "Task 1", status: "done" }],
      threads: [{ id: "th1", title: "Thread 1", goal: "Goal 1", tasks: [] }],
      screenshots: [{ path: "a.png", caption: "Cap", agent: "worker-a", ts: "2026-12-24T00:00:00Z" }],
    });
    const loaded = await planStore.readSnapshot();
    expect(loaded.goal.title).toBe("Overview");
    expect(loaded.screenshots[0]?.caption).toBe("Cap");
  });
});
