import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  CircleDot,
  Copy,
  Eye,
  EyeOff,
  FileCode2,
  GitBranch,
  Hash,
  Image as ImageIcon,
  LayoutGrid,
  MessageSquare,
  Network,
  Pause,
  Play,
  RefreshCw,
  Search,
  SkipBack,
  Users,
  X,
} from "lucide-react";
import type {
  ModelEndpointConfig,
  SwarmBoardMessageItem,
  SwarmMemberItem,
  SwarmMemberState,
  SwarmOverviewSnapshot,
  SwarmPlanThreadItem,
  SwarmScreenshotItem,
} from "../../../shared/contracts.js";
import { useI18n } from "../../lib/i18n.js";
import { formatModelDisplayName } from "../../lib/model-display.js";

export interface SwarmTabProps {
  readonly swarm: SwarmOverviewSnapshot;
  readonly endpoints?: readonly ModelEndpointConfig[];
  readonly activeSwarmModel?: string;
  readonly onUpdateSwarmModel?: (model: string | null) => void;
  readonly onRefresh?: () => void;
}

export interface SwarmThreadSummary {
  readonly thread: SwarmPlanThreadItem;
  readonly totalCount: number;
  readonly doneCount: number;
  readonly inProgressCount: number;
  readonly blockedCount: number;
  readonly pendingCount: number;
  readonly progressPct: number;
  readonly owners: readonly string[];
}

export interface SwarmGroupedSummary {
  readonly threadSummaries: readonly SwarmThreadSummary[];
  readonly memberGroups: Readonly<Record<SwarmMemberState, readonly SwarmMemberItem[]>>;
  readonly counts: {
    readonly working: number;
    readonly waiting: number;
    readonly stopped: number;
    readonly killed: number;
    readonly totalMembers: number;
    readonly tasksDone: number;
    readonly tasksTotal: number;
  };
}

export interface BoardTextSegment {
  readonly kind: "text" | "mention" | "tag";
  readonly value: string;
  readonly tagKind?: "done" | "stall";
}

export interface SwarmTopologyEdge {
  readonly from: string;
  readonly to: string;
  readonly count: number;
  readonly lastKind: "mention" | "done" | "stall";
  readonly isLatestStep?: boolean;
}

export interface SwarmTopologyOptions {
  readonly maxStep?: number;
  readonly hideInactive?: boolean;
  readonly expandBroadcast?: boolean;
}

export interface SwarmTopologyGraph {
  readonly nodes: readonly {
    readonly name: string;
    readonly state: SwarmMemberState;
    readonly isCoordinator: boolean;
    readonly x: number;
    readonly y: number;
  }[];
  readonly edges: readonly SwarmTopologyEdge[];
}

const MEMBER_STATE_ORDER: readonly SwarmMemberState[] = [
  "working",
  "waiting",
  "stopped",
  "killed",
];

/**
 * Collapse complete numbered worker runs (e.g. `researcher-1`, `researcher-2`,
 * `researcher-3` when all members of `researcher-*` are mentioned) into a single
 * `@researcher` group badge so sharded dispatch posts stay crisp and readable.
 */
export function collapseRecipientGroups(
  mentions: readonly string[],
  rosterMemberNames: readonly string[],
): readonly string[] {
  const cleaned = mentions
    .map((m) => m.trim().replace(/^@/, "").toLowerCase())
    .filter((m) => m.length > 0);
  if (cleaned.length <= 1) {
    return cleaned.map((m) => `@${m}`);
  }

  const groupBuckets = new Map<string, Set<string>>();
  for (const rawName of rosterMemberNames) {
    const lower = rawName.trim().toLowerCase();
    const match = /^([a-z0-9][a-z0-9_-]*)-(\d+)$/.exec(lower);
    if (match?.[1]) {
      const prefix = match[1];
      let bucket = groupBuckets.get(prefix);
      if (!bucket) {
        bucket = new Set<string>();
        groupBuckets.set(prefix, bucket);
      }
      bucket.add(lower);
    }
  }

  const mentionSet = new Set(cleaned);
  const collapsedGroups = new Set<string>();
  const suppressedMembers = new Set<string>();

  for (const [prefix, members] of groupBuckets) {
    if (members.size >= 2 && [...members].every((m) => mentionSet.has(m))) {
      collapsedGroups.add(prefix);
      for (const m of members) {
        suppressedMembers.add(m);
      }
    }
  }

  const out: string[] = [];
  const emitted = new Set<string>();
  for (const item of cleaned) {
    if (suppressedMembers.has(item)) {
      const prefix = item.replace(/-\d+$/, "");
      if (collapsedGroups.has(prefix) && !emitted.has(prefix)) {
        emitted.add(prefix);
        const count = groupBuckets.get(prefix)?.size ?? 0;
        out.push(`@${prefix} (×${count})`);
      }
      continue;
    }
    if (!emitted.has(item)) {
      emitted.add(item);
      out.push(`@${item}`);
    }
  }
  return out;
}

/**
 * Deterministically summarize swarm plan threads and group roster members by
 * lifecycle state (`working`, `waiting`, `stopped`, `killed`).
 */
export function groupSwarmThreadsAndMembers(
  snapshot: SwarmOverviewSnapshot,
): SwarmGroupedSummary {
  const memberGroups: Record<SwarmMemberState, SwarmMemberItem[]> = {
    working: [],
    waiting: [],
    stopped: [],
    killed: [],
  };

  for (const member of snapshot.members) {
    memberGroups[member.state].push(member);
  }

  for (const state of MEMBER_STATE_ORDER) {
    memberGroups[state].sort((a, b) => a.name.localeCompare(b.name));
  }

  let tasksDone = 0;
  let tasksTotal = 0;

  const threadSummaries: SwarmThreadSummary[] = snapshot.threads.map((thread) => {
    let doneCount = 0;
    let inProgressCount = 0;
    let blockedCount = 0;
    let pendingCount = 0;
    const ownerSet = new Set<string>();

    for (const task of thread.tasks) {
      tasksTotal += 1;
      if (task.owner) ownerSet.add(task.owner);
      if (task.status === "done") {
        doneCount += 1;
        tasksDone += 1;
      } else if (task.status === "in_progress") {
        inProgressCount += 1;
      } else if (task.status === "blocked") {
        blockedCount += 1;
      } else {
        pendingCount += 1;
      }
    }

    const totalCount = thread.tasks.length;
    const progressPct = totalCount === 0 ? 0 : Math.round((doneCount / totalCount) * 100);

    return {
      thread,
      totalCount,
      doneCount,
      inProgressCount,
      blockedCount,
      pendingCount,
      progressPct,
      owners: [...ownerSet].sort((a, b) => a.localeCompare(b)),
    };
  });

  return {
    threadSummaries,
    memberGroups,
    counts: {
      working: memberGroups.working.length,
      waiting: memberGroups.waiting.length,
      stopped: memberGroups.stopped.length,
      killed: memberGroups.killed.length,
      totalMembers: snapshot.members.length,
      tasksDone,
      tasksTotal,
    },
  };
}

/**
 * Tokenize a board message string into plain text, `@mention` tokens (ignoring
 * email addresses such as `name@domain.com`), and `[done]`/`[stall]` status tags.
 */
export function tokenizeBoardMessage(text: string): readonly BoardTextSegment[] {
  if (!text) return [];
  const tokenRe =
    /(^|[^a-zA-Z0-9._%+-])(@#?[a-zA-Z0-9][a-zA-Z0-9_-]{0,31})\b|(\[(?:done|stall)\])/gi;
  const segments: BoardTextSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match[2] !== undefined) {
      const prefix = match[1] ?? "";
      const mentionStart = match.index + prefix.length;
      if (mentionStart > lastIndex) {
        segments.push({ kind: "text", value: text.slice(lastIndex, mentionStart) });
      }
      segments.push({ kind: "mention", value: match[2] });
      lastIndex = mentionStart + match[2].length;
    } else if (match[3] !== undefined) {
      if (match.index > lastIndex) {
        segments.push({ kind: "text", value: text.slice(lastIndex, match.index) });
      }
      const lower = match[3].toLowerCase();
      segments.push({
        kind: "tag",
        value: match[3],
        tagKind: lower === "[done]" ? "done" : "stall",
      });
      lastIndex = match.index + match[3].length;
    }
  }

  if (lastIndex < text.length) {
    segments.push({ kind: "text", value: text.slice(lastIndex) });
  }

  return segments;
}

/**
 * Build radial `@mention` collaboration topology coordinates and directed edges
 * from swarm members and message board history (supporting post-by-post replay slicing,
 * inactive filtering, and `@all` / `@#channel` broadcast expansion).
 */
export function buildSwarmTopologyGraph(
  snapshot: SwarmOverviewSnapshot,
  options: SwarmTopologyOptions = {},
): SwarmTopologyGraph {
  const hideInactive = options.hideInactive ?? false;
  const expandBroadcast = options.expandBroadcast ?? true;
  const visibleMessages =
    options.maxStep !== undefined
      ? snapshot.messages.slice(0, Math.max(0, Math.min(options.maxStep, snapshot.messages.length)))
      : snapshot.messages;
  const latestSeq = visibleMessages[visibleMessages.length - 1]?.seq;

  const known = new Map<string, SwarmMemberState>();
  const channelSubs = new Map<string, readonly string[]>();
  for (const ch of snapshot.channels ?? []) {
    channelSubs.set(
      ch.name.toLowerCase(),
      ch.subscribers.map((s) => s.toLowerCase()),
    );
  }
  for (const m of snapshot.members) {
    if (hideInactive && (m.state === "stopped" || m.state === "killed")) {
      continue;
    }
    known.set(m.name.toLowerCase(), m.state);
    for (const c of m.channels ?? []) {
      const prev = channelSubs.get(c.toLowerCase()) ?? [];
      if (!prev.includes(m.name.toLowerCase())) {
        channelSubs.set(c.toLowerCase(), [...prev, m.name.toLowerCase()]);
      }
    }
  }
  if (!hideInactive) {
    for (const msg of visibleMessages) {
      const author = msg.agent.toLowerCase();
      if (!known.has(author)) known.set(author, "waiting");
      for (const target of msg.mentions) {
        const clean = target.replace(/^@/, "").toLowerCase();
        if (clean && clean !== "all" && !clean.startsWith("#") && !known.has(clean)) {
          known.set(clean, "waiting");
        }
      }
    }
  }

  const names = [...known.keys()];
  if (names.length === 0) {
    return { nodes: [], edges: [] };
  }

  const cx = 160;
  const cy = 110;
  const radius = names.length <= 2 ? 64 : 78;

  const coordIdx = names.findIndex((n) => n === "coordinator");
  const ordered =
    coordIdx >= 0 ? ["coordinator", ...names.filter((n) => n !== "coordinator")] : names;

  const nodes = ordered.map((name, idx) => {
    const isCoordinator = name === "coordinator";
    if (isCoordinator && ordered.length > 2) {
      return {
        name,
        state: known.get(name) ?? "working",
        isCoordinator: true,
        x: cx,
        y: cy,
      };
    }
    const ringIndex = ordered[0] === "coordinator" && ordered.length > 2 ? idx - 1 : idx;
    const ringTotal =
      ordered[0] === "coordinator" && ordered.length > 2 ? ordered.length - 1 : ordered.length;
    const angle = (ringIndex / Math.max(1, ringTotal)) * Math.PI * 2 - Math.PI / 2;
    return {
      name,
      state: known.get(name) ?? "waiting",
      isCoordinator,
      x: Math.round(cx + Math.cos(angle) * radius),
      y: Math.round(cy + Math.sin(angle) * radius),
    };
  });

  const edgeMap = new Map<string, SwarmTopologyEdge>();
  for (const msg of visibleMessages) {
    const from = msg.agent.toLowerCase();
    if (!known.has(from)) continue;
    const isDone = msg.kind === "done" || /\[done\]/i.test(msg.text);
    const isStall = msg.kind === "stall" || /\[stall\]/i.test(msg.text);
    const edgeKind: SwarmTopologyEdge["lastKind"] = isStall
      ? "stall"
      : isDone
        ? "done"
        : "mention";
    const isLatestStep = latestSeq !== undefined && msg.seq === latestSeq;

    for (const rawTarget of msg.mentions) {
      const target = rawTarget.replace(/^@/, "").toLowerCase();
      if (!target || target === from) continue;

      let targets: string[] = [];
      if (target === "all") {
        if (expandBroadcast) {
          targets = ordered.filter((n) => n !== from);
        }
      } else if (target.startsWith("#")) {
        if (expandBroadcast) {
          const chName = target.slice(1);
          targets = (channelSubs.get(chName) ?? []).filter((n) => n !== from && known.has(n));
        }
      } else if (known.has(target)) {
        targets = [target];
      } else {
        // Expand numbered group mention `@builder` -> `builder-1..k`
        targets = ordered.filter(
          (n) =>
            n !== from &&
            n.startsWith(`${target}-`) &&
            /^\d+$/.test(n.slice(target.length + 1)),
        );
      }

      for (const to of targets) {
        if (!known.has(to)) continue;
        const key = `${from}->${to}`;
        const prev = edgeMap.get(key);
        edgeMap.set(key, {
          from,
          to,
          count: (prev?.count ?? 0) + 1,
          lastKind: edgeKind,
          isLatestStep: isLatestStep || prev?.isLatestStep === true && msg.seq === latestSeq,
        });
      }
    }
  }

  return {
    nodes,
    edges: [...edgeMap.values()],
  };
}

function formatShortTime(input: string | number): string {
  const date = typeof input === "number" ? new Date(input) : new Date(input);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function getMemberDotColor(state: SwarmMemberState): string {
  switch (state) {
    case "working":
      return "var(--zenshi-success)";
    case "waiting":
      return "var(--zenshi-warning)";
    case "killed":
      return "var(--zenshi-danger)";
    case "stopped":
      return "var(--zenshi-muted)";
  }
}

/**
 * Multi-segment SVG progress ring summarizing `done`, `in_progress`, and `blocked`
 * task fractions across all Swarm plan threads.
 */
function SwarmMultiSegmentRing({
  done,
  inProgress,
  blocked,
  total,
}: {
  readonly done: number;
  readonly inProgress: number;
  readonly blocked: number;
  readonly total: number;
}) {
  const r = 10;
  const c = 2 * Math.PI * r;
  const safeTotal = Math.max(1, total);
  const doneLen = (done / safeTotal) * c;
  const progLen = (inProgress / safeTotal) * c;
  const blockLen = (blocked / safeTotal) * c;

  return (
    <svg
      viewBox="0 0 28 28"
      className="h-7 w-7 shrink-0 -rotate-90"
      aria-hidden="true"
      data-testid="swarm-progress-ring"
    >
      <circle
        cx="14"
        cy="14"
        r={r}
        fill="none"
        stroke="var(--zenshi-fill-muted)"
        strokeWidth="3"
      />
      {doneLen > 0 ? (
        <circle
          cx="14"
          cy="14"
          r={r}
          fill="none"
          stroke="var(--zenshi-success)"
          strokeWidth="3"
          strokeDasharray={`${doneLen} ${c}`}
          strokeDashoffset={0}
        />
      ) : null}
      {progLen > 0 ? (
        <circle
          cx="14"
          cy="14"
          r={r}
          fill="none"
          stroke="var(--zenshi-primary)"
          strokeWidth="3"
          strokeDasharray={`${progLen} ${c}`}
          strokeDashoffset={-doneLen}
        />
      ) : null}
      {blockLen > 0 ? (
        <circle
          cx="14"
          cy="14"
          r={r}
          fill="none"
          stroke="var(--zenshi-danger)"
          strokeWidth="3"
          strokeDasharray={`${blockLen} ${c}`}
          strokeDashoffset={-(doneLen + progLen)}
        />
      ) : null}
    </svg>
  );
}

/**
 * Procedural pixel-crisp Zenshi colony drone sprite with lifecycle frame animations.
 */
export function ZenshiSwarmUnitSprite({
  state,
  isCoordinator = false,
}: {
  readonly state: SwarmMemberState;
  readonly isCoordinator?: boolean;
}) {
  const isWorking = state === "working";
  const isWaiting = state === "waiting";
  const isSleeping = state === "stopped";
  const isOffline = state === "killed";

  const bodyFill = isOffline
    ? "var(--zenshi-muted)"
    : isCoordinator
      ? "var(--zenshi-warning)"
      : "var(--zenshi-mascot-body)";
  const hiFill = isOffline ? "var(--zenshi-border-strong)" : "var(--zenshi-mascot-highlight)";
  const shadeFill = isOffline ? "var(--zenshi-border)" : "var(--zenshi-mascot-shade)";

  return (
    <svg
      viewBox="0 0 24 20"
      width="48"
      height="40"
      shapeRendering="crispEdges"
      aria-hidden="true"
      style={isOffline ? { opacity: 0.45 } : undefined}
    >
      <rect
        x="7"
        y="18"
        width="10"
        height="1"
        fill="var(--zenshi-border-strong)"
        opacity={isSleeping ? "0.8" : "0.35"}
      />

      {isCoordinator ? (
        <g>
          <rect x="8" y="2" width="1" height="2" fill="var(--zenshi-mascot-glow)" />
          <rect x="11" y="1" width="2" height="3" fill="var(--zenshi-mascot-glow)" />
          <rect x="15" y="2" width="1" height="2" fill="var(--zenshi-mascot-glow)" />
          <rect x="8" y="4" width="8" height="1" fill="var(--zenshi-mascot-highlight)" />
        </g>
      ) : (
        <g>
          <rect
            x="11"
            y="2"
            width="2"
            height="1"
            fill={isWorking ? "var(--zenshi-success)" : "var(--zenshi-mascot-glow)"}
          />
          <rect x="11" y="3" width="2" height="2" fill={shadeFill} />
        </g>
      )}

      {isSleeping || isOffline ? (
        <g>
          <rect x="4" y="10" width="2" height="3" fill="var(--zenshi-mascot-wing)" opacity="0.6" />
          <rect x="18" y="10" width="2" height="3" fill="var(--zenshi-mascot-wing)" opacity="0.6" />
        </g>
      ) : (
        <>
          <g>
            <rect x="2" y="7" width="4" height="2" fill="var(--zenshi-mascot-wing)" />
            <rect x="3" y="9" width="3" height="1" fill="var(--zenshi-mascot-highlight)" />
            <rect x="18" y="7" width="4" height="2" fill="var(--zenshi-mascot-wing)" />
            <rect x="18" y="9" width="3" height="1" fill="var(--zenshi-mascot-highlight)" />
            <animate
              attributeName="opacity"
              values="1;0;1"
              dur={isWorking ? "0.22s" : "0.85s"}
              calcMode="discrete"
              repeatCount="indefinite"
            />
          </g>
          <g opacity="0">
            <rect x="2" y="10" width="4" height="2" fill="var(--zenshi-mascot-wing)" />
            <rect x="18" y="10" width="4" height="2" fill="var(--zenshi-mascot-wing)" />
            <animate
              attributeName="opacity"
              values="0;1;0"
              dur={isWorking ? "0.22s" : "0.85s"}
              calcMode="discrete"
              repeatCount="indefinite"
            />
          </g>
        </>
      )}

      <rect x="7" y="5" width="10" height="1" fill={hiFill} />
      <rect x="6" y="6" width="12" height="9" fill={bodyFill} />
      <rect x="7" y="6" width="4" height="1" fill={hiFill} />
      <rect x="7" y="15" width="10" height="1" fill={shadeFill} />

      {isSleeping || isOffline ? (
        <g>
          <rect x="8" y="10" width="2" height="1" fill="var(--zenshi-mascot-eye)" />
          <rect x="14" y="10" width="2" height="1" fill="var(--zenshi-mascot-eye)" />
        </g>
      ) : (
        <g>
          <rect x="8" y="9" width="2" height="2" fill="var(--zenshi-mascot-eye)" />
          <rect x="8" y="9" width="1" height="1" fill={hiFill} />
          <rect x="14" y="9" width="2" height="2" fill="var(--zenshi-mascot-eye)" />
          <rect x="14" y="9" width="1" height="1" fill={hiFill} />
        </g>
      )}

      <rect x="8" y="16" width="2" height="1" fill={shadeFill} />
      <rect x="14" y="16" width="2" height="1" fill={shadeFill} />

      {isSleeping ? (
        <g fill="var(--zenshi-muted)">
          <rect x="19" y="2" width="3" height="1" />
          <rect x="20" y="3" width="1" height="1" />
          <rect x="19" y="4" width="3" height="1" />
        </g>
      ) : null}

      {isWorking || isWaiting ? (
        <rect
          x="19"
          y="3"
          width="2"
          height="2"
          fill={isWorking ? "var(--zenshi-success)" : "var(--zenshi-warning)"}
        />
      ) : null}
    </svg>
  );
}

type BoardFilterMode = "all" | "done" | "stall";
type SwarmSubView = "colony" | "topology" | "board" | "raw";
type RawFileId = "members.json" | "board.jsonl" | "plan.json";

export function SwarmTab({
  swarm,
  endpoints = [],
  activeSwarmModel,
  onUpdateSwarmModel,
  onRefresh,
}: SwarmTabProps) {
  const { t, locale } = useI18n();
  const isZh = locale.startsWith("zh");
  const [subView, setSubView] = useState<SwarmSubView>("colony");
  const [selectedAgent, setSelectedAgent] = useState<string | null>(null);
  const [selectedChannel, setSelectedChannel] = useState<string>("all");
  const [boardSearch, setBoardSearch] = useState("");
  const [boardFilter, setBoardFilter] = useState<BoardFilterMode>("all");
  const [hideInactive, setHideInactive] = useState(false);
  const [expandBroadcast, setExpandBroadcast] = useState(true);
  const [replayCursor, setReplayCursor] = useState<number | null>(null);
  const [isPlayingReplay, setIsPlayingReplay] = useState(false);
  const [activeRawFile, setActiveRawFile] = useState<RawFileId>("members.json");
  const [copiedRaw, setCopiedRaw] = useState(false);
  const copyRawTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [previewShot, setPreviewShot] = useState<SwarmScreenshotItem | null>(null);

  useEffect(() => {
    return () => {
      if (copyRawTimerRef.current) clearTimeout(copyRawTimerRef.current);
    };
  }, []);

  const summary = useMemo(() => groupSwarmThreadsAndMembers(swarm), [swarm]);
  const totalPosts = swarm.messages.length;
  const effectiveStep = replayCursor === null ? totalPosts : Math.min(replayCursor, totalPosts);

  useEffect(() => {
    if (!isPlayingReplay) return;
    if (totalPosts === 0) {
      setIsPlayingReplay(false);
      return;
    }
    const timer = setInterval(() => {
      setReplayCursor((prev) => {
        const cur = prev === null ? 0 : prev;
        if (cur >= totalPosts) {
          setIsPlayingReplay(false);
          return null;
        }
        return cur + 1;
      });
    }, 850);
    return () => clearInterval(timer);
  }, [isPlayingReplay, totalPosts]);

  const topology = useMemo(
    () =>
      buildSwarmTopologyGraph(swarm, {
        maxStep: effectiveStep,
        hideInactive,
        expandBroadcast,
      }),
    [swarm, effectiveStep, hideInactive, expandBroadcast],
  );

  const stateLabel = (state: SwarmMemberState): string => {
    switch (state) {
      case "working":
        return t("swarm.state.working");
      case "waiting":
        return t("swarm.state.waiting");
      case "stopped":
        return t("swarm.state.stopped");
      case "killed":
        return t("swarm.state.killed");
    }
  };

  const availableChannels = useMemo(() => {
    const names = new Set<string>();
    for (const ch of swarm.channels ?? []) {
      if (!ch.archived) names.add(ch.name.toLowerCase());
    }
    for (const msg of swarm.messages) {
      if (msg.channel) names.add(msg.channel.toLowerCase());
    }
    return [...names];
  }, [swarm.channels, swarm.messages]);

  const rosterNames = useMemo(() => swarm.members.map((m) => m.name), [swarm.members]);

  const filteredMessages = useMemo((): readonly SwarmBoardMessageItem[] => {
    const q = boardSearch.trim().toLowerCase();
    return swarm.messages.filter((msg) => {
      if (selectedChannel !== "all") {
        const msgCh = (msg.channel ?? "main").toLowerCase();
        const mentionsCh = msg.mentions.some(
          (m) => m.replace(/^@/, "").toLowerCase() === `#${selectedChannel}`,
        );
        if (msgCh !== selectedChannel && !mentionsCh) return false;
      }
      if (selectedAgent) {
        const target = selectedAgent.toLowerCase();
        const matchesAuthor = msg.agent.toLowerCase() === target;
        const matchesMention = msg.mentions.some((m) => {
          const clean = m.replace(/^@/, "").toLowerCase();
          return clean === target || (target.startsWith(`${clean}-`) && /^\d+$/.test(target.slice(clean.length + 1)));
        });
        if (!matchesAuthor && !matchesMention) return false;
      }
      if (boardFilter === "done" && msg.kind !== "done" && !/\[done\]/i.test(msg.text)) {
        return false;
      }
      if (boardFilter === "stall" && msg.kind !== "stall" && !/\[stall\]/i.test(msg.text)) {
        return false;
      }
      if (q) {
        const hay = `#${msg.seq} ${msg.agent} ${msg.text}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [swarm.messages, selectedChannel, selectedAgent, boardFilter, boardSearch]);

  const taskStatusTotals = useMemo(() => {
    let inProgress = 0;
    let blocked = 0;
    for (const th of summary.threadSummaries) {
      inProgress += th.inProgressCount;
      blocked += th.blockedCount;
    }
    return { inProgress, blocked };
  }, [summary.threadSummaries]);

  const overallPct =
    summary.counts.tasksTotal === 0
      ? 0
      : Math.round((summary.counts.tasksDone / summary.counts.tasksTotal) * 100);

  const visibleMembers = useMemo(() => {
    const ordered = MEMBER_STATE_ORDER.flatMap((state) => summary.memberGroups[state]);
    if (!hideInactive) return ordered;
    return ordered.filter((m) => m.state === "working" || m.state === "waiting");
  }, [summary.memberGroups, hideInactive]);

  const activeReplayPost =
    effectiveStep > 0 ? swarm.messages[effectiveStep - 1] ?? null : null;

  const rawContent = useMemo(() => {
    if (activeRawFile === "members.json") {
      return (
        swarm.rawFiles?.membersJson ||
        JSON.stringify(
          {
            title: swarm.goal,
            members: swarm.members,
            ...(swarm.channels ? { channels: swarm.channels } : {}),
          },
          null,
          2,
        )
      );
    }
    if (activeRawFile === "board.jsonl") {
      return (
        swarm.rawFiles?.boardJsonl ||
        swarm.messages.map((m) => JSON.stringify(m)).join("\n")
      );
    }
    return (
      swarm.rawFiles?.planJson ||
      JSON.stringify(
        {
          goal: swarm.goal,
          threads: swarm.threads,
          screenshots: swarm.screenshots,
        },
        null,
        2,
      )
    );
  }, [activeRawFile, swarm]);

  return (
    <div className="flex h-full flex-col overflow-hidden text-zenshi-fg" data-testid="aux-swarm-tab">
      {/* Goal Header, Multi-Segment Progress Ring & 4-View Tabs */}
      <div className="border-b border-zenshi-border px-4 pt-3 pb-2">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            {summary.counts.tasksTotal > 0 ? (
              <SwarmMultiSegmentRing
                done={summary.counts.tasksDone}
                inProgress={taskStatusTotals.inProgress}
                blocked={taskStatusTotals.blocked}
                total={summary.counts.tasksTotal}
              />
            ) : null}
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-xs text-zenshi-muted">
                <span
                  className="inline-block h-2 w-2 shrink-0 rounded-full"
                  style={{
                    backgroundColor: swarm.active ? "var(--zenshi-success)" : "var(--zenshi-muted)",
                  }}
                  aria-hidden="true"
                />
                <span className="font-medium text-zenshi-fg-secondary">
                  {swarm.active ? t("swarm.active") : t("swarm.idle")}
                </span>
                <span className="tabular-nums">
                  {summary.counts.working} / {summary.counts.totalMembers}
                </span>
                {summary.counts.tasksTotal > 0 ? (
                  <span className="font-mono text-[11px] tabular-nums">
                    · {summary.counts.tasksDone}/{summary.counts.tasksTotal} ({overallPct}%)
                  </span>
                ) : null}
              </div>
              {swarm.goal.trim().length > 0 && (
                <h2 className="mt-0.5 truncate text-sm font-medium text-zenshi-fg" title={swarm.goal}>
                  {swarm.goal}
                </h2>
              )}
            </div>
          </div>

          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded border border-transparent text-zenshi-muted transition-colors duration-150 motion-reduce:transition-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
              aria-label="Refresh swarm overview"
              title="Refresh swarm overview"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* 4-View Switcher: Colony | Topology Replay | Board | Raw */}
        <div className="mt-2.5 flex flex-wrap items-center gap-1">
          {(
            [
              { id: "colony", Icon: LayoutGrid, label: t("swarm.view.colony") },
              { id: "topology", Icon: Network, label: t("swarm.view.topology") },
              {
                id: "board",
                Icon: MessageSquare,
                label: `${t("swarm.view.board")} (${swarm.messages.length})`,
              },
              {
                id: "raw",
                Icon: FileCode2,
                label: "Raw",
              },
            ] as const
          ).map(({ id, Icon, label }) => (
            <button
              key={id}
              type="button"
              data-testid={`swarm-subview-${id}`}
              onClick={() => setSubView(id)}
              className={`inline-flex h-7 items-center gap-1 rounded px-2 text-[11px] font-medium transition-colors duration-150 motion-reduce:transition-none ${
                subView === id
                  ? "bg-[var(--zenshi-fill-muted)] text-zenshi-fg"
                  : "text-zenshi-muted hover:text-zenshi-fg"
              }`}
            >
              <Icon className="h-3 w-3" />
              <span>{label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto">
        {/* VIEW 1: Animated Zenshi Colony Matrix + Threads + Roster */}
        {subView === "colony" && (
          <>
            <section className="border-b border-zenshi-border px-4 py-3" aria-label="Animated colony">
              <div className="mb-2 flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-zenshi-muted">
                  <Users className="h-3.5 w-3.5" />
                  <span>{t("swarm.workerRoster")}</span>
                </h3>
                <div className="flex items-center gap-2">
                  {(summary.counts.stopped > 0 || summary.counts.killed > 0) && (
                    <button
                      type="button"
                      data-testid="swarm-toggle-hide-inactive"
                      onClick={() => setHideInactive((v) => !v)}
                      className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                    >
                      {hideInactive ? (
                        <Eye className="h-3 w-3" aria-hidden="true" />
                      ) : (
                        <EyeOff className="h-3 w-3" aria-hidden="true" />
                      )}
                      <span>{isZh ? "隐藏休眠" : "Hide inactive"}</span>
                    </button>
                  )}
                  <span className="font-mono text-[11px] tabular-nums text-zenshi-muted">
                    {summary.counts.working}W · {summary.counts.waiting}I · {summary.counts.stopped}P ·{" "}
                    {summary.counts.killed}K
                  </span>
                </div>
              </div>

              {visibleMembers.length === 0 ? (
                <div className="flex items-center gap-3 py-2">
                  <ZenshiSwarmUnitSprite state="stopped" isCoordinator />
                  <p className="text-xs text-zenshi-muted">{t("swarm.noMembers")}</p>
                </div>
              ) : (
                <div className="space-y-1.5">
                  {onUpdateSwarmModel && endpoints.length > 0 ? (
                    <div className="flex items-center justify-between gap-2 pb-0.5 text-[11px] text-zenshi-muted">
                      <span>{isZh ? "当前会话蜂群模型" : "Session swarm model"}</span>
                      <select
                        value={activeSwarmModel ?? ""}
                        onChange={(e) => onUpdateSwarmModel(e.target.value || null)}
                        aria-label={isZh ? "切换当前会话蜂群模型" : "Switch session swarm model"}
                        className="h-6 max-w-[180px] rounded-md border border-zenshi-border bg-zenshi-card px-1.5 font-mono text-[11px] text-zenshi-fg focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
                      >
                        <option value="">{isZh ? "跟随主对话" : "Follow main"}</option>
                        {endpoints
                          .filter((ep) => ep.enabled)
                          .map((ep) => (
                            <option key={ep.id} value={`model/${ep.id}`}>
                              {ep.model || ep.label}
                            </option>
                          ))}
                      </select>
                    </div>
                  ) : null}
                  <div className="divide-y divide-zenshi-border overflow-hidden rounded-md border border-zenshi-border bg-[var(--zenshi-fill-subtle)]">
                    {visibleMembers.map((member) => {
                      const isSelected = selectedAgent === member.name;
                      const isCoord =
                        member.name.toLowerCase() === "coordinator" ||
                        member.role.toLowerCase().includes("coordinator");
                      const readableModel = formatModelDisplayName(member.model, endpoints);
                      return (
                        <button
                          key={member.name}
                          type="button"
                          onClick={() =>
                            setSelectedAgent((prev) => (prev === member.name ? null : member.name))
                          }
                          className={`flex w-full items-center justify-between gap-2.5 px-2.5 py-2 text-left transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                            isCoord
                              ? "border-l-2 border-l-[var(--zenshi-warning)] bg-[var(--zenshi-fill-muted)]"
                              : "border-l-2 border-l-transparent"
                          } ${
                            isSelected ? "bg-[var(--zenshi-fill-muted)]" : "hover:bg-[var(--zenshi-hover)]"
                          }`}
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-2">
                            <div className="shrink-0">
                              <ZenshiSwarmUnitSprite state={member.state} isCoordinator={isCoord} />
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className="inline-block h-2 w-2 shrink-0 rounded-full"
                                  style={{ backgroundColor: getMemberDotColor(member.state) }}
                                />
                                <span className="font-mono text-xs font-medium text-zenshi-fg">
                                  {member.name}
                                </span>
                                <span
                                  className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium ${
                                    isCoord
                                      ? "border border-zenshi-border-strong bg-zenshi-card text-zenshi-warning"
                                      : "text-zenshi-muted"
                                  }`}
                                >
                                  {isCoord ? (isZh ? "主控" : "Lead") : isZh ? "子代理" : "Worker"}
                                </span>
                                <span className="shrink-0 text-[11px] text-zenshi-muted">
                                  {stateLabel(member.state)}
                                </span>
                                {member.forkedFrom ? (
                                  <span className="font-mono text-[11px] text-zenshi-muted">
                                    fork:@{member.forkedFrom}
                                  </span>
                                ) : null}
                                {member.channels?.map((ch) => (
                                  <span
                                    key={ch}
                                    className="font-mono text-[11px] text-zenshi-primary"
                                  >
                                    #{ch}
                                  </span>
                                ))}
                              </div>
                              <div
                                className="mt-0.5 truncate text-[11px]"
                                style={{
                                  color:
                                    member.state === "working"
                                      ? "var(--zenshi-primary)"
                                      : "var(--zenshi-muted)",
                                }}
                              >
                                {member.taskSummary || member.role}
                              </div>
                            </div>
                          </div>

                          <div className="flex shrink-0 flex-col items-end gap-0.5">
                            <span className="inline-flex items-center gap-1 rounded border border-zenshi-border px-1.5 py-0.5 font-mono text-[11px] text-zenshi-muted">
                              <GitBranch className="h-3 w-3" />
                              <span>{member.branch ?? member.workspaceMode}</span>
                            </span>
                            <span
                              className="max-w-[128px] truncate font-mono text-[11px] text-zenshi-fg-secondary"
                              title={member.model}
                            >
                              {readableModel}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </section>

            {/* Thread Groups */}
            <section className="border-b border-zenshi-border px-4 py-3" aria-label="Plan threads">
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-[11px] font-medium uppercase tracking-wide text-zenshi-muted">
                  {t("swarm.threadGroups")}
                </h3>
                <span className="font-mono text-[11px] tabular-nums text-zenshi-muted">
                  {summary.threadSummaries.length}
                </span>
              </div>

              {summary.threadSummaries.length === 0 ? (
                <p className="text-xs text-zenshi-muted">{t("swarm.noThreads")}</p>
              ) : (
                <div className="space-y-2">
                  {summary.threadSummaries.map((item) => (
                    <div
                      key={item.thread.id}
                      className="rounded-md border border-zenshi-border px-3 py-2"
                      style={{ backgroundColor: "var(--zenshi-fill-subtle)" }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-medium text-zenshi-fg">
                          {item.thread.title}
                        </span>
                        <span className="shrink-0 font-mono text-[11px] tabular-nums text-zenshi-muted">
                          {item.doneCount}/{item.totalCount}
                        </span>
                      </div>

                      {item.thread.tasks.length > 0 && (
                        <ul className="mt-2 space-y-1">
                          {item.thread.tasks.map((task) => (
                            <li
                              key={task.id}
                              className="flex items-start justify-between gap-2 text-xs"
                            >
                              <span className="flex min-w-0 items-start gap-1.5">
                                {task.status === "done" ? (
                                  <CheckCircle2
                                    className="mt-0.5 h-3.5 w-3.5 shrink-0"
                                    style={{ color: "var(--zenshi-success)" }}
                                  />
                                ) : task.status === "in_progress" ? (
                                  <CircleDot
                                    className="mt-0.5 h-3.5 w-3.5 shrink-0"
                                    style={{ color: "var(--zenshi-primary)" }}
                                  />
                                ) : task.status === "blocked" ? (
                                  <AlertTriangle
                                    className="mt-0.5 h-3.5 w-3.5 shrink-0"
                                    style={{ color: "var(--zenshi-danger)" }}
                                  />
                                ) : (
                                  <Circle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zenshi-muted" />
                                )}
                                <span
                                  className={
                                    task.status === "done"
                                      ? "text-zenshi-muted"
                                      : "text-zenshi-fg-secondary"
                                  }
                                >
                                  {task.title}
                                </span>
                              </span>
                              {task.owner && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setSelectedAgent((prev) =>
                                      prev === task.owner ? null : (task.owner ?? null),
                                    )
                                  }
                                  className="inline-flex h-6 shrink-0 items-center font-mono text-[11px] text-zenshi-muted transition-colors duration-150 motion-reduce:transition-none hover:text-zenshi-fg"
                                >
                                  @{task.owner}
                                </button>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        )}

        {/* VIEW 2: Interactive Directed @mention Topology Graph + Post-by-Post Replay Scrubber */}
        {subView === "topology" && (
          <section className="border-b border-zenshi-border px-4 py-3" aria-label="Swarm topology">
            {/* Replay Scrubber Controls */}
            <div
              data-testid="swarm-topology-scrubber"
              className="mb-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px]"
            >
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    setIsPlayingReplay(false);
                    setReplayCursor(0);
                  }}
                  aria-label="Step to start"
                  className="inline-flex h-6 w-6 items-center justify-center rounded text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                >
                  <SkipBack className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsPlayingReplay(false);
                    setReplayCursor(Math.max(0, effectiveStep - 1));
                  }}
                  aria-label="Previous post"
                  className="inline-flex h-6 w-6 items-center justify-center rounded text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!isPlayingReplay && effectiveStep >= totalPosts) {
                      setReplayCursor(0);
                    }
                    setIsPlayingReplay((v) => !v);
                  }}
                  aria-label={isPlayingReplay ? "Pause replay" : "Play replay"}
                  className="inline-flex h-6 w-6 items-center justify-center rounded bg-[var(--zenshi-fill-muted)] text-zenshi-fg"
                >
                  {isPlayingReplay ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsPlayingReplay(false);
                    const next = Math.min(totalPosts, effectiveStep + 1);
                    setReplayCursor(next >= totalPosts ? null : next);
                  }}
                  aria-label="Next post"
                  className="inline-flex h-6 w-6 items-center justify-center rounded text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
                <input
                  type="range"
                  min={0}
                  max={Math.max(1, totalPosts)}
                  value={effectiveStep}
                  disabled={totalPosts === 0}
                  onChange={(e) => {
                    setIsPlayingReplay(false);
                    const v = Number.parseInt(e.target.value, 10);
                    setReplayCursor(v >= totalPosts ? null : v);
                  }}
                  aria-label="Topology replay step"
                  className="mx-1 h-1.5 w-20 accent-[var(--zenshi-primary)]"
                />
                <button
                  type="button"
                  onClick={() => {
                    setIsPlayingReplay(false);
                    setReplayCursor(null);
                  }}
                  className={`inline-flex h-6 items-center gap-1 rounded px-1.5 font-mono ${
                    replayCursor === null
                      ? "bg-[var(--zenshi-fill-muted)] text-zenshi-fg"
                      : "text-zenshi-muted hover:text-zenshi-fg"
                  }`}
                >
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{
                      backgroundColor:
                        replayCursor === null ? "var(--zenshi-success)" : "var(--zenshi-muted)",
                    }}
                  />
                  <span>{replayCursor === null ? "Live" : `#${effectiveStep}/${totalPosts}`}</span>
                </button>
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setHideInactive((v) => !v)}
                  className={`inline-flex h-6 items-center rounded px-1.5 ${
                    hideInactive
                      ? "bg-[var(--zenshi-fill-muted)] text-zenshi-fg"
                      : "text-zenshi-muted hover:text-zenshi-fg"
                  }`}
                >
                  {isZh ? "仅活跃" : "Active only"}
                </button>
                <button
                  type="button"
                  onClick={() => setExpandBroadcast((v) => !v)}
                  className={`inline-flex h-6 items-center rounded px-1.5 font-mono ${
                    expandBroadcast
                      ? "bg-[var(--zenshi-fill-muted)] text-zenshi-fg"
                      : "text-zenshi-muted hover:text-zenshi-fg"
                  }`}
                >
                  @all
                </button>
              </div>
            </div>

            {topology.nodes.length === 0 ? (
              <p className="py-6 text-center text-xs text-zenshi-muted">{t("swarm.topologyEmpty")}</p>
            ) : (
              <div className="flex flex-col items-center">
                <svg
                  viewBox="0 0 320 220"
                  className="h-56 w-full rounded-md border border-zenshi-border bg-zenshi-surface"
                  role="img"
                  aria-label="Swarm @mention collaboration graph"
                >
                  <defs>
                    <marker
                      id="zenshi-swarm-arrow"
                      viewBox="0 0 8 8"
                      refX="7"
                      refY="4"
                      markerWidth="5"
                      markerHeight="5"
                      orient="auto-start-reverse"
                    >
                      <path d="M 0 1 L 8 4 L 0 7 z" fill="var(--zenshi-border-strong)" />
                    </marker>
                  </defs>

                  {topology.edges.map((edge) => {
                    const src = topology.nodes.find((n) => n.name === edge.from);
                    const dst = topology.nodes.find((n) => n.name === edge.to);
                    if (!src || !dst) return null;
                    const strokeColor =
                      edge.lastKind === "done"
                        ? "var(--zenshi-success)"
                        : edge.lastKind === "stall"
                          ? "var(--zenshi-warning)"
                          : "var(--zenshi-primary)";

                    return (
                      <g key={`${edge.from}->${edge.to}`}>
                        <line
                          x1={src.x}
                          y1={src.y}
                          x2={dst.x}
                          y2={dst.y}
                          stroke={strokeColor}
                          strokeOpacity={edge.isLatestStep ? "0.95" : "0.45"}
                          strokeWidth={edge.isLatestStep ? "2.25" : "1.5"}
                          markerEnd="url(#zenshi-swarm-arrow)"
                        />
                        <circle r={edge.isLatestStep ? "3" : "2.2"} fill={strokeColor}>
                          <animateMotion
                            dur={edge.isLatestStep ? "1.1s" : "2.1s"}
                            repeatCount="indefinite"
                            path={`M ${src.x} ${src.y} L ${dst.x} ${dst.y}`}
                          />
                        </circle>
                      </g>
                    );
                  })}

                  {topology.nodes.map((node) => {
                    const selected = selectedAgent?.toLowerCase() === node.name;
                    return (
                      <g
                        key={node.name}
                        transform={`translate(${node.x}, ${node.y})`}
                        onClick={() =>
                          setSelectedAgent((prev) =>
                            prev?.toLowerCase() === node.name ? null : node.name,
                          )
                        }
                        className="cursor-pointer"
                      >
                        <circle
                          r={node.isCoordinator ? 18 : 14}
                          fill="var(--zenshi-card)"
                          stroke={selected ? "var(--zenshi-primary)" : getMemberDotColor(node.state)}
                          strokeWidth={selected ? "2.5" : "1.75"}
                        />
                        <circle
                          cx={node.isCoordinator ? 12 : 10}
                          cy={node.isCoordinator ? -12 : -10}
                          r="3.5"
                          fill={getMemberDotColor(node.state)}
                        />
                        <text
                          y="3"
                          textAnchor="middle"
                          fontSize="11"
                          fill="var(--zenshi-fg)"
                          fontFamily="var(--zenshi-font-mono)"
                        >
                          {node.name.slice(0, 4)}
                        </text>
                        <text
                          y={node.isCoordinator ? 30 : 26}
                          textAnchor="middle"
                          fontSize="11"
                          fill="var(--zenshi-muted)"
                          fontFamily="var(--zenshi-font-mono)"
                        >
                          @{node.name}
                        </text>
                      </g>
                    );
                  })}
                </svg>

                {activeReplayPost ? (
                  <div className="mt-2 w-full truncate font-mono text-[11px] text-zenshi-muted">
                    <span className="text-zenshi-fg">#{activeReplayPost.seq}</span>{" "}
                    <span className="text-zenshi-primary">@{activeReplayPost.agent}</span>:{" "}
                    <span>{activeReplayPost.text}</span>
                  </div>
                ) : topology.edges.length === 0 ? (
                  <p className="mt-2 text-[11px] text-zenshi-muted">{t("swarm.topologyEmpty")}</p>
                ) : null}
              </div>
            )}
          </section>
        )}

        {/* VIEW 4: Raw State Inspector (members.json / board.jsonl / plan.json) */}
        {subView === "raw" && (
          <section className="px-4 py-3" aria-label="Raw swarm files" data-testid="swarm-raw-inspector">
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1">
                {(["members.json", "board.jsonl", "plan.json"] as const).map((fileId) => (
                  <button
                    key={fileId}
                    type="button"
                    onClick={() => setActiveRawFile(fileId)}
                    className={`inline-flex h-7 items-center rounded px-2 font-mono text-[11px] transition-colors duration-150 ${
                      activeRawFile === fileId
                        ? "bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                        : "text-zenshi-muted hover:text-zenshi-fg"
                    }`}
                  >
                    {fileId}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => {
                  if (typeof navigator !== "undefined" && navigator.clipboard) {
                    void navigator.clipboard.writeText(rawContent);
                  }
                  if (copyRawTimerRef.current) clearTimeout(copyRawTimerRef.current);
                  setCopiedRaw(true);
                  copyRawTimerRef.current = setTimeout(() => {
                    copyRawTimerRef.current = null;
                    setCopiedRaw(false);
                  }, 1200);
                }}
                className="inline-flex h-7 items-center gap-1 rounded px-2 text-[11px] text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
              >
                {copiedRaw ? (
                  <Check className="h-3 w-3 text-zenshi-success" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
                <span>{copiedRaw ? t("chat.copied") : t("chat.copy")}</span>
              </button>
            </div>
            <pre className="max-h-[420px] overflow-auto rounded-md border border-zenshi-border bg-zenshi-surface p-2.5 font-mono text-[11px] leading-relaxed text-zenshi-fg-secondary">
              {rawContent}
            </pre>
          </section>
        )}

        {/* Live Message Board Stream (Visible in Colony & Board views, or when filtered in Topology) */}
        {(subView === "colony" || subView === "board" || (subView === "topology" && selectedAgent !== null)) && (
          <section className="border-b border-zenshi-border px-4 py-3" aria-label="Message board">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-zenshi-muted">
                <MessageSquare className="h-3.5 w-3.5" />
                <span>{t("swarm.messageBoard")}</span>
                <span className="font-mono tabular-nums">({filteredMessages.length})</span>
              </h3>

              <div className="flex items-center gap-1">
                {selectedAgent && (
                  <button
                    type="button"
                    onClick={() => setSelectedAgent(null)}
                    className="inline-flex h-6 items-center gap-1 rounded bg-[var(--zenshi-fill-muted)] px-1.5 font-mono text-[11px] text-zenshi-fg"
                  >
                    <span>@{selectedAgent}</span>
                    <X className="h-3 w-3" />
                  </button>
                )}
                {(["all", "done", "stall"] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setBoardFilter(mode)}
                    className={`inline-flex h-7 items-center rounded px-2 font-mono text-[11px] font-medium transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                      boardFilter === mode
                        ? "bg-[var(--zenshi-fill-muted)] text-zenshi-fg"
                        : "text-zenshi-muted hover:text-zenshi-fg"
                    }`}
                  >
                    {mode === "all" ? t("swarm.filterAll") : `[${mode}]`}
                  </button>
                ))}
              </div>
            </div>

            {subView === "board" && (
              <div className="mb-2.5 space-y-1.5">
                <div className="flex h-7 items-center gap-1.5 rounded-md border border-zenshi-border bg-zenshi-surface px-2">
                  <Search className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
                  <input
                    type="text"
                    value={boardSearch}
                    onChange={(e) => setBoardSearch(e.target.value)}
                    placeholder={isZh ? "搜索消息、#序号或 @成员…" : "Search posts, #seq, or @member…"}
                    data-testid="swarm-board-search"
                    className="w-full rounded bg-transparent text-xs text-zenshi-fg placeholder:text-zenshi-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
                  />
                  {boardSearch ? (
                    <button
                      type="button"
                      onClick={() => setBoardSearch("")}
                      aria-label="Clear search"
                      className="text-zenshi-muted hover:text-zenshi-fg"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  ) : null}
                </div>

                {availableChannels.length > 1 && (
                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setSelectedChannel("all")}
                      className={`inline-flex h-6 items-center rounded px-1.5 font-mono text-[11px] ${
                        selectedChannel === "all"
                          ? "bg-[var(--zenshi-fill-muted)] text-zenshi-fg"
                          : "text-zenshi-muted hover:text-zenshi-fg"
                      }`}
                    >
                      {t("swarm.filterAll")}
                    </button>
                    {availableChannels.map((ch) => (
                      <button
                        key={ch}
                        type="button"
                        onClick={() => setSelectedChannel(ch)}
                        className={`inline-flex h-6 items-center gap-0.5 rounded px-1.5 font-mono text-[11px] ${
                          selectedChannel === ch
                            ? "bg-[var(--zenshi-fill-muted)] text-zenshi-fg"
                            : "text-zenshi-muted hover:text-zenshi-fg"
                        }`}
                      >
                        <Hash className="h-2.5 w-2.5" />
                        <span>{ch}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {filteredMessages.length === 0 ? (
              <p className="text-xs text-zenshi-muted">{t("swarm.noMessages")}</p>
            ) : (
              <div className="divide-y divide-zenshi-border">
                {filteredMessages.map((msg) => {
                  const segments = tokenizeBoardMessage(msg.text);
                  const collapsedRecipients = collapseRecipientGroups(msg.mentions, rosterNames);
                  return (
                    <article key={msg.seq} className="py-2.5 first:pt-1">
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <span className="font-mono tabular-nums text-zenshi-muted">#{msg.seq}</span>
                          <span className="truncate font-mono font-medium text-zenshi-fg">
                            {msg.agent}
                          </span>
                          {msg.channel && msg.channel !== "main" ? (
                            <span className="font-mono text-zenshi-primary">#{msg.channel}</span>
                          ) : null}
                          {collapsedRecipients.length > 0 &&
                          collapsedRecipients.length < msg.mentions.length ? (
                            <span className="font-mono text-zenshi-muted">
                              → {collapsedRecipients.join(", ")}
                            </span>
                          ) : null}
                          {msg.kind === "brief" && (
                            <span className="rounded border border-zenshi-border px-1 font-mono text-[11px] text-zenshi-muted">
                              {t("swarm.kindBrief")}
                            </span>
                          )}
                        </div>
                        <time className="shrink-0 font-mono tabular-nums text-zenshi-muted">
                          {formatShortTime(msg.timestamp)}
                        </time>
                      </div>
                      <p className="mt-1 max-w-[68ch] whitespace-pre-wrap break-words text-xs leading-relaxed text-zenshi-fg-secondary">
                        {segments.map((seg, idx) => {
                          if (seg.kind === "mention") {
                            return (
                              <span
                                key={idx}
                                className="rounded px-1 font-mono font-medium text-zenshi-primary"
                                style={{ backgroundColor: "var(--zenshi-accent-soft)" }}
                              >
                                {seg.value}
                              </span>
                            );
                          }
                          if (seg.kind === "tag") {
                            return (
                              <span
                                key={idx}
                                className="mx-0.5 inline-block rounded px-1.5 font-mono text-[11px] font-medium"
                                style={
                                  seg.tagKind === "done"
                                    ? {
                                        backgroundColor: "var(--zenshi-success-soft)",
                                        color: "var(--zenshi-success)",
                                      }
                                    : {
                                        backgroundColor: "var(--zenshi-warning-soft)",
                                        color: "var(--zenshi-warning)",
                                      }
                                }
                              >
                                {seg.value}
                              </span>
                            );
                          }
                          return <span key={idx}>{seg.value}</span>;
                        })}
                      </p>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* Screenshot Timeline Strip */}
        {subView === "colony" && (
          <section className="px-4 py-3" aria-label="Screenshot timeline">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-zenshi-muted">
                <ImageIcon className="h-3.5 w-3.5" />
                <span>{t("swarm.screenshots")}</span>
              </h3>
              <span className="font-mono text-[11px] tabular-nums text-zenshi-muted">
                {swarm.screenshots.length}
              </span>
            </div>

            {swarm.screenshots.length === 0 ? (
              <p className="text-xs text-zenshi-muted">{t("swarm.noScreenshots")}</p>
            ) : (
              <div className="flex gap-2 overflow-x-auto pb-1">
                {swarm.screenshots.map((shot) => (
                  <button
                    key={shot.id}
                    type="button"
                    onClick={() => setPreviewShot(shot)}
                    className="w-36 shrink-0 overflow-hidden rounded-md border border-zenshi-border text-left transition-colors duration-150 motion-reduce:transition-none hover:border-zenshi-border-strong focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
                    style={{ backgroundColor: "var(--zenshi-fill-subtle)" }}
                  >
                    <div className="flex h-20 items-center justify-center overflow-hidden border-b border-zenshi-border bg-zenshi-surface">
                      {shot.dataUrl ? (
                        <img
                          src={shot.dataUrl}
                          alt={shot.title}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <ImageIcon className="h-5 w-5 text-zenshi-muted" />
                      )}
                    </div>
                    <div className="px-2 py-1.5">
                      <div className="truncate text-[11px] font-medium text-zenshi-fg">
                        {shot.title}
                      </div>
                      <div className="mt-0.5 flex items-center justify-between font-mono text-[11px] text-zenshi-muted">
                        <span className="truncate">{shot.author}</span>
                        <span className="tabular-nums">{formatShortTime(shot.capturedAt)}</span>
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )}

            {previewShot && (
              <div className="mt-2 rounded-md border border-zenshi-border-strong bg-zenshi-card px-3 py-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-xs font-medium text-zenshi-fg">
                      {previewShot.title}
                    </div>
                    <div className="truncate font-mono text-[11px] text-zenshi-muted">
                      {previewShot.path}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPreviewShot(null)}
                    className="inline-flex h-6 w-6 items-center justify-center rounded text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                    aria-label="Close screenshot preview"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                {previewShot.dataUrl && (
                  <img
                    src={previewShot.dataUrl}
                    alt={previewShot.title}
                    className="mt-2 max-h-48 w-full rounded border border-zenshi-border object-contain"
                  />
                )}
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
