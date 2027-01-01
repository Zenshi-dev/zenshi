import path from "node:path";
import type { ToolResult } from "./tools/types.js";

/**
 * Decision returned from {@link ToolGuard.beforeToolCall}.
 */
export interface ToolGuardDecision {
  readonly action: "allow" | "deny" | "modify";
  readonly reason?: string;
  readonly modifiedArgs?: Record<string, unknown>;
}

/**
 * Metadata passed to {@link ToolGuard.beforeToolCall}.
 */
export interface ToolCallHookContext {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly cwd: string;
  readonly turnIndex: number;
  readonly signal?: AbortSignal;
}

/**
 * Metadata passed to {@link ToolGuard.afterToolCall}.
 */
export interface ToolResultHookContext extends ToolCallHookContext {
  readonly result: ToolResult;
  readonly durationMs: number;
}

/**
 * Pluggable policy & lifecycle hook for intercepting tool execution.
 * Default runtime posture is `local-trust`; security/sandbox plugins attach
 * stricter guards without modifying the core agent loop.
 */
export interface ToolGuard {
  readonly name?: string;
  beforeToolCall?(
    ctx: ToolCallHookContext,
  ): Promise<ToolGuardDecision | void> | ToolGuardDecision | void;
  afterToolCall?(
    ctx: ToolResultHookContext,
  ): Promise<ToolResult | void> | ToolResult | void;
}

/**
 * Built-in execution posture names.
 */
export type ExecutionPolicyMode = "local-trust" | "workspace-restricted";

/**
 * Default zero-friction `local-trust` guard allowing all tool calls directly.
 */
export function createLocalTrustGuard(): ToolGuard {
  return {
    name: "local-trust",
  };
}

/**
 * Optional workspace-restricted guard denying `read`/`write`/`edit` paths
 * escaping `rootDir` and `bash` `cwd` overrides outside `rootDir`.
 */
export function createWorkspaceRestrictedGuard(rootDir: string): ToolGuard {
  const resolvedRoot = path.resolve(rootDir);

  function isWithinRoot(candidate: string): boolean {
    const resolved = path.resolve(resolvedRoot, candidate);
    const rel = path.relative(resolvedRoot, resolved);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  }

  return {
    name: "workspace-restricted",
    beforeToolCall(ctx) {
      if (ctx.toolName === "read" || ctx.toolName === "write" || ctx.toolName === "edit") {
        const targetPath = ctx.args["path"];
        if (typeof targetPath === "string" && !isWithinRoot(targetPath)) {
          return {
            action: "deny",
            reason: `Path "${targetPath}" escapes workspace root "${resolvedRoot}".`,
          };
        }
      }
      if (ctx.toolName === "bash") {
        const requestedCwd = ctx.args["cwd"];
        if (typeof requestedCwd === "string" && !isWithinRoot(requestedCwd)) {
          return {
            action: "deny",
            reason: `Working directory "${requestedCwd}" escapes workspace root "${resolvedRoot}".`,
          };
        }
      }
      return { action: "allow" };
    },
  };
}

/**
 * Compose multiple {@link ToolGuard} instances in order.
 * Fail-closed: any `deny` decision or thrown error in `beforeToolCall` immediately blocks execution.
 */
export function composeToolGuards(...guards: readonly (ToolGuard | undefined)[]): ToolGuard {
  const active = guards.filter((g): g is ToolGuard => g !== undefined);
  if (active.length === 0) return createLocalTrustGuard();
  if (active.length === 1) {
    const guard = active[0]!;
    return {
      name: guard.name,
      async beforeToolCall(ctx) {
        try {
          return await guard.beforeToolCall?.(ctx);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return {
            action: "deny",
            reason: `ToolGuard "${guard.name ?? "guard"}" failed (fail-closed): ${msg}`,
          };
        }
      },
      afterToolCall: guard.afterToolCall,
    };
  }

  return {
    name: active.map((g) => g.name ?? "guard").join("+"),
    async beforeToolCall(ctx) {
      let currentArgs: Record<string, unknown> = { ...ctx.args };
      let modified = false;

      for (const guard of active) {
        if (!guard.beforeToolCall) continue;
        try {
          const decision = await guard.beforeToolCall({
            ...ctx,
            args: currentArgs,
          });
          if (!decision || decision.action === "allow") continue;
          if (decision.action === "deny") {
            return decision;
          }
          if (decision.action === "modify" && decision.modifiedArgs) {
            currentArgs = { ...decision.modifiedArgs };
            modified = true;
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return {
            action: "deny",
            reason: `ToolGuard "${guard.name ?? "guard"}" failed (fail-closed): ${msg}`,
          };
        }
      }

      return modified ? { action: "modify", modifiedArgs: currentArgs } : { action: "allow" };
    },
    async afterToolCall(ctx) {
      let currentResult = ctx.result;
      for (const guard of active) {
        if (!guard.afterToolCall) continue;
        const next = await guard.afterToolCall({
          ...ctx,
          result: currentResult,
        });
        if (next) {
          currentResult = next;
        }
      }
      return currentResult;
    },
  };
}
