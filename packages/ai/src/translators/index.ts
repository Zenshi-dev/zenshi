/**
 * Registry for all 4 bidirectional Zenshi protocol translators.
 */

import type { ProtocolDialect } from "../ir.js";
import { anthropicMessagesTranslator } from "./anthropic-messages.js";
import { geminiTranslator } from "./gemini.js";
import { openaiChatTranslator } from "./openai-chat.js";
import { openaiResponsesTranslator } from "./openai-responses.js";
import type { ProtocolTranslator } from "./types.js";

export type {
  DecodeStreamContext,
  EndpointAuthContext,
  InboundDecodeMeta,
  OutboundEncodeMeta,
  OutboundHttpRequest,
  ProtocolTranslator,
} from "./types.js";
export { anthropicMessagesTranslator } from "./anthropic-messages.js";
export { geminiTranslator } from "./gemini.js";
export { openaiChatTranslator } from "./openai-chat.js";
export { openaiResponsesTranslator } from "./openai-responses.js";

const TRANSLATORS: Readonly<Record<ProtocolDialect, ProtocolTranslator>> = {
  "openai-chat": openaiChatTranslator,
  "openai-responses": openaiResponsesTranslator,
  "anthropic-messages": anthropicMessagesTranslator,
  gemini: geminiTranslator,
};

/** Retrieve the bidirectional `ProtocolTranslator` for a supported dialect. */
export function getTranslator(dialect: ProtocolDialect): ProtocolTranslator {
  return TRANSLATORS[dialect];
}

/** List all supported protocol dialects. */
export const SUPPORTED_DIALECTS: readonly ProtocolDialect[] = Object.freeze([
  "openai-chat",
  "openai-responses",
  "anthropic-messages",
  "gemini",
]);
