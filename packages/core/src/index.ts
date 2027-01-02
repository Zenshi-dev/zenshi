/**
 * `@zenshi/core` — Ultra-lean, low-token 4-primitive coding agent kernel with
 * prefix-stable prompt caching, steering/follow-up queues, deterministic tool
 * output budgeting, and pluggable `ToolGuard` hooks.
 */

export {
  DEFAULT_HEAD_RATIO,
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_MAX_OUTPUT_LINES,
  countLines,
  truncateToolOutput,
  type OutputBudgetOptions,
  type TruncatedOutput,
} from "./output-budget.js";

export {
  atomicWriteUtf8,
  BASH_TOOL_SCHEMA,
  bashTool,
  buildCandidatePaths,
  buildCompactUnifiedDiff,
  CORE_TOOL_NAMES,
  CORE_TOOL_SCHEMAS,
  createToolRegistry,
  detectImageMimeType,
  disposeWarmShells,
  EDIT_TOOL_SCHEMA,
  editTool,
  isBinaryBuffer,
  READ_TOOL_SCHEMA,
  readTool,
  resolveExistingPath,
  terminateProcessTree,
  withFileMutationQueue,
  withMultiFileMutationQueue,
  WRITE_TOOL_SCHEMA,
  writeTool,
  type CoreTool,
  type CoreToolName,
  type JsonSchemaProperty,
  type ToolConcurrencyMode,
  type ToolExecutionContext,
  type ToolImageAttachment,
  type ToolParameterSchema,
  type ToolResult,
  type ToolSchema,
} from "./tools/index.js";

export { computeContextBreakdown, contextStatusTool, resolveContextStatusWindow } from "./tools/context-status.js";

export {
  composeToolGuards,
  createLocalTrustGuard,
  createWorkspaceRestrictedGuard,
  type ExecutionPolicyMode,
  type ToolCallHookContext,
  type ToolGuard,
  type ToolGuardDecision,
  type ToolResultHookContext,
} from "./policy.js";

export {
  BASE_PROMPT_TOKEN_LIMIT,
  BASE_SYSTEM_PROMPT,
  buildStablePromptPrefix,
  estimatePromptTokens,
  measureBasePromptBudget,
  type BasePromptBudgetReport,
  type PrefixCacheControl,
  type StablePrefixOptions,
  type StablePromptPrefix,
} from "./prompt.js";

export {
  contextMessageToAiMessage,
  createLlmCompactionSummarizer,
  runAgentLoop,
  STRUCTURED_COMPACTION_SYSTEM_PROMPT,
  type AgentEvent,
  type AgentLoopConfig,
  type AgentRunSummary,
  type PromptImageInput,
  type QueuedTurn,
  type QueuedTurnOptions,
  type StopGateContext,
  type StopGateDecision,
  type StreamGeneratorFn,
} from "./loop.js";

export {
  ZenshiAgent,
  type AgentEventListener,
  type AgentSessionStats,
  type CancelQueuedTurnTarget,
  type QueuedTurnsSnapshot,
  type SteerOptions,
  type ZenshiAgentOptions,
} from "./agent.js";

export {
  disposeNativeEngine,
  getNativeEngineStatus,
  nativeGlob,
  nativeGrep,
  nativeSandboxExec,
  nativeSymbols,
  resolveNativeEngineBinaryPath,
  type NativeEngineHealth,
  type NativeGlobParams,
  type NativeGlobResponse,
  type NativeGrepParams,
  type NativeGrepResponse,
  type NativeSandboxExecParams,
  type NativeSandboxExecResponse,
  type NativeSymbolsParams,
  type NativeSymbolsResponse,
} from "./native-engine.js";
