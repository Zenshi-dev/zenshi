import type { ModelEndpointConfig, ProviderKeyEntry, RoutingPoolConfig } from "../../../shared/contracts.js";
import { isRoutingPaused } from "../../../shared/provider-defaults.js";
import { resolveProviderKey } from "../../lib/model-grouping.js";
import { providerKeyPool } from "./provider-connection.js";

const minute = 60_000;

export function pauseDeadline(duration: number | "tomorrow" | "manual", now = Date.now()): number | undefined {
  if (duration === "manual") return -1;
  if (duration === "tomorrow") {
    const tomorrow = new Date(now);
    return tomorrow.setHours(24, 0, 0, 0);
  }
  const until = now + duration * minute;
  return Number.isSafeInteger(duration) && duration > 0 && Number.isFinite(new Date(until).getTime())
    ? until : undefined;
}

// Wake at the next change in the rounded-up minute count, including exact expiry.
export function nextPauseTick(deadlines: readonly (number | undefined)[], now: number): number | undefined {
  let next = Infinity;
  for (const until of deadlines) {
    if (until && until > now && isRoutingPaused(until, now)) {
      next = Math.min(next, until - ((Math.ceil((until - now) / minute) - 1) * minute));
    }
  }
  return Number.isFinite(next) ? next : undefined;
}

export function pauseRemaining(until: number, now: number, zh: boolean, compact = false): string {
  if (!isRoutingPaused(until, now)) return "";
  if (until === -1) return zh ? "手动恢复" : "Manual";
  const minutes = Math.ceil((until - now) / minute);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (zh) {
    const time = hours ? `${hours} 小时${rest ? ` ${rest} 分` : ""}` : `${minutes} 分钟`;
    return compact ? time : `剩余 ${time}`;
  }
  const time = hours ? `${hours}h${rest ? ` ${rest}m` : ""}` : `${minutes}m`;
  return compact ? time : `${time} left`;
}

export function keyPauseSummary(entries: readonly ProviderKeyEntry[], now: number, zh: boolean, compact = false): string {
  const paused = entries.filter((key) => isRoutingPaused(key.pausedUntil, now));
  if (!paused.length) return "";
  const allPaused = entries.every((key) => key.enabled === false || isRoutingPaused(key.pausedUntil, now));
  const label = zh
    ? compact ? (allPaused ? "密钥全暂停" : `暂停 ${paused.length} 把密钥`) : (allPaused ? "全部 Key 已暂停" : `${paused.length} 个 Key 已暂停`)
    : allPaused ? "All keys paused" : `${paused.length} ${paused.length === 1 ? "key" : "keys"} paused`;
  const deadlines = paused.map((key) => key.pausedUntil!).filter((until) => until > 0);
  if (!deadlines.length) return label;
  const next = Math.min(...deadlines);
  if (paused.every((key) => key.pausedUntil === next)) return `${label} · ${pauseRemaining(next, now, zh, compact)}`;
  return `${label} · ${zh ? "最早" : "Next"} ${new Date(next).toLocaleTimeString(zh ? "zh-CN" : "en-US", { hour: "2-digit", minute: "2-digit" })}`;
}

// Only the connection pause and the master switch apply to a newly added model.
// A model disabled on its own is never the template for another model's enabled flag.
export function newModelAvailability(peers: readonly ModelEndpointConfig[], now = Date.now()) {
  const pausedUntil = peers.find((ep) => isRoutingPaused(ep.pausedUntil, now))?.pausedUntil;
  const switchedOff = peers.some((ep) => ep.enabledBeforeProviderDisable !== undefined) && !peers.some((ep) => ep.enabled);
  return {
    enabled: !switchedOff,
    ...(switchedOff ? { enabledBeforeProviderDisable: true } : {}),
    ...(pausedUntil !== undefined ? { pausedUntil } : {}),
  };
}

export function setProviderEnabled(routing: RoutingPoolConfig, group: string, enabled: boolean): RoutingPoolConfig {
  const endpoints = routing.endpoints.map((ep) => {
    if (resolveProviderKey(ep) !== group) return ep;
    const { enabledBeforeProviderDisable, ...rest } = ep;
    if (!enabled) return { ...rest, enabled: false, enabledBeforeProviderDisable: enabledBeforeProviderDisable ?? ep.enabled };
    // A legacy provider switched off before snapshots existed can still be switched on.
    return { ...rest, enabled: enabledBeforeProviderDisable ?? true };
  });
  return { ...routing, endpoints };
}

export function toggleModelEnabled(ep: ModelEndpointConfig): ModelEndpointConfig {
  const { enabledBeforeProviderDisable: _saved, ...rest } = ep;
  return { ...rest, enabled: !ep.enabled };
}

// Omitted IDs mean the whole connection. An empty selection must never pause the provider.
export function setRoutingPause(
  routing: RoutingPoolConfig, group: string, pausedUntil: number, keyIds?: readonly string[],
): RoutingPoolConfig {
  const selected = keyIds && new Set(keyIds);
  if (selected?.size === 0) return routing;
  let legacyPool: readonly ProviderKeyEntry[] | undefined;
  const endpoints = routing.endpoints.map((ep) => {
    if (resolveProviderKey(ep) !== group) return ep;
    if (!selected) return { ...ep, pausedUntil };
    // Keep endpoint-local restrictions and key membership. Only legacy endpoints lack IDs.
    let entries = ep.apiKeyEntries;
    if (!entries?.length) {
      legacyPool ??= providerKeyPool(routing.endpoints.filter((peer) => resolveProviderKey(peer) === group));
      entries = providerKeyPool([ep]).map((key) => {
        const shared = legacyPool?.find((item) => item.key === key.key);
        return shared ? { ...key, id: shared.id } : key;
      });
    }
    if (!entries.some((key) => selected.has(key.id))) return ep;
    const apiKeyEntries = entries.map((key) => selected.has(key.id) ? { ...key, pausedUntil } : key);
    return { ...ep, apiKeyEntries };
  });
  return { ...routing, endpoints };
}
