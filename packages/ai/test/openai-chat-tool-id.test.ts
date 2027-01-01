import { describe, expect, it } from "vitest";
import type { SseEvent, StreamEvent } from "../src/index.js";
import { openaiChatTranslator } from "../src/translators/openai-chat.js";

async function* sseFrom(frames: readonly SseEvent[]): AsyncGenerator<SseEvent> {
  for (const frame of frames) {
    yield frame;
  }
}

describe("openaiChatTranslator tool call ID stability", () => {
  it("keeps synthetic call_0 immutable when chunk 0 omits id and chunk 1 supplies a real id", async () => {
    const events: StreamEvent[] = [];
    const stream = openaiChatTranslator.decodeStream(
      sseFrom([
        {
          data: JSON.stringify({
            id: "chatcmpl-1",
            model: "relay-model",
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      function: { name: "bash", arguments: '{"command":"ec' },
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
            model: "relay-model",
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "chatcmpl-tool-late-99",
                      function: { arguments: 'ho ok"}' },
                    },
                  ],
                },
                finish_reason: "tool_calls",
              },
            ],
          }),
        },
        { data: "[DONE]" },
      ]),
    );

    for await (const ev of stream) {
      events.push(ev);
    }

    const starts = events.filter((e) => e.type === "tool_call_start");
    const deltas = events.filter((e) => e.type === "tool_call_delta");
    const ends = events.filter((e) => e.type === "tool_call_end");

    expect(starts).toHaveLength(1);
    expect(ends).toHaveLength(1);
    expect(starts[0]?.id).toBe("call_0");
    expect(deltas.every((d) => d.id === "call_0")).toBe(true);
    expect(ends[0]?.id).toBe("call_0");
    expect(ends[0]?.arguments).toEqual({ command: "echo ok" });
  });
});
