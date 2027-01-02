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
  let legacyIndex = 0;
  for (const key of legacy) {
    const mask = key.includes("••••") ? key : maskApiKey(key);
    if (pool.some((entry) => entry.key === key ||
      ((!entry.key || entry.key.includes("••••") || key.includes("••••")) && entry.keyMasked === mask))) continue;
    while (entries.has(`k-legacy-${legacyIndex}`)) legacyIndex++;
    pool.push({ id: `k-legacy-${legacyIndex++}`, key, keyMasked: mask, enabled: true });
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

// The card shows a union of keys. Apply only the user's edits to each model's own list.
export function providerKeyEdits(before: readonly ProviderKeyEntry[], after: readonly ProviderKeyEntry[]) {
  const previous = new Map(before.map((key) => [key.id, key]));
  const edited = new Map(after.map((key) => [key.id, key]));
  const added = after.filter((key) => !previous.has(key.id));
  const primary = after.find((key) => key.isPrimary)?.id;
  const moved = primary && primary !== before.find((key) => key.isPrimary)?.id;
  return (ep: ModelEndpointConfig): readonly ProviderKeyEntry[] => {
    if (!ep.apiKeyEntries?.length && (ep.apiKey || ep.apiKeyMasked || ep.apiKeys?.length)) return after;
    const local = ep.apiKeyEntries ?? [];
    const setPrimary = moved && local.some((key) => key.id === primary);
    const entries: ProviderKeyEntry[] = [];
    for (const key of local) {
      const old = previous.get(key.id);
      const next = edited.get(key.id);
      if (old && !next) continue;
      const updated = { ...key };
      if (old && next && old.note !== next.note) {
        if (next.note) updated.note = next.note;
        else delete updated.note;
      }
      if (old && next && old.enabled !== next.enabled) updated.enabled = next.enabled;
      if (setPrimary) updated.isPrimary = key.id === primary;
      entries.push(updated);
    }
    return [...entries, ...added];
  };
}
