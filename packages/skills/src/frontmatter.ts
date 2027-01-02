import fs from "node:fs";
import type {
  ParsedSkillDocument,
  SkillFrontmatter,
  SkillInvokeMode,
  SkillMetadata,
} from "./types.js";

const VALID_SKILL_NAME_RE = /^[a-z0-9][a-z0-9_-]*$/;
const VALID_INVOKE_MODES = new Set<SkillInvokeMode>(["auto", "user-only", "internal"]);
const KNOWN_TOP_LEVEL_KEYS = new Set([
  "name",
  "description",
  "invoke",
  "slash",
  "command",
  "slashCommand",
  "version",
  "license",
  "allowedTools",
  "allowed-tools",
  "disable-model-invocation",
  "user-invocable",
  "context",
  "agent",
  "hooks",
  "argument-hint",
  "argumentHint",
  "model",
  "effort",
  "metadata",
  "maxContextTokens",
]);

export interface ParseFrontmatterOptions {
  readonly sourcePath?: string;
  readonly allowUnknownKeys?: boolean;
}

/**
 * Typed error raised when a `SKILL.md` frontmatter block is missing, malformed,
 * or violates the strict Zenshi skill schema.
 */
export class FrontmatterParseError extends Error {
  public readonly sourcePath?: string;
  public readonly line?: number;

  public constructor(message: string, options?: { sourcePath?: string; line?: number }) {
    const locationParts: string[] = [];
    if (options?.sourcePath) locationParts.push(options.sourcePath);
    if (options?.line !== undefined) locationParts.push(`line ${options.line}`);
    const prefix = locationParts.length > 0 ? `[${locationParts.join(":")}] ` : "";
    super(`${prefix}${message}`);
    this.name = "FrontmatterParseError";
    this.sourcePath = options?.sourcePath;
    this.line = options?.line;
  }
}

type YamlScalar = string | boolean | number | null;
type YamlValue = YamlScalar | YamlScalar[] | Record<string, YamlScalar>;

interface RawFrontmatterSlice {
  readonly rawFrontmatter: string;
  readonly body: string;
  readonly bodyStartLine: number;
}

function stripBom(input: string): string {
  return input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
}

function extractFrontmatterSlice(content: string, sourcePath?: string): RawFrontmatterSlice {
  const normalized = stripBom(content);
  const lines = normalized.split(/\r?\n/);
  const firstLine = lines[0];

  if (firstLine === undefined || firstLine.trim() !== "---") {
    throw new FrontmatterParseError(
      "SKILL.md must begin with a YAML frontmatter opening delimiter '---' on line 1.",
      { sourcePath, line: 1 },
    );
  }

  let closingIdx = -1;
  for (let i = 1; i < lines.length; i += 1) {
    const trimmed = lines[i]?.trim();
    if (trimmed === "---" || trimmed === "...") {
      closingIdx = i;
      break;
    }
  }

  if (closingIdx === -1) {
    throw new FrontmatterParseError(
      "Unterminated YAML frontmatter block: missing closing '---' delimiter.",
      { sourcePath, line: 1 },
    );
  }

  const rawFrontmatter = lines.slice(1, closingIdx).join("\n");
  const body = lines.slice(closingIdx + 1).join("\n").replace(/^\n+/, "");
  return {
    rawFrontmatter,
    body,
    bodyStartLine: closingIdx + 2,
  };
}

function stripInlineComment(raw: string): string {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inDouble && ch === "\\") {
      escaped = true;
      continue;
    }
    if (!inDouble && ch === "'") {
      inSingle = !inSingle;
      continue;
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble && ch === "#") {
      if (i === 0 || /\s/.test(raw[i - 1] ?? "")) {
        return raw.slice(0, i).trimEnd();
      }
    }
  }
  return raw.trimEnd();
}

function parseQuotedString(raw: string, quote: "'" | '"', line: number, sourcePath?: string): string {
  if (raw.length < 2 || raw[0] !== quote || raw[raw.length - 1] !== quote) {
    throw new FrontmatterParseError(`Unterminated ${quote} string literal.`, { sourcePath, line });
  }
  const inner = raw.slice(1, -1);
  if (quote === "'") {
    return inner.replace(/''/g, "'");
  }
  let out = "";
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    i += 1;
    const next = inner[i];
    if (next === undefined) {
      throw new FrontmatterParseError("Trailing escape sequence in double-quoted string.", {
        sourcePath,
        line,
      });
    }
    switch (next) {
      case "n":
        out += "\n";
        break;
      case "r":
        out += "\r";
        break;
      case "t":
        out += "\t";
        break;
      case '"':
        out += '"';
        break;
      case "\\":
        out += "\\";
        break;
      default:
        out += next;
        break;
    }
  }
  return out;
}

function parseScalar(rawInput: string, line: number, sourcePath?: string): YamlScalar {
  const cleaned = stripInlineComment(rawInput).trim();
  if (cleaned.length === 0) return "";
  if (cleaned[0] === '"') return parseQuotedString(cleaned, '"', line, sourcePath);
  if (cleaned[0] === "'") return parseQuotedString(cleaned, "'", line, sourcePath);
  if (cleaned === "true") return true;
  if (cleaned === "false") return false;
  if (cleaned === "null" || cleaned === "~") return null;
  if (/^-?\d+(?:\.\d+)?$/.test(cleaned)) {
    return Number(cleaned);
  }
  return cleaned;
}

function splitFlowItems(inner: string, line: number, sourcePath?: string): string[] {
  const items: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]!;
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (inDouble && ch === "\\") {
      current += ch;
      escaped = true;
      continue;
    }
    if (!inDouble && ch === "'") {
      inSingle = !inSingle;
      current += ch;
      continue;
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble;
      current += ch;
      continue;
    }
    if (!inSingle && !inDouble && ch === ",") {
      items.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }

  if (inSingle || inDouble) {
    throw new FrontmatterParseError("Unterminated string inside flow collection.", {
      sourcePath,
      line,
    });
  }

  const tail = current.trim();
  if (tail.length > 0) {
    items.push(tail);
  }
  return items;
}

function parseFlowArray(raw: string, line: number, sourcePath?: string): YamlScalar[] {
  const trimmed = stripInlineComment(raw).trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) {
    throw new FrontmatterParseError("Malformed flow array syntax.", { sourcePath, line });
  }
  const inner = trimmed.slice(1, -1).trim();
  if (inner.length === 0) return [];
  const items = splitFlowItems(inner, line, sourcePath);
  return items.map((item) => parseScalar(item, line, sourcePath));
}

function parseFlowObject(
  raw: string,
  line: number,
  sourcePath?: string,
): Record<string, YamlScalar> {
  const trimmed = stripInlineComment(raw).trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
    throw new FrontmatterParseError("Malformed flow mapping syntax.", { sourcePath, line });
  }
  const inner = trimmed.slice(1, -1).trim();
  const obj: Record<string, YamlScalar> = {};
  if (inner.length === 0) return obj;

  const entries = splitFlowItems(inner, line, sourcePath);
  for (const entry of entries) {
    const colonIdx = findMappingColon(entry);
    if (colonIdx === -1) {
      throw new FrontmatterParseError(`Expected 'key: value' inside flow mapping, got '${entry}'.`, {
        sourcePath,
        line,
      });
    }
    const key = entry.slice(0, colonIdx).trim();
    const valRaw = entry.slice(colonIdx + 1).trim();
    if (!key) {
      throw new FrontmatterParseError("Empty key inside flow mapping.", { sourcePath, line });
    }
    obj[key] = parseScalar(valRaw, line, sourcePath);
  }
  return obj;
}

function findMappingColon(line: string): number {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inDouble && ch === "\\") {
      escaped = true;
      continue;
    }
    if (!inDouble && ch === "'") {
      inSingle = !inSingle;
      continue;
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble && ch === ":") {
      const next = line[i + 1];
      if (next === undefined || next === " " || next === "\t") {
        return i;
      }
    }
  }
  return -1;
}

function countLeadingSpaces(line: string): number {
  let count = 0;
  while (count < line.length && line[count] === " ") {
    count += 1;
  }
  return count;
}

function parseYamlSubset(rawFrontmatter: string, sourcePath?: string): Record<string, YamlValue> {
  const lines = rawFrontmatter.split("\n");
  const result: Record<string, YamlValue> = {};

  let idx = 0;
  while (idx < lines.length) {
    const lineNo = idx + 2; // Line 1 is opening '---'
    const rawLine = lines[idx] ?? "";
    const trimmed = rawLine.trim();

    if (trimmed.length === 0 || trimmed.startsWith("#")) {
      idx += 1;
      continue;
    }

    if (rawLine.startsWith("\t")) {
      throw new FrontmatterParseError("Tab indentation is not allowed in YAML frontmatter.", {
        sourcePath,
        line: lineNo,
      });
    }

    const indent = countLeadingSpaces(rawLine);
    if (indent !== 0) {
      throw new FrontmatterParseError(`Unexpected indentation (${indent} spaces) at top level.`, {
        sourcePath,
        line: lineNo,
      });
    }

    const colonIdx = findMappingColon(rawLine);
    if (colonIdx === -1) {
      throw new FrontmatterParseError(`Invalid YAML mapping entry: '${trimmed}'.`, {
        sourcePath,
        line: lineNo,
      });
    }

    const key = rawLine.slice(0, colonIdx).trim();
    if (!key) {
      throw new FrontmatterParseError("Empty frontmatter key.", { sourcePath, line: lineNo });
    }
    if (Object.prototype.hasOwnProperty.call(result, key)) {
      throw new FrontmatterParseError(`Duplicate frontmatter key '${key}'.`, {
        sourcePath,
        line: lineNo,
      });
    }

    const rest = stripInlineComment(rawLine.slice(colonIdx + 1)).trim();

    if (rest === "|" || rest === ">") {
      // Multi-line block scalar
      const folded = rest === ">";
      const blockLines: string[] = [];
      let blockIndent: number | undefined;
      idx += 1;
      while (idx < lines.length) {
        const nextLine = lines[idx] ?? "";
        if (nextLine.trim().length === 0) {
          blockLines.push("");
          idx += 1;
          continue;
        }
        const nextIndent = countLeadingSpaces(nextLine);
        if (nextIndent === 0) break;
        if (blockIndent === undefined) blockIndent = nextIndent;
        blockLines.push(nextLine.slice(Math.min(blockIndent, nextIndent)));
        idx += 1;
      }
      while (blockLines.length > 0 && blockLines[blockLines.length - 1] === "") {
        blockLines.pop();
      }
      result[key] = folded ? blockLines.join(" ").trim() : blockLines.join("\n").trim();
      continue;
    }

    if (rest.length === 0) {
      // Nested block sequence or block mapping
      idx += 1;
      let firstContentIdx = idx;
      while (firstContentIdx < lines.length) {
        const candidate = lines[firstContentIdx] ?? "";
        const cTrim = candidate.trim();
        if (cTrim.length === 0 || cTrim.startsWith("#")) {
          firstContentIdx += 1;
          continue;
        }
        break;
      }

      if (firstContentIdx >= lines.length) {
        result[key] = "";
        break;
      }

      const firstLine = lines[firstContentIdx] ?? "";
      const childIndent = countLeadingSpaces(firstLine);
      if (childIndent === 0) {
        result[key] = "";
        idx = firstContentIdx;
        continue;
      }

      if (key === "hooks") {
        // Tolerate arbitrary nested YAML structure inside skill-level `hooks:` compatibility blocks
        idx = firstContentIdx;
        while (idx < lines.length) {
          const curLine = lines[idx] ?? "";
          const curTrim = curLine.trim();
          if (curTrim.length === 0 || curTrim.startsWith("#")) {
            idx += 1;
            continue;
          }
          if (countLeadingSpaces(curLine) === 0) break;
          idx += 1;
        }
        result[key] = {};
        continue;
      }

      const firstTrim = firstLine.trim();
      if (firstTrim.startsWith("- ") || firstTrim === "-") {
        const arr: YamlScalar[] = [];
        idx = firstContentIdx;
        while (idx < lines.length) {
          const curLineNo = idx + 2;
          const curLine = lines[idx] ?? "";
          const curTrim = curLine.trim();
          if (curTrim.length === 0 || curTrim.startsWith("#")) {
            idx += 1;
            continue;
          }
          const curIndent = countLeadingSpaces(curLine);
          if (curIndent === 0) break;
          if (curIndent !== childIndent || (!curTrim.startsWith("- ") && curTrim !== "-")) {
            throw new FrontmatterParseError(
              `Malformed list item under '${key}': expected '- <value>' at indent ${childIndent}.`,
              { sourcePath, line: curLineNo },
            );
          }
          const itemRaw = curTrim.slice(1).trim();
          arr.push(parseScalar(itemRaw, curLineNo, sourcePath));
          idx += 1;
        }
        result[key] = arr;
        continue;
      }

      // Nested mapping
      const nested: Record<string, YamlScalar> = {};
      idx = firstContentIdx;
      while (idx < lines.length) {
        const curLineNo = idx + 2;
        const curLine = lines[idx] ?? "";
        const curTrim = curLine.trim();
        if (curTrim.length === 0 || curTrim.startsWith("#")) {
          idx += 1;
          continue;
        }
        const curIndent = countLeadingSpaces(curLine);
        if (curIndent === 0) break;
        if (curIndent !== childIndent) {
          throw new FrontmatterParseError(
            `Inconsistent indentation under '${key}': expected ${childIndent} spaces, got ${curIndent}.`,
            { sourcePath, line: curLineNo },
          );
        }
        const nestedColon = findMappingColon(curTrim);
        if (nestedColon === -1) {
          throw new FrontmatterParseError(`Invalid nested mapping entry under '${key}'.`, {
            sourcePath,
            line: curLineNo,
          });
        }
        const nestedKey = curTrim.slice(0, nestedColon).trim();
        const nestedValRaw = curTrim.slice(nestedColon + 1).trim();
        if (!nestedKey) {
          throw new FrontmatterParseError(`Empty nested key under '${key}'.`, {
            sourcePath,
            line: curLineNo,
          });
        }
        nested[nestedKey] = parseScalar(nestedValRaw, curLineNo, sourcePath);
        idx += 1;
      }
      result[key] = nested;
      continue;
    }

    if (rest.startsWith("[")) {
      result[key] = parseFlowArray(rest, lineNo, sourcePath);
    } else if (rest.startsWith("{")) {
      result[key] = parseFlowObject(rest, lineNo, sourcePath);
    } else {
      result[key] = parseScalar(rest, lineNo, sourcePath);
    }
    idx += 1;
  }

  return result;
}

function validateFrontmatterRecord(
  raw: Record<string, YamlValue>,
  options?: ParseFrontmatterOptions,
): SkillFrontmatter {
  const sourcePath = options?.sourcePath;
  if (!options?.allowUnknownKeys) {
    for (const key of Object.keys(raw)) {
      if (!KNOWN_TOP_LEVEL_KEYS.has(key)) {
        throw new FrontmatterParseError(
          `Unknown frontmatter key '${key}'. Allowed keys: ${Array.from(KNOWN_TOP_LEVEL_KEYS).join(", ")}.`,
          { sourcePath },
        );
      }
    }
  }

  const rawName = raw["name"];
  if (typeof rawName !== "string" || rawName.trim().length === 0) {
    throw new FrontmatterParseError("Frontmatter 'name' must be a non-empty string.", {
      sourcePath,
    });
  }
  const name = rawName.trim();
  if (!VALID_SKILL_NAME_RE.test(name)) {
    throw new FrontmatterParseError(
      `Invalid skill name '${name}': must match /^[a-z0-9][a-z0-9_-]*$/.`,
      { sourcePath },
    );
  }

  const rawDescription = raw["description"];
  if (typeof rawDescription !== "string" || rawDescription.trim().length === 0) {
    throw new FrontmatterParseError("Frontmatter 'description' must be a non-empty string.", {
      sourcePath,
    });
  }
  const description = rawDescription.trim();

  let invoke: SkillInvokeMode = "auto";
  if (raw["invoke"] !== undefined) {
    if (typeof raw["invoke"] !== "string" || !VALID_INVOKE_MODES.has(raw["invoke"] as SkillInvokeMode)) {
      throw new FrontmatterParseError(
        `Invalid frontmatter 'invoke' value ${JSON.stringify(raw["invoke"])}: expected "auto" | "user-only" | "internal".`,
        { sourcePath },
      );
    }
    invoke = raw["invoke"] as SkillInvokeMode;
  } else if (raw["disable-model-invocation"] === true) {
    invoke = "user-only";
  }

  let slash: boolean;
  if (raw["slash"] !== undefined) {
    if (typeof raw["slash"] !== "boolean") {
      throw new FrontmatterParseError(
        `Invalid frontmatter 'slash' value ${JSON.stringify(raw["slash"])}: expected boolean.`,
        { sourcePath },
      );
    }
    slash = raw["slash"];
  } else if (typeof raw["user-invocable"] === "boolean") {
    slash = raw["user-invocable"];
  } else {
    slash = invoke !== "internal";
  }

  let allowedTools: readonly string[] | undefined;
  if (raw["allowedTools"] !== undefined) {
    const val = raw["allowedTools"];
    if (!Array.isArray(val)) {
      throw new FrontmatterParseError("Frontmatter 'allowedTools' must be an array of strings.", {
        sourcePath,
      });
    }
    const parsedTools: string[] = [];
    for (const item of val) {
      if (typeof item !== "string" || item.trim().length === 0) {
        throw new FrontmatterParseError(
          `Invalid tool name in 'allowedTools': ${JSON.stringify(item)}.`,
          { sourcePath },
        );
      }
      parsedTools.push(item.trim());
    }
    allowedTools = parsedTools;
  } else if (raw["allowed-tools"] !== undefined) {
    const val = raw["allowed-tools"];
    if (Array.isArray(val)) {
      allowedTools = val
        .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        .map((x) => x.trim());
    } else if (typeof val === "string" && val.trim().length > 0) {
      allowedTools = val
        .split(/[,\s]+/)
        .map((x) => x.trim())
        .filter(Boolean);
    }
  }

  let metadata: SkillMetadata | undefined;
  if (raw["metadata"] !== undefined) {
    const val = raw["metadata"];
    if (val === null || typeof val !== "object" || Array.isArray(val)) {
      throw new FrontmatterParseError("Frontmatter 'metadata' must be a key-value mapping.", {
        sourcePath,
      });
    }
    const cleanedMeta: Record<string, string | undefined> = {};
    for (const [mKey, mVal] of Object.entries(val)) {
      if (typeof mVal !== "string") {
        throw new FrontmatterParseError(
          `Frontmatter 'metadata.${mKey}' must be a string, got ${typeof mVal}.`,
          { sourcePath },
        );
      }
      cleanedMeta[mKey] = mVal;
    }
    metadata = cleanedMeta;
  }

  let maxContextTokens: number | undefined;
  if (raw["maxContextTokens"] !== undefined) {
    const val = raw["maxContextTokens"];
    if (typeof val !== "number" || !Number.isInteger(val) || val <= 0) {
      throw new FrontmatterParseError(
        "Frontmatter 'maxContextTokens' must be a positive integer.",
        { sourcePath },
      );
    }
    maxContextTokens = val;
  }

  let command: string | undefined;
  const rawCommand = raw["command"] ?? raw["slashCommand"];
  if (rawCommand !== undefined) {
    if (typeof rawCommand !== "string" || rawCommand.trim().length === 0) {
      throw new FrontmatterParseError("Frontmatter 'command' must be a non-empty string.", {
        sourcePath,
      });
    }
    command = rawCommand.trim();
  }

  const readOptStr = (v: unknown): string | undefined =>
    typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined;
  const context = readOptStr(raw["context"]);
  const agent = readOptStr(raw["agent"]);
  const argumentHint = readOptStr(raw["argumentHint"] ?? raw["argument-hint"]);
  const model = readOptStr(raw["model"]);
  const effort = readOptStr(raw["effort"]);

  let version: string | undefined;
  if (raw["version"] !== undefined) {
    if (typeof raw["version"] !== "string" || raw["version"].trim().length === 0) {
      throw new FrontmatterParseError("Frontmatter 'version' must be a non-empty string.", {
        sourcePath,
      });
    }
    version = raw["version"].trim();
  }

  let license: string | undefined;
  if (raw["license"] !== undefined) {
    if (typeof raw["license"] !== "string" || raw["license"].trim().length === 0) {
      throw new FrontmatterParseError("Frontmatter 'license' must be a non-empty string.", {
        sourcePath,
      });
    }
    license = raw["license"].trim();
  }

  return {
    name,
    description,
    invoke,
    slash,
    ...(command !== undefined ? { command } : {}),
    ...(version !== undefined ? { version } : {}),
    ...(license !== undefined ? { license } : {}),
    ...(allowedTools !== undefined ? { allowedTools } : {}),
    ...(context !== undefined ? { context } : {}),
    ...(agent !== undefined ? { agent } : {}),
    ...(argumentHint !== undefined ? { argumentHint } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(effort !== undefined ? { effort } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
    ...(maxContextTokens !== undefined ? { maxContextTokens } : {}),
  };
}

/**
 * Parse a complete `SKILL.md` document into validated frontmatter and body.
 */
export function parseSkillDocument(
  content: string,
  sourcePathOrOptions?: string | ParseFrontmatterOptions,
): ParsedSkillDocument {
  const options: ParseFrontmatterOptions | undefined =
    typeof sourcePathOrOptions === "string"
      ? { sourcePath: sourcePathOrOptions }
      : sourcePathOrOptions;
  const slice = extractFrontmatterSlice(content, options?.sourcePath);
  const rawRecord = parseYamlSubset(slice.rawFrontmatter, options?.sourcePath);
  const frontmatter = validateFrontmatterRecord(rawRecord, options);
  return {
    frontmatter,
    body: slice.body,
    rawFrontmatter: slice.rawFrontmatter,
    bodyStartLine: slice.bodyStartLine,
  };
}

/**
 * Parse ONLY the YAML frontmatter from `SKILL.md` content (Layer 0+1 index pass).
 */
export function parseSkillFrontmatter(
  content: string,
  sourcePathOrOptions?: string | ParseFrontmatterOptions,
): SkillFrontmatter {
  const options: ParseFrontmatterOptions | undefined =
    typeof sourcePathOrOptions === "string"
      ? { sourcePath: sourcePathOrOptions }
      : sourcePathOrOptions;
  const slice = extractFrontmatterSlice(content, options?.sourcePath);
  const rawRecord = parseYamlSubset(slice.rawFrontmatter, options?.sourcePath);
  return validateFrontmatterRecord(rawRecord, options);
}

/**
 * Read and parse ONLY the YAML frontmatter header from disk, stopping once the
 * closing `---` delimiter is found so large Layer 2 skill bodies are never read
 * during discovery.
 */
export function readSkillFrontmatterFromFile(
  filePath: string,
  maxHeaderBytes = 16_384,
  allowUnknownKeys = false,
): SkillFrontmatter {
  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.allocUnsafe(maxHeaderBytes);
    const bytesRead = fs.readSync(fd, buf, 0, maxHeaderBytes, 0);
    const chunk = buf.subarray(0, bytesRead).toString("utf8");
    return parseSkillFrontmatter(chunk, { sourcePath: filePath, allowUnknownKeys });
  } finally {
    fs.closeSync(fd);
  }
}
