import crypto from "node:crypto";
import { providerGroupKey } from "../shared/routing-membership.js";
import { isRoutingPaused, keyAllowsModel, positiveLimit, providerDefaults, resolveWireModel, type ProviderDefaults } from "../shared/provider-defaults.js";
import type {
  ModelEndpointConfig,
  ProviderConnectionSettings as Connection,
  ProviderKeyEntry,
  RoutingPoolConfig,
} from "../shared/contracts.js";

const MASK = "••••••••";
const privateHeader = /auth|token|cookie|key|secret|password|credential|signature/i;

/** Only the five supported fields can leave a settings entry as connection overrides. */
export function connectionOverrides(source: Connection, saved?: Connection): Connection {
  const headers = new Map<string, [string, string]>();
  if (source.headers && typeof source.headers === "object" && !Array.isArray(source.headers)) {
    for (const [rawName, rawValue] of Object.entries(source.headers)) {
      const name = rawName.trim();
      const lower = name.toLowerCase();
      if (!/^[!#$%&'*+.^_`|~0-9a-z-]+$/i.test(name) || lower === "__proto__") continue;
      const value = rawValue === MASK
        ? Object.entries(saved?.headers ?? {}).find(([k]) => k.toLowerCase() === lower)?.[1]
        : rawValue;
      if (typeof value !== "string" || /[\x00-\x08\x0a-\x1f\x7f]/.test(value)) continue;
      headers.set(lower, [name, value.trim()]);
    }
  }
  let proxyUrl = typeof source.proxyUrl === "string" ? source.proxyUrl.trim() : undefined;
  if (proxyUrl === MASK) proxyUrl = saved?.proxyUrl;
  if (proxyUrl && proxyUrl !== "direct" &&
    (!/^https?:\/\//i.test(proxyUrl) || /[\r\n]/.test(proxyUrl) || !URL.canParse(proxyUrl))) {
    proxyUrl = undefined;
  }
  const maxConcurrency = positiveLimit(source.maxConcurrency);
  const requestsPerMinute = positiveLimit(source.requestsPerMinute);
  const minIntervalMs = positiveLimit(source.minIntervalMs);
  return {
    ...(headers.size ? { headers: Object.fromEntries(headers.values()) } : {}),
    ...(proxyUrl ? { proxyUrl } : {}),
    ...(maxConcurrency ? { maxConcurrency } : {}),
    ...(requestsPerMinute ? { requestsPerMinute } : {}),
    ...(minIntervalMs ? { minIntervalMs } : {}),
  };
}

function pauseValue(value: number | undefined): number | undefined {
  return value === -1 || value === 0 ? value : positiveLimit(value);
}

type KeyOverrides = Connection & Pick<ProviderKeyEntry, "allowedModels" | "pausedUntil">;

/** Never widen a malformed or empty explicit list into unrestricted access. */
export function keyOverrides(source: KeyOverrides, saved?: KeyOverrides): KeyOverrides {
  const pausedUntil = pauseValue(source.pausedUntil) ?? pauseValue(saved?.pausedUntil);
  const fields = { ...connectionOverrides(source, saved), ...(pausedUntil ? { pausedUntil } : {}) };
  if (source.allowedModels === undefined) return fields;
  const models = Array.isArray(source.allowedModels) ? source.allowedModels : [];
  const allowedModels = [...new Set(models.flatMap((id) =>
    typeof id === "string" && id.trim() ? [id.trim()] : []))];
  return { ...fields, allowedModels };
}

/** The vault is also used for gateway credentials supplied outside the API key. */
export function mapConnectionValues(
  source: Connection,
  map: (value: string, header?: string) => string | undefined,
): Connection {
  const headers = Object.entries(source.headers ?? {}).flatMap(([name, value]) => {
    const next = typeof value === "string" ? map(value, name) : undefined;
    return next === undefined ? [] : [[name, next]];
  });
  return {
    ...(source.headers ? { headers: Object.fromEntries(headers) } : {}),
    ...(typeof source.proxyUrl === "string" ? { proxyUrl: map(source.proxyUrl) } : {}),
  };
}

export function publicConnection(source: ProviderKeyEntry): Connection {
  return mapConnectionValues(source, (value, name) => {
    const sensitive = name ? privateHeader.test(name) : /@|\?|#/.test(value);
    return sensitive || (source.key && value.includes(source.key)) ? MASK : value;
  });
}

export { providerGroupKey };

/** New models and older clients can omit the field. A current explicit zero clears the saved pause. */
export function providerPauses(
  endpoints: readonly ModelEndpointConfig[],
  previous: readonly ModelEndpointConfig[] = [],
): Map<string, number> {
  const pauses = new Map<string, number>();
  for (const source of [endpoints, previous]) {
    for (const ep of source) {
      const pause = pauseValue(ep.pausedUntil);
      if (pause === undefined) continue;
      const group = providerGroupKey(ep.dialect, ep.baseUrl);
      if (!pauses.has(group)) pauses.set(group, pause);
    }
  }
  return pauses;
}

export function defaultsByProvider(endpoints: readonly ModelEndpointConfig[]): Map<string, ProviderDefaults> {
  const groups = new Map<string, ModelEndpointConfig[]>();
  for (const ep of endpoints) {
    const provider = providerGroupKey(ep.dialect, ep.baseUrl);
    const peers = groups.get(provider) ?? [];
    peers.push(ep);
    groups.set(provider, peers);
  }
  return new Map(Array.from(groups, ([provider, peers]) => [provider, providerDefaults(peers)]));
}

/** Infer legacy defaults from the complete provider, never from the first model's limit. */
export function normalizeProviderModels(endpoints: readonly ModelEndpointConfig[]): ModelEndpointConfig[] {
  const defaults = defaultsByProvider(endpoints);
  const ids = new Map<string, string>();
  const usedIds = new Set<string>();
  return endpoints.map((ep) => {
    const provider = providerGroupKey(ep.dialect, ep.baseUrl);
    const { modelMaxConcurrency, providerMaxConcurrency, maxConcurrency, apiKeyEntries, ...rest } = ep;
    const legacy = positiveLimit(maxConcurrency);
    const inherited = defaults.get(provider)?.providerMaxConcurrency;
    const override = positiveLimit(modelMaxConcurrency) ??
      (!positiveLimit(providerMaxConcurrency) && legacy !== inherited ? legacy : undefined);
    const effective = override ?? inherited;
    const entries = apiKeyEntries?.map((entry) => {
      const identity = `${provider}\0${entry.key}`;
      let id = ids.get(identity);
      if (!id) {
        const candidate = entry.id?.trim();
        id = candidate && /^[\w.-]{1,128}$/.test(candidate) && !candidate.includes(entry.key!) && !usedIds.has(candidate)
          ? candidate
          : `k-${crypto.createHash("sha256").update(identity).digest("hex").slice(0, 24)}`;
        ids.set(identity, id);
        usedIds.add(id);
      }
      return { ...entry, id };
    });
    return {
      ...rest,
      ...(entries ? { apiKeyEntries: entries } : {}),
      ...(inherited ? { providerMaxConcurrency: inherited } : {}),
      ...(override ? { modelMaxConcurrency: override } : {}),
      ...(effective ? { maxConcurrency: effective } : {}),
    };
  });
}

/** Accept connection fields only; a portable bundle cannot override endpoint identifiers. */
export function portableConnection(options: Record<string, unknown>, model: unknown): Partial<ModelEndpointConfig> {
  const settings = model && typeof model === "object" ? model as Record<string, unknown> : {};
  const providerMaxConcurrency = positiveLimit(options.providerMaxConcurrency ?? options.maxConcurrency);
  const modelMaxConcurrency = positiveLimit(settings.modelMaxConcurrency ?? settings.maxConcurrency);
  const { authMode, keySelectionMode } = options;
  const entries = Array.isArray(options.apiKeyEntries) ? options.apiKeyEntries.filter((e) =>
    typeof e?.key === "string" && e.key.trim() && !e.key.startsWith("{env:") &&
    !e.key.includes("••••") && !e.key.startsWith("enc:")) : [];
  return {
    ...connectionOverrides(options),
    ...(providerMaxConcurrency ? { providerMaxConcurrency } : {}),
    ...(modelMaxConcurrency ? { modelMaxConcurrency } : {}),
    ...(authMode === "auto" || authMode === "oauth" || authMode === "bearer" || authMode === "api-key" ? { authMode } : {}),
    ...(keySelectionMode === "round-robin" || keySelectionMode === "sticky-primary" ? { keySelectionMode } : {}),
    ...(entries.length ? { apiKeyEntries: entries } : {}),
  };
}

/** A full settings sync must explicitly clear the live cap when the badge is reset. */
export function engineWorkerBudget(routing: Pick<RoutingPoolConfig, "maxParallelWorkers">) {
  const limit = routing.maxParallelWorkers;
  return { maxParallelWorkers: typeof limit === "number" && Number.isFinite(limit) && limit >= 1 ? Math.floor(limit) : 0 };
}

/** Paused keys stay in primary order so the engine can reuse them at expiry without a reload. */
export function engineKeyPool(ep: ModelEndpointConfig) {
  const seen = new Set<string>();
  const model = resolveWireModel(ep);
  const eligible = (ep.apiKeyEntries ?? []).filter((e) => e.enabled !== false && keyAllowsModel(e, model));
  const apiKeyEntries = [
    ...eligible.filter((e) => e.isPrimary),
    ...eligible.filter((e) => !e.isPrimary),
  ].flatMap((entry) => {
    const key = entry.key?.trim();
    if (!key || key.includes("••••") || key.startsWith("enc:") || seen.has(key)) return [];
    seen.add(key);
    return [{ id: entry.id, key, ...keyOverrides(entry) }];
  });
  if (!ep.apiKeyEntries?.length) {
    for (const raw of ep.apiKeys ?? []) {
      const key = raw.trim();
      if (key && !key.includes("••••") && !key.startsWith("enc:")) seen.add(key);
    }
  }
  return { apiKeyEntries, apiKeys: [...seen] };
}

/** Model exclusions and missing credentials have their own diagnostics. */
export function isEndpointPaused(ep: ModelEndpointConfig, now = Date.now()): boolean {
  if (isRoutingPaused(ep.pausedUntil, now)) return true;
  if (!ep.apiKeyEntries?.some((entry) => isRoutingPaused(entry.pausedUntil, now))) return false;
  const { apiKeyEntries } = engineKeyPool(ep);
  return apiKeyEntries.length > 0 && apiKeyEntries.every((entry) => isRoutingPaused(entry.pausedUntil, now));
}
