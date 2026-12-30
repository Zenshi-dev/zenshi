import { describe, expect, it } from "vitest";
import { formatSseEvent, parseSseStream, SseDecoder, type SseEvent } from "../src/sse.js";

function streamFromChunks(chunks: readonly (Uint8Array | string)[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : chunk);
      }
      controller.close();
    },
  });
}

async function collectEvents(
  source: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array | string>,
  options?: Parameters<typeof parseSseStream>[1],
): Promise<SseEvent[]> {
  const out: SseEvent[] = [];
  for await (const ev of parseSseStream(source, options)) {
    out.push(ev);
  }
  return out;
}

describe("SSE parser & encoder", () => {
  it("parses multi-line data, event types, ids, retry, and comments with CRLF/LF/CR", async () => {
    const comments: string[] = [];
    const raw =
      "\uFEFF:keep-alive\r\n" +
      "event: message\r\n" +
      "id: evt-1\r\n" +
      "retry: 1500\r\n" +
      "data: line 1\r\n" +
      "data:  line 2 (leading space kept)\n" +
      "\r\n" +
      ":second-comment\r" +
      "data:only-cr-ending\r\r" +
      "data:trailing-no-blank-line";

    const events = await collectEvents(streamFromChunks([raw]), {
      onComment: (c) => comments.push(c),
    });

    expect(comments).toEqual(["keep-alive", "second-comment"]);
    expect(events).toEqual([
      {
        event: "message",
        id: "evt-1",
        retry: 1500,
        data: "line 1\n line 2 (leading space kept)",
      },
      {
        id: "evt-1",
        retry: 1500,
        data: "only-cr-ending",
      },
      {
        id: "evt-1",
        retry: 1500,
        data: "trailing-no-blank-line",
      },
    ]);
  });

  it("handles CRLF split right across chunk boundaries without emitting empty duplicate events", async () => {
    const events = await collectEvents(
      streamFromChunks(["event: delta\r", "\ndata: hello\r", "\n\r", "\ndata: world\n\n"]),
    );

    expect(events).toEqual([
      { event: "delta", data: "hello" },
      { data: "world" },
    ]);
  });

  it("preserves multi-byte UTF-8 characters split mid-codepoint across 1-byte chunks", async () => {
    const encoder = new TextEncoder();
    const payload = 'event: delta\ndata: {"text":"你好世界 🚀 Zenshi"}\n\n';
    const bytes = encoder.encode(payload);

    // Feed 1 single byte per chunk to stress-test UTF-8 + SSE state machines.
    const oneByteChunks = Array.from(bytes, (b) => new Uint8Array([b]));
    const events = await collectEvents(streamFromChunks(oneByteChunks));

    expect(events).toEqual([
      {
        event: "delta",
        data: '{"text":"你好世界 🚀 Zenshi"}',
      },
    ]);
  });

  it("aborts cleanly via AbortSignal and cancels underlying ReadableStream", async () => {
    let cancelled = false;
    const encoder = new TextEncoder();
    const controller = new AbortController();
    let count = 0;

    const stream = new ReadableStream<Uint8Array>({
      pull(streamCtrl) {
        count += 1;
        streamCtrl.enqueue(encoder.encode(`data: chunk-${count}\n\n`));
        if (count === 2) {
          controller.abort(new Error("user-stop"));
        }
      },
      cancel() {
        cancelled = true;
      },
    });

    const received: string[] = [];
    await expect(async () => {
      for await (const ev of parseSseStream(stream, { signal: controller.signal })) {
        received.push(ev.data);
      }
    }).rejects.toThrow(/user-stop/);

    expect(received.length).toBeGreaterThanOrEqual(1);
    expect(cancelled).toBe(true);
  });

  it("round-trips formatted SSE frames including multi-line data", () => {
    const original: SseEvent[] = [
      { event: "custom", id: "42", retry: 2500, data: "alpha\nbeta\ngamma" },
      { data: "[DONE]" },
    ];
    const wire = original.map(formatSseEvent).join("");
    const decoder = new SseDecoder();
    const decoded = [...decoder.push(wire), ...decoder.flush()];

    expect(decoded[0]).toEqual(original[0]);
    expect(decoded[1]?.data).toBe("[DONE]");
  });
});
