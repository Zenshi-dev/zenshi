import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Cpu,
  Layers,
  PictureInPicture2,
  Pin,
  Radio,
  RotateCcw,
  ShieldCheck,
} from "lucide-react";
import {
  type ModelEndpointConfig,
  type RouteTraceRecord,
  type RoutingGroupConfig,
  type RoutingPoolConfig,
  type SessionSummary,
} from "../../../shared/contracts.js";
import type { ZenshiDesktopClient } from "../../lib/client.js";
import { useI18n } from "../../lib/i18n.js";
import {
  createDefaultStageLayout,
  FAR_WING_OPACITY,
  MAX_ALOFT,
  RouteFlightEngine,
  splitCubicSCurve,
  type CubicBezier,
  type Point2D,
  type RouteEngineSnapshot,
  type RouteStageLayout,
  type ViewportBand,
} from "./flight-engine.js";
import {
  computeWingFlapTransform,
  ZENSHI_SPRITE_GEOMETRY,
  ZENSHI_VIEWBOX,
  type ZenshiPixelToken,
} from "./zenshi-sprite.js";

export interface RouteGraphCanvasProps {
  readonly client?: ZenshiDesktopClient;
  readonly routing: RoutingPoolConfig;
  readonly activeGroup: RoutingGroupConfig;
  readonly endpoints: readonly ModelEndpointConfig[];
  readonly sessions?: readonly SessionSummary[];
  readonly initialTraces?: readonly RouteTraceRecord[];
  readonly reducedMotion?: boolean;
  readonly maskSecrets?: boolean;
  readonly compact?: boolean;
  readonly isFloatingHudOpen?: boolean;
  readonly onToggleFloatingHud?: () => void;
  readonly onSelectEndpoint?: (endpointId: string) => void;
}

interface SourceNodeDescriptor {
  readonly id: string;
  readonly label: string;
  readonly subtitle: string;
  readonly kind: "session" | "swarm" | "gateway";
}

function formatUsd(val: number | undefined): string {
  if (val === undefined || Number.isNaN(val)) return "$0.0000";
  if (val >= 0.01) return `$${val.toFixed(3)}`;
  return `$${val.toFixed(4)}`;
}

function maskEndpointLabel(label: string, _enabled: boolean): string {
  return label;
}

interface ZenshiSpriteSvgProps {
  readonly size?: number;
  readonly wingNearAngleDeg: number;
  readonly wingFarAngleDeg: number;
  readonly wingFarOpacity?: number;
  readonly blinking?: boolean;
  readonly showTrail?: boolean;
  readonly label?: string;
  readonly wingFarRef?: React.Ref<SVGGElement>;
  readonly wingNearRef?: React.Ref<SVGGElement>;
}

/**
 * Perched Hub SVG rendering of Zenshi (16x16 pixel mascot) using semantic `--zenshi-mascot-*`
 * variables with direct wing group refs for zero-React-rerender hover flutter.
 */
export function ZenshiSpriteSvg({
  size = 24,
  wingNearAngleDeg,
  wingFarAngleDeg,
  wingFarOpacity = FAR_WING_OPACITY,
  blinking = false,
  showTrail = false,
  label,
  wingFarRef,
  wingNearRef,
}: ZenshiSpriteSvgProps): React.ReactElement {
  const geom = ZENSHI_SPRITE_GEOMETRY;
  const farTransform = computeWingFlapTransform(geom.wingFarPivot, wingFarAngleDeg);
  const nearTransform = computeWingFlapTransform(geom.wingNearPivot, wingNearAngleDeg);
  const eyes = blinking ? geom.eyesClosed : geom.eyesOpen;

  return (
    <svg
      width={size}
      height={size}
      viewBox={ZENSHI_VIEWBOX}
      shapeRendering="crispEdges"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className="zenshi-sprite-svg shrink-0 overflow-visible"
    >
      {showTrail ? (
        <g className="zenshi-sprite-trail" opacity={0.78}>
          {geom.trail.map((r, i) => (
            <rect key={`tr-${i}`} x={r.x} y={r.y} width={r.width} height={r.height} fill={r.fill} />
          ))}
        </g>
      ) : null}

      <g
        ref={wingFarRef}
        className="zenshi-sprite-wing-far"
        opacity={wingFarOpacity}
        transform={farTransform}
      >
        {geom.wingFar.map((r, i) => (
          <rect key={`wf-${i}`} x={r.x} y={r.y} width={r.width} height={r.height} fill={r.fill} />
        ))}
      </g>

      <g className="zenshi-sprite-body">
        {geom.body.map((r, i) => (
          <rect key={`bd-${i}`} x={r.x} y={r.y} width={r.width} height={r.height} fill={r.fill} />
        ))}
        {geom.antenna.map((r, i) => (
          <rect key={`an-${i}`} x={r.x} y={r.y} width={r.width} height={r.height} fill={r.fill} />
        ))}
      </g>

      <g className="zenshi-sprite-eyes">
        {eyes.map((r, i) => (
          <rect key={`ey-${i}`} x={r.x} y={r.y} width={r.width} height={r.height} fill={r.fill} />
        ))}
      </g>

      <g ref={wingNearRef} className="zenshi-sprite-wing-near" transform={nearTransform}>
        {geom.wingNear.map((r, i) => (
          <rect key={`wn-${i}`} x={r.x} y={r.y} width={r.width} height={r.height} fill={r.fill} />
        ))}
      </g>
    </svg>
  );
}

interface ResolvedRoutePalette {
  readonly primary: string;
  readonly primaryFg: string;
  readonly success: string;
  readonly danger: string;
  readonly warning: string;
  readonly muted: string;
  readonly borderStrong: string;
  readonly card: string;
  readonly fontMono: string;
  readonly mascot: Readonly<Record<ZenshiPixelToken, string>>;
}

function readRoutePaletteFromDom(): ResolvedRoutePalette {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return {
      primary: "#2563C9",
      primaryFg: "#FFFFFF",
      success: "#15803D",
      danger: "#DC2626",
      warning: "#D97706",
      muted: "#6B7280",
      borderStrong: "#CBD5E1",
      card: "#FFFFFF",
      fontMono: "monospace",
      mascot: {
        H: "#7DD3FC",
        C: "#1E293B",
        D: "#0F172A",
        E: "#F8FAFC",
        S: "#38BDF8",
        W: "#334155",
      },
    };
  }
  const cs = window.getComputedStyle(document.documentElement);
  const pick = (name: string, fallback: string): string => {
    const v = cs.getPropertyValue(name).trim();
    return v || fallback;
  };
  return {
    primary: pick("--zenshi-primary", "#2563C9"),
    primaryFg: pick("--zenshi-primary-fg", "#FFFFFF"),
    success: pick("--zenshi-success", "#15803D"),
    danger: pick("--zenshi-danger", "#DC2626"),
    warning: pick("--zenshi-warning", "#D97706"),
    muted: pick("--zenshi-muted", "#6B7280"),
    borderStrong: pick("--zenshi-border-strong", "#CBD5E1"),
    card: pick("--zenshi-card", "#FFFFFF"),
    fontMono: pick("--zenshi-font-mono", "ui-monospace, SFMono-Regular, Consolas, monospace"),
    mascot: {
      H: pick("--zenshi-mascot-highlight", "#7DD3FC"),
      C: pick("--zenshi-mascot-body", "#1E293B"),
      D: pick("--zenshi-mascot-shade", "#0F172A"),
      E: pick("--zenshi-mascot-eye", "#F8FAFC"),
      S: pick("--zenshi-mascot-glow", "#38BDF8"),
      W: pick("--zenshi-mascot-wing", "#334155"),
    },
  };
}

function strokeCubicSegments(ctx: CanvasRenderingContext2D, segs: readonly CubicBezier[]): void {
  if (segs.length === 0) return;
  ctx.beginPath();
  ctx.moveTo(segs[0]!.p0.x, segs[0]!.p0.y);
  for (const s of segs) {
    ctx.bezierCurveTo(s.p1.x, s.p1.y, s.p2.x, s.p2.y, s.p3.x, s.p3.y);
  }
  ctx.stroke();
}

function drawRoundedPill(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

interface HudTelemetrySummary {
  readonly activeAloftCount: number;
  readonly rafActive: boolean;
  readonly settling: boolean;
  readonly blinking: boolean;
  readonly activeReason: string;
}

/**
 * 120fps Hardware-Accelerated Dual-Canvas Smart Routing Visualization Stage:
 * - Static background `<canvas>` (`wiresCanvasRef`) draws passive Bezier connections ONLY on layout resize.
 * - Dynamic sky `<canvas>` (`skyCanvasRef`) renders continuous sub-pixel 60/120fps flowing dashes,
 *   articulated pixel-crisp Zenshi fliers, landing pulse rings, held dots, and floating savings pills
 *   with ZERO React VDOM re-renders, ZERO SVG `<use>` shadow DOM, and ZERO `querySelector` calls per frame!
 */
export const RouteGraphCanvas = React.memo(function RouteGraphCanvas({
  client,
  routing,
  activeGroup,
  endpoints,
  sessions = [],
  initialTraces = [],
  reducedMotion = false,
  maskSecrets = false,
  compact = false,
  isFloatingHudOpen = false,
  onToggleFloatingHud,
  onSelectEndpoint,
}: RouteGraphCanvasProps): React.ReactElement {
  void routing;
  const { t, locale } = useI18n();
  const isZh = locale.startsWith("zh");

  const stageRef = useRef<HTMLDivElement | null>(null);
  const wiresCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const skyCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const hubRef = useRef<HTMLDivElement | null>(null);
  const hubBobRef = useRef<HTMLDivElement | null>(null);
  const hubWingFarRef = useRef<SVGGElement | null>(null);
  const hubWingNearRef = useRef<SVGGElement | null>(null);
  const endpointScrollRef = useRef<HTMLDivElement | null>(null);
  const sourceNodeRefs = useRef(new Map<string, HTMLDivElement>());
  const endpointNodeRefs = useRef(new Map<string, HTMLButtonElement>());
  const endpointBadgeRefs = useRef(new Map<string, HTMLSpanElement>());
  const paletteRef = useRef<ResolvedRoutePalette>(readRoutePaletteFromDom());
  const layoutRef = useRef<RouteStageLayout | null>(null);

  const [systemReducedMotion, setSystemReducedMotion] = useState<boolean>(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return false;
    }
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  });

  const effectiveReducedMotion = reducedMotion || systemReducedMotion;

  const groupEndpoints = useMemo(() => {
    const idSet = new Set(activeGroup.endpointIds);
    const matched = endpoints.filter((ep) => idSet.has(ep.id));
    return matched.length > 0 ? matched : endpoints;
  }, [activeGroup.endpointIds, endpoints]);

  const sourceNodes = useMemo<readonly SourceNodeDescriptor[]>(() => {
    const isZhLocale = locale.startsWith("zh");
    const list: SourceNodeDescriptor[] = [];
    for (const s of sessions.slice(0, 3)) {
      list.push({
        id: s.id,
        label: s.title.length > 22 ? `${s.title.slice(0, 21)}…` : s.title,
        subtitle: isZhLocale ? "工作台会话" : "Workbench Session",
        kind: "session",
      });
    }
    if (list.length === 0) {
      list.push({
        id: "sess-preview-1",
        label: isZhLocale ? "新对话" : "New Conversation",
        subtitle: isZhLocale ? "当前工作台" : "Active Workbench",
        kind: "session",
      });
    }
    return list;
  }, [sessions, locale]);

  const initialLayout = useMemo(
    () =>
      createDefaultStageLayout(
        sourceNodes.map((s) => s.id),
        groupEndpoints.map((e) => e.id),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  if (!layoutRef.current) {
    layoutRef.current = initialLayout;
  }

  const [traces, setTraces] = useState<readonly RouteTraceRecord[]>(initialTraces);
  const [pinnedReqId, setPinnedReqId] = useState<string | null>(null);
  const [showTraceDrawer, setShowTraceDrawer] = useState(!compact);

  const engineRef = useRef<RouteFlightEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new RouteFlightEngine({
      layout: layoutRef.current,
      reducedMotion: effectiveReducedMotion,
    });
  }

  const [hud, setHud] = useState<HudTelemetrySummary>(() => {
    const s = engineRef.current!.getSnapshot();
    return {
      activeAloftCount: s.activeAloftCount,
      rafActive: s.rafActive,
      settling: s.settling,
      blinking: s.hubMascot.blinking,
      activeReason: s.hubMascot.activeReason,
    };
  });

  // Precomputed Bezier segments per wire key so Canvas2D never parses SVG path strings
  const wireSegmentsRef = useRef(
    new Map<string, { readonly segs: readonly CubicBezier[]; readonly isCooldown: boolean }>(),
  );

  const rebuildWireCacheAndDrawStatic = useCallback(() => {
    const layout = layoutRef.current;
    const canvas = wiresCanvasRef.current;
    if (!layout || !canvas || layout.width < 10 || layout.height < 10) return;

    const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;
    const targetW = Math.round(layout.width * dpr);
    const targetH = Math.round(layout.height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const sky = skyCanvasRef.current;
    if (sky && (sky.width !== targetW || sky.height !== targetH)) {
      sky.width = targetW;
      sky.height = targetH;
    }

    const map = new Map<
      string,
      { readonly segs: readonly CubicBezier[]; readonly isCooldown: boolean }
    >();
    for (const src of sourceNodes) {
      const pt = layout.sources[src.id];
      if (!pt) continue;
      map.set(`${src.id}->hub`, {
        segs: splitCubicSCurve(pt, layout.hubLeft),
        isCooldown: false,
      });
    }
    for (const ep of groupEndpoints) {
      const pt = layout.endpoints[ep.id];
      if (!pt) continue;
      const isCooldown = ep.health === "cooldown" || !ep.enabled;
      map.set(`hub->${ep.id}`, {
        segs: splitCubicSCurve(layout.hubRight, pt),
        isCooldown,
      });
    }
    wireSegmentsRef.current = map;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, layout.width, layout.height);

    const pal = paletteRef.current;
    ctx.lineCap = "round";
    ctx.lineWidth = 1.5;

    for (const entry of map.values()) {
      ctx.save();
      if (entry.isCooldown) {
        ctx.strokeStyle = pal.muted;
        ctx.globalAlpha = 0.45;
        ctx.setLineDash([2, 6]);
      } else {
        ctx.strokeStyle = pal.borderStrong;
        ctx.globalAlpha = 0.88;
      }
      strokeCubicSegments(ctx, entry.segs);
      ctx.restore();
    }
  }, [sourceNodes, groupEndpoints]);

  const paintSkyFrame = useCallback((snap: RouteEngineSnapshot) => {
    const layout = layoutRef.current;
    const canvas = skyCanvasRef.current;
    if (!layout || !canvas || layout.width < 10 || layout.height < 10) return;

    const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, layout.width, layout.height);

    const pal = paletteRef.current;
    const geom = ZENSHI_SPRITE_GEOMETRY;
    const nowPerf = typeof performance !== "undefined" ? performance.now() : Date.now();
    // Smooth 60/120fps continuous sub-pixel dash motion (zero 15Hz step judder!)
    const smoothDashOffset = -(((nowPerf % 700) / 700) * 8);

    // 1. Active transfer flow wires
    for (const w of snap.activeWires) {
      const cached = wireSegmentsRef.current.get(w.key);
      let segs = cached?.segs;
      if (!segs) {
        const [fromId, toId] = w.key.split("->");
        if (fromId && toId) {
          const a =
            fromId === "hub"
              ? layout.hubRight
              : (layout.sources[fromId] ?? layout.hubLeft);
          const b =
            toId === "hub"
              ? layout.hubLeft
              : (layout.endpoints[toId] ?? layout.hubRight);
          segs = splitCubicSCurve(a, b);
        }
      }
      if (!segs || segs.length === 0) continue;
      const stroke =
        w.kind === "error"
          ? pal.danger
          : w.kind === "reply"
            ? pal.success
            : pal.primary;

      ctx.save();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 2;
      ctx.globalAlpha = 0.25;
      strokeCubicSegments(ctx, segs);

      ctx.globalAlpha = 0.95;
      ctx.lineCap = "round";
      ctx.setLineDash([4, 4]);
      ctx.lineDashOffset = smoothDashOffset;
      strokeCubicSegments(ctx, segs);
      ctx.restore();
    }

    // 2. Streaming held breathing dots
    if (snap.heldPackets.length > 0) {
      ctx.save();
      ctx.globalAlpha = snap.heldDotOpacity;
      for (const held of snap.heldPackets) {
        ctx.beginPath();
        ctx.arc(held.x, held.y, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = held.kind === "error" ? pal.danger : pal.primary;
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = pal.card;
        ctx.stroke();
      }
      ctx.restore();
    }

    // 3. Soft landing pulse rings
    for (const ring of snap.landingRings) {
      ctx.save();
      ctx.globalAlpha = ring.opacity;
      ctx.strokeStyle = ring.isError ? pal.danger : pal.success;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(ring.x, ring.y, 5 + ring.progress * 14, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 4. Articulated pixel-crisp Zenshi flights
    const spritePx = 22;
    const half = spritePx * 0.5;
    const cellScale = spritePx / 16;

    for (const fl of snap.flights) {
      const tx = fl.x + fl.releaseOffsetX;
      const ty = fl.y + fl.releaseOffsetY;

      ctx.save();
      ctx.globalAlpha = fl.opacity;
      ctx.translate(tx, ty);

      if (!fl.releasing) {
        ctx.beginPath();
        ctx.arc(0, 0, 4, 0, Math.PI * 2);
        ctx.fillStyle = fl.packetKind === "request" ? pal.primary : pal.card;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle =
          fl.packetKind === "error"
            ? pal.danger
            : fl.packetKind === "reply"
              ? pal.success
              : pal.primary;
        ctx.stroke();
      }

      // Pose transform (hover above packet dot, horizontal facing, banking angle)
      ctx.save();
      ctx.translate(0, -15);
      ctx.scale(fl.facing * fl.scale, fl.scale);
      ctx.rotate((fl.bankAngleDeg * Math.PI) / 180);
      ctx.translate(-half, -half);
      ctx.scale(cellScale, cellScale);

      if (fl.showTrail) {
        ctx.save();
        ctx.globalAlpha = fl.opacity * 0.75;
        for (const r of geom.trail) {
          ctx.fillStyle = pal.mascot[r.token];
          ctx.fillRect(r.x, r.y, r.width, r.height);
        }
        ctx.restore();
      }

      // Far wing rotated around shoulder pivot
      ctx.save();
      ctx.globalAlpha = fl.opacity * fl.wingFarOpacity;
      ctx.translate(geom.wingFarPivot.x, geom.wingFarPivot.y);
      ctx.rotate((fl.wingFarAngleDeg * Math.PI) / 180);
      ctx.translate(-geom.wingFarPivot.x, -geom.wingFarPivot.y);
      for (const r of geom.wingFar) {
        ctx.fillStyle = pal.mascot[r.token];
        ctx.fillRect(r.x, r.y, r.width, r.height);
      }
      ctx.restore();

      // Body + Antenna + Eyes
      for (const r of geom.body) {
        ctx.fillStyle = pal.mascot[r.token];
        ctx.fillRect(r.x, r.y, r.width, r.height);
      }
      for (const r of geom.antenna) {
        ctx.fillStyle = pal.mascot[r.token];
        ctx.fillRect(r.x, r.y, r.width, r.height);
      }
      for (const r of geom.eyesOpen) {
        ctx.fillStyle = pal.mascot[r.token];
        ctx.fillRect(r.x, r.y, r.width, r.height);
      }

      // Near wing rotated around shoulder pivot
      ctx.save();
      ctx.translate(geom.wingNearPivot.x, geom.wingNearPivot.y);
      ctx.rotate((fl.wingNearAngleDeg * Math.PI) / 180);
      ctx.translate(-geom.wingNearPivot.x, -geom.wingNearPivot.y);
      for (const r of geom.wingNear) {
        ctx.fillStyle = pal.mascot[r.token];
        ctx.fillRect(r.x, r.y, r.width, r.height);
      }
      ctx.restore();

      ctx.restore(); // end pose

      if (fl.batchMultiplier > 1) {
        ctx.save();
        ctx.translate(10, -24);
        drawRoundedPill(ctx, -2, -8, 24, 14, 4);
        ctx.fillStyle = pal.primary;
        ctx.fill();
        ctx.fillStyle = pal.primaryFg;
        ctx.font = `600 11px ${pal.fontMono}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(`×${fl.batchMultiplier}`, 10, -1);
        ctx.restore();
      }

      ctx.restore(); // end flier
    }

    // 5. Floating Cost / Cache Savings Badges
    for (const badge of snap.savingsBadges) {
      ctx.save();
      ctx.globalAlpha = badge.opacity;
      ctx.translate(badge.x, badge.y + badge.offsetY);
      drawRoundedPill(ctx, -46, -10, 92, 20, 4);
      ctx.fillStyle = pal.success;
      ctx.fill();
      ctx.fillStyle = pal.primaryFg;
      ctx.font = `600 11px ${pal.fontMono}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(badge.label, 0, 0);
      ctx.restore();
    }
  }, []);

  // Watch theme attribute mutations once (zero per-frame getComputedStyle)
  useEffect(() => {
    paletteRef.current = readRoutePaletteFromDom();
    rebuildWireCacheAndDrawStatic();
    if (typeof MutationObserver === "undefined" || typeof document === "undefined") return;
    const mo = new MutationObserver(() => {
      paletteRef.current = readRoutePaletteFromDom();
      rebuildWireCacheAndDrawStatic();
      if (engineRef.current) {
        paintSkyFrame(engineRef.current.getSnapshot());
      }
    });
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme", "data-palette", "style"],
    });
    return () => mo.disconnect();
  }, [rebuildWireCacheAndDrawStatic, paintSkyFrame]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = (): void => setSystemReducedMotion(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    engineRef.current?.setReducedMotion(effectiveReducedMotion);
  }, [effectiveReducedMotion]);

  // Subscribe to flight engine: 100% imperative Canvas2D + CSS transform updates (0 React re-renders per frame!)
  useEffect(() => {
    const engine = engineRef.current!;
    const geom = ZENSHI_SPRITE_GEOMETRY;
    const shookIds = new Set<string>();
    const highlightedIds = new Set<string>();

    const applyHighlightBorder = (el: HTMLElement | undefined, kind: string | undefined) => {
      if (!el) return;
      el.style.borderColor =
        kind === "error"
          ? "var(--zenshi-danger)"
          : kind === "success"
            ? "var(--zenshi-success)"
            : kind === "active"
              ? "var(--zenshi-primary)"
              : "";
    };

    const unsub = engine.subscribe((next) => {
      // 1. Paint entire dynamic flight & flow stage onto GPU Canvas2D
      paintSkyFrame(next);

      // 2. Imperative GPU transforms on Hub card & perched mascot wings
      if (hubRef.current) {
        const s = next.hubMascot.pulseScale;
        hubRef.current.style.transform =
          Math.abs(s - 1) > 0.0005 ? `scale3d(${s.toFixed(4)}, ${s.toFixed(4)}, 1)` : "";
        hubRef.current.style.borderColor =
          next.hubMascot.pulsing || next.hubMascot.state === "active"
            ? "var(--zenshi-primary)"
            : "";
      }
      if (hubBobRef.current) {
        const dy = next.hubMascot.bobOffsetY;
        hubBobRef.current.style.transform =
          Math.abs(dy) > 0.02 ? `translate3d(0, ${dy.toFixed(2)}px, 0)` : "";
      }
      if (hubWingFarRef.current) {
        hubWingFarRef.current.setAttribute(
          "transform",
          computeWingFlapTransform(geom.wingFarPivot, next.hubMascot.wingFarAngleDeg),
        );
      }
      if (hubWingNearRef.current) {
        hubWingNearRef.current.setAttribute(
          "transform",
          computeWingFlapTransform(geom.wingNearPivot, next.hubMascot.wingNearAngleDeg),
        );
      }

      // 3. Imperative endpoint card shake + 429 badge + node border highlights
      const activeShakes = new Map(next.endpointShakes.map((s) => [s.endpointId, s]));
      for (const prevId of [...shookIds]) {
        if (!activeShakes.has(prevId)) {
          shookIds.delete(prevId);
          const btn = endpointNodeRefs.current.get(prevId);
          if (btn) btn.style.transform = "";
          const badge = endpointBadgeRefs.current.get(prevId);
          if (badge) badge.style.opacity = "0";
        }
      }
      for (const [epId, sh] of activeShakes) {
        shookIds.add(epId);
        const btn = endpointNodeRefs.current.get(epId);
        if (btn) {
          btn.style.transform =
            Math.abs(sh.shakeOffsetX) > 0.05
              ? `translate3d(${sh.shakeOffsetX.toFixed(2)}px, 0, 0)`
              : "";
          btn.style.borderColor = "var(--zenshi-danger)";
        }
        const badge = endpointBadgeRefs.current.get(epId);
        if (badge) {
          badge.textContent = sh.badgeText;
          badge.style.opacity = sh.badgeOpacity.toFixed(3);
        }
      }

      for (const prevNode of [...highlightedIds]) {
        if (!next.highlightedNodes[prevNode] && !activeShakes.has(prevNode)) {
          highlightedIds.delete(prevNode);
          applyHighlightBorder(
            sourceNodeRefs.current.get(prevNode) ?? endpointNodeRefs.current.get(prevNode),
            undefined,
          );
        }
      }
      for (const [nodeId, hlKind] of Object.entries(next.highlightedNodes)) {
        highlightedIds.add(nodeId);
        if (!activeShakes.has(nodeId)) {
          applyHighlightBorder(
            sourceNodeRefs.current.get(nodeId) ?? endpointNodeRefs.current.get(nodeId),
            hlKind,
          );
        }
      }

      // 4. Commit React HUD state ONLY when discrete integer/boolean counters change!
      setHud((prev) => {
        if (
          prev.activeAloftCount === next.activeAloftCount &&
          prev.rafActive === next.rafActive &&
          prev.settling === next.settling &&
          prev.blinking === next.hubMascot.blinking &&
          prev.activeReason === next.hubMascot.activeReason
        ) {
          return prev;
        }
        return {
          activeAloftCount: next.activeAloftCount,
          rafActive: next.rafActive,
          settling: next.settling,
          blinking: next.hubMascot.blinking,
          activeReason: next.hubMascot.activeReason,
        };
      });
    });

    if (
      engine.getSnapshot().paused &&
      (typeof document === "undefined" || document.visibilityState !== "hidden")
    ) {
      engine.resume();
    }
    return () => {
      unsub();
      engine.pause();
    };
  }, [paintSkyFrame]);

  useEffect(() => {
    if (typeof document === "undefined" || typeof window === "undefined") {
      return;
    }
    const engine = engineRef.current!;
    const onVisibility = (): void => {
      if (document.visibilityState === "hidden") {
        engine.pause();
      } else {
        engine.resume();
      }
    };
    const onFocus = (): void => {
      if (document.visibilityState === "visible" && engine.getSnapshot().paused) {
        engine.resume();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  // Measure real DOM anchor points without transform feedback jitter (`offsetWidth`/`offsetHeight` immune to CSS scale)
  const measureStage = useCallback(() => {
    const stageEl = stageRef.current;
    const hubEl = hubRef.current;
    if (!stageEl || !hubEl) return;

    const stageRect = stageEl.getBoundingClientRect();
    if (stageRect.width < 10 || stageRect.height < 10) return;

    const hubRect = hubEl.getBoundingClientRect();
    const hubCenter: Point2D = {
      x: hubRect.left - stageRect.left + hubRect.width / 2,
      y: hubRect.top - stageRect.top + hubRect.height / 2,
    };
    const hubW = hubEl.offsetWidth || hubRect.width;
    const hubH = hubEl.offsetHeight || hubRect.height;
    const hubLeft: Point2D = {
      x: hubCenter.x - hubW / 2,
      y: hubCenter.y,
    };
    const hubRight: Point2D = {
      x: hubCenter.x + hubW / 2,
      y: hubCenter.y,
    };
    const hubTopY = hubCenter.y - hubH / 2;

    const measuredSources: Record<string, Point2D> = {};
    for (const src of sourceNodes) {
      const el = sourceNodeRefs.current.get(src.id);
      if (el) {
        const r = el.getBoundingClientRect();
        measuredSources[src.id] = {
          x: r.right - stageRect.left,
          y: r.top - stageRect.top + r.height / 2,
        };
      }
    }

    const measuredEndpoints: Record<string, Point2D> = {};
    for (const ep of groupEndpoints) {
      const el = endpointNodeRefs.current.get(ep.id);
      if (el) {
        const r = el.getBoundingClientRect();
        const centerX = r.left - stageRect.left + r.width / 2;
        const w = el.offsetWidth || r.width;
        measuredEndpoints[ep.id] = {
          x: centerX - w / 2,
          y: r.top - stageRect.top + r.height / 2,
        };
      }
    }

    const nextLayout: RouteStageLayout = {
      width: stageRect.width,
      height: stageRect.height,
      hubCenter,
      hubLeft,
      hubRight,
      hubTopY,
      sources: measuredSources,
      endpoints: measuredEndpoints,
    };

    layoutRef.current = nextLayout;
    engineRef.current?.setLayout(nextLayout);

    const scrollEl = endpointScrollRef.current;
    const band: ViewportBand = scrollEl
      ? {
          top: scrollEl.scrollTop,
          bottom: scrollEl.scrollTop + scrollEl.clientHeight,
          height: Math.max(120, scrollEl.clientHeight),
        }
      : {
          top: 0,
          bottom: stageRect.height,
          height: Math.max(120, stageRect.height),
        };
    engineRef.current?.setViewport(band);

    rebuildWireCacheAndDrawStatic();
    if (engineRef.current) {
      paintSkyFrame(engineRef.current.getSnapshot());
    }
  }, [sourceNodes, groupEndpoints, rebuildWireCacheAndDrawStatic, paintSkyFrame]);

  useEffect(() => {
    measureStage();
    if (typeof ResizeObserver === "undefined" || !stageRef.current) return;
    const ro = new ResizeObserver(() => measureStage());
    ro.observe(stageRef.current);
    return () => ro.disconnect();
  }, [measureStage]);

  useEffect(() => {
    if (!client) return;
    const engine = engineRef.current!;

    const unsubDispatch = client.on("route:dispatch", (payload) => {
      engine.onDispatch(payload);
      setTraces((prev) => {
        const entry: RouteTraceRecord = {
          reqId: payload.reqId,
          sourceId: payload.sourceId ?? payload.sessionId ?? "sess-preview-1",
          groupId: payload.groupId,
          strategy: payload.strategy,
          status: "inflight",
          failovers: 0,
          timestamp: payload.timestamp,
        };
        return [entry, ...prev.filter((tr) => tr.reqId !== payload.reqId)].slice(0, 50);
      });
    });

    const unsubHop = client.on("route:hop", (payload) => {
      engine.onHop(payload);
      setTraces((prev) =>
        prev.map((tr) =>
          tr.reqId === payload.reqId
            ? { ...tr, targetNode: payload.toNode, reason: payload.reason }
            : tr,
        ),
      );
    });

    const unsubFailover = client.on("route:failover", (payload) => {
      engine.onFailover(payload);
      setTraces((prev) =>
        prev.map((tr) =>
          tr.reqId === payload.reqId
            ? {
                ...tr,
                targetNode: payload.nextNode,
                failovers: tr.failovers + 1,
                reason: payload.reason,
              }
            : tr,
        ),
      );
    });

    const unsubComplete = client.on("route:complete", (payload) => {
      engine.onComplete(payload);
      setTraces((prev) =>
        prev.map((tr) =>
          tr.reqId === payload.reqId
            ? {
                ...tr,
                targetNode: payload.targetNode,
                status: "complete",
                ttftMs: payload.ttftMs,
                durationMs: payload.durationMs,
                savedUsd: payload.savedUsd,
                usage: payload.usage,
              }
            : tr,
        ),
      );
    });

    const unsubError = client.on("route:error", (payload) => {
      engine.onError(payload);
      setTraces((prev) =>
        prev.map((tr) =>
          tr.reqId === payload.reqId
            ? { ...tr, status: "error", error: payload.error }
            : tr,
        ),
      );
    });

    return () => {
      unsubDispatch();
      unsubHop();
      unsubFailover();
      unsubComplete();
      unsubError();
    };
  }, [client]);

  const pinnedTrace = useMemo(
    () => traces.find((tr) => tr.reqId === pinnedReqId) ?? null,
    [traces, pinnedReqId],
  );

  const onEndpointListScroll = (): void => {
    engineRef.current?.notifyScroll();
    measureStage();
  };

  return (
    <div
      className={`zenshi-route-graph flex flex-col ${
        compact
          ? "gap-2"
          : "gap-3 rounded-xl border border-[var(--zenshi-border)] bg-[var(--zenshi-surface)] px-4 py-4"
      } ${effectiveReducedMotion ? "zenshi-calm" : ""}`}
      data-reduced-motion={effectiveReducedMotion ? "true" : "false"}
      data-settling={hud.settling ? "true" : "false"}
      data-testid="route-graph-live"
    >
      {!compact ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--zenshi-border)] pb-3">
          <div className="flex items-center gap-2">
            <Radio className="h-4 w-4 text-[var(--zenshi-fg-secondary)]" aria-hidden="true" />
            <span className="text-[13px] font-medium text-[var(--zenshi-fg)]">
              {t("route.topologyTitle")}
            </span>
            <span className="rounded-md bg-[var(--zenshi-fill-subtle)] px-2 py-0.5 font-mono text-[11px] text-[var(--zenshi-muted)] zenshi-tabular">
              {`${hud.activeAloftCount}/${MAX_ALOFT}`}
            </span>
          </div>

          {onToggleFloatingHud ? (
            <button
              type="button"
              data-testid="route-float-to-chat-btn"
              onClick={onToggleFloatingHud}
              className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-[11px] font-medium transition-colors duration-150 motion-reduce:transition-none ${
                isFloatingHudOpen
                  ? "border-[var(--zenshi-border-strong)] bg-[var(--zenshi-fill-muted)] text-[var(--zenshi-fg)]"
                  : "border-[var(--zenshi-border)] bg-[var(--zenshi-card)] text-[var(--zenshi-fg-secondary)] hover:bg-[var(--zenshi-hover)] hover:text-[var(--zenshi-fg)]"
              }`}
            >
              <PictureInPicture2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {isFloatingHudOpen
                  ? isZh
                    ? "关闭会话浮窗"
                    : "Close Float"
                  : isZh
                    ? "悬浮到会话"
                    : "Float to Chat"}
              </span>
            </button>
          ) : null}
        </div>
      ) : null}

      {/* 3-Column Topology Stage + Hardware-Accelerated Dual-Canvas Overlay */}
      <div
        ref={stageRef}
        className={`zenshi-rt-stage relative grid items-center overflow-hidden rounded-md border border-[var(--zenshi-border)] bg-[var(--zenshi-bg)] ${
          compact
            ? "min-h-[188px] grid-cols-[minmax(92px,22%)_minmax(108px,26%)_minmax(0,1fr)] gap-3 px-2.5 py-3"
            : "min-h-[268px] grid-cols-[minmax(128px,18%)_minmax(148px,24%)_minmax(0,1fr)] gap-6 px-4 py-5"
        }`}
      >
        {/* LAYER 1: Static Wires HiDPI Canvas (repainted ONLY on layout/theme change) */}
        <canvas
          ref={wiresCanvasRef}
          data-testid="route-static-wires-canvas"
          className="pointer-events-none absolute inset-0 h-full w-full"
          style={{ zIndex: 0 }}
          aria-hidden="true"
        />

        {/* LEFT COLUMN: Active Clients / Sessions / Loopback Gateway */}
        <div className="relative z-[1] flex flex-col gap-3">
          <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--zenshi-muted)]">
            {t("route.sources")}
          </div>
          {sourceNodes.map((src, index) => (
            <div
              key={src.id}
              ref={(el) => {
                if (el) sourceNodeRefs.current.set(src.id, el);
                else sourceNodeRefs.current.delete(src.id);
              }}
              className="rounded-md border border-[var(--zenshi-border-strong)] bg-[var(--zenshi-card)] px-3 py-2 transition-colors duration-150"
            >
              <div className="flex items-center gap-1.5">
                {sourceNodes.length > 1 ? (
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{
                      backgroundColor:
                        index === 0 ? "var(--zenshi-primary)" : "var(--zenshi-mascot-body)",
                    }}
                  />
                ) : null}
                <span className="truncate text-[12px] font-medium text-[var(--zenshi-fg)]">
                  {src.label}
                </span>
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--zenshi-muted)]">{src.subtitle}</div>
            </div>
          ))}
        </div>

        {/* CENTER COLUMN: Smart Router Hub + Perched 16x16 Pixel Mascot Zenshi */}
        <div className="relative z-[1] flex flex-col items-center justify-center">
          <div
            ref={hubRef}
            onMouseEnter={() => engineRef.current?.triggerHubHover()}
            style={{ willChange: "transform" }}
            className="relative flex w-full min-w-[136px] max-w-[192px] flex-col items-center rounded-lg border border-[var(--zenshi-border-strong)] bg-[var(--zenshi-card)] px-3 py-3 text-center transition-colors duration-150"
          >
            <div
              ref={hubBobRef}
              className="mb-1.5 flex items-center justify-center"
              style={{ willChange: "transform" }}
            >
              <ZenshiSpriteSvg
                size={28}
                wingNearAngleDeg={0}
                wingFarAngleDeg={0}
                wingFarOpacity={FAR_WING_OPACITY}
                blinking={hud.blinking}
                showTrail={false}
                label="Zenshi smart router mascot"
                wingFarRef={hubWingFarRef}
                wingNearRef={hubWingNearRef}
              />
            </div>

            <div className="text-[12px] font-semibold text-[var(--zenshi-fg)]">
              {t("route.hub")}
            </div>
            <div className="mt-1 inline-flex items-center gap-1 rounded-md bg-[var(--zenshi-fill-subtle)] px-2 py-0.5 font-mono text-[11px] font-medium text-[var(--zenshi-fg-secondary)]">
              <Layers className="h-3 w-3" aria-hidden="true" />
              <span>{activeGroup.strategy}</span>
            </div>
            <div
              className="mt-1.5 w-full truncate text-[11px] text-[var(--zenshi-muted)]"
              title={hud.activeReason}
            >
              {hud.activeReason === "Ready — awaiting traffic"
                ? t("route.readyIdle")
                : hud.activeReason}
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN: Model / Account Endpoint Cards */}
        <div
          ref={endpointScrollRef}
          onScroll={onEndpointListScroll}
          className="relative z-[1] flex max-h-[300px] flex-col gap-2 overflow-y-auto pr-1"
        >
          <div className="flex items-center justify-between gap-3 text-[11px] font-medium uppercase tracking-wider text-[var(--zenshi-muted)]">
            <span className="shrink-0">{t("route.endpoints", { count: groupEndpoints.length })}</span>
            <span className="min-w-0 truncate font-mono text-[11px] normal-case">{activeGroup.id}</span>
          </div>

          {groupEndpoints.map((ep) => {
            const isCooldown = ep.health === "cooldown";
            const isDisabled = !ep.enabled || ep.health === "disabled";
            const healthColor = isDisabled
              ? "var(--zenshi-muted)"
              : isCooldown
                ? "var(--zenshi-warning)"
                : ep.health === "degraded"
                  ? "var(--zenshi-danger)"
                  : "var(--zenshi-success)";

            return (
              <button
                key={ep.id}
                type="button"
                ref={(el) => {
                  if (el) endpointNodeRefs.current.set(ep.id, el);
                  else endpointNodeRefs.current.delete(ep.id);
                }}
                onClick={() => onSelectEndpoint?.(ep.id)}
                style={{
                  opacity: isDisabled ? 0.55 : 1,
                  willChange: "transform",
                }}
                className="relative flex w-full flex-col gap-1 rounded-md border border-[var(--zenshi-border-strong)] bg-[var(--zenshi-card)] px-3 py-2 text-left transition-colors duration-150 hover:bg-[var(--zenshi-hover)]"
              >
                <span
                  ref={(el) => {
                    if (el) endpointBadgeRefs.current.set(ep.id, el);
                    else endpointBadgeRefs.current.delete(ep.id);
                  }}
                  style={{ opacity: 0 }}
                  className="pointer-events-none absolute -top-2.5 right-2 rounded-md bg-[var(--zenshi-danger)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--zenshi-primary-fg)]"
                />

                <div className="min-w-0 space-y-0.5">
                  <div className="flex min-w-0 items-center justify-between gap-1.5">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: healthColor }}
                      />
                      <span className="truncate text-[12px] font-medium text-[var(--zenshi-fg)]">
                        {maskEndpointLabel(ep.label, maskSecrets)}
                      </span>
                    </div>
                    {(() => {
                      const entryCount = Array.isArray(ep.apiKeyEntries)
                        ? ep.apiKeyEntries.filter((e) => e.enabled !== false).length
                        : Array.isArray(ep.apiKeys)
                          ? ep.apiKeys.length
                          : ep.hasApiKey
                            ? 1
                            : 0;
                      if (entryCount <= 1) return null;
                      const modeText =
                        ep.keySelectionMode === "sticky-primary"
                          ? isZh
                            ? "首选优先"
                            : "primary"
                          : isZh
                            ? "轮询"
                            : "RR";
                      return (
                        <span
                          data-testid="route-node-keypool-badge"
                          className="shrink-0 rounded bg-[var(--zenshi-fill-subtle)] px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-[var(--zenshi-fg-secondary)]"
                        >
                          {`${entryCount} Keys · ${modeText}`}
                        </span>
                      );
                    })()}
                  </div>
                  <div className="truncate pl-3.5 font-mono text-[11px] text-[var(--zenshi-fg-secondary)]">
                    {ep.model}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--zenshi-muted)]">
                  <div className="flex items-center gap-2 font-mono">
                    <span>{ep.dialect}</span>
                    <span>·</span>
                    <span className="zenshi-tabular">{`P${ep.priority}`}</span>
                    <span>·</span>
                    <span className="zenshi-tabular">{`W${ep.weight}`}</span>
                  </div>
                  <div className="flex items-center gap-2 font-mono zenshi-tabular">
                    {ep.avgTtftMs !== undefined ? <span>{`${ep.avgTtftMs}ms`}</span> : null}
                    <span className="capitalize">{ep.billing}</span>
                  </div>
                </div>

                {ep.quotaUsedPct !== undefined ? (
                  <div className="mt-0.5 h-1 w-full overflow-hidden rounded-full bg-[var(--zenshi-fill-muted)]">
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${Math.min(100, Math.max(0, ep.quotaUsedPct))}%`,
                        backgroundColor:
                          ep.quotaUsedPct >= 85
                            ? "var(--zenshi-danger)"
                            : ep.quotaUsedPct >= 65
                              ? "var(--zenshi-warning)"
                              : "var(--zenshi-primary)",
                      }}
                    />
                  </div>
                ) : null}
              </button>
            );
          })}
        </div>

        {/* LAYER 2: GPU-Composited Dynamic Sky Canvas (`z-index: 2` over cards, 0 React re-renders!) */}
        <canvas
          ref={skyCanvasRef}
          data-testid="route-sky-canvas"
          className="pointer-events-none absolute inset-0 h-full w-full"
          style={{ zIndex: 2, willChange: "contents" }}
          aria-hidden="true"
        />
      </div>

      {/* Guard Status Strip */}
      {!compact ? (
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--zenshi-muted)]">
        <div className="flex flex-wrap items-center gap-3 font-mono zenshi-tabular">
          <span className="inline-flex items-center gap-1">
            <ShieldCheck className="h-3.5 w-3.5 text-[var(--zenshi-success)]" aria-hidden="true" />
            <span>{`max ${MAX_ALOFT}`}</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <Cpu className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{hud.rafActive ? "Canvas 120Hz" : "0%"}</span>
          </span>
        </div>

        <button
          type="button"
          onClick={() => setShowTraceDrawer((v) => !v)}
          className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--zenshi-fg-secondary)] hover:text-[var(--zenshi-fg)]"
        >
          <Activity className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{t("route.traceLog", { count: traces.length })}</span>
        </button>
      </div>

      ) : null}

      {/* Collapsible Interactive Trace Log with Pin Inspection */}
      {!compact && showTraceDrawer ? (
        <div className="flex flex-col gap-2 border-t border-[var(--zenshi-border)] pt-3">
          {pinnedTrace ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--zenshi-border-strong)] bg-[var(--zenshi-fill-subtle)] px-3 py-2 text-[12px]">
              <div className="flex flex-wrap items-center gap-2">
                <Pin className="h-3.5 w-3.5 text-[var(--zenshi-fg)]" aria-hidden="true" />
                <span className="font-mono font-semibold text-[var(--zenshi-fg)]">
                  {pinnedTrace.reqId}
                </span>
                <span className="text-[var(--zenshi-fg-secondary)]">
                  {pinnedTrace.reason ??
                    `${pinnedTrace.strategy} -> ${pinnedTrace.targetNode ?? "pending"}`}
                </span>
                {pinnedTrace.failovers > 0 ? (
                  <span className="rounded-md bg-[var(--zenshi-warning-soft)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--zenshi-warning)]">
                    {`${pinnedTrace.failovers} failover`}
                  </span>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => setPinnedReqId(null)}
                className="inline-flex items-center gap-1 text-[11px] text-[var(--zenshi-muted)] hover:text-[var(--zenshi-fg)]"
              >
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                <span>Unpin</span>
              </button>
            </div>
          ) : null}

          {traces.length === 0 ? (
            <div className="py-2 text-[12px] text-[var(--zenshi-muted)]">
              {isZh
                ? "暂无实时请求轨迹。发起对话后，此处将实时显示路由跳点、延迟与自动容灾记录。"
                : "No live routing traces yet. Send a conversation message to observe real-time hops and failover."}
            </div>
          ) : (
            <div className="max-h-[144px] divide-y divide-[var(--zenshi-border)] overflow-y-auto rounded-md border border-[var(--zenshi-border)] bg-[var(--zenshi-card)]">
              {traces.slice(0, 12).map((tr) => {
                const isPinned = tr.reqId === pinnedReqId;
                const statusColor =
                  tr.status === "error"
                    ? "text-[var(--zenshi-danger)]"
                    : tr.status === "complete"
                      ? "text-[var(--zenshi-success)]"
                      : "text-[var(--zenshi-primary)]";
                return (
                  <button
                    key={tr.reqId}
                    type="button"
                    onClick={() => setPinnedReqId(isPinned ? null : tr.reqId)}
                    className={`flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-[12px] transition-colors duration-150 hover:bg-[var(--zenshi-hover)] ${
                      isPinned ? "bg-[var(--zenshi-fill-muted)]" : ""
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className={`font-mono text-[11px] font-medium ${statusColor}`}>
                        {tr.status}
                      </span>
                      <span className="font-mono text-[11px] text-[var(--zenshi-muted)]">
                        {tr.reqId}
                      </span>
                      <span className="truncate text-[var(--zenshi-fg)]">
                        {tr.targetNode
                          ? maskEndpointLabel(tr.targetNode, maskSecrets)
                          : tr.groupId}
                      </span>
                      {tr.failovers > 0 ? (
                        <span className="rounded-md bg-[var(--zenshi-warning-soft)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--zenshi-warning)]">
                          {`429 ×${tr.failovers}`}
                        </span>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-3 font-mono text-[11px] text-[var(--zenshi-muted)] zenshi-tabular">
                      {tr.ttftMs !== undefined ? <span>{`TTFT ${tr.ttftMs}ms`}</span> : null}
                      {tr.savedUsd !== undefined && tr.savedUsd > 0 ? (
                        <span className="text-[var(--zenshi-success)]">
                          {`-${formatUsd(tr.savedUsd)}`}
                        </span>
                      ) : null}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
});

export default RouteGraphCanvas;
