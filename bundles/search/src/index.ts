/**
 * `@zenshi/bundle-search` — Optional pluggable `glob` and `grep` workspace search
 * tools with `.gitignore` inheritance and binary file skipping, zero external deps.
 */

import { globTool } from "./glob.js";
import { grepTool } from "./grep.js";
import type { SearchTool } from "./types.js";

export type {
  GlobMatch,
  GlobOptions,
  GlobResult,
  GrepMatch,
  GrepOptions,
  GrepResult,
  JsonSchemaProperty,
  SearchTool,
  ToolExecutionContext,
  ToolParameterSchema,
  ToolResult,
  ToolSchema,
} from "./types.js";

export {
  GitignoreMatcher,
  isBinaryBuffer,
  isBinaryFile,
  loadGitignoreMatcher,
  loadGitignoreMatcherForScope,
  parseGitignoreRules,
  type ScopedIgnoreContext,
} from "./ignore.js";

export {
  GLOB_TOOL_SCHEMA,
  globFiles,
  globToRegExp,
  globTool,
  matchesGlobPattern,
  type GlobToolArgs,
} from "./glob.js";

export {
  GREP_TOOL_SCHEMA,
  grepFiles,
  grepTool,
  type GrepToolArgs,
} from "./grep.js";

/**
 * Ordered list of opt-in search tools ready to register with `@zenshi/core`.
 */
export const SEARCH_TOOLS: readonly SearchTool<Record<string, unknown>>[] = [
  globTool as SearchTool<Record<string, unknown>>,
  grepTool as SearchTool<Record<string, unknown>>,
];

/**
 * Create a fresh copy of the opt-in search tool suite (`glob` + `grep`).
 */
export function createSearchTools(): readonly SearchTool<Record<string, unknown>>[] {
  return [...SEARCH_TOOLS];
}
