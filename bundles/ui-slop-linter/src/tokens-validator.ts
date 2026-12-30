import type {
  DesignContractMetadata,
  TokensValidationIssue,
  TokensValidationResult,
  WcagContrastCheck,
} from "./types.js";
import {
  evaluateWcagPair,
  isUntintedPureNeutral,
  isVioletIndigoClichéColor,
  parseCssColor,
} from "./wcag.js";

const BANNED_SOLO_FONTS = new Set(["inter", "roboto", "arial", "helvetica"]);

const REQUIRED_COLOR_KEYS = [
  "bg",
  "surface",
  "ink",
  "muted",
  "border",
  "accent",
  "accentInk",
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTokenLeaf(value: unknown): value is { $type: string; $value: unknown } {
  return isRecord(value) && typeof value["$type"] === "string" && "$value" in value;
}

/**
 * Parse a pixel dimension string like `"4px"` or `"14px"` into a finite number.
 */
function parsePxDimension(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = /^([0-9]+(?:\.[0-9]+)?)px$/i.exec(value.trim());
  if (!match) return null;
  const parsed = Number.parseFloat(match[1]!);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Parse a `ch` dimension string like `"66ch"`.
 */
function parseChDimension(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = /^([0-9]+(?:\.[0-9]+)?)ch$/i.exec(value.trim());
  if (!match) return null;
  const parsed = Number.parseFloat(match[1]!);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Parse a CSS duration string (`"120ms"` or `"0.2s"`) into milliseconds.
 */
function parseDurationMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  const msMatch = /^([0-9]+(?:\.[0-9]+)?)ms$/.exec(trimmed);
  if (msMatch) return Number.parseFloat(msMatch[1]!);
  const sMatch = /^([0-9]+(?:\.[0-9]+)?)s$/.exec(trimmed);
  if (sMatch) return Number.parseFloat(sMatch[1]!) * 1000;
  return null;
}

/**
 * Normalize a W3C DTCG `fontFamily` `$value` (string or string[]) into lowercase font names.
 */
function normalizeFontList(value: unknown): string[] | null {
  if (typeof value === "string") {
    return value
      .split(",")
      .map((s) => s.trim().replace(/^["']|["']$/g, ""))
      .filter((s) => s.length > 0);
  }
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
    return value
      .map((s) => s.trim().replace(/^["']|["']$/g, ""))
      .filter((s) => s.length > 0);
  }
  return null;
}

/**
 * Recursively count W3C DTCG leaf tokens and check `$type`/`$value` structural integrity.
 */
function walkDtcgTree(
  node: Record<string, unknown>,
  prefix: string,
  issues: TokensValidationIssue[],
): number {
  let count = 0;
  for (const [key, value] of Object.entries(node)) {
    if (key.startsWith("$") || key === "meta") continue;
    const tokenPath = prefix ? `${prefix}.${key}` : key;
    if (isTokenLeaf(value)) {
      count += 1;
      if (value["$type"].trim().length === 0) {
        issues.push({
          code: "DTCG-TYPE-EMPTY",
          severity: "BLOCK",
          path: tokenPath,
          message: `Token "${tokenPath}" has an empty $type declaration.`,
          remediation: "Set a valid W3C DTCG $type (color, fontFamily, dimension, duration, cubicBezier, number, string).",
        });
      }
      if (value["$value"] === undefined || value["$value"] === null) {
        issues.push({
          code: "DTCG-VALUE-MISSING",
          severity: "BLOCK",
          path: tokenPath,
          message: `Token "${tokenPath}" is missing a $value.`,
          remediation: "Provide a concrete $value matching the declared $type.",
        });
      }
    } else if (isRecord(value)) {
      const hasDollarValue = "$value" in value;
      const hasDollarType = "$type" in value;
      if (hasDollarValue && !hasDollarType) {
        issues.push({
          code: "DTCG-TYPE-MISSING",
          severity: "BLOCK",
          path: tokenPath,
          message: `Token "${tokenPath}" declares $value without W3C DTCG $type.`,
          remediation: "Add an explicit $type alongside $value.",
        });
      } else if (hasDollarType && !hasDollarValue) {
        issues.push({
          code: "DTCG-VALUE-MISSING",
          severity: "BLOCK",
          path: tokenPath,
          message: `Token "${tokenPath}" declares $type without $value.`,
          remediation: "Add $value alongside $type.",
        });
      } else {
        count += walkDtcgTree(value, tokenPath, issues);
      }
    }
  }
  return count;
}

export interface ValidateTokensOptions {
  readonly allowVioletBrand?: boolean;
  readonly monoStrict?: boolean;
}

/**
 * Validate a parsed W3C DTCG `tokens.json` object against schema invariants,
 * WCAG 2.2 AA/AAA contrast ratios, typography triads, spacing modularity,
 * radius bounds, and motion ergonomics.
 */
export function validateDtcgTokens(
  raw: unknown,
  options: ValidateTokensOptions = {},
): TokensValidationResult {
  const issues: TokensValidationIssue[] = [];
  const contrastChecks: WcagContrastCheck[] = [];

  if (!isRecord(raw)) {
    issues.push({
      code: "DTCG-ROOT-INVALID",
      severity: "BLOCK",
      path: "$",
      message: "tokens.json root must be a JSON object.",
      remediation: "Provide a valid W3C DTCG token object with color, typography, spacing, radius, and motion groups.",
    });
    return { valid: false, issues, contrastChecks, tokenCount: 0 };
  }

  const tokenCount = walkDtcgTree(raw, "", issues);

  // 1. Validate color group & WCAG 2.2 contrast ratios
  const colorGroup = isRecord(raw["color"]) ? raw["color"] : null;
  if (!colorGroup) {
    issues.push({
      code: "DTCG-COLOR-MISSING",
      severity: "BLOCK",
      path: "color",
      message: 'Missing required "color" token group.',
      remediation: "Add color tokens: bg, surface, ink, muted, border, accent, accentInk.",
    });
  } else {
    const resolvedColors = new Map<string, string>();
    for (const key of REQUIRED_COLOR_KEYS) {
      const entry = colorGroup[key];
      if (!isTokenLeaf(entry) || entry.$type !== "color" || typeof entry.$value !== "string") {
        issues.push({
          code: "DTCG-COLOR-REQUIRED",
          severity: "BLOCK",
          path: `color.${key}`,
          message: `Missing or malformed required color token "color.${key}" ($type: "color").`,
          remediation: `Define color.${key} with { "$type": "color", "$value": "#..." }.`,
        });
        continue;
      }
      const parsed = parseCssColor(entry.$value);
      if (!parsed) {
        issues.push({
          code: "DTCG-COLOR-PARSE",
          severity: "BLOCK",
          path: `color.${key}`,
          message: `Color token "color.${key}" has unparseable CSS color "${entry.$value}".`,
          remediation: "Use a valid hex (#RRGGBB), rgb(), or hsl() color value.",
        });
        continue;
      }
      resolvedColors.set(key, entry.$value);

      // BN-02 check on neutral surfaces/ink
      if (
        !options.monoStrict &&
        (key === "bg" || key === "surface" || key === "ink")
      ) {
        const pure = isUntintedPureNeutral(parsed);
        if (pure === "black" || pure === "gray") {
          issues.push({
            code: "DTCG-COLOR-NEUTRAL",
            severity: "WARN",
            path: `color.${key}`,
            message: `Color token "color.${key}" uses untinted pure ${pure} (${entry.$value}).`,
            remediation: "Tint neutral surfaces and ink slightly or set mono_strict: true in DESIGN.md.",
          });
        }
      }

      // BN-01 check on accent color hue
      if (key === "accent" && !options.allowVioletBrand && isVioletIndigoClichéColor(parsed)) {
        issues.push({
          code: "DTCG-COLOR-VIOLET",
          severity: "BLOCK",
          path: "color.accent",
          message: `Accent token "${entry.$value}" falls inside the cliché violet/indigo band (235°–310°).`,
          remediation: "Choose a distinct non-violet accent hue or explicitly set allow_violet_brand: true in DESIGN.md.",
        });
      }
    }

    // Check semantic colors if provided
    const semanticGroup = isRecord(colorGroup["semantic"]) ? colorGroup["semantic"] : null;
    if (semanticGroup) {
      for (const semKey of ["ok", "warn", "danger"] as const) {
        const entry = semanticGroup[semKey];
        if (entry === undefined) continue;
        if (!isTokenLeaf(entry) || entry.$type !== "color" || typeof entry.$value !== "string") {
          issues.push({
            code: "DTCG-COLOR-SEMANTIC",
            severity: "BLOCK",
            path: `color.semantic.${semKey}`,
            message: `Semantic color token "color.semantic.${semKey}" must use $type: "color".`,
            remediation: `Define color.semantic.${semKey} with { "$type": "color", "$value": "#..." }.`,
          });
          continue;
        }
        if (parseCssColor(entry.$value)) {
          resolvedColors.set(`semantic.${semKey}`, entry.$value);
        } else {
          issues.push({
            code: "DTCG-COLOR-PARSE",
            severity: "BLOCK",
            path: `color.semantic.${semKey}`,
            message: `Semantic color token "color.semantic.${semKey}" has invalid color "${entry.$value}".`,
            remediation: "Provide a valid hex, rgb(), or hsl() color.",
          });
        }
      }
    }

    // Run WCAG 2.2 contrast matrix
    const checkPair = (
      pairName: string,
      fgKey: string,
      bgKey: string,
      level: "normal-text" | "large-or-ui",
    ): void => {
      const fg = resolvedColors.get(fgKey);
      const bg = resolvedColors.get(bgKey);
      if (!fg || !bg) return;
      const check = evaluateWcagPair(pairName, fg, bg, level);
      contrastChecks.push(check);
      if (!check.passesAA) {
        issues.push({
          code: "WCAG-CONTRAST-FAIL",
          severity: "BLOCK",
          path: `color.${fgKey}`,
          message: `WCAG 2.2 contrast failure for ${pairName} (${fg} on ${bg}): ${check.ratio}:1 < required ${check.requiredRatio}:1.`,
          remediation: `Increase luminance separation between ${fgKey} and ${bgKey} to at least ${check.requiredRatio}:1.`,
        });
      }
    };

    checkPair("ink vs bg", "ink", "bg", "normal-text");
    checkPair("ink vs surface", "ink", "surface", "normal-text");
    checkPair("muted vs bg", "muted", "bg", "normal-text");
    checkPair("accentInk vs accent", "accentInk", "accent", "normal-text");
    checkPair("accent vs bg", "accent", "bg", "large-or-ui");
    checkPair("semantic.ok vs bg", "semantic.ok", "bg", "normal-text");
    checkPair("semantic.warn vs bg", "semantic.warn", "bg", "normal-text");
    checkPair("semantic.danger vs bg", "semantic.danger", "bg", "normal-text");
  }

  // 2. Validate typography group
  const typographyGroup = isRecord(raw["typography"]) ? raw["typography"] : null;
  if (!typographyGroup) {
    issues.push({
      code: "DTCG-TYPO-MISSING",
      severity: "BLOCK",
      path: "typography",
      message: 'Missing required "typography" token group.',
      remediation: "Add typography.display, typography.body, and typography.mono with $type: \"fontFamily\".",
    });
  } else {
    const roleFonts = new Map<string, string[]>();
    for (const role of ["display", "body", "mono"] as const) {
      const entry = typographyGroup[role];
      if (!isTokenLeaf(entry) || entry.$type !== "fontFamily") {
        issues.push({
          code: "DTCG-TYPO-ROLE",
          severity: "BLOCK",
          path: `typography.${role}`,
          message: `Missing required typography role "typography.${role}" ($type: "fontFamily").`,
          remediation: `Declare typography.${role} with { "$type": "fontFamily", "$value": [...] }.`,
        });
        continue;
      }
      const list = normalizeFontList(entry.$value);
      if (!list || list.length === 0) {
        issues.push({
          code: "DTCG-TYPO-EMPTY",
          severity: "BLOCK",
          path: `typography.${role}`,
          message: `Font family token "typography.${role}" must contain at least one font name.`,
          remediation: "Provide a non-empty array of font family names.",
        });
        continue;
      }
      roleFonts.set(role, list);
    }

    // Check lazy solo default font stack (BN-04)
    const displayPrimary = roleFonts.get("display")?.[0]?.toLowerCase();
    const bodyPrimary = roleFonts.get("body")?.[0]?.toLowerCase();
    if (
      displayPrimary &&
      bodyPrimary &&
      displayPrimary === bodyPrimary &&
      BANNED_SOLO_FONTS.has(bodyPrimary)
    ) {
      issues.push({
        code: "DTCG-TYPO-DEFAULT-STACK",
        severity: "BLOCK",
        path: "typography",
        message: `Display and body both collapse to default font "${bodyPrimary}".`,
        remediation: "Pair a distinct Display or Characterful Body font with a dedicated Mono font.",
      });
    }

    const baseSizeEntry = typographyGroup["baseSize"];
    if (isTokenLeaf(baseSizeEntry)) {
      const basePx = parsePxDimension(baseSizeEntry.$value);
      if (basePx === null || basePx < 11) {
        issues.push({
          code: "DTCG-TYPO-BASESIZE",
          severity: "BLOCK",
          path: "typography.baseSize",
          message: `typography.baseSize (${String(baseSizeEntry.$value)}) must be a pixel dimension >= 11px.`,
          remediation: "Set typography.baseSize to at least 13px–14px.",
        });
      }
    }

    const measureEntry = typographyGroup["measureMax"];
    if (isTokenLeaf(measureEntry)) {
      const measureCh = parseChDimension(measureEntry.$value);
      if (measureCh !== null && measureCh > 75) {
        issues.push({
          code: "DTCG-TYPO-MEASURE",
          severity: "WARN",
          path: "typography.measureMax",
          message: `typography.measureMax (${measureCh}ch) exceeds optimal 75ch reading limit.`,
          remediation: "Constrain prose measure to 55ch–70ch.",
        });
      }
    }
  }

  // 3. Validate spacing modularity (4px base grid)
  const spacingGroup = isRecord(raw["spacing"]) ? raw["spacing"] : null;
  if (!spacingGroup) {
    issues.push({
      code: "DTCG-SPACING-MISSING",
      severity: "BLOCK",
      path: "spacing",
      message: 'Missing required "spacing" token group.',
      remediation: "Define spacing.unit (4px) and modular spacing steps.",
    });
  } else {
    const unitEntry = spacingGroup["unit"];
    const unitPx = isTokenLeaf(unitEntry) ? (parsePxDimension(unitEntry.$value) ?? 4) : 4;
    if (unitPx <= 0) {
      issues.push({
        code: "DTCG-SPACING-UNIT",
        severity: "BLOCK",
        path: "spacing.unit",
        message: "spacing.unit must be a positive pixel value (e.g. 4px).",
        remediation: 'Set spacing.unit to { "$type": "dimension", "$value": "4px" }.',
      });
    } else {
      for (const [key, entry] of Object.entries(spacingGroup)) {
        if (key === "unit" || key.startsWith("$") || !isTokenLeaf(entry)) continue;
        const px = parsePxDimension(entry.$value);
        if (px === null) {
          issues.push({
            code: "DTCG-SPACING-FORMAT",
            severity: "BLOCK",
            path: `spacing.${key}`,
            message: `Spacing token "spacing.${key}" must be a pixel dimension (got ${JSON.stringify(entry.$value)}).`,
            remediation: `Use a pixel multiple of ${unitPx}px.`,
          });
        } else if (px !== 0 && px !== 1 && Math.abs(px % unitPx) > 1e-6) {
          issues.push({
            code: "DTCG-SPACING-GRID",
            severity: "BLOCK",
            path: `spacing.${key}`,
            message: `Spacing token "spacing.${key}" (${px}px) is not a multiple of unit ${unitPx}px.`,
            remediation: `Snap spacing.${key} to the nearest multiple of ${unitPx}px.`,
          });
        }
      }
    }
  }

  // 4. Validate radius steps (<= 3 distinct non-zero/non-full tiers)
  const radiusGroup = isRecord(raw["radius"]) ? raw["radius"] : null;
  if (!radiusGroup) {
    issues.push({
      code: "DTCG-RADIUS-MISSING",
      severity: "BLOCK",
      path: "radius",
      message: 'Missing required "radius" token group.',
      remediation: "Define at most 3 distinct non-zero radius tokens (e.g. none/sm/md).",
    });
  } else {
    const distinctNonZero = new Set<number>();
    for (const [key, entry] of Object.entries(radiusGroup)) {
      if (key.startsWith("$") || !isTokenLeaf(entry)) continue;
      const px = parsePxDimension(entry.$value);
      if (px === null) {
        issues.push({
          code: "DTCG-RADIUS-FORMAT",
          severity: "BLOCK",
          path: `radius.${key}`,
          message: `Radius token "radius.${key}" must be a pixel dimension.`,
          remediation: 'Provide pixel radius values such as "0px", "4px", "8px".',
        });
      } else if (px > 0 && px < 999) {
        distinctNonZero.add(px);
      }
    }
    if (distinctNonZero.size > 3) {
      issues.push({
        code: "DTCG-RADIUS-DRIFT",
        severity: "WARN",
        path: "radius",
        message: `Found ${distinctNonZero.size} distinct non-zero radius steps (max recommended is 3).`,
        remediation: "Consolidate border-radius tokens to <= 3 discrete steps.",
      });
    }
  }

  // 5. Validate motion budgets
  const motionGroup = isRecord(raw["motion"]) ? raw["motion"] : null;
  if (motionGroup) {
    for (const [key, maxMs] of [
      ["microMs", 200],
      ["standardMs", 300],
      ["overlayMs", 400],
    ] as const) {
      const entry = motionGroup[key];
      if (!isTokenLeaf(entry)) continue;
      const ms = parseDurationMs(entry.$value);
      if (ms === null || ms > maxMs) {
        issues.push({
          code: "DTCG-MOTION-DURATION",
          severity: "BLOCK",
          path: `motion.${key}`,
          message: `Motion token "motion.${key}" (${String(entry.$value)}) exceeds ergonomic ceiling ${maxMs}ms.`,
          remediation: `Reduce motion.${key} to <= ${maxMs}ms.`,
        });
      }
    }

    const easeEntry = motionGroup["easeOut"];
    if (isTokenLeaf(easeEntry) && easeEntry.$type === "cubicBezier") {
      const pts = easeEntry.$value;
      if (
        !Array.isArray(pts) ||
        pts.length !== 4 ||
        !pts.every((n) => typeof n === "number" && Number.isFinite(n))
      ) {
        issues.push({
          code: "DTCG-MOTION-BEZIER",
          severity: "BLOCK",
          path: "motion.easeOut",
          message: "motion.easeOut must be a 4-number cubicBezier array [x1, y1, x2, y2].",
          remediation: "Use a crisp ease-out curve such as [0.16, 1, 0.3, 1].",
        });
      } else if ((pts[1] as number) > 1.05 || (pts[3] as number) > 1.05) {
        issues.push({
          code: "DTCG-MOTION-OVERSHOOT",
          severity: "BLOCK",
          path: "motion.easeOut",
          message: `motion.easeOut control points [${pts.join(", ")}] contain bouncy overshoot (y > 1.05).`,
          remediation: "Keep cubicBezier y-values <= 1.05 for crisp instrument ergonomics.",
        });
      }
    }
  }

  const hasBlock = issues.some((i) => i.severity === "BLOCK");
  return {
    valid: !hasBlock,
    issues,
    contrastChecks,
    tokenCount,
  };
}

/**
 * Parse YAML frontmatter from `DESIGN.md` using a zero-dependency deterministic parser.
 */
export function parseDesignFrontmatter(markdown: string): DesignContractMetadata {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(markdown);
  if (!match) return {};

  const body = match[1]!;
  const kv = new Map<string, string>();
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const colonIdx = line.indexOf(":");
    if (colonIdx <= 0) continue;
    const key = line.slice(0, colonIdx).trim();
    const val = line.slice(colonIdx + 1).trim();
    kv.set(key, val);
  }

  const unquote = (raw: string | undefined): string | undefined => {
    if (raw === undefined) return undefined;
    return raw.replace(/^["']|["']$/g, "");
  };

  const parseBool = (raw: string | undefined): boolean | undefined => {
    if (raw === undefined) return undefined;
    const cleaned = raw.toLowerCase();
    if (cleaned === "true") return true;
    if (cleaned === "false") return false;
    return undefined;
  };

  const parseNumber = (raw: string | undefined): number | undefined => {
    if (raw === undefined) return undefined;
    const n = Number.parseFloat(raw);
    return Number.isFinite(n) ? n : undefined;
  };

  const parseStringArray = (raw: string | undefined): readonly string[] | undefined => {
    if (!raw || !raw.startsWith("[") || !raw.endsWith("]")) return undefined;
    const inner = raw.slice(1, -1).trim();
    if (!inner) return [];
    return inner
      .split(",")
      .map((s) => s.trim().replace(/^["']|["']$/g, ""))
      .filter((s) => s.length > 0);
  };

  const polarityRaw = unquote(kv.get("polarity"));
  const polarity =
    polarityRaw === "light" || polarityRaw === "dark" ? polarityRaw : undefined;

  const profileRaw = unquote(kv.get("anti_slop_profile"));
  const antiSlopProfile =
    profileRaw === "strict" || profileRaw === "balanced" || profileRaw === "prototype"
      ? profileRaw
      : undefined;

  return {
    schemaVersion: unquote(kv.get("schema_version")),
    archetype: unquote(kv.get("archetype")),
    polarity,
    tokensRef: unquote(kv.get("tokens_ref")),
    antiSlopProfile,
    allowedRadiusSteps: parseStringArray(kv.get("allowed_radius_steps")),
    accentBudgetMaxPct: parseNumber(kv.get("accent_budget_max_pct")),
    motionBudgetMs: parseNumber(kv.get("motion_budget_ms")),
    allowVioletBrand: parseBool(kv.get("allow_violet_brand")),
    monoStrict: parseBool(kv.get("mono_strict")),
  };
}

/**
 * Compile a validated W3C DTCG `tokens.json` object into Tailwind v4 `@theme`
 * semantic CSS variables with a built-in `prefers-reduced-motion` fallback.
 */
export function compileTokensToThemeCss(tokens: Record<string, unknown>): string {
  const lines: string[] = [
    "/* Generated from tokens.json by @zenshi/bundle-ui-slop-linter */",
    "@theme {",
  ];

  const kebab = (name: string): string =>
    name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();

  const colorGroup = isRecord(tokens["color"]) ? tokens["color"] : null;
  if (colorGroup) {
    for (const [key, entry] of Object.entries(colorGroup)) {
      if (isTokenLeaf(entry) && typeof entry.$value === "string") {
        lines.push(`  --color-${kebab(key)}: ${entry.$value};`);
      } else if (key === "semantic" && isRecord(entry)) {
        for (const [semKey, semEntry] of Object.entries(entry)) {
          if (isTokenLeaf(semEntry) && typeof semEntry.$value === "string") {
            lines.push(`  --color-semantic-${kebab(semKey)}: ${semEntry.$value};`);
          }
        }
      }
    }
  }

  const typoGroup = isRecord(tokens["typography"]) ? tokens["typography"] : null;
  if (typoGroup) {
    for (const role of ["display", "body", "mono"] as const) {
      const entry = typoGroup[role];
      if (isTokenLeaf(entry)) {
        const fonts = normalizeFontList(entry.$value);
        if (fonts && fonts.length > 0) {
          const formatted = fonts.map((f) => (/\s/.test(f) ? `"${f}"` : f)).join(", ");
          lines.push(`  --font-${role}: ${formatted};`);
        }
      }
    }
    const measureEntry = typoGroup["measureMax"];
    if (isTokenLeaf(measureEntry) && typeof measureEntry.$value === "string") {
      lines.push(`  --measure-max: ${measureEntry.$value};`);
    }
  }

  const radiusGroup = isRecord(tokens["radius"]) ? tokens["radius"] : null;
  if (radiusGroup) {
    for (const [key, entry] of Object.entries(radiusGroup)) {
      if (isTokenLeaf(entry) && typeof entry.$value === "string") {
        lines.push(`  --radius-${kebab(key)}: ${entry.$value};`);
      }
    }
  }

  const motionGroup = isRecord(tokens["motion"]) ? tokens["motion"] : null;
  if (motionGroup) {
    for (const [key, cssKey] of [
      ["microMs", "duration-micro"],
      ["standardMs", "duration-standard"],
      ["overlayMs", "duration-overlay"],
    ] as const) {
      const entry = motionGroup[key];
      if (isTokenLeaf(entry) && typeof entry.$value === "string") {
        lines.push(`  --${cssKey}: ${entry.$value};`);
      }
    }
    const easeEntry = motionGroup["easeOut"];
    if (isTokenLeaf(easeEntry) && Array.isArray(easeEntry.$value) && easeEntry.$value.length === 4) {
      lines.push(`  --ease-craft: cubic-bezier(${easeEntry.$value.join(", ")});`);
    }
  }

  lines.push("}");
  lines.push("");
  lines.push("@media (prefers-reduced-motion: reduce) {");
  lines.push("  *, *::before, *::after {");
  lines.push("    animation-duration: 0.01ms !important;");
  lines.push("    animation-iteration-count: 1 !important;");
  lines.push("    transition-duration: 100ms !important;");
  lines.push("    scroll-behavior: auto !important;");
  lines.push("  }");
  lines.push("}");
  lines.push("");

  return lines.join("\n");
}
