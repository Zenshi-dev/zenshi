import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Edit3,
  ExternalLink,
  Eye,
  FileCode2,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Globe,
  PanelLeft,
  Pencil,
  RefreshCw,
  Save,
  Search,
  Trash2,
  WrapText,
  X,
} from "lucide-react";
import type {
  DetectedExternalEditor,
  ExternalEditorId,
  WorkspaceTreeEntry,
} from "../../../shared/contracts.js";
import { getDesktopClient, type ZenshiDesktopClient } from "../../lib/client.js";
import { useI18n } from "../../lib/i18n.js";
import { adaptShortcutCopy, formatShortcut } from "../../lib/shortcuts.js";
import { inferLanguageFromPath, tokenizeCodeLine } from "../../lib/syntax-highlight.js";
import { MarkdownBody } from "../common/MarkdownBody.js";
import { canEdit, movedPath, needsSave, WorkspaceEditor, type OpenEditorBuffer } from "./workspace-editor.js";
import { EditorConflict, editorNotice } from "./EditorConflict.js";

export interface IndentEditResult {
  readonly replaceStart: number;
  readonly replaceEnd: number;
  readonly replacement: string;
  readonly nextSelectionStart: number;
  readonly nextSelectionEnd: number;
}

export function computeIndentEdit(
  value: string,
  selectionStart: number,
  selectionEnd: number,
  outdent: boolean,
  indentUnit = "  ",
): IndentEditResult | null {
  const start = Math.max(0, Math.min(selectionStart, value.length));
  const end = Math.max(start, Math.min(selectionEnd, value.length));
  const selectedText = value.slice(start, end);

  if (!outdent && !selectedText.includes("\n")) {
    return {
      replaceStart: start,
      replaceEnd: end,
      replacement: indentUnit,
      nextSelectionStart: start + indentUnit.length,
      nextSelectionEnd: start + indentUnit.length,
    };
  }

  const lineStart = start === 0 ? 0 : value.lastIndexOf("\n", start - 1) + 1;
  const endsAtLineStart = end > start && value[end - 1] === "\n";
  const effectiveEnd = endsAtLineStart ? end - 1 : end;
  const nextNewline = value.indexOf("\n", effectiveEnd);
  const lineEnd = nextNewline === -1 ? value.length : nextNewline;
  const block = value.slice(lineStart, lineEnd);
  const blockLines = block.split("\n");

  if (!outdent) {
    const replacement = blockLines.map((line) => `${indentUnit}${line}`).join("\n");
    return {
      replaceStart: lineStart,
      replaceEnd: lineEnd,
      replacement,
      nextSelectionStart: start + indentUnit.length,
      nextSelectionEnd: end + blockLines.length * indentUnit.length,
    };
  }

  const removedPerLine: number[] = [];
  const nextLines = blockLines.map((line) => {
    if (line.startsWith("\t")) {
      removedPerLine.push(1);
      return line.slice(1);
    }
    let spaces = 0;
    while (spaces < indentUnit.length && line[spaces] === " ") {
      spaces += 1;
    }
    removedPerLine.push(spaces);
    return line.slice(spaces);
  });

  const totalRemoved = removedPerLine.reduce((sum, n) => sum + n, 0);
  if (totalRemoved === 0) return null;

  const firstRemoved = removedPerLine[0] ?? 0;
  const startCol = start - lineStart;
  const nextSelectionStart = start - Math.min(startCol, firstRemoved);

  let nextSelectionEnd: number;
  if (endsAtLineStart) {
    nextSelectionEnd = end - totalRemoved;
  } else {
    const lastIdx = blockLines.length - 1;
    let lastLineStartOffset = 0;
    for (let i = 0; i < lastIdx; i += 1) {
      lastLineStartOffset += (blockLines[i]?.length ?? 0) + 1;
    }
    const removedBeforeLast = totalRemoved - (removedPerLine[lastIdx] ?? 0);
    const endCol = end - (lineStart + lastLineStartOffset);
    nextSelectionEnd = end - (removedBeforeLast + Math.min(endCol, removedPerLine[lastIdx] ?? 0));
  }

  return {
    replaceStart: lineStart,
    replaceEnd: lineEnd,
    replacement: nextLines.join("\n"),
    nextSelectionStart: Math.max(lineStart, nextSelectionStart),
    nextSelectionEnd: Math.max(lineStart, nextSelectionStart, nextSelectionEnd),
  };
}

export function applyUndoSafeTextareaEdit(
  ta: HTMLTextAreaElement,
  edit: IndentEditResult,
): boolean {
  const { replaceStart, replaceEnd, replacement, nextSelectionStart, nextSelectionEnd } = edit;
  if (typeof ta.focus === "function") {
    ta.focus();
  }
  ta.setSelectionRange(replaceStart, replaceEnd);
  let usedExecCommand = false;
  if (typeof document !== "undefined" && typeof document.execCommand === "function") {
    try {
      usedExecCommand = document.execCommand("insertText", false, replacement);
    } catch {
      usedExecCommand = false;
    }
  }
  if (!usedExecCommand) {
    if (typeof ta.setRangeText === "function") {
      ta.setRangeText(replacement, replaceStart, replaceEnd, "end");
    } else {
      const val = ta.value;
      ta.value = `${val.slice(0, replaceStart)}${replacement}${val.slice(replaceEnd)}`;
    }
    if (typeof Event === "function") {
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }
  ta.setSelectionRange(nextSelectionStart, nextSelectionEnd);
  return usedExecCommand;
}

export interface CodeEditorTabProps {
  readonly cwd?: string;
  readonly client?: ZenshiDesktopClient;
  readonly requestedFile?: { readonly path: string; readonly line?: number; readonly nonce: number } | null;
  readonly onOpenInBrowser?: (filePath: string) => void;
}

interface ProjectEditorProps extends CodeEditorTabProps {
  readonly editor: WorkspaceEditor;
  readonly client: ZenshiDesktopClient;
  readonly lastHandledNonceRef: React.RefObject<number>;
}

interface TreeContextMenuState {
  readonly entry: WorkspaceTreeEntry;
  readonly parentDir: string;
  readonly x: number;
  readonly y: number;
}

export function CodeEditorTab(props: CodeEditorTabProps) {
  const { cwd = ".", client = getDesktopClient() } = props;
  const projects = useMemo(() => new Map<string, WorkspaceEditor>(), [client]);
  const nonce = useRef(-1);
  let editor = projects.get(cwd);
  if (!editor) {
    editor = new WorkspaceEditor(cwd, client);
    projects.set(cwd, editor);
  }
  // Remount transient tree/menu state only. Drafts and in-flight writes stay with their project.
  return <ProjectEditor key={cwd} {...props} client={client} editor={editor} lastHandledNonceRef={nonce} />;
}

function ProjectEditor({ editor, client, requestedFile, onOpenInBrowser, lastHandledNonceRef }: ProjectEditorProps) {
  const { cwd } = editor;
  const { t, locale } = useI18n();
  const isZh = locale.startsWith("zh");

  const [treeOpen, setTreeOpen] = useState(true);
  const [filterQuery, setFilterQuery] = useState("");
  const [treeByDir, setTreeByDir] = useState<Readonly<Record<string, readonly WorkspaceTreeEntry[]>>>({});
  const [expandedDirs, setExpandedDirs] = useState<ReadonlySet<string>>(() => new Set([""]));
  const [searchHits, setSearchHits] = useState<readonly { readonly relPath: string; readonly label: string }[]>([]);

  const { buffers, activeId, pendingCloseId, moving, error: loadError } = useSyncExternalStore(
    editor.subscribe, editor.snapshot, editor.snapshot,
  );
  const [editing, setEditMode] = useState(false);
  const [markdownPreview, setMarkdownPreview] = useState(false);
  const [wordWrap, setWordWrap] = useState(false);
  const [savedId, setSavedId] = useState<number | null>(null);
  const justSavedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const setLoadError = (message: string | null) => editor.setError(message);

  useEffect(() => {
    return () => {
      if (justSavedTimerRef.current) clearTimeout(justSavedTimerRef.current);
    };
  }, []);

  // Inline Ctrl+F Find Bar
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findMatchCursor, setFindMatchCursor] = useState(0);
  const findInputRef = useRef<HTMLInputElement | null>(null);

  // File Tree CRUD State
  const [creatingEntry, setCreatingEntry] = useState<{
    readonly parentDir: string;
    readonly kind: "file" | "folder";
  } | null>(null);
  const [newEntryName, setNewEntryName] = useState("");
  const [renamingRelPath, setRenamingRelPath] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [treeContextMenu, setTreeContextMenu] = useState<TreeContextMenuState | null>(null);
  const treeMenuRef = useRef<HTMLDivElement | null>(null);

  const [editors, setEditors] = useState<readonly DetectedExternalEditor[]>([]);
  const [preferredEditor, setPreferredEditor] = useState<ExternalEditorId>("system");
  const [editorMenuOpen, setEditorMenuOpen] = useState(false);
  const editorMenuRef = useRef<HTMLDivElement | null>(null);
  const codeScrollRef = useRef<HTMLDivElement | null>(null);
  const editGutterRef = useRef<HTMLDivElement | null>(null);
  const editTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const wrapMirrorRef = useRef<HTMLDivElement | null>(null);
  const [textareaWidth, setTextareaWidth] = useState(0);
  const [wrappedLineHeights, setWrappedLineHeights] = useState<readonly number[]>([]);

  const activeBuffer = buffers.find((b) => b.id === activeId) ?? null;
  const activeRelPath = activeBuffer?.relPath;
  const editable = Boolean(activeBuffer && canEdit(activeBuffer));
  const editMode = editing && editable;
  const isDirty = Boolean(activeBuffer && needsSave(activeBuffer));
  const saving = activeBuffer?.saving || moving;
  const justSaved = savedId === activeId && savedId !== null;
  const refreshActive = useCallback(() => {
    const id = editor.snapshot().activeId;
    if (id !== null) void editor.refresh(id);
  }, [editor]);

  useEffect(() => {
    refreshActive();
    window.addEventListener("focus", refreshActive);
    return () => window.removeEventListener("focus", refreshActive);
  }, [refreshActive]);

  const isMarkdownFile = Boolean(
    activeBuffer && /\.(?:md|markdown)$/i.test(activeBuffer.relPath),
  );

  const loadDirectory = useCallback(
    async (relDir: string) => {
      try {
        const items = await client.invoke("workspace.listTree", { cwd, relDir });
        setTreeByDir((prev) => ({ ...prev, [relDir]: items }));
      } catch {
        setTreeByDir((prev) => ({ ...prev, [relDir]: [] }));
      }
    },
    [client, cwd],
  );

  const refreshLoadedDirectories = useCallback(async () => {
    refreshActive();
    const dirs = Array.from(expandedDirs);
    await Promise.all(dirs.map((d) => loadDirectory(d)));
  }, [expandedDirs, loadDirectory, refreshActive]);

  useEffect(() => {
    setTreeByDir({});
    setExpandedDirs(new Set([""]));
    void loadDirectory("");
  }, [cwd, loadDirectory]);

  useEffect(() => {
    void client
      .invoke("editors.detect", {})
      .then((res) => {
        setEditors(res.editors);
        setPreferredEditor(res.preferred);
      })
      .catch(() => {});
  }, [client]);

  useEffect(() => {
    if (!editorMenuOpen && !treeContextMenu) return;
    const onDown = (ev: MouseEvent): void => {
      const target = ev.target as Node;
      if (editorMenuOpen && editorMenuRef.current && !editorMenuRef.current.contains(target)) {
        setEditorMenuOpen(false);
      }
      if (treeContextMenu && treeMenuRef.current && !treeMenuRef.current.contains(target)) {
        setTreeContextMenu(null);
      }
    };
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") {
        setEditorMenuOpen(false);
        setTreeContextMenu(null);
      }
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [editorMenuOpen, treeContextMenu]);

  useEffect(() => {
    const q = filterQuery.trim();
    if (!q) {
      setSearchHits([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void client
        .invoke("projects.listContextCandidates", { cwd, query: q })
        .then((cands) => {
          if (cancelled) return;
          setSearchHits(
            cands
              .filter((c) => c.kind === "file")
              .slice(0, 40)
              .map((c) => ({ relPath: c.detail, label: c.label })),
          );
        })
        .catch(() => {
          if (!cancelled) setSearchHits([]);
        });
    }, 90);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [client, cwd, filterQuery]);

  const openFile = useCallback(
    (relOrAbsPath: string, targetLine = 1) => {
      const cleanPath = /^(?:[A-Za-z]:[\\/]|[\\/])/.test(relOrAbsPath)
        ? relOrAbsPath : relOrAbsPath.replace(/^@/, "").trim();
      return editor.open(cleanPath, targetLine);
    },
    [editor],
  );

  useEffect(() => {
    if (!requestedFile || requestedFile.nonce === lastHandledNonceRef.current) return;
    lastHandledNonceRef.current = requestedFile.nonce;
    void openFile(requestedFile.path, requestedFile.line ?? 1);
  }, [requestedFile, openFile, lastHandledNonceRef]);

  // Auto-scroll highlighted viewer or edit textarea to `selectedLine`
  useEffect(() => {
    if (!activeBuffer) return;
    const targetLine = activeBuffer.selectedLine;
    if (!editMode && !markdownPreview && codeScrollRef.current) {
      const row = codeScrollRef.current.querySelector<HTMLElement>(`[data-line="${targetLine}"]`);
      if (row && typeof row.scrollIntoView === "function") {
        row.scrollIntoView({ block: "center" });
      }
    } else if (editMode && editTextareaRef.current) {
      const approxTop = Math.max(0, (targetLine - 3) * 20);
      editTextareaRef.current.scrollTop = approxTop;
      if (editGutterRef.current) {
        editGutterRef.current.scrollTop = approxTop;
      }
    }
  }, [activeBuffer?.relPath, activeBuffer?.selectedLine, editMode, markdownPreview]);

  const saveBuffer = useCallback(
    async (targetBuffer: OpenEditorBuffer, saveAs?: string) => {
      if (!needsSave(targetBuffer) && !saveAs) return;
      const saved = await editor.save(targetBuffer.id, false, saveAs);
      if (saveAs) await refreshLoadedDirectories();
      if (!saved) return;
      if (justSavedTimerRef.current) clearTimeout(justSavedTimerRef.current);
      setSavedId(targetBuffer.id);
      justSavedTimerRef.current = setTimeout(() => setSavedId(null), 1400);
    },
    [editor, refreshLoadedDirectories],
  );

  const handleSave = useCallback(async () => {
    if (!activeBuffer) return;
    await saveBuffer(activeBuffer);
  }, [activeBuffer, saveBuffer]);

  const handleOpenExternal = async (editorId?: ExternalEditorId): Promise<void> => {
    if (!activeBuffer) return;
    const chosen = editorId ?? preferredEditor;
    setEditorMenuOpen(false);
    try {
      await client.invoke("shell.openPath", {
        cwd,
        filePath: activeBuffer.relPath,
        line: activeBuffer.selectedLine,
        editor: chosen,
      });
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCommitCreateEntry = async (): Promise<void> => {
    if (!creatingEntry) return;
    const cleanName = newEntryName.trim().replace(/^[\\/]+|[\\/]+$/g, "");
    setCreatingEntry(null);
    setNewEntryName("");
    if (!cleanName) return;
    const relPath = creatingEntry.parentDir
      ? `${creatingEntry.parentDir}/${cleanName}`
      : cleanName;
    try {
      const res = await client.invoke("workspace.createEntry", {
        cwd,
        relPath,
        kind: creatingEntry.kind,
      });
      await loadDirectory(creatingEntry.parentDir);
      if (creatingEntry.kind === "file") {
        await openFile(res.relPath, 1);
        setEditMode(true);
      } else {
        setExpandedDirs((prev) => new Set([...prev, res.relPath]));
        await loadDirectory(res.relPath);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCommitRenameEntry = async (oldRelPath: string): Promise<void> => {
    const cleanName = renameDraft.trim().replace(/^[\\/]+|[\\/]+$/g, "");
    setRenamingRelPath(null);
    setRenameDraft("");
    if (!cleanName) return;
    const slashIdx = oldRelPath.lastIndexOf("/");
    const parentDir = slashIdx >= 0 ? oldRelPath.slice(0, slashIdx) : "";
    const newRelPath = parentDir ? `${parentDir}/${cleanName}` : cleanName;
    if (newRelPath === oldRelPath) return;
    try {
      const renamed = await editor.rename(oldRelPath, newRelPath);
      if (!renamed) return;
      const dirs = [...expandedDirs].map((dir) => movedPath(dir, oldRelPath, renamed));
      setExpandedDirs(new Set(dirs));
      setTreeByDir({});
      await Promise.all(dirs.map(loadDirectory));
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteEntry = async (entry: WorkspaceTreeEntry, parentDir: string): Promise<void> => {
    try {
      await editor.remove(entry.relPath);
      await loadDirectory(parentDir);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    }
  };

  const toggleFolder = (relDir: string): void => {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(relDir)) {
        next.delete(relDir);
      } else {
        next.add(relDir);
        if (!treeByDir[relDir]) {
          void loadDirectory(relDir);
        }
      }
      return next;
    });
  };

  const lines = useMemo(
    () => (activeBuffer ? activeBuffer.draftContent.split(/\r?\n/) : []),
    [activeBuffer],
  );

  // Measure wrapped logical line heights in edit mode only when word wrap is enabled.
  useEffect(() => {
    if (!editMode || !wordWrap) {
      setTextareaWidth((prev) => (prev === 0 ? prev : 0));
      setWrappedLineHeights((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    const ta = editTextareaRef.current;
    if (!ta) return;
    const syncWidth = (): void => {
      const nextWidth = ta.clientWidth;
      setTextareaWidth((prev) => (prev === nextWidth ? prev : nextWidth));
    };
    syncWidth();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(syncWidth);
    observer.observe(ta);
    return () => {
      observer.disconnect();
    };
  }, [editMode, wordWrap, activeBuffer?.relPath]);

  useLayoutEffect(() => {
    if (!editMode || !wordWrap) return;
    const mirror = wrapMirrorRef.current;
    if (!mirror) return;
    const ta = editTextareaRef.current;
    if (ta && ta.clientWidth !== textareaWidth) {
      setTextareaWidth(ta.clientWidth);
    }
    const nextHeights = Array.from(mirror.children, (child) =>
      Math.max(20, child.getBoundingClientRect().height),
    );
    setWrappedLineHeights((prev) => {
      if (
        prev.length === nextHeights.length &&
        prev.every((h, idx) => Math.abs(h - (nextHeights[idx] ?? 0)) < 0.25)
      ) {
        return prev;
      }
      return nextHeights;
    });
  }, [editMode, wordWrap, textareaWidth, lines]);

  const findMatchLines = useMemo(() => {
    const q = findQuery.trim().toLowerCase();
    if (!q || lines.length === 0) return [];
    const matched: number[] = [];
    for (let i = 0; i < lines.length; i += 1) {
      if ((lines[i] ?? "").toLowerCase().includes(q)) {
        matched.push(i + 1);
      }
    }
    return matched;
  }, [findQuery, lines]);

  const jumpToFindMatch = useCallback(
    (delta: 1 | -1) => {
      if (!activeBuffer || findMatchLines.length === 0) return;
      const nextCursor =
        (findMatchCursor + delta + findMatchLines.length) % findMatchLines.length;
      setFindMatchCursor(nextCursor);
      const targetLine = findMatchLines[nextCursor] ?? 1;
      editor.selectLine(activeBuffer.id, targetLine);
    },
    [activeBuffer, editor, findMatchCursor, findMatchLines],
  );

  const renderCreateInputRow = (parentDir: string, depth: number): React.ReactNode => {
    if (!creatingEntry || creatingEntry.parentDir !== parentDir) return null;
    const padLeft = 8 + depth * 12;
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleCommitCreateEntry();
        }}
        style={{ paddingLeft: `${padLeft}px` }}
        className="flex items-center gap-1 pr-2 py-0.5"
      >
        <input
          type="text"
          value={newEntryName}
          onChange={(e) => setNewEntryName(e.target.value)}
          onBlur={() => {
            void handleCommitCreateEntry();
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setCreatingEntry(null);
              setNewEntryName("");
            }
          }}
          placeholder={
            creatingEntry.kind === "folder"
              ? t("editor.newFolderPlaceholder")
              : t("editor.newFilePlaceholder")
          }
          aria-label="New workspace entry"
          className="h-7 min-w-0 flex-1 rounded border border-zenshi-border-strong bg-zenshi-card px-1.5 font-mono text-xs text-zenshi-fg"
          autoFocus
        />
      </form>
    );
  };

  const renderTreeEntries = (relDir: string, depth: number): React.ReactNode => {
    const list = treeByDir[relDir] ?? [];
    return (
      <>
        {renderCreateInputRow(relDir, depth)}
        {list.map((entry) => {
          const isExpanded = expandedDirs.has(entry.relPath);
          const isSelected = activeRelPath === entry.relPath;
          const padLeft = 8 + depth * 12;

          if (renamingRelPath === entry.relPath) {
            return (
              <form
                key={entry.relPath}
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleCommitRenameEntry(entry.relPath);
                }}
                style={{ paddingLeft: `${padLeft}px` }}
                className="flex items-center gap-1 pr-2 py-0.5"
              >
                <input
                  type="text"
                  value={renameDraft}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  onBlur={() => {
                    void handleCommitRenameEntry(entry.relPath);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      setRenamingRelPath(null);
                      setRenameDraft("");
                    }
                  }}
                  aria-label="Rename workspace entry"
                  className="h-7 min-w-0 flex-1 rounded border border-zenshi-border-strong bg-zenshi-card px-1.5 font-mono text-xs text-zenshi-fg"
                  autoFocus
                />
              </form>
            );
          }

          const openEntryContextMenu = (e: React.MouseEvent) => {
            e.preventDefault();
            setTreeContextMenu({
              entry,
              parentDir: relDir,
              x: Math.min(e.clientX, Math.max(12, window.innerWidth - 180)),
              y: Math.min(e.clientY, Math.max(12, window.innerHeight - 180)),
            });
          };

          if (entry.kind === "folder") {
            return (
              <div key={entry.relPath}>
                <button
                  type="button"
                  onClick={() => toggleFolder(entry.relPath)}
                  onContextMenu={openEntryContextMenu}
                  style={{ paddingLeft: `${padLeft}px` }}
                  className="flex h-7 w-full items-center gap-1.5 pr-2 text-left text-xs text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                >
                  {isExpanded ? (
                    <ChevronDown className="h-3 w-3 shrink-0 text-zenshi-muted" aria-hidden="true" />
                  ) : (
                    <ChevronRight className="h-3 w-3 shrink-0 text-zenshi-muted" aria-hidden="true" />
                  )}
                  {isExpanded ? (
                    <FolderOpen className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
                  ) : (
                    <Folder className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
                  )}
                  <span className="truncate">{entry.name}</span>
                </button>
                {isExpanded ? renderTreeEntries(entry.relPath, depth + 1) : null}
              </div>
            );
          }

          return (
            <button
              key={entry.relPath}
              type="button"
              data-testid={`editor-tree-file-${entry.name}`}
              onClick={() => {
                void openFile(entry.relPath, 1);
              }}
              onContextMenu={openEntryContextMenu}
              style={{ paddingLeft: `${padLeft + 14}px` }}
              className={`flex h-7 w-full items-center gap-1.5 pr-2 text-left text-xs transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                isSelected
                  ? "bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                  : "text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
              }`}
            >
              <FileCode2 className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
              <span className="truncate">{entry.name}</span>
            </button>
          );
        })}
      </>
    );
  };

  const externalButtonLabel =
    preferredEditor === "zed"
      ? t("editor.openInZed")
      : preferredEditor === "vscode"
        ? t("editor.openInVsCode")
        : t("editor.openExternal");

  const pendingCloseBuffer = buffers.find((b) => b.id === pendingCloseId);

  return (
    <div
      data-testid="code-editor-tab"
      onKeyDown={(ev) => {
        if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "s") {
          ev.preventDefault();
          ev.stopPropagation();
          void handleSave();
        } else if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "f" && activeBuffer) {
          ev.preventDefault();
          ev.stopPropagation();
          setFindOpen(true);
          requestAnimationFrame(() => findInputRef.current?.focus());
        }
      }}
      className="flex h-full min-h-0 flex-col bg-zenshi-card text-zenshi-fg"
    >
      {/* Top Editor Strip: Tree Toggle + Multi-Tab Bar + Edit/Save/Find/Wrap/Zed Launcher */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-1 border-b border-zenshi-border px-2">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          <button
            type="button"
            onClick={() => setTreeOpen((v) => !v)}
            aria-label={t("editor.toggleTree")}
            title={t("editor.toggleTree")}
            data-testid="editor-toggle-tree"
            className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
              treeOpen
                ? "bg-[var(--zenshi-fill-muted)] text-zenshi-fg"
                : "text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
            }`}
          >
            <PanelLeft className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          {buffers.map((buf) => {
            const selected = buf.id === activeId;
            const bufDirty = needsSave(buf);
            const fileName = buf.relPath.split("/").pop() ?? buf.relPath;
            return (
              <div
                key={buf.id}
                className={`inline-flex h-7 shrink-0 items-center rounded-md border text-xs transition-colors duration-150 motion-reduce:transition-none ${
                  selected
                    ? "border-zenshi-border-strong bg-[var(--zenshi-fill-subtle)] text-zenshi-fg"
                    : "border-transparent text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                }`}
              >
                <button
                  type="button"
                  onClick={() => editor.activate(buf.id)}
                  title={buf.absPath}
                  className="inline-flex h-7 max-w-[148px] items-center gap-1.5 pl-2 pr-1 text-left focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
                >
                  <span className="truncate">{fileName}</span>
                  {bufDirty ? (
                    <span
                      aria-hidden="true"
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-zenshi-primary"
                    />
                  ) : null}
                </button>
                <button
                  type="button"
                  onClick={() => editor.close(buf.id)}
                  aria-label={`${t("editor.closeTab")} ${fileName}`}
                  title={t("editor.closeTab")}
                  className="inline-flex h-7 w-7 items-center justify-center rounded text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>

        {activeBuffer ? (
          <div className="flex shrink-0 items-center gap-1">
            {!activeBuffer.isBinary ? (
              <>
                {isMarkdownFile && !editMode ? (
                  <button
                    type="button"
                    onClick={() => setMarkdownPreview((v) => !v)}
                    className={`inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                      markdownPreview
                        ? "bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                        : "text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                    }`}
                  >
                    <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>MD</span>
                  </button>
                ) : null}

                {!editable ? (
                  <span
                    title={activeBuffer.truncated ? t("editor.largeFileTitle") : editorNotice(activeBuffer.readOnlyReason ?? "readOnly", isZh)}
                    className="inline-flex h-7 items-center rounded-md bg-[var(--zenshi-warning-soft)] px-2 text-[11px] font-medium text-zenshi-warning"
                  >
                    {activeBuffer.truncated ? t("editor.largeFileBadge") : (isZh ? "只读" : "Read-only")}
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setMarkdownPreview(false);
                      if (!editMode) refreshActive();
                      setEditMode(!editMode);
                    }}
                    data-testid="editor-mode-toggle"
                    className={`inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                      editMode
                        ? "bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                        : "text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                    }`}
                  >
                    {editMode ? (
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>{editMode ? t("editor.doneEditing") : t("editor.edit")}</span>
                  </button>
                )}

                {isDirty || justSaved ? (
                  <button
                    type="button"
                    disabled={!isDirty || saving || !editable || activeBuffer.disk !== undefined}
                    onClick={() => {
                      void handleSave();
                    }}
                    data-testid="editor-save-button"
                    className={`inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                      isDirty
                        ? "bg-zenshi-primary text-zenshi-primary-fg"
                        : "bg-[var(--zenshi-fill-subtle)] text-zenshi-success"
                    }`}
                  >
                    {justSaved && !isDirty ? (
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <Save className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>{justSaved && !isDirty ? t("editor.saved") : t("editor.save")}</span>
                  </button>
                ) : null}

                <button
                  type="button"
                  onClick={() => {
                    setFindOpen((v) => {
                      const next = !v;
                      if (next) requestAnimationFrame(() => findInputRef.current?.focus());
                      return next;
                    });
                  }}
                  aria-label="Find in file"
                  title={formatShortcut("Mod+F")}
                  className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                    findOpen
                      ? "bg-[var(--zenshi-fill-muted)] text-zenshi-fg"
                      : "text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                  }`}
                >
                  <Search className="h-3.5 w-3.5" aria-hidden="true" />
                </button>

                <button
                  type="button"
                  onClick={() => setWordWrap((v) => !v)}
                  aria-label={t("editor.wrap")}
                  title={t("editor.wrap")}
                  className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                    wordWrap
                      ? "bg-[var(--zenshi-fill-muted)] text-zenshi-fg"
                      : "text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                  }`}
                >
                  <WrapText className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </>
            ) : null}

            {activeBuffer && /\.html?$/i.test(activeBuffer.relPath) && onOpenInBrowser ? (
              <button
                type="button"
                data-testid="editor-preview-in-browser"
                onClick={() => onOpenInBrowser(activeBuffer.relPath)}
                title={isZh ? "在内置浏览器中预览" : "Preview in Built-in Browser"}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-zenshi-border px-2 text-xs text-zenshi-fg-secondary outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
              >
                <Globe className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline">{isZh ? "预览" : "Preview"}</span>
              </button>
            ) : null}

            {/* Split External Editor Launcher (Zed / VS Code / System) */}
            <div ref={editorMenuRef} className="relative inline-flex items-center">
              <button
                type="button"
                onClick={() => {
                  void handleOpenExternal();
                }}
                data-testid="editor-open-external"
                title={`${externalButtonLabel} (${activeBuffer.relPath}:${activeBuffer.selectedLine})`}
                className="inline-flex h-7 items-center gap-1 rounded-l-md border border-zenshi-border px-2 text-xs text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
              >
                <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline">{externalButtonLabel}</span>
              </button>
              <button
                type="button"
                onClick={() => setEditorMenuOpen((v) => !v)}
                aria-label={t("editor.chooseExternal")}
                title={t("editor.chooseExternal")}
                className="inline-flex h-7 w-7 items-center justify-center rounded-r-md border border-l-0 border-zenshi-border text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
              >
                <ChevronDown className="h-3 w-3" aria-hidden="true" />
              </button>

              {editorMenuOpen ? (
                <div
                  role="menu"
                  className="absolute top-full right-0 z-30 mt-1 w-44 rounded-lg border border-zenshi-border-strong bg-zenshi-card py-1 text-xs"
                  style={{ boxShadow: "var(--zenshi-shadow-md)" }}
                >
                  {(
                    [
                      { id: "zed" as const, label: t("editor.openInZed") },
                      { id: "vscode" as const, label: t("editor.openInVsCode") },
                      { id: "system" as const, label: t("editor.openExternal") },
                    ] as const
                  ).map((opt) => {
                    const detected = editors.find((e) => e.id === opt.id);
                    const avail = opt.id === "system" || (detected?.available ?? true);
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setPreferredEditor(opt.id);
                          void handleOpenExternal(opt.id);
                        }}
                        className="flex h-8 w-full items-center justify-between px-3 text-left text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                      >
                        <span className={avail ? "" : "text-zenshi-muted"}>{opt.label}</span>
                        {preferredEditor === opt.id ? (
                          <Check className="h-3.5 w-3.5 text-zenshi-primary" aria-hidden="true" />
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>

      {/* Dirty-Tab Close Confirmation Bar */}
      {pendingCloseBuffer ? (
        <div
          role="alertdialog"
          aria-label={isZh ? "未保存的更改" : "Unsaved changes"}
          className="flex items-center justify-between gap-2 border-b border-zenshi-border bg-[var(--zenshi-warning-soft)] px-3 py-1.5 text-xs"
        >
          <span className="truncate font-medium text-zenshi-fg">
            {t("editor.unsavedChanges", { path: pendingCloseBuffer.absPath })}
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              disabled={pendingCloseBuffer.saving || moving || pendingCloseBuffer.disk !== undefined}
              onClick={() => void editor.save(pendingCloseBuffer.id, true)}
              className="inline-flex h-7 items-center rounded-md bg-zenshi-primary px-2.5 font-medium text-zenshi-primary-fg outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] disabled:opacity-50"
            >
              {t("editor.save")}
            </button>
            <button
              type="button"
              disabled={pendingCloseBuffer.saving}
              onClick={() => editor.close(pendingCloseBuffer.id, true)}
              className="inline-flex h-7 items-center rounded-md border border-zenshi-border bg-zenshi-card px-2.5 text-zenshi-danger outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] disabled:opacity-50"
            >
              {t("editor.discard")}
            </button>
            <button
              type="button"
              onClick={() => editor.cancelClose()}
              className="inline-flex h-7 items-center rounded-md border border-zenshi-border bg-zenshi-card px-2 text-zenshi-muted"
            >
              {t("common.cancel")}
            </button>
          </div>
        </div>
      ) : null}

      {/* Inline Ctrl+F Find Bar */}
      {findOpen && activeBuffer && !activeBuffer.isBinary ? (
        <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-zenshi-border bg-zenshi-surface px-2.5 text-xs">
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <Search className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
            <input
              ref={findInputRef}
              type="text"
              value={findQuery}
              onChange={(e) => {
                setFindQuery(e.target.value);
                setFindMatchCursor(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.stopPropagation();
                  jumpToFindMatch(e.shiftKey ? -1 : 1);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setFindOpen(false);
                }
              }}
              placeholder={t("editor.findPlaceholder")}
              aria-label="Find in file"
              className="zenshi-bare-input h-7 min-w-0 flex-1 bg-transparent font-mono text-xs text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)]"
            />
            <span className="shrink-0 font-mono text-[11px] tabular-nums text-zenshi-muted">
              {findMatchLines.length === 0
                ? "0/0"
                : `${Math.min(findMatchCursor + 1, findMatchLines.length)}/${findMatchLines.length}`}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              disabled={findMatchLines.length === 0}
              onClick={() => jumpToFindMatch(-1)}
              aria-label="Previous match"
              className="inline-flex h-7 w-7 items-center justify-center rounded text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:opacity-40"
            >
              <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              disabled={findMatchLines.length === 0}
              onClick={() => jumpToFindMatch(1)}
              aria-label="Next match"
              className="inline-flex h-7 w-7 items-center justify-center rounded text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:opacity-40"
            >
              <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setFindOpen(false)}
              aria-label="Close find bar"
              className="inline-flex h-7 w-7 items-center justify-center rounded text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : null}

      {/* Main Split: Collapsible File Tree + Highlighted / Editable Code Surface */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {treeOpen ? (
          <div
            data-testid="editor-file-tree"
            className="flex w-48 shrink-0 flex-col border-r border-zenshi-border bg-[var(--zenshi-fill-subtle)]"
          >
            <div className="flex h-8 shrink-0 items-center gap-1 border-b border-zenshi-border px-1.5">
              <Search className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
              <input
                type="text"
                value={filterQuery}
                onChange={(e) => setFilterQuery(e.target.value)}
                placeholder={t("editor.filterFiles")}
                aria-label={t("editor.filterFiles")}
                className="zenshi-bare-input h-7 min-w-0 flex-1 bg-transparent text-xs text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)]"
              />
              {filterQuery ? (
                <button
                  type="button"
                  onClick={() => setFilterQuery("")}
                  aria-label={t("editor.clearFilter")}
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setCreatingEntry({ parentDir: "", kind: "file" });
                      setNewEntryName("");
                    }}
                    aria-label={t("editor.newFile")}
                    title={t("editor.newFile")}
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                  >
                    <FilePlus2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCreatingEntry({ parentDir: "", kind: "folder" });
                      setNewEntryName("");
                    }}
                    aria-label={t("editor.newFolder")}
                    title={t("editor.newFolder")}
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                  >
                    <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void refreshLoadedDirectories();
                    }}
                    aria-label={t("editor.refreshTree")}
                    title={t("editor.refreshTree")}
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                  >
                    <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  </button>
                </>
              )}
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto py-1">
              {filterQuery.trim() ? (
                searchHits.length === 0 ? (
                  <div className="px-3 py-4 text-xs text-zenshi-muted">
                    {t("editor.noMatchingFiles")}
                  </div>
                ) : (
                  searchHits.map((hit) => (
                    <button
                      key={hit.relPath}
                      type="button"
                      onClick={() => {
                        void openFile(hit.relPath, 1);
                      }}
                      title={hit.relPath}
                      className={`flex min-h-7 w-full flex-col justify-center px-2.5 py-1 text-left transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                        activeRelPath === hit.relPath
                          ? "bg-[var(--zenshi-fill-muted)] text-zenshi-fg"
                          : "text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                      }`}
                    >
                      <span className="truncate text-xs font-medium">{hit.label}</span>
                      <span className="truncate font-mono text-[11px] text-zenshi-muted">
                        {hit.relPath}
                      </span>
                    </button>
                  ))
                )
              ) : (
                <>
                  {renderTreeEntries("", 0)}
                  {(treeByDir[""]?.length ?? 0) === 0 && !creatingEntry ? (
                    <div className="px-3 py-4 text-xs text-zenshi-muted">
                      {t("editor.emptyFolder")}
                    </div>
                  ) : null}
                </>
              )}
            </div>
          </div>
        ) : null}

        {/* Active Buffer Content Surface */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {loadError ? (
            <div className="flex items-center justify-between border-b border-zenshi-border bg-[var(--zenshi-fill-subtle)] px-3 py-1.5 text-xs text-zenshi-danger">
              <span className="truncate" title={editorNotice(loadError, isZh)}>{editorNotice(loadError, isZh)}</span>
              <button
                type="button"
                onClick={() => setLoadError(null)}
                aria-label="Dismiss error"
                className="inline-flex h-7 w-7 items-center justify-center rounded text-zenshi-muted hover:text-zenshi-fg"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          ) : null}

          {activeBuffer?.disk !== undefined ? (
            <EditorConflict
              key={activeBuffer.id}
              buffer={activeBuffer}
              onRefresh={(discard) => void editor.refresh(activeBuffer.id, discard)}
              onSaveAs={(path) => void saveBuffer(activeBuffer, path)}
            />
          ) : null}
          {activeBuffer?.readOnlyReason && !activeBuffer.isBinary && !activeBuffer.truncated ? (
            <div role="status" className="border-b border-zenshi-border px-3 py-1.5 text-xs text-zenshi-muted">
              {editorNotice(activeBuffer.readOnlyReason, isZh)}
            </div>
          ) : null}
          {!activeBuffer ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
              <FileText className="h-5 w-5 text-zenshi-muted" aria-hidden="true" />
              <p className="text-xs text-zenshi-muted">{adaptShortcutCopy(t("editor.empty"))}</p>
            </div>
          ) : (activeBuffer.imageDataUrl || activeBuffer.mediaUrl) && activeBuffer.isBinary ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex h-7 shrink-0 items-center justify-between gap-2 border-b border-zenshi-border px-3 font-mono text-[11px] text-zenshi-muted">
                <span className="truncate" title={activeBuffer.absPath}>{activeBuffer.relPath}</span>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="tabular-nums">
                    {activeBuffer.sizeBytes >= 1024 * 1024
                      ? `${(activeBuffer.sizeBytes / (1024 * 1024)).toFixed(1)} MB`
                      : `${Math.max(1, Math.round(activeBuffer.sizeBytes / 1024))} KB`}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      void client.invoke("shell.revealPath", { path: activeBuffer.absPath });
                    }}
                    className="rounded px-1.5 py-0.5 text-[11px] text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                  >
                    {isZh ? "在文件夹中显示" : "Reveal"}
                  </button>
                </div>
              </div>
              <div className="flex flex-1 items-center justify-center overflow-auto bg-[var(--zenshi-viewport)] p-4">
                {activeBuffer.mediaKind === "video" && activeBuffer.mediaUrl ? (
                  <video
                    src={activeBuffer.mediaUrl}
                    controls
                    autoPlay
                    loop
                    muted
                    playsInline
                    className="max-h-full max-w-full rounded-md object-contain"
                  />
                ) : (
                  <img
                    src={activeBuffer.imageDataUrl ?? activeBuffer.mediaUrl}
                    alt={activeBuffer.relPath}
                    className="max-h-full max-w-full object-contain"
                  />
                )}
              </div>
            </div>
          ) : activeBuffer.isBinary ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
              <p className="text-xs text-zenshi-muted">{t("editor.binary")}</p>
            </div>
          ) : (
            <>
              {/* Compact Status / Breadcrumb Line */}
              <div className="flex h-7 shrink-0 items-center justify-between gap-2 border-b border-zenshi-border px-3 font-mono text-[11px] text-zenshi-muted">
                <span className="truncate">{activeBuffer.relPath}</span>
                <span className="shrink-0 tabular-nums">
                  {inferLanguageFromPath(activeBuffer.relPath)} · {t("editor.lineShort")}{" "}
                  {activeBuffer.selectedLine}/{lines.length}
                </span>
              </div>

              {markdownPreview && isMarkdownFile && !editMode ? (
                <div
                  data-testid="editor-markdown-preview"
                  className="min-h-0 flex-1 overflow-auto p-5 text-xs leading-relaxed text-zenshi-fg"
                >
                  <MarkdownBody
                    content={activeBuffer.draftContent}
                    onOpenExternalUrl={(url) => {
                      void client.invoke("shell.openExternal", { url }).catch(() => undefined);
                    }}
                    onOpenWorkspaceFile={(filePath, line) => {
                      void openFile(filePath, line ?? 1);
                    }}
                  />
                </div>
              ) : editMode ? (
                <div className="relative flex min-h-0 flex-1 overflow-hidden font-mono text-xs leading-5">
                  <div
                    ref={editGutterRef}
                    aria-hidden="true"
                    className="select-none overflow-hidden border-r border-zenshi-border bg-[var(--zenshi-fill-subtle)] px-2.5 py-2 text-right tabular-nums text-zenshi-muted"
                  >
                    {lines.map((_, idx) => (
                      <div
                        key={idx}
                        style={
                          wordWrap && wrappedLineHeights[idx]
                            ? { height: `${wrappedLineHeights[idx]}px` }
                            : undefined
                        }
                      >
                        {idx + 1}
                      </div>
                    ))}
                  </div>
                  <textarea
                    key={activeBuffer.id}
                    ref={editTextareaRef}
                    value={activeBuffer.draftContent}
                    aria-label={activeBuffer.relPath}
                    data-testid="editor-textarea"
                    spellCheck={false}
                    wrap={wordWrap ? "soft" : "off"}
                    onScroll={(ev) => {
                      if (editGutterRef.current) {
                        editGutterRef.current.scrollTop = ev.currentTarget.scrollTop;
                      }
                    }}
                    onChange={(ev) => {
                      editor.edit(activeBuffer.id, ev.target.value);
                    }}
                    onKeyDown={(ev) => {
                      if (ev.key === "Tab") {
                        ev.preventDefault();
                        const ta = ev.currentTarget;
                        const edit = computeIndentEdit(
                          ta.value,
                          ta.selectionStart,
                          ta.selectionEnd,
                          ev.shiftKey,
                        );
                        if (!edit) return;
                        const usedExecCommand = applyUndoSafeTextareaEdit(ta, edit);
                        if (!usedExecCommand) {
                          editor.edit(activeBuffer.id, ta.value);
                        }
                      }
                    }}
                    className={`zenshi-bare-input box-border h-full min-w-0 flex-1 resize-none overflow-auto bg-transparent p-2 font-mono text-xs leading-5 text-zenshi-fg ${
                      wordWrap ? "whitespace-pre-wrap break-words" : "whitespace-pre"
                    }`}
                  />
                  {wordWrap ? (
                    <div
                      ref={wrapMirrorRef}
                      aria-hidden="true"
                      data-testid="editor-wrap-mirror"
                      style={textareaWidth > 0 ? { width: `${textareaWidth}px` } : undefined}
                      className="pointer-events-none invisible fixed top-0 left-[-9999px] box-border overflow-hidden whitespace-pre-wrap break-words p-2 font-mono text-xs leading-5"
                    >
                      {lines.map((lineText, idx) => (
                        <div key={idx} className="min-h-5 whitespace-pre-wrap break-words">
                          {lineText.length > 0 ? lineText : "\u00A0"}
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : (
                <div
                  ref={codeScrollRef}
                  data-testid="editor-highlighted-view"
                  onDoubleClick={() => {
                    if (editable) {
                      refreshActive();
                      setEditMode(true);
                    }
                  }}
                  className={`min-h-0 flex-1 overflow-auto py-2 font-mono text-xs leading-5 ${
                    wordWrap ? "whitespace-pre-wrap break-words" : "whitespace-pre"
                  }`}
                >
                  {lines.map((lineText, idx) => {
                    const lineNo = idx + 1;
                    const isActiveLine = lineNo === activeBuffer.selectedLine;
                    const isFindHit =
                      findOpen && findQuery.trim().length > 0 && findMatchLines.includes(lineNo);
                    const tokens = tokenizeCodeLine(lineText);
                    return (
                      <div
                        key={lineNo}
                        data-line={lineNo}
                        onClick={() => editor.selectLine(activeBuffer.id, lineNo)}
                        className={`flex min-w-fit px-2 ${
                          isActiveLine
                            ? "bg-[var(--zenshi-fill-muted)]"
                            : isFindHit
                              ? "bg-[var(--zenshi-warning-soft)]"
                              : "hover:bg-[var(--zenshi-hover)]"
                        }`}
                      >
                        <span className="w-10 shrink-0 select-none pr-3 text-right tabular-nums text-zenshi-muted">
                          {lineNo}
                        </span>
                        <span className="min-w-0 flex-1">
                          {tokens.length === 0
                            ? "\u00A0"
                            : tokens.map((tok, tIdx) => (
                                <span
                                  key={tIdx}
                                  style={tok.colorVar ? { color: tok.colorVar } : undefined}
                                >
                                  {tok.text}
                                </span>
                              ))}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* File Tree Right-Click Context Menu */}
      {treeContextMenu ? (
        <div
          ref={treeMenuRef}
          role="menu"
          className="fixed z-50 w-44 rounded-lg border border-zenshi-border-strong bg-zenshi-card py-1 text-xs"
          style={{
            left: `${treeContextMenu.x}px`,
            top: `${treeContextMenu.y}px`,
            boxShadow: "var(--zenshi-shadow-md)",
          }}
        >
          {treeContextMenu.entry.kind === "folder" ? (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const dir = treeContextMenu.entry.relPath;
                  setExpandedDirs((prev) => new Set([...prev, dir]));
                  void loadDirectory(dir);
                  setCreatingEntry({ parentDir: dir, kind: "file" });
                  setNewEntryName("");
                  setTreeContextMenu(null);
                }}
                className="flex h-7 w-full items-center gap-2 px-2.5 text-left text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
              >
                <FilePlus2 className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                <span>{t("editor.newFile")}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const dir = treeContextMenu.entry.relPath;
                  setExpandedDirs((prev) => new Set([...prev, dir]));
                  void loadDirectory(dir);
                  setCreatingEntry({ parentDir: dir, kind: "folder" });
                  setNewEntryName("");
                  setTreeContextMenu(null);
                }}
                className="flex h-7 w-full items-center gap-2 px-2.5 text-left text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
              >
                <FolderPlus className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                <span>{t("editor.newFolder")}</span>
              </button>
            </>
          ) : null}

          {treeContextMenu.entry.kind === "file" &&
          /\.html?$/i.test(treeContextMenu.entry.relPath) ? (
            <div className="mb-0.5 border-b border-zenshi-border pb-0.5">
              {onOpenInBrowser ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const target = treeContextMenu.entry.relPath;
                    setTreeContextMenu(null);
                    onOpenInBrowser(target);
                  }}
                  className="flex h-7 w-full items-center gap-2 px-2.5 text-left text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                >
                  <Globe className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                  <span>{isZh ? "在内置浏览器中打开" : "Open in Built-in Browser"}</span>
                </button>
              ) : null}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const target = treeContextMenu.entry.relPath;
                  setTreeContextMenu(null);
                  void client
                    .invoke("shell.openPath", {
                      cwd,
                      filePath: target,
                      editor: "system",
                    })
                    .catch(() => undefined);
                }}
                className="flex h-7 w-full items-center gap-2 px-2.5 text-left text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
              >
                <ExternalLink className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                <span>{isZh ? "在外部浏览器中打开" : "Open in External Browser"}</span>
              </button>
            </div>
          ) : null}

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setRenamingRelPath(treeContextMenu.entry.relPath);
              setRenameDraft(treeContextMenu.entry.name);
              setTreeContextMenu(null);
            }}
            className="flex h-7 w-full items-center gap-2 px-2.5 text-left text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
          >
            <Pencil className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
            <span>{t("editor.rename")}</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              if (typeof navigator !== "undefined" && navigator.clipboard) {
                void navigator.clipboard.writeText(treeContextMenu.entry.relPath);
              }
              setTreeContextMenu(null);
            }}
            className="flex h-7 w-full items-center gap-2 px-2.5 text-left text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
          >
            <Copy className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
            <span>{t("editor.copyPath")}</span>
          </button>

          <div className="mt-0.5 border-t border-zenshi-border pt-0.5">
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const { entry, parentDir } = treeContextMenu;
                setTreeContextMenu(null);
                void handleDeleteEntry(entry, parentDir);
              }}
              className="flex h-7 w-full items-center gap-2 px-2.5 text-left text-zenshi-danger hover:bg-[var(--zenshi-danger-soft)]"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t("common.delete")}</span>
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
