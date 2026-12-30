import { describe, expect, it } from "vitest";
import {
  DEFAULT_KEEP_RECENT_TOKENS,
  DEFAULT_RESERVE_TOKENS,
  SessionError,
  SessionTree,
  type MessageEntry,
  computePrefixHash,
  createCompactionEntry,
  createExtractiveSummary,
  createSessionHeader,
  estimateTokens,
  extractToolCallIds,
  extractToolResultIds,
  findCompactionCutPoint,
  prepareCompaction,
  runCompaction,
  shouldCompact,
  slimStaleToolResults,
  stripCompactionAnalysisScratchpad,
} from "../src/index.js";

function msg(
  id: string,
  parentId: string | null,
  role: MessageEntry["role"],
  text: string,
  extra: Partial<Omit<MessageEntry, "id" | "parentId" | "kind" | "timestamp" | "role" | "content">> = {},
): MessageEntry {
  return {
    kind: "message",
    id,
    parentId,
    timestamp: 1_700_000_000_000,
    role,
    content: text.length > 0 ? [{ type: "text", text }] : [],
    ...extra,
  };
}

function assertNoSplitToolPairs(
  before: readonly MessageEntry[],
  kept: readonly MessageEntry[],
): void {
  const beforeCallIds = new Set<string>();
  for (const entry of before) {
    for (const id of extractToolCallIds(entry)) {
      beforeCallIds.add(id);
    }
  }
  const keptFirst = kept[0];
  if (keptFirst !== undefined) {
    expect(keptFirst.role).not.toBe("tool_result");
    expect(keptFirst.content.some((p) => p.type === "tool_result")).toBe(false);
  }
  for (const entry of kept) {
    for (const resultId of extractToolResultIds(entry)) {
      expect(beforeCallIds.has(resultId)).toBe(false);
    }
  }
}

describe("Token estimation and shouldCompact thresholds", () => {
  it("calibrates token estimates sensibly across ASCII prose, code/JSON, CJK, emoji, and images", () => {
    expect(estimateTokens("")).toBe(0);

    const englishProse = "The quick brown fox jumps over the lazy dog near the quiet river bank.";
    const codeSnippet =
      'export function sum(xs: readonly number[]): number { return xs.reduce((a, b) => a + b, 0); }';
    const cjkText = "我们需要确保上下文压缩在中文代码注释与长对话场景下精准触发且不丢失关键信息。";

    const proseTokens = estimateTokens(englishProse);
    const codeTokens = estimateTokens(codeSnippet);
    const cjkTokens = estimateTokens(cjkText);

    // Prose: ~0.25-0.35 tokens/char
    expect(proseTokens).toBeGreaterThanOrEqual(15);
    expect(proseTokens).toBeLessThanOrEqual(28);

    // Code punctuation should have higher token density than equal-length ASCII prose.
    expect(codeTokens / codeSnippet.length).toBeGreaterThan(
      proseTokens / englishProse.length,
    );

    // CJK characters should estimate significantly denser per char than ASCII prose.
    expect(cjkTokens / cjkText.length).toBeGreaterThan(0.7);
    expect(cjkTokens / cjkText.length).toBeLessThanOrEqual(1.1);

    // Images use bounded token budgets instead of counting base64 length as text.
    const hugeBase64 = "A".repeat(200_000);
    const lowImgTokens = estimateTokens({
      type: "image",
      mimeType: "image/png",
      data: hugeBase64,
      detail: "low",
    });
    const highImgTokens = estimateTokens({
      type: "image",
      mimeType: "image/png",
      data: hugeBase64,
      detail: "high",
    });
    expect(lowImgTokens).toBe(256);
    expect(highImgTokens).toBe(1024);

    // Inline tool_call matching top-level toolCalls ID should not be double-counted.
    const withBoth: MessageEntry = {
      kind: "message",
      id: "m1",
      parentId: null,
      timestamp: 1,
      role: "assistant",
      content: [{ type: "tool_call", id: "tc1", name: "read", arguments: { path: "a.ts" } }],
      toolCalls: [{ id: "tc1", name: "read", arguments: { path: "a.ts" } }],
    };
    const withInlineOnly: MessageEntry = {
      kind: "message",
      id: "m2",
      parentId: null,
      timestamp: 1,
      role: "assistant",
      content: [{ type: "tool_call", id: "tc1", name: "read", arguments: { path: "a.ts" } }],
    };
    expect(estimateTokens(withBoth)).toBe(estimateTokens(withInlineOnly));
  });

  it("evaluates shouldCompact cleanly with default and custom reserves and threshold ratios", () => {
    expect(DEFAULT_RESERVE_TOKENS).toBe(16_384);
    expect(DEFAULT_KEEP_RECENT_TOKENS).toBe(20_000);

    // Default reserveTokens = 16384 -> triggers at 200000 - 16384 = 183616.
    expect(
      shouldCompact({ contextTokens: 183_615, contextWindow: 200_000 }),
    ).toBe(false);
    expect(
      shouldCompact({ contextTokens: 183_616, contextWindow: 200_000 }),
    ).toBe(true);

    // Custom reserveTokens and thresholdRatio.
    expect(
      shouldCompact({
        contextTokens: 79_999,
        contextWindow: 100_000,
        reserveTokens: 10_000,
        thresholdRatio: 0.8,
      }),
    ).toBe(false);
    expect(
      shouldCompact({
        contextTokens: 80_000,
        contextWindow: 100_000,
        reserveTokens: 10_000,
        thresholdRatio: 0.8,
      }),
    ).toBe(true);

    // Boundary / degenerate inputs.
    expect(shouldCompact({ contextTokens: 0, contextWindow: 128_000 })).toBe(false);
    expect(shouldCompact({ contextTokens: 100, contextWindow: 0 })).toBe(false);
    expect(() =>
      shouldCompact({ contextTokens: 1000, contextWindow: 10_000, thresholdRatio: 1.5 }),
    ).toThrow(SessionError);
  });
});

describe("Compaction cut-point safety and iterative compaction", () => {
  it("never splits an assistant tool_call from its corresponding tool_result", () => {
    const pad = "x".repeat(400); // ~100 tokens
    const u1 = msg("u1", null, "user", `Turn 1 ${pad}`);
    const a1 = msg("a1", "u1", "assistant", `Answer 1 ${pad}`);
    const u2 = msg("u2", "a1", "user", `Turn 2 ${pad}`);
    const a2 = msg("a2", "u2", "assistant", "Calling tool", {
      toolCalls: [{ id: "tc_read", name: "read", arguments: { path: "app.ts" } }],
    });
    const tr1 = msg("tr1", "a2", "tool_result", `File contents ${pad}`, {
      toolCallId: "tc_read",
      toolName: "read",
    });
    const a3 = msg("a3", "tr1", "assistant", `Summary of file ${pad}`);

    const branch = [u1, a1, u2, a2, tr1, a3];

    // Pick a keepRecentTokens budget that lands squarely on `tr1` (~210 tokens for [tr1, a3]).
    const keepBudget = estimateTokens(a3) + 20;
    const cut = findCompactionCutPoint(branch, keepBudget);

    expect(cut.canCompact).toBe(true);
    // Must step back past `tr1` to include `a2` so `tc_read` is never split from `tr1`.
    expect(cut.firstKeptEntryId).toBe(a2.id);
    expect(cut.entriesToSummarize.map((e) => e.id)).toEqual(["u1", "a1", "u2"]);
    expect(cut.keptEntries.map((e) => e.id)).toEqual(["a2", "tr1", "a3"]);
    assertNoSplitToolPairs(cut.entriesToSummarize, cut.keptEntries);
  });

  it("keeps parallel multi-tool call batches atomic regardless of which tool_result hits the budget", () => {
    const chunk = "code_line(); ".repeat(60);
    const u1 = msg("u1", null, "user", `Start ${chunk}`);
    const a1 = msg("a1", "u1", "assistant", "Running 3 parallel tools", {
      toolCalls: [
        { id: "tc_1", name: "read", arguments: { path: "a.ts" } },
        { id: "tc_2", name: "read", arguments: { path: "b.ts" } },
        { id: "tc_3", name: "bash", arguments: { cmd: "pnpm test" } },
      ],
    });
    const tr1 = msg("tr1", "a1", "tool_result", `Result 1 ${chunk}`, {
      toolCallId: "tc_1",
      toolName: "read",
    });
    const tr2 = msg("tr2", "tr1", "tool_result", `Result 2 ${chunk}`, {
      toolCallId: "tc_2",
      toolName: "read",
    });
    const tr3 = msg("tr3", "tr2", "tool_result", `Result 3 ${chunk}`, {
      toolCallId: "tc_3",
      toolName: "bash",
    });
    const a2 = msg("a2", "tr3", "assistant", "All 3 tools finished.");

    const branch = [u1, a1, tr1, tr2, tr3, a2];

    // Test budgets landing on tr3, tr2, and tr1 respectively — all must snap back to a1.
    const budgets = [
      estimateTokens(a2) + 5,
      estimateTokens([a2, tr3]) + 5,
      estimateTokens([a2, tr3, tr2]) + 5,
    ];
    for (const budget of budgets) {
      const cut = findCompactionCutPoint(branch, budget);
      expect(cut.canCompact).toBe(true);
      expect(cut.firstKeptEntryId).toBe("a1");
      assertNoSplitToolPairs(cut.entriesToSummarize, cut.keptEntries);
    }
  });

  it("protects inline tool_call/tool_result content parts and compacts long single-user tool loops", () => {
    const pad = "const x = 1;\n".repeat(40);
    const u1 = msg("u1", null, "user", `Fix all tests ${pad}`);

    // Round 1 using inline tool_call / tool_result content parts
    const a1: MessageEntry = {
      kind: "message",
      id: "a1",
      parentId: "u1",
      timestamp: 1,
      role: "assistant",
      content: [{ type: "tool_call", id: "inline_1", name: "bash", arguments: { cmd: "test" } }],
    };
    const tr1: MessageEntry = {
      kind: "message",
      id: "tr1",
      parentId: "a1",
      timestamp: 2,
      role: "user", // even when wrapped inside a user message content part!
      content: [
        { type: "tool_result", toolCallId: "inline_1", toolName: "bash", content: `FAIL ${pad}` },
      ],
    };

    // Round 2
    const a2: MessageEntry = {
      kind: "message",
      id: "a2",
      parentId: "tr1",
      timestamp: 3,
      role: "assistant",
      content: [{ type: "tool_call", id: "inline_2", name: "edit", arguments: { path: "x.ts" } }],
    };
    const tr2: MessageEntry = {
      kind: "message",
      id: "tr2",
      parentId: "a2",
      timestamp: 4,
      role: "tool_result",
      content: [
        { type: "tool_result", toolCallId: "inline_2", toolName: "edit", content: `OK ${pad}` },
      ],
    };
    const a3 = msg("a3", "tr2", "assistant", "Fixed and green!");

    const branch = [u1, a1, tr1, a2, tr2, a3];
    const budget = estimateTokens(a3) + 10; // lands on tr2
    const cut = findCompactionCutPoint(branch, budget);

    expect(cut.canCompact).toBe(true);
    // Cuts cleanly at a2 (mid-turn assistant boundary) keeping [a2, tr2, a3] atomic.
    expect(cut.firstKeptEntryId).toBe("a2");
    expect(cut.entriesToSummarize.map((e) => e.id)).toEqual(["u1", "a1", "tr1"]);
    expect(cut.keptEntries.map((e) => e.id)).toEqual(["a2", "tr2", "a3"]);
    assertNoSplitToolPairs(cut.entriesToSummarize, cut.keptEntries);
  });

  it("handles preferUserBoundary, giant leading messages, within_keep_budget, and no_safe_cut_point", () => {
    const pad = "alpha beta gamma ".repeat(40);
    const u1 = msg("u1", null, "user", pad);
    const a1 = msg("a1", "u1", "assistant", pad);
    const u2 = msg("u2", "a1", "user", pad);
    const a2 = msg("a2", "u2", "assistant", pad);
    const branch = [u1, a1, u2, a2];

    // Within keep budget -> cannot compact.
    const tooSmall = findCompactionCutPoint(branch, 50_000);
    expect(tooSmall.canCompact).toBe(false);
    expect(tooSmall.reason).toBe("within_keep_budget");

    // preferUserBoundary snaps backward from a2 to u2.
    const snapped = findCompactionCutPoint(branch, {
      keepRecentTokens: Math.floor(estimateTokens(a2) / 2),
      preferUserBoundary: true,
    });
    expect(snapped.canCompact).toBe(true);
    expect(snapped.firstKeptEntryId).toBe("u2");

    // Giant initial message exceeding keepRecentTokens must fall forward to index 1 instead of deadlocking.
    const giant = msg("g0", null, "user", "HUGE ".repeat(5000));
    const tiny = msg("g1", "g0", "assistant", "Short reply.");
    const forwardCut = findCompactionCutPoint([giant, tiny], 500);
    expect(forwardCut.canCompact).toBe(true);
    expect(forwardCut.firstKeptEntryId).toBe("g1");
    expect(forwardCut.entriesToSummarize.map((e) => e.id)).toEqual(["g0"]);

    // Single indivisible [tool_call, tool_result] pair has no partial safe cut point.
    const onlyCall = msg("oc1", null, "assistant", "calling", {
      toolCalls: [{ id: "tc_only", name: "bash", arguments: { cmd: "ls" } }],
    });
    const onlyRes = msg("or1", "oc1", "tool_result", "output ".repeat(500), {
      toolCallId: "tc_only",
      toolName: "bash",
    });
    const blocked = findCompactionCutPoint([onlyCall, onlyRes], 50);
    expect(blocked.canCompact).toBe(false);
    expect(blocked.reason).toBe("no_safe_cut_point");

    // With allowFullCompaction: true, it compacts the full pair cleanly.
    const full = findCompactionCutPoint([onlyCall, onlyRes], {
      keepRecentTokens: 50,
      allowFullCompaction: true,
    });
    expect(full.canCompact).toBe(true);
    expect(full.firstKeptEntryId).toBeNull();
    expect(full.entriesToSummarize.map((e) => e.id)).toEqual(["oc1", "or1"]);
    expect(full.keptEntries).toHaveLength(0);
  });

  it("performs multi-round iterative compaction (v1 -> v2 -> v3) without re-summarizing old turns", async () => {
    const tree = new SessionTree({
      header: createSessionHeader({ cwd: "D:\\Work" }),
    });
    const systemPrefix = "You are Zenshi coding assistant. Tools: read, write, edit, bash.";
    const expectedHash = computePrefixHash(systemPrefix);
    const filler = "implementation detail ".repeat(30);

    // Round 1 turns: u1, a1, u2, a2, u3, a3
    const idsRound1: string[] = [];
    for (let i = 1; i <= 3; i += 1) {
      idsRound1.push(
        tree.append({
          kind: "message",
          role: "user",
          content: [{ type: "text", text: `User turn ${i}: ${filler}` }],
        }).id,
      );
      idsRound1.push(
        tree.append({
          kind: "message",
          role: "assistant",
          content: [{ type: "text", text: `Assistant turn ${i}: ${filler}` }],
        }).id,
      );
    }

    // Compaction v1
    const r1 = await runCompaction(
      tree.getBranch(),
      (prep) => {
        expect(prep.previousSummary).toBeNull();
        expect(prep.previousCompactionId).toBeNull();
        expect(prep.summaryVersion).toBe(1);
        expect(prep.preservedPrefixHash).toBe(expectedHash);
        expect(prep.compactionInputText).toContain("User turn 1");
        return createExtractiveSummary(prep);
      },
      { keepRecentTokens: 150, systemPrefix },
    );
    expect(r1).not.toBeNull();
    const c1 = tree.append(r1!.entry);
    expect(c1.summaryVersion).toBe(1);
    expect(c1.preservedPrefixHash).toBe(expectedHash);

    // Append Round 2 turns: u4, a4, u5, a5
    for (let i = 4; i <= 5; i += 1) {
      tree.append({
        kind: "message",
        role: "user",
        content: [{ type: "text", text: `User turn ${i}: ${filler}` }],
      });
      tree.append({
        kind: "message",
        role: "assistant",
        content: [{ type: "text", text: `Assistant turn ${i}: ${filler}` }],
      });
    }

    // Compaction v2 must fold c1.summary + active messages since c1.firstKeptEntryId,
    // NEVER re-including already-compacted u1/a1!
    const prep2 = prepareCompaction(tree.getBranch(), {
      keepRecentTokens: 150,
      systemPrefix,
    });
    expect(prep2.canCompact).toBe(true);
    expect(prep2.summaryVersion).toBe(2);
    expect(prep2.previousCompactionId).toBe(c1.id);
    expect(prep2.previousSummary).toBe(c1.summary);
    expect(prep2.preservedPrefixHash).toBe(expectedHash);
    expect(prep2.entriesToSummarize.some((e) => e.id === idsRound1[0])).toBe(false);
    expect(prep2.compactionInputText).toContain("<previous_summary>");

    const c2 = tree.append(
      createCompactionEntry(prep2, `Iterative v2 summary incorporating v1 + turns 3-4.`),
    );
    expect(c2.summaryVersion).toBe(2);
    expect(c2.previousCompactionId).toBe(c1.id);

    // Validation guards on createCompactionEntry.
    expect(() => createCompactionEntry(prep2, "   ")).toThrow(SessionError);
    const uncompactable = prepareCompaction([], { keepRecentTokens: 100 });
    expect(() => createCompactionEntry(uncompactable, "summary")).toThrow(SessionError);
  });

  it("blocks cutting at an interleaved user message inside an open multi-tool call span", () => {
    const pad = "payload ".repeat(40);
    const u1 = msg("u1", null, "user", `Initial request ${pad}`);
    const a1 = msg("a1", "u1", "assistant", "Issuing two tools", {
      toolCalls: [
        { id: "tc_a", name: "read", arguments: { path: "a.ts" } },
        { id: "tc_b", name: "read", arguments: { path: "b.ts" } },
      ],
    });
    const trA = msg("tr_a", "a1", "tool_result", `A output ${pad}`, {
      toolCallId: "tc_a",
      toolName: "read",
    });
    const steerMid = msg("u_steer", "tr_a", "user", `Steering note ${pad}`);
    const trB = msg("tr_b", "u_steer", "tool_result", `B output ${pad}`, {
      toolCallId: "tc_b",
      toolName: "read",
    });
    const a2 = msg("a2", "tr_b", "assistant", "Done.");

    const branch = [u1, a1, trA, steerMid, trB, a2];
    // Budget lands directly on `u_steer` — cutting there would orphan `tr_b` from `a1`!
    const budget = estimateTokens([a2, trB]) + 5;
    const cut = findCompactionCutPoint(branch, budget);

    expect(cut.canCompact).toBe(true);
    expect(cut.firstKeptEntryId).toBe("a1");
    expect(cut.entriesToSummarize.map((e) => e.id)).toEqual(["u1"]);
    expect(cut.keptEntries.map((e) => e.id)).toEqual([
      "a1",
      "tr_a",
      "u_steer",
      "tr_b",
      "a2",
    ]);
    assertNoSplitToolPairs(cut.entriesToSummarize, cut.keptEntries);
  });

  it("strips <analysis> scratchpads, injects customInstructions, and micro-compacts stale bulky tool results", () => {
    const rawLlmOutput = [
      "<analysis>",
      "Drafting chronological audit of all 14 turns...",
      "</analysis>",
      "<summary>",
      "## 1. Primary Request and Intent",
      "Build zero-amnesia 9-section compaction.",
      "## 9. Next Immediate Step",
      "Run full Vitest suite.",
      "</summary>",
    ].join("\n");

    const stripped = stripCompactionAnalysisScratchpad(rawLlmOutput);
    expect(stripped).not.toContain("<analysis>");
    expect(stripped).not.toContain("Drafting chronological audit");
    expect(stripped).toContain("## 1. Primary Request and Intent");
    expect(stripped).toContain("## 9. Next Immediate Step");

    const u1 = msg("u1", null, "user", "Inspect auth module");
    const a1 = msg("a1", "u1", "assistant", "Done");
    const prep = prepareCompaction([u1, a1], {
      keepRecentTokens: 0,
      allowFullCompaction: true,
      customInstructions: "Focus heavily on token refresh edge cases",
    });
    expect(prep.canCompact).toBe(true);
    expect(prep.customInstructions).toBe("Focus heavily on token refresh edge cases");
    expect(prep.compactionInputText).toContain("<compact_instructions>");
    expect(prep.compactionInputText).toContain("Focus heavily on token refresh edge cases");

    // Tier-1 Micro-Compaction: slims older bulky tool results while keeping newest N verbatim
    const bulky = "line_of_code();\n".repeat(300); // 4800 chars
    const trOld = msg("tr_old", "a1", "tool_result", bulky, {
      toolCallId: "tc_old",
      toolName: "read",
    });
    const trRecent = msg("tr_recent", "tr_old", "tool_result", bulky, {
      toolCallId: "tc_recent",
      toolName: "read",
    });
    const micro = slimStaleToolResults([u1, trOld, trRecent], {
      keepRecentToolResults: 1,
      minCharsToSlim: 1200,
    });
    expect(micro.slimmedCount).toBe(1);
    expect(micro.savedChars).toBeGreaterThan(3000);
    expect(JSON.stringify(micro.messages[1]!.content)).toContain("micro-compacted");
    // Newest tool result stays 100% verbatim!
    expect(JSON.stringify(micro.messages[2]!.content)).not.toContain("micro-compacted");
    expect(micro.messages[2]).toBe(trRecent);
  });
});
