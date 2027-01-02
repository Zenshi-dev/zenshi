import type { TurnErrorCategory, TurnErrorNotice } from "./contracts.js";

function extractHttpStatus(raw: string, explicitStatus?: number): number | undefined {
  if (typeof explicitStatus === "number" && Number.isFinite(explicitStatus) && explicitStatus >= 100) {
    return Math.floor(explicitStatus);
  }
  const m =
    /\bHTTP\s+(\d{3})\b/i.exec(raw) ??
    /\bstatus(?:\s+code)?[:=\s]+(\d{3})\b/i.exec(raw) ??
    /\b(401|403|404|413|429|500|502|503|504|520|522|524|529)\b/.exec(raw);
  if (!m) return undefined;
  const parsed = Number.parseInt(m[1]!, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * Classify an engine/provider turn error into a structured, actionable `TurnErrorNotice`
 * so the renderer can present a calm headline, contextual hint, collapsible technical
 * details, and inline recovery actions without polluting assistant prose.
 */
export function classifyTurnError(input: {
  readonly message: string;
  readonly code?: string;
  readonly httpStatus?: number;
  readonly retryable?: boolean;
  readonly timestamp?: number;
}): TurnErrorNotice {
  const rawMessage = input.message.trim() || "Upstream model error";
  const code = input.code?.trim() || undefined;
  if (code === "ROUTING_PAUSED" || rawMessage.startsWith("Routing is paused for ")) {
    return {
      category: "execution", code: "ROUTING_PAUSED", rawMessage, retryable: false, continuable: false,
      modelSwitchHelps: true, timestamp: input.timestamp ?? Date.now(),
    };
  }
  if (code === "NO_ELIGIBLE_KEY" || rawMessage.includes("No enabled API key allows model")) {
    return {
      category: "forbidden", code: "NO_ELIGIBLE_KEY", rawMessage, retryable: false, continuable: false,
      modelSwitchHelps: true, timestamp: input.timestamp ?? Date.now(),
    };
  }
  if (code === "MCP_REPEATED_FAILURE") {
    return {
      category: "execution", code, rawMessage, retryable: false, continuable: false,
      modelSwitchHelps: false, timestamp: input.timestamp ?? Date.now(),
    };
  }
  const httpStatus = extractHttpStatus(rawMessage, input.httpStatus);
  const hay = `${code ?? ""} ${rawMessage}`.toLowerCase();

  let category: TurnErrorCategory = "execution";
  let retryable = true;
  let continuable = false;
  let modelSwitchHelps = true;

  if (
    code === "MAX_TURNS_EXCEEDED" ||
    /maximum turn limit|max.?turns/i.test(hay)
  ) {
    category = "max_turns";
    retryable = false;
    continuable = true;
    modelSwitchHelps = false;
  } else if (
    code === "MAX_TOKENS_TRUNCATED" ||
    /max_tokens|output reached max_tokens|truncated/i.test(hay)
  ) {
    category = "max_tokens";
    retryable = false;
    continuable = true;
    modelSwitchHelps = false;
  } else if (
    httpStatus === 429 ||
    /rate.?limit|too many requests|quota|rpm|tpm/i.test(hay)
  ) {
    category = "rate_limit";
    retryable = true;
    modelSwitchHelps = true;
  } else if (
    httpStatus === 529 ||
    /overload|overloaded_error|service is busy|high demand|capacity/i.test(hay)
  ) {
    category = "overloaded";
    retryable = true;
    modelSwitchHelps = true;
  } else if (
    (httpStatus !== undefined && httpStatus >= 500) ||
    /bad gateway|service unavailable|gateway timeout|internal server error|invalid\s+grammar\s+specification|structural_tag|xgrammar|llguidance|grammar\s+compilation/i.test(
      hay,
    )
  ) {
    category = "server_error";
    retryable = true;
    modelSwitchHelps = true;
  } else if (
    httpStatus === 401 ||
    /unauthori[sz]ed|invalid api key|incorrect api key|authentication failed|invalid_api_key/i.test(hay)
  ) {
    category = "auth";
    retryable = false;
    modelSwitchHelps = true;
  } else if (
    httpStatus === 403 ||
    /forbidden|access denied|permission denied|insufficient_quota|billing/i.test(hay)
  ) {
    category = "forbidden";
    retryable = false;
    modelSwitchHelps = true;
  } else if (
    httpStatus === 413 ||
    /context_length|context window|prompt is too long|maximum context|payload too large/i.test(hay)
  ) {
    category = "context_length";
    retryable = false;
    modelSwitchHelps = true;
  } else if (
    httpStatus === 404 ||
    /model_not_found|model .* not found|does not exist|no such model/i.test(hay)
  ) {
    category = "model_not_found";
    retryable = false;
    modelSwitchHelps = true;
  } else if (
    /content_filter|content filter|safety|blocked by content|refusal/i.test(hay)
  ) {
    category = "content_filter";
    retryable = false;
    modelSwitchHelps = false;
  } else if (
    /fetch failed|econnreset|econnrefused|etimedout|enotfound|socket|network|timed out|timeout|stream ended/i.test(
      hay,
    )
  ) {
    category = "network";
    retryable = true;
    modelSwitchHelps = true;
  }

  return {
    category,
    ...(code ? { code } : {}),
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    rawMessage,
    retryable,
    continuable,
    modelSwitchHelps,
    timestamp: input.timestamp ?? Date.now(),
  };
}
