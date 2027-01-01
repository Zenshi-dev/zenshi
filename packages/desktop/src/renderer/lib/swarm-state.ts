import type { SwarmOverviewSnapshot } from "../../shared/contracts.js";

export const EMPTY_SWARM_SNAPSHOT: SwarmOverviewSnapshot = {
  active: false,
  goal: "",
  updatedAt: 0,
  threads: [],
  members: [],
  messages: [],
  screenshots: [],
};

export function isPopulatedSwarmSnapshot(
  snap: SwarmOverviewSnapshot | null | undefined,
): snap is SwarmOverviewSnapshot {
  if (!snap) return false;
  return (
    snap.active ||
    snap.members.length > 0 ||
    snap.messages.length > 0 ||
    snap.threads.length > 0 ||
    snap.screenshots.length > 0 ||
    snap.updatedAt > 0
  );
}

/**
 * Determine whether `next` should replace `prev` for the same Swarm owner.
 * Prevents transient empty snapshots (mid-write or unrelated empty cwd reads)
 * and strictly older out-of-order responses from wiping populated UI state.
 */
export function shouldReplaceSwarmSnapshot(
  prev: SwarmOverviewSnapshot | null | undefined,
  next: SwarmOverviewSnapshot,
): boolean {
  if (!prev) return true;
  if (isPopulatedSwarmSnapshot(prev) && !isPopulatedSwarmSnapshot(next)) {
    return false;
  }
  if (
    prev.updatedAt > 0 &&
    next.updatedAt > 0 &&
    next.updatedAt < prev.updatedAt &&
    isPopulatedSwarmSnapshot(prev)
  ) {
    return false;
  }
  return true;
}

/**
 * Store Swarm snapshots per session so concurrent sessions in the same project
 * never overwrite each other's right-hand Swarm pane.
 */
export function mergeSwarmSnapshotBySession(
  prevMap: Readonly<Record<string, SwarmOverviewSnapshot>>,
  next: SwarmOverviewSnapshot,
  fallbackSessionId?: string | null,
): Record<string, SwarmOverviewSnapshot> {
  const key = next.sessionId ?? (fallbackSessionId || undefined);
  if (!key) {
    return prevMap as Record<string, SwarmOverviewSnapshot>;
  }
  const existing = prevMap[key];
  if (!shouldReplaceSwarmSnapshot(existing, next)) {
    return prevMap as Record<string, SwarmOverviewSnapshot>;
  }
  const stored = next.sessionId ? next : { ...next, sessionId: key };
  return { ...prevMap, [key]: stored };
}

export function mergeGlobalSwarmSnapshot(
  prev: SwarmOverviewSnapshot | null,
  next: SwarmOverviewSnapshot,
): SwarmOverviewSnapshot {
  if (!prev) return next;
  // When both snapshots belong to the same session (or lack sessionId), protect against transient empty/older reads.
  if (!prev.sessionId || !next.sessionId || prev.sessionId === next.sessionId) {
    return shouldReplaceSwarmSnapshot(prev, next) ? next : prev;
  }
  // Prefer keeping a populated snapshot over a blank snapshot from another session.
  if (isPopulatedSwarmSnapshot(prev) && !isPopulatedSwarmSnapshot(next)) {
    return prev;
  }
  return next;
}

export function resolveVisibleSwarm(args: {
  readonly swarm: SwarmOverviewSnapshot | null;
  readonly swarmBySession: Readonly<Record<string, SwarmOverviewSnapshot>>;
  readonly activeSessionId: string | null;
  readonly activeCwd?: string;
  readonly shareAgentsAcrossSessions: boolean;
  readonly activeSessionHasSwarmActivity: boolean;
}): SwarmOverviewSnapshot {
  const {
    swarm,
    swarmBySession,
    activeSessionId,
    activeCwd,
    shareAgentsAcrossSessions,
    activeSessionHasSwarmActivity,
  } = args;

  const cwdMatches = (snap: SwarmOverviewSnapshot): boolean =>
    !snap.cwd || !activeCwd || snap.cwd.toLowerCase() === activeCwd.toLowerCase();

  if (shareAgentsAcrossSessions) {
    return swarm ?? EMPTY_SWARM_SNAPSHOT;
  }
  if (!activeSessionId) return EMPTY_SWARM_SNAPSHOT;

  const scoped = swarmBySession[activeSessionId];
  if (scoped && cwdMatches(scoped)) {
    return scoped;
  }

  if (!swarm || !cwdMatches(swarm)) return EMPTY_SWARM_SNAPSHOT;
  if (swarm.sessionId) {
    return swarm.sessionId === activeSessionId ? swarm : EMPTY_SWARM_SNAPSHOT;
  }
  // Legacy on-disk swarm without sessionId: only display on a session that actually ran Swarm tools.
  return activeSessionHasSwarmActivity ? swarm : EMPTY_SWARM_SNAPSHOT;
}
