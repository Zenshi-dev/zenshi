import type { ModelEndpointConfig } from "../../shared/contracts.js";

/**
 * Resolve an internal model/routing token (e.g. `model/ep-3s021q6`, `ep-3s021q6`,
 * or raw wire model ID) to a concise human-readable display name for Swarm and
 * Subagent cards.
 */
export function formatModelDisplayName(
  rawModel: string | undefined,
  endpoints: readonly ModelEndpointConfig[] = [],
): string {
  const cleaned = rawModel?.trim() ?? "";
  if (!cleaned || cleaned === "default" || cleaned === "inherit") {
    return cleaned || "default";
  }

  const withoutPrefix = cleaned.startsWith("model/")
    ? cleaned.slice("model/".length)
    : cleaned;

  const matched = endpoints.find(
    (ep) =>
      ep.id === cleaned ||
      ep.id === withoutPrefix ||
      ep.model === cleaned ||
      ep.model === withoutPrefix ||
      (ep.wireModel && (ep.wireModel === cleaned || ep.wireModel === withoutPrefix)),
  );

  if (matched) {
    return matched.model || matched.label || withoutPrefix;
  }

  return withoutPrefix;
}
