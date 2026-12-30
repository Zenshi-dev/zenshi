import { describe, expect, it } from "vitest";
import {
  buildHubTopArc,
  buildReplayTimeline,
  computeViewportDashArray,
  computeWingBeatState,
  cosineEaseInOut,
  createDefaultStageLayout,
  cubicSegmentsToSvgPath,
  DURATION_FAILOVER_RETURN_MS,
  DURATION_HUB_TO_ENDPOINT_MS,
  DURATION_RETURN_HOME_MS,
  DURATION_TO_HUB_MS,
  evalCubicBezier,
  FAR_WING_OPACITY,
  flattenPathData,
  FRAME_GAP_RESUME_MS,
  MAX_ALOFT,
  MAX_BANK_ANGLE_DEG,
  MAX_CURVE_SEGMENTS,
  MAX_RESUME_LIVE,
  MAX_SEGMENT_LENGTH_PX,
  PathLutCache,
  RouteFlightEngine,
  samplePolylineLut,
  SCROLL_TUCK_MS,
  splitCubicSCurve,
  stepDampedBanking,
} from "../src/renderer/components/route-graph/flight-engine.js";
import {
  buildZenshiSpriteGeometry,
  computeWingFlapTransform,
  ZENSHI_COLOR_VARS,
  ZENSHI_PIXEL_GRID,
  ZENSHI_SPRITE_GEOMETRY,
} from "../src/renderer/components/route-graph/zenshi-sprite.js";

function createManualClock(startMs = 10_000) {
  let now = startMs;
  const rafQueue: ((ts: number) => void)[] = [];
  let nextRafId = 1;
  const activeRafs = new Map<number, (ts: number) => void>();

  let nextIntervalId = 1;
  const intervals = new Map<number, () => void>();

  let nextTimeoutId = 1;
  const timeouts = new Map<number, { cb: () => void; at: number }>();

  return {
    get now() {
      return now;
    },
    advance(ms: number) {
      now += ms;
      for (const [id, t] of [...timeouts]) {
        if (now >= t.at) {
          timeouts.delete(id);
          t.cb();
        }
      }
    },
    setNow(ms: number) {
      now = ms;
    },
    get activeRafCount() {
      return activeRafs.size;
    },
    get activeIntervalCount() {
      return intervals.size;
    },
    flushOneRaf() {
      const first = [...activeRafs.entries()][0];
      if (!first) return false;
      activeRafs.delete(first[0]);
      first[1](now);
      return true;
    },
    timers: {
      now: () => now,
      requestAnimationFrame: (cb: (ts: number) => void) => {
        const id = nextRafId;
        nextRafId += 1;
        activeRafs.set(id, cb);
        rafQueue.push(cb);
        return id;
      },
      cancelAnimationFrame: (id: number) => {
        activeRafs.delete(id);
      },
      setInterval: (cb: () => void) => {
        const id = nextIntervalId;
        nextIntervalId += 1;
        intervals.set(id, cb);
        return id as unknown as ReturnType<typeof setInterval>;
      },
      clearInterval: (id: ReturnType<typeof setInterval>) => {
        intervals.delete(id as unknown as number);
      },
      setTimeout: (cb: () => void, ms: number) => {
        const id = nextTimeoutId;
        nextTimeoutId += 1;
        timeouts.set(id, { cb, at: now + ms });
        return id as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimeout: (id: ReturnType<typeof setTimeout>) => {
        timeouts.delete(id as unknown as number);
      },
      random: () => 0.5,
    },
  };
}

describe("Zenshi 16x16 canonical pixel sprite geometry", () => {
  it("preserves exact 16x16 grid dimensions and maps every layer to semantic --zenshi-mascot-* CSS vars", () => {
    expect(ZENSHI_PIXEL_GRID).toHaveLength(16);
    for (const row of ZENSHI_PIXEL_GRID) {
      expect(row).toHaveLength(16);
    }

    const geom = buildZenshiSpriteGeometry(ZENSHI_PIXEL_GRID);
    expect(geom.viewBox).toBe("0 0 16 16");
    expect(geom.wingFar.length).toBeGreaterThan(0);
    expect(geom.wingNear.length).toBeGreaterThan(0);
    expect(geom.body.length).toBeGreaterThan(0);
    expect(geom.antenna.length).toBeGreaterThan(0);
    expect(geom.eyesOpen.length).toBeGreaterThan(0);
    expect(geom.eyesClosed.length).toBeGreaterThan(0);
    expect(geom.trail.length).toBeGreaterThan(0);

    const allRects = [
      ...geom.wingFar,
      ...geom.wingNear,
      ...geom.body,
      ...geom.antenna,
      ...geom.eyesOpen,
      ...geom.eyesClosed,
      ...geom.trail,
    ];
    for (const r of allRects) {
      expect(r.fill.startsWith("var(--zenshi-mascot-")).toBe(true);
      expect(r.fill).not.toMatch(/#[0-9a-fA-F]{3,8}/);
    }

    expect(ZENSHI_COLOR_VARS.C).toBe("var(--zenshi-mascot-body)");
    expect(ZENSHI_COLOR_VARS.W).toBe("var(--zenshi-mascot-wing)");
    expect(ZENSHI_COLOR_VARS.E).toBe("var(--zenshi-mascot-eye)");
    expect(ZENSHI_COLOR_VARS.S).toBe("var(--zenshi-mascot-glow)");

    expect(computeWingFlapTransform(ZENSHI_SPRITE_GEOMETRY.wingNearPivot, 18.256)).toBe(
      "rotate(18.26 13 7)",
    );
  });
});

describe("De Casteljau S-curve splitting, Hub top-arc, and WeakMap LUT binary search", () => {
  it("splits long cubic S-curves into <= 1000px segments (capped at 64) and preserves endpoints", () => {
    const from = { x: 100, y: 40 };
    const to = { x: 420, y: 3640 }; // ~3614px vertical drop (long endpoint list)

    const segments = splitCubicSCurve(from, to, MAX_SEGMENT_LENGTH_PX, MAX_CURVE_SEGMENTS);
    expect(segments.length).toBeGreaterThanOrEqual(4);
    expect(segments.length).toBeLessThanOrEqual(MAX_CURVE_SEGMENTS);
    expect(segments[0]!.p0).toEqual(from);
    expect(segments[segments.length - 1]!.p3).toEqual(to);

    // Continuity check across consecutive De Casteljau pieces
    for (let i = 1; i < segments.length; i += 1) {
      const prev = segments[i - 1]!.p3;
      const cur = segments[i]!.p0;
      expect(Math.hypot(prev.x - cur.x, prev.y - cur.y)).toBeLessThan(1e-6);
    }
  });

  it("flattens paths into a pure-JS LUT with accurate O(log N) binary search and WeakMap caching", () => {
    const segs = splitCubicSCurve({ x: 0, y: 0 }, { x: 300, y: 200 });
    const d = cubicSegmentsToSvgPath(segs);
    const cache = new PathLutCache();
    const pathKey = { id: "wire-a" };

    const lut1 = cache.getForObject(pathKey, d);
    const lut2 = cache.getForObject(pathKey, d);
    expect(lut1).toBe(lut2);
    expect(cache.stats.computes).toBe(1);

    // Midpoint sample must sit tightly on the analytical cubic curve
    const midSample = samplePolylineLut(lut1, lut1.totalLength * 0.5);
    const analyticalMid = evalCubicBezier(segs[0]!, 0.5);
    expect(Math.hypot(midSample.x - analyticalMid.x, midSample.y - analyticalMid.y)).toBeLessThan(2.5);
    expect(midSample.vx).toBeGreaterThan(0);
    expect(midSample.vy).toBeGreaterThan(0);

    // Start & end boundaries match
    const s0 = samplePolylineLut(lut1, 0);
    const sEnd = samplePolylineLut(lut1, lut1.totalLength);
    expect(Math.hypot(s0.x - 0, s0.y - 0)).toBeLessThan(1e-6);
    expect(Math.hypot(sEnd.x - 300, sEnd.y - 200)).toBeLessThan(1e-6);

    // Recomputes when `d` changes on the same object key
    const dChanged = cubicSegmentsToSvgPath(splitCubicSCurve({ x: 0, y: 0 }, { x: 300, y: 320 }));
    const lut3 = cache.getForObject(pathKey, dChanged);
    expect(lut3).not.toBe(lut1);
    expect(cache.stats.computes).toBe(2);
  });

  it("constructs an edge-hugging Hub top arc clearing hubTopY by 8px at t=0.5", () => {
    const entry = { x: 300, y: 180 };
    const exit = { x: 460, y: 180 };
    const hubTopY = 126;
    const arc = buildHubTopArc(entry, exit, hubTopY, 8);
    const mid = evalCubicBezier(arc, 0.5);
    expect(mid.x).toBeCloseTo(380, 4);
    expect(mid.y).toBeCloseTo(hubTopY - 8, 4);
  });

  it("culls offscreen wire segments via viewport-quantized stroke-dasharray", () => {
    const segs = splitCubicSCurve({ x: 300, y: 100 }, { x: 520, y: 2400 });
    const lut = flattenPathData(cubicSegmentsToSvgPath(segs));

    const farBelow = computeViewportDashArray(lut, { top: 0, bottom: 300, height: 300 });
    expect(farBelow.visible).toBe(true);
    expect(farBelow.dashArray.split(" ").length).toBeGreaterThan(2);

    const completelyOffscreen = computeViewportDashArray(lut, {
      top: 4000,
      bottom: 4300,
      height: 300,
    });
    expect(completelyOffscreen.visible).toBe(false);
  });
});

describe("Cosine glide, clamped +-24deg damped banking, and asymmetric wing kinematics", () => {
  it("evaluates cosine ease-in-out smoothly across [0, 1]", () => {
    expect(cosineEaseInOut(0)).toBe(0);
    expect(cosineEaseInOut(0.5)).toBeCloseTo(0.5, 6);
    expect(cosineEaseInOut(1)).toBe(1);
    expect(cosineEaseInOut(0.25)).toBeLessThan(0.25);
    expect(cosineEaseInOut(0.75)).toBeGreaterThan(0.75);
  });

  it("clamps banking strictly within +-24deg with damped convergence and turnaround reset", () => {
    let angle = 0;
    let facing: 1 | -1 = 1;

    // Steep 85-degree climb should still clamp to <= +24deg
    for (let i = 0; i < 60; i += 1) {
      const res = stepDampedBanking(angle, facing, 1, 15);
      angle = res.angleDeg;
      facing = res.facing;
      expect(angle).toBeLessThanOrEqual(MAX_BANK_ANGLE_DEG);
      expect(angle).toBeGreaterThanOrEqual(-MAX_BANK_ANGLE_DEG);
    }
    expect(angle).toBeGreaterThan(20);
    expect(angle).toBeLessThanOrEqual(MAX_BANK_ANGLE_DEG);

    // Flipping direction (vx < 0) resets banking immediately instead of lagging at +24deg
    const flipped = stepDampedBanking(angle, facing, -10, -2);
    expect(flipped.flipped).toBe(true);
    expect(flipped.facing).toBe(-1);
    expect(Math.abs(flipped.angleDeg)).toBeLessThan(5);
  });

  it("drives asymmetric 0.42s dual-wing beat with -30ms far-wing lag and 0.45 opacity", () => {
    const beat = computeWingBeatState(120, false);
    expect(beat.farOpacity).toBe(FAR_WING_OPACITY);
    expect(beat.nearAngleDeg).not.toBeCloseTo(beat.farAngleDeg, 2);

    const calmBeat = computeWingBeatState(120, true);
    expect(calmBeat.nearAngleDeg).toBe(0);
    expect(calmBeat.farAngleDeg).toBe(0);
  });
});

describe("RouteFlightEngine lifecycle, 429 failover reroute, and anti-burst guards", () => {
  it("transitions through takeoff -> fly -> streaming hold -> 429 failover-turn -> backup endpoint -> complete landing & savings badge", () => {
    const clock = createManualClock(50_000);
    const layout = createDefaultStageLayout(["sess-1"], ["ep-primary", "ep-backup"]);
    const engine = new RouteFlightEngine({ layout, timers: clock.timers });

    // Idle state: 0% CPU rAF stopped
    expect(engine.isRafRunning()).toBe(false);

    // 1. Dispatch -> takeoff to hub
    engine.onDispatch(
      {
        reqId: "req-429",
        sourceId: "sess-1",
        groupId: "group/smart",
        strategy: "smart",
        timestamp: clock.now,
      },
      clock.now,
    );
    let snap = engine.getSnapshot(clock.now);
    expect(engine.isRafRunning()).toBe(true);
    expect(snap.flights).toHaveLength(1);
    expect(snap.flights[0]!.state).toBe("takeoff");

    // 2. Hop -> fly from hub to ep-primary
    clock.advance(300);
    engine.onHop(
      {
        reqId: "req-429",
        fromNode: "hub",
        toNode: "ep-primary",
        reason: "smart: selected ep-primary",
        timestamp: clock.now,
      },
      clock.now,
    );
    snap = engine.stepFrame(clock.now);
    expect(snap.flights[0]!.state).toBe("fly");
    expect(snap.flights[0]!.toNode).toBe("ep-primary");

    // Arrive at ep-primary -> packet held while streaming
    clock.advance(DURATION_HUB_TO_ENDPOINT_MS + 10);
    snap = engine.stepFrame(clock.now);
    expect(snap.heldPackets).toHaveLength(1);
    expect(snap.heldPackets[0]!.endpointId).toBe("ep-primary");

    // 3. 429 Failover -> failed card shakes + badge + failover-turn flight back to hub
    clock.advance(100);
    engine.onFailover(
      {
        reqId: "req-429",
        failedNode: "ep-primary",
        nextNode: "ep-backup",
        statusCode: 429,
        reason: "429 rate limited",
        timestamp: clock.now,
      },
      clock.now,
    );
    snap = engine.stepFrame(clock.now);
    expect(snap.heldPackets).toHaveLength(0);
    expect(snap.endpointShakes).toHaveLength(1);
    expect(snap.endpointShakes[0]!.endpointId).toBe("ep-primary");
    expect(snap.endpointShakes[0]!.badgeText).toContain("429");
    expect(snap.flights).toHaveLength(1);
    expect(snap.flights[0]!.state).toBe("failover-turn");
    expect(snap.flights[0]!.packetKind).toBe("error");

    // Complete 620ms failover return -> automatically spawns reroute flight hub -> ep-backup
    clock.advance(DURATION_FAILOVER_RETURN_MS + 10);
    snap = engine.stepFrame(clock.now);
    expect(snap.flights).toHaveLength(1);
    expect(snap.flights[0]!.state).toBe("fly");
    expect(snap.flights[0]!.fromNode).toBe("hub");
    expect(snap.flights[0]!.toNode).toBe("ep-backup");

    // 4. Complete -> reply flies home and spawns landing pulse ring + savings badge
    clock.advance(300);
    engine.onComplete(
      {
        reqId: "req-429",
        targetNode: "ep-backup",
        ttftMs: 320,
        durationMs: 1840,
        savedUsd: 0.0054,
        usage: {
          inputTokens: 1200,
          outputTokens: 320,
          cacheReadTokens: 900,
          cacheWriteTokens: 0,
          totalTokens: 1520,
          estimatedCostUsd: 0.0028,
        },
        timestamp: clock.now,
      },
      clock.now,
    );
    snap = engine.stepFrame(clock.now);
    expect(snap.flights[0]!.packetKind).toBe("reply");

    // Step smoothly (avoiding >1000ms single-frame jump) across return flight
    clock.advance(750);
    engine.stepFrame(clock.now);
    clock.advance(DURATION_RETURN_HOME_MS - 750 + 20);
    snap = engine.stepFrame(clock.now);
    expect(snap.landingRings).toHaveLength(1);
    expect(snap.savingsBadges).toHaveLength(1);
    expect(snap.savingsBadges[0]!.label).toBe("Saved $0.0054");

    // Advance smoothly until all effects expire -> rAF stops completely (0% idle CPU)
    for (let step = 0; step < 5; step += 1) {
      clock.advance(500);
      snap = engine.stepFrame(clock.now);
    }
    expect(snap.flights).toHaveLength(0);
    expect(snap.savingsBadges).toHaveLength(0);
    expect(engine.isRafRunning()).toBe(false);
    engine.dispose();
  });

  it("enforces MAX_ALOFT = 8 hard concurrency cap and batches excess requests into xN multiplier badge", () => {
    const clock = createManualClock(20_000);
    const endpoints = Array.from({ length: 12 }, (_, i) => `ep-${i + 1}`);
    const layout = createDefaultStageLayout(["sess-1"], endpoints);
    const engine = new RouteFlightEngine({ layout, timers: clock.timers });

    for (let i = 0; i < 20; i += 1) {
      const reqId = `burst-${i}`;
      engine.onDispatch(
        {
          reqId,
          sourceId: "sess-1",
          groupId: "group/swarm",
          strategy: "round-robin",
          timestamp: clock.now,
        },
        clock.now,
      );
      engine.onHop(
        {
          reqId,
          fromNode: "hub",
          toNode: endpoints[i % endpoints.length]!,
          reason: "swarm parallel",
          timestamp: clock.now,
        },
        clock.now,
      );
      clock.advance(10);
    }

    const snap = engine.getSnapshot(clock.now);
    expect(snap.activeAloftCount).toBeLessThanOrEqual(MAX_ALOFT);
    expect(snap.flights.length).toBeLessThanOrEqual(MAX_ALOFT);
    expect(snap.overflowBatchedCount).toBeGreaterThan(0);
    expect(snap.flights.some((f) => f.batchMultiplier > 1)).toBe(true);
    engine.dispose();
  });

  it("caps resumed flights at MAX_RESUME_LIVE = 4 on visibilitychange restore AND >1000ms frame gap (zero background burst)", () => {
    const clock = createManualClock(100_000);
    const endpoints = Array.from({ length: 10 }, (_, i) => `ep-${i + 1}`);
    const layout = createDefaultStageLayout(["sess-1"], endpoints);
    const engine = new RouteFlightEngine({ layout, timers: clock.timers });

    // Scenario A: Hidden for 5 minutes while 50+ requests stream in
    engine.pause(clock.now);
    expect(engine.isRafRunning()).toBe(false);
    expect(engine.isSlowTickerRunning()).toBe(false);
    const genAfterPause = engine.getGeneration();

    for (let i = 0; i < 60; i += 1) {
      clock.advance(5_000);
      const reqId = `bg-${i}`;
      engine.onDispatch(
        {
          reqId,
          sourceId: "sess-1",
          groupId: "group/smart",
          strategy: "smart",
          timestamp: clock.now,
        },
        clock.now,
      );
      engine.onHop(
        {
          reqId,
          fromNode: "hub",
          toNode: endpoints[i % endpoints.length]!,
          reason: "background hop",
          timestamp: clock.now,
        },
        clock.now,
      );
      // Mark older 45 requests completed; leave 15 still inflight
      if (i < 45) {
        engine.onComplete(
          {
            reqId,
            targetNode: endpoints[i % endpoints.length]!,
            ttftMs: 250,
            durationMs: 1100,
            usage: {
              inputTokens: 500,
              outputTokens: 150,
              cacheReadTokens: 300,
              cacheWriteTokens: 0,
              totalTokens: 650,
            },
            timestamp: clock.now,
          },
          clock.now,
        );
      }
    }

    // While hidden, zero sprites were spawned
    expect(engine.getSnapshot(clock.now).activeAloftCount).toBe(0);

    // User returns to Settings tab -> resume() bumps generation and caps live sprites at MAX_RESUME_LIVE = 4
    engine.resume(clock.now);
    const resumedSnap = engine.getSnapshot(clock.now);
    expect(resumedSnap.generation).toBeGreaterThan(genAfterPause);
    expect(resumedSnap.settling).toBe(true);
    expect(resumedSnap.activeAloftCount).toBeLessThanOrEqual(MAX_RESUME_LIVE);
    expect(resumedSnap.activeAloftCount).toBe(MAX_RESUME_LIVE);
    expect(resumedSnap.flights.length).toBeLessThanOrEqual(MAX_RESUME_LIVE);

    // Scenario B: Live tab sleeps/occludes with 7 active flights, then >1000ms frame gap occurs
    for (let j = 0; j < 7; j += 1) {
      const reqId = `fg-${j}`;
      engine.onDispatch(
        {
          reqId,
          sourceId: "sess-1",
          groupId: "group/smart",
          strategy: "smart",
          timestamp: clock.now,
        },
        clock.now,
      );
      engine.onHop(
        {
          reqId,
          fromNode: "hub",
          toNode: endpoints[j]!,
          reason: "active burst",
          timestamp: clock.now,
        },
        clock.now,
      );
    }
    engine.stepFrame(clock.now);
    const genBeforeGap = engine.getGeneration();

    // Simulate OS stall / tab occlusion exceeding 1000ms
    clock.advance(FRAME_GAP_RESUME_MS + 250);
    const afterGapSnap = engine.stepFrame(clock.now);
    expect(afterGapSnap.generation).toBeGreaterThan(genBeforeGap);
    expect(afterGapSnap.activeAloftCount).toBeLessThanOrEqual(MAX_RESUME_LIVE);
    expect(afterGapSnap.flights.length).toBeLessThanOrEqual(MAX_RESUME_LIVE);
    engine.dispose();
  });

  it("honors prefers-reduced-motion calm mode (0 flying sprites, 0 rAF/slow ticker, clean node highlights)", () => {
    const clock = createManualClock(30_000);
    const layout = createDefaultStageLayout(["sess-1"], ["ep-1", "ep-2"]);
    const engine = new RouteFlightEngine({
      layout,
      reducedMotion: true,
      timers: clock.timers,
    });

    engine.onDispatch(
      {
        reqId: "calm-1",
        sourceId: "sess-1",
        groupId: "group/smart",
        strategy: "smart",
        timestamp: clock.now,
      },
      clock.now,
    );
    engine.onHop(
      {
        reqId: "calm-1",
        fromNode: "hub",
        toNode: "ep-1",
        reason: "smart",
        timestamp: clock.now,
      },
      clock.now,
    );

    const snap = engine.getSnapshot(clock.now);
    expect(snap.reducedMotion).toBe(true);
    expect(snap.flights).toHaveLength(0);
    expect(snap.activeAloftCount).toBe(0);
    expect(engine.isRafRunning()).toBe(false);
    expect(engine.isSlowTickerRunning()).toBe(false);
    expect(snap.highlightedNodes["ep-1"]).toBe("active");
    expect(snap.hubMascot.bobOffsetY).toBe(0);
    expect(snap.hubMascot.blinking).toBe(false);
    engine.dispose();
  });

  it("tucks sky sprites during scrolling and restores cleanly after 300ms without stopping flight timeline", () => {
    const clock = createManualClock(40_000);
    const layout = createDefaultStageLayout(["sess-1"], ["ep-1"]);
    const engine = new RouteFlightEngine({ layout, timers: clock.timers });

    engine.onDispatch(
      {
        reqId: "scroll-1",
        sourceId: "sess-1",
        groupId: "group/smart",
        strategy: "smart",
        timestamp: clock.now,
      },
      clock.now,
    );
    expect(engine.getSnapshot(clock.now).flights).toHaveLength(1);

    engine.notifyScroll(clock.now);
    const tucked = engine.getSnapshot(clock.now);
    expect(tucked.scrollTucked).toBe(true);
    expect(tucked.flights).toHaveLength(0);
    expect(tucked.activeAloftCount).toBe(1);

    clock.advance(SCROLL_TUCK_MS + 20);
    const restored = engine.getSnapshot(clock.now);
    expect(restored.scrollTucked).toBe(false);
    expect(restored.flights).toHaveLength(1);
    expect(restored.flights[0]!.progress).toBeGreaterThan(0.4);
    expect(DURATION_TO_HUB_MS).toBe(620);
    engine.dispose();
  });

  it("recovers live flight spawning after React StrictMode mount -> cleanup(pause) -> remount(resume) cycle", () => {
    const clock = createManualClock(60_000);
    const layout = createDefaultStageLayout(["sess-1"], ["ep-1", "ep-2"]);
    const engine = new RouteFlightEngine({ layout, timers: clock.timers });

    // Simulate StrictMode effect lifecycle on a shared ref-held engine:
    // 1. Initial mount subscribes
    const snapshots: boolean[] = [];
    const unsub1 = engine.subscribe((s) => snapshots.push(s.paused));
    // 2. StrictMode double-invocation cleanup calls pause()
    unsub1();
    engine.pause(clock.now);
    expect(engine.getSnapshot(clock.now).paused).toBe(true);

    // 3. StrictMode remount re-subscribes and resumes when visible
    const unsub2 = engine.subscribe((s) => snapshots.push(s.paused));
    if (engine.getSnapshot(clock.now).paused) {
      engine.resume(clock.now);
    }
    expect(engine.getSnapshot(clock.now).paused).toBe(false);

    // 4. Subsequent Simulate / live route:dispatch must spawn live flights immediately
    clock.advance(50);
    engine.onDispatch(
      {
        reqId: "strict-req-1",
        sourceId: "sess-1",
        groupId: "group/smart",
        strategy: "smart",
        timestamp: clock.now,
      },
      clock.now,
    );
    const snap = engine.getSnapshot(clock.now);
    expect(snap.paused).toBe(false);
    expect(snap.flights).toHaveLength(1);
    expect(snap.flights[0]!.reqId).toBe("strict-req-1");
    expect(snap.flights[0]!.state).toBe("takeoff");
    expect(engine.isRafRunning()).toBe(true);

    unsub2();
    engine.dispose();
  });

  it("builds time-compressed replay schedules clamping >1800ms silence gaps", () => {
    const timeline = buildReplayTimeline(
      [
        {
          reqId: "r1",
          sourceId: "s1",
          groupId: "g1",
          strategy: "smart",
          status: "complete",
          failovers: 0,
          timestamp: 1_000,
        },
        {
          reqId: "r2",
          sourceId: "s1",
          groupId: "g1",
          strategy: "smart",
          status: "complete",
          failovers: 0,
          timestamp: 120_000, // 119s idle gap
        },
      ],
      4,
    );

    expect(timeline).toHaveLength(2);
    expect(timeline[0]!.offsetMs).toBe(0);
    // Clamped 1800ms / 4x speed = 450ms
    expect(timeline[1]!.offsetMs).toBe(450);
  });

  it("never double-schedules requestAnimationFrame callbacks across driven VSync ticks (strictly <= 1 rAF handle per frame)", () => {
    let now = 50_000;
    let nextId = 1;
    const pendingRafs = new Map<number, (ts: number) => void>();
    let listenerInvocationsThisFrame = 0;

    const engine = new RouteFlightEngine({
      layout: createDefaultStageLayout(["sess-1"], ["ep-1", "ep-2"]),
      timers: {
        now: () => now,
        requestAnimationFrame: (cb) => {
          const id = nextId++;
          pendingRafs.set(id, cb);
          return id;
        },
        cancelAnimationFrame: (id) => {
          pendingRafs.delete(id);
        },
      },
      onUpdate: () => {
        listenerInvocationsThisFrame += 1;
      },
    });

    engine.onDispatch({
      reqId: "raf-single-1",
      sourceId: "sess-1",
      groupId: "group/smart",
      strategy: "smart",
      timestamp: now,
    });
    expect(pendingRafs.size).toBe(1);

    for (let frame = 0; frame < 30; frame += 1) {
      now += 16;
      if (frame === 12) {
        engine.onHop({
          reqId: "raf-single-1",
          fromNode: "hub",
          toNode: "ep-1",
          reason: "smart:complex",
          timestamp: now,
        });
      }
      listenerInvocationsThisFrame = 0;
      const callbacks = [...pendingRafs.entries()];
      expect(callbacks.length).toBe(1);
      for (const [id, cb] of callbacks) {
        pendingRafs.delete(id);
        cb(now);
      }
      // Exactly 1 listener emit per VSync frame (zero 2^N exponential fork bomb!)
      expect(listenerInvocationsThisFrame).toBe(1);
      expect(pendingRafs.size).toBeLessThanOrEqual(1);
    }

    engine.dispose();
    expect(pendingRafs.size).toBe(0);
  });
});
