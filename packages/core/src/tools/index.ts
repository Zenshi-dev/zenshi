import { BASH_TOOL_SCHEMA, bashTool, disposeWarmShells, terminateProcessTree } from "./bash.js";
import { buildCompactUnifiedDiff, EDIT_TOOL_SCHEMA, editTool } from "./edit.js";
import { withFileMutationQueue, withMultiFileMutationQueue } from "./file-lock.js";
import { buildCandidatePaths, resolveExistingPath } from "./path-resolve.js";
import { detectImageMimeType, isBinaryBuffer, READ_TOOL_SCHEMA, readTool } from "./read.js";
import type {
  CoreTool,
  JsonSchemaProperty,
  ToolConcurrencyMode,
  ToolExecutionContext,
  ToolImageAttachment,
  ToolParameterSchema,
  ToolResult,
  ToolSchema,
} from "./types.js";
import { atomicWriteUtf8, WRITE_TOOL_SCHEMA, writeTool } from "./write.js";

/**
 * The strictly locked 4 core primitive tool names.
 */
export const CORE_TOOL_NAMES = ["read", "write", "edit", "bash"] as const;

export type CoreToolName = (typeof CORE_TOOL_NAMES)[number];

/**
 * Strictly locked 4 core tool schemas sent by default in every Zenshi session.
 */
export const CORE_TOOL_SCHEMAS: readonly ToolSchema[] = Object.freeze([
  READ_TOOL_SCHEMA,
  WRITE_TOOL_SCHEMA,
  EDIT_TOOL_SCHEMA,
  BASH_TOOL_SCHEMA,
]);

/**
 * Create the default map of the 4 core primitives (`read`, `write`, `edit`, `bash`),
 * optionally extending with pluggable `extraTools` supplied by extensions/skills.
 */
export function createToolRegistry(
  extraTools?: readonly CoreTool[],
): ReadonlyMap<string, CoreTool> {
  const map = new Map<string, CoreTool>([
    [readTool.schema.name, readTool as CoreTool],
    [writeTool.schema.name, writeTool as CoreTool],
    [editTool.schema.name, editTool as CoreTool],
    [bashTool.schema.name, bashTool as CoreTool],
  ]);

  if (extraTools) {
    for (const tool of extraTools) {
      map.set(tool.schema.name, tool);
    }
  }
  return map;
}

export {
  atomicWriteUtf8,
  BASH_TOOL_SCHEMA,
  bashTool,
  buildCandidatePaths,
  buildCompactUnifiedDiff,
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
};

export type {
  CoreTool,
  JsonSchemaProperty,
  ToolConcurrencyMode,
  ToolExecutionContext,
  ToolImageAttachment,
  ToolParameterSchema,
  ToolResult,
  ToolSchema,
};
