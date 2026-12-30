/**
 * Zero-dependency safe YAML subset parser for `zenshi.patch.yml` and profile manifests.
 *
 * Security invariant:
 * - NEVER evaluates JavaScript or arbitrary YAML tags (`!!js`, `!!js/function`, etc.).
 * - Rejects `!!js*` and any non-core custom YAML tags immediately with `UnsafeYamlTagError`.
 */

export class YamlParseError extends Error {
  readonly code = "YAML_PARSE_ERROR" as const;
  readonly line: number;

  constructor(message: string, line: number) {
    super(`YAML parse error at line ${line}: ${message}`);
    this.name = "YamlParseError";
    this.line = line;
  }
}

export class UnsafeYamlTagError extends Error {
  readonly code = "UNSAFE_YAML_TAG" as const;
  readonly tag: string;
  readonly line: number;

  constructor(tag: string, line: number) {
    super(
      `Unsafe YAML tag "${tag}" rejected at line ${line}. Code execution tags (such as !!js) are disabled by default for security.`,
    );
    this.name = "UnsafeYamlTagError";
    this.tag = tag;
    this.line = line;
  }
}

export interface SafeYamlParseOptions {
  /**
   * Explicitly disallowed by default (`false`). Kept as an option strictly for diagnostic reporting;
   * Zenshi never uses `eval()` or `new Function()` on YAML inputs.
   */
  readonly allowJsTags?: boolean;
}

const SAFE_CORE_TAGS = new Set<string>([
  "!!str",
  "!!int",
  "!!float",
  "!!bool",
  "!!null",
  "!!seq",
  "!!map",
]);

interface SourceLine {
  readonly lineNo: number;
  readonly indent: number;
  readonly text: string;
  readonly raw: string;
}

/**
 * Strip inline `#` comments outside single/double quotes (YAML requires whitespace before inline `#`).
 */
function stripInlineComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inDouble) {
      if (ch === "\\" && i + 1 < line.length) {
        i += 1;
        continue;
      }
      if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (inSingle) {
      if (ch === "'" && line[i + 1] === "'") {
        i += 1;
        continue;
      }
      if (ch === "'") {
        inSingle = false;
      }
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === "#" && (i === 0 || line[i - 1] === " " || line[i - 1] === "\t")) {
      return line.slice(0, i).trimEnd();
    }
  }
  return line.trimEnd();
}

/**
 * Scan unquoted text for disallowed YAML tags (`!!js`, `!!js/function`, `!<tag:...>`, etc.).
 */
function assertNoUnsafeTags(text: string, lineNo: number, allowJsTags: boolean): void {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inDouble) {
      if (ch === "\\" && i + 1 < text.length) {
        i += 1;
        continue;
      }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'" && text[i + 1] === "'") {
        i += 1;
        continue;
      }
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === "!" && (i === 0 || /[\s,\[{:]/.test(text[i - 1] ?? ""))) {
      const rest = text.slice(i);
      const match = /^(!![A-Za-z0-9_./:-]+|!<[^>]+>|![A-Za-z0-9_./:-]+)/.exec(rest);
      if (match) {
        const tag = match[1] ?? "!";
        const normalized = tag.toLowerCase();
        if (SAFE_CORE_TAGS.has(normalized)) {
          i += tag.length - 1;
          continue;
        }
        if (normalized.startsWith("!!js") || !allowJsTags) {
          throw new UnsafeYamlTagError(tag, lineNo);
        }
      }
    }
  }
}

/**
 * Find the key-value colon separator outside quotes and flow brackets.
 * In YAML mappings, the separator is `:` followed by whitespace or end-of-line.
 */
function findMappingColon(text: string): number {
  let inSingle = false;
  let inDouble = false;
  let depth = 0;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inDouble) {
      if (ch === "\\" && i + 1 < text.length) {
        i += 1;
        continue;
      }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'" && text[i + 1] === "'") {
        i += 1;
        continue;
      }
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === "[" || ch === "{") {
      depth += 1;
      continue;
    }
    if (ch === "]" || ch === "}") {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (ch === ":" && depth === 0) {
      const next = text[i + 1];
      if (next === undefined || next === " " || next === "\t") {
        return i;
      }
    }
  }
  return -1;
}

function splitFlowElements(inner: string, lineNo: number): string[] {
  const items: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let depth = 0;

  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (inDouble) {
      current += ch;
      if (ch === "\\" && i + 1 < inner.length) {
        i += 1;
        current += inner[i];
        continue;
      }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      current += ch;
      if (ch === "'" && inner[i + 1] === "'") {
        i += 1;
        current += inner[i];
        continue;
      }
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      current += ch;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      current += ch;
      continue;
    }
    if (ch === "[" || ch === "{") {
      depth += 1;
      current += ch;
      continue;
    }
    if (ch === "]" || ch === "}") {
      depth -= 1;
      if (depth < 0) {
        throw new YamlParseError("Unmatched closing bracket in flow collection.", lineNo);
      }
      current += ch;
      continue;
    }
    if (ch === "," && depth === 0) {
      items.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }

  if (inSingle || inDouble || depth !== 0) {
    throw new YamlParseError("Unterminated string or flow collection.", lineNo);
  }
  if (current.trim().length > 0) {
    items.push(current.trim());
  }
  return items;
}

function unquoteString(raw: string, lineNo: number): string {
  if (raw.startsWith('"')) {
    if (!raw.endsWith('"') || raw.length < 2) {
      throw new YamlParseError("Unterminated double-quoted string.", lineNo);
    }
    try {
      return JSON.parse(raw) as string;
    } catch {
      return raw.slice(1, -1);
    }
  }
  if (raw.startsWith("'")) {
    if (!raw.endsWith("'") || raw.length < 2) {
      throw new YamlParseError("Unterminated single-quoted string.", lineNo);
    }
    return raw.slice(1, -1).replace(/''/g, "'");
  }
  return raw;
}

function parseScalar(rawInput: string, lineNo: number, allowJsTags: boolean): unknown {
  let trimmed = rawInput.trim();
  assertNoUnsafeTags(trimmed, lineNo, allowJsTags);

  // Strip safe core YAML tags if explicitly present.
  let forcedTag: string | undefined;
  const tagMatch = /^(!!(?:str|int|float|bool|null|seq|map))\s*(.*)$/i.exec(trimmed);
  if (tagMatch) {
    forcedTag = (tagMatch[1] ?? "").toLowerCase();
    trimmed = (tagMatch[2] ?? "").trim();
  }

  if (forcedTag === "!!str") {
    return trimmed.startsWith('"') || trimmed.startsWith("'")
      ? unquoteString(trimmed, lineNo)
      : trimmed;
  }
  if (forcedTag === "!!null") {
    return null;
  }

  if (trimmed === "" || trimmed === "null" || trimmed === "~" || trimmed === "Null" || trimmed === "NULL") {
    return null;
  }
  if (trimmed === "true" || trimmed === "True" || trimmed === "TRUE") {
    return true;
  }
  if (trimmed === "false" || trimmed === "False" || trimmed === "FALSE") {
    return false;
  }

  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    return unquoteString(trimmed, lineNo);
  }

  if (trimmed.startsWith("[")) {
    if (!trimmed.endsWith("]")) {
      throw new YamlParseError("Unterminated inline array.", lineNo);
    }
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return [];
    return splitFlowElements(inner, lineNo).map((el) => parseScalar(el, lineNo, allowJsTags));
  }

  if (trimmed.startsWith("{")) {
    if (!trimmed.endsWith("}")) {
      throw new YamlParseError("Unterminated inline object.", lineNo);
    }
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return {};
    const out: Record<string, unknown> = {};
    for (const pair of splitFlowElements(inner, lineNo)) {
      const colonIdx = findMappingColon(pair);
      if (colonIdx === -1) {
        throw new YamlParseError(`Expected "key: value" inside inline object: "${pair}".`, lineNo);
      }
      const key = unquoteString(pair.slice(0, colonIdx).trim(), lineNo);
      const val = parseScalar(pair.slice(colonIdx + 1), lineNo, allowJsTags);
      out[key] = val;
    }
    return out;
  }

  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num)) {
      return num;
    }
  }

  return trimmed;
}

class YamlCursor {
  readonly lines: readonly SourceLine[];
  readonly rawLines: readonly string[];
  readonly allowJsTags: boolean;
  index = 0;

  constructor(lines: readonly SourceLine[], rawLines: readonly string[], allowJsTags: boolean) {
    this.lines = lines;
    this.rawLines = rawLines;
    this.allowJsTags = allowJsTags;
  }

  peek(): SourceLine | undefined {
    return this.lines[this.index];
  }

  next(): SourceLine | undefined {
    const current = this.lines[this.index];
    this.index += 1;
    return current;
  }
}

function parseBlockScalar(
  cursor: YamlCursor,
  headerIndent: number,
  indicator: string,
  headerLineNo: number,
): string {
  const folded = indicator.startsWith(">");
  const chomp = indicator.endsWith("-") ? "strip" : indicator.endsWith("+") ? "keep" : "clip";
  const collected: string[] = [];
  let blockIndent: number | null = null;

  // Walk raw lines following headerLineNo to preserve blank lines inside block scalars.
  let rawIdx = headerLineNo; // 1-indexed lineNo means rawLines[headerLineNo] is the next line.
  while (rawIdx < cursor.rawLines.length) {
    const raw = cursor.rawLines[rawIdx] ?? "";
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      collected.push("");
      rawIdx += 1;
      continue;
    }
    const indent = raw.length - raw.trimStart().length;
    if (indent <= headerIndent) {
      break;
    }
    if (blockIndent === null) {
      blockIndent = indent;
    }
    collected.push(raw.slice(Math.min(blockIndent, indent)));
    rawIdx += 1;
  }

  // Advance token cursor past all consumed source lines.
  while (true) {
    const nextLine = cursor.peek();
    if (!nextLine || nextLine.lineNo > rawIdx) {
      break;
    }
    cursor.next();
  }

  while (chomp !== "keep" && collected.length > 0 && collected[collected.length - 1] === "") {
    collected.pop();
  }

  let result: string;
  if (folded) {
    result = collected.join("\n").replace(/([^\n])\n([^\n])/g, "$1 $2");
  } else {
    result = collected.join("\n");
  }

  if (chomp === "clip" && result.length > 0) {
    result += "\n";
  }
  return result;
}

function isSequenceLine(text: string): boolean {
  return text === "-" || text.startsWith("- ") || text.startsWith("-\t");
}

function parseNode(cursor: YamlCursor, expectedIndent: number): unknown {
  const line = cursor.peek();
  if (!line) {
    return null;
  }
  if (line.indent < expectedIndent) {
    return null;
  }
  if (isSequenceLine(line.text)) {
    return parseSequence(cursor, line.indent);
  }
  if (findMappingColon(line.text) !== -1) {
    return parseMapping(cursor, line.indent);
  }
  cursor.next();
  return parseScalar(line.text, line.lineNo, cursor.allowJsTags);
}

function parseSequence(cursor: YamlCursor, seqIndent: number): unknown[] {
  const result: unknown[] = [];

  while (true) {
    const line = cursor.peek();
    if (!line || line.indent < seqIndent) {
      break;
    }
    if (line.indent > seqIndent) {
      throw new YamlParseError(
        `Unexpected indentation (${line.indent} spaces) inside sequence at indent ${seqIndent}.`,
        line.lineNo,
      );
    }
    if (!isSequenceLine(line.text)) {
      break;
    }

    cursor.next();
    const rest = line.text.slice(1).trim();

    if (rest.length === 0) {
      const next = cursor.peek();
      if (!next || next.indent <= seqIndent) {
        result.push(null);
      } else {
        result.push(parseNode(cursor, next.indent));
      }
      continue;
    }

    assertNoUnsafeTags(rest, line.lineNo, cursor.allowJsTags);

    if (rest === "|" || rest === "|-" || rest === "|+" || rest === ">" || rest === ">-" || rest === ">+") {
      result.push(parseBlockScalar(cursor, seqIndent, rest, line.lineNo));
      continue;
    }

    // Inline nested sequence: "- - item"
    if (isSequenceLine(rest)) {
      const innerIndent = line.indent + 2;
      const synthetic: SourceLine = {
        lineNo: line.lineNo,
        indent: innerIndent,
        text: rest,
        raw: line.raw,
      };
      const subLines = [synthetic, ...cursor.lines.slice(cursor.index)];
      const subCursor = new YamlCursor(subLines, cursor.rawLines, cursor.allowJsTags);
      const val = parseSequence(subCursor, innerIndent);
      cursor.index += subCursor.index - 1;
      result.push(val);
      continue;
    }

    // Inline mapping item: "- id: foo\n  disabled: true"
    const colonIdx = findMappingColon(rest);
    if (colonIdx !== -1 && !rest.startsWith("{") && !rest.startsWith("[")) {
      const itemObj: Record<string, unknown> = {};
      const keyRaw = rest.slice(0, colonIdx).trim();
      const valRaw = rest.slice(colonIdx + 1).trim();
      const key = unquoteString(keyRaw, line.lineNo);
      const itemContentIndent = line.indent + (line.text.length - rest.length);

      if (valRaw === "|" || valRaw === "|-" || valRaw === "|+" || valRaw === ">" || valRaw === ">-" || valRaw === ">+") {
        itemObj[key] = parseBlockScalar(cursor, itemContentIndent, valRaw, line.lineNo);
      } else if (valRaw.length > 0) {
        itemObj[key] = parseScalar(valRaw, line.lineNo, cursor.allowJsTags);
      } else {
        const next = cursor.peek();
        if (next && (next.indent > itemContentIndent || (next.indent === itemContentIndent && isSequenceLine(next.text)))) {
          itemObj[key] = parseNode(cursor, next.indent);
        } else {
          itemObj[key] = null;
        }
      }

      // Consume sibling mapping properties indented at itemContentIndent (or greater than seqIndent).
      const next = cursor.peek();
      if (next && next.indent > seqIndent && !isSequenceLine(next.text) && findMappingColon(next.text) !== -1) {
        const extra = parseMapping(cursor, next.indent);
        Object.assign(itemObj, extra);
      }

      result.push(itemObj);
      continue;
    }

    result.push(parseScalar(rest, line.lineNo, cursor.allowJsTags));
  }

  return result;
}

function parseMapping(cursor: YamlCursor, mapIndent: number): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  while (true) {
    const line = cursor.peek();
    if (!line || line.indent < mapIndent) {
      break;
    }
    if (line.indent > mapIndent) {
      throw new YamlParseError(
        `Unexpected indentation (${line.indent} spaces) inside mapping at indent ${mapIndent}.`,
        line.lineNo,
      );
    }
    if (isSequenceLine(line.text)) {
      break;
    }

    const colonIdx = findMappingColon(line.text);
    if (colonIdx === -1) {
      throw new YamlParseError(`Expected mapping "key: value", got "${line.text}".`, line.lineNo);
    }

    cursor.next();
    const keyRaw = line.text.slice(0, colonIdx).trim();
    const valRaw = line.text.slice(colonIdx + 1).trim();
    assertNoUnsafeTags(keyRaw, line.lineNo, cursor.allowJsTags);
    const key = unquoteString(keyRaw, line.lineNo);

    if (valRaw === "|" || valRaw === "|-" || valRaw === "|+" || valRaw === ">" || valRaw === ">-" || valRaw === ">+") {
      result[key] = parseBlockScalar(cursor, mapIndent, valRaw, line.lineNo);
      continue;
    }

    if (valRaw.length > 0) {
      result[key] = parseScalar(valRaw, line.lineNo, cursor.allowJsTags);
      continue;
    }

    const next = cursor.peek();
    if (!next || next.indent < mapIndent) {
      result[key] = null;
      continue;
    }
    if (next.indent === mapIndent) {
      if (isSequenceLine(next.text)) {
        result[key] = parseSequence(cursor, next.indent);
      } else {
        result[key] = null;
      }
      continue;
    }
    result[key] = parseNode(cursor, next.indent);
  }

  return result;
}

/**
 * Parse a safe YAML document string into a plain JavaScript value.
 * Throws `UnsafeYamlTagError` if any `!!js` or non-core YAML tag appears.
 */
export function parseSafeYaml(yamlText: string, options: SafeYamlParseOptions = {}): unknown {
  const allowJsTags = options.allowJsTags ?? false;
  const rawLines = yamlText.split(/\r?\n/);
  const lines: SourceLine[] = [];

  for (let i = 0; i < rawLines.length; i += 1) {
    const raw = rawLines[i] ?? "";
    const stripped = stripInlineComment(raw);
    const trimmed = stripped.trim();
    if (trimmed.length === 0 || trimmed === "---" || trimmed === "...") {
      continue;
    }
    // Reject tab indentation to avoid ambiguous YAML structure.
    const leading = stripped.slice(0, stripped.length - stripped.trimStart().length);
    if (leading.includes("\t")) {
      throw new YamlParseError("Tab characters are not permitted for YAML indentation.", i + 1);
    }
    assertNoUnsafeTags(trimmed, i + 1, allowJsTags);
    lines.push({
      lineNo: i + 1,
      indent: leading.length,
      text: trimmed,
      raw,
    });
  }

  if (lines.length === 0) {
    return {};
  }

  const cursor = new YamlCursor(lines, rawLines, allowJsTags);
  const first = cursor.peek();
  if (!first) {
    return {};
  }
  return parseNode(cursor, first.indent);
}
