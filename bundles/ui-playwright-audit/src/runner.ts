import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  buildAccessibleButtonsProbeScript,
  buildAnimationDurationProbeScript,
  buildBrokenImagesProbeScript,
  buildClippedControlsProbeScript,
  buildHorizontalOverflowProbeScript,
  buildWcagContrastProbeScript,
  resolveAuditThresholds,
} from "./probes.js";
import {
  ALL_AUDIT_PROBE_IDS,
  DEFAULT_AUDIT_VIEWPORTS,
  type AccessibleButtonsProbeResult,
  type AnimationDurationProbeResult,
  type AuditProbeId,
  type BlindCritiquePackage,
  type BlindCritiqueRubricItem,
  type BlindDeterministicViewportEvidence,
  type BlindVisualViewportArtifact,
  type BrokenImagesProbeResult,
  type ClippedControlsProbeResult,
  type HorizontalOverflowProbeResult,
  type RunRuntimeUiAuditOptions,
  type RuntimeAuditReport,
  type RuntimeDefect,
  type ScreenshotArtifact,
  type ViewportAuditResult,
  type ViewportProbeBundle,
  type WcagContrastProbeResult,
} from "./types.js";

const DEFAULT_BLIND_VISUAL_RUBRIC: readonly BlindCritiqueRubricItem[] = [
  {
    id: "V-01",
    dimension: "Visual Hierarchy & Focal Clarity",
    prompt:
      "Can you identify the primary action and reading order within 3 seconds at every viewport without guessing?",
  },
  {
    id: "V-02",
    dimension: "Responsive Layout & Reflow Integrity",
    prompt:
      "At 320px, 768px, and 1440px, do panels, tables, and navigation reflow naturally without cramped collisions or unintended clipping?",
  },
  {
    id: "V-03",
    dimension: "Typography, Alignment & Spacing Rhythm",
    prompt:
      "Are line lengths, vertical rhythm, baseline alignment, and tabular figures crisp and consistent across surfaces?",
  },
  {
    id: "V-04",
    dimension: "Surface Restraint & Contrast Legibility",
    prompt:
      "Do text, controls, and hairline borders remain legible with calm visual hierarchy and zero decorative noise?",
  },
] as const;

const DEFAULT_RECONCILIATION_PROTOCOL: readonly string[] = [
  "Pass 1 (Blind Visual Review): Inspect ONLY pass1VisualOnly screenshots and record written observations against V-01..V-04 before opening Pass 2.",
  "Pass 2 (Deterministic Evidence): Open pass2DeterministicEvidence to review exact overflow pixels, WCAG 2.2 contrast ratios, animation durations, broken images, missing button labels, and clipped controls.",
  "Reconcile: Merge Pass 1 aesthetic/layout findings with Pass 2 critical defects; resolve every critical defect until verdict === 'pass' (0 critical defects).",
] as const;

function sanitizeFileSegment(input: string): string {
  return input.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "viewport";
}

function collectViewportDefects(
  viewportName: string,
  probes: ViewportProbeBundle,
  thresholds: ReturnType<typeof resolveAuditThresholds>,
): RuntimeDefect[] {
  const defects: RuntimeDefect[] = [];
  let seq = 1;
  const nextId = (prefix: string): string => `${viewportName}:${prefix}:${seq++}`;

  if (probes.horizontalOverflow.hasOverflow) {
    const firstOffender = probes.horizontalOverflow.offenders[0];
    defects.push({
      id: nextId("overflow"),
      probe: "horizontal-overflow",
      severity: "critical",
      viewport: viewportName,
      selector: firstOffender?.selector,
      message:
        `Horizontal overflow detected: scrollWidth (${probes.horizontalOverflow.scrollWidth}px) ` +
        `exceeds clientWidth (${probes.horizontalOverflow.clientWidth}px) by ` +
        `${probes.horizontalOverflow.overflowPx}px (limit: ${thresholds.maxHorizontalOverflowPx}px).`,
      measured: {
        scrollWidth: probes.horizontalOverflow.scrollWidth,
        clientWidth: probes.horizontalOverflow.clientWidth,
        overflowPx: probes.horizontalOverflow.overflowPx,
        offenderCount: probes.horizontalOverflow.offenders.length,
      },
    });
  }

  for (const v of probes.wcagContrast.violations) {
    defects.push({
      id: nextId("contrast"),
      probe: "wcag-contrast",
      severity: "critical",
      viewport: viewportName,
      selector: v.selector,
      message:
        `WCAG 2.2 AA contrast failure on "${v.textSample}" (${v.selector}): ` +
        `${v.contrastRatio}:1 < ${v.requiredRatio}:1 (${v.foreground} on ${v.background}).`,
      measured: {
        contrastRatio: v.contrastRatio,
        requiredRatio: v.requiredRatio,
        fontSizePx: v.fontSizePx,
        fontWeight: v.fontWeight,
        isLargeText: v.isLargeText,
      },
    });
  }

  for (const v of probes.animationDuration.violations) {
    defects.push({
      id: nextId("motion"),
      probe: "animation-duration",
      severity: "critical",
      viewport: viewportName,
      selector: v.selector,
      message:
        `Excessive ${v.property} duration on ${v.selector}: ` +
        `${v.durationMs}ms exceeds ${v.maxAllowedMs}ms budget (raw: "${v.rawDuration}").`,
      measured: {
        durationMs: v.durationMs,
        maxAllowedMs: v.maxAllowedMs,
        property: v.property,
      },
    });
  }

  for (const img of probes.brokenImages.brokenImages) {
    defects.push({
      id: nextId("image"),
      probe: "broken-images",
      severity: "critical",
      viewport: viewportName,
      selector: img.selector,
      message: `Broken image on ${img.selector} (${img.reason}): src="${img.src}".`,
      measured: {
        reason: img.reason,
        src: img.src,
      },
    });
  }

  for (const btn of probes.accessibleButtons.violations) {
    defects.push({
      id: nextId("button-a11y"),
      probe: "accessible-buttons",
      severity: "critical",
      viewport: viewportName,
      selector: btn.selector,
      message: `Interactive ${btn.tagName} (${btn.selector}) is missing an accessible label.`,
      measured: {
        tagName: btn.tagName,
        role: btn.role,
      },
    });
  }

  for (const ctrl of probes.clippedControls.violations) {
    defects.push({
      id: nextId("clipped"),
      probe: "clipped-controls",
      severity: "critical",
      viewport: viewportName,
      selector: ctrl.selector,
      message:
        `Interactive control ${ctrl.selector} is clipped (${ctrl.clipReason}) by ${ctrl.clippedPx}px.`,
      measured: {
        clipReason: ctrl.clipReason,
        clippedPx: ctrl.clippedPx,
      },
    });
  }

  return defects;
}

/**
 * Execute the 3-viewport (`320`, `768`, `1440`) runtime UI audit against a real
 * Playwright `Page` or a deterministic mock `PageDriver`.
 */
export async function runRuntimeUiAudit(
  options: RunRuntimeUiAuditOptions,
): Promise<RuntimeAuditReport> {
  const { page } = options;
  const viewports =
    options.viewports && options.viewports.length > 0
      ? options.viewports
      : DEFAULT_AUDIT_VIEWPORTS;
  const thresholds = resolveAuditThresholds(options.thresholds);
  const captureScreenshots =
    options.captureScreenshots ?? Boolean(options.screenshotDir);
  const fullPageScreenshots = options.fullPageScreenshots ?? true;

  if (options.url && typeof page.goto === "function") {
    await page.goto(options.url, {
      waitUntil: options.waitUntil ?? "networkidle",
      timeout: options.navigationTimeoutMs ?? 30_000,
    });
  }

  const targetUrl = options.url ?? (typeof page.url === "function" ? page.url() : "about:blank");
  const pageTitle = typeof page.title === "function" ? await page.title() : undefined;

  if (captureScreenshots && options.screenshotDir) {
    fs.mkdirSync(options.screenshotDir, { recursive: true });
  }

  const overflowScript = buildHorizontalOverflowProbeScript(thresholds);
  const contrastScript = buildWcagContrastProbeScript(thresholds);
  const animationScript = buildAnimationDurationProbeScript(thresholds);
  const brokenImagesScript = buildBrokenImagesProbeScript(thresholds);
  const accessibleButtonsScript = buildAccessibleButtonsProbeScript(thresholds);
  const clippedControlsScript = buildClippedControlsProbeScript(thresholds);

  const viewportResults: ViewportAuditResult[] = [];
  const summaryByProbe: Record<AuditProbeId, number> = {
    "horizontal-overflow": 0,
    "wcag-contrast": 0,
    "animation-duration": 0,
    "broken-images": 0,
    "accessible-buttons": 0,
    "clipped-controls": 0,
  };

  let totalCriticalDefects = 0;
  let totalWarnings = 0;
  let totalInfo = 0;

  for (const viewport of viewports) {
    const startedAt = Date.now();
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    if (options.settleMs && options.settleMs > 0 && typeof page.waitForTimeout === "function") {
      await page.waitForTimeout(options.settleMs);
    }

    const horizontalOverflow =
      await page.evaluate<HorizontalOverflowProbeResult>(overflowScript);
    const wcagContrast = await page.evaluate<WcagContrastProbeResult>(contrastScript);
    const animationDuration =
      await page.evaluate<AnimationDurationProbeResult>(animationScript);
    const brokenImages = await page.evaluate<BrokenImagesProbeResult>(brokenImagesScript);
    const accessibleButtons =
      await page.evaluate<AccessibleButtonsProbeResult>(accessibleButtonsScript);
    const clippedControls =
      await page.evaluate<ClippedControlsProbeResult>(clippedControlsScript);

    const probes: ViewportProbeBundle = {
      horizontalOverflow,
      wcagContrast,
      animationDuration,
      brokenImages,
      accessibleButtons,
      clippedControls,
    };

    const defects = collectViewportDefects(viewport.name, probes, thresholds);
    let criticalCount = 0;
    let warningCount = 0;
    let infoCount = 0;

    for (const defect of defects) {
      summaryByProbe[defect.probe] += 1;
      if (defect.severity === "critical") criticalCount += 1;
      else if (defect.severity === "warning") warningCount += 1;
      else infoCount += 1;
    }

    totalCriticalDefects += criticalCount;
    totalWarnings += warningCount;
    totalInfo += infoCount;

    let screenshot: ScreenshotArtifact | undefined;
    if (captureScreenshots && typeof page.screenshot === "function") {
      const fileName = `${sanitizeFileSegment(viewport.name)}-${viewport.width}x${viewport.height}.png`;
      const outPath = options.screenshotDir
        ? path.join(options.screenshotDir, fileName)
        : undefined;
      const bytes = await page.screenshot({
        path: outPath,
        fullPage: fullPageScreenshots,
        type: "png",
      });
      if (outPath && !fs.existsSync(outPath)) {
        fs.writeFileSync(outPath, bytes);
      }
      screenshot = {
        viewport: viewport.name,
        width: viewport.width,
        height: viewport.height,
        path: outPath,
        byteLength: bytes.byteLength,
        mimeType: "image/png",
        fullPage: fullPageScreenshots,
        capturedAt: new Date().toISOString(),
      };
    }

    viewportResults.push({
      viewport,
      passed: criticalCount === 0,
      criticalCount,
      warningCount,
      infoCount,
      defects,
      probes,
      screenshot,
      durationMs: Math.max(0, Date.now() - startedAt),
    });
  }

  const passed = totalCriticalDefects === 0;
  return {
    targetUrl,
    pageTitle,
    auditedAt: new Date().toISOString(),
    passed,
    verdict: passed ? "pass" : "fail",
    totalCriticalDefects,
    totalWarnings,
    totalInfo,
    viewports: viewportResults,
    thresholds,
    summaryByProbe,
  };
}

export interface BuildBlindCritiqueOptions {
  readonly packageId?: string;
  readonly rubric?: readonly BlindCritiqueRubricItem[];
  readonly extraVisualInstructions?: readonly string[];
}

/**
 * Package a `RuntimeAuditReport` into a Blind Two-Pass Critique Package:
 * - `pass1VisualOnly` strictly contains ONLY visual screenshot metadata and
 *   rubric questions with ZERO defect counts, probe metrics, or verdicts.
 * - `pass2DeterministicEvidence` contains the complete objective DOM/metrics
 *   evidence for post-visual reconciliation.
 */
export function buildBlindCritiquePackage(
  report: RuntimeAuditReport,
  options?: BuildBlindCritiqueOptions,
): BlindCritiquePackage {
  const packageId = options?.packageId ?? `blind-critique-${crypto.randomUUID().slice(0, 8)}`;

  const visualViewports: BlindVisualViewportArtifact[] = report.viewports.map((vp) => ({
    viewport: vp.viewport.name,
    width: vp.viewport.width,
    height: vp.viewport.height,
    screenshotPath: vp.screenshot?.path,
    screenshotCaptured: Boolean(vp.screenshot),
    mimeType: vp.screenshot?.mimeType,
    byteLength: vp.screenshot?.byteLength,
    fullPage: vp.screenshot?.fullPage,
  }));

  const deterministicViewports: BlindDeterministicViewportEvidence[] = report.viewports.map(
    (vp) => ({
      viewport: vp.viewport.name,
      width: vp.viewport.width,
      height: vp.viewport.height,
      passed: vp.passed,
      criticalCount: vp.criticalCount,
      warningCount: vp.warningCount,
      infoCount: vp.infoCount,
      defects: vp.defects,
      probes: vp.probes,
    }),
  );

  const instructions = [
    "Review every viewport screenshot strictly on visual craft before inspecting any automated metrics.",
    "Record concrete layout, hierarchy, typography, and spacing findings per viewport.",
    ...(options?.extraVisualInstructions ?? []),
  ];

  return {
    schemaVersion: 1,
    packageId,
    generatedAt: new Date().toISOString(),
    targetUrl: report.targetUrl,
    pass1VisualOnly: {
      mode: "blind-visual-only",
      notice:
        "Deterministic metrics, defect lists, and pass/fail verdicts are intentionally excluded from Pass 1 to prevent anchoring bias.",
      instructions,
      rubric: options?.rubric ?? DEFAULT_BLIND_VISUAL_RUBRIC,
      viewports: visualViewports,
    },
    pass2DeterministicEvidence: {
      mode: "deterministic-evidence-reconciliation",
      auditedAt: report.auditedAt,
      verdict: report.verdict,
      passed: report.passed,
      totalCriticalDefects: report.totalCriticalDefects,
      totalWarnings: report.totalWarnings,
      totalInfo: report.totalInfo,
      thresholds: report.thresholds,
      summaryByProbe: report.summaryByProbe,
      viewports: deterministicViewports,
    },
    reconciliationProtocol: DEFAULT_RECONCILIATION_PROTOCOL,
  };
}

export interface WrittenBlindCritiqueFiles {
  readonly pass1Path: string;
  readonly pass2Path: string;
  readonly combinedPath: string;
}

/**
 * Write Pass 1 (visual-only blind brief), Pass 2 (deterministic evidence), and
 * the combined package as separate JSON artifacts for unbiased two-pass review.
 */
export function writeBlindCritiquePackage(
  pkg: BlindCritiquePackage,
  outputDir: string,
): WrittenBlindCritiqueFiles {
  fs.mkdirSync(outputDir, { recursive: true });
  const pass1Path = path.join(outputDir, "pass1-visual-blind.json");
  const pass2Path = path.join(outputDir, "pass2-deterministic-evidence.json");
  const combinedPath = path.join(outputDir, "blind-critique-package.json");

  fs.writeFileSync(pass1Path, `${JSON.stringify(pkg.pass1VisualOnly, null, 2)}\n`, "utf8");
  fs.writeFileSync(
    pass2Path,
    `${JSON.stringify(pkg.pass2DeterministicEvidence, null, 2)}\n`,
    "utf8",
  );
  fs.writeFileSync(combinedPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");

  return { pass1Path, pass2Path, combinedPath };
}

/**
 * Format a compact human-readable summary of a 3-viewport runtime UI audit.
 */
export function formatRuntimeAuditSummary(report: RuntimeAuditReport): string {
  const lines: string[] = [
    `[ui-playwright-audit] ${report.verdict.toUpperCase()} — ${report.targetUrl}`,
    `  Viewports: ${report.viewports.map((v) => `${v.viewport.name}(${v.passed ? "PASS" : `FAIL:${v.criticalCount}`})`).join(", ")}`,
    `  Totals: ${report.totalCriticalDefects} critical, ${report.totalWarnings} warning, ${report.totalInfo} info`,
  ];

  const nonZeroProbes = ALL_AUDIT_PROBE_IDS.filter((id) => report.summaryByProbe[id] > 0);
  if (nonZeroProbes.length > 0) {
    lines.push(
      `  By probe: ${nonZeroProbes.map((id) => `${id}=${report.summaryByProbe[id]}`).join(", ")}`,
    );
  }

  for (const vp of report.viewports) {
    for (const defect of vp.defects) {
      lines.push(`  - [${defect.severity.toUpperCase()}][${defect.viewport}][${defect.probe}] ${defect.message}`);
    }
  }
  return lines.join("\n");
}
