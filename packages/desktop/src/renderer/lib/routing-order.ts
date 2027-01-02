import type { ModelEndpointConfig, RoutingPoolConfig } from "../../shared/contracts.js";
import { buildOrderedProviderGroups, reorderIds, resolveProviderKey } from "./model-grouping.js";

// Each visible model row represents all endpoints with the same model name.
export function providerModelRows(endpoints: readonly ModelEndpointConfig[]) {
  const rows = new Map<string, ModelEndpointConfig[]>();
  for (const ep of endpoints) {
    const name = ep.model.trim().toLowerCase();
    const row = rows.get(name);
    if (row) row.push(ep);
    else rows.set(name, [ep]);
  }
  return Array.from(rows.values());
}

export function reorderRoutingRows(
  routing: RoutingPoolConfig,
  providerKey: string | null,
  displayedIds: readonly string[],
  from: number,
  to: number,
): RoutingPoolConfig | undefined {
  if (from === to || !displayedIds[from] || !displayedIds[to]) return;

  // Keep concurrent edits, but discard a drop if its row positions have changed.
  const rows = providerKey === null
    ? null
    : providerModelRows(routing.endpoints.filter((ep) => resolveProviderKey(ep) === providerKey));
  const ids = rows
    ? rows.map((row) => row[0]!.id)
    : buildOrderedProviderGroups(routing.endpoints, routing.providerOrder).map((group) => group.key);
  if (ids.length !== displayedIds.length || ids.some((id, i) => id !== displayedIds[i])) return;
  const order = reorderIds(ids, from, to);
  if (!rows) return { ...routing, providerOrder: order };

  const byId = new Map(rows.map((row) => [row[0]!.id, row]));
  const ordered = order.flatMap((id) => byId.get(id)!);
  let slot = 0;
  const endpoints = routing.endpoints.map((ep, i) => {
    const next = resolveProviderKey(ep) === providerKey ? ordered[slot++]! : ep;
    return next.priority === i + 1 ? next : { ...next, priority: i + 1 };
  });
  return { ...routing, endpoints };
}
