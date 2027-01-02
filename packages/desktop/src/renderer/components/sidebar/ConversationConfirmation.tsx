import { useId, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { Archive, Trash2 } from "lucide-react";
import type { SessionSummary } from "../../../shared/contracts.js";

export type ClickOrigin = Pick<MouseEvent, "clientX" | "clientY" | "timeStamp">;

export function clickOrigin(event: MouseEvent): ClickOrigin | undefined {
  const { clientX, clientY, timeStamp } = event;
  return event.detail ? { clientX, clientY, timeStamp } : undefined;
}

export function isRepeatedClick(event: ClickOrigin & { detail: number }, origin?: ClickOrigin): boolean {
  // The click count can restart at one when the second click lands on a different element.
  return event.detail > 1 || (event.detail > 0 && !!origin && event.timeStamp - origin.timeStamp < 800 &&
    Math.abs(event.clientX - origin.clientX) < 6 && Math.abs(event.clientY - origin.clientY) < 6);
}

interface Props {
  readonly isZh: boolean;
  readonly sessions: readonly SessionSummary[];
  readonly workspace?: string;
  readonly archive?: boolean;
  readonly origin?: ClickOrigin;
  readonly blocked?: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void | Promise<void>;
}

const button = "inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-3 outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zenshi-primary/40 disabled:opacity-50";

export function ConversationConfirmation({ isZh, sessions, workspace, archive, origin, blocked, onCancel, onConfirm }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const heading = useId();
  const impact = useId();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    cancel.current?.focus();
    return () => element.close();
  }, []);
  const count = sessions.length;
  const subject = isZh ? `${count} 个会话` : `${count} conversation${count === 1 ? "" : "s"}`;
  const title = archive ? (isZh ? `归档 ${subject}？` : `Archive ${subject}?`)
    : count > 1 ? (isZh ? `永久删除 ${subject}？` : `Permanently delete ${subject}?`)
    : sessions[0]?.archived ? (isZh ? "永久删除已归档会话？" : "Permanently delete archived conversation?")
    : (isZh ? "删除会话？" : "Delete conversation?");
  const submit = async (event: MouseEvent<HTMLButtonElement>) => {
    if (busy || blocked || failed || !count || isRepeatedClick(event, origin)) return;
    setBusy(true);
    try {
      await onConfirm();
    } catch {
      setFailed(true);
      setBusy(false);
    }
  };
  return <dialog ref={dialog} data-conversation-dialog="confirm" aria-labelledby={heading} aria-describedby={impact} data-testid="conversation-confirmation"
    onKeyDown={(e) => e.stopPropagation()}
    onCancel={(e) => { e.preventDefault(); if (!busy) onCancel(); }}
    className="fixed inset-0 m-auto max-h-[85vh] w-[min(440px,94vw)] overflow-y-auto rounded-xl border border-zenshi-border-strong bg-zenshi-card p-4 text-[13px] text-zenshi-fg backdrop:bg-[var(--zenshi-scrim)]">
    <h2 id={heading} className="text-sm font-semibold">{title}</h2>
    {workspace && <p className="mt-2 break-all text-zenshi-muted" data-privacy="sensitive">{workspace}</p>}
    <ul className="my-3 max-h-[35vh] space-y-1 overflow-y-auto" data-privacy="sensitive">
      {sessions.map((s) => <li key={s.id} className="break-all font-medium">
        {isZh && s.title === "New Conversation" ? "新建对话" : s.title}
      </li>)}
    </ul>
    <p id={impact} className="text-zenshi-fg-secondary">{archive
      ? (isZh ? "会话和消息将保留，可从已归档列表还原。" : "Conversations and messages can be restored from Archived.")
      : isZh ? "所选会话及其中的所有消息将被永久删除，无法撤销。"
      : count === 1 ? "This conversation and all its messages will be permanently deleted. This can’t be undone."
      : "The selected conversations and all their messages will be permanently deleted. This can’t be undone."}</p>
    {(blocked || failed) && <p role="alert" className="mt-2 text-zenshi-danger">{isZh
      ? "会话已变更、正在使用或操作失败，请重新选择。" : "A conversation changed, is in use, or couldn’t be updated. Review your selection."}</p>}
    <div className="mt-4 flex justify-end gap-2">
      <button ref={cancel} type="button" autoFocus disabled={busy} onClick={onCancel} className={`${button} hover:bg-[var(--zenshi-hover)]`}>
        {isZh ? "取消" : "Cancel"}
      </button>
      <button type="button" disabled={busy || blocked || failed || !count} onClick={submit}
        className={`${button} ${archive ? "bg-[var(--zenshi-fill-muted)]" : "bg-[var(--zenshi-danger-soft)] text-zenshi-danger"}`}>
        {archive ? <Archive className="h-3.5 w-3.5" aria-hidden="true" /> : <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
        {archive ? (isZh ? "确认归档" : "Confirm archive") : (isZh ? "确认删除" : "Confirm deletion")}
      </button>
    </div>
  </dialog>;
}
