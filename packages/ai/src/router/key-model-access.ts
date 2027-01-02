import type { ApiKeyEntry, ModelEndpoint } from "./types.js";

/** -1 is a manual pause. A deadline becomes eligible at the exact expiry instant. */
export function isRoutingPaused(pausedUntil: number | undefined, now = Date.now()): boolean {
  return pausedUntil === -1 || (typeof pausedUntil === "number" && Number.isFinite(pausedUntil) && pausedUntil > 0 && pausedUntil > now);
}

/** Use the same upstream ID in the settings picker, route monitor and request body. */
export function resolveWireModel(endpoint: Pick<ModelEndpoint, "model" | "wireModel">): string {
  const raw = endpoint.wireModel?.trim();
  if (!raw) return endpoint.model;
  return raw.includes("*") ? raw.replace(/\*/g, endpoint.model) : raw;
}

/** Only an absent list includes future models. An explicit empty list grants no access. */
export function keyAllowsModel(entry: Pick<ApiKeyEntry, "allowedModels">, model: string): boolean {
  return entry.allowedModels === undefined ||
    (Array.isArray(entry.allowedModels) && entry.allowedModels.includes(model));
}

export function noEligibleKeyMessage(model: string): string {
  return `No enabled API key allows model "${model}". Check Allowed models in Settings > Models > Providers.`;
}
