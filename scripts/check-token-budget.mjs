#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MAX_BASE_TOKENS = 1000;
const EXPECTED_CORE_TOOLS = ["read", "write", "edit", "bash"];

/**
 * Independent conservative token estimator (ASCII/code/CJK) used to cross-check
 * `@zenshi/core`'s own `measureBasePromptBudget()` report.
 * @param {string} text
 */
function conservativeEstimateTokens(text) {
  let cjkChars = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f)
    ) {
      cjkChars += 1;
    }
  }
  const nonCjk = text.length - cjkChars;
  return Math.ceil(nonCjk / 3.6 + cjkChars * 1.5);
}

async function main() {
  const coreDistEntry = path.join(ROOT_DIR, "packages", "core", "dist", "index.js");

  if (!fs.existsSync(coreDistEntry)) {
    console.error(
      `[check-token-budget] FAILED: ${coreDistEntry} does not exist. Run "pnpm.cmd build" first so the real @zenshi/core exports are verified.`,
    );
    process.exit(1);
  }

  const coreMod = await import(pathToFileURL(coreDistEntry).href);

  if (typeof coreMod.measureBasePromptBudget !== "function") {
    console.error("[check-token-budget] FAILED: @zenshi/core must export measureBasePromptBudget().");
    process.exit(1);
  }
  if (typeof coreMod.BASE_SYSTEM_PROMPT !== "string" || !Array.isArray(coreMod.CORE_TOOL_SCHEMAS)) {
    console.error(
      "[check-token-budget] FAILED: @zenshi/core must export BASE_SYSTEM_PROMPT and CORE_TOOL_SCHEMAS.",
    );
    process.exit(1);
  }

  const toolNames = coreMod.CORE_TOOL_SCHEMAS.map((t) => t?.name);
  if (
    toolNames.length !== EXPECTED_CORE_TOOLS.length ||
    EXPECTED_CORE_TOOLS.some((name, idx) => toolNames[idx] !== name)
  ) {
    console.error(
      `[check-token-budget] FAILED: expected strictly 4 core tools [${EXPECTED_CORE_TOOLS.join(", ")}], got [${toolNames.join(", ")}].`,
    );
    process.exit(1);
  }

  const report = coreMod.measureBasePromptBudget();
  const reportedTotal = Number(report?.totalTokens ?? NaN);
  const serialized = `${coreMod.BASE_SYSTEM_PROMPT}\n${JSON.stringify(coreMod.CORE_TOOL_SCHEMAS)}`;
  const crossCheckTotal = conservativeEstimateTokens(serialized);

  if (!Number.isFinite(reportedTotal) || reportedTotal <= 0) {
    console.error("[check-token-budget] FAILED: measureBasePromptBudget() returned invalid totalTokens.");
    process.exit(1);
  }

  if (reportedTotal >= MAX_BASE_TOKENS || crossCheckTotal >= MAX_BASE_TOKENS || report.withinBudget !== true) {
    console.error(
      `[check-token-budget] FAILED: base prompt + 4 core tools = ${reportedTotal} tokens (cross-check: ${crossCheckTotal}, limit: < ${MAX_BASE_TOKENS}).`,
    );
    process.exit(1);
  }

  // Verify prefix determinism invariant across repeated builds
  if (typeof coreMod.buildStablePromptPrefix === "function") {
    const p1 = coreMod.buildStablePromptPrefix({ cwd: "/workspace", platform: "win32" });
    const p2 = coreMod.buildStablePromptPrefix({ cwd: "/workspace", platform: "win32" });
    if (!p1?.prefixHash || p1.prefixHash !== p2.prefixHash || Buffer.compare(p1.canonicalBytes, p2.canonicalBytes) !== 0) {
      console.error("[check-token-budget] FAILED: buildStablePromptPrefix() is not byte-identical across calls.");
      process.exit(1);
    }
  }

  console.log(
    `[check-token-budget] PASS: base prompt (${report.systemPromptTokens} tok, ${report.systemPromptBytes} B) + 4 core tools [${toolNames.join(",")}] (${report.toolSchemasTokens} tok, ${report.toolSchemasBytes} B) = ${reportedTotal} tokens (cross-check: ${crossCheckTotal} < ${MAX_BASE_TOKENS}).`,
  );
}

main().catch((err) => {
  console.error("[check-token-budget] ERROR:", err);
  process.exit(1);
});
