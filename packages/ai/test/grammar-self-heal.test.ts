import { describe, expect, it } from "vitest";
import {
  AccountPool,
  RouteTelemetryBus,
  collectStreamResponse,
  executeWithFailover,
  type GenerationRequest,
  type ModelEndpoint,
} from "../src/index.js";
import { sanitizeToolParameterSchema } from "../src/translators/types.js";

function makeSseResponse(chunks: readonly string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

describe("Issue #17: tool schema sanitizer & mid-stream vLLM grammar self-healing", () => {
  it("losslessly sanitizes tool JSON schemas in normal mode and strips grammar-hostile keywords in compat mode", () => {
    const raw = {
      $schema: "http://json-schema.org/draft-07/schema#",
      $id: "https://example.com/tool.json",
      type: "object",
      properties: {
        query: {
          anyOf: [{ type: "string" }, { type: "null" }],
          description: "Search term",
          format: "uri",
          examples: ["https://example.com"],
        },
        limit: {
          type: "integer",
          minimum: Number.MIN_SAFE_INTEGER,
          maximum: Number.MAX_SAFE_INTEGER,
        },
        meta: {
          type: "object",
          patternProperties: { "^x-": { type: "string" } },
          additionalProperties: { type: "string" },
        },
      },
      required: ["query"],
    };

    const normal = sanitizeToolParameterSchema(raw);
    expect(normal["$schema"]).toBeUndefined();
    expect(normal["$id"]).toBeUndefined();
    expect(normal.required).toEqual(["query"]);
    const normalProps = normal.properties as Record<string, Record<string, unknown>>;
    expect(normalProps.query?.type).toBe("string");
    expect(normalProps.query?.anyOf).toBeUndefined();
    expect(normalProps.query?.format).toBe("uri");
    expect(normalProps.query?.examples).toBeUndefined();
    expect(normalProps.limit?.maximum).toBeUndefined();
    expect(normalProps.limit?.minimum).toBeUndefined();
    expect(normalProps.meta?.patternProperties).toBeDefined();

    const compat = sanitizeToolParameterSchema(raw, { compatMode: true });
    const compatProps = compat.properties as Record<string, Record<string, unknown>>;
    expect(compatProps.query?.format).toBeUndefined();
    expect(compatProps.meta?.patternProperties).toBeUndefined();
    expect(compatProps.meta?.additionalProperties).toBeUndefined();
  });

  it("retries in compat mode (stripping strict + advanced schema keywords) on HTTP 200 SSE Invalid grammar specification", async () => {
    const endpoint: ModelEndpoint = {
      id: "ep-vllm-1",
      label: "vLLM Node",
      dialect: "openai-responses",
      baseUrl: "https://relay.example.com/v1",
      model: "deepseek-v3",
      apiKey: "sk-test",
      tier: "flagship",
      billing: "payg",
      priority: 1,
      weight: 100,
      enabled: true,
    };

    const capturedBodies: Record<string, unknown>[] = [];
    const fetchMock: typeof globalThis.fetch = async (_input, init) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      capturedBodies.push(parsed);
      if (capturedBodies.length === 1) {
        return makeSseResponse([
          `event: response.failed\ndata: ${JSON.stringify({
            type: "response.failed",
            response: {
              error: {
                code: "invalid_prompt",
                message: "Invalid grammar specification: 'triggers'",
              },
            },
          })}\n\n`,
        ]);
      }
      return makeSseResponse([
        `event: response.output_text.delta\ndata: ${JSON.stringify({
          type: "response.output_text.delta",
          delta: "Recovered cleanly",
        })}\n\n`,
        `event: response.completed\ndata: ${JSON.stringify({
          type: "response.completed",
          response: {
            id: "resp_ok",
            model: "deepseek-v3",
            usage: { input_tokens: 10, output_tokens: 5 },
          },
        })}\n\n`,
      ]);
    };

    const req: GenerationRequest = {
      model: "deepseek-v3",
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      tools: [
        {
          name: "lookup",
          description: "Look up item",
          strict: true,
          parameters: {
            type: "object",
            properties: {
              url: { type: "string", format: "uri" },
            },
            required: ["url"],
          },
        },
      ],
    };

    const pool = new AccountPool([endpoint]);
    const telemetry = new RouteTelemetryBus();
    const collected = await collectStreamResponse(
      executeWithFailover({
        reqId: "req-grammar-1",
        groupId: "default",
        strategy: "priority",
        selectionReason: "test",
        candidates: [endpoint],
        request: req,
        pool,
        telemetry,
        fetchImpl: fetchMock,
        hasCustomFetch: true,
        defaultTtftTimeoutMs: 5000,
      }),
    );

    expect(collected.error).toBeUndefined();
    expect(collected.text).toBe("Recovered cleanly");
    expect(capturedBodies).toHaveLength(2);
    const firstTool = (capturedBodies[0]!.tools as Record<string, unknown>[])[0]!;
    const secondTool = (capturedBodies[1]!.tools as Record<string, unknown>[])[0]!;
    expect(firstTool.strict).toBe(true);
    expect(secondTool.strict).toBeUndefined();
    expect(
      ((secondTool.parameters as Record<string, unknown>).properties as Record<string, Record<string, unknown>>)
        .url?.format,
    ).toBeUndefined();
  });

  it("fails over to next healthy endpoint if compat retry still hits Invalid grammar specification", async () => {
    const ep1: ModelEndpoint = {
      id: "ep-bad-guidance",
      label: "Bad Guidance vLLM",
      dialect: "openai-chat",
      baseUrl: "https://bad.example.com/v1",
      model: "qwen-coder",
      apiKey: "sk-1",
      tier: "flagship",
      billing: "payg",
      priority: 1,
      weight: 50,
      enabled: true,
    };
    const ep2: ModelEndpoint = {
      id: "ep-good-xgrammar",
      label: "Healthy Node",
      dialect: "openai-chat",
      baseUrl: "https://good.example.com/v1",
      model: "qwen-coder",
      apiKey: "sk-2",
      tier: "flagship",
      billing: "payg",
      priority: 2,
      weight: 50,
      enabled: true,
    };

    const calledUrls: string[] = [];
    const fetchMock: typeof globalThis.fetch = async (input) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.startsWith("https://bad.example.com")) {
        return makeSseResponse([
          `data: ${JSON.stringify({
            error: {
              code: "invalid_prompt",
              message: "Invalid grammar specification: 'triggers'",
            },
          })}\n\n`,
        ]);
      }
      return makeSseResponse([
        `data: ${JSON.stringify({
          id: "chatcmpl-ok",
          model: "qwen-coder",
          choices: [{ index: 0, delta: { content: "Failover succeeded" }, finish_reason: null }],
        })}\n\n`,
        `data: ${JSON.stringify({
          id: "chatcmpl-ok",
          model: "qwen-coder",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        })}\n\n`,
        `data: [DONE]\n\n`,
      ]);
    };

    const pool = new AccountPool([ep1, ep2]);
    const telemetry = new RouteTelemetryBus();
    const collected = await collectStreamResponse(
      executeWithFailover({
        reqId: "req-grammar-2",
        groupId: "default",
        strategy: "priority",
        selectionReason: "test",
        candidates: [ep1, ep2],
        request: {
          model: "qwen-coder",
          messages: [{ role: "user", content: [{ type: "text", text: "test" }] }],
        },
        pool,
        telemetry,
        fetchImpl: fetchMock,
        hasCustomFetch: true,
        defaultTtftTimeoutMs: 5000,
      }),
    );

    expect(collected.error).toBeUndefined();
    expect(collected.text).toBe("Failover succeeded");
    // 2 attempts on bad node (initial + compat retry) + 1 attempt on healthy failover node
    expect(calledUrls).toHaveLength(3);
    expect(calledUrls[2]).toContain("good.example.com");
  });
});
