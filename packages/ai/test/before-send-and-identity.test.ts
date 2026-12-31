import { describe, expect, it } from "vitest";
import {
  AccountPool,
  SmartRouter,
  ZENSHI_CLIENT_REFERER,
  ZENSHI_CLIENT_TITLE,
  ZENSHI_CLIENT_USER_AGENT,
} from "../src/index.js";

function makeOpenAiSseResponse(text: string): Response {
  const payload = [
    `data: ${JSON.stringify({ id: "cmpl-1", choices: [{ delta: { content: text }, finish_reason: null }] })}\n\n`,
    `data: ${JSON.stringify({ id: "cmpl-1", choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`,
    "data: [DONE]\n\n",
  ].join("");
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

describe("Zenshi client identity headers & request:beforeSend hook", () => {
  it("injects default Zenshi User-Agent, X-Title, and HTTP-Referer headers and allows request:beforeSend body folding", async () => {
    let seenUrl = "";
    let seenHeaders: Record<string, string> = {};
    let seenBody: Record<string, unknown> = {};
    let hookAttempt = 0;
    let hookProtocol = "";
    let hookSessionId = "";

    const pool = new AccountPool({
      endpoints: [
        {
          id: "ep-king",
          label: "king",
          dialect: "openai-chat",
          baseUrl: "https://api.example.test/v1",
          apiKey: "sk-test-key",
          model: "deepseek-reasoner",
        },
      ],
      groups: [
        {
          id: "group/default",
          strategy: "sequential",
          endpointIds: ["ep-king"],
        },
      ],
    });

    const router = new SmartRouter({
      pool,
      defaultGroupId: "group/default",
      onBeforeSendRequest: async (ctx) => {
        hookAttempt = ctx.attempt;
        hookProtocol = ctx.protocol;
        hookSessionId = ctx.sessionId ?? "";
        const rawBody = ctx.body as Record<string, unknown>;
        return {
          body: {
            ...rawBody,
            x_history_folded: true,
          },
          headers: {
            "X-Plugin-Fold": "active",
          },
        };
      },
      fetch: async (input, init) => {
        seenUrl = String(input);
        seenHeaders = (init?.headers ?? {}) as Record<string, string>;
        seenBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return makeOpenAiSseResponse("Folded OK");
      },
    });

    const result = await router.complete({
      model: "group/default",
      messages: [{ role: "user", content: [{ type: "text", text: "Hello" }] }],
      metadata: { sessionId: "sess-fold-42" },
    });

    expect(result.text).toBe("Folded OK");
    expect(seenUrl).toContain("/chat/completions");
    expect(seenHeaders["User-Agent"]).toBe(ZENSHI_CLIENT_USER_AGENT);
    expect(seenHeaders["X-Title"]).toBe(ZENSHI_CLIENT_TITLE);
    expect(seenHeaders["HTTP-Referer"]).toBe(ZENSHI_CLIENT_REFERER);
    expect(seenHeaders["X-Plugin-Fold"]).toBe("active");
    expect(seenBody["x_history_folded"]).toBe(true);
    expect(hookAttempt).toBe(1);
    expect(hookProtocol).toBe("openai-chat");
    expect(hookSessionId).toBe("sess-fold-42");
  });

  it("aborts cleanly when request:beforeSend returns cancel: true", async () => {
    let fetchCalled = false;
    const pool = new AccountPool({
      endpoints: [
        {
          id: "ep-1",
          dialect: "openai-chat",
          baseUrl: "https://api.example.test/v1",
          apiKey: "sk-test",
          model: "gpt-4o",
        },
      ],
      groups: [{ id: "group/default", strategy: "sequential", endpointIds: ["ep-1"] }],
    });

    const router = new SmartRouter({
      pool,
      defaultGroupId: "group/default",
      onBeforeSendRequest: () => ({
        cancel: true,
        reason: "Blocked by budget guard plugin",
      }),
      fetch: async () => {
        fetchCalled = true;
        return makeOpenAiSseResponse("Should not run");
      },
    });

    const events: string[] = [];
    for await (const ev of router.stream({
      model: "group/default",
      messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
    })) {
      if (ev.type === "error") events.push(ev.error.message);
    }

    expect(fetchCalled).toBe(false);
    expect(events[0]).toContain("Blocked by budget guard plugin");
  });
});
