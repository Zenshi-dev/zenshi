import { useId, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { Archive, ListChecks, Trash2 } from "lucide-react";
import type { ProjectWorkspace, SessionCompactionStatus, SessionSummary } from "../../../shared/contracts.js";
import { conversationSelectable, managedScratchRoot, sameConversation, type ConversationBatch, type ConversationBatchResult } from "../../../shared/archive-deletion.js";
import { clickOrigin, ConversationConfirmation, type ClickOrigin } from "./ConversationConfirmation.js";

export type ManageConversations = (request: ConversationBatch) => Promise<ConversationBatchResult>;
interface Props {
  readonly sessions: readonly SessionSummary[];
  readonly projects: readonly ProjectWorkspace[];
  readonly activeProjectId: string | null;
  readonly activeSessionId: string | null;
  readonly splitSessionId?: string | null;
  readonly draftIds: ReadonlySet<string>;
  readonly compaction?: Readonly<Record<string, SessionCompactionStatus>>;
  readonly isZh: boolean;
  readonly initialArchived?: boolean;
  readonly protectedIds?: ReadonlySet<string>;
  readonly inheritedGroupId?: (projectId: string) => string | undefined;
  readonly onDelete: ManageConversations;
}

const focus = "outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zenshi-primary/40";
const button = `inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-3 disabled:opacity-50 ${focus}`;
const selectionAction = `inline-flex size-8 items-center justify-center text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg active:bg-[var(--zenshi-fill-muted)] first:rounded-s-lg last:rounded-e-lg focus-visible:z-10 ${focus}`;
const scopeKey = (s: SessionSummary) => {
  const root = managedScratchRoot(s);
  return root ? JSON.stringify(["scratch", root]) : JSON.stringify(["workspace", s.projectId, s.cwd]);
};

export function ArchiveManager(props: Props) {
  const [open, setOpen] = useState(false);
  const label = props.initialArchived ? (props.isZh ? "批量删除已归档会话" : "Delete archived conversations in bulk")
    : (props.isZh ? "管理会话" : "Manage Conversations");
  return <>
    <button type="button" aria-label={label} title={label} aria-haspopup="dialog" onClick={() => setOpen(true)}
      className={`${props.initialArchived ? "inline-flex h-6 gap-1 rounded-md px-1.5" : "flex min-h-9 w-full gap-2 rounded-lg px-2.5 text-sm"} items-center hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg ${focus}`}>
      <ListChecks className="h-4 w-4 shrink-0 text-zenshi-fg-secondary" aria-hidden="true" />
      <span className="truncate">{props.initialArchived ? (props.isZh ? "选择" : "Select") : label}</span>
    </button>
    {open && <ArchiveDialog {...props} initialArchived={!!props.initialArchived} close={() => setOpen(false)} />}
  </>;
}

export function ArchiveDialog(props: Props & { readonly close: () => void }) {
  const { sessions, projects, activeProjectId, isZh, close } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [archived, setArchived] = useState(props.initialArchived ?? true);
  const [scope, setScope] = useState(() => {
    const projectPath = projects.find((p) => p.id === activeProjectId)?.path;
    const matching = sessions.filter((s) => s.projectId === (activeProjectId ?? ""));
    const active = matching.find((s) => s.id === props.activeSessionId);
    const initial = active ?? matching.find((s) => s.cwd === projectPath);
    if (initial) return scopeKey(initial);
    const choices = new Set((matching.length ? matching : sessions).map(scopeKey));
    return choices.size === 1 ? [...choices][0]! : "";
  });
  const [emptyOnly, setEmptyOnly] = useState(false);
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [confirmation, setConfirmation] = useState<{ request: ConversationBatch; origin?: ClickOrigin } | null>(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  const labels = new Map<string, string>();
  const projectNames = new Map(projects.map((p) => [p.id, p.name]));
  for (const s of sessions) {
    const name = projectNames.get(s.projectId) || s.projectId || (isZh ? "未分配项目" : "No project");
    const directory = managedScratchRoot(s) ?? s.cwd;
    labels.set(scopeKey(s), directory ? `${name} · ${directory}` : name);
  }
  const matches = sessions.filter((s) => scopeKey(s) === scope && Boolean(s.archived) === archived &&
    (!emptyOnly || s.messageCount === 0));
  const eligible = new Set(matches.filter((s) => conversationSelectable(s, archived, emptyOnly, props.inheritedGroupId?.(s.projectId)) &&
    !props.protectedIds?.has(s.id) && s.id !== props.activeSessionId && s.id !== props.splitSessionId && !props.draftIds.has(s.id) &&
    props.compaction?.[s.id]?.phase !== "running").map((s) => s.id));
  const selected = matches.filter((s) => eligible.has(s.id) && checked.has(s.id));
  const count = selected.length;
  const all = count > 0 && count === eligible.size;
  const archiveLabel = isZh ? "归档" : "Archive";
  const deleteLabel = isZh ? "删除" : "Delete";
  const selectAll = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = count > 0 && !all;
  }, [all, count]);
  const review = (action: ConversationBatch["action"], event: MouseEvent) => {
    if (!selected[0]) return;
    const { projectId, cwd } = selected[0];
    setConfirmation({ origin: clickOrigin(event), request: { projectId, cwd, archived, emptyOnly, action,
      scratchRoot: managedScratchRoot(selected[0]), selected: structuredClone(selected) } });
  };
  const current = new Map(selected.map((s) => [s.id, s]));

  return <><dialog ref={dialog} data-conversation-dialog="manage" aria-labelledby={heading} onKeyDown={(e) => e.stopPropagation()}
    onCancel={(e) => { e.preventDefault(); close(); }}
    className="fixed inset-0 m-auto max-h-[min(85vh,calc(100vh-4rem))] w-[min(440px,94vw)] flex-col overflow-hidden rounded-xl border border-zenshi-border-strong bg-zenshi-card p-4 text-[13px] text-zenshi-fg backdrop:bg-[var(--zenshi-scrim)] open:flex">
    <h2 id={heading} className="mb-3 text-sm font-semibold">{isZh ? "管理会话" : "Manage Conversations"}</h2>
    <div className="flex min-h-0 flex-col gap-1 overflow-y-auto overscroll-contain">
      <select aria-label={isZh ? "工作区" : "Workspace"} data-privacy="sensitive" value={scope}
        className={`h-8 w-full shrink-0 truncate rounded-lg border border-zenshi-border bg-zenshi-card px-2 ${focus}`}
        onChange={(e) => { setScope(e.target.value); setChecked(new Set()); }}>
        {!labels.has(scope) && <option value={scope} disabled>{isZh ? "请选择工作区" : "Choose a workspace"}</option>}
        {[...labels].map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </select>
      <div className="mt-2 flex gap-1" role="group" aria-label={isZh ? "会话列表" : "Conversation list"}>
        {[false, true].map((value) => <button key={String(value)} type="button" aria-pressed={archived === value}
          onClick={() => { setArchived(value); setChecked(new Set()); }}
          className={`${button} flex-1 hover:bg-[var(--zenshi-hover)] aria-pressed:bg-[var(--zenshi-fill-muted)]`}>
          {value ? (isZh ? "已归档" : "Archived") : (isZh ? "未归档" : "Unarchived")}
        </button>)}
      </div>
      <div className="flex h-9 shrink-0 items-center justify-between gap-2">
        <label className="flex items-center gap-2"><input ref={selectAll} type="checkbox" className="accent-[var(--zenshi-fg)]" checked={all} disabled={!eligible.size}
          onChange={() => setChecked(all ? new Set() : eligible)} />{isZh ? `全选 (${eligible.size})` : `Select all (${eligible.size})`}</label>
        <label className="flex items-center gap-2"><input type="checkbox" className="accent-[var(--zenshi-fg)]" checked={emptyOnly}
          onChange={() => { setEmptyOnly(!emptyOnly); setChecked(new Set()); }} />{isZh ? "仅空会话" : "Empty only"}</label>
      </div>
      <div className="min-h-12 max-h-[42vh] overflow-y-auto overscroll-contain border-y border-zenshi-border py-1">
        {matches.map((s) => <label key={s.id} className="flex min-h-8 items-center gap-2 rounded-md px-1.5 hover:bg-[var(--zenshi-hover)] has-[:disabled]:opacity-50">
          <input type="checkbox" className="accent-[var(--zenshi-fg)]" disabled={!eligible.has(s.id)} checked={eligible.has(s.id) && checked.has(s.id)} onChange={() => {
            const next = new Set(checked);
            if (next.has(s.id)) next.delete(s.id); else next.add(s.id);
            setChecked(next);
          }} />
          <span className="min-w-0 flex-1 truncate" data-privacy="sensitive">{isZh && s.title === "New Conversation" ? "新建对话" : s.title}</span>
          <span className="text-xs tabular-nums text-zenshi-muted">{props.draftIds.has(s.id) ? (isZh ? "草稿" : "Draft")
            : s.id === props.activeSessionId || s.id === props.splitSessionId ? (isZh ? "已打开" : "Open")
            : s.pinned ? (isZh ? "已置顶" : "Pinned")
            : s.status === "working" || s.status === "waiting" ? (isZh ? "使用中" : "In use")
            : emptyOnly && (s.hasSessionActivity || s.lastPromptAt != null || s.branchCount > 1 || (s.leafId && s.leafId !== "root"))
              ? (isZh ? "有历史记录" : "Has history")
            : !eligible.has(s.id) ? (isZh ? "已保护" : "Protected") : (isZh ? `${s.messageCount} 条消息` : `${s.messageCount} message${s.messageCount === 1 ? "" : "s"}`)}</span>
        </label>)}
        {!matches.length && <p className="py-3 text-center text-zenshi-muted">{isZh ? "无匹配会话" : "No matching conversations"}</p>}
      </div>
    </div>
    <div className="mt-3 flex min-h-8 shrink-0 items-center gap-3">
      <span role="status" className="min-w-0 flex-1 text-xs tabular-nums text-zenshi-fg-secondary">
        {count > 0 && (isZh ? `已选 ${count} 项` : `${count} selected`)}
      </span>
      <button type="button" onClick={close} className={`${button} hover:bg-[var(--zenshi-hover)]`}>{isZh ? "取消" : "Cancel"}</button>
      {count > 0 && <div role="group" aria-label={isZh ? "对所选会话执行操作" : "Actions for the selection"}
        className="inline-flex shrink-0 divide-x divide-zenshi-border-strong rounded-lg shadow-[inset_0_0_0_1px_var(--zenshi-border-strong)]">
        {!archived && <button type="button" aria-label={archiveLabel} title={archiveLabel} data-testid="conversation-bulk-archive"
          onClick={(e) => review("archive", e)} className={selectionAction}>
          <Archive className="size-4" aria-hidden="true" />
        </button>}
        <button type="button" aria-label={deleteLabel} title={deleteLabel} data-testid="conversation-bulk-delete"
          onClick={(e) => review("delete", e)} className={selectionAction}>
          <Trash2 className="size-4" aria-hidden="true" />
        </button>
      </div>}
    </div>
  </dialog>
  {confirmation && <ConversationConfirmation isZh={isZh} origin={confirmation.origin} archive={confirmation.request.action === "archive"}
    workspace={labels.get(scope) ?? confirmation.request.cwd} sessions={confirmation.request.selected}
    blocked={confirmation.request.selected.some((s) => !sameConversation(current.get(s.id), s))}
    onCancel={() => setConfirmation(null)} onConfirm={async () => { await props.onDelete(confirmation.request); close(); }} />}
  </>;
}
