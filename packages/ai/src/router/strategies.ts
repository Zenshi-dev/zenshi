/**
 * All 14 routing strategies for `@zenshi/ai` plus Rich Declarative Condition Rules,
 * Nested Group & `auto/<model>` Expansion, Enforceable USD Spend Caps,
 * 1-Click Manual Pinning, Session Prompt-Cache Sticky Affinity, Step-by-Step
 * `decisionSteps` Explainability, and Side-Effect-Free Dry-Run `peekCandidates`:
 *   1. `smart`       - Deterministic zero-latency complexity/intent tier router
 *   2. `fastest`     - Lowest live EWMA TTFT + throughput latency + 1-in-5 unmeasured probe
 *   3. `cheapest`    - Lowest blended $/1M token cost (zero-marginal-cost first)
 *   4. `context-fit` - Window-aware fit routing long-context turns to 200K-2M nodes
 *   5. `drain`       - Sticky subscription quota drain (exhausts included windows before payg)
 *   6. `pace`        - Quota allowance pace (`remainingPct / hoursUntilReset`)
 *   7. `pace-drain`  - Paces multi-account quotas early in window; stickily drains expiring surplus
 *   8. `free-cheap`  - Free/local -> subscription/included -> metered sorted by lowest `estimateEndpointCost`
 *   9. `manual`      - Manual pin primary (`pinnedEndpointId`) with priority-ordered automatic fallback
 *  10. `sequential`  - Priority-ordered failover (preserving nested group strategy order)
 *  11. `round-robin` - Rotating fair dispatch across healthy endpoints
 *  12. `least-used`  - Lowest active/total request load first
 *  13. `free-first`  - Local/free & subscription/included endpoints before payg
 *  14. `weighted`    - Deterministic Smooth Weighted Round-Robin (SWRR)
 */

import {
  estimateUsageCostUsd,
  getConversationMessages,
  normalizeSystemParts,
  type GenerationRequest,
  type ModelPricing,
} from "../ir.js";
import { inferModelCapabilities } from "../model-capabilities.js";
import type { AccountPool } from "./pool.js";
import type {
  BillingMode,
  ComplexityLevel,
  EndpointTier,
  ModelEndpoint,
  RequestComplexityAssessment,
  RoutingConditionRule,
  RoutingGroup,
  StrategySelection,
} from "./types.js";

const BILLING_RANK: Readonly<Record<BillingMode, number>> = {
  local: 0,
  free: 0,
  subscription: 1,
  included: 1,
  payg: 2,
};

const TIER_LATENCY_HINT_MS: Readonly<Record<EndpointTier, number>> = {
  fast: 260,
  balanced: 580,
  flagship: 1150,
};

const COMPLEXITY_TIER_PREFERENCE: Readonly<Record<ComplexityLevel, readonly EndpointTier[]>> = {
  simple: ["fast", "balanced", "flagship"],
  moderate: ["balanced", "flagship", "fast"],
  complex: ["flagship", "balanced", "fast"],
};

const FILE_PATH_REGEX =
  /(?:^|[\s`'"])(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|cpp|cc|c|h|hpp|cs|rb|php|sql|sh|ps1|yaml|yml|json|toml)\b/g;

const COMPLEX_ENGINEERING_KEYWORDS =
  /\b(?:refactor|architect(?:ure)?|debug|implement|migrat(?:e|ion)|multi-file|concurrency|race condition|deadlock|optimi[sz]e|patch|benchmark|typecheck|security audit|root cause|stack trace)\b/i;

const DIFF_OR_TRACE_REGEX = /(?:^diff --git\b|^@@\s+-\d+|^\s+at\s+\S+:\d+:\d+)/m;

interface RequestSignalProfile {
  readonly complexity: RequestComplexityAssessment;
  readonly hasImages: boolean;
  readonly estimatedInputTokens: number;
  readonly isEngineeringRefactor: boolean;
  readonly combinedPromptText: string;
  readonly isSubagent: boolean;
  readonly isCompaction: boolean;
  readonly workspace: string;
}

function parseBooleanMetadata(raw: string | undefined): boolean | undefined {
  if (raw === undefined) return undefined;
  const norm = raw.trim().toLowerCase();
  if (norm === "true" || norm === "1" || norm === "yes") return true;
  if (norm === "false" || norm === "0" || norm === "no") return false;
  return undefined;
}

function analyzeRequestSignals(req: GenerationRequest): RequestSignalProfile {
  let score = 0;
  const reasons: string[] = [];

  const toolCount = req.tools?.length ?? 0;
  if (toolCount >= 3) {
    score += 3;
    reasons.push(`tools:${toolCount}`);
  } else if (toolCount > 0) {
    score += 2;
    reasons.push(`tools:${toolCount}`);
  }

  if (req.reasoningEffort === "high" || req.reasoningEffort === "xhigh" || req.reasoningEffort === "max") {
    score += 4;
    reasons.push(`reasoning:${req.reasoningEffort}`);
  } else if (req.reasoningEffort === "medium") {
    score += 1;
    reasons.push("reasoning:medium");
  } else if (req.reasoningEffort === "none") {
    score -= 1;
  }

  const messages = getConversationMessages(req);
  if (messages.length >= 6) {
    score += 2;
    reasons.push(`turns:${messages.length}`);
  } else if (messages.length >= 3) {
    score += 1;
    reasons.push(`turns:${messages.length}`);
  }

  let totalChars = 0;
  let hasToolHistory = false;
  let hasImages = false;
  const combinedTexts: string[] = [];

  for (const sysPart of normalizeSystemParts(req)) {
    combinedTexts.push(sysPart.text);
  }

  const convTexts: string[] = [];
  for (const msg of messages) {
    for (const part of msg.content) {
      if (part.type === "text") {
        totalChars += part.text.length;
        convTexts.push(part.text);
        combinedTexts.push(part.text);
      } else if (part.type === "tool_call" || part.type === "tool_result") {
        hasToolHistory = true;
      } else if (part.type === "image") {
        hasImages = true;
      }
    }
  }

  if (hasToolHistory) {
    score += 3;
    reasons.push("tool_history");
  }
  if (hasImages) {
    score += 1;
    reasons.push("multimodal");
  }

  if (totalChars >= 4000) {
    score += 3;
    reasons.push(`chars:${totalChars}`);
  } else if (totalChars >= 1200) {
    score += 1;
    reasons.push(`chars:${totalChars}`);
  }

  const joined = convTexts.join("\n");
  const hasCodeBlock = joined.includes("```");
  const hasDiff = DIFF_OR_TRACE_REGEX.test(joined);
  const hasEngKeyword = COMPLEX_ENGINEERING_KEYWORDS.test(joined);
  if (hasCodeBlock) {
    score += 2;
    reasons.push("code_block");
  }
  if (hasDiff) {
    score += 2;
    reasons.push("diff_or_trace");
  }
  if (hasEngKeyword) {
    score += 2;
    reasons.push("engineering_intent");
  }

  const filePathMatches = joined.match(FILE_PATH_REGEX);
  const uniquePaths = filePathMatches ? new Set(filePathMatches.map((m) => m.trim())).size : 0;
  if (uniquePaths >= 2) {
    score += 2;
    reasons.push(`multi_file:${uniquePaths}`);
  }

  let level: ComplexityLevel;
  if (score >= 4) {
    level = "complex";
  } else if (score >= 2) {
    level = "moderate";
  } else {
    level = "simple";
  }

  const systemCharCount = normalizeSystemParts(req).reduce((acc, p) => acc + p.text.length, 0);
  const estimatedInputTokens = Math.max(
    1,
    Math.ceil((totalChars + systemCharCount) / 3.6) + (hasImages ? 1_200 : 0) + toolCount * 140,
  );

  const meta = req.metadata;
  const isSubagent =
    parseBooleanMetadata(meta?.["isSubagent"]) ??
    (req.routingRole === "subagent" ||
      meta?.["role"] === "subagent" ||
      meta?.["agentKind"] === "subagent" ||
      meta?.["source"] === "subagent" ||
      Boolean(meta?.["parentSessionId"]));

  const isCompaction =
    parseBooleanMetadata(meta?.["isCompaction"]) ??
    (meta?.["purpose"] === "compaction" ||
      meta?.["task"] === "compaction" ||
      meta?.["kind"] === "compaction");

  const workspace = meta?.["workspace"] ?? meta?.["cwd"] ?? "";

  return {
    complexity: { level, score, reasons },
    hasImages,
    estimatedInputTokens,
    isEngineeringRefactor: hasCodeBlock || hasDiff || hasEngKeyword || uniquePaths >= 2,
    combinedPromptText: combinedTexts.join("\n"),
    isSubagent,
    isCompaction,
    workspace,
  };
}

/**
 * Lightweight, 100% deterministic request complexity classifier requiring zero
 * extra LLM calls.
 */
export function classifyRequestComplexity(
  req: GenerationRequest,
): RequestComplexityAssessment {
  return analyzeRequestSignals(req).complexity;
}

function endpointPriority(ep: ModelEndpoint): number {
  return ep.priority ?? 100;
}

function endpointWeight(ep: ModelEndpoint): number {
  return ep.weight !== undefined && ep.weight > 0 ? ep.weight : 1;
}

function endpointTier(ep: ModelEndpoint): EndpointTier {
  const raw = ep.tier as string | undefined;
  if (raw === "fast" || raw === "balanced" || raw === "flagship") return raw;
  if (raw === "reasoning") return "flagship";
  if (raw === "standard") return "balanced";
  return "balanced";
}

function endpointBilling(ep: ModelEndpoint): BillingMode {
  return ep.billing ?? "payg";
}

export function inferFallbackEndpointPricing(ep: ModelEndpoint): ModelPricing {
  if (ep.pricing) {
    return ep.pricing;
  }
  const m = ep.model.toLowerCase();
  if (/mini|nano|flash|haiku|instant|lite/.test(m)) {
    return { inputPerMillionUsd: 0.3, outputPerMillionUsd: 0.9 };
  }
  if (/opus|pro|max|gpt-6|mythos|fable/.test(m)) {
    return { inputPerMillionUsd: 6.0, outputPerMillionUsd: 16.0 };
  }
  return { inputPerMillionUsd: 2.0, outputPerMillionUsd: 5.2 };
}

/**
 * Estimate blended USD cost per 1M tokens for an endpoint (`0` for `local`/`free`,
 * `0.01` nominal tie-breaker for `subscription`/`included`, and blended 75% input /
 * 25% output $/1M rate for metered `payg`).
 */
export function estimateEndpointCost(ep: ModelEndpoint): number {
  const billing = endpointBilling(ep);
  if (billing === "local" || billing === "free") return 0;
  if (billing === "subscription" || billing === "included") return 0.01;
  if (ep.pricing) {
    return ep.pricing.inputPerMillionUsd * 0.75 + ep.pricing.outputPerMillionUsd * 0.25;
  }
  const m = ep.model.toLowerCase();
  if (/mini|nano|flash|haiku|instant|lite/.test(m)) return 0.45;
  if (/opus|pro|max|gpt-6|mythos|fable/.test(m)) return 8.5;
  return 2.8;
}

/**
 * Estimate pre-request USD spend reservation for budget enforcement.
 */
export function estimateRequestReservationUsd(
  ep: ModelEndpoint,
  req: GenerationRequest,
  estimatedInputTokens?: number,
): number {
  const billing = endpointBilling(ep);
  if ((billing === "local" || billing === "free") && !ep.pricing) {
    return 0;
  }
  if ((billing === "subscription" || billing === "included") && !ep.pricing && ep.dailyBudgetUsd === undefined && ep.monthlyBudgetUsd === undefined) {
    return 0;
  }
  const pricing = ep.pricing ?? inferFallbackEndpointPricing(ep);
  const inputTokens = estimatedInputTokens ?? analyzeRequestSignals(req).estimatedInputTokens;
  const outputEstimate = Math.min(Math.max(128, req.maxOutputTokens ?? 512), 2_048);
  return estimateUsageCostUsd({ input: inputTokens, output: outputEstimate }, pricing);
}

function resolveEndpointContextWindow(ep: ModelEndpoint): number {
  if (ep.contextWindow !== undefined && ep.contextWindow > 0) {
    return ep.contextWindow;
  }
  return inferModelCapabilities(ep.model, ep.baseUrl, ep.dialect).contextWindow;
}

function matchesPattern(pattern: string, text: string): boolean {
  if (!pattern) return true;
  try {
    return new RegExp(pattern, "i").test(text);
  } catch {
    return text.toLowerCase().includes(pattern.toLowerCase());
  }
}

function matchesUtcTimeWindow(windowSpec: string, now: number): boolean {
  const match = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/.exec(windowSpec.trim());
  if (!match) {
    return false;
  }
  const sh = Number.parseInt(match[1]!, 10);
  const sm = Number.parseInt(match[2]!, 10);
  const eh = Number.parseInt(match[3]!, 10);
  const em = Number.parseInt(match[4]!, 10);
  if (sh > 23 || sm > 59 || eh > 23 || em > 59) {
    return false;
  }

  const startMin = sh * 60 + sm;
  const endMin = eh * 60 + em;
  if (startMin === endMin) {
    return true;
  }

  const dt = new Date(now);
  const curMin = dt.getUTCHours() * 60 + dt.getUTCMinutes();
  if (startMin < endMin) {
    return curMin >= startMin && (curMin < endMin || endMin === 1439);
  }
  // Overnight UTC span (e.g. "22:00-06:00")
  return curMin >= startMin || curMin < endMin;
}

function matchesRoutingRule(
  rule: RoutingConditionRule,
  groupId: string,
  req: GenerationRequest,
  signals: RequestSignalProfile,
  now: number,
): boolean {
  if (rule.enabled === false) return false;
  if (rule.groupId !== undefined && rule.groupId !== groupId) return false;

  if (rule.condition !== undefined) {
    let baseMatched = true;
    switch (rule.condition) {
      case "vision":
        baseMatched = signals.hasImages;
        break;
      case "long-context":
        baseMatched = signals.estimatedInputTokens >= (rule.minTokens ?? 96_000);
        break;
      case "high-reasoning":
        baseMatched =
          req.reasoningEffort === "high" ||
          req.reasoningEffort === "xhigh" ||
          req.reasoningEffort === "max" ||
          signals.complexity.score >= 6;
        break;
      case "code-refactor":
        baseMatched = signals.isEngineeringRefactor;
        break;
      case "fast-aux":
        baseMatched =
          signals.complexity.level === "simple" &&
          !signals.hasImages &&
          (req.tools?.length ?? 0) === 0;
        break;
      case "always":
      case "custom":
        baseMatched = true;
        break;
    }
    if (!baseMatched) {
      return false;
    }
  }

  if (rule.minTokens !== undefined && signals.estimatedInputTokens < rule.minTokens) {
    return false;
  }
  if (rule.maxTokens !== undefined && signals.estimatedInputTokens > rule.maxTokens) {
    return false;
  }
  if (rule.hasImages !== undefined && signals.hasImages !== rule.hasImages) {
    return false;
  }
  if (rule.isSubagent !== undefined && signals.isSubagent !== rule.isSubagent) {
    return false;
  }
  if (rule.isCompaction !== undefined && signals.isCompaction !== rule.isCompaction) {
    return false;
  }
  if (rule.promptPattern !== undefined && !matchesPattern(rule.promptPattern, signals.combinedPromptText)) {
    return false;
  }
  if (rule.workspacePattern !== undefined && !matchesPattern(rule.workspacePattern, signals.workspace)) {
    return false;
  }
  if (rule.timeWindowUtc !== undefined && !matchesUtcTimeWindow(rule.timeWindowUtc, now)) {
    return false;
  }

  return true;
}

/**
 * Stateful strategy planner maintaining per-group round-robin slot indices,
 * smooth weighted round-robin accumulators, fastest 1-in-5 exploration counters,
 * and sticky subscription drain seat pointers.
 */
export class StrategyPlanner {
  private readonly rrSlots = new Map<string, number>();
  private readonly swrrCurrentWeights = new Map<string, Map<string, number>>();
  private readonly fastestProbeCounts = new Map<string, number>();
  private readonly stickyDrainSeats = new Map<string, string>();

  /**
   * Produce an ordered candidate list for a routing group according to its
   * configured strategy, budget caps, manual pin, condition rules, and session
   * cache affinity.
   */
  selectCandidates(
    group: RoutingGroup,
    req: GenerationRequest,
    pool: AccountPool,
    now: number = pool.now(),
  ): StrategySelection {
    return this.planInternal(group, req, pool, now, true);
  }

  /**
   * Side-effect-free Dry-Run candidate preview (`peekCandidates`).
   * Computes exact candidate rank order and step-by-step `decisionSteps` without
   * mutating round-robin indices, SWRR weights, probe counters, or sticky drain seats.
   */
  peekCandidates(
    group: RoutingGroup,
    req: GenerationRequest,
    pool: AccountPool,
    now: number = pool.now(),
  ): StrategySelection {
    return this.planInternal(group, req, pool, now, false);
  }

  /**
   * Internal recursion hook used by `AccountPool.resolveGroupEndpoints` to order
   * nested `group/<childId>` members according to each child group's own strategy
   * while propagating the `visited` cycle guard.
   */
  rankGroupForExpansion(
    group: RoutingGroup,
    req: GenerationRequest,
    pool: AccountPool,
    now: number,
    mutateState: boolean,
    visited: Set<string>,
  ): readonly ModelEndpoint[] {
    return this.planInternal(group, req, pool, now, mutateState, visited).candidates;
  }

  private planInternal(
    group: RoutingGroup,
    req: GenerationRequest,
    pool: AccountPool,
    now: number,
    mutateState: boolean,
    visited?: Set<string>,
  ): StrategySelection {
    const decisionSteps: string[] = [];
    const role = req.routingRole ?? "main";
    const permits = (id: string) => group.memberRoles?.[id]?.includes(role) !== false;
    const signals = analyzeRequestSignals(req);

    // Record nested group / auto model expansion details for UI explainability.
    const nestedRefs = group.endpointIds.filter(
      (id) => pool.hasGroupReference(id) || id.trim().toLowerCase().startsWith("auto/"),
    );

    const { healthy: rawHealthy, coolingDown: rawCoolingDown } = pool.partitionGroupEndpoints(
      group.id,
      now,
      {
        ...(visited !== undefined ? { visited } : {}),
        context: {
          request: req,
          planner: this,
          mutateState,
          now,
        },
      },
    );

    const totalExpanded = rawHealthy.length + rawCoolingDown.length;
    if (nestedRefs.length > 0) {
      decisionSteps.push(
        `Expanded group "${group.id}" (${group.strategy}) via [${nestedRefs.join(", ")}] -> ${totalExpanded} enabled endpoint(s)`,
      );
    } else {
      decisionSteps.push(
        `Resolved group "${group.id}" (${group.strategy}) -> ${totalExpanded} enabled endpoint(s)`,
      );
    }

    if (totalExpanded === 0) {
      decisionSteps.push(`No enabled endpoints found in "${group.id}"`);
      return {
        candidates: [],
        reason: `group:${group.id}:empty`,
        decisionSteps,
      };
    }

    if (rawCoolingDown.length > 0) {
      const skippedDesc = rawCoolingDown
        .map((ep) => {
          const remSec = Math.ceil((pool.getHealth(ep.id, now)?.cooldownRemainingMs ?? 0) / 1000);
          return `${ep.id} (${remSec}s cooldown)`;
        })
        .join(", ");
      decisionSteps.push(`Filtered cooling-down endpoints: ${skippedDesc}`);
    }

    // Filter out budget-exhausted endpoints.
    const withinBudgetHealthy: ModelEndpoint[] = [];
    const budgetExhaustedHealthy: ModelEndpoint[] = [];
    for (const ep of rawHealthy) {
      const estUsd = estimateRequestReservationUsd(ep, req, signals.estimatedInputTokens);
      const exhaustion = pool.describeBudgetExhaustion(ep.id, estUsd, now);
      if (exhaustion) {
        budgetExhaustedHealthy.push(ep);
        decisionSteps.push(`Skipped ${ep.id}: ${exhaustion}`);
      } else {
        withinBudgetHealthy.push(ep);
      }
    }

    const withinBudgetCooling: ModelEndpoint[] = [];
    const budgetExhaustedCooling: ModelEndpoint[] = [];
    for (const ep of rawCoolingDown) {
      const estUsd = estimateRequestReservationUsd(ep, req, signals.estimatedInputTokens);
      const exhaustion = pool.describeBudgetExhaustion(ep.id, estUsd, now);
      if (exhaustion) {
        budgetExhaustedCooling.push(ep);
      } else {
        withinBudgetCooling.push(ep);
      }
    }

    let healthy = withinBudgetHealthy;
    let coolingDown = withinBudgetCooling;

    if (healthy.length === 0 && coolingDown.length === 0) {
      if (pool.budgetHardBlock) {
        decisionSteps.push(
          `Blocked route "${group.id}": all candidate endpoints exceeded USD budget caps (budgetHardBlock=true)`,
        );
        return {
          candidates: [],
          reason: `group:${group.id}:budget_exhausted`,
          decisionSteps,
          complexity: signals.complexity,
        };
      }
      healthy = budgetExhaustedHealthy;
      coolingDown = budgetExhaustedCooling;
      decisionSteps.push(
        `All endpoints exceeded USD budget caps; allowing soft fallback because budgetHardBlock=false`,
      );
    }

    const primaryPool = healthy.length > 0 ? healthy : coolingDown;
    const secondaryPool = healthy.length > 0 ? coolingDown : [];
    if (healthy.length === 0 && coolingDown.length > 0) {
      decisionSteps.push(
        `All within-budget endpoints are cooling down; falling back to earliest-recovering node ${coolingDown[0]!.id}`,
      );
    }

    // Base strategy ordering over primaryPool
    const base = this.rankByStrategy(
      group,
      req,
      signals,
      primaryPool,
      secondaryPool,
      pool,
      now,
      mutateState,
      decisionSteps,
    );

    let activeCandidates = base.candidates;
    let activeReason = base.reason;
    let hasManualPinHit = false;

    // 1. Declarative Condition Rule override (if an enabled rule matches healthy/within-budget target(s))
    if (group.rules && group.rules.length > 0) {
      for (const rule of group.rules) {
        if (!matchesRoutingRule(rule, group.id, req, signals, now)) continue;

        const targetRefs: string[] = [
          ...(rule.targetEndpointId ? [rule.targetEndpointId] : []),
          ...(rule.fallbackTargets ?? []),
        ];

        const promoted: ModelEndpoint[] = [];
        const promotedIds = new Set<string>();
        const expandVisited = new Set(visited);
        expandVisited.add(group.id);

        for (const ref of targetRefs) {
          if (!permits(ref)) continue;
          const inPrimary = primaryPool.find((ep) => ep.id === ref);
          if (inPrimary && !promotedIds.has(inPrimary.id)) {
            promotedIds.add(inPrimary.id);
            promoted.push(inPrimary);
            continue;
          }

          const expanded = pool.resolveTargetReference(ref, expandVisited, {
            request: req,
            planner: this,
            mutateState: false,
            now,
          });
          for (const ep of expanded) {
            if (!permits(ep.id) || promotedIds.has(ep.id)) continue;
            if (!pool.isHealthy(ep.id, now)) continue;
            const estUsd = estimateRequestReservationUsd(ep, req, signals.estimatedInputTokens);
            if (pool.budgetHardBlock && pool.isBudgetExhausted(ep.id, estUsd, now)) continue;
            promotedIds.add(ep.id);
            promoted.push(ep);
          }
        }

        if (promoted.length > 0) {
          const firstTarget = promoted[0]!;
          const rest = activeCandidates.filter((ep) => !promotedIds.has(ep.id));
          const ruleLabel = rule.condition ?? rule.label ?? rule.id;
          decisionSteps.push(
            `Matched condition rule "${rule.id}" (${ruleLabel}) -> promoted ${promoted.map((e) => e.id).join(", ")} to front`,
          );
          if (rule.effortOverride !== undefined) {
            decisionSteps.push(
              `Rule "${rule.id}" applied reasoningEffort override -> "${rule.effortOverride}"`,
            );
          }
          return {
            candidates: [...promoted, ...rest],
            reason: `rule:${ruleLabel}->${firstTarget.id}`,
            decisionSteps,
            complexity: signals.complexity,
            matchedRuleId: rule.id,
            ...(rule.effortOverride !== undefined ? { effortOverride: rule.effortOverride } : {}),
          };
        }

        // Rule matched ONLY for effortOverride (without endpoint promotion or targets unavailable)
        if (targetRefs.length === 0 && rule.effortOverride !== undefined) {
          decisionSteps.push(
            `Matched rule "${rule.id}" -> applied reasoningEffort override "${rule.effortOverride}"`,
          );
          return {
            ...base,
            decisionSteps,
            matchedRuleId: rule.id,
            effortOverride: rule.effortOverride,
          };
        }

        decisionSteps.push(
          `Condition rule "${rule.id}" matched request, but target [${targetRefs.join(", ")}] is unavailable`,
        );
      }
    }

    // 2. 1-Click Manual Group Pin (`group.pinnedEndpointId`)
    if (group.pinnedEndpointId && permits(group.pinnedEndpointId)) {
      const expandVisited = new Set(visited);
      expandVisited.add(group.id);
      const pinnedExpanded = pool.resolveTargetReference(group.pinnedEndpointId, expandVisited, {
        request: req,
        planner: this,
        mutateState: false,
        now,
      });
      const healthyPinned: ModelEndpoint[] = [];
      const pinnedIds = new Set<string>();
      for (const ep of pinnedExpanded) {
        if (!permits(ep.id) || pinnedIds.has(ep.id)) continue;
        const inPrimary = primaryPool.find((p) => p.id === ep.id);
        const estUsd = estimateRequestReservationUsd(ep, req, signals.estimatedInputTokens);
        const okBudget = !pool.budgetHardBlock || !pool.isBudgetExhausted(ep.id, estUsd, now);
        if (inPrimary || (pool.isHealthy(ep.id, now) && okBudget)) {
          pinnedIds.add(ep.id);
          healthyPinned.push(inPrimary ?? ep);
        }
      }

      if (healthyPinned.length > 0) {
        const topPinned = healthyPinned[0]!;
        const rest = activeCandidates.filter((ep) => !pinnedIds.has(ep.id));
        activeCandidates = [...healthyPinned, ...rest];
        activeReason =
          group.strategy === "manual"
            ? `manual:pin:${topPinned.id}`
            : `pinned:${topPinned.id}(${base.reason})`;
        hasManualPinHit = true;
        decisionSteps.push(
          `Applied manual pin "${group.pinnedEndpointId}" -> ranked ${topPinned.id} #1 with ${rest.length} automatic fallback(s)`,
        );
      } else {
        decisionSteps.push(
          `Manual pin "${group.pinnedEndpointId}" is unavailable; falling back to ${activeCandidates[0]?.id ?? "none"}`,
        );
      }
    }

    // 3. Session Prompt-Cache Sticky Affinity (preserves warm KV prefix cache across turns when not manually pinned)
    if (!hasManualPinHit && group.cacheAffinityEnabled === true) {
      const sessionKey = req.promptCacheKey ?? req.metadata?.["sessionId"];
      if (sessionKey) {
        const stickyId = pool.getSessionAffinity(sessionKey, now);
        if (stickyId) {
          const stickyTarget = primaryPool.find((ep) => ep.id === stickyId);
          if (stickyTarget) {
            const rest = activeCandidates.filter((ep) => ep.id !== stickyTarget.id);
            decisionSteps.push(
              `KV prompt-cache affinity hit for session "${sessionKey}" -> kept ${stickyTarget.id} at #1`,
            );
            return {
              ...base,
              candidates: [stickyTarget, ...rest],
              reason: `cache-affinity:${stickyTarget.id}(${activeReason})`,
              decisionSteps,
              cacheAffinityHit: true,
            };
          }
        }
      }
    }

    return {
      ...base,
      candidates: activeCandidates,
      reason: activeReason,
      decisionSteps,
    };
  }

  private rankByStrategy(
    group: RoutingGroup,
    req: GenerationRequest,
    signals: RequestSignalProfile,
    primaryPool: readonly ModelEndpoint[],
    secondaryPool: readonly ModelEndpoint[],
    pool: AccountPool,
    now: number,
    mutateState: boolean,
    decisionSteps: string[],
  ): StrategySelection {
    switch (group.strategy) {
      case "smart": {
        const { complexity } = signals;
        const preferredOrder = COMPLEXITY_TIER_PREFERENCE[complexity.level];
        const tierRank = (ep: ModelEndpoint): number => {
          const idx = preferredOrder.indexOf(endpointTier(ep));
          return idx === -1 ? preferredOrder.length : idx;
        };

        const soonestResetKey = (ep: ModelEndpoint): number => {
          if (endpointBilling(ep) !== "subscription" && endpointBilling(ep) !== "included") {
            return Number.POSITIVE_INFINITY;
          }
          const h = pool.getHealth(ep.id, now);
          const used = h?.quota5hUsedPct ?? ep.quotaUsedPct ?? 0;
          if (used >= 98) return Number.POSITIVE_INFINITY;
          const resetAt = h?.quotaResetAt ?? ep.quotaResetAt;
          return resetAt !== undefined && resetAt > now ? resetAt : Number.POSITIVE_INFINITY;
        };

        const ordered = [...primaryPool].sort((a, b) => {
          const tierDiff = tierRank(a) - tierRank(b);
          if (tierDiff !== 0) return tierDiff;
          // Among healthy subscriptions of equal tier, consume the window renewing soonest first
          const ra = soonestResetKey(a);
          const rb = soonestResetKey(b);
          if (ra !== rb) return ra - rb;
          const prioDiff = endpointPriority(a) - endpointPriority(b);
          if (prioDiff !== 0) return prioDiff;
          const ha = pool.getHealth(a.id, now);
          const hb = pool.getHealth(b.id, now);
          return (ha?.totalRequests ?? 0) - (hb?.totalRequests ?? 0);
        });

        const top = ordered[0]!;
        decisionSteps.push(
          `Classified complexity as "${complexity.level}" (score=${complexity.score}) -> strategy "smart" selected ${top.id} (tier=${endpointTier(top)})`,
        );

        return {
          candidates: [...ordered, ...secondaryPool],
          reason: `smart:${complexity.level}(score=${complexity.score})`,
          complexity,
        };
      }

      case "fastest": {
        const latencyScore = (ep: ModelEndpoint): number => {
          const h = pool.getHealth(ep.id, now);
          const ttft = h?.avgTtftMs ?? h?.lastLatencyMs ?? TIER_LATENCY_HINT_MS[endpointTier(ep)];
          const tpsBonus = h?.avgTps !== undefined && h.avgTps > 0 ? 1200 / h.avgTps : 40;
          return ttft + tpsBonus;
        };

        const ordered = [...primaryPool].sort((a, b) => {
          const diff = latencyScore(a) - latencyScore(b);
          if (Math.abs(diff) > 5) return diff;
          return endpointPriority(a) - endpointPriority(b);
        });

        // 1-in-5 (`probeCounter % 5 === 0`) exploration promotion for unmeasured endpoints (`totalRequests === 0`)
        // so newly added balanced/flagship seats are never permanently starved by tier hints.
        const nextCounter = (this.fastestProbeCounts.get(group.id) ?? 0) + 1;
        if (mutateState) {
          this.fastestProbeCounts.set(group.id, nextCounter);
        }

        const unmeasured = primaryPool.filter((ep) => {
          const h = pool.getHealth(ep.id, now);
          return (
            (h?.totalRequests ?? 0) === 0 &&
            h?.avgTtftMs === undefined &&
            h?.lastLatencyMs === undefined
          );
        });

        if (unmeasured.length > 0 && nextCounter % 5 === 0) {
          const probeSlot = Math.floor(nextCounter / 5 - 1) % unmeasured.length;
          const probeTarget = unmeasured[probeSlot]!;
          const rest = ordered.filter((ep) => ep.id !== probeTarget.id);
          decisionSteps.push(
            `Strategy "fastest" 1-in-5 exploration probe (#${nextCounter}) promoted unmeasured endpoint ${probeTarget.id}`,
          );
          return {
            candidates: [probeTarget, ...rest, ...secondaryPool],
            reason: `fastest:probe:${probeTarget.id}`,
            complexity: signals.complexity,
          };
        }

        const top = ordered[0]!;
        const approxMs = Math.round(latencyScore(top));
        decisionSteps.push(
          `Strategy "fastest" ranked ${top.id} #1 (~${approxMs}ms composite latency)`,
        );
        return {
          candidates: [...ordered, ...secondaryPool],
          reason: `fastest:${top.id}(~${approxMs}ms)`,
          complexity: signals.complexity,
        };
      }

      case "cheapest": {
        const ordered = [...primaryPool].sort((a, b) => {
          const costDiff = estimateEndpointCost(a) - estimateEndpointCost(b);
          if (Math.abs(costDiff) > 0.001) return costDiff;
          return endpointPriority(a) - endpointPriority(b);
        });
        const top = ordered[0]!;
        const topCost = estimateEndpointCost(top);
        decisionSteps.push(
          `Strategy "cheapest" ranked ${top.id} #1 ($${topCost.toFixed(2)}/1M blended)`,
        );
        return {
          candidates: [...ordered, ...secondaryPool],
          reason: `cheapest:${top.id}($${topCost.toFixed(2)}/1M)`,
          complexity: signals.complexity,
        };
      }

      case "orchestrator": {
        const tierOrder: Readonly<Record<EndpointTier, number>> = {
          flagship: 0,
          balanced: 1,
          fast: 2,
        };
        const fastOrder: Readonly<Record<EndpointTier, number>> = {
          fast: 0,
          balanced: 1,
          flagship: 2,
        };
        const planner =
          (group.orchestratorEndpointId
            ? primaryPool.find((ep) => ep.id === group.orchestratorEndpointId)
            : undefined) ??
          [...primaryPool].sort(
            (a, b) =>
              tierOrder[endpointTier(a)] - tierOrder[endpointTier(b)] ||
              endpointPriority(a) - endpointPriority(b),
          )[0]!;
        const executorPool = primaryPool.filter((ep) => ep.id !== planner.id);
        const executor =
          (group.executorEndpointId
            ? primaryPool.find((ep) => ep.id === group.executorEndpointId)
            : undefined) ??
          (executorPool.length > 0
            ? [...executorPool].sort(
                (a, b) =>
                  fastOrder[endpointTier(a)] - fastOrder[endpointTier(b)] ||
                  estimateEndpointCost(a) - estimateEndpointCost(b) ||
                  endpointPriority(a) - endpointPriority(b),
              )[0]!
            : planner);

        const roleHint = req.routingRole === "coordinator" ? "planner"
          : req.routingRole === "worker" ? "worker" : req.metadata?.["role"]?.trim().toLowerCase();
        const preferExecutor =
          roleHint === "executor" ||
          roleHint === "worker" ||
          signals.isSubagent ||
          signals.isCompaction ||
          (roleHint !== "orchestrator" &&
            roleHint !== "planner" &&
            signals.complexity.level === "simple");

        const lead = preferExecutor ? executor : planner;
        const backup = preferExecutor ? planner : executor;
        const rest = primaryPool.filter((ep) => ep.id !== lead.id && ep.id !== backup.id);
        const ordered =
          lead.id === backup.id ? [lead, ...rest] : [lead, backup, ...rest];

        decisionSteps.push(
          preferExecutor
            ? `Strategy "orchestrator" dispatched execution/aux turn to executor ${lead.id} (planner fallback: ${backup.id})`
            : `Strategy "orchestrator" dispatched planning/complex turn to planner ${lead.id} (executor fallback: ${backup.id})`,
        );
        return {
          candidates: [...ordered, ...secondaryPool],
          reason: preferExecutor
            ? `orchestrator:executor(${lead.id})`
            : `orchestrator:planner(${lead.id})`,
          complexity: signals.complexity,
        };
      }

      case "free-cheap": {
        // Strictly free/local -> subscription/included -> metered payg sorted by lowest estimateEndpointCost.
        const ordered = [...primaryPool].sort((a, b) => {
          const billDiff = BILLING_RANK[endpointBilling(a)] - BILLING_RANK[endpointBilling(b)];
          if (billDiff !== 0) return billDiff;
          const costDiff = estimateEndpointCost(a) - estimateEndpointCost(b);
          if (Math.abs(costDiff) > 0.001) return costDiff;
          const prioDiff = endpointPriority(a) - endpointPriority(b);
          if (prioDiff !== 0) return prioDiff;
          const ha = pool.getHealth(a.id, now);
          const hb = pool.getHealth(b.id, now);
          return (ha?.totalRequests ?? 0) - (hb?.totalRequests ?? 0);
        });
        const top = ordered[0]!;
        const topCost = estimateEndpointCost(top);
        decisionSteps.push(
          `Strategy "free-cheap" ranked ${top.id} #1 (billing=${endpointBilling(top)}, $${topCost.toFixed(2)}/1M)`,
        );
        return {
          candidates: [...ordered, ...secondaryPool],
          reason: `free-cheap:${top.id}(${endpointBilling(top)},$${topCost.toFixed(2)}/1M)`,
          complexity: signals.complexity,
        };
      }

      case "context-fit": {
        const neededTokens = Math.ceil(
          signals.estimatedInputTokens * 1.25 + (req.maxOutputTokens ?? 4_096),
        );
        const ordered = [...primaryPool].sort((a, b) => {
          const winA = resolveEndpointContextWindow(a);
          const winB = resolveEndpointContextWindow(b);
          const fitsA = winA >= neededTokens ? 0 : 1;
          const fitsB = winB >= neededTokens ? 0 : 1;
          if (fitsA !== fitsB) return fitsA - fitsB;
          if (fitsA === 1) {
            return winB - winA;
          }
          if (neededTokens >= 96_000 && winA !== winB) {
            return winB - winA;
          }
          const prioDiff = endpointPriority(a) - endpointPriority(b);
          if (prioDiff !== 0) return prioDiff;
          return winA - winB;
        });
        const top = ordered[0]!;
        const topWin = resolveEndpointContextWindow(top);
        decisionSteps.push(
          `Strategy "context-fit" estimated ~${neededTokens} tokens needed -> selected ${top.id} (window=${topWin})`,
        );
        return {
          candidates: [...ordered, ...secondaryPool],
          reason: `context-fit:${top.id}(need~${neededTokens},win=${topWin})`,
          complexity: signals.complexity,
        };
      }

      case "drain": {
        const isQuotaExhausted = (ep: ModelEndpoint): boolean => {
          const h = pool.getHealth(ep.id, now);
          return (
            h?.quotaExhaustedUntil !== undefined ||
            (h?.quota5hUsedPct ?? ep.quotaUsedPct ?? 0) >= 99
          );
        };

        const indexMap = new Map(primaryPool.map((ep, idx) => [ep.id, idx]));
        const baseOrdered = [...primaryPool].sort((a, b) => {
          const exhaustedA = isQuotaExhausted(a) ? 1 : 0;
          const exhaustedB = isQuotaExhausted(b) ? 1 : 0;
          if (exhaustedA !== exhaustedB) return exhaustedA - exhaustedB;
          const billDiff = BILLING_RANK[endpointBilling(a)] - BILLING_RANK[endpointBilling(b)];
          if (billDiff !== 0) return billDiff;
          const ha = pool.getHealth(a.id, now);
          const hb = pool.getHealth(b.id, now);
          const ra =
            ha?.quotaResetAt && ha.quotaResetAt > now
              ? ha.quotaResetAt
              : a.quotaResetAt && a.quotaResetAt > now
                ? a.quotaResetAt
                : Number.POSITIVE_INFINITY;
          const rb =
            hb?.quotaResetAt && hb.quotaResetAt > now
              ? hb.quotaResetAt
              : b.quotaResetAt && b.quotaResetAt > now
                ? b.quotaResetAt
                : Number.POSITIVE_INFINITY;
          if (ra !== rb) return ra - rb;
          const prioDiff = endpointPriority(a) - endpointPriority(b);
          if (prioDiff !== 0) return prioDiff;
          return (indexMap.get(a.id) ?? 0) - (indexMap.get(b.id) ?? 0);
        });

        let ordered = baseOrdered;
        const bestTop = baseOrdered[0]!;
        const stickyId = this.stickyDrainSeats.get(group.id);
        if (stickyId) {
          const stickyEp = primaryPool.find((ep) => ep.id === stickyId);
          if (
            stickyEp &&
            !isQuotaExhausted(stickyEp) &&
            BILLING_RANK[endpointBilling(stickyEp)] <= BILLING_RANK[endpointBilling(bestTop)]
          ) {
            ordered = [stickyEp, ...baseOrdered.filter((ep) => ep.id !== stickyEp.id)];
          }
        }

        const top = ordered[0]!;
        if (mutateState) {
          this.stickyDrainSeats.set(group.id, top.id);
        }
        decisionSteps.push(
          `Strategy "drain" pinned sticky seat ${top.id} (billing=${endpointBilling(top)}) until window exhaustion`,
        );
        return {
          candidates: [...ordered, ...secondaryPool],
          reason: `drain:${top.id}(${endpointBilling(top)})`,
          complexity: signals.complexity,
        };
      }

      case "pace": {
        const allowancePerHour = (ep: ModelEndpoint): number => {
          const h = pool.getHealth(ep.id, now);
          if (h?.quotaExhaustedUntil !== undefined) return -1;
          const used5h = h?.quota5hUsedPct ?? ep.quotaUsedPct ?? 0;
          const usedWeek = h?.quotaWeekUsedPct ?? ep.quotaWeekUsedPct ?? 0;
          const effectiveUsed = Math.max(used5h, usedWeek * 0.85);
          const remainingPct = Math.max(0, 100 - effectiveUsed);
          if (remainingPct <= 0) return 0;
          const resetAt = h?.quotaResetAt ?? ep.quotaResetAt;
          const hoursLeft =
            resetAt !== undefined && resetAt > now
              ? Math.max(0.25, (resetAt - now) / 3_600_000)
              : 5.0;
          return remainingPct / hoursLeft;
        };

        const ordered = [...primaryPool].sort((a, b) => {
          const billDiff = BILLING_RANK[endpointBilling(a)] - BILLING_RANK[endpointBilling(b)];
          if (billDiff !== 0) return billDiff;
          const paceDiff = allowancePerHour(b) - allowancePerHour(a);
          if (Math.abs(paceDiff) > 0.25) return paceDiff;
          const prioDiff = endpointPriority(a) - endpointPriority(b);
          if (prioDiff !== 0) return prioDiff;
          const ha = pool.getHealth(a.id, now);
          const hb = pool.getHealth(b.id, now);
          return (ha?.activeRequests ?? 0) - (hb?.activeRequests ?? 0);
        });
        const top = ordered[0]!;
        const topAllowance = allowancePerHour(top);
        decisionSteps.push(
          `Strategy "pace" ranked ${top.id} #1 (${topAllowance.toFixed(1)}%/h quota allowance)`,
        );
        return {
          candidates: [...ordered, ...secondaryPool],
          reason: `pace:${top.id}(${topAllowance.toFixed(1)}%/h)`,
          complexity: signals.complexity,
        };
      }

      case "pace-drain": {
        // Hybrid pace-drain: paces subscription seats early in the window, and switches to
        // sticky drain for seats whose renewal window is within 75 minutes with remaining surplus.
        const seatMetrics = (
          ep: ModelEndpoint,
        ): {
          readonly exhausted: boolean;
          readonly expiringSurplus: boolean;
          readonly hoursLeft: number;
          readonly allowancePerHour: number;
        } => {
          const h = pool.getHealth(ep.id, now);
          const used5h = h?.quota5hUsedPct ?? ep.quotaUsedPct ?? 0;
          const usedWeek = h?.quotaWeekUsedPct ?? ep.quotaWeekUsedPct ?? 0;
          const exhausted = h?.quotaExhaustedUntil !== undefined || used5h >= 99;
          const effectiveUsed = Math.max(used5h, usedWeek * 0.85);
          const remainingPct = exhausted ? 0 : Math.max(0, 100 - effectiveUsed);
          const resetAt = h?.quotaResetAt ?? ep.quotaResetAt;
          const hoursLeft =
            resetAt !== undefined && resetAt > now
              ? Math.max(0.1, (resetAt - now) / 3_600_000)
              : 5.0;
          const isSub =
            endpointBilling(ep) === "subscription" || endpointBilling(ep) === "included";
          const expiringSurplus =
            isSub &&
            !exhausted &&
            resetAt !== undefined &&
            resetAt > now &&
            hoursLeft <= 1.25 &&
            remainingPct >= 5;
          return {
            exhausted,
            expiringSurplus,
            hoursLeft,
            allowancePerHour: remainingPct / hoursLeft,
          };
        };

        const ordered = [...primaryPool].sort((a, b) => {
          const ma = seatMetrics(a);
          const mb = seatMetrics(b);
          if (ma.exhausted !== mb.exhausted) return ma.exhausted ? 1 : -1;
          const billDiff = BILLING_RANK[endpointBilling(a)] - BILLING_RANK[endpointBilling(b)];
          if (billDiff !== 0) return billDiff;
          // Drain expiring surplus seats before renewal
          if (ma.expiringSurplus !== mb.expiringSurplus) {
            return ma.expiringSurplus ? -1 : 1;
          }
          if (ma.expiringSurplus && mb.expiringSurplus && Math.abs(ma.hoursLeft - mb.hoursLeft) > 0.01) {
            return ma.hoursLeft - mb.hoursLeft;
          }
          const paceDiff = mb.allowancePerHour - ma.allowancePerHour;
          if (Math.abs(paceDiff) > 0.25) return paceDiff;
          return endpointPriority(a) - endpointPriority(b);
        });

        let finalOrdered = ordered;
        const best = ordered[0]!;
        const bestMetrics = seatMetrics(best);
        const stickyId = this.stickyDrainSeats.get(group.id);
        if (stickyId && bestMetrics.expiringSurplus) {
          const stickyEp = primaryPool.find((ep) => ep.id === stickyId);
          if (stickyEp && seatMetrics(stickyEp).expiringSurplus) {
            finalOrdered = [stickyEp, ...ordered.filter((ep) => ep.id !== stickyEp.id)];
          }
        }

        const top = finalOrdered[0]!;
        const topMetrics = seatMetrics(top);
        if (mutateState) {
          if (topMetrics.expiringSurplus) {
            this.stickyDrainSeats.set(group.id, top.id);
          } else {
            this.stickyDrainSeats.delete(group.id);
          }
        }
        const phase = topMetrics.expiringSurplus ? "drain" : "pace";
        decisionSteps.push(
          `Strategy "pace-drain" (${phase} phase) ranked ${top.id} #1 (${topMetrics.allowancePerHour.toFixed(1)}%/h)`,
        );
        return {
          candidates: [...finalOrdered, ...secondaryPool],
          reason: `pace-drain:${phase}:${top.id}(${topMetrics.allowancePerHour.toFixed(1)}%/h)`,
          complexity: signals.complexity,
        };
      }

      case "manual": {
        const hasNestedGroups = group.endpointIds.some((id) => pool.hasGroupReference(id));
        const indexMap = new Map(primaryPool.map((ep, idx) => [ep.id, idx]));
        const ordered = hasNestedGroups
          ? [...primaryPool]
          : [...primaryPool].sort((a, b) => {
              const prioDiff = endpointPriority(a) - endpointPriority(b);
              if (prioDiff !== 0) return prioDiff;
              return (indexMap.get(a.id) ?? 0) - (indexMap.get(b.id) ?? 0);
            });
        decisionSteps.push(
          `Strategy "manual" prepared fallback order starting with ${ordered[0]!.id}`,
        );
        return {
          candidates: [...ordered, ...secondaryPool],
          reason: `manual:fallback:${ordered[0]!.id}`,
        };
      }

      case "sequential": {
        const hasNestedGroups = group.endpointIds.some((id) => pool.hasGroupReference(id));
        const indexMap = new Map(primaryPool.map((ep, idx) => [ep.id, idx]));
        const ordered = hasNestedGroups
          ? [...primaryPool]
          : [...primaryPool].sort((a, b) => {
              const prioDiff = endpointPriority(a) - endpointPriority(b);
              if (prioDiff !== 0) return prioDiff;
              return (indexMap.get(a.id) ?? 0) - (indexMap.get(b.id) ?? 0);
            });
        decisionSteps.push(
          hasNestedGroups
            ? `Strategy "sequential" preserved nested group strategy rank order starting with ${ordered[0]!.id}`
            : `Strategy "sequential" ordered candidates by priority starting with ${ordered[0]!.id}`,
        );
        return {
          candidates: [...ordered, ...secondaryPool],
          reason: "sequential:priority",
        };
      }

      case "round-robin": {
        const slotCounter = this.rrSlots.get(group.id) ?? 0;
        const start = slotCounter % primaryPool.length;
        if (mutateState) {
          this.rrSlots.set(group.id, slotCounter + 1);
        }
        const ordered = [
          ...primaryPool.slice(start),
          ...primaryPool.slice(0, start),
        ];
        decisionSteps.push(
          `Strategy "round-robin" selected slot ${start} -> ${ordered[0]!.id}`,
        );
        return {
          candidates: [...ordered, ...secondaryPool],
          reason: `round-robin:slot=${start}`,
        };
      }

      case "least-used": {
        const ordered = [...primaryPool].sort((a, b) => {
          const ha = pool.getHealth(a.id, now);
          const hb = pool.getHealth(b.id, now);
          const activeDiff = (ha?.activeRequests ?? 0) - (hb?.activeRequests ?? 0);
          if (activeDiff !== 0) return activeDiff;
          const totalDiff = (ha?.totalRequests ?? 0) - (hb?.totalRequests ?? 0);
          if (totalDiff !== 0) return totalDiff;
          const prioDiff = endpointPriority(a) - endpointPriority(b);
          if (prioDiff !== 0) return prioDiff;
          return (ha?.lastUsedAt ?? 0) - (hb?.lastUsedAt ?? 0);
        });
        decisionSteps.push(
          `Strategy "least-used" selected lowest-load endpoint ${ordered[0]!.id}`,
        );
        return {
          candidates: [...ordered, ...secondaryPool],
          reason: "least-used",
        };
      }

      case "free-first": {
        const ordered = [...primaryPool].sort((a, b) => {
          const billingDiff =
            BILLING_RANK[endpointBilling(a)] - BILLING_RANK[endpointBilling(b)];
          if (billingDiff !== 0) return billingDiff;
          const prioDiff = endpointPriority(a) - endpointPriority(b);
          if (prioDiff !== 0) return prioDiff;
          const ha = pool.getHealth(a.id, now);
          const hb = pool.getHealth(b.id, now);
          return (ha?.totalRequests ?? 0) - (hb?.totalRequests ?? 0);
        });
        const top = ordered[0]!;
        decisionSteps.push(
          `Strategy "free-first" selected ${top.id} (billing=${endpointBilling(top)})`,
        );
        return {
          candidates: [...ordered, ...secondaryPool],
          reason: `free-first:${endpointBilling(top)}`,
        };
      }

      case "weighted": {
        const savedMap = this.swrrCurrentWeights.get(group.id);
        const workingMap = new Map<string, number>(savedMap ? savedMap.entries() : []);
        if (mutateState && !savedMap) {
          this.swrrCurrentWeights.set(group.id, workingMap);
        }

        let totalWeight = 0;
        let selected: ModelEndpoint = primaryPool[0]!;
        let bestScore = -Infinity;

        for (const ep of primaryPool) {
          const w = endpointWeight(ep);
          totalWeight += w;
          const nextWeight = (workingMap.get(ep.id) ?? 0) + w;
          workingMap.set(ep.id, nextWeight);
          if (nextWeight > bestScore) {
            bestScore = nextWeight;
            selected = ep;
          }
        }

        workingMap.set(selected.id, (workingMap.get(selected.id) ?? 0) - totalWeight);
        if (mutateState && savedMap) {
          for (const [k, v] of workingMap.entries()) {
            savedMap.set(k, v);
          }
        }

        const remaining = primaryPool
          .filter((ep) => ep.id !== selected.id)
          .sort((a, b) => {
            const weightDiff = endpointWeight(b) - endpointWeight(a);
            if (weightDiff !== 0) return weightDiff;
            return endpointPriority(a) - endpointPriority(b);
          });

        decisionSteps.push(
          `Strategy "weighted" SWRR selected ${selected.id} (weight=${endpointWeight(selected)})`,
        );
        return {
          candidates: [selected, ...remaining, ...secondaryPool],
          reason: `weighted:${selected.id}(w=${endpointWeight(selected)})`,
        };
      }
    }
  }

  /** Reset internal round-robin / weighted / probe / sticky-drain state for a group or all groups. */
  reset(groupId?: string): void {
    if (groupId !== undefined) {
      this.rrSlots.delete(groupId);
      this.swrrCurrentWeights.delete(groupId);
      this.fastestProbeCounts.delete(groupId);
      this.stickyDrainSeats.delete(groupId);
      return;
    }
    this.rrSlots.clear();
    this.swrrCurrentWeights.clear();
    this.fastestProbeCounts.clear();
    this.stickyDrainSeats.clear();
  }
}
