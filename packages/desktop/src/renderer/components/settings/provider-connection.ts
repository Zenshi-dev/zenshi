import type {
  ModelEndpointConfig,
  ProviderConnectionSettings,
  ProviderKeyEntry,
} from "../../../shared/contracts.js";

import type { ProviderDefaults } from "../../../shared/provider-defaults.js";
export { providerDefaults, type ProviderDefaults } from "../../../shared/provider-defaults.js";

export function modelOverride(ep: ModelEndpointConfig, defaults: ProviderDefaults): number | undefined {
  return ep.modelMaxConcurrency ?? (ep.maxConcurrency !== defaults.maxConcurrency ? ep.maxConcurrency : undefined);
}

export function withConcurrency(
  ep: ModelEndpointConfig,
  providerMaxConcurrency: number | undefined,
  modelMaxConcurrency: number | undefined,
): ModelEndpointConfig {
  const { providerMaxConcurrency: _old, modelMaxConcurrency: _model, maxConcurrency: _limit, ...rest } = ep;
  const maxConcurrency = modelMaxConcurrency ?? providerMaxConcurrency;
  return {
    ...rest,
    ...(providerMaxConcurrency !== undefined ? { providerMaxConcurrency } : {}),
    ...(modelMaxConcurrency !== undefined ? { modelMaxConcurrency } : {}),
    ...(maxConcurrency !== undefined ? { maxConcurrency } : {}),
  };
}

export type ConnectionPatch = ProviderConnectionSettings & Pick<ModelEndpointConfig, "authMode">;
export type KeyConnectionPatch = ConnectionPatch & Pick<ProviderKeyEntry, "allowedModels">;

/** Editing a single checkbox always creates a fixed list, even when every current ID is checked. */
export function toggleAllowedModel(
  models: readonly string[],
  allowed: readonly string[] | undefined,
  id: string,
): string[] {
  const selected = new Set(allowed ?? models);
  if (!selected.delete(id)) selected.add(id);
  return [...selected];
}

export function patchConnection<T extends ProviderKeyEntry | ModelEndpointConfig>(
  target: T,
  patch: KeyConnectionPatch,
): T {
  const next = { ...target, ...patch };
  for (const field of Object.keys(patch) as (keyof KeyConnectionPatch)[]) {
    if (patch[field] === undefined || (field === "headers" && !Object.keys(patch.headers ?? {}).length)) {
      Reflect.deleteProperty(next, field);
    }
  }
  return next;
}

export function patchProvider(
  ep: ModelEndpointConfig,
  defaults: ProviderDefaults,
  patch: ConnectionPatch,
): ModelEndpointConfig {
  const updated = patchConnection(ep, patch);
  return "maxConcurrency" in patch
    ? withConcurrency(updated, patch.maxConcurrency, modelOverride(ep, defaults))
    : updated;
}

export function putHeader(
  headers: ProviderConnectionSettings["headers"],
  name: string,
  value: string,
): Record<string, string> {
  const next = { ...headers };
  for (const key of Object.keys(next)) {
    if (key.toLowerCase() === name.toLowerCase()) delete next[key];
  }
  return { ...next, [name]: value };
}

export function maskApiKey(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 8) return "••••••••";
  return `${trimmed.slice(0, 4)}••••••${trimmed.slice(-4)}`;
}

// A mask is a display hint, not an identifier. Distinct accounts may have identical masks.
export function providerKeyPool(peers: readonly ModelEndpointConfig[], newKey = ""): ProviderKeyEntry[] {
  const entries = new Map<string, ProviderKeyEntry>();
  const legacy = new Set<string>();
  for (const ep of peers) {
    if (ep.apiKeyEntries?.length) {
      for (const entry of ep.apiKeyEntries) {
        if (entries.has(entry.id)) continue;
        const mask = entry.keyMasked || maskApiKey(entry.key ?? "");
        if (mask) entries.set(entry.id, { ...entry, keyMasked: mask });
      }
    } else {
      for (const raw of [ep.apiKey || ep.apiKeyMasked, ...(ep.apiKeys ?? [])]) {
        if (raw?.trim()) legacy.add(raw.trim());
      }
    }
  }
  const pool = Array.from(entries.values());
  for (const key of legacy) {
    const mask = key.includes("••••") ? key : maskApiKey(key);
    if (pool.some((entry) => entry.key === key ||
      ((!entry.key || entry.key.includes("••••") || key.includes("••••")) && entry.keyMasked === mask))) continue;
    pool.push({ id: `k-legacy-${pool.length}`, key, keyMasked: mask, enabled: true });
  }
  if (newKey && !pool.some((entry) => entry.key === newKey)) {
    pool.push({
      id: `k-${Math.random().toString(36).slice(2, 10)}`,
      key: newKey,
      keyMasked: maskApiKey(newKey),
      enabled: true,
    });
  }
  if (pool.length && !pool.some((entry) => entry.isPrimary)) {
    const idx = Math.max(0, pool.findIndex((entry) => entry.enabled !== false));
    pool[idx] = { ...pool[idx]!, isPrimary: true };
  }
  return pool;
}
