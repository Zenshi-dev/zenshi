import { describe, expect, it } from "vitest";
import {
  AccountPool,
  SmartRouter,
  ZENSHI_CLIENT_REFERER,
  ZENSHI_CLIENT_TITLE,
  ZENSHI_CLIENT_USER_AGENT,
} from "../src/index.js";

function makeResponsesSse(text: string): Response {
  const payload = [
    `event: response.output_text.delta\ndata: ${JSON.stringify({ delta: text })}\n\n`,
    `event: response.completed\ndata: ${JSON.stringify({ response: { usage: { input_tokens: 10, output_tokens: 5 } } })}\n\n`,
  ].join("");
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function makeResponsesErrorSse(message: string): Response {
  const payload = [
    `event: error\ndata: ${JSON.stringify({ error: { code: "RESPONSES_ERROR", message } })}\n\n`,
  ].join("");
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

describe("Issues #22 & #33 regressions", () => {
  it("#22: keeps default product identity on static endpoint configs while allowing request:beforeSend plugins to case-insensitively override or remove headers", async () => {
    const staticHeaders: Record<string, string>[] = [];
    const pluginHeaders: Record<string, string>[] = [];

    const pool = new AccountPool({
      endpoints: [
        {
          id: "ep-static",
          label: "static-attempt",
          dialect: "openai-responses",
          baseUrl: "http://127.0.0.1:18080/v1",
          apiKey: "sk-local",
          model: "gpt-5.4",
          headers: {
            "User-Agent": "spoofed-static-ua/1.0",
            "X-Custom-Static": "kept",
          },
        },
      ],
      groups: [{ id: "group/local", strategy: "sequential", endpointIds: ["ep-static"] }],
    });

    // 1. Without a plugin hook, only standard User-Agent is set by default and static UA collisions are stripped
    const defaultRouter = new SmartRouter({
      pool,
      defaultGroupId: "group/local",
      fetch: async (_input, init) => {
        staticHeaders.push((init?.headers ?? {}) as Record<string, string>);
        return makeResponsesSse("ok-default");
      },
    });

    await defaultRouter.complete({
      model: "group/local",
      messages: [{ role: "user", content: [{ type: "text", text: "ping" }] }],
    });
    expect(staticHeaders).toHaveLength(1);
    expect(staticHeaders[0]?.["User-Agent"]).toBe(ZENSHI_CLIENT_USER_AGENT);
    expect(staticHeaders[0]?.["X-Title"]).toBeUndefined();
    expect(staticHeaders[0]?.["HTTP-Referer"]).toBeUndefined();
    expect(staticHeaders[0]?.["X-Custom-Static"]).toBe("kept");

    // 2. With a request:beforeSend plugin, lowercase user-agent cleanly replaces User-Agent (no duplicate key)
    //    and plugins can explicitly add or remove X-Title / HTTP-Referer
    const pluginAddHeaders: Record<string, string>[] = [];
    const pluginAddRouter = new SmartRouter({
      pool,
      defaultGroupId: "group/local",
      onBeforeSendRequest: async () => ({
        headers: {
          "user-agent": "plugin-override-ua/2.0",
          "X-Title": ZENSHI_CLIENT_TITLE,
          "HTTP-Referer": ZENSHI_CLIENT_REFERER,
        },
      }),
      fetch: async (_input, init) => {
        pluginAddHeaders.push((init?.headers ?? {}) as Record<string, string>);
        return makeResponsesSse("ok-plugin-add");
      },
    });

    await pluginAddRouter.complete({
      model: "group/local",
      messages: [{ role: "user", content: [{ type: "text", text: "ping" }] }],
    });
    expect(pluginAddHeaders).toHaveLength(1);
    expect(pluginAddHeaders[0]?.["user-agent"]).toBe("plugin-override-ua/2.0");
    expect(pluginAddHeaders[0]?.["User-Agent"]).toBeUndefined();
    expect(pluginAddHeaders[0]?.["X-Title"]).toBe(ZENSHI_CLIENT_TITLE);
    expect(pluginAddHeaders[0]?.["HTTP-Referer"]).toBe(ZENSHI_CLIENT_REFERER);

    // 3. Plugins can also remove headers entirely via empty strings
    const pluginRouter = new SmartRouter({
      pool,
      defaultGroupId: "group/local",
      onBeforeSendRequest: async () => ({
        headers: {
          "user-agent": "",
          "x-title": "",
          "http-referer": "",
        },
      }),
      fetch: async (_input, init) => {
        pluginHeaders.push((init?.headers ?? {}) as Record<string, string>);
        return makeResponsesSse("ok-plugin");
      },
    });

    await pluginRouter.complete({
      model: "group/local",
      messages: [{ role: "user", content: [{ type: "text", text: "ping" }] }],
    });
    expect(pluginHeaders).toHaveLength(1);
    expect(pluginHeaders[0]?.["user-agent"]).toBeUndefined();
    expect(pluginHeaders[0]?.["User-Agent"]).toBeUndefined();
    expect(pluginHeaders[0]?.["X-Title"]).toBeUndefined();
    expect(pluginHeaders[0]?.["x-title"]).toBeUndefined();
    expect(pluginHeaders[0]?.["HTTP-Referer"]).toBeUndefined();
    expect(pluginHeaders[0]?.["http-referer"]).toBeUndefined();
  });

  it("#33: retries transient RESPONSES_ERROR stream failures in infinite retry mode until recovered", async () => {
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
      },
      fetch: async () => {
        attempts += 1;
        if (attempts < 3) {
          return makeResponsesErrorSse("Upstream responses stream failed");
        }
        return makeResponsesSse("Recovered after stream error");
      },
    });

    const res = await router.complete({
      model: "group/resp",
      messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
    });

    expect(attempts).toBe(3);
    expect(res.text).toBe("Recovered after stream error");
  });
});
