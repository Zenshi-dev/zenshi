/**
 * `@zenshi/bundle-ui-playwright-audit` — Optional Playwright 3-viewport
 * runtime UI audit bundle (`320×720`, `768×1024`, `1440×900`) with deterministic
 * DOM probes and Blind Two-Pass Critique packaging.
 */

export {
  ALL_AUDIT_PROBE_IDS,
  DEFAULT_AUDIT_VIEWPORTS,
  type AccessibleButtonsProbeResult,
  type AnimationDurationProbeResult,
  type AuditProbeId,
  type AuditProbeThresholds,
  type AuditViewport,
  type AuditViewportName,
  type BlindCritiquePackage,
  type BlindCritiqueRubricItem,
  type BlindDeterministicEvidencePayload,
  type BlindDeterministicViewportEvidence,
  type BlindVisualPassPayload,
  type BlindVisualViewportArtifact,
  type BrokenImageSample,
  type BrokenImagesProbeResult,
  type ClippedControlSample,
  type ClippedControlsProbeResult,
  type ContrastViolationSample,
  type DefectSeverity,
  type HorizontalOverflowProbeResult,
  type MissingButtonLabelSample,
  type OverflowOffender,
  type PageDriver,
  type PageNavigationOptions,
  type PageScreenshotOptions,
  type RunRuntimeUiAuditOptions,
  type RuntimeAuditReport,
  type RuntimeDefect,
  type ScreenshotArtifact,
  type SluggishAnimationSample,
  type ViewportAuditResult,
  type ViewportProbeBundle,
  type WcagContrastProbeResult,
} from "./types.js";

export {
  DEFAULT_AUDIT_THRESHOLDS,
  PROBE_SCRIPT_MARKERS,
  buildAccessibleButtonsProbeScript,
  buildAnimationDurationProbeScript,
  buildBrokenImagesProbeScript,
  buildClippedControlsProbeScript,
  buildHorizontalOverflowProbeScript,
  buildProbeScript,
  buildWcagContrastProbeScript,
  computeContrastRatio,
  computeSrgbRelativeLuminance,
  detectProbeIdFromScript,
  parseCssDurationToMs,
  resolveAuditThresholds,
} from "./probes.js";

export {
  buildBlindCritiquePackage,
  formatRuntimeAuditSummary,
  runRuntimeUiAudit,
  writeBlindCritiquePackage,
  type BuildBlindCritiqueOptions,
  type WrittenBlindCritiqueFiles,
} from "./runner.js";

export {
  PLAYWRIGHT_INSTALL_COMMAND,
  PlaywrightNotInstalledError,
  loadOptionalPlaywright,
  requireOptionalPlaywright,
  runLivePlaywrightAudit,
  type LivePlaywrightAuditOptions,
  type LoadPlaywrightOptions,
  type LoadPlaywrightResult,
  type PlaywrightBrowserContextLike,
  type PlaywrightBrowserEngine,
  type PlaywrightBrowserLike,
  type PlaywrightBrowserTypeLike,
  type PlaywrightModuleLike,
} from "./playwright-loader.js";
