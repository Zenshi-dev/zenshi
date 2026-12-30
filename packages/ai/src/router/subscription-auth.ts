/**
 * Subscription credential protocol adapters, GitHub Copilot session token
 * exchange, and upstream unified rate-limit / quota-window header parsers.
 */

import type { ModelEndpoint } from "./types.js";

export interface QuotaWindowTelemetry {
  readonly quota5hUsedPct?: number;
  readonly quotaWeekUsedPct?: number;
  readonly quotaResetAt?: number;
}

interface CachedCopilotSession {
  readonly token: string;
  readonly apiBaseUrl: string;
  readonly expiresAt: number;
}

const copilotSessionCache = new Map<string, CachedCopilotSession>();

/** Return true when an Anthropic credential is an OAuth subscription token rather than an API key. */
export function isAnthropicOAuthToken(apiKey: string | undefined, billing?: string): boolean {
  if (!apiKey) return false;
  const trimmed = apiKey.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("sk-ant-oat")) return true;
  if (billing === "subscription" && !trimmed.startsWith("sk-ant-api")) return true;
  return false;
}

/** Return true when a Gemini credential is an OAuth access token rather than an `AIza` API key. */
export function isGeminiOAuthToken(apiKey: string | undefined, billing?: string): boolean {
  if (!apiKey) return false;
  const trimmed = apiKey.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("ya29.")) return true;
  if (billing === "subscription" && !trimmed.startsWith("AIza")) return true;
  return false;
}

function isCopilotEndpoint(baseUrl: string): boolean {
  return /githubcopilot\.com/i.test(baseUrl);
}

function isGitHubUserOAuthToken(token: string): boolean {
  return (
    token.startsWith("gho_") ||
    token.startsWith("ghu_") ||
    token.startsWith("github_pat_")
  );
}

/**
 * Exchange a GitHub OAuth token (`gho_*` / `ghu_*`) for a short-lived Copilot
 * API bearer session token (`tid=...;exp=...`) and attach required editor headers.
 */
export async function resolveEndpointRuntimeAuth(
  endpoint: ModelEndpoint,
  fetchImpl: typeof globalThis.fetch,
  now: number,
  signal?: AbortSignal,
): Promise<{
  readonly baseUrl: string;
  readonly apiKey?: string;
  readonly headers?: Readonly<Record<string, string>>;
}> {
  const rawKey = endpoint.apiKey?.trim();
  if (!rawKey || !isCopilotEndpoint(endpoint.baseUrl)) {
    return {
      baseUrl: endpoint.baseUrl,
      ...(endpoint.apiKey !== undefined ? { apiKey: endpoint.apiKey } : {}),
      ...(endpoint.headers !== undefined ? { headers: endpoint.headers } : {}),
    };
  }

  const copilotHeaders: Record<string, string> = {
    "Copilot-Integration-Id": "vscode-chat",
    "Editor-Version": "vscode/1.99.0",
    "Editor-Plugin-Version": "copilot-chat/0.26.7",
    "Openai-Intent": "conversation-panel",
    ...endpoint.headers,
  };

  if (!isGitHubUserOAuthToken(rawKey)) {
    return {
      baseUrl: endpoint.baseUrl,
      apiKey: rawKey,
      headers: copilotHeaders,
    };
  }

  const cached = copilotSessionCache.get(rawKey);
  if (cached && now + 60_000 < cached.expiresAt) {
    return {
      baseUrl: cached.apiBaseUrl,
      apiKey: cached.token,
      headers: copilotHeaders,
    };
  }

  const res = await fetchImpl("https://api.github.com/copilot_internal/v2/token", {
    method: "GET",
    headers: {
      Authorization: `token ${rawKey}`,
      Accept: "application/json",
      "Editor-Version": "vscode/1.99.0",
      "Editor-Plugin-Version": "copilot-chat/0.26.7",
      "User-Agent": "GitHubCopilotChat/0.26.7",
    },
    ...(signal ? { signal } : {}),
  });

  if (!res.ok) {
    // Fall back to direct bearer attempt so downstream classifyHttpFailure reports exact status
    return {
      baseUrl: endpoint.baseUrl,
      apiKey: rawKey,
      headers: copilotHeaders,
    };
  }

  const data = (await res.json()) as {
    readonly token?: unknown;
    readonly expires_at?: unknown;
    readonly endpoints?: { readonly api?: unknown };
  };
  const sessionToken = typeof data.token === "string" && data.token.trim() ? data.token.trim() : rawKey;
  const expiresSec = typeof data.expires_at === "number" ? data.expires_at : Math.floor(now / 1000) + 1500;
  const dynamicApiUrl =
    typeof data.endpoints?.api === "string" && data.endpoints.api.trim()
      ? data.endpoints.api.trim()
      : endpoint.baseUrl;

  copilotSessionCache.set(rawKey, {
    token: sessionToken,
    apiBaseUrl: dynamicApiUrl,
    expiresAt: expiresSec * 1000,
  });

  return {
    baseUrl: dynamicApiUrl,
    apiKey: sessionToken,
    headers: copilotHeaders,
  };
}

/** Parse Go/OpenAI duration strings such as `"14m30s"`, `"2h15m"`, `"450ms"`, or integer seconds. */
export function parseResetDurationMs(raw: string | null | undefined, now: number): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const val = Number.parseFloat(trimmed);
    if (!Number.isFinite(val) || val < 0) return undefined;
    // Epoch seconds (e.g. 1767000000) vs delta seconds (e.g. 1800)
    if (val > 1_600_000_000) {
      return Math.max(0, Math.round(val * 1000) - now);
    }
    return Math.round(val * 1000);
  }

  let matched = false;
  let totalMs = 0;
  const unitRe = /(\d+(?:\.\d+)?)(ms|h|m|s)/gi;
  let m: RegExpExecArray | null;
  while ((m = unitRe.exec(trimmed)) !== null) {
    matched = true;
    const num = Number.parseFloat(m[1]!);
    const unit = m[2]!.toLowerCase();
    if (unit === "h") totalMs += num * 3_600_000;
    else if (unit === "m") totalMs += num * 60_000;
    else if (unit === "s") totalMs += num * 1_000;
    else if (unit === "ms") totalMs += num;
  }
  if (matched) return Math.round(totalMs);

  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - now);
  }
  return undefined;
}

function clampPct(n: number): number {
  return Math.max(0, Math.min(100, Math.round(n)));
}

/**
 * Harvest live 5-hour / 7-day subscription quota utilization and reset window
 * timestamps from standard & unified provider response headers.
 */
export function extractQuotaWindowHeaders(
  headers: Headers,
  now: number,
): QuotaWindowTelemetry | undefined {
  let quota5hUsedPct: number | undefined;
  let quotaWeekUsedPct: number | undefined;
  let quotaResetAt: number | undefined;

  const u5h = headers.get("anthropic-ratelimit-unified-5h-utilization");
  if (u5h !== null) {
    const v = Number.parseFloat(u5h);
    if (Number.isFinite(v)) {
      quota5hUsedPct = clampPct(v <= 1.5 ? v * 100 : v);
    }
  }

  const u7d = headers.get("anthropic-ratelimit-unified-7d-utilization");
  if (u7d !== null) {
    const v = Number.parseFloat(u7d);
    if (Number.isFinite(v)) {
      quotaWeekUsedPct = clampPct(v <= 1.5 ? v * 100 : v);
    }
  }

  if (quota5hUsedPct === undefined) {
    const remReq = headers.get("x-ratelimit-remaining-requests") ?? headers.get("anthropic-ratelimit-requests-remaining");
    const limReq = headers.get("x-ratelimit-limit-requests") ?? headers.get("anthropic-ratelimit-requests-limit");
    if (remReq !== null && limReq !== null) {
      const rem = Number.parseFloat(remReq);
      const lim = Number.parseFloat(limReq);
      if (Number.isFinite(rem) && Number.isFinite(lim) && lim > 0) {
        quota5hUsedPct = clampPct(((lim - rem) / lim) * 100);
      }
    }
  }

  const resetRaw =
    headers.get("anthropic-ratelimit-unified-5h-reset") ??
    headers.get("anthropic-ratelimit-unified-reset") ??
    headers.get("x-ratelimit-reset-requests") ??
    headers.get("anthropic-ratelimit-requests-reset") ??
    headers.get("retry-after");
  const resetDelta = parseResetDurationMs(resetRaw, now);
  if (resetDelta !== undefined && resetDelta > 0) {
    quotaResetAt = now + resetDelta;
  }

  if (
    quota5hUsedPct === undefined &&
    quotaWeekUsedPct === undefined &&
    quotaResetAt === undefined
  ) {
    return undefined;
  }

  return {
    ...(quota5hUsedPct !== undefined ? { quota5hUsedPct } : {}),
    ...(quotaWeekUsedPct !== undefined ? { quotaWeekUsedPct } : {}),
    ...(quotaResetAt !== undefined ? { quotaResetAt } : {}),
  };
}

export function clearCopilotSessionCache(): void {
  copilotSessionCache.clear();
}
