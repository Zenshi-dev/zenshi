import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { WorkspaceBackend, WorkspaceBackendRequest } from "./worktree.js";
import { seedWindowsDirectory, windowsWorkspaceMode } from "./windows-workspace.js";

const CLONE_FLAGS = constants.COPYFILE_FICLONE_FORCE | constants.COPYFILE_EXCL;
const SEED_DIRS = ["node_modules", "target", ".venv", ".cache"];
const UNSUPPORTED = new Set(["EXDEV", "ENOSYS", "ENOTSUP", "EOPNOTSUPP", "ENOTTY", "EINVAL", "EPERM", "EACCES"]);

export async function availableWorkspaceMode(repoRoot: string, parent: string): Promise<"git" | "compact" | "reflink"> {
  if (process.platform === "win32") return (await windowsWorkspaceMode(repoRoot, parent)) ?? "git";
  if (process.platform !== "linux" && process.platform !== "darwin") return "git";
  if ((await fs.stat(repoRoot)).dev !== (await fs.stat(parent)).dev) return "git";
  const probe = await fs.mkdtemp(path.join(parent, ".zenshi-clone-"));
  try {
    const source = path.join(probe, "source");
    await fs.writeFile(source, Buffer.alloc(4096, 1));
    await fs.copyFile(source, path.join(probe, "clone"), CLONE_FLAGS);
    return "reflink";
  } catch (error) {
    if (UNSUPPORTED.has((error as NodeJS.ErrnoException).code ?? "")) return "git";
    throw error;
  } finally {
    await fs.rm(probe, { recursive: true, force: true });
  }
}

class UnsafeDependencyTree extends Error {}

// Rebuild links relative to the new tree. Absolute links into the original checkout would
// silently redirect a worker's writes back into the shared dependency installation.
async function cloneTree(root: string, source: string, target: string): Promise<void> {
  await fs.mkdir(target);
  for (const entry of await fs.readdir(source, { withFileTypes: true })) {
    if (entry.name.toLowerCase() === ".git") throw new UnsafeDependencyTree();
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) {
      await cloneTree(root, from, to);
    } else if (entry.isFile()) {
      await fs.copyFile(from, to, CLONE_FLAGS);
    } else if (entry.isSymbolicLink()) {
      const resolved = await fs.realpath(from);
      const relative = path.relative(root, resolved);
      if (relative.startsWith("..") || path.isAbsolute(relative)) throw new UnsafeDependencyTree();
      await fs.symlink(path.relative(source, resolved) || ".", to);
    } else {
      throw new UnsafeDependencyTree();
    }
  }
}

async function seedDirectory(request: WorkspaceBackendRequest, name: string, mode: "compact" | "reflink", native: boolean): Promise<boolean> {
  const source = path.join(request.repoRoot, name);
  const dest = path.join(request.workspacePath, name);
  try {
    if (!(await fs.lstat(source)).isDirectory()) return false;
    try {
      await fs.lstat(dest);
      return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const root = await fs.realpath(source);
    const relative = path.relative(root, await fs.realpath(request.workspacePath));
    if (!relative.startsWith("..") && !path.isAbsolute(relative)) return false;
    // Publish only complete trees. Never reuse a tracked directory or copy a large tree on failure.
    const stage = await fs.mkdtemp(path.join(request.workspacePath, ".zenshi-seed-"));
    try {
      const tree = path.join(stage, name);
      if (native) {
        if (!await seedWindowsDirectory(root, tree, mode, dest)) return false;
      } else await cloneTree(root, root, tree);
      await fs.rename(tree, dest);
      return true;
    } finally {
      await fs.rm(stage, { recursive: true, force: true });
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "";
    if (error instanceof UnsafeDependencyTree || UNSUPPORTED.has(code) ||
        ["ENOENT", "ELOOP", "EEXIST", "ENOTEMPTY"].includes(code)) return false;
    throw error;
  }
}

export function reusableWorkspaceBackend(mode: "reflink" | "compact", native = process.platform === "win32"): WorkspaceBackend {
  return {
    id: mode,
    supports: async ({ repoRoot, workspacePath }) => await availableWorkspaceMode(repoRoot, path.dirname(workspacePath)) === mode,
    async provision(request, provisionGit) {
      const includes = await provisionGit({ cloneIncludes: true, ...(native ? { windowsMode: mode } : {}) });
      const dependencyDirectories: string[] = [];
      for (const name of SEED_DIRS) {
        if (await seedDirectory(request, name, mode, native)) dependencyDirectories.push(name);
      }
      return { ...includes, dependencyDirectories };
    },
  };
}

export const reflinkWorkspaceBackend = reusableWorkspaceBackend("reflink");
