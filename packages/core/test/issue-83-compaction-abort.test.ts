import { describe, expect, it } from "vitest";
import type { StreamEvent } from "@zenshi/ai";
import {
  runCompaction,
  type CompactionPreparation,
  type MessageEntry,
} from "@zenshi/session";
import {
  createLlmCompactionSummarizer,
  STRUCTURED_COMPACTION_SYSTEM_PROMPT,
  type StreamGeneratorFn,
} from "../src/index.js";

function makeMessage(
  id: string,
  parentId: string | null,
  role: MessageEntry["role"],
  text: string,
): MessageEntry {
  return {
    kind: "message",
    id,
    parentId,
    timestamp: 1_700_000_000_000,
    role,
    content: [{ type: "text", text }],
  };
}

function makeBranch(): readonly MessageEntry[] {
  return [
    makeMessage("m1", null, "user", "First user turn asking to build feature A ".repeat(40)),
    makeMessage("m2", "m1", "assistant", "Completed initial scaffolding for feature A ".repeat(40)),
    makeMessage("m3", "m2", "user", "Follow up with tests and verification ".repeat(40)),
    makeMessage("m4", "m3", "assistant", "Added unit tests and ran build checks ".repeat(40)),
  ];
}

function makePreparation(): CompactionPreparation {
  const entries = makeBranch();
  return {
    canCompact: true,
    firstKeptEntryId: "m3",
    cutIndex: 2,
    entriesToSummarize: entries.slice(0, 2),
    keptEntries: entries.slice(2),
    previousCompaction: null,
    summarizedTokens: 1_000,
    keptTokens: 1_000,
    tokensBefore: 2_000,
    previousSummary: null,
    previousCompactionId: null,
    summaryVersion: 1,
    preservedPrefixHash: "abc123",
    compactionInputText: "<conversation_to_summarize>\n[user] Hello\n</conversation_to_summarize>",
  };
}

describe("Issue #83 compaction AbortSignal propagation", () => {
  it("aborts runCompaction immediately even when the summarizer hangs forever", async () => {
    const controller = new AbortController();
    let sawSignal: AbortSignal | undefined;

    const hangingSummarizer = async (_prep: CompactionPreparation, signal?: AbortSignal) => {
      sawSignal = signal;
      await new Promise<string>(() => {
        // Intentionally never resolves
      });
      return "unreachable";
    };

    const start = Date.now();
    const promise = runCompaction(makeBranch(), hangingSummarizer, {
      keepRecentTokens: 100,
      signal: controller.signal,
    });

    setTimeout(() => controller.abort(new Error("user clicked stop")), 25);

    await expect(promise).rejects.toMatchObject({ name: "AbortError" });
    const elapsedMs = Date.now() - start;
    expect(sawSignal).toBe(controller.signal);
    expect(elapsedMs).toBeLessThan(1_000);
  });

  it("throws AbortError immediately without invoking summarizer when signal is pre-aborted", async () => {
    const controller = new AbortController();
    controller.abort("already stopped");
    let called = false;

    await expect(
      runCompaction(
        makeBranch(),
        () => {
          called = true;
          return "should not run";
        },
        { keepRecentTokens: 100, signal: controller.signal },
      ),
    ).rejects.toMatchObject({ name: "AbortError" });

    expect(called).toBe(false);
  });

  it("forwards AbortSignal to streamFn in createLlmCompactionSummarizer and exits promptly on abort", async () => {
    const controller = new AbortController();
    let receivedSignal: AbortSignal | undefined;
    let streamCalls = 0;

    const streamFn: StreamGeneratorFn = async function* (_req, options): AsyncIterable<StreamEvent> {
      streamCalls += 1;
      receivedSignal = options?.signal;
      yield { type: "text_delta", text: "<analysis>drafting..." };
      await new Promise<void>((_resolve, reject) => {
        const sig = options?.signal;
        if (!sig) return;
        if (sig.aborted) {
          const err = new Error("aborted");
          err.name = "AbortError";
          reject(err);
          return;
        }
        sig.addEventListener(
          "abort",
          () => {
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          },
          { once: true },
        );
      });
    };

    const summarizer = createLlmCompactionSummarizer(streamFn, "mock-compact-model");
    const start = Date.now();
    const promise = summarizer(makePreparation(), controller.signal);

    setTimeout(() => controller.abort(new Error("stop compaction")), 25);

    await expect(promise).rejects.toMatchObject({ name: "AbortError" });
    const elapsedMs = Date.now() - start;
    expect(streamCalls).toBe(1);
    // The linked child can time out without cancelling the parent chat.
    expect(receivedSignal?.aborted).toBe(true);
    expect(receivedSignal?.reason).toBe(controller.signal.reason);
    expect(elapsedMs).toBeLessThan(1_000);
  });

  it("preserves all 9 numbered sections in STRUCTURED_COMPACTION_SYSTEM_PROMPT untouched", () => {
    const expectedHeadings = [
      "## 1. Primary Request and Intent",
      "## 2. Key Technical Concepts",
      "## 3. Files and Code Sections",
      "## 4. Errors and Fixes",
      "## 5. Problem Solving",
      "## 6. All User Messages",
      "## 7. Pending Tasks",
      "## 8. Current Work",
      "## 9. Next Immediate Step",
    ];
    for (const heading of expectedHeadings) {
      expect(STRUCTURED_COMPACTION_SYSTEM_PROMPT).toContain(heading);
    }
  });
});
