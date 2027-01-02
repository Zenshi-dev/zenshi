import type { ModelEndpointConfig, RouteKeyActivity } from "../shared/contracts.js";

/** Gate sidecar metadata against the live key catalog before broadcasting it. */
export function readRouteKeyActivity(
  raw: unknown,
  endpoints: readonly ModelEndpointConfig[],
): RouteKeyActivity | undefined {
  if (!raw || typeof raw !== "object") return;
  const { endpointId, keyId, inflight, status, cooldownUntil, lastErrorCode, timestamp } = raw as Partial<RouteKeyActivity>;
  if (typeof endpointId !== "string" || typeof keyId !== "string" || !keyId ||
      typeof inflight !== "number" || !Number.isSafeInteger(inflight) || inflight < 0 ||
      typeof cooldownUntil !== "number" || !Number.isFinite(cooldownUntil) || cooldownUntil < 0 ||
      typeof timestamp !== "number" || !Number.isFinite(timestamp) || timestamp < 0 ||
      (status !== "active" && status !== "idle" && status !== "cooldown" && status !== "error")) return;
  const ep = endpoints.find((item) => item.id === endpointId);
  if (!/^[\w.-]{1,128}$/.test(keyId) || !ep?.apiKeyEntries?.some((item) =>
    item.id === keyId && (!item.key || !keyId.includes(item.key)))) return;
  // Never forward an arbitrary error string or additional fields from a remote runtime.
  const code = /^[45]\d\d$/.test(String(lastErrorCode)) ? Number(lastErrorCode) : undefined;
  const { endpointInflight } = raw as Partial<RouteKeyActivity>;
  if (endpointInflight !== undefined && (!Number.isSafeInteger(endpointInflight) ||
      endpointInflight < 0 || endpointInflight > inflight)) return;
  return { endpointId, keyId, inflight, status, cooldownUntil, timestamp,
    ...(endpointInflight !== undefined ? { endpointInflight } : {}),
    ...(code !== undefined ? { lastErrorCode: code } : {}),
  };
}
