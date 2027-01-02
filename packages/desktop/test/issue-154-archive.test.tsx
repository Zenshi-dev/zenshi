import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { ArchiveDialog } from "../src/renderer/components/sidebar/ArchiveManager.js";
import { deleteArchived, type ArchiveDeletion } from "../src/shared/archive-deletion.js";
import type { SessionDetail, SessionSummary } from "../src/shared/contracts.js";

function summary(id: string, patch: Partial<SessionSummary> = {}): SessionSummary {
  return { id, title: id, archived: true, status: "idle", cwd: "/work", projectId: "p", messageCount: 0,
    updatedAt: 12, branchCount: 1, ...patch } as SessionSummary;
}
function detail(session: SessionSummary): SessionDetail {
  return { summary: session, messages: [], queuedTurns: [],
    branches: [{ branchId: "main", leafId: "root", messageCount: 0, updatedAt: 12 }] };
}
function request(...ids: string[]): ArchiveDeletion {
  return { projectId: "p", cwd: "/work", emptyOnly: false, selected: ids.map((id) => summary(id)) };
}

it("#154 locks selection to a workspace, excludes drafts, open panes and busy rows, and starts unselected", () => {
  const onDelete = vi.fn();
  const html = renderToStaticMarkup(<ArchiveDialog sessions={[
    summary("other", { projectId: "q" }), summary("worktree", { cwd: "/other" }), summary("chosen"),
    summary("editing"), summary("draft"), summary("split"), summary("busy", { status: "working" }),
    summary("approval", { status: "waiting" }), summary("compacting"),
  ]} projects={[]} activeProjectId="p" activeSessionId="editing" splitSessionId="split" draftIds={new Set(["draft"])}
    compaction={{ compacting: { phase: "running", updatedAt: 1, recentlyCompacted: false } }}
    isZh={false} onDelete={onDelete} close={vi.fn()} />);
  expect(html).toContain("Select all (1)");
  expect(html).toContain("Empty only");
  expect(html).not.toContain("conversation-bulk-delete");
  expect(html).not.toContain("zenshi-danger");
  expect(html).toContain("Draft");
  expect(html).toContain(">chosen<");
  expect(html).not.toContain(">other<");
  expect(html).not.toContain(">worktree<");
  expect(onDelete).not.toHaveBeenCalled();
});

it("#154 rechecks scope and the exact confirmation snapshot, skipping restored, changed, missing and duplicate IDs", () => {
  const records = [summary("one"), summary("restored", { archived: false }), summary("moved", { projectId: "other" }),
    summary("directory", { cwd: "/else" }), summary("changed", { updatedAt: 13 }), summary("renamed", { title: "new" }),
    summary("messages", { messageCount: 1 }), summary("active"), summary("not-selected")];
  const sessions = new Map(records.map((s) => [s.id, detail(s)]));
  const remove = vi.fn(() => true);
  const result = deleteArchived(request("missing", "one", "one", "restored", "moved", "directory", "changed", "renamed", "messages", "active"),
    sessions, new Set(["active"]), remove);
  expect(result.deleted).toEqual(["one"]);
  expect(remove.mock.calls).toEqual([["one"]]);
});

it("#154 keeps active executions, queued turns, and hidden history out of an empty archive cleanup", () => {
  const records = [
    { ...detail(summary("token")), activeRunToken: "run" }, { ...detail(summary("assistant")), activeAssistantMsgId: "m" },
    { ...detail(summary("compact")), compacting: true }, { ...detail(summary("peer")), hasPeerHistory: true },
    { ...detail(summary("goal")), activeGoal: true }, detail(summary("rollback", { hasSessionActivity: true })),
    { ...detail(summary("queue")), queuedTurns: [{ id: "q" }] }, { ...detail(summary("history")), messages: [{ id: "m" }] },
    { ...detail(summary("branch")), branches: [{ messageCount: 1 }] }, detail(summary("waiting", { status: "waiting" })),
    detail(summary("running", { status: "working" })), detail(summary("empty")),
  ];
  const sessions = new Map(records.map((r) => [r.summary.id, r as SessionDetail]));
  const remove = vi.fn(() => true);
  const result = deleteArchived({ ...request(...sessions.keys()), emptyOnly: true }, sessions, new Set(), remove);
  expect(result.deleted).toEqual(["empty"]);
  expect(remove.mock.calls).toEqual([["empty"]]);
});

it("#154 lets the user explicitly select non-empty archives while keeping empty-only selection strict", () => {
  const session = summary("nonempty", { messageCount: 3 });
  const records = new Map([[session.id, detail(session)]]);
  const snapshot = { ...request(), selected: [session] };
  const remove = vi.fn(() => true);
  expect(deleteArchived({ ...snapshot, emptyOnly: true }, records, new Set(), remove).deleted).toEqual([]);
  expect(deleteArchived(snapshot, records, new Set(), remove).deleted).toEqual([session.id]);
  expect(remove).toHaveBeenCalledTimes(1);
});

it("#154 reports only committed removals on partial failure and never expands to new archives", () => {
  const sessions = new Map(["failed", "skipped", "success", "new"].map((id) => [id, detail(summary(id))]));
  const result = deleteArchived(request("failed", "skipped", "success"), sessions, new Set(), (id) => {
    if (id === "failed") throw new Error("mock write failed");
    return id !== "skipped" && sessions.delete(id);
  });
  expect(result.deleted).toEqual(["success"]);
  expect([...sessions.keys()]).toEqual(["failed", "skipped", "new"]);
});
