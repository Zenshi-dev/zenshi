import type { BoardMessage, SwarmBoard } from "./board.js";
import { isDoneMessage, matchesMemberMention } from "./board.js";
import type { MemberRosterStore, SwarmMemberRecord } from "./members.js";

export type StallDiagnosisKind =
  | "none"
  | "unanswered_mention"
  | "unaddressed_post"
  | "mutual_wait"
  | "all_idle";

export interface StallCheckResult {
  readonly stalled: boolean;
  readonly quietBecauseDone: boolean;
  readonly dormant?: boolean;
  readonly diagnosis?: StallDiagnosisKind;
  readonly causalSeq?: number;
  readonly causalTarget?: string;
  readonly alertCount?: number;
  readonly head: number;
  readonly idleWorkers: readonly string[];
  readonly workingWorkers: readonly string[];
  readonly alertMessage?: BoardMessage;
}

export interface StallMonitorOptions {
  readonly board: SwarmBoard;
  readonly roster: MemberRosterStore;
  readonly monitorName?: string;
  readonly coordinatorName?: string;
  readonly intervalMs?: number;
  readonly idleThresholdMs?: number;
  readonly maxAlerts?: number;
  readonly dormantAfterQuietTicks?: number;
  readonly now?: () => number;
  readonly onStallDetected?: (result: StallCheckResult) => void;
}

/**
 * Causal 4-case swarm stall monitor:
 * 1. Mutual wait cycles (`@A <-> @B`, both waiting) -> alert `@coordinator`
 * 2. Peer unanswered `@mention` (`#seq > target.lastPostSeq`) -> re-ping `@target` first,
 *    then escalate to `@coordinator` if still unanswered on a subsequent check
 * 3. Unanswered coordinator assignment or worker result addressed to nobody / unread
 * 4. General all-idle fallback, capped at `maxAlerts` per unchanged work head and
 *    entering zero-noise dormancy after `[done]` or `dormantAfterQuietTicks` quiet ticks.
 */
export class StallMonitor {
  private readonly board: SwarmBoard;
  private readonly roster: MemberRosterStore;
  private readonly monitorName: string;
  private readonly coordinatorName: string;
  private readonly intervalMs: number;
  private readonly idleThresholdMs: number;
  private readonly maxAlerts: number;
  private readonly dormantAfterQuietTicks: number;
  private readonly now: () => number;
  private readonly onStallDetected?: (result: StallCheckResult) => void;

  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private inFlightCheck: Promise<StallCheckResult> | null = null;
  private lastAlertedHead = -1;
  private lastWorkHead = -1;
  private alertsAtWorkHead = 0;
  private consecutiveQuietTicks = 0;
  private lastObservedWorkHead = -1;
  private dormant = false;
  private readonly rePingedPeerKeys = new Map<string, number>();
  private completed = false;

  public constructor(options: StallMonitorOptions) {
    this.board = options.board;
    this.roster = options.roster;
    this.monitorName = options.monitorName ?? "stall-monitor";
    this.coordinatorName = options.coordinatorName ?? "coordinator";
    this.intervalMs = Math.max(20, options.intervalMs ?? 30_000);
    this.idleThresholdMs = Math.max(0, options.idleThresholdMs ?? 10_000);
    this.maxAlerts = Math.max(1, options.maxAlerts ?? 3);
    this.dormantAfterQuietTicks = Math.max(1, options.dormantAfterQuietTicks ?? 5);
    this.now = options.now ?? (() => Date.now());
    this.onStallDetected = options.onStallDetected;
  }

  public isDormant(): boolean {
    return this.dormant;
  }

  public isRunning(): boolean {
    return this.running;
  }

  public markCompleted(): void {
    this.completed = true;
  }

  public start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    this.timer = setInterval(() => {
      void this.checkNow();
    }, this.intervalMs);
  }

  public stop(): void {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  public dispose(): void {
    this.stop();
  }

  private isResolvedByDone(
    messages: readonly BoardMessage[],
    activeWorkers: readonly SwarmMemberRecord[],
  ): boolean {
    if (this.completed) {
      return true;
    }
    if (messages.length === 0) {
      return false;
    }

    // Find the latest non-stall message index.
    let latestWorkSeq = 0;
    let latestCoordinatorDoneSeq = 0;
    const workerDoneSeq = new Map<string, number>();

    for (const msg of messages) {
      if (msg.kind === "stall") {
        continue;
      }
      const isDone = msg.kind === "done" || isDoneMessage(msg.text);
      if (isDone) {
        workerDoneSeq.set(msg.agent.toLowerCase(), msg.seq);
        if (
          matchesMemberMention(msg.mentions, this.coordinatorName) ||
          msg.agent.toLowerCase() === this.coordinatorName.toLowerCase()
        ) {
          latestCoordinatorDoneSeq = msg.seq;
        }
      } else {
        latestWorkSeq = msg.seq;
      }
    }

    // Quiet if a final `[done]` to coordinator landed at or after the latest non-done activity.
    if (latestCoordinatorDoneSeq > 0 && latestCoordinatorDoneSeq >= latestWorkSeq) {
      return true;
    }

    // Also quiet if every active worker has posted `[done]` at or after the latest work assignment.
    if (
      activeWorkers.length > 0 &&
      activeWorkers.every((w) => {
        const doneSeq = workerDoneSeq.get(w.name.toLowerCase()) ?? 0;
        return doneSeq > 0 && doneSeq >= latestWorkSeq;
      })
    ) {
      return true;
    }

    return false;
  }

  public async checkNow(): Promise<StallCheckResult> {
    if (this.inFlightCheck) {
      await this.inFlightCheck;
    }
    const task = this.runSingleCheck();
    this.inFlightCheck = task;
    try {
      return await task;
    } finally {
      if (this.inFlightCheck === task) {
        this.inFlightCheck = null;
      }
    }
  }

  private diagnoseCausalStall(
    nonStallMessages: readonly BoardMessage[],
    idleWorkerRecords: readonly SwarmMemberRecord[],
    coordinatorRecord: SwarmMemberRecord | undefined,
  ): {
    readonly diagnosis: StallDiagnosisKind;
    readonly causalSeq?: number;
    readonly causalTarget?: string;
    readonly alertText: string;
    readonly isPeerEscalation?: boolean;
  } {
    const idleNames = idleWorkerRecords.map((w) => w.name);
    const byLower = new Map(idleWorkerRecords.map((w) => [w.name.toLowerCase(), w]));
    const coordLower = this.coordinatorName.toLowerCase();

    // 1. Check mutual wait cycle between two waiting workers (`@A` -> `@B` and `@B` -> `@A`)
    const latestPostByWorker = new Map<string, BoardMessage>();
    for (const msg of nonStallMessages) {
      const author = msg.agent.toLowerCase();
      if (byLower.has(author)) {
        latestPostByWorker.set(author, msg);
      }
    }
    for (const [authorA, postA] of latestPostByWorker) {
      const workerA = byLower.get(authorA)!;
      for (const workerB of idleWorkerRecords) {
        const authorB = workerB.name.toLowerCase();
        if (authorB <= authorA) continue;
        const postB = latestPostByWorker.get(authorB);
        if (!postB) continue;
        const aMentionsB =
          postA.seq > workerB.lastPostSeq &&
          matchesMemberMention(postA.mentions, workerB.name, {
            ...(workerB.group ? { group: workerB.group } : {}),
            ...(workerB.channels ? { channels: workerB.channels } : {}),
          });
        const bMentionsA =
          postB.seq > workerA.lastPostSeq &&
          matchesMemberMention(postB.mentions, workerA.name, {
            ...(workerA.group ? { group: workerA.group } : {}),
            ...(workerA.channels ? { channels: workerA.channels } : {}),
          });
        if (aMentionsB && bMentionsA) {
          return {
            diagnosis: "mutual_wait",
            causalSeq: Math.max(postA.seq, postB.seq),
            causalTarget: this.coordinatorName,
            alertText: `@${this.coordinatorName} [stall] Mutual wait cycle between @${workerA.name} (#${postA.seq}) and @${workerB.name} (#${postB.seq}).`,
          };
        }
      }
    }

    // 2. Scan newest-first for an unanswered @mention to an idle worker
    for (let i = nonStallMessages.length - 1; i >= 0; i -= 1) {
      const msg = nonStallMessages[i]!;
      const authorLower = msg.agent.toLowerCase();
      if (msg.mentions.length === 0) continue;

      const unansweredTargets = idleWorkerRecords.filter(
        (w) =>
          w.name.toLowerCase() !== authorLower &&
          msg.seq > w.lastPostSeq &&
          matchesMemberMention(msg.mentions, w.name, {
            ...(w.group ? { group: w.group } : {}),
            ...(w.channels ? { channels: w.channels } : {}),
          }),
      );
      if (unansweredTargets.length === 0) continue;

      if (authorLower !== coordLower && unansweredTargets.length === 1) {
        const target = unansweredTargets[0]!;
        const peerKey = `${msg.seq}:${target.name.toLowerCase()}`;
        if (!this.rePingedPeerKeys.has(peerKey)) {
          return {
            diagnosis: "unanswered_mention",
            causalSeq: msg.seq,
            causalTarget: target.name,
            alertText: `@${target.name} [stall] #${msg.seq} from @${msg.agent} is waiting on you.`,
          };
        }
        return {
          diagnosis: "unanswered_mention",
          causalSeq: msg.seq,
          causalTarget: this.coordinatorName,
          isPeerEscalation: true,
          alertText: `@${this.coordinatorName} [stall] @${target.name} has not answered #${msg.seq} from @${msg.agent} after re-ping.`,
        };
      }

      const mentionList = unansweredTargets.map((w) => `@${w.name}`).join(", ");
      return {
        diagnosis: "unanswered_mention",
        causalSeq: msg.seq,
        causalTarget: unansweredTargets[0]!.name,
        alertText: `@${this.coordinatorName} [stall] Unanswered #${msg.seq} for ${mentionList} — active workers (${idleNames.join(", ")}) idle without [done].`,
      };
    }

    // 3. Result posted to nobody or unread by coordinator
    const lastNonStall = nonStallMessages[nonStallMessages.length - 1];
    if (lastNonStall && lastNonStall.agent.toLowerCase() !== coordLower) {
      const unreadByCoord =
        coordinatorRecord !== undefined &&
        coordinatorRecord.lastReadSeq > 0 &&
        lastNonStall.seq > coordinatorRecord.lastReadSeq;
      if (lastNonStall.mentions.length === 0 || unreadByCoord) {
        const reason =
          lastNonStall.mentions.length === 0 ? "addressed to nobody" : "unread by coordinator";
        return {
          diagnosis: "unaddressed_post",
          causalSeq: lastNonStall.seq,
          causalTarget: this.coordinatorName,
          alertText: `@${this.coordinatorName} [stall] #${lastNonStall.seq} (${lastNonStall.agent}'s post, ${reason}) is waiting without [done].`,
        };
      }
    }

    // 4. Fallback all-idle summary
    const lastRef = lastNonStall
      ? `last message #${lastNonStall.seq} from ${lastNonStall.agent}`
      : "no board messages yet";
    return {
      diagnosis: "all_idle",
      ...(lastNonStall ? { causalSeq: lastNonStall.seq } : {}),
      causalTarget: this.coordinatorName,
      alertText: `@${this.coordinatorName} [stall] All active workers (${idleNames.join(", ")}) are idle without [done] at #${lastNonStall?.seq ?? 0} (${lastRef}).`,
    };
  }

  private async runSingleCheck(): Promise<StallCheckResult> {
    const members = await this.roster.listMembers();
    const coordinatorRecord = members.find(
      (m) => m.name.toLowerCase() === this.coordinatorName.toLowerCase(),
    );
    const nonMonitorWorkers = members.filter(
      (m) =>
        m.state !== "killed" &&
        m.role !== "monitor" &&
        m.name.toLowerCase() !== this.monitorName.toLowerCase() &&
        m.name.toLowerCase() !== this.coordinatorName.toLowerCase(),
    );

    const boardRead = await this.board.readBoard({ since: 0, limit: 500 });
    const messages = boardRead.messages;
    const head = boardRead.head;
    const nonStallMessages = messages.filter((m) => m.kind !== "stall");
    const workHead = nonStallMessages[nonStallMessages.length - 1]?.seq ?? 0;

    if (workHead !== this.lastObservedWorkHead) {
      this.lastObservedWorkHead = workHead;
      this.dormant = false;
      this.consecutiveQuietTicks = 0;
      if (workHead !== this.lastWorkHead) {
        this.lastWorkHead = workHead;
        this.alertsAtWorkHead = 0;
      }
    }

    if (nonMonitorWorkers.length === 0) {
      this.consecutiveQuietTicks += 1;
      if (this.consecutiveQuietTicks >= this.dormantAfterQuietTicks) {
        this.dormant = true;
      }
      return {
        stalled: false,
        quietBecauseDone: false,
        dormant: this.dormant,
        diagnosis: "none",
        head,
        idleWorkers: [],
        workingWorkers: [],
      };
    }

    if (this.isResolvedByDone(messages, nonMonitorWorkers)) {
      this.dormant = true;
      return {
        stalled: false,
        quietBecauseDone: true,
        dormant: true,
        diagnosis: "none",
        head,
        idleWorkers: [],
        workingWorkers: [],
      };
    }

    const workingWorkers = nonMonitorWorkers
      .filter((w) => w.state === "working")
      .map((w) => w.name);
    const idleWorkerRecords = nonMonitorWorkers.filter(
      (w) => w.state === "waiting" || w.state === "stopped",
    );
    const idleWorkers = idleWorkerRecords.map((w) => w.name);

    if (workingWorkers.length > 0 || idleWorkers.length === 0) {
      this.consecutiveQuietTicks = 0;
      return {
        stalled: false,
        quietBecauseDone: false,
        dormant: false,
        diagnosis: "none",
        head,
        idleWorkers,
        workingWorkers,
      };
    }

    const causal = this.diagnoseCausalStall(
      nonStallMessages,
      idleWorkerRecords,
      coordinatorRecord,
    );

    // Allow a peer re-ping to escalate to @coordinator after another idleThresholdMs window,
    // while strictly deduplicating all other alerts at the same board head and capping at maxAlerts.
    const canEscalatePeer =
      causal.isPeerEscalation === true &&
      causal.causalSeq !== undefined &&
      this.alertsAtWorkHead < this.maxAlerts &&
      (() => {
        for (const [k, pingTime] of this.rePingedPeerKeys) {
          if (k.startsWith(`${causal.causalSeq}:`) && this.now() - pingTime >= this.idleThresholdMs) {
            return true;
          }
        }
        return false;
      })();

    if (
      (this.lastAlertedHead === head && !canEscalatePeer) ||
      this.alertsAtWorkHead >= this.maxAlerts
    ) {
      if (this.alertsAtWorkHead >= this.maxAlerts) {
        this.dormant = true;
      }
      return {
        stalled: true,
        quietBecauseDone: false,
        dormant: this.dormant,
        diagnosis: causal.diagnosis,
        ...(causal.causalSeq !== undefined ? { causalSeq: causal.causalSeq } : {}),
        ...(causal.causalTarget !== undefined ? { causalTarget: causal.causalTarget } : {}),
        alertCount: this.alertsAtWorkHead,
        head,
        idleWorkers,
        workingWorkers,
      };
    }

    const lastNonStallMessage = nonStallMessages[nonStallMessages.length - 1];
    const lastActivityMs = lastNonStallMessage
      ? Date.parse(lastNonStallMessage.timestamp)
      : Math.max(...nonMonitorWorkers.map((w) => Date.parse(w.updatedAt)));
    const elapsedMs = Number.isFinite(lastActivityMs)
      ? this.now() - lastActivityMs
      : this.idleThresholdMs;

    if (elapsedMs < this.idleThresholdMs) {
      return {
        stalled: false,
        quietBecauseDone: false,
        dormant: false,
        diagnosis: "none",
        head,
        idleWorkers,
        workingWorkers,
      };
    }

    if (
      causal.diagnosis === "unanswered_mention" &&
      causal.causalSeq !== undefined &&
      causal.causalTarget &&
      causal.causalTarget.toLowerCase() !== this.coordinatorName.toLowerCase() &&
      !causal.alertText.startsWith(`@${this.coordinatorName} `)
    ) {
      this.rePingedPeerKeys.set(
        `${causal.causalSeq}:${causal.causalTarget.toLowerCase()}`,
        this.now(),
      );
    } else if (causal.isPeerEscalation && causal.causalSeq !== undefined) {
      for (const k of [...this.rePingedPeerKeys.keys()]) {
        if (k.startsWith(`${causal.causalSeq}:`)) {
          this.rePingedPeerKeys.set(k, Number.MAX_SAFE_INTEGER);
        }
      }
    }

    const alertMessage = await this.board.append({
      agent: this.monitorName,
      text: causal.alertText,
      kind: "stall",
      timestamp: new Date(this.now()).toISOString(),
    });
    this.lastAlertedHead = alertMessage.seq;
    this.alertsAtWorkHead += 1;

    const result: StallCheckResult = {
      stalled: true,
      quietBecauseDone: false,
      dormant: this.dormant,
      diagnosis: causal.diagnosis,
      ...(causal.causalSeq !== undefined ? { causalSeq: causal.causalSeq } : {}),
      ...(causal.causalTarget !== undefined ? { causalTarget: causal.causalTarget } : {}),
      alertCount: this.alertsAtWorkHead,
      head: alertMessage.seq,
      idleWorkers,
      workingWorkers,
      alertMessage,
    };
    this.onStallDetected?.(result);
    return result;
  }
}
