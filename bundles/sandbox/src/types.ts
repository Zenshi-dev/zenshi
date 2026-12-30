/**
 * Structurally compatible `ToolGuard` interfaces aligned with `@zenshi/core`
 * plus sandbox policy configuration types.
 */

export interface ToolImageAttachment {
  readonly mimeType: string;
  readonly base64: string;
  readonly bytes: number;
}

export interface ToolResult {
  readonly content: string;
  readonly isError: boolean;
  readonly truncated?: boolean;
  readonly spillPath?: string;
  readonly images?: readonly ToolImageAttachment[];
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface ToolGuardDecision {
  readonly action: "allow" | "deny" | "modify";
  readonly reason?: string;
  readonly modifiedArgs?: Record<string, unknown>;
}

export interface ToolCallHookContext {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly cwd: string;
  readonly turnIndex: number;
  readonly signal?: AbortSignal;
}

export interface ToolResultHookContext extends ToolCallHookContext {
  readonly result: ToolResult;
  readonly durationMs: number;
}

export interface ToolGuard {
  readonly name?: string;
  beforeToolCall?(
    ctx: ToolCallHookContext,
  ): Promise<ToolGuardDecision | void> | ToolGuardDecision | void;
  afterToolCall?(
    ctx: ToolResultHookContext,
  ): Promise<ToolResult | void> | ToolResult | void;
}

export type SandboxPolicyMode =
  | "always-proceed"
  | "request-review"
  | "workspace-restricted"
  | "strict"
  | "proceed-in-sandbox";

export interface ReviewRequest {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly cwd: string;
  readonly turnIndex: number;
  readonly reason: string;
}

export interface ReviewDecision {
  readonly approved: boolean;
  readonly reason?: string;
  readonly modifiedArgs?: Record<string, unknown>;
}

export type ReviewCallback = (
  request: ReviewRequest,
) => Promise<ReviewDecision> | ReviewDecision;

export interface SandboxHook {
  readonly name?: string;
  /**
   * Transform or reject a tool call before execution inside a sandboxed environment
   * (e.g., wrapping `bash` commands in a container, restricted shell, or isolated cwd).
   */
  beforeExecute?(
    ctx: ToolCallHookContext,
    workspaceRoot: string,
  ): Promise<ToolGuardDecision | void> | ToolGuardDecision | void;
  /**
   * Inspect or redact tool output after sandboxed execution completes.
   */
  afterExecute?(
    ctx: ToolResultHookContext,
    workspaceRoot: string,
  ): Promise<ToolResult | void> | ToolResult | void;
}

export type CommandMatcher = string | RegExp;

export interface CommandEvaluation {
  readonly allowed: boolean;
  readonly reason?: string;
  readonly matchedRule?: "dangerous" | "network" | "denylist" | "allowlist";
  readonly segments: readonly string[];
}

export interface SandboxAuditEvent {
  readonly timestamp: string;
  readonly mode: SandboxPolicyMode;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly decision: "allow" | "deny" | "modify";
  readonly reason?: string;
}

export interface SandboxGuardOptions {
  /** Active enforcement policy mode. */
  readonly mode: SandboxPolicyMode;
  /** Canonical workspace root directory enforced by path traversal checks. */
  readonly workspaceRoot: string;
  /** Optional additional read/write roots permitted alongside `workspaceRoot`. */
  readonly allowedRoots?: readonly string[];
  /** Async or sync approval callback used in `request-review` (and optionally `strict`). */
  readonly reviewCallback?: ReviewCallback;
  /** Tools that skip interactive review in `request-review` mode (default: none — fail-closed). */
  readonly autoApproveTools?: readonly string[];
  /** Command allowlist enforced in `strict` mode (executable names, prefixes, or RegExp). */
  readonly commandAllowlist?: readonly CommandMatcher[];
  /** Command denylist enforced in `strict` mode (executable names, prefixes, or RegExp). */
  readonly commandDenylist?: readonly CommandMatcher[];
  /** Block outbound network commands in `strict` mode (default: true). */
  readonly blockNetworkCommands?: boolean;
  /** Block destructive/dangerous shell commands in `strict` mode (default: true). */
  readonly blockDangerousCommands?: boolean;
  /** Sandbox lifecycle hook used by `proceed-in-sandbox` mode. */
  readonly sandboxHook?: SandboxHook;
  /** Optional shell tool names subject to command filtering (default: `["bash", "shell", "exec"]`). */
  readonly shellToolNames?: readonly string[];
  /** Optional argument keys treated as file/directory paths (default: `["path", "filePath", "targetPath", "dir"]`). */
  readonly pathArgKeys?: readonly string[];
  /** Optional argument keys treated as working directories (default: `["cwd", "workingDirectory"]`). */
  readonly cwdArgKeys?: readonly string[];
  /** Optional observer invoked for every policy evaluation. */
  readonly onAuditEvent?: (event: SandboxAuditEvent) => void;
}
