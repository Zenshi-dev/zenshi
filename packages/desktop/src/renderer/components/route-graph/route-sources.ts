import type { RoutingGroupConfig, RoutingPoolConfig, SessionSummary } from "../../../shared/contracts.js";
import { routeSourceId, type RouteActivitySnapshot } from "../../../shared/route-activity.js";

/** Direct pins and virtual pools are dispatched under their full model reference. */
export function routeGraphGroup(routing: RoutingPoolConfig, id = routing.activeGroupId): RoutingGroupConfig {
  const configured = routing.groups.find((group) => group.id === id);
  if (configured) return configured;
  if (id.startsWith("model/") || id.startsWith("auto/")) {
    const pinned = id.startsWith("model/");
    const matching = routing.endpoints.filter((ep) => pinned ? `model/${ep.id}` === id : `auto/${ep.model}` === id);
    return { id, label: id, strategy: pinned ? "manual" : "smart", endpointIds: matching.map((ep) => ep.id) };
  }
  if (id !== routing.activeGroupId) return routeGraphGroup(routing);
  return routing.groups[0] ?? {
    id: "group/smart-default", label: "Smart Auto-Router", strategy: "smart",
    endpointIds: routing.endpoints.map((ep) => ep.id),
  };
}

interface SourceNode {
  readonly id: string;
  readonly label: string;
  readonly subtitle: string;
  readonly state: "active" | "queued" | "standby";
}

export function routeSources(
  activity: RouteActivitySnapshot, sessions: readonly SessionSummary[],
  activeSessionId: string | null, groupId: string, zh: boolean,
): readonly SourceNode[] {
  const nodes = new Map<string, SourceNode>();
  const byId = new Map(sessions.map((session) => [session.id, session]));
  for (const request of activity.requests) {
    if (request.groupId !== groupId) continue;
    const id = routeSourceId(request);
    if (nodes.has(id)) continue;
    const owner = byId.get(request.sessionId ?? id);
    const role = request.agentKind === "worker" ? (zh ? "工作智能体" : "Worker")
      : request.agentKind === "subagent" ? (zh ? "子智能体" : "Subagent") : undefined;
    const name = request.agentName || byId.get(id)?.title || (!role && owner?.title) || id;
    nodes.set(id, {
      id, state: "active", label: name,
      subtitle: role ? (owner?.title ? `${role} · ${owner.title}` : role) : (zh ? "请求中" : "Active"),
    });
  }
  for (const id of activity.queuedSessionIds) {
    const session = byId.get(id);
    if (session?.groupId !== groupId || nodes.has(id)) continue;
    nodes.set(id, { id, label: session.title || id, state: "queued", subtitle: zh ? "排队中" : "Queued" });
  }
  const active = activeSessionId && byId.get(activeSessionId);
  if (!nodes.size && active && !active.archived && active.groupId === groupId) {
    nodes.set(active.id, {
      id: active.id, label: active.title || active.id, state: "standby", subtitle: zh ? "待命" : "Standby",
    });
  }
  return [...nodes.values()];
}
