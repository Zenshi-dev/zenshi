import { describe, expect, it } from "vitest";
import type { SwarmOverviewSnapshot } from "../src/shared/contracts.js";
import {
  EMPTY_SWARM_SNAPSHOT,
  mergeGlobalSwarmSnapshot,
  mergeSwarmSnapshotBySession,
  resolveVisibleSwarm,
} from "../src/renderer/lib/swarm-state.js";

function makeActiveSwarm(overrides: Partial<SwarmOverviewSnapshot> = {}): SwarmOverviewSnapshot {
  return {
    active: true,
    sessionId: "sess-a",
    cwd: "D:/repo/zenshi",
    goal: "Refine workspace UI",
    updatedAt: 2000,
    threads: [],
    members: [
      {
        name: "worker-1",
        role: "engineer",
        model: "default",
        state: "working",
        workspaceMode: "inherit",
        lastSeenAt: 2000,
      },
    ],
    messages: [],
    screenshots: [],
    ...overrides,
  };
}

describe("Swarm pane snapshot isolation (#116)", () => {
  it("prevents another session's empty swarm:updated event from flickering the active session", () => {
    const activeSnap = makeActiveSwarm({ sessionId: "sess-a" });
    let globalSwarm: SwarmOverviewSnapshot | null = activeSnap;
    let bySession: Record<string, SwarmOverviewSnapshot> = {};

    bySession = mergeSwarmSnapshotBySession(bySession, activeSnap, "sess-a");

    // Another session in the same project emits an idle empty snapshot
    const otherEmpty: SwarmOverviewSnapshot = {
      ...EMPTY_SWARM_SNAPSHOT,
      sessionId: "sess-b",
      cwd: "D:/repo/zenshi",
    };
    globalSwarm = mergeGlobalSwarmSnapshot(globalSwarm, otherEmpty);
    bySession = mergeSwarmSnapshotBySession(bySession, otherEmpty, "sess-a");

    const visible = resolveVisibleSwarm({
      swarm: globalSwarm,
      swarmBySession: bySession,
      activeSessionId: "sess-a",
      activeCwd: "D:/repo/zenshi",
      shareAgentsAcrossSessions: false,
      activeSessionHasSwarmActivity: true,
    });
    expect(visible.active).toBe(true);
    expect(visible.members).toHaveLength(1);
    expect(visible.sessionId).toBe("sess-a");
  });

  it("ignores transient empty snapshots and older out-of-order responses for the same session", () => {
    const populated = makeActiveSwarm({ sessionId: "sess-a", updatedAt: 5000 });
    let bySession = mergeSwarmSnapshotBySession({}, populated, "sess-a");

    // Transient mid-write empty read for the same session
    bySession = mergeSwarmSnapshotBySession(
      bySession,
      { ...EMPTY_SWARM_SNAPSHOT, sessionId: "sess-a", cwd: "D:/repo/zenshi" },
      "sess-a",
    );
    expect(bySession["sess-a"]?.members).toHaveLength(1);
    expect(bySession["sess-a"]?.updatedAt).toBe(5000);

    // Older out-of-order response for the same session
    const older = makeActiveSwarm({
      sessionId: "sess-a",
      updatedAt: 3000,
      members: [],
      goal: "stale",
    });
    bySession = mergeSwarmSnapshotBySession(bySession, older, "sess-a");
    expect(bySession["sess-a"]?.goal).toBe("Refine workspace UI");
    expect(bySession["sess-a"]?.updatedAt).toBe(5000);

    // Newer settled snapshot (active=false with retained members) DOES replace cleanly
    const settled = makeActiveSwarm({
      sessionId: "sess-a",
      active: false,
      updatedAt: 6000,
      members: populated.members.map((m) => ({ ...m, state: "waiting" as const })),
    });
    bySession = mergeSwarmSnapshotBySession(bySession, settled, "sess-a");
    expect(bySession["sess-a"]?.active).toBe(false);
    expect(bySession["sess-a"]?.members[0]?.state).toBe("waiting");
    expect(bySession["sess-a"]?.updatedAt).toBe(6000);
  });

  it("keeps empty session isolated when switching away from an active Swarm session", () => {
    const activeSnap = makeActiveSwarm({ sessionId: "sess-a" });
    const bySession = mergeSwarmSnapshotBySession({}, activeSnap, "sess-a");

    const onEmptySession = resolveVisibleSwarm({
      swarm: activeSnap,
      swarmBySession: bySession,
      activeSessionId: "sess-b",
      activeCwd: "D:/repo/zenshi",
      shareAgentsAcrossSessions: false,
      activeSessionHasSwarmActivity: false,
    });
    expect(onEmptySession.active).toBe(false);
    expect(onEmptySession.members).toHaveLength(0);

    const sharedMode = resolveVisibleSwarm({
      swarm: activeSnap,
      swarmBySession: bySession,
      activeSessionId: "sess-b",
      activeCwd: "D:/repo/zenshi",
      shareAgentsAcrossSessions: true,
      activeSessionHasSwarmActivity: false,
    });
    expect(sharedMode.active).toBe(true);
    expect(sharedMode.members).toHaveLength(1);
  });
});
