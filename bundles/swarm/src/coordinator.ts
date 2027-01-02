import path from "node:path";
import {
  SwarmBoard,
  type BoardMessage,
  type ReadBoardOptions,
  type ReadBoardResult,
  type WaitForMentionOptions,
} from "./board.js";
import {
  MemberRosterStore,
  validateWorkerName,
  type SwarmChannelRecord,
  type SwarmMemberRecord,
  type SwarmReasoningEffort,
  type WorkspaceMode,
} from "./members.js";
import { StallMonitor, type StallMonitorOptions } from "./monitor.js";
import { PlanStateStore, type PlanGoal, type SwarmPlanState } from "./plan-state.js";
import {
  GitWorktreeIsolator,
  type CleanupWorkspaceOptions,
  type CleanupWorkspaceResult,
  type ProvisionedWorkspace,
} from "./worktree.js";

const RATE_LIMIT_ERROR_RE =
  /\b429\b|RESOURCE_EXHAUSTED|rate[\s_-]?limit|too many requests|quota exceeded/i;
const RETRY_AFTER_SECONDS_RE =
  /retry[\s_-]?after["']?\s*[:=\s]\s*(\d+(?:\.\d+)?)\s*(?:s|sec|secs|seconds?)?/i;
const ADAPTIVE_RECOVERY_STREAK = 3;
const ADAPTIVE_MIN_COOLDOWN_MS = 1_000;
const ADAPTIVE_MAX_COOLDOWN_MS = 30_000;

export interface RateLimitDetection {
  readonly isRateLimit: boolean;
  readonly retryAfterMs?: number;
}

export function detectRateLimitError(text: string): RateLimitDetection {
  if (!RATE_LIMIT_ERROR_RE.test(text)) {
    return { isRateLimit: false };
  }
  const match = RETRY_AFTER_SECONDS_RE.exec(text);
  if (match && match[1]) {
    const seconds = Number(match[1]);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return {
        isRateLimit: true,
        retryAfterMs: Math.min(
          ADAPTIVE_MAX_COOLDOWN_MS,
          Math.max(ADAPTIVE_MIN_COOLDOWN_MS, Math.round(seconds * 1000)),
        ),
      };
    }
  }
  return { isRateLimit: true };
}

export interface ModelThrottleSnapshot {
  readonly cap: number;
  readonly cooldownUntil: number;
  readonly consecutiveSuccesses: number;
  readonly peakObserved: number;
}

interface ModelThrottleState {
  cap: number;
  cooldownUntil: number;
  consecutiveSuccesses: number;
  peakObserved: number;
}

interface QueuedWorkerWaiter {
  readonly modelKey: string;
  readonly signal: AbortSignal;
  readonly wake: () => void;
}

export interface WorkerContext {
  readonly name: string;
  readonly brief: string;
  readonly workspaceMode: WorkspaceMode;
  readonly workspacePath: string;
  readonly branchName?: string;
  readonly model?: string;
  readonly reasoningEffort?: SwarmReasoningEffort;
  readonly group?: string;
  readonly board: SwarmBoard;
  readonly roster: MemberRosterStore;
  readonly plan: PlanStateStore;
  readonly signal: AbortSignal;
  postMessage(
    text: string,
    options?: { readonly channel?: string; readonly replyTo?: number },
  ): Promise<BoardMessage>;
  readBoard(options?: ReadBoardOptions): Promise<ReadBoardResult>;
  waitForMention(
    since: number,
    options?: Omit<WaitForMentionOptions, "group">,
  ): Promise<readonly BoardMessage[]>;
}

export type WorkerExecutor = (ctx: WorkerContext) => Promise<void>;

export interface SwarmRuntimeOptions {
  readonly repoRoot: string;
  readonly stateDir: string;
  readonly sessionId?: string;
  readonly title?: string;
  readonly initialGoal?: PlanGoal;
  readonly defaultModel?: string;
  readonly getDefaultModel?: () => string;
  readonly getMainModel?: () => string;
  readonly availableModels?: readonly string[];
  readonly branchPrefix?: string;
  readonly workerExecutor?: WorkerExecutor;
  /** Maximum concurrently executing swarm workers (default: 0 / unlimited). */
  readonly maxConcurrentWorkers?: number;
  /** Optional callback fired immediately when a worker is enqueued in `"waiting"` state before acquiring a slot. */
  readonly onWorkerEnqueued?: (record: SwarmMemberRecord) => void;
  readonly onWorkerRetired?: (name: string) => void;
  readonly onWorkerSkipped?: (name: string) => void;
  readonly onStateChange?: () => void;
  readonly boardPollIntervalMs?: number;
}

export interface AddMemberOptions {
  readonly name: string;
  readonly brief: string;
  readonly workspace?: WorkspaceMode;
  readonly model?: string;
  readonly reasoningEffort?: SwarmReasoningEffort;
  readonly role?: string;
  readonly addedBy?: string;
  readonly fork?: string;
  readonly channels?: readonly string[];
  readonly baseRef?: string;
  readonly n?: number;
  readonly tasks?: readonly string[];
  readonly executor?: WorkerExecutor;
}

export interface KillMemberOptions extends CleanupWorkspaceOptions {
  readonly reason?: string;
  readonly caller?: string;
}

interface Assignment {
  readonly target: string;
  readonly brief: string;
  readonly caller: string;
  readonly candidates: readonly string[];
  readonly continuation?: boolean;
}

export interface SwarmWorkStatus {
  readonly active: readonly string[];
  readonly idle: readonly string[];
  readonly blocked: readonly string[];
  readonly pending: readonly { readonly target: string; readonly brief: string }[];
}

export interface SwarmStatusSnapshot {
  readonly work: SwarmWorkStatus;
  readonly title: string;
  readonly sessionId?: string;
  readonly head: number;
  readonly members: readonly SwarmMemberRecord[];
  readonly channels: readonly SwarmChannelRecord[];
  readonly plan: SwarmPlanState;
  readonly monitorRunning: boolean;
  readonly paused?: boolean;
}

export interface UpdateMemberModelEntry {
  readonly name: string;
  readonly model?: string | null;
  readonly reasoningEffort?: SwarmReasoningEffort | null;
}

interface RunningWorkerHandle {
  readonly started: boolean;
  readonly reserved: boolean;
  readonly brief: string;
  readonly controller: AbortController;
  readonly completion: Promise<void>;
}

/**
 * SwarmRuntime coordinates file-backed board messaging (`board.jsonl`), roster
 * tracking (`members.json`), overview plan truth (`plan.json`), Git worktree
 * workspace isolation, optional in-process worker execution, and stall monitoring.
 */
export class SwarmRuntime {
  public readonly repoRoot: string;
  public readonly stateDir: string;
  public readonly board: SwarmBoard;
  public readonly roster: MemberRosterStore;
  public readonly plan: PlanStateStore;
  public readonly worktrees: GitWorktreeIsolator;
  public readonly availableModels: readonly string[];

  private readonly sessionId?: string;
  private readonly getDefaultModel: () => string;
  private readonly getMainModel: () => string;

  private get defaultModel(): string {
    return this.getDefaultModel();
  }

  private resolveMemberModel(member: SwarmMemberRecord): string {
    if (member.modelSource === "main") return this.getMainModel();
    if (member.modelSource === "default" || !member.model || member.model === "inherit" || member.model === "default") {
      return this.defaultModel;
    }
    return member.model;
  }
  private readonly defaultExecutor?: WorkerExecutor;
  private readonly maxConcurrentWorkers: number;
  private readonly onWorkerEnqueued?: (record: SwarmMemberRecord) => void;
  private readonly onStateChange?: () => void;
  private activeWorkerSlots = 0;
  private readonly activeSlotsByModel = new Map<string, number>();
  private readonly modelThrottles = new Map<string, ModelThrottleState>();
  private readonly rateLimitedWorkers = new Set<string>();
  private readonly workerWaitQueue: QueuedWorkerWaiter[] = [];
  private cooldownWakeTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly workspaces = new Map<string, ProvisionedWorkspace>();
  private readonly runningWorkers = new Map<string, RunningWorkerHandle>();
  private readonly pausedWorkers = new Set<string>();
  private readonly executors = new Map<string, WorkerExecutor>();
  private readonly blockedWorkers = new Set<string>();
  private readonly pending: Assignment[] = [];
  private readonly seenAssignments = new Set<string>();
  private readonly onWorkerRetired?: (name: string) => void;
  private readonly onWorkerSkipped?: (name: string) => void;
  private disposed = false;
  private generation = 0;
  private paused = false;
  private pauseRevision = 0;
  private resuming?: Promise<readonly SwarmMemberRecord[]>;
  private pauseTransition: Promise<readonly SwarmMemberRecord[]> = Promise.resolve([]);
  private monitor: StallMonitor | undefined;
  private initialized = false;

  public constructor(options: SwarmRuntimeOptions) {
    this.repoRoot = path.resolve(options.repoRoot);
    this.stateDir = path.resolve(options.stateDir);
    this.sessionId = options.sessionId;
    this.getDefaultModel = options.getDefaultModel ?? (() => options.defaultModel ?? "default");
    this.getMainModel = options.getMainModel ?? this.getDefaultModel;
    this.availableModels = options.availableModels ?? [this.defaultModel];
    this.defaultExecutor = options.workerExecutor;
    this.maxConcurrentWorkers =
      options.maxConcurrentWorkers === undefined || options.maxConcurrentWorkers === 0
        ? Number.MAX_SAFE_INTEGER
        : Math.max(1, Math.floor(options.maxConcurrentWorkers));
    this.onWorkerEnqueued = options.onWorkerEnqueued;
    this.onWorkerRetired = options.onWorkerRetired;
    this.onWorkerSkipped = options.onWorkerSkipped;
    this.onStateChange = options.onStateChange;

    this.board = new SwarmBoard({
      filePath: path.join(this.stateDir, "board.jsonl"),
      pollIntervalMs: options.boardPollIntervalMs,
    });
    this.roster = new MemberRosterStore(path.join(this.stateDir, "members.json"));
    this.plan = new PlanStateStore(path.join(this.stateDir, "plan.json"));
    this.worktrees = new GitWorktreeIsolator({
      repoRoot: this.repoRoot,
      branchPrefix: options.branchPrefix,
    });
  }

  public async init(title?: string, initialGoal?: PlanGoal): Promise<void> {
    if (this.initialized) {
      return;
    }
    await this.board.init();
    await this.roster.init(title, this.sessionId);
    await this.plan.init(initialGoal, this.sessionId);

    const existingCoordinator = await this.roster.getMember("coordinator");
    if (!existingCoordinator) {
      await this.roster.upsertMember({
        name: "coordinator",
        role: "coordinator",
        state: "working",
        workspaceMode: "inherit",
        workspacePath: this.repoRoot,
        model: this.defaultModel,
        modelSource: "default",
      });
    } else {
      // Older coordinators stored a copy of the session default without its provenance.
      if (existingCoordinator.state !== "killed" &&
          (!existingCoordinator.modelSource ||
            (existingCoordinator.modelSource === "default" && existingCoordinator.model !== this.defaultModel))) {
        await this.roster.upsertMember({
          ...existingCoordinator,
          model: this.defaultModel,
          modelSource: "default",
        });
      }
      // Reconcile any orphaned "working" members persisted from a previous dead process.
      const members = await this.roster.listMembers();
      for (const m of members) {
        if (m.state === "working" && !this.runningWorkers.has(m.name)) {
          await this.roster.updateState(m.name, "waiting").catch(() => undefined);
        }
      }
    }
    this.initialized = true;
  }

  public async getCoordinatorModel(): Promise<{ model: string; reasoningEffort?: SwarmReasoningEffort } | undefined> {
    await this.init();
    const member = await this.roster.getMember("coordinator");
    if (!member || member.state === "killed") return undefined;
    return {
      model: this.resolveMemberModel(member),
      ...(member.reasoningEffort ? { reasoningEffort: member.reasoningEffort } : {}),
    };
  }

  public async setCoordinatorState(state: "working" | "waiting" | "stopped"): Promise<void> {
    await this.init();
    const coord = await this.roster.getMember("coordinator");
    if (coord && coord.state !== "killed" && coord.state !== state) {
      await this.roster.updateState("coordinator", state).catch(() => undefined);
      this.onStateChange?.();
    }
  }

  public async setTitle(title: string, caller = "coordinator"): Promise<void> {
    await this.init();
    if (caller.trim().toLowerCase() !== "coordinator") {
      throw new Error(`Only "coordinator" may set the swarm title (caller: "${caller}").`);
    }
    await this.roster.setTitle(title);
  }

  public getWorkspaceHandle(name: string): ProvisionedWorkspace | undefined {
    return this.workspaces.get(name);
  }

  public getModelThrottle(model: string): ModelThrottleSnapshot | undefined {
    const state = this.modelThrottles.get(this.normalizeModelKey(model));
    return state ? { ...state } : undefined;
  }

  private normalizeModelKey(model?: string): string {
    const raw = model?.trim();
    return raw && raw.length > 0 ? raw : this.defaultModel;
  }

  public isPaused(): boolean {
    return this.paused;
  }

  private canAcquireSlot(modelKey: string, now = Date.now()): boolean {
    if (this.paused) return false;
    if (this.activeWorkerSlots >= this.maxConcurrentWorkers) return false;
    const throttle = this.modelThrottles.get(modelKey);
    if (!throttle) return true;
    if (now < throttle.cooldownUntil) return false;
    const activeForModel = this.activeSlotsByModel.get(modelKey) ?? 0;
    return activeForModel < throttle.cap;
  }

  private reserveSlot(modelKey: string): void {
    this.activeWorkerSlots += 1;
    const nextActive = (this.activeSlotsByModel.get(modelKey) ?? 0) + 1;
    this.activeSlotsByModel.set(modelKey, nextActive);
    const throttle = this.modelThrottles.get(modelKey);
    if (throttle && nextActive > throttle.peakObserved) {
      throttle.peakObserved = nextActive;
    }
  }

  private releaseSlot(modelKey: string): void {
    this.activeWorkerSlots = Math.max(0, this.activeWorkerSlots - 1);
    const prev = this.activeSlotsByModel.get(modelKey) ?? 0;
    if (prev <= 1) {
      this.activeSlotsByModel.delete(modelKey);
    } else {
      this.activeSlotsByModel.set(modelKey, prev - 1);
    }
    this.pumpWaitQueue();
  }

  private scheduleCooldownWake(now = Date.now()): void {
    if (this.cooldownWakeTimer !== undefined) {
      clearTimeout(this.cooldownWakeTimer);
      this.cooldownWakeTimer = undefined;
    }
    let earliest = Number.POSITIVE_INFINITY;
    for (const waiter of this.workerWaitQueue) {
      const throttle = this.modelThrottles.get(waiter.modelKey);
      if (throttle && throttle.cooldownUntil > now && throttle.cooldownUntil < earliest) {
        earliest = throttle.cooldownUntil;
      }
    }
    if (!Number.isFinite(earliest)) return;
    const delayMs = Math.max(10, earliest - now);
    this.cooldownWakeTimer = setTimeout(() => {
      this.cooldownWakeTimer = undefined;
      this.pumpWaitQueue();
    }, delayMs);
    this.cooldownWakeTimer.unref?.();
  }

  private pumpWaitQueue(): void {
    const now = Date.now();
    let i = 0;
    while (i < this.workerWaitQueue.length) {
      const waiter = this.workerWaitQueue[i]!;
      if (waiter.signal.aborted) {
        this.workerWaitQueue.splice(i, 1);
        waiter.wake();
        continue;
      }
      if (this.canAcquireSlot(waiter.modelKey, now)) {
        this.workerWaitQueue.splice(i, 1);
        waiter.wake();
        continue;
      }
      i += 1;
    }
    this.scheduleCooldownWake(now);
  }

  private recordModelRateLimit(modelKey: string, errorText: string): boolean {
    const detection = detectRateLimitError(errorText);
    if (!detection.isRateLimit) return false;
    const now = Date.now();
    const activeNow = this.activeSlotsByModel.get(modelKey) ?? 0;
    const existing = this.modelThrottles.get(modelKey);
    const observed = Math.max(existing?.peakObserved ?? 0, activeNow);
    const baseline = existing ? existing.cap : activeNow || 2;
    const nextCap = Math.max(1, Math.floor(baseline / 2));
    const jitterMs = Math.floor(Math.random() * (detection.retryAfterMs !== undefined ? 250 : 1_000));
    const cooldownMs = Math.min(
      ADAPTIVE_MAX_COOLDOWN_MS,
      (detection.retryAfterMs ?? ADAPTIVE_MIN_COOLDOWN_MS) + jitterMs,
    );
    this.modelThrottles.set(modelKey, {
      cap: nextCap,
      cooldownUntil: Math.max(existing?.cooldownUntil ?? 0, now + cooldownMs),
      consecutiveSuccesses: 0,
      peakObserved: Math.max(observed, activeNow, 1),
    });
    this.scheduleCooldownWake(now);
    return true;
  }

  private recordModelSuccess(modelKey: string): void {
    const throttle = this.modelThrottles.get(modelKey);
    if (!throttle) return;
    throttle.consecutiveSuccesses += 1;
    if (throttle.consecutiveSuccesses < ADAPTIVE_RECOVERY_STREAK) return;
    throttle.consecutiveSuccesses = 0;
    throttle.cap += 1;
    const now = Date.now();
    if (throttle.cap > Math.max(throttle.peakObserved, 1) && now >= throttle.cooldownUntil) {
      this.modelThrottles.delete(modelKey);
    }
    this.pumpWaitQueue();
  }

  public async addMember(options: AddMemberOptions): Promise<readonly SwarmMemberRecord[]> {
    const generation = this.generation;
    await this.init();
    if (this.disposed || generation !== this.generation) throw new Error("Swarm stopped.");
    const workspaceMode: WorkspaceMode = options.workspace ?? "inherit";
    const addedBy = options.addedBy ?? "coordinator";
    const rawRequestedModel = options.model?.trim();
    const hasConfiguredDefault =
      this.defaultModel.trim().length > 0 &&
      this.defaultModel !== "default" &&
      this.defaultModel !== "inherit";
    const model =
      rawRequestedModel && rawRequestedModel !== "inherit" && rawRequestedModel !== "default"
        ? rawRequestedModel
        : hasConfiguredDefault
          ? this.defaultModel
          : rawRequestedModel || this.defaultModel;
    const executor = options.executor ?? this.defaultExecutor;

    let forkedFrom: string | undefined;
    if (options.fork !== undefined && options.fork.trim().length > 0) {
      const candidateFork = options.fork.trim().toLowerCase();
      if (candidateFork !== "coordinator") {
        const forkSource = await this.roster.getMember(candidateFork);
        if (!forkSource) {
          throw new Error(`Cannot fork from unknown member "${options.fork}".`);
        }
      }
      forkedFrom = candidateFork;
    }

    const initialChannels = options.channels
      ? [...new Set(options.channels.map((c) => c.trim().toLowerCase().replace(/^#/, "")).filter(Boolean))]
      : undefined;

    const specs: { readonly name: string; readonly brief: string; readonly group?: string }[] = [];
    if (options.tasks && options.tasks.length > 0) {
      for (let i = 0; i < options.tasks.length; i += 1) {
        const memberName = `${options.name}-${i + 1}`;
        validateWorkerName(memberName);
        specs.push({
          name: memberName,
          brief: `${options.brief}\nSlice target: ${options.tasks[i]!}`,
          group: options.name,
        });
      }
    } else if (options.n !== undefined && options.n > 1) {
      for (let i = 1; i <= options.n; i += 1) {
        const memberName = `${options.name}-${i}`;
        validateWorkerName(memberName);
        specs.push({
          name: memberName,
          brief: options.brief,
          group: options.name,
        });
      }
    } else {
      validateWorkerName(options.name);
      specs.push({
        name: options.name,
        brief: options.brief,
      });
    }

    const created: SwarmMemberRecord[] = [];
    for (const spec of specs) {
      if (this.disposed || generation !== this.generation) break;
      const existing = await this.roster.getMember(spec.name);
      if (existing) {
        throw new Error(`Swarm member "${spec.name}" already exists (state: ${existing.state}).`);
      }

      const provisioned = await this.worktrees.provision({
        name: spec.name,
        mode: workspaceMode,
        baseRef: options.baseRef,
      });
      this.workspaces.set(spec.name, provisioned);

      const record = await this.roster.upsertMember({
        name: spec.name,
        role: options.role ?? "worker",
        state: "waiting",
        workspaceMode,
        workspacePath: provisioned.workspacePath,
        ...(provisioned.branchName !== undefined ? { branchName: provisioned.branchName } : {}),
        model,
        modelSource: rawRequestedModel && rawRequestedModel !== "inherit" && rawRequestedModel !== "default"
          ? "fixed" : "default",
        ...(options.reasoningEffort !== undefined
          ? { reasoningEffort: options.reasoningEffort }
          : {}),
        ...(spec.group !== undefined ? { group: spec.group } : {}),
        brief: spec.brief,
        addedBy,
        ...(forkedFrom !== undefined ? { forkedFrom } : {}),
        ...(initialChannels && initialChannels.length > 0 ? { channels: initialChannels } : {}),
      });

      if (initialChannels) {
        for (const ch of initialChannels) {
          await this.roster.upsertChannel({
            name: ch,
            createdBy: addedBy,
            subscribers: [spec.name],
          });
        }
      }

      const forkTag = forkedFrom ? ` (context:@${forkedFrom})` : "";
      await this.board.append({
        agent: addedBy,
        text: `@${spec.name}${forkTag} ${spec.brief}`,
        kind: "brief",
      });

      if (executor && !this.disposed && generation === this.generation) {
        this.executors.set(record.name, executor);
        this.seenAssignments.add(this.assignmentKey(record.name, spec.brief));
        if (spec.group) this.seenAssignments.add(this.assignmentKey(spec.group, spec.brief));
        this.launchWorker(record, spec.brief, executor);
      } else {
        this.onStateChange?.();
      }

      created.push(record);
    }

    return created;
  }

  private assignmentKey(target: string, brief: string): string {
    return JSON.stringify([target, brief.trim()]);
  }

  private isPending(worker: RunningWorkerHandle): boolean {
    return !worker.started && (this.paused || !worker.reserved);
  }

  public getPendingCount(): number {
    let count = this.pending.length;
    for (const worker of this.runningWorkers.values()) {
      if (this.isPending(worker) && !worker.controller.signal.aborted) count++;
    }
    return count;
  }

  public getWorkStatus(): SwarmWorkStatus {
    const handles = [...this.runningWorkers].filter(([, worker]) => !worker.controller.signal.aborted);
    const parked = handles.filter(([, worker]) => this.isPending(worker));
    return {
      active: handles.filter(([, worker]) => !this.isPending(worker)).map(([name]) => name),
      idle: [...this.executors.keys()].filter((name) =>
        !this.runningWorkers.has(name) && !this.blockedWorkers.has(name) && !this.paused,
      ),
      blocked: [...this.blockedWorkers],
      pending: [
        ...parked.map(([target, worker]) => ({ target, brief: worker.brief })),
        ...this.pending.map(({ target, brief }) => ({ target, brief })),
      ],
    };
  }

  public async queueWork(
    target: string,
    briefs: readonly string[],
    caller = "coordinator",
    continuation = false,
  ): Promise<{ accepted: number; duplicates: number; work: SwarmWorkStatus }> {
    const generation = this.generation;
    await this.init();
    if (!briefs.length || briefs.some((brief) => !brief.trim())) {
      throw new Error("Provide non-empty, ready assignments.");
    }
    const members = await this.roster.listMembers();
    if (this.disposed || generation !== this.generation) throw new Error("Swarm stopped.");
    const exact = members.find((m) => m.name === target);
    const matches = exact ? [exact] : continuation ? [] : members.filter((m) => m.group === target);
    const eligible = matches.filter((m) => m.state !== "killed" && this.executors.has(m.name));
    if (!eligible.length) throw new Error(`No live worker for "${target}" in this session.`);
    if (caller !== "coordinator" && eligible.some((m) => m.addedBy !== caller)) {
      throw new Error(`Worker "${caller}" may only assign its own helpers.`);
    }
    const candidates = eligible.map((m) => m.name);
    let accepted = 0;
    for (const raw of briefs) {
      const brief = raw.trim();
      const key = this.assignmentKey(target, brief);
      if (this.seenAssignments.has(key)) continue;
      if (this.pending.some((task) => task.brief === brief &&
          task.candidates.some((name) => candidates.includes(name)))) continue;
      this.seenAssignments.add(key);
      this.pending.push({ target, brief, caller, candidates, continuation });
      accepted++;
    }
    if (accepted) {
      for (const member of eligible) this.dispatchNext(member);
      this.onStateChange?.();
    }
    return { accepted, duplicates: briefs.length - accepted, work: this.getWorkStatus() };
  }

  private dispatchNext(record: SwarmMemberRecord): void {
    const executor = this.executors.get(record.name);
    if (!executor || this.paused || this.disposed || this.runningWorkers.has(record.name) ||
        record.state === "killed" || record.state === "stopped") return;
    const blocked = this.blockedWorkers.has(record.name);
    const index = this.pending.findIndex((task) =>
      (!blocked || task.continuation) && task.candidates.includes(record.name),
    );
    if (index < 0) return;
    const [task] = this.pending.splice(index, 1);
    if (!task) return;
    this.blockedWorkers.delete(record.name);
    this.seenAssignments.add(this.assignmentKey(record.name, task.brief));
    if (record.group) this.seenAssignments.add(this.assignmentKey(record.group, task.brief));
    this.launchWorker(record, task.brief, executor, task);
  }

  private launchWorker(
    record: SwarmMemberRecord,
    brief: string,
    executor: WorkerExecutor,
    assignment?: Assignment,
  ): void {
    const generation = this.generation;
    const controller = new AbortController();
    let stalled = false;
    const ctx: WorkerContext = {
      name: record.name,
      brief,
      workspaceMode: record.workspaceMode,
      workspacePath: record.workspacePath,
      ...(record.branchName !== undefined ? { branchName: record.branchName } : {}),
      ...(record.group !== undefined ? { group: record.group } : {}),
      board: this.board,
      roster: this.roster,
      plan: this.plan,
      signal: controller.signal,
      postMessage: async (text, opts) => {
        const message = await this.postMessage(record.name, text, opts);
        if (message.kind === "stall") stalled = true;
        if (message.kind === "done") stalled = false;
        return message;
      },
      readBoard: (opts) => this.readBoard(record.name, opts),
      waitForMention: (since, opts) =>
        this.waitForMention(record.name, since, {
          ...opts,
          ...(record.group !== undefined ? { group: record.group } : {}),
          signal: opts?.signal
            ? AbortSignal.any([controller.signal, opts.signal])
            : controller.signal,
        }),
    };

    let modelKey = this.resolveMemberModel(record);
    let reserved = false;

    const acquireWorkerSlot = async (): Promise<boolean> => {
      if (controller.signal.aborted) return false;
      if (this.canAcquireSlot(modelKey)) {
        this.reserveSlot(modelKey);
        reserved = true;
        return true;
      }
      return new Promise<boolean>((resolve) => {
        const waiter: QueuedWorkerWaiter = {
          modelKey,
          signal: controller.signal,
          wake: (): void => {
            controller.signal.removeEventListener("abort", onAbort);
            if (controller.signal.aborted) {
              resolve(false);
              return;
            }
            this.reserveSlot(modelKey);
            reserved = true;
            resolve(true);
          },
        };
        const onAbort = (): void => {
          const idx = this.workerWaitQueue.indexOf(waiter);
          if (idx >= 0) this.workerWaitQueue.splice(idx, 1);
          resolve(false);
        };
        this.workerWaitQueue.push(waiter);
        controller.signal.addEventListener("abort", onAbort, { once: true });
        this.scheduleCooldownWake();
      });
    };

    let started = false;
    const completion = (async () => {
      let acquired = false;
      let hitError = false;
      let hitRateLimit = false;
      let postedBrief = !assignment;
      try {
        for (;;) {
          acquired = await acquireWorkerSlot();
          if (!acquired || controller.signal.aborted) return;
          const latest = await this.roster.getMember(record.name);
          if (!latest || latest.state === "killed" || controller.signal.aborted) return;
          const latestKey = this.resolveMemberModel(latest);
          if (modelKey === latestKey && !this.paused) {
            if (assignment && !postedBrief) {
              await this.board.append({ agent: assignment.caller, text: `@${record.name} ${brief}`, kind: "brief" });
              postedBrief = true;
            }
            if (controller.signal.aborted) return;
            if (!this.paused) {
              const current = await this.roster.updateState(record.name, "working", { waitSince: null, brief });
              if (controller.signal.aborted) return;
              if (!this.paused) {
                started = true;
                this.onStateChange?.();
                if (!controller.signal.aborted) {
                  await executor({ ...ctx, model: this.resolveMemberModel(current), reasoningEffort: current.reasoningEffort });
                }
                break;
              }
            }
          }
          // A stop can land during any roster/board write. Keep the original
          // waiter and its transcript, but reacquire a slot and model on resume.
          this.releaseSlot(modelKey);
          reserved = false;
          acquired = false;
          modelKey = latestKey;
        }
      } catch (err) {
        hitError = true;
        if (!controller.signal.aborted) {
          const msg = err instanceof Error ? err.message : String(err);
          hitRateLimit = this.recordModelRateLimit(modelKey, msg);
          await this.board
            .append({
              agent: record.name,
              text: `@coordinator Worker "${record.name}" exited with error: ${msg}`,
              kind: "system",
            })
            .catch(() => undefined);
        }
      } finally {
        const postedRateLimit = this.rateLimitedWorkers.delete(record.name);
        if (
          started &&
          !controller.signal.aborted &&
          !hitError &&
          !stalled &&
          !hitRateLimit &&
          !postedRateLimit
        ) {
          this.recordModelSuccess(modelKey);
        }
        if (acquired) {
          this.releaseSlot(modelKey);
        }
        const nextState = this.pausedWorkers.has(record.name) ? "stopped" : "waiting";
        const current = await this.roster.updateState(record.name, nextState, { waitSince: null }).catch(() => undefined);
        this.runningWorkers.delete(record.name);
        if (!started) this.onWorkerSkipped?.(record.name);
        if (current && this.executors.has(record.name)) {
          if (generation === this.generation && !controller.signal.aborted && (hitError || stalled)) {
            this.blockedWorkers.add(record.name);
          }
          if (generation === this.generation) this.dispatchNext(current);
        }
        if (!this.runningWorkers.size) this.board.notifyIdle();
        this.onStateChange?.();
      }
    })();

    this.runningWorkers.set(record.name, {
      controller, completion, brief,
      get started() { return started; },
      get reserved() { return reserved; },
    });
    this.onWorkerEnqueued?.({ ...record, model: this.resolveMemberModel(record), brief, state: "waiting" });
    this.onStateChange?.();
  }

  public async waitForWorker(name: string): Promise<void> {
    while (this.runningWorkers.has(name)) {
      if (this.paused && !this.runningWorkers.get(name)!.started) return;
      await this.runningWorkers.get(name)!.completion;
    }
  }

  public async waitForAllWorkers(): Promise<void> {
    while (this.runningWorkers.size) {
      const workers = [...this.runningWorkers.values()].filter((worker) => !this.paused || worker.started);
      if (!workers.length) return;
      await Promise.all(workers.map((entry) => entry.completion));
    }
  }

  public async postMessage(
    agent: string,
    text: string,
    options: { readonly channel?: string; readonly replyTo?: number } = {},
  ): Promise<BoardMessage> {
    await this.init();
    const message = await this.board.append({
      agent,
      text,
      channel: options.channel,
      replyTo: options.replyTo,
    });
    await this.roster.markPosted(agent, message.seq);

    if (
      (message.kind === "stall" || /Worker encountered error:/i.test(message.text)) &&
      detectRateLimitError(message.text).isRateLimit
    ) {
      const sender = await this.roster.getMember(agent).catch(() => undefined);
      if (this.recordModelRateLimit(sender ? this.resolveMemberModel(sender) : this.defaultModel, message.text)) {
        this.rateLimitedWorkers.add(agent);
      }
    }

    return message;
  }

  public async readBoard(
    agent: string,
    options: ReadBoardOptions = {},
  ): Promise<ReadBoardResult> {
    await this.init();
    const result = await this.board.readBoard(options);
    const highestSeen = result.messages[result.messages.length - 1]?.seq;
    if (highestSeen !== undefined) {
      await this.roster.markRead(agent, highestSeen);
    }
    return result;
  }

  public async waitForProgress(
    agent: string,
    since: number,
    options: WaitForMentionOptions,
  ): Promise<readonly BoardMessage[]> {
    return this.waitForMention(agent, since, {
      ...options,
      ...(agent === "coordinator" && (this.defaultExecutor || this.executors.size)
        ? { isIdle: () => this.paused || !this.runningWorkers.size }
        : {}),
    });
  }

  public async waitForMention(
    agent: string,
    since: number,
    options?: WaitForMentionOptions | AbortSignal,
  ): Promise<readonly BoardMessage[]> {
    await this.init();
    const member = await this.roster.getMember(agent);
    if (member && member.state !== "killed") {
      await this.roster.updateState(agent, "waiting", { waitSince: since });
    }

    const normalizedOpts: WaitForMentionOptions =
      options !== undefined && "aborted" in options
        ? { signal: options }
        : (options ?? {});

    try {
      const latestMember = (await this.roster.getMember(agent)) ?? member;
      const messages = await this.board.waitForMention(agent, since, {
        ...normalizedOpts,
        ...(latestMember?.group !== undefined && normalizedOpts.group === undefined
          ? { group: latestMember.group }
          : {}),
        ...(latestMember?.channels !== undefined && normalizedOpts.channels === undefined
          ? { channels: latestMember.channels }
          : {}),
      });
      const lastSeq = messages[messages.length - 1]?.seq;
      if (lastSeq !== undefined) {
        await this.roster.markRead(agent, lastSeq);
      }
      const afterMember = await this.roster.getMember(agent);
      if (afterMember && afterMember.state !== "killed") {
        await this.roster.updateState(agent, "working", { waitSince: null });
      }
      return messages;
    } catch (err) {
      const afterMember = await this.roster.getMember(agent).catch(() => undefined);
      if (afterMember && afterMember.state !== "killed") {
        await this.roster.updateState(agent, "stopped", { waitSince: null }).catch(() => undefined);
      }
      throw err;
    }
  }

  public async switchModel(
    targetName: string | undefined,
    model: string,
    reason?: string,
    caller = "coordinator",
  ): Promise<readonly SwarmMemberRecord[]> {
    await this.init();
    const members = await this.roster.listMembers();
    const normalizedCaller = caller.trim().toLowerCase();
    const isCoordinator = normalizedCaller === "coordinator";
    const target = targetName ?? caller;

    let matched: SwarmMemberRecord[];
    if (target === "all") {
      matched = members.filter(
        (m) =>
          m.state !== "killed" &&
          m.name !== "coordinator" &&
          (isCoordinator || m.addedBy?.toLowerCase() === normalizedCaller),
      );
    } else {
      const exact = members.find((m) => m.name === target);
      if (exact) {
        matched = [exact];
      } else {
        matched = members.filter(
          (m) =>
            m.state !== "killed" &&
            (m.group === target ||
              (m.name.startsWith(`${target}-`) &&
                /^\d+$/.test(m.name.slice(target.length + 1)))),
        );
      }
    }

    if (matched.length === 0) {
      throw new Error(`No active swarm member or group matches "${target}".`);
    }

    for (const member of matched) {
      if (
        !isCoordinator &&
        member.name.toLowerCase() !== normalizedCaller &&
        member.addedBy?.toLowerCase() !== normalizedCaller
      ) {
        throw new Error(
          `Worker "${caller}" may only switch models for itself or helpers it added (unauthorized target "${member.name}").`,
        );
      }
      if (member.state === "killed") {
        throw new Error(`Cannot switch model for killed member "${member.name}".`);
      }
      if (
        member.state === "working" &&
        member.name.toLowerCase() !== normalizedCaller &&
        this.runningWorkers.has(member.name)
      ) {
        throw new Error(
          `Cannot switch model for actively working member "${member.name}"; wait until it is waiting or stopped.`,
        );
      }
    }

    const updated: SwarmMemberRecord[] = [];
    for (const member of matched) {
      const next = await this.roster.updateState(member.name, member.state, { model });
      updated.push(next);
    }

    const suffix = reason ? ` (${reason})` : "";
    await this.board.append({
      agent: caller,
      text: `Switched model for ${updated.map((m) => `@${m.name}`).join(", ")} to "${model}"${suffix}.`,
      kind: "system",
    });

    return updated;
  }

  public pauseAll(reason?: string, caller = "coordinator"): Promise<readonly SwarmMemberRecord[]> {
    // Close dispatch synchronously, before an aborted executor can release a slot.
    if (this.paused && !this.resuming) return this.pauseTransition;
    this.paused = true;
    const revision = ++this.pauseRevision;
    const active: Promise<void>[] = [];
    for (const [name, worker] of this.runningWorkers) {
      if (!worker.started) continue;
      this.pausedWorkers.add(name);
      worker.controller.abort();
      active.push(worker.completion);
    }
    this.board.notifyIdle();
    this.pauseTransition = this.pauseTransition.catch(() => []).then(async () => {
      await Promise.allSettled(active);
      return this.finishPause(revision, reason, caller);
    });
    this.onStateChange?.();
    return this.pauseTransition;
  }

  private async finishPause(revision: number, reason: string | undefined, caller: string) {
    if (revision !== this.pauseRevision || this.disposed) return [];
    await this.init();
    const members = await this.roster.listMembers();
    const updated: SwarmMemberRecord[] = [];
    for (const member of members) {
      if (revision !== this.pauseRevision) return [];
      if (member.name === "coordinator" || member.state === "killed" ||
          (member.state === "stopped" && !this.pausedWorkers.has(member.name))) continue;
      this.pausedWorkers.add(member.name);
      const next = await this.roster.updateState(member.name, "stopped", { waitSince: null });
      updated.push(next);
    }
    if (revision !== this.pauseRevision) return [];

    const suffix = reason ? ` (${reason})` : "";
    await this.board.append({
      agent: caller,
      text: `Paused swarm (${updated.length} member(s))${suffix}.`,
      kind: "system",
    });
    this.onStateChange?.();
    return updated;
  }

  public resumeAll(
    reason?: string,
    caller = "coordinator",
  ): Promise<readonly SwarmMemberRecord[]> {
    if (this.resuming) return this.resuming;
    const attempt = this.finishResume(reason, caller).finally(() => {
      if (this.resuming === attempt) this.resuming = undefined;
    });
    this.resuming = attempt;
    return attempt;
  }

  private async finishResume(reason: string | undefined, caller: string) {
    const revision = this.pauseRevision;
    await this.pauseTransition;
    if (revision !== this.pauseRevision || !this.paused || this.disposed) return [];
    const members = await this.roster.listMembers();
    const updated: SwarmMemberRecord[] = [];
    for (const member of members) {
      if (revision !== this.pauseRevision || !this.paused) return [];
      if (member.state === "killed" || member.name === "coordinator") continue;
      if (!this.pausedWorkers.has(member.name)) {
        if (member.state === "waiting") updated.push(member);
        continue;
      }
      const next = await this.roster.updateState(member.name, "waiting");
      updated.push(next);
    }
    if (revision !== this.pauseRevision || !this.paused) return [];
    this.pausedWorkers.clear();
    this.paused = false;
    this.pumpWaitQueue();
    for (const member of updated) this.dispatchNext(member);

    const suffix = reason ? ` (${reason})` : "";
    await this.board.append({
      agent: caller,
      text: `Resumed swarm (${updated.length} member(s))${suffix}.`,
      kind: "system",
    });
    this.onStateChange?.();
    return updated;
  }

  public async updateMemberModels(
    updates: readonly UpdateMemberModelEntry[],
    caller = "coordinator",
  ): Promise<readonly SwarmMemberRecord[]> {
    await this.init();
    const normalizedCaller = caller.trim().toLowerCase();
    const isCoordinator = normalizedCaller === "coordinator";
    if (updates.length === 0) return [];

    const updated = await this.roster.updateModels(updates, (member) => {
      if (
        !isCoordinator &&
        member.name.toLowerCase() !== normalizedCaller &&
        member.addedBy?.toLowerCase() !== normalizedCaller
      ) {
        throw new Error(
          `Worker "${caller}" may only update models for itself or helpers it added (unauthorized target "${member.name}").`,
        );
      }
      if (member.state === "killed") {
        throw new Error(`Cannot update model for killed member "${member.name}".`);
      }
      if (
        member.state === "working" &&
        member.name.toLowerCase() !== normalizedCaller &&
        this.runningWorkers.has(member.name)
      ) {
        throw new Error(
          `Cannot update model for actively working member "${member.name}"; pause the swarm or wait until it is stopped.`,
        );
      }
    });

    const summaryText = updated
      .map((m) => `@${m.name} -> "${this.resolveMemberModel(m)}"${m.reasoningEffort ? ` (${m.reasoningEffort})` : ""}`)
      .join(", ");
    await this.board.append({
      agent: caller,
      text: `Updated member models: ${summaryText}.`,
      kind: "system",
    });
    this.onStateChange?.();
    return updated;
  }

  public async killMember(
    name: string,
    options: KillMemberOptions = {},
  ): Promise<CleanupWorkspaceResult | undefined> {
    await this.init();
    const caller = (options.caller ?? "coordinator").trim().toLowerCase();
    const isCoordinator = caller === "coordinator";
    const exact = await this.roster.getMember(name);

    let targets: SwarmMemberRecord[];
    if (exact) {
      targets = [exact];
    } else {
      const all = await this.roster.listMembers();
      targets = all.filter(
        (m) =>
          m.state !== "killed" &&
          (m.group === name ||
            (m.name.startsWith(`${name}-`) && /^\d+$/.test(m.name.slice(name.length + 1)))),
      );
      if (targets.length === 0) {
        throw new Error(`Unknown swarm member "${name}".`);
      }
    }

    for (const member of targets) {
      if (!isCoordinator && member.addedBy?.toLowerCase() !== caller) {
        throw new Error(
          `Worker "${options.caller ?? caller}" may only kill helpers it added ("${member.name}" was added by "${member.addedBy ?? "coordinator"}").`,
        );
      }
    }

    for (const member of targets) {
      this.executors.delete(member.name);
      this.blockedWorkers.delete(member.name);
    }
    for (let i = this.pending.length - 1; i >= 0; i--) {
      if (!this.pending[i]!.candidates.some((name) => this.executors.has(name))) this.pending.splice(i, 1);
    }
    const handles = targets.map((m) => this.runningWorkers.get(m.name));
    for (const handle of handles) handle?.controller.abort();
    await Promise.allSettled(handles.map((handle) => handle?.completion));
    let lastCleanup: CleanupWorkspaceResult | undefined;
    for (const member of targets) {
      const handle =
        this.workspaces.get(member.name) ??
        (member.workspaceMode !== "inherit"
          ? {
              name: member.name,
              mode: member.workspaceMode,
              repoRoot: this.repoRoot,
              workspacePath: member.workspacePath,
              ...(member.branchName !== undefined ? { branchName: member.branchName } : {}),
              includedFiles: [],
              rejectedIncludePatterns: [],
            }
          : undefined);

      if (handle) {
        lastCleanup = await this.worktrees.cleanup(handle, options);
        this.workspaces.delete(member.name);
      }

      await this.roster.markKilled(member.name);
      this.onWorkerRetired?.(member.name);
    }

    return lastCleanup;
  }

  public async manageChannel(input: {
    readonly op: "create" | "subscribe" | "unsubscribe" | "list" | "archive";
    readonly channel?: string;
    readonly topic?: string;
    readonly targetMember?: string;
    readonly caller?: string;
  }): Promise<readonly SwarmChannelRecord[] | SwarmChannelRecord> {
    await this.init();
    const caller = (input.caller ?? "coordinator").trim().toLowerCase();
    if (input.op === "list") {
      return await this.roster.listChannels();
    }
    const ch = input.channel?.trim();
    if (!ch) {
      throw new Error(`Channel operation "${input.op}" requires a non-empty "channel".`);
    }
    if (input.op === "create") {
      const subs = input.targetMember ? [input.targetMember] : caller !== "coordinator" ? [caller] : [];
      return await this.roster.upsertChannel({
        name: ch,
        ...(input.topic !== undefined ? { topic: input.topic } : {}),
        createdBy: caller,
        subscribers: subs,
      });
    }
    if (input.op === "archive") {
      const existing = (await this.roster.listChannels()).find(
        (item) => item.name === ch.toLowerCase().replace(/^#/, ""),
      );
      if (!existing) {
        throw new Error(`Unknown channel "#${ch.replace(/^#/, "")}".`);
      }
      if (caller !== "coordinator" && existing.createdBy.toLowerCase() !== caller) {
        throw new Error(`Only "coordinator" or channel creator "${existing.createdBy}" can archive "#${existing.name}".`);
      }
      return await this.roster.upsertChannel({
        name: existing.name,
        archived: true,
      });
    }
    const targetMember = (input.targetMember ?? caller).trim().toLowerCase();
    if (caller !== "coordinator" && targetMember !== caller) {
      const targetRec = await this.roster.getMember(targetMember);
      if (!targetRec || targetRec.addedBy?.toLowerCase() !== caller) {
        throw new Error(
          `Worker "${caller}" can only manage channel subscriptions for itself or helpers it added.`,
        );
      }
    }
    return await this.roster.setChannelSubscription(ch, targetMember, input.op === "subscribe");
  }

  public startMonitor(
    options: Omit<StallMonitorOptions, "board" | "roster"> = {},
  ): StallMonitor {
    if (this.monitor) {
      this.monitor.stop();
    }
    this.monitor = new StallMonitor({
      ...options,
      board: this.board,
      roster: this.roster,
    });
    this.monitor.start();
    return this.monitor;
  }

  public stopMonitor(): void {
    if (this.monitor) {
      this.monitor.stop();
      this.monitor = undefined;
    }
  }

  public async getStatus(): Promise<SwarmStatusSnapshot> {
    await this.init();
    const [rosterFile, head, plan] = await Promise.all([
      this.roster.load(),
      this.board.getHead(),
      this.plan.readSnapshot(),
    ]);
    return {
      work: this.getWorkStatus(),
      title: rosterFile.title,
      ...(rosterFile.sessionId !== undefined ? { sessionId: rosterFile.sessionId } : {}),
      head,
      members: Object.values(rosterFile.members),
      channels: Object.values(rosterFile.channels ?? {}),
      plan,
      monitorRunning: this.monitor?.isRunning() ?? false,
      paused: this.paused,
    };
  }

  public cancelWorkers(): void {
    this.generation++;
    this.pauseRevision++;
    this.resuming = undefined;
    this.paused = false;
    this.pending.length = 0;
    this.seenAssignments.clear();
    for (const worker of this.runningWorkers.values()) worker.controller.abort();
    for (const name of this.pausedWorkers) {
      if (!this.runningWorkers.has(name) && this.executors.has(name)) {
        void this.roster.updateState(name, "waiting").then(() => this.onStateChange?.()).catch(() => undefined);
      }
    }
    this.pausedWorkers.clear();
    this.onStateChange?.();
  }

  public async dispose(options: { readonly cleanupWorktrees?: boolean } = {}): Promise<void> {
    this.disposed = true;
    this.cancelWorkers();
    this.stopMonitor();
    if (this.cooldownWakeTimer !== undefined) {
      clearTimeout(this.cooldownWakeTimer);
      this.cooldownWakeTimer = undefined;
    }

    await Promise.allSettled([...this.runningWorkers.values()].map((worker) => worker.completion));
    this.runningWorkers.clear();

    const members = await this.roster.listMembers().catch(() => []);
    for (const m of members) {
      if (m.state === "working") {
        await this.roster.updateState(m.name, "waiting").catch(() => undefined);
      }
    }
    this.onStateChange?.();

    if (options.cleanupWorktrees) {
      const remaining = [...this.workspaces.values()];
      for (const handle of remaining) {
        if (handle.mode !== "inherit") {
          await this.worktrees.cleanup(handle).catch(() => undefined);
        }
      }
      this.workspaces.clear();
    }

    for (const name of this.executors.keys()) this.onWorkerRetired?.(name);
    this.executors.clear();
    this.blockedWorkers.clear();
    this.board.dispose();
  }
}
