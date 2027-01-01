import { useEffect, useRef, useState } from "react";
import { RefreshCw, X } from "lucide-react";
import {
  type ContextBreakdownSnapshot,
  type ModelEndpointConfig,
  type RouteTraceRecord,
  type SessionCompactionPhase,
  type SessionCompactionStatus,
} from "../../../shared/contracts.js";
import { useI18n } from "../../lib/i18n.js";
import { ModelBrandIcon } from "../common/ModelBrandIcon.js";

function formatShortTok(tokens: number): string {
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  if (tokens >= 1_000) {
    const k = tokens / 1_000;
    return `${k >= 100 ? Math.round(k) : k.toFixed(1)}k`;
  }
  return String(tokens);
}

function formatCompactWholeTok(tokens: number): string {
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  if (tokens >= 1_000) {
    const k = tokens / 1_000;
    return `${Math.round(k) === k ? k : k >= 10 ? Math.round(k) : k.toFixed(1)}k`;
  }
  return String(tokens);
}

export function getCompactionBlockReason(params: {
  readonly isStreaming: boolean;
  readonly hasPendingApproval: boolean;
  readonly compactionPhase?: SessionCompactionPhase | undefined;
  readonly isZh: boolean;
}): string | null {
  if (params.compactionPhase === "running") {
    return params.isZh ? "正在压缩上下文…" : "Compacting context…";
  }
  if (params.isStreaming) {
    return params.isZh
      ? "本轮回复结束后可用"
      : "Available after this reply finishes";
  }
  if (params.hasPendingApproval) {
    return params.isZh
      ? "请先处理待审批项"
      : "Resolve pending approvals first";
  }
  return null;
}

export function formatCompactionDoneLabel(
  status: Pick<SessionCompactionStatus, "tokensBefore" | "tokensAfter">,
  isZh: boolean,
): string {
  const base = isZh ? "已压缩上下文" : "Context compacted";
  if (
    typeof status.tokensBefore === "number" &&
    typeof status.tokensAfter === "number" &&
    status.tokensBefore > 0
  ) {
    return `${base} · ${formatCompactWholeTok(status.tokensBefore)} → ${formatCompactWholeTok(status.tokensAfter)} tokens`;
  }
  if (typeof status.tokensAfter === "number" && status.tokensAfter > 0) {
    return `${base} · ${formatCompactWholeTok(status.tokensAfter)} tokens`;
  }
  return base;
}

/**
 * Smooth live token-rate interpolation combining EWMA damping with a short
 * `requestAnimationFrame` ease-out tween so streaming `tok/s` glides fluidly
 * instead of snapping abruptly on every chunk.
 */
function useSmoothRate(target: number | null): number | null {
  const [display, setDisplay] = useState<number | null>(target);
  const smoothedRef = useRef<number | null>(target);
  const displayRef = useRef<number | null>(target);

  useEffect(() => {
    if (target === null || !Number.isFinite(target) || target <= 0) {
      smoothedRef.current = null;
      displayRef.current = null;
      setDisplay(null);
      return;
    }

    const prefersReduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const nextSmoothed =
      smoothedRef.current === null
        ? target
        : smoothedRef.current * 0.65 + target * 0.35;
    smoothedRef.current = nextSmoothed;

    if (
      prefersReduced ||
      typeof window === "undefined" ||
      typeof window.requestAnimationFrame !== "function" ||
      displayRef.current === null
    ) {
      displayRef.current = nextSmoothed;
      setDisplay(nextSmoothed);
      return;
    }

    const startVal = displayRef.current;
    const endVal = nextSmoothed;
    const delta = endVal - startVal;
    if (Math.abs(delta) < 0.08) {
      displayRef.current = endVal;
      setDisplay(endVal);
      return;
    }

    const startTs = performance.now();
    const durationMs = 260;
    let rafId = 0;

    const step = (now: number): void => {
      const t = Math.min(1, (now - startTs) / durationMs);
      const eased = 1 - (1 - t) ** 3;
      const val = startVal + delta * eased;
      displayRef.current = val;
      setDisplay(val);
      if (t < 1) {
        rafId = window.requestAnimationFrame(step);
      }
    };

    rafId = window.requestAnimationFrame(step);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [target]);

  return display;
}

export function describeRouteSwitch(trace: RouteTraceRecord | null | undefined, isZh: boolean): string | null {
  if (!trace) return null;
  if (trace.failovers > 0) {
    // Provider errors can include request details. Surface a reason category only.
    const reason = trace.reason ?? "";
    const cause = /ttft|first (?:token|response)/i.test(reason)
      ? (isZh ? "首响应超时" : "First response timeout")
      : /timed?\s*out/i.test(reason)
        ? (isZh ? "请求超时" : "Request timeout")
        : /429|rate.?limit/i.test(reason)
          ? (isZh ? "请求限流" : "Rate limit")
          : /quota|402/i.test(reason)
            ? (isZh ? "额度耗尽" : "Quota exhausted")
            : (isZh ? "节点不可用" : "Endpoint unavailable");
    return `${isZh ? "故障切换" : "Failover"} · ${cause}`;
  }
  return trace.reason?.startsWith("cache-affinity:") ? (isZh ? "缓存亲和" : "Cache affinity") : null;
}

export interface QuotaVialPopoverProps {
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly onClose: () => void;
  readonly contextUsed: number;
  readonly contextWindow: number;
  readonly cacheHitPct: number;
  readonly estCostUsd: number;
  readonly messageCount: number;
  readonly isStreaming: boolean;
  readonly hasPendingApproval?: boolean;
  readonly compactionStatus?: SessionCompactionStatus | null;
  readonly activeGroupLabel: string;
  readonly enabledEndpoints: readonly ModelEndpointConfig[];
  readonly latestRouteTrace?: RouteTraceRecord | null;
  readonly liveStreamSpeed?: { readonly ttftMs?: number; readonly tps?: number } | null;
  readonly contextBreakdown: ContextBreakdownSnapshot | null;
  readonly onRefreshModels?: () => void;
  readonly onCompactSession?: () => void;
}

export function QuotaVialPopover({
  open,
  onToggle,
  onClose,
  contextUsed,
  contextWindow,
  cacheHitPct,
  estCostUsd,
  messageCount,
  isStreaming,
  hasPendingApproval = false,
  compactionStatus = null,
  activeGroupLabel,
  enabledEndpoints,
  latestRouteTrace,
  liveStreamSpeed,
  contextBreakdown,
  onRefreshModels,
  onCompactSession,
}: QuotaVialPopoverProps) {
  const { t, locale } = useI18n();
  const isZh = locale.startsWith("zh");
  const [hoveredSlice, setHoveredSlice] = useState<"system" | "messages" | "tools" | null>(null);

  const safeWindow = Math.max(1, contextWindow);
  const rawPct = (contextUsed / safeWindow) * 100;
  const displayPct = contextUsed > 0 ? Math.min(100, Math.max(1, Math.round(rawPct))) : 0;
  const exactPctLabel =
    rawPct > 0 && rawPct < 10 ? `${rawPct.toFixed(1)}%` : `${displayPct}%`;
  const pressure: "normal" | "warn" | "danger" =
    displayPct >= 90 ? "danger" : displayPct >= 75 ? "warn" : "normal";

  // Circular SVG progress ring metrics (14x14 minimal ring)
  const ringRadius = 5;
  const ringCirc = 2 * Math.PI * ringRadius;
  const ringDash = contextUsed > 0 ? (Math.min(100, Math.max(2, rawPct)) / 100) * ringCirc : 0;
  const ringStrokeClass =
    pressure === "danger"
      ? "text-zenshi-danger"
      : pressure === "warn"
        ? "text-zenshi-warning"
        : "text-zenshi-primary";

  // Prefer live in-flight streaming speed while generating, falling back to completed generation TPS
  const outTokens = latestRouteTrace?.usage?.outputTokens ?? 0;
  const traceTotalSec =
    latestRouteTrace?.durationMs && latestRouteTrace.durationMs > 0
      ? latestRouteTrace.durationMs / 1000
      : 0;
  const traceRawGenSec =
    traceTotalSec > 0
      ? Math.max(0, traceTotalSec - (latestRouteTrace?.ttftMs ?? 0) / 1000)
      : 0;
  // Guard against sub-500ms buffered bursts inflating decode TPS (e.g. 46 tok / 0.05s = 920 tok/s).
  const traceTpsNum =
    latestRouteTrace?.status === "complete" && outTokens > 0 && traceTotalSec > 0
      ? traceRawGenSec >= 0.5 && traceRawGenSec >= traceTotalSec * 0.05
        ? outTokens / traceRawGenSec
        : traceTotalSec >= 0.5
          ? outTokens / traceTotalSec
          : null
      : null;

  const activeTpsNum = isStreaming
    ? (liveStreamSpeed?.tps ?? null)
    : (liveStreamSpeed?.tps ?? traceTpsNum);
  const smoothedTps = useSmoothRate(activeTpsNum);
  const liveTps =
    smoothedTps !== null && Number.isFinite(smoothedTps) && smoothedTps > 0
      ? smoothedTps.toFixed(1)
      : null;

  const activeTtftMs = isStreaming
    ? (liveStreamSpeed?.ttftMs ?? null)
    : (latestRouteTrace?.ttftMs ?? liveStreamSpeed?.ttftMs ?? null);
  const ttftSec =
    activeTtftMs !== null && Number.isFinite(activeTtftMs) && activeTtftMs > 0
      ? (activeTtftMs / 1000).toFixed(2)
      : null;

  const matchedTraceEp = latestRouteTrace?.targetNode
    ? enabledEndpoints.find((e) => e.id === latestRouteTrace.targetNode)
    : undefined;
  const targetModel = latestRouteTrace?.targetModel ?? matchedTraceEp?.model;
  const targetLabel = matchedTraceEp?.model === targetModel && matchedTraceEp?.label
    ? matchedTraceEp.label
    : latestRouteTrace?.targetNode;
  const routedModelDisplay = targetModel && targetLabel && targetModel !== targetLabel
    ? `${targetModel} · ${targetLabel}`
    : targetModel ?? targetLabel;
  const routeReason = latestRouteTrace?.reason;
  const reasonLabel = describeRouteSwitch(latestRouteTrace, isZh) ??
    (routeReason === "direct:endpoint_id" ? (isZh ? "指定节点" : "Pinned endpoint") : latestRouteTrace?.strategy);

  // ONLY show 5h subscription quota pools when real OAuth subscription endpoints exist
  const subscriptionEndpoints = enabledEndpoints.filter(
    (ep) => ep.billing === "subscription" && typeof ep.quotaUsedPct === "number",
  );
  const primarySubEp = subscriptionEndpoints[0];
  const primarySubRem = primarySubEp
    ? Math.max(0, 100 - (primarySubEp.quotaUsedPct ?? 0))
    : null;

  const sysTok = contextBreakdown?.systemTokens ?? 0;
  const toolAndMemTok =
    (contextBreakdown?.toolTokens ?? 0) + (contextBreakdown?.memoryTokens ?? 0);
  const msgTok = contextBreakdown?.messageTokens ?? contextUsed;
  const sysPct = Math.min(100, (sysTok / safeWindow) * 100);
  const msgPct = Math.min(100, (msgTok / safeWindow) * 100);
  const toolPct = Math.min(100, (toolAndMemTok / safeWindow) * 100);

  return (
    <div className="relative">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        title={t("composer.contextTitle")}
        data-testid="composer-context-vial-trigger"
        className="inline-flex h-7 items-center gap-2.5 rounded-md px-2 font-mono text-[11px] tabular-nums text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
      >
        {primarySubRem !== null ? (
          <span className="hidden items-center gap-1 sm:inline-flex">
            <span>5h</span>
            <span
              className={
                primarySubRem <= 15
                  ? "font-semibold text-zenshi-danger"
                  : primarySubRem <= 35
                    ? "font-semibold text-zenshi-warning"
                    : "font-semibold text-zenshi-fg-secondary"
              }
            >
              {primarySubRem}%
            </span>
          </span>
        ) : null}

        {liveTps ? (
          <span
            data-testid="composer-live-tps"
            className={`inline-flex items-center justify-end gap-1 whitespace-nowrap ${
              isStreaming
                ? "font-medium text-zenshi-fg"
                : "text-zenshi-fg-secondary"
            }`}
          >
            <span className="inline-block min-w-[5.2ch] text-right tabular-nums">
              {liveTps}
            </span>
            <span className="text-zenshi-muted">tok/s</span>
          </span>
        ) : isStreaming ? (
          <span
            data-testid="composer-live-tps-pending"
            className="text-zenshi-muted"
          >
            … tok/s
          </span>
        ) : null}

        {cacheHitPct > 0 ? (
          <span className="hidden whitespace-nowrap text-zenshi-muted sm:inline">
            {isZh ? `缓存 ${cacheHitPct}%` : `KV ${cacheHitPct}%`}
          </span>
        ) : null}

        {/* Minimal Circular Progress Ring + Percentage (Zero Capsule) */}
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <svg
            viewBox="0 0 14 14"
            className="h-3.5 w-3.5 shrink-0"
            aria-hidden="true"
            data-testid="composer-context-ring"
          >
            <circle
              cx="7"
              cy="7"
              r={ringRadius}
              fill="none"
              stroke="currentColor"
              strokeOpacity="0.2"
              strokeWidth="1.75"
              className="text-zenshi-fg"
            />
            {ringDash > 0 ? (
              <circle
                cx="7"
                cy="7"
                r={ringRadius}
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeDasharray={`${ringDash.toFixed(2)} ${ringCirc.toFixed(2)}`}
                transform="rotate(-90 7 7)"
                className={`${ringStrokeClass} transition-[stroke-dasharray] duration-300 ease-out motion-reduce:transition-none`}
              />
            ) : null}
          </svg>
          <span className="text-zenshi-fg-secondary">
            {contextUsed > 0 ? `${displayPct}%` : formatShortTok(safeWindow)}
          </span>
        </span>
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label={t("composer.contextTitle")}
          data-testid="composer-context-vial-popover"
          className="absolute right-0 bottom-full z-30 mb-2 w-[min(19.5rem,calc(100vw-2rem))] rounded-2xl border border-zenshi-border-strong bg-zenshi-card p-2.5 text-xs"
          style={{ boxShadow: "var(--zenshi-shadow-md)" }}
        >
          <div className="space-y-3">
            {/* 1. Header: Usage Ratio + Close */}
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-zenshi-fg">
                    {isZh ? "上下文用量" : "Context window"}
                  </span>
                  <span className="font-mono text-[11px] tabular-nums text-zenshi-muted">
                    {exactPctLabel}
                  </span>
                </div>
                <div className="mt-0.5 truncate font-mono text-[11px] text-zenshi-muted" title={activeGroupLabel}>
                  {isZh ? "已选" : "Selected"} · {activeGroupLabel}
                </div>
                {routedModelDisplay && latestRouteTrace && (
                  <div className="mt-0.5 text-[11px] text-zenshi-muted" data-testid="composer-route-target">
                    <div className="truncate" title={routedModelDisplay}>
                      {latestRouteTrace.status === "complete"
                        ? (isZh ? "上次响应" : "Last response")
                        : latestRouteTrace.status === "error"
                          ? (isZh ? "上次尝试" : "Last attempt")
                          : (isZh ? "正在请求" : "Requesting")} · {routedModelDisplay}
                    </div>
                    {reasonLabel && <div className="truncate" title={reasonLabel}>{reasonLabel}</div>}
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close context breakdown"
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>

            {/* 2. Horizontal Segmented Stacked Bar */}
            <div className="space-y-1.5">
              <div
                aria-hidden="true"
                className="flex h-2 w-full overflow-hidden rounded-full bg-[var(--zenshi-fill-subtle)]"
              >
                {sysPct > 0 ? (
                  <div
                    className={`h-full bg-zenshi-primary transition-all duration-300 motion-reduce:transition-none ${
                      hoveredSlice && hoveredSlice !== "system" ? "opacity-35" : ""
                    }`}
                    style={{ width: `${Math.max(1.2, sysPct)}%` }}
                  />
                ) : null}
                {msgPct > 0 ? (
                  <div
                    className={`h-full bg-zenshi-success transition-all duration-300 motion-reduce:transition-none ${
                      hoveredSlice && hoveredSlice !== "messages" ? "opacity-35" : ""
                    }`}
                    style={{ width: `${Math.max(1.2, msgPct)}%` }}
                  />
                ) : null}
                {toolPct > 0 ? (
                  <div
                    className={`h-full bg-zenshi-warning transition-all duration-300 motion-reduce:transition-none ${
                      hoveredSlice && hoveredSlice !== "tools" ? "opacity-35" : ""
                    }`}
                    style={{ width: `${Math.max(1.2, toolPct)}%` }}
                  />
                ) : null}
              </div>

              <div className="flex items-center justify-between font-mono text-[11px] tabular-nums text-zenshi-muted">
                <span>
                  {formatShortTok(contextBreakdown?.totalTokens ?? contextUsed)}{" "}
                  {isZh ? "已用" : "used"}
                </span>
                <span>{formatShortTok(safeWindow)}</span>
              </div>
            </div>

            {/* 3. Breakdown Legend Rows */}
            <div className="space-y-1 border-t border-zenshi-border pt-2 font-mono text-[11px] tabular-nums">
              <div
                onMouseEnter={() => setHoveredSlice("system")}
                onMouseLeave={() => setHoveredSlice(null)}
                className={`flex items-center justify-between rounded-md px-1 py-0.5 transition-opacity duration-150 ${
                  hoveredSlice && hoveredSlice !== "system" ? "opacity-50" : ""
                }`}
              >
                <span className="inline-flex items-center gap-1.5 font-sans text-zenshi-fg-secondary">
                  <span className="h-2 w-2 rounded-full bg-zenshi-primary" />
                  <span>{t("composer.contextSystem")}</span>
                </span>
                <span className="text-zenshi-fg">{formatShortTok(sysTok)}</span>
              </div>

              <div
                onMouseEnter={() => setHoveredSlice("messages")}
                onMouseLeave={() => setHoveredSlice(null)}
                className={`flex items-center justify-between rounded-md px-1 py-0.5 transition-opacity duration-150 ${
                  hoveredSlice && hoveredSlice !== "messages" ? "opacity-50" : ""
                }`}
              >
                <span className="inline-flex items-center gap-1.5 font-sans text-zenshi-fg-secondary">
                  <span className="h-2 w-2 rounded-full bg-zenshi-success" />
                  <span>
                    {t("composer.contextMessages", {
                      count: contextBreakdown?.messageCount ?? messageCount,
                    })}
                  </span>
                </span>
                <span className="text-zenshi-fg">{formatShortTok(msgTok)}</span>
              </div>

              <div
                onMouseEnter={() => setHoveredSlice("tools")}
                onMouseLeave={() => setHoveredSlice(null)}
                className={`flex items-center justify-between rounded-md px-1 py-0.5 transition-opacity duration-150 ${
                  hoveredSlice && hoveredSlice !== "tools" ? "opacity-50" : ""
                }`}
              >
                <span className="inline-flex items-center gap-1.5 font-sans text-zenshi-fg-secondary">
                  <span className="h-2 w-2 rounded-full bg-zenshi-warning" />
                  <span>
                    {t("composer.contextTools", {
                      count: contextBreakdown?.toolCount ?? 0,
                    })}
                  </span>
                </span>
                <span className="text-zenshi-fg">{formatShortTok(toolAndMemTok)}</span>
              </div>
            </div>

            {/* 4. Subtle 3-Column Metrics Strip */}
            <div
              data-testid="vial-kpi-strip"
              className="grid grid-cols-3 divide-x divide-zenshi-border border-t border-zenshi-border pt-2 font-mono tabular-nums"
            >
              <div className="pr-2">
                <div className="font-sans text-[11px] text-zenshi-muted">
                  {isZh ? "速率" : "Speed"}
                </div>
                <div className="mt-0.5 truncate text-xs font-medium text-zenshi-fg">
                  {liveTps ? `${liveTps}` : isStreaming ? "…" : "—"}
                  {liveTps ? (
                    <span className="ml-0.5 text-[11px] font-normal text-zenshi-muted">
                      t/s
                    </span>
                  ) : null}
                </div>
              </div>

              <div className="px-2">
                <div className="font-sans text-[11px] text-zenshi-muted">
                  {isZh ? "首字" : "TTFT"}
                </div>
                <div className="mt-0.5 truncate text-xs font-medium text-zenshi-fg">
                  {ttftSec ? `${ttftSec}s` : isStreaming ? "…" : "—"}
                </div>
              </div>

              <div className="pl-2">
                <div className="font-sans text-[11px] text-zenshi-muted">
                  {isZh ? "缓存" : "Cache"}
                </div>
                <div className="mt-0.5 truncate text-xs font-medium text-zenshi-fg">
                  {cacheHitPct > 0
                    ? `${cacheHitPct}%`
                    : estCostUsd > 0
                      ? `$${estCostUsd.toFixed(3)}`
                      : "—"}
                </div>
              </div>
            </div>

            {/* 5. Subscription 5h Quota Pools — strictly hidden for PAYG API-key models */}
            {subscriptionEndpoints.length > 0 ? (
              <div
                data-testid="vial-subscription-quotas"
                className="space-y-1.5 border-t border-zenshi-border pt-2"
              >
                <div className="flex items-center justify-between text-[11px] text-zenshi-muted">
                  <span>{isZh ? "5h 订阅配额" : "5h Subscription Quotas"}</span>
                  {onRefreshModels ? (
                    <button
                      type="button"
                      onClick={() => onRefreshModels()}
                      aria-label="Refresh model quotas"
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                    >
                      <RefreshCw className="h-3 w-3" aria-hidden="true" />
                    </button>
                  ) : null}
                </div>

                {subscriptionEndpoints.slice(0, 3).map((ep) => {
                  const rem = Math.max(0, 100 - (ep.quotaUsedPct ?? 0));
                  return (
                    <div key={ep.id} className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="inline-flex min-w-0 items-center gap-1.5 text-zenshi-fg-secondary">
                          <ModelBrandIcon
                            model={ep.model}
                            label={ep.label}
                            baseUrl={ep.baseUrl}
                            className="h-3.5 w-3.5 shrink-0"
                          />
                          <span className="truncate">{ep.label || ep.model}</span>
                        </span>
                        <span className="shrink-0 font-mono tabular-nums text-zenshi-muted">
                          {rem}%
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--zenshi-fill-subtle)]">
                        <div
                          className={`h-full rounded-full transition-all duration-200 motion-reduce:transition-none ${
                            rem <= 15
                              ? "bg-zenshi-danger"
                              : rem <= 35
                                ? "bg-zenshi-warning"
                                : "bg-zenshi-primary"
                          }`}
                          style={{ width: `${Math.max(6, rem)}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : null}

            {compactionStatus?.recentlyCompacted ? (
              <div
                data-testid="context-recently-compacted"
                className="border-t border-zenshi-border pt-2 text-center text-[11px] text-zenshi-muted"
              >
                {isZh ? "自上次回复后已压缩" : "Compacted since last response"}
              </div>
            ) : null}

            {onCompactSession && messageCount > 0 ? (() => {
              const blockReason = getCompactionBlockReason({
                isStreaming,
                hasPendingApproval,
                compactionPhase: compactionStatus?.phase,
                isZh,
              });
              const isDisabled = Boolean(blockReason);
              return (
                <div className="space-y-1">
                  <button
                    type="button"
                    data-testid="composer-compact-btn"
                    disabled={isDisabled}
                    aria-disabled={isDisabled}
                    title={blockReason ?? undefined}
                    onClick={() => {
                      if (isDisabled) return;
                      onClose();
                      onCompactSession();
                    }}
                    className="h-7 w-full rounded-md border border-zenshi-border bg-[var(--zenshi-fill-subtle)] text-center text-xs font-medium text-zenshi-fg outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-[var(--zenshi-fill-subtle)] motion-reduce:transition-none"
                  >
                    {t("composer.compact")}
                  </button>
                  {blockReason ? (
                    <p
                      data-testid="composer-compact-blocked-hint"
                      className="text-center text-[11px] text-zenshi-muted"
                    >
                      {blockReason}
                    </p>
                  ) : null}
                </div>
              );
            })() : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
