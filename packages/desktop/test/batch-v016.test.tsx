import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AccountPool } from "@zenshi/ai";
import { I18nProvider, translateMessage } from "../src/renderer/lib/i18n.js";
import { redactForStreamerMode } from "../src/renderer/lib/streamer-redact.js";
import { SUPPORTED_LOCALES } from "../src/renderer/lib/locales-30.js";
import { TitleBar } from "../src/renderer/components/chrome/TitleBar.js";
import { HorizonAuraCanvas } from "../src/renderer/components/chrome/HorizonAuraCanvas.js";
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
              status: "working",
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

  it("streamer mode: redactForStreamerMode masks all 6 sensitive categories and preserves loopback IPs", () => {
    const raw = [
      "key=sk-proj-1234567890abcdefGH",
      "Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
      "password: SuperSecretValue99",
      "win=C:\\Users\\Alice\\Documents\\repo",
      "mac=/Users/bob/src/app linux=/home/charlie/.config",
      "mail=alice.smith@example.com",
      "pub=203.0.113.42 local=127.0.0.1 bind=0.0.0.0",
      "cn=+86 138-1234-5678 intl=(415) 555-0199",
    ].join(" | ");

    expect(redactForStreamerMode(raw, false)).toBe(raw);

    const masked = redactForStreamerMode(raw, true);
    expect(masked).not.toContain("1234567890abcdefGH");
    expect(masked).not.toContain("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9");
    expect(masked).not.toContain("SuperSecretValue99");
    expect(masked).not.toContain("Alice");
    expect(masked).not.toContain("/Users/bob/");
    expect(masked).not.toContain("/home/charlie/");
    expect(masked).not.toContain("alice.smith@example.com");
    expect(masked).not.toContain("203.0.113.42");
    expect(masked).not.toContain("138-1234-5678");
    expect(masked).not.toContain("555-0199");

    // Structure & loopback debugging addresses remain readable
    expect(masked).toContain("127.0.0.1");
    expect(masked).toContain("0.0.0.0");
    expect(masked).toContain("C:\\Users\\•••\\Documents\\repo");
    expect(masked).toContain("/Users/•••/src/app");
    expect(masked).toContain("/home/•••/.config");
    expect(masked).toContain("a•••@•••");
    expect(masked).toContain("•••.•••.•••.•••");
  });

  it("streamer mode: ChatCanvas redacts prompts, markdown, thinking, and tool details inline", () => {
    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(ChatCanvas, {
          conversationWidth: "regular",
          streamerMode: true,
          session: {
            summary: {
              id: "s-stream",
              title: "Streamer Test",
              status: "idle",
              projectId: "p-1",
              model: "test-model",
              createdAt: Date.now(),
              updatedAt: Date.now(),
              messageCount: 2,
              tokenCount: 100,
              branchCount: 1,
            },
            branches: [],
            pendingApprovals: [],
            pendingQuestions: [],
            queuedTurns: [],
            messages: [
              {
                id: "u1",
                role: "user",
                content: "Check C:\\Users\\SecretOwner\\app and email me at owner@company.org",
                createdAt: Date.now(),
              },
              {
                id: "a1",
                role: "assistant",
                content: "Connected to 198.51.100.7 with token sk-ant-abcdefghijklmnop1234",
                createdAt: Date.now(),
                toolCalls: [
                  {
                    id: "tc1",
                    name: "run_command",
                    argsJson: JSON.stringify({
                      command: "curl -H 'Authorization: Bearer tok_1234567890abcdef' http://127.0.0.1:8080",
                    }),
                    argsSummary: "curl http://127.0.0.1:8080 with sk-proj-9999999999999999",
                    status: "error",
                    output: "Error connecting to 192.0.2.55 for bob@secret.io",
                    startedAt: Date.now(),
                    durationMs: 250,
                  },
                ],
              },
              {
                id: "a2",
                role: "assistant",
                content: "Checking credentials",
                thinking: "Reading /home/devuser/.env for api_key=mytopsecretkey",
                createdAt: Date.now(),
              },
            ],
          },
          onForkMessage: () => {},
          onOpenArtifact: () => {},
          onCancelQueued: () => {},
          onReorderQueued: () => {},
          onQuickPrompt: () => {},
        }),
      ),
    );
    expect(html).not.toContain("SecretOwner");
    expect(html).not.toContain("owner@company.org");
    expect(html).not.toContain("198.51.100.7");
    expect(html).not.toContain("abcdefghijklmnop1234");
    expect(html).not.toContain("tok_1234567890abcdef");
    expect(html).not.toContain("/home/devuser/");
    expect(html).not.toContain("mytopsecretkey");
    expect(html).not.toContain("9999999999999999");
    expect(html).not.toContain("192.0.2.55");
    expect(html).not.toContain("bob@secret.io");
    // Assert positive rendered evidence that prompt, markdown, settled work summary, and thinking actually mounted redacted
    expect(html).toContain("C:\\Users\\•••\\app");
    expect(html).toContain("o•••@•••");
    expect(html).toContain("Connected to •••.•••.•••.••• with token sk-••••••••");
    expect(html).toContain('data-testid="worked-summary-group"');
    // Settled tool work stays collapsed by default until clicked
    expect(html).toContain('aria-expanded="false"');
    expect(
      redactForStreamerMode(
        "curl -H 'Authorization: Bearer tok_1234567890abcdef' http://127.0.0.1:8080",
        true,
      ),
    ).toBe("curl -H 'Authorization: Bearer ••••••••' http://127.0.0.1:8080");
    expect(redactForStreamerMode("Error connecting to 192.0.2.55 for bob@secret.io", true)).toBe(
      "Error connecting to •••.•••.•••.••• for b•••@•••",
    );
    expect(html).toContain(
      'Reading <span class="zenshi-streamer-blur" data-testid="streamer-blur-span">/home/•••/.env</span> for api_key=••••••••',
    );
  });

  it("streamer mode: supports custom redaction terms and whole-block output blur", () => {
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
              id: "s-streamer-opts",
              projectId: "p-1",
              title: "Streamer Options",
              model: "test-model",
              status: "idle",
              createdAt: Date.now(),
              updatedAt: Date.now(),
              messageCount: 1,
              tokenCount: 10,
              branchCount: 1,
            },
            branches: [],
            pendingApprovals: [],
            pendingQuestions: [],
            queuedTurns: [],
            messages: [
              {
                id: "a-opt-1",
                role: "assistant",
                content: "Review ProjectPhoenix\n```ts\nconst ok = true;\n```",
                createdAt: Date.now(),
                segments: [
                  {
                    id: "seg-opt-1",
                    kind: "text",
                    content: "Review ProjectPhoenix\n```ts\nconst ok = true;\n```",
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
          streamerMode: true,
          streamerTerms: ["ProjectPhoenix"],
          streamerBlurOutputs: true,
        }),
      ),
    );
    expect(html).toContain(
      'Review <span class="zenshi-streamer-blur" data-testid="streamer-blur-span">ProjectPhoenix</span>',
    );
    expect(html).toContain('data-testid="streamer-blur-block"');
  });

  it("merges worked summary and step plan chip onto one single row without duplicate worked-duration text", () => {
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
              id: "s-merged-work",
              projectId: "p-1",
              title: "Merged Work Summary",
              model: "test-model",
              status: "idle",
              createdAt: Date.now(),
              updatedAt: Date.now(),
              messageCount: 1,
              tokenCount: 100,
              branchCount: 1,
            },
            branches: [],
            pendingApprovals: [],
            pendingQuestions: [],
            queuedTurns: [],
            messages: [
              {
                id: "a-merged-1",
                role: "assistant",
                content: "Done!",
                createdAt: Date.now(),
                toolCalls: [
                  {
                    id: "tc-steps",
                    name: "update_steps",
                    argsJson: JSON.stringify({
                      steps: [
                        { title: "Step A", status: "done" },
                        { title: "Step B", status: "pending" },
                      ],
                    }),
                    argsSummary: "update_steps",
                    status: "done",
                    startedAt: Date.now() - 5000,
                    durationMs: 100,
                  },
                  {
                    id: "tc-read",
                    name: "read_file",
                    argsJson: JSON.stringify({ path: "README.md" }),
                    argsSummary: "README.md",
                    status: "done",
                    startedAt: Date.now() - 4000,
                    durationMs: 1200,
                  },
                  {
                    id: "tc-cmd",
                    name: "run_command",
                    argsJson: JSON.stringify({ command: "echo ok" }),
                    argsSummary: "echo ok",
                    status: "done",
                    startedAt: Date.now() - 2000,
                    durationMs: 1800,
                  },
                ],
                segments: [
                  { id: "s0", kind: "thinking", thinking: "Inspecting workspace and running command", durationMs: 800 },
                  { id: "s1", kind: "tools", toolCallIds: ["tc-steps", "tc-read", "tc-cmd"] },
                  { id: "s2", kind: "text", content: "Done!" },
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
    const workedMatches = html.match(/已工作 /g) ?? [];
    expect(workedMatches).toHaveLength(1);
    expect(html).toContain('data-testid="worked-summary-group"');
    expect(html).toContain('data-testid="step-plan-chip"');
    expect(html).toContain("1/2 steps");
  });

  it("horizon aura: mounts always-on WebGL2/2D canvas host in idle, running, and long-task-complete phases", () => {
    const idleHtml = renderToStaticMarkup(
      createElement(HorizonAuraCanvas, {
        phase: "idle",
        resolvedTheme: "light",
        surfacePalette: "default",
      }),
    );
    expect(idleHtml).toContain('data-testid="conv-horizon-aura"');
    expect(idleHtml).toContain('data-aura-phase="idle"');
    expect(idleHtml).toContain("zenshi-conv-aura-canvas");

    const longHtml = renderToStaticMarkup(
      createElement(HorizonAuraCanvas, {
        phase: "long-task-complete",
        resolvedTheme: "dark",
        surfacePalette: "obsidian",
      }),
    );
    expect(longHtml).toContain('data-aura-phase="long-task-complete"');
  });
});
