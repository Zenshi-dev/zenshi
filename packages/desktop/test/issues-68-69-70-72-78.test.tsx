import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ConsolidatedStepsHeaderAndCard,
  ReconnectingStatusLine,
} from "../src/renderer/components/chat/ChatCanvas.js";
import { TurnErrorNoticeCard } from "../src/renderer/components/chat/TurnErrorNoticeCard.js";
import { SessionProgressBar } from "../src/renderer/components/chat/SessionProgressBar.js";
import {
  clearThreadDraftText,
  createThreadDraftMap,
  extractContextMentions,
  getThreadDraft,
  restoreThreadDraftIfUnchanged,
  updateThreadDraft,
} from "../src/renderer/components/composer/Composer.js";
import { SwarmTab } from "../src/renderer/components/aux-pane/SwarmTab.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import {
  buildOrderedProviderGroups,
  formatEndpointWithProvider,
  reorderIds,
  resolveProviderKey,
} from "../src/renderer/lib/model-grouping.js";
import type {
  ConversationAttachment,
  ModelEndpointConfig,
  SwarmOverviewSnapshot,
} from "../src/shared/contracts.js";

function makeEndpoint(overrides: Partial<ModelEndpointConfig> = {}): ModelEndpointConfig {
  return {
    id: overrides.id ?? "ep-1",
    label: overrides.label ?? "gpt-5.4",
    ...(overrides.providerLabel ? { providerLabel: overrides.providerLabel } : {}),
    dialect: overrides.dialect ?? "openai-chat",
    baseUrl: overrides.baseUrl ?? "https://api.openai.com/v1",
    model: overrides.model ?? "gpt-5.4",
    tier: overrides.tier ?? "flagship",
    billing: overrides.billing ?? "payg",
    priority: overrides.priority ?? 1,
    weight: overrides.weight ?? 1,
    enabled: overrides.enabled ?? true,
    health: overrides.health ?? "healthy",
  };
}

describe("Issues #68, #69, #70, #72, #73, #74, #75, #78 regressions", () => {
  it("#68 renders HTTP status, errorCode, and reason inline on ReconnectingStatusLine", () => {
    const html = renderToStaticMarkup(
      <I18nProvider locale="zh-CN">
        <ReconnectingStatusLine
          notice={{
            attempt: 21,
            maxAttempts: 0,
            infinite: true,
            statusCode: 429,
            errorCode: "rate_limit",
            reason: "transient_retry_rate_limit",
            retryDelayMs: 18_000,
            receivedAt: Date.now(),
          }}
        />
      </I18nProvider>,
    );
    expect(html).toContain("reconnecting-status-banner");
    expect(html).toContain("服务繁忙");
    expect(html).toContain("HTTP 429 rate_limit");
    expect(html).toContain("第 21 次 (∞)");
    expect(html).toContain("title=");
  });

  it("#68 renders inline error code badge on collapsed TurnErrorNoticeCard (active & historical)", () => {
    const notice = {
      category: "rate_limit" as const,
      httpStatus: 429,
      code: "rate_limit_exceeded",
      rawMessage: "Too many requests from upstream gateway\nTrace: abc123",
      retryable: true,
      continuable: false,
      modelSwitchHelps: true,
    };

    const activeHtml = renderToStaticMarkup(
      <TurnErrorNoticeCard
        notice={notice}
        isZh={false}
        isActiveCard={true}
        onRetry={() => {}}
        onConfigureModels={() => {}}
      />,
    );
    expect(activeHtml).toContain("turn-error-code-badge");
    expect(activeHtml).toContain("HTTP 429 · rate_limit_exceeded");
    expect(activeHtml).not.toContain("Trace: abc123");

    const rowHtml = renderToStaticMarkup(
      <TurnErrorNoticeCard
        notice={notice}
        isZh={true}
        isActiveCard={false}
      />,
    );
    expect(rowHtml).toContain("turn-error-notice-row");
    expect(rowHtml).toContain("turn-error-code-badge");
    expect(rowHtml).toContain("HTTP 429 · rate_limit_exceeded");
  });

  it("#69 restoreThreadDraftIfUnchanged enforces CAS version and never overwrites newer drafts or attachments", () => {
    const img: ConversationAttachment = {
      id: "att-1",
      kind: "image",
      name: "shot.png",
      mimeType: "image/png",
      sizeBytes: 1024,
    };
    let map = createThreadDraftMap();
    map = updateThreadDraft(map, "s1", "hello world", [img]);
    const v1 = getThreadDraft(map, "s1").version ?? 0;
    expect(v1).toBeGreaterThan(0);

    // Clear right before sending
    map = clearThreadDraftText(map, "s1");
    const expectedVersion = getThreadDraft(map, "s1").version ?? 0;
    expect(expectedVersion).toBe(v1 + 1);

    // Case 1: untouched empty draft -> restores cleanly
    const restored = restoreThreadDraftIfUnchanged(map, "s1", expectedVersion, "hello world", [img]);
    expect(getThreadDraft(restored, "s1").text).toBe("hello world");
    expect(getThreadDraft(restored, "s1").attachments).toHaveLength(1);

    // Case 2: user typed a newer draft while request was in flight -> preserved untouched
    const withNewText = updateThreadDraft(map, "s1", "brand new draft");
    const skippedAfterText = restoreThreadDraftIfUnchanged(
      withNewText,
      "s1",
      expectedVersion,
      "hello world",
      [img],
    );
    expect(skippedAfterText).toBe(withNewText);
    expect(getThreadDraft(skippedAfterText, "s1").text).toBe("brand new draft");

    // Case 3: user attached a file while request was in flight -> preserved untouched
    const withNewAtt = updateThreadDraft(map, "s1", "", [img]);
    const skippedAfterAtt = restoreThreadDraftIfUnchanged(
      withNewAtt,
      "s1",
      expectedVersion,
      "hello world",
      [],
    );
    expect(skippedAfterAtt).toBe(withNewAtt);
    expect(getThreadDraft(skippedAfterAtt, "s1").attachments).toHaveLength(1);
  });

  it("#70 ConsolidatedStepsHeaderAndCard renders open when live and removes mount early-return guard", () => {
    const html = renderToStaticMarkup(
      <I18nProvider locale="en-US">
        <ConsolidatedStepsHeaderAndCard
          plan={{
            focus: "Applying fixes",
            steps: [
              { id: "1", content: "Inspect error card", status: "done" },
              { id: "2", content: "Run verification", status: "in_progress" },
            ],
          }}
          isRunning={true}
          durationMs={2000}
        />
      </I18nProvider>,
    );
    expect(html).toContain("step-plan-wrapper");
    expect(html).toContain("Applying fixes");

    const chatCanvasSrc = readFileSync(
      resolve(__dirname, "../src/renderer/components/chat/ChatCanvas.tsx"),
      "utf8",
    );
    expect(chatCanvasSrc).not.toContain("didMountPlanRef");
    expect(chatCanvasSrc).toContain("lastPlanKey");
  });

  it("#72 buildOrderedProviderGroups respects providerOrder, reorderIds is immutable, and formatEndpointWithProvider joins cleanly", () => {
    const epOpenAI1 = makeEndpoint({
      id: "ep-oa-1",
      label: "gpt-5.4",
      model: "gpt-5.4",
      baseUrl: "https://api.openai.com/v1",
    });
    const epOpenAI2 = makeEndpoint({
      id: "ep-oa-2",
      label: "gpt-5.4-mini",
      model: "gpt-5.4-mini",
      baseUrl: "https://api.openai.com/v1",
    });
    const epAnthropic = makeEndpoint({
      id: "ep-ant-1",
      label: "claude-opus-4-6",
      model: "claude-opus-4-6",
      dialect: "anthropic-messages",
      baseUrl: "https://api.anthropic.com",
    });
    const epCustom = makeEndpoint({
      id: "ep-c-1",
      label: "MyRelay",
      providerLabel: "Acme Relay",
      model: "gpt-5.4",
      baseUrl: "https://relay.acme.example/v1",
    });

    const openaiKey = resolveProviderKey(epOpenAI1);
    const antKey = resolveProviderKey(epAnthropic);
    const customKey = resolveProviderKey(epCustom);

    const groups = buildOrderedProviderGroups(
      [epOpenAI1, epAnthropic, epOpenAI2, epCustom],
      [customKey, antKey],
    );
    expect(groups.map((g) => g.key)).toEqual([customKey, antKey, openaiKey]);
    expect(groups[2]!.endpoints.map((e) => e.id)).toEqual(["ep-oa-1", "ep-oa-2"]);

    const orig = ["a", "b", "c"];
    const moved = reorderIds(orig, 2, 0);
    expect(moved).toEqual(["c", "a", "b"]);
    expect(orig).toEqual(["a", "b", "c"]);

    expect(formatEndpointWithProvider(epCustom)).toEqual({
      provider: "Acme Relay",
      model: "gpt-5.4",
      combined: "Acme Relay · gpt-5.4",
    });
    expect(formatEndpointWithProvider(epOpenAI1)).toEqual({
      provider: "OpenAI",
      model: "gpt-5.4",
      combined: "OpenAI · gpt-5.4",
    });
  });

  it("#73 SessionProgressBar caps custom goal turn input max at 999", () => {
    const html = renderToStaticMarkup(
      <I18nProvider locale="en-US">
        <SessionProgressBar
          widthPreset="760px"
          goal={{
            sessionId: "s1",
            status: "active",
            goalText: "Ship v0.1.34 cleanly",
            iterationsUsed: 2,
            maxIterations: 30,
            qualityGateCount: 0,
            updatedAt: Date.now(),
          }}
          checkpoints={[]}
          onGoalCommand={() => {}}
          onRollbackLatest={() => {}}
        />
      </I18nProvider>,
    );
    expect(html).toContain("session-progress-bar");
    const src = readFileSync(
      resolve(__dirname, "../src/renderer/components/chat/SessionProgressBar.tsx"),
      "utf8",
    );
    expect(src).toContain("max={999}");
    expect(src).not.toContain("max={9999}");
  });

  it("#75 extractContextMentions preserves CJK, route brackets, +page.svelte, and extensionless files while stripping trailing punctuation", () => {
    const prompt =
      "Check @src/app/(auth)/[id]/page.tsx, @文档/说明.md！ Also @src/routes/+page.svelte) and @Dockerfile； plus (@packages/core/index.ts)";
    const parsed = extractContextMentions(prompt);
    expect(parsed.map((m) => m.value)).toEqual([
      "src/app/(auth)/[id]/page.tsx",
      "文档/说明.md",
      "src/routes/+page.svelte",
      "Dockerfile",
    ]);
  });

  it("#78 SwarmTab renders 2-level provider model picker trigger instead of flat native select", () => {
    const endpoints: ModelEndpointConfig[] = [
      makeEndpoint({
        id: "ep-a",
        model: "gpt-5.4",
        baseUrl: "https://api.openai.com/v1",
      }),
      makeEndpoint({
        id: "ep-b",
        model: "gpt-5.4",
        providerLabel: "Acme Relay",
        baseUrl: "https://relay.acme.example/v1",
      }),
    ];
    const swarm: SwarmOverviewSnapshot = {
      sessionId: "s1",
      title: "Test Swarm",
      goal: "Verify picker",
      status: "running",
      updatedAt: Date.now(),
      members: [
        {
          name: "coordinator",
          role: "Coordinator",
          state: "working",
          model: "model/ep-b",
          updatedAt: Date.now(),
        },
      ],
      threads: [],
      messages: [],
      screenshots: [],
    };
    const html = renderToStaticMarkup(
      <I18nProvider locale="en-US">
        <SwarmTab
          swarm={swarm}
          endpoints={endpoints}
          activeSwarmModel="model/ep-b"
          onUpdateSwarmModel={() => {}}
        />
      </I18nProvider>,
    );
    expect(html).toContain('data-testid="swarm-model-picker-trigger"');
    expect(html).toContain("Acme Relay · gpt-5.4");
    expect(html).not.toContain("<select");
  });
});
