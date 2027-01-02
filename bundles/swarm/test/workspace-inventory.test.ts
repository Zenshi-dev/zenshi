import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanupWorkspaceStorage, listWorkspaceStorage, measureWorkspace, registerWorkspace, resolveRegisteredWorkspace,
  touchWorkspace, unregisterWorkspace, type WorkspaceInventoryOptions,
} from "../src/workspace-inventory.js";
import { createProjectWorktree, GitWorktreeIsolator } from "../src/worktree.js";

const exec = promisify(execFile);
const fixtures: string[] = [];
const day = 86_400_000;
const git = async (cwd: string, ...args: string[]) => (await exec("git", ["-C", cwd, ...args], { windowsHide: true })).stdout.trim();

async function fixture() {
  // Keep test checkouts independent of the developer's Git configuration.
  for (const name of Object.keys(process.env)) if (/^GIT_/i.test(name)) vi.stubEnv(name, undefined);
  vi.stubEnv("ZENSHI_WORKSPACE_BACKEND", undefined);
  vi.stubEnv("GIT_CONFIG_GLOBAL", process.platform === "win32" ? "NUL" : os.devNull);
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.stubEnv("GIT_CONFIG_COUNT", "1");
  vi.stubEnv("GIT_CONFIG_KEY_0", "core.longpaths");
  vi.stubEnv("GIT_CONFIG_VALUE_0", "true");
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "inv-")));
  fixtures.push(root);
  vi.stubEnv("ZENSHI_WORKSPACE_STORAGE_DIR", path.join(root, "app"));
  const repoRoot = path.join(root, "sample repo");
  const o = { repoRoot, desktopDir: path.join(root, "desktop"), stateDir: path.join(root, "state"), now: Date.now() };
  await fs.mkdir(repoRoot);
  await git(repoRoot, "init", "-q");
  await git(repoRoot, "config", "user.name", "Workspace Test");
  await git(repoRoot, "config", "user.email", "test@example.invalid");
  await git(repoRoot, "config", "core.longpaths", "true");
  await fs.writeFile(path.join(repoRoot, ".gitignore"), ".zenshi/\nlocal.dat\nnode_modules/\n");
  await fs.writeFile(path.join(repoRoot, ".worktreeinclude"), "local.dat\n");
  await fs.writeFile(path.join(repoRoot, "tracked"), "initial");
  await git(repoRoot, "add", ".");
  await git(repoRoot, "commit", "-qm", "base");
  await fs.writeFile(path.join(repoRoot, "local.dat"), "private config");
  return { root, o, isolator: new GitWorktreeIsolator(repoRoot) };
}

async function desktop(o: WorkspaceInventoryOptions, branchName = "feature/demo") {
  const { handle } = await createProjectWorktree({ cwd: o.repoRoot, branchName }, { worktreesDir: o.desktopDir });
  await registerWorkspace(o, handle, "desktop");
  return handle;
}

function exited(code = "ESRCH") {
  return vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
    expect(pid).toBe(process.pid);
    expect(signal).toBe(0);
    throw Object.assign(new Error("Owner probe"), { code });
  });
}

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const p of fixtures.splice(0)) await fs.rm(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
});

describe("workspace storage", () => {
  it("allows Git to refresh a link timestamp but rejects a different link target", async () => {
    const { o } = await fixture();
    const first = await desktop(o, "feature/link-a");
    const second = await desktop(o, "feature/link-b");
    const [a, b] = [first, second].map((handle) => path.join(handle.workspacePath, ".git"));
    const rows = await listWorkspaceStorage(o);
    const id = rows.find((row) => row.branch === first.branchName)!.id;
    const pointer = await fs.readFile(a!);
    // A git worktree move rewrites the pointer, even in absolute-path mode.
    await fs.utimes(a!, new Date(1000), new Date(1000));
    expect((await listWorkspaceStorage(o)).find((row) => row.id === id)?.blocked).toBeUndefined();
    await fs.rename(a!, `${a}.saved`);
    await fs.copyFile(b!, a!);
    expect((await cleanupWorkspaceStorage(o, [id])).skipped).toEqual([id]);
    expect(existsSync(second.workspacePath)).toBe(true);
    await fs.unlink(a!);
    await fs.rename(`${a}.saved`, a!);
    expect(await fs.readFile(a!)).toEqual(pointer);
    expect((await cleanupWorkspaceStorage(o, [id])).removed).toEqual([id]);
  }, 30000);

  it("keeps desktop cleanup explicit, rechecks active paths, and retains the Git branch", async () => {
    const { o } = await fixture();
    const handle = await desktop(o);
    const [entry] = await listWorkspaceStorage(o);
    expect(entry).toMatchObject({ registered: true, path: handle.workspacePath, branch: handle.branchName, source: "desktop", mode: "share" });
    expect(entry!.blocked).toBeUndefined();
    expect(entry!.bytes).toBeGreaterThan(0);
    const id = entry!.id;
    expect(id).not.toContain(handle.workspacePath);
    expect(await cleanupWorkspaceStorage(o, [])).toEqual({ removed: [], skipped: [] });
    expect(await cleanupWorkspaceStorage(o, [handle.workspacePath])).toEqual({ removed: [], skipped: [handle.workspacePath] });
    expect((await cleanupWorkspaceStorage({ ...o, now: o.now + day * 90 }, [id], 1)).skipped).toEqual([id]);
    const active = { ...o, protectedPaths: [path.join(handle.workspacePath, "tracked")] };
    expect((await listWorkspaceStorage(active))[0]).toMatchObject({ blocked: "active", id });
    expect((await cleanupWorkspaceStorage(active, [id])).skipped).toEqual([id]);
    await git(o.repoRoot, "worktree", "lock", handle.workspacePath);
    expect((await listWorkspaceStorage(o))[0]!.blocked).toBe("locked");
    expect((await cleanupWorkspaceStorage(o, [id])).skipped).toEqual([id]);
    await git(o.repoRoot, "worktree", "unlock", handle.workspacePath);
    expect(await cleanupWorkspaceStorage(o, [id, id])).toEqual({ removed: [id], skipped: [] });
    expect(existsSync(handle.workspacePath)).toBe(false);
    expect(await git(o.repoRoot, "rev-parse", handle.branchName!)).toBe(handle.baseCommit);
    expect(await listWorkspaceStorage(o)).toEqual([]);
  }, 30_000);

  it("detects dead scoped workers, requires a positive idle interval and never refreshes the seed snapshot", async () => {
    const { o } = await fixture();
    const scope = "a".repeat(64);
    const isolator = new GitWorktreeIsolator({ repoRoot: o.repoRoot, branchPrefix: `workers/${scope}`,
      worktreesDir: path.join(o.repoRoot, ".zenshi", "worktrees", scope), branchesDir: path.join(o.repoRoot, ".zenshi", "branches", scope) });
    const handles = await Promise.all(["share", "branch"].map(async (mode, i) => {
      const handle = await isolator.provision({ name: `worker${i}`, mode: mode as "share" | "branch" });
      await fs.mkdir(path.join(handle.workspacePath, "node_modules"));
      await fs.writeFile(path.join(handle.workspacePath, "node_modules", "seed"), "seed");
      await registerWorkspace(o, { ...handle, dependencyDirectories: ["node_modules"] }, "worker");
      return handle;
    }));
    const active = await listWorkspaceStorage(o);
    expect(active).toHaveLength(2);
    expect(active.every((e) => e.blocked === "active" && !e.orphaned && e.registered)).toBe(true);
    const ids = active.map((e) => e.id);
    expect(await resolveRegisteredWorkspace(o, ids[0]!)).toBe(active[0]!.path);
    expect((await cleanupWorkspaceStorage(o, ids)).removed).toEqual([]);
    exited("EPERM");
    expect((await cleanupWorkspaceStorage(o, ids)).removed).toEqual([]);
    vi.restoreAllMocks();
    exited();
    const orphaned = await listWorkspaceStorage(o);
    expect(orphaned.every((e) => e.orphaned && !e.blocked && e.dependencyDirectories?.[0] === "node_modules")).toBe(true);
    expect((await cleanupWorkspaceStorage(o, ids, 0)).removed).toEqual([]);
    expect((await cleanupWorkspaceStorage(o, ids, 1)).removed).toEqual([]);
    const seed = path.join(handles[0]!.workspacePath, "node_modules", "seed");
    await fs.writeFile(seed, "edit");
    const later = { ...o, now: o.now + 4 * day };
    await touchWorkspace(later, handles[0]!.workspacePath);
    const touched = (await listWorkspaceStorage(later)).find((e) => e.mode === "share")!;
    expect(touched).toMatchObject({ lastUsedAt: later.now, blocked: "dirty" });
    const removed = await cleanupWorkspaceStorage(later, ids, 2);
    expect(removed.skipped).toEqual([touched.id]);
    expect(removed.removed).toHaveLength(1);
    expect((await cleanupWorkspaceStorage(later, [touched.id])).skipped).toEqual([touched.id]);
    expect(await fs.readFile(seed, "utf8")).toBe("edit");
    expect(existsSync(handles[1]!.workspacePath)).toBe(false);
  }, 45_000);

  it("accounts for seeded content once and reclaims intact dependencies with internal links", async () => {
    const { o, isolator } = await fixture();
    const handle = await isolator.provision({ mode: "share", name: "seeded" });
    const deps = path.join(handle.workspacePath, "node_modules");
    const pkg = path.join(deps, "store", "pkg");
    await fs.mkdir(pkg, { recursive: true });
    await fs.writeFile(path.join(pkg, "bundle"), Buffer.alloc(128 * 1024));
    await fs.symlink(pkg, path.join(deps, "pkg"), "junction");
    const usage = await measureWorkspace(deps);
    expect(usage.bytes).toBe(128 * 1024);
    if (process.platform !== "win32") expect(usage.allocatedBytes).toBeDefined();
    await registerWorkspace(o, { ...handle, dependencyDirectories: ["node_modules"] }, "worker");
    exited();
    const entries = await listWorkspaceStorage(o);
    expect(entries).toHaveLength(1);
    const id = entries[0]!.id;
    expect((await cleanupWorkspaceStorage({ ...o, now: o.now + day * 4 }, [id], 1)).removed).toEqual([id]);
    expect(await git(o.repoRoot, "rev-parse", handle.branchName!)).toBe(handle.baseCommit);
    expect(await fs.readFile(path.join(o.repoRoot, "local.dat"), "utf8")).toBe("private config");
  }, 30_000);

  it("allows checkpoint access to a restored base yet refuses to reclaim unmerged history", async () => {
    const { o } = await fixture();
    const main = await git(o.repoRoot, "branch", "--show-current");
    await git(o.repoRoot, "switch", "-qc", "saved");
    await git(o.repoRoot, "commit", "--allow-empty", "-qm", "snapshot");
    const baseCommit = await git(o.repoRoot, "rev-parse", "HEAD");
    await git(o.repoRoot, "switch", "-q", main);
    const { handle } = await createProjectWorktree({ cwd: o.repoRoot }, { worktreesDir: o.desktopDir, baseCommit });
    await registerWorkspace(o, handle, "desktop");
    const [entry] = await listWorkspaceStorage(o);
    expect(entry).toMatchObject({ registered: true, blocked: "unmerged" });
    expect(await resolveRegisteredWorkspace(o, entry!.id)).toBe(handle.workspacePath);
    expect((await cleanupWorkspaceStorage(o, [entry!.id])).removed).toEqual([]);
  }, 30_000);

  it("blocks late ignored, untracked, staged, switched and committed changes", async () => {
    const { o } = await fixture();
    const handle = await desktop(o);
    const p = handle.workspacePath;
    const id = (await listWorkspaceStorage(o))[0]!.id;
    async function preserved() {
      expect((await cleanupWorkspaceStorage(o, [id])).skipped).toEqual([id]);
      expect(existsSync(p)).toBe(true);
    }
    for (const name of ["local.dat", "notes"]) {
      await fs.writeFile(path.join(p, name), "work");
      await preserved();
      expect(await fs.readFile(path.join(p, name), "utf8")).toBe("work");
      await fs.unlink(path.join(p, name));
    }
    await fs.writeFile(path.join(p, "tracked"), "changed");
    await git(p, "add", "tracked");
    await preserved();
    expect(await resolveRegisteredWorkspace(o, id)).toBe(p);
    await git(p, "commit", "-qm", "private");
    await preserved();
    expect(await resolveRegisteredWorkspace(o, id)).toBe(p);
    await git(p, "switch", "-qc", "different", handle.baseCommit!);
    await expect(resolveRegisteredWorkspace(o, id)).rejects.toThrow();
    await preserved();
    expect((await listWorkspaceStorage(o))[0]!.blocked).toBe("unmerged");
  }, 30_000);

  it("never trusts legacy directories, pre-existing untracked files, or the same path in another project", async () => {
    const { o, isolator } = await fixture();
    const other = await fixture();
    const handle = await isolator.provision({ mode: "share", name: "legacy" });
    await fs.writeFile(path.join(handle.workspacePath, "extra"), "private");
    await expect(registerWorkspace(o, handle, "worker")).rejects.toThrow();
    await touchWorkspace(o, handle.workspacePath);
    const shared = { ...other.o, desktopDir: o.desktopDir };
    const outside = await desktop(shared);
    const entries = await listWorkspaceStorage(o);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ path: handle.workspacePath, registered: false, blocked: "unknown" });
    expect((await cleanupWorkspaceStorage(o, [entries[0]!.id])).removed).toEqual([]);
    await expect(resolveRegisteredWorkspace(o, entries[0]!.id)).rejects.toThrow();
    expect(existsSync(outside.workspacePath)).toBe(true);
    const foreign = { ...handle, repoRoot: other.o.repoRoot };
    await expect(registerWorkspace(shared, foreign, "worker")).rejects.toThrow();
    await unregisterWorkspace(o, handle.workspacePath);
    expect(existsSync(handle.workspacePath)).toBe(true);
    const clone = await isolator.provision({ mode: "branch", name: "older" });
    const legacy = (await listWorkspaceStorage(o)).find((entry) => entry.mode === "branch")!;
    expect(legacy).toMatchObject({ registered: false, blocked: "unknown", branch: clone.branchName });
    expect((await cleanupWorkspaceStorage(o, [legacy.id])).skipped).toEqual([legacy.id]);
  }, 30_000);

  it("keeps ownership external, rejects abandoned locks and only forgets a removed checkout", async () => {
    const { o } = await fixture();
    const handle = await desktop(o);
    const [entry] = await listWorkspaceStorage(o);
    const dir = path.join(o.stateDir, "workspace-inventory");
    const [record] = await fs.readdir(dir);
    const lock = path.join(dir, `${record}.lock`);
    await fs.mkdir(lock);
    expect((await listWorkspaceStorage(o))[0]).toMatchObject({ blocked: "locked" });
    await expect(resolveRegisteredWorkspace(o, entry!.id)).rejects.toThrow();
    expect((await cleanupWorkspaceStorage(o, [entry!.id])).removed).toEqual([]);
    await fs.rmdir(lock);
    await expect(registerWorkspace(o, handle, "desktop")).rejects.toThrow();
    await unregisterWorkspace(o, handle.workspacePath);
    expect(await resolveRegisteredWorkspace(o, entry!.id)).toBe(handle.workspacePath);
    await git(o.repoRoot, "worktree", "remove", "--", handle.workspacePath);
    await unregisterWorkspace(o, handle.workspacePath);
    expect(await fs.readdir(dir)).toEqual([]);
    await expect(resolveRegisteredWorkspace(o, entry!.id)).rejects.toThrow();
  }, 30_000);

  it("protects private clone refs and checkpoints even if HEAD never moved", async () => {
    const { o, isolator } = await fixture();
    const handle = await isolator.provision({ mode: "branch", name: "history" });
    await registerWorkspace(o, handle, "worker");
    exited();
    const [entry] = await listWorkspaceStorage(o);
    expect(entry!.blocked).toBeUndefined();
    await git(handle.workspacePath, "update-ref", "refs/zenshi/checkpoints/local", "HEAD");
    expect((await listWorkspaceStorage(o))[0]!.blocked).toBe("unmerged");
    expect((await cleanupWorkspaceStorage(o, [entry!.id])).removed).toEqual([]);
    expect(await git(handle.workspacePath, "rev-parse", "refs/zenshi/checkpoints/local")).toBe(handle.baseCommit);
  }, 30_000);

  it("blocks a clone retaining the last ref to a deleted source branch", async () => {
    const { o, isolator } = await fixture();
    const main = await git(o.repoRoot, "branch", "--show-current");
    await git(o.repoRoot, "switch", "-qc", "temporary");
    await git(o.repoRoot, "commit", "--allow-empty", "-qm", "temporary");
    await git(o.repoRoot, "switch", "-q", main);
    const handle = await isolator.provision({ mode: "branch", name: "copy" });
    await registerWorkspace(o, handle, "worker");
    const [entry] = await listWorkspaceStorage(o);
    await git(o.repoRoot, "branch", "-D", "temporary");
    exited();
    expect((await cleanupWorkspaceStorage(o, [entry!.id])).removed).toEqual([]);
    expect(await git(handle.workspacePath, "log", "-1", "--format=%s", "origin/temporary")).toBe("temporary");
  }, 30_000);

  it("restores a checkout if data arrives while reclaiming and rejects a replacement with the same path", async () => {
    const { o, isolator } = await fixture();
    const handle = await isolator.provision({ mode: "branch", name: "late" });
    await registerWorkspace(o, handle, "worker");
    const [entry] = await listWorkspaceStorage(o);
    exited();
    const rename = fs.rename;
    const move = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      await rename(from, to);
      if (from === handle.workspacePath) await fs.writeFile(path.join(String(to), "late"), "retain me");
    });
    expect((await cleanupWorkspaceStorage(o, [entry!.id])).skipped).toEqual([entry!.id]);
    move.mockRestore();
    expect(await fs.readFile(path.join(handle.workspacePath, "late"), "utf8")).toBe("retain me");
    await fs.rename(handle.workspacePath, `${handle.workspacePath}-old`);
    const replacement = await isolator.provision({ mode: "branch", name: "late" });
    expect(replacement.workspacePath).toBe(handle.workspacePath);
    await expect(resolveRegisteredWorkspace(o, entry!.id)).rejects.toThrow();
    expect((await cleanupWorkspaceStorage(o, [entry!.id])).removed).toEqual([]);
    expect(existsSync(replacement.workspacePath)).toBe(true);
  }, 30_000);

  it("keeps a partial retirement out of the working path and identifies remaining files", async () => {
    const { o } = await fixture();
    const handle = await desktop(o);
    const [row] = await listWorkspaceStorage(o);
    const unlink = fs.unlink;
    let removed = 0;
    const spy = vi.spyOn(fs, "unlink").mockImplementation(async (file) => {
      if (String(file).includes(".retire-") && ++removed === 2) throw Object.assign(new Error("busy"), { code: "EPERM" });
      return unlink(file);
    });
    const result = await cleanupWorkspaceStorage(o, [row!.id]);
    spy.mockRestore();
    expect(result).toMatchObject({ removed: [], skipped: [], interrupted: [{ id: row!.id }] });
    const held = result.interrupted![0]!.recoveryPath;
    expect(path.dirname(path.dirname(held))).toBe(o.desktopDir);
    expect(existsSync(path.join(held, ".git"))).toBe(true);
    expect(existsSync(handle.workspacePath)).toBe(false);
    expect(await git(o.repoRoot, "rev-parse", handle.branchName!)).toBe(handle.baseCommit);
  }, 30000);

  it("does not descend into junctions or reclaim through a substituted parent", async () => {
    const { o, root } = await fixture();
    const handle = await desktop(o);
    const [entry] = await listWorkspaceStorage(o);
    const outside = path.join(root, "outside");
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, "sentinel"), "safe");
    await fs.symlink(outside, path.join(handle.workspacePath, "link"), "junction");
    expect((await measureWorkspace(handle.workspacePath)).bytes).toBe(entry!.bytes);
    expect((await cleanupWorkspaceStorage(o, [entry!.id])).removed).toEqual([]);
    const moved = path.join(root, "moved");
    await fs.rename(o.desktopDir, moved);
    await fs.symlink(moved, o.desktopDir, "junction");
    expect((await cleanupWorkspaceStorage(o, [entry!.id])).removed).toEqual([]);
    expect(await fs.readFile(path.join(outside, "sentinel"), "utf8")).toBe("safe");
    expect(existsSync(handle.workspacePath)).toBe(true);
  }, 30_000);
});
