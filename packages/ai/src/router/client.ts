/**
 * High-level `SmartRouter` execution client tying together `AccountPool`,
 * `StrategyPlanner`, `executeWithFailover`, `RouteTelemetryBus`, and optional
 * `SecretMasker` outbound/inbound privacy protection.
 */

import { randomUUID } from "node:crypto";
import {
  collectStreamResponse,
  type CollectedResponse,
  type GenerationRequest,
  type StreamEvent,
} from "../ir.js";
import { restoreStreamEvents, type SecretMasker } from "../privacy/secret-masker.js";
import { RouteTelemetryBus } from "../telemetry.js";
import {
  executeWithFailover,
  type AfterRequestErrorHook,
  type BeforeSendRequestHook,
} from "./failover.js";
import { AccountPool } from "./pool.js";
import { estimateRequestReservationUsd, StrategyPlanner } from "./strategies.js";
import { createLocalAwareFetch } from "./transport.js";
import type {
  ModelEndpoint,
  RetryPolicyConfig,
  RoutePlanResult,
  RoutingGroup,
} from "./types.js";

export interface SmartRouterOptions {
  readonly pool: AccountPool;
  readonly telemetry?: RouteTelemetryBus;
  /** Optional fallback group id used when `request.model` matches no group or endpoint id. */
  readonly defaultGroupId?: string;
  /** Default connect/TTFT timeout in milliseconds. Default: 45000ms (scales up automatically for medium/high/max reasoningEffort when unset). */
  readonly defaultTtftTimeoutMs?: number;
  /** Optional overall request timeout in milliseconds. */
  readonly defaultRequestTimeoutMs?: number;
  /** Maximum pre-commit transient retries on 429 / 5xx / overload / network blips when no healthy backup remains (default: 2). */
  readonly maxTransientRetries?: number;
  /** Optional user-configurable retry policy (off / limited custom count / infinite). */
  readonly retryPolicy?: RetryPolicyConfig;
  /** Opt-in session secret masker applied outbound and restored inbound. */
  readonly secretMasker?: SecretMasker;
  /** Injectable `fetch` implementation (defaults to global Node 24 native `fetch`). */
  readonly fetch?: typeof globalThis.fetch;
  /** Optional unified pre-send hook fired after provider selection & protocol encoding on every attempt. */
  readonly onBeforeSendRequest?: BeforeSendRequestHook;
  /** Optional post-error hook allowing plugins to advise retry/abort/compact-before-retry. */
  readonly onAfterRequestError?: AfterRequestErrorHook;
  /** Optional host-guarded compaction callback invoked when an after-error hook requests `compactFirst`. */
  readonly onCompactBeforeRetry?: () => Promise<boolean>;
}

export interface ValidModelReferences {
  readonly groupIds: readonly string[];
  readonly endpointIds: readonly string[];
  readonly autoModels: readonly string[];
}

export class UnrecognizedModelError extends Error {
  readonly requestedModel: string;
  readonly validReferences: ValidModelReferences;

  constructor(requestedModel: string, validReferences: ValidModelReferences) {
    const parts: string[] = [];
    if (validReferences.groupIds.length > 0) {
      parts.push(`groups: ${validReferences.groupIds.join(", ")}`);
    }
    if (validReferences.endpointIds.length > 0) {
      parts.push(`endpoints: ${validReferences.endpointIds.join(", ")}`);
    }
    if (validReferences.autoModels.length > 0) {
      parts.push(
        `auto models: ${validReferences.autoModels.map((m) => `auto/${m}`).join(", ")}`,
      );
    }
    const summary = parts.length > 0 ? parts.join("; ") : "none configured";
    super(
      `Unrecognized model or routing reference "${requestedModel}". Valid references — ${summary}.`,
    );
    this.name = "UnrecognizedModelError";
    this.requestedModel = requestedModel;
    this.validReferences = validReferences;
  }
}

// Limit distinct endpoints only after the strategy, rules and affinity have
// selected a winner. The retry budget and key rotation stay independent.
function groupAttemptLimit(group: RoutingGroup): Pick<RoutePlanResult, "maxAttempts"> {
  const limit = group.enableFailover === false ? 1 : group.maxFailoverAttempts;
  return limit === undefined ? {} : { maxAttempts: limit };
}

export interface RouterStreamOptions {
  readonly signal?: AbortSignal;
  /** Hand the caller's first-response watchdog over to the selected endpoints. */
  readonly onCompactionWatchdog?: () => void;
  /** Optional per-call secret masker override (pass `null` to explicitly disable). */
  readonly secretMasker?: SecretMasker | null;
  /**
   * When true, require `request.model` to match a registered routing group, a
   * non-empty enabled `auto/<model>` pool, or an enabled direct endpoint ID
   * (including `model/<endpoint.id>`). Throws `UnrecognizedModelError` instead
   * of silently falling back to `defaultGroupId`.
   */
  readonly strictModelMatch?: boolean;
}

export interface PeekRouteOptions {
  /** When true, throw `UnrecognizedModelError` if `request.model` is unmatched. */
  readonly strictModelMatch?: boolean;
}

/**
 * Unified model router and streaming client for `@zenshi/ai`.
 *
 * Accepts dialect-neutral IR `GenerationRequest`s targeting either a named
 * `RoutingGroup` (e.g. `"group/coding"`) or a concrete `ModelEndpoint.id`,
 * selects ordered candidates via the group's strategy, handles automatic
 * pre-commit failover, and emits real-time `route:*` telemetry events.
 */
export class SmartRouter {
  readonly pool: AccountPool;
  readonly telemetry: RouteTelemetryBus;

  private readonly planner = new StrategyPlanner();
  private readonly defaultGroupId?: string;
  private readonly defaultTtftTimeoutMs: number;
  private readonly hasExplicitTtftTimeout: boolean;
  private readonly defaultRequestTimeoutMs?: number;
  private readonly maxTransientRetries: number;
  private readonly retryPolicy?: RetryPolicyConfig;
  private readonly secretMasker?: SecretMasker;
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly hasCustomFetch: boolean;
  private readonly onBeforeSendRequest?: BeforeSendRequestHook;
  private readonly onAfterRequestError?: AfterRequestErrorHook;
  private readonly onCompactBeforeRetry?: () => Promise<boolean>;

  constructor(options: SmartRouterOptions) {
    this.pool = options.pool;
    this.telemetry = options.telemetry ?? new RouteTelemetryBus();
    this.defaultGroupId = options.defaultGroupId;
    this.hasExplicitTtftTimeout = options.defaultTtftTimeoutMs !== undefined;
    this.defaultTtftTimeoutMs = options.defaultTtftTimeoutMs ?? 45_000;
    this.defaultRequestTimeoutMs = options.defaultRequestTimeoutMs;
    this.maxTransientRetries = options.maxTransientRetries ?? 2;
    this.retryPolicy = options.retryPolicy;
    this.secretMasker = options.secretMasker;
    this.hasCustomFetch = options.fetch !== undefined;
    this.fetchImpl = options.fetch ?? createLocalAwareFetch();
    this.onBeforeSendRequest = options.onBeforeSendRequest;
    this.onAfterRequestError = options.onAfterRequestError;
    this.onCompactBeforeRetry = options.onCompactBeforeRetry;
  }

  /** List all configured routing groups. */
  listGroups(): readonly RoutingGroup[] {
    return this.pool.listGroups();
  }

  /** List all configured model endpoints. */
  listEndpoints(): readonly ModelEndpoint[] {
    return this.pool.listEndpoints();
  }

  /** List all valid group, endpoint, and `auto/<model>` references currently enabled. */
  listValidModelReferences(): ValidModelReferences {
    const groupIds = this.pool.listGroups().map((g) => g.id);
    const now = this.pool.now();
    const enabledEndpoints = this.pool
      .listEndpoints()
      .filter((ep) => this.pool.isRoutable(ep.id, now));
    const endpointIds = enabledEndpoints.map((ep) => ep.id);
    const autoModelsSet = new Set<string>();
    for (const ep of enabledEndpoints) {
      const modelName = ep.model.trim();
      if (modelName.length > 0) {
        autoModelsSet.add(modelName);
      }
    }
    return {
      groupIds,
      endpointIds,
      autoModels: [...autoModelsSet],
    };
  }

  /**
   * Return true when `ref` explicitly matches a registered routing group, a
   * non-empty enabled `auto/<model>` pool, or an enabled endpoint ID
   * (including `model/<endpoint.id>`).
   */
  hasModelReference(ref: string): boolean {
    try {
      this.resolveExplicitModelReference(ref);
      return true;
    } catch (err) {
      if (err instanceof UnrecognizedModelError) {
        return false;
      }
      throw err;
    }
  }

  /**
   * Strictly resolve an explicit model, routing group, `model/<endpoint.id>`,
   * or `auto/<model>` reference without falling back to `defaultGroupId`.
   * Throws `UnrecognizedModelError` when unmatched.
   */
  resolveExplicitModelReference(ref: string, routingRole: GenerationRequest["routingRole"] = "main"): RoutePlanResult {
    const trimmed = ref.trim();
    if (!trimmed) {
      throw new UnrecognizedModelError(ref, this.listValidModelReferences());
    }
    return this.resolveRoute({ model: trimmed, messages: [], routingRole }, false, true);
  }

  /** Stream unified IR `StreamEvent`s for a `GenerationRequest`. */
  stream(
    request: GenerationRequest,
    options?: RouterStreamOptions,
  ): AsyncIterable<StreamEvent> {
    const reqId = request.requestId ?? `req_${randomUUID().slice(0, 12)}`;
    const masker =
      options?.secretMasker === null
        ? undefined
        : (options?.secretMasker ?? this.secretMasker);

    const maskedRequest = masker ? masker.maskRequest(request) : request;
    const resolution = this.resolveRoute(
      maskedRequest,
      true,
      Boolean(options?.strictModelMatch),
    );
    const effectiveRequest =
      resolution.effortOverride !== undefined
        ? { ...maskedRequest, reasoningEffort: resolution.effortOverride }
        : maskedRequest;
    const affinityKey =
      resolution.cacheAffinityEnabled
        ? (effectiveRequest.promptCacheKey ?? effectiveRequest.metadata?.["sessionId"])
        : undefined;

    const rawStream = executeWithFailover({
      ...(options?.onCompactionWatchdog ? { onCompactionWatchdog: options.onCompactionWatchdog } : {}),
      reqId,
      groupId: resolution.groupId,
      strategy: resolution.strategy,
      selectionReason: resolution.selectionReason,
      candidates: resolution.candidates,
      decisionSteps: resolution.decisionSteps,
      ...(resolution.matchedRuleId !== undefined ? { matchedRuleId: resolution.matchedRuleId } : {}),
      ...(resolution.effortOverride !== undefined ? { effortOverride: resolution.effortOverride } : {}),
      ...(resolution.cacheAffinityHit !== undefined ? { cacheAffinityHit: resolution.cacheAffinityHit } : {}),
      ...(resolution.maxAttempts !== undefined ? { maxAttempts: resolution.maxAttempts } : {}),
      request: effectiveRequest,
      pool: this.pool,
      telemetry: this.telemetry,
      fetchImpl: this.fetchImpl,
      hasCustomFetch: this.hasCustomFetch,
      defaultTtftTimeoutMs: this.defaultTtftTimeoutMs,
      adaptiveReasoningTtft: !this.hasExplicitTtftTimeout,
      maxTransientRetries: this.maxTransientRetries,
      ...(this.retryPolicy !== undefined ? { retryPolicy: this.retryPolicy } : {}),
      ...(affinityKey ? { cacheAffinityKey: affinityKey } : {}),
      ...(resolution.cacheAffinityTtlMs !== undefined
        ? { cacheAffinityTtlMs: resolution.cacheAffinityTtlMs }
        : {}),
      ...(this.defaultRequestTimeoutMs !== undefined
        ? { defaultRequestTimeoutMs: this.defaultRequestTimeoutMs }
        : {}),
      ...(this.onBeforeSendRequest !== undefined
        ? { onBeforeSendRequest: this.onBeforeSendRequest }
        : {}),
      ...(this.onAfterRequestError !== undefined
        ? { onAfterRequestError: this.onAfterRequestError }
        : {}),
      ...(this.onCompactBeforeRetry !== undefined
        ? { onCompactBeforeRetry: this.onCompactBeforeRetry }
        : {}),
      ...(options?.signal !== undefined ? { signal: options.signal } : {}),
    });

    return masker ? restoreStreamEvents(rawStream, masker) : rawStream;
  }

  /** Execute a request and materialize the full `CollectedResponse`. */
  async complete(
    request: GenerationRequest,
    options?: RouterStreamOptions,
  ): Promise<CollectedResponse> {
    return collectStreamResponse(this.stream(request, options));
  }

  /** Side-effect-free Dry-Run route preview returning exact candidate rank order and explanation. */
  peekRoute(request: GenerationRequest, options?: PeekRouteOptions): RoutePlanResult {
    const res = this.resolveRoute(request, false, Boolean(options?.strictModelMatch));
    return {
      groupId: res.groupId,
      strategy: res.strategy,
      selectionReason: res.selectionReason,
      candidates: res.candidates,
      decisionSteps: res.decisionSteps,
      ...(res.matchedRuleId !== undefined ? { matchedRuleId: res.matchedRuleId } : {}),
      ...(res.effortOverride !== undefined ? { effortOverride: res.effortOverride } : {}),
      ...(res.cacheAffinityHit !== undefined ? { cacheAffinityHit: res.cacheAffinityHit } : {}),
      ...(res.maxAttempts !== undefined ? { maxAttempts: res.maxAttempts } : {}),
      ...(res.cacheAffinityEnabled !== undefined ? { cacheAffinityEnabled: res.cacheAffinityEnabled } : {}),
      ...(res.cacheAffinityTtlMs !== undefined ? { cacheAffinityTtlMs: res.cacheAffinityTtlMs } : {}),
    };
  }

  /** Reset stateful strategy cursors (round-robin / weighted). */
  resetStrategyState(groupId?: string): void {
    this.planner.reset(groupId);
  }

  private directPlan(endpoint: ModelEndpoint, groupId: string): RoutePlanResult {
    const eligible = this.pool.isRoutable(endpoint.id);
    return {
      groupId,
      strategy: "direct",
      selectionReason: eligible ? "direct:endpoint_id" : "direct:unavailable",
      candidates: eligible ? [endpoint] : [],
      decisionSteps: [eligible ? `Direct endpoint match: ${endpoint.id}` : `Endpoint unavailable: ${endpoint.id}`],
      maxAttempts: 1,
    };
  }

  private resolveRoute(
    request: GenerationRequest,
    mutateState = true,
    strictModelMatch = false,
  ): RoutePlanResult {
    const rawModel = request.model;
    const trimmedModel = rawModel.trim();

    // A pin names exactly one enabled endpoint, even if a stale synthetic group
    // with the same ID still exists. Never resolve it through the default group.
    if (trimmedModel.startsWith("model/")) {
      const id = trimmedModel.slice("model/".length).trim();
      const endpoint = id ? this.pool.getEndpoint(id) : undefined;
      if (!endpoint || endpoint.enabled === false) {
        throw new UnrecognizedModelError(rawModel, this.listValidModelReferences());
      }
      if (this.pool.budgetHardBlock &&
          (endpoint.dailyBudgetUsd !== undefined || endpoint.monthlyBudgetUsd !== undefined)) {
        const blocked = this.pool.describeBudgetExhaustion(id, estimateRequestReservationUsd(endpoint, request));
        if (blocked) {
          return {
            groupId: trimmedModel,
            strategy: "direct",
            selectionReason: `group:${trimmedModel}:budget_exhausted`,
            candidates: [],
            decisionSteps: [`Skipped ${id}: ${blocked}`],
          };
        }
      }
      return this.directPlan(endpoint, trimmedModel);
    }

    // 1. Exact routing group match (also supports `auto/<model>` virtual pools directly).
    const directGroup = this.pool.findGroupByReference(trimmedModel);
    if (directGroup) {
      const selection = mutateState
        ? this.planner.selectCandidates(directGroup, request, this.pool)
        : this.planner.peekCandidates(directGroup, request, this.pool);
      return {
        groupId: directGroup.id,
        strategy: directGroup.strategy,
        selectionReason: selection.reason,
        candidates: selection.candidates,
        decisionSteps: selection.decisionSteps ?? [selection.reason],
        ...(selection.matchedRuleId !== undefined ? { matchedRuleId: selection.matchedRuleId } : {}),
        ...(selection.effortOverride !== undefined ? { effortOverride: selection.effortOverride } : {}),
        ...(selection.cacheAffinityHit !== undefined ? { cacheAffinityHit: selection.cacheAffinityHit } : {}),
        ...groupAttemptLimit(directGroup),
        ...(directGroup.cacheAffinityEnabled !== undefined
          ? { cacheAffinityEnabled: directGroup.cacheAffinityEnabled }
          : {}),
        ...(directGroup.cacheAffinityTtlMs !== undefined
          ? { cacheAffinityTtlMs: directGroup.cacheAffinityTtlMs }
          : {}),
      };
    }

    // 1b. Virtual `auto/<model>` routing across all enabled endpoints with matching canonical model.
    if (trimmedModel.toLowerCase().startsWith("auto/")) {
      const now = this.pool.now();
      const autoEndpoints = this.pool.resolveAutoModelEndpoints(trimmedModel, { now });
      // A known but paused virtual pool is unavailable, never an unknown model.
      if (strictModelMatch && !autoEndpoints.length &&
          !this.pool.resolveAutoModelEndpoints(trimmedModel, { unranked: true, now }).length) {
        throw new UnrecognizedModelError(rawModel, this.listValidModelReferences());
      }
      const healthy = autoEndpoints.filter((ep) => this.pool.isHealthy(ep.id, now));
      const ordered = healthy.length > 0 ? healthy : autoEndpoints;
      return {
        groupId: trimmedModel,
        strategy: "sequential",
        selectionReason: ordered.length > 0 ? `auto:${trimmedModel.slice(5)}` : "auto:empty",
        candidates: ordered,
        decisionSteps: [
          `Expanded virtual pool "${trimmedModel}" -> ${ordered.map((ep) => ep.id).join(", ") || "none"}`,
        ],
      };
    }

    // 2. Direct endpoint id match.
    const directEndpoint = this.pool.getEndpoint(trimmedModel);
    if (directEndpoint && directEndpoint.enabled !== false) {
      return this.directPlan(directEndpoint, directEndpoint.id);
    }

    // 2b. Strict mode: reject unmatched explicit identifier instead of falling back.
    if (strictModelMatch) {
      throw new UnrecognizedModelError(rawModel, this.listValidModelReferences());
    }

    // 3. Fallback to configured default routing group.
    if (this.defaultGroupId) {
      const fallbackGroup = this.pool.findGroupByReference(this.defaultGroupId);
      if (fallbackGroup) {
        const selection = mutateState
          ? this.planner.selectCandidates(fallbackGroup, request, this.pool)
          : this.planner.peekCandidates(fallbackGroup, request, this.pool);
        return {
          groupId: fallbackGroup.id,
          strategy: fallbackGroup.strategy,
          selectionReason: `${selection.reason}(fallback:${request.model})`,
          candidates: selection.candidates,
          decisionSteps: selection.decisionSteps ?? [selection.reason],
          ...(selection.matchedRuleId !== undefined ? { matchedRuleId: selection.matchedRuleId } : {}),
          ...(selection.effortOverride !== undefined ? { effortOverride: selection.effortOverride } : {}),
          ...(selection.cacheAffinityHit !== undefined ? { cacheAffinityHit: selection.cacheAffinityHit } : {}),
          ...groupAttemptLimit(fallbackGroup),
          ...(fallbackGroup.cacheAffinityEnabled !== undefined
            ? { cacheAffinityEnabled: fallbackGroup.cacheAffinityEnabled }
            : {}),
          ...(fallbackGroup.cacheAffinityTtlMs !== undefined
            ? { cacheAffinityTtlMs: fallbackGroup.cacheAffinityTtlMs }
            : {}),
        };
      }
    }

    return {
      groupId: request.model,
      strategy: "direct",
      selectionReason: "unresolved",
      candidates: [],
      decisionSteps: [`No routing group or enabled endpoint matched "${request.model}"`],
    };
  }
}
