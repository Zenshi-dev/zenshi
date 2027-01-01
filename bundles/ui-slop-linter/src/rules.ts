import path from "node:path";
import type {
  LintOptions,
  LintViolation,
  NestedRadiusCheck,
  SlopRuleDefinition,
  SlopRuleId,
  SupportedFileKind,
} from "./types.js";
import {
  isUntintedPureNeutral,
  isVioletIndigoClichéColor,
  parseCssColor,
} from "./wcag.js";

/**
 * Canonical registry of all 20 static anti-slop rules:
 * exactly 13 `BLOCK` rules + 7 `WARN` rules.
 */
export const SLOP_RULES: readonly SlopRuleDefinition[] = [
  {
    id: "L-CLR-01",
    severity: "BLOCK",
    taxonomy: "AS-01",
    blacklist: "BN-01",
    title: "Violet/indigo gradient cliché",
    description:
      "Detects indigo/violet/purple/fuchsia gradient stops (Tailwind classes or CSS gradients in hue 235°–310°).",
    remediation:
      "Replace violet/indigo gradients with solid semantic tokens from tokens.json or explicitly authorize allow_violet_brand in DESIGN.md.",
  },
  {
    id: "L-CLR-02",
    severity: "WARN",
    taxonomy: "AS-01",
    blacklist: "BN-02",
    title: "Untinted dead black or mid-gray",
    description:
      "Detects raw #000000, #808080, or untinted bg-black/text-black values in UI surfaces and ink.",
    remediation:
      "Use subtly warm or cool tinted neutral tokens from tokens.json (or enable mono_strict in DESIGN.md).",
  },
  {
    id: "L-CLR-03",
    severity: "BLOCK",
    taxonomy: "AS-01",
    blacklist: "BN-03",
    title: "Gradient-clipped headline text",
    description:
      "Detects bg-clip-text + text-transparent gradients or CSS background-clip: text paired with gradients.",
    remediation:
      "Remove gradient text clipping and establish hierarchy through solid ink, weight, and typographic scale.",
  },
  {
    id: "L-CLR-04",
    severity: "BLOCK",
    taxonomy: "AS-01",
    title: "Hardcoded raw color bypassing semantic tokens",
    description:
      "Detects raw #hex, rgb(), hsl(), or arbitrary Tailwind color utilities inside UI components and non-token styles.",
    remediation:
      "Replace hardcoded color values with semantic CSS variables (var(--color-*)) or @theme utility tokens.",
  },
  {
    id: "L-GLS-01",
    severity: "BLOCK",
    taxonomy: "AS-02",
    title: "Gratuitous glassmorphism stacking",
    description:
      "Detects more than 2 backdrop-blur occurrences per view or nested blurred containers.",
    remediation:
      "Reserve restrained blur exclusively for transient overlays and use solid opaque surfaces with 1px hairline borders for primary layout.",
  },
  {
    id: "L-TYP-01",
    severity: "BLOCK",
    taxonomy: "AS-03",
    blacklist: "BN-04",
    title: "Single lazy default font stack",
    description:
      "Detects Inter, Roboto, Arial, or Helvetica declared alone without a complementary Display or Mono font role.",
    remediation:
      "Define explicit Display, Body, and Mono font roles in tokens.json and bind them via @theme variables.",
  },
  {
    id: "L-TYP-02",
    severity: "BLOCK",
    taxonomy: "AS-03",
    title: "Sub-legible font size (< 11px)",
    description:
      "Detects explicit font sizes below 11px (or < 0.6875rem) that degrade UI legibility.",
    remediation:
      "Raise smallest label typography to >= 11px and body copy to >= 13px–14px.",
  },
  {
    id: "L-TYP-03",
    severity: "WARN",
    taxonomy: "AS-03",
    title: "Numeric readout missing tabular-nums",
    description:
      "Detects numeric KPIs, metrics, and table cells missing tabular-nums alignment.",
    remediation:
      "Apply tabular-nums (font-variant-numeric: tabular-nums) to all numeric readouts and table columns.",
  },
  {
    id: "L-TYP-04",
    severity: "WARN",
    taxonomy: "AS-03",
    title: "Unbounded prose line measure (> 75ch)",
    description:
      "Detects paragraph or prose containers exceeding 75ch or lacking a maximum reading measure.",
    remediation:
      "Constrain prose width to 55ch–70ch using max-w-[65ch] or var(--measure-max).",
  },
  {
    id: "L-LAY-01",
    severity: "BLOCK",
    taxonomy: "AS-04",
    title: "Nested card soup (depth >= 3)",
    description:
      "Detects bordered, rounded, filled/shadowed card containers nested 3 or more levels deep.",
    remediation:
      "Flatten inner groupings using HairlineSection dividers and whitespace instead of cards inside cards.",
  },
  {
    id: "L-LAY-02",
    severity: "WARN",
    taxonomy: "AS-04",
    title: "Generic centered hero or 3-column icon-card soup",
    description:
      "Detects centered hero headers with >= 2 pill CTAs or 3-column grids repeating icon + h3 + paragraph cards.",
    remediation:
      "Use asymmetric SplitPane layouts, open negative space, or indexed hairline lists.",
  },
  {
    id: "L-RAD-01",
    severity: "WARN",
    taxonomy: "AS-05",
    title: "Radius drift or Nested Radius Law violation",
    description:
      "Detects > 3 distinct non-zero/non-full border-radius steps or inner containers violating r_inner = max(0, r_outer - padding).",
    remediation:
      "Consolidate to <= 3 radius tokens and ensure every nested container satisfies r_inner <= max(0, r_outer - padding).",
  },
  {
    id: "L-SPC-01",
    severity: "BLOCK",
    taxonomy: "AS-05",
    blacklist: "BN-08",
    title: "Arbitrary magic pixel spacing/sizing",
    description:
      "Detects Tailwind arbitrary pixel utilities (e.g. p-[13px], gap-[19px]) off the 4px modular grid.",
    remediation:
      "Map spacing and sizing to the 4px modular scale (4/8/12/16/24/32/48px).",
  },
  {
    id: "L-ICO-01",
    severity: "BLOCK",
    taxonomy: "AS-06",
    blacklist: "BN-05",
    title: "Decorative emoji inside functional UI controls",
    description:
      "Detects Unicode pictographic emoji inside headings, buttons, links, tabs, labels, or navigation controls.",
    remediation:
      "Replace decorative emoji with consistent single-stroke SVG icons or monospace indices (01, 02).",
  },
  {
    id: "L-DAT-01",
    severity: "BLOCK",
    taxonomy: "AS-07",
    blacklist: "BN-07",
    title: "Fake live telemetry pulse indicator",
    description:
      "Detects animate-pulse or animate-ping on static Live/Online/Active status badges without real state bindings.",
    remediation:
      "Remove decorative pulse animations or bind indicator visibility strictly to live transport state.",
  },
  {
    id: "L-DAT-02",
    severity: "WARN",
    taxonomy: "AS-07",
    title: "Hardcoded decorative sparkline or fake telemetry array",
    description:
      "Detects hardcoded SVG sparklines or synthetic telemetry numeric arrays without an explicit sample data marker.",
    remediation:
      "Bind genuine runtime data or annotate sample placeholders with data-sample=\"true\".",
  },
  {
    id: "L-MOT-01",
    severity: "BLOCK",
    taxonomy: "AS-08",
    title: "Sluggish duration (> 400ms) or gimmicky easing",
    description:
      "Detects transition/animation durations > 400ms, bounce/elastic easing, overshoot cubic-bezier (y > 1.05), or ease-in entrances.",
    remediation:
      "Use crisp 100–280ms (<= 380ms overlay) transitions with var(--ease-craft) and ease-out entrances.",
  },
  {
    id: "L-A11Y-01",
    severity: "BLOCK",
    taxonomy: "AS-08",
    title: "Missing prefers-reduced-motion fallback",
    description:
      "Detects animations or transitions declared without @media (prefers-reduced-motion: reduce) or motion-reduce: handling.",
    remediation:
      "Add @media (prefers-reduced-motion: reduce) or Tailwind motion-reduce: overrides preserving subtle opacity transitions.",
  },
  {
    id: "L-A11Y-02",
    severity: "BLOCK",
    taxonomy: "AS-08",
    title: "Focus indicator stripped without focus-visible ring",
    description:
      "Detects outline-none / outline: none without a compensating focus-visible:ring or :focus-visible style.",
    remediation:
      "Pair outline-none with a high-contrast focus-visible:ring-2 focus-visible:ring-accent indicator.",
  },
  {
    id: "L-CPY-01",
    severity: "WARN",
    taxonomy: "AS-09",
    blacklist: "BN-06",
    title: "Hollow SaaS cliché copy or synthetic placeholder brand",
    description:
      "Detects >= 2 cliché marketing buzzwords or synthetic placeholder brand/persona names.",
    remediation:
      "Replace generic hype copy with specific verb + object + verifiable functional statements.",
  },
] as const;

export const RULE_MAP: ReadonlyMap<SlopRuleId, SlopRuleDefinition> = new Map(
  SLOP_RULES.map((rule) => [rule.id, rule]),
);

/**
 * Evaluate the Nested Radius Law: `r_inner = max(0, r_outer - padding)`.
 */
export function checkNestedRadiusLaw(
  outerRadiusPx: number,
  paddingPx: number,
  innerRadiusPx: number,
): NestedRadiusCheck {
  const maxAllowedInnerPx = Math.max(0, outerRadiusPx - paddingPx);
  return {
    outerRadiusPx,
    paddingPx,
    innerRadiusPx,
    maxAllowedInnerPx,
    valid: innerRadiusPx <= maxAllowedInnerPx,
  };
}

export function detectFileKind(filePath: string): SupportedFileKind | null {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".tsx") return "tsx";
  if (ext === ".jsx") return "jsx";
  if (ext === ".html" || ext === ".htm") return "html";
  if (ext === ".css") return "css";
  if (ext === ".ts") return "ts";
  return null;
}

function getLineAndColumn(content: string, index: number): { line: number; column: number; excerpt: string } {
  const upTo = content.slice(0, index);
  const linesBefore = upTo.split(/\r?\n/);
  const line = linesBefore.length;
  const column = (linesBefore[linesBefore.length - 1]?.length ?? 0) + 1;

  const lineStart = content.lastIndexOf("\n", Math.max(0, index - 1)) + 1;
  const nextNewline = content.indexOf("\n", index);
  const lineEnd = nextNewline === -1 ? content.length : nextNewline;
  const excerpt = content.slice(lineStart, lineEnd).trim().slice(0, 140);
  return { line, column, excerpt };
}

function makeViolation(
  ruleId: SlopRuleId,
  file: string,
  content: string,
  index: number,
  message: string,
): LintViolation {
  const def = RULE_MAP.get(ruleId)!;
  const loc = getLineAndColumn(content, index);
  return {
    ruleId,
    severity: def.severity,
    file,
    line: loc.line,
    column: loc.column,
    message,
    excerpt: loc.excerpt,
    remediation: def.remediation,
  };
}

function isTokenDefinitionCssFile(filePath: string): boolean {
  const base = path.basename(filePath).toLowerCase();
  return base === "tokens.css" || base === "design-tokens.css";
}

/**
 * Strip CSS block comments (`/* ... *\/`) while preserving exact character indices and newlines.
 */
function maskCommentsPreservingOffsets(content: string, kind: SupportedFileKind): string {
  const chars = content.split("");
  const maskRange = (start: number, end: number): void => {
    for (let i = start; i < end; i += 1) {
      if (chars[i] !== "\n" && chars[i] !== "\r") {
        chars[i] = " ";
      }
    }
  };

  // Mask /* ... */ block comments
  const blockRe = /\/\*[\s\S]*?\*\//g;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(content)) !== null) {
    maskRange(m.index, m.index + m[0].length);
  }

  // Mask HTML <!-- ... --> comments
  if (kind === "html") {
    const htmlCommentRe = /<!--[\s\S]*?-->/g;
    while ((m = htmlCommentRe.exec(content)) !== null) {
      maskRange(m.index, m.index + m[0].length);
    }
  }

  // Mask single-line // comments in JS/TS/JSX/TSX (avoiding http:// or https://)
  if (kind === "ts" || kind === "tsx" || kind === "jsx") {
    const lineCommentRe = /(^|[^:\\])\/\/[^\n]*/gm;
    while ((m = lineCommentRe.exec(content)) !== null) {
      const offset = m.index + (m[1]?.length ?? 0);
      maskRange(offset, m.index + m[0].length);
    }
  }

  return chars.join("");
}

/**
 * Compute character ranges inside `@theme { ... }` or `:root { ... }` blocks in CSS
 * where custom property declarations (`--color-*: #...`) legitimately belong.
 */
function findCssTokenDeclarationRanges(content: string): readonly [number, number][] {
  const ranges: [number, number][] = [];
  const headerRe = /(?:@theme|:root)\s*\{/g;
  let match: RegExpExecArray | null;
  while ((match = headerRe.exec(content)) !== null) {
    let depth = 1;
    let cursor = match.index + match[0].length;
    while (cursor < content.length && depth > 0) {
      const ch = content[cursor];
      if (ch === "{") depth += 1;
      else if (ch === "}") depth -= 1;
      cursor += 1;
    }
    ranges.push([match.index, cursor]);
  }
  return ranges;
}

function isInRanges(index: number, ranges: readonly [number, number][]): boolean {
  for (const [start, end] of ranges) {
    if (index >= start && index < end) return true;
  }
  return false;
}

const TAILWIND_RADIUS_PX: Readonly<Record<string, number>> = {
  "rounded-none": 0,
  "rounded-xs": 2,
  "rounded-sm": 2,
  rounded: 4,
  "rounded-md": 6,
  "rounded-lg": 8,
  "rounded-xl": 12,
  "rounded-2xl": 16,
  "rounded-3xl": 24,
  "rounded-full": 9999,
};

function parseTailwindRadiusPx(classText: string): number | null {
  const arbitrary = /\brounded-\[([0-9]+(?:\.[0-9]+)?)px\]/.exec(classText);
  if (arbitrary) {
    return Number.parseFloat(arbitrary[1]!);
  }
  const named = /\b(rounded(?:-(?:none|xs|sm|md|lg|xl|2xl|3xl|full))?)\b/.exec(classText);
  if (named) {
    const key = named[1]!;
    if (key in TAILWIND_RADIUS_PX) {
      return TAILWIND_RADIUS_PX[key]!;
    }
  }
  return null;
}

function parseTailwindPaddingPx(classText: string): number | null {
  const arbitrary = /\bp-\[([0-9]+(?:\.[0-9]+)?)px\]/.exec(classText);
  if (arbitrary) {
    return Number.parseFloat(arbitrary[1]!);
  }
  const scale = /\bp-([0-9]+(?:\.5)?)\b/.exec(classText);
  if (scale) {
    return Number.parseFloat(scale[1]!) * 4;
  }
  return null;
}

interface ParsedTagFrame {
  readonly tagName: string;
  readonly index: number;
  readonly isCard: boolean;
  readonly radiusPx: number | null;
  readonly paddingPx: number | null;
  readonly hasGlass: boolean;
}

const VIOLET_NAMED_COLORS =
  /\b(?:purple|violet|indigo|fuchsia|magenta|blueviolet|mediumpurple|darkviolet|rebeccapurple|mediumorchid|darkorchid)\b/i;

const BANNED_SOLO_FONT_RE = /\b(?:inter|roboto|arial|helvetica)\b/i;
const SECONDARY_FONT_ROLE_RE =
  /(?:--font-display|--font-mono|\bfont-display\b|\bfont-mono\b|\bfont-serif\b|\bmonospace\b|\bnewsreader\b|\bibm plex\b|\bjetbrains mono\b|\bsource serif\b|\bspace grotesk\b|\bgeorgia\b|\bfira code\b)/i;

const CLICHE_COPY_PATTERNS: readonly RegExp[] = [
  /\belevate\b/gi,
  /\bunleash\b/gi,
  /\bseamless(?:ly)?\b/gi,
  /\bempower(?:ing|s)?\b/gi,
  /\bnext-gen(?:eration)?\b/gi,
  /\brevolutionize\b/gi,
  /\bsupercharge\b/gi,
  /\bgame-changing\b/gi,
  /\bai-powered\b/gi,
  /赋能/g,
  /一站式/g,
  /颠覆性/g,
  /极致体验/g,
  /开启智能新时代/g,
];

const FAKE_PERSONA_BRAND_RE =
  /\b(?:Acme(?:\s+Corp)?|Nexus\s+AI|Lumina(?:\s+Labs)?|Zenith\s+AI|Sarah\s+Chen|John\s+Doe)\b/g;

const EMOJI_RE = /\p{Extended_Pictographic}/u;

export interface SingleFileScanSummary {
  readonly violations: readonly LintViolation[];
  readonly hasMotionDeclarations: boolean;
  readonly firstMotionIndex: number;
  readonly hasReducedMotion: boolean;
}

/**
 * Run static anti-slop analysis on a single source file.
 * Cross-file `L-A11Y-01` (prefers-reduced-motion) metadata is returned alongside
 * per-file violations so multi-file directory scans respect global stylesheets.
 */
export function scanFileContent(
  filePath: string,
  rawContent: string,
  options: LintOptions = {},
): SingleFileScanSummary {
  const kind = detectFileKind(filePath);
  if (!kind) {
    return {
      violations: [],
      hasMotionDeclarations: false,
      firstMotionIndex: -1,
      hasReducedMotion: false,
    };
  }

  const enabled = options.enabledRules ? new Set<SlopRuleId>(options.enabledRules) : null;
  const isEnabled = (id: SlopRuleId): boolean => enabled === null || enabled.has(id);

  const content = maskCommentsPreservingOffsets(rawContent, kind);
  const violations: LintViolation[] = [];
  const cssTokenRanges = kind === "css" ? findCssTokenDeclarationRanges(content) : [];
  const tokenCssFile = kind === "css" && isTokenDefinitionCssFile(filePath);

  // -------------------------------------------------------------------------
  // L-CLR-01 (BLOCK): Violet/indigo gradient clichés (Tailwind & CSS)
  // -------------------------------------------------------------------------
  if (isEnabled("L-CLR-01") && !options.allowVioletBrand) {
    const twVioletGradRe =
      /\b(?:from|via|to)-(?:indigo|violet|purple|fuchsia)-[0-9]{2,3}(?:\/[0-9]{1,3})?\b/g;
    let m: RegExpExecArray | null;
    while ((m = twVioletGradRe.exec(content)) !== null) {
      violations.push(
        makeViolation(
          "L-CLR-01",
          filePath,
          rawContent,
          m.index,
          `Disallowed violet/indigo gradient utility "${m[0]}".`,
        ),
      );
    }

    const cssGradRe = /(?:linear|radial|conic)-gradient\(([^;}\n"']+)\)/gi;
    while ((m = cssGradRe.exec(content)) !== null) {
      const args = m[1]!;
      let flagged = false;
      if (VIOLET_NAMED_COLORS.test(args)) {
        flagged = true;
      } else {
        const colorStopRe = /#[0-9a-fA-F]{3,8}|rgba?\([^)]+\)|hsla?\([^)]+\)/g;
        let colorMatch: RegExpExecArray | null;
        while ((colorMatch = colorStopRe.exec(args)) !== null) {
          const parsed = parseCssColor(colorMatch[0]);
          if (parsed && isVioletIndigoClichéColor(parsed)) {
            flagged = true;
            break;
          }
        }
      }
      if (flagged) {
        violations.push(
          makeViolation(
            "L-CLR-01",
            filePath,
            rawContent,
            m.index,
            "CSS gradient contains violet/indigo hue inside banned 235°–310° band.",
          ),
        );
      }
    }
  }

  // -------------------------------------------------------------------------
  // L-CLR-02 (WARN): Pure dead black (#000 / #000000) or dead gray (#808080)
  // -------------------------------------------------------------------------
  if (isEnabled("L-CLR-02") && !options.monoStrict && !tokenCssFile) {
    const pureNeutralTwRe = /\b(?:bg|text)-(?:black)\b/g;
    let m: RegExpExecArray | null;
    while ((m = pureNeutralTwRe.exec(content)) !== null) {
      violations.push(
        makeViolation(
          "L-CLR-02",
          filePath,
          rawContent,
          m.index,
          `Untinted pure black utility "${m[0]}" detected.`,
        ),
      );
    }

    const pureNeutralColorRe =
      /(?:color|background|background-color|bg-\[|text-\[)\s*[:=]?\s*["']?(#[0-9a-fA-F]{3,8}|rgba?\([^)]+\))/gi;
    while ((m = pureNeutralColorRe.exec(content)) !== null) {
      if (kind === "css" && isInRanges(m.index, cssTokenRanges)) continue;
      const parsed = parseCssColor(m[1]!);
      if (!parsed) continue;
      const neutral = isUntintedPureNeutral(parsed);
      if (neutral === "black" || neutral === "gray") {
        violations.push(
          makeViolation(
            "L-CLR-02",
            filePath,
            rawContent,
            m.index,
            `Untinted pure ${neutral} color "${m[1]}" detected.`,
          ),
        );
      }
    }
  }

  // -------------------------------------------------------------------------
  // L-CLR-03 (BLOCK): Gradient headline text clipping
  // -------------------------------------------------------------------------
  if (isEnabled("L-CLR-03")) {
    const twClipTextRe = /\bbg-clip-text\b/g;
    let m: RegExpExecArray | null;
    while ((m = twClipTextRe.exec(content)) !== null) {
      const windowStart = Math.max(0, m.index - 120);
      const windowEnd = Math.min(content.length, m.index + 160);
      const snippet = content.slice(windowStart, windowEnd);
      if (/\btext-transparent\b|\bbg-gradient-to-/.test(snippet)) {
        violations.push(
          makeViolation(
            "L-CLR-03",
            filePath,
            rawContent,
            m.index,
            "Gradient headline text (bg-clip-text + text-transparent/gradient) is forbidden.",
          ),
        );
      }
    }

    const cssClipTextRe = /(?:-webkit-)?background-clip\s*:\s*text/gi;
    while ((m = cssClipTextRe.exec(content)) !== null) {
      const windowStart = Math.max(0, m.index - 200);
      const windowEnd = Math.min(content.length, m.index + 200);
      const snippet = content.slice(windowStart, windowEnd);
      if (/gradient\(/i.test(snippet)) {
        violations.push(
          makeViolation(
            "L-CLR-03",
            filePath,
            rawContent,
            m.index,
            "CSS background-clip: text combined with a gradient is forbidden.",
          ),
        );
      }
    }
  }

  // -------------------------------------------------------------------------
  // L-CLR-04 (BLOCK): Raw hardcoded hex / rgb / hsl bypassing semantic tokens
  // -------------------------------------------------------------------------
  if (isEnabled("L-CLR-04") && !tokenCssFile) {
    // 1. Tailwind arbitrary raw colors: bg-[#...], text-[rgb(...)], border-[hsl(...)]
    const twRawColorRe =
      /\b(?:bg|text|border|ring|fill|stroke|from|via|to)-\[(#[0-9a-fA-F]{3,8}|rgba?\([^)]+\)|hsla?\([^)]+\))\]/g;
    let m: RegExpExecArray | null;
    while ((m = twRawColorRe.exec(content)) !== null) {
      violations.push(
        makeViolation(
          "L-CLR-04",
          filePath,
          rawContent,
          m.index,
          `Hardcoded arbitrary color "${m[0]}" bypasses semantic design tokens.`,
        ),
      );
    }

    // 2. CSS / inline style property color literals (outside @theme / :root custom property declarations)
    const propColorRe =
      /(?:background-color|background|border-color|outline-color|color|fill|stroke)\s*[:=]\s*["']?([^;"'}\n]+)/gi;
    while ((m = propColorRe.exec(content)) !== null) {
      if (kind === "css" && isInRanges(m.index, cssTokenRanges)) continue;
      // Ignore CSS custom property declarations like `--color-bg: #F5F3EE`
      const lineStart = content.lastIndexOf("\n", m.index) + 1;
      const linePrefix = content.slice(lineStart, m.index);
      if (/--[a-z0-9-]*$/i.test(linePrefix.trim())) continue;

      const valuePart = m[1]!;
      // Ignore var(--...) references and SVG url(#id)
      if (/^\s*var\(/i.test(valuePart) || /url\(\s*#/i.test(valuePart)) continue;

      const literalMatch = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]+\)|hsla?\([^)]+\)/i.exec(valuePart);
      if (literalMatch) {
        violations.push(
          makeViolation(
            "L-CLR-04",
            filePath,
            rawContent,
            m.index,
            `Hardcoded color literal "${literalMatch[0]}" bypasses semantic CSS tokens.`,
          ),
        );
      }
    }
  }

  // -------------------------------------------------------------------------
  // L-GLS-01 (BLOCK): Gratuitous glassmorphism stacking (> 2 or nested)
  // -------------------------------------------------------------------------
  if (isEnabled("L-GLS-01")) {
    const blurPositions: number[] = [];
    const twBlurRe = /\bbackdrop-blur(?:-[a-z0-9[\].]+)?\b/g;
    let m: RegExpExecArray | null;
    while ((m = twBlurRe.exec(content)) !== null) {
      blurPositions.push(m.index);
    }
    const cssBlurRe = /backdrop-filter\s*:\s*[^;}\n]*blur\(/gi;
    while ((m = cssBlurRe.exec(content)) !== null) {
      blurPositions.push(m.index);
    }
    if (blurPositions.length > 2) {
      violations.push(
        makeViolation(
          "L-GLS-01",
          filePath,
          rawContent,
          blurPositions[2]!,
          `Excessive glassmorphism: ${blurPositions.length} backdrop-blur instances in one file (maximum 2 allowed for transient overlays).`,
        ),
      );
    }
  }

  // -------------------------------------------------------------------------
  // L-TYP-01 (BLOCK): Single lazy default font stack (Inter/Roboto/Arial)
  // -------------------------------------------------------------------------
  if (isEnabled("L-TYP-01")) {
    const hasSecondaryRole = SECONDARY_FONT_ROLE_RE.test(content);
    const fontDeclRe =
      /(?:font-family\s*:\s*([^;}\n]+)|fontFamily\s*:\s*["']([^"']+)["']|\bfont-\[["']?([A-Za-z\s]+)["']?\])/g;
    let m: RegExpExecArray | null;
    while ((m = fontDeclRe.exec(content)) !== null) {
      const value = (m[1] ?? m[2] ?? m[3] ?? "").trim();
      if (!value || /var\(/i.test(value)) continue;
      if (BANNED_SOLO_FONT_RE.test(value) && !hasSecondaryRole) {
        violations.push(
          makeViolation(
            "L-TYP-01",
            filePath,
            rawContent,
            m.index,
            `Single lazy default font stack "${value}" declared without a complementary Display or Mono role.`,
          ),
        );
      }
    }
  }

  // -------------------------------------------------------------------------
  // L-TYP-02 (BLOCK): Sub-legible font size (< 11px)
  // -------------------------------------------------------------------------
  if (isEnabled("L-TYP-02")) {
    const twPxFontRe = /\btext-\[([0-9]+(?:\.[0-9]+)?)px\]/g;
    let m: RegExpExecArray | null;
    while ((m = twPxFontRe.exec(content)) !== null) {
      const px = Number.parseFloat(m[1]!);
      if (px < 11) {
        violations.push(
          makeViolation(
            "L-TYP-02",
            filePath,
            rawContent,
            m.index,
            `Font size "${m[0]}" (${px}px) is below minimum legible threshold of 11px.`,
          ),
        );
      }
    }

    const twRemFontRe = /\btext-\[([0-9]+(?:\.[0-9]+)?)rem\]/g;
    while ((m = twRemFontRe.exec(content)) !== null) {
      const px = Number.parseFloat(m[1]!) * 16;
      if (px < 11) {
        violations.push(
          makeViolation(
            "L-TYP-02",
            filePath,
            rawContent,
            m.index,
            `Font size "${m[0]}" (${px.toFixed(1)}px) is below minimum legible threshold of 11px.`,
          ),
        );
      }
    }

    const cssFontRe = /font-size\s*:\s*([0-9]+(?:\.[0-9]+)?)(px|rem)/gi;
    while ((m = cssFontRe.exec(content)) !== null) {
      const num = Number.parseFloat(m[1]!);
      const unit = m[2]!.toLowerCase();
      const px = unit === "rem" ? num * 16 : num;
      if (px < 11) {
        violations.push(
          makeViolation(
            "L-TYP-02",
            filePath,
            rawContent,
            m.index,
            `CSS font-size ${m[1]}${m[2]} (${px.toFixed(1)}px) is below minimum legible threshold of 11px.`,
          ),
        );
      }
    }
  }

  // -------------------------------------------------------------------------
  // L-TYP-03 (WARN): Numeric KPI / stat / table readouts missing tabular-nums
  // -------------------------------------------------------------------------
  if (isEnabled("L-TYP-03") && (kind === "tsx" || kind === "jsx" || kind === "html")) {
    const statElRe =
      /<(span|div|dd|td|p)\b([^>]*\b(?:stat|metric|kpi|price|counter|telemetry)\b[^>]*)>([^<]*\d[^<]*)<\/\1>/gi;
    let m: RegExpExecArray | null;
    while ((m = statElRe.exec(content)) !== null) {
      const attrs = m[2]!;
      if (!/\btabular-nums\b|font-variant-numeric\s*:\s*tabular-nums/i.test(attrs)) {
        violations.push(
          makeViolation(
            "L-TYP-03",
            filePath,
            rawContent,
            m.index,
            "Numeric metric readout is missing tabular-nums alignment.",
          ),
        );
      }
    }
  }

  // -------------------------------------------------------------------------
  // L-TYP-04 (WARN): Unbounded prose measure (> 75ch)
  // -------------------------------------------------------------------------
  if (isEnabled("L-TYP-04")) {
    const twChRe = /\bmax-w-\[([0-9]+(?:\.[0-9]+)?)ch\]/g;
    let m: RegExpExecArray | null;
    while ((m = twChRe.exec(content)) !== null) {
      const ch = Number.parseFloat(m[1]!);
      if (ch > 75) {
        violations.push(
          makeViolation(
            "L-TYP-04",
            filePath,
            rawContent,
            m.index,
            `Prose max-width "${m[0]}" exceeds 75ch optimal reading measure.`,
          ),
        );
      }
    }

    const cssChRe = /max-width\s*:\s*([0-9]+(?:\.[0-9]+)?)ch/gi;
    while ((m = cssChRe.exec(content)) !== null) {
      const ch = Number.parseFloat(m[1]!);
      if (ch > 75) {
        violations.push(
          makeViolation(
            "L-TYP-04",
            filePath,
            rawContent,
            m.index,
            `CSS max-width ${ch}ch exceeds 75ch optimal reading measure.`,
          ),
        );
      }
    }

    if (kind === "tsx" || kind === "jsx" || kind === "html") {
      const wideParagraphRe = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
      while ((m = wideParagraphRe.exec(content)) !== null) {
        const attrs = m[1]!;
        const innerText = m[2]!
          .replace(/<[^>]+>/g, "")
          .replace(/\{[\s\S]*?\}/g, "")
          .replace(/\s+/g, " ")
          .trim();
        if (/\bmax-w-(?:5xl|6xl|7xl|full|none)\b/.test(attrs)) {
          violations.push(
            makeViolation(
              "L-TYP-04",
              filePath,
              rawContent,
              m.index,
              "Paragraph uses unbounded max-width utility (> 75ch).",
            ),
          );
        } else if (
          innerText.length >= 140 &&
          !/\bmax-w-|measure-max|ch\b/.test(attrs) &&
          !/\bmax-w-|measure-max/.test(content.slice(Math.max(0, m.index - 180), m.index))
        ) {
          violations.push(
            makeViolation(
              "L-TYP-04",
              filePath,
              rawContent,
              m.index,
              "Long prose paragraph lacks a max-w measure cap (<= 75ch).",
            ),
          );
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // L-LAY-01 (BLOCK), L-GLS-01 nested glass, & L-RAD-01 (WARN) nested radius
  // -------------------------------------------------------------------------
  const distinctRadii = new Set<number>();

  if (kind === "tsx" || kind === "jsx" || kind === "html") {
    const stack: ParsedTagFrame[] = [];
    let nestedCardReported = false;
    let nestedGlassReported = false;

    const tagRe = /<(\/?)([A-Za-z][A-Za-z0-9-]*)([^>]*?)(\/?)>/g;
    let m: RegExpExecArray | null;
    while ((m = tagRe.exec(content)) !== null) {
      const isClosing = m[1] === "/";
      const tagName = m[2]!;
      const attrs = m[3]!;
      const isSelfClosing = m[4] === "/" || /^(?:img|input|br|hr|meta|link)$/i.test(tagName);

      if (isClosing) {
        for (let i = stack.length - 1; i >= 0; i -= 1) {
          if (stack[i]!.tagName === tagName) {
            stack.splice(i);
            break;
          }
        }
        continue;
      }

      const hasBorder = /\bborder(?:-[a-z0-9[\]/]+)?\b|\bring-1\b/.test(attrs);
      const hasSurface = /\bbg-[a-z0-9[\]/]+|\bshadow(?:-[a-z0-9]+)?\b/.test(attrs);
      const radiusPx = parseTailwindRadiusPx(attrs);
      const paddingPx = parseTailwindPaddingPx(attrs);
      const hasGlass = /\bbackdrop-blur/.test(attrs);

      if (radiusPx !== null && radiusPx > 0 && radiusPx < 999) {
        distinctRadii.add(radiusPx);
      }

      const isCard = hasBorder && hasSurface && radiusPx !== null && radiusPx > 0;

      // Check nested glassmorphism (L-GLS-01)
      if (isEnabled("L-GLS-01") && hasGlass && !nestedGlassReported) {
        if (stack.some((frame) => frame.hasGlass)) {
          nestedGlassReported = true;
          violations.push(
            makeViolation(
              "L-GLS-01",
              filePath,
              rawContent,
              m.index,
              "Nested backdrop-blur glassmorphism container detected.",
            ),
          );
        }
      }

      // Check card nesting depth >= 3 (L-LAY-01)
      if (isEnabled("L-LAY-01") && isCard) {
        const currentCardDepth = stack.filter((f) => f.isCard).length + 1;
        if (currentCardDepth >= 3 && !nestedCardReported) {
          nestedCardReported = true;
          violations.push(
            makeViolation(
              "L-LAY-01",
              filePath,
              rawContent,
              m.index,
              `Nested card soup detected (card nesting depth = ${currentCardDepth}, maximum allowed is 2).`,
            ),
          );
        }
      }

      // Check Nested Radius Law (L-RAD-01): r_inner <= max(0, r_outer - padding)
      if (isEnabled("L-RAD-01") && radiusPx !== null && radiusPx > 0 && radiusPx < 999) {
        for (let i = stack.length - 1; i >= 0; i -= 1) {
          const parent = stack[i]!;
          if (
            parent.radiusPx !== null &&
            parent.radiusPx > 0 &&
            parent.radiusPx < 999 &&
            parent.paddingPx !== null
          ) {
            const check = checkNestedRadiusLaw(parent.radiusPx, parent.paddingPx, radiusPx);
            if (!check.valid) {
              violations.push(
                makeViolation(
                  "L-RAD-01",
                  filePath,
                  rawContent,
                  m.index,
                  `Nested Radius Law violation: inner radius ${check.innerRadiusPx}px exceeds max(0, ${check.outerRadiusPx}px - ${check.paddingPx}px) = ${check.maxAllowedInnerPx}px.`,
                ),
              );
            }
            break;
          }
        }
      }

      if (!isSelfClosing) {
        stack.push({
          tagName,
          index: m.index,
          isCard,
          radiusPx,
          paddingPx,
          hasGlass,
        });
      }
    }
  }

  // Collect CSS border-radius values for L-RAD-01 drift check
  if (kind === "css") {
    const cssRadRe = /border-radius\s*:\s*([0-9]+(?:\.[0-9]+)?)px/gi;
    let m: RegExpExecArray | null;
    while ((m = cssRadRe.exec(content)) !== null) {
      const px = Number.parseFloat(m[1]!);
      if (px > 0 && px < 999) {
        distinctRadii.add(px);
      }
    }
  }

  if (isEnabled("L-RAD-01") && distinctRadii.size > 3) {
    const firstRadMatch = /\brounded(?:-|\b)|border-radius\s*:/i.exec(content);
    violations.push(
      makeViolation(
        "L-RAD-01",
        filePath,
        rawContent,
        firstRadMatch?.index ?? 0,
        `Radius drift: ${distinctRadii.size} distinct non-zero border-radius values (${[...distinctRadii].sort((a, b) => a - b).join("px, ")}px); keep <= 3 steps.`,
      ),
    );
  }

  // -------------------------------------------------------------------------
  // L-LAY-02 (WARN): Centered hero with >= 2 pill CTAs OR 3-col icon-card soup
  // -------------------------------------------------------------------------
  if (isEnabled("L-LAY-02") && (kind === "tsx" || kind === "jsx" || kind === "html")) {
    // Centered hero + >= 2 rounded-full CTAs
    const heroRe = /<(section|header|div)\b[^>]*\btext-center\b[^>]*>([\s\S]*?)<\/\1>/gi;
    let m: RegExpExecArray | null;
    while ((m = heroRe.exec(content)) !== null) {
      const inner = m[2]!;
      const hasH1 = /<h1\b/i.test(inner);
      const pillCtas = inner.match(/<(?:button|a)\b[^>]*\brounded-full\b/gi);
      if (hasH1 && pillCtas && pillCtas.length >= 2) {
        violations.push(
          makeViolation(
            "L-LAY-02",
            filePath,
            rawContent,
            m.index,
            `Generic centered hero with ${pillCtas.length} pill CTAs detected.`,
          ),
        );
      }
    }

    // 3-column grid icon + h3 + p card soup
    const grid3Re = /\b(?:(?:sm|md|lg|xl):)?grid-cols-3\b/g;
    while ((m = grid3Re.exec(content)) !== null) {
      const slice = content.slice(m.index, Math.min(content.length, m.index + 2400));
      const h3Count = (slice.match(/<h3\b/gi) ?? []).length;
      const pCount = (slice.match(/<p\b/gi) ?? []).length;
      const iconCount = (slice.match(/<svg\b|\bIcon\b/g) ?? []).length;
      if (h3Count >= 3 && pCount >= 3 && iconCount >= 3) {
        violations.push(
          makeViolation(
            "L-LAY-02",
            filePath,
            rawContent,
            m.index,
            "Generic 3-column icon + heading + paragraph card soup detected.",
          ),
        );
      }
    }
  }

  // -------------------------------------------------------------------------
  // L-SPC-01 (BLOCK): Arbitrary magic pixel spacing/sizing off the 4px grid
  // -------------------------------------------------------------------------
  if (isEnabled("L-SPC-01")) {
    const magicPxRe =
      /\b(p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|gap|gap-x|gap-y|space-x|space-y|w|h|rounded)-\[([0-9]+(?:\.[0-9]+)?)px\]/g;
    let m: RegExpExecArray | null;
    while ((m = magicPxRe.exec(content)) !== null) {
      const prefix = m[1]!;
      const px = Number.parseFloat(m[2]!);
      // Allow 1px hairlines (w-[1px], h-[1px]) and clean 4px grid multiples on layout dimensions
      if (px === 1 && (prefix === "w" || prefix === "h")) continue;
      if (px === 0) continue;
      const isOffGrid = Math.abs(px % 4) > 1e-6;
      if (isOffGrid) {
        violations.push(
          makeViolation(
            "L-SPC-01",
            filePath,
            rawContent,
            m.index,
            `Arbitrary off-grid pixel utility "${m[0]}" (${px}px is not a 4px grid multiple).`,
          ),
        );
      }
    }
  }

  // -------------------------------------------------------------------------
  // L-ICO-01 (BLOCK): Decorative emoji inside functional UI controls
  // -------------------------------------------------------------------------
  if (isEnabled("L-ICO-01") && (kind === "tsx" || kind === "jsx" || kind === "html")) {
    const controlRe =
      /<(h[1-6]|button|nav|a|label|summary)\b[^>]*>([\s\S]*?)<\/\1>|<(?:div|span|li)\b[^>]*role=["'](?:tab|button|menuitem)["'][^>]*>([\s\S]*?)<\/(?:div|span|li)>/gi;
    let m: RegExpExecArray | null;
    while ((m = controlRe.exec(content)) !== null) {
      const inner = (m[2] ?? m[3] ?? "").replace(/<[^>]+>/g, " ");
      const emojiMatch = EMOJI_RE.exec(inner);
      if (emojiMatch) {
        violations.push(
          makeViolation(
            "L-ICO-01",
            filePath,
            rawContent,
            m.index,
            `Decorative emoji "${emojiMatch[0]}" found inside functional UI control.`,
          ),
        );
      }
    }
  }

  // -------------------------------------------------------------------------
  // L-DAT-01 (BLOCK): Fake live telemetry pulse indicator
  // -------------------------------------------------------------------------
  if (isEnabled("L-DAT-01")) {
    const pulseRe = /\banimate-(?:pulse|ping)\b/g;
    let m: RegExpExecArray | null;
    while ((m = pulseRe.exec(content)) !== null) {
      const windowStart = Math.max(0, m.index - 120);
      const windowEnd = Math.min(content.length, m.index + 220);
      const snippet = content.slice(windowStart, windowEnd);
      const hasStaticLiveCopy =
        />\s*(?:Live|Online|Active|Real-?time|Connected)\s*</i.test(snippet) ||
        /["'](?:Live|Online|Active|Real-?time)["']/i.test(snippet);
      const hasLiveBinding =
        /(?:isConnected|isLive|connectionState|socketState|streamStatus)\s*(?:\?|&&|===)/i.test(
          snippet,
        );
      if (hasStaticLiveCopy && !hasLiveBinding) {
        violations.push(
          makeViolation(
            "L-DAT-01",
            filePath,
            rawContent,
            m.index,
            `Static live status indicator uses "${m[0]}" without a live runtime state binding.`,
          ),
        );
      }
    }
  }

  // -------------------------------------------------------------------------
  // L-DAT-02 (WARN): Hardcoded decorative sparklines / fake telemetry arrays
  // -------------------------------------------------------------------------
  if (isEnabled("L-DAT-02")) {
    const hasSampleOptIn = /data-sample\s*=\s*["']true["']|source\s*=\s*["']sample["']/i.test(
      content,
    );

    if (!hasSampleOptIn) {
      const hardcodedPolylineRe = /<polyline\b[^>]*points\s*=\s*["'][0-9.,\s]+["']/gi;
      let m: RegExpExecArray | null;
      while ((m = hardcodedPolylineRe.exec(content)) !== null) {
        violations.push(
          makeViolation(
            "L-DAT-02",
            filePath,
            rawContent,
            m.index,
            "Hardcoded SVG <polyline> sparkline lacks runtime data binding or data-sample=\"true\".",
          ),
        );
      }

      const fakeArrayRe =
        /\b(?:const|let)\s+(?:sparkline\w*|fake\w*(?:Data|Metrics|Telemetry)|mock\w*(?:Metrics|Telemetry)|telemetrySeries|trendPoints)\s*(?::[^=]+)?=\s*\[\s*[0-9]+(?:\.[0-9]+)?(?:\s*,\s*[0-9]+(?:\.[0-9]+)?){3,}\s*\]/gi;
      while ((m = fakeArrayRe.exec(content)) !== null) {
        violations.push(
          makeViolation(
            "L-DAT-02",
            filePath,
            rawContent,
            m.index,
            "Hardcoded synthetic telemetry/sparkline array detected without data-sample=\"true\" disclosure.",
          ),
        );
      }
    }
  }

  // -------------------------------------------------------------------------
  // L-MOT-01 (BLOCK): Sluggish durations (> 400ms) & gimmicky easing
  // -------------------------------------------------------------------------
  let hasMotionDeclarations = false;
  let firstMotionIndex = -1;
  const noteMotion = (idx: number): void => {
    hasMotionDeclarations = true;
    if (firstMotionIndex === -1 || idx < firstMotionIndex) {
      firstMotionIndex = idx;
    }
  };

  // Detect any motion declaration for L-A11Y-01 tracking
  const motionMarkerRe =
    /\b(?:transition(?:-[a-z0-9[\]]+)?|animate-[a-z0-9-]+)\b|@keyframes\b|(?:transition|animation)(?:-duration)?\s*:/g;
  {
    const marker = motionMarkerRe.exec(content);
    if (marker) {
      noteMotion(marker.index);
    }
  }

  const hasReducedMotion =
    /prefers-reduced-motion/i.test(content) || /\bmotion-reduce:/i.test(content);

  if (isEnabled("L-MOT-01")) {
    // Tailwind duration utilities > 400ms
    const twDurationRe = /\bduration-(?:(\d+)|\[(\d+(?:\.\d+)?)(ms|s)\])\b/g;
    let m: RegExpExecArray | null;
    while ((m = twDurationRe.exec(content)) !== null) {
      noteMotion(m.index);
      const ms = m[1]
        ? Number.parseFloat(m[1])
        : m[3] === "s"
          ? Number.parseFloat(m[2]!) * 1000
          : Number.parseFloat(m[2]!);
      if (ms > 400) {
        violations.push(
          makeViolation(
            "L-MOT-01",
            filePath,
            rawContent,
            m.index,
            `Sluggish transition duration "${m[0]}" (${ms}ms > 400ms ceiling).`,
          ),
        );
      }
    }

    // CSS transition/animation duration > 400ms (exempting authorized first-run onboarding intro choreography & infinite status shimmers)
    const cssDurationRe =
      /(?:transition-duration|animation-duration|transition|animation)\s*:\s*([^;}]+)/gi;
    while ((m = cssDurationRe.exec(content)) !== null) {
      noteMotion(m.index);
      const value = m[1]!;
      const isAuthorizedChoreography =
        /\b(?:onboardingIntro|onboardingContent|shimmer-text|zenshi-wave)/.test(value) ||
        /\binfinite\b/i.test(value);
      if (isAuthorizedChoreography) continue;
      const durMatches = value.matchAll(/([0-9]+(?:\.[0-9]+)?)(ms|s)\b/gi);
      for (const dm of durMatches) {
        const ms =
          dm[2]!.toLowerCase() === "s"
            ? Number.parseFloat(dm[1]!) * 1000
            : Number.parseFloat(dm[1]!);
        if (ms > 400) {
          violations.push(
            makeViolation(
              "L-MOT-01",
              filePath,
              rawContent,
              m.index,
              `CSS motion duration ${dm[1]}${dm[2]} (${ms}ms) exceeds 400ms ergonomic limit.`,
            ),
          );
        }
      }
    }

    // Bounce / elastic easing
    const bounceRe = /\b(?:animate-bounce|ease-bounce|ease-elastic)\b/g;
    while ((m = bounceRe.exec(content)) !== null) {
      noteMotion(m.index);
      violations.push(
        makeViolation(
          "L-MOT-01",
          filePath,
          rawContent,
          m.index,
          `Gimmicky bounce/elastic motion "${m[0]}" is forbidden.`,
        ),
      );
    }

    // Cubic-bezier overshoot y > 1.05
    const bezierRe =
      /cubic-bezier\(\s*(-?[0-9.]+)\s*,\s*(-?[0-9.]+)\s*,\s*(-?[0-9.]+)\s*,\s*(-?[0-9.]+)\s*\)/gi;
    while ((m = bezierRe.exec(content)) !== null) {
      noteMotion(m.index);
      const y1 = Number.parseFloat(m[2]!);
      const y2 = Number.parseFloat(m[4]!);
      if (y1 > 1.05 || y2 > 1.05) {
        violations.push(
          makeViolation(
            "L-MOT-01",
            filePath,
            rawContent,
            m.index,
            `Overshoot easing "${m[0]}" has control point y > 1.05.`,
          ),
        );
      }
    }

    // Ease-in on entrance animations
    const easeInRe = /\bease-in\b(?!-out)/g;
    while ((m = easeInRe.exec(content)) !== null) {
      const windowStart = Math.max(0, m.index - 80);
      const windowEnd = Math.min(content.length, m.index + 80);
      const snippet = content.slice(windowStart, windowEnd);
      if (/\b(?:enter|fadeIn|slideIn|appear|open|modal|dialog|transition|animate)\b/i.test(snippet)) {
        noteMotion(m.index);
        violations.push(
          makeViolation(
            "L-MOT-01",
            filePath,
            rawContent,
            m.index,
            "Entrance animation uses ease-in instead of responsive ease-out.",
          ),
        );
      }
    }
  }

  // -------------------------------------------------------------------------
  // L-A11Y-02 (BLOCK): Focus outline stripped without focus-visible ring
  // -------------------------------------------------------------------------
  if (isEnabled("L-A11Y-02")) {
    const twOutlineNoneRe = /\b(?<!focus-visible:)outline-none\b/g;
    let m: RegExpExecArray | null;
    while ((m = twOutlineNoneRe.exec(content)) !== null) {
      const windowStart = Math.max(0, m.index - 100);
      const windowEnd = Math.min(content.length, m.index + 160);
      const snippet = content.slice(windowStart, windowEnd);
      if (!/\bfocus-visible:(?:ring|outline|border)|\bfocus:ring/.test(snippet)) {
        violations.push(
          makeViolation(
            "L-A11Y-02",
            filePath,
            rawContent,
            m.index,
            "outline-none strips keyboard focus visibility without a focus-visible:ring replacement.",
          ),
        );
      }
    }

    const cssOutlineNoneRe = /outline\s*:\s*(?:none|0)\b/gi;
    while ((m = cssOutlineNoneRe.exec(content)) !== null) {
      const blockStart = content.lastIndexOf("{", m.index);
      const blockEnd = content.indexOf("}", m.index);
      const block = content.slice(
        blockStart === -1 ? Math.max(0, m.index - 120) : blockStart,
        blockEnd === -1 ? Math.min(content.length, m.index + 160) : blockEnd + 1,
      );
      const hasFocusVisibleNearby =
        /:focus-visible\b/i.test(
          content.slice(Math.max(0, m.index - 200), Math.min(content.length, m.index + 300)),
        ) && /(?:box-shadow|outline|border)\s*:/i.test(block);
      if (!hasFocusVisibleNearby) {
        violations.push(
          makeViolation(
            "L-A11Y-02",
            filePath,
            rawContent,
            m.index,
            "CSS outline: none/0 removes keyboard focus ring without a compensating :focus-visible style.",
          ),
        );
      }
    }
  }

  // -------------------------------------------------------------------------
  // L-CPY-01 (WARN): Hollow SaaS cliché buzzwords (>= 2) or fake personas
  // -------------------------------------------------------------------------
  if (isEnabled("L-CPY-01")) {
    const matches: { word: string; index: number }[] = [];
    for (const pattern of CLICHE_COPY_PATTERNS) {
      pattern.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = pattern.exec(content)) !== null) {
        matches.push({ word: m[0], index: m.index });
      }
    }

    if (matches.length >= 2) {
      matches.sort((a, b) => a.index - b.index);
      const words = [...new Set(matches.map((x) => x.word.toLowerCase()))].slice(0, 5);
      violations.push(
        makeViolation(
          "L-CPY-01",
          filePath,
          rawContent,
          matches[0]!.index,
          `Detected ${matches.length} cliché marketing buzzwords (${words.join(", ")}).`,
        ),
      );
    }

    FAKE_PERSONA_BRAND_RE.lastIndex = 0;
    const personaMatch = FAKE_PERSONA_BRAND_RE.exec(content);
    if (personaMatch) {
      violations.push(
        makeViolation(
          "L-CPY-01",
          filePath,
          rawContent,
          personaMatch.index,
          `Detected synthetic placeholder brand/persona "${personaMatch[0]}".`,
        ),
      );
    }
  }

  return {
    violations,
    hasMotionDeclarations,
    firstMotionIndex,
    hasReducedMotion,
  };
}
