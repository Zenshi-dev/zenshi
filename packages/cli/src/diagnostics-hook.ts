import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import vm from "node:vm";
import type { ToolGuard } from "@zenshi/core";

const MAX_PREVIEW_DIFF_LINES = 160;
const MAX_DIAGNOSTIC_ITEMS = 6;

interface TsDiagnosticLike {
  readonly code: number;
  readonly messageText: string | { readonly messageText: string };
  readonly file?: {
    getLineAndCharacterOfPosition(pos: number): { readonly line: number; readonly character: number };
  };
  readonly start?: number;
}

interface TypeScriptCompilerLike {
  readonly ScriptTarget: { readonly ESNext: number };
  readonly ModuleKind: { readonly ESNext: number };
  readonly JsxEmit: { readonly ReactJSX: number };
  transpileModule(
    input: string,
    options: {
      readonly fileName: string;
      readonly reportDiagnostics: boolean;
      readonly compilerOptions: Record<string, unknown>;
    },
  ): { readonly diagnostics?: readonly TsDiagnosticLike[] };
  flattenDiagnosticMessageText?(msg: unknown, newLine: string): string;
}

let cachedTsModule: TypeScriptCompilerLike | null | undefined;

function getTypeScriptCompiler(cwd: string): TypeScriptCompilerLike | null {
  if (cachedTsModule !== undefined) return cachedTsModule;
  const searchAnchors = [
    path.join(cwd, "package.json"),
    import.meta.url,
  ];
  for (const anchor of searchAnchors) {
    try {
      const req = createRequire(anchor);
      const tsMod = req("typescript") as TypeScriptCompilerLike;
      if (tsMod && typeof tsMod.transpileModule === "function") {
        cachedTsModule = tsMod;
        return tsMod;
      }
    } catch {
      // Fall through to next resolution anchor
    }
  }
  cachedTsModule = null;
  return null;
}

/**
 * Compute a concise unified diff preview BEFORE `write` or `edit` touches disk,
 * powering human-in-the-loop pre-apply visual diff cards in Desktop & CLI.
 */
export function buildPreApplyUnifiedDiff(
  cwd: string,
  toolName: string,
  args: Readonly<Record<string, unknown>>,
): string | undefined {
  if (toolName !== "write" && toolName !== "edit") return undefined;
  const rawPath = typeof args["path"] === "string" ? args["path"].trim() : "";
  if (!rawPath) return undefined;

  const absPath = path.resolve(cwd, rawPath);
  const relPath = path.relative(cwd, absPath).replace(/\\/g, "/") || path.basename(absPath);

  let beforeText = "";
  let existed = false;
  try {
    if (fs.existsSync(absPath) && fs.statSync(absPath).isFile()) {
      const stat = fs.statSync(absPath);
      if (stat.size <= 512 * 1024) {
        beforeText = fs.readFileSync(absPath, "utf8");
        existed = true;
      }
    }
  } catch {
    // Proceed with empty baseline if unreadable
  }

  let afterText: string | undefined;
  if (toolName === "write" && typeof args["content"] === "string") {
    afterText = args["content"];
  } else if (toolName === "edit") {
    if (
      typeof args["oldText"] === "string" &&
      typeof args["newText"] === "string" &&
      beforeText.includes(args["oldText"])
    ) {
      afterText = args["replaceAll"]
        ? beforeText.split(args["oldText"]).join(args["newText"])
        : beforeText.replace(args["oldText"], args["newText"]);
    } else if (Array.isArray(args["edits"])) {
      let working = beforeText;
      for (const item of args["edits"]) {
        if (
          typeof item === "object" &&
          item !== null &&
          typeof (item as Record<string, unknown>)["oldText"] === "string" &&
          typeof (item as Record<string, unknown>)["newText"] === "string"
        ) {
          const oldT = (item as Record<string, unknown>)["oldText"] as string;
          const newT = (item as Record<string, unknown>)["newText"] as string;
          if (working.includes(oldT)) {
            working = working.replace(oldT, newT);
          }
        }
      }
      afterText = working;
    }
  }

  if (afterText === undefined || afterText === beforeText) return undefined;
  return renderCompactLineDiff(relPath, existed ? beforeText : null, afterText);
}

function renderCompactLineDiff(
  relPath: string,
  beforeText: string | null,
  afterText: string,
): string {
  const beforeLines = beforeText === null ? [] : beforeText.replace(/\r\n/g, "\n").split("\n");
  const afterLines = afterText.replace(/\r\n/g, "\n").split("\n");

  const header = [
    beforeText === null ? "--- /dev/null" : `--- a/${relPath}`,
    `+++ b/${relPath}`,
  ];

  if (beforeText === null) {
    const body = afterLines.slice(0, MAX_PREVIEW_DIFF_LINES).map((l) => `+${l}`);
    if (afterLines.length > MAX_PREVIEW_DIFF_LINES) {
      body.push(`+... (${afterLines.length - MAX_PREVIEW_DIFF_LINES} more lines)`);
    }
    return [...header, `@@ -0,0 +1,${afterLines.length} @@`, ...body].join("\n");
  }

  // Fast prefix/suffix trim for immediate O(N) hunk windowing
  let prefix = 0;
  while (
    prefix < beforeLines.length &&
    prefix < afterLines.length &&
    beforeLines[prefix] === afterLines[prefix]
  ) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    beforeLines.length - 1 - suffix >= prefix &&
    afterLines.length - 1 - suffix >= prefix &&
    beforeLines[beforeLines.length - 1 - suffix] === afterLines[afterLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const ctxStart = Math.max(0, prefix - 3);
  const oldEnd = Math.min(beforeLines.length, beforeLines.length - suffix + 3);
  const newEnd = Math.min(afterLines.length, afterLines.length - suffix + 3);

  const lines: string[] = [];
  for (let i = ctxStart; i < prefix; i += 1) {
    lines.push(` ${beforeLines[i]!}`);
  }
  for (let i = prefix; i < beforeLines.length - suffix; i += 1) {
    lines.push(`-${beforeLines[i]!}`);
  }
  for (let i = prefix; i < afterLines.length - suffix; i += 1) {
    lines.push(`+${afterLines[i]!}`);
  }
  for (let i = afterLines.length - suffix; i < newEnd; i += 1) {
    lines.push(` ${afterLines[i]!}`);
  }

  const clipped =
    lines.length > MAX_PREVIEW_DIFF_LINES
      ? [...lines.slice(0, MAX_PREVIEW_DIFF_LINES), ` ... (${lines.length - MAX_PREVIEW_DIFF_LINES} more diff lines)`]
      : lines;

  const oldCount = Math.max(0, oldEnd - ctxStart);
  const newCount = Math.max(0, newEnd - ctxStart);
  return [...header, `@@ -${ctxStart + 1},${oldCount} +${ctxStart + 1},${newCount} @@`, ...clipped].join("\n");
}

/**
 * Inspect a mutated file in-process (< 10ms) for immediate syntax errors
 * (`.json`, `.js`/`.mjs`/`.cjs`, `.ts`/`.tsx`).
 */
export function checkFileSyntaxDiagnostics(filePath: string, cwd: string): readonly string[] {
  try {
    if (!fs.existsSync(filePath)) return [];
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size > 512 * 1024) return [];

    const ext = path.extname(filePath).toLowerCase();
    const rel = path.relative(cwd, filePath).replace(/\\/g, "/") || path.basename(filePath);

    if (ext === ".json") {
      const content = fs.readFileSync(filePath, "utf8");
      try {
        JSON.parse(content);
        return [];
      } catch (err) {
        return [`${rel}: JSON syntax error — ${err instanceof Error ? err.message : String(err)}`];
      }
    }

    if (ext === ".cjs") {
      const content = fs.readFileSync(filePath, "utf8");
      try {
        new vm.Script(content, { filename: rel });
        return [];
      } catch (err) {
        const firstLine = (err instanceof Error ? err.stack ?? err.message : String(err))
          .split(/\r?\n/)
          .slice(0, 3)
          .join(" | ");
        return [`${rel}: ${firstLine}`];
      }
    }

    if (ext === ".ts" || ext === ".tsx" || ext === ".mts" || ext === ".cts" || ext === ".js" || ext === ".mjs" || ext === ".jsx") {
      const tsMod = getTypeScriptCompiler(cwd);
      if (!tsMod) return [];
      const content = fs.readFileSync(filePath, "utf8");
      const out = tsMod.transpileModule(content, {
        fileName: filePath,
        reportDiagnostics: true,
        compilerOptions: {
          target: tsMod.ScriptTarget.ESNext,
          module: tsMod.ModuleKind.ESNext,
          ...(ext.endsWith("x") ? { jsx: tsMod.JsxEmit.ReactJSX } : {}),
        },
      });
      const diags = out.diagnostics ?? [];
      if (diags.length === 0) return [];

      return diags.slice(0, MAX_DIAGNOSTIC_ITEMS).map((d) => {
        const loc =
          d.file && typeof d.start === "number"
            ? d.file.getLineAndCharacterOfPosition(d.start)
            : null;
        const posLabel = loc ? `:${loc.line + 1}:${loc.character + 1}` : "";
        const msg =
          typeof tsMod.flattenDiagnosticMessageText === "function"
            ? tsMod.flattenDiagnosticMessageText(d.messageText, " ")
            : typeof d.messageText === "string"
              ? d.messageText
              : d.messageText.messageText;
        return `${rel}${posLabel} [TS${d.code}]: ${msg}`;
      });
    }
  } catch {
    // Never fail a tool execution due to optional diagnostics probe
  }
  return [];
}

/**
 * Post-mutation `ToolGuard` that appends instant syntax/AST diagnostics onto
 * `write` and `edit` results so the model fixes broken edits immediately.
 */
export function createPostMutationDiagnosticsGuard(): ToolGuard {
  return {
    name: "post-mutation-syntax-diagnostics",
    afterToolCall(ctx) {
      if (ctx.result.isError || (ctx.toolName !== "write" && ctx.toolName !== "edit")) {
        return undefined;
      }
      const rawPath = typeof ctx.args["path"] === "string" ? ctx.args["path"].trim() : "";
      if (!rawPath) return undefined;
      const absPath = path.resolve(ctx.cwd, rawPath);
      const issues = checkFileSyntaxDiagnostics(absPath, ctx.cwd);
      if (issues.length === 0) return undefined;

      const block = `\n\n[Syntax Diagnostics — fix before continuing]\n${issues.map((i) => `- ${i}`).join("\n")}`;
      return {
        ...ctx.result,
        content: `${ctx.result.content}${block}`,
      };
    },
  };
}
