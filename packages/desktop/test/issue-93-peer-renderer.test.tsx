import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ChatCanvas } from "../src/renderer/components/chat/ChatCanvas.js";
import PeerDialog from "../src/renderer/components/chat/PeerDialog.js";
import { Composer, draftHoldReason } from "../src/renderer/components/composer/Composer.js";
import { Sidebar } from "../src/renderer/components/sidebar/Sidebar.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import { hasActivePeerTurn, peerDirectory, peerTimeline, preparePeerSend } from "../src/renderer/lib/peer-messages.js";
import type { ChatMessageItem, SessionSummary } from "../src/shared/contracts.js";
import type { PeerMessage, PeerSnapshot } from "../src/shared/peer-messages.js";

const noop = () => {};
const projects = [{ id: "p", name: "Project", path: "D:/workspace", worktrees: [], lastOpenedAt: 0 }];
function session(id: string, projectId = "p", archived = false): SessionSummary {
  return {
    id, title: "Review", projectId, archived, cwd: `D:/${projectId}`, status: "idle", model: "model",
    groupId: "group", reasoningEffort: "medium", updatedAt: 1, unreadCount: 0, messageCount: 0,
    leafId: null, branchCount: 1, contextUsedTokens: 0, contextWindowTokens: 0, cacheHitRatePct: 0,
    estimatedCostUsd: 0,
  };
}
const owner = session("owner");
const sessions = [owner, session("peer01"), session("peer02"), session("other", "q"), session("old", "p", true)];
const held: PeerMessage = {
  id: "request", from: "peer01", to: owner.id, kind: "task", fromTitle: "Review", toTitle: owner.title,
  text: "<img src=x> [request](file:///private)", status: "held", createdAt: 1, updatedAt: 1,
};
const sent: PeerMessage = {
  ...held, from: owner.id, to: "peer02", kind: "message", id: "sent", createdAt: 3, status: "queued",
};
const delivered: PeerMessage = { ...held, id: "delivered", kind: "message", status: "delivered", createdAt: 5 };
const snapshot: PeerSnapshot = {
  sessionId: owner.id, messages: [held, sent, delivered], policy: "ask", trusted: [], blocked: [], paused: true,
  pendingBySession: { owner: 2, peer02: 1, old: 1 },
  contacts: sessions.map((s) => ({ ...s, project: s.projectId, online: s.id !== "peer02", permission: "request-review" })),
};
const mailbox = { snapshot, contacts: peerDirectory(snapshot, sessions, projects), run: vi.fn(), open: vi.fn() };
const chat: ChatMessageItem[] = [
  { id: "question", role: "user", content: "First question", parentId: null, createdAt: 2 },
  { id: "system", role: "system", content: "Stored body", parentId: null, createdAt: 5,
    peer: { id: delivered.id, from: held.from, title: held.fromTitle } },
];

describe("#93 conversation messages in the desktop renderer", () => {
  it("identifies same-name sessions, preserves offline targets and scopes trust to a non-empty project", () => {
    expect([...mailbox.contacts.keys()]).toEqual(["peer01", "peer02", "other"]);
    expect(mailbox.contacts.get("peer01")).toMatchObject({ sameProject: true, label: "Review · Project · peer01" });
    expect(mailbox.contacts.get("peer02")).toMatchObject({ online: false, label: "Review · Project · peer02" });
    expect(mailbox.contacts.get("other")?.sameProject).toBe(false);
    const unscoped = peerDirectory(snapshot, [session("owner", ""), session("peer01", "")], []);
    expect(unscoped.get("peer01")?.sameProject).toBe(false);
  });

  it("merges chronological receipts with saved system rows without duplicating received messages", () => {
    const rows = peerTimeline(chat, snapshot);
    expect(rows.map((row) => row.id)).toEqual(["request", "question", "sent", "delivered"]);
    expect(rows[3]).toMatchObject({ text: "Stored body", status: "delivered" });
    expect(peerTimeline(chat)).toBe(chat);
  });

  it("renders held and outgoing receipts in an otherwise empty chat without reading or interpreting the text", () => {
    const html = renderToStaticMarkup(
      <ChatCanvas
        session={{ summary: owner, messages: [], branches: [], queuedTurns: [] }}
        peerMailbox={mailbox} onJumpSession={noop} conversationWidth="full" savedScrollTop={0}
        onScrollPositionChange={noop} onForkMessage={noop} onOpenArtifact={noop}
        onCancelQueued={noop} onReorderQueued={noop} onQuickPrompt={noop}
      />,
    );
    expect(html).toContain("Message from Review · Project · peer01");
    expect(html).toContain("Messaged Review · Project · peer02");
    expect(html).toContain("Awaiting approval");
    expect(html).toContain("Queued");
    expect(html).toContain("Open conversation Review");
    expect(html).not.toContain("file:///private");
    expect(mailbox.run).not.toHaveBeenCalled();
  });

  it("retains pending badges on inactive empty sessions even without an active conversation", () => {
    const html = renderToStaticMarkup(
      <Sidebar open widthPx={260} projects={projects} activeProjectId="p" sessions={sessions}
        activeSessionId={null} activeSection="chat" activeRoutingGroupLabel="group" scheduledTasksCount={0}
        enabledPluginsCount={0} threadDraftIds={new Set()} peerPending={snapshot.pendingBySession}
        onOpenPeer={noop} onNewConversation={noop} onSelectProject={noop} onOpenProjectPath={noop}
        onSelectSession={noop} onSelectSection={noop} onOpenSettingsTab={noop} />,
    );
    expect(html.match(/data-testid="peer-inbox-count"/g)).toHaveLength(2);
    expect(html).toContain("2 pending messages in Review");
    expect(html).toContain('draggable="true"');
  });

  it("blocks submission only for an incoming live peer turn in the current session", () => {
    const live = { ...snapshot, messages: [{ ...held, status: "processing" as const }] };
    expect(hasActivePeerTurn(live, owner.id)).toBe(true);
    expect(hasActivePeerTurn(live, "peer01")).toBe(false);
    expect(hasActivePeerTurn(snapshot, owner.id)).toBe(false);
    expect(hasActivePeerTurn({ ...snapshot, messages: [{ ...sent, status: "sending" }] }, owner.id)).toBe(false);
    expect(hasActivePeerTurn({ ...snapshot, messages: [{ ...held, status: "sending" }] }, owner.id)).toBe(true);
    expect(draftHoldReason(false, false, false)).toBeNull();
    expect(draftHoldReason(true, false, false)).toContain("draft");
    expect(draftHoldReason(false, true, true)).toContain("草稿");
  });

  it("keeps Stop and the editable draft while waiting or processing a peer message, preserving normal steering", () => {
    function render(status: SessionSummary["status"], peerTurnActive = false) {
      return renderToStaticMarkup(
        <Composer session={{ ...owner, status }} sessions={sessions} terminals={[]} conversationWidth="full"
          draftText="save this" attachments={[]} slashCommands={[]} contextCandidates={[]} routingGroups={[]} activeGroupId="group"
          reasoningEffort="medium" isStreaming={status === "working"} peerTurnActive={peerTurnActive} midTurnMode="steer"
          onDraftChange={noop} onAttachmentsChange={noop} onMidTurnModeChange={noop} onQueryMentions={noop}
          onSubmit={noop} onAbort={noop} onChangeGroup={noop} onChangeReasoningEffort={noop} onOpenRoutingSettings={noop} />,
      );
    }
    for (const html of [render("waiting"), render("working", true)]) {
      expect(html).toContain('data-testid="composer-stop-button"');
      expect(html).toContain("Draft your next message");
      expect(html).toContain("save this</textarea>");
      expect(html).not.toMatch(/<textarea[^>]+(?:disabled|readOnly)/);
      expect(html).not.toContain('aria-label="Send now"');
      expect(html).not.toContain('data-testid="composer-send-button"');
    }
    expect(render("working")).toContain('aria-label="Send now"');
    expect(render("idle")).toContain('data-testid="composer-send-button"');
  });

  it("keeps context insertion available and only adds separate send actions for valid peers", () => {
    const html = renderToStaticMarkup(
      <Composer session={owner} sessions={sessions} projects={projects} terminals={[]} conversationWidth="full"
        draftText="@" attachments={[]} slashCommands={[]} contextCandidates={[]} routingGroups={[]} activeGroupId="group"
        reasoningEffort="medium" isStreaming={false} midTurnMode="steer" onDraftChange={noop} onAttachmentsChange={noop}
        onMidTurnModeChange={noop} onQueryMentions={noop} onSubmit={noop} onAbort={noop} onChangeGroup={noop}
        onChangeReasoningEffort={noop} onOpenRoutingSettings={noop} onOpenPeer={noop} />,
    );
    expect(html.match(/data-testid="mention-send-message"/g)).toHaveLength(3);
    expect(html.match(/role="option"/g)?.length).toBeGreaterThanOrEqual(4);
    expect(html).toContain("Project · peer01");
    expect(html).toContain("Project · peer02");
  });

  it("shows paused status, distinct task consent and a locked reply recipient in both languages", () => {
    const props = { ownerLabel: "Review", mailbox, onRetry: noop, onJumpSession: noop, onClose: noop };
    const inbox = renderToStaticMarkup(<PeerDialog {...props} target={{ sessionId: owner.id }} />);
    expect(inbox).toContain("Resume delivery");
    expect(inbox).toContain("Delivery paused");
    const compose = renderToStaticMarkup(
      <I18nProvider mode="zh-CN"><PeerDialog {...props} target={{ sessionId: owner.id, to: "peer02" }} /></I18nProvider>,
    );
    expect(compose).toContain("任务（需确认执行）");
    expect(compose).toContain("会话离线");
    expect(compose).toContain("只读消息");
    const reply = renderToStaticMarkup(
      <PeerDialog {...props} target={{ sessionId: owner.id, to: "peer01", replyTo: delivered.id }} />,
    );
    expect(reply).toMatch(/<select[^>]+disabled/);
    expect(reply).toContain("Read-only reply");
    expect(reply).toContain("&lt;img src=x&gt;");
    expect(reply).not.toContain("<img");
  });

  it("prevents stale or mismatched replies from disclosing an unrelated message", () => {
    const html = renderToStaticMarkup(
      <PeerDialog ownerLabel="Review" mailbox={mailbox} onRetry={noop} onClose={noop} onJumpSession={noop}
        target={{ sessionId: owner.id, to: "peer02", replyTo: delivered.id }} />,
    );
    expect(html).toContain("This message can no longer be replied to.");
    expect(html).not.toContain("file:///private");
    expect(html).toMatch(/<button type="submit"[^>]+disabled/);
  });

  it("reuses the exact request on retry and creates a fresh ID on any message or recipient change", () => {
    const input = { sessionId: owner.id, to: "peer01", kind: "reply" as const, replyTo: "thread1", message: "OK" };
    const sent = preparePeerSend(input);
    expect(preparePeerSend(input, sent)).toBe(sent);
    for (const update of [{ to: "peer02" }, { message: "Done" }, { replyTo: "thread2" }, { sessionId: "other" }]) {
      expect(preparePeerSend({ ...input, ...update }, sent).requestId).not.toBe(sent.requestId);
    }
  });
});
