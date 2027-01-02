import type {
  PersistentReasoningMode,
  ReasoningEffort,
  RouteTelemetryBus,
  RoutingGroup,
  SmartRouter,
  TokenUsage as AiTokenUsage,
} from "@zenshi/ai";
import { createTokenUsage, EMPTY_USAGE } from "@zenshi/ai";
import {
  buildSessionContext,
  createExtractiveSummary,
  DEFAULT_KEEP_RECENT_TOKENS,
  runCompaction,
  SessionStore,
  type BranchInfo,
  type CompactionEntry,
  type CompactionSummarizer,
  type SessionTreeNode,
} from "@zenshi/session";
import {
  createLlmCompactionSummarizer,
  runAgentLoop,
  type AgentEvent,
  type AgentLoopConfig,
  type AgentRunSummary,
  type PromptImageInput,
  type StopGateContext,
  type StopGateDecision,
  type StreamGeneratorFn,
} from "./loop.js";
import type { OutputBudgetOptions } from "./output-budget.js";
import { createLocalTrustGuard, type ToolGuard } from "./policy.js";
import { buildStablePromptPrefix, type StablePromptPrefix } from "./prompt.js";
import {
  createToolRegistry,
  type CoreTool,
  type ToolExecutionContext,
  type ToolSchema,
} from "./tools/index.js";

/**
 * Listener subscribed to {@link ZenshiAgent} lifecycle & streaming events.
 */
export type AgentEventListener = (event: AgentEvent) => void | Promise<void>;

/**
 * Snapshot of pending mid-turn steering and follow-up queues.
 */
export interface QueuedTurnsSnapshot {
  readonly steering: readonly string[];
  readonly followUp: readonly string[];
}

/**
 * Optional behavior flags when queueing a mid-turn steering instruction.
 */
export interface SteerOptions {
  /** Abort only the currently streaming LLM call or in-flight tool batch so steering takes effect immediately. */
  readonly interrupt?: boolean;
  /** If the agent is idle (or finishes settling just before the steering message is consumed), automatically start a prompt run. */
  readonly wakeIfIdle?: boolean;
}

/**
 * Selector for cancelling a pending steering or follow-up turn.
 */
export interface CancelQueuedTurnTarget {
  readonly mode?: "steer" | "queue";
  readonly index?: number;
  readonly text?: string;
}

/**
 * Cumulative telemetry counters tracked across turns in a {@link ZenshiAgent}.
 */
export interface AgentSessionStats {
  readonly sessionId: string;
  readonly model: string;
  readonly turns: number;
  readonly toolCalls: number;
  readonly lastTtftMs?: number;
  readonly usage: AiTokenUsage;
  readonly cacheHitRatio: number;
  readonly prefixHash: string;
}

/**
 * Construction options for {@link ZenshiAgent}.
 */
export interface ZenshiAgentOptions {
  readonly cwd: string;
  readonly model: string;
  /** Backed by `@zenshi/ai` `SmartRouter` (or supply a custom `streamFn`). */
  readonly router?: SmartRouter;
  /** Custom streaming function override (takes precedence over `router` when set). */
  readonly streamFn?: StreamGeneratorFn;
  /** Existing `SessionStore` (defaults to a fresh in-memory store). */
  readonly session?: SessionStore;
  /** Optional static system prompt override (must remain static across turns). */
  readonly basePrompt?: string;
  /** Optional static project instructions included once in the frozen prefix. */
  readonly staticInstructions?: string;
  /** Pluggable extra tools registered alongside the 4 core primitives. */
  readonly extraTools?: readonly CoreTool[];
  /** Specialized/MCP tools kept out of prompt schemas until activated on demand. */
  readonly deferredTools?: readonly CoreTool[];
  /** Pluggable `ToolGuard` policy hook (defaults to `local-trust`). */
  readonly toolGuard?: ToolGuard;
  /** Output truncation budget overrides. */
  readonly outputBudget?: OutputBudgetOptions;
  readonly maxTurns?: number;
  readonly maxParallelToolConcurrency?: number;
  readonly maxOutputTokens?: number;
  readonly temperature?: number;
  readonly reasoningEffort?: ReasoningEffort;
  readonly persistentReasoning?: boolean;
  readonly persistentReasoningMode?: PersistentReasoningMode;
  readonly persistentReasoningDeadline?: string;
  readonly contextWindow?: number;
  readonly reserveTokens?: number;
  readonly keepRecentTokens?: number;
  readonly autoCompact?: boolean;
  readonly compactionSummarizer?: CompactionSummarizer;
  readonly onBeforeCompaction?: (info: {
    readonly reason: "manual" | "auto" | "overflow";
    readonly customInstructions?: string;
  }) =>
    | Promise<{ readonly blocked?: boolean; readonly customInstructions?: string } | void>
    | { readonly blocked?: boolean; readonly customInstructions?: string }
    | void;
  readonly onAfterCompaction?: (
    entry: CompactionEntry,
    info?: {
      readonly reason: "manual" | "auto" | "overflow";
      readonly keptEntryCount: number;
      readonly customInstructions?: string;
    },
  ) => Promise<string | undefined> | string | undefined;
  readonly onTransformContext?: AgentLoopConfig["onTransformContext"];
  readonly onBeforeTurn?: AgentLoopConfig["onBeforeTurn"];
  readonly onBeforeStep?: AgentLoopConfig["onBeforeStep"];
  readonly onAfterTurn?: AgentLoopConfig["onAfterTurn"];
  readonly onStopGate?: (ctx: StopGateContext) => Promise<StopGateDecision | void>;
  /**
   * Optional request-level metadata forwarded to `@zenshi/ai` `SmartRouter`
   * on every turn and compaction call (e.g. `isSubagent`, `role`, `parentSessionId`).
   */
  readonly requestMetadata?: Readonly<Record<string, string>>;
  readonly toolContextProvider?: (tc: {
    readonly id: string;
    readonly name: string;
    readonly args: Readonly<Record<string, unknown>>;
  }) =>
    | Partial<Pick<ToolExecutionContext, "envOverrides" | "isolateProcess" | "spawnBackgroundTask">>
    | undefined;
}

/**
 * Stateful, prefix-stable coding agent controller exposing steering/follow-up
 * queues, abort control, session tree branching/compaction, and live events.
 */
export class ZenshiAgent {
  readonly cwd: string;
  readonly session: SessionStore;
  readonly router?: SmartRouter;
  readonly telemetry?: RouteTelemetryBus;

  #model: string;
  readonly #streamFn: StreamGeneratorFn;
  readonly #basePrompt?: string;
  #staticInstructions?: string;
  readonly #extraTools: CoreTool[];
  readonly #deferredTools: CoreTool[];
  readonly #activatedDeferredNames = new Set<string>();
  readonly #toolGuard: ToolGuard;
  readonly #outputBudget?: OutputBudgetOptions;
  readonly #maxTurns?: number;
  readonly #maxParallelToolConcurrency?: number;
  readonly #maxOutputTokens?: number;
  readonly #temperature?: number;
  #reasoningEffort?: ReasoningEffort;
  #persistentReasoning: boolean;
  #persistentReasoningMode?: PersistentReasoningMode;
  #persistentReasoningDeadline?: string;
  #contextWindow?: number;
  readonly #reserveTokens?: number;
  readonly #keepRecentTokens?: number;
  readonly #autoCompact: boolean;
  readonly #compactionSummarizer?: CompactionSummarizer;
  readonly #onBeforeCompaction?: ZenshiAgentOptions["onBeforeCompaction"];
  readonly #onAfterCompaction?: ZenshiAgentOptions["onAfterCompaction"];
  readonly #onTransformContext?: AgentLoopConfig["onTransformContext"];
  readonly #onBeforeTurn?: AgentLoopConfig["onBeforeTurn"];
  readonly #onBeforeStep?: AgentLoopConfig["onBeforeStep"];
  readonly #onAfterTurn?: AgentLoopConfig["onAfterTurn"];
  readonly #onStopGate?: (ctx: StopGateContext) => Promise<StopGateDecision | void>;
  readonly #requestMetadata?: Readonly<Record<string, string>>;
  readonly #toolContextProvider?: ZenshiAgentOptions["toolContextProvider"];

  #stablePrefix: StablePromptPrefix;
  readonly #listeners = new Set<AgentEventListener>();
  readonly #steeringQueue: string[] = [];
  readonly #followUpQueue: string[] = [];
  #activeAbort: AbortController | null = null;
  #stepAbort: AbortController | null = null;
  #wakeIfIdlePending = false;
  #runningPromise: Promise<void> | null = null;

  #totalTurns = 0;
  #totalToolCalls = 0;
  #lastTtftMs?: number;
  #cumulativeUsage: AiTokenUsage = EMPTY_USAGE;

  constructor(options: ZenshiAgentOptions) {
    if (!options.streamFn && !options.router) {
      throw new Error("ZenshiAgent requires either 'router' or 'streamFn'.");
    }

    this.cwd = options.cwd;
    this.session = options.session ?? SessionStore.inMemory({ cwd: options.cwd });
    if (options.router) {
      this.router = options.router;
      this.telemetry = options.router.telemetry;
    }

    this.#model = options.model;
    this.#streamFn =
      options.streamFn ??
      ((req, opts) => options.router!.stream(req, opts?.signal ? { signal: opts.signal } : undefined));
    this.#basePrompt = options.basePrompt;
    this.#staticInstructions = options.staticInstructions;
    this.#extraTools = options.extraTools ? [...options.extraTools] : [];
    this.#deferredTools = options.deferredTools ? [...options.deferredTools] : [];
    this.#toolGuard = options.toolGuard ?? createLocalTrustGuard();
    this.#outputBudget = options.outputBudget;
    this.#maxTurns = options.maxTurns;
    this.#maxParallelToolConcurrency = options.maxParallelToolConcurrency;
    this.#maxOutputTokens = options.maxOutputTokens;
    this.#temperature = options.temperature;
    this.#reasoningEffort = options.reasoningEffort;
    this.#persistentReasoning = Boolean(options.persistentReasoning);
    this.#persistentReasoningMode = options.persistentReasoningMode;
    this.#persistentReasoningDeadline = options.persistentReasoningDeadline;
    this.#contextWindow = options.contextWindow;
    this.#reserveTokens = options.reserveTokens;
    this.#keepRecentTokens = options.keepRecentTokens;
    this.#autoCompact = options.autoCompact ?? true;
    this.#requestMetadata = options.requestMetadata;
    this.#compactionSummarizer =
      options.compactionSummarizer ??
      (options.router
        ? createLlmCompactionSummarizer(this.#streamFn, () => this.#model, () => ({
            ...(this.#requestMetadata ?? {}),
            workspace: this.cwd,
          }))
        : undefined);
    this.#onBeforeCompaction = options.onBeforeCompaction;
    this.#onAfterCompaction = options.onAfterCompaction;
    this.#onTransformContext = options.onTransformContext;
    this.#onBeforeTurn = options.onBeforeTurn;
    this.#onBeforeStep = options.onBeforeStep;
    this.#onAfterTurn = options.onAfterTurn;
    this.#onStopGate = options.onStopGate;
    this.#toolContextProvider = options.toolContextProvider;

    this.#stablePrefix = this.#computePrefix();
  }

  #computePrefix(): StablePromptPrefix {
    const registry = createToolRegistry(this.#extraTools);
    const schemas = Array.from(registry.values()).map((t) => t.schema);
    return buildStablePromptPrefix({
      ...(this.#basePrompt !== undefined ? { basePrompt: this.#basePrompt } : {}),
      cwd: this.cwd,
      platform: process.platform,
      ...(this.#staticInstructions !== undefined
        ? { staticInstructions: this.#staticInstructions }
        : {}),
      tools: schemas,
    });
  }

  /** Active model or routing group identifier. */
  get model(): string {
    return this.#model;
  }

  /** Active reasoning effort level for subsequent turns. */
  get reasoningEffort(): ReasoningEffort | undefined {
    return this.#reasoningEffort;
  }

  /** Update reasoning effort level dynamically between or during turns. */
  setReasoningEffort(effort: ReasoningEffort | undefined): void {
    this.#reasoningEffort = effort;
  }

  /** Whether persistent/continuous reasoning mode is active for subsequent turns. */
  get persistentReasoning(): boolean {
    return this.#persistentReasoning;
  }

  /** Enable or disable persistent/continuous reasoning dynamically. */
  setPersistentReasoning(enabled: boolean): void {
    this.#persistentReasoning = enabled;
  }

  /** Active persistent reasoning mode override (`"auto" | "hosted" | "client-clock"`). */
  get persistentReasoningMode(): PersistentReasoningMode | undefined {
    return this.#persistentReasoningMode;
  }

  /** Update persistent reasoning mode dynamically. */
  setPersistentReasoningMode(mode: PersistentReasoningMode | undefined): void {
    this.#persistentReasoningMode = mode;
  }

  /** Active persistent reasoning deadline string (e.g. `"24h"`). */
  get persistentReasoningDeadline(): string | undefined {
    return this.#persistentReasoningDeadline;
  }

  /** Update persistent reasoning deadline dynamically. */
  setPersistentReasoningDeadline(deadline: string | undefined): void {
    this.#persistentReasoningDeadline = deadline;
  }

  /** Frozen stable system prefix snapshot (byte-identical across turns). */
  get stablePrefix(): StablePromptPrefix {
    return this.#stablePrefix;
  }

  /** Whether a prompt run is currently in progress. */
  get isRunning(): boolean {
    return this.#runningPromise !== null;
  }

  /** Number of pending steering messages waiting for the next tool boundary. */
  get pendingSteeringCount(): number {
    return this.#steeringQueue.length;
  }

  /** Number of pending follow-up messages waiting for the current run to settle. */
  get pendingFollowUpCount(): number {
    return this.#followUpQueue.length;
  }

  /**
   * Register an additional extension tool dynamically (recomputes prefix cleanly
   * outside an active turn).
   */
  registerTool(tool: CoreTool): void {
    const existingIdx = this.#extraTools.findIndex((t) => t.schema.name === tool.schema.name);
    if (existingIdx >= 0) {
      this.#extraTools[existingIdx] = tool;
    } else {
      this.#extraTools.push(tool);
    }
    this.#stablePrefix = this.#computePrefix();
  }

  /** Refresh the prefix when a changed skill catalog is explicitly reloaded. */
  replaceStaticInstructions(instructions: string): void {
    if (instructions === (this.#staticInstructions ?? "")) return;
    this.#staticInstructions = instructions;
    this.#stablePrefix = this.#computePrefix();
  }

  /** Replace only registrations still owned by the previous extension snapshot. */
  replaceExtensionTools(previous: readonly CoreTool[], next: readonly CoreTool[], deferred: readonly CoreTool[] = []): void {
    const owned = new Set(previous);
    const retained = this.#extraTools.filter((tool) => !owned.has(tool));
    const retainedDeferred = this.#deferredTools.filter((tool) => !owned.has(tool));
    const reserved = new Set(createToolRegistry(retained).keys());
    for (const tool of retainedDeferred) reserved.add(tool.schema.name);
    this.#extraTools.splice(0, this.#extraTools.length, ...retained,
      ...next.filter((tool) => !reserved.has(tool.schema.name)));
    this.#deferredTools.splice(0, this.#deferredTools.length, ...retainedDeferred,
      ...deferred.filter((tool) => !reserved.has(tool.schema.name)));
    const available = new Set(this.#deferredTools.map((tool) => tool.schema.name));
    for (const name of this.#activatedDeferredNames) {
      if (!available.has(name)) this.#activatedDeferredNames.delete(name);
    }
    this.#stablePrefix = this.#computePrefix();
  }

  /**
   * Register or update a deferred on-demand tool without mutating the frozen system prefix.
   */
  registerDeferredTool(tool: CoreTool): void {
    const existingIdx = this.#deferredTools.findIndex((t) => t.schema.name === tool.schema.name);
    if (existingIdx >= 0) {
      this.#deferredTools[existingIdx] = tool;
    } else {
      this.#deferredTools.push(tool);
    }
  }

  /**
   * Activate matching deferred tools so their full JSON schemas are included in LLM requests
   * after the KV-cached core tool prefix.
   */
  activateTools(names: readonly string[]): readonly string[] {
    const deferredSet = new Set(this.#deferredTools.map((t) => t.schema.name));
    const newlyActivated: string[] = [];
    for (const name of names) {
      if (deferredSet.has(name) && !this.#activatedDeferredNames.has(name)) {
        this.#activatedDeferredNames.add(name);
        newlyActivated.push(name);
      }
    }
    return newlyActivated;
  }

  /** Schemas currently sent in LLM requests (core + activated deferred tools). */
  getActiveToolSchemas(): readonly ToolSchema[] {
    const coreReg = createToolRegistry(this.#extraTools);
    const coreSchemas = Array.from(coreReg.values()).map((t) => t.schema);
    const extraActivated = this.#deferredTools
      .filter((t) => !coreReg.has(t.schema.name) && this.#activatedDeferredNames.has(t.schema.name))
      .map((t) => t.schema);
    return [...coreSchemas, ...extraActivated];
  }

  /** Schemas registered in the deferred on-demand pool (not yet active). */
  getDeferredToolSchemas(): readonly ToolSchema[] {
    const coreReg = createToolRegistry(this.#extraTools);
    return this.#deferredTools
      .filter((t) => !coreReg.has(t.schema.name) && !this.#activatedDeferredNames.has(t.schema.name))
      .map((t) => t.schema);
  }

  /** Active context window ceiling (in tokens), if explicitly configured. */
  get contextWindow(): number | undefined {
    return this.#contextWindow;
  }

  /** Update active context window ceiling dynamically when switching models or routing groups. */
  setContextWindow(contextWindow: number | undefined): void {
    this.#contextWindow = contextWindow;
  }

  /**
   * Switch active model or routing group and record a `model_change` node in the session tree.
   */
  async setModel(
    model: string,
    meta?: { readonly provider?: string; readonly routingGroup?: string; readonly reason?: string },
  ): Promise<void> {
    this.#model = model;
    await this.session.appendModelChange({
      model,
      ...(meta?.provider !== undefined ? { provider: meta.provider } : {}),
      ...(meta?.routingGroup !== undefined ? { routingGroup: meta.routingGroup } : {}),
      ...(meta?.reason !== undefined ? { reason: meta.reason } : {}),
    });
  }

  /** List configured routing groups when backed by a `SmartRouter`. */
  listRoutingGroups(): readonly RoutingGroup[] {
    return this.router ? this.router.listGroups() : [];
  }

  /**
   * Queue a high-priority steering instruction. Interrupts at the active tool
   * boundary (skipping remaining queued tools in the current batch) and injects
   * immediately on the next turn.
   */
  steer(instruction: string, options?: SteerOptions): void {
    const trimmed = instruction.trim();
    if (trimmed.length === 0) return;
    if (options?.wakeIfIdle && !this.isRunning) {
      void this.prompt(trimmed).catch(() => undefined);
      return;
    }
    this.#steeringQueue.push(trimmed);
    if (options?.wakeIfIdle) {
      this.#wakeIfIdlePending = true;
    }
    if (options?.interrupt && this.#stepAbort && !this.#stepAbort.signal.aborted) {
      this.#stepAbort.abort(new Error("Steer interrupt"));
    }
  }

  /**
   * Queue a follow-up instruction to execute automatically once the current
   * run settles with no remaining tool calls.
   */
  followUp(instruction: string): void {
    const trimmed = instruction.trim();
    if (trimmed.length === 0) return;
    this.#followUpQueue.push(trimmed);
  }

  /**
   * Return an immutable snapshot of pending steering and follow-up queues.
   */
  listQueuedTurns(): QueuedTurnsSnapshot {
    return {
      steering: [...this.#steeringQueue],
      followUp: [...this.#followUpQueue],
    };
  }

  /**
   * Cancel a pending steering or follow-up item before it is dequeued by the agent loop.
   */
  cancelQueuedTurn(target: CancelQueuedTurnTarget): boolean {
    const removeFrom = (arr: string[], idx?: number, txt?: string): boolean => {
      if (typeof idx === "number" && idx >= 0 && idx < arr.length) {
        if (txt === undefined || arr[idx] === txt.trim()) {
          arr.splice(idx, 1);
          return true;
        }
      }
      if (typeof txt === "string" && txt.trim().length > 0) {
        const needle = txt.trim();
        const found = arr.indexOf(needle);
        if (found !== -1) {
          arr.splice(found, 1);
          return true;
        }
      }
      return false;
    };

    if (target.mode === "steer") {
      return removeFrom(this.#steeringQueue, target.index, target.text);
    }
    if (target.mode === "queue") {
      return removeFrom(this.#followUpQueue, target.index, target.text);
    }

    if (typeof target.index === "number" && target.text === undefined) {
      if (target.index >= 0 && target.index < this.#steeringQueue.length) {
        this.#steeringQueue.splice(target.index, 1);
        return true;
      }
      const followIdx = target.index - this.#steeringQueue.length;
      if (followIdx >= 0 && followIdx < this.#followUpQueue.length) {
        this.#followUpQueue.splice(followIdx, 1);
        return true;
      }
      return false;
    }

    return (
      removeFrom(this.#steeringQueue, undefined, target.text) ||
      removeFrom(this.#followUpQueue, undefined, target.text)
    );
  }

  /**
   * Atomically replace pending steering and/or follow-up queue contents (e.g. for drag-reorder).
   */
  replaceQueuedTurns(next: {
    readonly steering?: readonly string[];
    readonly followUp?: readonly string[];
  }): QueuedTurnsSnapshot {
    if (next.steering !== undefined) {
      const clean = next.steering.map((s) => s.trim()).filter((s) => s.length > 0);
      this.#steeringQueue.splice(0, this.#steeringQueue.length, ...clean);
    }
    if (next.followUp !== undefined) {
      const clean = next.followUp.map((s) => s.trim()).filter((s) => s.length > 0);
      this.#followUpQueue.splice(0, this.#followUpQueue.length, ...clean);
    }
    return this.listQueuedTurns();
  }

  /** Abort the currently executing turn / child tool process cleanly and clear queued turns. */
  abort(): void {
    this.#steeringQueue.length = 0;
    this.#followUpQueue.length = 0;
    this.#wakeIfIdlePending = false;
    try {
      this.#stepAbort?.abort();
    } finally {
      this.#activeAbort?.abort();
    }
  }

  /** Wait until any active prompt run finishes. Returns `false` if `timeoutMs` elapses first. */
  async waitForIdle(timeoutMs = 3000): Promise<boolean> {
    const running = this.#runningPromise;
    if (!running) return true;
    if (timeoutMs <= 0 || !Number.isFinite(timeoutMs)) {
      await running;
      return true;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        running.then(() => true),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), timeoutMs);
          if (typeof timer.unref === "function") timer.unref();
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /** Subscribe to all {@link AgentEvent} emissions. Returns an unsubscribe handle. */
  subscribe(listener: AgentEventListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /**
   * Run a prompt turn (and any queued steering/follow-ups) as an async event stream.
   */
  async *promptStream(
    prompt: string,
    options?: { readonly signal?: AbortSignal; readonly images?: readonly PromptImageInput[] },
  ): AsyncGenerator<AgentEvent, AgentRunSummary, void> {
    if (this.#runningPromise) {
      throw new Error("ZenshiAgent is already running; use steer() or followUp() while active.");
    }

    const abortController = new AbortController();
    this.#activeAbort = abortController;

    const externalSignal = options?.signal;
    const onExternalAbort = (): void => abortController.abort();
    if (externalSignal) {
      if (externalSignal.aborted) abortController.abort();
      else externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }

    let resolveIdle!: () => void;
    this.#runningPromise = new Promise<void>((resolve) => {
      resolveIdle = resolve;
    });

    try {
      const gen = runAgentLoop({
        session: this.session,
        cwd: this.cwd,
        model: this.#model,
        streamFn: this.#streamFn,
        prompt,
        ...(options?.images !== undefined && options.images.length > 0
          ? { promptImages: options.images }
          : {}),
        stablePrefix: this.#stablePrefix,
        getLivePrefix: () => this.#stablePrefix,
        extraTools: this.#extraTools,
        deferredTools: this.#deferredTools,
        getActiveDeferredToolNames: () => this.#activatedDeferredNames,
        toolGuard: this.#toolGuard,
        ...(this.#outputBudget !== undefined ? { outputBudget: this.#outputBudget } : {}),
        ...(this.#maxTurns !== undefined ? { maxTurns: this.#maxTurns } : {}),
      ...(this.#maxParallelToolConcurrency !== undefined
        ? { maxParallelToolConcurrency: this.#maxParallelToolConcurrency }
        : {}),
        ...(this.#maxOutputTokens !== undefined ? { maxOutputTokens: this.#maxOutputTokens } : {}),
        ...(this.#temperature !== undefined ? { temperature: this.#temperature } : {}),
        ...(this.#reasoningEffort !== undefined ? { reasoningEffort: this.#reasoningEffort } : {}),
        ...(this.#persistentReasoning ? { persistentReasoning: true } : {}),
        ...(this.#persistentReasoning && this.#persistentReasoningMode !== undefined
          ? { persistentReasoningMode: this.#persistentReasoningMode }
          : {}),
        ...(this.#persistentReasoning && this.#persistentReasoningDeadline !== undefined
          ? { persistentReasoningDeadline: this.#persistentReasoningDeadline }
          : {}),
        ...(this.#contextWindow !== undefined ? { contextWindow: this.#contextWindow } : {}),
        ...(this.#reserveTokens !== undefined ? { reserveTokens: this.#reserveTokens } : {}),
        ...(this.#keepRecentTokens !== undefined ? { keepRecentTokens: this.#keepRecentTokens } : {}),
        autoCompact: this.#autoCompact,
        ...(this.#compactionSummarizer !== undefined
          ? { compactionSummarizer: this.#compactionSummarizer }
          : {}),
        ...(this.#onBeforeCompaction !== undefined
          ? { onBeforeCompaction: this.#onBeforeCompaction }
          : {}),
        ...(this.#onAfterCompaction !== undefined
          ? { onAfterCompaction: this.#onAfterCompaction }
          : {}),
        ...(this.#onTransformContext !== undefined
          ? { onTransformContext: this.#onTransformContext }
          : {}),
        ...(this.#onBeforeTurn !== undefined
          ? { onBeforeTurn: this.#onBeforeTurn }
          : {}),
        ...(this.#onBeforeStep !== undefined
          ? { onBeforeStep: this.#onBeforeStep }
          : {}),
        ...(this.#onAfterTurn !== undefined
          ? { onAfterTurn: this.#onAfterTurn }
          : {}),
        ...(this.#onStopGate !== undefined ? { onStopGate: this.#onStopGate } : {}),
        ...(this.#requestMetadata !== undefined ? { requestMetadata: this.#requestMetadata } : {}),
        ...(this.#toolContextProvider !== undefined
          ? { toolContextProvider: this.#toolContextProvider }
          : {}),
        signal: abortController.signal,
        onStepInterruptController: (ctrl) => {
          this.#stepAbort = ctrl;
          if (ctrl && this.#steeringQueue.length > 0 && this.#wakeIfIdlePending) {
            // Leave normal queue consumption to the loop; interrupt only fires on explicit steer({ interrupt: true })
          }
        },
        hasSteering: () => this.#steeringQueue.length > 0,
        drainSteering: () => this.#steeringQueue.splice(0, this.#steeringQueue.length),
        dequeueFollowUp: () => this.#followUpQueue.shift(),
        onToolOutputDelta: (deltaEvent) => {
          for (const listener of [...this.#listeners]) {
            void listener(deltaEvent);
          }
        },
      });

      while (true) {
        const next = await gen.next();
        if (next.done) {
          const summary = next.value;
          this.#totalTurns += summary.turns;
          this.#totalToolCalls += summary.toolCalls;
          if (summary.lastTtftMs !== undefined) this.#lastTtftMs = summary.lastTtftMs;
          this.#cumulativeUsage = createTokenUsage({
            input: this.#cumulativeUsage.input + summary.usage.input,
            output: this.#cumulativeUsage.output + summary.usage.output,
            cacheRead: this.#cumulativeUsage.cacheRead + summary.usage.cacheRead,
            cacheWrite: this.#cumulativeUsage.cacheWrite + summary.usage.cacheWrite,
            reasoningTokens: this.#cumulativeUsage.reasoningTokens + summary.usage.reasoningTokens,
            estimatedCostUsd: Number(
              (this.#cumulativeUsage.estimatedCostUsd + summary.usage.estimatedCostUsd).toFixed(8),
            ),
          });
          return summary;
        }

        const event = next.value;
        for (const listener of [...this.#listeners]) {
          await listener(event);
        }
        yield event;
      }
    } finally {
      if (externalSignal) {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
      const shouldWakeStranded =
        this.#wakeIfIdlePending &&
        this.#steeringQueue.length > 0 &&
        !abortController.signal.aborted;
      const strandedSteering = shouldWakeStranded
        ? this.#steeringQueue.splice(0, this.#steeringQueue.length).join("\n\n")
        : undefined;
      this.#wakeIfIdlePending = false;
      this.#stepAbort = null;
      this.#activeAbort = null;
      this.#runningPromise = null;
      resolveIdle();
      if (strandedSteering) {
        queueMicrotask(() => {
          if (!this.isRunning) {
            void this.prompt(strandedSteering).catch(() => undefined);
          }
        });
      }
    }
  }

  /** Execute a prompt to completion and return its final {@link AgentRunSummary}. */
  async prompt(
    prompt: string,
    options?: { readonly signal?: AbortSignal; readonly images?: readonly PromptImageInput[] },
  ): Promise<AgentRunSummary> {
    const gen = this.promptStream(prompt, options);
    while (true) {
      const next = await gen.next();
      if (next.done) return next.value;
    }
  }

  /** Fork the active branch pointer at any historical entry ID without mutating siblings. */
  fork(entryId: string | null): string | null {
    return this.session.forkAt(entryId);
  }

  /** Return all branches in the session tree. */
  listBranches(): readonly BranchInfo[] {
    return this.session.listBranches();
  }

  /** Return the root nodes of the full session tree. */
  getTree(): readonly SessionTreeNode[] {
    return this.session.getTree();
  }

  /**
   * Manually compact the active session branch using either an explicit
   * summarizer, LLM 9-section summarizer (`useLlm: true` or router-backed default),
   * or deterministic local extractive summary.
   */
  async compact(options?: {
    readonly keepRecentTokens?: number;
    readonly useLlm?: boolean;
    readonly summarizer?: CompactionSummarizer;
    readonly allowFullCompaction?: boolean;
    readonly customInstructions?: string;
    readonly signal?: AbortSignal;
  }): Promise<CompactionEntry | null> {
    const compactController = new AbortController();
    const ownsActiveAbort = this.#activeAbort === null;
    if (ownsActiveAbort) {
      this.#activeAbort = compactController;
    }
    const linkedParentAbort = ownsActiveAbort ? null : this.#activeAbort;
    const onParentAbort = (): void => {
      if (!compactController.signal.aborted) {
        compactController.abort(linkedParentAbort?.signal.reason);
      }
    };
    if (linkedParentAbort) {
      if (linkedParentAbort.signal.aborted) {
        onParentAbort();
      } else {
        linkedParentAbort.signal.addEventListener("abort", onParentAbort, { once: true });
      }
    }
    const externalSignal = options?.signal;
    const onExternalAbort = (): void => {
      if (!compactController.signal.aborted) {
        compactController.abort(externalSignal?.reason);
      }
    };
    if (externalSignal) {
      if (externalSignal.aborted) {
        onExternalAbort();
      } else {
        externalSignal.addEventListener("abort", onExternalAbort, { once: true });
      }
    }

    try {
      const initialInstructions = options?.customInstructions?.trim() || undefined;
      const preHook = await this.#onBeforeCompaction?.({
        reason: "manual",
        ...(initialInstructions ? { customInstructions: initialInstructions } : {}),
      });
      if (preHook?.blocked) return null;
      const mergedInstructions =
        [initialInstructions, preHook?.customInstructions?.trim()]
          .filter((s): s is string => Boolean(s && s.length > 0))
          .join("\n") || undefined;

      for (const listener of [...this.#listeners]) {
        await listener({
          type: "compaction_start",
          reason: "manual",
          ...(mergedInstructions ? { customInstructions: mergedInstructions } : {}),
        });
      }

      const summarizer: CompactionSummarizer =
        options?.summarizer ??
        (options?.useLlm
          ? createLlmCompactionSummarizer(this.#streamFn, () => this.#model)
          : (this.#compactionSummarizer ?? ((prep) => createExtractiveSummary(prep))));

      const explicitKeep = options?.keepRecentTokens;
      const initialKeep =
        explicitKeep ??
        (options?.allowFullCompaction
          ? 0
          : Math.min(6_000, this.#keepRecentTokens ?? DEFAULT_KEEP_RECENT_TOKENS));

      let result = await runCompaction(this.session.getBranch(), summarizer, {
        keepRecentTokens: initialKeep,
        preservedPrefixHash: this.#stablePrefix.prefixHash,
        signal: compactController.signal,
        ...(options?.allowFullCompaction !== undefined
          ? { allowFullCompaction: options.allowFullCompaction }
          : {}),
        ...(mergedInstructions ? { customInstructions: mergedInstructions } : {}),
      });

      // When a user manually runs `/compact` on a short conversation whose tokens still fit inside
      // `initialKeep`, fall back to full-branch compaction unless caller explicitly pinned `keepRecentTokens`.
      if (!result && explicitKeep === undefined && !options?.allowFullCompaction) {
        result = await runCompaction(this.session.getBranch(), summarizer, {
          keepRecentTokens: 0,
          allowFullCompaction: true,
          preservedPrefixHash: this.#stablePrefix.prefixHash,
          signal: compactController.signal,
          ...(mergedInstructions ? { customInstructions: mergedInstructions } : {}),
        });
      }

      if (!result) return null;
      const entry = await this.session.appendCompaction(result.entry);
      if (this.#onAfterCompaction) {
        const restored = await this.#onAfterCompaction(entry, {
          reason: "manual",
          keptEntryCount: result.preparation.keptEntries.length,
          ...(mergedInstructions ? { customInstructions: mergedInstructions } : {}),
        });
        if (restored && restored.trim().length > 0) {
          await this.session.appendMessage({
            role: "user",
            content: [{ type: "text", text: restored.trim() }],
          });
        }
      }
      for (const listener of [...this.#listeners]) {
        await listener({
          type: "compaction",
          entry,
          tokensBefore: result.preparation.tokensBefore,
          tokensAfter: entry.tokensAfter ?? result.preparation.keptTokens,
          reason: "manual",
          keptEntryCount: result.preparation.keptEntries.length,
        });
      }
      return entry;
    } finally {
      if (externalSignal) {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
      if (linkedParentAbort) {
        linkedParentAbort.signal.removeEventListener("abort", onParentAbort);
      }
      if (ownsActiveAbort && this.#activeAbort === compactController) {
        this.#activeAbort = null;
      }
    }
  }

  /** Inspect cumulative telemetry statistics (TTFT, KV cache hit ratio, usage, cost). */
  getStats(): AgentSessionStats {
    const denom = Math.max(this.#cumulativeUsage.input, this.#cumulativeUsage.cacheRead);
    const cacheHitRatio = denom > 0 ? Number((this.#cumulativeUsage.cacheRead / denom).toFixed(4)) : 0;
    return {
      sessionId: this.session.getHeader().sessionId,
      model: this.#model,
      turns: this.#totalTurns,
      toolCalls: this.#totalToolCalls,
      ...(this.#lastTtftMs !== undefined ? { lastTtftMs: this.#lastTtftMs } : {}),
      usage: this.#cumulativeUsage,
      cacheHitRatio,
      prefixHash: this.#stablePrefix.prefixHash,
    };
  }

  /** Inspect reconstructed context token estimate for the active branch. */
  getEstimatedContextTokens(): number {
    const ctx = buildSessionContext(this.session, undefined, {
      systemPrefix: this.#stablePrefix.systemPrompt,
    });
    return ctx.estimatedTokens + this.#stablePrefix.estimatedTokens;
  }
}
