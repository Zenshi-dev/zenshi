import fs from "node:fs";
import path from "node:path";

const DEFAULT_SKIP_DIRS = new Set([".git", "node_modules"]);

const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".bmp",
  ".ico",
  ".icns",
  ".pdf",
  ".zip",
  ".gz",
  ".tgz",
  ".tar",
  ".bz2",
  ".xz",
  ".7z",
  ".rar",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".eot",
  ".mp3",
  ".mp4",
  ".wav",
  ".ogg",
  ".webm",
  ".mov",
  ".avi",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".node",
  ".wasm",
  ".asar",
  ".pyc",
  ".class",
  ".o",
  ".obj",
  ".a",
  ".lib",
  ".sqlite",
  ".db",
]);

/**
 * Determine whether a byte buffer represents binary (non-UTF-8/non-text) content.
 * Inspects at most the first 8 KiB for NUL bytes or excessive non-printable control bytes.
 */
export function isBinaryBuffer(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 8192);
  if (sampleLen === 0) return false;

  let suspicious = 0;
  for (let i = 0; i < sampleLen; i += 1) {
    const byte = buf[i]!;
    if (byte === 0) return true;
    // Allow standard whitespace (TAB 9, LF 10, VT 11, FF 12, CR 13) and printable/UTF-8 bytes
    if (byte < 9 || (byte > 13 && byte < 32 && byte !== 27)) {
      suspicious += 1;
    }
  }
  return suspicious / sampleLen > 0.1;
}

/**
 * Determine whether a file on disk is binary using extension fast-path + header byte sniff.
 */
export function isBinaryFile(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  if (BINARY_EXTENSIONS.has(ext)) return true;

  let fd: number | undefined;
  try {
    fd = fs.openSync(filePath, "r");
    const probe = Buffer.allocUnsafe(8192);
    const bytesRead = fs.readSync(fd, probe, 0, probe.length, 0);
    return isBinaryBuffer(probe.subarray(0, bytesRead));
  } catch {
    return true;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close errors
      }
    }
  }
}

interface CompiledIgnoreRule {
  readonly baseRelDir: string;
  readonly negated: boolean;
  readonly directoryOnly: boolean;
  readonly anchored: boolean;
  readonly regex: RegExp;
}

/**
 * Convert a single `.gitignore` glob segment into a JavaScript RegExp fragment.
 */
function gitignorePatternToRegex(pattern: string, anchored: boolean): RegExp {
  let out = "";
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i]!;
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        // Consume consecutive stars
        while (pattern[i + 1] === "*") i += 1;
        if (pattern[i + 1] === "/") {
          out += "(?:.*/)?";
          i += 2;
          continue;
        }
        out += ".*";
      } else {
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += "[^/]";
    } else if (ch === "[") {
      const closeIdx = pattern.indexOf("]", i + 1);
      if (closeIdx !== -1) {
        let cls = pattern.slice(i + 1, closeIdx);
        if (cls.startsWith("!")) cls = `^${cls.slice(1)}`;
        out += `[${cls}]`;
        i = closeIdx + 1;
        continue;
      }
      out += "\\[";
    } else if ("\\^$.|+()".includes(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
    i += 1;
  }

  const prefix = anchored ? "^" : "(?:^|/)";
  return new RegExp(`${prefix}${out}(?:/.*)?$`);
}

/**
 * Parse lines of a `.gitignore` file anchored at `baseRelDir` (forward-slash relative path, `""` for root).
 */
export function parseGitignoreRules(
  content: string,
  baseRelDir = "",
): readonly CompiledIgnoreRule[] {
  const rules: CompiledIgnoreRule[] = [];
  const normalizedBase = baseRelDir.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");

  for (const rawLine of content.split(/\r?\n/)) {
    let line = rawLine.replace(/\r$/, "");
    // Trim unescaped trailing spaces
    line = line.replace(/(?<!\\)\s+$/, "");
    if (line.length === 0) continue;
    if (line.startsWith("#")) continue;

    let negated = false;
    if (line.startsWith("!")) {
      negated = true;
      line = line.slice(1);
    } else if (line.startsWith("\\#") || line.startsWith("\\!")) {
      line = line.slice(1);
    }
    if (line.length === 0) continue;

    let directoryOnly = false;
    if (line.endsWith("/")) {
      directoryOnly = true;
      line = line.slice(0, -1);
    }
    if (line.length === 0) continue;

    let anchored = false;
    if (line.startsWith("/")) {
      anchored = true;
      line = line.slice(1);
    } else if (line.includes("/")) {
      anchored = true;
    }

    rules.push({
      baseRelDir: normalizedBase,
      negated,
      directoryOnly,
      anchored,
      regex: gitignorePatternToRegex(line, anchored),
    });
  }

  return rules;
}

/**
 * Stateful hierarchical ignore matcher supporting nested `.gitignore` files
 * and always excluding `.git` and `node_modules` unless disabled.
 */
export class GitignoreMatcher {
  private readonly rules: CompiledIgnoreRule[];
  private readonly respectGitignore: boolean;

  constructor(rules: readonly CompiledIgnoreRule[] = [], respectGitignore = true) {
    this.rules = [...rules];
    this.respectGitignore = respectGitignore;
  }

  /**
   * Create a child matcher that appends `.gitignore` rules from `absDir` if present.
   */
  public extendForDirectory(absDir: string, relDir: string): GitignoreMatcher {
    if (!this.respectGitignore) return this;
    const ignoreFile = path.join(absDir, ".gitignore");
    if (!fs.existsSync(ignoreFile)) return this;
    try {
      const stat = fs.statSync(ignoreFile);
      if (!stat.isFile()) return this;
      const content = fs.readFileSync(ignoreFile, "utf8");
      const extra = parseGitignoreRules(content, relDir);
      if (extra.length === 0) return this;
      return new GitignoreMatcher([...this.rules, ...extra], this.respectGitignore);
    } catch {
      return this;
    }
  }

  /**
   * Test whether a workspace-relative forward-slash path should be ignored.
   */
  public isIgnored(relPath: string, isDir: boolean): boolean {
    const normalized = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
    if (!normalized) return false;

    const segments = normalized.split("/");
    for (const seg of segments) {
      if (DEFAULT_SKIP_DIRS.has(seg)) return true;
    }

    if (!this.respectGitignore && this.rules.length === 0) {
      return false;
    }

    let ignored = false;
    for (const rule of this.rules) {
      let scoped = normalized;
      if (rule.baseRelDir.length > 0) {
        const prefix = `${rule.baseRelDir}/`;
        if (!normalized.startsWith(prefix)) continue;
        scoped = normalized.slice(prefix.length);
      }
      if (rule.directoryOnly && !isDir) {
        // A directory-only rule ignores everything inside that directory too
        if (rule.regex.test(scoped)) {
          // Ensure match isn't merely the file itself without being inside a dir
          const parts = scoped.split("/");
          let matchedAncestor = false;
          for (let i = 1; i < parts.length; i += 1) {
            const dirCandidate = parts.slice(0, i).join("/");
            if (rule.regex.test(dirCandidate)) {
              matchedAncestor = true;
              break;
            }
          }
          if (matchedAncestor) {
            ignored = !rule.negated;
          }
        }
        continue;
      }

      if (rule.regex.test(scoped)) {
        ignored = !rule.negated;
      }
    }

    return ignored;
  }
}

/**
 * Load a root {@link GitignoreMatcher} for `rootDir`, applying root `.gitignore`
 * (when `respectGitignore` is true) plus any `extraIgnore` patterns.
 */
export function loadGitignoreMatcher(
  rootDir: string,
  options: { respectGitignore?: boolean; extraIgnore?: readonly string[] } = {},
): GitignoreMatcher {
  const respectGitignore = options.respectGitignore ?? true;
  const extraRules =
    options.extraIgnore && options.extraIgnore.length > 0
      ? parseGitignoreRules(options.extraIgnore.join("\n"), "")
      : [];
  const base = new GitignoreMatcher(extraRules, respectGitignore);
  return base.extendForDirectory(rootDir, "");
}

export interface ScopedIgnoreContext {
  readonly matcher: GitignoreMatcher;
  /** Forward-slash path of `scopeDir` relative to the `.gitignore` anchor root (`""` when equal or outside). */
  readonly scopeRelDir: string;
}

/**
 * Build a {@link GitignoreMatcher} for a narrowed `scopeDir` inside `rootDir` by loading
 * `rootDir/.gitignore` and every intermediate `.gitignore` down through `scopeDir` so
 * subdirectory searches never bypass parent `.gitignore` rules.
 */
export function loadGitignoreMatcherForScope(
  rootDir: string,
  scopeDir: string,
  options: { respectGitignore?: boolean; extraIgnore?: readonly string[] } = {},
): ScopedIgnoreContext {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedScope = path.resolve(scopeDir);
  const rel = path.relative(resolvedRoot, resolvedScope);

  if (rel === "") {
    return {
      matcher: loadGitignoreMatcher(resolvedRoot, options),
      scopeRelDir: "",
    };
  }

  // If scopeDir escapes rootDir, anchor ignore discovery at scopeDir directly
  if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return {
      matcher: loadGitignoreMatcher(resolvedScope, options),
      scopeRelDir: "",
    };
  }

  const segments = rel.split(path.sep).filter((s) => s.length > 0);
  let matcher = loadGitignoreMatcher(resolvedRoot, options);
  let currentAbs = resolvedRoot;
  let currentRel = "";

  for (const seg of segments) {
    currentAbs = path.join(currentAbs, seg);
    currentRel = currentRel ? `${currentRel}/${seg}` : seg;
    matcher = matcher.extendForDirectory(currentAbs, currentRel);
  }

  return {
    matcher,
    scopeRelDir: currentRel,
  };
}
