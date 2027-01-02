/**
 * Pure TypeScript flight physics, curve geometry, and anti-burst coordinator
 * for the Zenshi Smart Routing Visualization Canvas.
 *
 * Implements:
 * 1. 1,000px De Casteljau cubic S-curve splitting (<= 64 segments) + WeakMap-cached
 *    pure-JS polyline flattening LUT with O(log N) binary search (zero getPointAtLength).
 * 2. Edge-hugging Hub top-arc transit (`via`) avoiding central card text occlusion.
 * 3. Cosine-eased flight progress, clamped +-24deg damped banking angle with
 *    turnaround reset, and asymmetric 0.42s dual-wing beat (-30ms far-wing lag, 0.45 opacity).
 * 4. 5-state Zenshi flight lifecycle (`idle`, `takeoff`, `fly`, `failover-turn`, `land`)
 *    plus streaming hold, card shake, error badge, and floating savings badge.
 * 5. All 7 production performance & anti-burst guards:
 *    - MAX_ALOFT = 8 hard concurrency cap with xN batch multiplier badge
 *    - On-demand 0%-idle requestAnimationFrame loop
 *    - Shared 15 Hz slow ticker for wire flow dash offset, held-dot breathing, idle blink
 *    - Viewport visibility dash culling (+-1 viewport quantized to 200px steps)
 *    - 300ms scroll tuck keeping timelines synced
 *    - Double background anti-burst guard (visibilitychange + >1000ms frame gap)
 *      capping resumed flights at MAX_RESUME_LIVE = 4
 *    - prefers-reduced-motion calm mode (0 flying sprites, clean node pulse)
 */

import type {
  RouteCompletePayload,
  RouteDispatchPayload,
  RouteErrorPayload,
  RouteFailoverPayload,
  RouteHopPayload,
  RouteTraceRecord,
} from "../../../shared/contracts.js";

// ---------------------------------------------------------------------------
// Physics, Timing & Anti-Burst Constants
// ---------------------------------------------------------------------------

export const MAX_ALOFT = 8;
export const MAX_RESUME_LIVE = 4;
export const FRAME_GAP_RESUME_MS = 1000;
export const SCROLL_TUCK_MS = 300;
export const SLOW_TICKER_HZ = 15;
export const SLOW_TICKER_INTERVAL_MS = 1000 / SLOW_TICKER_HZ;

export const DASH_CYCLE_PX = 8;
export const DASH_CYCLE_MS = 700;
export const HELD_BREATHE_PERIOD_MS = 1200;
export const VIEWPORT_QUANTIZE_PX = 200;

export const MAX_SEGMENT_LENGTH_PX = 1000;
export const MAX_CURVE_SEGMENTS = 64;
export const FLATTEN_STEP_PX = 2;
export const EDGE_INSET_MAX_PX = 6;
export const TANGENT_SAMPLE_DELTA_PX = 3;

export const MAX_BANK_ANGLE_DEG = 24;
export const BANK_DAMPING = 0.12;
export const WING_BEAT_PERIOD_MS = 420;
export const FAR_WING_PHASE_OFFSET_MS = -30;
export const FAR_WING_OPACITY = 0.45;
export const WING_STROKE_MIN_DEG = -28;
export const WING_STROKE_MAX_DEG = 26;

export const DURATION_TO_HUB_MS = 620;
export const DURATION_HUB_TO_ENDPOINT_MS = 900;
export const DURATION_FULL_OUTBOUND_MS = 1400;
export const DURATION_RETURN_HOME_MS = 1400;
export const DURATION_FAILOVER_RETURN_MS = 620;
export const DURATION_ERROR_RETURN_MS = 1350;
export const DURATION_ENTER_MS = 300;
export const DURATION_AWAY_MS = 450;
export const DURATION_LAND_MS = 400;
export const DURATION_HUB_PULSE_MS = 400;
export const DURATION_CARD_SHAKE_MS = 450;
export const DURATION_ERROR_BADGE_MS = 1800;
export const DURATION_SAVINGS_BADGE_MS = 1800;
export const SAVINGS_FLOAT_DISTANCE_PX = 28;
export const MIN_SAVINGS_DISPLAY_USD = 0.0001;
export const REDUCED_MOTION_PULSE_MS = 240;

export const BLINK_MIN_INTERVAL_MS = 3500;
export const BLINK_MAX_INTERVAL_MS = 6500;
export const BLINK_DURATION_MS = 120;
export const REPLAY_MAX_GAP_MS = 1800;

// ---------------------------------------------------------------------------
// Pure Geometry Types & Cubic Bezier Math
// ---------------------------------------------------------------------------

export interface Point2D {
  readonly x: number;
  readonly y: number;
}

export interface CubicBezier {
  readonly p0: Point2D;
  readonly p1: Point2D;
  readonly p2: Point2D;
  readonly p3: Point2D;
}

export interface FlattenedPolylineLut {
  readonly d: string;
  readonly xs: Float64Array;
  readonly ys: Float64Array;
  readonly len: Float64Array;
  readonly totalLength: number;
  readonly start: Point2D;
  readonly end: Point2D;
  readonly minY: number;
  readonly maxY: number;
}

export interface PolylineSample {
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
}

export interface ViewportBand {
  readonly top: number;
  readonly bottom: number;
  readonly height: number;
}

export interface RouteStageLayout {
  readonly width: number;
  readonly height: number;
  readonly hubCenter: Point2D;
  readonly hubLeft: Point2D;
  readonly hubRight: Point2D;
  readonly hubTopY: number;
  readonly sources: Readonly<Record<string, Point2D>>;
  readonly endpoints: Readonly<Record<string, Point2D>>;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function clamp01(v: number): number {
  return clamp(v, 0, 1);
}

function dist2D(a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return Math.hypot(dx, dy);
}

function lerpPoint(a: Point2D, b: Point2D, t: number): Point2D {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
  };
}

/**
 * Evaluate a cubic Bezier at parameter `t` in `[0, 1]`.
 */
export function evalCubicBezier(c: CubicBezier, t: number): Point2D {
  const u = 1 - t;
  const uu = u * u;
  const tt = t * t;
  const uuu = uu * u;
  const ttt = tt * t;
  return {
    x: uuu * c.p0.x + 3 * uu * t * c.p1.x + 3 * u * tt * c.p2.x + ttt * c.p3.x,
    y: uuu * c.p0.y + 3 * uu * t * c.p1.y + 3 * u * tt * c.p2.y + ttt * c.p3.y,
  };
}

/**
 * Exact De Casteljau subdivision of a cubic Bezier at parameter `t`.
 */
export function splitCubicAt(
  c: CubicBezier,
  t = 0.5,
): readonly [CubicBezier, CubicBezier] {
  const p01 = lerpPoint(c.p0, c.p1, t);
  const p12 = lerpPoint(c.p1, c.p2, t);
  const p23 = lerpPoint(c.p2, c.p3, t);
  const p012 = lerpPoint(p01, p12, t);
  const p123 = lerpPoint(p12, p23, t);
  const p0123 = lerpPoint(p012, p123, t);

  return [
    { p0: c.p0, p1: p01, p2: p012, p3: p0123 },
    { p0: p0123, p1: p123, p2: p23, p3: c.p3 },
  ];
}

/**
 * Conservative upper-bound arc-length estimate for cubic Bezier subdivision.
 */
export function estimateCubicLength(c: CubicBezier): number {
  const chord = dist2D(c.p0, c.p3);
  const poly = dist2D(c.p0, c.p1) + dist2D(c.p1, c.p2) + dist2D(c.p2, c.p3);
  return (chord + poly) * 0.5;
}

/**
 * Build a horizontal-tangent cubic S-curve between `from` and `to`, automatically
 * subdividing via De Casteljau whenever segment length exceeds `maxSegmentPx`
 * (default 1,000px, capped at 64 segments) to prevent browser dash-raster stalls.
 */
export function splitCubicSCurve(
  from: Point2D,
  to: Point2D,
  maxSegmentPx = MAX_SEGMENT_LENGTH_PX,
  maxSegments = MAX_CURVE_SEGMENTS,
): readonly CubicBezier[] {
  const mx = (from.x + to.x) * 0.5;
  const initial: CubicBezier = {
    p0: from,
    p1: { x: mx, y: from.y },
    p2: { x: mx, y: to.y },
    p3: to,
  };

  let segments: CubicBezier[] = [initial];
  const threshold = Math.max(32, maxSegmentPx);
  const cap = Math.max(1, maxSegments);

  while (segments.length < cap) {
    let anySplit = false;
    const next: CubicBezier[] = [];

    for (const seg of segments) {
      if (
        estimateCubicLength(seg) > threshold &&
        next.length + (segments.length - next.length) < cap
      ) {
        const [left, right] = splitCubicAt(seg, 0.5);
        next.push(left, right);
        anySplit = true;
      } else {
        next.push(seg);
      }
    }

    segments = next.length > cap ? next.slice(0, cap) : next;
    if (!anySplit) break;
  }

  return segments;
}

/**
 * Construct an edge-hugging cubic arc skimming cleanly over the top border of the
 * Router Hub card (`clearancePx` above `hubTopY`) so flying sprites never occlude
 * central Hub text.
 *
 * Derivation: for symmetric control y (`cy`), B(0.5).y = (y0 + 6*cy + y3) / 8.
 * Setting B(0.5).y = hubTopY - clearancePx yields:
 *   cy = (8 * (hubTopY - clearancePx) - a.y - b.y) / 6
 */
export function buildHubTopArc(
  entry: Point2D,
  exit: Point2D,
  hubTopY: number,
  clearancePx = 8,
): CubicBezier {
  const targetPeakY = hubTopY - clearancePx;
  const cy = (8 * targetPeakY - entry.y - exit.y) / 6;
  const dx = exit.x - entry.x;
  return {
    p0: entry,
    p1: { x: entry.x + dx * 0.25, y: cy },
    p2: { x: entry.x + dx * 0.75, y: cy },
    p3: exit,
  };
}

function fmtNum(n: number): string {
  const r = Math.round(n * 100) / 100;
  return Object.is(r, -0) ? "0" : String(r);
}

/**
 * Serialize contiguous cubic Bezier segments into a compact SVG path `d` string.
 */
export function cubicSegmentsToSvgPath(segments: readonly CubicBezier[]): string {
  if (segments.length === 0) return "";
  const first = segments[0]!;
  const parts: string[] = [`M ${fmtNum(first.p0.x)} ${fmtNum(first.p0.y)}`];
  for (const seg of segments) {
    parts.push(
      `C ${fmtNum(seg.p1.x)} ${fmtNum(seg.p1.y)} ${fmtNum(seg.p2.x)} ${fmtNum(seg.p2.y)} ${fmtNum(seg.p3.x)} ${fmtNum(seg.p3.y)}`,
    );
  }
  return parts.join(" ");
}

/**
 * Reverse an ordered list of cubic Bezier segments cleanly for return flights.
 */
export function reverseCubicSegments(
  segments: readonly CubicBezier[],
): readonly CubicBezier[] {
  const reversed: CubicBezier[] = [];
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const s = segments[i]!;
    reversed.push({ p0: s.p3, p1: s.p2, p2: s.p1, p3: s.p0 });
  }
  return reversed;
}

// ---------------------------------------------------------------------------
// Pure-JS SVG Path Flattening LUT + O(log N) Binary Search + WeakMap Cache
// ---------------------------------------------------------------------------

const PATH_TOKEN_RE = /[MLHVQCmlhvqc]|-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g;

/**
 * Flatten an SVG path string (`M / L / H / V / Q / C`, absolute or relative)
 * into a uniform polyline LUT (`xs`, `ys`, cumulative `len`) completely in JS.
 * Zero DOM `getTotalLength()` / `getPointAtLength()` calls.
 */
export function flattenPathData(
  d: string,
  stepPx = FLATTEN_STEP_PX,
): FlattenedPolylineLut {
  const tokens = d.match(PATH_TOKEN_RE) ?? [];
  const step = Math.max(0.5, stepPx);
  const pxList: number[] = [];
  const pyList: number[] = [];

  let cx = 0;
  let cy = 0;
  let cmd = "";
  let idx = 0;

  const pushPoint = (x: number, y: number): void => {
    const n = pxList.length;
    if (n > 0 && Math.abs(pxList[n - 1]! - x) < 1e-6 && Math.abs(pyList[n - 1]! - y) < 1e-6) {
      return;
    }
    pxList.push(x);
    pyList.push(y);
  };

  const readNum = (): number => {
    const raw = tokens[idx];
    idx += 1;
    return raw !== undefined ? Number.parseFloat(raw) : 0;
  };

  const isCommand = (t: string | undefined): boolean =>
    t !== undefined && /^[MLHVQCmlhvqc]$/.test(t);

  while (idx < tokens.length) {
    if (isCommand(tokens[idx])) {
      cmd = tokens[idx]!;
      idx += 1;
    }
    if (!cmd) break;

    switch (cmd) {
      case "M":
      case "m": {
        const nx = readNum();
        const ny = readNum();
        cx = cmd === "m" ? cx + nx : nx;
        cy = cmd === "m" ? cy + ny : ny;
        pushPoint(cx, cy);
        // Subsequent coordinate pairs after M/m are implicit L/l
        cmd = cmd === "m" ? "l" : "L";
        break;
      }
      case "L":
      case "l": {
        const nx = readNum();
        const ny = readNum();
        const tx = cmd === "l" ? cx + nx : nx;
        const ty = cmd === "l" ? cy + ny : ny;
        const segLen = Math.hypot(tx - cx, ty - cy);
        const steps = Math.max(1, Math.ceil(segLen / step));
        for (let s = 1; s <= steps; s += 1) {
          const t = s / steps;
          pushPoint(cx + (tx - cx) * t, cy + (ty - cy) * t);
        }
        cx = tx;
        cy = ty;
        break;
      }
      case "H":
      case "h": {
        const nx = readNum();
        const tx = cmd === "h" ? cx + nx : nx;
        const segLen = Math.abs(tx - cx);
        const steps = Math.max(1, Math.ceil(segLen / step));
        for (let s = 1; s <= steps; s += 1) {
          pushPoint(cx + ((tx - cx) * s) / steps, cy);
        }
        cx = tx;
        break;
      }
      case "V":
      case "v": {
        const ny = readNum();
        const ty = cmd === "v" ? cy + ny : ny;
        const segLen = Math.abs(ty - cy);
        const steps = Math.max(1, Math.ceil(segLen / step));
        for (let s = 1; s <= steps; s += 1) {
          pushPoint(cx, cy + ((ty - cy) * s) / steps);
        }
        cy = ty;
        break;
      }
      case "Q":
      case "q": {
        const rx1 = readNum();
        const ry1 = readNum();
        const rx2 = readNum();
        const ry2 = readNum();
        const x1 = cmd === "q" ? cx + rx1 : rx1;
        const y1 = cmd === "q" ? cy + ry1 : ry1;
        const x2 = cmd === "q" ? cx + rx2 : rx2;
        const y2 = cmd === "q" ? cy + ry2 : ry2;
        const approx = Math.hypot(x1 - cx, y1 - cy) + Math.hypot(x2 - x1, y2 - y1);
        const steps = Math.max(2, Math.ceil(approx / step));
        for (let s = 1; s <= steps; s += 1) {
          const t = s / steps;
          const u = 1 - t;
          const x = u * u * cx + 2 * u * t * x1 + t * t * x2;
          const y = u * u * cy + 2 * u * t * y1 + t * t * y2;
          pushPoint(x, y);
        }
        cx = x2;
        cy = y2;
        break;
      }
      case "C":
      case "c": {
        const rx1 = readNum();
        const ry1 = readNum();
        const rx2 = readNum();
        const ry2 = readNum();
        const rx3 = readNum();
        const ry3 = readNum();
        const x1 = cmd === "c" ? cx + rx1 : rx1;
        const y1 = cmd === "c" ? cy + ry1 : ry1;
        const x2 = cmd === "c" ? cx + rx2 : rx2;
        const y2 = cmd === "c" ? cy + ry2 : ry2;
        const x3 = cmd === "c" ? cx + rx3 : rx3;
        const y3 = cmd === "c" ? cy + ry3 : ry3;
        const cubic: CubicBezier = {
          p0: { x: cx, y: cy },
          p1: { x: x1, y: y1 },
          p2: { x: x2, y: y2 },
          p3: { x: x3, y: y3 },
        };
        const approx = estimateCubicLength(cubic);
        const steps = Math.max(2, Math.ceil(approx / step));
        for (let s = 1; s <= steps; s += 1) {
          const pt = evalCubicBezier(cubic, s / steps);
          pushPoint(pt.x, pt.y);
        }
        cx = x3;
        cy = y3;
        break;
      }
      default: {
        idx += 1;
        break;
      }
    }
  }

  if (pxList.length === 0) {
    pxList.push(0);
    pyList.push(0);
  }

  const count = pxList.length;
  const xs = new Float64Array(count);
  const ys = new Float64Array(count);
  const len = new Float64Array(count);

  let accum = 0;
  let minY = pyList[0]!;
  let maxY = pyList[0]!;

  for (let i = 0; i < count; i += 1) {
    const x = pxList[i]!;
    const y = pyList[i]!;
    xs[i] = x;
    ys[i] = y;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (i > 0) {
      accum += Math.hypot(x - xs[i - 1]!, y - ys[i - 1]!);
    }
    len[i] = accum;
  }

  return {
    d,
    xs,
    ys,
    len,
    totalLength: accum,
    start: { x: xs[0]!, y: ys[0]! },
    end: { x: xs[count - 1]!, y: ys[count - 1]! },
    minY,
    maxY,
  };
}

function samplePointAtDistance(lut: FlattenedPolylineLut, distance: number): Point2D {
  const n = lut.len.length;
  if (n <= 1 || lut.totalLength <= 0) {
    return lut.start;
  }
  const s = clamp(distance, 0, lut.totalLength);
  if (s <= 0) return lut.start;
  if (s >= lut.totalLength) return lut.end;

  // O(log N) binary search for largest index lo such that len[lo] <= s
  let lo = 0;
  let hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (lut.len[mid]! <= s) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const l0 = lut.len[lo]!;
  const l1 = lut.len[hi]!;
  const span = l1 - l0;
  const t = span > 1e-9 ? (s - l0) / span : 0;

  return {
    x: lut.xs[lo]! + (lut.xs[hi]! - lut.xs[lo]!) * t,
    y: lut.ys[lo]! + (lut.ys[hi]! - lut.ys[lo]!) * t,
  };
}

/**
 * Sample position and finite-difference tangent (`d - 3` to `d + 3`) along a
 * flattened polyline LUT using O(log N) binary search.
 */
export function samplePolylineLut(
  lut: FlattenedPolylineLut,
  distance: number,
  tangentDelta = TANGENT_SAMPLE_DELTA_PX,
): PolylineSample {
  const pt = samplePointAtDistance(lut, distance);
  const back = samplePointAtDistance(lut, distance - tangentDelta);
  const fwd = samplePointAtDistance(lut, distance + tangentDelta);
  return {
    x: pt.x,
    y: pt.y,
    vx: fwd.x - back.x,
    vy: fwd.y - back.y,
  };
}

/**
 * WeakMap-backed LUT cache keying on SVG path elements or descriptor objects,
 * recomputing only when the path `d` string changes.
 */
export class PathLutCache {
  private readonly objectCache = new WeakMap<object, FlattenedPolylineLut>();
  private readonly stringCache = new Map<string, FlattenedPolylineLut>();
  private readonly maxStringEntries: number;
  private computeCount = 0;

  constructor(maxStringEntries = 256) {
    this.maxStringEntries = Math.max(16, maxStringEntries);
  }

  getForObject(key: object, d: string, stepPx = FLATTEN_STEP_PX): FlattenedPolylineLut {
    const existing = this.objectCache.get(key);
    if (existing && existing.d === d) {
      return existing;
    }
    const lut = this.getForPath(d, stepPx);
    this.objectCache.set(key, lut);
    return lut;
  }

  getForPath(d: string, stepPx = FLATTEN_STEP_PX): FlattenedPolylineLut {
    const cached = this.stringCache.get(d);
    if (cached) {
      return cached;
    }
    this.computeCount += 1;
    const lut = flattenPathData(d, stepPx);
    if (this.stringCache.size >= this.maxStringEntries) {
      const oldestKey = this.stringCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.stringCache.delete(oldestKey);
      }
    }
    this.stringCache.set(d, lut);
    return lut;
  }

  get stats(): { readonly computes: number; readonly cachedPaths: number } {
    return {
      computes: this.computeCount,
      cachedPaths: this.stringCache.size,
    };
  }
}

/**
 * Quantize a viewport band to `200px` steps and compute a composite `stroke-dasharray`
 * that renders dashes strictly inside `+-1` viewport height while skipping offscreen
 * portions of tall endpoint lists.
 */
export function computeViewportDashArray(
  lut: FlattenedPolylineLut,
  viewport: ViewportBand | null,
  dashPx = 4,
  gapPx = 4,
): { readonly visible: boolean; readonly dashArray: string } {
  const basePattern = `${dashPx} ${gapPx}`;
  if (!viewport || lut.totalLength <= 0) {
    return { visible: true, dashArray: basePattern };
  }

  const bandTop =
    Math.floor((viewport.top - viewport.height) / VIEWPORT_QUANTIZE_PX) *
    VIEWPORT_QUANTIZE_PX;
  const bandBottom =
    Math.ceil((viewport.bottom + viewport.height) / VIEWPORT_QUANTIZE_PX) *
    VIEWPORT_QUANTIZE_PX;

  // Entire path outside +-1 viewport band -> cull completely
  if (lut.maxY < bandTop || lut.minY > bandBottom) {
    return { visible: false, dashArray: `0 ${Math.ceil(lut.totalLength) + 8}` };
  }

  // Entire path inside visible band -> standard crisp dash pattern
  if (lut.minY >= bandTop && lut.maxY <= bandBottom) {
    return { visible: true, dashArray: basePattern };
  }

  // Find visible arc-length sub-range
  let visStart = -1;
  let visEnd = -1;
  for (let i = 0; i < lut.ys.length; i += 1) {
    const y = lut.ys[i]!;
    if (y >= bandTop && y <= bandBottom) {
      if (visStart < 0) visStart = lut.len[i]!;
      visEnd = lut.len[i]!;
    }
  }

  if (visStart < 0 || visEnd <= visStart) {
    return { visible: false, dashArray: `0 ${Math.ceil(lut.totalLength) + 8}` };
  }

  const cycle = dashPx + gapPx;
  const parts: number[] = [];

  if (visStart > cycle) {
    // 0-length dash followed by transparent skip gap up to visible entry
    parts.push(0, Math.round(visStart));
  }

  const spanLen = visEnd - visStart;
  const reps = Math.max(1, Math.min(240, Math.ceil(spanLen / cycle)));
  for (let r = 0; r < reps; r += 1) {
    parts.push(dashPx, gapPx);
  }

  const tailSkip = Math.max(0, Math.ceil(lut.totalLength - visEnd));
  if (tailSkip > 0) {
    parts.push(0, tailSkip + 8);
  }

  return { visible: true, dashArray: parts.join(" ") };
}

// ---------------------------------------------------------------------------
// Organic Flight Physics & Asymmetric Wing Kinematics
// ---------------------------------------------------------------------------

/**
 * Cosine ease-in-out glide curve: `e = (1 - cos(pi * k)) / 2`.
 */
export function cosineEaseInOut(k: number): number {
  const t = clamp01(k);
  return (1 - Math.cos(Math.PI * t)) * 0.5;
}

/**
 * Evaluate a 1D CSS `cubic-bezier(x1, y1, x2, y2)` easing function cleanly in JS.
 */
export function evalCubicBezierEasing(
  x: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const target = clamp01(x);
  if (target <= 0) return 0;
  if (target >= 1) return 1;

  const sampleX = (t: number): number =>
    ((3 * x1 - 3 * x2 + 1) * t + (3 * x2 - 6 * x1)) * t * t + 3 * x1 * t;
  const sampleY = (t: number): number =>
    ((3 * y1 - 3 * y2 + 1) * t + (3 * y2 - 6 * y1)) * t * t + 3 * y1 * t;

  let lo = 0;
  let hi = 1;
  let mid = target;
  for (let i = 0; i < 12; i += 1) {
    mid = (lo + hi) * 0.5;
    const est = sampleX(mid);
    if (Math.abs(est - target) < 1e-5) break;
    if (est < target) lo = mid;
    else hi = mid;
  }
  return sampleY(mid);
}

export interface WingBeatState {
  readonly nearAngleDeg: number;
  readonly farAngleDeg: number;
  readonly farOpacity: number;
}

/**
 * Compute asymmetric dual-wing beat angles (`0.42s` period, `cubic-bezier(.45, 0, .3, 1)`
 * strong downstroke / gentle recovery, far wing `-30ms` phase offset and `0.45` opacity).
 */
export function computeWingBeatState(
  elapsedMs: number,
  reducedMotion = false,
): WingBeatState {
  if (reducedMotion) {
    return {
      nearAngleDeg: 0,
      farAngleDeg: 0,
      farOpacity: FAR_WING_OPACITY,
    };
  }

  const evalCycleAngle = (ms: number): number => {
    const wrapped = ((ms % WING_BEAT_PERIOD_MS) + WING_BEAT_PERIOD_MS) % WING_BEAT_PERIOD_MS;
    const norm = wrapped / WING_BEAT_PERIOD_MS;
    // Asymmetric stroke: brisk downstroke [0..0.44), gentle upstroke [0.44..1)
    let stroke01: number;
    if (norm < 0.44) {
      stroke01 = evalCubicBezierEasing(norm / 0.44, 0.45, 0, 0.3, 1);
    } else {
      stroke01 = 1 - evalCubicBezierEasing((norm - 0.44) / 0.56, 0.45, 0, 0.3, 1);
    }
    return WING_STROKE_MIN_DEG + stroke01 * (WING_STROKE_MAX_DEG - WING_STROKE_MIN_DEG);
  };

  return {
    nearAngleDeg: evalCycleAngle(elapsedMs),
    farAngleDeg: evalCycleAngle(elapsedMs + FAR_WING_PHASE_OFFSET_MS),
    farOpacity: FAR_WING_OPACITY,
  };
}

/**
 * Compute damped +-24deg banking angle with immediate reset upon horizontal flip.
 */
export function stepDampedBanking(
  prevAngleDeg: number,
  prevFacing: 1 | -1,
  vx: number,
  vy: number,
): { readonly angleDeg: number; readonly facing: 1 | -1; readonly flipped: boolean } {
  const facing: 1 | -1 =
    vx < -0.001 ? -1 : vx > 0.001 ? 1 : prevFacing;
  const flipped = facing !== prevFacing;
  const rawDeg = Math.atan2(vy, Math.max(0.001, Math.abs(vx))) * (180 / Math.PI);
  const aimedDeg = clamp(rawDeg, -MAX_BANK_ANGLE_DEG, MAX_BANK_ANGLE_DEG);
  if (flipped) {
    return {
      angleDeg: clamp(aimedDeg * BANK_DAMPING, -MAX_BANK_ANGLE_DEG, MAX_BANK_ANGLE_DEG),
      facing,
      flipped: true,
    };
  }
  const nextDeg = prevAngleDeg + (aimedDeg - prevAngleDeg) * BANK_DAMPING;
  return {
    angleDeg: clamp(nextDeg, -MAX_BANK_ANGLE_DEG, MAX_BANK_ANGLE_DEG),
    facing,
    flipped: false,
  };
}

// ---------------------------------------------------------------------------
// 5-State Zenshi Flight Lifecycle & Anti-Burst Engine
// ---------------------------------------------------------------------------

export type ZenshiFlightState =
  | "idle"
  | "takeoff"
  | "fly"
  | "failover-turn"
  | "land";

export type PacketVisualKind = "request" | "reply" | "error";

export interface ActiveWireSegment {
  readonly id: string;
  readonly key: string;
  readonly pathD: string;
  readonly kind: PacketVisualKind;
}

export interface RenderedFlightSprite {
  readonly id: string;
  readonly reqId: string;
  readonly state: ZenshiFlightState;
  readonly packetKind: PacketVisualKind;
  readonly fromNode: string;
  readonly toNode: string;
  readonly x: number;
  readonly y: number;
  readonly facing: 1 | -1;
  readonly bankAngleDeg: number;
  readonly opacity: number;
  readonly scale: number;
  readonly releaseOffsetX: number;
  readonly releaseOffsetY: number;
  readonly wingNearAngleDeg: number;
  readonly wingFarAngleDeg: number;
  readonly wingFarOpacity: number;
  readonly showTrail: boolean;
  readonly batchMultiplier: number;
  readonly progress: number;
  readonly releasing: boolean;
}

export interface HeldPacketVisual {
  readonly reqId: string;
  readonly endpointId: string;
  readonly x: number;
  readonly y: number;
  readonly kind: PacketVisualKind;
  readonly startedAt: number;
}

export interface EndpointShakeEffect {
  readonly endpointId: string;
  readonly shakeOffsetX: number;
  readonly badgeText: string;
  readonly badgeOpacity: number;
  readonly statusCode?: number;
}

export interface FloatingSavingsBadge {
  readonly id: string;
  readonly reqId: string;
  readonly sourceId: string;
  readonly x: number;
  readonly y: number;
  readonly offsetY: number;
  readonly opacity: number;
  readonly label: string;
  readonly savedUsd: number;
}

export interface LandingPulseRing {
  readonly id: string;
  readonly nodeId: string;
  readonly x: number;
  readonly y: number;
  readonly progress: number;
  readonly opacity: number;
  readonly isError: boolean;
}

export interface HubMascotSnapshot {
  readonly state: "idle" | "active";
  readonly bobOffsetY: number;
  readonly blinking: boolean;
  readonly wingNearAngleDeg: number;
  readonly wingFarAngleDeg: number;
  readonly wingFarOpacity: number;
  readonly pulsing: boolean;
  readonly pulseScale: number;
  readonly activeReason: string;
}

export interface RouteEngineSnapshot {
  readonly generation: number;
  readonly paused: boolean;
  readonly settling: boolean;
  readonly reducedMotion: boolean;
  readonly scrollTucked: boolean;
  readonly rafActive: boolean;
  readonly slowTickerActive: boolean;
  readonly dashOffsetPx: number;
  readonly heldDotOpacity: number;
  readonly activeAloftCount: number;
  readonly overflowBatchedCount: number;
  readonly activeWires: readonly ActiveWireSegment[];
  readonly flights: readonly RenderedFlightSprite[];
  readonly heldPackets: readonly HeldPacketVisual[];
  readonly endpointShakes: readonly EndpointShakeEffect[];
  readonly savingsBadges: readonly FloatingSavingsBadge[];
  readonly landingRings: readonly LandingPulseRing[];
  readonly hubMascot: HubMascotSnapshot;
  readonly highlightedNodes: Readonly<Record<string, "active" | "success" | "error">>;
}

interface InternalFlight {
  readonly id: string;
  readonly reqId: string;
  state: ZenshiFlightState;
  packetKind: PacketVisualKind;
  fromNode: string;
  toNode: string;
  wireKey: string;
  lut: FlattenedPolylineLut;
  startedAt: number;
  durationMs: number;
  facing: 1 | -1;
  bankAngleDeg: number;
  batchMultiplier: number;
  releasingAt: number | null;
  onArrive?: "hold" | "reroute" | "land";
  pendingNextNode?: string;
  pendingSavedUsd?: number;
  pendingError?: boolean;
  sourceId: string;
}

interface InternalRequestState {
  readonly reqId: string;
  readonly sourceId: string;
  readonly groupId: string;
  readonly strategy: string;
  currentNode: string;
  targetEndpointId?: string;
  status: "inflight" | "complete" | "error";
  createdAt: number;
  updatedAt: number;
}

interface InternalShake {
  readonly endpointId: string;
  readonly startedAt: number;
  readonly shakeUntil: number;
  readonly badgeUntil: number;
  readonly badgeText: string;
  readonly statusCode?: number;
}

interface InternalSavings {
  readonly id: string;
  readonly reqId: string;
  readonly sourceId: string;
  readonly x: number;
  readonly y: number;
  readonly startedAt: number;
  readonly until: number;
  readonly savedUsd: number;
  readonly label: string;
}

interface InternalLandingRing {
  readonly id: string;
  readonly nodeId: string;
  readonly x: number;
  readonly y: number;
  readonly startedAt: number;
  readonly until: number;
  readonly isError: boolean;
}

export interface EngineHostTimers {
  readonly now?: () => number;
  readonly requestAnimationFrame?: (cb: (ts: number) => void) => number;
  readonly cancelAnimationFrame?: (handle: number) => void;
  readonly setInterval?: (cb: () => void, ms: number) => ReturnType<typeof setInterval>;
  readonly clearInterval?: (handle: ReturnType<typeof setInterval>) => void;
  readonly setTimeout?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  readonly clearTimeout?: (handle: ReturnType<typeof setTimeout>) => void;
  readonly random?: () => number;
}

export interface RouteFlightEngineOptions {
  readonly layout?: RouteStageLayout;
  readonly reducedMotion?: boolean;
  readonly timers?: EngineHostTimers;
  readonly onUpdate?: (snapshot: RouteEngineSnapshot) => void;
}

export function createDefaultStageLayout(
  sourceIds: readonly string[],
  endpointIds: readonly string[],
  width = 860,
  height = 360,
): RouteStageLayout {
  const sources: Record<string, Point2D> = {};
  const srcCount = Math.max(1, sourceIds.length);
  for (let i = 0; i < sourceIds.length; i += 1) {
    const id = sourceIds[i]!;
    sources[id] = {
      x: 152,
      y: ((i + 1) / (srcCount + 1)) * height,
    };
  }

  const endpoints: Record<string, Point2D> = {};
  const epCount = Math.max(1, endpointIds.length);
  for (let i = 0; i < endpointIds.length; i += 1) {
    const id = endpointIds[i]!;
    endpoints[id] = {
      x: Math.max(520, width - 290),
      y: ((i + 1) / (epCount + 1)) * height,
    };
  }

  const hubCenterY = height * 0.5;
  const hubCenterX = Math.round(width * 0.42);
  return {
    width,
    height,
    hubCenter: { x: hubCenterX, y: hubCenterY },
    hubLeft: { x: hubCenterX - 82, y: hubCenterY },
    hubRight: { x: hubCenterX + 82, y: hubCenterY },
    hubTopY: hubCenterY - 54,
    sources,
    endpoints,
  };
}

export class RouteFlightEngine {
  private readonly lutCache = new PathLutCache();
  private readonly nowFn: () => number;
  private readonly rafFn: ((cb: (ts: number) => void) => number) | null;
  private readonly cafFn: ((handle: number) => void) | null;
  private readonly setIntervalFn:
    | ((cb: () => void, ms: number) => ReturnType<typeof setInterval>)
    | null;
  private readonly clearIntervalFn:
    | ((handle: ReturnType<typeof setInterval>) => void)
    | null;
  private readonly setTimeoutFn:
    | ((cb: () => void, ms: number) => ReturnType<typeof setTimeout>)
    | null;
  private readonly clearTimeoutFn:
    | ((handle: ReturnType<typeof setTimeout>) => void)
    | null;
  private readonly randomFn: () => number;
  private readonly listeners = new Set<(snapshot: RouteEngineSnapshot) => void>();

  private layout: RouteStageLayout;
  private viewport: ViewportBand | null = null;
  private generation = 0;
  private paused = false;
  private settling = false;
  private reducedMotion = false;
  private scrollTucked = false;
  private scrollUntuckAt = 0;

  private rafHandle: number | null = null;
  private slowTickerHandle: ReturnType<typeof setInterval> | null = null;
  private scrollTimerHandle: ReturnType<typeof setTimeout> | null = null;
  private lastFrameAt: number | null = null;
  private tickerEpochMs: number;
  private dashOffsetPx = 0;
  private heldDotOpacity = 1;

  private flightSeq = 0;
  private overflowBatchedCount = 0;
  private readonly requests = new Map<string, InternalRequestState>();
  private readonly flights = new Map<string, InternalFlight>();
  private readonly heldPackets = new Map<string, HeldPacketVisual>();
  private readonly shakes = new Map<string, InternalShake>();
  private readonly savings: InternalSavings[] = [];
  private readonly landingRings: InternalLandingRing[] = [];
  private readonly nodeHighlights = new Map<
    string,
    { kind: "active" | "success" | "error"; until: number }
  >();

  private hubPulseStartedAt = 0;
  private hubPulseUntil = 0;
  private hubHoverUntil = 0;
  private hubActiveReason = "Ready — awaiting traffic";
  private nextBlinkAt: number;
  private blinkUntil = 0;

  constructor(options: RouteFlightEngineOptions = {}) {
    const timers = options.timers ?? {};
    this.nowFn = timers.now ?? (() => Date.now());
    this.rafFn =
      timers.requestAnimationFrame ??
      (typeof globalThis.requestAnimationFrame === "function"
        ? (cb) => globalThis.requestAnimationFrame(cb)
        : null);
    this.cafFn =
      timers.cancelAnimationFrame ??
      (typeof globalThis.cancelAnimationFrame === "function"
        ? (h) => globalThis.cancelAnimationFrame(h)
        : null);
    this.setIntervalFn =
      timers.setInterval ??
      (typeof globalThis.setInterval === "function"
        ? (cb, ms) => globalThis.setInterval(cb, ms)
        : null);
    this.clearIntervalFn =
      timers.clearInterval ??
      (typeof globalThis.clearInterval === "function"
        ? (h) => globalThis.clearInterval(h)
        : null);
    this.setTimeoutFn =
      timers.setTimeout ??
      (typeof globalThis.setTimeout === "function"
        ? (cb, ms) => globalThis.setTimeout(cb, ms)
        : null);
    this.clearTimeoutFn =
      timers.clearTimeout ??
      (typeof globalThis.clearTimeout === "function"
        ? (h) => globalThis.clearTimeout(h)
        : null);
    this.randomFn = timers.random ?? Math.random;

    this.layout =
      options.layout ?? createDefaultStageLayout(["session-main"], ["ep-1", "ep-2"]);
    this.reducedMotion = Boolean(options.reducedMotion);
    this.tickerEpochMs = this.nowFn();
    this.nextBlinkAt = this.scheduleNextBlink(this.tickerEpochMs);

    if (options.onUpdate) {
      this.listeners.add(options.onUpdate);
    }
  }

  subscribe(listener: (snapshot: RouteEngineSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  setLayout(layout: RouteStageLayout): void {
    this.layout = layout;
    // A dispatch can precede React mounting the source card. Re-anchor without restarting the flight.
    for (const flight of this.flights.values()) {
      if (flight.state !== "takeoff" || !layout.sources[flight.fromNode]) continue;
      const path = this.buildFlightPath(flight.fromNode, flight.toNode, false);
      flight.lut = this.lutCache.getForPath(path.d);
    }
    this.emitSnapshot(this.nowFn());
  }

  setViewport(viewport: ViewportBand | null): void {
    this.viewport = viewport;
  }

  getLutCache(): PathLutCache {
    return this.lutCache;
  }

  getGeneration(): number {
    return this.generation;
  }

  isRafRunning(): boolean {
    return this.rafHandle !== null;
  }

  isSlowTickerRunning(): boolean {
    return this.slowTickerHandle !== null;
  }

  setReducedMotion(enabled: boolean, nowMs = this.nowFn()): void {
    if (this.reducedMotion === enabled) return;
    this.reducedMotion = enabled;
    if (enabled) {
      this.flights.clear();
      this.overflowBatchedCount = 0;
      this.stopRaf();
      this.stopSlowTicker();
    } else if (!this.paused) {
      this.syncLoops(nowMs);
    }
    this.emitSnapshot(nowMs);
  }

  triggerHubHover(nowMs = this.nowFn()): void {
    if (this.reducedMotion || this.paused) return;
    this.hubHoverUntil = nowMs + WING_BEAT_PERIOD_MS;
    this.kickRaf(nowMs);
    this.emitSnapshot(nowMs);
  }

  /**
   * 300ms scroll tuck: hides sky sprites during rapid list scrolling without
   * losing real-time flight progress, restoring 300ms after the last scroll tick.
   */
  notifyScroll(nowMs = this.nowFn()): void {
    this.scrollTucked = true;
    this.scrollUntuckAt = nowMs + SCROLL_TUCK_MS;

    if (this.scrollTimerHandle !== null && this.clearTimeoutFn) {
      this.clearTimeoutFn(this.scrollTimerHandle);
      this.scrollTimerHandle = null;
    }

    if (this.setTimeoutFn) {
      const capturedGen = this.generation;
      this.scrollTimerHandle = this.setTimeoutFn(() => {
        this.scrollTimerHandle = null;
        if (this.generation !== capturedGen) return;
        this.scrollTucked = false;
        this.emitSnapshot(this.nowFn());
      }, SCROLL_TUCK_MS);
    }

    this.emitSnapshot(nowMs);
  }

  /**
   * Pause engine when page becomes hidden, Settings tab closes, or window blurs.
   * Stops rAF + 15Hz ticker (0% CPU) and invalidates old generation.
   */
  pause(nowMs = this.nowFn()): void {
    this.generation += 1;
    this.paused = true;
    this.lastFrameAt = null;
    this.stopRaf();
    this.stopSlowTicker();
    if (this.scrollTimerHandle !== null && this.clearTimeoutFn) {
      this.clearTimeoutFn(this.scrollTimerHandle);
      this.scrollTimerHandle = null;
    }
    this.scrollTucked = false;
    this.pruneExpiredState(nowMs);
    this.emitSnapshot(nowMs);
  }

  /**
   * Resume after visibility restore or >1000ms frame gap:
   * - Bumps generation (`gen++`) invalidating stale pending animations
   * - Marks `settling = true` to suppress stale first-frame CSS flashes
   * - Drops stale completed/expired animations
   * - Strictly caps live resumed flying sprites to `MAX_RESUME_LIVE = 4`
   *   so background dormancy NEVER triggers a burst of sprites.
   */
  resume(nowMs = this.nowFn()): void {
    this.generation += 1;
    this.paused = false;
    this.settling = true;
    this.lastFrameAt = nowMs;

    this.pruneExpiredState(nowMs);

    // Drop any flights that already completed while hidden
    for (const [id, flight] of [...this.flights]) {
      const endAt =
        flight.releasingAt !== null
          ? flight.releasingAt + DURATION_AWAY_MS
          : flight.startedAt + flight.durationMs;
      if (nowMs >= endAt) {
        this.flights.delete(id);
      }
    }

    // Also synthesize fresh resumed flights ONLY for still-inflight requests, capped at MAX_RESUME_LIVE
    const liveFlights = [...this.flights.values()].sort(
      (a, b) => b.startedAt - a.startedAt,
    );
    if (liveFlights.length > MAX_RESUME_LIVE) {
      const kept = liveFlights.slice(0, MAX_RESUME_LIVE);
      const overflow = liveFlights.length - MAX_RESUME_LIVE;
      this.flights.clear();
      for (let i = 0; i < kept.length; i += 1) {
        const f = kept[i]!;
        if (i === 0) {
          f.batchMultiplier += overflow;
        }
        this.flights.set(f.id, f);
      }
      this.overflowBatchedCount += overflow;
    }

    // Re-check against active inflight requests in case all previous flights aged out
    if (!this.reducedMotion && this.flights.size === 0 && this.requests.size > 0) {
      const inflight = [...this.requests.values()]
        .filter((r) => r.status === "inflight")
        .sort((a, b) => b.updatedAt - a.updatedAt);
      const countToResume = Math.min(MAX_RESUME_LIVE, inflight.length);
      const extra = Math.max(0, inflight.length - countToResume);
      for (let i = 0; i < countToResume; i += 1) {
        const req = inflight[i]!;
        const target = req.targetEndpointId;
        if (target && !this.heldPackets.has(req.reqId)) {
          const flight = this.spawnFlight({
            reqId: req.reqId,
            sourceId: req.sourceId,
            state: "fly",
            packetKind: "request",
            fromNode: "hub",
            toNode: target,
            durationMs: DURATION_HUB_TO_ENDPOINT_MS,
            nowMs,
            onArrive: "hold",
            useHubTopArc: true,
          });
          if (i === 0 && extra > 0 && flight) {
            flight.batchMultiplier += extra;
          }
        }
      }
    }

    this.syncLoops(nowMs);
    this.emitSnapshot(nowMs);
  }

  // -------------------------------------------------------------------------
  // Telemetry Event Ingestion (`@zenshi/ai` / Desktop Event Stream)
  // -------------------------------------------------------------------------

  /** Restore streaming state when a graph opens without replaying the original takeoff. */
  restoreRequest(payload: RouteDispatchPayload & { readonly targetNode?: string }, nowMs = this.nowFn()): void {
    const req = this.ensureRequest(payload.reqId, payload.sourceId ?? payload.sessionId, nowMs);
    const target = payload.targetNode;
    if (!target || !this.layout.endpoints[target]) return;
    req.targetEndpointId = target;
    if (!this.reducedMotion) {
      const pt = this.getNodeAnchor(target);
      this.heldPackets.set(payload.reqId, {
        reqId: payload.reqId, endpointId: target, x: pt.x - EDGE_INSET_MAX_PX, y: pt.y,
        kind: "request", startedAt: nowMs,
      });
      this.syncLoops(nowMs);
      this.emitSnapshot(nowMs);
    }
  }

  cancelRequest(reqId: string, nowMs = this.nowFn()): void {
    this.requests.delete(reqId);
    this.heldPackets.delete(reqId);
    this.removeRequestFlights(reqId);
    this.syncLoops(nowMs);
    this.emitSnapshot(nowMs);
  }

  onDispatch(payload: RouteDispatchPayload, nowMs = this.nowFn()): void {
    const sourceId = this.resolveSourceId(payload.sourceId ?? payload.sessionId);
    this.requests.set(payload.reqId, {
      reqId: payload.reqId,
      sourceId,
      groupId: payload.groupId,
      strategy: payload.strategy,
      currentNode: sourceId,
      status: "inflight",
      createdAt: nowMs,
      updatedAt: nowMs,
    });

    this.hubActiveReason = `${payload.strategy} · routing ${payload.groupId}`;
    this.highlightNode(sourceId, "active", nowMs + DURATION_HUB_PULSE_MS);

    if (this.reducedMotion) {
      this.hubPulseStartedAt = nowMs;
      this.hubPulseUntil = nowMs + REDUCED_MOTION_PULSE_MS;
      this.emitSnapshot(nowMs);
      return;
    }

    if (this.paused) {
      // Track request cleanly in background without bursting sprites
      this.capStoredRequests();
      return;
    }

    this.spawnFlight({
      reqId: payload.reqId,
      sourceId,
      state: "takeoff",
      packetKind: "request",
      fromNode: sourceId,
      toNode: "hub",
      durationMs: DURATION_TO_HUB_MS,
      nowMs,
      useHubTopArc: false,
    });

    this.syncLoops(nowMs);
    this.emitSnapshot(nowMs);
  }

  onHop(payload: RouteHopPayload, nowMs = this.nowFn()): void {
    const req = this.ensureRequest(payload.reqId, payload.sessionId, nowMs);
    req.targetEndpointId = payload.toNode;
    req.currentNode = "hub";
    req.updatedAt = nowMs;

    this.hubActiveReason = payload.reason || `hop -> ${payload.toNode}`;
    this.hubPulseStartedAt = nowMs;
    this.hubPulseUntil = nowMs + (this.reducedMotion ? REDUCED_MOTION_PULSE_MS : DURATION_HUB_PULSE_MS);
    this.highlightNode(payload.toNode, "active", nowMs + DURATION_HUB_TO_ENDPOINT_MS);

    if (this.reducedMotion) {
      this.emitSnapshot(nowMs);
      return;
    }

    if (this.paused) {
      return;
    }

    // Avoid duplicating an in-progress failover reroute to the exact same destination
    for (const existing of this.flights.values()) {
      if (
        existing.reqId === payload.reqId &&
        existing.state === "fly" &&
        existing.toNode === payload.toNode
      ) {
        return;
      }
      if (
        existing.reqId === payload.reqId &&
        existing.state === "failover-turn" &&
        existing.pendingNextNode === payload.toNode
      ) {
        return;
      }
    }

    // Clear takeoff leg for this request if still running, preserving any batched multiplier
    const carriedMultiplier = this.removeRequestFlights(payload.reqId, "takeoff");

    this.spawnFlight({
      reqId: payload.reqId,
      sourceId: req.sourceId,
      state: "fly",
      packetKind: "request",
      fromNode: "hub",
      toNode: payload.toNode,
      durationMs: DURATION_HUB_TO_ENDPOINT_MS,
      nowMs,
      onArrive: "hold",
      useHubTopArc: true,
      initialMultiplier: carriedMultiplier,
    });

    this.syncLoops(nowMs);
    this.emitSnapshot(nowMs);
  }

  onFailover(payload: RouteFailoverPayload, nowMs = this.nowFn()): void {
    const req = this.ensureRequest(payload.reqId, payload.sessionId, nowMs);
    req.targetEndpointId = payload.nextNode;
    req.currentNode = payload.failedNode;
    req.updatedAt = nowMs;

    const codePrefix = payload.statusCode !== undefined ? `${payload.statusCode} · ` : "";
    const shortReason = payload.statusCode === 429
      ? "rate limited"
      : payload.reason.slice(0, 32) || "failover";
    const badgeText = `${codePrefix}${shortReason}`;

    this.shakes.set(payload.failedNode, {
      endpointId: payload.failedNode,
      startedAt: nowMs,
      shakeUntil: nowMs + DURATION_CARD_SHAKE_MS,
      badgeUntil: nowMs + DURATION_ERROR_BADGE_MS,
      badgeText,
      statusCode: payload.statusCode,
    });

    this.heldPackets.delete(payload.reqId);
    this.hubActiveReason = `Failover ${badgeText} -> ${payload.nextNode}`;
    this.highlightNode(payload.failedNode, "error", nowMs + DURATION_ERROR_BADGE_MS);
    this.highlightNode(payload.nextNode, "active", nowMs + DURATION_FAILOVER_RETURN_MS + DURATION_HUB_TO_ENDPOINT_MS);

    if (this.reducedMotion) {
      this.hubPulseStartedAt = nowMs;
      this.hubPulseUntil = nowMs + REDUCED_MOTION_PULSE_MS;
      this.emitSnapshot(nowMs);
      return;
    }

    if (this.paused) {
      return;
    }

    this.removeRequestFlights(payload.reqId);

    this.spawnFlight({
      reqId: payload.reqId,
      sourceId: req.sourceId,
      state: "failover-turn",
      packetKind: "error",
      fromNode: payload.failedNode,
      toNode: "hub",
      durationMs: DURATION_FAILOVER_RETURN_MS,
      nowMs,
      onArrive: "reroute",
      pendingNextNode: payload.nextNode,
      useHubTopArc: false,
    });

    this.syncLoops(nowMs);
    this.emitSnapshot(nowMs);
  }

  onComplete(payload: RouteCompletePayload, nowMs = this.nowFn()): void {
    const req = this.ensureRequest(payload.reqId, payload.sessionId, nowMs);
    req.targetEndpointId = payload.targetNode;
    req.status = "complete";
    req.updatedAt = nowMs;

    this.heldPackets.delete(payload.reqId);
    this.highlightNode(payload.targetNode, "success", nowMs + DURATION_RETURN_HOME_MS);
    this.highlightNode(req.sourceId, "success", nowMs + DURATION_RETURN_HOME_MS + DURATION_LAND_MS);

    if (this.reducedMotion) {
      this.requests.delete(payload.reqId);
      if (payload.savedUsd !== undefined && payload.savedUsd >= MIN_SAVINGS_DISPLAY_USD) {
        this.spawnSavingsBadge(payload.reqId, req.sourceId, payload.savedUsd, nowMs);
      }
      this.emitSnapshot(nowMs);
      return;
    }

    if (this.paused) {
      this.requests.delete(payload.reqId);
      return;
    }

    this.removeRequestFlights(payload.reqId);

    this.spawnFlight({
      reqId: payload.reqId,
      sourceId: req.sourceId,
      state: "fly",
      packetKind: "reply",
      fromNode: payload.targetNode,
      toNode: req.sourceId,
      durationMs: DURATION_RETURN_HOME_MS,
      nowMs,
      onArrive: "land",
      pendingSavedUsd: payload.savedUsd,
      useHubTopArc: true,
    });

    this.syncLoops(nowMs);
    this.emitSnapshot(nowMs);
  }

  onError(payload: RouteErrorPayload, nowMs = this.nowFn()): void {
    if (payload.code === "ROUTING_PAUSED") {
      this.cancelRequest(payload.reqId, nowMs);
      return;
    }
    const req = this.ensureRequest(payload.reqId, payload.sessionId, nowMs);
    req.status = "error";
    req.updatedAt = nowMs;

    const originNode = req.targetEndpointId ?? "hub";
    this.heldPackets.delete(payload.reqId);
    this.hubActiveReason = `Error · ${payload.error.slice(0, 40)}`;
    this.highlightNode(originNode, "error", nowMs + DURATION_ERROR_RETURN_MS);
    this.highlightNode(req.sourceId, "error", nowMs + DURATION_ERROR_RETURN_MS + DURATION_LAND_MS);

    if (this.reducedMotion) {
      this.requests.delete(payload.reqId);
      this.emitSnapshot(nowMs);
      return;
    }

    if (this.paused) {
      this.requests.delete(payload.reqId);
      return;
    }

    this.removeRequestFlights(payload.reqId);

    this.spawnFlight({
      reqId: payload.reqId,
      sourceId: req.sourceId,
      state: "fly",
      packetKind: "error",
      fromNode: originNode,
      toNode: req.sourceId,
      durationMs: DURATION_ERROR_RETURN_MS,
      nowMs,
      onArrive: "land",
      pendingError: true,
      useHubTopArc: originNode !== "hub",
    });

    this.syncLoops(nowMs);
    this.emitSnapshot(nowMs);
  }

  // -------------------------------------------------------------------------
  // Deterministic Frame Stepping & Slow Ticker (Test + Browser rAF)
  // -------------------------------------------------------------------------

  /**
   * Advance flight physics by one frame at `nowMs`.
   * Automatically detects `> 1000ms` frame gaps (OS sleep / occluded window) and
   * invokes `resume(nowMs)` to prevent sprite bursts.
   */
  stepFrame(nowMs = this.nowFn()): RouteEngineSnapshot {
    if (this.paused) {
      return this.buildSnapshot(nowMs);
    }

    // Double anti-burst guard: catch >1000ms frame gap
    if (this.lastFrameAt !== null && nowMs - this.lastFrameAt > FRAME_GAP_RESUME_MS) {
      this.resume(nowMs);
      return this.buildSnapshot(nowMs);
    }
    this.lastFrameAt = nowMs;
    this.settling = false;

    if (this.scrollTucked && nowMs >= this.scrollUntuckAt) {
      this.scrollTucked = false;
    }

    // Advance every active flight
    const newlySpawned: InternalFlight[] = [];
    for (const [id, flight] of [...this.flights]) {
      if (flight.releasingAt !== null) {
        if (nowMs >= flight.releasingAt + DURATION_AWAY_MS) {
          this.flights.delete(id);
        }
        continue;
      }

      const elapsed = nowMs - flight.startedAt;
      const k = clamp01(elapsed / Math.max(1, flight.durationMs));

      if (!this.scrollTucked) {
        const edge = Math.min(EDGE_INSET_MAX_PX, flight.lut.totalLength / 4);
        const usable = Math.max(0, flight.lut.totalLength - 2 * edge);
        const dist = edge + cosineEaseInOut(k) * usable;
        const sample = samplePolylineLut(flight.lut, dist);
        const banked = stepDampedBanking(
          flight.bankAngleDeg,
          flight.facing,
          sample.vx,
          sample.vy,
        );
        flight.bankAngleDeg = banked.angleDeg;
        flight.facing = banked.facing;
      }

      if (k >= 1) {
        if (flight.onArrive === "hold") {
          const epPos = this.getNodeAnchor(flight.toNode);
          this.heldPackets.set(flight.reqId, {
            reqId: flight.reqId,
            endpointId: flight.toNode,
            x: epPos.x - EDGE_INSET_MAX_PX,
            y: epPos.y,
            kind: "request",
            startedAt: nowMs,
          });
          flight.releasingAt = nowMs;
        } else if (flight.onArrive === "reroute" && flight.pendingNextNode) {
          this.flights.delete(id);
          this.hubPulseStartedAt = nowMs;
          this.hubPulseUntil = nowMs + DURATION_HUB_PULSE_MS;
          const next = this.createFlightRecord({
            reqId: flight.reqId,
            sourceId: flight.sourceId,
            state: "fly",
            packetKind: "request",
            fromNode: "hub",
            toNode: flight.pendingNextNode,
            durationMs: DURATION_HUB_TO_ENDPOINT_MS,
            nowMs,
            onArrive: "hold",
            useHubTopArc: true,
          });
          if (next) {
            newlySpawned.push(next);
          }
        } else if (flight.onArrive === "land") {
          this.flights.delete(id);
          this.requests.delete(flight.reqId);
          const srcPos = this.getNodeAnchor(flight.toNode);
          this.landingRings.push({
            id: `land-${flight.id}`,
            nodeId: flight.toNode,
            x: srcPos.x + EDGE_INSET_MAX_PX,
            y: srcPos.y,
            startedAt: nowMs,
            until: nowMs + DURATION_LAND_MS,
            isError: Boolean(flight.pendingError),
          });
          if (
            !flight.pendingError &&
            flight.pendingSavedUsd !== undefined &&
            flight.pendingSavedUsd >= MIN_SAVINGS_DISPLAY_USD
          ) {
            this.spawnSavingsBadge(
              flight.reqId,
              flight.sourceId,
              flight.pendingSavedUsd,
              nowMs,
            );
          }
        } else {
          // Takeoff reached hub; wait briefly or release cleanly
          this.flights.delete(id);
        }
      }
    }

    for (const next of newlySpawned) {
      this.insertFlightWithCap(next);
    }

    // Keep dash offset, held-dot breathing, and idle blink synced inline during active rAF
    const elapsedTicker = Math.max(0, nowMs - this.tickerEpochMs);
    this.dashOffsetPx = -((elapsedTicker / DASH_CYCLE_MS) * DASH_CYCLE_PX) % DASH_CYCLE_PX;
    const breathPhase = (elapsedTicker % HELD_BREATHE_PERIOD_MS) / HELD_BREATHE_PERIOD_MS;
    this.heldDotOpacity = 0.725 + 0.275 * Math.cos(Math.PI * 2 * breathPhase);
    if (nowMs >= this.nextBlinkAt) {
      this.blinkUntil = nowMs + BLINK_DURATION_MS;
      this.nextBlinkAt = this.scheduleNextBlink(nowMs + BLINK_DURATION_MS);
    }

    this.pruneExpiredState(nowMs);
    this.syncLoops(nowMs);

    const snapshot = this.buildSnapshot(nowMs);
    this.notifyListeners(snapshot);
    return snapshot;
  }

  /**
   * Step the shared 15 Hz slow ticker: updates `--dash-offset`, held-dot breathing
   * opacity (`0.45..1.0` over `1200ms`), and idle Hub Zenshi blink schedule.
   */
  stepSlowTick(nowMs = this.nowFn()): RouteEngineSnapshot {
    if (this.paused || this.reducedMotion) {
      return this.buildSnapshot(nowMs);
    }

    const elapsed = Math.max(0, nowMs - this.tickerEpochMs);
    this.dashOffsetPx = -((elapsed / DASH_CYCLE_MS) * DASH_CYCLE_PX) % DASH_CYCLE_PX;

    // 1200ms cosine breathing between 0.45 and 1.0
    const breathPhase = (elapsed % HELD_BREATHE_PERIOD_MS) / HELD_BREATHE_PERIOD_MS;
    this.heldDotOpacity = 0.725 + 0.275 * Math.cos(Math.PI * 2 * breathPhase);

    // Random blink every 3.5s - 6.5s lasting 120ms
    if (nowMs >= this.nextBlinkAt) {
      this.blinkUntil = nowMs + BLINK_DURATION_MS;
      this.nextBlinkAt = this.scheduleNextBlink(nowMs + BLINK_DURATION_MS);
    }

    const snapshot = this.buildSnapshot(nowMs);
    this.notifyListeners(snapshot);
    return snapshot;
  }

  getSnapshot(nowMs = this.nowFn()): RouteEngineSnapshot {
    return this.buildSnapshot(nowMs);
  }

  dispose(): void {
    this.pause();
    this.listeners.clear();
    this.flights.clear();
    this.heldPackets.clear();
    this.requests.clear();
    this.shakes.clear();
    this.savings.length = 0;
    this.landingRings.length = 0;
    this.nodeHighlights.clear();
  }

  // -------------------------------------------------------------------------
  // Internal Scheduling, Path Building & Snapshot Materialization
  // -------------------------------------------------------------------------

  private scheduleNextBlink(fromMs: number): number {
    const span = BLINK_MAX_INTERVAL_MS - BLINK_MIN_INTERVAL_MS;
    return fromMs + BLINK_MIN_INTERVAL_MS + this.randomFn() * span;
  }

  private hasActiveVisualWork(nowMs: number): boolean {
    if (this.flights.size > 0) return true;
    if (this.shakes.size > 0) return true;
    if (this.savings.length > 0) return true;
    if (this.landingRings.length > 0) return true;
    if (nowMs < this.hubPulseUntil) return true;
    if (nowMs < this.hubHoverUntil) return true;
    return false;
  }

  private needsSlowTicker(nowMs: number): boolean {
    if (this.paused || this.reducedMotion) return false;
    // Run 15Hz fallback ticker ONLY while stationary held packets exist and 60/120fps rAF is idle
    return !this.hasActiveVisualWork(nowMs) && this.heldPackets.size > 0;
  }

  private syncLoops(nowMs: number): void {
    if (this.paused || this.reducedMotion) {
      this.stopRaf();
      this.stopSlowTicker();
      return;
    }

    if (this.hasActiveVisualWork(nowMs)) {
      this.kickRaf(nowMs);
    } else {
      this.stopRaf();
    }

    if (this.needsSlowTicker(nowMs)) {
      this.startSlowTicker();
    } else {
      this.stopSlowTicker();
    }
  }

  private kickRaf(nowMs: number): void {
    if (this.rafHandle !== null || !this.rafFn || this.paused || this.reducedMotion) {
      return;
    }
    this.lastFrameAt = nowMs;
    const capturedGen = this.generation;
    const tick = (): void => {
      this.rafHandle = null;
      if (this.generation !== capturedGen || this.paused || this.reducedMotion) {
        return;
      }
      const ts = this.nowFn();
      this.stepFrame(ts);
      if (
        this.rafHandle === null &&
        this.hasActiveVisualWork(ts) &&
        !this.paused &&
        !this.reducedMotion
      ) {
        this.rafHandle = this.rafFn!(tick);
      }
    };
    this.rafHandle = this.rafFn(tick);
  }

  private stopRaf(): void {
    if (this.rafHandle !== null && this.cafFn) {
      this.cafFn(this.rafHandle);
    }
    this.rafHandle = null;
    this.lastFrameAt = null;
  }

  private startSlowTicker(): void {
    if (this.slowTickerHandle !== null || !this.setIntervalFn) return;
    const capturedGen = this.generation;
    this.slowTickerHandle = this.setIntervalFn(() => {
      if (this.generation !== capturedGen || this.paused || this.reducedMotion) {
        this.stopSlowTicker();
        return;
      }
      this.stepSlowTick(this.nowFn());
    }, SLOW_TICKER_INTERVAL_MS);
  }

  private stopSlowTicker(): void {
    if (this.slowTickerHandle !== null && this.clearIntervalFn) {
      this.clearIntervalFn(this.slowTickerHandle);
    }
    this.slowTickerHandle = null;
  }

  private resolveSourceId(candidate?: string): string {
    if (candidate && this.layout.sources[candidate]) {
      return candidate;
    }
    const first = Object.keys(this.layout.sources)[0];
    return candidate ?? first ?? "session-main";
  }

  private getNodeAnchor(nodeId: string): Point2D {
    if (nodeId === "hub") return this.layout.hubCenter;
    if (this.layout.sources[nodeId]) return this.layout.sources[nodeId]!;
    if (this.layout.endpoints[nodeId]) return this.layout.endpoints[nodeId]!;
    return this.layout.hubCenter;
  }

  private buildFlightPath(
    fromNode: string,
    toNode: string,
    useHubTopArc: boolean,
  ): { readonly d: string; readonly wireKey: string } {
    const isFromSource = Boolean(this.layout.sources[fromNode]);
    const isToSource = Boolean(this.layout.sources[toNode]);
    const isFromEndpoint = Boolean(this.layout.endpoints[fromNode]);
    const isToEndpoint = Boolean(this.layout.endpoints[toNode]);

    // 1. Source -> Hub
    if (fromNode !== "hub" && toNode === "hub" && isFromSource) {
      const segs = splitCubicSCurve(this.layout.sources[fromNode]!, this.layout.hubLeft);
      return { d: cubicSegmentsToSvgPath(segs), wireKey: `${fromNode}->hub` };
    }

    // 2. Hub -> Endpoint (with edge-hugging Hub top arc)
    if (fromNode === "hub" && toNode !== "hub" && isToEndpoint) {
      const ep = this.layout.endpoints[toNode]!;
      const wireSegs = splitCubicSCurve(this.layout.hubRight, ep);
      if (useHubTopArc) {
        const arc = buildHubTopArc(this.layout.hubLeft, this.layout.hubRight, this.layout.hubTopY);
        return {
          d: cubicSegmentsToSvgPath([arc, ...wireSegs]),
          wireKey: `hub->${toNode}`,
        };
      }
      return { d: cubicSegmentsToSvgPath(wireSegs), wireKey: `hub->${toNode}` };
    }

    // 3. Failover Endpoint -> Hub
    if (isFromEndpoint && toNode === "hub") {
      const ep = this.layout.endpoints[fromNode]!;
      const forwardSegs = splitCubicSCurve(this.layout.hubRight, ep);
      const rev = reverseCubicSegments(forwardSegs);
      return { d: cubicSegmentsToSvgPath(rev), wireKey: `hub->${fromNode}` };
    }

    // 4. Full Return Home: Endpoint -> Hub top arc -> Source
    if (isFromEndpoint && isToSource) {
      const ep = this.layout.endpoints[fromNode]!;
      const src = this.layout.sources[toNode]!;
      const backToHub = reverseCubicSegments(splitCubicSCurve(this.layout.hubRight, ep));
      const arcBack = buildHubTopArc(this.layout.hubRight, this.layout.hubLeft, this.layout.hubTopY);
      const backToSrc = reverseCubicSegments(splitCubicSCurve(src, this.layout.hubLeft));
      return {
        d: cubicSegmentsToSvgPath([...backToHub, arcBack, ...backToSrc]),
        wireKey: `hub->${fromNode}`,
      };
    }

    // 5. Fallback Hub -> Source (e.g. direct error return from hub)
    if (fromNode === "hub" && isToSource) {
      const src = this.layout.sources[toNode]!;
      const backToSrc = reverseCubicSegments(splitCubicSCurve(src, this.layout.hubLeft));
      return { d: cubicSegmentsToSvgPath(backToSrc), wireKey: `${toNode}->hub` };
    }

    // Generic fallback S-curve
    const fromPt = this.getNodeAnchor(fromNode);
    const toPt = this.getNodeAnchor(toNode);
    const segs = splitCubicSCurve(fromPt, toPt);
    return { d: cubicSegmentsToSvgPath(segs), wireKey: `${fromNode}->${toNode}` };
  }

  private createFlightRecord(params: {
    readonly reqId: string;
    readonly sourceId: string;
    readonly state: ZenshiFlightState;
    readonly packetKind: PacketVisualKind;
    readonly fromNode: string;
    readonly toNode: string;
    readonly durationMs: number;
    readonly nowMs: number;
    readonly onArrive?: "hold" | "reroute" | "land";
    readonly pendingNextNode?: string;
    readonly pendingSavedUsd?: number;
    readonly pendingError?: boolean;
    readonly useHubTopArc: boolean;
    readonly initialMultiplier?: number;
  }): InternalFlight | null {
    const { d, wireKey } = this.buildFlightPath(
      params.fromNode,
      params.toNode,
      params.useHubTopArc,
    );
    if (!d) return null;
    const lut = this.lutCache.getForPath(d);
    const sample0 = samplePolylineLut(lut, 0);
    const facing: 1 | -1 = sample0.vx < 0 ? -1 : 1;

    this.flightSeq += 1;
    return {
      id: `fl-${this.flightSeq}`,
      reqId: params.reqId,
      sourceId: params.sourceId,
      state: params.state,
      packetKind: params.packetKind,
      fromNode: params.fromNode,
      toNode: params.toNode,
      wireKey,
      lut,
      startedAt: params.nowMs,
      durationMs: params.durationMs,
      facing,
      bankAngleDeg: 0,
      batchMultiplier: Math.max(1, params.initialMultiplier ?? 1),
      releasingAt: null,
      onArrive: params.onArrive,
      pendingNextNode: params.pendingNextNode,
      pendingSavedUsd: params.pendingSavedUsd,
      pendingError: params.pendingError,
    };
  }

  private spawnFlight(params: {
    readonly reqId: string;
    readonly sourceId: string;
    readonly state: ZenshiFlightState;
    readonly packetKind: PacketVisualKind;
    readonly fromNode: string;
    readonly toNode: string;
    readonly durationMs: number;
    readonly nowMs: number;
    readonly onArrive?: "hold" | "reroute" | "land";
    readonly pendingNextNode?: string;
    readonly pendingSavedUsd?: number;
    readonly pendingError?: boolean;
    readonly useHubTopArc: boolean;
    readonly initialMultiplier?: number;
  }): InternalFlight | null {
    const record = this.createFlightRecord(params);
    if (!record) return null;
    return this.insertFlightWithCap(record);
  }

  /**
   * Enforce `MAX_ALOFT = 8` hard concurrency cap:
   * - If aloft pool is at capacity, batch into matching route sprite (`xN` badge)
   *   OR FIFO-release the oldest flight while carrying its multiplier into the pool.
   */
  private insertFlightWithCap(record: InternalFlight): InternalFlight {
    if (this.flights.size >= MAX_ALOFT) {
      // First check if an existing active flight traverses the exact same path -> batch into xN badge
      for (const existing of this.flights.values()) {
        if (
          existing.fromNode === record.fromNode &&
          existing.toNode === record.toNode &&
          existing.state === record.state &&
          existing.releasingAt === null
        ) {
          existing.batchMultiplier += record.batchMultiplier;
          this.overflowBatchedCount += record.batchMultiplier;
          return existing;
        }
      }

      // Otherwise FIFO-retire the oldest flight and fold its multiplier onto incoming sprite
      let oldestId: string | null = null;
      let oldestAt = Number.POSITIVE_INFINITY;
      let oldestMult = 1;
      for (const [id, f] of this.flights) {
        if (f.startedAt < oldestAt) {
          oldestAt = f.startedAt;
          oldestId = id;
          oldestMult = f.batchMultiplier;
        }
      }
      if (oldestId !== null) {
        this.flights.delete(oldestId);
        record.batchMultiplier += oldestMult;
        this.overflowBatchedCount += 1;
      }
    }

    this.flights.set(record.id, record);
    return record;
  }

  private removeRequestFlights(reqId: string, onlyState?: ZenshiFlightState): number {
    let maxMult = 1;
    for (const [id, f] of [...this.flights]) {
      if (f.reqId === reqId && (!onlyState || f.state === onlyState)) {
        if (f.batchMultiplier > maxMult) {
          maxMult = f.batchMultiplier;
        }
        this.flights.delete(id);
      }
    }
    return maxMult;
  }

  private ensureRequest(
    reqId: string,
    sessionId: string | undefined,
    nowMs: number,
  ): InternalRequestState {
    const existing = this.requests.get(reqId);
    if (existing) return existing;
    const created: InternalRequestState = {
      reqId,
      sourceId: this.resolveSourceId(sessionId),
      groupId: "default",
      strategy: "smart",
      currentNode: "hub",
      status: "inflight",
      createdAt: nowMs,
      updatedAt: nowMs,
    };
    this.requests.set(reqId, created);
    this.capStoredRequests();
    return created;
  }

  private capStoredRequests(): void {
    if (this.requests.size <= 128) return;
    const keys = [...this.requests.keys()];
    for (let i = 0; i < keys.length - 128; i += 1) {
      this.requests.delete(keys[i]!);
    }
  }

  private spawnSavingsBadge(
    reqId: string,
    sourceId: string,
    savedUsd: number,
    nowMs: number,
  ): void {
    const anchor = this.getNodeAnchor(sourceId);
    const formatted = savedUsd >= 0.01 ? `$${savedUsd.toFixed(3)}` : `$${savedUsd.toFixed(4)}`;
    this.savings.push({
      id: `sav-${reqId}-${nowMs}`,
      reqId,
      sourceId,
      x: anchor.x,
      y: anchor.y - 16,
      startedAt: nowMs,
      until: nowMs + DURATION_SAVINGS_BADGE_MS,
      savedUsd,
      label: `Saved ${formatted}`,
    });
    if (this.savings.length > 8) {
      this.savings.shift();
    }
  }

  private highlightNode(
    nodeId: string,
    kind: "active" | "success" | "error",
    until: number,
  ): void {
    this.nodeHighlights.set(nodeId, { kind, until });
  }

  private pruneExpiredState(nowMs: number): void {
    for (const [epId, shake] of [...this.shakes]) {
      if (nowMs >= shake.badgeUntil && nowMs >= shake.shakeUntil) {
        this.shakes.delete(epId);
      }
    }

    for (let i = this.savings.length - 1; i >= 0; i -= 1) {
      if (nowMs >= this.savings[i]!.until) {
        this.savings.splice(i, 1);
      }
    }

    for (let i = this.landingRings.length - 1; i >= 0; i -= 1) {
      if (nowMs >= this.landingRings[i]!.until) {
        this.landingRings.splice(i, 1);
      }
    }

    for (const [nodeId, hl] of [...this.nodeHighlights]) {
      if (nowMs >= hl.until) {
        this.nodeHighlights.delete(nodeId);
      }
    }
  }

  private buildSnapshot(nowMs: number): RouteEngineSnapshot {
    const activeWiresMap = new Map<string, ActiveWireSegment>();
    const renderedFlights: RenderedFlightSprite[] = [];

    if (!this.reducedMotion) {
      for (const f of this.flights.values()) {
        // Compute active wire geometry for Layer 2 GPU flow layer
        if (!activeWiresMap.has(f.wireKey)) {
          const [wFrom, wTo] = f.wireKey.split("->");
          if (wFrom && wTo) {
            const wirePath = this.buildFlightPath(wFrom, wTo, false).d;
            if (wirePath) {
              activeWiresMap.set(f.wireKey, {
                id: `wire-${f.wireKey}`,
                key: f.wireKey,
                pathD: wirePath,
                kind: f.packetKind,
              });
            }
          }
        }

        if (this.scrollTucked) {
          continue;
        }

        const elapsed = Math.max(0, nowMs - f.startedAt);
        const k = clamp01(elapsed / Math.max(1, f.durationMs));
        const edge = Math.min(EDGE_INSET_MAX_PX, f.lut.totalLength / 4);
        const usable = Math.max(0, f.lut.totalLength - 2 * edge);
        const dist = edge + cosineEaseInOut(k) * usable;
        const sample = samplePolylineLut(f.lut, dist);
        const wings = computeWingBeatState(elapsed, this.reducedMotion);

        let opacity = 1;
        let scale = 1;
        let releaseOffsetX = 0;
        let releaseOffsetY = 0;

        if (f.releasingAt !== null) {
          const rp = clamp01((nowMs - f.releasingAt) / DURATION_AWAY_MS);
          // Ease-out upward-right release lift
          const eased = 1 - (1 - rp) * (1 - rp);
          releaseOffsetX = 14 * eased;
          releaseOffsetY = -16 * eased;
          scale = 1 - 0.2 * eased;
          opacity = 1 - eased;
        } else if (elapsed < DURATION_ENTER_MS) {
          const ep = clamp01(elapsed / DURATION_ENTER_MS);
          const eased = 1 - (1 - ep) * (1 - ep);
          opacity = eased;
          scale = 0.85 + 0.15 * eased;
        }

        renderedFlights.push({
          id: f.id,
          reqId: f.reqId,
          state: f.state,
          packetKind: f.packetKind,
          fromNode: f.fromNode,
          toNode: f.toNode,
          x: sample.x,
          y: sample.y,
          facing: f.facing,
          bankAngleDeg: f.bankAngleDeg,
          opacity,
          scale,
          releaseOffsetX,
          releaseOffsetY,
          wingNearAngleDeg: wings.nearAngleDeg,
          wingFarAngleDeg: wings.farAngleDeg,
          wingFarOpacity: wings.farOpacity,
          showTrail: f.releasingAt === null,
          batchMultiplier: f.batchMultiplier,
          progress: k,
          releasing: f.releasingAt !== null,
        });
      }

      // Keep active wires lit for held streaming endpoints too
      for (const held of this.heldPackets.values()) {
        const key = `hub->${held.endpointId}`;
        if (!activeWiresMap.has(key)) {
          const wirePath = this.buildFlightPath("hub", held.endpointId, false).d;
          if (wirePath) {
            activeWiresMap.set(key, {
              id: `wire-${key}`,
              key,
              pathD: wirePath,
              kind: held.kind,
            });
          }
        }
      }
    }

    const endpointShakes: EndpointShakeEffect[] = [];
    for (const shake of this.shakes.values()) {
      let shakeOffsetX = 0;
      if (!this.reducedMotion && nowMs < shake.shakeUntil) {
        const p = clamp01((nowMs - shake.startedAt) / DURATION_CARD_SHAKE_MS);
        const decay = 1 - p;
        shakeOffsetX = Math.sin(p * Math.PI * 6) * 5 * decay;
      }
      const badgeP = clamp01((nowMs - shake.startedAt) / DURATION_ERROR_BADGE_MS);
      const badgeOpacity = badgeP > 0.82 ? (1 - badgeP) / 0.18 : 1;
      endpointShakes.push({
        endpointId: shake.endpointId,
        shakeOffsetX,
        badgeText: shake.badgeText,
        badgeOpacity: clamp01(badgeOpacity),
        statusCode: shake.statusCode,
      });
    }

    const savingsBadges: FloatingSavingsBadge[] = this.savings.map((s) => {
      const p = clamp01((nowMs - s.startedAt) / DURATION_SAVINGS_BADGE_MS);
      const eased = 1 - (1 - p) * (1 - p);
      const opacity = p < 0.12 ? p / 0.12 : p > 0.75 ? (1 - p) / 0.25 : 1;
      return {
        id: s.id,
        reqId: s.reqId,
        sourceId: s.sourceId,
        x: s.x,
        y: s.y,
        offsetY: this.reducedMotion ? 0 : -SAVINGS_FLOAT_DISTANCE_PX * eased,
        opacity: clamp01(opacity),
        label: s.label,
        savedUsd: s.savedUsd,
      };
    });

    const landingRings: LandingPulseRing[] = this.landingRings.map((ring) => {
      const p = clamp01((nowMs - ring.startedAt) / DURATION_LAND_MS);
      return {
        id: ring.id,
        nodeId: ring.nodeId,
        x: ring.x,
        y: ring.y,
        progress: p,
        opacity: 1 - p,
        isError: ring.isError,
      };
    });

    const hubPulsing = nowMs < this.hubPulseUntil;
    const pulseP = hubPulsing
      ? clamp01((nowMs - this.hubPulseStartedAt) / Math.max(1, this.hubPulseUntil - this.hubPulseStartedAt))
      : 0;
    const pulseScale =
      hubPulsing && !this.reducedMotion ? 1 + 0.04 * Math.sin(Math.PI * pulseP) : 1;

    const hoverFlutter = !this.reducedMotion && nowMs < this.hubHoverUntil;
    const hubElapsed = Math.max(0, nowMs - this.tickerEpochMs);
    const hubWings = hoverFlutter
      ? computeWingBeatState(hubElapsed, false)
      : { nearAngleDeg: 0, farAngleDeg: 0, farOpacity: FAR_WING_OPACITY };
    const bobOffsetY =
      this.reducedMotion || this.paused
        ? 0
        : Math.sin((hubElapsed / 1800) * Math.PI * 2) * 1.4;

    const highlightedNodes: Record<string, "active" | "success" | "error"> = {};
    for (const [nodeId, hl] of this.nodeHighlights) {
      if (nowMs < hl.until) {
        highlightedNodes[nodeId] = hl.kind;
      }
    }

    return {
      generation: this.generation,
      paused: this.paused,
      settling: this.settling,
      reducedMotion: this.reducedMotion,
      scrollTucked: this.scrollTucked,
      rafActive: this.rafHandle !== null,
      slowTickerActive: this.slowTickerHandle !== null,
      dashOffsetPx: this.dashOffsetPx,
      heldDotOpacity: this.reducedMotion ? 0.9 : this.heldDotOpacity,
      activeAloftCount: this.flights.size,
      overflowBatchedCount: this.overflowBatchedCount,
      activeWires: [...activeWiresMap.values()],
      flights: renderedFlights,
      heldPackets: [...this.heldPackets.values()],
      endpointShakes,
      savingsBadges,
      landingRings,
      hubMascot: {
        state: this.flights.size > 0 || this.heldPackets.size > 0 ? "active" : "idle",
        bobOffsetY,
        blinking: !this.reducedMotion && nowMs < this.blinkUntil,
        wingNearAngleDeg: hubWings.nearAngleDeg,
        wingFarAngleDeg: hubWings.farAngleDeg,
        wingFarOpacity: hubWings.farOpacity,
        pulsing: hubPulsing,
        pulseScale,
        activeReason: this.hubActiveReason,
      },
      highlightedNodes,
    };
  }

  private emitSnapshot(nowMs: number): void {
    if (this.listeners.size === 0) return;
    const snapshot = this.buildSnapshot(nowMs);
    this.notifyListeners(snapshot);
  }

  private notifyListeners(snapshot: RouteEngineSnapshot): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(snapshot);
      } catch {
        // Isolate observer faults from flight physics loop.
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Time-Compressed Replay Scrubber Timeline (1x / 2x / 4x / 8x)
// ---------------------------------------------------------------------------

export interface ReplayStep {
  readonly offsetMs: number;
  readonly trace: RouteTraceRecord;
}

/**
 * Convert historical route traces into a compressed replay schedule where quiet
 * gaps exceeding `1,800ms` are clamped and divided by `speed` (`1 | 2 | 4 | 8`).
 */
export function buildReplayTimeline(
  traces: readonly RouteTraceRecord[],
  speed: 1 | 2 | 4 | 8 = 1,
): readonly ReplayStep[] {
  if (traces.length === 0) return [];
  const ordered = [...traces].sort((a, b) => a.timestamp - b.timestamp);
  const steps: ReplayStep[] = [];
  let cursorMs = 0;

  for (let i = 0; i < ordered.length; i += 1) {
    const trace = ordered[i]!;
    if (i > 0) {
      const rawDelta = Math.max(0, trace.timestamp - ordered[i - 1]!.timestamp);
      const clamped = Math.min(REPLAY_MAX_GAP_MS, Math.max(240, rawDelta));
      cursorMs += Math.round(clamped / speed);
    }
    steps.push({ offsetMs: cursorMs, trace });
  }
  return steps;
}
