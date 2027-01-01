import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BASH_TOOL_SCHEMA, measureBasePromptBudget } from "@zenshi/core";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import { ChatCanvas } from "../src/renderer/components/chat/ChatCanvas.js";
import type { ChatMessage, SessionDetail } from "../src/shared/contracts.js";

function renderCanvas(messages: readonly ChatMessage[], status: "working" | "done" = "done"): string {
  const session: SessionDetail = {
    summary: {
      id: "s-parity",
      projectId: "",
      title: "Parity test",
      cwd: "/repo",
      model: "group/smart",
      groupId: "group/smart",
      reasoningEffort: "medium",
      status,
      unreadCount: 0,
      messageCount: messages.length,
      leafId: messages[messages.length - 1]?.id ?? null,
      branchCount: 1,
      updatedAt: Date.now(),
      contextUsedTokens: 0,
      contextWindowTokens: 128000,
      cacheHitRatePct: 0,
      estimatedCostUsd: 0,
    },
    messages: [...messages],
    queuedTurns: [],
    branches: [],
  };
  return renderToStaticMarkup(
    createElement(
      I18nProvider,
      { mode: "zh-CN" },
      createElement(ChatCanvas, {
        session,
        conversationWidth: "760px",
        resolvedTheme: "light",
        savedScrollTop: 0,
        onScrollPositionChange: () => {},
        onForkMessage: () => {},
        onOpenArtifact: () => {},
        onCancelQueued: () => {},
        onReorderQueued: () => {},
        onQuickPrompt: () => {},
      }),
    ),
  );
}

describe("Execution stream, command summary, tool-group, timer & Steps behavior", () => {
  it("exposes toolSummary on bash schema while keeping core prompt budget under 1000 tokens", () => {
    const props = BASH_TOOL_SCHEMA.parameters["properties"] as Record<string, unknown>;
    expect(props["toolSummary"]).toBeTruthy();
    const budget = measureBasePromptBudget();
    expect(budget.withinBudget).toBe(true);
    expect(budget.totalTokens).toBeLessThan(1000);
  });

  it("renders standalone bash with clean toolSummary, no verb/$ prefix, and no settled right-side duration", () => {
    const now = Date.now();
    const html = renderCanvas(
      [
        { id: "u1", parentId: null, role: "user", content: "Check services", createdAt: now - 9000 },
        {
          id: "a1",
          parentId: "u1",
          role: "assistant",
          content: "先检查服务。",
          createdAt: now - 8000,
          toolCalls: [
            {
              id: "tc-bash-1",
              name: "bash",
              argsSummary: "",
              argsJson: JSON.stringify({
                command: "$ErrorActionPreference='SilentlyContinue' Get-Service",
                toolSummary: "检查系统服务状态",
              }),
              status: "done",
              startedAt: now - 7500,
              durationMs: 7200,
              output: "OK",
            },
          ],
          segments: [
            { id: "s1", kind: "text", content: "先检查服务。" },
            { id: "s2", kind: "tools", toolCallIds: ["tc-bash-1"] },
          ],
        },
      ],
      "working",
    );

    expect(html).toContain("检查系统服务状态");
    expect(html).not.toContain("执行命令 $");
    expect(html).not.toContain("$ErrorActionPreference");
    expect(html).not.toContain("7.2s");
    expect(html).not.toContain('data-testid="tool-group-collapsible"');
  });

  it("groups single non-terminal tool into ToolGroupCollapsible and hides elapsed timer once settled", () => {
    const now = Date.now();
    const htmlLive = renderCanvas(
      [
        { id: "u1", parentId: null, role: "user", content: "Inspect", createdAt: now - 9000 },
        {
          id: "a1",
          parentId: "u1",
          role: "assistant",
          content: "",
          createdAt: now - 8000,
          toolCalls: [
            {
              id: "tc-read-done",
              name: "read",
              argsSummary: "src/index.ts",
              argsJson: JSON.stringify({ path: "src/index.ts" }),
              status: "done",
              startedAt: now - 6000,
              durationMs: 1400,
              output: "export {};",
            },
            {
              id: "tc-edit-run",
              name: "edit",
              argsSummary: "src/index.ts",
              argsJson: JSON.stringify({ path: "src/index.ts" }),
              status: "running",
              startedAt: now - 2500,
            },
          ],
          segments: [
            { id: "s1", kind: "tools", toolCallIds: ["tc-read-done"] },
            { id: "s-mid", kind: "text", content: "继续编辑文件。" },
            { id: "s2", kind: "tools", toolCallIds: ["tc-edit-run"] },
          ],
        },
      ],
      "working",
    );

    // Settled single read collapses into ToolGroupCollapsible without elapsed timer;
    // running edit collapses into ToolGroupCollapsible WITH live elapsed timer.
    expect(htmlLive).toContain("已探索文件");
    expect(htmlLive).toContain("正在编辑文件…");
    const elapsedMatches = htmlLive.match(/data-testid="tool-group-elapsed"/g) ?? [];
    expect(elapsedMatches.length).toBe(1);
  });

  it("collapses even a 1-tool settled turn into worked-summary-group with integer duration and collapses Steps on completion while expanding Steps while running", () => {
    const now = Date.now();
    const messages: ChatMessage[] = [
      { id: "u1", parentId: null, role: "user", content: "Run checklist", createdAt: now - 29_000 },
      {
        id: "a1",
        parentId: "u1",
        role: "assistant",
        content: "All done.",
        createdAt: now - 28_000,
        toolCalls: [
          {
            id: "tc-steps",
            name: "update_steps",
            argsSummary: "",
            argsJson: JSON.stringify({
              steps: [
                { title: "Inspect config", status: "done" },
                { title: "Apply patch", status: "in_progress" },
                { title: "Run verification", status: "pending" },
              ],
            }),
            status: "done",
            startedAt: now - 27_000,
            durationMs: 10,
          },
          {
            id: "tc-bash-only",
            name: "bash",
            argsSummary: "",
            argsJson: JSON.stringify({ command: "pnpm test", toolSummary: "Run test suite" }),
            status: "done",
            startedAt: now - 26_000,
            durationMs: 7200,
            output: "PASS",
          },
        ],
        segments: [
          { id: "s1", kind: "tools", toolCallIds: ["tc-steps", "tc-bash-only"] },
          { id: "s2", kind: "text", content: "All done." },
        ],
      },
    ];

    // While running: Steps card is expanded by default
    const liveHtml = renderCanvas(messages, "working");
    expect(liveHtml).toContain('data-testid="step-plan-chip" aria-expanded="true"');

    // After turn finishes: Steps collapses to compact chip, and single-tool turn collapses into `已工作 7s` (integer seconds)
    const settledHtml = renderCanvas(messages, "done");
    expect(settledHtml).toContain('data-testid="worked-summary-group"');
    expect(settledHtml).toContain("已工作 7s");
    expect(settledHtml).not.toContain("已工作 7.2s");
    expect(settledHtml).toContain('data-testid="step-plan-chip" aria-expanded="false"');
  });
});
