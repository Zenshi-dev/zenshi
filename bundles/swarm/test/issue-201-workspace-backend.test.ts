import { execFile } from "node:child_process";
import { constants, existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyWorktreeInclude,
  createProjectWorktree,
  GitWorktreeIsolator,
  reflinkWorkspaceBackend,
  SwarmRuntime,
  type WorkspaceBackend,
  type WorkspaceBackendRequest,
} from "../src/index.js";

const exec = promisify(execFile);
const roots: string[] = [];

async function git(cwd: string, ...args: string[]) {
  return (await exec("git", args, { cwd, windowsHide: true })).stdout.trim();
}

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zenshi-workspace-"));
  roots.push(root);
  const repoRoot = path.join(root, "sample repo");
  const worktreesDir = path.join(root, "desktop");
  await fs.mkdir(repoRoot);
  await git(repoRoot, "init", "-q");
  await git(repoRoot, "config", "user.name", "Workspace Test");
  await git(repoRoot, "config", "user.email", "workspace@example.invalid");
  await fs.writeFile(path.join(repoRoot, ".gitignore"), "node_modules/\ntarget/\n.cache/\n.venv/\n.zenshi/\nlocal.dat\n");
  await fs.writeFile(path.join(repoRoot, ".worktreeinclude"), "local.dat\n../escape\n");
  await git(repoRoot, "add", ".");
  await git(repoRoot, "commit", "-qm", "base");
  await fs.writeFile(path.join(repoRoot, "local.dat"), "source config");
  await fs.mkdir(path.join(repoRoot, "node_modules", "pkg"), { recursive: true });
  await fs.writeFile(path.join(repoRoot, "node_modules", "pkg", "data"), "installed");
  return { root, repoRoot, worktreesDir };
}

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
  }
});

describe("workspace provisioning backends", () => {
  it("routes desktop and Swarm through a host strategy, preserves Git merge and cleanup, bypasses inherit", async () => {
    const { root, repoRoot, worktreesDir } = await fixture();
    const requests: WorkspaceBackendRequest[] = [];
    const backend: WorkspaceBackend = {
      id: "custom",
      supports: vi.fn(() => true),
      async provision(request, provisionGit) {
        requests.push(request);
        const result = await provisionGit();
        await fs.writeFile(path.join(request.workspacePath, "from-host"), request.source);
        return result;
      },
    };
    const desktop = await createProjectWorktree({ cwd: repoRoot, branchName: " feature/demo " }, { worktreesDir, backend });
    expect(desktop.branch).toBe("feature/demo");
    expect(path.dirname(desktop.worktreePath)).toBe(worktreesDir);
    expect(desktop.handle.backendId).toBe("custom");
    expect(await fs.readFile(path.join(desktop.worktreePath, "from-host"), "utf8")).toBe("desktop");
    expect(existsSync(path.join(desktop.worktreePath, "local.dat"))).toBe(false);
    const runtime = new SwarmRuntime({ repoRoot, stateDir: path.join(root, "state"), workspaceBackend: backend });
    try {
      await runtime.addMember({ name: "local", brief: "inherit" });
      await runtime.addMember({ name: "isolated", workspace: "share", brief: "commit" });
      const worker = runtime.getWorkspaceHandle("isolated")!;
      expect(worker.backendId).toBe("custom");
      expect(worker.includedFiles).toEqual(["local.dat"]);
      expect(worker.rejectedIncludePatterns).toEqual(["../escape"]);
      expect(backend.supports).toHaveBeenCalledTimes(2);
      expect(requests.map(({ source }) => source)).toEqual(["desktop", "worker"]);
      await git(worker.workspacePath, "add", "from-host");
      await git(worker.workspacePath, "commit", "-qm", "worker change");
      expect((await runtime.worktrees.getDiffSummary(worker)).diffStat).toContain("from-host");
      const cleanup = await runtime.killMember("isolated", { mergeBack: "merge" });
      expect(cleanup).toMatchObject({ mergedCommits: 1, worktreeRemoved: true });
      expect(await fs.readFile(path.join(repoRoot, "from-host"), "utf8")).toBe("worker");
      expect(existsSync(worker.workspacePath)).toBe(false);
      expect(existsSync(desktop.worktreePath)).toBe(true);
      // The ordinary isolator can manage a persisted checkout without reloading host code.
      await new GitWorktreeIsolator({ repoRoot, worktreesDir }).cleanup(desktop.handle);
      expect(await runtime.worktrees.listWorktrees()).toHaveLength(1);
    } finally {
      await runtime.dispose();
    }
  }, 30_000);

  it("falls back only before provisioning, and preserves partial and pre-existing directories", async () => {
    const { repoRoot, worktreesDir } = await fixture();
    const backend: WorkspaceBackend = {
      id: "selective",
      supports: ({ mode }) => mode === "share",
      async provision(request, provisionGit) {
        await provisionGit();
        await fs.writeFile(path.join(request.workspacePath, "recover"), "preserve me");
        throw new Error("backend stopped after creation");
      },
    };
    const isolator = new GitWorktreeIsolator({ repoRoot, backend, worktreesDir });
    const fallback = await isolator.provision({ name: "clone", mode: "branch" });
    expect(fallback.backendId).toBe("git");
    expect(fallback.includedFiles).toEqual(["local.dat"]);
    expect(existsSync(path.join(fallback.workspacePath, "node_modules"))).toBe(false);
    await expect(isolator.cleanup({ ...fallback, workspacePath: repoRoot })).rejects.toThrow(/refusing/i);
    const sibling = path.join(isolator.branchesDir, "another-worker");
    await fs.mkdir(sibling);
    await expect(isolator.cleanup({ ...fallback, workspacePath: sibling })).rejects.toThrow(/refusing/i);
    expect(existsSync(sibling)).toBe(true);
    await isolator.cleanup(fallback);
    const create = () => isolator.provision({ name: "partial", mode: "share" });
    await expect(create()).rejects.toThrow("backend stopped after creation");
    await expect(create()).rejects.toThrow(/already exists/);
    expect(await fs.readFile(path.join(worktreesDir, "partial", "recover"), "utf8")).toBe("preserve me");
    expect(await isolator.listWorktrees()).toHaveLength(2);
    const empty = new GitWorktreeIsolator({
      repoRoot, worktreesDir, backend: { ...backend, provision: async () => ({ copied: [], rejectedPatterns: [] }) },
    });
    await expect(empty.provision({ name: "missing", mode: "share" })).rejects.toThrow(/did not create/);
  }, 30_000);

  it.runIf(process.platform === "win32")("matches a short repository name with the native desktop registration during cleanup", async () => {
    const { repoRoot, worktreesDir } = await fixture();
    const alias = (await exec("cmd.exe", ["/d", "/c", "for %I in (.) do @echo %~fsI"], {
      cwd: repoRoot, windowsHide: true, encoding: "utf8",
    })).stdout.trim();
    const desktop = await createProjectWorktree({ cwd: await fs.realpath(repoRoot) }, { worktreesDir });
    const isolator = new GitWorktreeIsolator({ repoRoot: alias, worktreesDir });
    const result = await isolator.cleanup(desktop.handle);
    expect(result.worktreeRemoved).toBe(true);
    expect(existsSync(desktop.worktreePath)).toBe(false);
    expect(existsSync(path.join(repoRoot, "local.dat"))).toBe(true);
  }, 20000);

  it("uses the native probe for desktop opt-in and keeps unsupported volumes on ordinary Git", async () => {
    const { repoRoot, worktreesDir } = await fixture();
    vi.stubEnv("ZENSHI_WORKSPACE_BACKEND", "reflink");
    const probe = vi.spyOn(reflinkWorkspaceBackend, "supports");
    const { handle, branch, worktreePath } = await createProjectWorktree({ cwd: repoRoot }, { worktreesDir });
    expect(probe).toHaveBeenCalledWith(expect.objectContaining({ source: "desktop", mode: "share" }));
    expect(branch).toMatch(/^zenshi\/wt-/);
    expect(["git", "reflink"]).toContain(handle.backendId);
    if (handle.backendId === "reflink") {
      expect(handle.dependencyDirectories).toContain("node_modules");
      const relative = path.join("node_modules", "pkg", "data");
      await fs.writeFile(path.join(worktreePath, relative), "independent");
      expect(await fs.readFile(path.join(repoRoot, relative), "utf8")).toBe("installed");
      expect(handle.includedFiles).toEqual(["local.dat"]);
    } else {
      expect(handle.backendId).toBe("git");
      expect(existsSync(path.join(worktreePath, "node_modules"))).toBe(false);
      expect(existsSync(path.join(worktreePath, "local.dat"))).toBe(false);
    }
    expect(await fs.readdir(worktreesDir)).toEqual([path.basename(worktreePath)]);
  }, 20_000);

  it("requests forced clones for dependencies, stages all-or-nothing, and isolates writes in a local clone", async () => {
    const { repoRoot, root } = await fixture();
    await fs.mkdir(path.join(repoRoot, "target"));
    await fs.writeFile(path.join(repoRoot, "target", "unsupported"), "data");
    await fs.mkdir(path.join(repoRoot, ".venv"));
    await fs.symlink(root, path.join(repoRoot, ".venv", "external"), "junction");
    // Use independent files on hosts without reflinks. Assert the actual flags sent to Node.
    const copy = fs.copyFile;
    const copies = vi.spyOn(fs, "copyFile").mockImplementation(async (from, to, flags = 0) => {
      if (path.basename(String(from)) === "unsupported") throw Object.assign(new Error(), { code: "EXDEV" });
      await copy(from, to, flags & constants.COPYFILE_EXCL);
    });
    const { reusableWorkspaceBackend } = await import("../src/reflink-backend.js");
    const isolator = new GitWorktreeIsolator({ repoRoot, backend: { ...reusableWorkspaceBackend("reflink", false), supports: () => true } });
    const handle = await isolator.provision({ name: "seeded", mode: "branch" });
    expect(handle.dependencyDirectories).toEqual(["node_modules"]);
    expect(copies.mock.calls.map(([, , flags]) => flags)).toContain(constants.COPYFILE_FICLONE);
    expect(copies.mock.calls.map(([, , flags]) => flags)).toContain(constants.COPYFILE_FICLONE_FORCE | constants.COPYFILE_EXCL);
    const workspace = handle.workspacePath;
    expect((await fs.readdir(workspace)).filter((name) => name.startsWith(".zenshi-seed-"))).toEqual([]);
    expect(existsSync(path.join(workspace, "target"))).toBe(false);
    expect(existsSync(path.join(workspace, ".venv"))).toBe(false);
    for (const [relative, text] of [["local.dat", "source config"], ["node_modules/pkg/data", "installed"]] as const) {
      expect(await fs.readFile(path.join(workspace, relative), "utf8")).toBe(text);
      await fs.writeFile(path.join(workspace, relative), "changed");
      expect(await fs.readFile(path.join(repoRoot, relative), "utf8")).toBe(text);
    }
    await isolator.cleanup(handle);
    expect(existsSync(workspace)).toBe(false);
  }, 20_000);

  it("rejects Git metadata aliases and destination junctions before copying includes", async () => {
    const { root, repoRoot, worktreesDir } = await fixture();
    await fs.mkdir(worktreesDir);
    const outside = path.join(root, "outside");
    await fs.mkdir(outside);
    await fs.symlink(outside, path.join(worktreesDir, "config"), "junction");
    await fs.symlink(path.join(repoRoot, ".git"), path.join(repoRoot, "alias"), "junction");
    await fs.mkdir(path.join(repoRoot, "config", "sub"), { recursive: true });
    await fs.writeFile(path.join(repoRoot, "config", "sub", "data"), "private");
    await fs.writeFile(path.join(repoRoot, ".worktreeinclude"), ".GIT/config\nalias/config\nconfig/sub/data\n");
    const result = await applyWorktreeInclude(repoRoot, worktreesDir, [], true);
    expect(result.copied).toEqual([]);
    expect(result.rejectedPatterns).toEqual([".GIT/config", "alias/config", "config/sub/data"]);
    expect(await fs.readdir(outside)).toEqual([]);
  }, 20_000);
});
