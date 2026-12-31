import React, { useEffect, useRef, useState } from "react";
import { GripHorizontal, Radio, X } from "lucide-react";
import type {
  ModelEndpointConfig,
  RouteTraceRecord,
  RoutingGroupConfig,
  RoutingPoolConfig,
  SessionSummary,
} from "../../../shared/contracts.js";
import type { ZenshiDesktopClient } from "../../lib/client.js";
import { useI18n } from "../../lib/i18n.js";
import { RouteGraphCanvas } from "./RouteGraphCanvas.js";

const STORAGE_POS_KEY = "zenshi.floatingRouteHud.pos.v1";
const HUD_WIDTH = 440;
const HUD_MIN_HEIGHT = 240;
const VIEWPORT_MARGIN = 12;

export interface FloatingRouteHudProps {
  readonly open: boolean;
  readonly client?: ZenshiDesktopClient;
  readonly routing: RoutingPoolConfig;
  readonly activeGroup: RoutingGroupConfig;
  readonly endpoints: readonly ModelEndpointConfig[];
  readonly sessions?: readonly SessionSummary[];
  readonly initialTraces?: readonly RouteTraceRecord[];
  readonly reducedMotion?: boolean;
  readonly maskSecrets?: boolean;
  readonly onClose: () => void;
}

function loadInitialPos(): { readonly x: number; readonly y: number } {
  if (typeof window === "undefined") {
    return { x: 24, y: 64 };
  }
  const fallbackX = Math.max(VIEWPORT_MARGIN, window.innerWidth - HUD_WIDTH - 20);
  const fallbackY = 56;
  try {
    const raw = window.localStorage.getItem(STORAGE_POS_KEY);
    if (!raw) return { x: fallbackX, y: fallbackY };
    const parsed = JSON.parse(raw) as { x?: unknown; y?: unknown };
    if (typeof parsed.x === "number" && typeof parsed.y === "number") {
      const clampedX = Math.min(
        Math.max(VIEWPORT_MARGIN, parsed.x),
        Math.max(VIEWPORT_MARGIN, window.innerWidth - HUD_WIDTH - VIEWPORT_MARGIN),
      );
      const clampedY = Math.min(
        Math.max(44, parsed.y),
        Math.max(44, window.innerHeight - HUD_MIN_HEIGHT - VIEWPORT_MARGIN),
      );
      return { x: clampedX, y: clampedY };
    }
  } catch {
    // Ignore invalid stored coordinates
  }
  return { x: fallbackX, y: fallbackY };
}

/**
 * Lightweight, freely draggable floating live-routing HUD over the Chat workspace.
 * Unmounts completely when closed (zero idle CPU/GPU cost).
 */
export const FloatingRouteHud = React.memo(function FloatingRouteHud({
  open,
  client,
  routing,
  activeGroup,
  endpoints,
  sessions = [],
  initialTraces = [],
  reducedMotion = false,
  maskSecrets = false,
  onClose,
}: FloatingRouteHudProps): React.ReactElement | null {
  const { locale } = useI18n();
  const isZh = locale.startsWith("zh");
  const [pos, setPos] = useState<{ readonly x: number; readonly y: number }>(loadInitialPos);
  const [dragging, setDragging] = useState(false);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const dragOriginRef = useRef<{
    readonly pointerId: number;
    readonly startX: number;
    readonly startY: number;
    readonly originX: number;
    readonly originY: number;
  } | null>(null);

  useEffect(() => {
    if (!open || typeof window === "undefined") return;
    const onResize = () => {
      setPos((prev) => ({
        x: Math.min(
          Math.max(VIEWPORT_MARGIN, prev.x),
          Math.max(VIEWPORT_MARGIN, window.innerWidth - HUD_WIDTH - VIEWPORT_MARGIN),
        ),
        y: Math.min(
          Math.max(44, prev.y),
          Math.max(44, window.innerHeight - HUD_MIN_HEIGHT - VIEWPORT_MARGIN),
        ),
      }));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [open]);

  if (!open) return null;

  const clampPos = (nx: number, ny: number) => {
    if (typeof window === "undefined") return { x: nx, y: ny };
    const rect = cardRef.current?.getBoundingClientRect();
    const w = rect?.width || HUD_WIDTH;
    const h = rect?.height || HUD_MIN_HEIGHT;
    return {
      x: Math.min(
        Math.max(VIEWPORT_MARGIN, Math.round(nx)),
        Math.max(VIEWPORT_MARGIN, Math.round(window.innerWidth - w - VIEWPORT_MARGIN)),
      ),
      y: Math.min(
        Math.max(44, Math.round(ny)),
        Math.max(44, Math.round(window.innerHeight - h - VIEWPORT_MARGIN)),
      ),
    };
  };

  const handleDragStart = (ev: React.PointerEvent<HTMLDivElement>) => {
    if ((ev.target as HTMLElement).closest("button")) return;
    ev.preventDefault();
    ev.currentTarget.setPointerCapture(ev.pointerId);
    dragOriginRef.current = {
      pointerId: ev.pointerId,
      startX: ev.clientX,
      startY: ev.clientY,
      originX: pos.x,
      originY: pos.y,
    };
    setDragging(true);
  };

  const handleDragMove = (ev: React.PointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current;
    if (!origin || origin.pointerId !== ev.pointerId) return;
    const next = clampPos(
      origin.originX + (ev.clientX - origin.startX),
      origin.originY + (ev.clientY - origin.startY),
    );
    setPos(next);
  };

  const handleDragEnd = (ev: React.PointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current;
    if (!origin || origin.pointerId !== ev.pointerId) return;
    if (ev.currentTarget.hasPointerCapture(ev.pointerId)) {
      ev.currentTarget.releasePointerCapture(ev.pointerId);
    }
    dragOriginRef.current = null;
    setDragging(false);
    try {
      window.localStorage.setItem(STORAGE_POS_KEY, JSON.stringify(pos));
    } catch {
      // Ignore storage quota errors
    }
  };

  return (
    <div
      ref={cardRef}
      role="region"
      aria-label={isZh ? "悬浮实时路由监控" : "Floating live routing monitor"}
      data-testid="floating-route-hud"
      style={{
        left: `${pos.x}px`,
        top: `${pos.y}px`,
        width: `${HUD_WIDTH}px`,
        maxWidth: "calc(100vw - 24px)",
        boxShadow: "var(--zenshi-shadow-md)",
      }}
      className="fixed z-40 overflow-hidden rounded-xl border border-zenshi-border-strong bg-zenshi-card"
    >
      {/* Drag Handle Header */}
      <div
        data-testid="floating-route-hud-handle"
        onPointerDown={handleDragStart}
        onPointerMove={handleDragMove}
        onPointerUp={handleDragEnd}
        onPointerCancel={handleDragEnd}
        className={`flex h-8 select-none items-center justify-between gap-2 border-b border-zenshi-border bg-zenshi-surface px-2.5 text-xs ${
          dragging ? "cursor-grabbing" : "cursor-grab"
        }`}
      >
        <div className="flex min-w-0 items-center gap-1.5 text-zenshi-fg">
          <GripHorizontal className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
          <Radio className="h-3.5 w-3.5 shrink-0 text-zenshi-primary" aria-hidden="true" />
          <span className="truncate font-medium">
            {isZh ? "实时路由" : "Live Routing"}
          </span>
          <span className="truncate rounded-md bg-[var(--zenshi-fill-subtle)] px-1.5 py-0.5 font-mono text-[11px] text-zenshi-muted">
            {activeGroup.strategy}
          </span>
        </div>

        <button
          type="button"
          data-testid="floating-route-hud-close"
          onClick={onClose}
          aria-label={isZh ? "关闭实时路由浮窗" : "Close floating routing widget"}
          title={isZh ? "关闭" : "Close"}
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      {/* Compact Live Routing Canvas */}
      <div className="p-2">
        <RouteGraphCanvas
          {...(client ? { client } : {})}
          routing={routing}
          activeGroup={activeGroup}
          endpoints={endpoints}
          sessions={sessions}
          initialTraces={initialTraces}
          reducedMotion={reducedMotion}
          maskSecrets={maskSecrets}
          compact={true}
        />
      </div>
    </div>
  );
});
