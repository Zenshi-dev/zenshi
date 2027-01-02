import { lookupCatalogContextWindow, type ModelEndpoint, type SmartRouter, type ToolDefinition } from "@zenshi/ai";
import { buildSessionContext, estimateTextTokens, type SessionStore } from "@zenshi/session";
import type { StablePromptPrefix } from "../prompt.js";
import type { CoreTool } from "./types.js";

/** Shared by /context and the live tool. The frozen prefix already counts its own schemas. */
export function computeContextBreakdown(
  session: SessionStore,
  prefix: StablePromptPrefix,
  activatedSchemas: readonly ToolDefinition[],
) {
  const branch = buildSessionContext(session);
  const extraTokens = activatedSchemas.length ? estimateTextTokens(JSON.stringify(activatedSchemas)) : 0;
  return {
    messageCount: branch.messages.length,
    messageTokens: branch.estimatedTokens,
    totalTokens: prefix.estimatedTokens + branch.estimatedTokens + extraTokens,
  };
}

/** Never run a new routing decision to guess which endpoint handled a tool call. */
export function resolveContextStatusWindow(
  router: SmartRouter | undefined,
  model: string,
  endpointId?: string,
): number | undefined {
  const pool = router?.pool;
  const endpointLimit = (ep: ModelEndpoint) => ep.contextWindow ?? lookupCatalogContextWindow(ep.model, ep.baseUrl);
  const selected = pool?.getEndpoint(endpointId ?? model.replace(/^model\//, ""));
  if (selected) return endpointLimit(selected);
  if (pool && !endpointId) {
    // A custom stream may omit route events. Report only unambiguous limits in that case.
    const group = pool.hasGroupReference(model);
    const candidates = group
      ? pool.resolveGroupEndpoints(model, new Set(), { unranked: true }).filter((ep) => ep.enabled !== false)
      : pool.resolveAutoModelEndpoints(model);
    if (group || candidates.length) {
      const limits = new Set(candidates.map(endpointLimit));
      return limits.size === 1 ? limits.values().next().value : undefined;
    }
  }
  return lookupCatalogContextWindow(model);
}

/** The executing loop supplies a fresh snapshot. No session or branch is selectable by the caller. */
export const contextStatusTool: CoreTool = {
  schema: {
    name: "context_status",
    description: "Check estimated context tokens, window, remaining tokens before output reserve and percent used. Unknown limits are null.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  concurrency: "parallel",
  isReadOnly: true,
  async execute(_args, { contextStatus }) {
    if (!contextStatus) return { content: "Context snapshot unavailable.", isError: true };
    const { totalTokens, windowTokens: limit } = contextStatus;
    const windowTokens = limit !== undefined && Number.isSafeInteger(limit) && limit > 0 ? limit : null;
    return {
      content: JSON.stringify({
        estimated: true,
        totalTokens,
        windowTokens,
        remainingTokens: windowTokens === null ? null : Math.max(0, windowTokens - totalTokens),
        percentUsed: windowTokens === null ? null : Number(((totalTokens / windowTokens) * 100).toFixed(2)),
      }),
      isError: false,
    };
  },
};
