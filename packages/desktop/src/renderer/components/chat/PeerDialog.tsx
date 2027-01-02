import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, Pause, Play, Send, Settings2, X } from "lucide-react";
import type { PeerCommand, PeerPolicy } from "../../../shared/peer-messages.js";
import { useI18n } from "../../lib/i18n.js";
import { preparePeerSend, type PeerMailbox, type PeerTarget } from "../../lib/peer-messages.js";
import { PeerActivity, PeerError, peerButton, peerSubmit, usePeerAction } from "./PeerActivity.js";

const field = "min-w-0 rounded-md border border-zenshi-border-strong bg-zenshi-card px-2 py-1.5 text-[13px] text-zenshi-fg outline-none focus-visible:ring-2 focus-visible:ring-zenshi-primary";

interface PeerDialogProps {
  readonly approvals?: ReactNode;
  readonly ownerLabel: string;
  readonly target: PeerTarget;
  readonly mailbox?: PeerMailbox;
  readonly error?: string;
  readonly onRetry: () => void;
  readonly onClose: () => void;
  readonly onJumpSession: (id: string) => void;
}

export default function PeerDialog({ approvals, ownerLabel, target, mailbox, error, onRetry, onClose, onJumpSession }: PeerDialogProps) {
  const { isZh } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const [page, setPage] = useState<"inbox" | "compose" | "settings">(target.to ? "compose" : "inbox");
  const [recipient, setRecipient] = useState(target.to ?? "");
  const [task, setTask] = useState(false);
  const [text, setText] = useState("");
  const retry = useRef<Extract<PeerCommand, { action: "send" }> | undefined>(undefined);
  const { apply, busy, error: actionError } = usePeerAction(mailbox);
  const { sessionId, replyTo } = target;
  const snapshot = mailbox?.snapshot;
  const contact = mailbox?.contacts.get(recipient);
  const contacts = mailbox ? [...mailbox.contacts.values()] : [];
  const original = replyTo && snapshot?.messages.find((message) =>
    message.id === replyTo && message.kind !== "reply" && message.to === sessionId && message.from === recipient
    && ["processing", "delivered", "completed"].includes(message.status),
  );
  const trusted = snapshot?.trusted.includes(recipient);
  const blocked = snapshot?.blocked.includes(recipient);
  const invalid = text.trimStart().startsWith("/");
  const canSend = contact && text.trim() && !invalid && !busy && (!replyTo || original);
  const back = () => {
    if (target.to) mailbox?.open({ sessionId });
    else setPage("inbox");
  };

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  useEffect(() => {
    if (page === "compose") input.current?.focus();
  }, [page, snapshot?.sessionId]);

  async function submit() {
    if (!canSend) return;
    retry.current = preparePeerSend({
      sessionId, to: recipient, message: text.trim(),
      kind: replyTo ? "reply" : task ? "task" : "message",
      ...(task && !replyTo ? { confirmTask: true } : {}),
      ...(replyTo ? { replyTo } : {}),
    }, retry.current);
    if (await apply(retry.current)) {
      retry.current = undefined;
      setText("");
      setTask(false);
      back();
    }
  }

  const contactPicker = (
    <select
      className={`${field} w-full`} value={recipient} disabled={busy || !!replyTo}
      aria-label={isZh ? "选择会话" : "Choose conversation"}
      onChange={(event) => setRecipient(event.target.value)} data-privacy="sensitive"
    >
      <option value="" disabled>{isZh ? "选择会话" : "Choose conversation"}</option>
      {recipient && !contact && <option value={recipient} disabled>{isZh ? "会话不可用" : "Conversation unavailable"}</option>}
      {contacts.map((peer) => (
        <option key={peer.id} value={peer.id}>
          {peer.label} · {peer.online ? (isZh ? "在线" : "Online") : (isZh ? "离线" : "Offline")}
        </option>
      ))}
    </select>
  );

  return (
    <dialog
      ref={dialog} aria-labelledby="peer-dialog-title" data-testid="peer-dialog"
      className="fixed inset-0 m-auto max-h-[85vh] w-[min(460px,94vw)] overflow-y-auto rounded-xl border border-zenshi-border-strong bg-zenshi-card p-4 text-[13px] text-zenshi-fg backdrop:bg-[var(--zenshi-scrim)]"
      style={{ boxShadow: "var(--zenshi-shadow-lg)" }}
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}
      onKeyDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        if (event.target !== event.currentTarget || busy) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose();
      }}
    >
      <header className="mb-3 flex min-w-0 items-start gap-1">
        {page !== "inbox" && mailbox && (
          <button type="button" className={peerButton} aria-label={isZh ? "返回收件箱" : "Back to inbox"} disabled={busy} onClick={back}>
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold" id="peer-dialog-title">
            {page === "inbox" ? (isZh ? "会话协作" : "Session collaboration")
              : page === "settings" ? (isZh ? "协作设置" : "Collaboration settings")
              : replyTo ? (isZh ? "回复" : "Reply") : (isZh ? "发送消息" : "Send message")}
          </h2>
          <p className="truncate text-xs text-zenshi-muted" data-privacy="sensitive">{ownerLabel}</p>
        </div>
        <button type="button" className={peerButton} disabled={busy} aria-label={isZh ? "关闭" : "Close"} onClick={onClose}>
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </header>
      {error && (
        <div className="flex items-center justify-between gap-2">
          <PeerError error={error} />
          <button type="button" className={peerButton} onClick={onRetry}>{isZh ? "重试" : "Retry"}</button>
        </div>
      )}
      {!snapshot && !error && <p role="status" className="text-xs text-zenshi-muted">{isZh ? "正在加载…" : "Loading…"}</p>}
      {approvals}
      {snapshot && page === "inbox" && (
        <>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-1">
            <button type="button" className={peerButton} disabled={busy} onClick={() => void apply({ sessionId, action: snapshot.paused ? "resume" : "pause" })}>
              {snapshot.paused ? <Play className="h-3.5 w-3.5" aria-hidden="true" /> : <Pause className="h-3.5 w-3.5" aria-hidden="true" />}
              {snapshot.paused ? (isZh ? "恢复接收" : "Resume delivery") : (isZh ? "暂停接收" : "Pause delivery")}
            </button>
            <button type="button" className={peerButton} onClick={() => setPage("settings")}>
              <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />{isZh ? "协作设置" : "Settings"}
            </button>
            <button type="button" className={peerSubmit} disabled={!contacts.length} onClick={() => setPage("compose")}>
              <Send className="h-3.5 w-3.5" aria-hidden="true" />{isZh ? "发送消息" : "Send message"}
            </button>
          </div>
          {snapshot.paused && <p className="mb-2 text-xs text-zenshi-muted">{isZh ? "已暂停。接受的消息将在恢复后送达。" : "Delivery paused. Accepted messages will wait until you resume."}</p>}
          <div aria-label={isZh ? "收件箱" : "Inbox"} className="max-h-[45vh] divide-y divide-zenshi-border overflow-auto border-t border-zenshi-border">
            {!snapshot.messages.length && <p className="py-5 text-center text-xs text-zenshi-muted">{isZh ? "暂无消息" : "No messages yet"}</p>}
            {snapshot.messages.slice().reverse().sort((a, b) =>
              Number(b.awaitingSender === true && b.status === "held") - Number(a.awaitingSender === true && a.status === "held"),
            ).map((message) => (
              <div key={message.id} className="py-1.5">
                <PeerActivity item={message} mailbox={mailbox} onJumpSession={onJumpSession} />
              </div>
            ))}
          </div>
        </>
      )}
      {snapshot && page === "settings" && (
        <div className="space-y-3">
          <label className="flex flex-wrap items-center justify-between gap-1">
            {isZh ? "接收消息" : "Incoming messages"}
            <select className={field} value={snapshot.policy} disabled={busy}
              onChange={(event) => void apply({ action: "policy", sessionId, policy: event.target.value as PeerPolicy })}>
              <option value="ask">{isZh ? "仅询问未受信任的消息" : "Ask for untrusted messages"}</option>
              <option value="accept">{isZh ? "自动接受同项目消息" : "Accept from this project"}</option>
              <option value="refuse">{isZh ? "拒绝所有消息" : "Refuse all"}</option>
            </select>
          </label>
          <p className="text-xs leading-relaxed text-zenshi-muted">
            {snapshot.projectTrusted
              ? isZh ? "此项目已受信任。同项目、权限相同的在线会话可直接接收只读消息。" : "This project is trusted. Online conversations with matching permissions can exchange read-only messages."
              : isZh ? "跨项目发送需由发送方授权。离线消息仍需确认接收。" : "The sender must approve cross-project messages. Offline delivery still needs review."}
          </p>
          <label className="flex items-center justify-between gap-3">
            {isZh ? "自动接受已授权的任务" : "Auto-accept authorized tasks"}
            <input type="checkbox" className="h-4 w-4 shrink-0 accent-zenshi-primary outline-none focus-visible:ring-2 focus-visible:ring-zenshi-primary"
              checked={snapshot.autoAcceptTasks === true} disabled={busy || snapshot.policy === "refuse"}
              onChange={(event) => void apply({ action: "autoAcceptTasks", sessionId, enabled: event.target.checked })} />
          </label>
          <p className="text-xs leading-relaxed text-zenshi-muted">
            {isZh ? "自动接收只允许任务排队。命令和文件修改仍需审批。" : "Auto-accept queues tasks. Commands and edits still require approval."}
          </p>
          <div className="space-y-1 border-t border-zenshi-border pt-3">
            <p>{isZh ? "跨项目发送授权" : "Cross-project send permissions"}</p>
            {!snapshot.grants?.length && <p className="text-xs text-zenshi-muted">{isZh ? "暂无长期授权" : "No saved permissions"}</p>}
            {snapshot.grants?.map((item) => (
              <div className="flex min-w-0 items-center gap-2 text-xs" key={item.id}>
                <span className="shrink-0 text-zenshi-muted">{item.scope === "session" ? (isZh ? "会话" : "Conversation") : (isZh ? "项目" : "Project")}</span>
                <span className="min-w-0 flex-1 truncate" data-privacy="sensitive">{item.label} · {item.targetId.slice(-6)}</span>
                <button type="button" className={peerButton} disabled={busy} onClick={() => void apply({ sessionId, action: "revoke", grantId: item.id })}>
                  {isZh ? "撤销" : "Revoke"}
                </button>
              </div>
            ))}
          </div>
          {contacts.length > 0 && (
            <div className="space-y-2 border-t border-zenshi-border pt-3">
              <p>{isZh ? "会话例外" : "Conversation exceptions"}</p>
              {contactPicker}
              {contact && (
                <div className="flex flex-wrap items-center gap-1">
                  <span className="mr-auto text-xs text-zenshi-muted">
                    {blocked ? (isZh ? "已屏蔽" : "Blocked") : trusted ? (isZh ? "已信任" : "Trusted") : (isZh ? "使用默认设置" : "Default")}
                  </span>
                  {contact.sameProject && <button type="button" className={peerButton} disabled={busy || trusted} onClick={() => void apply({ action: "trust", sessionId, peerId: recipient })}>{isZh ? "信任" : "Trust"}</button>}
                  <button type="button" className={peerButton} disabled={busy || blocked} onClick={() => void apply({ action: "block", sessionId, peerId: recipient })}>{isZh ? "屏蔽" : "Block"}</button>
                  <button type="button" className={peerButton} disabled={busy || !(blocked || trusted)} onClick={() => void apply({ action: "reset", sessionId, peerId: recipient })}>{isZh ? "重置" : "Reset"}</button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
      {snapshot && page === "compose" && (
        <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
          {contactPicker}
          {replyTo && !original && <p role="alert" className="text-xs text-zenshi-danger">{isZh ? "原消息已无法回复。" : "This message can no longer be replied to."}</p>}
          {original && <p className="truncate border-l border-zenshi-border pl-2 text-xs text-zenshi-muted" data-privacy="sensitive">{original.text}</p>}
          {contact && (!contact.online || (contact.crossProject && !replyTo)) && (
            <p className="text-xs text-zenshi-muted">
              {!contact.online ? (isZh ? "会话离线，需在桌面端确认接收。" : "Offline. Delivery needs desktop approval.")
                : (isZh ? "未授权的跨项目消息将在发送前请你确认。" : "You’ll be asked before sending to a new cross-project destination.")}
            </p>
          )}
          <textarea
            ref={input} aria-label={isZh ? "消息内容" : "Message"} data-privacy="sensitive"
            placeholder={isZh ? "输入纯文本消息…" : "Write a plain text message…"}
            maxLength={8000} rows={4} className={`${field} block max-h-48 w-full resize-y`}
            value={text} disabled={busy} onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void submit();
              }
            }}
          />
          {task && <p className="text-xs text-zenshi-muted">{isZh ? "按接收会话的权限执行。你可以在这里审批操作。" : "The recipient’s permissions apply. You can review operations here."}</p>}
          {invalid && <p role="alert" className="text-xs text-zenshi-danger">{isZh ? "消息不能以斜杠命令开头。" : "Messages can’t start with a slash command."}</p>}
          <div className="flex items-center justify-between gap-2">
            {replyTo ? <span className="text-xs text-zenshi-muted">{isZh ? "只读回复" : "Read-only reply"}</span> : (
              <select aria-label={isZh ? "消息类型" : "Message type"} className={field} value={task ? "task" : "message"} disabled={busy} onChange={(event) => setTask(event.target.value === "task")}>
                <option value="message">{isZh ? "只读消息" : "Read-only message"}</option>
                <option value="task">{isZh ? "任务（需确认执行）" : "Task (requires approval)"}</option>
              </select>
            )}
            <button type="submit" className={peerSubmit} disabled={!canSend}>{task && !replyTo ? (isZh ? "确认派发" : "Confirm task") : (isZh ? "发送" : "Send")}</button>
          </div>
        </form>
      )}
      {actionError && <PeerError error={actionError} />}
    </dialog>
  );
}
