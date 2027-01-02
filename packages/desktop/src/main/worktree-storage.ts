import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { createProjectWorktree, gitWorkspaceBackend } from "../../../../bundles/swarm/src/worktree.js";
import { availableWorkspaceMode } from "../../../../bundles/swarm/src/reflink-backend.js";
import { getWorkspacePolicy, workspaceInventoryOptions, setWorkspacePolicy, protectRestoredWorkers,
  reclaimIdleWorkspaces } from "../../../../bundles/swarm/src/workspace-storage.js";
import { cleanupWorkspaceStorage, listWorkspaceStorage, resolveRegisteredWorkspace } from "../../../../bundles/swarm/src/workspace-inventory.js";
import { createWorkspaceCheckpoint, listWorkspaceCheckpoints, resolveWorkspaceCheckpoint } from "../../../../bundles/swarm/src/workspace-checkpoints.js";
import type { ProjectWorkspace, WorktreeStoragePolicy, WorktreeStorageSnapshot } from "../shared/contracts.js";

const exec = promisify(execFile);
const equal = (a: string, b: string) => !path.relative(a, b);

/** Only the host chooses the storage roots and resolves inventory and checkpoint IDs. */
export class DesktopWorktreeStorage {
  constructor(private readonly projects: () => readonly ProjectWorkspace[],
    private readonly protectedPaths: () => readonly string[],
    private readonly desktopDir = path.join(os.homedir(), ".zenshi", "worktrees")) {}

  private options(cwd: string) {
    const projects = this.projects();
    const project = cwd && path.isAbsolute(cwd) && projects.find((p) => equal(p.path, cwd));
    if (!project) throw new Error("Select an open project.");
    const main = project.worktrees.find((w) => w.isMain)?.path;
    const root = main && projects.some((p) => equal(p.path, main)) ? main : project.path;
    return workspaceInventoryOptions(root, [cwd, ...this.protectedPaths()].filter((p) => p && path.isAbsolute(p)), this.desktopDir);
  }

  async list(cwd: string): Promise<WorktreeStorageSnapshot> {
    const o = this.options(cwd);
    const entries = await listWorkspaceStorage(o);
    const guards = await protectRestoredWorkers(o, entries);
    const policy = await getWorkspacePolicy(o);
    // Probe a pre-existing parent if the desktop has never created a worktree.
    let parent = this.desktopDir;
    while (!await fs.lstat(parent).catch(() => undefined) && parent !== path.dirname(parent)) parent = path.dirname(parent);
    const mode = await availableWorkspaceMode(o.repoRoot, parent).catch(() => "git" as const);
    return { policy, mode, entries: entries.map((entry) => !entry.blocked && guards.protectedPaths.some((p) => equal(p, entry.path))
      ? { ...entry, blocked: "active" } : entry) };
  }

  save(cwd: string, policy: WorktreeStoragePolicy) { return setWorkspacePolicy(this.options(cwd), policy); }

  async create(cwd: string, branchName?: string) {
    const o = this.options(cwd);
    const baseCommit = equal(o.repoRoot, cwd) ? undefined : (await exec("git", ["rev-parse", "--verify", "HEAD"], { cwd, windowsHide: true })).stdout.trim();
    return createProjectWorktree({ cwd: o.repoRoot, branchName }, { manageStorage: true, worktreesDir: this.desktopDir, baseCommit });
  }

  async clean(cwd: string, ids: readonly string[]) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 200 || ids.some((id) => typeof id !== "string")) throw new Error("Invalid workspace selection.");
    const entries = await listWorkspaceStorage(this.options(cwd));
    const o = await protectRestoredWorkers(this.options(cwd), entries);
    const result = await cleanupWorkspaceStorage(o, ids);
    const paths = entries.filter((e) => result.removed.includes(e.id)).map((e) => e.path);
    return { ...result, paths };
  }

  async checkpoints(cwd: string, id: string, create = false) {
    const target = await resolveRegisteredWorkspace(this.options(cwd), id);
    if (create) await createWorkspaceCheckpoint(target);
    return listWorkspaceCheckpoints(target);
  }

  async fork(cwd: string, id: string, checkpointId: string) {
    const o = this.options(cwd);
    const target = await resolveRegisteredWorkspace(o, id);
    const baseCommit = await resolveWorkspaceCheckpoint(target, checkpointId);
    if ((await fs.lstat(path.join(target, ".git"))).isDirectory()) {
      const ref = `refs/zenshi/checkpoints/${checkpointId}`;
      await exec("git", ["fetch", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", "--", target, `${ref}:${ref}`],
        { cwd: o.repoRoot, windowsHide: true });
    }
    // Recovery is an exact checkout. Ordinary project includes can override a saved path or reintroduce a deletion.
    const result = await createProjectWorktree({ cwd: o.repoRoot }, {
      manageStorage: true, worktreesDir: this.desktopDir, baseCommit, backend: gitWorkspaceBackend,
    });
    return { worktreePath: result.worktreePath };
  }

  private readonly captured = new Map<string, string>();

  async checkpointOnTurn(cwd: string, messageId?: string) {
    if (!cwd || !equal(path.dirname(cwd), this.desktopDir)) return;
    if (messageId) {
      if (this.captured.get(cwd) === messageId) return;
      this.captured.set(cwd, messageId);
      if (this.captured.size > 256) this.captured.delete(this.captured.keys().next().value!);
    }
    const o = this.options(cwd);
    if (!(await getWorkspacePolicy(o)).autoCheckpoint) return;
    const target = realpathSync.native(cwd);
    const row = (await listWorkspaceStorage(o)).find((entry) => entry.registered && equal(entry.path, target));
    if (row) await createWorkspaceCheckpoint(await resolveRegisteredWorkspace(o, row.id));
  }

  async maintain() {
    for (const p of this.projects()) {
      if (!p.gitBranch || !p.worktrees.some((w) => w.isMain && equal(p.path, w.path))) continue;
      try { await reclaimIdleWorkspaces(this.options(p.path)); } catch { /* Keep uncertain workspaces intact. */ }
    }
  }
}
