import type { ModelEndpointConfig, RoutingGroupConfig, RoutingPoolConfig } from "./contracts.js";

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
  if (!added.length && !removed.size) return { ...routing, endpoints };
  const groups = routing.groups.map((group) => {
    const cleaned = withoutRoutingMembers(group, removed);
    if (!added.length || !builtInPools.has(group.id) || group.strategy === "manual" ||
        group.pinnedEndpointId || group.memberRoles || group.endpointIds.length !== before.size ||
        !group.endpointIds.every((id) => before.has(id))) return cleaned;
    return { ...cleaned, endpointIds: [...cleaned.endpointIds, ...added] };
  });
  return { ...routing, endpoints, groups };
}
