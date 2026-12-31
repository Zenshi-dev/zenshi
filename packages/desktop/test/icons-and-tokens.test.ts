import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  lintDirectory,
  parseDesignFrontmatter,
  validateDtcgTokens,
} from "../../../bundles/ui-slop-linter/src/index.js";
import {
  APP_ICON_CATALOG,
  DEFAULT_APP_ICON_ID,
  getAppIconDescriptor,
} from "../src/renderer/lib/app-icons.js";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_ROOT = path.resolve(TEST_DIR, "..");
const BUILD_DIR = path.join(DESKTOP_ROOT, "build");
const ICONS_DIR = path.join(BUILD_DIR, "icons");
const MASTERS_DIR = path.join(BUILD_DIR, "masters");
const RENDERER_DIR = path.join(DESKTOP_ROOT, "src", "renderer");

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const EXPECTED_ICON_IDS = [
  "portrait-light",
  "starflower-dark",
  "starflower-light",
] as const;

function readPngDimensions(buf: Buffer): { readonly width: number; readonly height: number } {
  expect(buf.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
  expect(buf.subarray(12, 16).toString("ascii")).toBe("IHDR");
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

function assertValidMultiFrameIco(ico: Buffer): void {
  expect(ico.length).toBeGreaterThan(64);
  expect(ico.readUInt16LE(0)).toBe(0);
  expect(ico.readUInt16LE(2)).toBe(1);
  const frameCount = ico.readUInt16LE(4);
  expect(frameCount).toBe(4);

  const frameSizes: number[] = [];
  for (let i = 0; i < frameCount; i += 1) {
    const entryOffset = 6 + i * 16;
    const w = ico[entryOffset] === 0 ? 256 : ico[entryOffset]!;
    const h = ico[entryOffset + 1] === 0 ? 256 : ico[entryOffset + 1]!;
    const bytesInRes = ico.readUInt32LE(entryOffset + 8);
    const imageOffset = ico.readUInt32LE(entryOffset + 12);

    expect(w).toBe(h);
    frameSizes.push(w);
    const slice = ico.subarray(imageOffset, imageOffset + bytesInRes);
    const dims = readPngDimensions(slice);
    expect(dims).toEqual({ width: w, height: h });
  }
  expect(frameSizes).toEqual([16, 32, 48, 256]);
}

describe("Canonical Zenshi 3-variant app & tray icons", () => {
  it("generates valid PNG signatures and exact pixel dimensions for default icon.png, icon-256.png, and tray.png", () => {
    const icon512 = fs.readFileSync(path.join(BUILD_DIR, "icon.png"));
    const iconMac1024 = fs.readFileSync(path.join(BUILD_DIR, "icon-mac.png"));
    const icon256 = fs.readFileSync(path.join(BUILD_DIR, "icon-256.png"));
    const tray32 = fs.readFileSync(path.join(BUILD_DIR, "tray.png"));

    expect(readPngDimensions(icon512)).toEqual({ width: 512, height: 512 });
    expect(readPngDimensions(iconMac1024)).toEqual({ width: 1024, height: 1024 });
    expect(readPngDimensions(icon256)).toEqual({ width: 256, height: 256 });
    expect(readPngDimensions(tray32)).toEqual({ width: 32, height: 32 });

    // Default icon-256.png & icon.ico match Logo 1 ("portrait-light")
    expect(icon256.equals(fs.readFileSync(path.join(ICONS_DIR, "portrait-light.png")))).toBe(true);
  });

  it("generates valid multi-resolution ICO, 256px PNG, 32px tray PNG, and 512px master for all 3 switchable logos", () => {
    assertValidMultiFrameIco(fs.readFileSync(path.join(BUILD_DIR, "icon.ico")));

    expect(DEFAULT_APP_ICON_ID).toBe("portrait-light");
    expect(APP_ICON_CATALOG.map((i) => i.id)).toEqual([...EXPECTED_ICON_IDS]);

    for (const id of EXPECTED_ICON_IDS) {
      const master512 = fs.readFileSync(path.join(MASTERS_DIR, `${id}.png`));
      const variant256 = fs.readFileSync(path.join(ICONS_DIR, `${id}.png`));
      const variantMac512 = fs.readFileSync(path.join(ICONS_DIR, `${id}-mac.png`));
      const variantTray = fs.readFileSync(path.join(ICONS_DIR, `${id}-tray.png`));
      const variantIco = fs.readFileSync(path.join(ICONS_DIR, `${id}.ico`));

      expect(readPngDimensions(master512)).toEqual({ width: 512, height: 512 });
      expect(readPngDimensions(variant256)).toEqual({ width: 256, height: 256 });
      expect(readPngDimensions(variantMac512)).toEqual({ width: 512, height: 512 });
      expect(readPngDimensions(variantTray)).toEqual({ width: 32, height: 32 });
      assertValidMultiFrameIco(variantIco);

      const uiDesc = getAppIconDescriptor(id);
      expect(uiDesc.id).toBe(id);
      expect(uiDesc.dataUrl.startsWith("data:image/png;base64,")).toBe(true);
      const decodedUiPng = Buffer.from(uiDesc.dataUrl.slice("data:image/png;base64,".length), "base64");
      expect(readPngDimensions(decodedUiPng)).toEqual({ width: 128, height: 128 });
    }
  });

  it("includes a crisp SVG master icon framing the default white-background Zenshi portrait", () => {
    const svg = fs.readFileSync(path.join(BUILD_DIR, "icon.svg"), "utf8");
    expect(svg).toContain('viewBox="0 0 24 24"');
    expect(svg).toContain('aria-label="Zenshi"');
    expect(svg).toContain("#FFFFFF");
    expect(svg).toContain("data:image/png;base64,");
  });
});

describe("W3C DTCG tokens.json, DESIGN.md & Zero-Warn Renderer Slop Gate", () => {
  it("validates packages/desktop/tokens.json against W3C DTCG schema and WCAG 2.2 AA with 0 issues", () => {
    const designMd = fs.readFileSync(path.join(DESKTOP_ROOT, "DESIGN.md"), "utf8");
    const meta = parseDesignFrontmatter(designMd);
    expect(meta.schemaVersion).toBe("1.0");
    expect(meta.tokensRef).toBe("./tokens.json");
    expect(meta.allowVioletBrand).toBe(false);

    const rawTokens = JSON.parse(
      fs.readFileSync(path.join(DESKTOP_ROOT, "tokens.json"), "utf8"),
    ) as unknown;
    const result = validateDtcgTokens(rawTokens, {
      allowVioletBrand: meta.allowVioletBrand,
      monoStrict: meta.monoStrict,
    });

    expect(result.valid).toBe(true);
    expect(result.issues).toHaveLength(0);
    expect(result.tokenCount).toBeGreaterThanOrEqual(50);
    expect(result.contrastChecks.length).toBeGreaterThanOrEqual(8);
    for (const check of result.contrastChecks) {
      expect(check.passesAA).toBe(true);
    }
  });

  it("passes bundles/ui-slop-linter across all desktop renderer files with 0 BLOCK and 0 WARN", () => {
    const report = lintDirectory(RENDERER_DIR, {
      tokensPath: path.join(DESKTOP_ROOT, "tokens.json"),
      designPath: path.join(DESKTOP_ROOT, "DESIGN.md"),
    });
    expect(report.passed).toBe(true);
    expect(report.blockCount).toBe(0);
    expect(report.warnCount).toBe(0);
    expect(report.violations).toHaveLength(0);
  });
});
