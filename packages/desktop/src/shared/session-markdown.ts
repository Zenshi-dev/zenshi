import type { ConversationAttachment, SessionDetail } from "./contracts.js";
import { redactForStreamerMode } from "../renderer/lib/streamer-redact.js";

/** Preserve pasted source verbatim even when it contains Markdown fences or headings. */
function fenced(text: string, language: string): string {
  let length = 3;
  for (const match of text.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1);
  const fence = "`".repeat(length);
  return `${fence}${language}\n${text}${text.endsWith("\n") ? "" : "\n"}${fence}`;
}

function attachmentMarkdown(item: ConversationAttachment): string {
  if (item.chipKind === "paste" && typeof item.textContent === "string" && item.textContent.length) {
    return fenced(item.textContent, "text");
  }
  // Do not read linked files or copy preview URLs, arbitrary resource contents or local paths.
  const basename = item.name.split(/[\\/]/).pop()?.replace(/[\r\n]+/g, " ").trim() || item.kind;
  const safe = basename.replace(/[\\`*_{}[\]()<>!|]/g, "\\$&");
  const count = item.meta?.lineCount;
  return `Attachment: ${safe}${item.chipKind === "paste" && count ? ` (${count} lines)` : ""}`;
}

export function formatSessionAsMarkdown(
  rec: Pick<SessionDetail, "summary" | "messages">,
  streamerMode = false,
): string {
  const lines: string[] = [
    `# ${rec.summary.title}`, "",
    `- Workspace: \`${rec.summary.cwd}\``,
    `- Model: \`${rec.summary.model}\``,
    `- Exported: ${new Date().toISOString()}`, "", "---", "",
  ];
  for (const msg of rec.messages) {
    const role = msg.role === "user" ? "User" : msg.role === "assistant" ? "Assistant" : "System";
    lines.push(`## ${role} (${new Date(msg.createdAt).toISOString()})`, "");
    if (msg.thinking?.trim()) {
      lines.push("<details><summary>Reasoning</summary>", "", msg.thinking.trim(), "", "</details>", "");
    }
    if (msg.content.trim()) lines.push(msg.content, "");
    for (const item of msg.attachments ?? []) lines.push(attachmentMarkdown(item), "");
    for (const tc of msg.toolCalls ?? []) {
      lines.push(`### Tool: \`${tc.name}\` (${tc.status})`, "");
      if (tc.argsSummary) lines.push(`Arguments: \`${tc.argsSummary}\``, "");
      if (tc.diff) lines.push(fenced(tc.diff.trimEnd(), "diff"), "");
      else if (tc.output) lines.push(fenced(tc.output.slice(0, 4000).trimEnd(), "text"), "");
    }
  }
  return redactForStreamerMode(`${lines.join("\n").trimEnd()}\n`, streamerMode);
}
