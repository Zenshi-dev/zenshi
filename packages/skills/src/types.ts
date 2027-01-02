/**
 * Core types for `@zenshi/skills` progressive-disclosure skill discovery,
 * token budgeting, lifecycle hooks, and built-in interactive workflows.
 */

export type SkillInvokeMode = "auto" | "user-only" | "internal";

export interface SkillMetadata {
  readonly icon?: string;
  readonly category?: string;
  readonly logo?: string;
  readonly command?: string;
  readonly aliases?: string;
  readonly [key: string]: string | undefined;
}

export interface SkillFrontmatter {
  readonly name: string;
  readonly description: string;
  readonly invoke: SkillInvokeMode;
  readonly slash: boolean;
  readonly command?: string;
  readonly version?: string;
  readonly license?: string;
  readonly allowedTools?: readonly string[];
  readonly context?: string;
  readonly agent?: string;
  readonly argumentHint?: string;
  readonly model?: string;
  readonly effort?: string;
  readonly metadata?: SkillMetadata;
  readonly maxContextTokens?: number;
}

export interface ParsedSkillDocument {
  readonly frontmatter: SkillFrontmatter;
  readonly body: string;
  readonly rawFrontmatter: string;
  readonly bodyStartLine: number;
}

export type SkillSourceLayer =
  | "workspace-hierarchical"
  | "workspace-agents"
  | "global-agents"
  | "workspace-declared"
  | "global-discovery"
  | "builtin"
  | "global-declared";

export type SkillSourcePriority = 1 | 2 | 3 | 4 | 5;

export interface DiscoveredSkill {
  readonly name: string;
  readonly description: string;
  readonly invoke: SkillInvokeMode;
  readonly slash: boolean;
  readonly allowedTools?: readonly string[];
  readonly metadata?: SkillMetadata;
  readonly maxContextTokens?: number;
  /** Directory containing `SKILL.md`. */
  readonly dirPath: string;
  /** Resolved canonical realpath of `SKILL.md`. */
  readonly filePath: string;
  readonly sourceLayer: SkillSourceLayer;
  readonly priority: SkillSourcePriority;
  /** Primary slash trigger when `slash` is true (e.g. `/grill-me`). */
  readonly slashCommand?: string;
  /** All valid slash triggers (primary command + aliases). */
  readonly slashTriggers: readonly string[];
}

export interface OverriddenSkillRecord {
  readonly name: string;
  readonly shadowedFilePath: string;
  readonly shadowedLayer: SkillSourceLayer;
  readonly shadowedPriority: SkillSourcePriority;
  readonly winnerFilePath: string;
  readonly winnerLayer: SkillSourceLayer;
  readonly winnerPriority: SkillSourcePriority;
}

export interface DiscoveredRule {
  readonly id: string;
  readonly filePath: string;
  readonly realPath: string;
  readonly sourceLayer: SkillSourceLayer;
  readonly priority: SkillSourcePriority;
  readonly byteSize: number;
}

export interface SkillsDeclaredEntry {
  readonly path: string;
  readonly include_only?: readonly string[];
  readonly exclude?: readonly string[];
}

export interface SkillsDeclaredConfig {
  readonly inherits?: readonly string[];
  readonly entries?: readonly (string | SkillsDeclaredEntry)[];
}

export interface DiscoveryDiagnostic {
  readonly level: "info" | "warn" | "error";
  readonly code: string;
  readonly message: string;
  readonly path?: string;
}

export interface DiscoveryOptions {
  /** Working directory for workspace hierarchical discovery. Defaults to `process.cwd()`. */
  readonly cwd?: string;
  /** Optional explicit repository root boundary (overrides `.git` auto-detection). */
  readonly repoRoot?: string;
  /** Home for `~` and shared skills. Defaults to the parent of globalDir, or the OS home. */
  readonly homeDir?: string;
  /** Filter canonical files before resolving same-name conflicts. */
  readonly disabledSkillIds?: ReadonlySet<string>;
  /** Collect all unique candidates, including disabled and shadowed entries, for management. */
  readonly onSkillCandidate?: (skill: DiscoveredSkill, id: string, sourcePath: string) => void;
  /** Global `.zenshi` directory (defaults to `~/.zenshi`). */
  readonly globalDir?: string;
  /** Directory containing built-in skills (defaults to repository `skills/`). */
  readonly builtinSkillsDir?: string;
  /** Explicit allowlist of built-in skill names to mount (never blind-scanned). */
  readonly builtinSkillNames?: readonly string[];
  /** Optional extra global declared config paths (defaults to `<globalDir>/skills.json`). */
  readonly globalConfigPaths?: readonly string[];
  /** Disable mounting built-in skills (useful in isolated tests). */
  readonly includeBuiltins?: boolean;
}

export interface DiscoveryResult {
  readonly skills: readonly DiscoveredSkill[];
  readonly overriddenSkills: readonly OverriddenSkillRecord[];
  readonly rules: readonly DiscoveredRule[];
  readonly diagnostics: readonly DiscoveryDiagnostic[];
  readonly repoRoot?: string;
}
