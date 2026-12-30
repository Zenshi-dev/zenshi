/**
 * Public type contracts for `@zenshi/bundle-ui-playwright-audit`.
 *
 * Strictly zero `any` types and zero DOM lib dependencies so exported
 * `dist/**\/*.d.ts` files remain portable across pure Node TypeScript builds.
 */

export type AuditViewportName = "mobile-320" | "tablet-768" | "desktop-1440";

export interface AuditViewport {
  readonly name: AuditViewportName | (string & {});
  readonly width: number;
  readonly height: number;
  readonly deviceScaleFactor?: number;
}

export const DEFAULT_AUDIT_VIEWPORTS: readonly [AuditViewport, AuditViewport, AuditViewport] = [
  { name: "mobile-320", width: 320, height: 720, deviceScaleFactor: 2 },
  { name: "tablet-768", width: 768, height: 1024, deviceScaleFactor: 2 },
  { name: "desktop-1440", width: 1440, height: 900, deviceScaleFactor: 1 },
] as const;

export type AuditProbeId =
  | "horizontal-overflow"
  | "wcag-contrast"
  | "animation-duration"
  | "broken-images"
  | "accessible-buttons"
  | "clipped-controls";

export const ALL_AUDIT_PROBE_IDS: readonly AuditProbeId[] = [
  "horizontal-overflow",
  "wcag-contrast",
  "animation-duration",
  "broken-images",
  "accessible-buttons",
  "clipped-controls",
] as const;

export type DefectSeverity = "critical" | "warning" | "info";

export interface AuditProbeThresholds {
  /** Maximum tolerated horizontal overflow in CSS pixels before failing. Default: `0`. */
  readonly maxHorizontalOverflowPx?: number;
  /** Maximum allowed CSS transition or animation duration in milliseconds. Default: `400`. */
  readonly maxAnimationDurationMs?: number;
  /** WCAG 2.2 AA minimum contrast ratio for normal text (< 24px regular / < 18.66px bold). Default: `4.5`. */
  readonly minContrastNormalText?: number;
  /** WCAG 2.2 AA minimum contrast ratio for large text. Default: `3.0`. */
  readonly minContrastLargeText?: number;
  /** Pixel tolerance before marking an interactive control as viewport-clipped. Default: `1`. */
  readonly clipTolerancePx?: number;
  /** Cap on individual element samples returned per probe to keep reports bounded. Default: `50`. */
  readonly maxSamplesPerProbe?: number;
}

export interface PageNavigationOptions {
  readonly waitUntil?: "load" | "domcontentloaded" | "networkidle";
  readonly timeout?: number;
}

export interface PageScreenshotOptions {
  readonly path?: string;
  readonly fullPage?: boolean;
  readonly type?: "png" | "jpeg";
}

/**
 * Minimal browser page adapter interface structurally compatible with a real
 * Playwright `Page` as well as deterministic mock pages for unit tests.
 */
export interface PageDriver {
  setViewportSize(size: { readonly width: number; readonly height: number }): Promise<void>;
  goto?(url: string, options?: PageNavigationOptions): Promise<unknown>;
  waitForTimeout?(timeoutMs: number): Promise<void>;
  evaluate<TResult>(expression: string): Promise<TResult>;
  screenshot?(options: PageScreenshotOptions): Promise<Uint8Array>;
  url?(): string;
  title?(): Promise<string>;
  close?(): Promise<void>;
}

export interface OverflowOffender {
  readonly selector: string;
  readonly tagName: string;
  readonly rightPx: number;
  readonly leftPx: number;
  readonly widthPx: number;
  readonly overflowPx: number;
}

export interface HorizontalOverflowProbeResult {
  readonly scrollWidth: number;
  readonly clientWidth: number;
  readonly overflowPx: number;
  readonly hasOverflow: boolean;
  readonly offenders: readonly OverflowOffender[];
}

export interface ContrastViolationSample {
  readonly selector: string;
  readonly textSample: string;
  readonly foreground: string;
  readonly background: string;
  readonly fontSizePx: number;
  readonly fontWeight: number;
  readonly isLargeText: boolean;
  readonly contrastRatio: number;
  readonly requiredRatio: number;
}

export interface WcagContrastProbeResult {
  readonly checkedCount: number;
  readonly failureCount: number;
  readonly violations: readonly ContrastViolationSample[];
}

export interface SluggishAnimationSample {
  readonly selector: string;
  readonly property: "animation" | "transition";
  readonly durationMs: number;
  readonly maxAllowedMs: number;
  readonly rawDuration: string;
}

export interface AnimationDurationProbeResult {
  readonly checkedCount: number;
  readonly violationCount: number;
  readonly violations: readonly SluggishAnimationSample[];
}

export interface BrokenImageSample {
  readonly selector: string;
  readonly src: string;
  readonly alt: string;
  readonly reason: "missing-src" | "incomplete" | "zero-natural-width";
}

export interface BrokenImagesProbeResult {
  readonly checkedCount: number;
  readonly brokenCount: number;
  readonly brokenImages: readonly BrokenImageSample[];
}

export interface MissingButtonLabelSample {
  readonly selector: string;
  readonly tagName: string;
  readonly role: string;
  readonly reason: "empty-accessible-name";
}

export interface AccessibleButtonsProbeResult {
  readonly checkedCount: number;
  readonly violationCount: number;
  readonly violations: readonly MissingButtonLabelSample[];
}

export interface ClippedControlSample {
  readonly selector: string;
  readonly tagName: string;
  readonly label: string;
  readonly clipReason: "viewport-left" | "viewport-right" | "ancestor-overflow";
  readonly clippedPx: number;
}

export interface ClippedControlsProbeResult {
  readonly checkedCount: number;
  readonly clippedCount: number;
  readonly violations: readonly ClippedControlSample[];
}

export interface ViewportProbeBundle {
  readonly horizontalOverflow: HorizontalOverflowProbeResult;
  readonly wcagContrast: WcagContrastProbeResult;
  readonly animationDuration: AnimationDurationProbeResult;
  readonly brokenImages: BrokenImagesProbeResult;
  readonly accessibleButtons: AccessibleButtonsProbeResult;
  readonly clippedControls: ClippedControlsProbeResult;
}

export interface RuntimeDefect {
  readonly id: string;
  readonly probe: AuditProbeId;
  readonly severity: DefectSeverity;
  readonly viewport: string;
  readonly message: string;
  readonly selector?: string;
  readonly measured?: Readonly<Record<string, string | number | boolean>>;
}

export interface ScreenshotArtifact {
  readonly viewport: string;
  readonly width: number;
  readonly height: number;
  readonly path?: string;
  readonly byteLength: number;
  readonly mimeType: "image/png" | "image/jpeg";
  readonly fullPage: boolean;
  readonly capturedAt: string;
}

export interface ViewportAuditResult {
  readonly viewport: AuditViewport;
  readonly passed: boolean;
  readonly criticalCount: number;
  readonly warningCount: number;
  readonly infoCount: number;
  readonly defects: readonly RuntimeDefect[];
  readonly probes: ViewportProbeBundle;
  readonly screenshot?: ScreenshotArtifact;
  readonly durationMs: number;
}

export interface RuntimeAuditReport {
  readonly targetUrl: string;
  readonly pageTitle?: string;
  readonly auditedAt: string;
  readonly passed: boolean;
  readonly verdict: "pass" | "fail";
  readonly totalCriticalDefects: number;
  readonly totalWarnings: number;
  readonly totalInfo: number;
  readonly viewports: readonly ViewportAuditResult[];
  readonly thresholds: Required<AuditProbeThresholds>;
  readonly summaryByProbe: Readonly<Record<AuditProbeId, number>>;
}

export interface RunRuntimeUiAuditOptions {
  readonly page: PageDriver;
  readonly url?: string;
  readonly viewports?: readonly AuditViewport[];
  readonly thresholds?: AuditProbeThresholds;
  readonly screenshotDir?: string;
  readonly captureScreenshots?: boolean;
  readonly fullPageScreenshots?: boolean;
  readonly settleMs?: number;
  readonly waitUntil?: "load" | "domcontentloaded" | "networkidle";
  readonly navigationTimeoutMs?: number;
}

export interface BlindCritiqueRubricItem {
  readonly id: string;
  readonly dimension: string;
  readonly prompt: string;
}

export interface BlindVisualViewportArtifact {
  readonly viewport: string;
  readonly width: number;
  readonly height: number;
  readonly screenshotPath?: string;
  readonly screenshotCaptured: boolean;
  readonly mimeType?: "image/png" | "image/jpeg";
  readonly byteLength?: number;
  readonly fullPage?: boolean;
}

export interface BlindVisualPassPayload {
  readonly mode: "blind-visual-only";
  readonly notice: string;
  readonly instructions: readonly string[];
  readonly rubric: readonly BlindCritiqueRubricItem[];
  readonly viewports: readonly BlindVisualViewportArtifact[];
}

export interface BlindDeterministicViewportEvidence {
  readonly viewport: string;
  readonly width: number;
  readonly height: number;
  readonly passed: boolean;
  readonly criticalCount: number;
  readonly warningCount: number;
  readonly infoCount: number;
  readonly defects: readonly RuntimeDefect[];
  readonly probes: ViewportProbeBundle;
}

export interface BlindDeterministicEvidencePayload {
  readonly mode: "deterministic-evidence-reconciliation";
  readonly auditedAt: string;
  readonly verdict: "pass" | "fail";
  readonly passed: boolean;
  readonly totalCriticalDefects: number;
  readonly totalWarnings: number;
  readonly totalInfo: number;
  readonly thresholds: Required<AuditProbeThresholds>;
  readonly summaryByProbe: Readonly<Record<AuditProbeId, number>>;
  readonly viewports: readonly BlindDeterministicViewportEvidence[];
}

/**
 * Two-pass blind critique package separating pure visual artifacts (Pass 1)
 * from deterministic DOM/metrics evidence (Pass 2) to prevent anchoring bias.
 */
export interface BlindCritiquePackage {
  readonly schemaVersion: 1;
  readonly packageId: string;
  readonly generatedAt: string;
  readonly targetUrl: string;
  readonly pass1VisualOnly: BlindVisualPassPayload;
  readonly pass2DeterministicEvidence: BlindDeterministicEvidencePayload;
  readonly reconciliationProtocol: readonly string[];
}
