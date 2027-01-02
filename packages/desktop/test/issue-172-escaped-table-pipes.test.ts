import { describe, expect, it } from "vitest";
import { healStreamingMarkdown, parseMarkdownBlocks as chat } from "../src/renderer/components/chat/ChatCanvas.js";
import { parseMarkdownBlocks as preview } from "../src/renderer/components/common/MarkdownBody.js";

function readTables(markdown: string) {
  const a = chat(markdown).find((block) => block.kind === "table");
  const b = preview(markdown).find((block) => block.type === "table");
  expect(a).toBeDefined();
  expect(b).toBeDefined();
  expect(a?.headers).toEqual(b?.headers);
  expect(a?.rows).toEqual(b?.rows);
  return b!;
}

describe("#172 chat and preview table cells", () => {
  it.each(["\n", "\r\n"])("keeps counts under the original headers with %j line endings", (eol) => {
    const source = [
      "Results", "| Pattern | Pass | Fail |", "| :--- | :---: | ---: |",
      String.raw`| red\|blue | 12 | 3 |`, "| green | 9 | 1 |", "", "Done",
    ].join(eol);
    expect(readTables(source)).toMatchObject({
      headers: ["Pattern", "Pass", "Fail"], alignments: ["left", "center", "right"],
      rows: [["red|blue", "12", "3"], ["green", "9", "1"]],
    });
    expect(chat(source).map((b) => b.kind)).toEqual(["paragraph", "table", "paragraph"]);
    expect(healStreamingMarkdown(source, false)).toBe(source);
  });

  it("distinguishes even and odd escape runs at interior pipes and optional borders", () => {
    const source = [
      String.raw`A\|B | C | D\|`, "- | - | -",
      String.raw`one\\|two|three\|`,
      String.raw`| one\\\|two | three | four\\|`,
      String.raw`| \| | C:\work\files | a\|b\|c |`,
      "| `a\\|b` |  | end |",
    ].join("\n");
    expect(readTables(source)).toMatchObject({
      headers: ["A|B", "C", "D|"],
      rows: [["one\\", "two", "three|"], ["one\\|two", "three", "four\\"],
        ["|", "C:\\work\\files", "a|b|c"], ["`a|b`", "", "end"]],
    });
  });

  it("pads short rows, trims surplus cells, and leaves fenced or incomplete tables alone", () => {
    const text = "| a | b |\n| --- | --- |\n| short |\n| x | y | extra |\n||last|";
    expect(readTables(text).rows).toEqual([["short", ""], ["x", "y"], ["", "last"]]);
    for (const other of ["a | b\n---", "a \\| b\n---", "```md\n" + text + "\n```", "a | b\n| --- | :"]) {
      expect(chat(other).some((b) => b.kind === "table")).toBe(false);
      expect(preview(other).some((b) => b.type === "table")).toBe(false);
    }
    expect(healStreamingMarkdown("| a | b |\n| --- |", true)).toBe("| a | b |");
  });
});
