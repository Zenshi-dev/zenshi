import { describe, expect, it } from "vitest";
import {
  AccountPool,
  CLIENT_CLOCK_SLEEP_TOOL_DEF,
  SmartRouter,
  userMessage,
  type GenerationRequest,
  type ProtocolDialect,
  type RouteHopEvent,
  type SmartRouterOptions,
} from "../src/index.js";

const request: GenerationRequest = {
  model: "group/test",
  messages: [userMessage("Continue")],
  reasoningEffort: "medium",
  persistentReasoning: true,
  persistentReasoningDeadline: "3h",
};
const ordinary = "compat_retry:ordinary_reasoning";
const ok = () => Response.json({
  status: "completed",
  output: [{ type: "message", content: [{ type: "output_text", text: "complete" }] }],
});
const rejected = (message: string, status = 400) => Response.json({ error: { message } }, { status });
const frame = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
const stream = (...frames: string[]) => new Response(frames.join(""), {
  headers: { "content-type": "text/event-stream" },
});

function harness(
  replies: (() => Response)[],
  options: { dialect?: ProtocolDialect; policy?: SmartRouterOptions["retryPolicy"]; backup?: boolean } = {},
) {
  const calls: { url: string; body: Record<string, unknown>; headers: Headers }[] = [];
  const hops: RouteHopEvent[] = [];
  const endpoints = (options.backup ? ["selected", "backup"] : ["selected"]).map((id) => ({
    id,
    dialect: options.dialect ?? "openai-responses",
    baseUrl: `https://${id}.test/v1`,
    model: id === "selected" ? "gpt-5.4" : "another-model",
    apiKeys: ["first", "second"],
  }));
  const pool = new AccountPool({
    endpoints,
    groups: [{ id: request.model, strategy: "sequential", endpointIds: endpoints.map((e) => e.id) }],
  });
  const router = new SmartRouter({
    pool,
    retryPolicy: options.policy ?? { mode: "off" },
    fetch: async (url, init) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body)), headers: new Headers(init?.headers) });
      // Unexpected retries always finish, even when testing an infinite retry policy.
      return (replies.shift() ?? ok)();
    },
  });
  router.telemetry.on("route:hop", (hop) => hops.push(hop));
  return { calls, router, hops, transitions: () => hops.filter((h) => h.reason.startsWith("compat_retry:")) };
}

describe("#125 ordinary reasoning fallback", () => {
  it("runs hosted → foreground → client clock → ordinary on the same model and account", async () => {
    const { router, calls, transitions } = harness([
      () => rejected("Unsupported parameter: background"),
      () => stream(frame("response.failed", { response: { error: {
        code: "invalid_request_error", message: "Unsupported tool type: clock",
      } } })),
      () => rejected("Unsupported function: clock_sleep", 422),
      ok,
    ], { backup: true });
    const unrelated = { name: "read", description: "Read", parameters: { type: "object" } };
    const req = { ...request, tools: [unrelated, CLIENT_CLOCK_SLEEP_TOOL_DEF] };
    const result = await router.complete(req);
    expect(result.text).toBe("complete");
    expect(result.route?.persistentReasoningFallback).toBe(true);
    expect(calls).toHaveLength(4);
    expect(new Set(calls.map((c) => c.url))).toEqual(new Set(["https://selected.test/v1/responses"]));
    expect(new Set(calls.map((c) => c.body.model))).toEqual(new Set(["gpt-5.4"]));
    expect(new Set(calls.map((c) => c.headers.get("authorization")))).toEqual(new Set(["Bearer first"]));
    expect(calls[0]!.body.background).toBe(true);
    expect(calls[1]!.body.background).toBeUndefined();
    expect(JSON.stringify(calls[2]!.body)).toContain("Persistent reasoning deadline:");
    const last = calls[3]!;
    expect(last.body.reasoning).toEqual({ effort: "medium", summary: "detailed" });
    expect(last.body.tools).toEqual([expect.objectContaining({ name: "read" })]);
    expect(JSON.stringify(last.body)).not.toMatch(/background|clock_sleep|persistent|deadline/i);
    expect(last.headers.has("x-zenshi-compat-client-clock")).toBe(false);
    expect(transitions().map((h) => h.reason)).toEqual([
      "compat_retry:omit_background", "compat_retry:client_clock_persistent", ordinary,
    ]);
    expect(transitions().every((h) => h.fromNode === "selected" && h.toNode === "selected")).toBe(true);
    expect(req.tools).toHaveLength(2);
    await router.complete(req);
    expect(calls[4]!.body.background).toBe(true);
  });

  it.each([
    ["HTTP 422", () => rejected("This model does not support persistent reasoning", 422)],
    ["SSE error", () => stream(frame("error", { code: "unsupported_parameter", param: "reasoning.experimental.persistent", message: "Not supported" }))],
    ["SSE response.failed", () => stream(frame("response.failed", { response: { error: { message: "Unsupported tool type: clock" } } }))],
    ["JSON failed", () => Response.json({ status: "failed", error: { message: "Unknown parameter: reasoning.experimental.persistent" } })],
  ] as const)("handles %s before output, retaining ordinary wire effort", async (_label, rejection) => {
    const { router, calls, transitions } = harness([rejection, ok]);
    const result = await router.complete({ ...request, reasoningEffort: "xhigh" });
    expect(result.text).toBe("complete");
    expect(calls[1]!.body.reasoning).toEqual({ effort: "xhigh", summary: "detailed" });
    expect(transitions().map((h) => h.reason)).toEqual([ordinary]);
  });

  it.each([undefined, "none"] as const)("respects an ordinary effort of %s", async (reasoningEffort) => {
    const { router, calls } = harness([() => rejected("Persistent reasoning is not supported"), ok]);
    await router.complete({ ...request, reasoningEffort, tools: [CLIENT_CLOCK_SLEEP_TOOL_DEF] });
    expect(calls).toHaveLength(2);
    expect(calls[1]!.body.reasoning).toBeUndefined();
    expect(calls[1]!.body.tools).toBeUndefined();
  });

  it("stops repeated refusals before generic retry, another model or infinite retry", async () => {
    const refusal = () => rejected("Unsupported tool type: clock");
    const { router, calls, transitions } = harness([refusal, refusal], { backup: true, policy: { mode: "infinite" } });
    const result = await router.complete(request);
    expect(result.error?.message).toContain("Unsupported tool type");
    expect(calls).toHaveLength(2);
    expect(calls.every((call) => call.body.model === "gpt-5.4")).toBe(true);
    expect(transitions().map((h) => h.reason)).toEqual([ordinary]);
  });

  it.each([
    ["text", frame("response.output_text.delta", { delta: "already sent" })],
    ["thinking", frame("response.reasoning_summary_text.delta", { delta: "already sent" })],
    ["tool", frame("response.output_item.added", { item: { id: "fc1", type: "function_call", name: "read" } })],
  ])("never replays after committed %s, even under infinite retry", async (_label, output) => {
    const { router, calls, transitions } = harness([
      () => stream(output, frame("error", { error: { code: "RESPONSES_ERROR", message: "Unsupported tool type: clock" } })),
    ], { backup: true, policy: { mode: "infinite" } });
    const result = await router.complete(request);
    expect(result.stopReason).toBe("error");
    expect(calls).toHaveLength(1);
    expect(transitions()).toEqual([]);
  });

  it.each([401, 403, 429, 503])("does not downgrade on HTTP %s", async (status) => {
    const { router, transitions, calls } = harness([() => rejected("Unsupported tool type: clock", status)]);
    await router.complete(request);
    expect(transitions()).toEqual([]);
    expect(calls.every((c) => c.body.background)).toBe(true);
  });

  it.each([
    ["transport", () => { throw new Error("Unsupported tool type: clock"); }],
    ["rate limit", () => stream(frame("error", { code: "rate_limit_exceeded", message: "Unsupported tool type: clock" }))],
    ["authentication", () => stream(frame("error", { code: "authentication_error", message: "Persistent reasoning is not supported" }))],
    ["buffered authentication", () => Response.json({ status: "failed", error: { code: 401, message: "Unsupported tool type: clock" } })],
  ] as const)("does not treat %s as a capability rejection", async (_label, refusal) => {
    const { router, transitions, calls } = harness([refusal]);
    await router.complete(request);
    expect(transitions()).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it("leaves SSE 429 key rotation intact even if the error mentions a clock", async () => {
    const { router, transitions, calls } = harness([
      () => stream(frame("error", { status_code: 429, message: "Unsupported tool type: clock" })),
      ok,
    ]);
    await router.complete(request);
    expect(transitions()).toEqual([]);
    expect(calls.map((c) => c.headers.get("authorization"))).toEqual(["Bearer first", "Bearer second"]);
    expect(calls.every((c) => c.body.background)).toBe(true);
  });

  it("restores an explicitly rejected boosted effort on Chat without stripping ordinary effort", async () => {
    const { router, calls, transitions } = harness([
      () => rejected("Unsupported value: reasoning_effort does not support 'xhigh'"),
      () => Response.json({ choices: [{ message: { role: "assistant", content: "complete" }, finish_reason: "stop" }] }),
    ], { dialect: "openai-chat" });
    const result = await router.complete({ ...request, tools: [CLIENT_CLOCK_SLEEP_TOOL_DEF] });
    expect(result.text).toBe("complete");
    expect(calls.map((c) => c.body.reasoning_effort)).toEqual(["xhigh", "medium"]);
    expect(calls[1]!.body.tools).toBeUndefined();
    expect(transitions().map((h) => h.reason)).toEqual([ordinary]);
  });

  it("ignores unrelated validation errors and unmodified effort values", async () => {
    for (const message of ["Unsupported parameter: stream_options", "Unsupported value: reasoning_effort 'xhigh'"]) {
      const { router, transitions } = harness([() => rejected(message)], { dialect: "openai-chat" });
      await router.complete({ ...request, reasoningEffort: "xhigh" });
      expect(transitions().some((h) => h.reason === ordinary)).toBe(false);
    }
  });

  it("recovers when a client deadline role is rejected via SSE", async () => {
    const { router, calls, transitions } = harness([
      () => rejected("Unknown parameter: reasoning.experimental.persistent"),
      () => stream(frame("error", { message: "Unsupported value: role 'developer'" })),
      ok,
    ]);
    const result = await router.complete({ ...request, tools: [CLIENT_CLOCK_SLEEP_TOOL_DEF] });
    expect(result.text).toBe("complete");
    expect(calls).toHaveLength(3);
    expect(JSON.stringify(calls[2]!.body)).not.toMatch(/developer|clock_sleep|deadline/i);
    expect(transitions().map((h) => h.reason)).toEqual(["compat_retry:client_clock_persistent", ordinary]);
  });

  it("ignores persistent-looking errors on ordinary requests", async () => {
    const { router, transitions } = harness([() => rejected("Unsupported tool type: clock")]);
    await router.complete({ ...request, persistentReasoning: false });
    expect(transitions().some((h) => h.reason === ordinary)).toBe(false);
  });

  it("keeps hosted mode after structured background rejection and removes only that field", async () => {
    const { router, calls, transitions } = harness([
      () => stream(frame("error", { code: "unsupported_parameter", param: "background", message: "Unsupported parameter" })),
      ok,
    ]);
    const result = await router.complete(request);
    expect(result.text).toBe("complete");
    expect(calls[1]!.body.background).toBeUndefined();
    expect(calls[1]!.body.reasoning).toEqual(calls[0]!.body.reasoning);
    expect(transitions().map((h) => h.reason)).toEqual(["compat_retry:omit_background"]);
  });

  it("skips capability retries after cancellation", async () => {
    const controller = new AbortController();
    const { router, calls, transitions } = harness([() => {
      controller.abort();
      return rejected("Unsupported tool type: clock");
    }]);
    const result = await router.complete(request, { signal: controller.signal });
    expect(result.error?.code).toBe("ABORTED");
    expect(calls).toHaveLength(1);
    expect(transitions()).toEqual([]);
  });

  it("respects strict client-clock selection", async () => {
    const { router, transitions, calls } = harness([() => rejected("Unsupported function: clock_sleep")], { backup: true });
    const result = await router.complete({ ...request, persistentReasoningMode: "client-clock" });
    expect(result.error?.code).toBe("UNSUPPORTED_PERSISTENT_MODE");
    expect(transitions()).toEqual([]);
    expect(calls).toHaveLength(1);
  });
});
