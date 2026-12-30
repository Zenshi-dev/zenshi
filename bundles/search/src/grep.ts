import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { globToRegExp } from "./glob.js";
import {
  GitignoreMatcher,
  isBinaryBuffer,
  isBinaryFile,
  loadGitignoreMatcherForScope,
} from "./ignore.js";
import { callNativeSearchRpc } from "./native-client.js";
import type {
  GrepMatch,
  GrepOptions,
  GrepResult,
  SearchTool,
  ToolExecutionContext,
  ToolResult,
  ToolSchema,
} from "./types.js";

const DEFAULT_MAX_GREP_MATCHES = 100;
const DEFAULT_MAX_MATCHES_PER_FILE = 50;
const DEFAULT_MAX_FILE_BYTES = 2 * 1024 * 1024; // 2 MiB
const MAX_LINE_CHARS = 400;

let cachedRgAvailable: boolean | null = null;

function compileIncludePredicate(pattern: string | undefined): ((relPath: string) => boolean) | null {
  if (!pattern) return null;
  const normalizedPattern = pattern.replace(/\\/g, "/").replace(/^\.\//, "");
  const fullRe = globToRegExp(normalizedPattern);
  const basenameAlso = !normalizedPattern.includes("/");
  return (relPath: string) => {
    const normalizedPath = relPath.replace(/\\/g, "/");
    if (fullRe.test(normalizedPath)) return true;
    if (basenameAlso) return fullRe.test(path.posix.basename(normalizedPath));
    return false;
  };
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildSearchRegex(pattern: string, fixedStrings: boolean, caseInsensitive: boolean): RegExp {
  const source = fixedStrings ? escapeRegExp(pattern) : pattern;
  const flags = caseInsensitive ? "i" : "";
  return new RegExp(source, flags);
}

function clipLine(line: string): string {
  if (line.length <= MAX_LINE_CHARS) return line;
  return `${line.slice(0, MAX_LINE_CHARS)}...`;
}

/**
 * Recursively search workspace files using a regex or literal pattern.
 * Respects nested `.gitignore`, skips `.git`, `node_modules`, binary files,
 * and oversized files, returning deterministic line-numbered matches.
 */
export function grepFiles(options: GrepOptions): GrepResult {
  if (!options.pattern || options.pattern.length === 0) {
    throw new Error("Grep pattern must be non-empty.");
  }

  const rootDir = path.resolve(options.cwd);
  const scopeTarget = options.path ? path.resolve(rootDir, options.path) : rootDir;
  if (!fs.existsSync(scopeTarget)) {
    throw new Error(`Grep target path does not exist: ${scopeTarget}`);
  }

  const regex = buildSearchRegex(
    options.pattern,
    options.fixedStrings ?? false,
    options.caseInsensitive ?? false,
  );
  const maxMatches = Math.max(1, options.maxMatches ?? DEFAULT_MAX_GREP_MATCHES);
  const maxPerFile = Math.max(1, options.maxMatchesPerFile ?? DEFAULT_MAX_MATCHES_PER_FILE);
  const maxFileBytes = Math.max(1024, options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES);
  const contextLines = Math.max(0, options.contextLines ?? 0);
  const includeIgnored = options.includeIgnored ?? false;

  const includePredicate = compileIncludePredicate(options.include);
  const matches: GrepMatch[] = [];
  let truncated = false;
  let filesSearched = 0;
  let filesSkippedBinary = 0;

  function searchSingleFile(absFile: string, relFile: string): void {
    if (options.signal?.aborted) {
      throw new Error("Grep search aborted.");
    }
    if (matches.length >= maxMatches) {
      truncated = true;
      return;
    }

    if (includePredicate && !includePredicate(relFile)) {
      return;
    }

    let stat: fs.Stats;
    try {
      stat = fs.statSync(absFile);
    } catch {
      return;
    }
    if (!stat.isFile() || stat.size > maxFileBytes) return;

    if (isBinaryFile(absFile)) {
      filesSkippedBinary += 1;
      return;
    }

    let raw: Buffer;
    try {
      raw = fs.readFileSync(absFile);
    } catch {
      return;
    }
    if (isBinaryBuffer(raw)) {
      filesSkippedBinary += 1;
      return;
    }

    filesSearched += 1;
    const text = raw.toString("utf8");
    const lines = text.split(/\r?\n/);
    let fileMatches = 0;

    for (let i = 0; i < lines.length; i += 1) {
      if (matches.length >= maxMatches) {
        truncated = true;
        return;
      }
      if (fileMatches >= maxPerFile) {
        truncated = true;
        break;
      }

      const lineText = lines[i]!;
      const hit = regex.exec(lineText);
      if (!hit) continue;

      fileMatches += 1;
      const before =
        contextLines > 0
          ? lines.slice(Math.max(0, i - contextLines), i).map(clipLine)
          : undefined;
      const after =
        contextLines > 0
          ? lines.slice(i + 1, Math.min(lines.length, i + 1 + contextLines)).map(clipLine)
          : undefined;

      matches.push({
        file: relFile,
        absolutePath: absFile,
        line: i + 1,
        column: hit.index + 1,
        text: clipLine(lineText),
        ...(before && before.length > 0 ? { before } : {}),
        ...(after && after.length > 0 ? { after } : {}),
      });
    }
  }

  const targetStat = fs.statSync(scopeTarget);
  if (targetStat.isFile()) {
    const rel = path.relative(rootDir, scopeTarget).replace(/\\/g, "/");
    searchSingleFile(scopeTarget, rel || path.basename(scopeTarget));
    return {
      matches,
      truncated,
      filesSearched,
      filesSkippedBinary,
    };
  }

  const { matcher: rootMatcher, scopeRelDir } = loadGitignoreMatcherForScope(
    rootDir,
    scopeTarget,
    { respectGitignore: !includeIgnored },
  );
  const visitedRealDirs = new Set<string>();
  try {
    visitedRealDirs.add(fs.realpathSync(scopeTarget));
  } catch {
    visitedRealDirs.add(scopeTarget);
  }

  function walk(absDir: string, relFromIgnoreRoot: string, activeMatcher: GitignoreMatcher): void {
    if (options.signal?.aborted) {
      throw new Error("Grep search aborted.");
    }
    if (matches.length >= maxMatches) {
      truncated = true;
      return;
    }

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (options.signal?.aborted) {
        throw new Error("Grep search aborted.");
      }
      if (matches.length >= maxMatches) {
        truncated = true;
        return;
      }

      const name = entry.name;
      if (name === ".git" || name === "node_modules") continue;

      const absEntry = path.join(absDir, name);
      const ignoreRelEntry = relFromIgnoreRoot ? `${relFromIgnoreRoot}/${name}` : name;

      let isDir = entry.isDirectory();
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        try {
          const st = fs.statSync(absEntry);
          isDir = st.isDirectory();
          isFile = st.isFile();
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
        walk(absEntry, ignoreRelEntry, childMatcher);
      } else if (isFile) {
        const displayRel = path.relative(rootDir, absEntry).replace(/\\/g, "/");
        searchSingleFile(absEntry, displayRel);
      }
    }
  }

  walk(scopeTarget, scopeRelDir, rootMatcher);

  return {
    matches,
    truncated,
    filesSearched,
    filesSkippedBinary,
  };
}

export const GREP_TOOL_SCHEMA: ToolSchema = {
  name: "grep",
  description:
    "Search text files with regex or literal pattern (respects .gitignore, skips .git, node_modules, and binary files).",
  parameters: {
    type: "object",
    properties: {
      pattern: {
        type: "string",
        description: "Regular expression (or literal string when fixedStrings=true) to search for.",
      },
      path: {
        type: "string",
        description: "Optional file or subdirectory relative to workspace root.",
      },
      include: {
        type: "string",
        description: "Optional glob filter for files (e.g. \"*.ts\", \"src/**/*.tsx\").",
      },
      fixedStrings: {
        type: "boolean",
        description: "Treat pattern as a literal string instead of a regex (default false).",
      },
      caseInsensitive: {
        type: "boolean",
        description: "Case-insensitive matching (default false).",
      },
      contextLines: {
        type: "integer",
        description: "Number of before/after context lines around each match (default 0).",
      },
      maxMatches: {
        type: "integer",
        description: "Maximum total matches to return (default 100).",
      },
      includeIgnored: {
        type: "boolean",
        description: "Include .gitignore-ignored files (default false).",
      },
      outputMode: {
        type: "string",
        enum: ["content", "files_with_matches", "count"],
        description:
          "Output format: 'content' (line-numbered matches), 'files_with_matches' (unique file paths), or 'count' (per-file match counts). Default 'content'.",
      },
      multiline: {
        type: "boolean",
        description: "Allow regex patterns to span across newline boundaries (default false).",
      },
    },
    required: ["pattern"],
    additionalProperties: false,
  },
};

export type GrepOutputMode = "content" | "files_with_matches" | "count";

export interface GrepToolArgs extends Record<string, unknown> {
  readonly pattern: string;
  readonly path?: string;
  readonly include?: string;
  readonly fixedStrings?: boolean;
  readonly caseInsensitive?: boolean;
  readonly contextLines?: number;
  readonly maxMatches?: number;
  readonly includeIgnored?: boolean;
  readonly outputMode?: GrepOutputMode;
  readonly multiline?: boolean;
}

interface RipgrepJsonEvent {
  readonly type?: string;
  readonly data?: {
    readonly path?: { readonly text?: string };
    readonly lines?: { readonly text?: string };
    readonly line_number?: number;
    readonly submatches?: readonly { readonly start?: number }[];
  };
}

async function tryFastRipgrep(
  args: GrepToolArgs,
  ctx: ToolExecutionContext,
): Promise<GrepResult | null> {
  if (cachedRgAvailable === false) return null;

  const rootDir = path.resolve(ctx.cwd);
  const scopeTarget = args.path ? path.resolve(rootDir, args.path) : rootDir;
  if (!fs.existsSync(scopeTarget)) {
    throw new Error(`Grep target path does not exist: ${scopeTarget}`);
  }

  const maxMatches = Math.max(1, args.maxMatches ?? DEFAULT_MAX_GREP_MATCHES);
  const maxPerFile = DEFAULT_MAX_MATCHES_PER_FILE;
  const contextLines = Math.max(0, args.contextLines ?? 0);
  const rgArgs: string[] = [
    "--json",
    "--max-filesize",
    "2M",
    "--max-count",
    String(maxPerFile),
    "--glob",
    "!.git/**",
    "--glob",
    "!node_modules/**",
  ];

  if (contextLines > 0) rgArgs.push("-C", String(contextLines));
  if (args.multiline) rgArgs.push("--multiline", "--multiline-dotall");
  if (args.fixedStrings) rgArgs.push("--fixed-strings");
  if (args.caseInsensitive) rgArgs.push("--ignore-case");
  if (args.includeIgnored) rgArgs.push("--no-ignore");
  if (args.include) rgArgs.push("--glob", args.include);
  rgArgs.push("--", args.pattern, scopeTarget);

  return await new Promise<GrepResult | null>((resolve, reject) => {
    let settled = false;
    let truncated = false;
    let killedEarly = false;
    let remainder = "";
    const matches: GrepMatch[] = [];
    const seenFiles = new Set<string>();
    const pendingBeforeByFile = new Map<string, string[]>();
    let lastMatchForAfter: { match: GrepMatch; afterBuf: string[]; remaining: number } | null = null;

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn("rg", rgArgs, {
        cwd: os.tmpdir(),
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      cachedRgAvailable = false;
      resolve(null);
      return;
    }

    const finish = (val: GrepResult | null, err?: Error): void => {
      if (settled) return;
      settled = true;
      if (ctx.signal) ctx.signal.removeEventListener("abort", onAbort);
      if (err) reject(err);
      else resolve(val);
    };

    const flushLastAfter = (): void => {
      if (lastMatchForAfter && lastMatchForAfter.afterBuf.length > 0) {
        const idx = matches.indexOf(lastMatchForAfter.match);
        if (idx >= 0) {
          matches[idx] = {
            ...lastMatchForAfter.match,
            after: [...lastMatchForAfter.afterBuf],
          };
        }
      }
      lastMatchForAfter = null;
    };

    const processJsonLine = (line: string): void => {
      if (!line || truncated) return;
      let parsed: RipgrepJsonEvent;
      try {
        parsed = JSON.parse(line) as RipgrepJsonEvent;
      } catch {
        return;
      }
      const evType = parsed.type;
      const filePathRaw = parsed.data?.path?.text;
      if (!filePathRaw) return;
      const absFile = path.resolve(rootDir, filePathRaw);
      const relFile = path.relative(rootDir, absFile).replace(/\\/g, "/") || path.basename(absFile);

      if (evType === "context" && contextLines > 0) {
        const rawText = (parsed.data?.lines?.text ?? "").replace(/\r?\n$/, "");
        const clipped = clipLine(rawText);
        if (lastMatchForAfter && lastMatchForAfter.match.file === relFile && lastMatchForAfter.remaining > 0) {
          lastMatchForAfter.afterBuf.push(clipped);
          lastMatchForAfter.remaining -= 1;
          if (lastMatchForAfter.remaining === 0) {
            flushLastAfter();
          }
        } else {
          const prev = pendingBeforeByFile.get(relFile) ?? [];
          prev.push(clipped);
          if (prev.length > contextLines) prev.shift();
          pendingBeforeByFile.set(relFile, prev);
        }
        return;
      }

      if (evType === "match") {
        flushLastAfter();
        if (matches.length >= maxMatches) {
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
        seenFiles.add(relFile);
        const rawText = (parsed.data?.lines?.text ?? "").replace(/\r?\n$/, "");
        const lineNo = parsed.data?.line_number ?? 1;
        const subStart = parsed.data?.submatches?.[0]?.start ?? 0;
        const beforeArr = contextLines > 0 ? pendingBeforeByFile.get(relFile) : undefined;
        pendingBeforeByFile.delete(relFile);

        const matchItem: GrepMatch = {
          file: relFile,
          absolutePath: absFile,
          line: lineNo,
          column: subStart + 1,
          text: clipLine(rawText),
          ...(beforeArr && beforeArr.length > 0 ? { before: [...beforeArr] } : {}),
        };
        matches.push(matchItem);
        if (contextLines > 0) {
          lastMatchForAfter = { match: matchItem, afterBuf: [], remaining: contextLines };
        }
      }
    };

    const onAbort = (): void => {
      try {
        child.kill();
      } catch {
        // Ignore
      }
      finish(null, new Error("Grep search aborted."));
    };

    if (ctx.signal) {
      if (ctx.signal.aborted) {
        onAbort();
        return;
      }
      ctx.signal.addEventListener("abort", onAbort, { once: true });
    }

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      cachedRgAvailable = true;
      if (truncated) return;
      const combined = remainder + chunk;
      const lines = combined.split(/\r?\n/);
      remainder = lines.pop() ?? "";
      for (const line of lines) {
        processJsonLine(line);
        if (truncated) break;
      }
    });

    child.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") {
        cachedRgAvailable = false;
      }
      finish(null);
    });

    child.on("close", (code) => {
      if (ctx.signal?.aborted) {
        finish(null, new Error("Grep search aborted."));
        return;
      }
      if (!truncated && remainder.trim().length > 0) {
        processJsonLine(remainder.trim());
      }
      flushLastAfter();
      if (killedEarly || code === 0 || code === 1) {
        cachedRgAvailable = true;
        finish({
          matches,
          truncated,
          filesSearched: seenFiles.size,
          filesSkippedBinary: 0,
        });
      } else {
        finish(null);
      }
    });
  });
}

export const grepTool: SearchTool<GrepToolArgs> = {
  schema: GREP_TOOL_SCHEMA,
  concurrency: "parallel",
  async execute(args: GrepToolArgs, ctx: ToolExecutionContext): Promise<ToolResult> {
    if (typeof args.pattern !== "string" || args.pattern.length === 0) {
      return {
        content: 'grep error: "pattern" must be a non-empty string.',
        isError: true,
      };
    }

    try {
      const nativeRes = await callNativeSearchRpc<GrepResult>(
        "grep",
        {
          cwd: ctx.cwd,
          pattern: args.pattern,
          ...(args.path ? { path: args.path } : {}),
          ...(args.include ? { include: args.include } : {}),
          ...(args.fixedStrings !== undefined ? { fixedStrings: args.fixedStrings } : {}),
          ...(args.caseInsensitive !== undefined ? { caseInsensitive: args.caseInsensitive } : {}),
          ...(args.contextLines !== undefined ? { contextLines: args.contextLines } : {}),
          ...(args.maxMatches !== undefined ? { maxMatches: args.maxMatches } : {}),
          ...(args.includeIgnored !== undefined ? { includeIgnored: args.includeIgnored } : {}),
        },
        ctx.signal,
      );
      const fastResult = nativeRes ?? (await tryFastRipgrep(args, ctx));
      const result =
        fastResult ??
        grepFiles({
          cwd: ctx.cwd,
          pattern: args.pattern,
          path: args.path,
          include: args.include,
          fixedStrings: args.fixedStrings,
          caseInsensitive: args.caseInsensitive,
          contextLines: args.contextLines,
          maxMatches: args.maxMatches,
          includeIgnored: args.includeIgnored,
          signal: ctx.signal,
        });

      const mode: GrepOutputMode = args.outputMode ?? "content";
      const lines: string[] = [];
      if (mode === "files_with_matches") {
        const uniqueFiles = Array.from(new Set(result.matches.map((m) => m.file)));
        lines.push(...uniqueFiles);
      } else if (mode === "count") {
        const counts = new Map<string, number>();
        for (const hit of result.matches) {
          counts.set(hit.file, (counts.get(hit.file) ?? 0) + 1);
        }
        for (const [file, count] of counts) {
          lines.push(`${file}:${count}`);
        }
      } else {
        for (const hit of result.matches) {
          if (hit.before) {
            for (let idx = 0; idx < hit.before.length; idx += 1) {
              const lineNo = hit.line - hit.before.length + idx;
              lines.push(`${hit.file}-${lineNo}-${hit.before[idx]}`);
            }
          }
          lines.push(`${hit.file}:${hit.line}:${hit.column}:${hit.text}`);
          if (hit.after) {
            for (let idx = 0; idx < hit.after.length; idx += 1) {
              const lineNo = hit.line + 1 + idx;
              lines.push(`${hit.file}-${lineNo}-${hit.after[idx]}`);
            }
          }
        }
      }
      if (result.truncated) {
        lines.push(`... (truncated at ${result.matches.length} matches)`);
      }

      return {
        content: lines.length > 0 ? lines.join("\n") : "No matches found.",
        isError: false,
        truncated: result.truncated,
        metadata: {
          matchCount: result.matches.length,
          filesSearched: result.filesSearched,
          filesSkippedBinary: result.filesSkippedBinary,
          truncated: result.truncated,
        },
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        content: `grep error: ${msg}`,
        isError: true,
      };
    }
  },
};
