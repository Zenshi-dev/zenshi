import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { withPathQueue } from "./fs-utils.js";
import { cleanupWorkspaceStorage, listWorkspaceStorage, measureWorkspace, registerWorkspace,
  type WorkspaceInventoryOptions, type WorkspaceStorageEntry } from "./workspace-inventory.js";
import type { ProvisionedWorkspace, WorkspaceBackendRequest } from "./worktree.js";

export interface WorkspaceStoragePolicy {
  readonly reuse: boolean;
  readonly maxBytes: number;
  readonly idleDays: number;
  readonly autoCheckpoint: boolean;
}
const defaults: WorkspaceStoragePolicy = { reuse: false, maxBytes: 0, idleDays: 0, autoCheckpoint: false };
const exec = promisify(execFile);

/** State belongs to the host user, never to a project-supplied configuration file. */
export function workspaceInventoryOptions(repoRoot: string, protectedPaths: readonly string[] = [], desktopDir?: string): WorkspaceInventoryOptions {
  const root = realpathSync.native(repoRoot);
  const identity = process.platform === "win32" ? root.toLowerCase() : root;
  const key = createHash("sha256").update(identity).digest("hex");
  const base = process.env.ZENSHI_WORKSPACE_STORAGE_DIR || path.join(os.homedir(), ".zenshi", "workspace-storage");
  if (!path.isAbsolute(base)) throw new Error("Expected an absolute workspace storage directory.");
  const stateDir = path.join(base, key);
  const relative = path.relative(root, stateDir);
  if (!relative || (!relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))) throw new Error("Workspace state must be outside the project.");
  return { repoRoot: root, stateDir, protectedPaths, desktopDir };
}

function policy(value: WorkspaceStoragePolicy): WorkspaceStoragePolicy {
  if (!value || typeof value.reuse !== "boolean" || typeof value.autoCheckpoint !== "boolean" ||
      !Number.isSafeInteger(value.maxBytes) || value.maxBytes < 0 || !Number.isSafeInteger(value.idleDays) ||
      value.idleDays < 0 || value.idleDays > 3650) throw new Error("Invalid workspace storage limits.");
  return { reuse: value.reuse, maxBytes: value.maxBytes, idleDays: value.idleDays, autoCheckpoint: value.autoCheckpoint };
}

async function storagePath(o: WorkspaceInventoryOptions, create = false) {
  if (create) await fs.mkdir(o.stateDir, { recursive: true, mode: 0o700 });
  if (path.relative(o.stateDir, await fs.realpath(o.stateDir))) throw new Error("Linked workspace storage is not supported.");
  return path.join(o.stateDir, "policy.json");
}

export async function getWorkspacePolicy(o: WorkspaceInventoryOptions): Promise<WorkspaceStoragePolicy> {
  try {
    const file = await storagePath(o);
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 2048) throw new Error("Invalid workspace storage settings.");
    return policy(JSON.parse(await fs.readFile(file, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return defaults;
    throw error;
  }
}

export async function setWorkspacePolicy(o: WorkspaceInventoryOptions, input: WorkspaceStoragePolicy) {
  const next = policy(input);
  const file = await storagePath(o, true);
  const temp = `${file}.${randomUUID()}.tmp`;
  await fs.writeFile(temp, JSON.stringify(next), { flag: "wx", mode: 0o600 });
  try { await fs.rename(temp, file); } finally { await fs.unlink(temp).catch(() => undefined); }
  return next;
}

// Admission limits are conservative logical-byte estimates. A child process can write more later.
async function estimate(request: WorkspaceBackendRequest, reuse: boolean) {
  const { stdout } = await exec("git", ["ls-tree", "-rlz", request.baseCommit], {
    cwd: request.repoRoot, windowsHide: true, maxBuffer: 64 * 1024 * 1024,
  });
  let bytes = 0;
  for (const line of stdout.split("\0")) {
    if (!line) continue;
    const match = /^\d+ blob [a-f\d]+\s+(\d+)\t/.exec(line);
    if (match) bytes += Number(match[1]);
  }
  const dirs = reuse ? ["node_modules", "target", ".venv", ".cache"] : [];
  if (request.mode === "branch") dirs.push(".git/objects");
  for (const dir of dirs) {
    const name = path.join(request.repoRoot, dir);
    try {
      if ((await fs.lstat(name)).isDirectory()) bytes += (await measureWorkspace(name)).bytes;
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  return bytes;
}

export async function withWorkspaceStorage(o: WorkspaceInventoryOptions, request: WorkspaceBackendRequest,
  provision: (reuse: boolean) => Promise<ProvisionedWorkspace>): Promise<ProvisionedWorkspace> {
  const create = async (reuse: boolean) => {
    const handle = await provision(reuse);
    // Ambiguous provenance leaves a usable, inspect-only checkout. Never adopt it retrospectively.
    try { await registerWorkspace(o, handle, request.source); } catch { return { ...handle, storageRegistered: false }; }
    return { ...handle, storageRegistered: true };
  };
  const settings = await getWorkspacePolicy(o);
  if (!settings.maxBytes) return create(settings.reuse);
  return withPathQueue(o.stateDir, async () => {
    const lock = path.join(o.stateDir, "creating.lock");
    const guard = await fs.open(lock, "wx", 0o600).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
      throw new Error("Another workspace is being created. Retry when it finishes.");
    });
    try {
      const entries = await listWorkspaceStorage(o);
      const total = entries.reduce((sum, entry) => sum + entry.bytes, 0);
      const projected = total + await estimate(request, settings.reuse || process.env.ZENSHI_WORKSPACE_BACKEND === "reflink");
      if (entries.some((entry) => entry.blocked === "incomplete") || projected > settings.maxBytes) {
        throw new Error("Workspace storage limit reached or usage unavailable. Review workspace storage before creating another checkout.");
      }
      return await create(settings.reuse);
    } finally { await guard.close(); await fs.unlink(lock); }
  });
}

/** A recorded, non-retired member remains resumable even if its process exited. */
export async function protectRestoredWorkers(o: WorkspaceInventoryOptions, entries: readonly WorkspaceStorageEntry[]) {
  const protectedPaths = [...(o.protectedPaths ?? [])];
  for (const entry of entries) {
    if (!entry.orphaned) continue;
    const parent = path.basename(path.dirname(entry.path));
    const scope = /^[0-9a-f]{64}$/.test(parent) ? ["sessions", parent] : [];
    const file = path.join(o.repoRoot, ".zenshi", "swarm", ...scope, "members.json");
    try {
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.size > 16 * 1024 * 1024 || path.relative(await fs.realpath(file), file)) throw new Error("Unrecognized roster");
      const roster = JSON.parse(await fs.readFile(file, "utf8"));
      if (!roster.members || typeof roster.members !== "object") throw new Error("Missing roster");
      if (Object.values(roster.members).some((member: any) => member.state !== "killed" &&
          (member.name === path.basename(entry.path) || (member.workspacePath && !path.relative(member.workspacePath, entry.path))))) {
        protectedPaths.push(entry.path);
      }
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") protectedPaths.push(entry.path); }
  }
  return { ...o, protectedPaths };
}

/** Automatic maintenance is opt-in, bounded, and only visits inactive, unmodified worker checkouts. */
export async function reclaimIdleWorkspaces(o: WorkspaceInventoryOptions) {
  const { idleDays } = await getWorkspacePolicy(o);
  if (!idleDays) return;
  const entries = await listWorkspaceStorage(o);
  const ids = entries.filter((entry) => entry.orphaned && !entry.blocked &&
    (o.now ?? Date.now()) - entry.lastUsedAt >= idleDays * 86_400_000).slice(0, 8).map((entry) => entry.id);
  if (ids.length) return cleanupWorkspaceStorage(await protectRestoredWorkers(o, entries), ids, idleDays);
}
