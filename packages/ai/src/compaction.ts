import type { GenerationRequest } from "./ir.js";

/** Shared across admission, route changes and the optional trimmed-input attempt. */
export const COMPACTION_DEADLINE_MS = 300_000;

/** Allow more prefill time for long transcripts without tokenizing them again. */
export function compactionFirstResponseMs(request: GenerationRequest): number {
  let chars = 0;
  for (const message of request.messages) {
    for (const part of message.content) {
      if (part.type === "text") chars += part.text.length;
    }
  }
  return Math.min(120_000, 60_000 + Math.floor(chars / 4));
}
