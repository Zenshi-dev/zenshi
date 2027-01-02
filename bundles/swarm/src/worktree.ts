import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { removePathWithRetry, retryWindowsIo } from "./fs-utils.js";
import type { WorkspaceMode } from "./members.js";
import { availableWorkspaceMode, reflinkWorkspaceBackend, reusableWorkspaceBackend } from "./reflink-backend.js";
import { seedWindowsFile } from "./windows-workspace.js";
import { getWorkspacePolicy, withWorkspaceStorage, workspaceInventoryOptions } from "./workspace-storage.js";
import { createWorkspaceCheckpoint, listWorkspaceCheckpoints } from "./workspace-checkpoints.js";
import { listWorkspaceStorage, resolveRegisteredWorkspace, touchWorkspace, unregisterWorkspace, type WorkspaceInventoryOptions } from "./workspace-inventory.js";

const execFileAsync = promisify(execFile);

export const DEFAULT_BRANCH_PREFIX = "zenshi-swarm";
export const WORKTREE_INCLUDE_FILENAME = ".worktreeinclude";

export interface GitCommandResult {
  readonly stdout: string;
  readonly stderr: string;
}

export interface WorktreeIncludeResult {
  readonly copied: readonly string[];
  readonly rejectedPatterns: readonly string[];
}

export interface WorkspaceBackendRequest {
  readonly source: "desktop" | "worker";
  readonly mode: Exclude<WorkspaceMode, "inherit">;
  readonly name: string;
  readonly repoRoot: string;
  readonly workspacePath: string;
  readonly branchName: string;
  readonly baseCommit: string;
}

export interface WorkspaceBackendResult extends WorktreeIncludeResult {
  readonly dependencyDirectories?: readonly string[];
}

/** Trusted host code. Provision a persistent Git checkout at the supplied path. */
export interface WorkspaceBackend {
  readonly id: string;
  supports(request: WorkspaceBackendRequest): boolean | Promise<boolean>;
  provision(
    request: WorkspaceBackendRequest,
    provisionGit: (options?: { readonly cloneIncludes?: boolean; readonly windowsMode?: "compact" | "reflink" }) => Promise<WorktreeIncludeResult>,
  ): Promise<WorkspaceBackendResult>;
}

export const gitWorkspaceBackend: WorkspaceBackend = {
  id: "git",
  supports: () => true,
  provision: (_request, provisionGit) => provisionGit(),
};

export interface ProvisionedWorkspace {
  readonly name: string;
  readonly mode: WorkspaceMode;
  readonly repoRoot: string;
  readonly workspacePath: string;
  readonly branchName?: string;
  readonly baseCommit?: string;
  readonly includedFiles: readonly string[];
  readonly rejectedIncludePatterns: readonly string[];
  readonly backendId?: string;
  readonly storageRegistered?: boolean;
  readonly dependencyDirectories?: readonly string[];
}

export interface ProvisionWorkspaceOptions {
  readonly name: string;
  readonly mode: WorkspaceMode;
  readonly baseRef?: string;
  readonly branchPrefix?: string;
}

export type MergeBackStrategy = "none" | "merge" | "cherry-pick";

export interface CleanupWorkspaceOptions {
  readonly mergeBack?: MergeBackStrategy;
  readonly deleteBranch?: boolean;
  readonly retryMaxAttempts?: number;
  readonly retryInitialDelayMs?: number;
}

export interface CleanupWorkspaceResult {
  readonly name: string;
  readonly mode: WorkspaceMode;
  readonly workspacePath: string;
  readonly mergedCommits: number;
  readonly worktreeRemoved: boolean;
  readonly branchDeleted: boolean;
  readonly pruned: boolean;
}

export interface GitWorktreeInfo {
  readonly path: string;
  readonly head?: string;
  readonly branch?: string;
  readonly detached: boolean;
  readonly bare: boolean;
  readonly prunable: boolean;
}

export interface WorktreeDiffSummary {
  readonly workspacePath: string;
  readonly changedFiles: readonly string[];
  readonly diffStat: string;
}

export interface GitWorktreeIsolatorOptions {
  readonly repoRoot: string;
  readonly branchPrefix?: string;
  readonly worktreesDir?: string;
  readonly branchesDir?: string;
  readonly manageStorage?: boolean;
  readonly backend?: WorkspaceBackend;
}

const SKIP_WALK_DIRS = new Set([".git", "node_modules"]);

function normalizeForContainment(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/**
 * Verify that `candidatePath` is strictly located inside `rootPath` (or equal
 * when `allowEqual` is true).
 */
export function isPathWithinRoot(
  rootPath: string,
  candidatePath: string,
  allowEqual = false,
): boolean {
  const rootNorm = normalizeForContainment(rootPath);
  const candidateNorm = normalizeForContainment(candidatePath);
  const rel = path.relative(rootNorm, candidateNorm);
  if (rel === "") {
    return allowEqual;
  }
  return !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Validate a `.worktreeinclude` entry against path traversal and absolute paths.
 */
export function validateIncludePattern(rawPattern: string): string | null {
  const trimmed = rawPattern.trim();
  if (trimmed.length === 0 || trimmed.startsWith("#")) {
    return null;
  }

  const normalizedSlashes = trimmed.replace(/\\/g, "/");
  if (
    normalizedSlashes.startsWith("/") ||
    /^[a-zA-Z]:/.test(normalizedSlashes) ||
    normalizedSlashes.includes("\0")
  ) {
    return null;
  }

  const stripped = normalizedSlashes.replace(/^(?:\.\/)+/, "");
  if (stripped.length === 0) {
    return null;
  }

  const segments = stripped.split("/");
  for (const segment of segments) {
    if (segment === "..") {
      return null;
    }
  }
  if (segments.some((segment) => /^\.git[. ]*$/i.test(segment) || segment.includes(":"))) {
    return null;
  }
  return stripped;
}

function hasGlobChars(pattern: string): boolean {
  return /[*?[\]]/.test(pattern);
}

function globToRegExp(pattern: string): RegExp {
  let regexStr = "^";
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i]!;
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        if (pattern[i + 2] === "/") {
          regexStr += "(?:.*/)?";
          i += 3;
          continue;
        }
        regexStr += ".*";
        i += 2;
        continue;
      }
      regexStr += "[^/]*";
      i += 1;
      continue;
    }
    if (ch === "?") {
      regexStr += "[^/]";
      i += 1;
      continue;
    }
    if ("\\^$+?.()|{}[]".includes(ch)) {
      regexStr += `\\${ch}`;
    } else {
      regexStr += ch;
    }
    i += 1;
  }
  regexStr += "$";
  return new RegExp(regexStr);
}

async function runGit(args: readonly string[], cwd: string): Promise<GitCommandResult> {
  try {
    const result = await execFileAsync("git", process.platform === "win32" ? ["-c", "core.longpaths=true", ...args] : [...args], {
      cwd,
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
      },
    });
    return {
      stdout: result.stdout,
      stderr: result.stderr,
    };
  } catch (err) {
    const execErr = err as Error & { stdout?: string; stderr?: string; code?: number | string };
    const detail = [execErr.stderr?.trim(), execErr.stdout?.trim()]
      .filter((s): s is string => Boolean(s))
      .join(" | ");
    const wrapped = new Error(
      `git ${args.join(" ")} failed in "${cwd}"${detail ? `: ${detail}` : `: ${execErr.message}`}`,
    );
    (wrapped as NodeJS.ErrnoException).code =
      typeof execErr.code === "string" ? execErr.code : undefined;
    throw wrapped;
  }
}

async function walkFilesForInclude(
  rootDir: string,
  currentDir: string,
  ignoredAbsPaths: ReadonlySet<string>,
  out: string[],
): Promise<void> {
  const entries = await fsp.readdir(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory() && SKIP_WALK_DIRS.has(entry.name)) {
      continue;
    }
    const fullPath = path.join(currentDir, entry.name);
    const normFull = normalizeForContainment(fullPath);
    if (ignoredAbsPaths.has(normFull)) {
      continue;
    }
    if (entry.isDirectory()) {
      await walkFilesForInclude(rootDir, fullPath, ignoredAbsPaths, out);
    } else if (entry.isFile() || entry.isSymbolicLink()) {
      const rel = path.relative(rootDir, fullPath).replace(/\\/g, "/");
      out.push(rel);
    }
  }
}

async function existingEntry(file: string) {
  try {
    return await fsp.lstat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

// A checkout can contain a tracked link at any level of an include's destination.
async function safeIncludeDestination(root: string, file: string): Promise<boolean> {
  let current = root;
  for (const segment of path.relative(root, file).split(path.sep).slice(0, -1)) {
    current = path.join(current, segment);
    const entry = await existingEntry(current);
    if (!entry) await fsp.mkdir(current);
    else if (!entry.isDirectory()) return false;
  }
  const leaf = await existingEntry(file);
  return !leaf || (leaf.isFile() && leaf.nlink === 1);
}

/**
 * Read `.worktreeinclude` from `repoRoot` and safely copy matching files into
 * `destWorktreePath`, blocking any path-traversal patterns or symlink escapes.
 */
export async function applyWorktreeInclude(
  repoRoot: string,
  destWorktreePath: string,
  extraIgnoredDirs: readonly string[] = [],
  cloneFiles = false,
  windowsMode?: "compact" | "reflink",
): Promise<WorktreeIncludeResult> {
  const includeFilePath = path.join(repoRoot, WORKTREE_INCLUDE_FILENAME);
  if ((await existingEntry(includeFilePath))?.isSymbolicLink()) {
    return { copied: [], rejectedPatterns: [WORKTREE_INCLUDE_FILENAME] };
  }
  let rawContent: string;
  try {
    rawContent = await fsp.readFile(includeFilePath, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT") {
      return { copied: [], rejectedPatterns: [] };
    }
    throw err;
  }

  const lines = rawContent.split(/\r?\n/);
  const validPatterns: string[] = [];
  const rejectedPatterns: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) {
      continue;
    }
    const validated = validateIncludePattern(trimmed);
    if (validated === null) {
      rejectedPatterns.push(trimmed);
      continue;
    }
    validPatterns.push(validated);
  }

  if (validPatterns.length === 0) {
    return { copied: [], rejectedPatterns };
  }

  const repoRealRoot = await fsp.realpath(repoRoot);
  const destRealRoot = await fsp.realpath(destWorktreePath);
  const ignoredAbsPaths = new Set<string>([
    normalizeForContainment(path.join(repoRoot, ".zenshi", "worktrees")),
    normalizeForContainment(path.join(repoRoot, ".zenshi", "branches")),
    normalizeForContainment(destWorktreePath),
    ...extraIgnoredDirs.map((dir) => normalizeForContainment(dir)),
  ]);

  const isAllowedSource = (real: string) =>
    isPathWithinRoot(repoRealRoot, real) &&
    validateIncludePattern(path.relative(repoRealRoot, real)) !== null &&
    ![...ignoredAbsPaths].some((dir) => isPathWithinRoot(dir, real, true));
  let walkedFiles: string[] | undefined;
  const matchedRelPaths = new Set<string>();

  for (const pattern of validPatterns) {
    if (!hasGlobChars(pattern)) {
      const candidateAbs = path.resolve(repoRoot, pattern);
      if (!isPathWithinRoot(repoRoot, candidateAbs)) {
        rejectedPatterns.push(pattern);
        continue;
      }
      try {
        const real = await fsp.realpath(candidateAbs);
        if (!isAllowedSource(real)) {
          rejectedPatterns.push(pattern);
          continue;
        }
        const stat = await fsp.stat(real);
        if (stat.isFile()) {
          matchedRelPaths.add(pattern);
        } else if (stat.isDirectory()) {
          const nested: string[] = [];
          await walkFilesForInclude(repoRoot, candidateAbs, ignoredAbsPaths, nested);
          for (const rel of nested) {
            matchedRelPaths.add(rel);
          }
        }
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | null)?.code;
        if (code !== "ENOENT") {
          throw err;
        }
      }
      continue;
    }

    if (walkedFiles === undefined) {
      walkedFiles = [];
      await walkFilesForInclude(repoRoot, repoRoot, ignoredAbsPaths, walkedFiles);
    }
    const matcher = globToRegExp(pattern);
    for (const rel of walkedFiles) {
      if (matcher.test(rel)) {
        matchedRelPaths.add(rel);
      }
    }
  }

  const copied: string[] = [];
  for (const rel of [...matchedRelPaths].sort()) {
    if (!validateIncludePattern(rel)) {
      rejectedPatterns.push(rel);
      continue;
    }
    const srcPath = path.resolve(repoRoot, rel);
    let srcReal: string;
    try {
      srcReal = await fsp.realpath(srcPath);
    } catch {
      continue;
    }
    if (!isAllowedSource(srcReal)) {
      rejectedPatterns.push(rel);
      continue;
    }
    const srcStat = await fsp.stat(srcReal);
    if (!srcStat.isFile()) {
      continue;
    }

    const destPath = path.resolve(destRealRoot, rel);
    if (!isPathWithinRoot(destRealRoot, destPath) || !(await safeIncludeDestination(destRealRoot, destPath))) {
      rejectedPatterns.push(rel);
      continue;
    }

    if (windowsMode && !(await existingEntry(destPath))) {
      if (!(await seedWindowsFile(srcReal, destPath, windowsMode))) {
        await fsp.copyFile(srcReal, destPath, constants.COPYFILE_EXCL);
      }
    } else {
      await fsp.copyFile(srcReal, destPath, cloneFiles && !windowsMode ? constants.COPYFILE_FICLONE : 0);
    }
    copied.push(rel);
  }

  return { copied, rejectedPatterns };
}

/**
 * Parse `git worktree list --porcelain` output into structured descriptors.
 */
export function parseWorktreeListPorcelain(stdout: string): readonly GitWorktreeInfo[] {
  const blocks = stdout
    .split(/\r?\n\r?\n/)
    .map((block) => block.trim())
    .filter((block) => block.length > 0);

  const items: GitWorktreeInfo[] = [];
  for (const block of blocks) {
    let wtPath: string | undefined;
    let head: string | undefined;
    let branch: string | undefined;
    let detached = false;
    let bare = false;
    let prunable = false;

    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("worktree ")) {
        wtPath = line.slice("worktree ".length).trim();
      } else if (line.startsWith("HEAD ")) {
        head = line.slice("HEAD ".length).trim();
      } else if (line.startsWith("branch ")) {
        branch = line.slice("branch ".length).trim().replace(/^refs\/heads\//, "");
      } else if (line === "detached") {
        detached = true;
      } else if (line === "bare") {
        bare = true;
      } else if (line.startsWith("prunable")) {
        prunable = true;
      }
    }

    if (wtPath !== undefined) {
      items.push({
        path: wtPath,
        ...(head !== undefined ? { head } : {}),
        ...(branch !== undefined ? { branch } : {}),
        detached,
        bare,
        prunable,
      });
    }
  }
  return items;
}

async function provisionCheckout(
  request: WorkspaceBackendRequest,
  backend?: WorkspaceBackend,
  ignoredDirs: readonly string[] = [],
  storage?: WorkspaceInventoryOptions,
): Promise<ProvisionedWorkspace> {
  if (storage) return withWorkspaceStorage(storage, request, async (reuse) => {
    let chosen = backend;
    if (!chosen && (reuse || process.env.ZENSHI_WORKSPACE_BACKEND === "auto")) {
      const parent = path.dirname(request.workspacePath);
      await fsp.mkdir(parent, { recursive: true });
      const mode = await availableWorkspaceMode(request.repoRoot, parent);
      chosen = mode === "git" ? gitWorkspaceBackend : reusableWorkspaceBackend(mode);
    }
    return provisionCheckout(request, chosen, ignoredDirs);
  });
  const { repoRoot, workspacePath, mode, branchName, baseCommit, source } = request;
  await fsp.mkdir(path.dirname(workspacePath), { recursive: true });
  if (await existingEntry(workspacePath)) {
    throw new Error(`Workspace path already exists: "${workspacePath}"`);
  }
  const candidate = backend ?? (
    process.env.ZENSHI_WORKSPACE_BACKEND === "reflink" ? reflinkWorkspaceBackend : gitWorkspaceBackend
  );
  const selected = (await candidate.supports(request)) ? candidate : gitWorkspaceBackend;
  // Never retry with a different backend after creation starts. A failed checkout may contain work.
  const result = await selected.provision(request, async (options) => {
    if (mode === "share") {
      if (source === "worker") await runGit(["worktree", "prune"], repoRoot);
      await runGit(["worktree", "add", "-b", branchName, workspacePath, baseCommit], repoRoot);
    } else {
      await runGit(["clone", "--local", "--no-hardlinks", repoRoot, workspacePath], repoRoot);
      await runGit(["checkout", "-b", branchName, baseCommit], workspacePath);
    }
    if (source === "desktop" && !options?.cloneIncludes) return { copied: [], rejectedPatterns: [] };
    return applyWorktreeInclude(repoRoot, workspacePath, ignoredDirs, options?.cloneIncludes, options?.windowsMode);
  });
  if (selected !== gitWorkspaceBackend) {
    const marker = await existingEntry(path.join(workspacePath, ".git"));
    if (!(await existingEntry(workspacePath))?.isDirectory() ||
        !(mode === "share" ? marker?.isFile() : marker?.isDirectory())) {
      throw new Error(`Backend ${selected.id} did not create a Git ${mode} workspace at ${workspacePath}`);
    }
    const { stdout } = await runGit(["rev-parse", "HEAD", "--symbolic-full-name", "HEAD"], workspacePath);
    const [commit, ref] = stdout.trim().split(/\r?\n/);
    if (commit !== baseCommit || ref !== `refs/heads/${branchName}`) {
      throw new Error(`Backend ${selected.id} created an unexpected checkout at ${workspacePath}`);
    }
  }
  return {
    name: request.name, repoRoot, workspacePath, branchName, mode, baseCommit,
    backendId: selected.id,
    includedFiles: result.copied,
    rejectedIncludePatterns: result.rejectedPatterns,
    dependencyDirectories: result.dependencyDirectories,
  };
}

/** Keep host configuration separate from the two serializable desktop RPC parameters. */
export async function createProjectWorktree(
  { cwd, branchName }: { readonly cwd: string; readonly branchName?: string },
  host: { readonly worktreesDir?: string; readonly backend?: WorkspaceBackend; readonly manageStorage?: boolean; readonly baseCommit?: string } = {},
) {
  // Preserve the caller's path spelling for host-managed handles. Inventory
  // registration separately requires the canonical project and workspace roots.
  const repoRoot = host.manageStorage ? await fsp.realpath(cwd) : path.resolve(cwd);
  const stamp = `${Date.now().toString(36).slice(-5)}-${randomUUID().slice(0, 6)}`;
  const branch = branchName?.trim() || `zenshi/wt-${stamp}`;
  const name = `${path.basename(repoRoot)}-${stamp}`;
  const worktreesDir = path.resolve(host.worktreesDir ?? path.join(os.homedir(), ".zenshi", "worktrees"));
  const worktreePath = path.join(worktreesDir, name);
  if (host.baseCommit && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(host.baseCommit)) throw new Error("Expected a checkpoint commit.");
  const baseCommit = (await runGit(["rev-parse", "--verify", "--end-of-options", `${host.baseCommit ?? "HEAD"}^{commit}`], repoRoot)).stdout.trim();
  const handle = await provisionCheckout({
    source: "desktop", mode: "share", name, repoRoot, workspacePath: worktreePath,
    branchName: branch, baseCommit,
  }, host.backend, [worktreesDir], host.manageStorage ? workspaceInventoryOptions(repoRoot, [], worktreesDir) : undefined);
  return { worktreePath, branch, handle };
}

/**
 * Production-grade Git worktree isolator orchestrating `inherit`, `share`
 * (dedicated `git worktree`), and `branch` (isolated local clone) workspaces,
 * `.worktreeinclude` copying, optional merge/cherry-pick back, and Windows-safe
 * lock-retried cleanup.
 */
export class GitWorktreeIsolator {
  public readonly repoRoot: string;
  public readonly branchPrefix: string;
  public readonly worktreesDir: string;
  public readonly branchesDir: string;
  private readonly backend?: WorkspaceBackend;
  private readonly manageStorage?: boolean;

  public constructor(optionsOrRoot: string | GitWorktreeIsolatorOptions) {
    if (typeof optionsOrRoot === "string") {
      this.repoRoot = path.resolve(optionsOrRoot);
      this.branchPrefix = DEFAULT_BRANCH_PREFIX;
      this.worktreesDir = path.join(this.repoRoot, ".zenshi", "worktrees");
      this.branchesDir = path.join(this.repoRoot, ".zenshi", "branches");
    } else {
      this.backend = optionsOrRoot.backend;
      this.manageStorage = optionsOrRoot.manageStorage;
      this.repoRoot = path.resolve(optionsOrRoot.repoRoot);
      this.branchPrefix = optionsOrRoot.branchPrefix ?? DEFAULT_BRANCH_PREFIX;
      this.worktreesDir = path.resolve(
        optionsOrRoot.worktreesDir ?? path.join(this.repoRoot, ".zenshi", "worktrees"),
      );
      this.branchesDir = path.resolve(
        optionsOrRoot.branchesDir ?? path.join(this.repoRoot, ".zenshi", "branches"),
      );
    }
  }

  public async provision(options: ProvisionWorkspaceOptions): Promise<ProvisionedWorkspace> {
    const safeName = options.name.trim();
    if (!/^[a-z0-9][a-z0-9_-]{0,31}$/i.test(safeName)) {
      throw new Error(`Invalid workspace member name "${options.name}".`);
    }

    if (options.mode === "inherit") {
      return {
        name: safeName,
        mode: "inherit",
        repoRoot: this.repoRoot,
        workspacePath: this.repoRoot,
        includedFiles: [],
        rejectedIncludePatterns: [],
      };
    }

    const baseRef = options.baseRef ?? "HEAD";
    const branchPrefix = options.branchPrefix ?? this.branchPrefix;
    const branchName = `${branchPrefix}/${safeName}`;
    const baseCommit = (await runGit(
      ["rev-parse", "--verify", "--end-of-options", `${baseRef}^{commit}`], this.repoRoot,
    )).stdout.trim();
    const dir = options.mode === "share" ? this.worktreesDir : this.branchesDir;
    const workspacePath = path.join(dir, safeName);
    if (!isPathWithinRoot(dir, workspacePath)) throw new Error(`Invalid workspace path: ${workspacePath}`);
    return provisionCheckout({
      source: "worker", name: safeName, mode: options.mode, repoRoot: this.repoRoot,
      workspacePath, branchName, baseCommit,
    }, this.backend, [this.worktreesDir, this.branchesDir], this.manageStorage ? workspaceInventoryOptions(this.repoRoot) : undefined);
  }

  public async reacquire(handle: ProvisionedWorkspace): Promise<void> {
    if (!this.manageStorage || handle.mode === "inherit") return;
    await touchWorkspace(workspaceInventoryOptions(this.repoRoot), handle.workspacePath).catch(() => undefined);
  }

  public async checkpointOnTurn(handle: ProvisionedWorkspace): Promise<void> {
    if (!this.manageStorage || handle.mode === "inherit") return;
    const o = workspaceInventoryOptions(this.repoRoot);
    if (!(await getWorkspacePolicy(o)).autoCheckpoint) return;
    const row = (await listWorkspaceStorage(o)).find((e) => e.registered && !path.relative(e.path, handle.workspacePath));
    if (row) await createWorkspaceCheckpoint(await resolveRegisteredWorkspace(o, row.id));
  }

  private async forget(handle: ProvisionedWorkspace): Promise<void> {
    if (this.manageStorage) await unregisterWorkspace(workspaceInventoryOptions(this.repoRoot), handle.workspacePath).catch(() => undefined);
  }

  public async listWorktrees(): Promise<readonly GitWorktreeInfo[]> {
    const { stdout } = await runGit(["worktree", "list", "--porcelain"], this.repoRoot);
    return parseWorktreeListPorcelain(stdout);
  }

  public async pruneStale(): Promise<void> {
    await runGit(["worktree", "prune"], this.repoRoot);
  }

  public async getDiffSummary(handle: ProvisionedWorkspace): Promise<WorktreeDiffSummary> {
    const statusRes = await runGit(["status", "--porcelain"], handle.workspacePath);
    const changedFiles = statusRes.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);

    const diffArgs = handle.baseCommit ? ["diff", "--stat", handle.baseCommit] : ["diff", "--stat"];
    const diffRes = await runGit(diffArgs, handle.workspacePath);

    return {
      workspacePath: handle.workspacePath,
      changedFiles,
      diffStat: diffRes.stdout.trim(),
    };
  }

  private async mergeOrCherryPickRef(
    targetRef: string,
    baseCommit: string | undefined,
    strategy: MergeBackStrategy,
  ): Promise<number> {
    if (strategy === "none") {
      return 0;
    }

    const revRange = baseCommit ? `${baseCommit}..${targetRef}` : `HEAD..${targetRef}`;
    const revListRes = await runGit(["rev-list", "--reverse", revRange], this.repoRoot);
    const commits = revListRes.stdout
      .split(/\r?\n/)
      .map((sha) => sha.trim())
      .filter((sha) => sha.length > 0);

    if (commits.length === 0) {
      return 0;
    }

    if (strategy === "merge") {
      try {
        await runGit(["merge", "--no-edit", targetRef], this.repoRoot);
        return commits.length;
      } catch (err) {
        await runGit(["merge", "--abort"], this.repoRoot).catch(() => undefined);
        throw err;
      }
    }

    try {
      await runGit(["cherry-pick", ...commits], this.repoRoot);
      return commits.length;
    } catch (err) {
      await runGit(["cherry-pick", "--abort"], this.repoRoot).catch(() => undefined);
      throw err;
    }
  }

  public async cleanup(
    handle: ProvisionedWorkspace,
    options: CleanupWorkspaceOptions = {},
  ): Promise<CleanupWorkspaceResult> {
    const mergeBack = options.mergeBack ?? "none";
    const deleteBranch = options.deleteBranch ?? true;
    const retryOpts = {
      maxAttempts: options.retryMaxAttempts ?? 6,
      initialDelayMs: options.retryInitialDelayMs ?? 50,
    };

    if (handle.mode === "inherit") {
      return {
        name: handle.name,
        mode: "inherit",
        workspacePath: handle.workspacePath,
        mergedCommits: 0,
        worktreeRemoved: false,
        branchDeleted: false,
        pruned: false,
      };
    }

    const root = handle.mode === "share" ? this.worktreesDir : this.branchesDir;
    const sameRepository = !path.relative(this.repoRoot, handle.repoRoot) || (process.platform === "win32" &&
      !path.relative(await fsp.realpath(this.repoRoot), await fsp.realpath(handle.repoRoot)));
    if (
      !handle.workspacePath ||
      !sameRepository ||
      path.relative(root, handle.workspacePath) !== handle.name ||
      !isPathWithinRoot(root, handle.workspacePath) ||
      isPathWithinRoot(handle.workspacePath, this.repoRoot, true)
    ) {
      throw new Error(`Refusing to remove an unexpected workspace path: ${handle.workspacePath}`);
    }
    let mergedCommits = 0;

    if (handle.mode === "share") {
      if (handle.branchName && mergeBack !== "none") {
        mergedCommits = await this.mergeOrCherryPickRef(
          handle.branchName,
          handle.baseCommit,
          mergeBack,
        );
      }

      let worktreeRemoved = false;
      try {
        await retryWindowsIo(
          () => runGit(["worktree", "remove", "--force", handle.workspacePath], this.repoRoot),
          retryOpts,
        );
        worktreeRemoved = true;
      } catch {
        // Fallback: remove folder directly with lock retries, then prune git metadata.
        await removePathWithRetry(handle.workspacePath, retryOpts);
        worktreeRemoved = true;
      }

      // Ensure no leftover directory remains on Windows even after git worktree remove.
      await removePathWithRetry(handle.workspacePath, retryOpts);
      await runGit(["worktree", "prune"], this.repoRoot);

      let branchDeleted = false;
      if (deleteBranch && handle.branchName) {
        try {
          await runGit(["branch", "-D", handle.branchName], this.repoRoot);
          branchDeleted = true;
        } catch {
          branchDeleted = false;
        }
      }

      await this.forget(handle);
      return {
        name: handle.name,
        mode: "share",
        workspacePath: handle.workspacePath,
        mergedCommits,
        worktreeRemoved,
        branchDeleted,
        pruned: true,
      };
    }

    // Pin local recovery points in the source object store before retiring a private clone.
    if (this.manageStorage) {
      for (const point of await listWorkspaceCheckpoints(handle.workspacePath)) {
        const ref = `refs/zenshi/checkpoints/${point.id}`;
        await runGit(["fetch", "--no-write-fetch-head", "--no-tags", "--no-recurse-submodules", "--", handle.workspacePath, `${ref}:${ref}`], this.repoRoot);
        if ((await runGit(["rev-parse", "--verify", ref], this.repoRoot)).stdout.trim() !== point.commit) {
          throw new Error("Could not preserve the workspace checkpoint.");
        }
      }
    }
    // `branch` mode cleanup
    if (handle.branchName && mergeBack !== "none") {
      await runGit(["fetch", handle.workspacePath, handle.branchName], this.repoRoot);
      mergedCommits = await this.mergeOrCherryPickRef("FETCH_HEAD", handle.baseCommit, mergeBack);
    }

    await removePathWithRetry(handle.workspacePath, retryOpts);
    await this.forget(handle);
    return {
      name: handle.name,
      mode: "branch",
      workspacePath: handle.workspacePath,
      mergedCommits,
      worktreeRemoved: true,
      branchDeleted: false,
      pruned: false,
    };
  }
}
