import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  SLOP_RULES,
  checkNestedRadiusLaw,
  compileTokensToThemeCss,
  contrastRatio,
  evaluateWcagPair,
  formatHumanReport,
  formatJsonReport,
  lintDirectory,
  lintFiles,
  lintSource,
  parseCssColor,
  parseDesignFrontmatter,
  relativeLuminance,
  runCli,
  validateDtcgTokens,
} from "../src/index.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createValidDtcgTokens(): Record<string, unknown> {
  return {
    $schema: "https://zenshi.dev/schemas/design-tokens.dtcg.v1.json",
    meta: {
      archetype: "warm-archival-paper",
      polarity: "light",
      antiSlopProfile: "strict",
    },
    color: {
      bg: { $type: "color", $value: "#F6F4EF" },
      surface: { $type: "color", $value: "#EDEAE2" },
      ink: { $type: "color", $value: "#1A1916" },
      muted: { $type: "color", $value: "#5E5B53" },
      border: { $type: "color", $value: "#D4CFC3" },
      accent: { $type: "color", $value: "#1E5631" },
      accentInk: { $type: "color", $value: "#F6F4EF" },
      semantic: {
        ok: { $type: "color", $value: "#1E6B45" },
        warn: { $type: "color", $value: "#8A4F0F" },
        danger: { $type: "color", $value: "#B42318" },
      },
    },
    typography: {
      display: { $type: "fontFamily", $value: ["Newsreader", "Georgia", "serif"] },
      body: { $type: "fontFamily", $value: ["IBM Plex Sans", "system-ui", "sans-serif"] },
      mono: { $type: "fontFamily", $value: ["JetBrains Mono", "monospace"] },
      scaleRatio: { $type: "number", $value: 1.25 },
      baseSize: { $type: "dimension", $value: "14px" },
      measureMax: { $type: "dimension", $value: "66ch" },
    },
    spacing: {
      unit: { $type: "dimension", $value: "4px" },
      "1": { $type: "dimension", $value: "4px" },
      "2": { $type: "dimension", $value: "8px" },
      "4": { $type: "dimension", $value: "16px" },
      "6": { $type: "dimension", $value: "24px" },
    },
    radius: {
      none: { $type: "dimension", $value: "0px" },
      sm: { $type: "dimension", $value: "4px" },
      md: { $type: "dimension", $value: "8px" },
    },
    motion: {
      microMs: { $type: "duration", $value: "120ms" },
      standardMs: { $type: "duration", $value: "200ms" },
      overlayMs: { $type: "duration", $value: "280ms" },
      easeOut: { $type: "cubicBezier", $value: [0.16, 1, 0.3, 1] },
    },
  };
}

describe("@zenshi/bundle-ui-slop-linter — rule catalog", () => {
  it("defines exactly 20 static rules: 13 BLOCK and 7 WARN", () => {
    expect(SLOP_RULES).toHaveLength(20);
    const blockRules = SLOP_RULES.filter((r) => r.severity === "BLOCK");
    const warnRules = SLOP_RULES.filter((r) => r.severity === "WARN");
    expect(blockRules).toHaveLength(13);
    expect(warnRules).toHaveLength(7);

    const uniqueIds = new Set(SLOP_RULES.map((r) => r.id));
    expect(uniqueIds.size).toBe(20);
  });

  it("evaluates Nested Radius Law accurately", () => {
    expect(checkNestedRadiusLaw(8, 4, 4)).toMatchObject({
      maxAllowedInnerPx: 4,
      valid: true,
    });
    expect(checkNestedRadiusLaw(8, 4, 6)).toMatchObject({
      maxAllowedInnerPx: 4,
      valid: false,
    });
    expect(checkNestedRadiusLaw(8, 12, 0)).toMatchObject({
      maxAllowedInnerPx: 0,
      valid: true,
    });
    expect(checkNestedRadiusLaw(8, 12, 2)).toMatchObject({
      maxAllowedInnerPx: 0,
      valid: false,
    });
  });
});

describe("@zenshi/bundle-ui-slop-linter — WCAG 2.2 sRGB contrast calculator", () => {
  it("computes exact sRGB relative luminance and contrast ratios", () => {
    const black = parseCssColor("#000000")!;
    const white = parseCssColor("#ffffff")!;
    expect(relativeLuminance(black)).toBeCloseTo(0, 6);
    expect(relativeLuminance(white)).toBeCloseTo(1, 6);
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 2);

    // Verified palette pairs
    expect(contrastRatio("#181816", "#F5F3EE")).toBeGreaterThan(15.5);
    expect(contrastRatio("#5A5852", "#F5F3EE")).toBeGreaterThan(6.0);
    expect(contrastRatio("#C43B1B", "#F5F3EE")).toBeGreaterThan(4.5);

    const failing = evaluateWcagPair("low-contrast", "#999999", "#ffffff", "normal-text");
    expect(failing.passesAA).toBe(false);
    expect(failing.ratio).toBeLessThan(3.0);

    const largePass = evaluateWcagPair("ui-border", "#767676", "#ffffff", "large-or-ui");
    expect(largePass.passesAA).toBe(true);
    expect(largePass.ratio).toBeGreaterThanOrEqual(4.5);

    // Alpha compositing support
    const alphaRatio = contrastRatio("rgba(0, 0, 0, 0.5)", "#ffffff");
    expect(alphaRatio).toBeGreaterThan(3.5);
    expect(alphaRatio).toBeLessThan(4.5);

    // HSL color parsing
    const hslRatio = contrastRatio("hsl(0, 0%, 10%)", "hsl(40, 20%, 96%)");
    expect(hslRatio).toBeGreaterThan(14);
  });
});

describe("@zenshi/bundle-ui-slop-linter — W3C DTCG tokens validator", () => {
  it("validates compliant W3C DTCG tokens and compiles Tailwind v4 @theme CSS", () => {
    const tokens = createValidDtcgTokens();
    const res = validateDtcgTokens(tokens);
    expect(res.valid).toBe(true);
    expect(res.issues).toHaveLength(0);
    expect(res.contrastChecks.length).toBeGreaterThanOrEqual(8);
    expect(res.contrastChecks.every((c) => c.passesAA)).toBe(true);

    const css = compileTokensToThemeCss(tokens);
    expect(css).toContain("@theme {");
    expect(css).toContain("--color-bg: #F6F4EF;");
    expect(css).toContain("--font-display:");
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
  });

  it("blocks low-contrast pairs, violet cliché accent, off-grid spacing, and overshoot easing", () => {
    const bad = createValidDtcgTokens();
    const color = bad["color"] as Record<string, Record<string, unknown>>;
    color["muted"] = { $type: "color", $value: "#C4C2BC" }; // fails AA on #F6F4EF
    color["accent"] = { $type: "color", $value: "#7C3AED" }; // violet cliché
    const spacing = bad["spacing"] as Record<string, Record<string, unknown>>;
    spacing["odd"] = { $type: "dimension", $value: "13px" };
    const motion = bad["motion"] as Record<string, Record<string, unknown>>;
    motion["easeOut"] = { $type: "cubicBezier", $value: [0.34, 1.56, 0.64, 1] };

    const res = validateDtcgTokens(bad);
    expect(res.valid).toBe(false);
    const codes = new Set(res.issues.map((i) => i.code));
    expect(codes.has("WCAG-CONTRAST-FAIL")).toBe(true);
    expect(codes.has("DTCG-COLOR-VIOLET")).toBe(true);
    expect(codes.has("DTCG-SPACING-GRID")).toBe(true);
    expect(codes.has("DTCG-MOTION-OVERSHOOT")).toBe(true);

    // Explicit allowVioletBrand removes DTCG-COLOR-VIOLET
    const exempted = validateDtcgTokens(bad, { allowVioletBrand: true });
    expect(exempted.issues.some((i) => i.code === "DTCG-COLOR-VIOLET")).toBe(false);
  });

  it("parses DESIGN.md frontmatter flags cleanly", () => {
    const md = [
      "---",
      'schema_version: "1.0"',
      'archetype: "swiss-editorial-light"',
      'polarity: "light"',
      'tokens_ref: "./tokens.json"',
      'allowed_radius_steps: ["0px", "4px", "6px"]',
      "accent_budget_max_pct: 10",
      "motion_budget_ms: 260",
      "allow_violet_brand: true",
      "mono_strict: false",
      "---",
      "# Rationale",
    ].join("\n");

    const parsed = parseDesignFrontmatter(md);
    expect(parsed.archetype).toBe("swiss-editorial-light");
    expect(parsed.polarity).toBe("light");
    expect(parsed.allowVioletBrand).toBe(true);
    expect(parsed.monoStrict).toBe(false);
    expect(parsed.allowedRadiusSteps).toEqual(["0px", "4px", "6px"]);
  });
});

describe("@zenshi/bundle-ui-slop-linter — static detection (100% detection & 0% false positives)", () => {
  it("detects ALL 13 BLOCK rules and ALL 7 WARN rules on an AI-slop fixture", () => {
    const sloppyTsx = `
import React from "react";

const sparklineValues = [12, 19, 25, 34, 48, 63];

export function SloppyLanding() {
  return (
    <div style={{ fontFamily: "Inter, sans-serif", color: "#000000" }}>
      <section className="text-center bg-gradient-to-r from-indigo-500 via-purple-600 to-fuchsia-500">
        <h1 className="bg-clip-text text-transparent bg-gradient-to-r from-indigo-400 to-purple-500">
          🚀 Elevate and Unleash Seamless AI-Powered Productivity
        </h1>
        <p className="max-w-[95ch]">
          Acme Corp empowers next-gen teams with supercharge workflows and Sarah Chen loves our dashboard.
        </p>
        <button className="rounded-full outline-none duration-700 animate-bounce bg-[#6366f1] p-[13px] text-[9px]">
          ✨ Launch Now
        </button>
        <a href="#pricing" className="rounded-full transition ease-in duration-500">
          See Demo
        </a>
      </section>

      <div className="backdrop-blur-md">
        <div className="backdrop-blur-lg">
          <div className="backdrop-blur-sm">
            <span className="animate-pulse">Live</span>
          </div>
        </div>
      </div>

      <div className="border bg-surface rounded-xl p-2">
        <div className="border bg-surface rounded-xl p-2">
          <div className="border bg-surface rounded-2xl p-2">
            <span className="rounded-sm">R1</span>
            <span className="rounded-md">R2</span>
            <span className="rounded-3xl">R3</span>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-[19px]">
        <div><svg /><h3 className="text-black">Fast</h3><p>Desc 1</p></div>
        <div><svg /><h3>Smart</h3><p>Desc 2</p></div>
        <div><svg /><h3>Scale</h3><p>Desc 3</p></div>
      </div>

      <div className="metric-card">
        <span className="kpi-value">99.98%</span>
        <svg><polyline points="0,40 20,30 40,20 60,5" /></svg>
      </div>
    </div>
  );
}
`;

    const report = lintSource("SloppyLanding.tsx", sloppyTsx);
    expect(report.passed).toBe(false);
    expect(report.exitCode).toBe(1);

    const detected = new Set(report.violations.map((v) => v.ruleId));

    // Assert ALL 13 BLOCK rules triggered
    const expectedBlocks = [
      "L-CLR-01",
      "L-CLR-03",
      "L-CLR-04",
      "L-GLS-01",
      "L-TYP-01",
      "L-TYP-02",
      "L-LAY-01",
      "L-SPC-01",
      "L-ICO-01",
      "L-DAT-01",
      "L-MOT-01",
      "L-A11Y-01",
      "L-A11Y-02",
    ] as const;
    for (const ruleId of expectedBlocks) {
      expect(detected.has(ruleId), `Expected BLOCK rule ${ruleId} to trigger`).toBe(true);
    }

    // Assert ALL 7 WARN rules triggered
    const expectedWarns = [
      "L-CLR-02",
      "L-TYP-03",
      "L-TYP-04",
      "L-LAY-02",
      "L-RAD-01",
      "L-DAT-02",
      "L-CPY-01",
    ] as const;
    for (const ruleId of expectedWarns) {
      expect(detected.has(ruleId), `Expected WARN rule ${ruleId} to trigger`).toBe(true);
    }
  });

  it("detects CSS-level violet gradients, overshoot bezier, and outline: none", () => {
    const sloppyCss = `
.hero {
  background: linear-gradient(135deg, #6366f1 0%, #a855f7 100%);
  -webkit-background-clip: text;
  font-family: "Inter", sans-serif;
  font-size: 10px;
  transition: transform 650ms cubic-bezier(0.34, 1.56, 0.64, 1);
  outline: none;
}
`;
    const report = lintSource("hero.css", sloppyCss);
    const ids = new Set(report.violations.map((v) => v.ruleId));
    expect(ids.has("L-CLR-01")).toBe(true);
    expect(ids.has("L-CLR-03")).toBe(true);
    expect(ids.has("L-CLR-04")).toBe(true);
    expect(ids.has("L-TYP-01")).toBe(true);
    expect(ids.has("L-TYP-02")).toBe(true);
    expect(ids.has("L-MOT-01")).toBe(true);
    expect(ids.has("L-A11Y-01")).toBe(true);
    expect(ids.has("L-A11Y-02")).toBe(true);
  });

  it("produces ZERO violations (0% false positives) on a clean token-compliant project", () => {
    const dir = makeTempDir("zenshi-clean-ui-");
    const tokens = createValidDtcgTokens();
    const tokensCss = compileTokensToThemeCss(tokens);

    fs.writeFileSync(
      path.join(dir, "DESIGN.md"),
      [
        "---",
        'schema_version: "1.0"',
        'archetype: "warm-archival-paper"',
        'polarity: "light"',
        'tokens_ref: "./tokens.json"',
        'anti_slop_profile: "strict"',
        'allowed_radius_steps: ["0px", "4px", "8px"]',
        "accent_budget_max_pct: 10",
        "motion_budget_ms: 280",
        "---",
        "",
        "# Rationale",
        "- Warm archival reading workbench with crisp hairline sections.",
      ].join("\n"),
      "utf8",
    );
    fs.writeFileSync(path.join(dir, "tokens.json"), JSON.stringify(tokens, null, 2), "utf8");
    fs.writeFileSync(path.join(dir, "tokens.css"), tokensCss, "utf8");

    const cleanComponent = `
import React from "react";

export function WorkspaceShell() {
  return (
    <div className="min-h-screen bg-bg text-ink font-body flex">
      <nav className="w-[224px] border-r border-border bg-surface p-4">
        <a
          href="#sessions"
          className="block py-2 text-sm text-ink rounded-sm transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          01 Sessions
        </a>
        <button
          type="button"
          className="mt-2 px-3 py-2 text-sm rounded-sm bg-accent text-accent-ink transition-opacity duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          Run Check
        </button>
      </nav>
      <main className="flex-1 p-6">
        <section className="border-t border-border pt-6 max-w-[66ch]">
          <h1 className="font-display text-2xl text-ink">Local Workspace Audit</h1>
          <p className="mt-2 text-muted max-w-[65ch]">
            Inspect repository diffs, run deterministic verification checks, and review branch history without external dependencies.
          </p>
        </section>
        <div className="mt-6 border border-border bg-surface rounded-lg p-1">
          <div className="rounded p-3">
            <span className="metric-readout font-mono tabular-nums">142 ms</span>
          </div>
        </div>
      </main>
    </div>
  );
}
`;
    fs.writeFileSync(path.join(dir, "WorkspaceShell.tsx"), cleanComponent, "utf8");

    const report = lintDirectory(dir);
    expect(report.violations).toEqual([]);
    expect(report.blockCount).toBe(0);
    expect(report.warnCount).toBe(0);
    expect(report.passed).toBe(true);
    expect(report.exitCode).toBe(0);
    expect(report.tokensValidation?.valid).toBe(true);
    expect(report.designMetadata?.archetype).toBe("warm-archival-paper");

    // Verify CLI exit code 0 and both formatters
    const cliHuman = runCli([dir]);
    expect(cliHuman.exitCode).toBe(0);
    expect(cliHuman.stdout).toContain("PASS");

    const cliJson = runCli([dir, "--format", "json"]);
    expect(cliJson.exitCode).toBe(0);
    const parsedJson = JSON.parse(cliJson.stdout) as { passed: boolean; blockCount: number };
    expect(parsedJson.passed).toBe(true);
    expect(parsedJson.blockCount).toBe(0);

    expect(formatHumanReport(report)).toContain("PASS");
    expect(JSON.parse(formatJsonReport(report))).toMatchObject({ exitCode: 0, passed: true });
  });

  it("returns exit code 2 for invalid CLI arguments or missing target path", () => {
    expect(runCli([]).exitCode).toBe(2);
    expect(runCli(["--unknown-flag"]).exitCode).toBe(2);
    expect(runCli(["--format", "xml", "."]).exitCode).toBe(2);
    expect(runCli([path.join(os.tmpdir(), "nonexistent-zenshi-dir-99999")]).exitCode).toBe(2);

    const listResult = runCli(["--list-rules", "--format", "json"]);
    expect(listResult.exitCode).toBe(0);
    expect(JSON.parse(listResult.stdout)).toHaveLength(20);
  });

  it("honors global reduced-motion rule across multi-file projects", () => {
    const animatedWithoutFallback = lintFiles([
      {
        filePath: "Button.tsx",
        content: `<button className="transition-colors duration-150">Save</button>`,
      },
    ]);
    expect(animatedWithoutFallback.violations.some((v) => v.ruleId === "L-A11Y-01")).toBe(true);

    const animatedWithGlobalCss = lintFiles([
      {
        filePath: "tokens.css",
        content: `@media (prefers-reduced-motion: reduce) { * { transition-duration: 0.01ms !important; } }`,
      },
      {
        filePath: "Button.tsx",
        content: `<button className="transition-colors duration-150">Save</button>`,
      },
    ]);
    expect(animatedWithGlobalCss.violations.some((v) => v.ruleId === "L-A11Y-01")).toBe(false);
  });
});
