import {
  getConversationMessages,
  type ContentPart,
  type GenerationRequest,
  type ImagePart,
  type Message,
  type TextPart,
  type ToolResultPart,
} from "../ir.js";
import { parseInboundImageUrl } from "./types.js";

type ResultFormat = "openai-chat" | "openai-responses" | "gemini" | "gemini-legacy";

function toolImage(part: ImagePart, gemini: boolean): ImagePart | TextPart {
  const image = part.source.type === "url" && part.source.url.startsWith("data:")
    ? parseInboundImageUrl(part.source.url, part.detail)
    : part;
  const { source } = image;
  if (source.type === "url") {
    if (/^https?:\/\//i.test(source.url) || (gemini && source.url.startsWith("gs://"))) return image;
    return { type: "text", text: "Image not supplied: unsupported image URL." };
  }
  if (!source.data.trim()) return { type: "text", text: "Image not supplied: empty image data." };
  if (/^image\/(png|jpeg|webp)$/i.test(source.mediaType) || (!gemini && source.mediaType === "image/gif")) {
    return image;
  }
  return { type: "text", text: `Image not supplied: unsupported format ${source.mediaType}.` };
}

function prepareResult(
  result: ToolResultPart,
  format: ResultFormat,
  attachments: (TextPart | ImagePart)[],
): ToolResultPart {
  if (typeof result.content === "string") return result;
  const gemini = format === "gemini" || format === "gemini-legacy";
  let imageIndex = 0;
  const content = result.content.map((part) => {
    if (part.type === "text") return part;
    const image = toolImage(part, gemini);
    if (image.type === "text" || format === "gemini" || format === "openai-responses") return image;
    // Text-only tool channels must finish the entire batch before a user image can follow.
    const label = `Image ${++imageIndex} from tool call ${result.toolCallId}`;
    attachments.push({ type: "text", text: `${label}:` }, image);
    return { type: "text" as const, text: `${label} follows the tool results.` };
  });
  return {
    ...result,
    content: content.every((part) => part.type === "text") ? content.map((p) => p.text).join("\n") : content,
  };
}

/** Both dedicated tool messages and inline results can answer the same parallel call batch. */
export function* messagesWithToolResults(req: GenerationRequest, format: ResultFormat): Iterable<Message> {
  const messages = getConversationMessages(req);
  const callOrder = new Map<string, number>();
  const hasResults = (msg: Message) =>
    msg.role === "tool" || (msg.role === "user" && msg.content.some((part) => part.type === "tool_result"));
  for (let i = 0; i < messages.length;) {
    const msg = messages[i]!;
    if (!hasResults(msg)) {
      if (msg.role === "assistant") {
        if (messages[i - 1]?.role !== "assistant") callOrder.clear();
        for (const part of msg.content) {
          if (part.type === "tool_call") callOrder.set(part.id, callOrder.size);
        }
      }
      yield msg;
      i++;
      continue;
    }

    const results: { part: ToolResultPart; name?: string }[] = [];
    const trailing: Message[] = [];
    while (i < messages.length && hasResults(messages[i]!)) {
      const current = messages[i++]!;
      const rest: ContentPart[] = [];
      for (const part of current.content) {
        if (part.type === "tool_result") {
          results.push({ part, name: current.name });
        } else if (format === "openai-chat" && current.role === "tool" && part.type === "text") {
          results.push({ part: { type: "tool_result", toolCallId: current.name ?? "tool_call", content: part.text } });
        } else {
          rest.push(part);
        }
      }
      if (rest.length) trailing.push({ ...current, content: rest });
    }
    const attachments: (TextPart | ImagePart)[] = [];
    // Reorder only the replies, never the model's signed calls or the original session.
    const position = (part: ToolResultPart) => callOrder.get(part.toolCallId) ?? callOrder.size;
    if (results.length > 1) results.sort((a, b) => position(a.part) - position(b.part));
    for (const { part, name } of results) {
      yield { role: "tool", name, content: [prepareResult(part, format, attachments)] };
    }
    if (attachments.length) yield { role: "user", content: attachments };
    yield* trailing;
  }
}
