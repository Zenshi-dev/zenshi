import { describe, expect, it } from "vitest";
import {
  collectStreamResponse,
  openaiResponsesTranslator,
  type ResponsesDecodeStreamContext,
  type SseEvent,
  type StreamEvent,
} from "../src/index.js";

const frame = (event: string, fields: Record<string, unknown>): SseEvent => ({
  event,
  data: JSON.stringify({ type: event, ...fields }),
});
const delta = (text: string) => frame("response.output_text.delta", { delta: text });
const message = (...parts: string[]) => ({
  type: "message",
  role: "assistant",
  content: parts.map((text) => ({ type: "output_text", text })),
});
const call = (id: string, args: string) => ({
  type: "function_call", id: `fc_${id}`, call_id: `call_${id}`, name: "inspect", arguments: args,
});

async function recover(frames: SseEvent[], output: unknown[], status = "completed") {
  const response = { id: "resp_196", status: "in_progress", model: "test-model" };
  const requests: string[] = [];
  const ctx: ResponsesDecodeStreamContext = {
    persistentReasoning: true,
    baseUrl: "https://provider.invalid/v1",
    pollIntervalMs: 0,
    fetchImpl: async (url, init) => {
      requests.push(`${init?.method} ${url}`);
      return Response.json({
        ...response, status, output, usage: { input_tokens: 10, output_tokens: 7 },
      });
    },
  };
  async function* stream() {
    yield frame("response.created", { response });
    yield frame("response.in_progress", { response });
    yield* frames;
  }
  const events: StreamEvent[] = [];
  const result = await collectStreamResponse((async function* () {
    for await (const event of openaiResponsesTranslator.decodeStream(stream(), ctx)) {
      events.push(event);
      yield event;
    }
  })());
  expect(requests).toEqual(["GET https://provider.invalid/v1/responses/resp_196"]);
  const text = events.flatMap((event) => event.type === "text_delta" ? [event.text] : []);
  return { events, text, result };
}

describe("#196 — recovering a Responses stream after early EOF", () => {
  it("emits just the unstreamed suffix and saves the full assistant message", async () => {
    const prefix = "Audit result: ";
    const suffix = "3 tests failed. Do not ship.";
    const { text, events, result } = await recover([delta(prefix)], [message(prefix + suffix)]);
    expect(text).toEqual([prefix, suffix]);
    expect(result.message.content).toEqual([{ type: "text", text: prefix + suffix }]);
    expect(result).toMatchObject({
      stopReason: "end_turn", responseId: "resp_196", model: "test-model",
      usage: { input: 10, output: 7 },
    });
    expect(events.map((e) => e.type)).toEqual(["text_delta", "text_delta", "usage", "done"]);
  });

  it("matches across deltas, content blocks and messages without trimming or deduplicating repeated words", async () => {
    const { text, result } = await recover(
      [delta("✓ "), delta("go\n"), delta("go")],
      [message("✓", " go"), message("\ngo go", "\n  done ")],
    );
    expect(text).toEqual(["✓ ", "go\n", "go", " go", "\n  done "]);
    expect(result.text).toBe("✓ go\ngo go\n  done ");
  });

  it("delivers every part when nothing streamed and never repeats an already complete answer", async () => {
    const output = [message("first ", "second"), message("!")];
    expect((await recover([], output)).text).toEqual(["first ", "second", "!"]);
    expect((await recover([delta("first second!")], output)).text).toEqual(["first second!"]);
    const done = frame("response.output_item.done", { item: message("first ", "second") });
    expect((await recover([done, done], output)).text).toEqual(["first ", "second", "!"]);
  });

  it.each(["Audit: passed", "Audi"])("rejects a conflicting snapshot %j without splicing or declaring success", async (snapshot) => {
    const { events, text, result } = await recover([delta("Audit: failed")], [message(snapshot)]);
    expect(text).toEqual(["Audit: failed"]);
    expect(events.some((event) => event.type === "done")).toBe(false);
    expect(result.stopReason).toBe("error");
    expect(result.usage).toMatchObject({ input: 10, output: 7 });
    expect(result.error).toMatchObject({ code: "RESPONSE_TEXT_MISMATCH", retryable: false });
  });

  it("keeps completed calls once, finishes an open call and delivers a new call alongside the suffix", async () => {
    const first = call("one", '{"n":1}');
    const second = call("two", '{"n":2}');
    const third = call("three", '{"n":3}');
    const { events, result } = await recover([
      delta("Audit"),
      frame("response.output_item.done", { output_index: 1, item: first }),
      frame("response.output_item.added", { output_index: 2, item: call("two", "") }),
      frame("response.function_call_arguments.delta", { item_id: second.id, delta: '{"n":' }),
    ], [message("Audit complete"), first, second, third]);
    expect(result.text).toBe("Audit complete");
    expect(result.stopReason).toBe("tool_use");
    expect(result.toolCalls.map((c) => [c.id, c.arguments])).toEqual([
      [first.call_id, { n: 1 }], [second.call_id, { n: 2 }], [third.call_id, { n: 3 }],
    ]);
    expect(events.filter((e) => e.type === "tool_call_start")).toHaveLength(3);
    expect(events.flatMap((e) => e.type === "tool_call_delta" && e.id === second.call_id
      ? [e.argumentsDelta] : [])).toEqual(['{"n":', '2}']);
  });

  it("forwards a repeated poll-only call ID once even when the entire text was streamed", async () => {
    const item = call("only", "{}");
    const { text, result } = await recover([delta("done")], [message("done"), item, item]);
    expect(text).toEqual(["done"]);
    expect(result.toolCalls.map((c) => c.id)).toEqual([item.call_id]);
    expect(result.stopReason).toBe("tool_use");
  });

  it("preserves a streamed call and its stop reason if the poll only includes the message", async () => {
    const item = call("early", "{}");
    const { result } = await recover([
      delta("go"), frame("response.output_item.done", { output_index: 1, item }),
    ], [message("go ahead")]);
    expect(result.text).toBe("go ahead");
    expect(result.toolCalls.map((c) => c.id)).toEqual([item.call_id]);
    expect(result.stopReason).toBe("tool_use");
  });

  it("never releases new calls from a snapshot that disagrees after matching an earlier block", async () => {
    const { events, result } = await recover(
      [delta("Audit: failed")],
      [message("Audit: "), call("new", "{}"), message("passed")],
    );
    expect(events.some((event) => event.type === "tool_call_start")).toBe(false);
    expect(result.error?.code).toBe("RESPONSE_TEXT_MISMATCH");
    expect(result.text).toBe("Audit: failed");
  });

  it("keeps the provider's terminal state on incomplete and cancelled responses", async () => {
    const incomplete = await recover([delta("part")], [message("partial")], "incomplete");
    expect(incomplete.result).toMatchObject({ text: "partial", stopReason: "max_tokens" });
    const cancelled = await recover([delta("part")], [], "cancelled");
    expect(cancelled.result).toMatchObject({ text: "part", stopReason: "cancelled" });
  });
});
