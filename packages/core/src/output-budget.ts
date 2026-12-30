import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Default maximum number of lines retained inline before deterministic
 * head+tail truncation activates.
 */
export const DEFAULT_MAX_OUTPUT_LINES = 200;

/**
 * Default maximum UTF-8 byte budget retained inline (16 KiB).
 */
export const DEFAULT_MAX_OUTPUT_BYTES = 16 * 1024;

/**
 * Default fraction of budget allocated to the head slice (remaining goes to tail).
 */
export const DEFAULT_HEAD_RATIO = 0.4;

/**
 * Configuration options controlling deterministic tool output truncation.
 */
export interface OutputBudgetOptions {
  /** Maximum lines to retain inline (default: 200). */
  readonly maxLines?: number;
  /** Maximum UTF-8 bytes to retain inline (default: 16384). */
  readonly maxBytes?: number;
  /** Ratio of budget reserved for head lines/bytes in (0, 1) (default: 0.4). */
  readonly headRatio?: number;
  /** Whether to spill full output to disk when truncated (default: true). */
  readonly spillToDisk?: boolean;
  /** Directory where spilled output files are written. */
  readonly spillDir?: string;
  /** Filename prefix for spilled outputs (e.g. "read", "bash"). */
  readonly spillPrefix?: string;
}

/**
 * Result produced by {@link truncateToolOutput}.
 */
export interface TruncatedOutput {
  /** Final inline text safe to include in model context. */
  readonly text: string;
  /** Whether truncation was applied. */
  readonly truncated: boolean;
  /** Original UTF-8 byte count before truncation. */
  readonly originalBytes: number;
  /** Original line count before truncation. */
  readonly originalLines: number;
  /** Retained inline UTF-8 byte count. */
  readonly keptBytes: number;
  /** Retained inline line count. */
  readonly keptLines: number;
  /** Number of omitted lines (0 if only single-line byte truncation occurred). */
  readonly omittedLines: number;
  /** Number of omitted original UTF-8 bytes. */
  readonly omittedBytes: number;
  /** Path to the full spilled output file on disk when truncated and spilled. */
  readonly spillPath?: string;
}

/**
 * Count logical lines in a string (empty string has 0 lines).
 */
export function countLines(text: string): number {
  if (text.length === 0) return 0;
  let count = 1;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) count += 1;
  }
  return count;
}

/**
 * Slice a prefix of a string whose UTF-8 byte length is <= maxBytes without
 * splitting UTF-16 surrogate pairs or multi-byte code points.
 */
function sliceUtf8Head(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || text.length === 0) return "";
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;

  let bytes = 0;
  let i = 0;
  while (i < text.length) {
    const cp = text.codePointAt(i);
    if (cp === undefined) break;
    const charLen = cp > 0xffff ? 2 : 1;
    const utf8Len = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
    if (bytes + utf8Len > maxBytes) break;
    bytes += utf8Len;
    i += charLen;
  }
  return text.slice(0, i);
}

/**
 * Slice a suffix of a string whose UTF-8 byte length is <= maxBytes without
 * splitting UTF-16 surrogate pairs or multi-byte code points.
 */
function sliceUtf8Tail(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || text.length === 0) return "";
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;

  let bytes = 0;
  let end = text.length;
  while (end > 0) {
    let start = end - 1;
    const code = text.charCodeAt(start);
    // If low surrogate preceded by high surrogate, move back one extra unit
    if (code >= 0xdc00 && code <= 0xdfff && start > 0) {
      const prev = text.charCodeAt(start - 1);
      if (prev >= 0xd800 && prev <= 0xdbff) {
        start -= 1;
      }
    }
    const cp = text.codePointAt(start);
    if (cp === undefined) break;
    const utf8Len = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
    if (bytes + utf8Len > maxBytes) break;
    bytes += utf8Len;
    end = start;
  }
  return text.slice(end);
}

function spillFullOutput(content: string, options: OutputBudgetOptions): string | undefined {
  if (options.spillToDisk === false) return undefined;
  const spillDir = options.spillDir ?? path.join(os.tmpdir(), "zenshi-tool-output");
  const prefix = (options.spillPrefix ?? "tool").replace(/[^a-zA-Z0-9_-]/g, "_");
  const digest = crypto.createHash("sha256").update(content, "utf8").digest("hex").slice(0, 12);
  const fileName = `${prefix}-${digest}.log`;
  const spillPath = path.join(spillDir, fileName);

  try {
    fs.mkdirSync(spillDir, { recursive: true });
    if (!fs.existsSync(spillPath)) {
      fs.writeFileSync(spillPath, content, "utf8");
    }
    return spillPath;
  } catch {
    return undefined;
  }
}

function buildMarker(
  omittedLines: number,
  omittedBytes: number,
  originalLines: number,
  originalBytes: number,
  spillPath: string | undefined,
): string {
  const spillNote = spillPath ? `; full output saved to ${spillPath}` : "";
  return `\n... [truncated: omitted ${omittedLines} lines / ${omittedBytes} bytes of ${originalLines} lines / ${originalBytes} bytes${spillNote}] ...\n`;
}

/**
 * Deterministically truncate large tool output using a head+tail strategy
 * respecting both line and UTF-8 byte limits, spilling the complete raw text
 * to a deterministic temp file path so models can inspect slices on demand.
 */
export function truncateToolOutput(
  content: string,
  options: OutputBudgetOptions = {},
): TruncatedOutput {
  const maxLines = Math.max(2, Math.floor(options.maxLines ?? DEFAULT_MAX_OUTPUT_LINES));
  const maxBytes = Math.max(128, Math.floor(options.maxBytes ?? DEFAULT_MAX_OUTPUT_BYTES));
  const rawHeadRatio = options.headRatio ?? DEFAULT_HEAD_RATIO;
  const headRatio = rawHeadRatio > 0 && rawHeadRatio < 1 ? rawHeadRatio : DEFAULT_HEAD_RATIO;

  const originalBytes = Buffer.byteLength(content, "utf8");
  const originalLines = countLines(content);

  if (originalBytes <= maxBytes && originalLines <= maxLines) {
    return {
      text: content,
      truncated: false,
      originalBytes,
      originalLines,
      keptBytes: originalBytes,
      keptLines: originalLines,
      omittedLines: 0,
      omittedBytes: 0,
    };
  }

  const spillPath = spillFullOutput(content, options);
  const lines = content.split("\n");

  // Reserve space for the omission marker so total inline bytes stay predictable.
  const estimatedMarker = buildMarker(
    originalLines,
    originalBytes,
    originalLines,
    originalBytes,
    spillPath,
  );
  const markerBytes = Buffer.byteLength(estimatedMarker, "utf8");
  const payloadByteBudget = Math.max(64, maxBytes - markerBytes);

  const headByteBudget = Math.max(32, Math.floor(payloadByteBudget * headRatio));
  const tailByteBudget = Math.max(32, payloadByteBudget - headByteBudget);

  // If the entire content fits in very few huge lines (e.g., minified bundles),
  // perform UTF-8 safe head+tail byte slicing directly.
  if (lines.length <= 2) {
    const headText = sliceUtf8Head(content, headByteBudget);
    const tailText = sliceUtf8Tail(content, tailByteBudget);
    const keptOriginalBytes =
      Buffer.byteLength(headText, "utf8") + Buffer.byteLength(tailText, "utf8");
    const omittedBytes = Math.max(0, originalBytes - keptOriginalBytes);
    const marker = buildMarker(0, omittedBytes, originalLines, originalBytes, spillPath);
    const combined = `${headText}${marker}${tailText}`;
    return {
      text: combined,
      truncated: true,
      originalBytes,
      originalLines,
      keptBytes: Buffer.byteLength(combined, "utf8"),
      keptLines: countLines(combined),
      omittedLines: 0,
      omittedBytes,
      ...(spillPath !== undefined ? { spillPath } : {}),
    };
  }

  const maxHeadLines = Math.max(1, Math.floor(maxLines * headRatio));
  const maxTailLines = Math.max(1, maxLines - maxHeadLines);

  const headLines: string[] = [];
  let headBytesUsed = 0;
  for (let i = 0; i < lines.length && headLines.length < maxHeadLines; i += 1) {
    const line = lines[i] ?? "";
    const lineBytes = Buffer.byteLength(line, "utf8") + (headLines.length > 0 ? 1 : 0);
    if (headBytesUsed + lineBytes > headByteBudget) {
      if (headLines.length === 0) {
        headLines.push(sliceUtf8Head(line, headByteBudget));
        headBytesUsed = Buffer.byteLength(headLines[0] ?? "", "utf8");
      }
      break;
    }
    headLines.push(line);
    headBytesUsed += lineBytes;
  }

  const tailLines: string[] = [];
  let tailBytesUsed = 0;
  const minTailIdx = headLines.length;
  for (
    let i = lines.length - 1;
    i >= minTailIdx && tailLines.length < maxTailLines;
    i -= 1
  ) {
    const line = lines[i] ?? "";
    const lineBytes = Buffer.byteLength(line, "utf8") + (tailLines.length > 0 ? 1 : 0);
    if (tailBytesUsed + lineBytes > tailByteBudget) {
      if (tailLines.length === 0) {
        tailLines.push(sliceUtf8Tail(line, tailByteBudget));
        tailBytesUsed = Buffer.byteLength(tailLines[0] ?? "", "utf8");
      }
      break;
    }
    tailLines.push(line);
    tailBytesUsed += lineBytes;
  }
  tailLines.reverse();

  const headText = headLines.join("\n");
  const tailText = tailLines.join("\n");
  const omittedLines = Math.max(0, lines.length - headLines.length - tailLines.length);
  const keptOriginalBytes =
    Buffer.byteLength(headText, "utf8") + Buffer.byteLength(tailText, "utf8");
  const omittedBytes = Math.max(0, originalBytes - keptOriginalBytes);

  const marker = buildMarker(omittedLines, omittedBytes, originalLines, originalBytes, spillPath);
  const combined = `${headText}${marker}${tailText}`;

  return {
    text: combined,
    truncated: true,
    originalBytes,
    originalLines,
    keptBytes: Buffer.byteLength(combined, "utf8"),
    keptLines: countLines(combined),
    omittedLines,
    omittedBytes,
    ...(spillPath !== undefined ? { spillPath } : {}),
  };
}
