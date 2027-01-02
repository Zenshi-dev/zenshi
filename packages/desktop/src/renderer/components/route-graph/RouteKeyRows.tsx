import React, { useEffect, useReducer, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { ModelEndpointConfig } from "../../../shared/contracts.js";
import { isRoutingPaused, keyAllowsModel, resolveWireModel } from "../../../shared/provider-defaults.js";
import type { ZenshiDesktopClient } from "../../lib/client.js";
import { useI18n } from "../../lib/i18n.js";

/** Each endpoint observes its own pool. Countdown ticks never rerender the canvas. */
export const RouteKeyRows = React.memo(function RouteKeyRows({ endpoint, client }: {
  readonly endpoint: ModelEndpointConfig;
  readonly client?: ZenshiDesktopClient;
}): React.ReactElement | null {
  const isZh = useI18n().locale.startsWith("zh");
  const entries = endpoint.apiKeyEntries;
  const [collapsed, setCollapsed] = useState(false);
  const [, refresh] = useReducer((v: number) => v + 1, 0);
  useEffect(() => {
    if (!client || !entries?.length) return;
    const ids = new Set(entries.map((entry) => entry.id));
    const offActivity = client.on("route:key-activity", (activity) => {
      if (ids.has(activity.keyId)) refresh();
    });
    const offStatus = client.on("sidecar:status", (value) => {
      if (value.state !== "ready") refresh();
    });
    refresh(); // Include an update delivered between render and subscription.
    return () => { offActivity(); offStatus(); };
  }, [client, entries]);

  const now = Date.now();
  const model = resolveWireModel(endpoint);
  const providerPaused = isRoutingPaused(endpoint.pausedUntil, now);
  const rows = entries?.map((entry) => {
    const excluded = !keyAllowsModel(entry, model);
    const disabled = excluded || entry.enabled === false || !endpoint.enabled || endpoint.health === "disabled";
    const paused = !disabled && (providerPaused || isRoutingPaused(entry.pausedUntil, now));
    const activity = disabled ? undefined : client?.getRouteKeyActivity(entry.id, endpoint.id);
    const seconds = disabled || paused ? 0 : Math.max(0, Math.ceil(((activity?.cooldownUntil ?? 0) - now) / 1000));
    const inflight = disabled ? 0 : activity?.endpointInflight ?? 0;
    return { entry, activity, disabled, excluded, paused, seconds, inflight };
  });
  const countdown = !collapsed && rows?.some((row) => row.seconds > 0);
  const deadlines = [endpoint.pausedUntil, ...(entries?.map((e) => e.pausedUntil) ?? [])];
  const nextExpiry = deadlines.reduce<number>((next, until) => until && until > now ? Math.min(next, until) : next, Infinity);
  const pauseDelay = Number.isFinite(nextExpiry) ? Math.min(2_147_483_647, Math.max(0, nextExpiry - now)) : undefined;
  useEffect(() => {
    if (pauseDelay === undefined) return;
    const timer = window.setTimeout(refresh, pauseDelay);
    window.addEventListener("focus", refresh);
    return () => { window.clearTimeout(timer); window.removeEventListener("focus", refresh); };
  }, [nextExpiry, pauseDelay]);
  useEffect(() => {
    if (!countdown) return;
    const timer = window.setInterval(refresh, 1000);
    return () => window.clearInterval(timer);
  }, [countdown]);

  const count = rows?.filter((row) => !row.disabled && !row.paused).length ?? endpoint.apiKeys?.length ?? 0;
  const pausedCount = rows?.filter((row) => row.paused).length ?? 0;
  const mode = endpoint.keySelectionMode === "sticky-primary" ? (isZh ? "首选优先" : "primary") : (isZh ? "轮询" : "RR");
  const summary = providerPaused || (pausedCount && !count)
    ? `${rows?.length ?? 0} ${rows?.length === 1 ? "Key" : "Keys"}`
    : `${count} ${count === 1 ? "Key" : "Keys"}${count > 1 ? ` · ${mode}` : ""}` +
      (pausedCount ? (isZh ? ` · ${pausedCount} 已暂停` : ` · ${pausedCount} paused`) : "");
  if (!rows?.length) {
    // Legacy configs without stable IDs can show a count only.
    return count > 1 ? <span className="text-[11px] text-zenshi-muted">{summary}</span> : null;
  }
  const busy = rows.reduce((total, row) => total + row.inflight, 0);
  const Chevron = collapsed ? ChevronRight : ChevronDown;
  return (
    <div className="ml-2 border-l border-zenshi-border pl-1.5 text-[11px] tabular-nums">
      <button type="button" data-testid="route-node-keypool-badge" aria-expanded={!collapsed}
        onClick={() => setCollapsed((prev) => !prev)}
        className="flex min-h-6 w-full items-center gap-1 rounded-sm px-1 text-zenshi-muted outline-none hover:bg-[var(--zenshi-hover)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-zenshi-primary">
        <Chevron className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span className="truncate">{summary}</span>
        {collapsed && busy > 0 ? <span className="ml-auto text-zenshi-primary">{isZh ? "使用中" : "Active"} ×{busy}</span> : null}
      </button>
      {!collapsed ? (
        <ul className="space-y-0.5">
          {rows.map(({ entry, activity, disabled, excluded, paused, seconds, inflight }, index) => {
            const cooling = seconds > 0;
            const active = inflight > 0;
            const failed = !disabled && !paused && (activity?.lastErrorCode !== undefined || activity?.status === "error");
            const state = excluded ? "excluded" : disabled ? "disabled" : paused ? "paused" : cooling ? "cooldown" : active ? "active" : failed ? "error" : "idle";
            return (
              <li key={entry.id} data-testid="route-key-row" data-state={state}
                title={!disabled && activity ? `${isZh ? "此密钥所有模型并发" : "Across all models"}: ${activity.inflight}${entry.maxConcurrency ? ` / ${entry.maxConcurrency}` : ""}` : undefined}
                className={`flex min-h-6 flex-wrap items-center gap-x-1.5 rounded-sm px-1.5 py-0.5 ${
                  disabled || paused || cooling ? "bg-[var(--zenshi-fill-subtle)] text-zenshi-muted opacity-75"
                    : active ? "bg-[color-mix(in_srgb,var(--zenshi-primary)_12%,transparent)] font-medium text-zenshi-primary"
                    : "text-[var(--zenshi-fg-secondary)]"
                }`}>
                <span className="flex items-center gap-1">
                  <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
                  {`Key ${index + 1}`}
                </span>
                {!excluded && entry.isPrimary && rows.length > 1 ? <span>{isZh ? "首选" : "Primary"}</span> : null}
                <span className="ml-auto flex flex-wrap items-center justify-end gap-x-1.5">
                  {excluded ? (isZh ? "未允许此模型" : "Model excluded") : disabled ? (isZh ? "已禁用" : "Disabled") : null}
                  {paused ? <span>{isZh ? "已暂停" : "Paused"}</span> : null}
                  {active ? <span>{isZh ? "使用中" : "Active"} ×{inflight}</span> : null}
                  {failed ? <span className="font-mono text-zenshi-danger">{activity?.lastErrorCode ?? (isZh ? "错误" : "Error")}</span> : null}
                  {cooling ? <span>{isZh ? "冷却" : "Cooldown"} {seconds}s</span> : null}
                  {!disabled && !paused && !active && !cooling && !failed ? (
                    <span className="text-zenshi-muted">{isZh ? "空闲" : "Idle"}</span>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
});
