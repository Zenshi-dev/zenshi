import { useState } from "react";
import { useI18n } from "../../lib/i18n.js";
import { canEdit, type OpenEditorBuffer } from "./workspace-editor.js";

export function editorNotice(reason: string, zh: boolean): string {
  switch (reason) {
    case "external": return zh ? "项目外文件，只读" : "Outside this project. Read-only.";
    case "gbk": return zh ? "疑似 GBK 或 GB18030 编码，只读预览" : "Possible GBK or GB18030 encoding. Read-only preview.";
    case "encoding": return zh ? "无法确认文件编码，已禁用编辑" : "Unknown encoding. Editing is disabled.";
    case "mixedEol": return zh ? "混合换行符，仅支持只读预览" : "Mixed line endings. Read-only preview.";
    case "readOnly": return zh ? "文件只读" : "This file is read-only.";
    case "invalidText": return zh ? "无法无损保存此文本" : "This text cannot be saved losslessly.";
    case "tooLarge": return zh ? "内容超出编辑器大小限制" : "The text exceeds the editor’s size limit.";
    case "invalidPath": return zh ? "请输入项目内未使用的相对路径" : "Enter an unused project-relative path.";
    case "exists": return zh ? "文件已存在，请使用其他名称" : "File already exists. Choose another name.";
    case "busy": return zh ? "操作进行中，请稍后重试" : "An operation is in progress. Try again shortly.";
    case "unsaved": return zh ? "请先处理未保存的更改" : "Resolve unsaved changes first.";
    default: return reason;
  }
}

const action = "inline-flex h-7 items-center rounded-md border border-zenshi-border bg-zenshi-card px-2 text-xs text-zenshi-fg outline-none hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] disabled:opacity-50";

export function EditorConflict({ buffer, onRefresh, onSaveAs }: {
  readonly buffer: OpenEditorBuffer;
  readonly onRefresh: (discard: boolean) => void;
  readonly onSaveAs: (path: string) => void;
}) {
  const { t, locale } = useI18n();
  const zh = locale.startsWith("zh");
  const [view, setView] = useState<"compare" | "reload" | "copy" | null>(null);
  const [path, setPath] = useState(() => buffer.relPath.replace(/(\.[^./]+)?$/, ".copy$1"));
  const disk = buffer.disk;
  const saveAs = zh ? "另存为" : "Save as";
  const reload = zh ? "重新加载" : "Reload";
  const compare = zh ? "比较" : "Compare";
  return (
    <div data-testid="editor-conflict" className="flex max-h-[50%] shrink-0 flex-col border-b border-zenshi-border text-xs">
      <div className="flex flex-wrap items-center gap-1.5 bg-[var(--zenshi-warning-soft)] px-3 py-1.5">
        <span role="status" className="mr-auto text-zenshi-fg">
          {disk ? (zh ? "磁盘上的文件已更改" : "File changed on disk") : (zh ? "无法读取原文件" : "Original file unavailable")}
        </span>
        {view === "reload" ? (
          <button type="button" className={action} disabled={buffer.saving} onClick={() => { setView(null); onRefresh(true); }}>
            {zh ? "放弃草稿并重新加载" : "Discard draft and reload"}
          </button>
        ) : view === "copy" ? (
          <form className="flex min-w-0 flex-1 items-center gap-1.5" onSubmit={(event) => {
            event.preventDefault();
            if (path.trim()) onSaveAs(path.trim().replaceAll("\\", "/"));
          }}>
            <input
              aria-label={zh ? "项目内相对路径" : "Project-relative path"}
              value={path}
              onChange={(event) => setPath(event.target.value)}
              className="h-7 min-w-0 flex-1 rounded-md border border-zenshi-border bg-zenshi-card px-2 font-mono text-xs text-zenshi-fg"
              autoFocus
            />
            <button type="submit" className={action} disabled={!path.trim() || buffer.saving}>{saveAs}</button>
          </form>
        ) : (
          <>
            {disk && !disk.isBinary ? (
              <button type="button" className={action} aria-pressed={view === "compare"} onClick={() => {
                if (!view) onRefresh(false);
                setView(view ? null : "compare");
              }}>{compare}</button>
            ) : null}
            <button type="button" className={action} disabled={buffer.saving} onClick={() => {
              if (disk && buffer.draftContent !== buffer.savedContent) setView("reload");
              else onRefresh(false);
            }}>{reload}</button>
            {canEdit(buffer) ? <button type="button" className={action} onClick={() => setView("copy")}>{saveAs}</button> : null}
          </>
        )}
        {view === "copy" || view === "reload" ? (
          <button type="button" className={action} onClick={() => setView(null)}>{t("common.cancel")}</button>
        ) : null}
      </div>
      {view === "compare" && disk ? (
        <>
          <div className="px-3 py-1 text-zenshi-muted">{zh ? "磁盘版本" : "On disk"}{disk.truncated ? ` · ${t("editor.largeFileBadge")}` : ""}</div>
          <pre className="min-h-0 overflow-auto bg-[var(--zenshi-fill-subtle)] px-3 py-2 font-mono leading-5">{disk.content}</pre>
          <div className="px-3 py-1 text-zenshi-muted">{zh ? "当前草稿" : "Your draft"}</div>
        </>
      ) : null}
    </div>
  );
}
