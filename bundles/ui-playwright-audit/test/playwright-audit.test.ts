import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_AUDIT_VIEWPORTS,
  PLAYWRIGHT_INSTALL_COMMAND,
  PlaywrightNotInstalledError,
  buildAccessibleButtonsProbeScript,
  buildAnimationDurationProbeScript,
  buildBlindCritiquePackage,
  buildBrokenImagesProbeScript,
  buildClippedControlsProbeScript,
  buildHorizontalOverflowProbeScript,
  buildWcagContrastProbeScript,
  computeContrastRatio,
  detectProbeIdFromScript,
  formatRuntimeAuditSummary,
  loadOptionalPlaywright,
  parseCssDurationToMs,
  requireOptionalPlaywright,
  runLivePlaywrightAudit,
  runRuntimeUiAudit,
  writeBlindCritiquePackage,
  type AccessibleButtonsProbeResult,
  type AnimationDurationProbeResult,
  type AuditProbeId,
  type BrokenImagesProbeResult,
  type ClippedControlsProbeResult,
  type HorizontalOverflowProbeResult,
  type PageDriver,
  type PlaywrightModuleLike,
  type ViewportProbeBundle,
  type WcagContrastProbeResult,
} from "../src/index.js";

const CLEAN_PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

function createCleanProbeBundle(clientWidth = 1440): ViewportProbeBundle {
  return {
    horizontalOverflow: {
      scrollWidth: clientWidth,
      clientWidth,
      overflowPx: 0,
      hasOverflow: false,
      offenders: [],
    },
    wcagContrast: {
      checkedCount: 24,
      failureCount: 0,
      violations: [],
    },
    animationDuration: {
      checkedCount: 18,
      violationCount: 0,
      violations: [],
    },
    brokenImages: {
      checkedCount: 4,
      brokenCount: 0,
      brokenImages: [],
    },
    accessibleButtons: {
      checkedCount: 10,
      violationCount: 0,
      violations: [],
    },
    clippedControls: {
      checkedCount: 14,
      clippedCount: 0,
      violations: [],
    },
  };
}

interface MockDriverHandle {
  readonly driver: PageDriver;
  readonly visitedViewports: Array<{ readonly width: number; readonly height: number }>;
  readonly navigatedUrls: string[];
  readonly screenshotCalls: Array<{ readonly path?: string; readonly fullPage?: boolean }>;
}

function createMockPageDriver(
  probesByWidth: (width: number) => ViewportProbeBundle,
  options?: { readonly url?: string; readonly title?: string },
): MockDriverHandle {
  let currentWidth = 1440;
  let currentUrl = options?.url ?? "http://127.0.0.1:5173/";
  const visitedViewports: Array<{ readonly width: number; readonly height: number }> = [];
  const navigatedUrls: string[] = [];
  const screenshotCalls: Array<{ readonly path?: string; readonly fullPage?: boolean }> = [];

  const driver: PageDriver = {
    async setViewportSize(size) {
      currentWidth = size.width;
      visitedViewports.push({ width: size.width, height: size.height });
    },
    async goto(url) {
      currentUrl = url;
      navigatedUrls.push(url);
      return null;
    },
    async waitForTimeout() {
      return;
    },
    async evaluate<TResult>(expression: string): Promise<TResult> {
      const probeId = detectProbeIdFromScript(expression);
      const bundle = probesByWidth(currentWidth);
      const map: Record<AuditProbeId, unknown> = {
        "horizontal-overflow": bundle.horizontalOverflow,
        "wcag-contrast": bundle.wcagContrast,
        "animation-duration": bundle.animationDuration,
        "broken-images": bundle.brokenImages,
        "accessible-buttons": bundle.accessibleButtons,
        "clipped-controls": bundle.clippedControls,
      };
      if (!probeId) {
        throw new Error(`Unrecognized probe script: ${expression.slice(0, 64)}`);
      }
      return map[probeId] as TResult;
    },
    async screenshot(opts) {
      screenshotCalls.push({ path: opts.path, fullPage: opts.fullPage });
      return CLEAN_PNG_BYTES;
    },
    url() {
      return currentUrl;
    },
    async title() {
      return options?.title ?? "Zenshi Workbench";
    },
  };

  return { driver, visitedViewports, navigatedUrls, screenshotCalls };
}

/**
 * Evaluate a generated browser probe script against a lightweight deterministic
 * synthetic DOM to verify the embedded browser JS executes accurately.
 */
interface SyntheticNode {
  readonly nodeType: 1;
  readonly tagName: string;
  readonly id?: string;
  readonly className?: string;
  readonly textContent?: string;
  readonly value?: string;
  readonly complete?: boolean;
  readonly naturalWidth?: number;
  readonly childNodes?: ReadonlyArray<{ readonly nodeType: 3; readonly nodeValue: string }>;
  readonly parentElement?: SyntheticNode | null;
  readonly attrs?: Readonly<Record<string, string>>;
  readonly style: Readonly<Record<string, string>>;
  readonly rect: {
    readonly left: number;
    readonly right: number;
    readonly top: number;
    readonly bottom: number;
    readonly width: number;
    readonly height: number;
  };
  readonly matchesSelector?: readonly string[];
  readonly subSelectors?: Readonly<Record<string, SyntheticNode | null>>;
}

function executeProbeInSyntheticDom<TResult>(
  script: string,
  config: {
    readonly viewportWidth: number;
    readonly scrollWidth: number;
    readonly nodes: readonly SyntheticNode[];
    readonly byId?: Readonly<Record<string, { readonly textContent: string }>>;
  },
): TResult {
  const styleMap = new Map<unknown, Record<string, string>>();
  const wrappedNodes = config.nodes.map((node) => {
    const obj = {
      nodeType: 1,
      tagName: node.tagName,
      id: node.id ?? "",
      className: node.className ?? "",
      textContent: node.textContent ?? "",
      value: node.value ?? "",
      complete: node.complete ?? true,
      naturalWidth: node.naturalWidth ?? 120,
      childNodes: node.childNodes ?? [],
      parentElement: null as unknown,
      getAttribute(name: string): string | null {
        return node.attrs?.[name] ?? null;
      },
      getBoundingClientRect() {
        return node.rect;
      },
      querySelector(sel: string) {
        const found = node.subSelectors?.[sel];
        if (!found) return null;
        return {
          textContent: found.textContent ?? "",
          getAttribute(name: string): string | null {
            return found.attrs?.[name] ?? null;
          },
        };
      },
    };
    styleMap.set(obj, { ...node.style });
    return { raw: node, wrapped: obj };
  });

  // Wire parent pointers
  for (const entry of wrappedNodes) {
    if (entry.raw.parentElement) {
      const parentMatch = wrappedNodes.find((w) => w.raw === entry.raw.parentElement);
      entry.wrapped.parentElement = parentMatch ? parentMatch.wrapped : null;
    }
  }

  const fakeDoc = {
    documentElement: {
      clientWidth: config.viewportWidth,
      scrollWidth: config.scrollWidth,
    },
    body: {
      scrollWidth: config.scrollWidth,
    },
    querySelectorAll(selector: string) {
      if (selector === "*") {
        return wrappedNodes.map((w) => w.wrapped);
      }
      if (selector === "img") {
        return wrappedNodes
          .filter((w) => w.raw.tagName.toLowerCase() === "img")
          .map((w) => w.wrapped);
      }
      return wrappedNodes
        .filter((w) =>
          (w.raw.matchesSelector ?? []).some((token) => selector.includes(token)),
        )
        .map((w) => w.wrapped);
    },
    getElementById(id: string) {
      return config.byId?.[id] ?? null;
    },
  };

  const fakeWin = { innerWidth: config.viewportWidth };
  const fakeGetComputedStyle = (el: unknown): Record<string, string> =>
    styleMap.get(el) ?? {
      display: "block",
      visibility: "visible",
      opacity: "1",
      color: "rgb(20, 20, 20)",
      backgroundColor: "rgba(0, 0, 0, 0)",
      fontSize: "14px",
      fontWeight: "400",
      animationName: "none",
      animationDuration: "0s",
      transitionProperty: "none",
      transitionDuration: "0s",
      overflow: "visible",
      overflowX: "visible",
    };

  const fn = new Function(
    "document",
    "window",
    "getComputedStyle",
    `return (${script});`,
  ) as (doc: unknown, win: unknown, gcs: (el: unknown) => Record<string, string>) => TResult;

  return fn(fakeDoc, fakeWin, fakeGetComputedStyle);
}

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("@zenshi/bundle-ui-playwright-audit", () => {
  it("audits all 3 default viewports (320, 768, 1440), captures PNGs, and passes with 0 critical defects", async () => {
    const shotDir = makeTempDir("zenshi-audit-shots-");
    const mock = createMockPageDriver((width) => createCleanProbeBundle(width));

    const report = await runRuntimeUiAudit({
      page: mock.driver,
      url: "http://127.0.0.1:5173/workbench",
      screenshotDir: shotDir,
      settleMs: 10,
    });

    expect(report.passed).toBe(true);
    expect(report.verdict).toBe("pass");
    expect(report.totalCriticalDefects).toBe(0);
    expect(report.pageTitle).toBe("Zenshi Workbench");
    expect(mock.navigatedUrls).toEqual(["http://127.0.0.1:5173/workbench"]);
    expect(mock.visitedViewports).toEqual(
      DEFAULT_AUDIT_VIEWPORTS.map((v) => ({ width: v.width, height: v.height })),
    );
    expect(report.viewports).toHaveLength(3);

    for (const vp of report.viewports) {
      expect(vp.passed).toBe(true);
      expect(vp.screenshot?.path).toBeDefined();
      expect(vp.screenshot?.byteLength).toBe(CLEAN_PNG_BYTES.byteLength);
      expect(fs.existsSync(vp.screenshot!.path!)).toBe(true);
    }

    const summaryText = formatRuntimeAuditSummary(report);
    expect(summaryText).toContain("PASS");
    expect(summaryText).toContain("mobile-320(PASS)");
    expect(summaryText).toContain("desktop-1440(PASS)");
  });

  it("detects horizontal overflow specifically on mobile-320 while tablet/desktop pass", async () => {
    const mock = createMockPageDriver((width) => {
      const base = createCleanProbeBundle(width);
      if (width === 320) {
        return {
          ...base,
          horizontalOverflow: {
            scrollWidth: 412,
            clientWidth: 320,
            overflowPx: 92,
            hasOverflow: true,
            offenders: [
              {
                selector: "table.route-metrics",
                tagName: "table",
                leftPx: 0,
                rightPx: 412,
                widthPx: 412,
                overflowPx: 92,
              },
            ],
          },
        };
      }
      return base;
    });

    const report = await runRuntimeUiAudit({ page: mock.driver });

    expect(report.passed).toBe(false);
    expect(report.verdict).toBe("fail");
    expect(report.totalCriticalDefects).toBe(1);
    expect(report.summaryByProbe["horizontal-overflow"]).toBe(1);

    const mobile = report.viewports.find((v) => v.viewport.name === "mobile-320");
    const tablet = report.viewports.find((v) => v.viewport.name === "tablet-768");
    const desktop = report.viewports.find((v) => v.viewport.name === "desktop-1440");

    expect(mobile?.passed).toBe(false);
    expect(mobile?.defects[0]?.probe).toBe("horizontal-overflow");
    expect(mobile?.defects[0]?.selector).toBe("table.route-metrics");
    expect(tablet?.passed).toBe(true);
    expect(desktop?.passed).toBe(true);
  });

  it("detects WCAG 2.2 contrast failures, sluggish animations (>400ms), broken images, unlabeled buttons, and clipped controls", async () => {
    const mock = createMockPageDriver((width) => {
      const base = createCleanProbeBundle(width);
      if (width !== 1440) return base;
      return {
        ...base,
        wcagContrast: {
          checkedCount: 20,
          failureCount: 1,
          violations: [
            {
              selector: "span.muted-caption",
              textSample: "Secondary status hint",
              foreground: "rgb(175, 175, 175)",
              background: "rgb(255, 255, 255)",
              fontSizePx: 12,
              fontWeight: 400,
              isLargeText: false,
              contrastRatio: 2.13,
              requiredRatio: 4.5,
            },
          ],
        },
        animationDuration: {
          checkedCount: 12,
          violationCount: 1,
          violations: [
            {
              selector: "div.drawer-panel",
              property: "transition",
              durationMs: 750,
              maxAllowedMs: 400,
              rawDuration: "0.75s",
            },
          ],
        },
        brokenImages: {
          checkedCount: 3,
          brokenCount: 1,
          brokenImages: [
            {
              selector: "img.avatar",
              src: "/assets/missing.png",
              alt: "User avatar",
              reason: "zero-natural-width",
            },
          ],
        },
        accessibleButtons: {
          checkedCount: 8,
          violationCount: 1,
          violations: [
            {
              selector: "button.icon-only",
              tagName: "button",
              role: "button",
              reason: "empty-accessible-name",
            },
          ],
        },
        clippedControls: {
          checkedCount: 10,
          clippedCount: 1,
          violations: [
            {
              selector: "button#save-action",
              tagName: "button",
              label: "Save",
              clipReason: "viewport-right",
              clippedPx: 28,
            },
          ],
        },
      };
    });

    const report = await runRuntimeUiAudit({ page: mock.driver });

    expect(report.passed).toBe(false);
    expect(report.totalCriticalDefects).toBe(5);
    expect(report.summaryByProbe).toEqual({
      "horizontal-overflow": 0,
      "wcag-contrast": 1,
      "animation-duration": 1,
      "broken-images": 1,
      "accessible-buttons": 1,
      "clipped-controls": 1,
    });
  });

  it("executes all 6 generated browser probe scripts accurately against synthetic DOM fixtures", () => {
    const parentCard: SyntheticNode = {
      nodeType: 1,
      tagName: "DIV",
      className: "surface-card",
      style: {
        display: "block",
        visibility: "visible",
        opacity: "1",
        backgroundColor: "rgb(26, 25, 24)",
        overflowX: "hidden",
        animationName: "none",
        animationDuration: "0s",
        transitionProperty: "none",
        transitionDuration: "0s",
      },
      rect: { left: 0, right: 300, top: 0, bottom: 200, width: 300, height: 200 },
    };

    const lowContrastText: SyntheticNode = {
      nodeType: 1,
      tagName: "P",
      className: "dim-note",
      textContent: "Hard to read hint",
      childNodes: [{ nodeType: 3, nodeValue: "Hard to read hint" }],
      parentElement: parentCard,
      style: {
        display: "block",
        visibility: "visible",
        opacity: "1",
        color: "rgb(70, 68, 66)",
        backgroundColor: "rgba(0, 0, 0, 0)",
        fontSize: "13px",
        fontWeight: "400",
        animationName: "none",
        animationDuration: "0s",
        transitionProperty: "opacity",
        transitionDuration: "650ms",
      },
      rect: { left: 10, right: 380, top: 20, bottom: 40, width: 370, height: 20 },
    };

    const highContrastText: SyntheticNode = {
      nodeType: 1,
      tagName: "H1",
      id: "page-heading",
      textContent: "Zenshi Studio",
      childNodes: [{ nodeType: 3, nodeValue: "Zenshi Studio" }],
      parentElement: parentCard,
      style: {
        display: "block",
        visibility: "visible",
        opacity: "1",
        color: "rgb(245, 243, 240)",
        backgroundColor: "rgba(0, 0, 0, 0)",
        fontSize: "24px",
        fontWeight: "700",
        animationName: "fadeIn",
        animationDuration: "200ms",
        transitionProperty: "none",
        transitionDuration: "0s",
      },
      rect: { left: 10, right: 200, top: 0, bottom: 32, width: 190, height: 32 },
    };

    const brokenImg: SyntheticNode = {
      nodeType: 1,
      tagName: "IMG",
      className: "hero-thumb",
      complete: true,
      naturalWidth: 0,
      attrs: { src: "/broken.webp", alt: "Preview" },
      style: { display: "block", visibility: "visible", opacity: "1" },
      rect: { left: 0, right: 100, top: 0, bottom: 80, width: 100, height: 80 },
    };

    const unlabeledBtn: SyntheticNode = {
      nodeType: 1,
      tagName: "BUTTON",
      className: "close-x",
      textContent: "   ",
      matchesSelector: ["button"],
      parentElement: parentCard,
      style: { display: "inline-flex", visibility: "visible", opacity: "1" },
      rect: { left: 260, right: 340, top: 10, bottom: 42, width: 80, height: 32 },
    };

    const labelledBtn: SyntheticNode = {
      nodeType: 1,
      tagName: "BUTTON",
      id: "run-btn",
      attrs: { "aria-labelledby": "run-label" },
      matchesSelector: ["button"],
      parentElement: parentCard,
      style: { display: "inline-flex", visibility: "visible", opacity: "1" },
      rect: { left: 12, right: 92, top: 10, bottom: 42, width: 80, height: 32 },
    };

    const dom = {
      viewportWidth: 320,
      scrollWidth: 380,
      nodes: [parentCard, lowContrastText, highContrastText, brokenImg, unlabeledBtn, labelledBtn],
      byId: { "run-label": { textContent: "Run Audit" } },
    };

    const overflow = executeProbeInSyntheticDom<HorizontalOverflowProbeResult>(
      buildHorizontalOverflowProbeScript(),
      dom,
    );
    expect(overflow.hasOverflow).toBe(true);
    expect(overflow.overflowPx).toBe(60);
    expect(overflow.offenders.some((o) => o.selector === "p.dim-note")).toBe(true);

    const contrast = executeProbeInSyntheticDom<WcagContrastProbeResult>(
      buildWcagContrastProbeScript(),
      dom,
    );
    expect(contrast.checkedCount).toBe(2);
    expect(contrast.failureCount).toBe(1);
    expect(contrast.violations[0]?.selector).toBe("p.dim-note");
    expect(contrast.violations[0]?.contrastRatio).toBeLessThan(4.5);

    const motion = executeProbeInSyntheticDom<AnimationDurationProbeResult>(
      buildAnimationDurationProbeScript({ maxAnimationDurationMs: 400 }),
      dom,
    );
    expect(motion.violationCount).toBe(1);
    expect(motion.violations[0]?.selector).toBe("p.dim-note");
    expect(motion.violations[0]?.durationMs).toBe(650);

    const images = executeProbeInSyntheticDom<BrokenImagesProbeResult>(
      buildBrokenImagesProbeScript(),
      dom,
    );
    expect(images.checkedCount).toBe(1);
    expect(images.brokenCount).toBe(1);
    expect(images.brokenImages[0]?.reason).toBe("zero-natural-width");

    const buttons = executeProbeInSyntheticDom<AccessibleButtonsProbeResult>(
      buildAccessibleButtonsProbeScript(),
      dom,
    );
    expect(buttons.checkedCount).toBe(2);
    expect(buttons.violationCount).toBe(1);
    expect(buttons.violations[0]?.selector).toBe("button.close-x");

    const clipped = executeProbeInSyntheticDom<ClippedControlsProbeResult>(
      buildClippedControlsProbeScript(),
      dom,
    );
    expect(clipped.checkedCount).toBe(2);
    expect(clipped.clippedCount).toBe(1);
    expect(clipped.violations[0]?.selector).toBe("button.close-x");
    expect(clipped.violations[0]?.clipReason).toBe("viewport-right");
  });

  it("packages Blind Two-Pass Critique with zero metric or verdict leakage in Pass 1", async () => {
    const outDir = makeTempDir("zenshi-blind-critique-");
    const mock = createMockPageDriver((width) => {
      const base = createCleanProbeBundle(width);
      if (width === 320) {
        return {
          ...base,
          horizontalOverflow: {
            scrollWidth: 390,
            clientWidth: 320,
            overflowPx: 70,
            hasOverflow: true,
            offenders: [],
          },
        };
      }
      return base;
    });

    const report = await runRuntimeUiAudit({
      page: mock.driver,
      url: "http://127.0.0.1:5173/settings",
      screenshotDir: outDir,
    });

    const pkg = buildBlindCritiquePackage(report, { packageId: "critique-test-01" });
    const files = writeBlindCritiquePackage(pkg, outDir);

    const pass1Json = fs.readFileSync(files.pass1Path, "utf8");
    const pass2Json = fs.readFileSync(files.pass2Path, "utf8");

    expect(pkg.pass1VisualOnly.mode).toBe("blind-visual-only");
    expect(pkg.pass1VisualOnly.viewports).toHaveLength(3);
    expect(pkg.pass1VisualOnly.viewports.every((v) => v.screenshotCaptured)).toBe(true);

    // Strictly verify Pass 1 contains NO deterministic metrics, defects, or verdict strings
    expect(pass1Json).not.toContain("totalCriticalDefects");
    expect(pass1Json).not.toContain("horizontal-overflow");
    expect(pass1Json).not.toContain("scrollWidth");
    expect(pass1Json).not.toContain("contrastRatio");
    expect(pass1Json).not.toContain('"verdict"');
    expect(pass1Json).not.toContain('"defects"');

    // Verify Pass 2 carries full deterministic evidence
    expect(pkg.pass2DeterministicEvidence.verdict).toBe("fail");
    expect(pkg.pass2DeterministicEvidence.totalCriticalDefects).toBe(1);
    expect(pass2Json).toContain("horizontal-overflow");
    expect(fs.existsSync(files.combinedPath)).toBe(true);
  });

  it("handles missing optional Playwright gracefully with actionable install guidance and closes live browsers safely", async () => {
    const missingResult = await loadOptionalPlaywright({
      importer: async () => {
        throw new Error("Cannot find package 'playwright'");
      },
    });

    expect(missingResult.available).toBe(false);
    if (!missingResult.available) {
      expect(missingResult.installCommand).toBe(PLAYWRIGHT_INSTALL_COMMAND);
      expect(missingResult.reason).toContain("pnpm add -D playwright");
    }

    await expect(
      requireOptionalPlaywright({
        importer: async () => {
          throw new Error("MODULE_NOT_FOUND");
        },
      }),
    ).rejects.toBeInstanceOf(PlaywrightNotInstalledError);

    // Verify live runner orchestration + cleanup via injected fake Playwright module
    let contextClosed = false;
    let browserClosed = false;
    const mock = createMockPageDriver((width) => createCleanProbeBundle(width));
    const fakePlaywright: PlaywrightModuleLike = {
      chromium: {
        async launch() {
          return {
            async newContext() {
              return {
                async newPage() {
                  return mock.driver;
                },
                async close() {
                  contextClosed = true;
                },
              };
            },
            async close() {
              browserClosed = true;
            },
          };
        },
      },
    };

    const liveReport = await runLivePlaywrightAudit({
      url: "http://127.0.0.1:4173/",
      loaderOptions: {
        importer: async () => fakePlaywright,
      },
    });

    expect(liveReport.passed).toBe(true);
    expect(contextClosed).toBe(true);
    expect(browserClosed).toBe(true);
  });

  it("exports accurate pure Node WCAG 2.2 contrast and CSS duration utilities", () => {
    expect(computeContrastRatio({ r: 0, g: 0, b: 0 }, { r: 255, g: 255, b: 255 })).toBe(21);
    expect(computeContrastRatio({ r: 120, g: 120, b: 120 }, { r: 120, g: 120, b: 120 })).toBe(1);
    expect(parseCssDurationToMs("150ms, 0.45s, 200ms")).toEqual([150, 450, 200]);
  });
});
