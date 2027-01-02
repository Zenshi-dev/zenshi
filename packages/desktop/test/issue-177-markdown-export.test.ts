import { describe, expect, it } from "vitest";
import { formatSessionAsMarkdown } from "../src/shared/session-markdown.js";
import type { ConversationAttachment, SessionSummary } from "../src/shared/contracts.js";

function exportChat(content: string, attachments: ConversationAttachment[], privacy = false) {
  return formatSessionAsMarkdown({
    summary: { title: "Export", cwd: "/workspace", model: "test" } as SessionSummary,
    messages: [
      { id: "u", parentId: null, role: "user", createdAt: 1, content, attachments },
      { id: "a", parentId: "u", role: "assistant", createdAt: 2, content: "Answer" },
    ],
  }, privacy);
}
const paste = (textContent: string): ConversationAttachment => ({
  id: "p", name: "Pasted text", kind: "context", chipKind: "paste", textContent,
});

describe("#177 conversation export", () => {
  it.each([24, 25, 500])("keeps %i input lines in the user section, including indentation", (length) => {
    const text = Array.from({ length }, (_, i) => `  line-${i + 1}\t`).join("\r\n");
    const markdown = length < 25 ? exportChat(text, []) : exportChat("", [paste(text)]);
    const [user, answer] = markdown.split("## Assistant");
    expect(user).toContain(text);
    expect(answer).not.toContain("line-1");
    expect(answer).toContain("Answer");
  });

  it("fences pasted Markdown safely and lists other attachments by name only", () => {
    const content = "```js\n  const a = 1;\n```\n";
    const md = exportChat("Check this", [paste(content), paste("second"), {
      id: "img", kind: "image", name: "private/path/image.png", path: "/private/path/image.png",
      previewDataUrl: "data:image/png;base64,AA==", textContent: "hidden preview",
    }]);
    expect(md).toContain(`\x60\x60\x60\x60text\n${content}\x60\x60\x60\x60`);
    expect(md.indexOf("Check this")).toBeLessThan(md.indexOf(content));
    expect(md.indexOf(content)).toBeLessThan(md.indexOf("second"));
    expect(md).toContain("Attachment: image.png");
    expect(md).not.toMatch(/private\/path|data:image|hidden preview/);
  });

  it("leaves a fallback for legacy pastes and respects privacy mode", () => {
    const md = exportChat("", [{ ...paste(""), meta: { lineCount: 25 } }, paste("owner@example.invalid")], true);
    expect(md).toContain("Pasted text (25 lines)");
    expect(md).not.toContain("owner@example.invalid");
  });
});
