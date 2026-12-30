import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { GitignoreMatcher, loadGitignoreMatcherForScope } from "./ignore.js";
import { callNativeSearchRpc } from "./native-client.js";
import type {
  GlobMatch,
  GlobOptions,
  GlobResult,
  SearchTool,
  ToolExecutionContext,
  ToolResult,
  ToolSchema,
} from "./types.js";

const DEFAULT_MAX_GLOB_RESULTS = 200;

/**
 * Expand single-level brace expressions like `src/{a,b}/*.ts` into multiple patterns.
 */
function expandBraces(pattern: string): string[] {
  const openIdx = pattern.indexOf("{");
  if (openIdx === -1) return [pattern];
  const closeIdx = pattern.indexOf("}", openIdx + 1);
  if (closeIdx === -1) return [pattern];

  const prefix = pattern.slice(0, openIdx);
  const body = pattern.slice(openIdx + 1, closeIdx);
  const suffix = pattern.slice(closeIdx + 1);
  const parts = body.split(",");
  const expanded: string[] = [];
  for (const part of parts) {
    for (const tail of expandBraces(suffix)) {
      expanded.push(`${prefix}${part}${tail}`);
    }
  }
  return expanded;
}

/**
 * Compile a glob pattern supporting `*`, `**`, `?`, `{a,b}`, and `[a-z]` into a RegExp
 * matching forward-slash normalized relative paths.
 */
export function globToRegExp(rawPattern: string): RegExp {
  const normalized = rawPattern.replace(/\\/g, "/").replace(/^\.\//, "");
  const branches = expandBraces(normalized);
  const compiledBranches = branches.map((branch) => {
    let re = "";
    let i = 0;
    while (i < branch.length) {
      const ch = branch[i]!;
      if (ch === "*") {
        if (branch[i + 1] === "*") {
          while (branch[i + 1] === "*") i += 1;
          if (branch[i + 1] === "/") {
            re += "(?:.*/)?";
            i += 2;
            continue;
          }
          re += ".*";
        } else {
          re += "[^/]*";
        }
      } else if (ch === "?") {
        re += "[^/]";
      } else if (ch === "[") {
        const closeIdx = branch.indexOf("]", i + 1);
        if (closeIdx !== -1) {
          let cls = branch.slice(i + 1, closeIdx);
          if (cls.startsWith("!")) cls = `^${cls.slice(1)}`;
          re += `[${cls}]`;
          i = closeIdx + 1;
          continue;
        }
        re += "\\[";
      } else if ("\\^$.|+()".includes(ch)) {
        re += `\\${ch}`;
      } else {
        re += ch;
      }
      i += 1;
    }
    return `^${re}$`;
  });

  return new RegExp(compiledBranches.join("|"));
}

/**
 * Match a relative forward-slash path against a glob pattern.
 * Patterns without a `/` match against either the full path or basename (like `*.ts`).
 */
export function matchesGlobPattern(relPath: string, pattern: string): boolean {
  const normalizedPath = relPath.replace(/\\/g, "/");
  const normalizedPattern = pattern.replace(/\\/g, "/").replace(/^\.\//, "");
  const fullRe = globToRegExp(normalizedPattern);
  if (fullRe.test(normalizedPath)) return true;
  if (!normalizedPattern.includes("/")) {
    return fullRe.test(path.posix.basename(normalizedPath));
  }
  return false;
}

/**
 * Recursively find files matching `options.pattern` under `options.cwd`,
 * respecting nested `.gitignore` rules, skipping `.git` & `node_modules`,
 * guarding against symlink cycles, and returning deterministic lexicographical results.
 */
export function globFiles(options: GlobOptions): GlobResult {
  const rootDir = path.resolve(options.cwd);
  const scopeDir = options.path ? path.resolve(rootDir, options.path) : rootDir;
  if (!fs.existsSync(scopeDir)) {
    throw new Error(`Search root directory does not exist: ${scopeDir}`);
  }

  const maxResults = Math.max(1, options.maxResults ?? DEFAULT_MAX_GLOB_RESULTS);
  const dot = options.dot ?? false;
  const includeIgnored = options.includeIgnored ?? false;
  const { matcher, scopeRelDir } = loadGitignoreMatcherForScope(rootDir, scopeDir, {
    respectGitignore: !includeIgnored,
    extraIgnore: options.extraIgnore,
  });

  const normalizedPattern = options.pattern.replace(/\\/g, "/").replace(/^\.\//, "");
  const patternRe = globToRegExp(normalizedPattern);
  const matchBasenameFallback = !normalizedPattern.includes("/");

  const matches: GlobMatch[] = [];
  const visitedRealDirs = new Set<string>();
  let truncated = false;
  let scannedDirs = 0;

  try {
    visitedRealDirs.add(fs.realpathSync(scopeDir));
  } catch {
    visitedRealDirs.add(scopeDir);
  }

  function walk(
    absDir: string,
    relFromScope: string,
    relFromIgnoreRoot: string,
    activeMatcher: GitignoreMatcher,
  ): void {
    if (options.signal?.aborted) {
      throw new Error("Glob search aborted.");
    }
    if (matches.length >= maxResults) {
      truncated = true;
      return;
    }

    scannedDirs += 1;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (options.signal?.aborted) {
        throw new Error("Glob search aborted.");
      }
      if (matches.length >= maxResults) {
        truncated = true;
        return;
      }

      const name = entry.name;
      if (name === ".git" || name === "node_modules") continue;
      if (!dot && name.startsWith(".")) continue;

      const absEntry = path.join(absDir, name);
      const relEntry = relFromScope ? `${relFromScope}/${name}` : name;
      const ignoreRelEntry = relFromIgnoreRoot ? `${relFromIgnoreRoot}/${name}` : name;

      let isDir = entry.isDirectory();
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        try {
          const targetStat = fs.statSync(absEntry);
          isDir = targetStat.isDirectory();
          isFile = targetStat.isFile();
        } catch {
          continue;
        }
      }

      if (activeMatcher.isIgnored(ignoreRelEntry, isDir)) {
        continue;
      }

      if (isDir) {
        let realDir = absEntry;
        try {
          realDir = fs.realpathSync(absEntry);
        } catch {
          continue;
        }
        if (visitedRealDirs.has(realDir)) continue;
        visitedRealDirs.add(realDir);

        const childMatcher = activeMatcher.extendForDirectory(absEntry, ignoreRelEntry);
        walk(absEntry, relEntry, ignoreRelEntry, childMatcher);
      } else if (isFile) {
        const matched =
          patternRe.test(relEntry) || (matchBasenameFallback && patternRe.test(name));
        if (matched) {
          let bytes = 0;
          try {
            bytes = fs.statSync(absEntry).size;
          } catch {
            // ignore stat error
          }
          matches.push({
            relativePath: relEntry,
            absolutePath: absEntry,
            bytes,
          });
        }
      }
    }
  }

  walk(scopeDir, "", scopeRelDir, matcher);

  return {
    matches,
    truncated,
    scannedDirs,
  };
}

export const GLOB_TOOL_SCHEMA: ToolSchema = {
  name: "glob",
  description:
    "Find files matching a glob pattern in the workspace (respects .gitignore, skips .git and node_modules).",
  parameters: {
    type: "object",
    properties: {
      pattern: {
        type: "string",
        description: "Glob pattern to match files (e.g. \"**/*.ts\", \"src/**/*.{ts,tsx}\").",
      },
      path: {
        type: "string",
        description: "Optional subdirectory relative to workspace root.",
      },
      maxResults: {
        type: "integer",
        description: "Maximum number of file paths to return (default 200).",
      },
      includeIgnored: {
        type: "boolean",
        description: "Include files matched by .gitignore (default false).",
      },
      dot: {
        type: "boolean",
        description: "Include hidden dotfiles other than .git (default false).",
      },
    },
    required: ["pattern"],
    additionalProperties: false,
  },
};

export interface GlobToolArgs extends Record<string, unknown> {
  readonly pattern: string;
  readonly path?: string;
  readonly maxResults?: number;
  readonly includeIgnored?: boolean;
  readonly dot?: boolean;
}

let cachedRgFilesAvailable: boolean | null = null;

async function tryFastRipgrepFiles(
  args: GlobToolArgs,
  ctx: ToolExecutionContext,
): Promise<{ readonly relativePaths: readonly string[]; readonly truncated: boolean } | null> {
  if (cachedRgFilesAvailable === false) return null;

  const rootDir = path.resolve(ctx.cwd);
  const scopeDir = args.path ? path.resolve(rootDir, args.path) : rootDir;
  if (!fs.existsSync(scopeDir) || !fs.statSync(scopeDir).isDirectory()) {
    throw new Error(`Glob target directory does not exist: ${scopeDir}`);
  }

  const maxResults = Math.max(1, args.maxResults ?? 200);
  const rgArgs: string[] = [
    "--files",
    "--color",
    "never",
    "--glob",
    "!.git/**",
    "--glob",
    "!node_modules/**",
  ];
  if (args.dot) rgArgs.push("--hidden");
  if (args.includeIgnored) rgArgs.push("--no-ignore");

  const normalizedPattern = args.pattern.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  const patternRe = globToRegExp(normalizedPattern);
  const matchBasenameFallback = !normalizedPattern.includes("/");

  return await new Promise((resolve, reject) => {
    let settled = false;
    let truncated = false;
    let killedEarly = false;
    let remainder = "";
    const decoder = new StringDecoder("utf8");
    const hits: string[] = [];

    const child = spawn("rg", [...rgArgs, scopeDir], {
      cwd: os.tmpdir(),
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    });

    const finish = (val: { readonly relativePaths: readonly string[]; readonly truncated: boolean } | null) => {
      if (settled) return;
      settled = true;
      if (ctx.signal) ctx.signal.removeEventListener("abort", onAbort);
      resolve(val);
    };

    const onAbort = () => {
      try {
        child.kill();
      } catch {
        // Ignore
      }
      if (!settled) {
        settled = true;
        reject(new Error("Glob search aborted."));
      }
    };

    if (ctx.signal) {
      if (ctx.signal.aborted) {
        onAbort();
        return;
      }
      ctx.signal.addEventListener("abort", onAbort, { once: true });
    }

    const ingestLine = (rawLine: string) => {
      const trimmed = rawLine.trim();
      if (!trimmed || settled || truncated) return;
      const absFile = path.resolve(rootDir, trimmed);
      const relToScope = path.relative(scopeDir, absFile).replace(/\\/g, "/");
      const name = path.posix.basename(relToScope);
      const matched =
        patternRe.test(relToScope) || (matchBasenameFallback && patternRe.test(name));
      if (!matched) return;
      if (hits.length >= maxResults) {
        truncated = true;
        if (!killedEarly) {
          killedEarly = true;
          try {
            child.kill();
          } catch {
            // Ignore
          }
        }
        return;
      }
      hits.push(relToScope);
    };

    child.stdout?.on("data", (chunk: Buffer) => {
      if (settled || truncated) return;
      remainder += decoder.write(chunk);
      let nl = remainder.indexOf("\n");
      while (nl !== -1 && !settled && !truncated) {
        const line = remainder.slice(0, nl).replace(/\r$/, "");
        remainder = remainder.slice(nl + 1);
        ingestLine(line);
        nl = remainder.indexOf("\n");
      }
    });

    child.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") {
        cachedRgFilesAvailable = false;
      }
      finish(null);
    });

    child.on("close", (code) => {
      if (settled) return;
      if (!truncated) {
        const tail = `${remainder}${decoder.end()}`.trim();
        if (tail) {
          for (const line of tail.split(/\r?\n/)) {
            ingestLine(line);
            if (truncated) break;
          }
        }
      }
      if (killedEarly || code === 0 || code === 1 || hits.length > 0) {
        cachedRgFilesAvailable = true;
        hits.sort((a, b) => a.localeCompare(b));
        finish({ relativePaths: hits, truncated });
      } else {
        finish(null);
      }
    });
  });
}

export const globTool: SearchTool<GlobToolArgs> = {
  schema: GLOB_TOOL_SCHEMA,
  concurrency: "parallel",
  async execute(args: GlobToolArgs, ctx: ToolExecutionContext): Promise<ToolResult> {
    if (typeof args.pattern !== "string" || args.pattern.trim().length === 0) {
      return {
        content: 'glob error: "pattern" must be a non-empty string.',
        isError: true,
      };
    }

    try {
      const nativeRes = await callNativeSearchRpc<{
        readonly matches: readonly { readonly relativePath: string }[];
        readonly truncated: boolean;
      }>(
        "glob",
        {
          cwd: ctx.cwd,
          pattern: args.pattern,
          ...(args.path ? { path: args.path } : {}),
          ...(args.maxResults !== undefined ? { maxResults: args.maxResults } : {}),
          ...(args.dot !== undefined ? { dot: args.dot } : {}),
          ...(args.includeIgnored !== undefined ? { includeIgnored: args.includeIgnored } : {}),
        },
        ctx.signal,
      );
      if (nativeRes) {
        const lines = nativeRes.matches.map((m) => m.relativePath);
        if (nativeRes.truncated) {
          lines.push(`... (truncated at ${nativeRes.matches.length} matches)`);
        }
        return {
          content: lines.length > 0 ? lines.join("\n") : "No files matched.",
          isError: false,
          truncated: nativeRes.truncated,
          metadata: {
            matchCount: nativeRes.matches.length,
            engine: "zenshi-native",
            truncated: nativeRes.truncated,
          },
        };
      }

      const fast = await tryFastRipgrepFiles(args, ctx);
      if (fast) {
        const lines = [...fast.relativePaths];
        if (fast.truncated) {
          lines.push(`... (truncated at ${fast.relativePaths.length} matches)`);
        }
        return {
          content: lines.length > 0 ? lines.join("\n") : "No files matched.",
          isError: false,
          truncated: fast.truncated,
          metadata: {
            matchCount: fast.relativePaths.length,
            engine: "ripgrep",
            truncated: fast.truncated,
          },
        };
      }

      const result = globFiles({
        cwd: ctx.cwd,
        path: args.path,
        pattern: args.pattern,
        maxResults: args.maxResults,
        includeIgnored: args.includeIgnored,
        dot: args.dot,
        signal: ctx.signal,
      });

      const lines = result.matches.map((m) => m.relativePath);
      if (result.truncated) {
        lines.push(`... (truncated at ${result.matches.length} matches)`);
      }

      return {
        content: lines.length > 0 ? lines.join("\n") : "No files matched.",
        isError: false,
        truncated: result.truncated,
        metadata: {
          matchCount: result.matches.length,
          scannedDirs: result.scannedDirs,
          truncated: result.truncated,
        },
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        content: `glob error: ${msg}`,
        isError: true,
      };
    }
  },
};
