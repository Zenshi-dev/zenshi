import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AccountPool } from "@zenshi/ai";
import { I18nProvider, translateMessage } from "../src/renderer/lib/i18n.js";
import { SUPPORTED_LOCALES } from "../src/renderer/lib/locales-30.js";
import { TitleBar } from "../src/renderer/components/chrome/TitleBar.js";
import { SubagentsTab } from "../src/renderer/components/aux-pane/SubagentsTab.js";
import { ChatCanvas } from "../src/renderer/components/chat/ChatCanvas.js";
import { ComposerMascotRig } from "../src/renderer/components/mascot/ComposerMascotRig.js";

describe("v0.1.6 batch fixes (#1–#11)", () => {
  it("#2: AccountPool ignores sub-250ms buffered bursts when updating avgTps", () => {
    const pool = new AccountPool({
      endpoints: [
        {
          id: "ep-king",
          dialect: "openai-responses",
          baseUrl: "https://relay.example.com/v1",
          model: "gpt-6.3-astra",
        },
      ],
    });
    // Buffered burst: 11550ms latency, 11500ms TTFT -> 50ms window with 500 tokens must NOT poison avgTps!
    pool.recordSuccess("ep-king", 11550, 20_000, { ttftMs: 11500, outputTokens: 500 });
    expect(pool.getHealth("ep-king")?.avgTps).toBeUndefined();

    // Non-streaming JSON response must NOT poison avgTps
    pool.recordSuccess("ep-king", 5000, 26_000, { ttftMs: 1000, outputTokens: 100, isBuffered: true });
    expect(pool.getHealth("ep-king")?.avgTps).toBeUndefined();

    // Real streaming response: 10s total, 2s TTFT -> 8s decode, 120 tokens -> 15.0 tok/s
    pool.recordSuccess("ep-king", 10_000, 40_000, { ttftMs: 2_000, outputTokens: 120 });
    expect(pool.getHealth("ep-king")?.avgTps).toBe(15);
  });

  it("#3: ChatCanvas defers inline artifact cards until active streaming completes", () => {
    const baseSession = {
      summary: {
        id: "s1",
        projectId: "",
        title: "HTML",
        cwd: "D:/Zenshi",
        model: "group/smart",
        groupId: "group/smart",
        reasoningEffort: "medium" as const,
        status: "working" as const,
        unreadCount: 0,
        messageCount: 1,
        leafId: "a1",
        branchCount: 1,
        updatedAt: 1000,
        contextUsedTokens: 0,
        contextWindowTokens: 128000,
        cacheHitRatePct: 0,
        estimatedCostUsd: 0,
      },
      messages: [
        {
          id: "a1",
          parentId: null,
          role: "assistant" as const,
          content: "Building...",
          createdAt: 1000,
          artifacts: [
            {
              id: "art-1",
              title: "jelly-island.html",
              kind: "html" as const,
              content: "<html></html>",
              createdAt: 1000,
              updatedAt: 1000,
            },
          ],
        },
      ],
      queuedTurns: [],
      branches: [],
    };

    const streamingHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(ChatCanvas, {
          session: baseSession,
          conversationWidth: "760px",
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
    expect(streamingHtml).not.toContain("jelly-island.html");

    const doneHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(ChatCanvas, {
          session: { ...baseSession, summary: { ...baseSession.summary, status: "done" } },
          conversationWidth: "760px",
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
    expect(doneHtml).toContain("jelly-island.html");
  });

  it("#5: ChatCanvas shows clickable swarm hint link on swarm tool call rows", () => {
    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(ChatCanvas, {
          session: {
            summary: {
              id: "s1",
              projectId: "",
              title: "Swarm",
              cwd: "D:/Zenshi",
              model: "group/smart",
              groupId: "group/smart",
              reasoningEffort: "medium",
              status: "done",
              unreadCount: 0,
              messageCount: 1,
              leafId: "a1",
              branchCount: 1,
              updatedAt: 1000,
              contextUsedTokens: 0,
              contextWindowTokens: 128000,
              cacheHitRatePct: 0,
              estimatedCostUsd: 0,
            },
            messages: [
              {
                id: "a1",
                parentId: null,
                role: "assistant",
                content: "",
                createdAt: 1000,
                toolCalls: [
                  {
                    id: "tc-sw",
                    name: "swarm",
                    argsSummary: "action=status",
                    argsJson: '{"action":"status"}',
                    status: "done",
                    startedAt: 1000,
                    durationMs: 120,
                  },
                ],
              },
            ],
            queuedTurns: [],
            branches: [],
          },
          conversationWidth: "760px",
          savedScrollTop: 0,
          onScrollPositionChange: () => {},
          onForkMessage: () => {},
          onOpenArtifact: () => {},
          onOpenAuxTab: () => {},
          onCancelQueued: () => {},
          onReorderQueued: () => {},
          onQuickPrompt: () => {},
        }),
      ),
    );
    expect(html).toContain("open-swarm-hint-btn");
    expect(html).toContain("查看蜂群");
  });

  it("#7: SubagentsTab uses sticky session group header", () => {
    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(SubagentsTab, {
          subagents: [
            {
              id: "sub-1",
              parentSessionId: "sess-fa8505e9",
              name: "@review-1",
              role: "Swarm Worker",
              status: "done",
              model: "gpt-6.3-astra",
              tokenUsage: {
                inputTokens: 10,
                outputTokens: 10,
                cacheReadTokens: 0,
                cacheWriteTokens: 0,
                totalTokens: 20,
              },
              startedAt: 1000,
              completedAt: 2000,
              summary: "done",
            },
          ],
        }),
      ),
    );
    expect(html).toContain("sticky top-0 z-10");
    expect(html).toContain("sess-fa8505e9");
  });

  it("#8 & #10a: mascots renamed to Zen/Shi (no flower crest) and icons renamed to 默认浅色 / Zenshi Dark / Zenshi Light", () => {
    expect(translateMessage("zh-CN", "settings.mascot.obsidian")).toBe("Zen");
    expect(translateMessage("zh-CN", "settings.mascot.cobalt")).toBe("Shi");
    expect(translateMessage("zh-CN", "settings.appIcon.portraitLight")).toBe("默认浅色");
    expect(translateMessage("zh-CN", "settings.appIcon.starflowerDark")).toBe("Zenshi Dark");
    expect(translateMessage("zh-CN", "settings.appIcon.starflowerLight")).toBe("Zenshi Light");
    for (const loc of SUPPORTED_LOCALES) {
      expect(translateMessage(loc.code, "settings.mascot.obsidian")).toBe("Zen");
      expect(translateMessage(loc.code, "settings.mascot.cobalt")).toBe("Shi");
      expect(translateMessage(loc.code, "settings.appIcon.starflowerDark")).toBe("Zenshi Dark");
      expect(translateMessage(loc.code, "settings.appIcon.starflowerLight")).toBe("Zenshi Light");
    }

    const zenHtml = renderToStaticMarkup(
      createElement(ComposerMascotRig, {
        styleMode: "obsidian",
        isStreaming: false,
        isThinking: false,
        hasError: false,
        hasPendingApproval: false,
        activeGoalRunning: false,
        swarmWorkerCount: 0,
        reasoningEffort: "medium",
        draftText: "",
        caretRatio: 0.5,
        isInputFocused: false,
        yieldPeek: false,
        reducedMotion: true,
      }),
    );
    expect(zenHtml).toContain('aria-label="Zen"');
  });

  it("#9: TitleBar renders interactive click-to-rename title button when onRenameSession is provided", () => {
    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(TitleBar, {
          platform: "win32",
          isMaximized: false,
          resolvedTheme: "light",
          sidebarOpen: true,
          auxPaneOpen: false,
          activeSection: "chat",
          activeSessionId: "sess-1",
          activeThreadTitle: "审查当前未提交的代码变更",
          onRenameSession: () => {},
          activeAgentCount: 0,
          onToggleSidebar: () => {},
          onToggleAuxPane: () => {},
          onToggleTheme: () => {},
          onOpenCommandPalette: () => {},
          onClickActiveAgents: () => {},
          onMinimize: () => {},
          onToggleMaximize: () => {},
          onClose: () => {},
        }),
      ),
    );
    expect(html).toContain('data-testid="session-title-rename-btn"');
    expect(html).toContain("cursor-text");
    expect(html).toContain("审查当前未提交的代码变更");
  });
});
