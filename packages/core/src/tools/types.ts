import type { OutputBudgetOptions } from "../output-budget.js";

/**
 * Subset of JSON Schema used for compact, deterministic tool parameter definitions.
 */
export interface JsonSchemaProperty {
  readonly type: "string" | "number" | "integer" | "boolean" | "array" | "object";
  readonly description?: string;
  readonly enum?: readonly (string | number | boolean)[];
  readonly items?: JsonSchemaProperty;
  readonly properties?: Readonly<Record<string, JsonSchemaProperty>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
  readonly default?: string | number | boolean | null;
  readonly [key: string]: unknown;
}

/**
 * Top-level object JSON Schema for a tool's input parameters.
 */
export interface ToolParameterSchema {
  readonly type: "object";
  readonly properties: Readonly<Record<string, JsonSchemaProperty>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
  readonly [key: string]: unknown;
}

/**
 * Declarative tool descriptor sent to LLM providers.
 */
export interface ToolSchema {
  readonly name: string;
  readonly description: string;
  readonly parameters: ToolParameterSchema;
}

/**
 * Runtime execution context passed to every tool invocation.
 */
export interface ToolExecutionContext {
  /** Read-only occupancy supplied on demand to the calling agent's context_status tool. */
  readonly contextStatus?: { readonly totalTokens: number; readonly windowTokens: number | undefined };
  /** Workspace working directory for resolving relative paths and shell cwd. */
  readonly cwd: string;
  /** Optional abort signal triggered on user cancellation or steering interruption. */
  readonly signal?: AbortSignal;
  /** Output truncation budget overrides. */
  readonly outputBudget?: OutputBudgetOptions;
  /** Optional incremental streaming callback for shell output. */
  readonly onOutputDelta?: (chunk: string, stream: "stdout" | "stderr") => void;
  /** Optional environment variable overrides/removals (`undefined` scrubs a key) for sandboxed execution. */
  readonly envOverrides?: Readonly<Record<string, string | undefined>>;
  /** When `true`, forces an isolated child process rather than a shared warm shell worker. */
  readonly isolateProcess?: boolean;
  /** Optional OS kernel-level write-confinement sandbox directive enforced by `zenshi-native`. */
  readonly kernelSandbox?: {
    readonly mode: "read-only" | "workspace-write";
    readonly workspaceDir: string;
  };
  /** Optional bridge allowing `bash({ run_in_background: true })` to register a managed background task. */
  readonly spawnBackgroundTask?: (opts: {
    readonly command: string;
    readonly cwd: string;
    readonly title?: string;
    readonly env?: NodeJS.ProcessEnv;
  }) => Promise<string | { readonly taskId: string; readonly status?: string }>;
}

/**
 * Encoded image attachment returned by tools such as `read` when inspecting images.
 */
export interface ToolImageAttachment {
  readonly mimeType: string;
  readonly base64: string;
  readonly bytes: number;
}

/**
 * Structured output returned by a tool execution.
 */
export interface ToolResult {
  readonly content: string;
  readonly isError: boolean;
  readonly truncated?: boolean;
  readonly spillPath?: string;
  readonly images?: readonly ToolImageAttachment[];
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export type ToolConcurrencyMode = "parallel" | "sequential";

/**
 * Executable tool contract implemented by core primitives and extension tools.
 */
export interface CoreTool<TArgs extends Record<string, unknown> = Record<string, unknown>> {
  readonly schema: ToolSchema;
  /**
   * Scheduling hint for multi-tool assistant turns.
   * `"parallel"` tools run concurrently via `Promise.all` after sequential guard checks,
   * while `"sequential"` (default when omitted) runs one-by-one.
   */
  readonly concurrency?: ToolConcurrencyMode;
  /** True when the tool strictly observes state without mutating disk or processes. */
  readonly isReadOnly?: boolean;
  /** Optional per-invocation concurrency predicate (e.g. read-only sub-actions parallel, mutating actions serial). */
  readonly isConcurrencySafe?: (args: TArgs) => boolean;
  execute(args: TArgs, ctx: ToolExecutionContext): Promise<ToolResult>;
}
