import { memo, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, ChevronDown, ExternalLink } from "lucide-react";
import type { ChatMessageItem } from "../../../shared/contracts.js";
import type { PeerCommand, PeerMessage, PeerStatus } from "../../../shared/peer-messages.js";
import type { PeerMailbox } from "../../lib/peer-messages.js";
import { useI18n } from "../../lib/i18n.js";

const receipts: Record<PeerStatus, [string, string]> = {
  held: ["Awaiting approval", "待确认"],
  queued: ["Queued", "已排队"],
  sending: ["Sending", "发送中"],
  delivered: ["Delivered", "已送达"],
  processing: ["Processing", "处理中"],
  completed: ["Completed", "已完成"],
  failed: ["Failed", "发送失败"],
  unconfirmed: ["Unconfirmed", "未确认送达"],
  cancelled: ["Cancelled", "已取消"],
  declined: ["Declined", "已拒绝"],
  expired: ["Expired", "已过期"],
};

const reasonLabels: Record<string, string> = {
  "Interrupted by restart": "应用重启，处理已中断。",
  "Review after restart": "应用重启后需重新确认。",
  "Review after a change of project or permissions": "项目或权限已更改，需重新确认。",
  "Conversation or engine unavailable": "会话或引擎不可用。",
  "Unable to start the recipient's turn": "接收会话未能开始处理。",
};

const button = "inline-flex h-7 shrink-0 items-center justify-center gap-1 rounded-md px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-zenshi-primary disabled:opacity-50";
export const peerButton = `${button} hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg`;
export const peerSubmit = `${button} bg-zenshi-fg text-zenshi-card hover:bg-zenshi-fg/90`;

export function PeerError({ error }: { readonly error: string }) {
  const { isZh } = useI18n();
  const code = error.match(/\bPEER_[A-Z_]+\b/)?.[0];
  return (
    <p role="alert" className="text-xs text-zenshi-danger">
      {code === "PEER_UNAVAILABLE" || error.includes("unavailable or archived")
        ? isZh ? "会话不可用" : "Conversation unavailable"
        : error.includes("Recipient declined") ? (isZh ? "对方拒绝接收此会话的消息。" : "The recipient declined messages from this conversation.")
        : error.includes("already sent") ? (isZh ? "消息已发送，请查看回执。" : "Already sent. Check the receipt.")
        : error.includes("Too many") ? (isZh ? "待处理消息过多，请稍后重试。" : "Too many pending messages. Try again later.")
        : isZh ? "操作失败，请重试" : "Couldn’t update messages. Try again."}
      {code && code !== "PEER_UNAVAILABLE" ? ` (${code})` : null}
    </p>
  );
}

export function usePeerAction(mailbox?: PeerMailbox) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function apply(command: PeerCommand) {
    if (busy || !mailbox) return false;
    setBusy(true);
    setError(undefined);
    try {
      await mailbox.run(command);
      return true;
    } catch (err) {
      setError(String(err));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { apply, busy, error };
}

export const PeerActivity = memo(function PeerActivity({ item, mailbox, onJumpSession, inline }: {
  readonly item: ChatMessageItem | PeerMessage;
  readonly inline?: boolean;
  readonly mailbox?: PeerMailbox;
  readonly onJumpSession?: (id: string) => void;
}) {
  const { isZh, locale } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const { apply, busy, error } = usePeerAction(mailbox);
  const sessionId = mailbox?.snapshot.sessionId;
  const message = "role" in item ? undefined : item;
  const incoming = !message || message.to === sessionId;
  const otherId = "role" in item ? item.peer?.from : incoming ? item.from : item.to;
  const contact = otherId && mailbox?.contacts.get(otherId);
  const name = contact ? contact.label : "role" in item ? item.peer?.title : incoming ? item.fromTitle : item.toTitle;
  const text = "role" in item ? item.content : item.text;
  const held = message?.status === "held";
  const task = message?.kind === "task";
  const waiting = incoming && mailbox?.snapshot.paused && (held || message?.status === "queued");
  const receipt = task && message.status === "delivered" ? (isZh ? "待回复" : "Awaiting reply")
    : message ? receipts[message.status][isZh ? 1 : 0] : null;
  const canReply = message && ["delivered", "processing", "completed"].includes(message.status);
  const label = incoming ? (isZh ? `来自 ${name} 的消息` : `Message from ${name}`)
    : (isZh ? `发给 ${name}` : `Messaged ${name}`);
  const Icon = incoming ? ArrowDownLeft : ArrowUpRight;
  const act = (action: "read" | "accept" | "decline" | "cancel") => {
    if (sessionId && message) void apply({ action, id: message.id, sessionId });
  };
  return (
    <div data-testid="peer-activity" data-status={message?.status} className="min-w-0 text-xs text-zenshi-muted">
      <div className="flex min-w-0 items-center gap-1">
        <button
          type="button"
          className="flex min-w-0 items-center gap-1.5 rounded-md py-1 text-left outline-none hover:text-zenshi-fg focus-visible:ring-2 focus-visible:ring-zenshi-primary"
          aria-expanded={expanded}
          onClick={() => {
            if (!expanded && incoming && message && !message.readAt && (held || canReply || message.status === "queued")) act("read");
            setExpanded(!expanded);
          }}
        >
          <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="truncate text-zenshi-fg-secondary" data-privacy="sensitive">{label}</span>
          {task && <span className="shrink-0 font-medium text-zenshi-warning">{isZh ? "任务" : "Task"}</span>}
          {message && (
            <span className={`shrink-0 ${held && incoming ? "text-zenshi-primary" : ""}`}>
              {receipt}
              {waiting && message.status === "queued" ? (isZh ? " · 已暂停" : " · Paused") : null}
              {message.readAt ? (isZh ? " · 已读" : " · Read") : null}
            </span>
          )}
          <ChevronDown className={`h-3 w-3 shrink-0 ${expanded ? "rotate-180" : ""}`} aria-hidden="true" />
        </button>
        {otherId && onJumpSession && (contact || !mailbox) ? (
          <button
            type="button" className={peerButton}
            title={isZh ? "打开会话" : "Open conversation"}
            aria-label={isZh ? `打开会话 ${name}` : `Open conversation ${name}`}
            onClick={() => onJumpSession(otherId)}
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        ) : null}
      </div>
      {expanded && (
        <div className="ml-2 space-y-1.5 border-l border-zenshi-border py-1 pl-3">
          <p className="text-xs text-zenshi-muted break-words" data-privacy="sensitive">{name}</p>
          <p className="max-h-48 overflow-auto text-[13px] leading-relaxed whitespace-pre-wrap break-words text-zenshi-fg" dir="auto" data-privacy="sensitive">{text}</p>
          {message?.reason && <p data-privacy="sensitive">{isZh ? reasonLabels[message.reason] ?? message.reason : message.reason}</p>}
          {inline && waiting && held && <p>{isZh ? "已暂停。接受后将在恢复时送达。" : "Delivery paused. If accepted, this will wait until you resume."}</p>}
          {incoming && held && !task && <p>{isZh ? "仅以只读方式接收。" : "Read-only message."}</p>}
          {incoming && held && task && <p>{isZh ? "接受后允许此会话执行任务。回复后任务才会完成。" : "Accepting allows this session to work on the task. Reply to complete it."}</p>}
          <div className="flex flex-wrap items-center gap-1">
            <time className="mr-auto tabular-nums">{new Date(item.createdAt).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" })}</time>
            {incoming && (held || message?.status === "queued") && (
              <button type="button" className={peerButton} disabled={busy} onClick={() => act("decline")}>{isZh ? "拒绝" : "Decline"}</button>
            )}
            {inline && waiting && message?.status === "queued" && mailbox && sessionId && (
              <button type="button" className={peerButton} disabled={busy} onClick={() => void apply({ sessionId, action: "resume" })}>
                {isZh ? "恢复接收" : "Resume delivery"}
              </button>
            )}
            {incoming && held && (
              <button type="button" className={peerSubmit} disabled={busy || !contact} onClick={() => act("accept")}>
                {task ? (isZh ? "接受任务" : "Accept task") : (isZh ? "接受" : "Accept")}
              </button>
            )}
            {!incoming && (held || message?.status === "queued") && (
              <button type="button" className={peerButton} disabled={busy} onClick={() => act("cancel")}>{isZh ? "取消发送" : "Cancel send"}</button>
            )}
            {incoming && canReply && contact && mailbox && sessionId && (
              <button type="button" className={peerButton} onClick={() => mailbox.open({ sessionId, to: contact.id, replyTo: message.id })}>
                {isZh ? "回复" : "Reply"}
              </button>
            )}
          </div>
          {error && <PeerError error={error} />}
        </div>
      )}
    </div>
  );
});
