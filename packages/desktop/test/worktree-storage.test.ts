import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DesktopWorktreeStorage } from "../src/main/worktree-storage.js";
import { GitWorktreeIsolator } from "../../../bundles/swarm/src/worktree.js";
import { workspaceInventoryOptions, protectRestoredWorkers } from "../../../bundles/swarm/src/workspace-storage.js";
import { listWorkspaceCheckpoints } from "../../../bundles/swarm/src/workspace-checkpoints.js";
import type { ProjectWorkspace } from "../src/shared/contracts.js";

const exec = promisify(execFile);
const roots: string[] = [];
const policy = { reuse: false, maxBytes: 0, idleDays: 0, autoCheckpoint: false };
const git = async (cwd: string, ...args: string[]) => (await exec("git", args, { cwd, windowsHide: true })).stdout.trim();
async function setup() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "zs-store-")));
  roots.push(root);
  const repo = path.join(root, "sample");
  const desktop = path.join(root, "trees");
  const gitConfig = path.join(root, "checkout.gitconfig");
  await fs.writeFile(gitConfig, "[core]\n\tautocrlf = true\n");
  vi.stubEnv("GIT_CONFIG_GLOBAL", gitConfig);
  vi.stubEnv("ZENSHI_WORKSPACE_STORAGE_DIR", path.join(root, "storage"));
  await fs.mkdir(repo);
  await git(repo, "init", "-q");
  await fs.writeFile(path.join(repo, "base"), "original");
  await fs.writeFile(path.join(repo, ".gitignore"), ".zenshi/\nnode_modules/\n");
  await git(repo, "add", ".");
  await git(repo, "-c", "user.name=Test", "-c", "user.email=storage@example.invalid", "commit", "-qm", "base");
  const project = { id: "p", name: "sample", path: repo, gitBranch: "main", lastOpenedAt: 1,
    worktrees: [{ path: repo, isMain: true, branch: "main", dirtyCount: 0 }] };
  const projects: ProjectWorkspace[] = [project];
  const protectedPaths: string[] = [];
  const service = new DesktopWorktreeStorage(() => projects, () => protectedPaths, desktop);
  return { root, repo, service, desktop, projects, protectedPaths };
}

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const folder of roots.splice(0)) await fs.rm(folder, { recursive: true, force: true, maxRetries: 5 });
});

describe("managed worktree storage", () => {
  it("shares an opt-in policy with workers, rejects invalid settings and enforces admission before creating files", async () => {
    const { service, root, repo, desktop } = await setup();
    expect((await service.list(repo)).policy).toEqual(policy);
    await expect(service.list(root)).rejects.toThrow(/open project/);
    await expect(service.save(repo, { ...policy, idleDays: -1 })).rejects.toThrow(/limits/);
    await service.save(repo, { ...policy, maxBytes: 2 });
    const isolator = new GitWorktreeIsolator({ repoRoot: repo, manageStorage: true });
    await expect(service.create(repo)).rejects.toThrow(/limit/);
    await expect(isolator.provision({ mode: "share", name: "blocked" })).rejects.toThrow(/limit/);
    expect(existsSync(desktop)).toBe(false);
    expect(existsSync(path.join(repo, ".zenshi", "worktrees", "blocked"))).toBe(false);
    await service.save(repo, { ...policy, reuse: true, autoCheckpoint: true });
    await fs.mkdir(path.join(repo, "node_modules"));
    await fs.writeFile(path.join(repo, "node_modules", "x"), "data".repeat(8192));
    const handle = await isolator.provision({ mode: "share", name: "reader" });
    expect(handle.storageRegistered).toBe(true);
    if (handle.backendId !== "git") {
      expect(handle.dependencyDirectories).toContain("node_modules");
      await fs.writeFile(path.join(handle.workspacePath, "node_modules", "x"), "independent");
      expect((await fs.readFile(path.join(repo, "node_modules", "x"))).length).toBe(32768);
    }
    await isolator.checkpointOnTurn(handle);
    expect(await listWorkspaceCheckpoints(handle.workspacePath)).toHaveLength(1);
    expect((await service.list(repo)).entries[0]).toMatchObject({ registered: true, blocked: "active", source: "worker" });
    await isolator.cleanup(handle);
    expect((await service.list(repo)).entries).toHaveLength(0);
  }, 45000);

  it("registers, checkpoints, forks without resetting, and refuses changed or active folders at execution time", async () => {
    const { repo, service, protectedPaths, projects } = await setup();
    const first = await service.create(repo);
    expect(first.handle.storageRegistered).toBe(true);
    const item = (await service.list(repo)).entries[0]!;
    expect(item.bytes).toBeGreaterThan(0);
    expect(item.blocked).toBeUndefined();
    protectedPaths.push(item.path);
    expect((await service.clean(repo, [item.id])).skipped).toEqual([item.id]);
    protectedPaths.length = 0;
    await fs.writeFile(path.join(item.path, "base"), "edited");
    expect((await service.clean(repo, [item.id])).skipped).toEqual([item.id]);
    projects.push({ ...projects[0]!, id: "other", path: item.path });
    await service.save(repo, { ...policy, autoCheckpoint: true });
    await service.checkpointOnTurn(item.path, "one-turn");
    await service.checkpointOnTurn(item.path, "one-turn");
    const points = await service.checkpoints(repo, item.id);
    expect(points).toHaveLength(1);
    const [point] = points;
    expect(point).toBeDefined();
    await fs.writeFile(path.join(item.path, "base"), "later");
    const fork = await service.fork(repo, item.id, point!.id);
    expect(await fs.readFile(path.join(fork.worktreePath, "base"), "utf8")).toBe("edited");
    expect(await fs.readFile(path.join(item.path, "base"), "utf8")).toBe("later");
    expect(await fs.readFile(path.join(repo, "base"), "utf8")).toBe("original");
    await expect(service.checkpoints(repo, "other-id", true)).rejects.toThrow();
    await expect(service.fork(repo, item.id, "HEAD")).rejects.toThrow();
    const clean = await service.create(repo);
    const candidate = (await service.list(repo)).entries.find((e) => e.branch === clean.branch)!;
    expect((await service.clean(repo, [candidate.id])).removed).toEqual([candidate.id]);
    expect(existsSync(clean.worktreePath)).toBe(false);
    expect(await git(repo, "rev-parse", clean.branch)).toBe(clean.handle.baseCommit);
  }, 45000);

  it("does not overlay project includes on a recovered checkpoint", async () => {
    const { repo, service } = await setup();
    await fs.writeFile(path.join(repo, ".worktreeinclude"), "settings.local\nabsent.local\n");
    await fs.writeFile(path.join(repo, "settings.local"), "from-project");
    await fs.writeFile(path.join(repo, "absent.local"), "not in snapshot");
    const source = await service.create(repo);
    const row = (await service.list(repo)).entries[0]!;
    await fs.writeFile(path.join(source.worktreePath, "settings.local"), "snapshot");
    const [point] = await service.checkpoints(repo, row.id, true);
    await service.save(repo, { ...policy, reuse: true });
    const fork = await service.fork(repo, row.id, point!.id);
    expect(await fs.readFile(path.join(fork.worktreePath, "settings.local"), "utf8")).toBe("snapshot");
    expect(existsSync(path.join(fork.worktreePath, "absent.local"))).toBe(false);
    expect(await git(fork.worktreePath, "status", "--porcelain")).toBe("");
    expect((await service.list(repo)).entries.find((entry) => entry.path === fork.worktreePath)?.registered).toBe(true);
  }, 45000);

  it("protects resumable workers even with an expired owner", async () => {
    const { repo } = await setup();
    const state = path.join(repo, ".zenshi", "swarm");
    await fs.mkdir(state, { recursive: true });
    await fs.writeFile(path.join(state, "members.json"), JSON.stringify({ members: { reader: { name: "reader", state: "frozen" } } }));
    const tree = path.join(repo, ".zenshi", "worktrees", "reader");
    const guards = await protectRestoredWorkers(workspaceInventoryOptions(repo), [{
      id: "r", path: tree, source: "worker", mode: "share", branch: "worker", backendId: "git", bytes: 1,
      registered: true, lastUsedAt: 1, orphaned: true,
    }]);
    expect(guards.protectedPaths).toContain(tree);
  });
});
