/**
 * Public type definitions for `@zenshi/bundle-ui-slop-linter`.
 */

export type RuleSeverity = "BLOCK" | "WARN";

export type TaxonomyCode =
  | "AS-01"
  | "AS-02"
  | "AS-03"
  | "AS-04"
  | "AS-05"
  | "AS-06"
  | "AS-07"
  | "AS-08"
  | "AS-09";

export type BlacklistCode =
  | "BN-01"
  | "BN-02"
  | "BN-03"
  | "BN-04"
  | "BN-05"
  | "BN-06"
  | "BN-07"
  | "BN-08";

export type SlopRuleId =
  | "L-CLR-01"
  | "L-CLR-02"
  | "L-CLR-03"
  | "L-CLR-04"
  | "L-GLS-01"
  | "L-TYP-01"
  | "L-TYP-02"
  | "L-TYP-03"
  | "L-TYP-04"
  | "L-LAY-01"
  | "L-LAY-02"
  | "L-RAD-01"
  | "L-SPC-01"
  | "L-ICO-01"
  | "L-DAT-01"
  | "L-DAT-02"
  | "L-MOT-01"
  | "L-A11Y-01"
  | "L-A11Y-02"
  | "L-CPY-01";

export type SupportedFileKind = "tsx" | "jsx" | "html" | "css" | "ts";

export interface SlopRuleDefinition {
  readonly id: SlopRuleId;
  readonly severity: RuleSeverity;
  readonly taxonomy: TaxonomyCode;
  readonly blacklist?: BlacklistCode;
  readonly title: string;
  readonly description: string;
  readonly remediation: string;
}

export interface LintViolation {
  readonly ruleId: SlopRuleId | `DTCG-${string}` | `WCAG-${string}`;
  readonly severity: RuleSeverity;
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly message: string;
  readonly excerpt?: string;
  readonly remediation: string;
}

export interface DesignContractMetadata {
  readonly schemaVersion?: string;
  readonly archetype?: string;
  readonly polarity?: "light" | "dark";
  readonly tokensRef?: string;
  readonly antiSlopProfile?: "strict" | "balanced" | "prototype";
  readonly allowedRadiusSteps?: readonly string[];
  readonly accentBudgetMaxPct?: number;
  readonly motionBudgetMs?: number;
  readonly allowVioletBrand?: boolean;
  readonly monoStrict?: boolean;
}

export interface RgbaColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

export interface HslColor {
  readonly h: number;
  readonly s: number;
  readonly l: number;
}

export interface WcagContrastCheck {
  readonly pair: string;
  readonly foreground: string;
  readonly background: string;
  readonly ratio: number;
  readonly requiredRatio: number;
  readonly passesAA: boolean;
  readonly passesAAA: boolean;
  readonly level: "normal-text" | "large-or-ui";
}

export interface DtcgTokenLeaf<TValue = unknown> {
  readonly $type: string;
  readonly $value: TValue;
  readonly $description?: string;
}

export interface TokensValidationIssue {
  readonly code: `DTCG-${string}` | `WCAG-${string}`;
  readonly severity: RuleSeverity;
  readonly path: string;
  readonly message: string;
  readonly remediation: string;
}

export interface TokensValidationResult {
  readonly valid: boolean;
  readonly issues: readonly TokensValidationIssue[];
  readonly contrastChecks: readonly WcagContrastCheck[];
  readonly tokenCount: number;
}

export interface LintOptions {
  /** Allow violet/indigo hues (235°–310°) when explicitly authorized in DESIGN.md. */
  readonly allowVioletBrand?: boolean;
  /** Allow pure #000000 / #ffffff monochrome palette when explicitly authorized. */
  readonly monoStrict?: boolean;
  /** Optional explicit path to tokens.json to validate alongside UI files. */
  readonly tokensPath?: string;
  /** Optional explicit path to DESIGN.md for exemption flags. */
  readonly designPath?: string;
  /** Disable automatic discovery of tokens.json / DESIGN.md in scanned directories. */
  readonly skipAutoContracts?: boolean;
  /** Restrict enabled rules (defaults to all 20 rules). */
  readonly enabledRules?: readonly SlopRuleId[];
}

export interface FileLintInput {
  readonly filePath: string;
  readonly content: string;
}

export interface LintReport {
  readonly filesScanned: number;
  readonly violations: readonly LintViolation[];
  readonly blockCount: number;
  readonly warnCount: number;
  readonly passed: boolean;
  readonly exitCode: 0 | 1 | 2;
  readonly tokensValidation?: TokensValidationResult;
  readonly designMetadata?: DesignContractMetadata;
}

export interface NestedRadiusCheck {
  readonly outerRadiusPx: number;
  readonly paddingPx: number;
  readonly innerRadiusPx: number;
  readonly maxAllowedInnerPx: number;
  readonly valid: boolean;
}
