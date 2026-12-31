import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";

export const MEDIA_VIEW_PROTOCOL = "zenshi-media" as const;

export const ALLOWED_MEDIA_EXTS = new Set([
  ".png",
  ".apng",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".svg",
  ".ico",
  ".avif",
  ".bmp",
  ".mp4",
  ".webm",
  ".mov",
  ".m4v",
  ".ogv",
]);

const MEDIA_MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".webm": "video/webm",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".ogv": "video/ogg",
  ".ogg": "audio/ogg",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".flac": "audio/flac",
  ".aac": "audio/aac",
  ".png": "image/png",
  ".apng": "image/apng",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
};

export function getMediaMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MEDIA_MIME_BY_EXT[ext] ?? "application/octet-stream";
}

export type ParsedByteRange =
  | { readonly status: 200 }
  | { readonly status: 206; readonly start: number; readonly end: number }
  | { readonly status: 416 };

/**
 * Parse a single HTTP `Range: bytes=start-end` header against a file of `total` bytes.
 */
export function parseByteRange(rangeHeader: string | null, total: number): ParsedByteRange {
  if (!rangeHeader || !rangeHeader.trim()) {
    return { status: 200 };
  }
  if (!Number.isFinite(total) || total <= 0) {
    return { status: 416 };
  }
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) {
    return { status: 416 };
  }
  const rawStart = match[1] ?? "";
  const rawEnd = match[2] ?? "";
  if (!rawStart && !rawEnd) {
    return { status: 416 };
  }

  let start: number;
  let end: number;

  if (!rawStart) {
    // Suffix byte range: bytes=-N (last N bytes)
    const suffixLength = Number.parseInt(rawEnd, 10);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
      return { status: 416 };
    }
    start = Math.max(0, total - suffixLength);
    end = total - 1;
  } else {
    start = Number.parseInt(rawStart, 10);
    end = rawEnd ? Number.parseInt(rawEnd, 10) : total - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total) {
      return { status: 416 };
    }
    if (end >= total) {
      end = total - 1;
    }
    if (end < start) {
      return { status: 416 };
    }
  }

  return { status: 206, start, end };
}

/**
 * Serve a local media file for `zenshi-media://local/file?path=...` with proper
 * MIME type and HTTP `200` / `206 Partial Content` / `416 Range Not Satisfiable` streaming.
 */
export async function serveLocalMediaRequest(request: Request): Promise<Response> {
  try {
    const u = new URL(request.url);
    const rawTarget = u.searchParams.get("path");
    if (!rawTarget || !path.isAbsolute(rawTarget)) {
      return new Response("Forbidden", { status: 403 });
    }
    const resolved = path.resolve(rawTarget);
    const ext = path.extname(resolved).toLowerCase();
    if (!ALLOWED_MEDIA_EXTS.has(ext)) {
      return new Response("Not Found", { status: 404 });
    }

    let st: fs.Stats;
    try {
      st = await fs.promises.stat(resolved);
    } catch {
      return new Response("Not Found", { status: 404 });
    }
    if (!st.isFile()) {
      return new Response("Not Found", { status: 404 });
    }

    const total = st.size;
    const contentType = getMediaMimeType(resolved);
    const rangeHeader = request.headers.get("range");
    const parsedRange = parseByteRange(rangeHeader, total);

    if (parsedRange.status === 416) {
      return new Response(null, {
        status: 416,
        headers: {
          "Accept-Ranges": "bytes",
          "Content-Range": `bytes */${total}`,
          "Cache-Control": "no-store",
        },
      });
    }

    if (parsedRange.status === 206) {
      const { start, end } = parsedRange;
      const chunkLength = end - start + 1;
      const stream = fs.createReadStream(resolved, { start, end });
      return new Response(Readable.toWeb(stream) as unknown as BodyInit, {
        status: 206,
        headers: {
          "Content-Type": contentType,
          "Accept-Ranges": "bytes",
          "Content-Range": `bytes ${start}-${end}/${total}`,
          "Content-Length": String(chunkLength),
          "Cache-Control": "no-store",
        },
      });
    }

    const body: BodyInit =
      total === 0
        ? new Uint8Array(0)
        : (Readable.toWeb(fs.createReadStream(resolved)) as unknown as BodyInit);
    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Accept-Ranges": "bytes",
        "Content-Length": String(total),
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return new Response("Bad Request", { status: 400 });
  }
}
