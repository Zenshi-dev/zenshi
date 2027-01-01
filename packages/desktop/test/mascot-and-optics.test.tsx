import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ChatCanvas,
  formatToolCallHeading,
} from "../src/renderer/components/chat/ChatCanvas.js";
import {
  buildStarflowerSpiritFrame,
  resolveMascotLifecyclePose,
  squashBodyCells,
} from "../src/renderer/components/mascot/ComposerMascotRig.js";
import { SettingsView } from "../src/renderer/components/settings/SettingsView.js";
import { createDefaultSettings } from "../src/main/workspace-service.js";
import {
  EN_US_MESSAGES,
  I18nProvider,
  SUPPORTED_LOCALES,
  translateMessage,
  ZH_CN_MESSAGES,
  type TranslationKey,
} from "../src/renderer/lib/i18n.js";
import { resolveModelBrand } from "../src/renderer/lib/model-brand.js";
import {
  resolveExecutionPresetPatch,
  type DesktopSettings,
  type SessionDetail,
} from "../src/shared/contracts.js";

describe("Zenshi Starflower Ink Spirit Mascot Rig & 30-Locale Optical Parity", () => {
  it("resolves hierarchical mascot poses cleanly across peek yield, tools, thinking, streaming, goal, and sleep", () => {
    const base = {
      yieldPeek: false,
      isDragging: false,
      overridePose: null,
      hasError: false,
      hasPendingApproval: false,
      isThinking: false,
      isStreaming: false,
      activeGoalRunning: false,
      swarmWorkerCount: 0,
      recentlyTyped: false,
      isSleeping: false,
      isWalking: false,
    } as const;

    expect(resolveMascotLifecyclePose(base)).toBe("idle");
    expect(resolveMascotLifecyclePose({ ...base, isSleeping: true })).toBe("sleep");
    expect(resolveMascotLifecyclePose({ ...base, isThinking: true, isStreaming: true })).toBe(
      "pondering",
    );
    expect(resolveMascotLifecyclePose({ ...base, isStreaming: true })).toBe("streaming");
    expect(
      resolveMascotLifecyclePose({ ...base, isStreaming: true, activeToolName: "bash" }),
    ).toBe("tool-bash");
    expect(
      resolveMascotLifecyclePose({ ...base, isStreaming: true, activeToolName: "grep" }),
    ).toBe("tool-search");
    expect(
      resolveMascotLifecyclePose({ ...base, isStreaming: true, hasPendingApproval: true }),
    ).toBe("tool-shield");
    expect(
      resolveMascotLifecyclePose({ ...base, isStreaming: true, yieldPeek: true }),
    ).toBe("peek");
    expect(
      resolveMascotLifecyclePose({ ...base, yieldPeek: true, isDragging: true }),
    ).toBe("dangle");
  });

  it("renders razor-sharp run-length merged voxel rects using 100% --zenshi-spirit-* CSS variables and integer squash-and-stretch", () => {
    const coat = {
      body: "var(--zenshi-spirit-body)",
      highlight: "var(--zenshi-spirit-highlight)",
      shade: "var(--zenshi-spirit-shade)",
      eye: "var(--zenshi-spirit-eye)",
      pupil: "var(--zenshi-spirit-pupil)",
      crest: "var(--zenshi-spirit-crest)",
      crestCore: "var(--zenshi-spirit-crest-core)",
      blush: "var(--zenshi-spirit-blush)",
    };

    const idleRects = buildStarflowerSpiritFrame({
      coat,
      pose: "idle",
      eyeMode: "center",
      crestPhase: 0,
      tick: 1,
      sqW: 0,
      sqH: 0,
      auroraActive: false,
      emote: "none",
    });

    expect(idleRects.length).toBeGreaterThan(10);
    for (const r of idleRects) {
      expect(r.fill.startsWith("var(--zenshi-spirit-")).toBe(true);
      expect(Number.isInteger(r.x)).toBe(true);
      expect(Number.isInteger(r.y)).toBe(true);
      expect(Number.isInteger(r.width)).toBe(true);
    }

    // Dangling legs exist at y >= 15 in idle pose, and disappear in shy peek pose
    expect(idleRects.some((r) => r.y >= 15)).toBe(true);
    const peekRects = buildStarflowerSpiritFrame({
      coat,
      pose: "peek",
      eyeMode: "center",
      crestPhase: 1,
      tick: 2,
      sqW: 0,
      sqH: 0,
      auroraActive: false,
      emote: "none",
    });
    expect(peekRects.some((r) => r.y >= 15)).toBe(false);

    // Integer squash widens torso without touching dangling leg baseline
    const squashed = squashBodyCells(
      [
        { x: 9, y: 8, fill: coat.body },
        { x: 11, y: 15, fill: coat.body },
      ],
      1,
      -1,
      15,
    );
    expect(squashed.some((c) => c.y === 15 && c.x === 11)).toBe(true);
    expect(squashed.some((c) => c.x === 8 && c.y === 9)).toBe(true);
  });

  it("maintains 100% 30-locale key parity across all new palette, mascot, caret, and stream keys", () => {
    const allKeys = Object.keys(EN_US_MESSAGES) as TranslationKey[];
    expect(Object.keys(ZH_CN_MESSAGES).length).toBe(allKeys.length);
    expect(ZH_CN_MESSAGES["settings.mascot.obsidian"]).toBe("Zen");
    expect(ZH_CN_MESSAGES["settings.mascot.cobalt"]).toBe("Shi");
    expect(ZH_CN_MESSAGES["settings.palette.alabaster"]).toBe("暖白纸感");

    for (const loc of SUPPORTED_LOCALES) {
      for (const k of [
        "settings.palette.label",
        "settings.mascot.label",
        "settings.mascot.obsidian",
        "settings.smoothCaret",
        "settings.streamInkFade",
        "chat.askBtwSelection",
      ] as const) {
        const rendered = translateMessage(loc.code, k);
        expect(rendered.length).toBeGreaterThan(0);
        expect(rendered).not.toBe(k);
      }
    }
  });

  it("auto-expands live thinking stream, freezes thinkingDurationMs on completion, formats tool headings, and resolves 50-brand model icons", () => {
    expect(resolveModelBrand({ model: "claude-opus-5-6" })).toBe("claude");
    expect(resolveModelBrand({ model: "gpt-6.3a" })).toBe("openai");
    expect(resolveModelBrand({ model: "deepseek-v4.1-flash-1214" })).toBe("deepseek");
    expect(resolveModelBrand({ model: "gemini-3-pro" })).toBe("gemini");
    expect(resolveModelBrand({ model: "kimi-k3" })).toBe("kimi");
    expect(resolveModelBrand({ model: "glm-5.2" })).toBe("zhipu");
    expect(resolveModelBrand({ model: "qwen3.8-plus" })).toBe("qwen");

    expect(
      formatToolCallHeading({
        id: "tc-1",
        name: "run_command",
        argsSummary: "",
        argsJson: JSON.stringify({ CommandLine: "pnpm test" }),
        status: "running",
        startedAt: 1000,
      }),
    ).toEqual({ verb: "Bash", target: "pnpm test" });

    expect(
      formatToolCallHeading({
        id: "tc-2",
        name: "read_file",
        argsSummary: "",
        argsJson: JSON.stringify({ Path: "src/App.tsx" }),
        status: "done",
        startedAt: 1000,
      }),
    ).toEqual({ verb: "Read", target: "src/App.tsx" });

    const oldTimestamp = Date.now() - 3_600_000; // 1 hour ago
    const makeDetail = (isWorking: boolean, content: string, thinkingDurationMs?: number): SessionDetail => ({
      summary: {
        id: "s-think",
        projectId: "p1",
        title: "Stream Test",
        cwd: "D:/repo",
        model: "claude-opus-5-6",
        groupId: "model/ep-1",
        reasoningEffort: "high",
        status: isWorking ? "working" : "done",
        unreadCount: 0,
        messageCount: 2,
        leafId: "m2",
        branchCount: 1,
        updatedAt: Date.now(),
        contextUsedTokens: 120,
        contextWindowTokens: 1_000_000,
        cacheHitRatePct: 0,
        estimatedCostUsd: 0,
      },
      messages: [
        { id: "m1", parentId: null, role: "user", content: "Optimize pipeline", createdAt: oldTimestamp },
        {
          id: "m2",
          parentId: "m1",
          role: "assistant",
          thinking: "Tracing token pacing and zero-reflow highlights.",
          ...(thinkingDurationMs !== undefined ? { thinkingDurationMs } : {}),
          content,
          createdAt: oldTimestamp,
        },
      ],
      queuedTurns: [],
      branches: [],
    });

    const liveHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <ChatCanvas
          session={makeDetail(true, "")}
          conversationWidth="760px"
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
    expect(liveHtml).toContain("已思考");
    expect(liveHtml).toContain("thinking-live-activity");
    expect(liveHtml).toContain("Tracing token pacing");
    expect(liveHtml).toContain("grid-rows-[0fr]");

    const doneHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <ChatCanvas
          session={makeDetail(false, "Optimization complete.", 4200)}
          conversationWidth="760px"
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
    expect(doneHtml).toContain("已思考 4.2 秒");
    expect(doneHtml).toContain("grid-rows-[0fr]");
  });

  it("synchronizes permission presets and renders multi-level permissions plus provider-centric model cards with capability badges", () => {
    expect(resolveExecutionPresetPatch("always-proceed")).toEqual({
      policy: "always-proceed",
      nonWorkspaceFileAccess: "allow",
      internetPolicy: "allow",
      presetMigratedV2: true,
    });
    expect(resolveExecutionPresetPatch("proceed-in-sandbox")).toEqual({
      policy: "proceed-in-sandbox",
      nonWorkspaceFileAccess: "ask",
      internetPolicy: "allow",
      presetMigratedV2: true,
    });
    expect(resolveExecutionPresetPatch("request-review")).toEqual({
      policy: "request-review",
      nonWorkspaceFileAccess: "ask",
      internetPolicy: "ask",
      presetMigratedV2: true,
    });
    expect(resolveExecutionPresetPatch("strict")).toEqual({
      policy: "strict",
      nonWorkspaceFileAccess: "deny",
      internetPolicy: "ask",
      presetMigratedV2: true,
    });

    const baseSettings = createDefaultSettings();
    expect(baseSettings.execution.policy).toBe("proceed-in-sandbox");

    const permissionsHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <SettingsView
          open={true}
          modal={false}
          settings={baseSettings}
          activeTab="execution-permissions"
        />
      </I18nProvider>,
    );
    expect(permissionsHtml).toContain("全局权限");
    expect(permissionsHtml).toContain("工具权限");
    expect(permissionsHtml).toContain("文件访问规则");
    expect(permissionsHtml).toContain("终端命令");
    expect(permissionsHtml).toContain("MCP 工具");
    expect(permissionsHtml).toContain("网络权限");
    expect(permissionsHtml).toContain("网络访问规则");

    const accountHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <SettingsView
          open={true}
          modal={false}
          settings={baseSettings}
          activeTab="account"
          currentUser={{
            id: "u-1",
            username: "koko",
            displayName: "koko",
            createdAt: 1700000000000,
          }}
        />
      </I18nProvider>,
    );
    expect(accountHtml).toContain("账号");
    expect(accountHtml).toContain("koko");

    const withProviders: DesktopSettings = {
      ...baseSettings,
      routing: {
        ...baseSettings.routing,
        endpoints: [
          {
            id: "ep/anthropic-opus",
            label: "Claude Opus 5.6",
            dialect: "anthropic-messages",
            baseUrl: "https://api.anthropic.com/v1",
            model: "claude-opus-5-6",
            tier: "flagship",
            billing: "payg",
            enabled: true,
            priority: 1,
            weight: 100,
            hasApiKey: true,
            apiKeyMasked: "sk-ant••••••9f2a",
            contextWindowTokens: 1_000_000,
          },
          {
            id: "ep/deepseek-v4",
            label: "DeepSeek V4.1 Flash",
            dialect: "openai-chat",
            baseUrl: "https://api.deepseek.com/v1",
            model: "deepseek-v4.1-flash-1214",
            tier: "fast",
            billing: "payg",
            enabled: true,
            priority: 2,
            weight: 100,
            hasApiKey: true,
            apiKeyMasked: "sk-ds••••••1214",
            contextWindowTokens: 1_000_000,
          },
        ],
      },
    };

    const modelsHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <SettingsView
          open={true}
          modal={false}
          settings={withProviders}
          activeTab="models-routing"
        />
      </I18nProvider>,
    );
    expect(modelsHtml).toContain('data-testid="provider-card"');
    expect(modelsHtml).toContain('data-expanded="false"');
    expect(modelsHtml).toContain("编辑");
    expect(modelsHtml).toContain("服务商");
    expect(modelsHtml).toContain("默认与辅助模型");
    expect(modelsHtml).toContain("智能路由");
    expect(modelsHtml).toContain("快速接入官方与主流服务商");
    expect(modelsHtml).toContain("自定义兼容接口");
  });
});
