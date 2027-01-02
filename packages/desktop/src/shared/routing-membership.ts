import type { ModelEndpointConfig, RoutingGroupConfig, RoutingPoolConfig } from "./contracts.js";

export function providerGroupKey(dialect: string, baseUrl: string): string {
  return `${dialect}::${baseUrl.trim().replace(/\/+$/, "").toLowerCase()}`;
}

/** Connection edits change the grouping key, but keep the IDs of the underlying models. */
function preserveProviderOrder(routing: RoutingPoolConfig, endpoints: readonly ModelEndpointConfig[]): RoutingPoolConfig {
  if (!routing.providerOrder?.length) return routing;
  const keyOf = (ep: ModelEndpointConfig) => providerGroupKey(ep.dialect, ep.baseUrl);
  const current = new Map(endpoints.map((ep) => [ep.id, keyOf(ep)]));
  const live = new Set(current.values());
  const replacements = new Map<string, Set<string>>();
  for (const previous of routing.endpoints) {
    const before = keyOf(previous);
    if (live.has(before)) continue; // Moving a single model must not move its former provider.
    const next = current.get(previous.id);
    const candidates = replacements.get(before) ?? new Set<string>();
    if (next) candidates.add(next);
    replacements.set(before, candidates);
  }
  if (!replacements.size) return routing;
  const order = new Set<string>();
  for (const token of routing.providerOrder) {
    const candidates = replacements.get(token.trim());
    if (!candidates) order.add(token);
    else if (candidates.size === 1) order.add([...candidates][0]!);
    // A deleted or split provider no longer has a unique successor.
  }
  return { ...routing, providerOrder: [...order] };
}

// Only the original all-provider pools follow additions. A custom group may
// happen to contain every model (especially the first one) without opting in.
const builtInPools = new Set([
  "group/orchestrator", "group/smart-default", "group/free-first", "group/high-throughput", "group/weighted-swarm",
]);

export function withoutRoutingMembers(
  group: RoutingGroupConfig,
  removed: ReadonlySet<string>,
): RoutingGroupConfig {
  if (!removed.size) return group;
  const { pinnedEndpointId, orchestratorEndpointId, executorEndpointId, memberRoles, endpointIds, ...rest } = group;
  const members = endpointIds.filter((id) => !removed.has(id));
  const roles = Object.entries(memberRoles ?? {}).filter(([id]) => !removed.has(id));
  if (members.length === endpointIds.length && roles.length === Object.keys(memberRoles ?? {}).length &&
      ![pinnedEndpointId, orchestratorEndpointId, executorEndpointId].some((id) => id && removed.has(id))) {
    return group;
  }
  return {
    ...rest,
    endpointIds: members,
    ...(memberRoles ? { memberRoles: Object.fromEntries(roles) } : {}),
    ...(pinnedEndpointId && !removed.has(pinnedEndpointId) ? { pinnedEndpointId } : {}),
    ...(orchestratorEndpointId && !removed.has(orchestratorEndpointId) ? { orchestratorEndpointId } : {}),
    ...(executorEndpointId && !removed.has(executorEndpointId) ? { executorEndpointId } : {}),
  };
}

/** Diff concrete IDs only. Group, model and virtual pool references share the same member list. */
export function withRoutingEndpoints(
  routing: RoutingPoolConfig,
  endpoints: readonly ModelEndpointConfig[],
): RoutingPoolConfig {
  const ordered = preserveProviderOrder(routing, endpoints);
  const before = new Set(routing.endpoints.map((ep) => ep.id));
  const after = new Set(endpoints.map((ep) => ep.id));
  const removed = new Set<string>();
  for (const id of before) {
    if (!after.has(id)) {
      removed.add(id);
      removed.add(`model/${id}`);
    }
  }
  const added = [...after].filter((id) => !before.has(id));
  if (!added.length && !removed.size) return { ...ordered, endpoints };
  const groups = routing.groups.map((group) => {
    const cleaned = withoutRoutingMembers(group, removed);
    if (!added.length || !builtInPools.has(group.id) || group.strategy === "manual" ||
        group.pinnedEndpointId || group.memberRoles || group.endpointIds.length !== before.size ||
        !group.endpointIds.every((id) => before.has(id))) return cleaned;
    return { ...cleaned, endpointIds: [...cleaned.endpointIds, ...added] };
  });
  return { ...ordered, endpoints, groups };
}
