import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  openaiChatTranslator,
  openaiResponsesTranslator,
} from "@zenshi/ai";
import { createDefaultSettings } from "../src/main/workspace-service.js";
import { TitleBar } from "../src/renderer/components/chrome/TitleBar.js";
import { BrowserTab } from "../src/renderer/components/aux-pane/BrowserTab.js";
import { SubagentsTab } from "../src/renderer/components/aux-pane/SubagentsTab.js";
import { SessionProgressBar } from "../src/renderer/components/chat/SessionProgressBar.js";
import { OnboardingGate } from "../src/renderer/components/onboarding/OnboardingGate.js";
import {
  ChatCanvas,
  InlineDiffView,
  healStreamingMarkdown,
} from "../src/renderer/components/chat/ChatCanvas.js";
import { PeriodicModelConsole } from "../src/renderer/components/composer/PeriodicModelConsole.js";
import { QuotaVialPopover } from "../src/renderer/components/composer/QuotaVialPopover.js";
import { Sidebar } from "../src/renderer/components/sidebar/Sidebar.js";
import {
  appendSegmentTextDelta,
  appendSegmentThinkingDelta,
  appendSegmentToolCall,
  freezeTrailingThinkingSegment,
} from "../src/shared/contracts.js";
import type { ZenshiDesktopClient } from "../src/renderer/lib/client.js";
import {
  createDefaultStageLayout,
  RouteFlightEngine,
} from "../src/renderer/components/route-graph/flight-engine.js";
import { RouteGraphCanvas } from "../src/renderer/components/route-graph/RouteGraphCanvas.js";
import { FloatingRouteHud } from "../src/renderer/components/route-graph/FloatingRouteHud.js";
import { SettingsView } from "../src/renderer/components/settings/SettingsView.js";
import { PluginsView } from "../src/renderer/components/sidebar/PluginsView.js";
import { I18nProvider, preloadExtraLocales, translateMessage } from "../src/renderer/lib/i18n.js";
import {
  computeStudioThemeCssVars,
  computeWcagContrastRatio,
  DARK_THEME_PRESETS,
  LIGHT_THEME_PRESETS,
  parseThemeBundleJson,
} from "../src/shared/theme-presets.js";

describe("Frontier Studio UI & Zero-Lag Topology Upgrades", () => {
  it("keeps RouteFlightEngine at 0 active rAF and 0 active intervals when subscribed at idle", () => {
    let activeRafs = 0;
    let activeIntervals = 0;
    const layout = createDefaultStageLayout(["sess-1"], ["ep-1", "ep-2"]);
    const engine = new RouteFlightEngine({
      layout,
      timers: {
        now: () => 1_000,
        requestAnimationFrame: () => {
          activeRafs += 1;
          return activeRafs;
        },
        cancelAnimationFrame: () => {
          activeRafs = Math.max(0, activeRafs - 1);
        },
        setInterval: () => {
          activeIntervals += 1;
          return activeIntervals;
        },
        clearInterval: () => {
          activeIntervals = Math.max(0, activeIntervals - 1);
        },
      },
    });

    const unsub = engine.subscribe(() => {});
    expect(engine.isRafRunning()).toBe(false);
    expect(activeRafs).toBe(0);
    expect(activeIntervals).toBe(0);

    unsub();
    engine.dispose();
  });

  it("renders live-only RouteGraphCanvas with float-to-chat toggle and FloatingRouteHud without fake replay or dry-run controls", () => {
    const settings = createDefaultSettings();
    const endpoints = [
      {
        id: "ep-1",
        label: "Claude Sonnet 5.5",
        dialect: "anthropic-messages" as const,
        baseUrl: "https://api.anthropic.com",
        model: "claude-sonnet-5-5",
        billing: "subscription" as const,
        tier: "flagship" as const,
        priority: 1,
        weight: 100,
        enabled: true,
        hasApiKey: true,
        health: "healthy" as const,
      },
    ];
    const html = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <RouteGraphCanvas
          routing={settings.routing}
          activeGroup={settings.routing.groups[0]!}
          endpoints={endpoints}
          onToggleFloatingHud={() => {}}
        />
      </I18nProvider>,
    );

    expect(html).toContain('data-testid="route-graph-live"');
    expect(html).toContain('data-testid="route-float-to-chat-btn"');
    expect(html).toContain("悬浮到会话");
    expect(html).not.toContain('data-testid="route-dry-run-preview"');
    expect(html).not.toContain("路由预演");
    expect(html).not.toContain("预演飞行");
    expect(html).not.toContain("模拟 429");
    expect(html).not.toContain("Simulate 429");

    const hudHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <FloatingRouteHud
          open={true}
          routing={settings.routing}
          activeGroup={settings.routing.groups[0]!}
          endpoints={endpoints}
          onClose={() => {}}
        />
      </I18nProvider>,
    );
    expect(hudHtml).toContain('data-testid="floating-route-hud"');
    expect(hudHtml).toContain('data-testid="floating-route-hud-handle"');
    expect(hudHtml).toContain('data-testid="floating-route-hud-close"');
  });

  it("renders Usage Yearly/Monthly Heatmap, Auto-Memory Governance, and Dev-Link Marketplace tabs", () => {
    const settings = createDefaultSettings();

    const usageHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <SettingsView
          open={true}
          modal={false}
          settings={settings}
          activeTab="usage"
        />
      </I18nProvider>,
    );
    expect(usageHtml).toContain('data-testid="usage-activity-heatmap-card"');
    expect(usageHtml).toContain("热力图");
    expect(usageHtml).toContain("月度日历");
    expect(usageHtml).toContain("本月");
    expect(usageHtml).toContain("近 7 天");
    expect(usageHtml).toContain("近 30 天");
    expect(usageHtml).toContain("近 90 天");
    expect(usageHtml).toContain("缓存节省");

    const memHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <SettingsView
          open={true}
          modal={false}
          settings={settings}
          activeTab="memory-rules"
        />
      </I18nProvider>,
    );
    expect(memHtml).toContain('data-testid="auto-memory-governance-card"');
    expect(memHtml).toContain("自动持久记忆");
    expect(memHtml).toContain("1,375");
    expect(memHtml).toContain("2,200");

    const modelsHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <SettingsView
          open={true}
          modal={false}
          settings={settings}
          activeTab="models-routing"
        />
      </I18nProvider>,
    );
    expect(modelsHtml).toContain("订阅与账号池");

    const pluginsHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <PluginsView
          plugins={[
            {
              id: "dev.plugin.demo",
              name: "demo-dev-plugin",
              version: "0.2.0",
              description: "Live dev plugin",
              category: "plugin",
              author: "koko",
              developmentLink: true,
              capabilities: ["tools.custom"],
              installed: true,
              enabled: true,
              verifiedSignature: false,
              source: "local",
              path: "D:/dev/demo",
            },
          ]}
          activeTopTab="dev-links"
          onTogglePlugin={async () => {}}
          onInstallLocal={async () => {}}
        />
      </I18nProvider>,
    );
    expect(pluginsHtml).toContain('data-testid="plugins-tab-dev-links"');
    expect(pluginsHtml).toContain("Dev Link");
    expect(pluginsHtml).toContain("v0.2.0");

    const titleHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <TitleBar
          platform="win32"
          isMaximized={false}
          resolvedTheme="light"
          surfacePalette="sakura"
          sidebarOpen={true}
          auxPaneOpen={false}
          activeSection="chat"
          activeAgentCount={0}
          onToggleSidebar={() => {}}
          onToggleAuxPane={() => {}}
          onToggleTheme={() => {}}
          onOpenCommandPalette={() => {}}
          onClickActiveAgents={() => {}}
          onMinimize={() => {}}
          onToggleMaximize={() => {}}
          onClose={() => {}}
        />
      </I18nProvider>,
    );
    expect(titleHtml).toContain('data-testid="workbench-titlebar"');
  });

  it("renames permission preset 极速 -> 完全 and provides 18-preset Dual-Mode Theme Engine + Daltonized accessibility", async () => {
    await preloadExtraLocales();
    expect(translateMessage("zh-CN", "composer.permTurbo")).toBe("完全");
    expect(translateMessage("zh-TW", "composer.permTurbo")).toBe("完全");
    expect(translateMessage("zh-CN", "settings.perm.sandboxBypassed")).toContain("完全");

    expect(LIGHT_THEME_PRESETS.length).toBe(9);
    expect(DARK_THEME_PRESETS.length).toBe(13);
    expect(computeWcagContrastRatio("#FFFFFF", "#101114")).toBeGreaterThan(15);

    const settings = createDefaultSettings();
    const tokyoVars = computeStudioThemeCssVars("dark", {
      ...settings.appearance,
      darkThemePreset: "Tokyo Night",
      strongContrast: true,
      daltonized: true,
    });
    expect(tokyoVars["--zenshi-bg"]).toBe("#1A1B26");
    expect(tokyoVars["--zenshi-primary"]).toBe("#7AA2F7");
    // Daltonized mode maps inserted/deleted to blue/amber instead of green/red
    expect(tokyoVars["--zenshi-syntax-inserted"]).toBe("#38BDF8");
    expect(tokyoVars["--zenshi-syntax-deleted"]).toBe("#F59E0B");

    const parsedBundle = parseThemeBundleJson(`{
      // JSONC theme import with comments & trailing comma
      "label": "Custom Midnight",
      "mode": "dark",
      "seeds": {
        "background": "#12131a",
        "foreground": "#e2e8f0",
        "primary": "#38bdf8",
      },
    }`);
    expect(parsedBundle.label).toBe("Custom Midnight");
    expect(parsedBundle.seeds.background).toBe("#12131A");

    const appearanceHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <SettingsView
          open={true}
          modal={false}
          settings={{
            ...settings,
            appearance: { ...settings.appearance, theme: "light" },
          }}
          activeTab="appearance-shortcuts"
        />
      </I18nProvider>,
    );
    expect(appearanceHtml).toContain('data-testid="studio-theme-engine-section"');
    expect(appearanceHtml).toContain('data-testid="theme-light-preset-select"');
    expect(appearanceHtml).not.toContain('data-testid="theme-dark-preset-select"');
    expect(appearanceHtml).not.toContain('data-testid="theme-wcag-badge"');
    expect(appearanceHtml).toContain("色觉辅助");

    const systemAppearanceHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <SettingsView
          open={true}
          modal={false}
          settings={{
            ...settings,
            appearance: { ...settings.appearance, theme: "system" },
          }}
          activeTab="appearance-shortcuts"
        />
      </I18nProvider>,
    );
    expect(systemAppearanceHtml).toContain('data-testid="theme-light-preset-select"');
    expect(systemAppearanceHtml).toContain('data-testid="theme-dark-preset-select"');
  });

  it("renders single-row Omnibox Browser, Built-in AI Search Settings, and monochrome vertical Question Card", () => {
    const settings = createDefaultSettings();
    const browserSettingsHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <SettingsView
          open={true}
          modal={false}
          settings={settings}
          activeTab="browser"
        />
      </I18nProvider>,
    );
    expect(browserSettingsHtml).toContain('data-testid="settings-web-search-section"');
    expect(browserSettingsHtml).toContain('data-testid="settings-web-search-backend"');
    expect(browserSettingsHtml).toContain("内置联网与代码搜索");

    const stubClient = {
      invoke: async () => ({}),
      on: () => () => {},
    } as unknown as ZenshiDesktopClient;
    const browserTabHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <BrowserTab client={stubClient} />
      </I18nProvider>,
    );
    expect(browserTabHtml).toContain('data-testid="browser-url-bar"');
    expect(browserTabHtml).toContain('data-testid="browser-omnibox-pill"');
    expect(browserTabHtml).toContain('data-testid="builtin-browser-placeholder"');

    const chatQuestionHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <ChatCanvas
          session={{
            summary: {
              id: "sess-q",
              projectId: "",
              title: "Question Check",
              cwd: ".",
              model: "claude-sonnet-5-5",
              groupId: "group/smart-default",
              reasoningEffort: "medium",
              status: "waiting",
              unreadCount: 0,
              messageCount: 1,
              leafId: "m1",
              branchCount: 1,
              updatedAt: 1,
              contextUsedTokens: 1200,
              contextWindowTokens: 200_000,
              cacheHitRatePct: 0,
              estimatedCostUsd: 0,
            },
            messages: [
              {
                id: "m1",
                parentId: null,
                role: "assistant",
                content: "请选择部署目标：",
                createdAt: 1,
              },
            ],
            queuedTurns: [],
            branches: [],
          }}
          conversationWidth="760px"
          resolvedTheme="light"
          hasLiveEndpoint={true}
          onConfigureEndpoints={() => {}}
          pendingApprovals={[]}
          onRespondApproval={() => {}}
          pendingQuestions={[
            {
              requestId: "req-1",
              sessionId: "sess-q",
              createdAt: 1,
              questions: [
                {
                  id: "q1",
                  question: "目标运行环境？",
                  options: ["Cloudflare Workers", "Docker Container"],
                  multiSelect: false,
                },
              ],
            },
          ]}
          onRespondQuestion={() => {}}
          savedScrollTop={0}
          onScrollPositionChange={() => {}}
          onForkMessage={() => {}}
          onOpenArtifact={() => {}}
        />
      </I18nProvider>,
    );
    expect(chatQuestionHtml).toContain('data-testid="structured-question-card"');
    expect(chatQuestionHtml).toContain('data-testid="ask-question-writein"');
    expect(chatQuestionHtml).not.toContain("推荐");
  });

  it("renders 18-column Periodic Model Console, Optical Effort Slider, Standing Glass Quota Vial, and Chronological Interleaved Turn Flow", () => {
    const settings = createDefaultSettings();
    // Curated Sakura surface palette yields cleanly even if a non-default light preset was previously selected
    const sakuraVars = computeStudioThemeCssVars("light", {
      ...settings.appearance,
      lightThemePreset: "One Light",
      surfacePalette: "sakura",
    });
    expect(sakuraVars["--zenshi-bg"]).toBeUndefined();

    const sampleEndpoints = [
      {
        id: "ep-1",
        label: "Claude Opus 5.6",
        dialect: "anthropic-messages" as const,
        baseUrl: "https://api.anthropic.com",
        model: "claude-opus-5-6",
        billing: "subscription" as const,
        tier: "flagship" as const,
        priority: 1,
        weight: 100,
        enabled: true,
        hasApiKey: true,
        quotaUsedPct: 18,
        contextWindow: 1_000_000,
        health: "healthy" as const,
      },
      {
        id: "ep-2",
        label: "GPT-6.3a",
        dialect: "openai-responses" as const,
        baseUrl: "https://api.openai.com/v1",
        model: "gpt-6.3a",
        billing: "subscription" as const,
        tier: "flagship" as const,
        priority: 2,
        weight: 90,
        enabled: true,
        hasApiKey: true,
        quotaUsedPct: 12,
        contextWindow: 400_000,
        health: "healthy" as const,
      },
    ];

    const consoleHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <PeriodicModelConsole
          enabledEndpoints={sampleEndpoints}
          routingGroups={settings.routing.groups}
          activeGroupId="group/smart-default"
          reasoningEffort="high"
          onSelectGroup={() => {}}
          onChangeReasoningEffort={() => {}}
          onOpenRoutingSettings={() => {}}
          onClose={() => {}}
          effortLabelFor={(e) => e.toUpperCase()}
        />
      </I18nProvider>,
    );
    expect(consoleHtml).toContain('data-testid="model-picker-list-view"');
    expect(consoleHtml).not.toContain('data-testid="model-picker-periodic-grid"');
    expect(consoleHtml).toContain('data-testid="model-effort-slider-track"');
    expect(consoleHtml).toContain("zenshi-effort-stars");
    expect(consoleHtml).toContain("zenshi-effort-knob");

    const vialHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <QuotaVialPopover
          open={true}
          onToggle={() => {}}
          onClose={() => {}}
          contextUsed={240_000}
          contextWindow={1_000_000}
          cacheHitPct={86}
          estCostUsd={0.042}
          messageCount={6}
          isStreaming={false}
          activeGroupLabel="Smart Auto-Router"
          enabledEndpoints={sampleEndpoints}
          latestRouteTrace={{
            reqId: "req-1",
            sourceId: "sess-1",
            groupId: "group/smart-default",
            strategy: "smart",
            targetNode: "ep-1",
            status: "complete",
            failovers: 0,
            ttftMs: 320,
            durationMs: 2_000,
            usage: {
              inputTokens: 12_000,
              outputTokens: 126,
              cacheReadTokens: 10_000,
              cacheWriteTokens: 0,
              totalTokens: 12_126,
            },
            timestamp: 1_000,
          }}
          contextBreakdown={{
            systemTokens: 18_000,
            toolTokens: 22_000,
            toolCount: 14,
            memoryTokens: 2_000,
            messageTokens: 198_000,
            messageCount: 6,
            totalTokens: 240_000,
            windowTokens: 1_000_000,
          }}
        />
      </I18nProvider>,
    );
    expect(vialHtml).toContain('data-testid="composer-context-vial-popover"');
    expect(vialHtml).toContain('data-testid="composer-context-ring"');
    expect(vialHtml).toContain(">75.0</span>");
    expect(vialHtml).toContain("tok/s");
    expect(vialHtml).toContain("5h 订阅配额");
    expect(vialHtml).toContain('data-testid="vial-subscription-quotas"');

    // DeepSeek PAYG API-Key endpoints strictly hide 5h subscription quota and stream live tok/s
    const paygVialHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <QuotaVialPopover
          open={true}
          onToggle={() => {}}
          onClose={() => {}}
          contextUsed={42_000}
          contextWindow={1_000_000}
          cacheHitPct={91}
          estCostUsd={0.003}
          messageCount={4}
          isStreaming={true}
          liveStreamSpeed={{ tps: 88.4, ttftMs: 210, live: true }}
          activeGroupLabel="DeepSeek V4.1 Flash"
          enabledEndpoints={[
            {
              id: "ep-ds",
              label: "DeepSeek V4.1 Flash",
              dialect: "openai-chat",
              baseUrl: "https://api.deepseek.com/v1",
              model: "deepseek-v4.1-flash-1214",
              billing: "payg",
              tier: "fast",
              priority: 1,
              weight: 100,
              enabled: true,
              hasApiKey: true,
              contextWindow: 1_000_000,
              health: "healthy",
            },
          ]}
        />
      </I18nProvider>,
    );
    expect(paygVialHtml).toContain('data-testid="composer-live-tps"');
    expect(paygVialHtml).toContain(">88.4</span>");
    expect(paygVialHtml).toContain("tok/s");
    expect(paygVialHtml).not.toContain("5h 订阅配额");
    expect(paygVialHtml).not.toContain('data-testid="vial-subscription-quotas"');

    // Sidebar renders 2x2 4-dot AgentPulseMatrix on running threads instead of a left blue dot
    const sidebarRunningHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <Sidebar
          open={true}
          widthPx={248}
          projects={[]}
          activeProjectId={null}
          sessions={[
            {
              id: "sess-run",
              projectId: "",
              title: "Running Refactor",
              cwd: ".",
              model: "deepseek-v4.1-flash-1214",
              groupId: "group/smart-default",
              reasoningEffort: "high",
              status: "working",
              unreadCount: 0,
              messageCount: 2,
              leafId: "m2",
              branchCount: 1,
              updatedAt: Date.now(),
              contextUsedTokens: 1000,
              contextWindowTokens: 1_000_000,
              cacheHitRatePct: 50,
              estimatedCostUsd: 0.001,
            },
          ]}
          activeSessionId="sess-run"
          activeSection="chat"
          activeRoutingGroupLabel="Smart"
          scheduledTasksCount={0}
          enabledPluginsCount={0}
          threadDraftIds={new Set()}
          onNewConversation={() => {}}
          onSelectProject={() => {}}
          onOpenProjectPath={() => {}}
          onSelectSession={() => {}}
          onSelectSection={() => {}}
          onOpenSettingsTab={() => {}}
        />
      </I18nProvider>,
    );
    expect(sidebarRunningHtml).toContain('data-testid="status-loading-spinner"');
    expect(sidebarRunningHtml).toContain("zenshi-status-ring");

    // Chronological interleaved segment state machine + streaming Markdown healer
    expect(healStreamingMarkdown("正在修改 `src/app.tsx", true)).toBe("正在修改 `src/app.tsx`");
    expect(healStreamingMarkdown("```ts\nconst a = 1;", true)).toBe("```ts\nconst a = 1;\n```");

    let segs = appendSegmentThinkingDelta(undefined, "m-turn", "先检查配置", 1_000);
    segs = appendSegmentTextDelta(segs, "m-turn", "我先读取两个核心文件。", 2_400);
    segs = appendSegmentToolCall(segs, "m-turn", "tc-read-1", 2_500);
    segs = appendSegmentToolCall(segs, "m-turn", "tc-read-2", 2_600);
    segs = appendSegmentThinkingDelta(segs, "m-turn", "确认需要重构采样函数", 3_000);
    segs = appendSegmentToolCall(segs, "m-turn", "tc-edit-1", 4_800);
    segs = appendSegmentTextDelta(segs, "m-turn", "已完成无损重构。", 5_200);
    segs = freezeTrailingThinkingSegment(segs, 5_500);

    expect(segs.map((s) => s.kind)).toEqual([
      "thinking",
      "text",
      "tools",
      "thinking",
      "tools",
      "text",
    ]);

    const longDiff = [
      "@@ -10,16 +10,17 @@",
      ...Array.from({ length: 11 }, (_, i) => ` const ctxLine${i} = ${i};`),
      "-const oldRate = 0.5;",
      "+const newRate = 0.18;",
      "+const deadband = 0.015;",
    ].join("\n");

    const interleavedHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <ChatCanvas
          session={{
            summary: {
              id: "sess-flow",
              projectId: "",
              title: "Interleaved Flow",
              cwd: ".",
              model: "claude-opus-5-6",
              groupId: "group/smart-default",
              reasoningEffort: "high",
              status: "done",
              unreadCount: 0,
              messageCount: 1,
              leafId: "m-turn",
              branchCount: 1,
              updatedAt: 5_500,
              contextUsedTokens: 12_000,
              contextWindowTokens: 1_000_000,
              cacheHitRatePct: 84,
              estimatedCostUsd: 0.02,
            },
            messages: [
              {
                id: "m-turn",
                parentId: null,
                role: "assistant",
                content: "我先读取两个核心文件。\n\n已完成无损重构。",
                thinking: "先检查配置确认需要重构采样函数",
                segments: segs,
                model: "claude-opus-5-6",
                createdAt: 1_000,
                toolCalls: [
                  {
                    id: "tc-read-1",
                    name: "read",
                    argsSummary: "src/audio/player.ts",
                    argsJson: '{"path":"src/audio/player.ts"}',
                    status: "done",
                    startedAt: 2_500,
                    durationMs: 12,
                  },
                  {
                    id: "tc-read-2",
                    name: "grep",
                    argsSummary: "useSampler",
                    argsJson: '{"pattern":"useSampler"}',
                    status: "done",
                    startedAt: 2_600,
                    durationMs: 18,
                  },
                  {
                    id: "tc-edit-1",
                    name: "edit",
                    argsSummary: "src/audio/player.ts",
                    argsJson: '{"path":"src/audio/player.ts"}',
                    status: "done",
                    diff: longDiff,
                    startedAt: 4_800,
                    durationMs: 24,
                  },
                ],
              },
            ],
            queuedTurns: [],
            branches: [],
          }}
          conversationWidth="760px"
          resolvedTheme="light"
          savedScrollTop={0}
          onScrollPositionChange={() => {}}
          onForkMessage={() => {}}
          onOpenArtifact={() => {}}
          onOpenChangesPane={() => {}}
          onCancelQueued={() => {}}
          onReorderQueued={() => {}}
          onQuickPrompt={() => {}}
        />
      </I18nProvider>,
    );

    // Completed multi-step turns collapse intermediate thinking + tool segments into one summary row.
    expect(interleavedHtml).toContain('data-testid="worked-summary-group"');
    expect(interleavedHtml).toContain("已工作");
    expect(interleavedHtml).toContain('aria-expanded="false"');
    expect(interleavedHtml).toContain("已完成无损重构。");
    expect(interleavedHtml).toContain("本轮变更");

    const expandedDiffHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <InlineDiffView diff={longDiff} />
      </I18nProvider>,
    );
    expect(expandedDiffHtml).toContain("展开 5 行未改动代码");
    // Summary row precedes final settled prose.
    expect(interleavedHtml.indexOf('data-testid="worked-summary-group"')).toBeLessThan(
      interleavedHtml.indexOf("已完成无损重构。"),
    );

    // Verify Compaction Timeline Divider, Inline Todo Checklist, and Borderless User Bubble
    const compactionAndTodoHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <ChatCanvas
          session={{
            summary: {
              id: "sess-compact-ui",
              projectId: "p1",
              title: "Compaction UI",
              cwd: "D:/Zenshi",
              model: "claude-sonnet-4-6",
              groupId: "smart",
              reasoningEffort: "medium",
              status: "done",
              unreadCount: 0,
              messageCount: 3,
              leafId: "m3",
              branchCount: 1,
              updatedAt: Date.now(),
              contextUsedTokens: 8200,
              contextWindowTokens: 200_000,
              cacheHitRatePct: 80,
              estimatedCostUsd: 0.01,
            },
            messages: [
              {
                id: "m1",
                parentId: null,
                role: "user",
                content: "请重构路由画布并验证帧率",
                createdAt: 1_000,
              },
              {
                id: "m2",
                parentId: "m1",
                role: "system",
                content: "## 1. Primary Request and Intent\nCanvas2D 120fps",
                compaction: {
                  status: "done",
                  reason: "manual",
                  summary: "## 1. Primary Request and Intent\nCanvas2D 120fps",
                  tokensBefore: 48_200,
                  tokensAfter: 8_200,
                  summaryVersion: 1,
                },
                createdAt: 2_000,
              },
              {
                id: "m3",
                parentId: "m2",
                role: "assistant",
                content: "全部验收通过。",
                createdAt: 3_000,
                toolCalls: [
                  {
                    id: "tc-todo-1",
                    name: "todo_list",
                    argsSummary: "",
                    argsJson: JSON.stringify({
                      focus: "验证 120fps 画布",
                      todos: [
                        { id: "1", content: "切换双层 Canvas2D", status: "completed" },
                        { id: "2", content: "采样帧耗时", status: "in_progress" },
                      ],
                    }),
                    status: "done",
                    startedAt: 2_500,
                  },
                ],
              },
            ],
            queuedTurns: [],
            branches: [],
          }}
          conversationWidth="760px"
          resolvedTheme="light"
          savedScrollTop={0}
          onScrollPositionChange={() => {}}
          onForkMessage={() => {}}
          onOpenArtifact={() => {}}
          onCancelQueued={() => {}}
          onReorderQueued={() => {}}
          onQuickPrompt={() => {}}
        />
      </I18nProvider>,
    );

    expect(compactionAndTodoHtml).toContain('data-testid="user-message-bubble"');
    expect(compactionAndTodoHtml).toContain('data-testid="compaction-timeline-row"');
    expect(compactionAndTodoHtml).toContain("上下文已压缩 (v1) · 节省 40.0k tokens");
    expect(compactionAndTodoHtml).toContain('data-testid="step-plan"');
    expect(compactionAndTodoHtml).toContain('data-testid="step-plan-chip"');
    // Settled turns collapse the Steps card into the compact header chip by default
    expect(compactionAndTodoHtml).toContain('data-testid="step-plan-chip" aria-expanded="false"');
    expect(compactionAndTodoHtml).toContain('data-testid="step-plan-item"');
    expect(compactionAndTodoHtml).toContain('data-status="done"');
  });

  it("renders SubagentsTab with unified StatusRing, waiting filter, and localized Chinese labels", () => {
    const html = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <SubagentsTab
          subagents={[
            {
              id: "sub-run-1",
              parentSessionId: "sess-1",
              name: "Theme Auditor",
              role: "research",
              model: "deepseek-v4.1-flash-1214",
              status: "running",
              summary: "Checking tokens",
              startedAt: Date.now() - 3_200,
              tokenUsage: {
                inputTokens: 1200,
                outputTokens: 300,
                cacheReadTokens: 600,
                totalTokens: 1500,
                estimatedCostUsd: 0.0012,
              },
            },
            {
              id: "sub-wait-1",
              parentSessionId: "sess-1",
              name: "Approval Gate",
              role: "reviewer",
              model: "claude-opus-5.5",
              status: "waiting",
              summary: "Waiting for user review",
              startedAt: Date.now() - 1_500,
              tokenUsage: {
                inputTokens: 400,
                outputTokens: 80,
                cacheReadTokens: 0,
                totalTokens: 480,
              },
            },
          ]}
        />
      </I18nProvider>,
    );
    expect(html).toContain('data-testid="subagents-filter-waiting"');
    expect(html).toContain("等待中");
    expect(html).toContain("运行中");
    expect(html).toContain("会话 sess-1");
    expect(html).toContain('data-testid="subagent-status-ring-sub-run-1"');
    expect(html).toContain("zenshi-status-ring");
  });

  it("keeps SessionProgressBar empty without active goal/checkpoints and omits halo arcs in OnboardingGate", () => {
    const emptyBar = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <SessionProgressBar
          widthPreset="760px"
          checkpoints={[]}
          onGoalCommand={() => {}}
          onRollbackLatest={() => {}}
        />
      </I18nProvider>,
    );
    expect(emptyBar).toBe("");

    const goalBar = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <SessionProgressBar
          widthPreset="760px"
          goal={{
            sessionId: "sess-1",
            status: "active",
            goalText: "Ship desktop polish",
            iterationsUsed: 1,
            maxIterations: 5,
            qualityGateCount: 2,
          }}
          checkpoints={[
            { id: "cp-1", label: "Before refactor", createdAt: Date.now(), fileCount: 2 },
          ]}
          onGoalCommand={() => {}}
          onRollbackLatest={() => {}}
        />
      </I18nProvider>,
    );
    expect(goalBar).toContain('data-testid="session-progress-bar"');
    expect(goalBar).toContain("Ship desktop polish");
    expect(goalBar).toContain("1/5");

    const gateHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <OnboardingGate
          authStatus={{
            hasAccount: false,
            authenticated: false,
            accounts: [],
          }}
          platform="win32"
          isMaximized={false}
          resolvedTheme="light"
          themeMode="light"
          appIcon="portrait-dark"
          onSelectTheme={() => {}}
          onRegister={async () => {}}
          onLogin={async () => {}}
          onMinimize={() => {}}
          onToggleMaximize={() => {}}
          onClose={() => {}}
        />
      </I18nProvider>,
    );
    expect(gateHtml).toContain('data-testid="onboarding-logo"');
    expect(gateHtml).not.toContain("onboarding-intro-halo");
    expect(gateHtml).not.toContain("onboarding-halo-arc");
  });

  it("renders Project Management view, About Zenshi GitHub Star card, and Marketplace leaderboards/custom icons", () => {
    const settings = createDefaultSettings();
    const projectHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <SettingsView
          open={true}
          modal={false}
          settings={settings}
          activeTab="project"
          projects={[
            {
              id: "proj-1",
              name: "Zenshi",
              path: "D:\\Zenshi",
              gitBranch: "oss-release",
              dirtyCount: 0,
              worktrees: [],
            },
          ]}
          plugins={[
            {
              id: "sk.demo",
              name: "demo-skill",
              version: "1.0.0",
              description: "Reusable coding skill",
              category: "skill",
              author: "Zenshi",
              installed: true,
              enabled: true,
              verifiedSignature: true,
              source: "builtin",
            },
          ]}
        />
      </I18nProvider>,
    );
    expect(projectHtml).toContain('data-testid="settings-project-view"');
    expect(projectHtml).toContain('data-testid="project-token-budget-card"');
    expect(projectHtml).toContain("不受信任");
    expect(projectHtml).toContain("添加文件夹");
    expect(projectHtml).toContain("20,000");

    const aboutHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <SettingsView open={true} modal={false} settings={settings} activeTab="about-app" />
      </I18nProvider>,
    );
    expect(aboutHtml).toContain('data-testid="settings-about-app-view"');
    expect(aboutHtml).toContain('data-testid="about-github-star-card"');
    expect(aboutHtml).toContain("github.com/Zenshi-dev/zenshi");
    expect(aboutHtml).toContain("点个 Star");

    const marketHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <PluginsView
          plugins={[
            {
              id: "ext.custom-icon",
              name: "Custom Icon Plugin",
              version: "1.0.0",
              description: "Demo custom icon",
              category: "plugin",
              shelf: "featured",
              author: "Community",
              iconEmoji: "⚡",
              stars: 120,
              userCount: 540,
              installed: false,
              enabled: false,
              verifiedSignature: false,
              source: "registry",
            },
          ]}
          onTogglePlugin={async () => {}}
          onInstallLocal={async () => {}}
        />
      </I18nProvider>,
    );
    expect(marketHtml).toContain('data-testid="marketplace-sort-bar"');
    expect(marketHtml).toContain("最热榜");
    expect(marketHtml).toContain("点赞最多");
    expect(marketHtml).toContain("使用人数最多");
    expect(marketHtml).toContain("已审核");
    expect(marketHtml).toContain("未审核");
    expect(marketHtml).toContain("⚡");
  });

  it("wires protocol-adaptive Persistent Reasoning in OpenAI Responses, DeepSeek Chat, and PeriodicModelConsole", () => {
    const respReq = openaiResponsesTranslator.encodeRequest(
      {
        model: "gpt-6.3-astra",
        messages: [{ role: "user", content: [{ type: "text", text: "Migrate repo" }] }],
        reasoningEffort: "high",
        persistentReasoning: true,
      },
      { baseUrl: "https://api.openai.com/v1", model: "gpt-6.3-astra", apiKey: "sk-test" },
    );
    const respBody = respReq.body as Record<string, unknown>;
    expect(respBody.background).toBe(true);
    expect(respBody.reasoning).toEqual({
      experimental: { persistent: { deadline: "24h" } },
      summary: "detailed",
    });
    expect((respBody.reasoning as Record<string, unknown>).effort).toBeUndefined();
    expect(respBody.tools).toEqual([{ type: "clock" }]);

    const dsReq = openaiChatTranslator.encodeRequest(
      {
        model: "deepseek-v4.1-flash-1017",
        messages: [
          { role: "user", content: [{ type: "text", text: "Solve" }] },
          {
            role: "assistant",
            content: [
              { type: "thinking", thinking: "step 1 analysis" },
              {
                type: "tool_call",
                id: "call_1",
                name: "read_file",
                argumentsJson: '{"path":"a.ts"}',
              },
            ],
          },
          {
            role: "tool",
            content: [{ type: "tool_result", toolCallId: "call_1", content: "ok" }],
          },
        ],
        reasoningEffort: "low",
        persistentReasoning: true,
      },
      { baseUrl: "https://api.deepseek.com/v1", model: "deepseek-v4.1-flash-1017", apiKey: "sk-test" },
    );
    const dsBody = dsReq.body as Record<string, unknown>;
    expect(dsBody.thinking).toEqual({ type: "enabled" });
    expect(dsBody.reasoning_effort).toBe("max");
    const dsMsgs = dsBody.messages as Array<Record<string, unknown>>;
    expect(dsMsgs[1]?.reasoning_content).toBe("step 1 analysis");

    const consoleHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <PeriodicModelConsole
          enabledEndpoints={[
            {
              id: "ep-ds",
              label: "DeepSeek",
              dialect: "openai-chat",
              baseUrl: "https://api.deepseek.com/v1",
              model: "deepseek-v4.1-flash-1017",
              billing: "payg",
              tier: "reasoning",
              priority: 1,
              weight: 100,
              enabled: true,
              hasApiKey: true,
              health: "healthy",
            },
          ]}
          routingGroups={[]}
          activeGroupId="model/ep-ds"
          reasoningEffort="medium"
          persistentReasoning={true}
          onSelectGroup={() => {}}
          onChangeReasoningEffort={() => {}}
          onChangePersistentReasoning={() => {}}
          onOpenRoutingSettings={() => {}}
          onClose={() => {}}
          effortLabelFor={(e) => e}
        />
      </I18nProvider>,
    );
    expect(consoleHtml).toContain('data-testid="model-selector-persistent-toggle"');
    expect(consoleHtml).toContain("持续推理");
  });
});
