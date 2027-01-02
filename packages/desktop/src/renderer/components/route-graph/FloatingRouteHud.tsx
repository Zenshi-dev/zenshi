import React, { useEffect, useRef, useState } from "react";
import { GripHorizontal, Radio, RotateCcw, X } from "lucide-react";
import type {
  ModelEndpointConfig,
  RouteTraceRecord,
  RoutingGroupConfig,
  RoutingPoolConfig,
  SessionSummary,
} from "../../../shared/contracts.js";
import type { ZenshiDesktopClient } from "../../lib/client.js";
import { useI18n } from "../../lib/i18n.js";
import { changeHud, fitHud, type HudBounds } from "./hud-bounds.js";
import { RouteGraphCanvas, type RouteGraphCanvasProps } from "./RouteGraphCanvas.js";

const STORAGE_POS_KEY = "zenshi.floatingRouteHud.pos.v1";

export interface FloatingRouteHudProps extends Pick<RouteGraphCanvasProps, "mascotStyle" | "pluginMascots"> {
  readonly open: boolean;
  readonly client?: ZenshiDesktopClient;
  readonly routing: RoutingPoolConfig;
  readonly activeGroup: RoutingGroupConfig;
  readonly endpoints: readonly ModelEndpointConfig[];
  readonly sessions?: readonly SessionSummary[];
  readonly activeSessionId?: string | null;
  readonly initialTraces?: readonly RouteTraceRecord[];
  readonly reducedMotion?: boolean;
  readonly maskSecrets?: boolean;
  readonly onClose: () => void;
}

function viewport() {
  return typeof window === "undefined"
    ? { width: 1024, height: 768 }
    : { width: window.innerWidth, height: window.innerHeight };
}

function loadHud(): HudBounds {
  try {
    return fitHud(viewport(), JSON.parse(window.localStorage.getItem(STORAGE_POS_KEY) ?? "{}"));
  } catch {
    return fitHud(viewport());
  }
}

function saveHud(bounds: HudBounds): void {
  try {
    window.localStorage.setItem(STORAGE_POS_KEY, JSON.stringify(bounds));
  } catch {
    // Storage may be unavailable in a restricted window.
  }
}

type Gesture = "move" | "resize" | "resize-left";

export const FloatingRouteHud = React.memo(function FloatingRouteHud({
  open, onClose, ...graph
}: FloatingRouteHudProps): React.ReactElement | null {
  const isZh = useI18n().locale.startsWith("zh");
  const [bounds, setBounds] = useState(loadHud);
  const gesture = useRef<{
    pointerId: number; startX: number; startY: number; origin: HudBounds; next: HudBounds;
  } | null>(null);

  useEffect(() => {
    if (!open) return;
    const onResize = () => setBounds((prev) => fitHud(viewport(), prev));
    onResize();
    window.addEventListener("resize", onResize);
    return () => {
      gesture.current = null;
      window.removeEventListener("resize", onResize);
    };
  }, [open]);

  if (!open) return null;

  const commit = (value: HudBounds) => {
    setBounds(value);
    saveHud(value);
  };
  const pointerHandlers = (kind: Gesture) => {
    const finish = (ev: React.PointerEvent<HTMLElement>) => {
      const current = gesture.current;
      if (current?.pointerId !== ev.pointerId) return;
      gesture.current = null;
      commit(fitHud(viewport(), current.next));
    };
    return {
      onPointerDown(ev: React.PointerEvent<HTMLElement>) {
        if (gesture.current || ev.button !== 0 || (kind === "move" && (ev.target as Element).closest("button"))) return;
        ev.preventDefault();
        ev.currentTarget.setPointerCapture(ev.pointerId);
        gesture.current = { pointerId: ev.pointerId, startX: ev.clientX, startY: ev.clientY, origin: bounds, next: bounds };
      },
      onPointerMove(ev: React.PointerEvent<HTMLElement>) {
        const current = gesture.current;
        if (current?.pointerId !== ev.pointerId) return;
        current.next = changeHud(viewport(), current.origin, kind, ev.clientX - current.startX, ev.clientY - current.startY);
        setBounds(current.next);
      },
      onPointerUp: finish,
      onPointerCancel: finish,
      onLostPointerCapture: finish,
    };
  };
  const actionClass = "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zenshi-muted outline-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:ring-2 focus-visible:ring-zenshi-primary";
  const resetLabel = isZh ? "恢复默认大小和位置" : "Reset size and position";
  const resizeLabel = isZh ? "调整浮窗大小（方向键）" : "Resize window (arrow keys)";

  return (
    <div
      role="region"
      aria-label={isZh ? "悬浮实时路由监控" : "Floating live routing monitor"}
      data-testid="floating-route-hud"
      style={{ left: bounds.x, top: bounds.y, width: bounds.width, height: bounds.height, boxShadow: "var(--zenshi-shadow-md)" }}
      className="fixed z-40 flex flex-col overflow-hidden rounded-xl border border-zenshi-border-strong bg-zenshi-card"
    >
      <div
        data-testid="floating-route-hud-handle"
        {...pointerHandlers("move")}
        className="flex h-8 shrink-0 cursor-grab touch-none select-none items-center gap-1.5 border-b border-zenshi-border bg-zenshi-surface px-2.5 text-xs text-zenshi-fg active:cursor-grabbing"
      >
        <GripHorizontal className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
        <Radio className="h-3.5 w-3.5 shrink-0 text-zenshi-primary" aria-hidden="true" />
        <span className="truncate font-medium">{isZh ? "实时路由" : "Live Routing"}</span>
        <span className="mr-auto truncate rounded-md bg-[var(--zenshi-fill-subtle)] px-1.5 py-0.5 font-mono text-[11px] text-zenshi-muted">
          {graph.activeGroup.strategy}
        </span>
        <button type="button" data-testid="floating-route-hud-reset" className={actionClass}
          onClick={() => commit(fitHud(viewport()))} title={resetLabel} aria-label={resetLabel}>
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button type="button" data-testid="floating-route-hud-close" className={actionClass}
          onClick={onClose} aria-label={isZh ? "关闭实时路由浮窗" : "Close floating routing widget"} title={isZh ? "关闭" : "Close"}>
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto overscroll-contain p-2">
        <RouteGraphCanvas {...graph} compact />
      </div>
      {(["resize-left", "resize"] as const).map((kind) => (
        <button key={kind} type="button" data-testid={`floating-route-hud-${kind}`}
          className={`absolute bottom-0 z-10 flex h-5 w-5 touch-none items-end rounded-sm text-zenshi-muted outline-none hover:text-zenshi-fg focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-zenshi-primary ${kind === "resize" ? "right-0 cursor-nwse-resize justify-end" : "left-0 cursor-nesw-resize"}`}
          aria-label={resizeLabel} title={resizeLabel}
          {...pointerHandlers(kind)}
          onKeyDown={(ev) => {
            const dx = Number(ev.key === "ArrowRight") - Number(ev.key === "ArrowLeft");
            const dy = Number(ev.key === "ArrowDown") - Number(ev.key === "ArrowUp");
            if (!dx && !dy) return;
            ev.preventDefault();
            commit(changeHud(viewport(), bounds, kind, dx * 16, dy * 16));
          }}>
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" className={kind === "resize-left" ? "-scale-x-100" : ""}>
            <path d="M2 11 11 2M6 11 11 6" stroke="currentColor" strokeLinecap="round" />
          </svg>
        </button>
      ))}
    </div>
  );
});
