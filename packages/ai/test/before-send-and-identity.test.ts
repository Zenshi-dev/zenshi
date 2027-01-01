import { describe, expect, it } from "vitest";
import {
  AccountPool,
  buildAppAttributionHeaders,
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
  it("injects only standard RFC 9110 User-Agent by default (no X-Title/HTTP-Referer) and allows request:beforeSend body folding", async () => {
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
    expect(ZENSHI_CLIENT_USER_AGENT).toMatch(
      /^zenshi\/\d+\.\d+\.\d+.* \(\+https:\/\/github\.com\/Zenshi-dev\/zenshi\)$/,
    );
    expect(ZENSHI_CLIENT_USER_AGENT).not.toContain("0.1.13");
    expect(seenHeaders["X-Title"]).toBeUndefined();
    expect(seenHeaders["HTTP-Referer"]).toBeUndefined();
    expect(ZENSHI_CLIENT_TITLE).toBe("Zenshi");
    expect(ZENSHI_CLIENT_REFERER).toBe("https://github.com/Zenshi-dev/zenshi");
    expect(buildAppAttributionHeaders()).toEqual({
      "User-Agent": ZENSHI_CLIENT_USER_AGENT,
    });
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

  it("supports custom limited retries, infinite retry mode, and onAfterRequestError compactFirst/abort", async () => {
    // 1. Infinite retry mode succeeds on attempt 5 and emits infinite telemetry flag
    let attemptsInf = 0;
    const seenInfiniteFlags: boolean[] = [];
    const poolInf = new AccountPool({
      endpoints: [
        {
          id: "ep-inf",
          dialect: "openai-chat",
          baseUrl: "https://api.example.test/v1",
          apiKey: "sk-test",
          model: "gpt-4o",
        },
      ],
      groups: [{ id: "group/default", strategy: "sequential", endpointIds: ["ep-inf"] }],
    });
    const routerInf = new SmartRouter({
      pool: poolInf,
      defaultGroupId: "group/default",
      retryPolicy: { mode: "infinite", baseDelayMs: 100, maxDelayMs: 100 },
      fetch: async () => {
        attemptsInf += 1;
        if (attemptsInf < 5) {
          return new Response(JSON.stringify({ error: { message: "rate limited" } }), {
            status: 429,
            headers: { "content-type": "application/json", "retry-after": "0" },
          });
        }
        return makeOpenAiSseResponse("Recovered on attempt 5");
      },
    });
    routerInf.telemetry.on("route:hop", (hop) => {
      if (hop.infinite) seenInfiniteFlags.push(true);
    });
    const resInf = await routerInf.complete({
      model: "group/default",
      messages: [{ role: "user", content: [{ type: "text", text: "Retry infinitely" }] }],
    });
    expect(attemptsInf).toBe(5);
    expect(seenInfiniteFlags.length).toBe(4);
    expect(resInf.text).toBe("Recovered on attempt 5");

    // 2. onAfterRequestError with compactFirst triggers guarded compaction and retries cleanly
    let attemptsCompact = 0;
    let compactedCount = 0;
    const poolCompact = new AccountPool({
      endpoints: [
        {
          id: "ep-compact",
          dialect: "openai-chat",
          baseUrl: "https://api.example.test/v1",
          apiKey: "sk-test",
          model: "gpt-4o",
        },
      ],
      groups: [{ id: "group/default", strategy: "sequential", endpointIds: ["ep-compact"] }],
    });
    const routerCompact = new SmartRouter({
      pool: poolCompact,
      defaultGroupId: "group/default",
      retryPolicy: { mode: "off" },
      onAfterRequestError: (ctx) => {
        if (ctx.statusCode === 413) {
          return { action: "retry", compactFirst: true, delayMs: 0 };
        }
        return { action: "abort", reason: "fatal non-recoverable" };
      },
      onCompactBeforeRetry: async () => {
        compactedCount += 1;
        return true;
      },
      fetch: async () => {
        attemptsCompact += 1;
        if (attemptsCompact === 1) {
          return new Response(JSON.stringify({ error: { message: "payload too large" } }), {
            status: 413,
            headers: { "content-type": "application/json" },
          });
        }
        return makeOpenAiSseResponse("Recovered after compaction");
      },
    });
    const resCompact = await routerCompact.complete({
      model: "group/default",
      messages: [{ role: "user", content: [{ type: "text", text: "Big prompt" }] }],
    });
    expect(attemptsCompact).toBe(2);
    expect(compactedCount).toBe(1);
    expect(resCompact.text).toBe("Recovered after compaction");
  });
});
