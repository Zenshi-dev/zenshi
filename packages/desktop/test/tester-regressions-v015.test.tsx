import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  AccountPool,
  anthropicMessagesTranslator,
  geminiTranslator,
  openaiChatTranslator,
  openaiResponsesTranslator,
  userMessage,
  type SseEvent,
} from "@zenshi/ai";
import { I18nProvider, translateMessage } from "../src/renderer/lib/i18n.js";
import { SUPPORTED_LOCALES } from "../src/renderer/lib/locales-30.js";
import { ChatCanvas } from "../src/renderer/components/chat/ChatCanvas.js";
import { formatModelDisplayName } from "../src/renderer/lib/model-display.js";
import { SwarmTab } from "../src/renderer/components/aux-pane/SwarmTab.js";
import { RouteGraphCanvas } from "../src/renderer/components/route-graph/RouteGraphCanvas.js";
import type { ModelEndpointConfig, SwarmOverviewSnapshot } from "../src/shared/contracts.js";

async function* sseFrom(events: readonly SseEvent[]): AsyncIterable<SseEvent> {
  for (const ev of events) yield ev;
}

describe("v0.1.5 tester regressions (#2–#19)", () => {
  it("#12: all 4 translators emit STREAM_TRUNCATED error on premature EOF instead of faking end_turn", async () => {
    const collect = async (iter: AsyncIterable<{ type: string; error?: { code: string } }>) => {
      const out: Array<{ type: string; error?: { code: string } }> = [];
      for await (const ev of iter) out.push(ev);
      return out;
    };

    const ant = await collect(
      anthropicMessagesTranslator.decodeStream(
        sseFrom([
          { event: "message_start", data: JSON.stringify({ message: { id: "m1", model: "claude" } }) },
          { event: "content_block_delta", data: JSON.stringify({ index: 0, delta: { type: "text_delta", text: "Hi" } }) },
        ]),
      ),
    );
    expect(ant.at(-1)?.type).toBe("error");
    expect(ant.at(-1)?.error?.code).toBe("STREAM_TRUNCATED");

    const chat = await collect(
      openaiChatTranslator.decodeStream(
        sseFrom([
          { data: JSON.stringify({ id: "c1", choices: [{ index: 0, delta: { content: "Hi" }, finish_reason: null }] }) },
        ]),
      ),
    );
    expect(chat.at(-1)?.type).toBe("error");
    expect(chat.at(-1)?.error?.code).toBe("STREAM_TRUNCATED");

    const resp = await collect(
      openaiResponsesTranslator.decodeStream(
        sseFrom([
          { event: "response.output_text.delta", data: JSON.stringify({ delta: "Hi" }) },
        ]),
      ),
    );
    expect(resp.at(-1)?.type).toBe("error");
    expect(resp.at(-1)?.error?.code).toBe("STREAM_TRUNCATED");

    const gem = await collect(
      geminiTranslator.decodeStream(
        sseFrom([
          { data: JSON.stringify({ candidates: [{ content: { parts: [{ text: "Hi" }] } }] }) },
        ]),
      ),
    );
    expect(gem.at(-1)?.type).toBe("error");
    expect(gem.at(-1)?.error?.code).toBe("STREAM_TRUNCATED");
  });

  it("#7: AccountPool.acquireDispatchSlot enforces maxConcurrency cleanly", async () => {
    const pool = new AccountPool({
      endpoints: [
        {
          id: "ep-limited",
          dialect: "openai-chat",
          baseUrl: "https://api.example.com/v1",
          model: "gpt-test",
          maxConcurrency: 1,
        },
      ],
    });

    const rel1 = await pool.acquireDispatchSlot("ep-limited");
    expect(rel1).not.toBeNull();
    let secondAcquired = false;
    const secondPromise = pool.acquireDispatchSlot("ep-limited").then((rel) => {
      secondAcquired = true;
      return rel;
    });
    await new Promise((r) => setTimeout(r, 25));
    expect(secondAcquired).toBe(false);
    rel1!();
    const rel2 = await secondPromise;
    expect(secondAcquired).toBe(true);
    rel2?.();
  });

  it("#16: Anthropic bearer authMode sends Authorization: Bearer without oauth beta header", () => {
    const out = anthropicMessagesTranslator.encodeRequest(
      { model: "claude-sonnet-4-6", messages: [userMessage("ping")], reasoningEffort: "high" },
      {
        baseUrl: "https://relay.example.com",
        model: "claude-sonnet-4-6",
        apiKey: "sk-relay-123",
        headers: { "x-zenshi-auth-mode": "bearer" },
      },
    );
    expect(out.headers["authorization"]).toBe("Bearer sk-relay-123");
    expect(out.headers["x-api-key"]).toBeUndefined();
    expect(out.headers["anthropic-beta"] ?? "").not.toContain("oauth-2025-04-20");

    const fallback = anthropicMessagesTranslator.encodeRequest(
      { model: "claude-opus-5-6", messages: [userMessage("ping")], reasoningEffort: "max" },
      {
        baseUrl: "https://relay.example.com",
        model: "claude-opus-5-6",
        apiKey: "sk-relay-123",
        headers: { "x-zenshi-auth-mode": "bearer", "x-zenshi-compat-fallback": "1" },
      },
    );
    expect(fallback.body.output_config).toBeUndefined();
    expect(fallback.body.thinking).toBeUndefined();
    expect(fallback.headers["anthropic-beta"]).toBeUndefined();
  });

  it("#5 & #17: SwarmTab differentiates coordinator vs workers and resolves human-readable model names", () => {
    const endpoints: readonly ModelEndpointConfig[] = [
      {
        id: "ep-3s021q6",
        label: "king",
        dialect: "openai-responses",
        baseUrl: "https://relay.example.com/v1",
        model: "gpt-6.3-astra",
        tier: "flagship",
        billing: "payg",
        priority: 1,
        weight: 10,
        enabled: true,
        health: "healthy",
      },
    ];
    expect(formatModelDisplayName("model/ep-3s021q6", endpoints)).toBe("gpt-6.3-astra");

    const swarm: SwarmOverviewSnapshot = {
      active: true,
      goal: "Verify swarm cards",
      updatedAt: 1000,
      threads: [],
      messages: [],
      screenshots: [],
      members: [
        {
          name: "coordinator",
          role: "coordinator",
          model: "model/ep-3s021q6",
          state: "working",
          workspaceMode: "inherit",
          lastSeenAt: 1000,
        },
        {
          name: "review-1",
          role: "reviewer",
          model: "model/ep-3s021q6",
          state: "waiting",
          workspaceMode: "inherit",
          lastSeenAt: 1000,
        },
      ],
    };

    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(SwarmTab, { swarm, endpoints }),
      ),
    );
    expect(html).toContain("主控");
    expect(html).toContain("子代理");
    expect(html).toContain("gpt-6.3-astra");
    expect(html).toContain("border-l-[var(--zenshi-warning)]");
  });

  it("#19: RouteGraphCanvas stays live-only without dry-run/replay clutter and offers float-to-chat toggle", () => {
    const group = {
      id: "group/smart",
      label: "Smart",
      strategy: "smart" as const,
      endpointIds: ["ep-1"],
    };
    const endpoints: readonly ModelEndpointConfig[] = [
      {
        id: "ep-1",
        label: "king",
        dialect: "openai-responses",
        baseUrl: "https://relay.example.com/v1",
        model: "gpt-6.3-astra",
        tier: "flagship",
        billing: "payg",
        priority: 1,
        weight: 10,
        enabled: true,
        health: "healthy",
      },
    ];
    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(RouteGraphCanvas, {
          routing: {
            activeGroupId: "group/smart",
            secretMaskingEnabled: false,
            groups: [group],
            endpoints,
          },
          activeGroup: group,
          endpoints,
          onToggleFloatingHud: () => {},
        }),
      ),
    );
    expect(html).toContain('data-testid="route-graph-live"');
    expect(html).toContain('data-testid="route-float-to-chat-btn"');
    expect(html).not.toContain("预演飞行");
    expect(html).not.toContain("路由预演");
    expect(html).not.toContain("模拟轻量对话");
  });

  it("#3: ChatCanvas queue bar renders Sending… / Queued / Send now / Remove states cleanly", () => {
    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(ChatCanvas, {
          session: {
            summary: {
              id: "s1",
              projectId: "",
              title: "Test",
              cwd: "D:/Zenshi",
              model: "group/smart",
              groupId: "group/smart",
              reasoningEffort: "medium",
              status: "working",
              unreadCount: 0,
              messageCount: 1,
              leafId: "m1",
              branchCount: 1,
              updatedAt: 1000,
              contextUsedTokens: 0,
              contextWindowTokens: 128000,
              cacheHitRatePct: 0,
              estimatedCostUsd: 0,
            },
            messages: [
              { id: "m1", parentId: null, role: "user", content: "hi", createdAt: 1000 },
            ],
            queuedTurns: [
              { id: "q1", text: "立即调整方向", mode: "steer", createdAt: 1001 },
              { id: "q2", text: "完成后补测试", mode: "followUp", createdAt: 1002 },
            ],
            branches: [],
          },
          conversationWidth: "760px",
          savedScrollTop: 0,
          onScrollPositionChange: () => {},
          onForkMessage: () => {},
          onOpenArtifact: () => {},
          onCancelQueued: () => {},
          onReorderQueued: () => {},
          onPromoteQueued: () => {},
          onQuickPrompt: () => {},
        }),
      ),
    );
    expect(html).toContain("正在注入…");
    expect(html).toContain("排队中");
    expect(html).toContain("立即发送");
    expect(html).toContain("queued-send-now-q2");
  });

  it("i18n: all 30 supported locales resolve newly added keys without raw key fallback", () => {
    expect(SUPPORTED_LOCALES.length).toBe(30);
    for (const loc of SUPPORTED_LOCALES) {
      expect(translateMessage(loc.code, "chat.sendNow")).not.toBe("chat.sendNow");
      expect(translateMessage(loc.code, "chat.queueSending")).not.toBe("chat.queueSending");
      expect(translateMessage(loc.code, "settings.models.maxConcurrency")).not.toBe(
        "settings.models.maxConcurrency",
      );
      expect(translateMessage(loc.code, "settings.models.customHeaders")).not.toBe(
        "settings.models.customHeaders",
      );
    }
  });
});
