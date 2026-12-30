import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLocalGateway, LocalGateway } from "../src/gateway/http-server.js";
import { collectStreamResponse } from "../src/ir.js";
import { SecretMasker } from "../src/privacy/secret-masker.js";
import { AccountPool, SmartRouter } from "../src/router/index.js";
import { formatSseEvent, parseSseStream } from "../src/sse.js";
import { RouteTelemetryBus, type RouteTelemetryRecord } from "../src/telemetry.js";
import {
  anthropicMessagesTranslator,
  geminiTranslator,
  openaiChatTranslator,
  openaiResponsesTranslator,
} from "../src/translators/index.js";

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : (chunk as Buffer));
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function startMockServer(
  handler: (req: IncomingMessage, res: ServerResponse, rawBody: string) => void,
): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    void readBody(req).then((rawBody) => handler(req, res, rawBody));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const info = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${info.port}` };
}

async function stopServer(server: Server | undefined): Promise<void> {
  if (!server) {
    return;
  }
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
}

describe("Local loopback HTTP gateway end-to-end (4 dialects + failover + secret masking)", () => {
  let upstreamServer: Server;
  let upstreamUrl: string;
  let gateway: LocalGateway;
  let gatewayUrl: string;
  let telemetry: RouteTelemetryBus;
  let masker: SecretMasker;
  const capturedUpstreamBodies: Array<{ path: string; body: string }> = [];

  beforeAll(async () => {
    // Local mock upstream simulating 3 distinct provider dialects + a 429 failing node.
    const started = await startMockServer((req, res, rawBody) => {
      const path = req.url ?? "/";
      capturedUpstreamBodies.push({ path, body: rawBody });

      if (path.startsWith("/fail-429")) {
        res.writeHead(429, {
          "content-type": "application/json",
          "retry-after": "2",
        });
        res.end(JSON.stringify({ error: { message: "rate_limited" } }));
        return;
      }

      if (path.startsWith("/anthropic/v1/messages")) {
        // Echo back any secret placeholder split across 3 SSE chunks if present!
        const parsed = JSON.parse(rawBody) as {
          messages?: Array<{ content: Array<{ text?: string }> }>;
        };
        const userText = parsed.messages?.[0]?.content?.[0]?.text ?? "";
        const echoSecret = userText.includes("__ZENSHI_SECRET_1__");

        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
        const frames = [
          {
            event: "message_start",
            data: JSON.stringify({
              type: "message_start",
              message: {
                id: "msg_up_1",
                model: "upstream-anthropic",
                usage: {
                  input_tokens: 50,
                  cache_read_input_tokens: 400,
                  cache_creation_input_tokens: 20,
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
              delta: { type: "thinking_delta", thinking: "Upstream thought." },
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
          ...(echoSecret
            ? [
                {
                  event: "content_block_delta",
                  data: JSON.stringify({
                    type: "content_block_delta",
                    index: 1,
                    delta: { type: "text_delta", text: "Token=__ZEN" },
                  }),
                },
                {
                  event: "content_block_delta",
                  data: JSON.stringify({
                    type: "content_block_delta",
                    index: 1,
                    delta: { type: "text_delta", text: "SHI_SEC" },
                  }),
                },
                {
                  event: "content_block_delta",
                  data: JSON.stringify({
                    type: "content_block_delta",
                    index: 1,
                    delta: { type: "text_delta", text: "RET_1__!" },
                  }),
                },
              ]
            : [
                {
                  event: "content_block_delta",
                  data: JSON.stringify({
                    type: "content_block_delta",
                    index: 1,
                    delta: { type: "text_delta", text: "Hello from Anthropic upstream!" },
                  }),
                },
              ]),
          {
            event: "content_block_stop",
            data: JSON.stringify({ type: "content_block_stop", index: 1 }),
          },
          {
            event: "message_delta",
            data: JSON.stringify({
              type: "message_delta",
              delta: { stop_reason: "end_turn" },
              usage: { output_tokens: 33 },
            }),
          },
          {
            event: "message_stop",
            data: JSON.stringify({ type: "message_stop" }),
          },
        ];
        for (const frame of frames) {
          res.write(formatSseEvent(frame));
        }
        res.end();
        return;
      }

      if (path.startsWith("/openai/v1/chat/completions")) {
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
        const chunks = [
          {
            id: "chatcmpl-up",
            model: "upstream-openai",
            choices: [
              {
                index: 0,
                delta: { role: "assistant", content: "Hello from OpenAI upstream!" },
                finish_reason: null,
              },
            ],
          },
          {
            id: "chatcmpl-up",
            model: "upstream-openai",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          },
          {
            id: "chatcmpl-up",
            model: "upstream-openai",
            choices: [],
            usage: { prompt_tokens: 120, completion_tokens: 18 },
          },
        ];
        for (const c of chunks) {
          res.write(formatSseEvent({ data: JSON.stringify(c) }));
        }
        res.write(formatSseEvent({ data: "[DONE]" }));
        res.end();
        return;
      }

      if (path.startsWith("/gemini/v1beta/models/")) {
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
        res.write(
          formatSseEvent({
            data: JSON.stringify({
              responseId: "gem_up_1",
              modelVersion: "upstream-gemini",
              candidates: [
                {
                  index: 0,
                  content: {
                    role: "model",
                    parts: [
                      { text: "Gemini thought.", thought: true },
                      { text: "Hello from Gemini upstream!" },
                      { functionCall: { id: "g_call_1", name: "read", args: { path: "main.ts" } } },
                    ],
                  },
                  finishReason: "STOP",
                },
              ],
              usageMetadata: {
                promptTokenCount: 250,
                candidatesTokenCount: 40,
                cachedContentTokenCount: 150,
                thoughtsTokenCount: 10,
              },
            }),
          }),
        );
        res.end();
        return;
      }

      res.writeHead(404);
      res.end("not found");
    });

    upstreamServer = started.server;
    upstreamUrl = started.url;

    const pool = new AccountPool({
      endpoints: [
        {
          id: "node-429",
          dialect: "openai-chat",
          baseUrl: `${upstreamUrl}/fail-429`,
          model: "broken-model",
          priority: 1,
        },
        {
          id: "node-anthropic",
          dialect: "anthropic-messages",
          baseUrl: `${upstreamUrl}/anthropic`,
          model: "upstream-anthropic",
          apiKey: "local-test-key",
          priority: 2,
        },
        {
          id: "node-openai",
          dialect: "openai-chat",
          baseUrl: `${upstreamUrl}/openai`,
          model: "upstream-openai",
          priority: 1,
        },
        {
          id: "node-gemini",
          dialect: "gemini",
          baseUrl: `${upstreamUrl}/gemini`,
          model: "upstream-gemini",
          priority: 1,
        },
      ],
      groups: [
        {
          id: "group/failover-to-anthropic",
          strategy: "sequential",
          endpointIds: ["node-429", "node-anthropic"],
        },
        {
          id: "group/to-openai",
          strategy: "sequential",
          endpointIds: ["node-openai"],
        },
        {
          id: "group/to-gemini",
          strategy: "sequential",
          endpointIds: ["node-gemini"],
        },
      ],
    });

    telemetry = new RouteTelemetryBus();
    masker = new SecretMasker();

    const router = new SmartRouter({
      pool,
      telemetry,
      secretMasker: masker,
      defaultGroupId: "group/to-openai",
    });

    gateway = createLocalGateway({
      router,
      host: "127.0.0.1",
      port: 0,
      localAuthToken: "gw-secret-token",
    });

    const bound = await gateway.start();
    gatewayUrl = bound.url;
  });

  afterAll(async () => {
    await gateway.stop();
    await stopServer(upstreamServer);
  });

  it("rejects non-loopback bind hosts strictly", () => {
    const router = new SmartRouter({ pool: new AccountPool() });
    expect(() => createLocalGateway({ router, host: "0.0.0.0" })).toThrow(/loopback/i);
    expect(() => createLocalGateway({ router, host: "192.168.1.10" })).toThrow(/loopback/i);
  });

  it("enforces local auth token and serves /healthz", async () => {
    const healthRes = await fetch(`${gatewayUrl}/healthz`);
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as { status: string; groups: unknown[] };
    expect(healthJson.status).toBe("ok");
    expect(healthJson.groups).toHaveLength(3);

    const unauthRes = await fetch(`${gatewayUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "group/to-openai", messages: [{ role: "user", content: "hi" }] }),
    });
    expect(unauthRes.status).toBe(401);
  });

  it("streams OpenAI Chat inbound -> 429 failover -> Anthropic upstream + masks/restores split secrets", async () => {
    const events: RouteTelemetryRecord[] = [];
    const unsub = telemetry.onAny((rec) => events.push(rec));

    const sensitiveKey = "sk-proj-GatewaySecretRoundtrip9876543210";
    const resp = await fetch(`${gatewayUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer gw-secret-token",
      },
      body: JSON.stringify({
        model: "group/failover-to-anthropic",
        stream: true,
        messages: [{ role: "user", content: `Use ${sensitiveKey}` }],
      }),
    });
    unsub();

    expect(resp.status).toBe(200);
    expect(resp.headers.get("content-type")).toContain("text/event-stream");

    const decoded = await collectStreamResponse(
      openaiChatTranslator.decodeStream(parseSseStream(resp.body!)),
    );

    expect(decoded.thinking).toBe("Upstream thought.");
    // Restored transparently from 3 split SSE chunks!
    expect(decoded.text).toBe(`Token=${sensitiveKey}!`);
    expect(decoded.usage.cacheRead).toBe(400);

    // Upstream NEVER saw the raw secret!
    const anthropicCapture = capturedUpstreamBodies.find((c) =>
      c.path.startsWith("/anthropic/v1/messages"),
    );
    expect(anthropicCapture?.body).toContain("__ZENSHI_SECRET_1__");
    expect(anthropicCapture?.body).not.toContain(sensitiveKey);

    // Failover from node-429 to node-anthropic recorded in telemetry.
    expect(events.some((e) => e.type === "route:failover")).toBe(true);
  });

  it("translates Anthropic Messages inbound streaming -> OpenAI Chat upstream", async () => {
    const resp = await fetch(`${gatewayUrl}/v1/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": "gw-secret-token",
      },
      body: JSON.stringify({
        model: "group/to-openai",
        max_tokens: 512,
        stream: true,
        messages: [{ role: "user", content: "Say hello" }],
      }),
    });

    expect(resp.status).toBe(200);
    const decoded = await collectStreamResponse(
      anthropicMessagesTranslator.decodeStream(parseSseStream(resp.body!)),
    );
    expect(decoded.text).toBe("Hello from OpenAI upstream!");
    expect(decoded.usage.input).toBe(120);
    expect(decoded.usage.output).toBe(18);
  });

  it("translates OpenAI Responses inbound streaming -> Gemini upstream (with thought + functionCall)", async () => {
    const resp = await fetch(`${gatewayUrl}/v1/responses`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer gw-secret-token",
      },
      body: JSON.stringify({
        model: "group/to-gemini",
        stream: true,
        input: "Read main.ts",
      }),
    });

    expect(resp.status).toBe(200);
    const decoded = await collectStreamResponse(
      openaiResponsesTranslator.decodeStream(parseSseStream(resp.body!)),
    );

    expect(decoded.thinking).toBe("Gemini thought.");
    expect(decoded.text).toBe("Hello from Gemini upstream!");
    expect(decoded.toolCalls[0]).toMatchObject({
      id: "g_call_1",
      name: "read",
      arguments: { path: "main.ts" },
    });
    expect(decoded.usage.cacheRead).toBe(150);
  });

  it("translates Gemini inbound streaming & non-streaming -> Anthropic / OpenAI upstreams", async () => {
    // 1. Streaming Gemini inbound -> Anthropic upstream.
    const streamResp = await fetch(
      `${gatewayUrl}/v1beta/models/node-anthropic:streamGenerateContent?alt=sse`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": "gw-secret-token",
        },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: "Greet me" }] }],
        }),
      },
    );
    expect(streamResp.status).toBe(200);
    const decodedStream = await collectStreamResponse(
      geminiTranslator.decodeStream(parseSseStream(streamResp.body!)),
    );
    expect(decodedStream.thinking).toBe("Upstream thought.");
    expect(decodedStream.text).toBe("Hello from Anthropic upstream!");

    // 2. Non-streaming Gemini inbound (:generateContent) -> OpenAI upstream.
    const jsonResp = await fetch(
      `${gatewayUrl}/v1beta/models/group%2Fto-openai:generateContent`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": "gw-secret-token",
        },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: "Non-stream hello" }] }],
        }),
      },
    );
    expect(jsonResp.status).toBe(200);
    const body = (await jsonResp.json()) as Record<string, unknown>;
    const decodedJson = geminiTranslator.decodeJsonResponse(body);
    const textEv = decodedJson.find((e) => e.type === "text_delta");
    expect(textEv && textEv.type === "text_delta" ? textEv.text : "").toBe(
      "Hello from OpenAI upstream!",
    );
  });

  it("handles non-streaming JSON responses and clean 400/404 error codes", async () => {
    // Non-streaming OpenAI Chat JSON response.
    const chatRes = await fetch(`${gatewayUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer gw-secret-token",
      },
      body: JSON.stringify({
        model: "group/to-openai",
        stream: false,
        messages: [{ role: "user", content: "Ping" }],
      }),
    });
    expect(chatRes.status).toBe(200);
    const chatJson = (await chatRes.json()) as {
      choices: Array<{ message: { content: string } }>;
    };
    expect(chatJson.choices[0]?.message.content).toBe("Hello from OpenAI upstream!");

    // Malformed JSON -> 400.
    const badJsonRes = await fetch(`${gatewayUrl}/v1/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": "gw-secret-token",
      },
      body: "{not-valid-json",
    });
    expect(badJsonRes.status).toBe(400);

    // Unknown route -> 404.
    const notFoundRes = await fetch(`${gatewayUrl}/v1/unknown`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer gw-secret-token",
      },
      body: "{}",
    });
    expect(notFoundRes.status).toBe(404);
  });
});
