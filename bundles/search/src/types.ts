/**
 * Structurally compatible tool types aligned with `@zenshi/core` so `@zenshi/bundle-search`
 * remains completely dependency-free while plugging seamlessly into the core tool registry.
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

export interface ToolParameterSchema {
  readonly type: "object";
  readonly properties: Readonly<Record<string, JsonSchemaProperty>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
  readonly [key: string]: unknown;
}

export interface ToolSchema {
  readonly name: string;
  readonly description: string;
  readonly parameters: ToolParameterSchema;
}

export interface ToolExecutionContext {
  readonly cwd: string;
  readonly signal?: AbortSignal;
}

export interface ToolResult {
  readonly content: string;
  readonly isError: boolean;
  readonly truncated?: boolean;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface SearchTool<TArgs extends Record<string, unknown> = Record<string, unknown>> {
  readonly schema: ToolSchema;
  readonly concurrency?: "parallel" | "sequential";
  execute(args: TArgs, ctx: ToolExecutionContext): Promise<ToolResult>;
}

export interface GlobOptions {
  /** Workspace root directory (also anchors root `.gitignore` inheritance). */
  readonly cwd: string;
  /** Glob pattern (e.g. `**\/*.ts`, `src/{a,b}/*.json`). */
  readonly pattern: string;
  /** Optional subdirectory relative to `cwd` to narrow search while inheriting ancestor `.gitignore` rules. */
  readonly path?: string;
  /** Maximum number of matches returned (default: 200). */
  readonly maxResults?: number;
  /** Include files ignored by `.gitignore` (default: false). */
  readonly includeIgnored?: boolean;
  /** Include dot-files/directories other than `.git` (default: false). */
  readonly dot?: boolean;
  /** Additional ignore patterns beyond `.gitignore`, `.git`, and `node_modules`. */
  readonly extraIgnore?: readonly string[];
  /** Optional abort signal. */
  readonly signal?: AbortSignal;
}

export interface GlobMatch {
  /** Forward-slash normalized path relative to `cwd`. */
  readonly relativePath: string;
  /** Absolute filesystem path. */
  readonly absolutePath: string;
  /** Size in bytes. */
  readonly bytes: number;
}

export interface GlobResult {
  readonly matches: readonly GlobMatch[];
  readonly truncated: boolean;
  readonly scannedDirs: number;
}

export interface GrepOptions {
  /** Workspace root directory. */
  readonly cwd: string;
  /** Regular expression or literal search pattern. */
  readonly pattern: string;
  /** Optional relative file or subdirectory to narrow search scope. */
  readonly path?: string;
  /** Optional glob pattern to filter searched file paths (e.g. `*.ts`, `src/**\/*.md`). */
  readonly include?: string;
  /** Treat `pattern` as a literal string rather than regex (default: false). */
  readonly fixedStrings?: boolean;
  /** Case-insensitive search (default: false). */
  readonly caseInsensitive?: boolean;
  /** Number of surrounding context lines to capture (default: 0). */
  readonly contextLines?: number;
  /** Maximum total matches returned (default: 100). */
  readonly maxMatches?: number;
  /** Maximum matches per individual file (default: 50). */
  readonly maxMatchesPerFile?: number;
  /** Skip files larger than this byte threshold (default: 2 MiB). */
  readonly maxFileBytes?: number;
  /** Include `.gitignore`-ignored files (default: false). */
  readonly includeIgnored?: boolean;
  /** Optional abort signal. */
  readonly signal?: AbortSignal;
}

export interface GrepMatch {
  readonly file: string;
  readonly absolutePath: string;
  readonly line: number;
  readonly column: number;
  readonly text: string;
  readonly before?: readonly string[];
  readonly after?: readonly string[];
}

export interface GrepResult {
  readonly matches: readonly GrepMatch[];
  readonly truncated: boolean;
  readonly filesSearched: number;
  readonly filesSkippedBinary: number;
}
