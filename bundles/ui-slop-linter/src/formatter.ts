import type { LintReport } from "./types.js";

/**
 * Format a {@link LintReport} as deterministic human-readable CLI output.
 */
export function formatHumanReport(report: LintReport): string {
  const lines: string[] = [];
  const status = report.passed ? "PASS" : "FAIL";
  lines.push(
    `[zenshi-ui-lint] ${status} — scanned ${report.filesScanned} file(s), ${report.blockCount} BLOCK, ${report.warnCount} WARN`,
  );

  if (report.tokensValidation) {
    const tv = report.tokensValidation;
    lines.push(
      `  DTCG tokens: ${tv.tokenCount} leaf token(s), ${tv.contrastChecks.length} WCAG 2.2 check(s) (${tv.valid ? "valid" : "invalid"})`,
    );
    for (const check of tv.contrastChecks) {
      const badge = check.passesAAA ? "AAA" : check.passesAA ? "AA" : "FAIL";
      lines.push(
        `    - ${check.pair}: ${check.ratio}:1 (req >= ${check.requiredRatio}:1) [${badge}]`,
      );
    }
  }

  if (report.violations.length > 0) {
    lines.push("");
    for (const v of report.violations) {
      lines.push(`  [${v.severity}] ${v.ruleId} ${v.file}:${v.line}:${v.column}`);
      lines.push(`    ${v.message}`);
      if (v.excerpt) {
        lines.push(`    > ${v.excerpt}`);
      }
      lines.push(`    Fix: ${v.remediation}`);
    }
  }

  return lines.join("\n");
}

/**
 * Format a {@link LintReport} as deterministic pretty-printed JSON.
 */
export function formatJsonReport(report: LintReport): string {
  return JSON.stringify(report, null, 2);
}
