import { describe, expect, it } from "vitest";
import {
  AccountPool,
  CLIENT_CLOCK_SLEEP_TOOL_DEF,
  CLIENT_CLOCK_SLEEP_TOOL_NAME,
  classifyResponsesPersistentReject,
  collectStreamResponse,
  hasClientClockTool,
  openaiResponsesTranslator,
  parsePersistentDeadlineMs,
  pollBackgroundResponse,
  SmartRouter,
  userMessage,
  type GenerationRequest,
  type RouteTelemetryRecord,
  type StreamEvent,
} from "../src/index.js";

function makeResponsesSse(text: string, responseId = "resp_ok"): Response {
  const sseBody =
    `event: response.created\n` +
    `data: ${JSON.stringify({
      type: "response.created",
      response: { id: responseId, status: "in_progress", model: "gpt-5" },
    })}\n\n` +
    `event: response.output_text.delta\n` +
    `data: ${JSON.stringify({
      type: "response.output_text.delta",
      delta: text,
    })}\n\n` +
    `event: response.completed\n` +
    `data: ${JSON.stringify({
      type: "response.completed",
      response: {
        id: responseId,
        status: "completed",
        model: "gpt-5",
        usage: { input_tokens: 100, output_tokens: 12 },
      },
    })}\n\n`;

  return new Response(sseBody, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function makeRouter(fetchImpl: typeof globalThis.fetch) {
  const hops: RouteTelemetryRecord[] = [];
  const pool = new AccountPool({
    endpoints: [
      {
        id: "resp-ep",
        dialect: "openai-responses",
        baseUrl: "https://mock.local/v1",
        apiKey: "test-key",
        model: "gpt-5",
      },
    ],
    groups: [
      {
        id: "group/test",
        strategy: "sequential",
        endpointIds: ["resp-ep"],
      },
    ],
  });
  const router = new SmartRouter({
    pool,
    fetch: fetchImpl,
  });
  router.telemetry.onAny((rec) => {
    hops.push(rec);
  });
  return { router, hops };
}

describe("Issue #96 — OpenAI Responses persistent reasoning modes", () => {
  it("classifies persistent reasoning rejection messages accurately", () => {
    expect(
      classifyResponsesPersistentReject({
        statusCode: 400,
        message: "Unsupported parameter: 'background' is not supported with this model.",
      }),
    ).toBe("background");
    expect(
      classifyResponsesPersistentReject({
        statusCode: 400,
        message: "Unknown parameter: 'background'",
      }),
    ).toBe("background");
    expect(
      classifyResponsesPersistentReject({
        statusCode: 400,
        message: "Unsupported tool type: clock",
      }),
    ).toBe("hosted_clock");
    expect(
      classifyResponsesPersistentReject({
        statusCode: 400,
        message: "reasoning.experimental.persistent requires hosted clock tool",
      }),
    ).toBe("hosted_clock");
    expect(
      classifyResponsesPersistentReject({
        statusCode: 400,
        message: "Unknown parameter: 'reasoning.experimental.persistent'",
      }),
    ).toBe("persistent_param");
    expect(
      classifyResponsesPersistentReject({
        statusCode: 400,
        message: "Unsupported value: detailed for summary",
      }),
    ).toBeNull();
    expect(
      classifyResponsesPersistentReject({
        statusCode: 401,
        message: "Invalid API key mentioning background",
      }),
    ).toBeNull();
  });

  it("parses relative and ISO deadlines cleanly", () => {
    const base = Date.UTC(2027, 0, 1, 0, 0, 0);
    expect(parsePersistentDeadlineMs("24h", base)).toBe(base + 24 * 3_600_000);
    expect(parsePersistentDeadlineMs("30m", base)).toBe(base + 30 * 60_000);
    expect(parsePersistentDeadlineMs("90s", base)).toBe(base + 90_000);
    expect(parsePersistentDeadlineMs("2d", base)).toBe(base + 2 * 86_400_000);
    expect(parsePersistentDeadlineMs("2027-01-03T12:00:00.000Z", base)).toBe(
      Date.parse("2027-01-03T12:00:00.000Z"),
    );
    expect(parsePersistentDeadlineMs(undefined, base)).toBe(base + 24 * 3_600_000);
  });

  it("1. native endpoint accepting hosted mode sends 1 unchanged request", async () => {
    const bodies: Record<string, unknown>[] = [];
    const { router } = makeRouter(async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return makeResponsesSse("native ok");
    });

    const req: GenerationRequest = {
      model: "group/test",
      messages: [userMessage("Solve carefully")],
      persistentReasoning: true,
      persistentReasoningDeadline: "12h",
    };

    const res = await collectStreamResponse(router.stream(req));
    expect(res.text).toBe("native ok");
    expect(res.stopReason).toBe("end_turn");
    expect(bodies).toHaveLength(1);
    const body = bodies[0]!;
    expect(body.background).toBe(true);
    expect(body.reasoning).toEqual({
      experimental: { persistent: { deadline: "12h" } },
      summary: "detailed",
    });
    expect(Array.isArray(body.tools)).toBe(true);
    expect((body.tools as Record<string, unknown>[]).some((t) => t.type === "clock")).toBe(true);
  });

  it("2. endpoint rejecting background retries once WITHOUT background and succeeds", async () => {
    const bodies: Record<string, unknown>[] = [];
    const headersSeen: Record<string, string>[] = [];
    const { router, hops } = makeRouter(async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      headersSeen.push((init?.headers ?? {}) as Record<string, string>);
      if (bodies.length === 1) {
        return new Response(
          JSON.stringify({
            error: { message: "Unsupported parameter: background" },
          }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      }
      return makeResponsesSse("foreground persistent ok");
    });

    const req: GenerationRequest = {
      model: "group/test",
      messages: [userMessage("Continue")],
      persistentReasoning: true,
    };

    const res = await collectStreamResponse(router.stream(req));
    expect(res.text).toBe("foreground persistent ok");
    expect(res.stopReason).toBe("end_turn");
    expect(bodies).toHaveLength(2);
    expect(bodies[0]!.background).toBe(true);
    expect("background" in bodies[1]!).toBe(false);
    // Retains hosted clock + experimental.persistent + detailed summary.
    expect(bodies[1]!.reasoning).toEqual({
      experimental: { persistent: { deadline: "24h" } },
      summary: "detailed",
    });
    expect((bodies[1]!.tools as Record<string, unknown>[]).some((t) => t.type === "clock")).toBe(
      true,
    );
    // Internal control header must never leak upstream.
    expect(headersSeen[1]!["x-zenshi-compat-omit-background"]).toBeUndefined();
    expect(
      hops.some(
        (rec) => rec.type === "route:hop" && rec.payload.reason === "compat_retry:omit_background",
      ),
    ).toBe(true);
  });

  it("3a. auto mode without a registered client clock continues with the configured ordinary effort", async () => {
    const bodies: Record<string, unknown>[] = [];
    const { router, hops } = makeRouter(async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (bodies.length > 1) return makeResponsesSse("ordinary ok");
      return new Response(
        JSON.stringify({
          error: { message: "Unsupported tool type: clock" },
        }),
        { status: 400, headers: { "content-type": "application/json" } },
      );
    });

    const req: GenerationRequest = {
      model: "group/test",
      messages: [userMessage("Check status")],
      persistentReasoning: true,
      reasoningEffort: "medium",
    };

    expect(hasClientClockTool(req.tools)).toBe(false);
    const res = await collectStreamResponse(router.stream(req));
    expect(bodies).toHaveLength(2);
    expect(res.text).toBe("ordinary ok");
    expect(bodies[1]!.reasoning).toEqual({ effort: "medium", summary: "detailed" });
    expect(bodies[1]!.background).toBeUndefined();
    expect(bodies[1]!.tools).toBeUndefined();
    expect(hops.filter((rec) => rec.type === "route:hop" &&
      rec.payload.reason === "compat_retry:ordinary_reasoning")).toHaveLength(1);
  });

  it("3b. explicit persistentReasoningMode='hosted' fails loudly with UNSUPPORTED_PERSISTENT_MODE even when client clock tool exists", async () => {
    const bodies: Record<string, unknown>[] = [];
    const { router } = makeRouter(async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(
        JSON.stringify({
          error: { message: "Unsupported tool type: clock" },
        }),
        { status: 400, headers: { "content-type": "application/json" } },
      );
    });

    const req: GenerationRequest = {
      model: "group/test",
      messages: [userMessage("Check status")],
      tools: [CLIENT_CLOCK_SLEEP_TOOL_DEF],
      persistentReasoning: true,
      persistentReasoningMode: "hosted",
    };

    const res = await collectStreamResponse(router.stream(req));
    expect(bodies).toHaveLength(1);
    expect(res.stopReason).toBe("error");
    expect(res.error?.code).toBe("UNSUPPORTED_PERSISTENT_MODE");
    expect(res.error?.retryable).toBe(false);
  });

  it("4. auto mode with client clock tool transitions background reject -> omit background -> hosted clock reject -> client-clock persistent mode", async () => {
    const bodies: Record<string, unknown>[] = [];
    const headersSeen: Record<string, string>[] = [];
    const { router, hops } = makeRouter(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push(body);
      headersSeen.push((init?.headers ?? {}) as Record<string, string>);
      if (bodies.length === 1) {
        return new Response(
          JSON.stringify({ error: { message: "Unsupported parameter: background" } }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      }
      if (bodies.length === 2) {
        return new Response(
          JSON.stringify({ error: { message: "Unsupported tool type: clock" } }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      }
      return makeResponsesSse("client-clock fallback ok");
    });

    const req: GenerationRequest = {
      model: "group/test",
      messages: [userMessage("Watch build until complete")],
      tools: [CLIENT_CLOCK_SLEEP_TOOL_DEF],
      persistentReasoning: true,
      persistentReasoningMode: "auto",
      persistentReasoningDeadline: "6h",
    };

    const res = await collectStreamResponse(router.stream(req));
    expect(res.text).toBe("client-clock fallback ok");
    expect(res.stopReason).toBe("end_turn");
    expect(bodies).toHaveLength(3);

    // Attempt 1: hosted
    expect(bodies[0]!.background).toBe(true);
    // Attempt 2: omit background, still hosted clock
    expect("background" in bodies[1]!).toBe(false);
    expect((bodies[1]!.tools as Record<string, unknown>[]).some((t) => t.type === "clock")).toBe(
      true,
    );
    // Attempt 3: client-clock mode
    const b3 = bodies[2]!;
    expect("background" in b3).toBe(false);
    const r3 = b3.reasoning as Record<string, unknown>;
    expect("experimental" in r3).toBe(false);
    expect(typeof r3.effort).toBe("string");
    const tools3 = b3.tools as Record<string, unknown>[];
    expect(tools3.some((t) => t.type === "clock")).toBe(false);
    const sleepTools = tools3.filter(
      (t) => t.type === "function" && t.name === CLIENT_CLOCK_SLEEP_TOOL_NAME,
    );
    expect(sleepTools).toHaveLength(1);
    const input3 = b3.input as Record<string, unknown>[];
    expect(input3[0]!.role).toBe("developer");
    expect(JSON.stringify(input3[0])).toContain("Persistent reasoning deadline:");
    // Internal header never leaks upstream.
    expect(headersSeen[2]!["x-zenshi-compat-client-clock"]).toBeUndefined();
    expect(
      hops.some(
        (rec) =>
          rec.type === "route:hop" &&
          rec.payload.reason === "compat_retry:client_clock_persistent",
      ),
    ).toBe(true);
  });

  it("5. explicit persistentReasoningMode='client-clock' uses client-clock payload on the very first request", () => {
    const out = openaiResponsesTranslator.encodeRequest(
      {
        model: "gpt-5",
        messages: [userMessage("Monitor deploy")],
        persistentReasoning: true,
        persistentReasoningMode: "client-clock",
        persistentReasoningDeadline: "2h",
      },
      {
        baseUrl: "https://mock.local/v1",
        apiKey: "test-key",
        model: "gpt-5",
      },
    );

    expect("background" in out.body).toBe(false);
    const reasoning = out.body.reasoning as Record<string, unknown>;
    expect("experimental" in reasoning).toBe(false);
    expect(reasoning.effort).toBe("high");
    expect(reasoning.summary).toBe("detailed");
    const tools = out.body.tools as Record<string, unknown>[];
    expect(tools.some((t) => t.type === "clock")).toBe(false);
    expect(
      tools.some((t) => t.type === "function" && t.name === CLIENT_CLOCK_SLEEP_TOOL_NAME),
    ).toBe(true);
    const input = out.body.input as Record<string, unknown>[];
    expect(input[0]!.role).toBe("developer");
    expect(JSON.stringify(input[0])).toContain("Persistent reasoning deadline:");
  });

  it("6. pollBackgroundResponse polls in_progress -> completed and respects AbortSignal", async () => {
    let calls = 0;
    const statuses: string[] = [];
    const urls: string[] = [];
    const events: StreamEvent[] = [];

    for await (const ev of pollBackgroundResponse({
      baseUrl: "https://mock.local/v1",
      responseId: "resp_bg_1",
      apiKey: "test-key",
      pollIntervalMs: 5,
      maxPollMs: 500,
      onStatus: (s) => statuses.push(s),
      fetchImpl: async (url) => {
        calls += 1;
        urls.push(String(url));
        if (calls < 3) {
          return new Response(
            JSON.stringify({ id: "resp_bg_1", status: "in_progress", model: "gpt-5" }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            id: "resp_bg_1",
            status: "completed",
            model: "gpt-5",
            output: [
              {
                type: "message",
                role: "assistant",
                content: [{ type: "output_text", text: "background finished" }],
              },
            ],
            usage: { input_tokens: 50, output_tokens: 10 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    })) {
      events.push(ev);
    }

    expect(calls).toBe(3);
    expect(statuses).toEqual(["in_progress", "in_progress", "completed"]);
    expect(urls[0]).toBe("https://mock.local/v1/responses/resp_bg_1");
    expect(events.some((e) => e.type === "text_delta" && e.text === "background finished")).toBe(
      true,
    );
    expect(events.some((e) => e.type === "done" && e.stopReason === "end_turn")).toBe(true);

    // AbortSignal cancels polling immediately.
    const ac = new AbortController();
    const abortedEvents: StreamEvent[] = [];
    const pollPromise = (async () => {
      for await (const ev of pollBackgroundResponse({
        baseUrl: "https://mock.local/v1",
        responseId: "resp_bg_abort",
        pollIntervalMs: 10_000,
        maxPollMs: 30_000,
        signal: ac.signal,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({ id: "resp_bg_abort", status: "in_progress", model: "gpt-5" }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      })) {
        abortedEvents.push(ev);
      }
    })();

    setTimeout(() => ac.abort(), 15);
    const start = Date.now();
    await pollPromise;
    expect(Date.now() - start).toBeLessThan(1_000);
    expect(abortedEvents.some((e) => e.type === "error" && e.error.code === "ABORTED")).toBe(true);
  });

  it("7. decodeStream automatically polls when hosted persistent SSE closes early in in_progress status", async () => {
    let pollCalls = 0;
    const { router } = makeRouter(async (url, init) => {
      if (init?.method === "GET") {
        pollCalls += 1;
        expect(String(url)).toBe("https://mock.local/v1/responses/resp_early_close");
        return new Response(
          JSON.stringify({
            id: "resp_early_close",
            status: "completed",
            model: "gpt-5",
            output: [
              {
                type: "message",
                role: "assistant",
                content: [{ type: "output_text", text: "polled result" }],
              },
            ],
            usage: { input_tokens: 20, output_tokens: 8 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      const sseBody =
        `event: response.created\n` +
        `data: ${JSON.stringify({
          type: "response.created",
          response: { id: "resp_early_close", status: "in_progress", model: "gpt-5" },
        })}\n\n` +
        `event: response.in_progress\n` +
        `data: ${JSON.stringify({
          type: "response.in_progress",
          response: { id: "resp_early_close", status: "in_progress", model: "gpt-5" },
        })}\n\n`;
      return new Response(sseBody, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    });

    const res = await collectStreamResponse(
      router.stream({
        model: "group/test",
        messages: [userMessage("Run long task")],
        persistentReasoning: true,
      }),
    );

    expect(pollCalls).toBe(1);
    expect(res.text).toBe("polled result");
    expect(res.stopReason).toBe("end_turn");
  });

  it("8. Issue #115 — HTTP 200 SSE response.failed clock rejection triggers client-clock fallback", async () => {
    const bodies: Record<string, unknown>[] = [];
    const { router, hops } = makeRouter(async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (bodies.length === 1) {
        const sseBody =
          `event: response.created\n` +
          `data: ${JSON.stringify({
            type: "response.created",
            response: { id: "resp_sse_fail_1", status: "in_progress", model: "gpt-5" },
          })}\n\n` +
          `event: response.failed\n` +
          `data: ${JSON.stringify({
            type: "response.failed",
            response: {
              id: "resp_sse_fail_1",
              status: "failed",
              error: {
                code: "invalid_request_error",
                message: "Unsupported tool type: clock",
              },
            },
          })}\n\n`;
        return new Response(sseBody, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      return makeResponsesSse("client-clock sse recovery ok", "resp_sse_ok_2");
    });

    const req: GenerationRequest = {
      model: "group/test",
      messages: [userMessage("Monitor deploy")],
      tools: [CLIENT_CLOCK_SLEEP_TOOL_DEF],
      persistentReasoning: true,
      persistentReasoningMode: "auto",
      persistentReasoningDeadline: "4h",
    };

    const res = await collectStreamResponse(router.stream(req));
    expect(res.text).toBe("client-clock sse recovery ok");
    expect(res.stopReason).toBe("end_turn");
    expect(bodies).toHaveLength(2);
    expect((bodies[0]!.tools as Record<string, unknown>[]).some((t) => t.type === "clock")).toBe(
      true,
    );
    expect("background" in bodies[1]!).toBe(false);
    expect((bodies[1]!.tools as Record<string, unknown>[]).some((t) => t.type === "clock")).toBe(
      false,
    );
    expect(
      (bodies[1]!.tools as Record<string, unknown>[]).some(
        (t) => t.type === "function" && t.name === CLIENT_CLOCK_SLEEP_TOOL_NAME,
      ),
    ).toBe(true);
    expect(
      hops.some(
        (rec) =>
          rec.type === "route:hop" &&
          rec.payload.reason === "compat_retry:client_clock_persistent",
      ),
    ).toBe(true);
  });

  it("9. Issue #115 — explicit statusCode=200 SSE error also triggers client-clock fallback", async () => {
    let calls = 0;
    const { router, hops } = makeRouter(async () => {
      calls += 1;
      if (calls === 1) {
        const sseBody =
          `event: error\n` +
          `data: ${JSON.stringify({
            type: "error",
            error: {
              code: "RESPONSES_ERROR",
              message: "Unsupported tool type: clock",
            },
          })}\n\n`;
        return new Response(sseBody, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      return makeResponsesSse("recovered");
    });

    const res = await collectStreamResponse(
      router.stream({
        model: "group/test",
        messages: [userMessage("Check")],
        tools: [CLIENT_CLOCK_SLEEP_TOOL_DEF],
        persistentReasoning: true,
        persistentReasoningMode: "auto",
      }),
    );

    expect(calls).toBe(2);
    expect(res.text).toBe("recovered");
    expect(res.stopReason).toBe("end_turn");
    expect(
      hops.some(
        (rec) =>
          rec.type === "route:hop" &&
          rec.payload.reason === "compat_retry:client_clock_persistent",
      ),
    ).toBe(true);
  });
});
