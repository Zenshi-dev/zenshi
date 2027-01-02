import { EventEmitter } from "node:events";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { createAbortError, withPathQueue } from "./fs-utils.js";

export const DEFAULT_BOARD_CHANNEL = "main";
export const DEFAULT_READ_LIMIT = 20;
export const MAX_READ_LIMIT = 500;

export type BoardMessageKind = "message" | "brief" | "done" | "stall" | "system";

export type BoardMentionType = "member" | "all" | "channel";

export interface BoardMention {
  readonly type: BoardMentionType;
  readonly target: string;
  readonly raw: string;
}

export interface BoardMessage {
  readonly seq: number;
  readonly agent: string;
  readonly channel: string;
  readonly text: string;
  readonly timestamp: string;
  readonly kind: BoardMessageKind;
  readonly replyTo?: number;
  readonly mentions: readonly BoardMention[];
}

export interface AppendBoardMessageInput {
  readonly agent: string;
  readonly text: string;
  readonly channel?: string;
  readonly kind?: BoardMessageKind;
  readonly replyTo?: number;
  readonly timestamp?: string;
}

export interface ReadBoardOptions {
  readonly since?: number;
  readonly seqs?: readonly number[];
  readonly channel?: string;
  readonly agent?: string;
  readonly limit?: number;
}

export interface ReadBoardResult {
  readonly messages: readonly BoardMessage[];
  readonly head: number;
  readonly truncated: boolean;
}

export interface WaitForMentionOptions {
  readonly signal?: AbortSignal;
  readonly isIdle?: () => boolean;
  readonly mentionsOnly?: boolean;
  readonly group?: string;
  readonly channels?: readonly string[];
  readonly timeoutMs?: number;
  readonly pollIntervalMs?: number;
}

export interface SwarmBoardOptions {
  readonly filePath: string;
  readonly pollIntervalMs?: number;
}

const MENTION_REGEX = /(^|[^a-zA-Z0-9._%+-])@(#?[a-zA-Z0-9][a-zA-Z0-9_-]{0,31})\b/g;

/**
 * Parse `@name`, `@prefix`, `@all`, and `@#channel` mentions from board text
 * while ignoring email addresses such as `user@example.com`.
 */
export function parseMentions(text: string): readonly BoardMention[] {
  const results: BoardMention[] = [];
  const seen = new Set<string>();
  MENTION_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null = MENTION_REGEX.exec(text);
  while (match !== null) {
    const token = match[2];
    if (token !== undefined) {
      const normalized = token.toLowerCase();
      let mention: BoardMention;
      if (normalized === "all") {
        mention = { type: "all", target: "all", raw: `@${token}` };
      } else if (normalized.startsWith("#")) {
        const channelName = normalized.slice(1);
        if (channelName.length === 0) {
          match = MENTION_REGEX.exec(text);
          continue;
        }
        mention = { type: "channel", target: channelName, raw: `@${token}` };
      } else {
        mention = { type: "member", target: normalized, raw: `@${token}` };
      }

      const key = `${mention.type}:${mention.target}`;
      if (!seen.has(key)) {
        seen.add(key);
        results.push(mention);
      }
    }
    match = MENTION_REGEX.exec(text);
  }

  return results;
}

/**
 * Detect whether a board post carries the `[done]` completion marker (either at
 * the start of the text or immediately following leading `@mention` tokens).
 */
export function isDoneMessage(text: string): boolean {
  return /^(?:(?:\s*@(?:#?[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}))*\s*)\[done\](?:\s|$|:|-)/i.test(
    text.trim(),
  );
}

/**
 * Detect whether a board post carries the `[stall]` monitor alert marker.
 */
export function isStallMessage(text: string): boolean {
  return /^(?:(?:\s*@(?:#?[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}))*\s*)\[stall\](?:\s|$|:|-)/i.test(
    text.trim(),
  );
}

/**
 * Determine whether a message's parsed mentions address a specific member via
 * exact name (`@worker-1`), numbered group prefix (`@worker` matching `worker-1`
 * or an explicit `group`), broadcast (`@all`), or subscribed channel (`@#chan`).
 */
export function matchesMemberMention(
  mentions: readonly BoardMention[],
  memberName: string,
  options: {
    readonly group?: string;
    readonly channels?: readonly string[];
    readonly observeAllChannels?: boolean;
  } = {},
): boolean {
  const normalizedName = memberName.trim().toLowerCase();
  const normalizedGroup = options.group?.trim().toLowerCase();
  const channelSet = new Set(
    (options.channels ?? []).map((ch) => ch.trim().toLowerCase()).filter((ch) => ch.length > 0),
  );
  const observeAll =
    options.observeAllChannels ??
    (normalizedName === "coordinator" ||
      normalizedName === "monitor" ||
      normalizedName === "stall-monitor" ||
      normalizedName === "narrator");

  for (const mention of mentions) {
    if (mention.type === "all") {
      return true;
    }
    if (mention.type === "channel") {
      if (mention.target !== DEFAULT_BOARD_CHANNEL && (observeAll || channelSet.has(mention.target))) {
        return true;
      }
      continue;
    }
    if (mention.target === normalizedName) {
      return true;
    }
    if (normalizedGroup && mention.target === normalizedGroup) {
      return true;
    }
    if (normalizedName.startsWith(`${mention.target}-`)) {
      const suffix = normalizedName.slice(mention.target.length + 1);
      if (/^\d+$/.test(suffix)) {
        return true;
      }
    }
  }

  return false;
}

function normalizeChannel(channel?: string): string {
  const trimmed = (channel ?? DEFAULT_BOARD_CHANNEL).trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : DEFAULT_BOARD_CHANNEL;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBoardMessageKind(value: unknown): value is BoardMessageKind {
  return (
    value === "message" ||
    value === "brief" ||
    value === "done" ||
    value === "stall" ||
    value === "system"
  );
}

function parseBoardLine(line: string): BoardMessage | undefined {
  const trimmed = line.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    // Gracefully ignore truncated or corrupted trailing JSONL entries.
    return undefined;
  }
  if (!isRecord(parsed)) {
    return undefined;
  }
  if (
    typeof parsed.seq !== "number" ||
    !Number.isInteger(parsed.seq) ||
    parsed.seq <= 0 ||
    typeof parsed.agent !== "string" ||
    typeof parsed.text !== "string"
  ) {
    return undefined;
  }

  const channel =
    typeof parsed.channel === "string" && parsed.channel.trim().length > 0
      ? normalizeChannel(parsed.channel)
      : DEFAULT_BOARD_CHANNEL;
  const timestamp =
    typeof parsed.timestamp === "string" && parsed.timestamp.length > 0
      ? parsed.timestamp
      : new Date(0).toISOString();
  const kind: BoardMessageKind = isBoardMessageKind(parsed.kind) ? parsed.kind : "message";
  const replyTo =
    typeof parsed.replyTo === "number" && Number.isInteger(parsed.replyTo) && parsed.replyTo > 0
      ? parsed.replyTo
      : undefined;

  const mentions = parseMentions(parsed.text);
  return {
    seq: parsed.seq,
    agent: parsed.agent,
    channel,
    text: parsed.text,
    timestamp,
    kind,
    ...(replyTo !== undefined ? { replyTo } : {}),
    mentions,
  };
}

/**
 * Append-only, file-backed swarm message board (`board.jsonl`) with monotonic
 * sequence numbers, `@mention` parsing, and reactive event-driven wakeups.
 */
export class SwarmBoard {
  public readonly filePath: string;
  private readonly defaultPollIntervalMs: number;
  private readonly emitter = new EventEmitter();
  private readonly activeWatchers = new Set<fs.FSWatcher>();
  private readonly activeTimers = new Set<NodeJS.Timeout>();
  private tip?: { readonly stat: fs.Stats; readonly head: number; readonly separator: string };
  private disposed = false;

  public constructor(pathOrOptions: string | SwarmBoardOptions) {
    if (typeof pathOrOptions === "string") {
      this.filePath = path.resolve(pathOrOptions);
      this.defaultPollIntervalMs = 100;
    } else {
      this.filePath = path.resolve(pathOrOptions.filePath);
      this.defaultPollIntervalMs = Math.max(20, pathOrOptions.pollIntervalMs ?? 100);
    }
    this.emitter.setMaxListeners(0);
  }

  public async init(): Promise<void> {
    await fsp.mkdir(path.dirname(this.filePath), { recursive: true });
    try {
      await fsp.access(this.filePath);
    } catch {
      await fsp.writeFile(this.filePath, "", "utf8");
    }
  }

  private async loadAllMessages(): Promise<BoardMessage[]> {
    let raw: string;
    try {
      raw = await fsp.readFile(this.filePath, "utf8");
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === "ENOENT") {
        return [];
      }
      throw err;
    }

    const lines = raw.split(/\r?\n/);
    const messages: BoardMessage[] = [];
    for (const line of lines) {
      const msg = parseBoardLine(line);
      if (msg !== undefined) {
        messages.push(msg);
      }
    }
    messages.sort((a, b) => a.seq - b.seq);
    return messages;
  }

  /** Reuse the sequence watermark only while the file still matches our last write. */
  private async readTip() {
    const stat = await fsp.stat(this.filePath).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== "ENOENT") throw err;
      return undefined;
    });
    if (!stat) {
      this.tip = undefined;
      return { head: 0, size: 0, separator: "" };
    }
    const cached = this.tip;
    if (cached && cached.stat.dev === stat.dev && cached.stat.ino === stat.ino &&
        cached.stat.size === stat.size && cached.stat.mtimeMs === stat.mtimeMs && cached.stat.ctimeMs === stat.ctimeMs) {
      return { head: cached.head, size: stat.size, separator: cached.separator };
    }
    // Other writers or a replaced log invalidate the watermark. Recompute the
    // highest valid sequence even if the final line was only partially written.
    const raw = stat.size ? await fsp.readFile(this.filePath, "utf8") : "";
    let head = 0;
    for (const line of raw.split("\n")) head = Math.max(head, parseBoardLine(line)?.seq ?? 0);
    const separator = raw && !raw.endsWith("\n") ? "\n" : "";
    this.tip = { stat, head, separator };
    return { head, size: stat.size, separator };
  }

  public async getHead(): Promise<number> {
    return (await this.readTip()).head;
  }

  public async append(input: AppendBoardMessageInput): Promise<BoardMessage> {
    const agent = input.agent.trim();
    if (agent.length === 0) {
      throw new Error("Board message requires a non-empty agent name.");
    }
    const text = input.text.trim();
    if (text.length === 0) {
      throw new Error("Board message text cannot be empty.");
    }
    const preMentions = parseMentions(text);
    if (preMentions.some((m) => m.type === "channel" && m.target === DEFAULT_BOARD_CHANNEL)) {
      throw new Error(
        'Channel broadcast "@#main" is refused; address specific @members, @groups, or a topic channel @#<channel>.',
      );
    }

    const message = await withPathQueue(this.filePath, async () => {
      await fsp.mkdir(path.dirname(this.filePath), { recursive: true });
      const { head, size, separator } = await this.readTip();
      const seq = head + 1;
      const channel = normalizeChannel(input.channel);
      const timestamp = input.timestamp ?? new Date().toISOString();
      const mentions = parseMentions(text);
      const inferredKind: BoardMessageKind =
        input.kind ??
        (isDoneMessage(text) ? "done" : isStallMessage(text) ? "stall" : "message");

      const record: BoardMessage = {
        seq,
        agent,
        channel,
        text,
        timestamp,
        kind: inferredKind,
        ...(input.replyTo !== undefined && input.replyTo > 0
          ? { replyTo: input.replyTo }
          : {}),
        mentions,
      };

      const serialized = `${separator}${JSON.stringify(record)}\n`;
      await fsp.appendFile(this.filePath, serialized, "utf8");
      const stat = await fsp.stat(this.filePath).catch(() => undefined);
      this.tip = stat && stat.size === size + Buffer.byteLength(serialized)
        ? { stat, head: seq, separator: "" } : undefined;
      return record;
    });

    this.emitter.emit("message", message);
    return message;
  }

  public async readBoard(options: ReadBoardOptions = {}): Promise<ReadBoardResult> {
    const all = await this.loadAllMessages();
    const head = all[all.length - 1]?.seq ?? 0;

    if (options.seqs !== undefined) {
      const wanted = new Set(options.seqs);
      const matched = all.filter((msg) => wanted.has(msg.seq));
      return { messages: matched, head, truncated: false };
    }

    let filtered = all;
    if (options.channel !== undefined) {
      const targetChannel = normalizeChannel(options.channel);
      filtered = filtered.filter((msg) => msg.channel === targetChannel);
    }
    if (options.agent !== undefined) {
      const targetAgent = options.agent.trim().toLowerCase();
      filtered = filtered.filter((msg) => msg.agent.toLowerCase() === targetAgent);
    }

    const limit = Math.min(
      MAX_READ_LIMIT,
      Math.max(1, options.limit ?? DEFAULT_READ_LIMIT),
    );

    if (options.since !== undefined) {
      const after = filtered.filter((msg) => msg.seq > options.since!);
      const truncated = after.length > limit;
      return {
        messages: truncated ? after.slice(0, limit) : after,
        head,
        truncated,
      };
    }

    const truncated = filtered.length > limit;
    return {
      messages: truncated ? filtered.slice(filtered.length - limit) : filtered,
      head,
      truncated,
    };
  }

  /**
   * Subscribe to newly appended in-process board messages. Returns an unsubscribe callback.
   */
  public onMessage(listener: (message: BoardMessage) => void): () => void {
    this.emitter.on("message", listener);
    return () => {
      this.emitter.off("message", listener);
    };
  }

  /**
   * Park reactively until a message with `seq > since` arrives that matches the
   * caller's wakeup rules (by default `@memberName`, `@groupPrefix`, `@all`, or
   * subscribed `@#channel`; self-authored messages never trigger a wakeup).
   * Returns every message posted after `since` so nothing is missed.
   */
  public async waitForMention(
    memberName: string,
    since: number,
    optionsOrSignal?: WaitForMentionOptions | AbortSignal,
  ): Promise<readonly BoardMessage[]> {
    const options: WaitForMentionOptions =
      optionsOrSignal !== undefined && "aborted" in optionsOrSignal
        ? { signal: optionsOrSignal }
        : (optionsOrSignal ?? {});

    const {
      signal,
      mentionsOnly = true,
      group,
      channels,
      timeoutMs,
      pollIntervalMs = this.defaultPollIntervalMs,
    } = options;

    if (this.disposed) {
      throw createAbortError("SwarmBoard has been disposed.");
    }
    if (signal?.aborted) {
      throw createAbortError("waitForMention aborted.");
    }

    const normalizedMember = memberName.trim().toLowerCase();
    const shouldWakeFor = (msg: BoardMessage): boolean => {
      if (msg.seq <= since) {
        return false;
      }
      if (msg.agent.trim().toLowerCase() === normalizedMember) {
        return false;
      }
      if (!mentionsOnly || (normalizedMember === "coordinator" && msg.kind === "done")) {
        return true;
      }
      return matchesMemberMention(msg.mentions, normalizedMember, {
        ...(group !== undefined ? { group } : {}),
        ...(channels !== undefined ? { channels } : {}),
      });
    };

    const checkExisting = async (): Promise<readonly BoardMessage[] | undefined> => {
      const idleAtStart = options.isIdle?.();
      if (since >= await this.getHead()) return idleAtStart && options.isIdle?.() ? [] : undefined;
      const all = await this.loadAllMessages();
      const after = all.filter((msg) => msg.seq > since);
      if (after.some(shouldWakeFor) || (idleAtStart && options.isIdle?.())) {
        return after;
      }
      return undefined;
    };

    const immediate = await checkExisting();
    if (signal?.aborted || this.disposed) throw createAbortError("waitForMention aborted.");
    if (immediate !== undefined) return immediate;
    if (timeoutMs === 0) return [];

    return await new Promise<readonly BoardMessage[]>((resolve, reject) => {
      let settled = false;
      let checking = false;
      let recheckQueued = false;
      let watcher: fs.FSWatcher | undefined;
      let pollTimer: NodeJS.Timeout | undefined;
      let timeoutTimer: NodeJS.Timeout | undefined;

      const cleanup = (): void => {
        this.emitter.off("message", onInProcessMessage);
        this.emitter.off("idle", triggerCheck);
        this.emitter.off("dispose", onDispose);
        signal?.removeEventListener("abort", onAbort);
        if (watcher) {
          watcher.close();
          this.activeWatchers.delete(watcher);
          watcher = undefined;
        }
        if (pollTimer) {
          clearInterval(pollTimer);
          this.activeTimers.delete(pollTimer);
          pollTimer = undefined;
        }
        if (timeoutTimer) {
          clearTimeout(timeoutTimer);
          this.activeTimers.delete(timeoutTimer);
          timeoutTimer = undefined;
        }
      };

      const finishResolve = (messages: readonly BoardMessage[]): void => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(messages);
      };

      const finishReject = (err: unknown): void => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      const triggerCheck = (): void => {
        if (settled) return;
        if (checking) {
          recheckQueued = true;
          return;
        }
        checking = true;
        void checkExisting()
          .then((matched) => {
            checking = false;
            if (matched !== undefined) {
              finishResolve(matched);
              return;
            }
            if (recheckQueued && !settled) {
              recheckQueued = false;
              triggerCheck();
            }
          })
          .catch((err) => {
            checking = false;
            finishReject(err);
          });
      };

      const onInProcessMessage = (msg: BoardMessage): void => {
        if (shouldWakeFor(msg)) {
          triggerCheck();
        }
      };

      const onAbort = (): void => {
        finishReject(createAbortError("waitForMention aborted."));
      };

      const onDispose = (): void => {
        finishReject(createAbortError("SwarmBoard disposed."));
      };

      this.emitter.on("message", onInProcessMessage);
      if (options.isIdle) this.emitter.on("idle", triggerCheck);
      this.emitter.once("dispose", onDispose);
      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true });
      }

      // Watch directory/file for cross-process appends if file already exists.
      try {
        const parentDir = path.dirname(this.filePath);
        const targetBase = path.basename(this.filePath).toLowerCase();
        if (fs.existsSync(parentDir)) {
          // Windows reports long names in directory change events even when a
          // caller opened the project through an 8.3 alias. Watch the native path.
          const watchDir = process.platform === "win32" ? fs.realpathSync.native(parentDir) : parentDir;
          watcher = fs.watch(watchDir, (_eventType, filename) => {
            if (!filename || filename.toLowerCase() === targetBase) {
              triggerCheck();
            }
          });
          watcher.on("error", () => {
            // Fall back silently to poll interval if OS file watch emits transient error.
          });
          this.activeWatchers.add(watcher);
        }
      } catch {
        // Fallback polling below still guarantees wakeup.
      }

      pollTimer = setInterval(triggerCheck, Math.max(20, pollIntervalMs));
      this.activeTimers.add(pollTimer);

      if (timeoutMs !== undefined && timeoutMs >= 0) {
        timeoutTimer = setTimeout(() => {
          finishResolve([]);
        }, timeoutMs);
        this.activeTimers.add(timeoutTimer);
      }

      // Re-check once after attaching listeners to eliminate any window between initial read and subscribe.
      triggerCheck();
    });
  }

  public notifyIdle(): void {
    this.emitter.emit("idle");
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.emitter.emit("dispose");
    for (const watcher of this.activeWatchers) {
      watcher.close();
    }
    this.activeWatchers.clear();
    for (const timer of this.activeTimers) {
      clearTimeout(timer);
      clearInterval(timer);
    }
    this.activeTimers.clear();
    this.emitter.removeAllListeners();
  }
}
