import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Archive,
  ArchiveRestore,
  Blocks,
  ChevronDown,
  ChevronRight,
  CircleStop,
  Clock,
  Columns2,
  Copy,
  Download,
  GitFork,
  MessageSquare,
  MessageSquareDot,
  MoreVertical,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  Settings,
  ShieldAlert,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import type {
  ApprovalDecisionType,
  AppUpdaterState,
  PendingToolApprovalItem,
  ProjectWorkspace,
  SessionSearchHit,
  SessionSummary,
  SettingsTabId,
  SidebarSectionId,
} from "../../../shared/contracts.js";
import { useI18n } from "../../lib/i18n.js";
import { AgentPulseMatrix } from "../chrome/TitleBar.js";
import {
  AutomationsView,
  type ScheduledTasksPanelProps,
} from "./AutomationsView.js";
import {
  PluginsView,
  type PluginsPanelProps,
  type PluginsTopTabId,
} from "./PluginsView.js";

export {
  AutomationsView,
  AutomationsView as ScheduledTasksPanel,
  PluginsView,
  PluginsView as PluginsPanel,
  type PluginsPanelProps,
  type PluginsTopTabId,
  type ScheduledTasksPanelProps,
};

export type SplitDirection = "horizontal" | "vertical";

export interface SidebarProps {
  readonly open: boolean;
  readonly widthPx: number;
  readonly projects: readonly ProjectWorkspace[];
  readonly activeProjectId: string | null;
  readonly sessions: readonly SessionSummary[];
  readonly activeSessionId: string | null;
  readonly splitSessionId?: string | null;
  readonly activeSection: SidebarSectionId;
  readonly activeRoutingGroupLabel: string;
  readonly scheduledTasksCount: number;
  readonly enabledPluginsCount: number;
  readonly threadDraftIds: ReadonlySet<string>;
  readonly pendingApprovals?: readonly PendingToolApprovalItem[];
  readonly onRespondApproval?: (requestId: string, decision: ApprovalDecisionType) => void;
  readonly onNewConversation: (projectId?: string) => void;
  readonly onSelectProject: (projectId: string | null) => void;
  readonly onOpenProjectPath: (path: string) => void;
  readonly onSelectSession: (sessionId: string) => void;
  readonly onTogglePinSession?: (sessionId: string) => void;
  readonly onToggleArchiveSession?: (sessionId: string, archived?: boolean) => void;
  readonly onToggleUnreadSession?: (sessionId: string, unread?: boolean) => void;
  readonly onRenameSession?: (sessionId: string, title: string) => void;
  readonly onDuplicateSession?: (sessionId: string, openInSplit?: SplitDirection) => void;
  readonly onSplitSession?: (
    sessionId: string,
    action: "right" | "down" | "replace-new" | "remove",
  ) => void;
  readonly onCopySessionMeta?: (label: string, value: string) => void;
  readonly onStopSession?: (sessionId: string) => void;
  readonly onExportSession?: (sessionId: string) => void;
  readonly onDeleteSession?: (sessionId: string) => void;
  readonly onSearchSessions?: (query: string) => Promise<readonly SessionSearchHit[]>;
  readonly onSelectSection: (section: SidebarSectionId) => void;
  readonly onOpenSettingsTab: (tab: SettingsTabId) => void;
  readonly updaterState?: AppUpdaterState | null;
  readonly onDownloadUpdate?: () => void;
  readonly onInstallUpdate?: () => void;
}

function formatRelativeTime(timestamp: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return "1m";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`;
  return `${Math.floor(diffSec / 86400)}d`;
}

interface ContextMenuState {
  readonly sessionId: string;
  readonly x: number;
  readonly y: number;
}

export function Sidebar({
  open,
  widthPx,
  projects,
  activeProjectId,
  sessions,
  activeSessionId,
  splitSessionId = null,
  activeSection,
  threadDraftIds,
  pendingApprovals = [],
  onRespondApproval,
  onNewConversation,
  onSelectSession,
  onTogglePinSession,
  onToggleArchiveSession,
  onToggleUnreadSession,
  onRenameSession,
  onDuplicateSession,
  onSplitSession,
  onCopySessionMeta,
  onStopSession,
  onExportSession,
  onDeleteSession,
  onSelectSection,
  updaterState,
  onDownloadUpdate,
  onInstallUpdate,
}: SidebarProps) {
  const { t, locale } = useI18n();
  const isZh = locale.startsWith("zh");
  const [filterByProject, setFilterByProject] = useState(false);
  const [collapsedBuckets, setCollapsedBuckets] = useState<Readonly<Record<string, boolean>>>({
    archived: true,
  });
  const [confirmDeleteSessionId, setConfirmDeleteSessionId] = useState<string | null>(null);
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState<string>("");
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [openSubmenu, setOpenSubmenu] = useState<"copy" | "fork" | "split" | null>(null);
  const [hoverApprovalCard, setHoverApprovalCard] = useState<{
    readonly sessionId: string;
    readonly top: number;
  } | null>(null);
  const hoverCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);

  const pendingApprovalBySession = useMemo(() => {
    const map = new Map<string, PendingToolApprovalItem>();
    for (const item of pendingApprovals) {
      if (item.sessionId && !map.has(item.sessionId)) {
        map.set(item.sessionId, item);
      }
    }
    return map;
  }, [pendingApprovals]);

  useEffect(() => {
    if (!contextMenu) {
      setOpenSubmenu(null);
      return;
    }
    const handlePointerDown = (ev: PointerEvent) => {
      if (contextMenuRef.current && !contextMenuRef.current.contains(ev.target as Node)) {
        setContextMenu(null);
        setOpenSubmenu(null);
      }
    };
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        setContextMenu(null);
        setOpenSubmenu(null);
      }
    };
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [contextMenu]);

  const visibleSessions = useMemo(() => {
    const base =
      filterByProject && activeProjectId
        ? sessions.filter((s) => s.projectId === activeProjectId)
        : [...sessions];
    const meaningful = base.filter(
      (s) =>
        s.messageCount > 0 ||
        Boolean(s.pinned) ||
        Boolean(s.archived) ||
        threadDraftIds?.has(s.id),
    );
    return [...meaningful].sort((a, b) => b.updatedAt - a.updatedAt);
  }, [sessions, filterByProject, activeProjectId, threadDraftIds]);

  const { needsInputList, pinnedList, workingList, idleList, archivedList } = useMemo(() => {
    const needsInput: SessionSummary[] = [];
    const pinned: SessionSummary[] = [];
    const working: SessionSummary[] = [];
    const idle: SessionSummary[] = [];
    const archived: SessionSummary[] = [];

    for (const s of visibleSessions) {
      if (s.archived) {
        archived.push(s);
      } else if (s.status === "waiting") {
        needsInput.push(s);
      } else if (s.pinned) {
        pinned.push(s);
      } else if (s.status === "working") {
        working.push(s);
      } else {
        idle.push(s);
      }
    }
    return {
      needsInputList: needsInput,
      pinnedList: pinned,
      workingList: working,
      idleList: idle,
      archivedList: archived,
    };
  }, [visibleSessions]);

  if (!open) return null;

  const commitInlineRename = (sessionId: string) => {
    const trimmed = editingTitle.trim();
    setEditingSessionId(null);
    if (trimmed && onRenameSession) {
      onRenameSession(sessionId, trimmed);
    }
  };

  const contextTarget = contextMenu
    ? sessions.find((s) => s.id === contextMenu.sessionId) ?? null
    : null;

  const renderSessionRow = (session: SessionSummary) => {
    const isSelected = activeSection === "chat" && session.id === activeSessionId;
    const hasDraft = Boolean(threadDraftIds?.has(session.id)) && !isSelected;
    const isWorking = session.status === "working";
    const isWaiting = session.status === "waiting";
    const isError = session.status === "error";
    const hasUnread =
      session.unreadCount > 0 && !isSelected && !isWorking && !isWaiting && !isError;
    const isEditing = editingSessionId === session.id;

    if (isEditing) {
      return (
        <form
          key={session.id}
          onSubmit={(e) => {
            e.preventDefault();
            commitInlineRename(session.id);
          }}
          className="px-1 py-0.5"
        >
          <input
            type="text"
            value={editingTitle}
            onChange={(e) => setEditingTitle(e.target.value)}
            onBlur={() => commitInlineRename(session.id)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setEditingSessionId(null);
              }
            }}
            aria-label={t("sidebar.rename")}
            className="h-8 w-full rounded-md border border-zenshi-border-strong bg-zenshi-card px-2.5 text-sm text-zenshi-fg"
            autoFocus
          />
        </form>
      );
    }

    const rowPendingApproval = isWaiting ? pendingApprovalBySession.get(session.id) : undefined;

    return (
      <div
        key={session.id}
        data-selected={isSelected ? "true" : undefined}
        data-thread-status={session.status}
        onMouseEnter={(e) => {
          if (!rowPendingApproval || !onRespondApproval) return;
          if (hoverCloseTimerRef.current) {
            clearTimeout(hoverCloseTimerRef.current);
            hoverCloseTimerRef.current = null;
          }
          const rect = e.currentTarget.getBoundingClientRect();
          setHoverApprovalCard({
            sessionId: session.id,
            top: Math.max(44, Math.min(rect.top - 8, window.innerHeight - 210)),
          });
        }}
        onMouseLeave={() => {
          if (!rowPendingApproval) return;
          hoverCloseTimerRef.current = setTimeout(() => {
            setHoverApprovalCard((cur) => (cur?.sessionId === session.id ? null : cur));
          }, 180);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          const menuX = Math.max(12, Math.min(e.clientX, window.innerWidth - 220));
          const menuY = Math.max(12, Math.min(e.clientY, window.innerHeight - 310));
          setConfirmDeleteSessionId(null);
          setOpenSubmenu(null);
          setContextMenu({ sessionId: session.id, x: menuX, y: menuY });
        }}
        className={`zenshi-row group/thread relative flex w-full items-center rounded-lg text-sm transition-colors duration-150 ease-out motion-reduce:transition-none ${
          isSelected
            ? "bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
            : "text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
        }`}
      >
        <button
          type="button"
          onClick={() => {
            onSelectSection("chat");
            onSelectSession(session.id);
          }}
          aria-current={isSelected ? "page" : undefined}
          title={session.title}
          className="flex min-h-9 min-w-0 flex-1 items-center py-1.5 pr-12 pl-2.5 text-left"
        >
          <span
            className={`min-w-0 flex-1 truncate ${
              hasUnread || isWorking || isWaiting ? "text-zenshi-fg" : ""
            }`}
          >
            {session.title === "New Conversation" ? t("sidebar.newConversation") : session.title}
          </span>
        </button>

        <span className="pointer-events-none absolute right-2.5 flex items-center transition-opacity duration-150 group-focus-within/thread:opacity-0 group-hover/thread:opacity-0 motion-reduce:transition-none">
          {isWorking ? (
            <AgentPulseMatrix
              className="text-zenshi-fg-secondary"
              testId="status-loading-spinner"
            />
          ) : isWaiting ? (
            <ShieldAlert
              className="h-3.5 w-3.5 text-zenshi-warning"
              aria-label="Waiting for confirmation"
              data-testid="status-pending-interaction"
            />
          ) : isError ? (
            <AlertCircle
              className="h-3.5 w-3.5 text-zenshi-danger"
              aria-label="Execution error"
              data-testid="status-error-indicator"
            />
          ) : hasDraft ? (
            <span className="rounded-md bg-[var(--zenshi-warning-soft)] px-1.5 text-xs text-zenshi-warning">
              {t("sidebar.draft")}
            </span>
          ) : hasUnread ? (
            <span
              data-testid="status-unread-dot"
              className="h-2 w-2 shrink-0 rounded-full bg-zenshi-primary"
              aria-label={`${session.unreadCount} unread`}
            />
          ) : (
            <span className="tabular-nums text-xs text-zenshi-muted">
              {formatRelativeTime(session.updatedAt)}
            </span>
          )}
        </span>

        <div className="zenshi-row-actions pointer-events-none absolute inset-y-0 right-0 flex items-center gap-0.5 rounded-r-lg pr-1.5 pl-6 opacity-0 transition-opacity duration-150 group-focus-within/thread:pointer-events-auto group-focus-within/thread:opacity-100 group-hover/thread:pointer-events-auto group-hover/thread:opacity-100 motion-reduce:transition-none">
          {onToggleArchiveSession ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleArchiveSession(session.id, !session.archived);
              }}
              aria-label={
                session.archived
                  ? isZh
                    ? "还原"
                    : "Restore"
                  : isZh
                    ? "归档"
                    : "Archive"
              }
              title={
                session.archived
                  ? isZh
                    ? "还原"
                    : "Restore"
                  : isZh
                    ? "归档"
                    : "Archive"
              }
              className="inline-flex h-7 w-7 items-center justify-center rounded-full text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-press)] hover:text-zenshi-fg motion-reduce:transition-none"
            >
              {session.archived ? (
                <ArchiveRestore className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Archive className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
          ) : null}
          <button
            type="button"
            data-testid="conversation-kebab"
            onClick={(e) => {
              e.stopPropagation();
              const rect = e.currentTarget.getBoundingClientRect();
              setConfirmDeleteSessionId(null);
              setOpenSubmenu(null);
              setContextMenu({
                sessionId: session.id,
                x: Math.max(12, Math.min(rect.left, window.innerWidth - 220)),
                y: Math.max(12, Math.min(rect.bottom + 4, window.innerHeight - 310)),
              });
            }}
            aria-label={isZh ? "更多选项" : "More options"}
            aria-haspopup="menu"
            className="inline-flex h-7 w-7 items-center justify-center rounded-full text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-press)] hover:text-zenshi-fg motion-reduce:transition-none"
          >
            <MoreVertical className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  };

  const renderFilterToggle = () =>
    activeProjectId ? (
      <button
        type="button"
        onClick={() => setFilterByProject((v) => !v)}
        aria-pressed={filterByProject}
        aria-label={
          filterByProject ? t("sidebar.filterAllProjects") : t("sidebar.filterCurrentProject")
        }
        title={
          filterByProject ? t("sidebar.filterAllProjects") : t("sidebar.filterCurrentProject")
        }
        className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors duration-150 motion-reduce:transition-none ${
          filterByProject
            ? "bg-[var(--zenshi-fill-muted)] text-zenshi-fg"
            : "text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
        }`}
      >
        <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    ) : null;

  const firstVisibleBucket: "needsInput" | "pinned" | "working" | "idle" | null =
    needsInputList.length > 0
      ? "needsInput"
      : pinnedList.length > 0
        ? "pinned"
        : workingList.length > 0
          ? "working"
          : idleList.length > 0
            ? "idle"
            : null;

  return (
    <aside
      aria-label="Workbench navigation"
      className="flex h-full shrink-0 select-none flex-col bg-zenshi-sidebar text-zenshi-fg"
      style={{ width: `${widthPx}px` }}
      data-testid="workbench-sidebar"
    >
      {/* Top Primary Block */}
      <div className="space-y-1 px-2.5 pt-1.5 pb-2">
        <button
          type="button"
          onClick={() => onNewConversation(activeProjectId ?? undefined)}
          title={`${t("sidebar.newConversation")} (Ctrl+N)`}
          className="zenshi-sidebar-raised group/nav flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-sm font-normal text-zenshi-fg motion-reduce:transition-none"
        >
          <Plus className="h-4 w-4 shrink-0 text-zenshi-fg-secondary" aria-hidden="true" />
          <span className="truncate">{t("sidebar.newConversation")}</span>
          <kbd
            aria-hidden="true"
            className="zenshi-keycap ml-auto -mr-0.5 hidden group-focus-visible/nav:inline-flex group-hover/nav:inline-flex"
          >
            Ctrl+N
          </kbd>
        </button>

        <nav aria-label="Primary destinations" className="space-y-0.5 pt-1">
          <button
            type="button"
            onClick={() => onSelectSection("scheduled")}
            aria-current={activeSection === "scheduled" ? "page" : undefined}
            title={`${t("sidebar.scheduled")} (Ctrl+Shift+A)`}
            className={`group/nav flex min-h-9 w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-sm font-normal transition-colors duration-150 ease-out motion-reduce:transition-none ${
              activeSection === "scheduled"
                ? "bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                : "text-zenshi-fg hover:bg-[var(--zenshi-hover)]"
            }`}
          >
            <span className="inline-flex min-w-0 items-center gap-2">
              <Clock className="h-4 w-4 shrink-0 text-zenshi-fg-secondary" aria-hidden="true" />
              <span className="truncate">{t("sidebar.scheduled")}</span>
            </span>
            <kbd
              aria-hidden="true"
              className="zenshi-keycap -mr-0.5 hidden group-focus-visible/nav:inline-flex group-hover/nav:inline-flex"
            >
              Ctrl+Shift+A
            </kbd>
          </button>

          <button
            type="button"
            onClick={() => onSelectSection("plugins")}
            aria-current={activeSection === "plugins" ? "page" : undefined}
            title={`${t("sidebar.plugins")} (Ctrl+Shift+X)`}
            className={`group/nav flex min-h-9 w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-sm font-normal transition-colors duration-150 ease-out motion-reduce:transition-none ${
              activeSection === "plugins"
                ? "bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                : "text-zenshi-fg hover:bg-[var(--zenshi-hover)]"
            }`}
          >
            <span className="inline-flex min-w-0 items-center gap-2">
              <Blocks className="h-4 w-4 shrink-0 text-zenshi-fg-secondary" aria-hidden="true" />
              <span className="truncate">{t("sidebar.plugins")}</span>
            </span>
            <kbd
              aria-hidden="true"
              className="zenshi-keycap -mr-0.5 hidden group-focus-visible/nav:inline-flex group-hover/nav:inline-flex"
            >
              Ctrl+Shift+X
            </kbd>
          </button>
        </nav>
      </div>

      {/* Middle Scrollable Conversation Feed: Needs Input / Pinned / Working / Idle */}
      <div className="flex min-h-0 flex-1 flex-col space-y-3.5 overflow-y-auto px-2.5 pt-2 pb-2">
        {needsInputList.length > 0 ? (
          <div className="space-y-0.5">
            <div className="group/sec flex h-8 items-center justify-between px-2 text-xs font-medium text-zenshi-warning">
              <button
                type="button"
                aria-expanded={!collapsedBuckets["needsInput"]}
                onClick={() =>
                  setCollapsedBuckets((p) => ({ ...p, needsInput: !p["needsInput"] }))
                }
                className="inline-flex items-center gap-1 text-left"
              >
                <span>{t("sidebar.needsInput")}</span>
                <span className="rounded-md bg-[var(--zenshi-warning-soft)] px-1.5 font-mono tabular-nums">
                  {needsInputList.length}
                </span>
                {collapsedBuckets["needsInput"] ? (
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-75" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-0 transition-opacity duration-150 group-hover/sec:opacity-75 motion-reduce:transition-none" aria-hidden="true" />
                )}
              </button>
              {firstVisibleBucket === "needsInput" ? renderFilterToggle() : null}
            </div>
            {!collapsedBuckets["needsInput"] ? needsInputList.map(renderSessionRow) : null}
          </div>
        ) : null}

        {pinnedList.length > 0 ? (
          <div className="space-y-0.5">
            <div className="group/sec flex h-8 items-center justify-between px-2 text-xs font-normal text-zenshi-muted">
              <button
                type="button"
                aria-expanded={!collapsedBuckets["pinned"]}
                onClick={() =>
                  setCollapsedBuckets((p) => ({ ...p, pinned: !p["pinned"] }))
                }
                className="inline-flex items-center gap-1 text-left hover:text-zenshi-fg"
              >
                <span>{t("sidebar.pinned")}</span>
                {collapsedBuckets["pinned"] ? (
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-75" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-0 transition-opacity duration-150 group-hover/sec:opacity-75 motion-reduce:transition-none" aria-hidden="true" />
                )}
              </button>
              {firstVisibleBucket === "pinned" ? renderFilterToggle() : null}
            </div>
            {!collapsedBuckets["pinned"] ? pinnedList.map(renderSessionRow) : null}
          </div>
        ) : null}

        {workingList.length > 0 ? (
          <div className="space-y-0.5">
            <div className="group/sec flex h-8 items-center justify-between px-2 text-xs font-normal text-zenshi-muted">
              <button
                type="button"
                aria-expanded={!collapsedBuckets["working"]}
                onClick={() =>
                  setCollapsedBuckets((p) => ({ ...p, working: !p["working"] }))
                }
                className="inline-flex items-center gap-1 text-left hover:text-zenshi-fg"
              >
                <span>{t("sidebar.working")}</span>
                {collapsedBuckets["working"] ? (
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-75" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-0 transition-opacity duration-150 group-hover/sec:opacity-75 motion-reduce:transition-none" aria-hidden="true" />
                )}
              </button>
              {firstVisibleBucket === "working" ? renderFilterToggle() : null}
            </div>
            {!collapsedBuckets["working"] ? workingList.map(renderSessionRow) : null}
          </div>
        ) : null}

        {idleList.length > 0 ? (
          <div className="space-y-0.5">
            <div className="group/sec flex h-8 items-center justify-between px-2 text-xs font-normal text-zenshi-muted">
              <button
                type="button"
                aria-expanded={!collapsedBuckets["idle"]}
                onClick={() =>
                  setCollapsedBuckets((p) => ({ ...p, idle: !p["idle"] }))
                }
                className="inline-flex items-center gap-1 text-left hover:text-zenshi-fg"
              >
                <span>{t("sidebar.idle")}</span>
                {collapsedBuckets["idle"] ? (
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-75" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-0 transition-opacity duration-150 group-hover/sec:opacity-75 motion-reduce:transition-none" aria-hidden="true" />
                )}
              </button>
              {firstVisibleBucket === "idle" ? renderFilterToggle() : null}
            </div>
            {!collapsedBuckets["idle"] ? idleList.map(renderSessionRow) : null}
          </div>
        ) : null}

        {archivedList.length > 0 ? (
          <div className="space-y-0.5 pt-1">
            <div className="group/sec flex h-8 items-center justify-between px-2 text-xs font-normal text-zenshi-muted">
              <button
                type="button"
                aria-expanded={!collapsedBuckets["archived"]}
                onClick={() =>
                  setCollapsedBuckets((p) => ({ ...p, archived: !p["archived"] }))
                }
                className="inline-flex items-center gap-1.5 text-left hover:text-zenshi-fg"
              >
                <span>{isZh ? "已归档" : "Archived"}</span>
                <span className="font-mono text-[11px] tabular-nums opacity-75">
                  {archivedList.length}
                </span>
                {collapsedBuckets["archived"] ? (
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-75" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-75" aria-hidden="true" />
                )}
              </button>
            </div>
            {!collapsedBuckets["archived"] ? archivedList.map(renderSessionRow) : null}
          </div>
        ) : null}
      </div>

      {/* Non-Clipped Floating Conversation Context Menu (`side="bottom" align="start"`) */}
      {contextMenu && contextTarget ? (
        <div
          ref={contextMenuRef}
          role="menu"
          data-testid="conversation-context-menu"
          aria-label={contextTarget.title}
          className="fixed z-50 min-w-[188px] rounded-lg border border-zenshi-border-strong bg-zenshi-card p-0.5 text-[13px]"
          style={{
            left: `${contextMenu.x}px`,
            top: `${contextMenu.y}px`,
            boxShadow: "var(--zenshi-shadow-md)",
          }}
        >
          {contextTarget.archived ? (
            <>
              {onToggleArchiveSession ? (
                <button
                  type="button"
                  role="menuitem"
                  data-testid="conversation-restore-menu-item"
                  onClick={() => {
                    onToggleArchiveSession(contextTarget.id, false);
                    setContextMenu(null);
                  }}
                  className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                >
                  <ArchiveRestore className="h-4 w-4 shrink-0 text-zenshi-muted" aria-hidden="true" />
                  <span>{isZh ? "还原" : "Restore"}</span>
                </button>
              ) : null}

              {onDeleteSession ? (
                <button
                  type="button"
                  role="menuitem"
                  data-testid="conversation-delete-menu-item"
                  onClick={() => {
                    if (confirmDeleteSessionId === contextTarget.id) {
                      onDeleteSession(contextTarget.id);
                      setConfirmDeleteSessionId(null);
                      setContextMenu(null);
                    } else {
                      setConfirmDeleteSessionId(contextTarget.id);
                    }
                  }}
                  className={`flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left transition-colors duration-150 motion-reduce:transition-none ${
                    confirmDeleteSessionId === contextTarget.id
                      ? "bg-[var(--zenshi-danger-soft)] font-medium text-zenshi-danger"
                      : "text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                  }`}
                >
                  <Trash2
                    className={`h-4 w-4 shrink-0 ${
                      confirmDeleteSessionId === contextTarget.id
                        ? "text-zenshi-danger"
                        : "text-zenshi-muted"
                    }`}
                    aria-hidden="true"
                  />
                  <span>
                    {confirmDeleteSessionId === contextTarget.id
                      ? t("common.confirm")
                      : isZh
                        ? "永久删除"
                        : "Delete Permanently"}
                  </span>
                </button>
              ) : null}
            </>
          ) : (
            <>
              {/* Group 1: Rename · Pin/Unpin · Mark Unread/Read */}
              {onRenameSession ? (
                <button
                  type="button"
                  role="menuitem"
                  data-testid="conversation-rename-menu-item"
                  onMouseEnter={() => setOpenSubmenu(null)}
                  onClick={() => {
                    setEditingSessionId(contextTarget.id);
                    setEditingTitle(contextTarget.title);
                    setContextMenu(null);
                  }}
                  className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                >
                  <Pencil className="h-4 w-4 shrink-0 text-zenshi-muted" aria-hidden="true" />
                  <span>{isZh ? "重命名" : "Rename"}</span>
                </button>
              ) : null}

              {onTogglePinSession ? (
                <button
                  type="button"
                  role="menuitem"
                  data-testid="conversation-pin-menu-item"
                  onMouseEnter={() => setOpenSubmenu(null)}
                  onClick={() => {
                    onTogglePinSession(contextTarget.id);
                    setContextMenu(null);
                  }}
                  className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                >
                  {contextTarget.pinned ? (
                    <PinOff className="h-4 w-4 shrink-0 text-zenshi-muted" aria-hidden="true" />
                  ) : (
                    <Pin className="h-4 w-4 shrink-0 text-zenshi-muted" aria-hidden="true" />
                  )}
                  <span>
                    {contextTarget.pinned
                      ? isZh
                        ? "取消固定"
                        : "Unpin"
                      : isZh
                        ? "固定"
                        : "Pin"}
                  </span>
                </button>
              ) : null}

              {onToggleUnreadSession ? (
                <button
                  type="button"
                  role="menuitem"
                  data-testid="conversation-mark-read-menu-item"
                  onMouseEnter={() => setOpenSubmenu(null)}
                  onClick={() => {
                    onToggleUnreadSession(contextTarget.id, contextTarget.unreadCount === 0);
                    setContextMenu(null);
                  }}
                  className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                >
                  {contextTarget.unreadCount > 0 ? (
                    <MessageSquare className="h-4 w-4 shrink-0 text-zenshi-muted" aria-hidden="true" />
                  ) : (
                    <MessageSquareDot className="h-4 w-4 shrink-0 text-zenshi-muted" aria-hidden="true" />
                  )}
                  <span>
                    {contextTarget.unreadCount > 0
                      ? isZh
                        ? "标记为已读"
                        : "Mark Read"
                      : isZh
                        ? "标记为未读"
                        : "Mark Unread"}
                  </span>
                </button>
              ) : null}

              {/* Group 2: Copy > · Fork > · Split > */}
              <div className="my-1 border-t border-zenshi-border" role="separator" />

              {/* Submenu: Copy > */}
              <div
                className="relative"
                onMouseEnter={() => setOpenSubmenu("copy")}
              >
                <button
                  type="button"
                  role="menuitem"
                  aria-haspopup="menu"
                  aria-expanded={openSubmenu === "copy"}
                  data-testid="conversation-copy-submenu"
                  onClick={() => setOpenSubmenu((s) => (s === "copy" ? null : "copy"))}
                  className="flex h-8 w-full items-center justify-between gap-2.5 rounded-md px-2.5 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                >
                  <span className="inline-flex items-center gap-2.5">
                    <Copy className="h-4 w-4 shrink-0 text-zenshi-muted" aria-hidden="true" />
                    <span>{isZh ? "复制" : "Copy"}</span>
                  </span>
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
                </button>

                {openSubmenu === "copy" ? (
                  <div
                    role="menu"
                    className="absolute top-0 left-full z-50 ml-1 min-w-[180px] rounded-md border border-zenshi-border-strong bg-zenshi-card p-1 text-[13px]"
                    style={{ boxShadow: "var(--zenshi-shadow-md)" }}
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        const titleText =
                          contextTarget.title === "New Conversation"
                            ? t("sidebar.newConversation")
                            : contextTarget.title;
                        onCopySessionMeta?.(
                          isZh ? "对话名称" : "Conversation Name",
                          titleText,
                        );
                        setContextMenu(null);
                      }}
                      className="flex h-8 w-full items-center rounded-md px-2.5 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                    >
                      {isZh ? "对话名称" : "Conversation Name"}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        onCopySessionMeta?.(
                          isZh ? "对话 ID" : "Conversation ID",
                          contextTarget.id,
                        );
                        setContextMenu(null);
                      }}
                      className="flex h-8 w-full items-center rounded-md px-2.5 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                    >
                      {isZh ? "对话 ID" : "Conversation ID"}
                    </button>
                    {(() => {
                      const proj = projects.find((p) => p.id === contextTarget.projectId);
                      const wsName = proj?.name || contextTarget.cwd;
                      return wsName ? (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            onCopySessionMeta?.(
                              isZh ? "工作区名称" : "Workspace Name",
                              wsName,
                            );
                            setContextMenu(null);
                          }}
                          className="flex h-8 w-full items-center rounded-md px-2.5 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                        >
                          {isZh ? "工作区名称" : "Workspace Name"}
                        </button>
                      ) : null;
                    })()}
                    {onExportSession ? (
                      <>
                        <div className="my-1 border-t border-zenshi-border" role="separator" />
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            onExportSession(contextTarget.id);
                            setContextMenu(null);
                          }}
                          className="flex h-8 w-full items-center rounded-md px-2.5 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                        >
                          {t("sidebar.exportMarkdown")}
                        </button>
                      </>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {/* Submenu: Fork > */}
              {onDuplicateSession ? (
                <div
                  className="relative"
                  onMouseEnter={() => setOpenSubmenu("fork")}
                >
                  <button
                    type="button"
                    role="menuitem"
                    aria-haspopup="menu"
                    aria-expanded={openSubmenu === "fork"}
                    data-testid="conversation-fork-submenu"
                    onClick={() => setOpenSubmenu((s) => (s === "fork" ? null : "fork"))}
                    className="flex h-8 w-full items-center justify-between gap-2.5 rounded-md px-2.5 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                  >
                    <span className="inline-flex items-center gap-2.5">
                      <GitFork className="h-4 w-4 shrink-0 text-zenshi-muted" aria-hidden="true" />
                      <span>Fork</span>
                    </span>
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
                  </button>

                  {openSubmenu === "fork" ? (
                    <div
                      role="menu"
                      className="absolute top-0 left-full z-50 ml-1 min-w-[184px] rounded-md border border-zenshi-border-strong bg-zenshi-card p-1 text-[13px]"
                      style={{ boxShadow: "var(--zenshi-shadow-md)" }}
                    >
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          onDuplicateSession(contextTarget.id);
                          setContextMenu(null);
                        }}
                        className="flex h-8 w-full items-center rounded-md px-2.5 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                      >
                        {isZh ? "Fork 为新对话" : "Fork Conversation"}
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          onDuplicateSession(contextTarget.id, "horizontal");
                          setContextMenu(null);
                        }}
                        className="flex h-8 w-full items-center rounded-md px-2.5 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                      >
                        {isZh ? "Fork 并向右分屏" : "Fork to Right Split"}
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {/* Submenu: Split > */}
              {onSplitSession ? (
                <div
                  className="relative"
                  onMouseEnter={() => setOpenSubmenu("split")}
                >
                  <button
                    type="button"
                    role="menuitem"
                    aria-haspopup="menu"
                    aria-expanded={openSubmenu === "split"}
                    data-testid="conversation-split-submenu"
                    onClick={() => setOpenSubmenu((s) => (s === "split" ? null : "split"))}
                    className="flex h-8 w-full items-center justify-between gap-2.5 rounded-md px-2.5 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                  >
                    <span className="inline-flex items-center gap-2.5">
                      <Columns2 className="h-4 w-4 shrink-0 text-zenshi-muted" aria-hidden="true" />
                      <span>{isZh ? "分屏" : "Split"}</span>
                    </span>
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
                  </button>

                  {openSubmenu === "split" ? (
                    <div
                      role="menu"
                      className="absolute top-0 left-full z-50 ml-1 min-w-[184px] rounded-md border border-zenshi-border-strong bg-zenshi-card p-1 text-[13px]"
                      style={{ boxShadow: "var(--zenshi-shadow-md)" }}
                    >
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          onSplitSession(contextTarget.id, "right");
                          setContextMenu(null);
                        }}
                        className="flex h-8 w-full items-center rounded-md px-2.5 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                      >
                        {isZh ? "向右拆分" : "Split Right"}
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          onSplitSession(contextTarget.id, "down");
                          setContextMenu(null);
                        }}
                        className="flex h-8 w-full items-center rounded-md px-2.5 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                      >
                        {isZh ? "向下拆分" : "Split Down"}
                      </button>
                      {splitSessionId ? (
                        <>
                          <div className="my-1 border-t border-zenshi-border" role="separator" />
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              onSplitSession(contextTarget.id, "replace-new");
                              setContextMenu(null);
                            }}
                            className="flex h-8 w-full items-center rounded-md px-2.5 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                          >
                            {isZh ? "替换为新对话" : "Replace with New"}
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              onSplitSession(contextTarget.id, "remove");
                              setContextMenu(null);
                            }}
                            className="flex h-8 w-full items-center rounded-md px-2.5 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                          >
                            {isZh ? "从拆分视图中移除" : "Remove from Split"}
                          </button>
                        </>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {/* Group 3: [Stop] · Archive · Delete */}
              <div className="my-1 border-t border-zenshi-border" role="separator" />

              {contextTarget.status === "working" && onStopSession ? (
                <button
                  type="button"
                  role="menuitem"
                  data-testid="conversation-stop-menu-item"
                  onMouseEnter={() => setOpenSubmenu(null)}
                  onClick={() => {
                    onStopSession(contextTarget.id);
                    setContextMenu(null);
                  }}
                  className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                >
                  <CircleStop className="h-4 w-4 shrink-0 text-zenshi-muted" aria-hidden="true" />
                  <span>{isZh ? "停止" : "Stop"}</span>
                </button>
              ) : null}

              {onToggleArchiveSession ? (
                <button
                  type="button"
                  role="menuitem"
                  data-testid="conversation-archive-menu-item"
                  onMouseEnter={() => setOpenSubmenu(null)}
                  onClick={() => {
                    onToggleArchiveSession(contextTarget.id, true);
                    setContextMenu(null);
                  }}
                  className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                >
                  <Archive className="h-4 w-4 shrink-0 text-zenshi-muted" aria-hidden="true" />
                  <span>{isZh ? "归档" : "Archive"}</span>
                </button>
              ) : null}

              {onDeleteSession ? (
                <button
                  type="button"
                  role="menuitem"
                  data-testid="conversation-delete-menu-item"
                  onMouseEnter={() => setOpenSubmenu(null)}
                  onClick={() => {
                    if (confirmDeleteSessionId === contextTarget.id) {
                      onDeleteSession(contextTarget.id);
                      setConfirmDeleteSessionId(null);
                      setContextMenu(null);
                    } else {
                      setConfirmDeleteSessionId(contextTarget.id);
                    }
                  }}
                  className={`flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left transition-colors duration-150 motion-reduce:transition-none ${
                    confirmDeleteSessionId === contextTarget.id
                      ? "bg-[var(--zenshi-danger-soft)] font-medium text-zenshi-danger"
                      : "text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                  }`}
                >
                  <Trash2
                    className={`h-4 w-4 shrink-0 ${
                      confirmDeleteSessionId === contextTarget.id
                        ? "text-zenshi-danger"
                        : "text-zenshi-muted"
                    }`}
                    aria-hidden="true"
                  />
                  <span>
                    {confirmDeleteSessionId === contextTarget.id
                      ? t("common.confirm")
                      : t("common.delete")}
                  </span>
                </button>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {/* Hover Quick-Approval Preview Popover for Waiting Threads (Approve/Deny without switching threads) */}
      {hoverApprovalCard && onRespondApproval ? (() => {
        const apr = pendingApprovalBySession.get(hoverApprovalCard.sessionId);
        const waitingSess = sessions.find((s) => s.id === hoverApprovalCard.sessionId);
        if (!apr || !waitingSess) return null;
        return (
          <div
            role="dialog"
            aria-label={t("approval.required")}
            data-testid="sidebar-quick-approval-popover"
            onMouseEnter={() => {
              if (hoverCloseTimerRef.current) {
                clearTimeout(hoverCloseTimerRef.current);
                hoverCloseTimerRef.current = null;
              }
            }}
            onMouseLeave={() => setHoverApprovalCard(null)}
            className="fixed z-50 w-72 rounded-xl border border-zenshi-border-strong bg-zenshi-card p-3 text-xs"
            style={{
              left: `${widthPx + 8}px`,
              top: `${hoverApprovalCard.top}px`,
              boxShadow: "var(--zenshi-shadow-md)",
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="truncate font-medium text-zenshi-fg">{waitingSess.title}</span>
              <span className="shrink-0 rounded-md bg-[var(--zenshi-warning-soft)] px-1.5 py-0.5 font-mono text-[11px] text-zenshi-warning">
                {apr.toolName}
              </span>
            </div>
            <div className="mt-1.5 truncate rounded-md bg-zenshi-surface px-2 py-1.5 font-mono text-[11px] text-zenshi-fg-secondary">
              {apr.argsSummary || apr.reason}
            </div>
            {apr.approvalScopeLabel ? (
              <div className="mt-1 truncate font-mono text-[11px] text-zenshi-muted">
                Covers: {apr.approvalScopeLabel}
              </div>
            ) : null}
            <div className="mt-2.5 flex items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={() => {
                  onRespondApproval(apr.requestId, "decline");
                  setHoverApprovalCard(null);
                }}
                className="inline-flex h-7 items-center rounded-md border border-zenshi-border px-2.5 font-medium text-zenshi-danger transition-colors duration-150 hover:bg-[var(--zenshi-danger-soft)] motion-reduce:transition-none"
              >
                {t("approval.decline")}
              </button>
              <button
                type="button"
                onClick={() => {
                  onRespondApproval(apr.requestId, "accept");
                  setHoverApprovalCard(null);
                }}
                className="inline-flex h-7 items-center rounded-md bg-zenshi-primary px-3 font-medium text-zenshi-primary-fg transition-opacity duration-150 hover:opacity-90 motion-reduce:transition-none"
              >
                {t("approval.approve")}
              </button>
            </div>
          </div>
        );
      })() : null}

      {/* Bottom Footer: Quiet Update Pill (only when available/downloading/ready) + Settings */}
      <div className="space-y-1.5 px-2.5 py-2">
        {updaterState?.status === "downloaded" && updaterState.availableRelease ? (
          <button
            type="button"
            data-testid="sidebar-update-restart-btn"
            onClick={() => onInstallUpdate?.()}
            className="flex min-h-8 w-full items-center gap-2 rounded-lg bg-zenshi-primary px-2.5 py-1.5 text-left text-xs font-medium text-zenshi-primary-fg transition-opacity duration-150 hover:opacity-90 motion-reduce:transition-none"
          >
            <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">
              {t("updater.restartToUpdate", {
                version: updaterState.availableRelease.version,
              })}
            </span>
          </button>
        ) : updaterState?.status === "downloading" ? (
          <div
            data-testid="sidebar-update-downloading"
            className="space-y-1 rounded-lg bg-[var(--zenshi-fill-subtle)] px-2.5 py-2 text-xs text-zenshi-fg-secondary"
          >
            <div className="flex items-center gap-1.5">
              <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">
                {t("updater.downloading", {
                  pct: Math.round(updaterState.downloadProgressPct),
                })}
              </span>
            </div>
            <div className="h-1 w-full overflow-hidden rounded-full bg-[var(--zenshi-fill-muted)]">
              <div
                className="h-full rounded-full bg-zenshi-fg transition-all duration-150"
                style={{ width: `${Math.max(8, Math.min(100, updaterState.downloadProgressPct))}%` }}
              />
            </div>
          </div>
        ) : updaterState?.status === "available" && updaterState.availableRelease ? (
          <button
            type="button"
            data-testid="sidebar-update-available-btn"
            onClick={() => onDownloadUpdate?.()}
            className="flex min-h-8 w-full items-center gap-2 rounded-lg border border-zenshi-border bg-[var(--zenshi-fill-subtle)] px-2.5 py-1.5 text-left text-xs font-medium text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
          >
            <Download className="h-3.5 w-3.5 shrink-0 text-zenshi-success" aria-hidden="true" />
            <span className="truncate">
              {t("updater.available", {
                version: updaterState.availableRelease.version,
              })}
            </span>
          </button>
        ) : null}

        <button
          type="button"
          onClick={() => onSelectSection("settings")}
          aria-current={activeSection === "settings" ? "page" : undefined}
          title={`${t("sidebar.settings")} (Ctrl+,)`}
          className={`group/nav flex min-h-9 w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-sm font-normal transition-colors duration-150 ease-out motion-reduce:transition-none ${
            activeSection === "settings"
              ? "bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
              : "text-zenshi-fg hover:bg-[var(--zenshi-hover)]"
          }`}
        >
          <span className="inline-flex min-w-0 items-center gap-2">
            <Settings className="h-4 w-4 shrink-0 text-zenshi-fg-secondary" aria-hidden="true" />
            <span className="truncate">{t("sidebar.settings")}</span>
          </span>
          <kbd
            aria-hidden="true"
            className="zenshi-keycap -mr-0.5 hidden group-focus-visible/nav:inline-flex group-hover/nav:inline-flex"
          >
            Ctrl+,
          </kbd>
        </button>
      </div>
    </aside>
  );
}
