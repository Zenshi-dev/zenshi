import type { DesktopBootstrapPayload, DesktopEvent, RouteDispatchPayload } from "./contracts.js";

export type RouteActivitySnapshot = NonNullable<DesktopBootstrapPayload["routeActivity"]>;
type Request = RouteActivitySnapshot["requests"][number];

/** The RPC session owns the request. A distinct source (e.g. a delegated agent) keeps its identity. */
export function localRouteDispatch(
  payload: RouteDispatchPayload, localId?: string, agentName?: string,
): RouteDispatchPayload {
  const sourceId = payload.sessionId && payload.sourceId && payload.sourceId !== payload.sessionId
    ? payload.sourceId : localId ?? payload.sessionId ?? payload.sourceId;
  return {
    ...payload,
    ...(localId ? { sessionId: localId } : {}),
    ...(sourceId ? { sourceId } : {}),
    ...(agentName ? { agentName } : {}),
  };
}

export function routeSourceId(request: RouteDispatchPayload): string {
  return request.agentId || request.sourceId || request.sessionId || request.reqId;
}

/** Process-lifetime activity, independent of bounded and persisted diagnostic history. */
export class RouteActivity {
  private readonly requests = new Map<string, Request>();
  private readonly queued = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private snapshot?: RouteActivitySnapshot;

  readonly getSnapshot = (): RouteActivitySnapshot => this.snapshot ??= {
    requests: [...this.requests.values()], queuedSessionIds: [...this.queued],
  };

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  restore(snapshot: RouteActivitySnapshot): void {
    this.requests.clear();
    this.queued.clear();
    for (const request of snapshot.requests) this.requests.set(request.reqId, request);
    for (const id of snapshot.queuedSessionIds) this.queued.add(id);
    this.changed();
  }

  private changed(): void {
    this.snapshot = undefined;
    for (const listener of this.listeners) listener();
  }

  accept(event: DesktopEvent): void {
    switch (event.type) {
      case "route:dispatch": {
        const request = event.payload;
        if (request.reqId.startsWith("sim-") || request.sourceId === "route-simulator") return;
        this.requests.set(request.reqId, request);
        break;
      }
      case "route:hop":
      case "route:failover": {
        const request = this.requests.get(event.payload.reqId);
        const targetNode = event.type === "route:hop" ? event.payload.toNode : event.payload.nextNode;
        if (!request || request.targetNode === targetNode) return;
        this.requests.set(request.reqId, { ...request, targetNode });
        break;
      }
      case "route:complete":
      case "route:error":
        if (!this.requests.delete(event.payload.reqId)) return;
        break;
      case "session:queue": {
        const { sessionId, queuedTurns } = event.payload;
        if (this.queued.has(sessionId) === Boolean(queuedTurns.length)) return;
        if (queuedTurns.length) this.queued.add(sessionId);
        else this.queued.delete(sessionId);
        break;
      }
      case "session:done":
      case "route:cancel": {
        if (event.type === "session:done" && event.payload.newerTurnRunning) return;
        const { sessionId } = event.payload;
        let removed = event.type === "route:cancel" && this.queued.delete(sessionId);
        for (const [id, request] of this.requests) {
          if ((request.sessionId ?? request.sourceId) === sessionId) {
            this.requests.delete(id);
            removed = true;
          }
        }
        if (!removed) return;
        break;
      }
      case "sidecar:status":
        if (event.payload.state === "ready" || (!this.requests.size && !this.queued.size)) return;
        this.requests.clear();
        this.queued.clear();
        break;
      default: return;
    }
    this.changed();
  }
}
