import { useEffect, useRef, useState } from "react";
import { ListChecks, Trash2 } from "lucide-react";
import type { ProjectWorkspace, SessionCompactionStatus, SessionSummary } from "../../../shared/contracts.js";
import { archiveSelectable, type ArchiveDeletion, type ArchiveDeletionResult } from "../../../shared/archive-deletion.js";

export type DeleteArchived = (request: ArchiveDeletion) => Promise<ArchiveDeletionResult>;
interface Props {
  readonly sessions: readonly SessionSummary[];
  readonly projects: readonly ProjectWorkspace[];
  readonly activeProjectId: string | null;
  readonly activeSessionId: string | null;
  readonly splitSessionId?: string | null;
  readonly draftIds: ReadonlySet<string>;
  readonly compaction?: Readonly<Record<string, SessionCompactionStatus>>;
  readonly isZh: boolean;
  readonly onDelete: DeleteArchived;
}

const focus = "outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zenshi-primary/40";
const button = `inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-3 disabled:opacity-50 ${focus}`;
const scopeKey = ({ projectId, cwd }: SessionSummary) => JSON.stringify([projectId, cwd]);

export function ArchiveManager(props: Props) {
  const [open, setOpen] = useState(false);
  const label = props.isZh ? "批量删除已归档会话" : "Delete archived conversations in bulk";
  return <>
    <button type="button" aria-label={label} title={label} aria-haspopup="dialog" onClick={() => setOpen(true)}
      className={`inline-flex h-6 items-center gap-1 rounded-md px-1.5 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg ${focus}`}>
      <ListChecks className="h-3.5 w-3.5" aria-hidden="true" />{props.isZh ? "选择" : "Select"}
    </button>
    {open && <ArchiveDialog {...props} close={() => setOpen(false)} />}
  </>;
}

export function ArchiveDialog(props: Props & { readonly close: () => void }) {
  const { sessions, projects, activeProjectId, isZh, close } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [scope, setScope] = useState(() => {
    const projectPath = projects.find((p) => p.id === activeProjectId)?.path;
    const active = sessions.find((s) => s.id === props.activeSessionId);
    const matching = sessions.filter((s) => s.projectId === (activeProjectId ?? ""));
    const initial = active ?? matching.find((s) => s.cwd === projectPath);
    if (initial) return scopeKey(initial);
    const choices = new Set((matching.length ? matching : sessions).map(scopeKey));
    return choices.size === 1 ? [...choices][0]! : "";
  });
  const [emptyOnly, setEmptyOnly] = useState(false);
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [confirmation, setConfirmation] = useState<ArchiveDeletion | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  useEffect(() => { if (confirmation) cancel.current?.focus(); }, [confirmation]);

  const labels = new Map<string, string>();
  const projectNames = new Map(projects.map((p) => [p.id, p.name]));
  for (const s of sessions) {
    const name = projectNames.get(s.projectId) || s.projectId || (isZh ? "未分配项目" : "No project");
    labels.set(scopeKey(s), s.cwd ? `${name} · ${s.cwd}` : name);
  }
  const matches = sessions.filter((s) => scopeKey(s) === scope && (!emptyOnly || s.messageCount === 0));
  const eligible = new Set(matches.filter((s) => archiveSelectable(s, emptyOnly) &&
    s.id !== props.activeSessionId && s.id !== props.splitSessionId && !props.draftIds.has(s.id) &&
    props.compaction?.[s.id]?.phase !== "running").map((s) => s.id));
  const selected = matches.filter((s) => eligible.has(s.id) && checked.has(s.id));
  const all = selected.length > 0 && selected.length === eligible.size;
  const count = confirmation?.selected.length ?? selected.length;
  const dismiss = () => {
    if (busy) return;
    if (confirmation) setConfirmation(null);
    else close();
  };
  const submit = async () => {
    if (busy) return;
    if (!confirmation) {
      if (!selected[0]) return;
      const { projectId, cwd } = selected[0];
      setError(false);
      setConfirmation({ projectId, cwd, emptyOnly,
        selected: selected.map(({ id, updatedAt, messageCount, title }) => ({ id, updatedAt, messageCount, title })) });
      return;
    }
    setBusy(true);
    try {
      await props.onDelete(confirmation);
      close();
    } catch {
      setError(true);
      setConfirmation(null);
    } finally {
      setBusy(false);
    }
  };

  return <dialog ref={dialog} aria-labelledby="archive-heading" onCancel={(e) => { e.preventDefault(); dismiss(); }}
    className="fixed inset-0 m-auto max-h-[85vh] w-[min(440px,94vw)] overflow-y-auto rounded-xl border border-zenshi-border-strong bg-zenshi-card p-4 text-[13px] text-zenshi-fg backdrop:bg-[var(--zenshi-scrim)]">
    <h2 id="archive-heading" className="mb-3 text-sm font-semibold">
      {confirmation ? (isZh ? `永久删除 ${count} 个已归档会话？` : `Permanently delete ${count} archived conversation${count === 1 ? "" : "s"}?`)
        : (isZh ? "选择已归档会话" : "Select archived conversations")}
    </h2>
    {confirmation ? <>
      <p data-privacy="sensitive" className="break-all text-zenshi-fg-secondary">{labels.get(scope) ?? confirmation.cwd}</p>
      <p className="mt-2">{isZh ? "所选会话及其消息将被永久删除，无法撤销。" : "The selected conversations and their messages will be deleted. This can’t be undone."}</p>
    </> : <>
      <select aria-label={isZh ? "工作区" : "Workspace"} data-privacy="sensitive" value={scope}
        className={`h-8 w-full truncate rounded-lg border border-zenshi-border bg-zenshi-card px-2 ${focus}`}
        onChange={(e) => { setScope(e.target.value); setChecked(new Set()); }}>
        {!labels.has(scope) && <option value={scope} disabled>{isZh ? "请选择工作区" : "Choose a workspace"}</option>}
        {[...labels].map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </select>
      <div className="flex h-10 items-center justify-between gap-2">
        <label className="flex items-center gap-2"><input type="checkbox" checked={all} disabled={!eligible.size}
          onChange={() => setChecked(all ? new Set() : eligible)} />{isZh ? `全选 (${eligible.size})` : `Select all (${eligible.size})`}</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={emptyOnly}
          onChange={() => { setEmptyOnly(!emptyOnly); setChecked(new Set()); }} />{isZh ? "仅空会话" : "Empty only"}</label>
      </div>
      <div className="max-h-[42vh] overflow-y-auto border-y border-zenshi-border py-1">
        {matches.map((s) => <label key={s.id} className="flex min-h-8 items-center gap-2 rounded-md px-1.5 hover:bg-[var(--zenshi-hover)] has-[:disabled]:opacity-50">
          <input type="checkbox" disabled={!eligible.has(s.id)} checked={eligible.has(s.id) && checked.has(s.id)} onChange={() => {
            const next = new Set(checked);
            if (next.has(s.id)) next.delete(s.id); else next.add(s.id);
            setChecked(next);
          }} />
          <span className="min-w-0 flex-1 truncate" data-privacy="sensitive">{s.title}</span>
          <span className="text-xs tabular-nums text-zenshi-muted">{props.draftIds.has(s.id) ? (isZh ? "草稿" : "Draft")
            : s.id === props.activeSessionId || s.id === props.splitSessionId ? (isZh ? "已打开" : "Open")
            : !eligible.has(s.id) ? (isZh ? "已保护" : "Protected") : (isZh ? `${s.messageCount} 条消息` : `${s.messageCount} message${s.messageCount === 1 ? "" : "s"}`)}</span>
        </label>)}
        {!matches.length && <p className="py-3 text-center text-zenshi-muted">{isZh ? "无匹配会话" : "No matching conversations"}</p>}
      </div>
      {error && <p role="alert" className="mt-2 text-zenshi-danger">{isZh ? "删除失败，请重试。" : "Couldn’t delete conversations. Try again."}</p>}
    </>}
    <div className="mt-4 flex justify-end gap-2">
      <button ref={cancel} type="button" disabled={busy} onClick={dismiss} className={`${button} hover:bg-[var(--zenshi-hover)]`}>{isZh ? "取消" : "Cancel"}</button>
      <button key={confirmation ? "confirm" : "review"} type="button" disabled={busy || !count} onClick={submit}
        className={`${button} bg-[var(--zenshi-danger-soft)] text-zenshi-danger`}>
        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
        {confirmation ? (isZh ? "永久删除" : "Delete permanently") : (isZh ? `删除 (${count})` : `Delete (${count})`)}
      </button>
    </div>
  </dialog>;
}
