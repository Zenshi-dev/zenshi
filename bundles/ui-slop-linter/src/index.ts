/**
 * `@zenshi/bundle-ui-slop-linter` — Pure Node 20-rule static anti-slop UI linter
 * (13 BLOCK + 7 WARN), W3C DTCG `tokens.json` validator, Tailwind v4 `@theme` compiler,
 * and WCAG 2.2 sRGB relative luminance & contrast checker.
 */

export type {
  BlacklistCode,
  DesignContractMetadata,
  DtcgTokenLeaf,
  FileLintInput,
  HslColor,
  LintOptions,
  LintReport,
  LintViolation,
  NestedRadiusCheck,
  RgbaColor,
  RuleSeverity,
  SlopRuleDefinition,
  SlopRuleId,
  SupportedFileKind,
  TaxonomyCode,
  TokensValidationIssue,
  TokensValidationResult,
  WcagContrastCheck,
} from "./types.js";

export {
  WCAG_AA_LARGE_OR_UI,
  WCAG_AA_NORMAL_TEXT,
  WCAG_AAA_LARGE_TEXT,
  WCAG_AAA_NORMAL_TEXT,
  compositeOver,
  contrastRatio,
  evaluateWcagPair,
  isUntintedPureNeutral,
  isVioletIndigoClichéColor,
  parseCssColor,
  relativeLuminance,
  rgbToHsl,
} from "./wcag.js";

export {
  compileTokensToThemeCss,
  parseDesignFrontmatter,
  validateDtcgTokens,
  type ValidateTokensOptions,
} from "./tokens-validator.js";

export {
  RULE_MAP,
  SLOP_RULES,
  checkNestedRadiusLaw,
  detectFileKind,
  scanFileContent,
  type SingleFileScanSummary,
} from "./rules.js";

export { lintDirectory, lintFiles, lintSource } from "./linter.js";
export { formatHumanReport, formatJsonReport } from "./formatter.js";
export { runCli, type CliResult } from "./cli.js";
