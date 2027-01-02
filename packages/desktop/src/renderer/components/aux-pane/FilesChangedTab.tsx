import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Columns2,
  Copy,
  ExternalLink,
  FileCode2,
  FileDiff,
  GitBranch,
  GitCommitHorizontal,
  Globe,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Rows2,
  Search,
  WrapText,
} from "lucide-react";
import type {
  FileChangeStatus,
  GitChangedFile,
  WorkspaceGitStatus,
} from "../../../shared/contracts.js";
import { gitHunkPatches } from "../../../shared/git-hunks.js";
import type { ZenshiDesktopClient } from "../../lib/client.js";
import { useI18n } from "../../lib/i18n.js";
import { tokenizeCodeLine } from "../../lib/syntax-highlight.js";

export interface FilesChangedTabProps {
  readonly gitStatus: WorkspaceGitStatus;
  readonly client?: ZenshiDesktopClient;
  readonly onRefresh?: () => void;
  readonly onOpenInEditor?: (filePath: string, line?: number) => void;
  readonly onOpenInBrowser?: (filePath: string) => void;
}

export type DiffLineKind = "context" | "add" | "del" | "meta";

export interface ParsedDiffLine {
  readonly kind: DiffLineKind;
  readonly content: string;
  readonly oldLineNumber: number | null;
  readonly newLineNumber: number | null;
}

export interface ParsedDiffHunk {
  readonly header: string;
  readonly oldStart: number;
  readonly oldCount: number;
  readonly newStart: number;
  readonly newCount: number;
  readonly lines: readonly ParsedDiffLine[];
}

export interface SplitDiffRow {
  readonly left: ParsedDiffLine | null;
  readonly right: ParsedDiffLine | null;
}

export interface ParsedDiffResult {
  readonly hunks: readonly ParsedDiffHunk[];
  readonly additions: number;
  readonly deletions: number;
}

const HUNK_HEADER_RE = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@(.*)$/;

/**
 * Parse a unified git diff string into structured hunks with accurate old/new
 * line numbers and addition/deletion counts.
 */
export function parseUnifiedDiff(diffText: string): ParsedDiffResult {
  if (!diffText.trim()) {
    return { hunks: [], additions: 0, deletions: 0 };
  }

  const rawLines = diffText.split(/\r?\n/);
  if (rawLines.at(-1) === "") rawLines.pop();
  const hunks: ParsedDiffHunk[] = [];
  let currentHunk: {
    header: string;
    oldStart: number;
    oldCount: number;
    newStart: number;
    newCount: number;
    lines: ParsedDiffLine[];
  } | null = null;
  let oldLine = 1;
  let newLine = 1;
  let additions = 0;
  let deletions = 0;

  const ensureFallbackHunk = (): void => {
    if (currentHunk) return;
    currentHunk = {
      header: "@@ -1,0 +1,0 @@",
      oldStart: 1,
      oldCount: 0,
      newStart: 1,
      newCount: 0,
      lines: [],
    };
    hunks.push(currentHunk);
  };

  for (const raw of rawLines) {
    const headerMatch = HUNK_HEADER_RE.exec(raw);
    if (headerMatch) {
      oldLine = Number.parseInt(headerMatch[1]!, 10);
      const oldCount = headerMatch[2] !== undefined ? Number.parseInt(headerMatch[2], 10) : 1;
      newLine = Number.parseInt(headerMatch[3]!, 10);
      const newCount = headerMatch[4] !== undefined ? Number.parseInt(headerMatch[4], 10) : 1;
      currentHunk = {
        header: raw,
        oldStart: oldLine,
        oldCount,
        newStart: newLine,
        newCount,
        lines: [],
      };
      hunks.push(currentHunk);
      continue;
    }

    if (
      raw.startsWith("diff --git ") ||
      raw.startsWith("index ") ||
      (!currentHunk && (raw.startsWith("--- ") || raw.startsWith("+++ "))) ||
      raw.startsWith("new file mode") ||
      raw.startsWith("deleted file mode")
    ) {
      continue;
    }

    if (raw.startsWith("\\ No newline at end of file")) {
      ensureFallbackHunk();
      currentHunk!.lines.push({
        kind: "meta",
        content: raw,
        oldLineNumber: null,
        newLineNumber: null,
      });
      continue;
    }

    if (raw.startsWith("+")) {
      ensureFallbackHunk();
      additions += 1;
      currentHunk!.lines.push({
        kind: "add",
        content: raw.slice(1),
        oldLineNumber: null,
        newLineNumber: newLine,
      });
      newLine += 1;
      continue;
    }

    if (raw.startsWith("-")) {
      ensureFallbackHunk();
      deletions += 1;
      currentHunk!.lines.push({
        kind: "del",
        content: raw.slice(1),
        oldLineNumber: oldLine,
        newLineNumber: null,
      });
      oldLine += 1;
      continue;
    }

    if (currentHunk !== null) {
      const content = raw.startsWith(" ") ? raw.slice(1) : raw;
      currentHunk.lines.push({
        kind: "context",
        content,
        oldLineNumber: oldLine,
        newLineNumber: newLine,
      });
      oldLine += 1;
      newLine += 1;
    }
  }

  return { hunks, additions, deletions };
}

/**
 * Align a parsed unified diff hunk into side-by-side split rows, pairing
 * contiguous deletion and addition blocks while preserving context rows.
 */
export function buildSplitDiffRows(hunk: ParsedDiffHunk): readonly SplitDiffRow[] {
  const rows: SplitDiffRow[] = [];
  let idx = 0;

  while (idx < hunk.lines.length) {
    const line = hunk.lines[idx]!;
    if (line.kind === "context") {
      rows.push({ left: line, right: line });
      idx += 1;
      continue;
    }

    if (line.kind === "meta") {
      rows.push({ left: line, right: null });
      idx += 1;
      continue;
    }

    const delBlock: ParsedDiffLine[] = [];
    const addBlock: ParsedDiffLine[] = [];

    while (idx < hunk.lines.length && hunk.lines[idx]!.kind === "del") {
      delBlock.push(hunk.lines[idx]!);
      idx += 1;
    }
    while (idx < hunk.lines.length && hunk.lines[idx]!.kind === "add") {
      addBlock.push(hunk.lines[idx]!);
      idx += 1;
    }

    const maxLen = Math.max(delBlock.length, addBlock.length);
    for (let i = 0; i < maxLen; i += 1) {
      rows.push({
        left: delBlock[i] ?? null,
        right: addBlock[i] ?? null,
      });
    }
  }

  return rows;
}

function statusBadgeInfo(status: FileChangeStatus): {
  readonly code: string;
  readonly color: string;
} {
  switch (status) {
    case "added":
      return { code: "A", color: "var(--zenshi-diff-add-text)" };
    case "deleted":
      return { code: "D", color: "var(--zenshi-diff-del-text)" };
    case "renamed":
      return { code: "R", color: "var(--zenshi-primary)" };
    case "untracked":
      return { code: "U", color: "var(--zenshi-warning)" };
    case "modified":
      return { code: "M", color: "var(--zenshi-fg-secondary)" };
  }
}

function splitPath(filePath: string): { readonly name: string; readonly dir: string } {
  const normalized = filePath.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  if (idx === -1) return { name: normalized, dir: "" };
  return { name: normalized.slice(idx + 1), dir: normalized.slice(0, idx) };
}

function openTarget(file: GitChangedFile): string | null {
  if (file.readOnly || file.status === "deleted") return null;
  return file.openPath === undefined ? file.path : file.openPath;
}

export function FilesChangedTab({
  gitStatus,
  client,
  onRefresh,
  onOpenInEditor,
  onOpenInBrowser,
}: FilesChangedTabProps) {
  const { t, locale } = useI18n();
  const isZh = locale.startsWith("zh");
  const [selectedPath, setSelectedPath] = useState<string | null>(gitStatus.files[0]?.path ?? null);
  const [fileContextMenu, setFileContextMenu] = useState<{
    readonly file: GitChangedFile;
    readonly x: number;
    readonly y: number;
  } | null>(null);
  const [viewMode, setViewMode] = useState<"unified" | "split">("unified");
  const [softWrap, setSoftWrap] = useState(false);
  const [filterText, setFilterText] = useState("");
  const [copiedDiff, setCopiedDiff] = useState(false);
  const copyDiffTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState<GitChangedFile | null>(null);
  const [confirmRevert, setConfirmRevert] = useState<ParsedDiffHunk | null>(null);
  const [actionFailed, setActionFailed] = useState(false);
  const [commitMsg, setCommitMsg] = useState("");
  const [gitBusy, setGitBusy] = useState(false);

  useEffect(() => {
    return () => {
      if (copyDiffTimerRef.current) clearTimeout(copyDiffTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!fileContextMenu) return;
    const close = () => setFileContextMenu(null);
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setFileContextMenu(null);
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [fileContextMenu]);

  const actionable = useMemo(() => gitStatus.files.filter((f) => !f.readOnly), [gitStatus.files]);
  const stageAll = actionable.some((f) => !f.staged);
  const stagedCount = actionable.filter((f) => f.staged).length;
  const canCommit = stagedCount > 0 && !gitStatus.files.some((f) => f.readOnly && f.staged);

  const runGitAction = async (fn: () => Promise<unknown>): Promise<void> => {
    if (!client || gitBusy) return;
    setGitBusy(true);
    setActionFailed(false);
    try {
      await fn();
    } catch {
      setActionFailed(true);
    } finally {
      setGitBusy(false);
      onRefresh?.();
    }
  };

  const filteredFiles = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return gitStatus.files;
    return gitStatus.files.filter((file) => file.path.toLowerCase().includes(q));
  }, [gitStatus.files, filterText]);

  const activeFile: GitChangedFile | null = useMemo(() => {
    return (
      filteredFiles.find((file) => file.path === selectedPath) ?? filteredFiles[0] ?? null
    );
  }, [filteredFiles, selectedPath]);

  const totals = useMemo(() => {
    let additions = 0;
    let deletions = 0;
    for (const file of gitStatus.files) {
      additions += file.additions;
      deletions += file.deletions;
    }
    return { additions, deletions };
  }, [gitStatus.files]);

  const parsedDiff = useMemo(
    () => (activeFile ? parseUnifiedDiff(activeFile.diff) : { hunks: [], additions: 0, deletions: 0 }),
    [activeFile],
  );

  const activeTarget = activeFile && openTarget(activeFile);
  const menuTarget = fileContextMenu && gitStatus.files.includes(fileContextMenu.file)
    ? openTarget(fileContextMenu.file) : null;
  const patches = useMemo(() => activeFile && !activeFile.readOnly && activeFile.status === "modified"
    ? gitHunkPatches(activeFile.diff) : [], [activeFile]);

  const handleCopyDiff = async (): Promise<void> => {
    if (!activeFile) return;
    try {
      await navigator.clipboard.writeText(activeFile.diff);
      if (copyDiffTimerRef.current) clearTimeout(copyDiffTimerRef.current);
      setCopiedDiff(true);
      copyDiffTimerRef.current = setTimeout(() => {
        copyDiffTimerRef.current = null;
        setCopiedDiff(false);
      }, 1500);
    } catch {
      // Clipboard unavailable.
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden text-zenshi-fg" data-testid="aux-files-tab">
      {/* Branch & Aggregate Diff Header */}
      <div className="border-b border-zenshi-border px-4 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2 text-xs">
            <GitBranch className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" />
            <span className="truncate font-mono font-medium text-zenshi-fg">{gitStatus.branch}</span>
            {(gitStatus.ahead > 0 || gitStatus.behind > 0) && (
              <span className="font-mono text-[11px] tabular-nums text-zenshi-muted">
                +{gitStatus.ahead}/-{gitStatus.behind}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <span className="font-mono text-[11px] tabular-nums">
              <span style={{ color: "var(--zenshi-diff-add-text)" }}>+{totals.additions}</span>
              <span className="mx-1 text-zenshi-muted">/</span>
              <span style={{ color: "var(--zenshi-diff-del-text)" }}>-{totals.deletions}</span>
            </span>

            <div className="flex items-center rounded-md border border-zenshi-border bg-[var(--zenshi-fill-subtle)] p-0.5">
              <button
                type="button"
                onClick={() => setViewMode("unified")}
                className={`inline-flex h-7 items-center gap-1 rounded px-2 text-[11px] font-medium transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                  viewMode === "unified"
                    ? "bg-zenshi-card text-zenshi-fg"
                    : "text-zenshi-muted hover:text-zenshi-fg"
                }`}
                title={t("files.unified")}
              >
                <Rows2 className="h-3 w-3" />
                <span>{t("files.unified")}</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode("split")}
                className={`inline-flex h-7 items-center gap-1 rounded px-2 text-[11px] font-medium transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                  viewMode === "split"
                    ? "bg-zenshi-card text-zenshi-fg"
                    : "text-zenshi-muted hover:text-zenshi-fg"
                }`}
                title={t("files.split")}
              >
                <Columns2 className="h-3 w-3" />
                <span>{t("files.split")}</span>
              </button>
              <button
                type="button"
                onClick={() => setSoftWrap((v) => !v)}
                className={`inline-flex h-7 w-7 items-center justify-center rounded text-[11px] font-medium transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                  softWrap
                    ? "bg-zenshi-card text-zenshi-fg"
                    : "text-zenshi-muted hover:text-zenshi-fg"
                }`}
                title={t("files.wrap")}
              >
                <WrapText className="h-3 w-3" />
              </button>
            </div>

            {onRefresh && (
              <button
                type="button"
                onClick={onRefresh}
                className="inline-flex h-7 w-7 items-center justify-center rounded border border-transparent text-zenshi-muted transition-colors duration-150 motion-reduce:transition-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
                aria-label="Refresh changed files"
                title="Refresh changed files"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* File Path Filter + Stage All / Inline Commit Bar */}
        <div className="mt-2 flex items-center gap-1.5">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zenshi-muted" />
            <input
              type="text"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              aria-label={t("files.filterPlaceholder")}
              placeholder={t("files.filterPlaceholder")}
              className="h-7 w-full rounded border border-zenshi-border bg-zenshi-surface pl-7 pr-2 text-xs text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)] focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
            />
          </div>
          {client && actionable.length > 0 ? (
            <button
              type="button"
              disabled={gitBusy}
              onClick={() =>
                void runGitAction(() =>
                  client.invoke("git.stage", {
                    cwd: gitStatus.cwd,
                    paths: actionable.map((f) => f.path),
                    stage: stageAll,
                  }),
                )
              }
              className="h-7 shrink-0 rounded border border-zenshi-border bg-zenshi-surface px-2 text-[11px] font-medium text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
            >
              {stageAll ? t("files.stageAll") : t("files.unstageAll")}
            </button>
          ) : null}
        </div>

        {actionFailed ? (
          <p role="alert" className="mt-2 text-xs text-zenshi-danger">
            {isZh ? "Git 操作失败，请检查当前变更。" : "Git action failed. Check the current changes."}
          </p>
        ) : null}
        {client && canCommit ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!commitMsg.trim()) return;
              const msg = commitMsg.trim();
              setCommitMsg("");
              void runGitAction(() =>
                client.invoke("git.commit", { cwd: gitStatus.cwd, message: msg }),
              );
            }}
            className="mt-2 flex items-center gap-1.5"
          >
            <input
              type="text"
              value={commitMsg}
              onChange={(e) => setCommitMsg(e.target.value)}
              aria-label={t("files.commitPlaceholder")}
              placeholder={t("files.commitPlaceholder")}
              className="h-7 min-w-0 flex-1 rounded border border-zenshi-border-strong bg-zenshi-bg px-2 text-xs text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)]"
            />
            <button
              type="submit"
              disabled={gitBusy || !commitMsg.trim()}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded bg-zenshi-primary px-2.5 text-[11px] font-medium text-zenshi-primary-fg transition-opacity duration-150 hover:opacity-90 disabled:opacity-45 motion-reduce:transition-none"
            >
              <GitCommitHorizontal className="h-3.5 w-3.5" />
              <span>{`${t("files.commit")} (${stagedCount})`}</span>
            </button>
          </form>
        ) : null}
      </div>

      {/* Changed Files List */}
      <div className="max-h-44 shrink-0 overflow-y-auto border-b border-zenshi-border">
        {filteredFiles.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-6 text-center text-zenshi-muted">
            <FileDiff className="h-4 w-4" />
            <p className="mt-1.5 text-xs">{t("files.clean")}</p>
          </div>
        ) : (
          <div className="divide-y divide-zenshi-border">
            {filteredFiles.map((file) => {
              const badge = statusBadgeInfo(file.status);
              const { name, dir } = splitPath(file.path);
              const isSelected = activeFile?.path === file.path;

              return (
                <button
                  key={file.path}
                  type="button"
                  onClick={() => setSelectedPath(file.path)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setSelectedPath(file.path);
                    if (!openTarget(file)) return;
                    setFileContextMenu({
                      file,
                      x: Math.min(e.clientX, Math.max(8, window.innerWidth - 200)),
                      y: Math.min(e.clientY, Math.max(8, window.innerHeight - 160)),
                    });
                  }}
                  className={`flex w-full items-center justify-between gap-2 px-4 py-1.5 text-left outline-none transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                    isSelected ? "bg-[var(--zenshi-fill-muted)]" : "hover:bg-[var(--zenshi-hover)]"
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className="w-4 shrink-0 text-center font-mono text-[11px] font-semibold"
                      style={{ color: badge.color }}
                      title={file.status}
                    >
                      {badge.code}
                    </span>
                    <div className="min-w-0">
                      <div className="truncate font-mono text-xs text-zenshi-fg">{name}</div>
                      {dir && (
                        <div className="truncate font-mono text-[11px] text-zenshi-muted">{dir}</div>
                      )}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5 font-mono text-[11px] tabular-nums">
                    {file.readOnly && <span className="text-zenshi-muted">{t("editor.viewing")}</span>}
                    {file.staged && (
                      <span className="rounded border border-zenshi-border px-1 text-[11px] text-zenshi-muted">
                        S
                      </span>
                    )}
                    <span style={{ color: "var(--zenshi-diff-add-text)" }}>+{file.additions}</span>
                    <span style={{ color: "var(--zenshi-diff-del-text)" }}>-{file.deletions}</span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Diff Viewer */}
      {activeFile ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zenshi-border px-3 py-1.5">
            <button
              type="button"
              onClick={() => {
                if (!activeTarget) return;
                const firstLine = parsedDiff.hunks[0]?.newStart ?? 1;
                if (onOpenInEditor) {
                  onOpenInEditor(activeTarget, firstLine);
                } else if (client) {
                  void client
                    .invoke("shell.openPath", { cwd: gitStatus.cwd, filePath: activeTarget })
                    .catch(() => undefined);
                }
              }}
              className="inline-flex h-7 min-w-0 flex-1 items-center gap-1.5 truncate text-left font-mono text-xs text-zenshi-fg-secondary hover:text-zenshi-primary"
              disabled={!activeTarget}
              title={activeTarget ? `${t("files.openEditor")}: ${activeFile.path}` : activeFile.path}
            >
              <FileCode2 className="h-3.5 w-3.5 shrink-0 opacity-75" aria-hidden="true" />
              <span className="truncate">
                {activeFile.oldPath ? `${activeFile.oldPath} -> ${activeFile.path}` : activeFile.path}
              </span>
            </button>
            {activeTarget && /\.html?$/i.test(activeTarget) && onOpenInBrowser ? (
              <button
                type="button"
                data-testid="files-preview-in-browser"
                onClick={() => onOpenInBrowser(activeTarget)}
                aria-label={isZh ? "在内置浏览器中打开" : "Open in Built-in Browser"}
                title={isZh ? "在内置浏览器中打开" : "Open in Built-in Browser"}
                className="inline-flex h-7 items-center gap-1 rounded border border-zenshi-border px-2 text-[11px] text-zenshi-fg-secondary outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
              >
                <Globe className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>{isZh ? "预览" : "Preview"}</span>
              </button>
            ) : null}
            {client && activeTarget && onOpenInEditor ? (
              <button
                type="button"
                onClick={() => {
                  void client
                    .invoke("shell.openPath", {
                      cwd: gitStatus.cwd,
                      filePath: activeTarget,
                      line: parsedDiff.hunks[0]?.newStart ?? 1,
                    })
                    .catch(() => undefined);
                }}
                aria-label={t("editor.openExternal")}
                title={t("editor.openExternal")}
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded border border-zenshi-border text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
              >
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </button>
            ) : null}

            <div className="flex shrink-0 items-center gap-1">
              {client && !activeFile.readOnly ? (
                <>
                  <button
                    type="button"
                    disabled={gitBusy}
                    onClick={() =>
                      void runGitAction(() =>
                        client.invoke("git.stage", {
                          cwd: gitStatus.cwd,
                          paths: [activeFile.path],
                          stage: !activeFile.staged,
                        }),
                      )
                    }
                    className="inline-flex h-7 items-center gap-1 rounded border border-zenshi-border px-2 text-[11px] text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                  >
                    {activeFile.staged ? <Minus className="h-3 w-3" /> : <Plus className="h-3 w-3" />}
                    <span>{activeFile.staged ? t("files.unstage") : t("files.stage")}</span>
                  </button>

                  {confirmDiscard === activeFile ? (
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmDiscard(null);
                        void runGitAction(() =>
                          client.invoke("git.discard", {
                            cwd: gitStatus.cwd,
                            paths: [activeFile.path],
                          }),
                        );
                      }}
                      onBlur={() => setConfirmDiscard(null)}
                      className="inline-flex h-7 items-center gap-1 rounded border border-zenshi-danger bg-[var(--zenshi-danger-soft)] px-2 text-[11px] font-medium text-zenshi-danger"
                    >
                      <span>{t("common.confirm")}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={gitBusy}
                      onClick={() => setConfirmDiscard(activeFile)}
                      className="inline-flex h-7 items-center gap-1 rounded border border-zenshi-border px-2 text-[11px] text-zenshi-danger transition-colors duration-150 hover:bg-[var(--zenshi-danger-soft)] motion-reduce:transition-none"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>{t("files.discard")}</span>
                    </button>
                  )}
                </>
              ) : null}

              <button
                type="button"
                onClick={() => {
                  void handleCopyDiff();
                }}
                className="inline-flex h-7 shrink-0 items-center gap-1 rounded border border-zenshi-border px-2 text-[11px] text-zenshi-muted transition-colors duration-150 motion-reduce:transition-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
              >
                {copiedDiff ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                <span>{copiedDiff ? t("chat.copied") : t("chat.copy")}</span>
              </button>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-auto bg-[var(--zenshi-viewport)] font-mono text-xs leading-relaxed">
            {parsedDiff.hunks.length === 0 ? (
              <div className="p-4 text-xs text-zenshi-muted">{t("files.noHunks")}</div>
            ) : viewMode === "unified" ? (
              <div>
                {parsedDiff.hunks.map((hunk, hunkIdx) => (
                  <div key={hunkIdx} className="border-b border-zenshi-border last:border-b-0">
                    <div
                      className="flex items-center justify-between gap-2 px-3 py-1 text-[11px] text-zenshi-muted"
                      style={{ backgroundColor: "var(--zenshi-fill-subtle)" }}
                    >
                      {onOpenInEditor && activeTarget ? (
                        <button
                          type="button"
                          onClick={() => onOpenInEditor(activeTarget, hunk.newStart)}
                          className="truncate text-left hover:text-zenshi-primary"
                        >
                          {hunk.header}
                        </button>
                      ) : (
                        <span className="truncate">{hunk.header}</span>
                      )}
                      {client && patches[hunkIdx] ? (
                        confirmRevert === hunk ? (
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmRevert(null);
                              const patch = patches[hunkIdx];
                              if (!patch) return;
                              void runGitAction(() =>
                                client.invoke("git.discard", {
                                  cwd: gitStatus.cwd,
                                  paths: [activeFile.path],
                                  patch,
                                  reverse: true,
                                }),
                              );
                            }}
                            onBlur={() => setConfirmRevert(null)}
                            className="inline-flex h-7 shrink-0 items-center rounded border border-zenshi-danger bg-[var(--zenshi-danger-soft)] px-2 text-[11px] font-medium text-zenshi-danger"
                          >
                            {t("common.confirm")}
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={gitBusy}
                            onClick={() => setConfirmRevert(hunk)}
                            className="inline-flex h-7 shrink-0 items-center rounded border border-zenshi-border px-2 text-[11px] text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                          >
                            {t("files.revertHunk")}
                          </button>
                        )
                      ) : null}
                    </div>
                    {hunk.lines.map((line, lineIdx) => {
                      const rowStyle =
                        line.kind === "add"
                          ? { backgroundColor: "var(--zenshi-diff-add-bg)" }
                          : line.kind === "del"
                            ? { backgroundColor: "var(--zenshi-diff-del-bg)" }
                            : undefined;
                      const prefix = line.kind === "add" ? "+" : line.kind === "del" ? "-" : " ";
                      const prefixColor =
                        line.kind === "add"
                          ? "var(--zenshi-diff-add-text)"
                          : line.kind === "del"
                            ? "var(--zenshi-diff-del-text)"
                            : "var(--zenshi-muted)";
                      const lineNum =
                        line.kind === "del"
                          ? (line.oldLineNumber ?? "")
                          : (line.newLineNumber ?? line.oldLineNumber ?? "");

                      return (
                        <div
                          key={lineIdx}
                          className={`flex leading-5 ${softWrap ? "whitespace-pre-wrap break-all" : "whitespace-pre"}`}
                          style={rowStyle}
                        >
                          <span className="w-10 shrink-0 select-none pr-2 text-right text-[11px] tabular-nums text-zenshi-muted">
                            {lineNum}
                          </span>
                          <span
                            className="w-4 shrink-0 select-none text-center font-semibold"
                            style={{ color: prefixColor }}
                          >
                            {prefix}
                          </span>
                          <span className="flex-1 pr-3">
                            {line.kind === "meta"
                              ? line.content
                              : tokenizeCodeLine(line.content).map((tok, tIdx) => (
                                  <span key={tIdx} style={{ color: tok.colorVar }}>
                                    {tok.text}
                                  </span>
                                ))}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            ) : (
              <div>
                {parsedDiff.hunks.map((hunk, hunkIdx) => {
                  const splitRows = buildSplitDiffRows(hunk);
                  return (
                    <div key={hunkIdx} className="border-b border-zenshi-border last:border-b-0">
                      <div
                        className="px-3 py-1 text-[11px] text-zenshi-muted"
                        style={{ backgroundColor: "var(--zenshi-fill-subtle)" }}
                      >
                        {hunk.header}
                      </div>
                      {splitRows.map((row, rowIdx) => (
                        <div
                          key={rowIdx}
                          className="grid grid-cols-2 divide-x divide-zenshi-border whitespace-pre"
                        >
                          <div
                            className="flex min-w-0 overflow-hidden leading-5"
                            style={
                              row.left?.kind === "del"
                                ? { backgroundColor: "var(--zenshi-diff-del-bg)" }
                                : undefined
                            }
                          >
                            <span className="w-8 shrink-0 select-none border-r border-zenshi-border px-1 text-right text-[11px] tabular-nums text-zenshi-muted">
                              {row.left?.oldLineNumber ?? ""}
                            </span>
                            <span className="min-w-0 flex-1 overflow-x-auto px-1.5">
                              {row.left
                                ? tokenizeCodeLine(row.left.content).map((tok, tIdx) => (
                                    <span key={tIdx} style={{ color: tok.colorVar }}>
                                      {tok.text}
                                    </span>
                                  ))
                                : ""}
                            </span>
                          </div>
                          <div
                            className="flex min-w-0 overflow-hidden leading-5"
                            style={
                              row.right?.kind === "add"
                                ? { backgroundColor: "var(--zenshi-diff-add-bg)" }
                                : undefined
                            }
                          >
                            <span className="w-8 shrink-0 select-none border-r border-zenshi-border px-1 text-right text-[11px] tabular-nums text-zenshi-muted">
                              {row.right?.newLineNumber ?? ""}
                            </span>
                            <span className="min-w-0 flex-1 overflow-x-auto px-1.5">
                              {row.right
                                ? tokenizeCodeLine(row.right.content).map((tok, tIdx) => (
                                    <span key={tIdx} style={{ color: tok.colorVar }}>
                                      {tok.text}
                                    </span>
                                  ))
                                : ""}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="flex flex-1 items-center justify-center px-4 text-xs text-zenshi-muted">
          {t("files.selectPrompt")}
        </div>
      )}

      {fileContextMenu && menuTarget ? (
        <div
          role="menu"
          style={{
            left: `${fileContextMenu.x}px`,
            top: `${fileContextMenu.y}px`,
            boxShadow: "var(--zenshi-shadow-md)",
          }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-48 rounded-lg border border-zenshi-border-strong bg-zenshi-card py-1 text-xs"
        >
          {onOpenInEditor ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setFileContextMenu(null);
                onOpenInEditor(menuTarget, 1);
              }}
              className="flex h-7 w-full items-center gap-2 px-2.5 text-left text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
            >
              <FileCode2 className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
              <span>{t("files.openEditor")}</span>
            </button>
          ) : null}
          {/\.html?$/i.test(menuTarget) && onOpenInBrowser ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setFileContextMenu(null);
                onOpenInBrowser(menuTarget);
              }}
              className="flex h-7 w-full items-center gap-2 px-2.5 text-left text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
            >
              <Globe className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
              <span>{isZh ? "在内置浏览器中打开" : "Open in Built-in Browser"}</span>
            </button>
          ) : null}
          {/\.html?$/i.test(menuTarget) && client ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setFileContextMenu(null);
                void client
                  .invoke("shell.openPath", {
                    cwd: gitStatus.cwd,
                    filePath: menuTarget,
                    editor: "system",
                  })
                  .catch(() => undefined);
              }}
              className="flex h-7 w-full items-center gap-2 px-2.5 text-left text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
            >
              <ExternalLink className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
              <span>{isZh ? "在外部浏览器中打开" : "Open in External Browser"}</span>
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
