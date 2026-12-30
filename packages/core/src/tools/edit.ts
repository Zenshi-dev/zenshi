import fs from "node:fs/promises";
import { truncateToolOutput } from "../output-budget.js";
import { withFileMutationQueue, withMultiFileMutationQueue } from "./file-lock.js";
import { buildCandidatePaths, resolveExistingPath } from "./path-resolve.js";
import { isBinaryBuffer } from "./read.js";
import type { CoreTool, ToolExecutionContext, ToolResult, ToolSchema } from "./types.js";
import { atomicWriteUtf8 } from "./write.js";

interface SingleEditSpec {
  readonly oldText: string;
  readonly newText: string;
  readonly replaceAll?: boolean;
}

interface EditArgs extends Record<string, unknown> {
  path: string;
  oldText?: string;
  newText?: string;
  replaceAll?: boolean;
  edits?: readonly SingleEditSpec[];
}

interface SpanLocation {
  readonly start: number;
  readonly end: number;
  readonly line: number;
  readonly replacementLf: string;
}

function detectEol(text: string): "\r\n" | "\n" {
  let crlf = 0;
  let lf = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      if (i > 0 && text.charCodeAt(i - 1) === 13) {
        crlf += 1;
      } else {
        lf += 1;
      }
    }
  }
  return crlf > lf ? "\r\n" : "\n";
}

function lineNumberAtOffset(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function findExactSpans(
  haystackLf: string,
  needleLf: string,
  replacementLf: string,
): SpanLocation[] {
  const results: SpanLocation[] = [];
  if (needleLf.length === 0) return results;
  let pos = 0;
  while (pos <= haystackLf.length - needleLf.length) {
    const idx = haystackLf.indexOf(needleLf, pos);
    if (idx === -1) break;
    results.push({
      start: idx,
      end: idx + needleLf.length,
      line: lineNumberAtOffset(haystackLf, idx),
      replacementLf,
    });
    pos = idx + needleLf.length;
  }
  return results;
}

function normalizeFuzzyLine(line: string): string {
  return line
    .normalize("NFKC")
    .replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, " ")
    .replace(/[ \t]+$/g, "")
    .replace(/[\u2018-\u201b]/g, "'")
    .replace(/[\u201c-\u201f]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-");
}

/**
 * Resilient line-block fallback matcher handling trailing whitespace drift and
 * smart-quote/dash typography while strictly preserving leading indentation rules.
 */
function findFuzzyLineSpans(
  haystackLf: string,
  needleLf: string,
  replacementLf: string,
): SpanLocation[] {
  const needleLines = needleLf.split("\n");
  if (needleLines.length === 0) return [];
  const normNeedle = needleLines.map(normalizeFuzzyLine);
  if (normNeedle.every((l) => l.length === 0)) return [];

  const hayLines = haystackLf.split("\n");
  if (needleLines.length > hayLines.length) return [];

  const lineOffsets = new Int32Array(hayLines.length);
  let acc = 0;
  for (let i = 0; i < hayLines.length; i += 1) {
    lineOffsets[i] = acc;
    acc += hayLines[i]!.length + 1;
  }

  const results: SpanLocation[] = [];
  const windowLen = needleLines.length;
  let lineIdx = 0;

  while (lineIdx <= hayLines.length - windowLen) {
    let matched = true;
    for (let k = 0; k < windowLen; k += 1) {
      if (normalizeFuzzyLine(hayLines[lineIdx + k]!) !== normNeedle[k]) {
        matched = false;
        break;
      }
    }
    if (matched) {
      const start = lineOffsets[lineIdx]!;
      const lastLineIdx = lineIdx + windowLen - 1;
      const end = lineOffsets[lastLineIdx]! + hayLines[lastLineIdx]!.length;
      results.push({
        start,
        end,
        line: lineIdx + 1,
        replacementLf,
      });
      lineIdx += windowLen;
    } else {
      lineIdx += 1;
    }
  }

  return results;
}

/**
 * Apply sorted non-overlapping spans literally (immune to `$&` / `$1` token corruption).
 */
const READ_LINE_PREFIX_RE = /^\s*\d+(?:\||→)\s?/;

/**
 * Strip accidental `123| ` or `123→ ` line-number prefixes copied from `read` tool output
 * when every non-empty line in `oldLf` carries a line-number prefix.
 */
function stripAccidentalLinePrefixes(
  oldLf: string,
  newLf: string,
): { readonly oldStripped: string; readonly newStripped: string } | null {
  const oldLines = oldLf.split("\n");
  const nonEmptyOld = oldLines.filter((l) => l.trim().length > 0);
  if (nonEmptyOld.length === 0 || !nonEmptyOld.every((l) => READ_LINE_PREFIX_RE.test(l))) {
    return null;
  }
  const stripLine = (line: string): string =>
    line.trim().length === 0 ? line : line.replace(READ_LINE_PREFIX_RE, "");
  const oldStripped = oldLines.map(stripLine).join("\n");
  const newLines = newLf.split("\n");
  const nonEmptyNew = newLines.filter((l) => l.trim().length > 0);
  const newStripped =
    nonEmptyNew.length > 0 && nonEmptyNew.every((l) => READ_LINE_PREFIX_RE.test(l))
      ? newLines.map(stripLine).join("\n")
      : newLf;
  return { oldStripped, newStripped };
}

function measureMinLeadingSpaces(lines: readonly string[]): number {
  let min = Infinity;
  for (const l of lines) {
    if (l.trim().length === 0) continue;
    let count = 0;
    while (count < l.length && l.charCodeAt(count) === 32) count += 1;
    if (count < l.length && l.charCodeAt(count) === 9) return -1;
    if (count < min) min = count;
  }
  return min === Infinity ? 0 : min;
}

/**
 * Stage-3 indent-shifted unique block matcher: when a multi-line block differs strictly
 * by a uniform space-indentation offset AND matches at exactly ONE location in the entire
 * file, match it and shift `replacementLf` by the same indentation delta.
 */
function findIndentShiftedUniqueSpan(
  haystackLf: string,
  needleLf: string,
  replacementLf: string,
): SpanLocation[] {
  const needleLines = needleLf.split("\n");
  const nonEmptyCount = needleLines.filter((l) => l.trim().length > 0).length;
  if (nonEmptyCount < 2) return [];
  const needleMinIndent = measureMinLeadingSpaces(needleLines);
  if (needleMinIndent < 0) return [];

  const deindentedNeedle = needleLines.map((l) =>
    l.trim().length === 0 ? "" : normalizeFuzzyLine(l.slice(needleMinIndent)),
  );

  const hayLines = haystackLf.split("\n");
  if (needleLines.length > hayLines.length) return [];

  const lineOffsets = new Int32Array(hayLines.length);
  let acc = 0;
  for (let i = 0; i < hayLines.length; i += 1) {
    lineOffsets[i] = acc;
    acc += hayLines[i]!.length + 1;
  }

  const hits: { start: number; end: number; line: number; hayMinIndent: number }[] = [];
  const winLen = needleLines.length;

  for (let i = 0; i <= hayLines.length - winLen; i += 1) {
    const firstNonEmptyIdx = needleLines.findIndex((l) => l.trim().length > 0);
    if (firstNonEmptyIdx === -1) break;
    if (hayLines[i + firstNonEmptyIdx]!.trim() !== needleLines[firstNonEmptyIdx]!.trim()) {
      continue;
    }
    const slice = hayLines.slice(i, i + winLen);
    const hayMinIndent = measureMinLeadingSpaces(slice);
    if (hayMinIndent < 0) continue;

    let ok = true;
    for (let k = 0; k < winLen; k += 1) {
      const target = slice[k]!;
      const normHay =
        target.trim().length === 0 ? "" : normalizeFuzzyLine(target.slice(hayMinIndent));
      if (normHay !== deindentedNeedle[k]) {
        ok = false;
        break;
      }
    }
    if (ok) {
      const start = lineOffsets[i]!;
      const last = i + winLen - 1;
      const end = lineOffsets[last]! + hayLines[last]!.length;
      hits.push({ start, end, line: i + 1, hayMinIndent });
      if (hits.length > 1) return []; // Ambiguous indent-shifted block -> never guess!
    }
  }

  if (hits.length !== 1) return [];
  const hit = hits[0]!;
  const delta = hit.hayMinIndent - needleMinIndent;
  const adjustedReplacement = replacementLf
    .split("\n")
    .map((l) => {
      if (l.trim().length === 0) return l;
      if (delta > 0) return `${" ".repeat(delta)}${l}`;
      if (delta < 0) {
        const remove = Math.min(-delta, l.length - l.trimStart().length);
        return l.slice(remove);
      }
      return l;
    })
    .join("\n");

  return [
    {
      start: hit.start,
      end: hit.end,
      line: hit.line,
      replacementLf: adjustedReplacement,
    },
  ];
}

function applySpans(sourceLf: string, spans: readonly SpanLocation[]): string {
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  const parts: string[] = [];
  let cursor = 0;
  for (const span of sorted) {
    parts.push(sourceLf.slice(cursor, span.start));
    parts.push(span.replacementLf);
    cursor = span.end;
  }
  parts.push(sourceLf.slice(cursor));
  return parts.join("");
}

/**
 * Find near-match line numbers when matching fails (e.g. leading indentation drift).
 */
function findNearMatchLines(contentLf: string, needleLf: string): number[] {
  const needleFirst = needleLf
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!needleFirst) return [];
  const lines = contentLf.split("\n");
  const hits: number[] = [];
  for (let i = 0; i < lines.length && hits.length < 5; i += 1) {
    if ((lines[i] ?? "").trim() === needleFirst) {
      hits.push(i + 1);
    }
  }
  return hits;
}

/**
 * Compute a compact unified diff summary between two LF-normalized strings.
 */
export function buildCompactUnifiedDiff(
  displayPath: string,
  beforeLf: string,
  afterLf: string,
  contextLines = 3,
): string {
  const oldLines = beforeLf.length === 0 ? [] : beforeLf.split("\n");
  const newLines = afterLf.length === 0 ? [] : afterLf.split("\n");

  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const oldMid = oldLines.slice(prefix, oldLines.length - suffix);
  const newMid = newLines.slice(prefix, newLines.length - suffix);

  if (oldMid.length === 0 && newMid.length === 0) {
    return `--- a/${displayPath}\n+++ b/${displayPath}\n(no diff)`;
  }

  type DiffOp = { type: "equal" | "del" | "add"; line: string };
  const midOps: DiffOp[] = [];

  if (oldMid.length * newMid.length <= 250_000) {
    const m = oldMid.length;
    const n = newMid.length;
    const dp: Int32Array[] = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
    for (let i = m - 1; i >= 0; i -= 1) {
      const row = dp[i]!;
      const nextRow = dp[i + 1]!;
      for (let j = n - 1; j >= 0; j -= 1) {
        if (oldMid[i] === newMid[j]) {
          row[j] = (nextRow[j + 1] ?? 0) + 1;
        } else {
          row[j] = Math.max(nextRow[j] ?? 0, row[j + 1] ?? 0);
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (oldMid[i] === newMid[j]) {
        midOps.push({ type: "equal", line: oldMid[i]! });
        i += 1;
        j += 1;
      } else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) {
        midOps.push({ type: "del", line: oldMid[i]! });
        i += 1;
      } else {
        midOps.push({ type: "add", line: newMid[j]! });
        j += 1;
      }
    }
    while (i < m) {
      midOps.push({ type: "del", line: oldMid[i]! });
      i += 1;
    }
    while (j < n) {
      midOps.push({ type: "add", line: newMid[j]! });
      j += 1;
    }
  } else {
    for (const line of oldMid) midOps.push({ type: "del", line });
    for (const line of newMid) midOps.push({ type: "add", line });
  }

  const ctxBeforeStart = Math.max(0, prefix - contextLines);
  const ctxAfterEnd = Math.min(oldLines.length, oldLines.length - suffix + contextLines);

  const ops: DiffOp[] = [];
  for (let i = ctxBeforeStart; i < prefix; i += 1) {
    ops.push({ type: "equal", line: oldLines[i]! });
  }
  ops.push(...midOps);
  for (let i = oldLines.length - suffix; i < ctxAfterEnd; i += 1) {
    ops.push({ type: "equal", line: oldLines[i]! });
  }

  const hunks: string[] = [];
  let oldLineNum = ctxBeforeStart + 1;
  let newLineNum = ctxBeforeStart + 1;
  let idx = 0;

  while (idx < ops.length) {
    while (idx < ops.length && ops[idx]!.type === "equal") {
      let nextChange = idx;
      while (nextChange < ops.length && ops[nextChange]!.type === "equal") {
        nextChange += 1;
      }
      if (nextChange === ops.length) {
        idx = ops.length;
        break;
      }
      const gap = nextChange - idx;
      if (gap > contextLines) {
        const skip = gap - contextLines;
        idx += skip;
        oldLineNum += skip;
        newLineNum += skip;
      }
      break;
    }
    if (idx >= ops.length) break;

    const hunkOldStart = oldLineNum;
    const hunkNewStart = newLineNum;
    let hunkOldCount = 0;
    let hunkNewCount = 0;
    const hunkLines: string[] = [];

    while (idx < ops.length) {
      const op = ops[idx]!;
      if (op.type === "equal") {
        let look = idx;
        while (look < ops.length && ops[look]!.type === "equal") look += 1;
        const eqRun = look - idx;
        if (look === ops.length || eqRun > contextLines * 2) {
          const keep = Math.min(eqRun, contextLines);
          for (let k = 0; k < keep; k += 1) {
            hunkLines.push(` ${ops[idx + k]!.line}`);
            hunkOldCount += 1;
            hunkNewCount += 1;
          }
          idx += keep;
          oldLineNum += keep;
          newLineNum += keep;
          break;
        }
        hunkLines.push(` ${op.line}`);
        hunkOldCount += 1;
        hunkNewCount += 1;
        oldLineNum += 1;
        newLineNum += 1;
        idx += 1;
      } else if (op.type === "del") {
        hunkLines.push(`-${op.line}`);
        hunkOldCount += 1;
        oldLineNum += 1;
        idx += 1;
      } else {
        hunkLines.push(`+${op.line}`);
        hunkNewCount += 1;
        newLineNum += 1;
        idx += 1;
      }
    }
    hunks.push(
      `@@ -${hunkOldStart},${hunkOldCount} +${hunkNewStart},${hunkNewCount} @@\n${hunkLines.join("\n")}`,
    );
  }

  return `--- a/${displayPath}\n+++ b/${displayPath}\n${hunks.join("\n")}`;
}

export const EDIT_TOOL_SCHEMA: ToolSchema = {
  name: "edit",
  description: "Edit UTF-8 file text (oldText/newText or batch edits[]) and return diff.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "Target file path." },
      oldText: { type: "string", description: "Exact substring to match." },
      newText: { type: "string", description: "Replacement text." },
      replaceAll: { type: "boolean", description: "Replace all matches." },
      edits: {
        type: "array",
        description: "Non-overlapping edits.",
        items: {
          type: "object",
          properties: {
            oldText: { type: "string" },
            newText: { type: "string" },
            replaceAll: { type: "boolean" },
          },
          required: ["oldText", "newText"],
        },
      },
    },
    required: ["path"],
    additionalProperties: false,
  },
};

function parseEditSpecs(args: EditArgs): { readonly specs?: readonly SingleEditSpec[]; readonly error?: string } {
  let rawEdits: unknown = args.edits;
  if (typeof rawEdits === "string") {
    try {
      rawEdits = JSON.parse(rawEdits);
    } catch {
      return { error: "Invalid argument: 'edits' must be an array of { oldText, newText } objects." };
    }
  }
  // Coerce single-object `edits: { oldText, newText }` quirk into a 1-element array
  if (
    rawEdits &&
    typeof rawEdits === "object" &&
    !Array.isArray(rawEdits) &&
    "oldText" in rawEdits
  ) {
    rawEdits = [rawEdits];
  }

  if (Array.isArray(rawEdits) && rawEdits.length > 0) {
    const specs: SingleEditSpec[] = [];
    for (let i = 0; i < rawEdits.length; i += 1) {
      const item = rawEdits[i] as Record<string, unknown> | null;
      if (!item || typeof item !== "object") {
        return { error: `Invalid edit at edits[${i}]: expected an object.` };
      }
      const oldText = item["oldText"];
      const newText = item["newText"];
      if (typeof oldText !== "string" || oldText.length === 0) {
        return { error: `Invalid edit at edits[${i}]: 'oldText' must be a non-empty string.` };
      }
      if (typeof newText !== "string") {
        return { error: `Invalid edit at edits[${i}]: 'newText' must be a string.` };
      }
      if (oldText === newText) {
        return { error: `Edit skipped at edits[${i}]: 'oldText' and 'newText' are identical.` };
      }
      specs.push({
        oldText,
        newText,
        ...(item["replaceAll"] === true || args.replaceAll === true ? { replaceAll: true } : {}),
      });
    }
    return { specs };
  }

  if (typeof args.oldText !== "string" || args.oldText.length === 0) {
    return { error: "Invalid argument: 'oldText' (or non-empty 'edits') must be provided." };
  }
  if (typeof args.newText !== "string") {
    return { error: "Invalid argument: 'newText' must be a string." };
  }
  if (args.oldText === args.newText) {
    return { error: "Edit skipped: 'oldText' and 'newText' are identical; no changes made." };
  }

  return {
    specs: [
      {
        oldText: args.oldText,
        newText: args.newText,
        ...(args.replaceAll === true ? { replaceAll: true } : {}),
      },
    ],
  };
}

export const editTool: CoreTool<EditArgs> = {
  schema: EDIT_TOOL_SCHEMA,
  concurrency: "sequential",
  isReadOnly: false,

  async execute(args: EditArgs, ctx: ToolExecutionContext): Promise<ToolResult> {
    if (ctx.signal?.aborted) {
      return { content: "Edit aborted.", isError: true };
    }
    if (typeof args.path !== "string" || args.path.trim().length === 0) {
      return { content: "Invalid argument: 'path' must be a non-empty string.", isError: true };
    }

    const parsed = parseEditSpecs(args);
    if (parsed.error || !parsed.specs) {
      return { content: parsed.error ?? "Invalid edit arguments.", isError: true };
    }
    const specs = parsed.specs;

    const candidates = buildCandidatePaths(ctx.cwd, args.path);
    return await withMultiFileMutationQueue(candidates, async () => {
      const { resolvedPath, displayPath } = await resolveExistingPath(ctx.cwd, args.path);

      let rawBuffer: Buffer;
      try {
        const stat = await fs.stat(resolvedPath);
        if (stat.isDirectory()) {
          return { content: `Cannot edit directory: ${displayPath}`, isError: true };
        }
        rawBuffer = await fs.readFile(resolvedPath);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ENOENT") {
          return { content: `File not found: ${displayPath}`, isError: true };
        }
        const msg = err instanceof Error ? err.message : String(err);
        return { content: `Cannot read "${displayPath}": ${msg}`, isError: true };
      }

      if (isBinaryBuffer(rawBuffer)) {
        return {
          content: `Cannot edit binary file: ${displayPath} (${rawBuffer.length} bytes).`,
          isError: true,
        };
      }

      const hasBom =
        rawBuffer.length >= 3 &&
        rawBuffer[0] === 0xef &&
        rawBuffer[1] === 0xbb &&
        rawBuffer[2] === 0xbf;
      const bodyText = (hasBom ? rawBuffer.subarray(3) : rawBuffer).toString("utf8");
      const originalEol = detectEol(bodyText);
      const lfContent = bodyText.replace(/\r\n/g, "\n");
      const totalLines = lfContent.length === 0 ? 0 : lfContent.split("\n").length;

      const allSpans: SpanLocation[] = [];

      for (let sIdx = 0; sIdx < specs.length; sIdx += 1) {
        const spec = specs[sIdx]!;
        const lfOld = spec.oldText.replace(/\r\n/g, "\n");
        const lfNew = spec.newText.replace(/\r\n/g, "\n");
        const label = specs.length > 1 ? `edits[${sIdx}] 'oldText'` : "'oldText'";

        let spans = findExactSpans(lfContent, lfOld, lfNew);
        if (spans.length === 0) {
          spans = findFuzzyLineSpans(lfContent, lfOld, lfNew);
        }
        if (spans.length === 0) {
          const stripped = stripAccidentalLinePrefixes(lfOld, lfNew);
          if (stripped) {
            spans = findExactSpans(lfContent, stripped.oldStripped, stripped.newStripped);
            if (spans.length === 0) {
              spans = findFuzzyLineSpans(lfContent, stripped.oldStripped, stripped.newStripped);
            }
          }
        }
        if (spans.length === 0 && spec.replaceAll !== true) {
          spans = findIndentShiftedUniqueSpan(lfContent, lfOld, lfNew);
        }

        if (spans.length === 0) {
          const nearLines = findNearMatchLines(lfContent, lfOld);
          const hint =
            nearLines.length > 0
              ? ` Possible whitespace/context mismatch near line(s): ${nearLines.join(", ")}.`
              : "";
          return {
            content: `Edit failed: ${label} not found in ${displayPath} (${totalLines} lines).${hint}`,
            isError: true,
            metadata: { path: resolvedPath, matchCount: 0, nearLines },
          };
        }

        if (spans.length > 1 && spec.replaceAll !== true) {
          const linesList = spans.map((m) => m.line).join(", ");
          return {
            content: `Edit failed: ${label} is ambiguous — matched ${spans.length} times in ${displayPath} at line(s) ${linesList}. Include more surrounding context or set replaceAll: true.`,
            isError: true,
            metadata: {
              path: resolvedPath,
              matchCount: spans.length,
              matchLines: spans.map((m) => m.line),
            },
          };
        }

        allSpans.push(...(spec.replaceAll === true ? spans : [spans[0]!]));
      }

      // Reject overlapping spans across batch edits so no edit silently clobbers another.
      const sortedSpans = [...allSpans].sort((a, b) => a.start - b.start);
      for (let i = 1; i < sortedSpans.length; i += 1) {
        const prev = sortedSpans[i - 1]!;
        const cur = sortedSpans[i]!;
        if (cur.start < prev.end) {
          return {
            content: `Edit failed: overlapping edits detected in ${displayPath} around line(s) ${prev.line} and ${cur.line}. Combine neighboring changes into a single edit.`,
            isError: true,
            metadata: { path: resolvedPath },
          };
        }
      }

      // Map LF offsets back to original `bodyText` offsets so untouched lines preserve
      // byte-exact mixed CRLF/LF endings without dirtying unrelated lines in git diffs!
      const lfToOrig = new Int32Array(lfContent.length + 1);
      let origIdx = 0;
      let lfIdx = 0;
      while (origIdx < bodyText.length && lfIdx < lfContent.length) {
        lfToOrig[lfIdx] = origIdx;
        if (bodyText.charCodeAt(origIdx) === 13 && bodyText.charCodeAt(origIdx + 1) === 10) {
          origIdx += 2;
        } else {
          origIdx += 1;
        }
        lfIdx += 1;
      }
      lfToOrig[lfContent.length] = bodyText.length;

      const detectLocalEolAt = (origPos: number): "\r\n" | "\n" => {
        const nextNl = bodyText.indexOf("\n", origPos);
        if (nextNl > 0 && bodyText.charCodeAt(nextNl - 1) === 13) return "\r\n";
        if (nextNl !== -1) return "\n";
        const prevNl = bodyText.lastIndexOf("\n", Math.max(0, origPos - 1));
        if (prevNl > 0 && bodyText.charCodeAt(prevNl - 1) === 13) return "\r\n";
        if (prevNl !== -1) return "\n";
        return originalEol;
      };

      let finalBody = "";
      let origCursor = 0;
      for (const sp of sortedSpans) {
        const origStart = lfToOrig[sp.start]!;
        const origEnd = lfToOrig[sp.end]!;
        finalBody += bodyText.slice(origCursor, origStart);
        const spanEol = detectLocalEolAt(origStart);
        finalBody +=
          spanEol === "\r\n" ? sp.replacementLf.replace(/\n/g, "\r\n") : sp.replacementLf;
        origCursor = origEnd;
      }
      finalBody += bodyText.slice(origCursor);

      const afterLf = applySpans(lfContent, sortedSpans);
      const finalTextWithBom = hasBom ? `\uFEFF${finalBody}` : finalBody;

      try {
        await atomicWriteUtf8(resolvedPath, finalTextWithBom);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { content: `Failed to write edited file "${displayPath}": ${msg}`, isError: true };
      }

      const diffText = buildCompactUnifiedDiff(displayPath, lfContent, afterLf);
      const header = `Edited ${displayPath} (${sortedSpans.length} replacement${sortedSpans.length === 1 ? "" : "s"}, preserved ${originalEol === "\r\n" ? "CRLF" : "LF"}${hasBom ? "+BOM" : ""}):\n`;
      const budgeted = truncateToolOutput(`${header}${diffText}`, {
        ...ctx.outputBudget,
        spillPrefix: "edit",
      });

      return {
        content: budgeted.text,
        isError: false,
        truncated: budgeted.truncated,
        ...(budgeted.spillPath !== undefined ? { spillPath: budgeted.spillPath } : {}),
        metadata: {
          path: resolvedPath,
          replacements: sortedSpans.length,
          firstChangedLine: sortedSpans[0]?.line ?? 1,
          matchLines: sortedSpans.map((m) => m.line),
          preservedEol: originalEol,
          preservedBom: hasBom,
          diff: diffText,
        },
      };
    });
  },
};
