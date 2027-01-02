import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import type { WorkspaceFileDocument, WorkspaceTextFormat } from "../shared/contracts.js";

export const TEXT_LIMIT = 1536 * 1024;
export const INLINE_IMAGE_LIMIT = 4 * 1024 * 1024;

// A directory rename preserves the underlying file identity. Include the bytes as
// timestamps alone cannot distinguish same-size writes on coarse filesystems.
export function fileRevision(st: Stats, bytes: Buffer): string {
  return `${st.dev}:${st.ino}:${st.mtimeMs}:${createHash("sha256").update(bytes).digest("hex")}`;
}

const bom = {
  utf8: Buffer.alloc(0),
  utf8bom: Buffer.from([0xef, 0xbb, 0xbf]),
  utf16le: Buffer.from([0xff, 0xfe]),
  utf16be: Buffer.from([0xfe, 0xff]),
};

type DecodedText = Pick<WorkspaceFileDocument, "content" | "isBinary" | "format" | "readOnlyReason">;
const binary = { content: "", isBinary: true };

export function decodeWorkspaceText(bytes: Buffer, truncated: boolean): DecodedText {
  const encoding = (["utf8bom", "utf16le", "utf16be"] as const).find((key) =>
    bytes.subarray(0, bom[key].length).equals(bom[key]),
  ) ?? "utf8";
  const utf16 = encoding === "utf16le" || encoding === "utf16be";
  if (!utf16 && bytes.includes(0)) return binary;
  const payload = bytes.subarray(bom[encoding].length);
  const decode = (codec: string): string => new TextDecoder(codec, { fatal: true, ignoreBOM: true })
    .decode(payload, { stream: truncated });
  let content: string;
  try {
    content = decode(utf16 ? (encoding === "utf16le" ? "utf-16le" : "utf-16be") : "utf-8");
  } catch {
    // A successful legacy decode is only a preview, never proof of the source charset.
    if (encoding === "utf8") {
      try {
        return { content: decode("gb18030"), isBinary: false, readOnlyReason: "gbk" };
      } catch { /* Unsupported or malformed input. */ }
    }
    return { content: "", isBinary: false, readOnlyReason: "encoding" };
  }
  if (content.includes("\0")) return binary;
  const eol = content.match(/\r\n|\r|\n/)?.[0] as WorkspaceTextFormat["eol"] | undefined;
  // Textarea values collapse every newline to LF. Never silently convert a mixed file.
  if (eol && /[\r\n]/.test(content.replaceAll(eol, ""))) {
    return { content, isBinary: false, readOnlyReason: "mixedEol" };
  }
  return { content, isBinary: false, format: { encoding, eol: eol ?? "\n" } };
}

export function encodeWorkspaceText(content: string, format: WorkspaceTextFormat): Buffer | null {
  const { encoding, eol } = format;
  if (!Object.hasOwn(bom, encoding) || !["\n", "\r\n", "\r"].includes(eol)) return null;
  if (content.includes("\0") || /[\uD800-\uDFFF]/u.test(content)) return null;
  // A leading U+FEFF would become a BOM and disappear on the next read.
  if (encoding === "utf8" && content.startsWith("\uFEFF")) return null;
  const text = content.replace(/\r\n?|\n/g, eol);
  const utf16 = encoding === "utf16le" || encoding === "utf16be";
  const bytes = Buffer.from(text, utf16 ? "utf16le" : "utf8");
  if (encoding === "utf16be") bytes.swap16();
  return Buffer.concat([bom[encoding], bytes]);
}
