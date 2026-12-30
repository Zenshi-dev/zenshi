import { describe, expect, it } from "vitest";
import {
  AccountPool,
  anthropicMessagesTranslator,
  clearCopilotSessionCache,
  extractQuotaWindowHeaders,
  geminiTranslator,
  resolveEndpointRuntimeAuth,
  SmartRouter,
  StrategyPlanner,
  textPart,
  userMessage,
  type GenerationRequest,
  type ModelEndpoint,
  type RoutingGroup,
} from "../src/index.js";

function makeReq(
  model: string,
  text: string,
  extra?: Partial<GenerationRequest>,
): GenerationRequest {
  return {
    model,
    messages: [userMessage(text)],
    ...extra,
  };
}

describe("10-Strategy Smart Router, Cache Affinity, Condition Rules & Dry-Run Peek", () => {
  const endpoints: readonly ModelEndpoint[] = [
    {
      id: "ep-sub-primary",
      label: "Claude Subscription",
      dialect: "anthropic-messages",
      baseUrl: "https://api.anthropic.com",
      model: "claude-sonnet-5-5",
      billing: "subscription",
      tier: "flagship",
      priority: 1,
      weight: 60,
      contextWindow: 1_000_000,
    },
    {
      id: "ep-fast-payg",
      label: "Fast Flash",
      dialect: "openai-chat",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-5.4-mini",
      billing: "payg",
      tier: "fast",
      priority: 2,
      weight: 30,
      contextWindow: 128_000,
      pricing: { inputPerMillionUsd: 0.25, outputPerMillionUsd: 1.0 },
    },
    {
      id: "ep-heavy-payg",
      label: "Flagship Payg",
      dialect: "openai-responses",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-6.3a",
      billing: "payg",
      tier: "flagship",
      priority: 3,
      weight: 10,
      contextWindow: 1_050_000,
      pricing: { inputPerMillionUsd: 5.0, outputPerMillionUsd: 15.0 },
    },
  ];

  it("ranks fastest by live EWMA TTFT + TPS", () => {
    let now = 1_000;
    const pool = new AccountPool({ endpoints, now: () => now });
    const group: RoutingGroup = {
      id: "group/fastest",
      strategy: "fastest",
      endpointIds: endpoints.map((e) => e.id),
    };
    pool.addGroup(group);

    pool.recordSuccess("ep-sub-primary", 1600, now, { ttftMs: 920, outputTokens: 120 });
    pool.recordSuccess("ep-fast-payg", 420, now, { ttftMs: 130, outputTokens: 180 });

    const planner = new StrategyPlanner();
    const sel = planner.selectCandidates(group, makeReq("group/fastest", "hi"), pool, now);
    expect(sel.candidates[0]?.id).toBe("ep-fast-payg");
    expect(sel.reason).toContain("fastest:ep-fast-payg");
  });

  it("ranks cheapest by blended $/1M token cost and drain exhausts subscription before payg", () => {
    let now = 5_000;
    const pool = new AccountPool({ endpoints, now: () => now });
    const cheapGroup: RoutingGroup = {
      id: "group/cheap",
      strategy: "cheapest",
      endpointIds: ["ep-heavy-payg", "ep-fast-payg", "ep-sub-primary"],
    };
    const drainGroup: RoutingGroup = {
      id: "group/drain",
      strategy: "drain",
      endpointIds: ["ep-heavy-payg", "ep-sub-primary", "ep-fast-payg"],
    };
    pool.addGroup(cheapGroup);
    pool.addGroup(drainGroup);

    const planner = new StrategyPlanner();
    const cheapSel = planner.selectCandidates(cheapGroup, makeReq("group/cheap", "hello"), pool, now);
    expect(cheapSel.candidates[0]?.id).toBe("ep-sub-primary");
    expect(cheapSel.candidates[1]?.id).toBe("ep-fast-payg");
    expect(cheapSel.candidates[2]?.id).toBe("ep-heavy-payg");

    const drain1 = planner.selectCandidates(drainGroup, makeReq("group/drain", "work"), pool, now);
    expect(drain1.candidates[0]?.id).toBe("ep-sub-primary");

    // Exhaust subscription quota window -> drain switches cleanly to healthy payg node
    pool.recordFailure("ep-sub-primary", {
      statusCode: 429,
      code: "QUOTA_EXHAUSTED",
      reason: "5h window reached",
      now,
    });
    const drain2 = planner.selectCandidates(drainGroup, makeReq("group/drain", "work"), pool, now + 10);
    expect(drain2.candidates[0]?.id).toBe("ep-fast-payg");
  });

  it("routes >128K token payloads to 1M-window endpoints under context-fit", () => {
    const now = 10_000;
    const pool = new AccountPool({
      endpoints: [
        { ...endpoints[1]!, priority: 1 }, // 128K window, priority 1
        { ...endpoints[2]!, priority: 2 }, // 1.05M window, priority 2
      ],
      now: () => now,
    });
    const group: RoutingGroup = {
      id: "group/ctx",
      strategy: "context-fit",
      endpointIds: ["ep-fast-payg", "ep-heavy-payg"],
    };
    pool.addGroup(group);
    const planner = new StrategyPlanner();

    // Short prompt fits 128K priority-1 node
    const shortSel = planner.selectCandidates(group, makeReq("group/ctx", "short prompt"), pool, now);
    expect(shortSel.candidates[0]?.id).toBe("ep-fast-payg");

    // Huge >140K token prompt (~520,000 chars) promotes 1.05M window endpoint
    const longText = "x".repeat(520_000);
    const longSel = planner.selectCandidates(group, makeReq("group/ctx", longText), pool, now);
    expect(longSel.candidates[0]?.id).toBe("ep-heavy-payg");
  });

  it("honors declarative condition rules, sticky session cache affinity, and side-effect-free peekCandidates", () => {
    let now = 20_000;
    const pool = new AccountPool({ endpoints, now: () => now });
    const rrGroup: RoutingGroup = {
      id: "group/rr",
      strategy: "round-robin",
      endpointIds: ["ep-sub-primary", "ep-fast-payg", "ep-heavy-payg"],
      cacheAffinityEnabled: true,
      rules: [
        {
          id: "r-vision",
          condition: "vision",
          targetEndpointId: "ep-heavy-payg",
          enabled: true,
        },
      ],
    };
    pool.addGroup(rrGroup);
    const router = new SmartRouter({ pool, defaultGroupId: "group/rr" });

    // Dry-run peek does NOT advance round-robin cursor
    const peek1 = router.peekRoute(makeReq("group/rr", "test 1"));
    const peek2 = router.peekRoute(makeReq("group/rr", "test 2"));
    expect(peek1.candidates[0]?.id).toBe("ep-sub-primary");
    expect(peek2.candidates[0]?.id).toBe("ep-sub-primary");

    // Vision condition rule overrides round-robin order
    const visionReq: GenerationRequest = {
      model: "group/rr",
      messages: [
        {
          role: "user",
          content: [
            textPart("inspect this screenshot"),
            { type: "image", source: { type: "base64", mediaType: "image/png", data: "AAAA" } },
          ],
        },
      ],
    };
    const visionPeek = router.peekRoute(visionReq);
    expect(visionPeek.candidates[0]?.id).toBe("ep-heavy-payg");
    expect(visionPeek.selectionReason).toContain("rule:vision->ep-heavy-payg");

    // Sticky session cache affinity pins follow-up turns for the same sessionId
    pool.recordSessionAffinity("sess-abc", "ep-fast-payg", 300_000, now);
    const stickyPeek = router.peekRoute(
      makeReq("group/rr", "follow up turn", { metadata: { sessionId: "sess-abc" } }),
    );
    expect(stickyPeek.candidates[0]?.id).toBe("ep-fast-payg");
    expect(stickyPeek.selectionReason).toContain("cache-affinity:ep-fast-payg");

    // After TTL expires, normal strategy ordering resumes
    now += 305_000;
    const expiredPeek = router.peekRoute(
      makeReq("group/rr", "after ttl", { metadata: { sessionId: "sess-abc" } }),
    );
    expect(expiredPeek.candidates[0]?.id).toBe("ep-sub-primary");
  });

  it("handles subscription OAuth wire protocols (Anthropic Bearer+beta, Gemini Bearer, Copilot session exchange) and Quota Pace + Soonest-Reset", async () => {
    // 1. Anthropic OAuth subscription token -> Authorization: Bearer + anthropic-beta: oauth-2025-04-20 (no x-api-key)
    const anthOut = anthropicMessagesTranslator.encodeRequest(
      makeReq("claude-sonnet-5-5", "hello", { reasoningEffort: "high" }),
      {
        baseUrl: "https://api.anthropic.com",
        model: "claude-sonnet-5-5",
        apiKey: "sk-ant-oat01-real-subscription-oauth-token",
      },
    );
    expect(anthOut.headers["authorization"]).toBe("Bearer sk-ant-oat01-real-subscription-oauth-token");
    expect(anthOut.headers["x-api-key"]).toBeUndefined();
    expect(anthOut.headers["anthropic-beta"]).toContain("oauth-2025-04-20");

    // 2. Gemini OAuth access token -> Authorization: Bearer (no x-goog-api-key)
    const gemOut = geminiTranslator.encodeRequest(makeReq("gemini-2.5-pro", "hello"), {
      baseUrl: "https://generativelanguage.googleapis.com",
      model: "gemini-2.5-pro",
      apiKey: "ya29.a0AfH6SMB_real_google_oauth_token",
    });
    expect(gemOut.headers["authorization"]).toBe("Bearer ya29.a0AfH6SMB_real_google_oauth_token");
    expect(gemOut.headers["x-goog-api-key"]).toBeUndefined();

    // 3. GitHub Copilot ghu_ token -> copilot_internal/v2/token exchange + Copilot-Integration-Id
    clearCopilotSessionCache();
    let tokenExchanged = 0;
    const mockCopilotFetch: typeof globalThis.fetch = async (url) => {
      expect(String(url)).toContain("copilot_internal/v2/token");
      tokenExchanged += 1;
      return new Response(
        JSON.stringify({
          token: "tid=copilot_sess_123;exp=1999999999",
          expires_at: 1999999999,
          endpoints: { api: "https://api.individual.githubcopilot.com" },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    const copilotAuth = await resolveEndpointRuntimeAuth(
      {
        id: "ep-sub-copilot",
        dialect: "openai-chat",
        baseUrl: "https://api.githubcopilot.com",
        model: "claude-sonnet-5-5",
        apiKey: "ghu_mockGitHubOAuthToken12345",
        billing: "subscription",
      },
      mockCopilotFetch,
      1_700_000_000_000,
    );
    expect(tokenExchanged).toBe(1);
    expect(copilotAuth.baseUrl).toBe("https://api.individual.githubcopilot.com");
    expect(copilotAuth.apiKey).toBe("tid=copilot_sess_123;exp=1999999999");
    expect(copilotAuth.headers?.["Copilot-Integration-Id"]).toBe("vscode-chat");

    // 4. Unified rate-limit header harvesting + Quota Pace & Soonest-Reset subscription ranking
    const now = 1_700_000_000_000;
    const parsedHeaders = extractQuotaWindowHeaders(
      new Headers({
        "anthropic-ratelimit-unified-5h-utilization": "0.82",
        "anthropic-ratelimit-unified-7d-utilization": "0.31",
        "anthropic-ratelimit-unified-5h-reset": String(Math.floor((now + 4 * 3_600_000) / 1000)),
      }),
      now,
    );
    expect(parsedHeaders?.quota5hUsedPct).toBe(82);
    expect(parsedHeaders?.quotaWeekUsedPct).toBe(31);

    const subAcctA: ModelEndpoint = {
      id: "sub-acct-a",
      dialect: "anthropic-messages",
      baseUrl: "https://api.anthropic.com",
      model: "claude-sonnet-5-5",
      billing: "subscription",
      tier: "flagship",
      priority: 1,
      // 85% used with 4 hours left -> 15% / 4h = 3.75%/h pace, resets in 4h
      quotaUsedPct: 85,
      quotaResetAt: now + 4 * 3_600_000,
    };
    const subAcctB: ModelEndpoint = {
      id: "sub-acct-b",
      dialect: "anthropic-messages",
      baseUrl: "https://api.anthropic.com",
      model: "claude-sonnet-5-5",
      billing: "subscription",
      tier: "flagship",
      priority: 2,
      // 20% used with 1 hour left -> 80% / 1h = 80%/h pace, AND resets soonest (1h)!
      quotaUsedPct: 20,
      quotaResetAt: now + 1 * 3_600_000,
    };

    const pool = new AccountPool({ endpoints: [subAcctA, subAcctB], now: () => now });
    const paceGroup: RoutingGroup = {
      id: "group/pace",
      strategy: "pace",
      endpointIds: ["sub-acct-a", "sub-acct-b"],
    };
    const drainSoonestGroup: RoutingGroup = {
      id: "group/drain-soonest",
      strategy: "drain",
      endpointIds: ["sub-acct-a", "sub-acct-b"],
    };
    pool.addGroup(paceGroup);
    pool.addGroup(drainSoonestGroup);

    const planner = new StrategyPlanner();
    const paceSel = planner.selectCandidates(paceGroup, makeReq("group/pace", "code"), pool, now);
    expect(paceSel.candidates[0]?.id).toBe("sub-acct-b");
    expect(paceSel.reason).toContain("pace:sub-acct-b");

    // Drain consumes sub-acct-b first even though priority is 2 because its window resets in 1h vs 4h
    const drainSel = planner.selectCandidates(
      drainSoonestGroup,
      makeReq("group/drain-soonest", "code"),
      pool,
      now,
    );
    expect(drainSel.candidates[0]?.id).toBe("sub-acct-b");
  });
});
