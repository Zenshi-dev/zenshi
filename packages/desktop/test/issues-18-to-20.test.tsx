import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChatCanvas, extractLatestThinkingHeadline } from "../src/renderer/components/chat/ChatCanvas.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";

describe("Issues #18–#20 regressions", () => {
  it("#18: strips paired bold markers cleanly from live thinking headlines without leaking trailing **", () => {
    expect(extractLatestThinkingHeadline("**Checking candidate client assets**")).toBe(
      "Checking candidate client assets",
    );
    expect(extractLatestThinkingHeadline("- **Inspecting `~/.zenshi/mcp.json`**")).toBe(
      "Inspecting ~/.zenshi/mcp.json",
    );
    expect(extractLatestThinkingHeadline("**Heading**")).toBe("Heading");
  });

  it("#18: renders bold Markdown inside thinking body and applies focus-visible outline hygiene", () => {
    const now = Date.now();
    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(ChatCanvas, {
          conversationWidth: "regular",
          savedScrollTop: 0,
          resolvedTheme: "light",
          session: {
            summary: {
              id: "sess-iss18",
              projectId: "proj-1",
              title: "Thinking UI",
              cwd: "/repo",
              model: "gpt-5.4",
              groupId: "group/default",
              reasoningEffort: "high",
              status: "working",
              unreadCount: 0,
              messageCount: 2,
              leafId: "a1",
              branchCount: 1,
              updatedAt: now,
              contextUsedTokens: 0,
              contextWindowTokens: 128000,
              cacheHitRatePct: 0,
              estimatedCostUsd: 0,
            },
            branches: [],
            queuedTurns: [],
            messages: [
              { id: "u1", parentId: null, role: "user", content: "Check assets", createdAt: now - 3000 },
              {
                id: "a1",
                parentId: "u1",
                role: "assistant",
                content: "",
                thinking: "**Checking candidate client assets**\n\nInspecting `assets.json` now.",
                createdAt: now - 2000,
                segments: [
                  {
                    id: "seg-think",
                    kind: "thinking",
                    thinking: "**Checking candidate client assets**\n\nInspecting `assets.json` now.",
                  },
                ],
              },
            ],
          },
          onScrollPositionChange: () => {},
          onForkMessage: () => {},
          onOpenArtifact: () => {},
          onCancelQueued: () => {},
          onReorderQueued: () => {},
          onQuickPrompt: () => {},
        }),
      ),
    );

    expect(html).toContain("outline-none");
    expect(html).toContain("focus-visible:outline-none");
    expect(html).toContain("Checking candidate client assets");
    expect(html).not.toContain("Checking candidate client assets**");
    expect(html).toContain("<strong");
    expect(html).toContain("max-h-64 overflow-y-auto");
  });
});
