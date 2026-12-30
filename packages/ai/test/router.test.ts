import { describe, expect, it } from "vitest";
import { collectStreamResponse, userMessage, type GenerationRequest } from "../src/ir.js";
import {
  AccountPool,
  classifyRequestComplexity,
  parseRetryAfterMs,
  SmartRouter,
  StrategyPlanner,
  type ModelEndpoint,
} from "../src/router/index.js";
import { RouteTelemetryBus, type RouteTelemetryRecord } from "../src/telemetry.js";

function makeOpenAiSseResponse(text: string, promptTokens = 100, completionTokens = 20): Response {
  const sseBody =
    `data: ${JSON.stringify({
      id: "chatcmpl-mock",
      model: "mock-model",
      choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }],
    })}\n\n` +
    `data: ${JSON.stringify({
      id: "chatcmpl-mock",
      model: "mock-model",
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
    })}\n\n` +
    `data: ${JSON.stringify({
      id: "chatcmpl-mock",
      model: "mock-model",
      choices: [],
      usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens },
    })}\n\n` +
    `data: [DONE]\n\n`;

  return new Response(sseBody, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function makeEndpoint(overrides: Partial<ModelEndpoint> & { id: string }): ModelEndpoint {
  return {
    dialect: "openai-chat",
    baseUrl: `http://mock.local/${overrides.id}`,
    model: `model-${overrides.id}`,
    ...overrides,
  };
}

describe("AccountPool & Retry-After parsing", () => {
  it("parses numeric delta-seconds and HTTP-date Retry-After headers", () => {
    const now = Date.UTC(2026, 5, 1, 12, 0, 0);
    expect(parseRetryAfterMs("2", now)).toBe(2000);
    expect(parseRetryAfterMs("0.25", now)).toBe(250);
    expect(parseRetryAfterMs("Mon, 01 Jun 2026 12:00:15 GMT", now)).toBe(15000);
    expect(parseRetryAfterMs("invalid-header", now)).toBeUndefined();
    expect(parseRetryAfterMs(null, now)).toBeUndefined();
  });

  it("tracks error streaks, exponential cooldowns, and healthy recovery", () => {
    let clock = 10_000;
    const pool = new AccountPool({
      baseCooldownMs: 500,
      maxCooldownMs: 5_000,
      now: () => clock,
      endpoints: [makeEndpoint({ id: "ep-1" })],
    });

    expect(pool.isHealthy("ep-1")).toBe(true);

    const cd1 = pool.recordFailure("ep-1", { statusCode: 503, reason: "down" });
    expect(cd1).toBe(500);
    expect(pool.isHealthy("ep-1")).toBe(false);
    expect(pool.getHealth("ep-1")?.errorStreak).toBe(1);

    clock += 600;
    expect(pool.isHealthy("ep-1")).toBe(true);

    const cd2 = pool.recordFailure("ep-1", { statusCode: 503, reason: "down-again" });
    expect(cd2).toBe(1000);
    expect(pool.getHealth("ep-1")?.errorStreak).toBe(2);

    const cd3 = pool.recordFailure("ep-1", {
      statusCode: 429,
      retryAfterMs: 3200,
      reason: "rate-limited",
    });
    expect(cd3).toBe(3200);

    pool.recordSuccess("ep-1", 42);
    expect(pool.getHealth("ep-1")?.errorStreak).toBe(0);
    expect(pool.getHealth("ep-1")?.status).toBe("healthy");
  });
});

describe("All 6 routing strategies", () => {
  it("1. smart: routes simple Q&A to fast tier and multi-file/tool coding turns to flagship tier", () => {
    const fast = makeEndpoint({ id: "fast-node", tier: "fast", priority: 10 });
    const balanced = makeEndpoint({ id: "balanced-node", tier: "balanced", priority: 20 });
    const flagship = makeEndpoint({ id: "flagship-node", tier: "flagship", priority: 30 });

    const pool = new AccountPool({
      endpoints: [flagship, balanced, fast],
      groups: [
        {
          id: "group/smart",
          strategy: "smart",
          endpointIds: ["flagship-node", "balanced-node", "fast-node"],
        },
      ],
    });
    const planner = new StrategyPlanner();
    const group = pool.getGroup("group/smart")!;

    const simpleReq: GenerationRequest = {
      model: "group/smart",
      messages: [userMessage("What does HTTP 204 mean?")],
    };
    const simpleSel = planner.selectCandidates(group, simpleReq, pool);
    expect(simpleSel.complexity?.level).toBe("simple");
    expect(simpleSel.candidates[0]?.id).toBe("fast-node");

    const moderateReq: GenerationRequest = {
      model: "group/smart",
      messages: [
        userMessage("Here is a snippet:\n```ts\nconst a = 1;\n```"),
      ],
    };
    const modSel = planner.selectCandidates(group, moderateReq, pool);
    expect(modSel.complexity?.level).toBe("moderate");
    expect(modSel.candidates[0]?.id).toBe("balanced-node");

    const complexReq: GenerationRequest = {
      model: "group/smart",
      reasoningEffort: "high",
      tools: [
        { name: "read", description: "read", parameters: { type: "object" } },
        { name: "edit", description: "edit", parameters: { type: "object" } },
        { name: "bash", description: "bash", parameters: { type: "object" } },
      ],
      messages: [
        userMessage(
          "Refactor packages/ai/src/router/pool.ts and packages/ai/src/router/failover.ts to fix the race condition.",
        ),
      ],
    };
    const complexSel = planner.selectCandidates(group, complexReq, pool);
    expect(complexSel.complexity?.level).toBe("complex");
    expect(complexSel.candidates[0]?.id).toBe("flagship-node");
    expect(classifyRequestComplexity(complexReq).score).toBeGreaterThanOrEqual(4);
  });

  it("2. sequential: follows strict priority order", () => {
    const pool = new AccountPool({
      endpoints: [
        makeEndpoint({ id: "low-prio", priority: 30 }),
        makeEndpoint({ id: "high-prio", priority: 10 }),
        makeEndpoint({ id: "mid-prio", priority: 20 }),
      ],
      groups: [
        { id: "g/seq", strategy: "sequential", endpointIds: ["low-prio", "high-prio", "mid-prio"] },
      ],
    });
    const planner = new StrategyPlanner();
    const sel = planner.selectCandidates(
      pool.getGroup("g/seq")!,
      { model: "g/seq", messages: [userMessage("hi")] },
      pool,
    );
    expect(sel.candidates.map((c) => c.id)).toEqual(["high-prio", "mid-prio", "low-prio"]);
  });

  it("3. round-robin: rotates evenly across healthy endpoints", () => {
    const pool = new AccountPool({
      endpoints: [makeEndpoint({ id: "a" }), makeEndpoint({ id: "b" }), makeEndpoint({ id: "c" })],
      groups: [{ id: "g/rr", strategy: "round-robin", endpointIds: ["a", "b", "c"] }],
    });
    const planner = new StrategyPlanner();
    const group = pool.getGroup("g/rr")!;
    const req: GenerationRequest = { model: "g/rr", messages: [userMessage("ping")] };

    const picks = Array.from({ length: 6 }, () => planner.selectCandidates(group, req, pool).candidates[0]?.id);
    expect(picks).toEqual(["a", "b", "c", "a", "b", "c"]);
  });

  it("4. least-used: chooses node with fewest active then total requests", () => {
    const pool = new AccountPool({
      endpoints: [makeEndpoint({ id: "a" }), makeEndpoint({ id: "b" }), makeEndpoint({ id: "c" })],
      groups: [{ id: "g/lu", strategy: "least-used", endpointIds: ["a", "b", "c"] }],
    });
    pool.markRequestStart("a");
    pool.markRequestEnd("a");
    pool.markRequestStart("a");
    pool.markRequestEnd("a");
    pool.markRequestStart("b"); // active=1, total=1

    const planner = new StrategyPlanner();
    const sel = planner.selectCandidates(
      pool.getGroup("g/lu")!,
      { model: "g/lu", messages: [userMessage("ping")] },
      pool,
    );
    // c has 0 active / 0 total; a has 0 active / 2 total; b has 1 active
    expect(sel.candidates.map((ep) => ep.id)).toEqual(["c", "a", "b"]);
  });

  it("5. free-first: prioritizes free -> included -> payg and spills over on cooldown", () => {
    const pool = new AccountPool({
      endpoints: [
        makeEndpoint({ id: "payg-1", billing: "payg", priority: 1 }),
        makeEndpoint({ id: "inc-1", billing: "included", priority: 2 }),
        makeEndpoint({ id: "free-1", billing: "free", priority: 3 }),
      ],
      groups: [{ id: "g/free", strategy: "free-first", endpointIds: ["payg-1", "inc-1", "free-1"] }],
    });
    const planner = new StrategyPlanner();
    const group = pool.getGroup("g/free")!;
    const req: GenerationRequest = { model: "g/free", messages: [userMessage("hi")] };

    expect(planner.selectCandidates(group, req, pool).candidates.map((c) => c.id)).toEqual([
      "free-1",
      "inc-1",
      "payg-1",
    ]);

    pool.recordFailure("free-1", { statusCode: 429, retryAfterMs: 10_000, reason: "quota" });
    expect(planner.selectCandidates(group, req, pool).candidates[0]?.id).toBe("inc-1");

    pool.recordFailure("inc-1", { statusCode: 429, retryAfterMs: 10_000, reason: "quota" });
    expect(planner.selectCandidates(group, req, pool).candidates[0]?.id).toBe("payg-1");
  });

  it("6. weighted: delivers deterministic smooth weighted proportional distribution", () => {
    const pool = new AccountPool({
      endpoints: [
        makeEndpoint({ id: "heavy", weight: 3 }),
        makeEndpoint({ id: "light", weight: 1 }),
      ],
      groups: [{ id: "g/w", strategy: "weighted", endpointIds: ["heavy", "light"] }],
    });
    const planner = new StrategyPlanner();
    const group = pool.getGroup("g/w")!;
    const req: GenerationRequest = { model: "g/w", messages: [userMessage("hi")] };

    const picks = Array.from(
      { length: 8 },
      () => planner.selectCandidates(group, req, pool).candidates[0]?.id,
    );
    expect(picks.filter((p) => p === "heavy")).toHaveLength(6);
    expect(picks.filter((p) => p === "light")).toHaveLength(2);
    // Smoothness check: never puts all 6 heavy requests back-to-back.
    expect(picks).toEqual(["heavy", "heavy", "light", "heavy", "heavy", "heavy", "light", "heavy"]);
  });
});

describe("Auto-failover & real-time RouteTelemetry", () => {
  it("fails over automatically on HTTP 429 in < 200ms and emits exact telemetry event sequence", async () => {
    const pool = new AccountPool({
      endpoints: [
        makeEndpoint({ id: "primary-429", priority: 1 }),
        makeEndpoint({ id: "backup-ok", priority: 2 }),
      ],
      groups: [
        {
          id: "group/coding",
          strategy: "sequential",
          endpointIds: ["primary-429", "backup-ok"],
        },
      ],
    });

    const telemetry = new RouteTelemetryBus();
    const trace: RouteTelemetryRecord[] = [];
    telemetry.onAny((rec) => trace.push(rec));

    const mockFetch: typeof globalThis.fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("primary-429")) {
        return new Response('{"error":"rate_limit_exceeded"}', {
          status: 429,
          headers: { "retry-after": "5" },
        });
      }
      return makeOpenAiSseResponse("Recovered cleanly!");
    };

    const router = new SmartRouter({ pool, telemetry, fetch: mockFetch });

    const start = performance.now();
    const result = await router.complete({
      requestId: "req-failover-1",
      model: "group/coding",
      messages: [userMessage("Solve this bug")],
    });
    const elapsedMs = performance.now() - start;

    expect(elapsedMs).toBeLessThan(200);
    expect(result.text).toBe("Recovered cleanly!");
    expect(result.route?.nodeId).toBe("backup-ok");
    expect(result.route?.attempt).toBe(2);

    // Primary node is now cooling down with Retry-After ~5000ms.
    const primaryHealth = pool.getHealth("primary-429")!;
    expect(primaryHealth.status).toBe("cooldown");
    expect(primaryHealth.cooldownRemainingMs).toBeGreaterThan(4000);
    expect(pool.getHealth("backup-ok")?.totalSuccesses).toBe(1);

    // Exact telemetry sequence verification.
    expect(trace.map((t) => t.type)).toEqual([
      "route:dispatch",
      "route:hop",
      "route:failover",
      "route:hop",
      "route:complete",
    ]);
    expect(trace[0]?.payload).toMatchObject({
      reqId: "req-failover-1",
      groupId: "group/coding",
      strategy: "sequential",
    });
    expect(trace[1]?.payload).toMatchObject({
      fromNode: "router",
      toNode: "primary-429",
    });
    expect(trace[2]?.payload).toMatchObject({
      failedNode: "primary-429",
      nextNode: "backup-ok",
      statusCode: 429,
    });
    expect(trace[3]?.payload).toMatchObject({
      fromNode: "primary-429",
      toNode: "backup-ok",
    });
    expect(trace[4]?.payload).toMatchObject({
      targetNode: "backup-ok",
    });
  });

  it("fails over automatically on TTFT timeout before tokens are committed", async () => {
    const pool = new AccountPool({
      endpoints: [
        makeEndpoint({ id: "slow-stall", priority: 1, ttftTimeoutMs: 35 }),
        makeEndpoint({ id: "fast-backup", priority: 2, ttftTimeoutMs: 500 }),
      ],
      groups: [
        { id: "group/ttft", strategy: "sequential", endpointIds: ["slow-stall", "fast-backup"] },
      ],
    });
    const telemetry = new RouteTelemetryBus();
    const failovers: string[] = [];
    telemetry.on("route:failover", (ev) => failovers.push(`${ev.failedNode}->${ev.nextNode}`));

    const mockFetch: typeof globalThis.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("slow-stall")) {
        // Hang until aborted by TTFT timeout.
        await new Promise<void>((_, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason ?? new Error("aborted")));
        });
      }
      return makeOpenAiSseResponse("Backup answered fast!");
    };

    const router = new SmartRouter({ pool, telemetry, fetch: mockFetch });
    const start = performance.now();
    const res = await router.complete({
      model: "group/ttft",
      messages: [userMessage("Hi")],
    });
    const elapsedMs = performance.now() - start;

    expect(elapsedMs).toBeLessThan(200);
    expect(res.text).toBe("Backup answered fast!");
    expect(res.route?.nodeId).toBe("fast-backup");
    expect(failovers).toEqual(["slow-stall->fast-backup"]);
  });

  it("does NOT duplicate output via failover when an error occurs AFTER tokens are committed", async () => {
    const pool = new AccountPool({
      endpoints: [
        makeEndpoint({ id: "mid-fail", priority: 1 }),
        makeEndpoint({ id: "backup", priority: 2 }),
      ],
      groups: [{ id: "g/mid", strategy: "sequential", endpointIds: ["mid-fail", "backup"] }],
    });

    let backupCalled = false;
    const mockFetch: typeof globalThis.fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("backup")) {
        backupCalled = true;
        return makeOpenAiSseResponse("should-not-run");
      }
      const encoder = new TextEncoder();
      let pulls = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(ctrl) {
          pulls += 1;
          if (pulls === 1) {
            ctrl.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  id: "c1",
                  choices: [{ index: 0, delta: { content: "Partial " }, finish_reason: null }],
                })}\n\n`,
              ),
            );
            return;
          }
          ctrl.error(new Error("socket reset mid-stream"));
        },
      });
      return new Response(body, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    };

    const router = new SmartRouter({ pool, fetch: mockFetch });
    const res = await collectStreamResponse(
      router.stream({ model: "g/mid", messages: [userMessage("test")] }),
    );

    expect(res.text).toBe("Partial ");
    expect(res.error?.code).toBe("NETWORK_ERROR");
    expect(backupCalled).toBe(false);
  });

  it("does not retry non-retryable HTTP 400 and respects caller AbortSignal", async () => {
    let attempts = 0;
    const pool = new AccountPool({
      endpoints: [makeEndpoint({ id: "n1", priority: 1 }), makeEndpoint({ id: "n2", priority: 2 })],
      groups: [{ id: "g/err", strategy: "sequential", endpointIds: ["n1", "n2"] }],
    });

    const router = new SmartRouter({
      pool,
      fetch: async () => {
        attempts += 1;
        return new Response('{"error":"invalid_prompt"}', { status: 400 });
      },
    });

    const badRes = await router.complete({ model: "g/err", messages: [userMessage("bad")] });
    expect(badRes.error?.statusCode).toBe(400);
    expect(attempts).toBe(1);

    const abortController = new AbortController();
    abortController.abort();
    const abortedRes = await router.complete(
      { model: "g/err", messages: [userMessage("cancelled")] },
      { signal: abortController.signal },
    );
    expect(abortedRes.error?.code).toBe("ABORTED");
    expect(abortedRes.stopReason).toBe("cancelled");
  });

  it("fails over across 503 server error, 402 quota exhaustion, and 401 expired key to healthy backup", async () => {
    const pool = new AccountPool({
      endpoints: [
        makeEndpoint({ id: "ep-503", priority: 1 }),
        makeEndpoint({ id: "ep-402", priority: 2 }),
        makeEndpoint({ id: "ep-401", priority: 3 }),
        makeEndpoint({ id: "ep-ok", priority: 4 }),
      ],
      groups: [
        {
          id: "g/cascade",
          strategy: "sequential",
          endpointIds: ["ep-503", "ep-402", "ep-401", "ep-ok"],
        },
      ],
    });
    const telemetry = new RouteTelemetryBus();
    const failovers: number[] = [];
    telemetry.on("route:failover", (ev) => {
      if (ev.statusCode !== undefined) {
        failovers.push(ev.statusCode);
      }
    });

    const router = new SmartRouter({
      pool,
      telemetry,
      fetch: async (input) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.includes("ep-503")) {
          return new Response("service unavailable", { status: 503 });
        }
        if (url.includes("ep-402")) {
          return new Response("insufficient quota", { status: 402 });
        }
        if (url.includes("ep-401")) {
          return new Response("expired key", { status: 401 });
        }
        return makeOpenAiSseResponse("Cascade succeeded!");
      },
    });

    const res = await router.complete({ model: "g/cascade", messages: [userMessage("go")] });
    expect(res.text).toBe("Cascade succeeded!");
    expect(res.route?.nodeId).toBe("ep-ok");
    expect(res.route?.attempt).toBe(4);
    expect(failovers).toEqual([503, 402, 401]);
  });

  it("retries transient 503 server_overloaded on a single endpoint before committing tokens", async () => {
    let calls = 0;
    const pool = new AccountPool({
      endpoints: [makeEndpoint({ id: "ep-single" })],
      groups: [{ id: "g/single", strategy: "sequential", endpointIds: ["ep-single"] }],
    });

    const router = new SmartRouter({
      pool,
      maxTransientRetries: 2,
      fetch: async () => {
        calls += 1;
        if (calls === 1) {
          return new Response(
            '{"error":{"code":"server_overloaded","message":"The server is overloaded"}}',
            { status: 503, headers: { "retry-after": "0" } },
          );
        }
        return makeOpenAiSseResponse("Recovered on single endpoint!");
      },
    });

    const res = await router.complete({ model: "g/single", messages: [userMessage("ping")] });
    expect(calls).toBe(2);
    expect(res.text).toBe("Recovered on single endpoint!");
  });

  it("keeps SSE stream alive across response.queued / response.in_progress heartbeats before first output delta", async () => {
    const pool = new AccountPool({
      endpoints: [
        makeEndpoint({
          id: "ep-resp-queued",
          dialect: "openai-responses",
          ttftTimeoutMs: 140,
        }),
      ],
      groups: [{ id: "g/queued", strategy: "sequential", endpointIds: ["ep-resp-queued"] }],
    });

    const router = new SmartRouter({
      pool,
      maxTransientRetries: 0,
      fetch: async () => {
        const encoder = new TextEncoder();
        const frames = [
          'event: response.created\ndata: {"type":"response.created","response":{"id":"r1","status":"queued"}}\n\n',
          'event: response.queued\ndata: {"type":"response.queued","response":{"id":"r1","status":"queued"}}\n\n',
          'event: response.in_progress\ndata: {"type":"response.in_progress","response":{"id":"r1","status":"in_progress"}}\n\n',
          'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Deep answer"}\n\n',
          'event: response.completed\ndata: {"type":"response.completed","response":{"id":"r1","usage":{"input_tokens":10,"output_tokens":5}}}\n\n',
        ];
        const body = new ReadableStream<Uint8Array>({
          async start(ctrl) {
            for (const f of frames) {
              await new Promise((r) => setTimeout(r, 50));
              ctrl.enqueue(encoder.encode(f));
            }
            ctrl.close();
          },
        });
        return new Response(body, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      },
    });

    // Total pre-first-token time is ~200ms (> 140ms single window), kept alive by SSE frames (< 420ms hard cap).
    const res = await router.complete({ model: "g/queued", messages: [userMessage("think")] });
    expect(res.error).toBeUndefined();
    expect(res.text).toBe("Deep answer");
  });
});
