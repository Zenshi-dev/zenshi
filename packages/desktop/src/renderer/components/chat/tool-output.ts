import { redactForStreamerMode } from "../../lib/streamer-redact.js";

const FOLD_AFTER_LINES = 26;
const EDGE_LINES = 8;

/** Both views use only the returned result. Redact multiline secrets before slicing it. */
export function prepareToolOutput(
  output: string | undefined,
  { isRunning, isZh, streamerMode }: { isRunning: boolean; isZh: boolean; streamerMode: boolean },
) {
  const text = redactForStreamerMode(output ?? "", streamerMode);
  if (!text || isRunning) return { text, preview: null };

  const lines = text.split(/\r?\n/);
  if (lines.length <= FOLD_AFTER_LINES) return { text, preview: null };

  const omitted = lines.length - 2 * EDGE_LINES;
  const marker = isZh ? `…（已省略 ${omitted} 行）…` : `… (${omitted} lines omitted) …`;
  return {
    text,
    preview: {
      lineCount: lines.length,
      text: [...lines.slice(0, EDGE_LINES), marker, ...lines.slice(-EDGE_LINES)].join("\n"),
    },
  };
}
