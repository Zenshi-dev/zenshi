import { useEffect, useMemo, useReducer } from "react";
import type { ModelEndpointConfig } from "../../../shared/contracts.js";
import { isRoutingPaused, keyAllowsModel, resolveWireModel } from "../../../shared/provider-defaults.js";

/** Render against the same upstream model and eligible keys as the router. */
export function routePause(endpoint: ModelEndpointConfig, now: number): "provider" | "keys" | undefined {
  if (!endpoint.enabled || endpoint.health === "disabled") return;
  if (isRoutingPaused(endpoint.pausedUntil, now)) return "provider";
  const model = resolveWireModel(endpoint);
  const eligible = endpoint.apiKeyEntries?.filter((entry) => entry.enabled !== false && keyAllowsModel(entry, model));
  if (eligible?.length && eligible.every((entry) => isRoutingPaused(entry.pausedUntil, now))) return "keys";
  return;
}

/** The canvas needs to redraw on expiry only. Countdown updates are local to the key rows. */
export function useRoutePauses(endpoints: readonly ModelEndpointConfig[]) {
  const [revision, refresh] = useReducer((n: number) => n + 1, 0);
  const snapshot = useMemo(() => {
    const now = Date.now();
    const paused = new Map<string, "provider" | "keys">();
    let wakeAt = Infinity;
    for (const endpoint of endpoints) {
      const state = routePause(endpoint, now);
      if (!state) continue;
      paused.set(endpoint.id, state);
      const deadlines = state === "provider" ? [endpoint.pausedUntil] : endpoint.apiKeyEntries?.map((k) => k.pausedUntil);
      for (const deadline of deadlines ?? []) {
        if (deadline && deadline > now) wakeAt = Math.min(wakeAt, deadline);
      }
    }
    return { paused, wakeAt };
  }, [endpoints, revision]);
  useEffect(() => {
    if (!Number.isFinite(snapshot.wakeAt)) return;
    const timer = window.setTimeout(refresh, Math.max(0, Math.min(2_147_483_647, snapshot.wakeAt - Date.now())));
    window.addEventListener("focus", refresh);
    return () => { window.clearTimeout(timer); window.removeEventListener("focus", refresh); };
  }, [snapshot]);
  return snapshot.paused;
}
