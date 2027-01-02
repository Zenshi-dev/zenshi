import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ArchiveDialog } from "../src/renderer/components/sidebar/ArchiveManager.js";
import { Sidebar } from "../src/renderer/components/sidebar/Sidebar.js";
import { createDesktopClient } from "../src/renderer/lib/client.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import { conversationSelectable, manageConversations, sameConversation, type ConversationBatch } from "../src/shared/archive-deletion.js";
import { isPristineBlank, isSidebarBlank } from "../src/shared/blank-session.js";
import type { SessionSummary, SessionDetail } from "../src/shared/contracts.js";

function row(id: string, patch: Partial<SessionSummary> = {}): SessionSummary {
  return { id, title: "New Conversation", cwd: "/work", projectId: "p", status: "idle", groupId: "group/base",
    groupSource: "inherited", model: "group/base", reasoningEffort: "medium", unreadCount: 0, branchCount: 1,
    messageCount: 0, updatedAt: 42, leafId: null, contextUsedTokens: 0, cacheHitRatePct: 0, contextWindowTokens: 1000,
    estimatedCostUsd: 0, ...patch };
}
function detail(summary: SessionSummary): SessionDetail {
  return { summary, messages: [], queuedTurns: [], branches: [{ branchId: "main", leafId: "root", messageCount: 0, updatedAt: 42 }] };
}
function batch(selected: readonly SessionSummary[], params: Partial<ConversationBatch> = {}): ConversationBatch {
  return { action: "delete", archived: false, emptyOnly: false, projectId: selected[0]?.projectId ?? "p", cwd: selected[0]?.cwd ?? "/work", selected, ...params };
}
const noop = () => {};

afterEach(() => vi.unstubAllGlobals());

describe("#157 empty conversation visibility and management", () => {
  it("recognizes restored default groups and old root markers only for display", () => {
    for (const legacy of [row("old", { groupSource: "session" }), row("root", { leafId: "root" }),
      row("locale", { title: "新建对话" }), row("absent", { contextUsedTokens: undefined })]) {
      expect(isSidebarBlank(legacy, "group/base")).toBe(true);
      expect(isPristineBlank(legacy)).toBe(false);
      expect(conversationSelectable(legacy, false, true)).toBe(false);
    }
    for (const patch of [{ title: "Named" }, { status: "working" }, { status: "waiting" }, { status: "done" },
      { status: "error" }, { pinned: true }, { archived: true }, { unreadCount: 2 }, { hasSessionActivity: true },
      { lastPromptAt: 1 }, { messageCount: 1 }, { branchCount: 2 }, { leafId: "tip" }, { estimatedCostUsd: 1 },
      { contextUsedTokens: 1 }, { subagentModel: "special" }, { groupId: "group/custom", groupSource: "session" },
      { groupId: "model/custom", groupSource: "session" }] as Partial<SessionSummary>[]) {
      expect(isSidebarBlank(row("keep", patch), "group/base")).toBe(false);
    }
  });

  it.each([false, true])("#203 selects four restored default blanks without enabling their automatic reuse (archived=%s)", (archived) => {
    const legacy = [row("one", { groupSource: "session" }), row("two", { leafId: "root" }),
      row("three", { title: "新建对话" }), row("four", { contextUsedTokens: undefined })]
      .map((s) => ({ ...s, archived }));
    const keep = [row("draft"), row("route", { groupSource: "session", groupId: "group/custom" }),
      row("waiting", { status: "waiting" }), row("history", { hasSessionActivity: true }), row("pinned", { pinned: true })]
      .map((s) => ({ ...s, archived }));
    for (const s of legacy) {
      expect(conversationSelectable(s, archived, true, "group/base")).toBe(true);
      expect(isPristineBlank({ ...s, archived: false })).toBe(false);
    }
    const selected = [...legacy, ...keep];
    const records = new Map(selected.map((s) => [s.id, detail(s)]));
    const remove = vi.fn(() => true);
    const result = manageConversations(batch(selected, { archived, emptyOnly: true }), records, new Set(["draft"]),
      remove, () => false, "group/base");
    expect(result.deleted).toEqual(["one", "two", "three", "four"]);
    expect(remove).toHaveBeenCalledTimes(4);
  });

  it("hides only unprotected placeholders and exposes the manager with no archives", () => {
    const sessions = ["legacy", "active", "split", "draft", "file", "request", "incoming", "goal", "queued"]
      .map((id) => row(id, { groupSource: "session", hasSessionActivity: id === "queued" }));
    const onManage = vi.fn();
    const render = () => renderToStaticMarkup(<I18nProvider mode="en-US"><Sidebar open widthPx={244}
      activeSessionId="active" splitSessionId="split" activeProjectId="p" projects={[]} sessions={sessions}
      threadDraftIds={new Set(["draft", "file"])} protectedSessionIds={new Set(["request", "goal"])}
      peerPending={{ incoming: 1 }} activeSection="plugins" inheritedGroupId={() => "group/base"}
      activeRoutingGroupLabel="" scheduledTasksCount={0} enabledPluginsCount={0} onNewConversation={noop}
      onSelectProject={noop} onOpenProjectPath={noop} onSelectSession={noop} onSelectSection={noop}
      onOpenSettingsTab={noop} onManageConversations={onManage} /></I18nProvider>);
    const html = render();
    expect(html).toContain("Manage Conversations");
    expect(html.match(/data-testid="conversation-kebab"/g)).toHaveLength(8);
    vi.stubGlobal("window", { localStorage: { getItem: () => JSON.stringify({ showEmpty: true }) } });
    expect(render().match(/data-testid="conversation-kebab"/g)).toHaveLength(9);
    expect(onManage).not.toHaveBeenCalled();
  });

  it("offers both actions, never preselects, and scopes by project and directory", () => {
    const sessions = [row("open"), row("ordinary", { title: "Ordinary", messageCount: 3 }), row("empty"),
      row("off", { title: "Off scope", cwd: "/else" }), row("other", { title: "Different project", projectId: "q" }),
      row("archive", { title: "Old archive", archived: true }), row("draft"), row("split"), row("approval"), row("pin", { pinned: true })];
    const onDelete = vi.fn();
    const html = renderToStaticMarkup(<ArchiveDialog sessions={sessions} initialArchived={false} activeSessionId="open"
      activeProjectId="p" projects={[]} draftIds={new Set(["draft"])} splitSessionId="split" protectedIds={new Set(["approval"])}
      isZh={false} close={noop} onDelete={onDelete} />);
    expect(html).toContain("Select all (2)");
    for (const text of ["Ordinary", "Draft", "Protected", "Empty only"]) expect(html).toContain(text);
    expect(html).not.toMatch(/conversation-bulk-(archive|delete)|Delete \(0\)|Archive \(0\)|zenshi-danger/);
    for (const text of ["Off scope", "Different project", "Old archive"]) expect(html).not.toContain(text);
    expect(onDelete).not.toHaveBeenCalled();
  });

  it.each([false, true])("groups isolated Scratch children only under their own root (archived %s)", (archived) => {
    const child = (id: string, root: string) => row(id, { title: id, projectId: "", cwd: `${root}/${id}`,
      scratch: { root, cwd: `${root}/${id}` }, archived });
    const items = [child("one", "/drafts"), child("two", "/drafts"), child("other-root", "/other"),
      { ...child("explicit", "/drafts"), cwd: "/explicit" }, { ...child("project", "/drafts"), projectId: "p" }];
    const html = renderToStaticMarkup(<ArchiveDialog sessions={items} initialArchived={archived} activeSessionId="one"
      activeProjectId={null} projects={[]} draftIds={new Set()} isZh={false} close={noop} onDelete={vi.fn()} />);
    expect(html).toContain("Select all (1)");
    expect(html).toContain(">two<");
    expect(html).not.toContain(">other-root<");
    const records = new Map(items.map((s) => [s.id, detail(s)]));
    const selected = batch(items, { archived, scratchRoot: "/drafts" });
    expect(manageConversations(selected, records, new Set(), () => true, () => false).deleted).toEqual(["one", "two"]);
    expect(manageConversations({ ...selected, scratchRoot: "/other" }, records, new Set(), () => true, () => false).deleted).toEqual([]);
  });

  it("commits only exact snapshots and skips changed, protected, moved and newly added rows", () => {
    const valid = row("same", { title: "Named", messageCount: 4 });
    const changes: Partial<SessionSummary>[] = [{ title: "new" }, { archived: true }, { pinned: true }, { updatedAt: 43 },
      { unreadCount: 1 }, { messageCount: 4 }, { groupSource: "session" }, { status: "working" }, { cwd: "/else" }, { projectId: "q" }];
    const selected = [valid, valid, row("protected"), row("gone"), ...changes.map((_, i) => row(String(i)))];
    const records = new Map([valid, row("protected"), row("new"), ...changes.map((p, i) => row(String(i), p))].map((s) => [s.id, detail(s)]));
    const remove = vi.fn(() => true);
    const archive = vi.fn(() => true);
    expect(manageConversations(batch(selected, { action: "archive" }), records, new Set(["protected"]), remove, archive))
      .toEqual({ deleted: [], archived: ["same"] });
    expect(archive.mock.calls).toEqual([["same"]]);
    expect(remove).not.toHaveBeenCalled();
    expect(manageConversations(batch(selected), records, new Set(["protected"]), remove, archive).deleted).toEqual(["same"]);
    expect(remove.mock.calls).toEqual([["same"]]);
    const scratch = row("scratch", { scratch: { root: "/scratch", cwd: "/work" } });
    expect(sameConversation(structuredClone(scratch), scratch)).toBe(true);
    expect(sameConversation({ ...scratch, scratch: { root: "/else", cwd: "/work" } }, scratch)).toBe(false);
  });

  it.each([false, true])("rechecks queue, branches, history and busy records in empty-only mode (archived %s)", (archived) => {
    const sessions = new Map<string, SessionDetail>();
    const selected = [row("empty"), row("named", { title: "Custom" }), row("route", { groupSource: "session" }),
      row("rollback", { lastPromptAt: 2 }), ...["peer", "goal", "queued", "branch", "assistant", "running", "compact", "message"].map((id) => row(id))]
      .map((s) => ({ ...s, archived }));
    const state: Record<string, object> = { peer: { hasPeerHistory: true }, goal: { activeGoal: true }, queued: { queuedTurns: [{ id: "turn" }] },
      branch: { branches: [{ branchId: "fork" }] }, assistant: { activeAssistantMsgId: "msg" }, running: { activeRunToken: "run" },
      compact: { compacting: true }, message: { messages: [{ id: "history" }] } };
    for (const s of selected) sessions.set(s.id, { ...detail(s), ...state[s.id] });
    const remove = vi.fn(() => true);
    expect(manageConversations(batch(selected, { archived, emptyOnly: true }), sessions, new Set(), remove, vi.fn()).deleted).toEqual(["empty"]);
    expect(remove.mock.calls).toEqual([["empty"]]);
  });

  it("archives, restores, skips a stale archive and deletes only an explicitly confirmed preview row", async () => {
    const client = createDesktopClient();
    try {
      const { summary } = await client.invoke("session.create", { projectId: "proj-zenshi", cwd: "/work", title: "Review" });
      const result = await client.invoke("session.manage", batch([summary], { action: "archive" }));
      expect(result.archived).toEqual([summary.id]);
      const archived = (await client.invoke("session.get", { sessionId: summary.id })).summary;
      const deletion = batch([archived], { archived: true });
      await client.invoke("session.toggleArchive", { sessionId: summary.id, archived: false });
      expect((await client.invoke("session.manage", deletion)).deleted).toEqual([]);
      const current = await client.invoke("session.toggleArchive", { sessionId: summary.id, archived: true });
      expect((await client.invoke("session.manage", batch([current], { archived: true }))).deleted).toEqual([summary.id]);
      expect((await client.invoke("session.list", {})).some((s) => s.id === summary.id)).toBe(false);
    } finally { client.dispose(); }
  });
});
