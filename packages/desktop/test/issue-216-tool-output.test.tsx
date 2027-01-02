import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readTool } from "@zenshi/core";
import { ChatCanvas, type ChatCanvasProps } from "../src/renderer/components/chat/ChatCanvas.js";
import { prepareToolOutput } from "../src/renderer/components/chat/tool-output.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import type { SessionDetail, ToolCallBlock } from "../src/shared/contracts.js";

// Retain per-component state between server renders and click the actual card controls.
const surface = vi.hoisted(() => ({ state: new Map<string, unknown>(), nodes: [] as Record<string, any>[] }));
vi.mock("react", async (load) => {
  const react = await load<typeof import("react")>();
  return { ...react, useState(initial: unknown) {
    const id = react.useId();
    const [value] = react.useState(initial);
    const current = surface.state.has(id) ? surface.state.get(id) : value;
    return [current, (next: unknown) => surface.state.set(id, typeof next === "function" ? next(current) : next)];
  } };
});
vi.mock("react/jsx-dev-runtime", async (load) => {
  const dev = await load<typeof import("react/jsx-dev-runtime")>();
  return { ...dev, jsxDEV(...args: Parameters<typeof dev.jsxDEV>) {
    if (typeof args[0] === "string") surface.nodes.push(args[1]);
    return dev.jsxDEV(...args);
  } };
});
vi.mock("react/jsx-runtime", async (load) => {
  const jsx = await load<typeof import("react/jsx-runtime")>();
  const observe = (create: typeof jsx.jsx) => (type: Parameters<typeof jsx.jsx>[0], props: any, key?: string) => {
    if (typeof type === "string") surface.nodes.push(props);
    return create(type, props, key);
  };
  return { ...jsx, jsx: observe(jsx.jsx), jsxs: observe(jsx.jsxs) };
});
afterEach(() => { surface.state.clear(); surface.nodes = []; });

async function readLines(count: number, middle: string, maxLines = 200) {
  const cwd = await mkdtemp(join(tmpdir(), "zenshi-read-card-"));
  try {
    const lines = Array.from({ length: count }, (_, i) => i === Math.floor(count / 2) ? middle : `row ${i + 1}`);
    await writeFile(join(cwd, "notes.txt"), lines.join("\r\n"));
    const result = await readTool.execute({ path: "notes.txt" }, { cwd, outputBudget: { maxLines, spillToDisk: false } });
    expect(result.isError).toBe(false);
    return result.content;
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

let nextId = 0;
function canvas(
  outputs: string[],
  mode: "en-US" | "zh-CN" = "en-US",
  options: Pick<ChatCanvasProps, "streamerMode" | "streamerTerms" | "streamerBlurOutputs"> & { command?: boolean } = {},
) {
  const id = `read-card-${++nextId}`;
  const { command, ...privacy } = options;
  const toolCalls: ToolCallBlock[] = outputs.map((output, i) => ({
    id: `${id}-${i}`, name: command ? "bash" : "read", status: "done", startedAt: 1, durationMs: 100,
    argsSummary: "", argsJson: JSON.stringify(command ? { command: "cat notes.txt" } : { path: "notes.txt" }), output,
  }));
  const session: SessionDetail = {
    summary: { id, projectId: "fixture", title: "Inspect notes", cwd: "/fixture", model: "model", groupId: "group",
      reasoningEffort: "medium", status: "done", unreadCount: 0, messageCount: 1, leafId: id, branchCount: 1,
      updatedAt: 2, contextUsedTokens: 0, contextWindowTokens: 8192, cacheHitRatePct: 0, estimatedCostUsd: 0 },
    messages: [{ id, parentId: null, role: "assistant", createdAt: 1, content: "Done", toolCalls,
      segments: [{ id: `${id}-tools`, kind: "tools", toolCallIds: toolCalls.map((call) => call.id) },
        { id: `${id}-text`, kind: "text", content: "Done" }] }],
    branches: [], queuedTurns: [],
  };
  const readFile = vi.fn();
  const draw = () => {
    surface.nodes = [];
    return renderToStaticMarkup(<I18nProvider mode={mode}>
      <ChatCanvas session={session} conversationWidth="760px" savedScrollTop={0} onReadWorkspaceFile={readFile}
        onScrollPositionChange={vi.fn()} onForkMessage={vi.fn()} onOpenArtifact={vi.fn()} onCancelQueued={vi.fn()}
        onReorderQueued={vi.fn()} onQuickPrompt={vi.fn()} {...privacy} />
    </I18nProvider>);
  };
  const click = (testId: string, index = 0) => {
    const node = surface.nodes.filter((props) => props["data-testid"] === testId)[index];
    if (!node) throw new Error(`Missing ${testId} #${index}`);
    const button = node.onClick ? node : node.children[0].props;
    button.onClick();
    return draw();
  };
  expect(draw()).not.toContain('data-testid="tool-call-card"');
  click("worked-summary-group");
  if (!command) click("tool-group-collapsible");
  return { click, readFile, html: click("tool-call-toggle") };
}

describe("#216 tool result previews", () => {
  it("keeps a 26-line Read fully visible without a toggle", async () => {
    const text = await readLines(26, "VISIBLE_MIDDLE");
    const { html } = canvas([text]);
    expect(html).toContain(text);
    expect(html).not.toContain("tool-output-toggle");
  });

  it.each(["en-US", "zh-CN"] as const)("reveals and refolds the exact 27-line Read in %s", async (mode) => {
    const text = await readLines(27, "LINE_14_MARKER");
    expect(text.split("\n")[13]).toBe("14| LINE_14_MARKER");
    const { click, html } = canvas([text], mode);
    const marker = mode === "zh-CN" ? "…（已省略 11 行）…" : "… (11 lines omitted) …";
    expect(html).toContain(`8| row 8\n${marker}\n20| row 20`);
    expect(html).not.toContain("LINE_14_MARKER");
    expect(html).toContain(mode === "zh-CN" ? "展开全部 27 行输出" : "Show all 27 output lines");
    const full = click("tool-output-toggle");
    expect(full).toContain(text);
    expect(full).not.toContain(marker);
    expect(full).toContain(mode === "zh-CN" ? "收起" : "Show less");
    expect(full).toMatch(/<pre id="([^"]+)"[^>]*>[\s\S]*?<\/pre><button[^>]+aria-controls="\1" aria-expanded="true"/);
    const refolded = click("tool-output-toggle");
    expect(refolded).toContain(marker);
    expect(refolded).not.toContain("LINE_14_MARKER");
    expect(refolded).toMatch(/data-testid="tool-output-toggle"[^>]+aria-expanded="false"/);
  });

  it("reveals all 180 returned lines of one Read, preserving indentation and blank space", async () => {
    const text = await readLines(180, "  SINGLE_MIDDLE\t保留空格  ");
    const { click, html, readFile } = canvas([text]);
    expect(html).toContain("Show all 180 output lines");
    expect(html).not.toContain("SINGLE_MIDDLE");
    const full = click("tool-output-toggle");
    expect(full).toContain("91|   SINGLE_MIDDLE\t保留空格  \n");
    expect(full).toContain(text);
    expect(click("tool-output-toggle")).toContain("164 lines omitted");
    expect(readFile).not.toHaveBeenCalled();
  });

  it("keeps two long grouped Reads independently expandable", async () => {
    const first = await readLines(90, "FIRST_MIDDLE");
    const second = await readLines(130, "SECOND_MIDDLE");
    const { click } = canvas([first, second]);
    const folded = click("tool-call-toggle", 1);
    expect(folded.match(/data-testid="tool-output-toggle"/g)).toHaveLength(2);
    expect(folded).not.toMatch(/FIRST_MIDDLE|SECOND_MIDDLE/);
    const one = click("tool-output-toggle", 1);
    expect(one).toContain(second);
    expect(one).not.toContain("FIRST_MIDDLE");
    const both = click("tool-output-toggle");
    expect(both).toContain(first);
    expect(both).toContain(second);
    expect(click("tool-output-toggle", 1)).not.toContain("SECOND_MIDDLE");
  });

  it("only reveals the retained text of a budgeted Read, including its upstream omission notice", async () => {
    const text = await readLines(120, "OUTSIDE_BUDGET", 40);
    expect(text).toContain("[truncated: omitted");
    const { click, readFile } = canvas([text]);
    const full = click("tool-output-toggle");
    expect(full).toContain(text);
    expect(full).not.toContain("OUTSIDE_BUDGET");
    expect(readFile).not.toHaveBeenCalled();
  });

  it.each([false, true])("preserves redaction and streamer blur on reveal (block blur %s)", async (streamerBlurOutputs) => {
    const text = await readLines(55, "PrivateTeam reviewer@example.test");
    const { click, html } = canvas([text], "en-US", { streamerMode: true, streamerTerms: ["PrivateTeam"], streamerBlurOutputs });
    expect(html).not.toMatch(/PrivateTeam|reviewer@example/);
    const full = click("tool-output-toggle");
    expect(full).toContain("r•••@•••");
    expect(full).not.toContain("reviewer@example.test");
    if (streamerBlurOutputs) expect(full).toMatch(/<pre[^>]*zenshi-streamer-blur[^>]*data-testid="streamer-blur-block"/);
    else expect(full).toContain('data-testid="streamer-blur-span">PrivateTeam</span>');
    expect(click("tool-output-toggle")).not.toContain("PrivateTeam");
  });

  it("keeps the standalone command disclosure and allows collapsing it again", async () => {
    const text = await readLines(90, "COMMAND_MIDDLE");
    const { click, html } = canvas([text], "zh-CN", { command: true });
    expect(html).toContain("展开全部 90 行终端输出");
    expect(click("tool-output-toggle")).toContain(text);
    expect(click("tool-output-toggle")).not.toContain("COMMAND_MIDDLE");
  });

  it("redacts a multiline secret crossing the preview boundary before slicing", () => {
    // The label is omitted on line 19, while the value is in the visible tail on line 20.
    const lines = Array<string>(27).fill("row");
    lines[18] = "api_key:";
    lines[19] = "private-fragment";
    const view = prepareToolOutput(lines.join("\r\n"), { isRunning: false, isZh: false, streamerMode: true });
    expect(view.preview?.text).toContain("… (11 lines omitted) …\n••••••••\n");
    expect(view.preview?.text).not.toContain("private-fragment");
    expect(view.text).toContain("api_key:\r\n••••••••\r\n");
    expect(view.text).not.toContain("private-fragment");
  });

  it("leaves a single long line, empty results and live output unfolded", () => {
    const settings = { isRunning: false, isZh: false, streamerMode: false };
    for (const text of ["", "x".repeat(12000)]) {
      expect(prepareToolOutput(text, settings)).toEqual({ text, preview: null });
    }
    const live = "line\r\n".repeat(60);
    expect(prepareToolOutput(live, { ...settings, isRunning: true })).toEqual({ text: live, preview: null });
  });
});
