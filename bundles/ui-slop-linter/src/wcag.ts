import type { HslColor, RgbaColor, WcagContrastCheck } from "./types.js";

/**
 * Standard WCAG 2.2 minimum contrast thresholds.
 */
export const WCAG_AA_NORMAL_TEXT = 4.5;
export const WCAG_AA_LARGE_OR_UI = 3.0;
export const WCAG_AAA_NORMAL_TEXT = 7.0;
export const WCAG_AAA_LARGE_TEXT = 4.5;

/**
 * Clamp a number into [min, max].
 */
function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Parse hex (#rgb, #rgba, #rrggbb, #rrggbbaa), rgb(), rgba(), hsl(), hsla()
 * color strings into normalized RGBA channels (r,g,b in 0..255, a in 0..1).
 */
export function parseCssColor(raw: string): RgbaColor | null {
  const input = raw.trim().toLowerCase();

  // Hex notation
  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(input);
  if (hexMatch) {
    const hex = hexMatch[1]!;
    if (hex.length === 3 || hex.length === 4) {
      const r = Number.parseInt(hex[0]! + hex[0]!, 16);
      const g = Number.parseInt(hex[1]! + hex[1]!, 16);
      const b = Number.parseInt(hex[2]! + hex[2]!, 16);
      const a = hex.length === 4 ? Number.parseInt(hex[3]! + hex[3]!, 16) / 255 : 1;
      return { r, g, b, a };
    }
    const r = Number.parseInt(hex.slice(0, 2), 16);
    const g = Number.parseInt(hex.slice(2, 4), 16);
    const b = Number.parseInt(hex.slice(4, 6), 16);
    const a = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1;
    return { r, g, b, a };
  }

  // rgb() / rgba()
  const rgbMatch =
    /^rgba?\(\s*([0-9.]+%?)\s*[,\s]\s*([0-9.]+%?)\s*[,\s]\s*([0-9.]+%?)(?:\s*[,/]\s*([0-9.]+%?))?\s*\)$/.exec(
      input,
    );
  if (rgbMatch) {
    const parseRgbChannel = (token: string): number => {
      if (token.endsWith("%")) {
        return clamp((Number.parseFloat(token.slice(0, -1)) / 100) * 255, 0, 255);
      }
      return clamp(Number.parseFloat(token), 0, 255);
    };
    const parseAlpha = (token: string | undefined): number => {
      if (token === undefined) return 1;
      if (token.endsWith("%")) {
        return clamp(Number.parseFloat(token.slice(0, -1)) / 100, 0, 1);
      }
      return clamp(Number.parseFloat(token), 0, 1);
    };
    return {
      r: parseRgbChannel(rgbMatch[1]!),
      g: parseRgbChannel(rgbMatch[2]!),
      b: parseRgbChannel(rgbMatch[3]!),
      a: parseAlpha(rgbMatch[4]),
    };
  }

  // hsl() / hsla()
  const hslMatch =
    /^hsla?\(\s*(-?[0-9.]+)(?:deg)?\s*[,\s]\s*([0-9.]+)%\s*[,\s]\s*([0-9.]+)%(?:\s*[,/]\s*([0-9.]+%?))?\s*\)$/.exec(
      input,
    );
  if (hslMatch) {
    const hRaw = Number.parseFloat(hslMatch[1]!);
    const h = ((hRaw % 360) + 360) % 360;
    const s = clamp(Number.parseFloat(hslMatch[2]!) / 100, 0, 1);
    const l = clamp(Number.parseFloat(hslMatch[3]!) / 100, 0, 1);
    const aToken = hslMatch[4];
    const a =
      aToken === undefined
        ? 1
        : aToken.endsWith("%")
          ? clamp(Number.parseFloat(aToken.slice(0, -1)) / 100, 0, 1)
          : clamp(Number.parseFloat(aToken), 0, 1);

    const { r, g, b } = hslToRgb(h, s, l);
    return { r, g, b, a };
  }

  return null;
}

/**
 * Convert HSL (h in 0..360, s/l in 0..1) to 0..255 sRGB channels.
 */
function hslToRgb(h: number, s: number, l: number): { r: number; g: number; b: number } {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;

  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (h < 60) {
    r1 = c;
    g1 = x;
  } else if (h < 120) {
    r1 = x;
    g1 = c;
  } else if (h < 180) {
    g1 = c;
    b1 = x;
  } else if (h < 240) {
    g1 = x;
    b1 = c;
  } else if (h < 300) {
    r1 = x;
    b1 = c;
  } else {
    r1 = c;
    b1 = x;
  }

  return {
    r: Math.round((r1 + m) * 255),
    g: Math.round((g1 + m) * 255),
    b: Math.round((b1 + m) * 255),
  };
}

/**
 * Convert sRGB (0..255) to HSL (h in 0..360, s/l in 0..1).
 */
export function rgbToHsl(color: RgbaColor): HslColor {
  const r = color.r / 255;
  const g = color.g / 255;
  const b = color.b / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const l = (max + min) / 2;

  if (delta === 0) {
    return { h: 0, s: 0, l };
  }

  const s = delta / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (max === r) {
    h = 60 * (((g - b) / delta) % 6);
  } else if (max === g) {
    h = 60 * ((b - r) / delta + 2);
  } else {
    h = 60 * ((r - g) / delta + 4);
  }

  if (h < 0) h += 360;
  return { h, s, l };
}

/**
 * Alpha-composite a foreground RGBA color over an opaque background color.
 */
export function compositeOver(fg: RgbaColor, bg: RgbaColor): RgbaColor {
  const alpha = clamp(fg.a, 0, 1);
  if (alpha >= 1) {
    return { r: fg.r, g: fg.g, b: fg.b, a: 1 };
  }
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
    a: 1,
  };
}

/**
 * Linearize a single 8-bit sRGB channel per WCAG 2.2 (IEC 61966-2-1 threshold 0.04045).
 */
function linearizeSrgbChannel(channel255: number): number {
  const s = clamp(channel255 / 255, 0, 1);
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

/**
 * Compute WCAG 2.2 sRGB relative luminance `L` in `[0, 1]`.
 */
export function relativeLuminance(color: RgbaColor): number {
  const r = linearizeSrgbChannel(color.r);
  const g = linearizeSrgbChannel(color.g);
  const b = linearizeSrgbChannel(color.b);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Compute exact WCAG 2.2 contrast ratio `(L1 + 0.05) / (L2 + 0.05)` in `[1, 21]`.
 * Supports alpha compositing when foreground is semi-transparent.
 */
export function contrastRatio(foreground: RgbaColor | string, background: RgbaColor | string): number {
  const fgParsed = typeof foreground === "string" ? parseCssColor(foreground) : foreground;
  const bgParsed = typeof background === "string" ? parseCssColor(background) : background;

  if (!fgParsed || !bgParsed) {
    throw new Error(
      `Invalid CSS color in contrast calculation: foreground="${String(foreground)}", background="${String(background)}"`,
    );
  }

  const effectiveFg = fgParsed.a < 1 ? compositeOver(fgParsed, bgParsed) : fgParsed;
  const lumFg = relativeLuminance(effectiveFg);
  const lumBg = relativeLuminance(bgParsed);
  const lighter = Math.max(lumFg, lumBg);
  const darker = Math.min(lumFg, lumBg);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Evaluate a named foreground/background pair against WCAG 2.2 AA and AAA thresholds.
 */
export function evaluateWcagPair(
  pair: string,
  foreground: string,
  background: string,
  level: "normal-text" | "large-or-ui" = "normal-text",
): WcagContrastCheck {
  const rawRatio = contrastRatio(foreground, background);
  const ratio = Math.round(rawRatio * 100) / 100;
  const requiredRatio = level === "normal-text" ? WCAG_AA_NORMAL_TEXT : WCAG_AA_LARGE_OR_UI;
  const aaaThreshold = level === "normal-text" ? WCAG_AAA_NORMAL_TEXT : WCAG_AAA_LARGE_TEXT;

  return {
    pair,
    foreground,
    background,
    ratio,
    requiredRatio,
    passesAA: rawRatio >= requiredRatio,
    passesAAA: rawRatio >= aaaThreshold,
    level,
  };
}

/**
 * Determine whether a color sits inside the banned violet/indigo cliché band
 * (hue in [235°, 310°] with non-neutral chromatic saturation).
 */
export function isVioletIndigoClichéColor(color: RgbaColor): boolean {
  const { h, s, l } = rgbToHsl(color);
  // Ignore near-neutral darks, lights, and low-chroma tinted grays.
  if (s < 0.22 || l < 0.12 || l > 0.92) {
    return false;
  }
  return h >= 235 && h <= 310;
}

/**
 * Check if a color matches untinted pure black (#000000), dead mid-gray (#808080),
 * or stark pure white (#ffffff).
 */
export function isUntintedPureNeutral(color: RgbaColor): "black" | "gray" | "white" | null {
  const r = Math.round(color.r);
  const g = Math.round(color.g);
  const b = Math.round(color.b);
  if (r === 0 && g === 0 && b === 0) return "black";
  if (r === 128 && g === 128 && b === 128) return "gray";
  if (r === 255 && g === 255 && b === 255) return "white";
  return null;
}
