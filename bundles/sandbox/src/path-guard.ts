import fs from "node:fs";
import path from "node:path";

/**
 * Detect Windows UNC / network share paths (`\\server\share` or `//server/share`).
 */
function isUncPath(p: string): boolean {
  return p.startsWith("\\\\") || p.startsWith("//");
}

/**
 * Resolve a filesystem path to its canonical real path even when the leaf file
 * or intermediate subdirectories do not yet exist (walking up to the deepest
 * existing ancestor and calling `fs.realpathSync` so symlinks cannot be used
 * to bypass workspace confinement).
 */
export function resolveCanonicalPath(targetPath: string, baseDir?: string): string {
  // Never probe remote UNC hosts via fs.existsSync/realpathSync (prevents SMB hangs & NTLM leaks).
  if (isUncPath(targetPath)) {
    return path.normalize(targetPath);
  }
  const absolute = baseDir ? path.resolve(baseDir, targetPath) : path.resolve(targetPath);
  if (isUncPath(absolute)) {
    return path.normalize(absolute);
  }

  if (fs.existsSync(absolute)) {
    try {
      return fs.realpathSync(absolute);
    } catch {
      return absolute;
    }
  }

  const missingSegments: string[] = [];
  let current = absolute;

  while (true) {
    const parent = path.dirname(current);
    if (parent === current) {
      // Reached filesystem root without finding an existing ancestor
      return absolute;
    }
    missingSegments.unshift(path.basename(current));
    current = parent;

    if (fs.existsSync(current)) {
      let realAncestor = current;
      try {
        realAncestor = fs.realpathSync(current);
      } catch {
        realAncestor = current;
      }
      return path.join(realAncestor, ...missingSegments);
    }
  }
}

/**
 * Normalize path casing on case-insensitive platforms (Windows) for containment checks.
 */
function normalizeForComparison(p: string): string {
  const normalized = path.normalize(p);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

/**
 * Determine whether `candidatePath` (resolved relative to `baseDir` if not absolute)
 * stays strictly inside `rootDir` after resolving all symlinks and `..` segments.
 */
export function isPathWithinRoot(
  candidatePath: string,
  rootDir: string,
  baseDir: string = rootDir,
): boolean {
  // Reject NUL bytes immediately
  if (candidatePath.includes("\0")) return false;

  // Reject UNC network paths unless rootDir itself is on a UNC share
  if (isUncPath(candidatePath) && !isUncPath(rootDir)) {
    return false;
  }

  const canonicalRoot = normalizeForComparison(resolveCanonicalPath(rootDir));
  const canonicalTarget = normalizeForComparison(resolveCanonicalPath(candidatePath, baseDir));

  if (canonicalTarget === canonicalRoot) return true;

  const rel = path.relative(canonicalRoot, canonicalTarget);
  if (rel === "") return true;
  if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return false;
  }
  return true;
}

export interface PathCheckResult {
  readonly allowed: boolean;
  readonly resolvedPath: string;
  readonly reason?: string;
}

/**
 * Check whether `candidatePath` lies within `workspaceRoot` or any `allowedRoots`.
 */
export function checkPathAllowed(
  candidatePath: string,
  workspaceRoot: string,
  baseDir: string,
  allowedRoots: readonly string[] = [],
): PathCheckResult {
  const allRoots = [workspaceRoot, ...allowedRoots];

  for (const root of allRoots) {
    if (isPathWithinRoot(candidatePath, root, baseDir)) {
      return {
        allowed: true,
        resolvedPath: resolveCanonicalPath(candidatePath, baseDir),
      };
    }
  }

  const resolvedPath = resolveCanonicalPath(candidatePath, baseDir);
  const canonicalRoot = resolveCanonicalPath(workspaceRoot);
  return {
    allowed: false,
    resolvedPath,
    reason: `Path "${candidatePath}" (resolved to "${resolvedPath}") escapes workspace root "${canonicalRoot}".`,
  };
}
