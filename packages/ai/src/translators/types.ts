/**
 * Shared interfaces and type-safe helpers for Zenshi protocol translators.
 */

import type {
  CollectedResponse,
  GenerationRequest,
  ModelPricing,
  ProtocolDialect,
  ReasoningEffort,
  StreamEvent,
  ToolResultPart,
} from "../ir.js";
import type { SseEvent } from "../sse.js";

export interface OutboundHttpRequest {
  readonly url: string;
  readonly method: "POST";
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Record<string, unknown>;
}

export interface EndpointAuthContext {
  readonly baseUrl: string;
  readonly apiKey?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly model: string;
  readonly pricing?: ModelPricing;
}

export interface DecodeStreamContext {
  readonly model?: string;
  readonly pricing?: ModelPricing;
}

export interface InboundDecodeMeta {
  readonly model?: string;
  readonly stream?: boolean;
}

export interface OutboundEncodeMeta {
  readonly model: string;
  readonly responseId: string;
}

/**
 * Bidirectional protocol translator bridging a wire dialect and Zenshi's unified IR.
 *
 * Outbound methods (`encodeRequest`, `decodeStream`, `decodeJsonResponse`) talk to
 * upstream LLM providers; inbound methods (`decodeRequest`, `encodeStream`,
 * `encodeJsonResponse`) serve local gateway clients in that dialect.
 */
export interface ProtocolTranslator {
  readonly dialect: ProtocolDialect;

  encodeRequest(req: GenerationRequest, ctx: EndpointAuthContext): OutboundHttpRequest;

  decodeStream(
    sseEvents: AsyncIterable<SseEvent>,
    ctx?: DecodeStreamContext,
  ): AsyncIterable<StreamEvent>;

  decodeJsonResponse(body: unknown, ctx?: DecodeStreamContext): StreamEvent[];

  decodeRequest(body: unknown, meta?: InboundDecodeMeta): GenerationRequest;

  encodeStream(
    events: AsyncIterable<StreamEvent>,
    meta: OutboundEncodeMeta,
  ): AsyncIterable<SseEvent>;

  encodeJsonResponse(
    response: CollectedResponse,
    meta: OutboundEncodeMeta,
  ): Record<string, unknown>;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function asBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

export function asArray(value: unknown): readonly unknown[] | undefined {
  return Array.isArray(value) ? value : undefined;
}

export function stripTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, "");
}

/**
 * Resolve a provider endpoint URL without duplicating version prefixes or paths.
 *
 * Examples:
 * - `resolveApiUrl("http://127.0.0.1:8080", "/v1", "/chat/completions")`
 *   -> `"http://127.0.0.1:8080/v1/chat/completions"`
 * - `resolveApiUrl("http://127.0.0.1:8080/v1", "/v1", "/chat/completions")`
 *   -> `"http://127.0.0.1:8080/v1/chat/completions"`
 * - `resolveApiUrl("http://127.0.0.1:8080/v1/chat/completions", "/v1", "/chat/completions")`
 *   -> `"http://127.0.0.1:8080/v1/chat/completions"`
 */
export function resolveApiUrl(
  baseUrl: string,
  versionPrefix: string,
  endpointPath: string,
): string {
  const cleanBase = stripTrailingSlashes(baseUrl);
  const fullPath = `${versionPrefix}${endpointPath}`;
  if (cleanBase.endsWith(fullPath) || cleanBase.endsWith(endpointPath)) {
    return cleanBase;
  }
  if (cleanBase.endsWith(versionPrefix)) {
    return `${cleanBase}${endpointPath}`;
  }
  return `${cleanBase}${fullPath}`;
}

export function toolResultContentToString(content: ToolResultPart["content"]): string {
  if (typeof content === "string") {
    return content;
  }
  const segments: string[] = [];
  for (const part of content) {
    if (part.type === "text") {
      segments.push(part.text);
    } else if (part.type === "image") {
      segments.push(
        part.source.type === "url"
          ? `[image:${part.source.url}]`
          : `[image:${part.source.mediaType}]`,
      );
    }
  }
  return segments.join("\n");
}

export function reasoningEffortToBudgetTokens(
  effort: ReasoningEffort | undefined,
  explicitBudget?: number,
): number | undefined {
  if (explicitBudget !== undefined && explicitBudget > 0) {
    return Math.floor(explicitBudget);
  }
  switch (effort) {
    case "low":
      return 2048;
    case "medium":
      return 8192;
    case "high":
      return 16384;
    case "xhigh":
      return 24576;
    case "max":
      return 32768;
    case "none":
    case undefined:
      return undefined;
  }
}

export function budgetTokensToReasoningEffort(budget: number | undefined): ReasoningEffort | undefined {
  if (budget === undefined || budget <= 0) {
    return undefined;
  }
  if (budget <= 3072) {
    return "low";
  }
  if (budget <= 10240) {
    return "medium";
  }
  if (budget <= 24576) {
    return "high";
  }
  return "max";
}
