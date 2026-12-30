import fs from "node:fs";
import path from "node:path";
import { detectFileKind, RULE_MAP, scanFileContent } from "./rules.js";
import { parseDesignFrontmatter, validateDtcgTokens } from "./tokens-validator.js";
import type {
  DesignContractMetadata,
  FileLintInput,
  LintOptions,
  LintReport,
  LintViolation,
  SlopRuleId,
  TokensValidationResult,
} from "./types.js";

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  "coverage",
  ".next",
  ".vite",
]);

function walkUiFiles(rootDir: string, out: string[] = []): string[] {
  const entries = fs.readdirSync(rootDir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walkUiFiles(full, out);
    } else if (entry.isFile() && detectFileKind(entry.name) !== null) {
      out.push(full);
    }
  }
  return out;
}

function finalizeReport(
  filesScanned: number,
  violations: LintViolation[],
  tokensValidation?: TokensValidationResult,
  designMetadata?: DesignContractMetadata,
): LintReport {
  violations.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === "BLOCK" ? -1 : 1;
    if (a.file !== b.file) return a.file.localeCompare(b.file);
    if (a.line !== b.line) return a.line - b.line;
    return a.column - b.column;
  });

  let blockCount = 0;
  let warnCount = 0;
  for (const v of violations) {
    if (v.severity === "BLOCK") blockCount += 1;
    else warnCount += 1;
  }

  const passed = blockCount === 0;
  return {
    filesScanned,
    violations,
    blockCount,
    warnCount,
    passed,
    exitCode: passed ? 0 : 1,
    tokensValidation,
    designMetadata,
  };
}

/**
 * Lint a set of in-memory source files (`.tsx`, `.jsx`, `.html`, `.css`, `.ts`)
 * against all 20 static anti-slop rules, including project-level `L-A11Y-01`
 * reduced-motion verification.
 */
export function lintFiles(
  files: readonly FileLintInput[],
  options: LintOptions = {},
): LintReport {
  const violations: LintViolation[] = [];
  const enabled = options.enabledRules ? new Set<SlopRuleId>(options.enabledRules) : null;
  const a11y01Enabled = enabled === null || enabled.has("L-A11Y-01");

  let anyReducedMotion = false;
  let firstMotionFile: { filePath: string; content: string; index: number } | null = null;
  let scannedCount = 0;

  for (const input of files) {
    if (detectFileKind(input.filePath) === null) continue;
    scannedCount += 1;
    const summary = scanFileContent(input.filePath, input.content, options);
    violations.push(...summary.violations);
    if (summary.hasReducedMotion) {
      anyReducedMotion = true;
    }
    if (summary.hasMotionDeclarations && firstMotionFile === null) {
      firstMotionFile = {
        filePath: input.filePath,
        content: input.content,
        index: summary.firstMotionIndex,
      };
    }
  }

  if (a11y01Enabled && firstMotionFile !== null && !anyReducedMotion) {
    const def = RULE_MAP.get("L-A11Y-01")!;
    const upTo = firstMotionFile.content.slice(0, Math.max(0, firstMotionFile.index));
    const linesBefore = upTo.split(/\r?\n/);
    const line = linesBefore.length;
    const column = (linesBefore[linesBefore.length - 1]?.length ?? 0) + 1;
    violations.push({
      ruleId: "L-A11Y-01",
      severity: def.severity,
      file: firstMotionFile.filePath,
      line,
      column,
      message:
        "Animations or transitions are declared without any @media (prefers-reduced-motion: reduce) or motion-reduce: fallback.",
      remediation: def.remediation,
    });
  }

  return finalizeReport(scannedCount, violations);
}

/**
 * Convenience helper to lint a single in-memory UI file.
 */
export function lintSource(
  filePath: string,
  content: string,
  options: LintOptions = {},
): LintReport {
  return lintFiles([{ filePath, content }], options);
}

/**
 * Lint a target directory or single file on disk, optionally validating
 * `DESIGN.md` exemptions and W3C DTCG `tokens.json` + WCAG 2.2 contrast ratios.
 */
export function lintDirectory(targetPath: string, options: LintOptions = {}): LintReport {
  const resolvedTarget = path.resolve(targetPath);
  if (!fs.existsSync(resolvedTarget)) {
    throw new Error(`Target path does not exist: ${resolvedTarget}`);
  }

  const stat = fs.statSync(resolvedTarget);
  const baseDir = stat.isDirectory() ? resolvedTarget : path.dirname(resolvedTarget);

  // Load DESIGN.md frontmatter if explicitly provided or auto-discovered
  let designMetadata: DesignContractMetadata | undefined;
  const candidateDesignPath =
    options.designPath ??
    (options.skipAutoContracts ? undefined : path.join(baseDir, "DESIGN.md"));
  if (candidateDesignPath && fs.existsSync(candidateDesignPath)) {
    const md = fs.readFileSync(candidateDesignPath, "utf8");
    designMetadata = parseDesignFrontmatter(md);
  }

  const effectiveOptions: LintOptions = {
    ...options,
    allowVioletBrand: options.allowVioletBrand ?? designMetadata?.allowVioletBrand ?? false,
    monoStrict: options.monoStrict ?? designMetadata?.monoStrict ?? false,
  };

  // Collect UI source files
  const diskFiles = stat.isDirectory() ? walkUiFiles(resolvedTarget) : [resolvedTarget];
  const inputs: FileLintInput[] = [];
  for (const absPath of diskFiles) {
    if (detectFileKind(absPath) === null) continue;
    const rel = stat.isDirectory()
      ? path.relative(resolvedTarget, absPath).replace(/\\/g, "/")
      : path.basename(absPath);
    inputs.push({
      filePath: rel,
      content: fs.readFileSync(absPath, "utf8"),
    });
  }

  const baseReport = lintFiles(inputs, effectiveOptions);
  const violations: LintViolation[] = [...baseReport.violations];

  // Validate tokens.json if explicitly provided or auto-discovered
  let tokensValidation: TokensValidationResult | undefined;
  const candidateTokensPath =
    options.tokensPath ??
    (options.skipAutoContracts
      ? undefined
      : designMetadata?.tokensRef
        ? path.resolve(baseDir, designMetadata.tokensRef)
        : path.join(baseDir, "tokens.json"));

  if (candidateTokensPath && fs.existsSync(candidateTokensPath)) {
    const rawJsonText = fs.readFileSync(candidateTokensPath, "utf8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJsonText);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Invalid JSON in tokens file "${candidateTokensPath}": ${msg}`);
    }

    tokensValidation = validateDtcgTokens(parsed, {
      allowVioletBrand: effectiveOptions.allowVioletBrand,
      monoStrict: effectiveOptions.monoStrict,
    });

    const tokensLabel = stat.isDirectory()
      ? path.relative(resolvedTarget, candidateTokensPath).replace(/\\/g, "/")
      : path.basename(candidateTokensPath);

    for (const issue of tokensValidation.issues) {
      violations.push({
        ruleId: issue.code,
        severity: issue.severity,
        file: tokensLabel,
        line: 1,
        column: 1,
        message: `[${issue.path}] ${issue.message}`,
        remediation: issue.remediation,
      });
    }
  }

  return finalizeReport(baseReport.filesScanned, violations, tokensValidation, designMetadata);
}
