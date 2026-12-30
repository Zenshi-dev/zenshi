/**
 * Fault isolation, timeout guards, and per-plugin circuit breaker.
 * Guarantees a crashing or hanging plugin never crashes the host or sibling plugins.
 */

import type { FailurePolicy } from "@zenshi/plugin-sdk";
import type { QuarantineManager } from "./quarantine.js";

export class PluginTimeoutError extends Error {
  readonly code = "PLUGIN_TIMEOUT" as const;
  readonly pluginId: string;
  readonly operation: string;
  readonly timeoutMs: number;

  constructor(pluginId: string, operation: string, timeoutMs: number) {
    super(`Plugin "${pluginId}" timed out after ${timeoutMs}ms during ${operation}.`);
    this.name = "PluginTimeoutError";
    this.pluginId = pluginId;
    this.operation = operation;
    this.timeoutMs = timeoutMs;
  }
}

export class PluginQuarantinedError extends Error {
  readonly code = "PLUGIN_QUARANTINED" as const;
  readonly pluginId: string;

  constructor(pluginId: string, reason?: string) {
    super(
      reason
        ? `Plugin "${pluginId}" is quarantined: ${reason}`
        : `Plugin "${pluginId}" is quarantined and blocked from execution.`,
    );
    this.name = "PluginQuarantinedError";
    this.pluginId = pluginId;
  }
}

export interface GuardedExecutionOptions {
  readonly timeoutMs?: number;
  readonly failurePolicy?: FailurePolicy;
  readonly signal?: AbortSignal;
  readonly quarantine?: QuarantineManager;
}

export type GuardedExecutionResult<T> =
  | {
      readonly ok: true;
      readonly value: T;
      readonly durationMs: number;
    }
  | {
      readonly ok: false;
      readonly error: Error;
      readonly timedOut: boolean;
      readonly blocked: boolean;
      readonly failurePolicy: FailurePolicy;
      readonly durationMs: number;
    };

export const DEFAULT_PLUGIN_TIMEOUT_MS = 5000;

/**
 * Execute a plugin operation inside a deterministic fault & timeout fence.
 * Always clears internal timers in `finally` to prevent timer leaks.
 */
export async function executeGuarded<T>(
  pluginId: string,
  operation: string,
  fn: (signal: AbortSignal) => T | Promise<T>,
  options: GuardedExecutionOptions = {},
): Promise<GuardedExecutionResult<T>> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_PLUGIN_TIMEOUT_MS;
  const failurePolicy: FailurePolicy = options.failurePolicy ?? "fail-open";
  const startedAt = Date.now();

  if (options.quarantine?.isBlocked(pluginId)) {
    const health = options.quarantine.getHealth(pluginId);
    return {
      ok: false,
      error: new PluginQuarantinedError(pluginId, health.quarantineReason),
      timedOut: false,
      blocked: true,
      failurePolicy,
      durationMs: 0,
    };
  }

  const controller = new AbortController();
  let externalAbortHandler: (() => void) | undefined;
  if (options.signal) {
    if (options.signal.aborted) {
      controller.abort(options.signal.reason);
    } else {
      externalAbortHandler = () => controller.abort(options.signal?.reason);
      options.signal.addEventListener("abort", externalAbortHandler, { once: true });
    }
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;

  try {
    const workPromise = Promise.resolve().then(() => fn(controller.signal));
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        const err = new PluginTimeoutError(pluginId, operation, timeoutMs);
        controller.abort(err);
        reject(err);
      }, timeoutMs);
    });

    const value = await Promise.race([workPromise, timeoutPromise]);
    options.quarantine?.recordSuccess(pluginId);
    return {
      ok: true,
      value,
      durationMs: Date.now() - startedAt,
    };
  } catch (err: unknown) {
    const normalized = err instanceof Error ? err : new Error(String(err));
    await options.quarantine?.recordFailure(pluginId, operation, normalized, timedOut);
    return {
      ok: false,
      error: normalized,
      timedOut,
      blocked: false,
      failurePolicy,
      durationMs: Date.now() - startedAt,
    };
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    if (options.signal && externalAbortHandler) {
      options.signal.removeEventListener("abort", externalAbortHandler);
    }
  }
}

export type CircuitState = "closed" | "open";

/**
 * Lightweight per-plugin circuit breaker mirroring failure counts into QuarantineManager.
 */
export class PluginCircuitBreaker {
  private readonly failureThreshold: number;
  private readonly counts = new Map<string, number>();
  private readonly opened = new Set<string>();

  constructor(failureThreshold = 3) {
    this.failureThreshold = Math.max(1, failureThreshold);
  }

  getState(pluginId: string): CircuitState {
    return this.opened.has(pluginId) ? "open" : "closed";
  }

  recordSuccess(pluginId: string): void {
    if (!this.opened.has(pluginId)) {
      this.counts.set(pluginId, 0);
    }
  }

  recordFailure(pluginId: string): CircuitState {
    const next = (this.counts.get(pluginId) ?? 0) + 1;
    this.counts.set(pluginId, next);
    if (next >= this.failureThreshold) {
      this.opened.add(pluginId);
      return "open";
    }
    return "closed";
  }

  reset(pluginId: string): void {
    this.counts.delete(pluginId);
    this.opened.delete(pluginId);
  }
}
