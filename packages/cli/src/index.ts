/**
 * `@zenshi/cli` — 6-mode Zenshi CLI (Interactive TUI, Headless Print, NDJSON
 * Stream, Bidirectional JSON-RPC 2.0, Standard ACP stdio adapter) and Embedded SDK.
 */

export {
  CLI_HELP_TEXT,
  parseCliArgs,
  type CliMode,
  type ParsedCliArgs,
} from "./args.js";

export {
  ZENSHI_PALETTE,
  ZENSHI_PIXEL_GRID,
  renderZenshiBanner,
  renderZenshiSprite,
  type BannerOptions,
} from "./banner.js";

export {
  CLI_VERSION,
  createAgentSession,
  createKnowledgeToolset,
  createWebTools,
  createWorkflowExecutionTool,
  detectWorkspaceVerificationCommands,
  FileCheckpointManager,
  htmlToCleanMarkdown,
  loadPersistentMemoryInstructions,
  normalizeTodoItemStatus,
  redactAdvisoryText,
  scanSkillSecurity,
  SessionGoalManager,
  SessionTodoStore,
  type AgentSessionHandle,
  type ApprovalDecision,
  type BackgroundTaskSnapshot,
  type BrowserInteractionCallback,
  type BrowserToolActionRequest,
  type BrowserToolActionResponse,
  type ComputerInteractionCallback,
  type ComputerToolActionName,
  type ComputerToolActionRequest,
  type ComputerToolActionResponse,
  type CancelQueuedTurnTarget,
  type CheckpointSummary,
  type CreateAgentSessionOptions,
  type CreateWebToolsOptions,
  type CronjobBridgeItem,
  type CronjobManagementBridge,
  type ExecutionPolicyChangedContext,
  type ExecutionSandboxPolicy,
  type GoalCompletionContract,
  type GoalJudgeVerdict,
  type LoopStatusSnapshot,
  type MoaAdvisorResult,
  type PromptImageInput,
  type QuestionInteractionCallback,
  type QuestionInteractionRequest,
  type QueuedTurnOptions,
  type QueuedTurnsSnapshot,
  type RollbackResult,
  type SessionMcpResourceContent,
  type SessionMcpResourceItem,
  type SessionMcpStatus,
  type SkillSummaryInfo,
  type StandingGoalSnapshot,
  type StandingGoalStatus,
  type StepItemInput,
  type StepItemStatus,
  type StructuredQuestionSpec,
  type SubagentTelemetrySnapshot,
  type SubagentTranscriptItem,
  type SubagentUsageSnapshot,
  type TodoItem,
  type TodoItemStatus,
  type TodoSnapshot,
  type ToolApprovalCallback,
  type ToolApprovalRequest,
  type WebBackendId,
} from "./sdk.js";

export { runPrintMode, type PrintModeOptions } from "./print.js";
export { runJsonStreamMode, type JsonStreamModeOptions } from "./json-stream.js";
export {
  startRpcServer,
  type JsonRpcNotification,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type RpcServerHandle,
  type RpcServerOptions,
} from "./rpc-server.js";
export {
  ACP_PROTOCOL_VERSION,
  startAcpServer,
  type AcpServerHandle,
  type AcpServerOptions,
} from "./acp-server.js";
export { runTuiMode, type TuiModeOptions } from "./tui.js";
export {
  repairSandboxWorkspace,
  runSandboxCliCommand,
  type SandboxRepairReport,
} from "./sandbox-cmd.js";
