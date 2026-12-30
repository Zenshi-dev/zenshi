/**
 * `@zenshi/bundle-sandbox` — Optional pluggable `ToolGuard` policy engine
 * supporting `always-proceed`, `request-review`, `workspace-restricted`,
 * `strict`, and `proceed-in-sandbox` modes with zero external dependencies.
 */

export type {
  CommandEvaluation,
  CommandMatcher,
  ReviewCallback,
  ReviewDecision,
  ReviewRequest,
  SandboxAuditEvent,
  SandboxGuardOptions,
  SandboxHook,
  SandboxPolicyMode,
  ToolCallHookContext,
  ToolGuard,
  ToolGuardDecision,
  ToolImageAttachment,
  ToolResult,
  ToolResultHookContext,
} from "./types.js";

export {
  checkPathAllowed,
  isPathWithinRoot,
  resolveCanonicalPath,
  type PathCheckResult,
} from "./path-guard.js";

export {
  evaluateShellCommand,
  extractExecutable,
  splitShellSegments,
  type CommandFilterOptions,
} from "./command-filter.js";

export { composeGuards, createSandboxGuard } from "./guard.js";
