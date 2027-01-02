import { describe, expect, it } from "vitest";
import { collapseBlankSessions, isPristineBlank } from "../src/shared/blank-session.js";
import { createDesktopClient } from "../src/renderer/lib/client.js";
import { getDraftSessionIds } from "../src/renderer/components/composer/Composer.js";
import type { SessionSummary } from "../src/shared/contracts.js";

function blank(id: string, patch: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id, projectId: "project", cwd: "/project", title: "New Conversation", model: "group/demo",
    groupId: "group/demo", groupSource: "inherited", reasoningEffort: "medium", status: "idle",
    unreadCount: 0, messageCount: 0, leafId: null, branchCount: 1, updatedAt: 1,
    contextUsedTokens: 0, contextWindowTokens: 1000, cacheHitRatePct: 0, estimatedCostUsd: 0, ...patch,
  };
}

describe("#154 blank conversation visibility", () => {
  it("shows one pristine row per workspace, preferring the active row and retaining drafts and splits", () => {
    const rows = [blank("old"), blank("recent", { updatedAt: 2 }), blank("text"), blank("attachment"),
      blank("split"), blank("another", { projectId: "another" }), blank("scratch", { projectId: "" })];
    const ids = new Set(getDraftSessionIds({
      text: { text: "keep", attachments: [], scrollTop: 0, updatedAt: 1 },
      attachment: { text: "", attachments: [{ id: "file", kind: "file", name: "file", path: "/file" }], scrollTop: 0, updatedAt: 1 },
    }));
    ids.add("split");
    const visible = (id: string | null) => collapseBlankSessions(rows, id, ids).map((s) => s.id);
    expect(visible("old")).toEqual(["old", "text", "attachment", "split", "another", "scratch"]);
    expect(visible(null)).toEqual(["recent", "text", "attachment", "split", "another", "scratch"]);
    expect(rows).toHaveLength(7);
  });

  it("does not fold or reuse meaningful rows even when they have a default title", () => {
    const changes: Partial<SessionSummary>[] = [
      { title: "Notes" }, { pinned: true }, { archived: true }, { status: "working" }, { status: "waiting" },
      { status: "error" }, { status: "done" }, { unreadCount: 1 }, { messageCount: 1 }, { leafId: "leaf" },
      { branchCount: 2 }, { lastPromptAt: 1 }, { hasSessionActivity: true }, { contextUsedTokens: 1 },
      { estimatedCostUsd: 1 }, { groupSource: "session" }, { subagentModel: "custom" },
    ];
    const rows = [blank("blank"), ...changes.map((patch, i) => blank(String(i), patch))];
    expect(rows.filter(isPristineBlank)).toHaveLength(1);
    expect(collapseBlankSessions(rows, null, new Set())).toEqual(rows);
  });

  it("keeps preview workspace lookup separate from explicit sessions", async () => {
    const client = createDesktopClient();
    try {
      const projectId = "proj-zenshi";
      const initial = await client.invoke("session.openBlank", { projectId, protectedIds: [] });
      expect(initial.summary.id).toBe("sess-preview-draft");
      const next = await client.invoke("session.openBlank", { projectId, protectedIds: [initial.summary.id] });
      expect(next.summary.id).not.toBe(initial.summary.id);
      const scratch = await client.invoke("session.openBlank", { protectedIds: [] });
      expect(scratch.summary.projectId).toBe("");
      expect((await client.invoke("session.openBlank", { protectedIds: [] })).summary.id).toBe(scratch.summary.id);
    } finally {
      client.dispose();
    }
  });
});
