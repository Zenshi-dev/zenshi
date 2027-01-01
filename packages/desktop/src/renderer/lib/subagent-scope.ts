import type { SubagentItem } from "../../shared/contracts.js";

export function resolveVisibleSubagents(
  subagents: readonly SubagentItem[],
  activeSessionId: string | null,
  shareAgentsAcrossSessions = false,
): readonly SubagentItem[] {
  if (shareAgentsAcrossSessions === true) return subagents;
  if (!activeSessionId) return [];
  return subagents.filter((sub) => sub.parentSessionId === activeSessionId);
}
