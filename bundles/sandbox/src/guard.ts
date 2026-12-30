import { evaluateShellCommand } from "./command-filter.js";
import { checkPathAllowed } from "./path-guard.js";
import type {
  SandboxAuditEvent,
  SandboxGuardOptions,
  ToolCallHookContext,
  ToolGuard,
  ToolGuardDecision,
  ToolResult,
} from "./types.js";

const DEFAULT_SHELL_TOOLS = ["bash", "shell", "exec"] as const;
const DEFAULT_PATH_KEYS = ["path", "filePath", "targetPath", "dir"] as const;
const DEFAULT_CWD_KEYS = ["cwd", "workingDirectory"] as const;

/**
 * Create a pluggable {@link ToolGuard} enforcing the requested {@link SandboxPolicyMode}:
 *
 * - `always-proceed`: zero-friction allow-all posture (with optional audit hook).
 * - `request-review`: fail-closed async approval gate via `reviewCallback`.
 * - `workspace-restricted`: canonical realpath traversal guard across file tools and shell `cwd`.
 * - `strict`: workspace realpath guard + dangerous command blocker + network filter + allowlist/denylist.
 * - `proceed-in-sandbox`: workspace realpath guard + pluggable `sandboxHook` before/after execution.
 */
export function createSandboxGuard(options: SandboxGuardOptions): ToolGuard {
  const shellTools = new Set(options.shellToolNames ?? DEFAULT_SHELL_TOOLS);
  const pathKeys = options.pathArgKeys ?? DEFAULT_PATH_KEYS;
  const cwdKeys = options.cwdArgKeys ?? DEFAULT_CWD_KEYS;
  const autoApprove = new Set(options.autoApproveTools ?? []);
  const allowedRoots = options.allowedRoots ?? [];

  function emitAudit(ctx: ToolCallHookContext, decision: ToolGuardDecision): void {
    if (!options.onAuditEvent) return;
    const event: SandboxAuditEvent = {
      timestamp: new Date().toISOString(),
      mode: options.mode,
      toolCallId: ctx.toolCallId,
      toolName: ctx.toolName,
      decision: decision.action,
      reason: decision.reason,
    };
    options.onAuditEvent(event);
  }

  function finalize(ctx: ToolCallHookContext, decision: ToolGuardDecision): ToolGuardDecision {
    emitAudit(ctx, decision);
    return decision;
  }

  function enforceWorkspacePaths(ctx: ToolCallHookContext): ToolGuardDecision | null {
    const baseDir = ctx.cwd || options.workspaceRoot;

    // Verify tool's base cwd stays inside allowed workspace roots
    const cwdCheck = checkPathAllowed(baseDir, options.workspaceRoot, options.workspaceRoot, allowedRoots);
    if (!cwdCheck.allowed) {
      return {
        action: "deny",
        reason: cwdCheck.reason,
      };
    }

    // Verify all explicit path arguments
    for (const key of pathKeys) {
      const value = ctx.args[key];
      if (typeof value === "string" && value.trim().length > 0) {
        const res = checkPathAllowed(value, options.workspaceRoot, baseDir, allowedRoots);
        if (!res.allowed) {
          return {
            action: "deny",
            reason: res.reason,
          };
        }
      }
    }

    // Verify explicit working directory override arguments
    for (const key of cwdKeys) {
      const value = ctx.args[key];
      if (typeof value === "string" && value.trim().length > 0) {
        const res = checkPathAllowed(value, options.workspaceRoot, baseDir, allowedRoots);
        if (!res.allowed) {
          return {
            action: "deny",
            reason: res.reason,
          };
        }
      }
    }

    return null;
  }

  async function requestReview(
    ctx: ToolCallHookContext,
    reason: string,
  ): Promise<ToolGuardDecision> {
    if (autoApprove.has(ctx.toolName)) {
      return { action: "allow" };
    }
    if (!options.reviewCallback) {
      return {
        action: "deny",
        reason: `Mode "${options.mode}" requires a reviewCallback (fail-closed).`,
      };
    }

    try {
      const review = await options.reviewCallback({
        toolCallId: ctx.toolCallId,
        toolName: ctx.toolName,
        args: ctx.args,
        cwd: ctx.cwd,
        turnIndex: ctx.turnIndex,
        reason,
      });

      if (!review.approved) {
        return {
          action: "deny",
          reason: review.reason ?? `Tool call "${ctx.toolName}" denied by reviewer.`,
        };
      }
      if (review.modifiedArgs) {
        return {
          action: "modify",
          modifiedArgs: review.modifiedArgs,
          reason: review.reason,
        };
      }
      return { action: "allow", reason: review.reason };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        action: "deny",
        reason: `Review callback threw an error (fail-closed): ${msg}`,
      };
    }
  }

  return {
    name: `sandbox:${options.mode}`,
    async beforeToolCall(ctx): Promise<ToolGuardDecision> {
      // 1. always-proceed
      if (options.mode === "always-proceed") {
        return finalize(ctx, { action: "allow" });
      }

      // 2. request-review
      if (options.mode === "request-review") {
        const decision = await requestReview(ctx, `Approve tool "${ctx.toolName}" execution`);
        return finalize(ctx, decision);
      }

      // 3. workspace-restricted
      if (options.mode === "workspace-restricted") {
        const pathDeny = enforceWorkspacePaths(ctx);
        return finalize(ctx, pathDeny ?? { action: "allow" });
      }

      // 4. strict
      if (options.mode === "strict") {
        const pathDeny = enforceWorkspacePaths(ctx);
        if (pathDeny) {
          return finalize(ctx, pathDeny);
        }

        if (shellTools.has(ctx.toolName)) {
          const cmd = ctx.args["command"];
          if (typeof cmd !== "string" || cmd.trim().length === 0) {
            return finalize(ctx, {
              action: "deny",
              reason: `Strict mode requires a non-empty string command for "${ctx.toolName}".`,
            });
          }
          const cmdEval = evaluateShellCommand(cmd, {
            blockDangerousCommands: options.blockDangerousCommands ?? true,
            blockNetworkCommands: options.blockNetworkCommands ?? true,
            allowlist: options.commandAllowlist,
            denylist: options.commandDenylist,
          });
          if (!cmdEval.allowed) {
            return finalize(ctx, {
              action: "deny",
              reason: cmdEval.reason,
            });
          }
        }

        if (options.reviewCallback) {
          const decision = await requestReview(
            ctx,
            `Strict policy review for "${ctx.toolName}"`,
          );
          return finalize(ctx, decision);
        }

        return finalize(ctx, { action: "allow" });
      }

      // 5. proceed-in-sandbox
      const pathDeny = enforceWorkspacePaths(ctx);
      if (pathDeny) {
        return finalize(ctx, pathDeny);
      }

      if (!options.sandboxHook) {
        return finalize(ctx, {
          action: "deny",
          reason: 'Mode "proceed-in-sandbox" requires a configured sandboxHook (fail-closed).',
        });
      }

      if (options.sandboxHook.beforeExecute) {
        try {
          const hookDecision = await options.sandboxHook.beforeExecute(ctx, options.workspaceRoot);
          if (hookDecision) {
            return finalize(ctx, hookDecision);
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return finalize(ctx, {
            action: "deny",
            reason: `Sandbox hook beforeExecute failed (fail-closed): ${msg}`,
          });
        }
      }

      return finalize(ctx, { action: "allow" });
    },

    async afterToolCall(ctx): Promise<ToolResult | void> {
      if (options.mode === "proceed-in-sandbox" && options.sandboxHook?.afterExecute) {
        return options.sandboxHook.afterExecute(ctx, options.workspaceRoot);
      }
      return undefined;
    },
  };
}

/**
 * Compose multiple {@link ToolGuard} instances sequentially with fail-closed semantics.
 */
export function composeGuards(...guards: readonly (ToolGuard | undefined)[]): ToolGuard {
  const active = guards.filter((g): g is ToolGuard => g !== undefined);
  if (active.length === 0) {
    return { name: "sandbox:noop" };
  }
  if (active.length === 1) {
    return active[0]!;
  }

  return {
    name: active.map((g) => g.name ?? "guard").join("+"),
    async beforeToolCall(ctx): Promise<ToolGuardDecision> {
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
          if (decision.action === "deny") return decision;
          if (decision.action === "modify" && decision.modifiedArgs) {
            currentArgs = { ...decision.modifiedArgs };
            modified = true;
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return {
            action: "deny",
            reason: `Guard "${guard.name ?? "guard"}" failed (fail-closed): ${msg}`,
          };
        }
      }

      return modified ? { action: "modify", modifiedArgs: currentArgs } : { action: "allow" };
    },
    async afterToolCall(ctx): Promise<ToolResult> {
      let current = ctx.result;
      for (const guard of active) {
        if (!guard.afterToolCall) continue;
        const next = await guard.afterToolCall({
          ...ctx,
          result: current,
        });
        if (next) current = next;
      }
      return current;
    },
  };
}
