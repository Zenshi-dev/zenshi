import fs from "node:fs/promises";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import zlib from "node:zlib";
import { truncateToolOutput } from "../output-budget.js";
import { resolveExistingPath } from "./path-resolve.js";
import type { CoreTool, ToolExecutionContext, ToolResult, ToolSchema } from "./types.js";

const DEFAULT_READ_LIMIT = 200;
const BINARY_SNIFF_BYTES = 8192;
const STREAM_CHUNK_BYTES = 64 * 1024;
const FULL_COUNT_THRESHOLD_BYTES = 512 * 1024;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_DOCUMENT_BYTES = 32 * 1024 * 1024;
const DEFAULT_MAX_PDF_PAGES_PER_READ = 20;

interface ReadArgs extends Record<string, unknown> {
  path: string;
  offset?: number;
  limit?: number;
  pages?: string;
}

const IMAGE_EXT_TO_MIME: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
};

/**
 * Detect common image formats by file header magic bytes (or extension fallback).
 */
export function detectImageMimeType(header: Buffer, filePath: string): string | undefined {
  if (
    header.length >= 8 &&
    header[0] === 0x89 &&
    header[1] === 0x50 &&
    header[2] === 0x4e &&
    header[3] === 0x47 &&
    header[4] === 0x0d &&
    header[5] === 0x0a &&
    header[6] === 0x1a &&
    header[7] === 0x0a
  ) {
    return "image/png";
  }
  if (header.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    header.length >= 6 &&
    header[0] === 0x47 &&
    header[1] === 0x49 &&
    header[2] === 0x46 &&
    header[3] === 0x38 &&
    (header[4] === 0x37 || header[4] === 0x39) &&
    header[5] === 0x61
  ) {
    return "image/gif";
  }
  if (
    header.length >= 12 &&
    header.subarray(0, 4).toString("ascii") === "RIFF" &&
    header.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  if (header.length >= 2 && header[0] === 0x42 && header[1] === 0x4d) {
    const ext = path.extname(filePath).toLowerCase();
    if (ext === ".bmp") return "image/bmp";
  }
  const ext = path.extname(filePath).toLowerCase();
  if (ext in IMAGE_EXT_TO_MIME && header.length === 0) {
    return IMAGE_EXT_TO_MIME[ext];
  }
  return undefined;
}

/**
 * Heuristic check identifying binary buffers (NUL bytes or excessive control bytes).
 */
export function isBinaryBuffer(sample: Buffer): boolean {
  const len = Math.min(sample.length, BINARY_SNIFF_BYTES);
  if (len === 0) return false;

  let start = 0;
  if (len >= 3 && sample[0] === 0xef && sample[1] === 0xbb && sample[2] === 0xbf) {
    start = 3;
  }

  let suspicious = 0;
  for (let i = start; i < len; i += 1) {
    const b = sample[i]!;
    if (b === 0x00) return true;
    if (b < 0x20 && b !== 9 && b !== 10 && b !== 13 && b !== 12 && b !== 8 && b !== 27) {
      suspicious += 1;
    }
  }
  return suspicious / Math.max(1, len - start) > 0.3;
}

function stripTrailingCr(line: string): string {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 ? String.fromCodePoint(cp) : "";
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 ? String.fromCodePoint(cp) : "";
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function parse1BasedPageSelection(spec: string | undefined, totalCount: number): {
  readonly selected: readonly number[];
  readonly truncatedDefault: boolean;
} {
  if (!spec || spec.trim().length === 0) {
    if (totalCount <= DEFAULT_MAX_PDF_PAGES_PER_READ) {
      return {
        selected: Array.from({ length: totalCount }, (_, i) => i + 1),
        truncatedDefault: false,
      };
    }
    return {
      selected: Array.from({ length: DEFAULT_MAX_PDF_PAGES_PER_READ }, (_, i) => i + 1),
      truncatedDefault: true,
    };
  }
  const picked = new Set<number>();
  for (const part of spec.split(",")) {
    const token = part.trim();
    if (!token) continue;
    const rangeMatch = /^(\d+)\s*-\s*(\d+)$/.exec(token);
    if (rangeMatch?.[1] && rangeMatch[2]) {
      const a = Math.max(1, Number.parseInt(rangeMatch[1], 10));
      const b = Math.min(totalCount, Number.parseInt(rangeMatch[2], 10));
      for (let p = a; p <= b; p += 1) picked.add(p);
    } else if (/^\d+$/.test(token)) {
      const p = Number.parseInt(token, 10);
      if (p >= 1 && p <= totalCount) picked.add(p);
    }
  }
  return {
    selected: [...picked].sort((a, b) => a - b),
    truncatedDefault: false,
  };
}

function extractZipXmlEntries(zipBuf: Buffer): ReadonlyMap<string, string> {
  const entries = new Map<string, string>();
  const minSearch = Math.max(0, zipBuf.length - 65_557);
  let eocdOffset = -1;
  for (let i = zipBuf.length - 22; i >= minSearch; i -= 1) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) return entries;

  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  const centralDirOffset = zipBuf.readUInt32LE(eocdOffset + 16);
  let pos = centralDirOffset;

  for (let idx = 0; idx < totalEntries && pos + 46 <= zipBuf.length; idx += 1) {
    if (zipBuf.readUInt32LE(pos) !== 0x02014b50) break;
    const method = zipBuf.readUInt16LE(pos + 10);
    const compressedSize = zipBuf.readUInt32LE(pos + 20);
    const nameLen = zipBuf.readUInt16LE(pos + 28);
    const extraLen = zipBuf.readUInt16LE(pos + 30);
    const commentLen = zipBuf.readUInt16LE(pos + 32);
    const localHeaderOffset = zipBuf.readUInt32LE(pos + 42);
    const entryName = zipBuf
      .subarray(pos + 46, pos + 46 + nameLen)
      .toString("utf8")
      .replace(/\\/g, "/");
    pos += 46 + nameLen + extraLen + commentLen;

    if (!entryName.endsWith(".xml") && !entryName.endsWith(".rels")) continue;
    if (localHeaderOffset + 30 > zipBuf.length) continue;
    if (zipBuf.readUInt32LE(localHeaderOffset) !== 0x04034b50) continue;

    const localNameLen = zipBuf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = zipBuf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = Math.min(zipBuf.length, dataStart + compressedSize);
    if (dataStart > dataEnd) continue;
    const slice = zipBuf.subarray(dataStart, dataEnd);

    try {
      if (method === 0) {
        entries.set(entryName, slice.toString("utf8"));
      } else if (method === 8) {
        const inflated = zlib.inflateRawSync(slice, { maxOutputLength: 16 * 1024 * 1024 });
        entries.set(entryName, inflated.toString("utf8"));
      }
    } catch {
      // Skip malformed entry cleanly
    }
  }
  return entries;
}

function extractOoxmlText(
  buf: Buffer,
  ext: ".docx" | ".xlsx" | ".pptx",
  pagesSpec?: string,
): { readonly text: string; readonly unitCount: number; readonly rangeNote?: string } {
  const xmlMap = extractZipXmlEntries(buf);

  if (ext === ".docx") {
    const orderedKeys = [
      ...[...xmlMap.keys()].filter((k) => /^word\/header\d*\.xml$/i.test(k)).sort(),
      ...(xmlMap.has("word/document.xml") ? ["word/document.xml"] : []),
      ...[...xmlMap.keys()].filter((k) => /^word\/footer\d*\.xml$/i.test(k)).sort(),
    ];
    const blocks: string[] = [];
    for (const key of orderedKeys) {
      const xml = xmlMap.get(key) ?? "";
      const withBreaks = xml
        .replace(/<w:tab\b[^>]*\/>/gi, "\t")
        .replace(/<w:(?:br|cr)\b[^>]*\/>/gi, "\n")
        .replace(/<\/w:tc>/gi, "\t")
        .replace(/<\/w:(?:p|tr)>/gi, "\n");
      const stripped = decodeXmlEntities(withBreaks.replace(/<[^>]+>/g, ""))
        .split("\n")
        .map((l) => l.replace(/\t+$/g, "").trimEnd())
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
      if (stripped.length > 0) blocks.push(stripped);
    }
    return { text: blocks.join("\n\n"), unitCount: orderedKeys.length };
  }

  if (ext === ".xlsx") {
    const sharedStrings: string[] = [];
    const ssXml = xmlMap.get("xl/sharedStrings.xml");
    if (ssXml) {
      const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/gi;
      let m: RegExpExecArray | null;
      while ((m = siRe.exec(ssXml)) !== null) {
        const inner = m[1] ?? "";
        const runs: string[] = [];
        const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/gi;
        let tm: RegExpExecArray | null;
        while ((tm = tRe.exec(inner)) !== null) {
          runs.push(decodeXmlEntities(tm[1] ?? ""));
        }
        sharedStrings.push(runs.join(""));
      }
    }

    const sheetTitles: string[] = [];
    const wbXml = xmlMap.get("xl/workbook.xml");
    if (wbXml) {
      const shRe = /<sheet\b[^>]*\bname="([^"]+)"[^>]*\/?>/gi;
      let sm: RegExpExecArray | null;
      while ((sm = shRe.exec(wbXml)) !== null) {
        if (sm[1]) sheetTitles.push(decodeXmlEntities(sm[1]));
      }
    }

    const sheetKeys = [...xmlMap.keys()]
      .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
      .sort((a, b) => {
        const na = Number.parseInt(/sheet(\d+)\.xml/i.exec(a)?.[1] ?? "0", 10);
        const nb = Number.parseInt(/sheet(\d+)\.xml/i.exec(b)?.[1] ?? "0", 10);
        return na - nb;
      });

    const sheetSections: string[] = [];
    sheetKeys.forEach((key, sheetIdx) => {
      const xml = xmlMap.get(key) ?? "";
      const title = sheetTitles[sheetIdx] ?? `Sheet ${sheetIdx + 1}`;
      const rows: string[] = [];
      const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/gi;
      let rm: RegExpExecArray | null;
      while ((rm = rowRe.exec(xml)) !== null) {
        const cells: string[] = [];
        const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>/gi;
        let cm: RegExpExecArray | null;
        while ((cm = cellRe.exec(rm[1] ?? "")) !== null) {
          const attrs = cm[1] ?? "";
          const body = cm[2] ?? "";
          const typeAttr = /\bt="([^"]+)"/.exec(attrs)?.[1] ?? "";
          let val = "";
          if (typeAttr === "inlineStr") {
            const inlineMatches = [...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/gi)];
            val = inlineMatches.map((im) => decodeXmlEntities(im[1] ?? "")).join("");
          } else {
            const vRaw = /<v\b[^>]*>([\s\S]*?)<\/v>/i.exec(body)?.[1] ?? "";
            if (typeAttr === "s") {
              const sIdx = Number.parseInt(vRaw.trim(), 10);
              val = Number.isFinite(sIdx) ? (sharedStrings[sIdx] ?? vRaw) : vRaw;
            } else {
              val = decodeXmlEntities(vRaw);
            }
          }
          cells.push(val.replace(/\s+/g, " ").trim());
        }
        if (cells.some((c) => c.length > 0)) {
          rows.push(cells.join("\t"));
        }
      }
      sheetSections.push(`## Sheet: ${title}\n${rows.length > 0 ? rows.join("\n") : "(empty sheet)"}`);
    });

    return { text: sheetSections.join("\n\n"), unitCount: sheetKeys.length };
  }

  // .pptx
  const slideKeys = [...xmlMap.keys()]
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
    .sort((a, b) => {
      const na = Number.parseInt(/slide(\d+)\.xml/i.exec(a)?.[1] ?? "0", 10);
      const nb = Number.parseInt(/slide(\d+)\.xml/i.exec(b)?.[1] ?? "0", 10);
      return na - nb;
    });

  const { selected, truncatedDefault } = parse1BasedPageSelection(pagesSpec, slideKeys.length);
  const sections: string[] = [];
  for (const slideNum of selected) {
    const key = slideKeys[slideNum - 1];
    if (!key) continue;
    const xml = xmlMap.get(key) ?? "";
    const paragraphs = xml.split(/<\/a:p>/i);
    const lines: string[] = [];
    for (const p of paragraphs) {
      const runs = [...p.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/gi)]
        .map((m) => decodeXmlEntities(m[1] ?? ""))
        .join("");
      const trimmed = runs.trim();
      if (trimmed.length > 0) lines.push(trimmed);
    }
    sections.push(`--- Slide ${slideNum} ---\n${lines.length > 0 ? lines.join("\n") : "(no text on slide)"}`);
  }

  const rangeNote =
    truncatedDefault && slideKeys.length > selected.length
      ? `[showing slides 1-${selected.length} of ${slideKeys.length}; pass pages="${selected.length + 1}-${Math.min(slideKeys.length, selected.length + DEFAULT_MAX_PDF_PAGES_PER_READ)}" for more]`
      : undefined;
  return {
    text: sections.join("\n\n"),
    unitCount: slideKeys.length,
    ...(rangeNote ? { rangeNote } : {}),
  };
}

function decodePdfLiteralString(inner: string): string {
  let out = "";
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]!;
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    i += 1;
    if (i >= inner.length) break;
    const next = inner[i]!;
    if (next === "n") out += "\n";
    else if (next === "r") out += "\r";
    else if (next === "t") out += "\t";
    else if (next === "b") out += "\b";
    else if (next === "f") out += "\f";
    else if (next === "\n") continue;
    else if (next === "\r") {
      if (inner[i + 1] === "\n") i += 1;
    } else if (next >= "0" && next <= "7") {
      let oct = next;
      if (inner[i + 1] !== undefined && inner[i + 1]! >= "0" && inner[i + 1]! <= "7") {
        oct += inner[++i]!;
      }
      if (inner[i + 1] !== undefined && inner[i + 1]! >= "0" && inner[i + 1]! <= "7") {
        oct += inner[++i]!;
      }
      out += String.fromCharCode(Number.parseInt(oct, 8));
    } else {
      out += next;
    }
  }
  if (out.length >= 2 && out.charCodeAt(0) === 0xfe && out.charCodeAt(1) === 0xff) {
    let utf16 = "";
    for (let j = 2; j + 1 < out.length; j += 2) {
      utf16 += String.fromCharCode((out.charCodeAt(j) << 8) | out.charCodeAt(j + 1));
    }
    return utf16;
  }
  return out;
}

function decodePdfHexString(hexRaw: string): string {
  const clean = hexRaw.replace(/\s+/g, "");
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
  const bytes = Buffer.from(padded, "hex");
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let utf16 = "";
    for (let j = 2; j + 1 < bytes.length; j += 2) {
      utf16 += String.fromCharCode((bytes[j]! << 8) | bytes[j + 1]!);
    }
    return utf16;
  }
  return bytes.toString("latin1");
}

function extractTextFromPdfContentStream(contentLatin1: string): string {
  const lines: string[] = [];
  let currentLine = "";

  const pushBreak = (): void => {
    const cleaned = currentLine.replace(/[ \t]+/g, " ").trim();
    if (cleaned.length > 0) lines.push(cleaned);
    currentLine = "";
  };

  const btBlocks = contentLatin1.match(/BT[\s\S]*?ET/g) ?? [contentLatin1];
  for (const block of btBlocks) {
    let i = 0;
    let lastNumTokens: number[] = [];
    let lastTmY: number | undefined;

    const readBalancedLiteral = (): string => {
      i += 1; // skip '('
      let depth = 1;
      let acc = "";
      while (i < block.length && depth > 0) {
        const c = block[i]!;
        if (c === "\\") {
          acc += c;
          i += 1;
          if (i < block.length) acc += block[i]!;
        } else if (c === "(") {
          depth += 1;
          acc += c;
        } else if (c === ")") {
          depth -= 1;
          if (depth > 0) acc += c;
        } else {
          acc += c;
        }
        i += 1;
      }
      return decodePdfLiteralString(acc);
    };

    const readHexLiteral = (): string => {
      i += 1; // skip '<'
      const close = block.indexOf(">", i);
      if (close === -1) {
        const rest = block.slice(i);
        i = block.length;
        return decodePdfHexString(rest);
      }
      const slice = block.slice(i, close);
      i = close + 1;
      return decodePdfHexString(slice);
    };

    let pendingString: string | undefined;

    while (i < block.length) {
      const ch = block[i]!;
      if (/\s/.test(ch)) {
        i += 1;
        continue;
      }
      if (ch === "%") {
        const nl = block.indexOf("\n", i);
        i = nl === -1 ? block.length : nl + 1;
        continue;
      }
      if (ch === "(") {
        pendingString = readBalancedLiteral();
        continue;
      }
      if (ch === "<" && block[i + 1] !== "<") {
        pendingString = readHexLiteral();
        continue;
      }
      if (ch === "[") {
        i += 1;
        let arrText = "";
        while (i < block.length && block[i] !== "]") {
          const c = block[i]!;
          if (/\s/.test(c)) {
            i += 1;
          } else if (c === "(") {
            arrText += readBalancedLiteral();
          } else if (c === "<" && block[i + 1] !== "<") {
            arrText += readHexLiteral();
          } else {
            const numMatch = /^[-+]?(?:\d+\.?\d*|\.\d+)/.exec(block.slice(i));
            if (numMatch) {
              const kern = Number.parseFloat(numMatch[0]);
              if (Number.isFinite(kern) && kern < -120 && !arrText.endsWith(" ")) {
                arrText += " ";
              }
              i += numMatch[0].length;
            } else {
              i += 1;
            }
          }
        }
        if (block[i] === "]") i += 1;
        pendingString = arrText;
        continue;
      }

      const tokenMatch = /^[^\s()<>[\]/%]+/.exec(block.slice(i));
      if (!tokenMatch) {
        i += 1;
        continue;
      }
      const tok = tokenMatch[0];
      i += tok.length;

      const asNum = Number(tok);
      if (Number.isFinite(asNum) && /^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(tok)) {
        lastNumTokens.push(asNum);
        if (lastNumTokens.length > 8) lastNumTokens.shift();
        continue;
      }

      if (tok === "Tj" || tok === "TJ") {
        if (pendingString !== undefined) {
          currentLine += pendingString;
          pendingString = undefined;
        }
      } else if (tok === "'" || tok === '"') {
        pushBreak();
        if (pendingString !== undefined) {
          currentLine += pendingString;
          pendingString = undefined;
        }
      } else if (tok === "T*") {
        pushBreak();
      } else if (tok === "Td" || tok === "TD") {
        const dy = lastNumTokens.at(-1) ?? 0;
        const dx = lastNumTokens.at(-2) ?? 0;
        if (Math.abs(dy) > 1.5) pushBreak();
        else if (dx > 4 && !currentLine.endsWith(" ")) currentLine += " ";
      } else if (tok === "Tm" && lastNumTokens.length >= 6) {
        const nextY = lastNumTokens.at(-1)!;
        if (lastTmY !== undefined && Math.abs(nextY - lastTmY) > 1.5) {
          pushBreak();
        }
        lastTmY = nextY;
      }

      lastNumTokens = [];
    }
    pushBreak();
  }

  return lines.join("\n").trim();
}

function inflatePdfStream(rawStream: Buffer, dictLatin1: string): string | null {
  if (/\/Subtype\s*\/Image\b|\/FontFile\d*\b/.test(dictLatin1)) return null;
  if (/\/FlateDecode\b|\/Fl\b/.test(dictLatin1)) {
    try {
      return zlib.inflateSync(rawStream, { maxOutputLength: 16 * 1024 * 1024 }).toString("latin1");
    } catch {
      try {
        return zlib
          .inflateRawSync(rawStream, { maxOutputLength: 16 * 1024 * 1024 })
          .toString("latin1");
      } catch {
        return null;
      }
    }
  }
  if (/\/Filter\b/.test(dictLatin1)) return null;
  return rawStream.toString("latin1");
}

function extractPdfDocumentText(
  pdfBuf: Buffer,
  pagesSpec?: string,
): { readonly text: string; readonly totalPages: number; readonly rangeNote?: string } {
  const latin1 = pdfBuf.toString("latin1");
  const objDictByNum = new Map<number, string>();
  const objStreamTextByNum = new Map<number, string>();
  const orderedPageObjNums: number[] = [];

  const objRe = /\b(\d+)\s+(\d+)\s+obj\b/g;
  let m: RegExpExecArray | null;
  while ((m = objRe.exec(latin1)) !== null) {
    const objNum = Number.parseInt(m[1] ?? "0", 10);
    const bodyStart = m.index + m[0].length;
    const endObjIdx = latin1.indexOf("endobj", bodyStart);
    if (endObjIdx === -1) continue;
    const objSlice = latin1.slice(bodyStart, endObjIdx);

    const streamKeywordIdx = objSlice.indexOf("stream");
    const dictPart =
      streamKeywordIdx !== -1 ? objSlice.slice(0, streamKeywordIdx) : objSlice;
    objDictByNum.set(objNum, dictPart);

    if (/\/Type\s*\/Page\b(?!s)/.test(dictPart)) {
      orderedPageObjNums.push(objNum);
    }

    if (streamKeywordIdx !== -1) {
      const absStreamKey = bodyStart + streamKeywordIdx;
      let streamDataStart = absStreamKey + 6;
      if (pdfBuf[streamDataStart] === 0x0d && pdfBuf[streamDataStart + 1] === 0x0a) {
        streamDataStart += 2;
      } else if (pdfBuf[streamDataStart] === 0x0a || pdfBuf[streamDataStart] === 0x0d) {
        streamDataStart += 1;
      }
      const endStreamRel = latin1.indexOf("endstream", streamDataStart);
      if (endStreamRel !== -1 && endStreamRel <= endObjIdx) {
        let streamDataEnd = endStreamRel;
        if (
          streamDataEnd >= 2 &&
          pdfBuf[streamDataEnd - 2] === 0x0d &&
          pdfBuf[streamDataEnd - 1] === 0x0a
        ) {
          streamDataEnd -= 2;
        } else if (
          streamDataEnd >= 1 &&
          (pdfBuf[streamDataEnd - 1] === 0x0a || pdfBuf[streamDataEnd - 1] === 0x0d)
        ) {
          streamDataEnd -= 1;
        }
        if (streamDataEnd >= streamDataStart) {
          const decoded = inflatePdfStream(
            pdfBuf.subarray(streamDataStart, streamDataEnd),
            dictPart,
          );
          if (decoded !== null) {
            // Unpack PDF 1.5+ /ObjStm compressed object dictionaries so /Page objects inside are visible
            if (/\/Type\s*\/ObjStm\b/.test(dictPart)) {
              const nCount = Number.parseInt(/\/N\s+(\d+)/.exec(dictPart)?.[1] ?? "0", 10);
              const firstOff = Number.parseInt(/\/First\s+(\d+)/.exec(dictPart)?.[1] ?? "0", 10);
              if (nCount > 0 && firstOff > 0 && firstOff < decoded.length) {
                const headerNums = decoded
                  .slice(0, firstOff)
                  .trim()
                  .split(/\s+/)
                  .map((x) => Number.parseInt(x, 10));
                for (let k = 0; k + 1 < headerNums.length && k / 2 < nCount; k += 2) {
                  const nestedNum = headerNums[k]!;
                  const nestedOff = firstOff + headerNums[k + 1]!;
                  const nextOff =
                    k + 3 < headerNums.length
                      ? firstOff + headerNums[k + 3]!
                      : decoded.length;
                  if (nestedOff >= firstOff && nestedOff < decoded.length) {
                    const nestedDict = decoded.slice(nestedOff, nextOff);
                    if (!objDictByNum.has(nestedNum)) {
                      objDictByNum.set(nestedNum, nestedDict);
                      if (/\/Type\s*\/Page\b(?!s)/.test(nestedDict)) {
                        orderedPageObjNums.push(nestedNum);
                      }
                    }
                  }
                }
              }
            } else {
              objStreamTextByNum.set(objNum, decoded);
            }
          }
        }
      }
    }
  }

  const pageTexts: string[] = [];
  if (orderedPageObjNums.length > 0) {
    for (const pageObjNum of orderedPageObjNums) {
      const dict = objDictByNum.get(pageObjNum) ?? "";
      const contentRefs: number[] = [];
      const arrMatch = /\/Contents\s*\[([^\]]+)\]/.exec(dict);
      if (arrMatch?.[1]) {
        for (const rm of arrMatch[1].matchAll(/(\d+)\s+\d+\s+R\b/g)) {
          contentRefs.push(Number.parseInt(rm[1]!, 10));
        }
      } else {
        const singleMatch = /\/Contents\s+(\d+)\s+\d+\s+R\b/.exec(dict);
        if (singleMatch?.[1]) {
          contentRefs.push(Number.parseInt(singleMatch[1], 10));
        }
      }
      const combinedStream = contentRefs
        .map((ref) => objStreamTextByNum.get(ref) ?? "")
        .filter((s) => s.length > 0)
        .join("\n");
      pageTexts.push(
        combinedStream.length > 0 ? extractTextFromPdfContentStream(combinedStream) : "",
      );
    }
  } else {
    for (const [, streamStr] of objStreamTextByNum) {
      if (/\bBT\b/.test(streamStr) && /\bET\b/.test(streamStr)) {
        const extracted = extractTextFromPdfContentStream(streamStr);
        if (extracted.length > 0) pageTexts.push(extracted);
      }
    }
  }

  const totalPages = Math.max(1, pageTexts.length);
  const { selected, truncatedDefault } = parse1BasedPageSelection(pagesSpec, totalPages);
  const renderedPages = selected.map((pageNum) => {
    const body = pageTexts[pageNum - 1]?.trim() ?? "";
    return `--- Page ${pageNum} ---\n${body.length > 0 ? body : "(no extractable text on this page)"}`;
  });

  const rangeNote =
    truncatedDefault && totalPages > selected.length
      ? `[showing pages 1-${selected.length} of ${totalPages}; pass pages="${selected.length + 1}-${Math.min(totalPages, selected.length + DEFAULT_MAX_PDF_PAGES_PER_READ)}" for next pages]`
      : undefined;

  return {
    text: renderedPages.join("\n\n"),
    totalPages,
    ...(rangeNote ? { rangeNote } : {}),
  };
}

export const READ_TOOL_SCHEMA: ToolSchema = {
  name: "read",
  description: "Read text, PDF, Office (.docx/.xlsx/.pptx), or image file.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "File path." },
      offset: { type: "integer", description: "Start line (1-based)." },
      limit: { type: "integer", description: "Line limit (200)." },
      pages: { type: "string", description: "Page/slide range ('1-5')." },
    },
    required: ["path"],
    additionalProperties: false,
  },
};

export const readTool: CoreTool<ReadArgs> = {
  schema: READ_TOOL_SCHEMA,
  concurrency: "parallel",

  async execute(args: ReadArgs, ctx: ToolExecutionContext): Promise<ToolResult> {
    if (ctx.signal?.aborted) {
      return { content: "Read aborted.", isError: true };
    }
    if (typeof args.path !== "string" || args.path.trim().length === 0) {
      return { content: "Invalid argument: 'path' must be a non-empty string.", isError: true };
    }

    const { resolvedPath, displayPath } = await resolveExistingPath(ctx.cwd, args.path);

    let stat;
    try {
      stat = await fs.stat(resolvedPath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        return { content: `File not found: ${displayPath}`, isError: true };
      }
      const msg = err instanceof Error ? err.message : String(err);
      return { content: `Cannot stat "${displayPath}": ${msg}`, isError: true };
    }

    if (stat.isDirectory()) {
      return {
        content: `Path is a directory: ${displayPath}. Use 'bash' to list directory contents.`,
        isError: true,
      };
    }

    const fileSize = stat.size;
    if (fileSize === 0) {
      const extMime = detectImageMimeType(Buffer.alloc(0), resolvedPath);
      if (extMime) {
        return {
          content: `[image: ${displayPath} (${extMime}, 0 bytes)]`,
          isError: false,
          images: [{ mimeType: extMime, base64: "", bytes: 0 }],
          metadata: { path: resolvedPath, mimeType: extMime, bytes: 0 },
        };
      }
      return {
        content: `(empty file: ${displayPath})`,
        isError: false,
        metadata: { path: resolvedPath, totalLines: 0, bytes: 0 },
      };
    }

    const offset =
      typeof args.offset === "number" && Number.isFinite(args.offset)
        ? Math.max(1, Math.floor(args.offset))
        : 1;
    const limit =
      typeof args.limit === "number" && Number.isFinite(args.limit)
        ? Math.max(1, Math.floor(args.limit))
        : DEFAULT_READ_LIMIT;
    const targetEndLine = offset + limit - 1;

    const handle = await fs.open(resolvedPath, "r");
    try {
      // Read the first 64 KB window once for both magic-byte sniffing and line streaming.
      const firstLen = Math.min(fileSize, STREAM_CHUNK_BYTES);
      const chunkBuf = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);
      const firstRead = await handle.read(chunkBuf, 0, firstLen, 0);
      const firstSlice = chunkBuf.subarray(0, firstRead.bytesRead);

      const imageMime = detectImageMimeType(firstSlice, resolvedPath);
      if (imageMime) {
        if (fileSize > MAX_IMAGE_BYTES) {
          return {
            content: `Image file "${displayPath}" is ${fileSize} bytes (exceeds ${MAX_IMAGE_BYTES} byte limit).`,
            isError: true,
          };
        }
        let raw: Buffer;
        if (firstRead.bytesRead >= fileSize) {
          raw = Buffer.from(firstSlice);
        } else {
          raw = Buffer.allocUnsafe(fileSize);
          firstSlice.copy(raw, 0);
          let pos = firstRead.bytesRead;
          while (pos < fileSize) {
            const { bytesRead } = await handle.read(raw, pos, fileSize - pos, pos);
            if (bytesRead === 0) break;
            pos += bytesRead;
          }
        }
        return {
          content: `[image: ${displayPath} (${imageMime}, ${raw.length} bytes)]`,
          isError: false,
          images: [
            {
              mimeType: imageMime,
              base64: raw.toString("base64"),
              bytes: raw.length,
            },
          ],
          metadata: { path: resolvedPath, mimeType: imageMime, bytes: raw.length },
        };
      }

      const lowerExt = path.extname(resolvedPath).toLowerCase();
      const isPdf =
        lowerExt === ".pdf" ||
        (firstSlice.length >= 5 && firstSlice.subarray(0, 5).toString("ascii") === "%PDF-");
      const isOoxml =
        (lowerExt === ".docx" || lowerExt === ".xlsx" || lowerExt === ".pptx") &&
        firstSlice.length >= 4 &&
        firstSlice[0] === 0x50 &&
        firstSlice[1] === 0x4b;

      if (isPdf || isOoxml) {
        if (fileSize > MAX_DOCUMENT_BYTES) {
          return {
            content: `Document "${displayPath}" is ${fileSize} bytes (exceeds ${MAX_DOCUMENT_BYTES} byte limit).`,
            isError: true,
          };
        }
        let fullBuf: Buffer;
        if (firstRead.bytesRead >= fileSize) {
          fullBuf = Buffer.from(firstSlice);
        } else {
          fullBuf = Buffer.allocUnsafe(fileSize);
          firstSlice.copy(fullBuf, 0);
          let pos = firstRead.bytesRead;
          while (pos < fileSize) {
            const { bytesRead } = await handle.read(fullBuf, pos, fileSize - pos, pos);
            if (bytesRead === 0) break;
            pos += bytesRead;
          }
        }

        const pagesSpec = typeof args.pages === "string" ? args.pages.trim() : undefined;
        const extracted = isPdf
          ? (() => {
              const pdfOut = extractPdfDocumentText(fullBuf, pagesSpec);
              return {
                text: pdfOut.text,
                totalUnits: pdfOut.totalPages,
                unitLabel: "pages",
                rangeNote: pdfOut.rangeNote,
              };
            })()
          : (() => {
              const oxOut = extractOoxmlText(
                fullBuf,
                lowerExt as ".docx" | ".xlsx" | ".pptx",
                pagesSpec,
              );
              return {
                text: oxOut.text,
                totalUnits: oxOut.unitCount,
                unitLabel: lowerExt === ".pptx" ? "slides" : lowerExt === ".xlsx" ? "sheets" : "parts",
                rangeNote: oxOut.rangeNote,
              };
            })();

        const allDocLines = extracted.text.split("\n");
        const hasExplicitLinePaging = args.offset !== undefined || args.limit !== undefined;
        const docLinesToShow = hasExplicitLinePaging
          ? allDocLines.slice(offset - 1, targetEndLine)
          : allDocLines;
        const startNum = hasExplicitLinePaging ? offset : 1;
        const numbered = docLinesToShow.map((line, idx) => `${startNum + idx}| ${line}`);
        const footerNotes = [
          extracted.rangeNote,
          hasExplicitLinePaging && startNum + docLinesToShow.length - 1 < allDocLines.length
            ? `[showing lines ${startNum}-${startNum + docLinesToShow.length - 1} of ${allDocLines.length}; use offset=${startNum + docLinesToShow.length}]`
            : undefined,
        ]
          .filter((n): n is string => Boolean(n))
          .join("\n");
        const combinedDoc = `${numbered.join("\n")}${footerNotes ? `\n${footerNotes}` : ""}`;
        const budgetedDoc = truncateToolOutput(combinedDoc, {
          ...ctx.outputBudget,
          spillPrefix: "read-doc",
        });
        return {
          content: budgetedDoc.text,
          isError: false,
          truncated: budgetedDoc.truncated,
          ...(budgetedDoc.spillPath !== undefined ? { spillPath: budgetedDoc.spillPath } : {}),
          metadata: {
            path: resolvedPath,
            format: isPdf ? "pdf" : lowerExt.slice(1),
            [extracted.unitLabel]: extracted.totalUnits,
            totalLines: allDocLines.length,
            bytes: fileSize,
          },
        };
      }

      if (isBinaryBuffer(firstSlice)) {
        const ext = path.extname(resolvedPath) || "(no extension)";
        return {
          content: `Binary file detected: ${displayPath} (${fileSize} bytes, ${ext}). Cannot display as UTF-8 text.`,
          isError: false,
          metadata: { path: resolvedPath, binary: true, bytes: fileSize },
        };
      }

      const hasBom =
        firstSlice.length >= 3 &&
        firstSlice[0] === 0xef &&
        firstSlice[1] === 0xbb &&
        firstSlice[2] === 0xbf;

      // Constant-memory 64 KB chunked UTF-8 line scanner.
      const decoder = new StringDecoder("utf8");
      const slicedLines: string[] = [];
      let currentLineNum = 1;
      let partialLine = "";
      let partialLineTruncated = false;
      const MAX_SINGLE_LINE_CHARS = 131_072; // 128 KB OOM guard on single-line minified bundles
      let filePos = firstRead.bytesRead;
      let lastByteWasLf = false;
      let exactEofReached = false;
      const exactTotalLinesRequired = fileSize <= FULL_COUNT_THRESHOLD_BYTES;

      const processTextChunk = (textChunk: string): boolean => {
        if (textChunk.length === 0) return false;
        let searchStart = 0;
        while (searchStart < textChunk.length) {
          const nlIdx = textChunk.indexOf("\n", searchStart);
          if (nlIdx === -1) {
            if (currentLineNum >= offset && currentLineNum <= targetEndLine) {
              if (!partialLineTruncated) {
                const remain = MAX_SINGLE_LINE_CHARS - partialLine.length;
                const slice = textChunk.slice(searchStart);
                if (slice.length <= remain) {
                  partialLine += slice;
                } else {
                  partialLine += slice.slice(0, Math.max(0, remain));
                  partialLineTruncated = true;
                }
              }
            }
            break;
          }

          if (currentLineNum >= offset && currentLineNum <= targetEndLine) {
            let lineStr = partialLine;
            if (!partialLineTruncated) {
              const tail = textChunk.slice(searchStart, nlIdx);
              const remain = MAX_SINGLE_LINE_CHARS - lineStr.length;
              if (tail.length <= remain) {
                lineStr += tail;
              } else {
                lineStr += tail.slice(0, Math.max(0, remain));
                partialLineTruncated = true;
              }
            }
            const completed = stripTrailingCr(lineStr);
            const suffix = partialLineTruncated
              ? " ... [single line exceeded 128 KB; truncated to prevent OOM]"
              : "";
            slicedLines.push(`${currentLineNum}| ${completed}${suffix}`);
            partialLine = "";
            partialLineTruncated = false;
          } else {
            partialLine = "";
            partialLineTruncated = false;
          }

          currentLineNum += 1;
          searchStart = nlIdx + 1;

          // Early exit on large files (> 512 KB) right after capturing the requested window!
          if (!exactTotalLinesRequired && currentLineNum > targetEndLine) {
            return true;
          }
        }
        return false;
      };

      const initialSlice = hasBom ? firstSlice.subarray(3) : firstSlice;
      if (initialSlice.length > 0) {
        lastByteWasLf = initialSlice[initialSlice.length - 1] === 0x0a;
      }
      let stoppedEarly = processTextChunk(decoder.write(initialSlice));

      while (!stoppedEarly && filePos < fileSize) {
        if (ctx.signal?.aborted) {
          return { content: "Read aborted.", isError: true };
        }
        const toRead = Math.min(STREAM_CHUNK_BYTES, fileSize - filePos);
        const { bytesRead } = await handle.read(chunkBuf, 0, toRead, filePos);
        if (bytesRead === 0) break;
        filePos += bytesRead;
        const sub = chunkBuf.subarray(0, bytesRead);
        lastByteWasLf = sub[bytesRead - 1] === 0x0a;

        if (!exactTotalLinesRequired && currentLineNum > targetEndLine) {
          stoppedEarly = true;
          break;
        }

        // Fast-path byte counting once past targetEndLine on <= 512 KB files
        if (currentLineNum > targetEndLine) {
          let idx = sub.indexOf(0x0a);
          while (idx !== -1) {
            currentLineNum += 1;
            idx = sub.indexOf(0x0a, idx + 1);
          }
        } else {
          stoppedEarly = processTextChunk(decoder.write(sub));
        }
      }

      if (!stoppedEarly) {
        exactEofReached = true;
        const flushed = decoder.end();
        if (flushed.length > 0) {
          processTextChunk(flushed);
        }
        if (!lastByteWasLf) {
          if (currentLineNum >= offset && currentLineNum <= targetEndLine) {
            slicedLines.push(`${currentLineNum}| ${stripTrailingCr(partialLine)}`);
          }
        } else {
          currentLineNum -= 1;
        }
      }

      const totalLines = exactEofReached
        ? Math.max(0, currentLineNum)
        : Math.max(
            targetEndLine + 1,
            Math.round((fileSize / Math.max(1, filePos)) * Math.max(1, currentLineNum - 1)),
          );

      if (exactEofReached && offset > totalLines) {
        return {
          content: `Offset ${offset} exceeds file length (${totalLines} lines in ${displayPath}).`,
          isError: false,
          metadata: { path: resolvedPath, totalLines, offset, limit },
        };
      }

      const actualEndLine = offset + slicedLines.length - 1;
      let rangeNote = "";
      if (exactEofReached) {
        const remaining = totalLines - actualEndLine;
        if (offset > 1 || remaining > 0) {
          rangeNote = `\n[showing lines ${offset}-${actualEndLine} of ${totalLines}${remaining > 0 ? `; ${remaining} more lines (use offset=${actualEndLine + 1})` : ""}]`;
        }
      } else {
        rangeNote = `\n[showing lines ${offset}-${actualEndLine} of ~${totalLines} (${fileSize} bytes); more lines available (use offset=${actualEndLine + 1})]`;
      }

      const formatted = `${slicedLines.join("\n")}${rangeNote}`;
      const budgeted = truncateToolOutput(formatted, {
        ...ctx.outputBudget,
        spillPrefix: "read",
      });

      return {
        content: budgeted.text,
        isError: false,
        truncated: budgeted.truncated,
        ...(budgeted.spillPath !== undefined ? { spillPath: budgeted.spillPath } : {}),
        metadata: {
          path: resolvedPath,
          totalLines,
          exactLineCount: exactEofReached,
          startLine: offset,
          endLine: actualEndLine,
          hasBom,
          bytes: fileSize,
        },
      };
    } finally {
      await handle.close();
    }
  },
};
