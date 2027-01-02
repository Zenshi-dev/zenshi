import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, History, RefreshCw, X } from "lucide-react";
import type { DesktopRpcMap, ProjectWorkspace, WorktreeStoragePolicy, WorktreeStorageRow, WorktreeStorageSnapshot } from "../../../shared/contracts.js";
import type { ZenshiDesktopClient } from "../../lib/client.js";

const focus = "outline-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-zenshi-primary";
const button = `inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-lg px-2.5 text-xs hover:bg-[var(--zenshi-hover)] disabled:opacity-45 ${focus}`;
const icon = `${button} w-8 px-0 text-zenshi-fg-secondary`;
const primary = `${button} bg-zenshi-fg text-zenshi-bg enabled:hover:bg-zenshi-fg enabled:hover:opacity-85`;
const check = "size-3.5 shrink-0 accent-[var(--zenshi-fg)]";
const field = `h-7 w-24 shrink-0 rounded-md border border-zenshi-border-strong bg-transparent px-2 text-right text-xs tabular-nums ${focus}`;
const gib = 1024 ** 3;
const labels: Record<string, readonly [string, string]> = {
  active: ["In use", "使用中"], locked: ["Locked", "已锁定"], dirty: ["Changes", "有更改"],
  unknown: ["Unmanaged", "未托管"], unmerged: ["Local history", "本地历史"], incomplete: ["Unavailable", "无法核实"],
  git: ["Git", "Git"], compact: ["NTFS compression", "NTFS 压缩"], reflink: ["Copy-on-write", "写时复制"],
};

export function formatStorageBytes(bytes: number): string {
  const unit = bytes >= gib ? 3 : bytes >= 1024 ** 2 ? 2 : bytes >= 1024 ? 1 : 0;
  return `${Number((bytes / 1024 ** unit).toFixed(1))} ${["B", "KiB", "MiB", "GiB"][unit]}`;
}

interface Props {
  client: Pick<ZenshiDesktopClient, "invoke">;
  project: ProjectWorkspace;
  isZh: boolean;
  onClose: () => void;
  onOpen: (target: string) => void;
  onProjects: (items: readonly ProjectWorkspace[]) => void;
}

type Points = DesktopRpcMap["projects.worktreeCheckpoints"]["result"];
export default function WorktreeManager({ client, project, isZh, onClose, onOpen, onProjects }: Props) {
  const t = (en: string, zh: string) => isZh ? zh : en;
  const describe = (key: string) => labels[key]?.[isZh ? 1 : 0] ?? key;
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const cwd = project.path;
  const [snapshot, setSnapshot] = useState<WorktreeStorageSnapshot>();
  const [policy, setPolicy] = useState<WorktreeStoragePolicy>();
  const [ids, setIds] = useState<string[]>([]);
  const [history, setHistory] = useState<{entry: WorktreeStorageRow; points: Points}>();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [limitInput, setLimitInput] = useState("");
  const running = useRef(false);
  const cancel = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  useLayoutEffect(() => { if (confirm) cancel.current?.focus(); }, [confirm]);
  const run = async (fn: () => Promise<void>) => {
    if (running.current) return;
    running.current = true; setError(""); setBusy(true);
    try { await fn(); }
    catch { setError(t("Couldn’t complete this action. Refresh and try again.", "操作未完成，请刷新后重试。")); }
    finally { running.current = false; setBusy(false); }
  };
  const refresh = async () => {
    const result = await client.invoke("projects.worktreeStorage", { cwd });
    setSnapshot(result); setPolicy(result.policy); setIds([]);
    setLimitInput(result.policy.maxBytes ? String(Number((result.policy.maxBytes / gib).toFixed(4))) : "");
  };
  useEffect(() => { void run(refresh); }, [cwd]);
  const changed = policy && snapshot && (Object.keys(policy) as (keyof WorktreeStoragePolicy)[]).some((k) => policy[k] !== snapshot.policy[k]);
  const openPoints = (entry: WorktreeStorageRow, create = false) => run(async () => {
    const points = await client.invoke("projects.worktreeCheckpoints", { cwd, id: entry.id, create });
    setHistory({ entry, points });
  });
  const back = () => { if (busy) return; setError(""); if (confirm) setConfirm(false); else if (history) setHistory(undefined); else onClose(); };
  const entries = snapshot?.entries ?? [];
  const picked = entries.filter((row) => !row.blocked && ids.includes(row.id));
  const logical = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  const allocated = entries.every((entry) => entry.allocatedBytes != null);
  const usage = entries.reduce((sum, entry) => sum + (allocated ? entry.allocatedBytes! : entry.bytes), 0);
  const listName = t("Manage worktrees", "管理隔离工作区");
  const caption = history ? t("Checkpoints", "检查点") : confirm ? t("Remove selected worktrees?", "移除所选工作区？") : listName;
  const refreshLabel = t("Refresh", "刷新");
  const closeLabel = t("Close", "关闭");
  return <dialog ref={dialog} data-testid="worktree-manager" aria-labelledby={title} aria-busy={busy}
    onCancel={(event) => { event.preventDefault(); back(); }} onKeyDown={(event) => event.stopPropagation()}
    className="fixed inset-0 m-auto max-h-[min(88vh,calc(100vh-5rem))] w-[min(510px,94vw)] flex-col overflow-hidden rounded-xl border border-zenshi-border-strong bg-zenshi-card p-4 text-[13px] text-zenshi-fg backdrop:bg-[var(--zenshi-scrim)] open:flex [@media(max-height:460px)]:p-3">
    <div className="mb-2 flex shrink-0 items-center gap-1 [@media(max-height:460px)]:mb-1">
      {history && <button type="button" className={icon} onClick={back} aria-label={t("Back", "返回")}><ArrowLeft className="size-4" /></button>}
      <h2 id={title} className="mr-auto text-sm font-semibold">{caption}</h2>
      {!confirm && !history && <button type="button" disabled={busy || changed} className={icon} onClick={() => void run(refresh)} aria-label={refreshLabel} title={refreshLabel}><RefreshCw className="size-3.5" /></button>}
      <button type="button" disabled={busy} className={icon} aria-label={closeLabel} onClick={back}><X className="size-4" /></button>
    </div>
    <div className="min-h-0 overflow-y-auto overscroll-contain px-0.5">
      {history ? <>
        <div className="flex items-center justify-between gap-2 border-b border-zenshi-border pb-2">
          <span data-privacy="sensitive" className="truncate font-medium">{history.entry.branch}</span>
          <button type="button" className={`${button} bg-[var(--zenshi-fill-muted)]`} data-testid="worktree-checkpoint-create" disabled={busy}
            onClick={() => void openPoints(history.entry, true)}>{t("New checkpoint", "新建检查点")}</button>
        </div>
        {history.points.length === 0 && <p className="py-5 text-center text-zenshi-muted">{t("No checkpoints", "暂无检查点")}</p>}
        {history.points.map((point) => <div key={point.id} className="flex items-center gap-2 py-1.5">
          <span className="truncate tabular-nums">{new Date(point.createdAt).toLocaleString(isZh ? "zh-CN" : "en-US")}</span>
          <span className="mr-auto font-mono text-xs text-zenshi-muted">{point.commit.slice(0, 7)}</span>
          <button type="button" className={button} data-testid="worktree-checkpoint-fork" disabled={busy} onClick={() => void run(async () => {
            const { worktreePath } = await client.invoke("projects.forkWorktreeCheckpoint", { cwd, id: history.entry.id, checkpointId: point.id });
            onClose(); onOpen(worktreePath);
          })}>{t("Open in new branch", "在新分支打开")}</button>
        </div>)}
      </> : confirm ? <>
        <p>{t("The selected folders will be removed. Git branches are kept. This can’t be undone.", "将移除所选目录，保留 Git 分支。此操作无法撤销。")}</p>
        <ul className="mt-2 space-y-1 break-all text-xs text-zenshi-fg-secondary" data-privacy="sensitive">
          {picked.map((row) => <li key={row.id}>{row.path}</li>)}
        </ul>
      </> : snapshot && policy ? <>
        {entries.length > 0 && <div className="flex items-baseline justify-between gap-3 border-b border-zenshi-border pb-2 text-xs text-zenshi-fg-secondary [@media(max-height:460px)]:pb-1">
          <span data-privacy="sensitive" className="truncate">{project.name} · {entries.length} {t("worktrees", "个工作区")}</span>
          <span className="shrink-0 tabular-nums" title={t("Shared blocks may be counted more than once", "共享数据块可能重复计入")}>{allocated ? t("On disk", "磁盘占用") : t("File size", "文件大小")} {formatStorageBytes(usage)}</span>
        </div>}
        {!entries.length && <p className="border-b border-zenshi-border pb-3 text-xs text-zenshi-fg-secondary" data-privacy="sensitive">{project.name} · {t("No isolated worktrees", "暂无隔离工作区")}</p>}
        {entries.map((row) => <div key={row.id} data-testid="worktree-row" className="flex min-h-12 items-center gap-2 border-b border-zenshi-border py-1.5 [@media(max-height:460px)]:min-h-10 [@media(max-height:460px)]:py-0.5">
          <label className="flex min-w-0 flex-1 items-center gap-2" title={row.path}>
            <input type="checkbox" className={check} disabled={busy || !!row.blocked || changed} checked={ids.includes(row.id)}
              onChange={() => setIds((old) => old.includes(row.id) ? old.filter((id) => id !== row.id) : [...old, row.id])} />
            <span className="min-w-0"><span className="block truncate" data-privacy="sensitive">{row.branch || row.path.split(/[\\/]/).at(-1)}</span>
              <span className="block truncate text-[11px] text-zenshi-muted">{row.source === "worker" ? t("Worker", "工蜂") : t("Desktop", "桌面")} · {describe(row.backendId)}{row.orphaned ? t(" · Orphaned", " · 已脱离") : ""}{row.blocked ? ` · ${describe(row.blocked)}` : ""}</span>
            </span>
          </label>
          <span className="text-xs tabular-nums text-zenshi-fg-secondary" title={`${t("File size", "文件大小")} ${formatStorageBytes(row.bytes)}`}>{row.blocked === "incomplete" && row.bytes === 0 ? "—" : formatStorageBytes(allocated ? row.allocatedBytes! : row.bytes)}</span>
          <button type="button" className={icon} data-testid="worktree-points" disabled={!row.registered || busy || changed} aria-label={t("Checkpoints", "检查点")}
            title={t("Checkpoints", "检查点")} onClick={() => void openPoints(row)}><History className="size-4" /></button>
        </div>)}
        <fieldset className="mt-2 space-y-1.5 [@media(max-height:460px)]:mt-1 [@media(max-height:460px)]:space-y-0" disabled={busy || ids.length > 0}>
          <label className="flex min-h-7 items-center justify-between gap-3"><span>{t("Reuse dependencies", "复用依赖")} <span className="text-xs text-zenshi-muted">· {snapshot.mode === "git" ? t("Unavailable on this volume", "此卷不支持") : describe(snapshot.mode)}</span></span>
            <input data-testid="worktree-reuse" type="checkbox" className={check} checked={policy.reuse} onChange={(event) => setPolicy({ ...policy, reuse: event.target.checked })} /></label>
          <label className="flex min-h-7 items-center justify-between gap-3">{t("Checkpoint after each turn", "每轮结束后保存检查点")}
            <input data-testid="worktree-auto" type="checkbox" className={check} checked={policy.autoCheckpoint} onChange={(event) => setPolicy({ ...policy, autoCheckpoint: event.target.checked })} /></label>
          <label className="flex min-h-8 items-center justify-between gap-3"><span>{t("Creation limit (GiB)", "新建容量上限 (GiB)")}{logical > 0 && <span className="text-xs text-zenshi-muted"> · {t("Files", "文件大小")} {formatStorageBytes(logical)}</span>}</span>
            <input type="number" data-testid="worktree-limit" className={field} min="0" step="0.1" placeholder={t("Unlimited", "不限")} value={limitInput}
              onChange={(event) => {
                setLimitInput(event.target.value);
                setPolicy({ ...policy, maxBytes: Math.round(Number(event.target.value) * gib) });
              }} /></label>
          <label className="flex min-h-8 items-center justify-between gap-3">{t("Remove idle orphan workers after (days)", "自动清理已脱离的工蜂目录（天）")}
            <input type="number" data-testid="worktree-idle" className={field} min="0" max="3650" step="1" placeholder={t("Off", "关闭")} value={policy.idleDays || ""}
              onChange={(event) => setPolicy({ ...policy, idleDays: Number(event.target.value) })} /></label>
        </fieldset>
      </> : busy ? <p role="status" className="py-4 text-center text-zenshi-muted">{t("Checking worktrees…", "正在检查工作区…")}</p> : null}
    </div>
    {error && <p role="alert" className="mt-2 max-h-24 overflow-auto break-all text-xs text-zenshi-danger" data-privacy="sensitive">{error}</p>}
    {confirm ? <div className="mt-3 flex justify-end gap-2">
      <button type="button" ref={cancel} disabled={busy} className={button} onClick={back}>{t("Cancel", "取消")}</button>
      <button type="button" disabled={busy || !picked.length} className={`${button} text-zenshi-danger`} data-testid="worktree-remove-confirm" onClick={(e) => {
        if (e.detail > 1) return;
        void run(async () => {
          const result = await client.invoke("projects.cleanWorktrees", { cwd, ids: picked.map((row) => row.id) });
          onProjects(result.projects); setConfirm(false); setIds([]); await refresh();
          if (result.interrupted?.length) {
            setError(t("Removal interrupted. Check the remaining files in ", "清理中断，请检查剩余文件所在目录 ") +
              result.interrupted.map((item) => item.recoveryPath).join(", "));
          } else if (result.skipped.length) setError(t("Some worktrees changed or are in use.", "部分工作区已发生变化或正在使用，已保留。"));
        });
      }}>{t("Remove", "移除")}</button>
    </div> : !history && snapshot && policy && (changed || picked.length > 0) && <div className="mt-3 flex shrink-0 items-center justify-end gap-2 [@media(max-height:460px)]:mt-1">
      {changed ? <>
        <button type="button" disabled={busy} className={button} onClick={() => { setPolicy(snapshot.policy); setLimitInput(snapshot.policy.maxBytes ? String(Number((snapshot.policy.maxBytes / gib).toFixed(4))) : ""); }}>{t("Cancel", "取消")}</button>
        <button type="button" className={primary} data-testid="worktree-save" disabled={busy || policy.maxBytes < 0 || !Number.isSafeInteger(policy.maxBytes) || !Number.isInteger(policy.idleDays) || policy.idleDays < 0 || policy.idleDays > 3650}
          onClick={() => void run(async () => { const saved = await client.invoke("projects.saveWorktreePolicy", { cwd, policy }); setSnapshot({ ...snapshot, policy: saved }); setPolicy(saved); })}>{t("Save", "保存")}</button>
      </> : picked.length ? <>
        <span className="mr-auto text-xs text-zenshi-muted">{isZh ? `已选 ${picked.length} 项` : `${picked.length} selected`}</span>
        <button type="button" className={button} onClick={() => setIds([])}>{t("Cancel", "取消")}</button>
        <button type="button" data-testid="worktree-remove" disabled={busy} className={`${button} border border-zenshi-border-strong`} onClick={() => setConfirm(true)}>{t("Remove…", "移除…")}</button>
      </> : null}
    </div>}
  </dialog>;
}
