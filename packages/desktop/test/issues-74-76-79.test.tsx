import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  applyUndoSafeTextareaEdit,
  computeIndentEdit,
} from "../src/renderer/components/aux-pane/CodeEditorTab.js";
import { MarkdownBody } from "../src/renderer/components/common/MarkdownBody.js";

const RENDERER_ROOT = path.resolve(import.meta.dirname, "../src/renderer");

function readRendererFile(relPath: string): string {
  return fs.readFileSync(path.join(RENDERER_ROOT, relPath), "utf8");
}

function createFakeTextarea(
  initialValue: string,
  selectionStart: number,
  selectionEnd: number,
) {
  let value = initialValue;
  let start = selectionStart;
  let end = selectionEnd;
  const dispatchedEvents: string[] = [];

  const ta = {
    get value() {
      return value;
    },
    set value(next: string) {
      value = next;
    },
    get selectionStart() {
      return start;
    },
    get selectionEnd() {
      return end;
    },
    focus: vi.fn(),
    setSelectionRange: vi.fn((nextStart: number, nextEnd: number) => {
      start = nextStart;
      end = nextEnd;
    }),
    setRangeText: vi.fn(
      (replacement: string, rStart: number, rEnd: number, mode?: SelectionMode) => {
        value = `${value.slice(0, rStart)}${replacement}${value.slice(rEnd)}`;
        if (mode === "end") {
          start = rStart + replacement.length;
          end = rStart + replacement.length;
        }
      },
    ),
    dispatchEvent: vi.fn((ev: Event) => {
      dispatchedEvents.push(ev.type);
      return true;
    }),
  };

  return { ta: ta as unknown as HTMLTextAreaElement, dispatchedEvents };
}

describe("Issues #74, #76, #79 regressions", () => {
  describe("#79: shared MarkdownBody component", () => {
    it("renders h1-h6, fenced code blocks, tables, inline formatting, blockquotes, alerts, lists, hr, and links", () => {
      const sample = [
        "# Heading One",
        "## Heading Two",
        "### Heading Three",
        "#### Heading Four",
        "##### Heading Five",
        "###### Heading Six",
        "",
        "Paragraph with **bold**, *italic*, ~~strike~~, `inlineCode()`, [Docs](https://example.com/docs), [App](src/app.ts#L12), and [Bad](javascript:alert(1)).",
        "",
        "---",
        "",
        "```ts",
        "export const greeting = 'hello';",
        "```",
        "",
        "| Name | Count | Align |",
        "| :--- | :---: | ---: |",
        "| Alpha | 3 | 100 |",
        "| Beta | 7 | 200 |",
        "",
        "> Plain quoted line",
        "",
        "> [!NOTE]",
        "> Useful background context.",
        "",
        "> [!TIP]",
        "> Helpful shortcut hint.",
        "",
        "> [!IMPORTANT]",
        "> Critical requirement.",
        "",
        "> [!WARNING]",
        "> Watch out for side effects.",
        "",
        "> [!CAUTION]",
        "> Destructive operation ahead.",
        "",
        "- First bullet",
        "- Second bullet",
        "  - Nested bullet",
        "",
        "1. Step one",
        "2. Step two",
        "",
        "- [x] Completed item",
        "- [ ] Open item",
      ].join("\n");

      const html = renderToStaticMarkup(
        createElement(MarkdownBody, {
          content: sample,
          onOpenExternalUrl: () => {},
          onOpenWorkspaceFile: () => {},
        }),
      );

      expect(html).toContain("<h1");
      expect(html).toContain("<h2");
      expect(html).toContain("<h3");
      expect(html).toContain("<h4");
      expect(html).toContain("<h5");
      expect(html).toContain("<h6");
      expect(html).toContain("Heading Six");

      // Inline formatting & safe links
      expect(html).toContain("<strong");
      expect(html).toContain("bold");
      expect(html).toContain("<em");
      expect(html).toContain("italic");
      expect(html).toContain("<del");
      expect(html).toContain("strike");
      expect(html).toContain("<code");
      expect(html).toContain("inlineCode()");
      expect(html).toContain('href="https://example.com/docs"');
      expect(html).toContain("<button");
      expect(html).not.toContain('href="javascript:');

      // HR, fenced code block with copy button, table
      expect(html).toContain("<hr");
      expect(html).toContain('aria-label="Copy code"');
      expect(html).toContain(">ts<");
      expect(html).toContain("<table");
      expect(html).toContain("text-center");
      expect(html).toContain("text-right");
      expect(html).toContain("Alpha");

      // Blockquote & all GitHub-style alerts
      expect(html).toContain("<blockquote");
      expect(html).toContain("Plain quoted line");
      expect(html).toContain('data-alert-kind="NOTE"');
      expect(html).toContain('data-alert-kind="TIP"');
      expect(html).toContain('data-alert-kind="IMPORTANT"');
      expect(html).toContain('data-alert-kind="WARNING"');
      expect(html).toContain('data-alert-kind="CAUTION"');

      // Lists & task items
      expect(html).toContain("<ul");
      expect(html).toContain("<ol");
      expect(html).toContain("Nested bullet");
      expect(html).toContain("Step two");
      expect(html).toContain('type="checkbox"');
      expect(html).toContain('aria-label="Completed task"');
    });

    it("does not import ChatCanvas and avoids hardcoded hex colors", () => {
      const src = readRendererFile("components/common/MarkdownBody.tsx");
      expect(src).not.toMatch(/ChatCanvas/);
      expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    });

    it("CodeEditorTab renders Markdown preview through shared MarkdownBody", () => {
      const src = readRendererFile("components/aux-pane/CodeEditorTab.tsx");
      expect(src).toContain('from "../common/MarkdownBody.js"');
      expect(src).toContain("<MarkdownBody");
      expect(src).toContain('data-testid="editor-markdown-preview"');
    });
  });

  describe("#76 & #79: multi-line Tab / Shift+Tab and undo-safe edit helper", () => {
    it("inserts two spaces on single-cursor Tab", () => {
      const edit = computeIndentEdit("alpha\nbeta", 5, 5, false);
      expect(edit).toEqual({
        replaceStart: 5,
        replaceEnd: 5,
        replacement: "  ",
        nextSelectionStart: 7,
        nextSelectionEnd: 7,
      });
    });

    it("expands multi-line selection on Tab and prefixes each line with two spaces", () => {
      const value = "one\ntwo\nthree\nfour";
      // Selection spans inside "two" through inside "three"
      const start = value.indexOf("wo");
      const end = value.indexOf("ree") + 2;
      const edit = computeIndentEdit(value, start, end, false);
      expect(edit).not.toBeNull();
      expect(edit!.replaceStart).toBe(value.indexOf("two"));
      expect(edit!.replaceEnd).toBe(value.indexOf("\nfour"));
      expect(edit!.replacement).toBe("  two\n  three");
      expect(edit!.nextSelectionStart).toBe(start + 2);
      expect(edit!.nextSelectionEnd).toBe(end + 4);
    });

    it("ignores the following empty line when selection ends right after a newline", () => {
      const value = "first\nsecond\nthird";
      const start = 0;
      const end = "first\nsecond\n".length;
      const edit = computeIndentEdit(value, start, end, false);
      expect(edit).not.toBeNull();
      expect(edit!.replacement).toBe("  first\n  second");
      expect(edit!.nextSelectionEnd).toBe(end + 4);
    });

    it("outdents single line removing up to 2 spaces or 1 tab and clamps cursor", () => {
      const spaceEdit = computeIndentEdit("  hello", 1, 1, true);
      expect(spaceEdit).toEqual({
        replaceStart: 0,
        replaceEnd: 7,
        replacement: "hello",
        nextSelectionStart: 0,
        nextSelectionEnd: 0,
      });

      const tabEdit = computeIndentEdit("\thello", 4, 4, true);
      expect(tabEdit).toEqual({
        replaceStart: 0,
        replaceEnd: 6,
        replacement: "hello",
        nextSelectionStart: 3,
        nextSelectionEnd: 3,
      });

      expect(computeIndentEdit("hello", 2, 2, true)).toBeNull();
    });

    it("outdents multi-line selections with mixed spaces and tabs while preserving selection", () => {
      const value = "  a\n\tb\n c\nd";
      const edit = computeIndentEdit(value, 2, value.length, true);
      expect(edit).not.toBeNull();
      expect(edit!.replacement).toBe("a\nb\nc\nd");
      // Line 0 removed 2 (start col 2 -> 0), total removed = 2 + 1 + 1 + 0 = 4
      expect(edit!.nextSelectionStart).toBe(0);
      expect(edit!.nextSelectionEnd).toBe(value.length - 4);
    });

    it("uses execCommand('insertText') when available to preserve Chromium undo stack", () => {
      const prevDoc = globalThis.document;
      const execCommand = vi.fn(() => true);
      (globalThis as { document?: unknown }).document = { execCommand };

      try {
        const { ta, dispatchedEvents } = createFakeTextarea("alpha\nbeta", 0, 0);
        const edit = computeIndentEdit("alpha\nbeta", 0, 0, false)!;
        const usedExec = applyUndoSafeTextareaEdit(ta, edit);
        expect(usedExec).toBe(true);
        expect(execCommand).toHaveBeenCalledWith("insertText", false, "  ");
        expect(ta.setRangeText).not.toHaveBeenCalled();
        expect(dispatchedEvents).toEqual([]);
        expect(ta.selectionStart).toBe(2);
        expect(ta.selectionEnd).toBe(2);
      } finally {
        (globalThis as { document?: unknown }).document = prevDoc;
      }
    });

    it("falls back to setRangeText + synthetic input event when execCommand is unavailable", () => {
      const prevDoc = globalThis.document;
      (globalThis as { document?: unknown }).document = undefined;

      try {
        const { ta, dispatchedEvents } = createFakeTextarea("one\ntwo", 0, 6);
        const edit = computeIndentEdit("one\ntwo", 0, 6, false)!;
        const usedExec = applyUndoSafeTextareaEdit(ta, edit);
        expect(usedExec).toBe(false);
        expect(ta.setRangeText).toHaveBeenCalledWith("  one\n  two", 0, 7, "end");
        expect(dispatchedEvents).toEqual(["input"]);
        expect(ta.value).toBe("  one\n  two");
        expect(ta.selectionStart).toBe(2);
        expect(ta.selectionEnd).toBe(10);
      } finally {
        (globalThis as { document?: unknown }).document = prevDoc;
      }
    });

    it("CodeEditorTab gates wrap mirror measurement strictly on editMode && wordWrap", () => {
      const src = readRendererFile("components/aux-pane/CodeEditorTab.tsx");
      expect(src).toContain("wrapMirrorRef");
      expect(src).toContain('data-testid="editor-wrap-mirror"');
      expect(src).toContain("new ResizeObserver(syncWidth)");
      expect(src).toContain("getBoundingClientRect().height");
      expect(src).toContain("if (!editMode || !wordWrap)");
      expect(src).toContain("computeIndentEdit");
      expect(src).toContain("applyUndoSafeTextareaEdit");
    });
  });

  describe("#74: key propagation guards", () => {
    it("CodeEditorTab stops propagation on Ctrl/Cmd+S, Ctrl/Cmd+F, and find bar Enter/Escape", () => {
      const src = readRendererFile("components/aux-pane/CodeEditorTab.tsx");
      expect(src).toMatch(
        /ev\.key\.toLowerCase\(\)\s*===\s*"s"[\s\S]{0,120}ev\.preventDefault\(\);\s*ev\.stopPropagation\(\);/,
      );
      expect(src).toMatch(
        /ev\.key\.toLowerCase\(\)\s*===\s*"f"[\s\S]{0,120}ev\.preventDefault\(\);\s*ev\.stopPropagation\(\);/,
      );
      expect(src).toMatch(
        /e\.key\s*===\s*"Enter"[\s\S]{0,120}e\.preventDefault\(\);\s*e\.stopPropagation\(\);/,
      );
      expect(src).toMatch(
        /e\.key\s*===\s*"Escape"[\s\S]{0,120}e\.preventDefault\(\);\s*e\.stopPropagation\(\);/,
      );
    });

    it("CommandPalette ignores Ctrl/Cmd+K events that are already defaultPrevented", () => {
      const src = readRendererFile("components/command-palette/CommandPalette.tsx");
      expect(src).toMatch(
        /const handleGlobalKey[\s\S]{0,120}if\s*\(\s*ev\.defaultPrevented\s*\)\s*return;/,
      );
    });
  });
});
