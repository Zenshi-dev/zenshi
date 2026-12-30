import fs from "node:fs/promises";
import path from "node:path";

/**
 * Generate ordered candidate file paths for resilient lookup on `read`/`edit`:
 * 1. Exact path as provided (preserving real `@scoped` paths such as `@types/foo.ts`).
 * 2. Leading `@` trimmed (when a model echoes `@path/to/file` mention syntax).
 * 3. Unicode NFC/NFD normalization and Unicode space variants (narrow no-break
 *    space U+202F, NBSP U+00A0, full-width space U+3000 -> ASCII space).
 */
export function buildCandidatePaths(cwd: string, rawPath: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];

  const push = (candidate: string): void => {
    if (candidate.trim().length === 0) return;
    const resolved = path.resolve(cwd, candidate);
    const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(resolved);
    }
  };

  push(rawPath);

  if (/^file:\/\//i.test(rawPath)) {
    try {
      const u = new URL(rawPath);
      let decoded = decodeURIComponent(u.pathname);
      if (process.platform === "win32" && /^\/[A-Za-z]:/.test(decoded)) {
        decoded = decoded.slice(1);
      }
      push(decoded);
    } catch {
      // Ignore malformed file:// URI
    }
  }

  const trimmedAt = rawPath.startsWith("@") && rawPath.length > 1 ? rawPath.slice(1) : undefined;
  if (trimmedAt) {
    push(trimmedAt);
  }

  const baseVariants = trimmedAt ? [rawPath, trimmedAt] : [rawPath];
  for (const variant of baseVariants) {
    const nfc = variant.normalize("NFC");
    const nfd = variant.normalize("NFD");
    push(nfc);
    push(nfd);

    const asciiSpaces = nfc.replace(/[\u00a0\u202f\u2007\u3000]/g, " ");
    push(asciiSpaces);
    push(asciiSpaces.normalize("NFD"));

    // Reverse macOS screenshot narrow no-break space before AM/PM
    const macAmPm = nfc.replace(/ (AM|PM)\b/g, "\u202f$1");
    if (macAmPm !== nfc) push(macAmPm);
    const curlyApostrophe = nfc.replace(/'/g, "\u2019");
    if (curlyApostrophe !== nfc) push(curlyApostrophe);
  }

  return out;
}

/**
 * Resolve an existing file path using exact match first, falling back to
 * normalized candidate spellings only when the exact path does not exist.
 */
export async function resolveExistingPath(
  cwd: string,
  rawPath: string,
): Promise<{ readonly resolvedPath: string; readonly displayPath: string }> {
  const candidates = buildCandidatePaths(cwd, rawPath);
  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return {
        resolvedPath: candidate,
        displayPath: path.relative(cwd, candidate) || path.basename(candidate),
      };
    } catch {
      // Try next candidate
    }
  }

  const fallback = candidates[0] ?? path.resolve(cwd, rawPath);
  return {
    resolvedPath: fallback,
    displayPath: path.relative(cwd, fallback) || path.basename(fallback),
  };
}
