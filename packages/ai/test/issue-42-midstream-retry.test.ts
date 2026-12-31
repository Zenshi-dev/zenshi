import { describe, expect, it } from "vitest";
import { AccountPool, SmartRouter, type StreamEvent } from "../src/index.js";

function makeMidStreamFailResponsesSse(partialText: string, errMessage: string): Response {
  const payload = [
    `event: response.reasoning_summary_text.delta\ndata: ${JSON.stringify({ delta: "Initial thought..." })}\n\n`,
    `event: response.output_text.delta\ndata: ${JSON.stringify({ delta: partialText })}\n\n`,
    `event: error\ndata: ${JSON.stringify({ error: { code: "RESPONSES_ERROR", message: errMessage } })}\n\n`,
  ].join("");
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function makeCleanResponsesSse(finalText: string): Response {
  const payload = [
    `event: response.output_text.delta\ndata: ${JSON.stringify({ delta: finalText })}\n\n`,
    `event: response.completed\ndata: ${JSON.stringify({ response: { usage: { input_tokens: 12, output_tokens: 6 } } })}\n\n`,
  ].join("");
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

describe("Issue #42 mid-stream infinite retry & keyword rules", () => {
  it("discards partial mid-stream output and retries cleanly in infinite mode even when retryableCategories is populated", async () => {
    let attempts = 0;
    const pool = new AccountPool({
      endpoints: [
        {
          id: "ep-resp",
          label: "resp",
          dialect: "openai-responses",
          baseUrl: "https://api.example.test/v1",
          apiKey: "sk-test",
          model: "gpt-5.4",
        },
      ],
      groups: [{ id: "group/resp", strategy: "sequential", endpointIds: ["ep-resp"] }],
    });

    const router = new SmartRouter({
      pool,
      defaultGroupId: "group/resp",
      retryPolicy: {
        mode: "infinite",
        baseDelayMs: 5,
        maxDelayMs: 10,
        // Mirrors real desktop Settings payload where categories array is always present
        retryableCategories: ["rate-limit", "timeout"],
      },
      fetch: async () => {
        attempts += 1;
        if (attempts < 3) {
          return makeMidStreamFailResponsesSse(
            "Half-written broken prefix...",
            "Upstream responses stream failed",
          );
        }
        return makeCleanResponsesSse("Complete clean answer");
      },
    });

    const seenEvents: StreamEvent[] = [];
    for await (const ev of router.stream({
      model: "group/resp",
      messages: [{ role: "user", content: [{ type: "text", text: "go" }] }],
    })) {
      seenEvents.push(ev);
    }

    expect(attempts).toBe(3);
    expect(seenEvents.some((e) => e.type === "retry_reset")).toBe(true);

    // Also verify router.complete() returns ONLY the clean retried text without the failed partial prefix
    attempts = 0;
    const res = await router.complete({
      model: "group/resp",
      messages: [{ role: "user", content: [{ type: "text", text: "go" }] }],
    });
    expect(attempts).toBe(3);
    expect(res.text).toBe("Complete clean answer");
  });

  it("retries non-standard upstream errors in limited mode when matchKeywords matches", async () => {
    let attempts = 0;
    const pool = new AccountPool({
      endpoints: [
        {
          id: "ep-kw",
          label: "kw",
          dialect: "openai-responses",
          baseUrl: "https://api.example.test/v1",
          apiKey: "sk-test",
          model: "gpt-5.4",
        },
      ],
      groups: [{ id: "group/kw", strategy: "sequential", endpointIds: ["ep-kw"] }],
    });

    const router = new SmartRouter({
      pool,
      defaultGroupId: "group/kw",
      retryPolicy: {
        mode: "limited",
        maxRetries: 2,
        baseDelayMs: 5,
        maxDelayMs: 10,
        retryableCategories: ["rate-limit"],
        matchKeywords: ["host RPC capacity is exhausted"],
      },
      fetch: async () => {
        attempts += 1;
        if (attempts === 1) {
          return new Response(
            JSON.stringify({ error: { message: "host RPC capacity is exhausted" } }),
            { status: 400, headers: { "content-type": "application/json" } },
          );
        }
        return makeCleanResponsesSse("Recovered via keyword match");
      },
    });

    const res = await router.complete({
      model: "group/kw",
      messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
    });

    expect(attempts).toBe(2);
    expect(res.text).toBe("Recovered via keyword match");
  });

  it("retries via retry_reset when [RESPONSES_ERROR] Upstream responses stream failed fires AFTER tool_call_start/delta in infinite and limited modes", async () => {
    const makeMidToolFailResponsesSse = (): Response => {
      const payload = [
        `event: response.output_item.added\ndata: ${JSON.stringify({
          output_index: 0,
          item: { id: "fc_1", call_id: "call_1", type: "function_call", name: "read" },
        })}\n\n`,
        `event: response.function_call_arguments.delta\ndata: ${JSON.stringify({
          item_id: "fc_1",
          output_index: 0,
          delta: '{"path":"src/',
        })}\n\n`,
        `event: error\ndata: ${JSON.stringify({
          error: { code: "RESPONSES_ERROR", message: "Upstream responses stream failed" },
        })}\n\n`,
      ].join("");
      return new Response(payload, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    };

    for (const mode of ["infinite", "limited"] as const) {
      let attempts = 0;
      const afterErrorCalls: string[] = [];
      const pool = new AccountPool({
        endpoints: [
          {
            id: `ep-tool-${mode}`,
            label: `resp-${mode}`,
            dialect: "openai-responses",
            baseUrl: "https://api.example.test/v1",
            apiKey: "sk-test",
            model: "gpt-5.4",
          },
        ],
        groups: [{ id: `group/tool-${mode}`, strategy: "sequential", endpointIds: [`ep-tool-${mode}`] }],
      });

      const router = new SmartRouter({
        pool,
        defaultGroupId: `group/tool-${mode}`,
        retryPolicy:
          mode === "infinite"
            ? { mode: "infinite", baseDelayMs: 5, maxDelayMs: 10 }
            : { mode: "limited", maxRetries: 3, baseDelayMs: 5, maxDelayMs: 10 },
        onAfterRequestError: (ctx) => {
          afterErrorCalls.push(`${ctx.errorCode}:${ctx.attempt}`);
          return { action: "default" };
        },
        fetch: async () => {
          attempts += 1;
          if (attempts < 3) {
            return makeMidToolFailResponsesSse();
          }
          return makeCleanResponsesSse(`Recovered after tool_call_delta (${mode})`);
        },
      });

      const seenEvents: StreamEvent[] = [];
      for await (const ev of router.stream({
        model: `group/tool-${mode}`,
        messages: [{ role: "user", content: [{ type: "text", text: "inspect" }] }],
      })) {
        seenEvents.push(ev);
      }

      expect(attempts).toBe(3);
      expect(seenEvents.filter((e) => e.type === "retry_reset")).toHaveLength(2);
      expect(afterErrorCalls).toEqual(["RESPONSES_ERROR:1", "RESPONSES_ERROR:2"]);
      expect(seenEvents.some((e) => e.type === "done")).toBe(true);
      expect(seenEvents.some((e) => e.type === "error")).toBe(false);
    }
  });
});
