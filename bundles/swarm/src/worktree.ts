import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { removePathWithRetry, retryWindowsIo } from "./fs-utils.js";
import type { WorkspaceMode } from "./members.js";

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

export interface ProvisionedWorkspace {
  readonly name: string;
  readonly mode: WorkspaceMode;
  readonly repoRoot: string;
  readonly workspacePath: string;
  readonly branchName?: string;
  readonly baseCommit?: string;
  readonly includedFiles: readonly string[];
  readonly rejectedIncludePatterns: readonly string[];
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
  if (segments[0] === ".git") {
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
    const result = await execFileAsync("git", [...args], {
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

/**
 * Read `.worktreeinclude` from `repoRoot` and safely copy matching files into
 * `destWorktreePath`, blocking any path-traversal patterns or symlink escapes.
 */
export async function applyWorktreeInclude(
  repoRoot: string,
  destWorktreePath: string,
  extraIgnoredDirs: readonly string[] = [],
): Promise<WorktreeIncludeResult> {
  const includeFilePath = path.join(repoRoot, WORKTREE_INCLUDE_FILENAME);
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
        const stat = await fsp.stat(candidateAbs);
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
    if (rel === ".git" || rel.startsWith(".git/")) {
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
    if (!isPathWithinRoot(repoRealRoot, srcReal)) {
      rejectedPatterns.push(rel);
      continue;
    }
    const srcStat = await fsp.stat(srcReal);
    if (!srcStat.isFile()) {
      continue;
    }

    const destPath = path.resolve(destRealRoot, rel);
    if (!isPathWithinRoot(destRealRoot, destPath)) {
      rejectedPatterns.push(rel);
      continue;
    }

    await fsp.mkdir(path.dirname(destPath), { recursive: true });
    await fsp.copyFile(srcReal, destPath);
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

  public constructor(optionsOrRoot: string | GitWorktreeIsolatorOptions) {
    if (typeof optionsOrRoot === "string") {
      this.repoRoot = path.resolve(optionsOrRoot);
      this.branchPrefix = DEFAULT_BRANCH_PREFIX;
      this.worktreesDir = path.join(this.repoRoot, ".zenshi", "worktrees");
      this.branchesDir = path.join(this.repoRoot, ".zenshi", "branches");
    } else {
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
    const baseCommit = (await runGit(["rev-parse", baseRef], this.repoRoot)).stdout.trim();

    if (options.mode === "share") {
      await fsp.mkdir(this.worktreesDir, { recursive: true });
      const worktreePath = path.join(this.worktreesDir, safeName);
      if (!isPathWithinRoot(this.worktreesDir, worktreePath)) {
        throw new Error(`Worktree path escapes worktreesDir: "${worktreePath}"`);
      }

      // Prune stale worktree metadata before adding.
      await runGit(["worktree", "prune"], this.repoRoot);
      await runGit(["worktree", "add", "-b", branchName, worktreePath, baseRef], this.repoRoot);

      const includeResult = await applyWorktreeInclude(this.repoRoot, worktreePath, [
        this.worktreesDir,
        this.branchesDir,
      ]);

      return {
        name: safeName,
        mode: "share",
        repoRoot: this.repoRoot,
        workspacePath: worktreePath,
        branchName,
        baseCommit,
        includedFiles: includeResult.copied,
        rejectedIncludePatterns: includeResult.rejectedPatterns,
      };
    }

    // Isolated local clone (`branch` mode)
    await fsp.mkdir(this.branchesDir, { recursive: true });
    const clonePath = path.join(this.branchesDir, safeName);
    if (!isPathWithinRoot(this.branchesDir, clonePath)) {
      throw new Error(`Clone path escapes branchesDir: "${clonePath}"`);
    }

    await runGit(["clone", "--local", "--no-hardlinks", this.repoRoot, clonePath], this.repoRoot);
    await runGit(["checkout", "-b", branchName, baseCommit], clonePath);

    const includeResult = await applyWorktreeInclude(this.repoRoot, clonePath, [
      this.worktreesDir,
      this.branchesDir,
    ]);

    return {
      name: safeName,
      mode: "branch",
      repoRoot: this.repoRoot,
      workspacePath: clonePath,
      branchName,
      baseCommit,
      includedFiles: includeResult.copied,
      rejectedIncludePatterns: includeResult.rejectedPatterns,
    };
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

    // `branch` mode cleanup
    if (handle.branchName && mergeBack !== "none") {
      await runGit(["fetch", handle.workspacePath, handle.branchName], this.repoRoot);
      mergedCommits = await this.mergeOrCherryPickRef("FETCH_HEAD", handle.baseCommit, mergeBack);
    }

    await removePathWithRetry(handle.workspacePath, retryOpts);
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
