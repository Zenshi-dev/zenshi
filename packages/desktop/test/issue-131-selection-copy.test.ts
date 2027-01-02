import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { captureChatSelection, selectionExcerpt } from "../src/renderer/components/chat/ChatCanvas.js";
import { copyTextToClipboard } from "../src/renderer/lib/clipboard.js";

function nativeSelection(text: string) {
  const ancestor = {};
  const container = { contains: (node: unknown) => node === ancestor } as HTMLElement;
  const rect = { width: 120, height: 16, left: 10, top: 50 };
  const selection = {
    isCollapsed: false,
    rangeCount: 1,
    toString: () => text,
    getRangeAt: vi.fn(() => ({ commonAncestorContainer: ancestor, getBoundingClientRect: () => rect })),
  } as unknown as Selection;
  return { container, selection, rect };
}

describe("#131 floating selection actions", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it.each(["\t  \n", "字", "\n\t  const café = '👩🏽‍💻';\r\n" + "  你好 e\u0301\u00a0\t\n".repeat(240) + "尾部  \n"])(
    "copies the exact native snapshot (case %#)", async (text) => {
      const { selection, container, rect } = nativeSelection(text);
      const snapshot = captureChatSelection(selection, container);
      expect(selection.getRangeAt).toHaveBeenCalledWith(0);
      expect(snapshot).toEqual({ rawText: text, rect });
      selection.toString = () => "";
      const invoke = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal("window", { zenshiBridge: { invoke } });
      expect(await copyTextToClipboard(snapshot!.rawText)).toBe(true);
      expect(invoke).toHaveBeenCalledWith("clipboard.writeText", { text });
    },
  );

  it("keeps the toolbar clipboard path separate from trimmed previews", () => {
    const source = readFileSync(resolve(__dirname, "../src/renderer/components/chat/ChatCanvas.tsx"), "utf8");
    expect(source).toContain("copyTextToClipboard(selectionPill.rawText)");
    expect(source).toContain("current === selectionPill ? null : current");
    expect(source).toContain('selectionExcerpt(selectionPill.rawText, "quote")');
    expect(source).toContain('selectionExcerpt(selectionPill.rawText, "ask")');
    const text = "\t one\n\n    two  \n";
    expect(selectionExcerpt(text, "quote")).toBe("one\n\n    two");
    expect(selectionExcerpt(text, "ask")).toBe("one two");
    for (const [action, limit] of [["ask", 220], ["quote", 1200]] as const) {
      const prefix = "a".repeat(limit - 1);
      expect(selectionExcerpt(prefix + "🧩end", action)).toBe(prefix);
      expect(selectionExcerpt(prefix + "bend", action)).toBe(prefix + "b");
    }
  });

  it("ignores collapsed, empty, and out-of-chat ranges", () => {
    const { selection, container } = nativeSelection("valid");
    expect(captureChatSelection(selection, nativeSelection("another").container)).toBeNull();
    expect(captureChatSelection(null, container)).toBeNull();
    expect(captureChatSelection(selection, null)).toBeNull();
    expect(captureChatSelection({ ...selection, isCollapsed: true }, container)).toBeNull();
    expect(captureChatSelection({ ...selection, rangeCount: 0 }, container)).toBeNull();
    expect(captureChatSelection({ ...selection, toString: () => "" }, container)).toBeNull();
  });
});
