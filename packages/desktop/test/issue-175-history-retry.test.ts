import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { ConversationAttachment, SessionDetail } from "../src/shared/contracts.js";
import { retryHistoryMessage } from "../src/renderer/lib/chat-submission.js";
import { draftHoldReason } from "../src/renderer/components/composer/Composer.js";

const file: ConversationAttachment = { id: "source", name: "source.txt", kind: "file", textContent: "original" };
function thread(id: string, text = "A", attachments: readonly ConversationAttachment[] = []): SessionDetail {
  return {
    summary: {
      id, projectId: "project", title: "Example", cwd: "", model: "model", groupId: "group",
      reasoningEffort: "medium", status: "idle", unreadCount: 0, messageCount: 3, branchCount: 1,
      leafId: "later", updatedAt: 3, contextUsedTokens: 0, contextWindowTokens: 0, cacheHitRatePct: 0,
      estimatedCostUsd: 0,
    },
    messages: [
      { id: "original", parentId: null, createdAt: 1, role: "user", content: text, attachments },
      { id: "answer", parentId: "original", createdAt: 2, role: "assistant", content: "reply" },
      { id: "later", parentId: "answer", createdAt: 3, role: "user", content: "later question" },
    ],
    branches: [], queuedTurns: [],
  };
}

function setup(session = thread("first")) {
  const forked = { ...session, messages: [] };
  const invoke = vi.fn().mockResolvedValueOnce(forked).mockResolvedValue({ ok: true, queuedTurns: [] });
  const state: { active: SessionDetail | null } = { active: session };
  const options: Parameters<typeof retryHistoryMessage>[0] = {
    session, assistantMsgId: "answer", client: { invoke }, midTurnMode: "followUp",
    holdReason: (summary) => draftHoldReason(summary.status === "waiting", false, false),
    setActiveSession: (update) => {
      state.active = typeof update === "function" ? update(state.active) : update;
    },
    onForked: vi.fn(),
  };
  return { options, invoke, state, forked };
}

describe("#175 retry owns the historical turn only", () => {
  it("forks at the original parent and never borrows the next question or attachment", async () => {
    const { options, invoke } = setup();
    await retryHistoryMessage(options);
    expect(invoke.mock.calls).toEqual([
      ["session.fork", { sessionId: "first", entryId: null }],
      ["session.prompt", { sessionId: "first", prompt: "A" }],
    ]);
  });

  it.each(["", "/theme dark", "  first question\n"])('sends the original payload %j after a fast switch', async (text) => {
    const attachment = { ...file };
    const { options, invoke, state } = setup(thread("first", text, [attachment]));
    const retry = retryHistoryMessage(options);
    const other = thread("other");
    state.active = other;
    attachment.textContent = "changed since fork";
    await retry;
    expect(state.active).toBe(other);
    expect(invoke).toHaveBeenLastCalledWith("session.prompt", { sessionId: "first", prompt: text, attachments: [file] });
  });

  it.each(["fork", "send"])("keeps the selected thread on a rejected %s without a fallback send", async (stage) => {
    const { options, invoke, state, forked } = setup();
    invoke.mockReset();
    if (stage === "send") invoke.mockResolvedValueOnce(forked);
    invoke.mockRejectedValueOnce(new Error("simulated failure"));
    const retry = retryHistoryMessage(options);
    const other = thread("other");
    state.active = other;
    await expect(retry).rejects.toThrow("simulated failure");
    expect(invoke).toHaveBeenCalledTimes(stage === "fork" ? 1 : 2);
    expect(state.active).toBe(other);
  });

  it("ignores a stale selection and checks holds before and after the fork", async () => {
    const { options, invoke } = setup();
    await retryHistoryMessage({ ...options, assistantMsgId: "missing" });
    await retryHistoryMessage({ ...options, assistantMsgId: "original" });
    await expect(retryHistoryMessage({ ...options, holdReason: () => "approval" })).rejects.toThrow("approval");
    expect(invoke).not.toHaveBeenCalled();
    const holdReason = vi.fn().mockReturnValueOnce(null).mockReturnValueOnce("question");
    await expect(retryHistoryMessage({ ...options, holdReason })).rejects.toThrow("question");
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("keeps the app retry handler outside draft clear, version, undo, and failure-restore paths", () => {
    const app = readFileSync(new URL("../src/renderer/App.tsx", import.meta.url), "utf8");
    const handler = app.slice(app.indexOf("const handleRetryMessage ="), app.indexOf("const handleEditMessage ="));
    expect(handler).toContain("retryHistoryMessage(");
    expect(handler).not.toMatch(/executeSlashOrPrompt|[dD]raft|liveComposerSnapshotRef|activeSessionRef\.current\s*=/);
  });
});
