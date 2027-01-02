import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChatMessageItem, PendingToolApprovalItem, ProjectWorkspace, SessionSummary } from "../../shared/contracts.js";
import type { PeerCommand, PeerMessage, PeerSnapshot } from "../../shared/peer-messages.js";
import type { ZenshiDesktopClient } from "./client.js";

export interface PeerTarget {
  readonly sessionId: string;
  readonly to?: string;
  readonly replyTo?: string;
}

export interface PeerRecipient {
  readonly id: string;
  readonly label: string;
  readonly sameProject: boolean;
  readonly projectId: string;
  readonly projectLabel: string;
  readonly crossProject: boolean;
  readonly online: boolean;
}

export interface PeerMailbox {
  readonly snapshot: PeerSnapshot;
  readonly contacts: ReadonlyMap<string, PeerRecipient>;
  readonly open: (target: PeerTarget) => void;
  readonly run: (command: PeerCommand) => Promise<void>;
}

export function peerSessionLabel(session: SessionSummary, projects: readonly ProjectWorkspace[]): string {
  const project = projects.find((item) => item.id === session.projectId)?.name
    || session.cwd.split(/[\\/]/).filter(Boolean).at(-1);
  return [session.title, project, session.id.slice(-6)].filter(Boolean).join(" · ");
}

export function peerDirectory(
  snapshot: PeerSnapshot,
  sessions: readonly SessionSummary[],
  projects: readonly ProjectWorkspace[],
): ReadonlyMap<string, PeerRecipient> {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const owner = byId.get(snapshot.sessionId);
  const contacts = new Map<string, PeerRecipient>();
  for (const contact of snapshot.contacts) {
    const session = byId.get(contact.id);
    if (!session || session.archived || session.id === snapshot.sessionId) continue;
    contacts.set(session.id, {
      id: session.id,
      label: peerSessionLabel(session, projects),
      sameProject: Boolean(owner?.projectId && owner.projectId === session.projectId),
      projectId: session.projectId,
      projectLabel: contact.project,
      crossProject: owner?.projectId !== session.projectId,
      online: contact.online,
    });
  }
  return contacts;
}

type PeerSend = Extract<PeerCommand, { action: "send" }>;

export function preparePeerSend(input: Omit<PeerSend, "action" | "requestId">, retry?: PeerSend): PeerSend {
  if (retry && retry.sessionId === input.sessionId && retry.to === input.to && retry.kind === input.kind
      && retry.message === input.message && retry.replyTo === input.replyTo && retry.confirmTask === input.confirmTask) return retry;
  return { ...input, action: "send", requestId: crypto.randomUUID() };
}

// Match persisted system entries by peer id. Receipts without transcript entries
// (including held requests and sent messages) keep their place in time.
export function peerTimeline(
  chat: readonly ChatMessageItem[],
  snapshot?: PeerSnapshot,
): readonly (ChatMessageItem | PeerMessage)[] {
  if (!snapshot?.messages.length) return chat;
  const byId = new Map(snapshot.messages.map((message) => [message.id, message]));
  const persisted = new Set(chat.flatMap((item) => item.peer ? [item.peer.id] : []));
  const other = snapshot.messages.filter((item) => !persisted.has(item.id));
  const rows: (ChatMessageItem | PeerMessage)[] = [];
  let i = 0;
  for (const item of chat) {
    while (other[i] && other[i]!.createdAt <= item.createdAt) rows.push(other[i++]!);
    const match = item.peer && byId.get(item.peer.id);
    rows.push(match && match.text !== item.content ? { ...match, text: item.content } : match ?? item);
  }
  return rows.concat(other.slice(i));
}

/** Pick a single visible surface for each host-owned approval, even with both sessions side by side. */
export function approvalLocation(item: PendingToolApprovalItem, activeId: string | null, splitId?: string, inboxId?: string): "main" | "split" | "inbox" | undefined {
  const sender = item.peerTask?.senderId;
  if (sender && inboxId && (inboxId === sender || inboxId === item.sessionId)) return "inbox";
  if (activeId === item.sessionId || (sender && sender === activeId)) return "main";
  if (splitId === item.sessionId || (sender && splitId === sender)) return "split";
  if (!sender && !activeId) return "main";
  return undefined;
}

export function hasActivePeerTurn(snapshot: PeerSnapshot | undefined, sessionId: string | null): boolean {
  return Boolean(snapshot && snapshot.sessionId === sessionId && snapshot.messages.some((message) =>
    message.to === sessionId && (message.status === "sending" || message.status === "processing"),
  ));
}

export function usePeerMailbox(
  client: ZenshiDesktopClient,
  activeId: string | null,
  sessions: readonly SessionSummary[],
  projects: readonly ProjectWorkspace[],
) {
  const [target, setTarget] = useState<PeerTarget | null>(null);
  const [latest, setLatest] = useState<PeerSnapshot>();
  const [loadError, setLoadError] = useState<string>();
  const owner = target && sessions.find((s) => s.id === target.sessionId && !s.archived);
  const active = sessions.find((s) => s.id === activeId && !s.archived);
  const sessionId = owner?.id ?? active?.id ?? sessions.find((s) => !s.archived)?.id;
  const isOpen = target !== null;
  const sequence = useRef(0);
  const prompted = useRef(new Set<string>());
  const run = useCallback(async (command: PeerCommand) => {
    const request = ++sequence.current;
    const result = await client.invoke("peer.manage", command);
    if (result?.sessionId !== command.sessionId) throw new Error("PEER_UNAVAILABLE");
    if (request !== sequence.current) return;
    setLatest(result);
    setLoadError(undefined);
  }, [client]);
  const refresh = useCallback(() => {
    if (!sessionId) return;
    const load = run({ action: "list", sessionId });
    const request = sequence.current;
    void load.catch((error: unknown) => {
      if (sequence.current === request) setLoadError(String(error));
    });
  }, [run, sessionId]);

  useEffect(() => {
    // A background agent must never open a prompt over an unrelated conversation.
    if (!latest || latest.sessionId !== activeId) return;
    const drafts = latest.messages.filter((m) => m.from === activeId && m.awaitingSender && m.status === "held");
    if (drafts.some((m) => !prompted.current.has(m.id))) {
      if (!isOpen) setTarget({ sessionId: latest.sessionId });
      for (const m of drafts) prompted.current.add(m.id);
    }
  }, [latest, activeId, isOpen]);
  useEffect(() => {
    if (target && !owner) setTarget(null);
  }, [target, owner]);
  useEffect(() => {
    if (!sessionId) {
      setLatest(undefined);
      return;
    }
    setLoadError(undefined);
    // The snapshot also owns sidebar counts for sessions outside the open chat.
    const unsubscribe = client.on("peer:changed", refresh);
    const unsubscribeSettings = client.on("settings:updated", refresh);
    refresh();
    return () => {
      ++sequence.current;
      unsubscribe();
      unsubscribeSettings();
    };
  }, [client, sessionId, refresh, isOpen]);

  const mailbox = useMemo<PeerMailbox | undefined>(() => {
    if (!latest || latest.sessionId !== sessionId) return;
    return { snapshot: latest, contacts: peerDirectory(latest, sessions, projects), open: setTarget, run };
  }, [latest, sessionId, sessions, projects, run]);
  return {
    target, owner, open: setTarget, mailbox, pending: latest?.pendingBySession,
    loadError, refresh,
  };
}
