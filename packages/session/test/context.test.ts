import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  SessionStore,
  SessionTree,
  buildSessionContext,
  computeContextHash,
  computePrefixHash,
  createCompactionEntry,
  createSessionHeader,
  prepareCompaction,
  serializeContextForCacheCheck,
} from "../src/index.js";

describe("buildSessionContext and KV-cache byte-identical prefix determinism", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "zenshi-session-context-"));
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  it("maintains a 100% byte-identical message prefix across turns and metadata entries", () => {
    const tree = new SessionTree({
      header: createSessionHeader({ cwd: "D:\\Project" }),
    });
    const systemPrefix = "Zenshi base system prompt v1\nTools: read, write, edit, bash";

    // Turn 1
    tree.append({
      kind: "message",
      role: "user",
      content: [{ type: "text", text: "List workspace packages." }],
      timestamp: 1000,
    });
    const a1 = tree.append({
      kind: "message",
      role: "assistant",
      content: [
        { type: "thinking", thinking: "Check packages dir", signature: "sig_a1" },
        { type: "text", text: "Checking packages." },
      ],
      toolCalls: [{ id: "tc1", name: "bash", arguments: { cmd: "dir packages" } }],
      model: "claude-sonnet-4-5",
      usage: { inputTokens: 200, outputTokens: 30 },
      timestamp: 2000,
    });
    const tr1 = tree.append({
      kind: "message",
      role: "tool_result",
      toolCallId: "tc1",
      toolName: "bash",
      content: [{ type: "text", text: "ai\nsession\ncore\ncli" }],
      timestamp: 3000,
    });

    const ctx1 = buildSessionContext(tree, tr1.id, { systemPrefix });
    const serialized1 = serializeContextForCacheCheck(ctx1.messages, systemPrefix);

    // Ensure no volatile metadata leaked into ContextMessage objects.
    expect(serialized1).not.toContain("timestamp");
    expect(serialized1).not.toContain(a1.id);
    expect(serialized1).not.toContain("inputTokens");

    // Append non-message metadata entries (model_change, branch_label, custom) with changing timestamps.
    tree.append({
      kind: "model_change",
      model: "gpt-5",
      provider: "openai-responses",
      routingGroup: "group/coding",
      timestamp: 99999,
    });
    tree.append({
      kind: "branch_label",
      targetId: tr1.id,
      label: "after-dir",
      timestamp: 100000,
    });
    tree.append({
      kind: "custom",
      customType: "plugin:trace/span",
      data: { spanId: "sp_1" },
      timestamp: 100001,
    });

    const ctxAfterMeta = buildSessionContext(tree, undefined, { systemPrefix });
    // Messages & contextHash MUST remain 100% byte-identical!
    expect(serializeContextForCacheCheck(ctxAfterMeta.messages, systemPrefix)).toBe(serialized1);
    expect(ctxAfterMeta.contextHash).toBe(ctx1.contextHash);
    expect(ctxAfterMeta.activeModel).toBe("gpt-5");
    expect(ctxAfterMeta.activeProvider).toBe("openai-responses");
    expect(ctxAfterMeta.activeRoutingGroup).toBe("group/coding");
    expect(ctxAfterMeta.customEntries).toHaveLength(1);

    // Append Turn 2 with completely different timestamps.
    tree.append({
      kind: "message",
      role: "assistant",
      content: [{ type: "text", text: "Found 4 packages: ai, session, core, cli." }],
      timestamp: 200000,
    });
    tree.append({
      kind: "message",
      role: "user",
      content: [{ type: "text", text: "Inspect packages/session next." }],
      timestamp: 300000,
    });

    const ctx2 = buildSessionContext(tree, undefined, { systemPrefix });
    expect(ctx2.messages).toHaveLength(ctx1.messages.length + 2);

    // Prefix of ctx2 up to ctx1.messages.length MUST be byte-identical to ctx1!
    const prefixOfCtx2 = serializeContextForCacheCheck(
      ctx2.messages.slice(0, ctx1.messages.length),
      systemPrefix,
    );
    expect(prefixOfCtx2).toBe(serialized1);
    expect(
      computeContextHash(ctx2.messages.slice(0, ctx1.messages.length), systemPrefix),
    ).toBe(computeContextHash(ctx1.messages, systemPrefix));
  });

  it("keeps post-compaction prefix byte-identical across turns and preserves uncompacted sibling branches", async () => {
    const filePath = path.join(tmpDir, "compaction-cache.jsonl");
    const store = await SessionStore.create({ filePath, cwd: tmpDir });
    const systemPrefix = "Stable system prefix for KV cache tests";
    const expectedPrefixHash = computePrefixHash(systemPrefix);
    const body = "detailed analysis line ".repeat(35);

    const u1 = await store.appendMessage({
      role: "user",
      content: [{ type: "text", text: `Turn 1: ${body}` }],
    });
    const a1 = await store.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: `Reply 1: ${body}` }],
    });
    const u2 = await store.appendMessage({
      role: "user",
      content: [{ type: "text", text: `Turn 2: ${body}` }],
    });
    const a2 = await store.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: `Reply 2: ${body}` }],
    });

    // Fork a sibling branch at a1 BEFORE any compaction happens on the main branch.
    store.forkAt(a1.id);
    const siblingTurn = await store.appendMessage({
      role: "user",
      content: [{ type: "text", text: "Sibling exploration off Turn 1" }],
    });

    // Return to main branch (a2), append Turn 3, then run Compaction v1.
    store.forkAt(a2.id);
    const u3 = await store.appendMessage({
      role: "user",
      content: [{ type: "text", text: `Turn 3: ${body}` }],
    });
    const a3 = await store.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: `Reply 3: ${body}` }],
    });

    const prep1 = prepareCompaction(store.getBranch(), {
      keepRecentTokens: 180,
      systemPrefix,
    });
    expect(prep1.canCompact).toBe(true);
    const c1 = await store.append(
      createCompactionEntry(prep1, "Summary v1: Completed turns 1 and 2."),
    );

    const ctxAtC1 = buildSessionContext(store, c1.id, { systemPrefix });
    expect(ctxAtC1.activeCompaction?.id).toBe(c1.id);
    expect(ctxAtC1.preservedPrefixHash).toBe(expectedPrefixHash);
    expect(ctxAtC1.messages[0]?.isCompactionSummary).toBe(true);
    expect(ctxAtC1.messages[0]?.content[0]).toEqual({
      type: "text",
      text: '<session_compaction_summary version="1">\nSummary v1: Completed turns 1 and 2.\n</session_compaction_summary>',
    });
    const serializedAtC1 = serializeContextForCacheCheck(ctxAtC1.messages, systemPrefix);

    // Append Turn 4 and Turn 5 after Compaction v1.
    await store.appendMessage({
      role: "user",
      content: [{ type: "text", text: `Turn 4: ${body}` }],
    });
    await store.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: `Reply 4: ${body}` }],
    });
    const u5 = await store.appendMessage({
      role: "user",
      content: [{ type: "text", text: `Turn 5: ${body}` }],
    });

    const ctxAfterTurns = buildSessionContext(store, u5.id, { systemPrefix });
    expect(ctxAfterTurns.messages).toHaveLength(ctxAtC1.messages.length + 3);
    // Prefix [Summary(c1), kept_from_v1...] is 100% byte-identical after multiple turns!
    expect(
      serializeContextForCacheCheck(
        ctxAfterTurns.messages.slice(0, ctxAtC1.messages.length),
        systemPrefix,
      ),
    ).toBe(serializedAtC1);

    // Iterative Compaction v2 replaces v1 cleanly.
    const prep2 = prepareCompaction(store.getBranch(), {
      keepRecentTokens: 180,
      systemPrefix,
    });
    expect(prep2.canCompact).toBe(true);
    expect(prep2.summaryVersion).toBe(2);
    const c2 = await store.append(
      createCompactionEntry(prep2, "Summary v2: Folded v1 plus turns 3 and 4."),
    );
    const ctxAtC2 = buildSessionContext(store, c2.id, { systemPrefix });
    const serializedAtC2 = serializeContextForCacheCheck(ctxAtC2.messages, systemPrefix);
    expect(ctxAtC2.activeCompaction?.summaryVersion).toBe(2);
    expect(ctxAtC2.messages[0]?.content[0]).toEqual({
      type: "text",
      text: '<session_compaction_summary version="2">\nSummary v2: Folded v1 plus turns 3 and 4.\n</session_compaction_summary>',
    });

    const u6 = await store.appendMessage({
      role: "user",
      content: [{ type: "text", text: "Turn 6 after v2 compaction" }],
    });
    await store.close();

    // Reload from disk and verify byte-identical reconstruction for BOTH branches!
    const reloaded = await SessionStore.open(filePath);
    const reloadedMain = buildSessionContext(reloaded, u6.id, { systemPrefix });
    expect(
      serializeContextForCacheCheck(
        reloadedMain.messages.slice(0, ctxAtC2.messages.length),
        systemPrefix,
      ),
    ).toBe(serializedAtC2);

    // Build context from flat multi-branch `reloaded.getEntries()` targeting the sibling branch.
    const reloadedSibling = buildSessionContext(
      reloaded.getEntries(),
      siblingTurn.id,
      { systemPrefix },
    );
    expect(reloadedSibling.activeCompaction).toBeNull();
    expect(reloadedSibling.messages).toHaveLength(3); // u1, a1, siblingTurn (completely uncompacted!)
    expect(reloadedSibling.messages[0]?.content[0]).toEqual({
      type: "text",
      text: `Turn 1: ${body}`,
    });
    expect(reloadedSibling.messages[2]?.content[0]).toEqual({
      type: "text",
      text: "Sibling exploration off Turn 1",
    });

    // Sanity check unused locals referenced cleanly.
    expect([u1.id, u2.id, u3.id, a3.id]).toHaveLength(4);
  });

  it("supports includeThinking=false and gracefully handles missing firstKeptEntryId", () => {
    const tree = new SessionTree({
      header: createSessionHeader({ cwd: "D:\\Work" }),
    });
    tree.append({
      kind: "message",
      role: "assistant",
      content: [
        { type: "thinking", thinking: "Internal reasoning" },
        { type: "text", text: "Visible answer" },
      ],
    });

    const stripped = buildSessionContext(tree, undefined, { includeThinking: false });
    expect(stripped.messages[0]?.content).toEqual([{ type: "text", text: "Visible answer" }]);

    // Compaction referencing a non-existent firstKeptEntryId degrades safely instead of throwing.
    const c = tree.append({
      kind: "compaction",
      summary: "Recovered summary",
      firstKeptEntryId: "missing_id",
      tokensBefore: 100,
      summaryVersion: 1,
      preservedPrefixHash: "",
    });
    const post = tree.append({
      kind: "message",
      role: "user",
      content: [{ type: "text", text: "Next message" }],
    });

    const ctx = buildSessionContext(tree, post.id);
    expect(ctx.activeCompaction?.id).toBe(c.id);
    expect(ctx.missingFirstKeptEntry).toBe(true);
    expect(ctx.messages).toHaveLength(2); // compaction summary + post
  });

  it("handles empty trees and null leafId deterministically", () => {
    const emptyTree = new SessionTree({
      header: createSessionHeader({ cwd: "D:\\Empty" }),
    });
    const ctxEmpty = buildSessionContext(emptyTree);
    expect(ctxEmpty.leafId).toBeNull();
    expect(ctxEmpty.messages).toEqual([]);
    expect(ctxEmpty.activeCompaction).toBeNull();
    expect(ctxEmpty.activeModel).toBeNull();
    expect(ctxEmpty.estimatedTokens).toBe(0);
    expect(ctxEmpty.branchLength).toBe(0);

    const ctxArrayEmpty = buildSessionContext([], null);
    expect(ctxArrayEmpty.messages).toEqual([]);
    expect(ctxArrayEmpty.contextHash).toBe(ctxEmpty.contextHash);
  });
});
