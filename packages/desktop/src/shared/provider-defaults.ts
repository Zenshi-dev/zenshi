import type { ModelEndpointConfig, ProviderConnectionSettings } from "./contracts.js";
export { isRoutingPaused, keyAllowsModel, noEligibleKeyMessage, resolveWireModel } from "../../../ai/src/router/key-model-access.js";

export type ProviderDefaults = ProviderConnectionSettings &
  Pick<ModelEndpointConfig, "authMode" | "keySelectionMode" | "providerMaxConcurrency">;

export function positiveLimit(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

// Display order must never select the provider's default or turn a model override into one.
export function providerDefaults(endpoints: readonly ModelEndpointConfig[]): ProviderDefaults {
  const peers = [...endpoints].sort((a, b) => a.id.localeCompare(b.id));
  const explicit = peers.map((ep) => positiveLimit(ep.providerMaxConcurrency)).find((v) => v !== undefined);
  const common = positiveLimit(peers[0]?.maxConcurrency);
  const legacy = peers.every((ep) => !positiveLimit(ep.modelMaxConcurrency) && positiveLimit(ep.maxConcurrency) === common);
  const limit = explicit ?? (legacy ? common : undefined);
  const defaults: ProviderDefaults = {
    authMode: peers.find((ep) => ep.authMode)?.authMode,
    keySelectionMode: peers.find((ep) => ep.keySelectionMode === "sticky-primary")?.keySelectionMode
      ?? peers.find((ep) => ep.keySelectionMode)?.keySelectionMode,
    proxyUrl: peers.find((ep) => ep.proxyUrl)?.proxyUrl,
    headers: peers.find((ep) => ep.headers && Object.keys(ep.headers).length)?.headers,
    requestsPerMinute: peers.find((ep) => ep.requestsPerMinute)?.requestsPerMinute,
    minIntervalMs: peers.find((ep) => ep.minIntervalMs)?.minIntervalMs,
    providerMaxConcurrency: limit,
    maxConcurrency: limit,
  };
  return Object.fromEntries(Object.entries(defaults).filter(([, value]) => value !== undefined));
}
