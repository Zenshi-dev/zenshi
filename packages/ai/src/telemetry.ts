/**
 * Typed real-time routing telemetry bus for `@zenshi/ai`.
 *
 * Emits lightweight structured events (`route:dispatch`, `route:hop`,
 * `route:failover`, `route:complete`, `route:error`) suitable for live
 * terminal status bars, RPC notifications, and desktop flight animations.
 */

import type { TokenUsage } from "./ir.js";

export interface RouteDispatchEvent {
  readonly reqId: string;
  readonly agentKind?: "worker" | "subagent";
  readonly agentId?: string;
  readonly groupId: string;
  readonly strategy: string;
  readonly decisionSteps?: readonly string[];
  readonly timestamp: number;
}

export interface RouteHopEvent {
  readonly reqId: string;
  readonly fromNode: string;
  readonly toNode: string;
  readonly reason: string;
  readonly attempt?: number;
  readonly maxAttempts?: number;
  readonly infinite?: boolean;
  readonly statusCode?: number;
  readonly retryDelayMs?: number;
  readonly decisionSteps?: readonly string[];
  readonly timestamp: number;
}

export interface RouteFailoverEvent {
  readonly reqId: string;
  readonly failedNode: string;
  readonly nextNode: string;
  readonly statusCode?: number;
  readonly reason: string;
  readonly timestamp: number;
}

export interface RouteCompleteEvent {
  readonly reqId: string;
  readonly targetNode: string;
  readonly ttftMs: number;
  readonly durationMs: number;
  readonly usage: TokenUsage;
  readonly timestamp: number;
}

export interface RouteErrorEvent {
  readonly reqId: string;
  /** Local routing outcomes can be distinguished from provider failures. */
  readonly code?: string;
  readonly error: string;
  readonly timestamp: number;
}

export interface RouteTelemetryEventMap {
  readonly "route:dispatch": RouteDispatchEvent;
  readonly "route:hop": RouteHopEvent;
  readonly "route:failover": RouteFailoverEvent;
  readonly "route:complete": RouteCompleteEvent;
  readonly "route:error": RouteErrorEvent;
}

export type RouteTelemetryEventName = keyof RouteTelemetryEventMap;

export type RouteTelemetryRecord = {
  [K in RouteTelemetryEventName]: {
    readonly type: K;
    readonly payload: RouteTelemetryEventMap[K];
  };
}[RouteTelemetryEventName];

export type RouteTelemetryEvent = RouteTelemetryRecord;

export type RouteTelemetryListener<K extends RouteTelemetryEventName> = (
  payload: RouteTelemetryEventMap[K],
) => void;

export type RouteTelemetryAnyListener = (record: RouteTelemetryRecord) => void;

export interface RouteTelemetryBusOptions {
  /** Maximum recent telemetry events retained in memory. Default: 256. */
  readonly maxHistory?: number;
}

/**
 * Lightweight, zero-dependency typed pub/sub event bus for real-time routing
 * telemetry. Listener exceptions are isolated so UI subscribers can never disrupt
 * request routing.
 */
export class RouteTelemetryBus {
  private readonly listeners = new Map<
    RouteTelemetryEventName,
    Set<(payload: unknown) => void>
  >();
  private readonly anyListeners = new Set<RouteTelemetryAnyListener>();
  private readonly history: RouteTelemetryRecord[] = [];
  private readonly maxHistory: number;

  constructor(options?: RouteTelemetryBusOptions) {
    this.maxHistory = Math.max(0, options?.maxHistory ?? 256);
  }

  /** Subscribe to a specific `route:*` telemetry event. Returns an unsubscribe handle. */
  on<K extends RouteTelemetryEventName>(
    event: K,
    listener: RouteTelemetryListener<K>,
  ): () => void {
    let bucket = this.listeners.get(event);
    if (!bucket) {
      bucket = new Set();
      this.listeners.set(event, bucket);
    }
    const wrapped = listener as (payload: unknown) => void;
    bucket.add(wrapped);
    return () => {
      bucket?.delete(wrapped);
    };
  }

  /** Subscribe to a single occurrence of a `route:*` telemetry event. */
  once<K extends RouteTelemetryEventName>(
    event: K,
    listener: RouteTelemetryListener<K>,
  ): () => void {
    const unsubscribe = this.on(event, (payload) => {
      unsubscribe();
      listener(payload);
    });
    return unsubscribe;
  }

  /** Subscribe to every telemetry event regardless of type. Returns an unsubscribe handle. */
  onAny(listener: RouteTelemetryAnyListener): () => void {
    this.anyListeners.add(listener);
    return () => {
      this.anyListeners.delete(listener);
    };
  }

  /** Emit a typed telemetry event to all matching listeners. */
  emit<K extends RouteTelemetryEventName>(
    event: K,
    payload: RouteTelemetryEventMap[K],
  ): void {
    const record = { type: event, payload } as RouteTelemetryRecord;
    if (this.maxHistory > 0) {
      this.history.push(record);
      if (this.history.length > this.maxHistory) {
        this.history.shift();
      }
    }

    const bucket = this.listeners.get(event);
    if (bucket) {
      for (const listener of [...bucket]) {
        try {
          listener(payload);
        } catch {
          // Isolate observer faults from active routing path.
        }
      }
    }

    for (const listener of [...this.anyListeners]) {
      try {
        listener(record);
      } catch {
        // Isolate observer faults from active routing path.
      }
    }
  }

  /** Return a shallow snapshot of retained telemetry history. */
  getHistory(): readonly RouteTelemetryRecord[] {
    return [...this.history];
  }

  /** Clear retained telemetry history. */
  clearHistory(): void {
    this.history.length = 0;
  }

  /** Remove all listeners. */
  removeAllListeners(): void {
    this.listeners.clear();
    this.anyListeners.clear();
  }
}
