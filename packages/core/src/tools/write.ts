import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { countLines } from "../output-budget.js";
import { buildCompactUnifiedDiff } from "./edit.js";
import { withFileMutationQueue } from "./file-lock.js";
import type { CoreTool, ToolExecutionContext, ToolResult, ToolSchema } from "./types.js";

const MAX_WRITE_DIFF_PREVIEW_BYTES = 256 * 1024;
const MAX_WRITE_DIFF_LINES = 140;

function capUnifiedDiffLines(rawDiff: string): string {
  const lines = rawDiff.split("\n");
  if (lines.length <= MAX_WRITE_DIFF_LINES) {
    return rawDiff;
  }
  const omitted = lines.length - MAX_WRITE_DIFF_LINES;
  return `${lines.slice(0, MAX_WRITE_DIFF_LINES).join("\n")}\n... (+${omitted} more diff lines)`;
}

interface WriteArgs extends Record<string, unknown> {
  path: string;
  content: string;
}

/**
 * Write UTF-8 text atomically via a sibling temporary file + rename, falling
 * back to direct write if rename fails on locked filesystems.
 */
export async function atomicWriteUtf8(resolvedPath: string, content: string): Promise<void> {
  const dir = path.dirname(resolvedPath);
  await fs.mkdir(dir, { recursive: true });

  const suffix = crypto.randomBytes(6).toString("hex");
  const tempPath = path.join(dir, `.zenshi-write-${process.pid}-${suffix}.tmp`);
  try {
    await fs.writeFile(tempPath, content, "utf8");
    try {
      await fs.rename(tempPath, resolvedPath);
    } catch {
      // Fallback for Windows handles or cross-device quirks
      await fs.writeFile(resolvedPath, content, "utf8");
      await fs.unlink(tempPath).catch(() => undefined);
    }
  } catch (err) {
    await fs.unlink(tempPath).catch(() => undefined);
    throw err;
  }
}

export const WRITE_TOOL_SCHEMA: ToolSchema = {
  name: "write",
  description: "Create or overwrite a UTF-8 file, creating parent directories if needed.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "Target file path." },
      content: { type: "string", description: "Complete UTF-8 file content." },
    },
    required: ["path", "content"],
    additionalProperties: false,
  },
};

export const writeTool: CoreTool<WriteArgs> = {
  schema: WRITE_TOOL_SCHEMA,
  concurrency: "sequential",
  isReadOnly: false,

  async execute(args: WriteArgs, ctx: ToolExecutionContext): Promise<ToolResult> {
    if (ctx.signal?.aborted) {
      return { content: "Write aborted.", isError: true };
    }
    if (typeof args.path !== "string" || args.path.trim().length === 0) {
      return { content: "Invalid argument: 'path' must be a non-empty string.", isError: true };
    }
    if (typeof args.content !== "string") {
      return { content: "Invalid argument: 'content' must be a string.", isError: true };
    }

    const resolvedPath = path.resolve(ctx.cwd, args.path);
    const displayPath = path.relative(ctx.cwd, resolvedPath) || path.basename(resolvedPath);

    return await withFileMutationQueue(resolvedPath, async () => {
      let existed = false;
      let previousContentLf: string | null = null;
      try {
        const stat = await fs.stat(resolvedPath);
        if (stat.isDirectory()) {
          return { content: `Cannot write to directory: ${displayPath}`, isError: true };
        }
        existed = true;
        if (stat.size <= MAX_WRITE_DIFF_PREVIEW_BYTES) {
          const prevRaw = await fs.readFile(resolvedPath, "utf8").catch(() => null);
          if (prevRaw !== null && !prevRaw.includes("\u0000")) {
            previousContentLf = prevRaw.replace(/\r\n/g, "\n");
          }
        }
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== "ENOENT") {
          const msg = err instanceof Error ? err.message : String(err);
          return { content: `Cannot access "${displayPath}": ${msg}`, isError: true };
        }
      }

      try {
        await atomicWriteUtf8(resolvedPath, args.content);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { content: `Failed to write "${displayPath}": ${msg}`, isError: true };
      }

      const bytes = Buffer.byteLength(args.content, "utf8");
      const lines = countLines(args.content);
      const verb = existed ? "Overwrote" : "Created";

      let diff: string | undefined;
      if (bytes <= MAX_WRITE_DIFF_PREVIEW_BYTES && !args.content.includes("\u0000")) {
        const nextLf = args.content.replace(/\r\n/g, "\n");
        const normDisplay = displayPath.replace(/\\/g, "/");
        if (!existed) {
          const rawDiff = buildCompactUnifiedDiff(normDisplay, "", nextLf);
          diff = capUnifiedDiffLines(rawDiff.replace(`--- a/${normDisplay}`, "--- /dev/null"));
        } else if (previousContentLf !== null && previousContentLf !== nextLf) {
          diff = capUnifiedDiffLines(buildCompactUnifiedDiff(normDisplay, previousContentLf, nextLf));
        }
      }

      return {
        content: `${verb} ${displayPath} (${bytes} bytes, ${lines} lines).`,
        isError: false,
        metadata: {
          path: resolvedPath,
          existed,
          bytes,
          lines,
          ...(diff !== undefined ? { diff } : {}),
        },
      };
    });
  },
};
