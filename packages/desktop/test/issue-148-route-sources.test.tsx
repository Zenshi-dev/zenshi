import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { FloatingRouteHud } from "../src/renderer/components/route-graph/FloatingRouteHud.js";
import { RouteGraphCanvas } from "../src/renderer/components/route-graph/RouteGraphCanvas.js";
import { RouteFlightEngine, createDefaultStageLayout } from "../src/renderer/components/route-graph/flight-engine.js";
import { routeGraphGroup, routeSources } from "../src/renderer/components/route-graph/route-sources.js";
import { ZenshiDesktopClient } from "../src/renderer/lib/client.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import type { DesktopEvent, RouteDispatchPayload, RouteTraceRecord, SessionSummary, ZenshiDesktopBridge } from "../src/shared/contracts.js";
import { localRouteDispatch, RouteActivity } from "../src/shared/route-activity.js";

const group = { id: "group/team", label: "Team", strategy: "smart" as const, endpointIds: ["ep"] };
const routing = { activeGroupId: group.id, groups: [group], endpoints: [], secretMaskingEnabled: true };
const session = (id: string, title: string, groupId = group.id) => ({ id, title, groupId, status: "idle" } as SessionSummary);
const sessions = [session("old", "Old conversation"), session("other", "Elsewhere", "group/other"),
  session("current", "Focused"), ...[1, 2, 3, 4, 5].map((n) => session(`s${n}`, `Thread ${n}`))];
const dispatch = (reqId: string, sessionId: string, groupId = group.id): RouteDispatchPayload =>
  ({ reqId, sessionId, groupId, strategy: group.strategy, timestamp: 1 });
const queue = (sessionId: string, pending: boolean): DesktopEvent => ({ type: "session:queue", payload: {
  sessionId, queuedTurns: pending ? [{ id: "q", text: "private queue content", mode: "followUp", createdAt: 1 }] : [],
} });
const history: RouteTraceRecord[] = [{ ...dispatch("prior-process", "old"), sourceId: "old", status: "inflight", failovers: 0 }];

function harness() {
  let send!: (event: DesktopEvent) => void;
  const client = new ZenshiDesktopClient({ onEvent(listener) { send = listener; return () => {}; } } as ZenshiDesktopBridge);
  function render(floating: boolean, list = sessions, activeSessionId: string | null = "current") {
    const props = { client, routing, activeGroup: group, endpoints: [], sessions: list, activeSessionId, initialTraces: history, reducedMotion: true };
    return renderToStaticMarkup(<I18nProvider mode={floating ? "zh-CN" : "en-US"}>
      {floating ? <FloatingRouteHud {...props} open onClose={() => {}} /> : <RouteGraphCanvas {...props} />}
    </I18nProvider>);
  }
  return { send, client, render };
}

describe("#148 live routing sources", () => {
  it.each([true, false])("opens mid-flight, resolves local titles and scrolls past three sources (floating=%s)", (floating) => {
    const { client, send, render } = harness();
    const main = new RouteActivity();
    main.accept({ type: "route:dispatch", payload: localRouteDispatch({ ...dispatch("a", "remote"), sourceId: "remote" }, "s1") });
    main.accept({ type: "route:hop", payload: { reqId: "a", fromNode: "hub", toNode: "ep", reason: "selected", timestamp: 2 } });
    main.accept(queue("s5", true));
    client.routeActivity.restore(structuredClone(main.getSnapshot()));
    for (const id of [2, 3, 4]) send({ type: "route:dispatch", payload: dispatch(`r${id}`, `s${id}`) });
    send({ type: "route:dispatch", payload: dispatch("other", "other", "group/other") });
    send({ type: "route:dispatch", payload: dispatch("sim-mock", "old") });
    send(queue("other", true));
    const html = render(floating);
    expect(html).toMatch(/data-testid="route-sources"[^>]*overflow-y-auto/);
    for (const n of [1, 2, 3, 4, 5]) expect(html).toContain(`Thread ${n}`);
    expect(html).toContain(floating ? "排队中" : "Queued");
    expect(html).not.toMatch(/Focused|Old conversation|Elsewhere|New Conversation|新对话|private queue content|prior-process/);
    expect(render(floating, sessions.map((s) => s.id === "s1" ? { ...s, title: "Live rename" } : s))).toContain("Live rename");
    expect(client.routeActivity.getSnapshot().requests[0]).toMatchObject({ sessionId: "s1", sourceId: "s1", targetNode: "ep" });
    send(queue("s5", false));
    expect(render(floating)).not.toContain("Thread 5");
    client.dispose();
  });

  it("retains overlapping requests, drains on completion, error, cancel and restart, then shows only the selected standby", () => {
    const { client, send, render } = harness();
    const changed = vi.fn();
    const off = client.routeActivity.subscribe(changed);
    for (const id of ["first", "second"]) send({ type: "route:dispatch", payload: dispatch(id, "s1") });
    expect(render(false).match(/data-state="active"/g)).toHaveLength(1);
    send({ type: "route:complete", payload: { reqId: "first", timestamp: 3, targetNode: "ep", ttftMs: 1, durationMs: 2,
      usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0 } } });
    expect(render(false)).toContain("Thread 1");
    send({ type: "route:error", payload: { reqId: "second", error: "aborted", timestamp: 4 } });
    expect(render(false)).toContain("Standby");
    expect(render(false)).toContain("Focused");
    expect(render(true, sessions, null)).not.toMatch(/data-state="standby"|新对话|Focused|Thread 1/);
    expect(changed).toHaveBeenCalledTimes(4);
    off();
    send({ type: "route:dispatch", payload: dispatch("third", "s2") });
    send({ type: "route:dispatch", payload: dispatch("fourth", "s3") });
    send(queue("s2", true));
    send({ type: "route:cancel", payload: { sessionId: "s2" } });
    expect(render(true)).not.toContain("Thread 2");
    send({ type: "session:done", payload: { sessionId: "s3", messageId: "late", newerTurnRunning: true } });
    expect(render(true)).toContain("Thread 3");
    send({ type: "session:done", payload: { sessionId: "s3", messageId: "done" } });
    expect(render(true)).not.toContain("Thread 3");
    send({ type: "route:dispatch", payload: dispatch("lost", "s4") });
    send(queue("s5", true));
    send({ type: "sidecar:status", payload: { state: "restarting", pid: null, mode: "stdio-rpc", restartCount: 1, updatedAt: 5 } });
    expect(client.routeActivity.getSnapshot()).toEqual({ requests: [], queuedSessionIds: [] });
    expect(changed).toHaveBeenCalledTimes(4);
    client.dispose();
  });

  it("preserves delegated identities, foreign source IDs and long-running requests beyond the trace limit", () => {
    const activity = new RouteActivity();
    for (const agentKind of ["worker", "subagent"] as const) {
      const payload = localRouteDispatch({ ...dispatch(agentKind, "remote"), agentKind, agentId: `child-${agentKind}` }, "s1", `Named ${agentKind}`);
      activity.accept({ type: "route:dispatch", payload });
    }
    const other = localRouteDispatch({ ...dispatch("external", "remote"), sourceId: "gateway" }, "s1");
    expect(other.sourceId).toBe("gateway");
    for (let n = 0; n < 110; n++) {
      activity.accept({ type: "route:dispatch", payload: dispatch(String(n), "s2") });
      activity.accept({ type: "route:error", payload: { reqId: String(n), error: "cancelled", timestamp: 3 } });
    }
    expect(routeSources(activity.getSnapshot(), sessions, null, group.id, false)).toMatchObject([
      { id: "child-worker", label: "Named worker", subtitle: "Worker · Thread 1" },
      { id: "child-subagent", label: "Named subagent", subtitle: "Subagent · Thread 1" },
    ]);
  });

  it("keeps pinned group IDs and maps a remote source even without a separate session field", () => {
    const pin = "model/ep";
    const selected = routeGraphGroup({ ...routing, activeGroupId: pin });
    expect(selected.id).toBe(pin);
    expect(routeGraphGroup(routing, pin).id).toBe(pin);
    const request = localRouteDispatch({ reqId: "pin", groupId: pin, sourceId: "remote", timestamp: 1, strategy: "direct" }, "s1");
    const snapshot = { requests: [request], queuedSessionIds: [] };
    expect(routeSources(snapshot, sessions, null, selected.id, false)).toMatchObject([{ id: "s1", label: "Thread 1" }]);
    expect(routeSources(snapshot, sessions, null, group.id, false)).toEqual([]);
  });

  it("reanchors a live takeoff when its source is mounted or scrolled", () => {
    const engine = new RouteFlightEngine({ layout: createDefaultStageLayout([], ["ep"]) });
    try {
      const now = Date.now();
      engine.onDispatch(dispatch("new", "s1"), now);
      const layout = createDefaultStageLayout(["s1"], ["ep"]);
      engine.setLayout(layout);
      const start = engine.getSnapshot(now).flights[0]!;
      expect(start.x).toBeLessThan(layout.hubLeft.x);
      engine.setLayout({ ...layout, sources: { s1: { x: 152, y: 45 } } });
      expect(engine.getSnapshot(now).flights[0]!.y).toBeLessThan(start.y);
    } finally { engine.dispose(); }
  });

  it("restores an already streaming endpoint without a burst and clears held packets on cancellation", () => {
    const engine = new RouteFlightEngine({ layout: createDefaultStageLayout(["s1"], ["ep"]) });
    try {
      engine.restoreRequest({ ...dispatch("req", "s1"), targetNode: "ep" });
      expect(engine.getSnapshot().flights).toHaveLength(0);
      expect(engine.getSnapshot().heldPackets).toMatchObject([{ reqId: "req", endpointId: "ep" }]);
      engine.cancelRequest("req");
      expect(engine.getSnapshot().heldPackets).toHaveLength(0);
      expect(engine.getSnapshot().activeWires).toHaveLength(0);
    } finally { engine.dispose(); }
  });
});
