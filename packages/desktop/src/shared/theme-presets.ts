/**
 * Dual-mode seed-driven Studio Theme Engine with 18 built-in presets (7 Light +
 * 11 Dark), 18-token syntax highlighting maps, WCAG 2.1 AA contrast computation,
 * Strong Contrast mode, Daltonized colorblind-safe diff/status overrides, and
 * JSON/JSONC theme bundle import/export.
 */

import type { AppearanceSettings, ResolvedTheme, ThemeSeedOverrides } from "./contracts.js";

export interface SyntaxTokenPalette {
  readonly comment: string;
  readonly punctuation: string;
  readonly property: string;
  readonly deleted: string;
  readonly inserted: string;
  readonly tag: string;
  readonly constant: string;
  readonly number: string;
  readonly string: string;
  readonly attrName: string;
  readonly builtin: string;
  readonly operator: string;
  readonly variable: string;
  readonly attrValue: string;
  readonly keyword: string;
  readonly function: string;
  readonly className: string;
  readonly regex: string;
}

export interface StudioThemePreset {
  readonly id: string;
  readonly label: string;
  readonly mode: ResolvedTheme;
  readonly background: string;
  readonly foreground: string;
  readonly primary: string;
  readonly primaryForeground?: string;
  readonly codeForeground?: string;
  readonly syntax: SyntaxTokenPalette;
}

export const LIGHT_THEME_PRESETS: readonly StudioThemePreset[] = [
  {
    id: "Default Light",
    label: "Default Light",
    mode: "light",
    background: "#F8F8F9",
    foreground: "#101114",
    primary: "#2563C9",
    primaryForeground: "#FFFFFF",
    codeForeground: "#1B4B72",
    syntax: {
      comment: "#64748B",
      punctuation: "#64748B",
      property: "#990055",
      deleted: "#B82828",
      inserted: "#236B3B",
      tag: "#990055",
      constant: "#990055",
      number: "#990055",
      string: "#2E6F1E",
      attrName: "#2E6F1E",
      builtin: "#2E6F1E",
      operator: "#8A5A20",
      variable: "#B45309",
      attrValue: "#006699",
      keyword: "#006699",
      function: "#C2255C",
      className: "#C2255C",
      regex: "#B45309",
    },
  },
  {
    id: "Crystal Daylight",
    label: "Crystal Daylight",
    mode: "light",
    background: "#EBF0F7",
    foreground: "#111827",
    primary: "#1D57C4",
    primaryForeground: "#FFFFFF",
    syntax: {
      comment: "#64748B",
      punctuation: "#475569",
      property: "#990055",
      deleted: "#B82828",
      inserted: "#236B3B",
      tag: "#990055",
      constant: "#B45309",
      number: "#B45309",
      string: "#166534",
      attrName: "#166534",
      builtin: "#0369A1",
      operator: "#8A5A20",
      variable: "#111827",
      attrValue: "#006699",
      keyword: "#1D4ED8",
      function: "#BE185D",
      className: "#B45309",
      regex: "#B45309",
    },
  },
  {
    id: "Warm Alabaster",
    label: "Warm Alabaster",
    mode: "light",
    background: "#ECE7DF",
    foreground: "#1C1A17",
    primary: "#1F5AC0",
    primaryForeground: "#FFFFFF",
    syntax: {
      comment: "#78716C",
      punctuation: "#57534E",
      property: "#9A3412",
      deleted: "#B91C1C",
      inserted: "#15803D",
      tag: "#9A3412",
      constant: "#B45309",
      number: "#B45309",
      string: "#166534",
      attrName: "#A16207",
      builtin: "#0369A1",
      operator: "#92400E",
      variable: "#1C1A17",
      attrValue: "#166534",
      keyword: "#1F5AC0",
      function: "#9D174D",
      className: "#A16207",
      regex: "#9A3412",
    },
  },
  {
    id: "Sakura Daylight",
    label: "Sakura Daylight",
    mode: "light",
    background: "#FDF4F7",
    foreground: "#26121C",
    primary: "#C2255C",
    primaryForeground: "#FFFFFF",
    codeForeground: "#9D174D",
    syntax: {
      comment: "#865A6E",
      punctuation: "#75495D",
      property: "#9D174D",
      deleted: "#BE123C",
      inserted: "#15803D",
      tag: "#C2255C",
      constant: "#B45309",
      number: "#B45309",
      string: "#15803D",
      attrName: "#A16207",
      builtin: "#BE185D",
      operator: "#0284C7",
      variable: "#26121C",
      attrValue: "#15803D",
      keyword: "#C2255C",
      function: "#1D4ED8",
      className: "#A16207",
      regex: "#BE185D",
    },
  },
  {
    id: "Catppuccin",
    label: "Catppuccin",
    mode: "light",
    background: "#EAECF0",
    foreground: "#4C4F69",
    primary: "#8839EF",
    primaryForeground: "#FFFFFF",
    syntax: {
      comment: "#7C7F93",
      punctuation: "#7C7F93",
      property: "#1E66F5",
      deleted: "#D20F39",
      inserted: "#40A02B",
      tag: "#8839EF",
      constant: "#FE640B",
      number: "#FE640B",
      string: "#40A02B",
      attrName: "#DF8E1D",
      builtin: "#D20F39",
      operator: "#04A5E5",
      variable: "#4C4F69",
      attrValue: "#40A02B",
      keyword: "#8839EF",
      function: "#1E66F5",
      className: "#DF8E1D",
      regex: "#EA76CB",
    },
  },
  {
    id: "Everforest",
    label: "Everforest",
    mode: "light",
    background: "#F8F0DC",
    foreground: "#5C6A72",
    primary: "#4E7525",
    primaryForeground: "#F8F0DC",
    codeForeground: "#2D7A58",
    syntax: {
      comment: "#708073",
      punctuation: "#5C6A72",
      property: "#267DA8",
      deleted: "#D13835",
      inserted: "#547300",
      tag: "#D13835",
      constant: "#B84692",
      number: "#B84692",
      string: "#547300",
      attrName: "#A67200",
      builtin: "#C75B12",
      operator: "#C75B12",
      variable: "#5C6A72",
      attrValue: "#547300",
      keyword: "#D13835",
      function: "#247A58",
      className: "#A67200",
      regex: "#B84692",
    },
  },
  {
    id: "Gruvbox Material",
    label: "Gruvbox Material",
    mode: "light",
    background: "#F9F5D7",
    foreground: "#4F3829",
    primary: "#C35E0A",
    primaryForeground: "#FFFFFF",
    syntax: {
      comment: "#928374",
      punctuation: "#7C6F64",
      property: "#45707A",
      deleted: "#C14A4A",
      inserted: "#6C782E",
      tag: "#C35E0A",
      constant: "#945E80",
      number: "#945E80",
      string: "#6C782E",
      attrName: "#B47109",
      builtin: "#4C7A5D",
      operator: "#C35E0A",
      variable: "#4F3829",
      attrValue: "#6C782E",
      keyword: "#C14A4A",
      function: "#6C782E",
      className: "#B47109",
      regex: "#4C7A5D",
    },
  },
  {
    id: "One Light",
    label: "One Light",
    mode: "light",
    background: "#F5F5F5",
    foreground: "#383A42",
    primary: "#4078F2",
    primaryForeground: "#FFFFFF",
    syntax: {
      comment: "#A0A1A7",
      punctuation: "#383A42",
      property: "#E45649",
      deleted: "#E45649",
      inserted: "#449344",
      tag: "#E45649",
      constant: "#986801",
      number: "#986801",
      string: "#449344",
      attrName: "#986801",
      builtin: "#C18401",
      operator: "#0184BC",
      variable: "#E45649",
      attrValue: "#449344",
      keyword: "#A626A4",
      function: "#4078F2",
      className: "#C18401",
      regex: "#0184BC",
    },
  },
  {
    id: "Solarized Light",
    label: "Solarized Light",
    mode: "light",
    background: "#FAF4E5",
    foreground: "#435155",
    primary: "#CB4B16",
    primaryForeground: "#FFFFFF",
    syntax: {
      comment: "#93A1A1",
      punctuation: "#657B83",
      property: "#268BD2",
      deleted: "#DC322F",
      inserted: "#859900",
      tag: "#268BD2",
      constant: "#D33682",
      number: "#D33682",
      string: "#2AA198",
      attrName: "#93A1A1",
      builtin: "#B58900",
      operator: "#859900",
      variable: "#268BD2",
      attrValue: "#2AA198",
      keyword: "#859900",
      function: "#268BD2",
      className: "#B58900",
      regex: "#CB4B16",
    },
  },
];

export const DARK_THEME_PRESETS: readonly StudioThemePreset[] = [
  {
    id: "Default Dark",
    label: "Default Dark",
    mode: "dark",
    background: "#0B0C0E",
    foreground: "#F3F4F7",
    primary: "#4F8FF7",
    primaryForeground: "#081020",
    syntax: {
      comment: "#8292A2",
      punctuation: "#CBD5E1",
      property: "#F09D67",
      deleted: "#EF6B6B",
      inserted: "#6BCB84",
      tag: "#F2798F",
      constant: "#F0B866",
      number: "#F0A36B",
      string: "#8BD48A",
      attrName: "#E5C07B",
      builtin: "#6CC4DC",
      operator: "#D9AD7C",
      variable: "#F2A56B",
      attrValue: "#8BD48A",
      keyword: "#6CA4FA",
      function: "#76C7E2",
      className: "#E5C07B",
      regex: "#F09070",
    },
  },
  {
    id: "Obsidian Deep",
    label: "Obsidian Deep",
    mode: "dark",
    background: "#0A0B0E",
    foreground: "#F3F4F7",
    primary: "#4F8FF7",
    primaryForeground: "#081020",
    syntax: {
      comment: "#7C8698",
      punctuation: "#CBD5E1",
      property: "#F09D67",
      deleted: "#EF6B6B",
      inserted: "#6BCB84",
      tag: "#F2798F",
      constant: "#F0B866",
      number: "#F0A36B",
      string: "#8BD48A",
      attrName: "#E5C07B",
      builtin: "#6CC4DC",
      operator: "#D9AD7C",
      variable: "#F3F4F7",
      attrValue: "#8BD48A",
      keyword: "#6CA4FA",
      function: "#76C7E2",
      className: "#E5C07B",
      regex: "#F09070",
    },
  },
  {
    id: "Warm Charcoal",
    label: "Warm Charcoal",
    mode: "dark",
    background: "#111110",
    foreground: "#F2EFE9",
    primary: "#E2A84B",
    primaryForeground: "#14120E",
    syntax: {
      comment: "#8A857B",
      punctuation: "#D6D2C9",
      property: "#F0A36B",
      deleted: "#EF6B6B",
      inserted: "#8BD48A",
      tag: "#E2A84B",
      constant: "#F0B866",
      number: "#F0A36B",
      string: "#8BD48A",
      attrName: "#E5C07B",
      builtin: "#76C7E2",
      operator: "#D9AD7C",
      variable: "#F2EFE9",
      attrValue: "#8BD48A",
      keyword: "#E2A84B",
      function: "#76C7E2",
      className: "#E5C07B",
      regex: "#F09070",
    },
  },
  {
    id: "Catppuccin",
    label: "Catppuccin",
    mode: "dark",
    background: "#24273A",
    foreground: "#CAD3F5",
    primary: "#C6A0F6",
    primaryForeground: "#181926",
    syntax: {
      comment: "#939AB7",
      punctuation: "#939AB7",
      property: "#8AADF4",
      deleted: "#ED8796",
      inserted: "#A6DA95",
      tag: "#C6A0F6",
      constant: "#F5A97F",
      number: "#F5A97F",
      string: "#A6DA95",
      attrName: "#EED49F",
      builtin: "#ED8796",
      operator: "#91D7E3",
      variable: "#CAD3F5",
      attrValue: "#A6DA95",
      keyword: "#C6A0F6",
      function: "#8AADF4",
      className: "#EED49F",
      regex: "#F5BDE6",
    },
  },
  {
    id: "Dracula",
    label: "Dracula",
    mode: "dark",
    background: "#282A36",
    foreground: "#F8F8F2",
    primary: "#BD93F9",
    primaryForeground: "#191A21",
    syntax: {
      comment: "#6272A4",
      punctuation: "#F8F8F2",
      property: "#8BE9FD",
      deleted: "#FF5555",
      inserted: "#50FA7B",
      tag: "#FF79C6",
      constant: "#BD93F9",
      number: "#BD93F9",
      string: "#F1FA8C",
      attrName: "#50FA7B",
      builtin: "#8BE9FD",
      operator: "#FF79C6",
      variable: "#F8F8F2",
      attrValue: "#F1FA8C",
      keyword: "#FF79C6",
      function: "#50FA7B",
      className: "#8BE9FD",
      regex: "#FF5555",
    },
  },
  {
    id: "Everforest",
    label: "Everforest",
    mode: "dark",
    background: "#2D353B",
    foreground: "#D3C6AA",
    primary: "#A7C080",
    primaryForeground: "#232A2E",
    codeForeground: "#A7C080",
    syntax: {
      comment: "#9AA69D",
      punctuation: "#A7B3AA",
      property: "#7FBBB3",
      deleted: "#E67E80",
      inserted: "#A7C080",
      tag: "#E67E80",
      constant: "#D699B6",
      number: "#D699B6",
      string: "#A7C080",
      attrName: "#DBBC7F",
      builtin: "#E69875",
      operator: "#E69875",
      variable: "#D3C6AA",
      attrValue: "#A7C080",
      keyword: "#E67E80",
      function: "#83C092",
      className: "#DBBC7F",
      regex: "#D699B6",
    },
  },
  {
    id: "Gruvbox Material",
    label: "Gruvbox Material",
    mode: "dark",
    background: "#141617",
    foreground: "#D4BE98",
    primary: "#E78A4E",
    primaryForeground: "#141617",
    codeForeground: "#A9B665",
    syntax: {
      comment: "#7C6F64",
      punctuation: "#928374",
      property: "#7DAEA3",
      deleted: "#EA6962",
      inserted: "#A9B665",
      tag: "#E78A4E",
      constant: "#D3869B",
      number: "#D3869B",
      string: "#A9B665",
      attrName: "#D8A657",
      builtin: "#89B482",
      operator: "#E78A4E",
      variable: "#D4BE98",
      attrValue: "#A9B665",
      keyword: "#EA6962",
      function: "#A9B665",
      className: "#D8A657",
      regex: "#89B482",
    },
  },
  {
    id: "Monokai",
    label: "Monokai",
    mode: "dark",
    background: "#272822",
    foreground: "#F8F8F2",
    primary: "#F92672",
    primaryForeground: "#FFFFFF",
    syntax: {
      comment: "#75715E",
      punctuation: "#F8F8F2",
      property: "#F92672",
      deleted: "#F92672",
      inserted: "#A6E22E",
      tag: "#F92672",
      constant: "#AE81FF",
      number: "#AE81FF",
      string: "#E6DB74",
      attrName: "#A6E22E",
      builtin: "#66D9EF",
      operator: "#F92672",
      variable: "#F8F8F2",
      attrValue: "#E6DB74",
      keyword: "#F92672",
      function: "#A6E22E",
      className: "#A6E22E",
      regex: "#FD971F",
    },
  },
  {
    id: "Nord",
    label: "Nord",
    mode: "dark",
    background: "#2E3440",
    foreground: "#D8DEE9",
    primary: "#88C0D0",
    primaryForeground: "#2E3440",
    syntax: {
      comment: "#616E88",
      punctuation: "#ECEFF4",
      property: "#8FBCBB",
      deleted: "#BF616A",
      inserted: "#A3BE8C",
      tag: "#81A1C1",
      constant: "#81A1C1",
      number: "#B48EAD",
      string: "#A3BE8C",
      attrName: "#8FBCBB",
      builtin: "#8FBCBB",
      operator: "#81A1C1",
      variable: "#D8DEE9",
      attrValue: "#A3BE8C",
      keyword: "#81A1C1",
      function: "#88C0D0",
      className: "#8FBCBB",
      regex: "#EBCB8B",
    },
  },
  {
    id: "One Dark Pro",
    label: "One Dark Pro",
    mode: "dark",
    background: "#282C34",
    foreground: "#ABB2BF",
    primary: "#61AFEF",
    primaryForeground: "#1E222A",
    syntax: {
      comment: "#5C6370",
      punctuation: "#ABB2BF",
      property: "#E06C75",
      deleted: "#E06C75",
      inserted: "#98C379",
      tag: "#E06C75",
      constant: "#D19A66",
      number: "#D19A66",
      string: "#98C379",
      attrName: "#D19A66",
      builtin: "#E5C07B",
      operator: "#56B6C2",
      variable: "#E06C75",
      attrValue: "#98C379",
      keyword: "#C678DD",
      function: "#61AFEF",
      className: "#E5C07B",
      regex: "#56B6C2",
    },
  },
  {
    id: "Tokyo Night",
    label: "Tokyo Night",
    mode: "dark",
    background: "#1A1B26",
    foreground: "#A9B1D6",
    primary: "#7AA2F7",
    primaryForeground: "#15161E",
    syntax: {
      comment: "#565F89",
      punctuation: "#A9B1D6",
      property: "#7AA2F7",
      deleted: "#F7768E",
      inserted: "#9ECE6A",
      tag: "#F7768E",
      constant: "#FF9E64",
      number: "#FF9E64",
      string: "#9ECE6A",
      attrName: "#7AA2F7",
      builtin: "#2AC3DE",
      operator: "#89DDFF",
      variable: "#C0CAF5",
      attrValue: "#9ECE6A",
      keyword: "#BB9AF7",
      function: "#7AA2F7",
      className: "#2AC3DE",
      regex: "#B4F9F8",
    },
  },
  {
    id: "Solarized Dark",
    label: "Solarized Dark",
    mode: "dark",
    background: "#002B36",
    foreground: "#93A1A1",
    primary: "#268BD2",
    primaryForeground: "#FFFFFF",
    syntax: {
      comment: "#586E75",
      punctuation: "#839496",
      property: "#268BD2",
      deleted: "#DC322F",
      inserted: "#859900",
      tag: "#268BD2",
      constant: "#D33682",
      number: "#D33682",
      string: "#2AA198",
      attrName: "#586E75",
      builtin: "#B58900",
      operator: "#859900",
      variable: "#268BD2",
      attrValue: "#2AA198",
      keyword: "#859900",
      function: "#268BD2",
      className: "#B58900",
      regex: "#CB4B16",
    },
  },
  {
    id: "Vesper",
    label: "Vesper",
    mode: "dark",
    background: "#101010",
    foreground: "#FFFFFF",
    primary: "#FFC799",
    primaryForeground: "#101010",
    syntax: {
      comment: "#7C7C7C",
      punctuation: "#A0A0A0",
      property: "#FFFFFF",
      deleted: "#F85149",
      inserted: "#99FFE4",
      tag: "#FFC799",
      constant: "#FFC799",
      number: "#FFC799",
      string: "#99FFE4",
      attrName: "#FFC799",
      builtin: "#FFC799",
      operator: "#FBADFF",
      variable: "#FFFFFF",
      attrValue: "#99FFE4",
      keyword: "#FBADFF",
      function: "#FFC799",
      className: "#FFC799",
      regex: "#A0A0A0",
    },
  },
];

const HEX6_RE = /^#?[0-9a-fA-F]{6}$/;
const HEX3_RE = /^#?[0-9a-fA-F]{3}$/;

export function normalizeHexColor(input: string | undefined): string | undefined {
  if (!input) return undefined;
  const trimmed = input.trim();
  if (HEX6_RE.test(trimmed)) {
    return `#${trimmed.replace(/^#/, "").toUpperCase()}`;
  }
  if (HEX3_RE.test(trimmed)) {
    const raw = trimmed.replace(/^#/, "");
    return `#${raw
      .split("")
      .map((c) => c + c)
      .join("")
      .toUpperCase()}`;
  }
  return undefined;
}

export function parseHexRgb(hex: string): readonly [number, number, number] | null {
  const norm = normalizeHexColor(hex);
  if (!norm) return null;
  const r = Number.parseInt(norm.slice(1, 3), 16);
  const g = Number.parseInt(norm.slice(3, 5), 16);
  const b = Number.parseInt(norm.slice(5, 7), 16);
  return [r, g, b];
}

export function relativeLuminance(hex: string): number {
  const rgb = parseHexRgb(hex);
  if (!rgb) return 0;
  const chan = (c0: number): number => {
    const c = c0 / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * chan(rgb[0]) + 0.7152 * chan(rgb[1]) + 0.0722 * chan(rgb[2]);
}

/** Compute exact WCAG 2.1 contrast ratio (`1.0 .. 21.0`). */
export function computeWcagContrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return Number(((lighter + 0.05) / (darker + 0.05)).toFixed(2));
}

export function pickReadableForegroundOn(bgHex: string, darkFallback = "#101114"): string {
  const lum = relativeLuminance(bgHex);
  const whiteContrast = (1.0 + 0.05) / (lum + 0.05);
  const darkLum = relativeLuminance(darkFallback);
  const darkContrast = (lum + 0.05) / (darkLum + 0.05);
  return whiteContrast >= darkContrast ? "#FFFFFF" : darkFallback;
}

export function getPresetsForMode(mode: ResolvedTheme): readonly StudioThemePreset[] {
  return mode === "light" ? LIGHT_THEME_PRESETS : DARK_THEME_PRESETS;
}

export function resolveActiveThemePreset(
  mode: ResolvedTheme,
  appearance: Pick<AppearanceSettings, "lightThemePreset" | "darkThemePreset" | "surfacePalette">,
): StudioThemePreset {
  const list = getPresetsForMode(mode);
  const requested = mode === "light" ? appearance.lightThemePreset : appearance.darkThemePreset;
  if (requested) {
    const hit = list.find((p) => p.id.toLowerCase() === requested.trim().toLowerCase());
    if (hit) return hit;
  }
  if (mode === "light") {
    if (appearance.surfacePalette === "sakura") {
      return LIGHT_THEME_PRESETS.find((p) => p.id === "Sakura Daylight") ?? list[0]!;
    }
    if (appearance.surfacePalette === "crystal") {
      return LIGHT_THEME_PRESETS.find((p) => p.id === "Crystal Daylight") ?? list[0]!;
    }
    if (appearance.surfacePalette === "alabaster") {
      return LIGHT_THEME_PRESETS.find((p) => p.id === "Warm Alabaster") ?? list[0]!;
    }
  } else {
    if (appearance.surfacePalette === "obsidian") {
      return DARK_THEME_PRESETS.find((p) => p.id === "Obsidian Deep") ?? list[0]!;
    }
    if (appearance.surfacePalette === "warm") {
      return DARK_THEME_PRESETS.find((p) => p.id === "Warm Charcoal") ?? list[0]!;
    }
  }
  return list[0]!;
}

const MANAGED_CSS_VARS = [
  "--zenshi-bg",
  "--zenshi-surface",
  "--zenshi-card",
  "--zenshi-sidebar",
  "--zenshi-viewport",
  "--zenshi-composer-tray",
  "--zenshi-fg",
  "--zenshi-fg-secondary",
  "--zenshi-muted",
  "--zenshi-placeholder",
  "--zenshi-primary",
  "--zenshi-primary-fg",
  "--zenshi-link",
  "--zenshi-code-fg",
  "--zenshi-border",
  "--zenshi-border-strong",
  "--zenshi-card-border",
  "--zenshi-success",
  "--zenshi-warning",
  "--zenshi-danger",
  "--zenshi-error",
  "--zenshi-syntax-comment",
  "--zenshi-syntax-punctuation",
  "--zenshi-syntax-property",
  "--zenshi-syntax-deleted",
  "--zenshi-syntax-inserted",
  "--zenshi-syntax-tag",
  "--zenshi-syntax-constant",
  "--zenshi-syntax-number",
  "--zenshi-syntax-string",
  "--zenshi-syntax-attr-name",
  "--zenshi-syntax-builtin",
  "--zenshi-syntax-operator",
  "--zenshi-syntax-variable",
  "--zenshi-syntax-attr-value",
  "--zenshi-syntax-keyword",
  "--zenshi-syntax-function",
  "--zenshi-syntax-class-name",
  "--zenshi-syntax-regex",
] as const;

/**
 * Compute CSS custom property overrides for the active `ResolvedTheme` and
 * `AppearanceSettings`. When using unmodified `Default Light` / `Default Dark`
 * without Strong Contrast or Daltonized mode, returns minimal syntax tokens so
 * curated `surfacePalette` CSS rules continue working seamlessly.
 */
export function computeStudioThemeCssVars(
  mode: ResolvedTheme,
  appearance: AppearanceSettings,
): Readonly<Record<string, string>> {
  const preset = resolveActiveThemePreset(mode, appearance);
  const customSeeds: ThemeSeedOverrides | undefined =
    mode === "light" ? appearance.customLightSeeds : appearance.customDarkSeeds;

  const bg = normalizeHexColor(customSeeds?.background) ?? preset.background;
  const fg = normalizeHexColor(customSeeds?.foreground) ?? preset.foreground;
  const primary = normalizeHexColor(customSeeds?.primary) ?? preset.primary;

  const isDefaultPreset =
    (mode === "light" && preset.id === "Default Light") ||
    (mode === "dark" && preset.id === "Default Dark");
  const hasSeedOverrides = Boolean(
    normalizeHexColor(customSeeds?.background) ||
      normalizeHexColor(customSeeds?.foreground) ||
      normalizeHexColor(customSeeds?.primary),
  );
  const strong = appearance.strongContrast === true;
  const daltonized = appearance.daltonized === true;

  const vars: Record<string, string> = {};

  // Always apply the active preset's 18-key syntax palette
  const syn = preset.syntax;
  vars["--zenshi-syntax-comment"] = syn.comment;
  vars["--zenshi-syntax-punctuation"] = syn.punctuation;
  vars["--zenshi-syntax-property"] = syn.property;
  vars["--zenshi-syntax-deleted"] = daltonized ? (mode === "dark" ? "#F59E0B" : "#C2410C") : syn.deleted;
  vars["--zenshi-syntax-inserted"] = daltonized ? (mode === "dark" ? "#38BDF8" : "#0284C7") : syn.inserted;
  vars["--zenshi-syntax-tag"] = syn.tag;
  vars["--zenshi-syntax-constant"] = syn.constant;
  vars["--zenshi-syntax-number"] = syn.number;
  vars["--zenshi-syntax-string"] = syn.string;
  vars["--zenshi-syntax-attr-name"] = syn.attrName;
  vars["--zenshi-syntax-builtin"] = syn.builtin;
  vars["--zenshi-syntax-operator"] = syn.operator;
  vars["--zenshi-syntax-variable"] = syn.variable;
  vars["--zenshi-syntax-attr-value"] = syn.attrValue;
  vars["--zenshi-syntax-keyword"] = syn.keyword;
  vars["--zenshi-syntax-function"] = syn.function;
  vars["--zenshi-syntax-class-name"] = syn.className;
  vars["--zenshi-syntax-regex"] = syn.regex;

  const hasCuratedSurfacePalette =
    (mode === "light" &&
      (appearance.surfacePalette === "sakura" ||
        appearance.surfacePalette === "crystal" ||
        appearance.surfacePalette === "alabaster")) ||
    (mode === "dark" &&
      (appearance.surfacePalette === "obsidian" ||
        appearance.surfacePalette === "warm" ||
        appearance.surfacePalette === "sakura"));

  if ((!isDefaultPreset && !hasCuratedSurfacePalette) || hasSeedOverrides) {
    vars["--zenshi-bg"] = bg;
    if (mode === "dark") {
      vars["--zenshi-sidebar"] = `color-mix(in srgb, #FFFFFF ${strong ? "4.6%" : "3.2%"}, ${bg})`;
      vars["--zenshi-surface"] = `color-mix(in srgb, #FFFFFF ${strong ? "5.2%" : "3.8%"}, ${bg})`;
      vars["--zenshi-card"] = `color-mix(in srgb, #FFFFFF ${strong ? "6.8%" : "4.8%"}, ${bg})`;
      vars["--zenshi-composer-tray"] = `color-mix(in srgb, #FFFFFF ${strong ? "7.4%" : "5.4%"}, ${bg})`;
      vars["--zenshi-viewport"] = `color-mix(in srgb, #000000 18%, ${bg})`;
    } else {
      vars["--zenshi-sidebar"] = bg;
      vars["--zenshi-surface"] = `color-mix(in srgb, ${fg} ${strong ? "5.5%" : "3.6%"}, ${bg})`;
      vars["--zenshi-card"] = `color-mix(in srgb, #FFFFFF 72%, ${bg})`;
      vars["--zenshi-composer-tray"] = `color-mix(in srgb, ${fg} ${strong ? "5.0%" : "3.4%"}, ${bg})`;
      vars["--zenshi-viewport"] = `color-mix(in srgb, ${fg} 5.2%, ${bg})`;
    }

    vars["--zenshi-fg"] = fg;
    vars["--zenshi-fg-secondary"] = `color-mix(in srgb, ${fg} ${strong ? "88%" : "76%"}, ${bg})`;
    vars["--zenshi-muted"] = `color-mix(in srgb, ${fg} ${strong ? "68%" : "56%"}, ${bg})`;
    vars["--zenshi-placeholder"] = `color-mix(in srgb, ${fg} ${strong ? "56%" : "44%"}, ${bg})`;
    vars["--zenshi-primary"] = primary;
    vars["--zenshi-link"] = primary;
    vars["--zenshi-primary-fg"] =
      !normalizeHexColor(customSeeds?.primary) && preset.primaryForeground
        ? preset.primaryForeground
        : pickReadableForegroundOn(primary, mode === "dark" ? bg : "#101114");
    if (preset.codeForeground) {
      vars["--zenshi-code-fg"] = preset.codeForeground;
    }
  }

  if (strong) {
    vars["--zenshi-border"] = `color-mix(in srgb, var(--zenshi-fg) 12%, transparent)`;
    vars["--zenshi-card-border"] = `color-mix(in srgb, var(--zenshi-fg) 13%, transparent)`;
    vars["--zenshi-border-strong"] = `color-mix(in srgb, var(--zenshi-fg) 22%, transparent)`;
  }

  if (daltonized) {
    // Deuteranopia / Protanopia safe Blue + Amber-Orange status & diff distinction
    vars["--zenshi-success"] = mode === "dark" ? "#38BDF8" : "#0369A1";
    vars["--zenshi-warning"] = mode === "dark" ? "#FBBF24" : "#B45309";
    vars["--zenshi-danger"] = mode === "dark" ? "#FB923C" : "#C2410C";
    vars["--zenshi-error"] = mode === "dark" ? "#FB923C" : "#C2410C";
  }

  return vars;
}

/** Apply active Studio Theme Engine variables onto a target `HTMLElement` (`document.documentElement`). */
export function applyStudioThemeToRoot(
  root: HTMLElement,
  mode: ResolvedTheme,
  appearance: AppearanceSettings,
): void {
  const vars = computeStudioThemeCssVars(mode, appearance);
  for (const key of MANAGED_CSS_VARS) {
    if (Object.prototype.hasOwnProperty.call(vars, key)) {
      root.style.setProperty(key, vars[key]!);
    } else {
      root.style.removeProperty(key);
    }
  }
  root.setAttribute("data-strong-contrast", appearance.strongContrast ? "true" : "false");
  root.setAttribute("data-daltonized", appearance.daltonized ? "true" : "false");
}

export interface ImportedThemeBundle {
  readonly label: string;
  readonly mode: ResolvedTheme;
  readonly seeds: {
    readonly background: string;
    readonly foreground: string;
    readonly primary: string;
  };
  readonly homeWallpaper?: string;
  readonly chatWallpaper?: string;
}

function stripJsonCommentsAndTrailingCommas(raw: string): string {
  const withoutComments = raw
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  return withoutComments.replace(/,\s*([}\]])/g, "$1");
}

/** Parse a JSON / JSONC theme definition (`{ label, mode, seeds: { background, foreground, primary }, wallpapers }`). */
export function parseThemeBundleJson(rawText: string): ImportedThemeBundle {
  const cleaned = stripJsonCommentsAndTrailingCommas(rawText.trim());
  const obj = JSON.parse(cleaned) as Record<string, unknown>;
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    throw new Error("Theme JSON must be an object.");
  }
  const mode: ResolvedTheme =
    typeof obj["mode"] === "string" && obj["mode"].toLowerCase() === "light"
      ? "light"
      : "dark";
  const label =
    typeof obj["label"] === "string" && obj["label"].trim()
      ? obj["label"].trim()
      : typeof obj["id"] === "string" && obj["id"].trim()
        ? obj["id"].trim()
        : mode === "light"
          ? "Custom Light"
          : "Custom Dark";
  const fallback = mode === "light" ? LIGHT_THEME_PRESETS[0]! : DARK_THEME_PRESETS[0]!;
  const seedsObj =
    obj["seeds"] && typeof obj["seeds"] === "object"
      ? (obj["seeds"] as Record<string, unknown>)
      : obj;
  const background =
    normalizeHexColor(typeof seedsObj["background"] === "string" ? seedsObj["background"] : undefined) ??
    fallback.background;
  const foreground =
    normalizeHexColor(
      typeof seedsObj["foreground"] === "string"
        ? seedsObj["foreground"]
        : typeof seedsObj["foregroundOverride"] === "string"
          ? seedsObj["foregroundOverride"]
          : undefined,
    ) ?? fallback.foreground;
  const primary =
    normalizeHexColor(typeof seedsObj["primary"] === "string" ? seedsObj["primary"] : undefined) ??
    fallback.primary;

  const wp =
    obj["wallpapers"] && typeof obj["wallpapers"] === "object"
      ? (obj["wallpapers"] as Record<string, unknown>)
      : undefined;
  const homeSrc =
    wp?.["home"] && typeof wp["home"] === "object"
      ? (wp["home"] as Record<string, unknown>)["src"]
      : undefined;
  const chatSrc =
    wp?.["chat"] && typeof wp["chat"] === "object"
      ? (wp["chat"] as Record<string, unknown>)["src"]
      : undefined;

  return {
    label,
    mode,
    seeds: { background, foreground, primary },
    ...(typeof homeSrc === "string" && homeSrc.startsWith("data:image/")
      ? { homeWallpaper: homeSrc }
      : {}),
    ...(typeof chatSrc === "string" && chatSrc.startsWith("data:image/")
      ? { chatWallpaper: chatSrc }
      : {}),
  };
}

export function serializeThemeBundleJson(
  mode: ResolvedTheme,
  appearance: AppearanceSettings,
): string {
  const preset = resolveActiveThemePreset(mode, appearance);
  const custom = mode === "light" ? appearance.customLightSeeds : appearance.customDarkSeeds;
  const bg = normalizeHexColor(custom?.background) ?? preset.background;
  const fg = normalizeHexColor(custom?.foreground) ?? preset.foreground;
  const pri = normalizeHexColor(custom?.primary) ?? preset.primary;

  const doc = {
    id: preset.id.toLowerCase().replace(/\s+/g, "-"),
    label: preset.label,
    mode,
    seeds: {
      background: bg,
      foreground: fg,
      primary: pri,
    },
    syntax: preset.syntax,
    ...(appearance.homeWallpaper || appearance.chatWallpaper
      ? {
          wallpapers: {
            ...(appearance.homeWallpaper
              ? { home: { src: appearance.homeWallpaper, opacity: appearance.wallpaperOpacity ?? 0.35 } }
              : {}),
            ...(appearance.chatWallpaper
              ? { chat: { src: appearance.chatWallpaper, opacity: appearance.wallpaperOpacity ?? 0.25 } }
              : {}),
          },
        }
      : {}),
  };
  return `${JSON.stringify(doc, null, 2)}\n`;
}
