import { defineSeam, PLUGIN_SDK_API_VERSION, type SeamToken } from "@zenshi/plugin-sdk";
import type { HookRunner } from "./hooks.js";
import type { SkillLoader } from "./loader.js";

/**
 * `@zenshi/skills` — Progressive-disclosure skills loader, 5-level priority
 * discovery engine, token & rule budget enforcer, lifecycle hooks runtime,
 * and built-in interactive workflow state machines (`/grill-me`, `/plan`,
 * `/memory` + `/learn`).
 */
export const SKILLS_API_VERSION = PLUGIN_SDK_API_VERSION;

/** Capability seam token for providing/consuming the progressive-disclosure SkillLoader. */
export const SKILLS_LOADER_SEAM: SeamToken<SkillLoader> = defineSeam<SkillLoader>(
  "zenshi.skills.loader",
  "Progressive-disclosure skill and rule loader",
);

/** Capability seam token for providing/consuming the lifecycle HookRunner. */
export const HOOK_RUNNER_SEAM: SeamToken<HookRunner> = defineSeam<HookRunner>(
  "zenshi.skills.hooks",
  "Lifecycle hooks dispatcher (SessionStart, PreToolUse, PostToolUse, Stop)",
);

export type {
  DiscoveredRule,
  DiscoveredSkill,
  DiscoveryDiagnostic,
  DiscoveryOptions,
  DiscoveryResult,
  OverriddenSkillRecord,
  ParsedSkillDocument,
  SkillFrontmatter,
  SkillInvokeMode,
  SkillMetadata,
  SkillSourceLayer,
  SkillSourcePriority,
  SkillsDeclaredConfig,
  SkillsDeclaredEntry,
} from "./types.js";

export {
  FrontmatterParseError,
  parseSkillDocument,
  parseSkillFrontmatter,
  readSkillFrontmatterFromFile,
  type ParseFrontmatterOptions,
} from "./frontmatter.js";

export {
  BUILTIN_SKILL_NAMES,
  discoverSkillsAndRules,
  findGitRoot,
  resolveDefaultBuiltinSkillsDir,
  type BuiltinSkillName,
} from "./discovery.js";

export {
  applyRulesBudget,
  COMBINED_BASE_TOKEN_LIMIT,
  CORE_BASE_PROMPT_TOKENS,
  DEFAULT_GLOBAL_RULES_TOKEN_BUDGET,
  DEFAULT_RULE_FILE_MAX_BYTES,
  DEFAULT_SKILL_BODY_TOKEN_LIMIT,
  estimateTokens,
  measureCombinedPromptBudget,
  truncateRuleToByteLimit,
  type BudgetedRule,
  type BudgetedRulesResult,
  type CombinedBudgetReport,
  type InlineBudgetedRule,
  type PointerBudgetedRule,
  type RuleContentInput,
  type RulesBudgetOptions,
  type RuleTruncationResult,
} from "./budget.js";

export {
  listSlashCommands,
  renderSkillIndex,
  SkillLoader,
  SkillLoaderError,
  type ActivatedSkillPayload,
  type ActivateSkillOptions,
  type ParsedSlashInvocation,
  type ResolvedSkillResource,
  type SkillActivationErrorCode,
  type SkillIndexOptions,
  type SkillIndexResult,
  type SkillResourceInventory,
  type SlashCommandDescriptor,
  type TurnSkillMessage,
} from "./loader.js";

export {
  HOOK_EVENT_NAMES,
  HookRunner,
  HooksConfigError,
  loadHooksConfigFile,
  parseHooksConfig,
  resolveHookFailMode,
  type CommandHookHandler,
  type HookDecision,
  type HookDispatchResult,
  type HookEventName,
  type HookExecutionRecord,
  type HookFailurePolicy,
  type HooksConfigDocument,
  type HookSourceRegistration,
  type HookStdinPayload,
  type HookStdoutResponse,
  type HookTrustLevel,
  type MatchedHookGroup,
} from "./hooks.js";

export {
  DEFAULT_MAX_GRILL_ROUNDS,
  GRILL_DIMENSIONS,
  GrillMeSession,
  GrillWorkflowError,
  MAX_QUESTIONS_PER_ROUND,
  type GrillChecklistEntry,
  type GrillDecisionRecord,
  type GrillDimension,
  type GrillDimensionStatus,
  type GrillNextRoute,
  type GrillPhase,
  type GrillQuestion,
  type GrillQuestionAnswer,
  type GrillQuestionOption,
  type GrillRoundSnapshot,
  type GrillSessionOptions,
  type RepoSeedFact,
} from "./workflows/grill-me.js";

export {
  assertPlanReadOnlyTool,
  PLAN_READ_ONLY_TOOLS,
  PlanSession,
  PlanWorkflowError,
  validatePlanDag,
  type PlanAnalysisFinding,
  type PlanDagValidationResult,
  type PlanPhase,
  type PlanRiskLevel,
  type PlanSessionOptions,
  type PlanTaskNode,
} from "./workflows/plan.js";

export {
  buildUnifiedDiffPreview,
  filterActiveMemories,
  MemoryConfirmationError,
  MemoryCurationGate,
  type MemoryCommitResult,
  type MemoryEntryRecord,
  type MemoryProposal,
  type MemoryProposalAction,
  type MemoryProposalInput,
  type MemoryProposalStatus,
  type MemoryTargetKind,
  type UserConfirmationToken,
} from "./workflows/memory.js";
