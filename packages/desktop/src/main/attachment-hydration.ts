import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ConversationAttachment } from "../shared/contracts.js";

export const MAX_INLINE_TEXT_ATTACHMENT_CHARS = 200_000;
export const SPILL_HEAD_CHARS = 140_000;
export const SPILL_TAIL_CHARS = 40_000;
export const MAX_EXTERNAL_FILE_INLINE_BYTES = 512 * 1024;
export const MAX_MENTION_FILE_INLINE_CHARS = 48_000;

export const ATTACHMENT_IMAGE_MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

export interface ExtractAttachmentsOptions {
  readonly sessionsDir?: string;
  readonly sessionId?: string;
}

function sanitizePathSegment(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "");
  return cleaned.length > 0 ? cleaned.slice(0, 64) : "default";
}

function isProbablyBinaryBuffer(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 8192);
  for (let i = 0; i < sampleLen; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function spillLargeTextToDisk(
  fullText: string,
  options?: ExtractAttachmentsOptions,
): string | null {
  try {
    const baseDir = options?.sessionsDir
      ? path.join(options.sessionsDir, "attachments")
      : path.join(os.tmpdir(), "zenshi-attachments");
    const safeSession = sanitizePathSegment(options?.sessionId ?? "session");
    const targetDir = path.join(baseDir, safeSession);
    fs.mkdirSync(targetDir, { recursive: true });
    const hash8 = crypto.createHash("sha256").update(fullText, "utf8").digest("hex").slice(0, 8);
    const savedPath = path.join(targetDir, `paste-${hash8}.txt`);
    fs.writeFileSync(savedPath, fullText, "utf8");
    return savedPath;
  } catch {
    return null;
  }
}

function readLargeFileHeadTailPreview(
  filePath: string,
  fileSizeBytes: number,
): { readonly head: string; readonly tail: string } | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, "r");
    const headBytes = Math.min(fileSizeBytes, 160 * 1024);
    const headBuf = Buffer.alloc(headBytes);
    const headRead = fs.readSync(fd, headBuf, 0, headBytes, 0);
    const headSlice = headBuf.subarray(0, headRead);
    if (isProbablyBinaryBuffer(headSlice)) {
      return null;
    }
    const headText = headSlice.toString("utf8").slice(0, SPILL_HEAD_CHARS);

    const tailBytes = Math.min(Math.max(0, fileSizeBytes - headRead), 48 * 1024);
    let tailText = "";
    if (tailBytes > 0) {
      const tailBuf = Buffer.alloc(tailBytes);
      const tailOffset = Math.max(0, fileSizeBytes - tailBytes);
      const tailRead = fs.readSync(fd, tailBuf, 0, tailBytes, tailOffset);
      tailText = tailBuf.subarray(0, tailRead).toString("utf8").slice(-SPILL_TAIL_CHARS);
    }
    return { head: headText, tail: tailText };
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close error
      }
    }
  }
}

export function extractMultimodalAttachments(
  attachments: readonly ConversationAttachment[] | undefined,
  options?: ExtractAttachmentsOptions,
): {
  readonly images: readonly { readonly mimeType: string; readonly base64: string }[];
  readonly textContextSuffix: string;
} {
  if (!attachments || attachments.length === 0) {
    return { images: [], textContextSuffix: "" };
  }

  const images: { readonly mimeType: string; readonly base64: string }[] = [];
  const textBlocks: string[] = [];

  for (const att of attachments) {
    if (att.previewDataUrl && att.previewDataUrl.startsWith("data:image/")) {
      const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s.exec(att.previewDataUrl);
      if (match && match[1] && match[2]) {
        images.push({ mimeType: match[1], base64: match[2].trim() });
        continue;
      }
    }

    if (att.textContent && att.textContent.length > 0) {
      const pathHint = att.path ? ` (${att.path})` : "";
      if (att.textContent.length <= MAX_INLINE_TEXT_ATTACHMENT_CHARS) {
        textBlocks.push(
          `[Attached File: ${att.name}${pathHint}]\n\`\`\`\n${att.textContent}\n\`\`\``,
        );
      } else {
        const lines = att.textContent.split(/\r?\n/).length;
        const kb = (Buffer.byteLength(att.textContent, "utf8") / 1024).toFixed(1);
        const savedPath = spillLargeTextToDisk(att.textContent, options) ?? att.path ?? "(disk write unavailable)";
        const head = att.textContent.slice(0, SPILL_HEAD_CHARS);
        const tail = att.textContent.slice(-SPILL_TAIL_CHARS);
        const banner = `[Content truncated for inline display: total ${lines} lines (${kb} KB). Full untruncated content saved to: ${savedPath}. Use the read tool with offset/limit to inspect any omitted section.]`;
        textBlocks.push(
          `[Attached File: ${att.name}${pathHint}]\n${banner}\n\`\`\`\n${head}\n\n... [omitted middle section — see ${savedPath}] ...\n\n${tail}\n\`\`\``,
        );
      }
      continue;
    }

    if (att.path && fs.existsSync(att.path)) {
      const absPath = path.resolve(att.path);
      const ext = path.extname(absPath).toLowerCase();
      const imageMime = att.mimeType?.startsWith("image/")
        ? att.mimeType
        : ATTACHMENT_IMAGE_MIME_BY_EXT[ext];
      try {
        const st = fs.statSync(absPath);
        if (imageMime && st.isFile() && st.size <= 10 * 1024 * 1024) {
          images.push({
            mimeType: imageMime,
            base64: fs.readFileSync(absPath).toString("base64"),
          });
          continue;
        }
        if (st.isDirectory()) {
          const entries = fs
            .readdirSync(absPath, { withFileTypes: true })
            .slice(0, 80)
            .map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
          textBlocks.push(`[Attached Folder: ${att.name} (${absPath})]\n${entries.join(", ")}`);
          continue;
        }
        if (st.isFile()) {
          const sizeKb = (st.size / 1024).toFixed(1);
          if (st.size <= MAX_EXTERNAL_FILE_INLINE_BYTES) {
            const rawBuf = fs.readFileSync(absPath);
            if (!isProbablyBinaryBuffer(rawBuf)) {
              const fullText = rawBuf.toString("utf8");
              if (fullText.length <= MAX_INLINE_TEXT_ATTACHMENT_CHARS) {
                textBlocks.push(
                  `[Attached File: ${att.name} (${absPath})]\n\`\`\`\n${fullText}\n\`\`\``,
                );
              } else {
                const head = fullText.slice(0, SPILL_HEAD_CHARS);
                const tail = fullText.slice(-SPILL_TAIL_CHARS);
                textBlocks.push(
                  `[Attached File: ${att.name} (${absPath}, ${sizeKb} KB) — full file on disk; use read tool with offset/limit to read full contents]\n\`\`\`\n${head}\n\n... [omitted middle section — see ${absPath}] ...\n\n${tail}\n\`\`\``,
                );
              }
              continue;
            }
          } else {
            const preview = readLargeFileHeadTailPreview(absPath, st.size);
            if (preview) {
              textBlocks.push(
                `[Attached File: ${att.name} (${absPath}, ${sizeKb} KB) — full file on disk; use read tool with offset/limit to read full contents]\n\`\`\`\n${preview.head}\n\n... [omitted middle section — see ${absPath}] ...\n\n${preview.tail}\n\`\`\``,
              );
              continue;
            }
          }
          // Non-text or unreadable large file: never silently drop!
          textBlocks.push(
            `[Attached File: ${att.name} (${absPath}, ${sizeKb} KB) — full file on disk; use read tool with offset/limit to read full contents]`,
          );
        }
      } catch {
        textBlocks.push(
          `[Attached File: ${att.name} (${absPath}) — file reference attached; use read tool to inspect]`,
        );
      }
    }
  }

  return {
    images,
    textContextSuffix: textBlocks.join("\n\n"),
  };
}
