import { describe, expect, it } from "vitest";
import {
  collectStreamResponse,
  safeParseToolArguments,
  textPart,
  toolResultMessage,
  userMessage,
  type GenerationRequest,
  type ModelPricing,
  type StreamEvent,
} from "../src/ir.js";
import {
  clampMaxTokensToContextWindow,
  inferModelCapabilities,
  isProviderContextOverflowError,
} from "../src/model-capabilities.js";
import { formatSseEvent, parseSseStream, type SseEvent } from "../src/sse.js";
import {
  anthropicMessagesTranslator,
  geminiTranslator,
  getTranslator,
  openaiChatTranslator,
  openaiResponsesTranslator,
  SUPPORTED_DIALECTS,
} from "../src/translators/index.js";

const SAMPLE_PRICING: ModelPricing = {
  inputPerMillionUsd: 3,
  outputPerMillionUsd: 15,
  cacheReadPerMillionUsd: 0.3,
  cacheWritePerMillionUsd: 3.75,
};

async function* asAsyncIterable<T>(items: readonly T[]): AsyncIterable<T> {
  for (const item of items) {
    yield item;
  }
}

async function collectArray<T>(iter: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of iter) {
    out.push(item);
  }
  return out;
}

const SAMPLE_TOOL_REQUEST: GenerationRequest = {
  model: "coding-model",
  system: [textPart("You are a disciplined coding assistant.", { type: "ephemeral" })],
  messages: [
    userMessage("Inspect src/app.ts and run tests."),
    {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "Need to inspect the file first.", signature: "sig_abc123" },
        { type: "text", text: "Reading src/app.ts." },
        {
          type: "tool_call",
          id: "call_read_1",
          name: "read",
          argumentsJson: '{"path":"src/app.ts"}',
          arguments: { path: "src/app.ts" },
        },
      ],
    },
    toolResultMessage("call_read_1", "export const x = 1;", { name: "read" }),
    userMessage("Great, now edit it."),
  ],
  tools: [
    {
      name: "read",
      description: "Read a file",
      parameters: {
        type: "object",
        properties: { path: { type: "string" } },
        required: ["path"],
      },
    },
    {
      name: "edit",
      description: "Edit a file",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          oldText: { type: "string" },
          newText: { type: "string" },
        },
        required: ["path", "oldText", "newText"],
      },
    },
  ],
  toolChoice: "auto",
  maxOutputTokens: 2048,
  reasoningEffort: "medium",
};

describe("safeParseToolArguments recovery", () => {
  it("recovers empty, fenced, trailing-comma, truncated, and double-encoded JSON", () => {
    expect(safeParseToolArguments("")).toEqual({ parsed: {}, repairedJson: "{}" });

    const fenced = safeParseToolArguments('```json\n{"path":"src/a.ts"}\n```');
    expect(fenced.parsed).toEqual({ path: "src/a.ts" });

    const trailingComma = safeParseToolArguments('{"path":"src/a.ts","lines":[1,2,],}');
    expect(trailingComma.parsed).toEqual({ path: "src/a.ts", lines: [1, 2] });
    expect(trailingComma.parseError).toBeDefined();

    const truncated = safeParseToolArguments('{"path":"src/a.ts","content":"hello');
    expect(truncated.parsed).toEqual({ path: "src/a.ts", content: "hello" });
    expect(truncated.parseError).toBeDefined();

    const doubleEncoded = safeParseToolArguments('"{\\"path\\":\\"src/a.ts\\"}"');
    expect(doubleEncoded.parsed).toEqual({ path: "src/a.ts" });

    const garbage = safeParseToolArguments("not-json-at-all");
    expect(garbage.parsed).toEqual({});
    expect(garbage.parseError).toContain("Failed to parse");
  });
});

describe("OpenAI Chat Completions translator", () => {
  it("encodes requests and round-trips streaming reasoning, text, split tool calls, and cache usage", async () => {
    const outbound = openaiChatTranslator.encodeRequest(SAMPLE_TOOL_REQUEST, {
      baseUrl: "http://127.0.0.1:9000",
      apiKey: "test-key",
      model: "gpt-test",
    });

    expect(outbound.url).toBe("http://127.0.0.1:9000/v1/chat/completions");
    expect(outbound.headers.authorization).toBe("Bearer test-key");
    expect(outbound.body.stream).toBe(true);
    expect(outbound.body.reasoning_effort).toBe("medium");

    const decodedReq = openaiChatTranslator.decodeRequest(outbound.body);
    expect(decodedReq.tools).toHaveLength(2);
    expect(decodedReq.messages.some((m) => m.role === "tool")).toBe(true);

    const sseFrames: SseEvent[] = [
      {
        data: JSON.stringify({
          id: "chatcmpl-1",
          model: "gpt-test",
          choices: [{ index: 0, delta: { role: "assistant", reasoning_content: "Thinking... " }, finish_reason: null }],
        }),
      },
      {
        data: JSON.stringify({
          id: "chatcmpl-1",
          model: "gpt-test",
          choices: [{ index: 0, delta: { content: "Updating file." }, finish_reason: null }],
        }),
      },
      {
        data: JSON.stringify({
          id: "chatcmpl-1",
          model: "gpt-test",
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_edit_1",
                    type: "function",
                    function: { name: "edit", arguments: '{"path":"src/' },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        }),
      },
      {
        data: JSON.stringify({
          id: "chatcmpl-1",
          model: "gpt-test",
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [{ index: 0, function: { arguments: 'app.ts","newText":"2"}' } }],
              },
              finish_reason: null,
            },
          ],
        }),
      },
      {
        data: JSON.stringify({
          id: "chatcmpl-1",
          model: "gpt-test",
          choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
        }),
      },
      {
        data: JSON.stringify({
          id: "chatcmpl-1",
          model: "gpt-test",
          choices: [],
          usage: {
            prompt_tokens: 1000,
            completion_tokens: 120,
            prompt_tokens_details: { cached_tokens: 800 },
            completion_tokens_details: { reasoning_tokens: 40 },
          },
        }),
      },
      { data: "[DONE]" },
    ];

    const collected = await collectStreamResponse(
      openaiChatTranslator.decodeStream(asAsyncIterable(sseFrames), {
        model: "gpt-test",
        pricing: SAMPLE_PRICING,
      }),
    );

    expect(collected.thinking).toBe("Thinking... ");
    expect(collected.text).toBe("Updating file.");
    expect(collected.toolCalls).toHaveLength(1);
    expect(collected.toolCalls[0]).toMatchObject({
      id: "call_edit_1",
      name: "edit",
      arguments: { path: "src/app.ts", newText: "2" },
    });
    expect(collected.stopReason).toBe("tool_use");
    expect(collected.usage.input).toBe(1000);
    expect(collected.usage.output).toBe(120);
    expect(collected.usage.cacheRead).toBe(800);
    expect(collected.usage.reasoningTokens).toBe(40);
    expect(collected.usage.estimatedCostUsd).toBeGreaterThan(0);
  });
});

describe("OpenAI Responses translator", () => {
  it("encodes flat tools/input and decodes output_text, reasoning_summary, function_call deltas, and usage", async () => {
    const outbound = openaiResponsesTranslator.encodeRequest(SAMPLE_TOOL_REQUEST, {
      baseUrl: "http://127.0.0.1:9000/v1",
      apiKey: "resp-key",
      model: "resp-model",
    });

    expect(outbound.url).toBe("http://127.0.0.1:9000/v1/responses");
    expect(outbound.body.instructions).toContain("disciplined coding assistant");
    const decodedReq = openaiResponsesTranslator.decodeRequest(outbound.body);
    expect(decodedReq.tools).toHaveLength(2);
    expect(decodedReq.reasoningEffort).toBe("medium");

    const sseFrames: SseEvent[] = [
      {
        event: "response.created",
        data: JSON.stringify({
          type: "response.created",
          response: { id: "resp_1", model: "resp-model", status: "in_progress" },
        }),
      },
      {
        event: "response.reasoning_summary_text.delta",
        data: JSON.stringify({
          type: "response.reasoning_summary_text.delta",
          delta: "Planning edit",
        }),
      },
      {
        event: "response.output_text.delta",
        data: JSON.stringify({
          type: "response.output_text.delta",
          delta: "Applying patch.",
        }),
      },
      {
        event: "response.output_item.added",
        data: JSON.stringify({
          type: "response.output_item.added",
          output_index: 1,
          item: { id: "fc_1", type: "function_call", call_id: "call_9", name: "edit" },
        }),
      },
      {
        event: "response.function_call_arguments.delta",
        data: JSON.stringify({
          type: "response.function_call_arguments.delta",
          item_id: "fc_1",
          output_index: 1,
          delta: '{"path":"a.ts"',
        }),
      },
      {
        event: "response.function_call_arguments.delta",
        data: JSON.stringify({
          type: "response.function_call_arguments.delta",
          item_id: "fc_1",
          output_index: 1,
          delta: ',"newText":"ok"}',
        }),
      },
      {
        event: "response.function_call_arguments.done",
        data: JSON.stringify({
          type: "response.function_call_arguments.done",
          item_id: "fc_1",
          output_index: 1,
          arguments: '{"path":"a.ts","newText":"ok"}',
        }),
      },
      {
        event: "response.output_item.done",
        data: JSON.stringify({
          type: "response.output_item.done",
          output_index: 1,
          item: {
            id: "fc_1",
            type: "function_call",
            call_id: "call_9",
            name: "edit",
            arguments: '{"path":"a.ts","newText":"ok"}',
          },
        }),
      },
      {
        event: "response.completed",
        data: JSON.stringify({
          type: "response.completed",
          response: {
            id: "resp_1",
            model: "resp-model",
            usage: {
              input_tokens: 600,
              output_tokens: 80,
              input_tokens_details: { cached_tokens: 450 },
              output_tokens_details: { reasoning_tokens: 25 },
            },
          },
        }),
      },
    ];

    const collected = await collectStreamResponse(
      openaiResponsesTranslator.decodeStream(asAsyncIterable(sseFrames)),
    );

    expect(collected.thinking).toBe("Planning edit");
    expect(collected.text).toBe("Applying patch.");
    expect(collected.toolCalls).toHaveLength(1); // Deduplicated across arguments.done & item.done!
    expect(collected.toolCalls[0]).toMatchObject({
      id: "call_9",
      name: "edit",
      arguments: { path: "a.ts", newText: "ok" },
    });
    expect(collected.stopReason).toBe("tool_use");
    expect(collected.usage).toMatchObject({
      input: 600,
      output: 80,
      cacheRead: 450,
      reasoningTokens: 25,
    });
  });

  it("extracts fallback text, reasoning summary, and tool calls from output_item.done / response.completed when deltas are omitted and marks overload errors retryable", async () => {
    const nonDeltaFrames: SseEvent[] = [
      {
        event: "response.queued",
        data: JSON.stringify({
          type: "response.queued",
          response: { id: "resp_q", model: "gpt-6.3-astra", status: "queued" },
        }),
      },
      {
        event: "response.output_item.done",
        data: JSON.stringify({
          type: "response.output_item.done",
          output_index: 0,
          item: {
            id: "rs_1",
            type: "reasoning",
            summary: [{ type: "summary_text", text: "Analyzed edge case." }],
          },
        }),
      },
      {
        event: "response.completed",
        data: JSON.stringify({
          type: "response.completed",
          response: {
            id: "resp_q",
            model: "gpt-6.3-astra",
            output: [
              {
                id: "msg_1",
                type: "message",
                role: "assistant",
                content: [{ type: "output_text", text: "Ready to execute." }],
              },
              {
                id: "fc_direct",
                type: "function_call",
                call_id: "call_direct_1",
                name: "read",
                arguments: '{"path":"index.ts"}',
              },
            ],
            usage: { input_tokens: 120, output_tokens: 30 },
          },
        }),
      },
    ];

    const collected = await collectStreamResponse(
      openaiResponsesTranslator.decodeStream(asAsyncIterable(nonDeltaFrames)),
    );
    expect(collected.thinking).toBe("Analyzed edge case.");
    expect(collected.text).toBe("Ready to execute.");
    expect(collected.toolCalls).toHaveLength(1);
    expect(collected.toolCalls[0]).toMatchObject({
      id: "call_direct_1",
      name: "read",
      arguments: { path: "index.ts" },
    });

    const errCollected = await collectStreamResponse(
      openaiResponsesTranslator.decodeStream(
        asAsyncIterable([
          {
            event: "error",
            data: JSON.stringify({
              type: "error",
              error: { code: "server_overloaded", message: "The server is overloaded" },
            }),
          },
        ]),
      ),
    );
    expect(errCollected.error?.retryable).toBe(true);
  });
});

describe("Anthropic Messages translator", () => {
  it("places explicit cache_control breakpoints on system prefix, tools, and conversation checkpoint", () => {
    const outbound = anthropicMessagesTranslator.encodeRequest(SAMPLE_TOOL_REQUEST, {
      baseUrl: "http://127.0.0.1:9000",
      apiKey: "ant-key",
      model: "messages-model",
    });

    expect(outbound.url).toBe("http://127.0.0.1:9000/v1/messages");
    expect(outbound.headers["x-api-key"]).toBe("ant-key");
    expect(outbound.headers["anthropic-version"]).toBe("2023-06-01");

    const system = outbound.body.system as Array<Record<string, unknown>>;
    expect(system[0]?.cache_control).toEqual({ type: "ephemeral" });

    const tools = outbound.body.tools as Array<Record<string, unknown>>;
    expect(tools[tools.length - 1]?.cache_control).toEqual({ type: "ephemeral" });

    const messages = outbound.body.messages as Array<{
      role: string;
      content: Array<Record<string, unknown>>;
    }>;
    const lastUser = messages[messages.length - 1]!;
    expect(lastUser.role).toBe("user");
    expect(lastUser.content[lastUser.content.length - 1]?.cache_control).toEqual({
      type: "ephemeral",
    });

    // Thinking budget adjusts max_tokens cleanly so max_tokens > budget_tokens.
    const thinking = outbound.body.thinking as { type: string; budget_tokens: number };
    expect(thinking.type).toBe("enabled");
    expect(outbound.body.max_tokens as number).toBeGreaterThan(thinking.budget_tokens);
    expect(outbound.body.temperature).toBeUndefined();

    // Disabling prompt cache suppresses all cache_control markers (e.g. one-off compaction calls).
    const noCache = anthropicMessagesTranslator.encodeRequest(
      { ...SAMPLE_TOOL_REQUEST, enablePromptCache: false },
      {
        baseUrl: "http://127.0.0.1:9000",
        apiKey: "ant-key",
        model: "messages-model",
      },
    );
    expect(JSON.stringify(noCache.body)).not.toContain("cache_control");
  });

  it("decodes thinking + signature_delta, input_json_delta, and prompt cache read/write tokens", async () => {
    const sseFrames: SseEvent[] = [
      {
        event: "message_start",
        data: JSON.stringify({
          type: "message_start",
          message: {
            id: "msg_1",
            model: "messages-model",
            usage: {
              input_tokens: 100,
              cache_read_input_tokens: 1500,
              cache_creation_input_tokens: 200,
              output_tokens: 1,
            },
          },
        }),
      },
      {
        event: "content_block_start",
        data: JSON.stringify({
          type: "content_block_start",
          index: 0,
          content_block: { type: "thinking", thinking: "" },
        }),
      },
      {
        event: "content_block_delta",
        data: JSON.stringify({
          type: "content_block_delta",
          index: 0,
          delta: { type: "thinking_delta", thinking: "Step 1. " },
        }),
      },
      {
        event: "content_block_delta",
        data: JSON.stringify({
          type: "content_block_delta",
          index: 0,
          delta: { type: "signature_delta", signature: "sig_part_1" },
        }),
      },
      {
        event: "content_block_stop",
        data: JSON.stringify({ type: "content_block_stop", index: 0 }),
      },
      {
        event: "content_block_start",
        data: JSON.stringify({
          type: "content_block_start",
          index: 1,
          content_block: { type: "text", text: "" },
        }),
      },
      {
        event: "content_block_delta",
        data: JSON.stringify({
          type: "content_block_delta",
          index: 1,
          delta: { type: "text_delta", text: "Done checking." },
        }),
      },
      {
        event: "content_block_stop",
        data: JSON.stringify({ type: "content_block_stop", index: 1 }),
      },
      {
        event: "content_block_start",
        data: JSON.stringify({
          type: "content_block_start",
          index: 2,
          content_block: { type: "tool_use", id: "toolu_1", name: "edit", input: {} },
        }),
      },
      {
        event: "content_block_delta",
        data: JSON.stringify({
          type: "content_block_delta",
          index: 2,
          delta: { type: "input_json_delta", partial_json: '{"path":"a.ts",' },
        }),
      },
      {
        event: "content_block_delta",
        data: JSON.stringify({
          type: "content_block_delta",
          index: 2,
          delta: { type: "input_json_delta", partial_json: '"newText":"b"}' },
        }),
      },
      {
        event: "content_block_stop",
        data: JSON.stringify({ type: "content_block_stop", index: 2 }),
      },
      {
        event: "message_delta",
        data: JSON.stringify({
          type: "message_delta",
          delta: { stop_reason: "tool_use" },
          usage: { output_tokens: 95 },
        }),
      },
      {
        event: "message_stop",
        data: JSON.stringify({ type: "message_stop" }),
      },
    ];

    const collected = await collectStreamResponse(
      anthropicMessagesTranslator.decodeStream(asAsyncIterable(sseFrames), {
        pricing: SAMPLE_PRICING,
      }),
    );

    expect(collected.thinking).toBe("Step 1. ");
    expect(collected.thinkingSignature).toBe("sig_part_1");
    expect(collected.text).toBe("Done checking.");
    expect(collected.toolCalls[0]).toMatchObject({
      id: "toolu_1",
      name: "edit",
      arguments: { path: "a.ts", newText: "b" },
    });
    expect(collected.stopReason).toBe("tool_use");
    // Total input = uncached (100) + cacheRead (1500) + cacheWrite (200) = 1800
    expect(collected.usage.input).toBe(1800);
    expect(collected.usage.cacheRead).toBe(1500);
    expect(collected.usage.cacheWrite).toBe(200);
    expect(collected.usage.output).toBe(95);
    expect(collected.usage.estimatedCostUsd).toBeGreaterThan(0);
  });
});

describe("Gemini translator", () => {
  it("encodes streamGenerateContent URL, thought parts, functionResponse, and decodes cachedContentTokenCount", async () => {
    const outbound = geminiTranslator.encodeRequest(SAMPLE_TOOL_REQUEST, {
      baseUrl: "http://127.0.0.1:9000",
      apiKey: "gem-key",
      model: "models/gemini-2.5-pro",
    });

    expect(outbound.url).toBe(
      "http://127.0.0.1:9000/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse",
    );
    expect(outbound.headers["x-goog-api-key"]).toBe("gem-key");

    const decodedReq = geminiTranslator.decodeRequest(outbound.body, { model: "gemini-2.5-pro" });
    expect(decodedReq.tools).toHaveLength(2);
    expect(decodedReq.system).toBeDefined();

    const sseFrames: SseEvent[] = [
      {
        data: JSON.stringify({
          responseId: "gem_resp_1",
          modelVersion: "gemini-2.5-pro",
          candidates: [
            {
              index: 0,
              content: {
                role: "model",
                parts: [{ text: "Inspecting graph", thought: true, thoughtSignature: "gsig_1" }],
              },
            },
          ],
        }),
      },
      {
        data: JSON.stringify({
          responseId: "gem_resp_1",
          modelVersion: "gemini-2.5-pro",
          candidates: [
            {
              index: 0,
              content: {
                role: "model",
                parts: [
                  { text: "Calling read tool." },
                  { functionCall: { id: "gcall_1", name: "read", args: { path: "README.md" } } },
                ],
              },
              finishReason: "STOP",
            },
          ],
          usageMetadata: {
            promptTokenCount: 900,
            candidatesTokenCount: 60,
            cachedContentTokenCount: 700,
            thoughtsTokenCount: 30,
          },
        }),
      },
    ];

    const collected = await collectStreamResponse(
      geminiTranslator.decodeStream(asAsyncIterable(sseFrames)),
    );

    expect(collected.thinking).toBe("Inspecting graph");
    expect(collected.thinkingSignature).toBe("gsig_1");
    expect(collected.text).toBe("Calling read tool.");
    expect(collected.toolCalls).toHaveLength(1);
    expect(collected.toolCalls[0]).toMatchObject({
      id: "gcall_1",
      name: "read",
      arguments: { path: "README.md" },
    });
    expect(collected.stopReason).toBe("tool_use");
    expect(collected.usage).toMatchObject({
      input: 900,
      output: 60,
      cacheRead: 700,
      reasoningTokens: 30,
    });
  });

  it("merges consecutive parallel tool results and user messages into a single Gemini user turn", () => {
    const parallelReq: GenerationRequest = {
      model: "gemini-2.5-pro",
      messages: [
        userMessage("Read both files."),
        {
          role: "assistant",
          content: [
            {
              type: "tool_call",
              id: "call_a",
              name: "read",
              argumentsJson: '{"path":"a.ts"}',
              arguments: { path: "a.ts" },
            },
            {
              type: "tool_call",
              id: "call_b",
              name: "read",
              argumentsJson: '{"path":"b.ts"}',
              arguments: { path: "b.ts" },
            },
          ],
        },
        toolResultMessage("call_a", "const a = 1;"),
        toolResultMessage("call_b", "const b = 2;"),
        userMessage("Now summarize both."),
      ],
    };

    const outbound = geminiTranslator.encodeRequest(parallelReq, {
      baseUrl: "http://127.0.0.1:9000",
      model: "gemini-2.5-pro",
    });

    const contents = outbound.body.contents as Array<{
      role: string;
      parts: Array<Record<string, unknown>>;
    }>;

    // Must alternate strictly: user -> model -> user (no consecutive same-role entries!).
    expect(contents.map((c) => c.role)).toEqual(["user", "model", "user"]);
    expect(contents[2]?.parts).toHaveLength(3);
    expect(contents[2]?.parts[0]).toMatchObject({
      functionResponse: { id: "call_a", name: "read", response: { result: "const a = 1;" } },
    });
    expect(contents[2]?.parts[1]).toMatchObject({
      functionResponse: { id: "call_b", name: "read", response: { result: "const b = 2;" } },
    });
    expect(contents[2]?.parts[2]).toEqual({ text: "Now summarize both." });

    const roundTripped = geminiTranslator.decodeRequest(outbound.body, { model: "gemini-2.5-pro" });
    const toolResults = roundTripped.messages
      .flatMap((m) => m.content)
      .filter((p) => p.type === "tool_result");
    expect(toolResults).toHaveLength(2);
  });
});

describe("Cross-dialect bidirectional SSE golden round-trip", () => {
  it("preserves thinking, text, tool calls, and usage across all 4 dialects", async () => {
    const canonicalEvents: StreamEvent[] = [
      { type: "thinking_delta", thinking: "Check syntax first." },
      { type: "text_delta", text: "Hello " },
      { type: "text_delta", text: "Zenshi!" },
      { type: "tool_call_start", id: "call_x1", name: "read", index: 0 },
      { type: "tool_call_delta", id: "call_x1", argumentsDelta: '{"path":', index: 0 },
      { type: "tool_call_delta", id: "call_x1", argumentsDelta: '"index.ts"}', index: 0 },
      {
        type: "tool_call_end",
        id: "call_x1",
        name: "read",
        argumentsJson: '{"path":"index.ts"}',
        arguments: { path: "index.ts" },
        index: 0,
      },
      {
        type: "usage",
        usage: {
          input: 500,
          output: 75,
          cacheRead: 300,
          cacheWrite: 0,
          reasoningTokens: 20,
          estimatedCostUsd: 0,
        },
      },
      { type: "done", stopReason: "tool_use" },
    ];

    for (const dialect of SUPPORTED_DIALECTS) {
      const translator = getTranslator(dialect);
      const sseFrames = await collectArray(
        translator.encodeStream(asAsyncIterable(canonicalEvents), {
          model: "test-model",
          responseId: "resp_roundtrip",
        }),
      );

      // Serialize to raw wire SSE bytes and parse back through `parseSseStream`.
      const wireBytes = new TextEncoder().encode(sseFrames.map(formatSseEvent).join(""));
      const parsedSse = parseSseStream(
        new ReadableStream<Uint8Array>({
          start(ctrl) {
            ctrl.enqueue(wireBytes);
            ctrl.close();
          },
        }),
      );

      const collected = await collectStreamResponse(
        translator.decodeStream(parsedSse, { model: "test-model" }),
      );

      expect(collected.thinking).toBe("Check syntax first.");
      expect(collected.text).toBe("Hello Zenshi!");
      expect(collected.toolCalls).toHaveLength(1);
      expect(collected.toolCalls[0]).toMatchObject({
        id: "call_x1",
        name: "read",
        arguments: { path: "index.ts" },
      });
      expect(collected.stopReason).toBe("tool_use");
      expect(collected.usage.input).toBe(500);
      expect(collected.usage.output).toBe(75);
      expect(collected.usage.cacheRead).toBe(300);
    }
  });

  it("preserves interleaved parallel tool calls without dropping deltas when encoding Anthropic SSE", async () => {
    const interleavedEvents: StreamEvent[] = [
      { type: "tool_call_start", id: "call_a", name: "read", index: 0 },
      { type: "tool_call_start", id: "call_b", name: "edit", index: 1 },
      { type: "tool_call_delta", id: "call_a", argumentsDelta: '{"path":"a', index: 0 },
      { type: "tool_call_delta", id: "call_b", argumentsDelta: '{"path":"b', index: 1 },
      { type: "tool_call_delta", id: "call_a", argumentsDelta: '.ts"}', index: 0 },
      { type: "tool_call_delta", id: "call_b", argumentsDelta: '.ts","newText":"ok"}', index: 1 },
      // Tool B finishes BEFORE Tool A — both must still round-trip cleanly.
      {
        type: "tool_call_end",
        id: "call_b",
        name: "edit",
        argumentsJson: '{"path":"b.ts","newText":"ok"}',
        arguments: { path: "b.ts", newText: "ok" },
        index: 1,
      },
      {
        type: "tool_call_end",
        id: "call_a",
        name: "read",
        argumentsJson: '{"path":"a.ts"}',
        arguments: { path: "a.ts" },
        index: 0,
      },
      { type: "done", stopReason: "tool_use" },
    ];

    const sseFrames = await collectArray(
      anthropicMessagesTranslator.encodeStream(asAsyncIterable(interleavedEvents), {
        model: "messages-model",
        responseId: "resp_parallel",
      }),
    );

    const decoded = await collectStreamResponse(
      anthropicMessagesTranslator.decodeStream(asAsyncIterable(sseFrames)),
    );

    expect(decoded.stopReason).toBe("tool_use");
    expect(decoded.toolCalls).toHaveLength(2);
    expect(decoded.toolCalls[0]).toMatchObject({
      id: "call_a",
      name: "read",
      arguments: { path: "a.ts" },
    });
    expect(decoded.toolCalls[1]).toMatchObject({
      id: "call_b",
      name: "edit",
      arguments: { path: "b.ts", newText: "ok" },
    });
  });

  it("auto-adapts wire parameters, context windows, thinking formats, and overflow rules across real providers", () => {
    // 1. Non-reasoning OpenAI/DeepSeek/Moonshot models suppress reasoning_effort and use max_tokens
    const dsChat = openaiChatTranslator.encodeRequest(SAMPLE_TOOL_REQUEST, {
      baseUrl: "https://api.deepseek.com",
      apiKey: "ds-key",
      model: "deepseek-chat",
    });
    expect(dsChat.body.reasoning_effort).toBeUndefined();
    expect(dsChat.body.max_tokens).toBe(2048);
    expect(dsChat.body.max_completion_tokens).toBeUndefined();

    // 2. DeepSeek Reasoner replays reasoning_content even when empty on assistant tool-call turns
    const reqNoThought: GenerationRequest = {
      ...SAMPLE_TOOL_REQUEST,
      messages: [
        userMessage("Check file"),
        {
          role: "assistant",
          content: [
            {
              type: "tool_call",
              id: "call_1",
              name: "read",
              argumentsJson: '{"path":"a.ts"}',
            },
          ],
        },
        toolResultMessage("call_1", "ok", { name: "read" }),
      ],
    };
    const dsR1 = openaiChatTranslator.encodeRequest(reqNoThought, {
      baseUrl: "https://api.deepseek.com",
      apiKey: "ds-key",
      model: "deepseek-reasoner",
    });
    const r1Msgs = dsR1.body.messages as Array<Record<string, unknown>>;
    expect(r1Msgs[2]?.reasoning_content).toBe("");
    expect(dsR1.body.reasoning_effort).toBeUndefined();

    // 3. OpenAI o3 reasoning model sends reasoning_effort + max_completion_tokens and suppresses non-1 temperature
    const o3Out = openaiChatTranslator.encodeRequest(
      { ...SAMPLE_TOOL_REQUEST, temperature: 0.3 },
      { baseUrl: "https://api.openai.com/v1", apiKey: "oa", model: "o3" },
    );
    expect(o3Out.body.reasoning_effort).toBe("medium");
    expect(o3Out.body.max_completion_tokens).toBe(2048);
    expect(o3Out.body.temperature).toBeUndefined();

    // 4. Non-thinking Claude 3.5 omits thinking block, while Claude Sonnet 4.5 attaches interleaved-thinking beta & 32k default max_tokens
    const haiku35 = anthropicMessagesTranslator.encodeRequest(SAMPLE_TOOL_REQUEST, {
      baseUrl: "https://api.anthropic.com",
      apiKey: "ant",
      model: "claude-3-5-haiku-latest",
    });
    expect(haiku35.body.thinking).toBeUndefined();

    const sonnet45 = anthropicMessagesTranslator.encodeRequest(
      { ...SAMPLE_TOOL_REQUEST, maxOutputTokens: undefined },
      { baseUrl: "https://api.anthropic.com", apiKey: "ant", model: "claude-sonnet-4-5" },
    );
    expect(sonnet45.headers["anthropic-beta"]).toContain("interleaved-thinking-2025-05-14");
    expect(sonnet45.body.max_tokens).toBe(32000);

    // 5. Gemini 2.0-flash omits thinkingConfig, Gemini 2.5-flash caps budget at 24576, Gemini 3.1-pro uses thinkingLevel
    const gem20 = geminiTranslator.encodeRequest(SAMPLE_TOOL_REQUEST, {
      baseUrl: "https://generativelanguage.googleapis.com",
      apiKey: "g",
      model: "gemini-2.0-flash",
    });
    expect((gem20.body.generationConfig as Record<string, unknown>)?.thinkingConfig).toBeUndefined();

    const gem25 = geminiTranslator.encodeRequest(
      { ...SAMPLE_TOOL_REQUEST, reasoningEffort: "max" },
      { baseUrl: "https://generativelanguage.googleapis.com", apiKey: "g", model: "gemini-2.5-flash" },
    );
    expect((gem25.body.generationConfig as Record<string, unknown>)?.thinkingConfig).toEqual({
      includeThoughts: true,
      thinkingBudget: 24576,
    });

    const gem31 = geminiTranslator.encodeRequest(
      { ...SAMPLE_TOOL_REQUEST, reasoningEffort: "high" },
      { baseUrl: "https://generativelanguage.googleapis.com", apiKey: "g", model: "gemini-3.1-pro" },
    );
    expect((gem31.body.generationConfig as Record<string, unknown>)?.thinkingConfig).toEqual({
      includeThoughts: true,
      thinkingLevel: "HIGH",
    });

    // 6. Context window catalog, 15% maxTokens safety clamp, and 25-provider overflow detection
    expect(inferModelCapabilities("gemini-2.5-pro").contextWindow).toBe(1_048_576);
    expect(inferModelCapabilities("gpt-5").contextWindow).toBe(400_000);
    expect(inferModelCapabilities("qwen3-coder").contextWindow).toBe(262_144);
    expect(inferModelCapabilities("claude-sonnet-4-5").contextWindow).toBe(200_000);
    expect(inferModelCapabilities("deepseek-chat", "https://api.deepseek.com").contextWindow).toBe(1_000_000);
    expect(inferModelCapabilities("deepseek-v3", "https://api.deepseek.com").contextWindow).toBe(128_000);
    expect(inferModelCapabilities("deepseek-v3.2", "https://api.deepseek.com").contextWindow).toBe(65_536);

    expect(clampMaxTokensToContextWindow(128_000, 120_000, 32_000)).toBeLessThanOrEqual(4_000);
    expect(isProviderContextOverflowError("Range of input length should be [1, 131072]")).toBe(true);
    expect(
      isProviderContextOverflowError("ThrottlingException: Too many tokens, please wait"),
    ).toBe(false);
  });

  it("resolves late-2026 frontier generations (gpt-6.3a, claude-opus-5.6, claude-fable-5.2, deepseek-v4.1-flash-1214, gemini-neon, glm-5.3, kimi-k3, qwen3.8)", () => {
    // 1. GPT-6.3a / GPT-5.6: 1.05M context, 128k default output, xhigh effort pass-through on Chat & Responses, temp suppression
    const gpt6Caps = inferModelCapabilities("gpt-6.3a", "https://api.openai.com/v1");
    expect(gpt6Caps.contextWindow).toBe(1_050_000);
    expect(gpt6Caps.defaultMaxOutputTokens).toBe(128_000);
    expect(gpt6Caps.openaiSupportsXHighEffort).toBe(true);
    expect(inferModelCapabilities("gpt-5.6-sol").contextWindow).toBe(1_050_000);
    expect(inferModelCapabilities("gpt-5.4").contextWindow).toBe(1_050_000);
    expect(inferModelCapabilities("gpt-5.4-mini").contextWindow).toBe(400_000);

    const gpt6Chat = openaiChatTranslator.encodeRequest(
      { ...SAMPLE_TOOL_REQUEST, reasoningEffort: "max", temperature: 0.2 },
      { baseUrl: "https://api.openai.com/v1", apiKey: "oa", model: "gpt-6.3a" },
    );
    expect(gpt6Chat.body.reasoning_effort).toBe("xhigh");
    expect(gpt6Chat.body.temperature).toBeUndefined();

    const gpt6Resp = openaiResponsesTranslator.encodeRequest(
      { ...SAMPLE_TOOL_REQUEST, reasoningEffort: "max" },
      { baseUrl: "https://api.openai.com/v1", apiKey: "oa", model: "gpt-6.3a" },
    );
    expect(gpt6Resp.body.reasoning).toEqual({ effort: "xhigh", summary: "detailed" });

    const gpt6RespCompat = openaiResponsesTranslator.encodeRequest(
      { ...SAMPLE_TOOL_REQUEST, reasoningEffort: "max" },
      {
        baseUrl: "https://api.openai.com/v1",
        apiKey: "oa",
        model: "gpt-6.3a",
        headers: { "x-zenshi-compat-fallback": "1" },
      },
    );
    expect(gpt6RespCompat.body.reasoning).toEqual({ effort: "xhigh", summary: "auto" });

    // Inbound local gateway proxy maps wire "xhigh" -> Zenshi "max"
    const inboundXhigh = openaiResponsesTranslator.decodeRequest({
      model: "gpt-6.3a",
      input: "hi",
      reasoning: { effort: "xhigh" },
    });
    expect(inboundXhigh.reasoningEffort).toBe("xhigh");

    // 2. Claude Opus 5.6 / Fable 5.2 / Opus 4.6: 1M context, 128k max_tokens, adaptive thinking + display:"summarized" + output_config.effort
    const opus56Caps = inferModelCapabilities("claude-opus-5.6", "https://api.anthropic.com");
    expect(opus56Caps.contextWindow).toBe(1_000_000);
    expect(opus56Caps.defaultMaxOutputTokens).toBe(128_000);
    expect(opus56Caps.anthropicAdaptiveThinking).toBe(true);
    expect(opus56Caps.anthropicSupportsTemperature).toBe(false);
    expect(inferModelCapabilities("claude-fable-5.2").contextWindow).toBe(1_000_000);
    expect(inferModelCapabilities("claude-opus-4-6").contextWindow).toBe(1_000_000);

    const opus56Req = anthropicMessagesTranslator.encodeRequest(
      { ...SAMPLE_TOOL_REQUEST, maxOutputTokens: undefined, reasoningEffort: "max", temperature: 0.4 },
      { baseUrl: "https://api.anthropic.com", apiKey: "ant", model: "claude-opus-5.6" },
    );
    expect(opus56Req.body.max_tokens).toBe(128_000);
    expect(opus56Req.body.thinking).toEqual({ type: "adaptive", display: "summarized" });
    expect(opus56Req.body.output_config).toEqual({ effort: "max" });
    expect(opus56Req.body.temperature).toBeUndefined();
    expect(opus56Req.headers["anthropic-beta"]).toBe("fine-grained-tool-streaming-2025-05-14");

    const decodedAdaptive = anthropicMessagesTranslator.decodeRequest(opus56Req.body);
    expect(decodedAdaptive.reasoningEffort).toBe("max");

    // 3. DeepSeek V4.1 Flash 1214 / deepseek-flash / deepseek-v4-pro: 1M context, 384k ceiling, thinking:{type:"enabled"} + reasoning_effort
    const dsV4Caps = inferModelCapabilities(
      "deepseek-v4.1-flash-1214",
      "https://api.deepseek.com/v1",
    );
    expect(dsV4Caps.contextWindow).toBe(1_000_000);
    expect(dsV4Caps.maxOutputTokensCeiling).toBe(384_000);
    expect(dsV4Caps.defaultMaxOutputTokens).toBe(64_000);
    expect(dsV4Caps.supportsReasoning).toBe(true);
    expect(dsV4Caps.openaiThinkingFormat).toBe("deepseek");
    expect(dsV4Caps.openaiMaxTokensField).toBe("max_tokens");
    expect(dsV4Caps.openaiRequiresAssistantReasoningContent).toBe(true);
    expect(inferModelCapabilities("deepseek-flash").contextWindow).toBe(1_000_000);
    expect(inferModelCapabilities("deepseek-v4-pro").contextWindow).toBe(1_000_000);

    const dsV4Req = openaiChatTranslator.encodeRequest(
      { ...SAMPLE_TOOL_REQUEST, reasoningEffort: "max" },
      { baseUrl: "https://api.deepseek.com", apiKey: "ds", model: "deepseek-v4.1-flash-1214" },
    );
    expect(dsV4Req.body.thinking).toEqual({ type: "enabled" });
    expect(dsV4Req.body.reasoning_effort).toBe("max");

    const dsV4Off = openaiChatTranslator.encodeRequest(
      { ...SAMPLE_TOOL_REQUEST, reasoningEffort: "none" },
      { baseUrl: "https://api.deepseek.com", apiKey: "ds", model: "deepseek-flash" },
    );
    expect(dsV4Off.body.thinking).toEqual({ type: "disabled" });

    // 4. Gemini 4 / Named series, GLM-5.3, Kimi-K3, Qwen3.8, MiniMax-M4, Grok-4-Fast, MiMo V2.6, OpenRouter
    const gemNeonCaps = inferModelCapabilities("gemini-neon-high");
    expect(gemNeonCaps.contextWindow).toBe(1_048_576);
    expect(gemNeonCaps.defaultMaxOutputTokens).toBe(65_535);
    expect(gemNeonCaps.geminiThinkingMode).toBe("level");

    const glm53Req = openaiChatTranslator.encodeRequest(
      { ...SAMPLE_TOOL_REQUEST, reasoningEffort: "high" },
      { baseUrl: "https://api.z.ai/api/coding/paas/v4", apiKey: "z", model: "glm-5.3" },
    );
    expect(glm53Req.body.thinking).toEqual({ type: "enabled", clear_thinking: false });
    expect(inferModelCapabilities("glm-5.3").contextWindow).toBe(1_048_576);
    expect(inferModelCapabilities("glm-5.2:free").contextWindow).toBe(256_000);
    expect(inferModelCapabilities("kimi-k3").contextWindow).toBe(1_048_576);
    expect(inferModelCapabilities("qwen3.8-max").contextWindow).toBe(1_000_000);
    expect(inferModelCapabilities("qwen3.6-plus").contextWindow).toBe(1_048_576);
    expect(inferModelCapabilities("minimax-m4").contextWindow).toBe(1_000_000);
    expect(inferModelCapabilities("grok-4-fast").contextWindow).toBe(2_000_000);
    expect(inferModelCapabilities("x-ai/grok-4.6:nitro", "https://openrouter.ai/api/v1").contextWindow).toBe(500_000);
    expect(inferModelCapabilities("mimo-v2.6-pro").contextWindow).toBe(1_048_576);
    expect(inferModelCapabilities("muse-spark-1.3").contextWindow).toBe(1_048_576);

    const openRouterReq = openaiChatTranslator.encodeRequest(
      { ...SAMPLE_TOOL_REQUEST, reasoningEffort: "high" },
      { baseUrl: "https://openrouter.ai/api/v1", apiKey: "or", model: "deepseek/deepseek-v4.1-flash" },
    );
    expect(openRouterReq.body.reasoning).toEqual({ effort: "high" });
    expect(openRouterReq.body.reasoning_effort).toBeUndefined();
  });
});
