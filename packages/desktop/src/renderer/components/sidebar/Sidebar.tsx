import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Archive,
  ArchiveRestore,
  Blocks,
  Check,
  ChevronDown,
  ChevronRight,
  CircleStop,
  Clock,
  Columns2,
  Copy,
  Folder,
  FolderOpen,
  FolderPlus,
  GitFork,
  MessageSquare,
  MessageSquareDot,
  MoreVertical,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Send,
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
  SessionCompactionStatus,
  SessionSearchHit,
  SessionSummary,
  SettingsTabId,
  SidebarSectionId,
} from "../../../shared/contracts.js";
import { isPristineBlank } from "../../../shared/blank-session.js";
import { useI18n } from "../../lib/i18n.js";
import { useReleaseHint } from "../../lib/release-hint.js";
import { SidebarPluginSlots, type SidebarPluginProps } from "./SidebarPluginSlots.js";
import { ArchiveManager, type DeleteArchived } from "./ArchiveManager.js";
import { formatShortcut } from "../../lib/shortcuts.js";
import type { PeerTarget } from "../../lib/peer-messages.js";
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
type SidebarSession = SessionSummary & { readonly pendingPeers?: number };

export interface SidebarProps extends SidebarPluginProps {
  readonly open: boolean;
  readonly widthPx: number;
  readonly isDraggingSash?: boolean;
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
  readonly compactionStatusBySession?: Readonly<Record<string, SessionCompactionStatus>>;
  readonly pendingApprovals?: readonly PendingToolApprovalItem[];
  readonly onRespondApproval?: (requestId: string, decision: ApprovalDecisionType) => void;
  readonly onNewConversation: (projectId?: string) => void;
  readonly onSelectProject: (projectId: string | null) => void;
  readonly onOpenProjectPath: (path: string) => void;
  readonly onCreateProject?: () => void;
  readonly onSelectSession: (sessionId: string) => void;
  readonly onOpenPeer?: (target: PeerTarget) => void;
  readonly peerPending?: Readonly<Record<string, number>>;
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
  readonly onDeleteArchived?: DeleteArchived;
  readonly onRevealPath?: (targetPath: string) => void;
  readonly onArchiveProjectSessions?: (projectId: string) => void;
  readonly onRemoveProject?: (projectId: string) => void;
  readonly appVersion?: string;
  readonly hasPendingUpdate?: boolean;
  readonly updateStatus?: AppUpdaterState["status"];
  readonly onSearchSessions?: (query: string) => Promise<readonly SessionSearchHit[]>;
  readonly onSelectSection: (section: SidebarSectionId) => void;
  readonly onOpenSettingsTab: (tab: SettingsTabId) => void;
}

type SidebarGroupMode = "status" | "project" | "none";
type SidebarSortMode = "updated" | "prompt" | "manual";
type SidebarFilterMode = "all" | "project" | "unread" | "working" | "waiting";

interface SidebarViewPrefs {
  readonly groupBy: SidebarGroupMode;
  readonly sortBy: SidebarSortMode;
  readonly pinnedSortBy: SidebarSortMode;
  readonly filterMode: SidebarFilterMode;
  readonly archivedOnly: boolean;
  readonly showEmpty: boolean;
  readonly showTimestamps: boolean;
}

const SIDEBAR_PREFS_KEY = "zenshi.sidebar.viewPrefs.v1";
const SIDEBAR_MANUAL_ORDER_KEY = "zenshi.sidebar.manualOrder.v1";

function loadManualOrder(): readonly string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(SIDEBAR_MANUAL_ORDER_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}
const DEFAULT_SIDEBAR_PREFS: SidebarViewPrefs = {
  groupBy: "status",
  sortBy: "updated",
  pinnedSortBy: "manual",
  filterMode: "all",
  archivedOnly: false,
  showEmpty: false,
  showTimestamps: true,
};

function loadSidebarPrefs(): SidebarViewPrefs {
  if (typeof window === "undefined") return DEFAULT_SIDEBAR_PREFS;
  try {
    const raw = window.localStorage.getItem(SIDEBAR_PREFS_KEY);
    if (!raw) return DEFAULT_SIDEBAR_PREFS;
    const parsed = JSON.parse(raw) as Partial<SidebarViewPrefs>;
    return {
      groupBy:
        parsed.groupBy === "project" || parsed.groupBy === "none" ? parsed.groupBy : "status",
      sortBy:
        parsed.sortBy === "prompt" || parsed.sortBy === "manual" ? parsed.sortBy : "updated",
      pinnedSortBy:
        parsed.pinnedSortBy === "updated" || parsed.pinnedSortBy === "prompt"
          ? parsed.pinnedSortBy
          : "manual",
      filterMode:
        parsed.filterMode === "project" ||
        parsed.filterMode === "unread" ||
        parsed.filterMode === "working" ||
        parsed.filterMode === "waiting"
          ? parsed.filterMode
          : "all",
      archivedOnly: Boolean(parsed.archivedOnly),
      showEmpty: Boolean(parsed.showEmpty),
      showTimestamps: parsed.showTimestamps !== false,
    };
  } catch {
    return DEFAULT_SIDEBAR_PREFS;
  }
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

export const Sidebar = memo(function Sidebar({
  open,
  pluginSlots,
  globalPluginSlots,
  pluginProjectId,
  onGlobalMenuChange,
  onPluginSlot,
  widthPx,
  isDraggingSash = false,
  projects,
  activeProjectId,
  sessions: sessionSummaries,
  activeSessionId,
  splitSessionId = null,
  activeSection,
  threadDraftIds,
  compactionStatusBySession,
  pendingApprovals = [],
  onRespondApproval,
  onNewConversation,
  onCreateProject,
  onSelectSession,
  onOpenPeer,
  peerPending,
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
  onDeleteArchived,
  onRevealPath,
  onArchiveProjectSessions,
  onRemoveProject,
  appVersion,
  hasPendingUpdate = false,
  updateStatus,
  onSelectSection,
  onOpenSettingsTab,
}: SidebarProps) {
  const { t, locale } = useI18n();
  const isZh = locale.startsWith("zh");
  const showReleaseHint = useReleaseHint(
    updateStatus ? appVersion : undefined,
    open && !hasPendingUpdate && updateStatus !== "downloaded",
  );
  const [viewPrefs, setViewPrefs] = useState<SidebarViewPrefs>(loadSidebarPrefs);
  const [manualOrder, setManualOrder] = useState<readonly string[]>(loadManualOrder);
  const [dragSessionId, setDragSessionId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    readonly id: string;
    readonly position: "before" | "after";
  } | null>(null);
  const [pinnedMenuOpen, setPinnedMenuOpen] = useState(false);
  const [pinnedMenuPos, setPinnedMenuPos] = useState<{ left: number; top: number }>({
    left: 12,
    top: 80,
  });
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const [filterMenuPos, setFilterMenuPos] = useState<{ left: number; top: number }>({
    left: 12,
    top: 80,
  });
  const [filterSubmenu, setFilterSubmenu] = useState<"group" | "sort" | "filter" | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const pinnedMenuRef = useRef<HTMLDivElement | null>(null);
  const filterMenuRef = useRef<HTMLDivElement | null>(null);
  const [collapsedBuckets, setCollapsedBuckets] = useState<Readonly<Record<string, boolean>>>({
    archived: true,
  });

  const updateViewPrefs = (patch: Partial<SidebarViewPrefs>) => {
    setViewPrefs((prev) => {
      const next: SidebarViewPrefs = { ...prev, ...patch };
      try {
        window.localStorage.setItem(SIDEBAR_PREFS_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage quota errors
      }
      return next;
    });
  };
  const [confirmDeleteSessionId, setConfirmDeleteSessionId] = useState<string | null>(null);
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState<string>("");
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [projectMenu, setProjectMenu] = useState<{
    readonly project: ProjectWorkspace;
    readonly x: number;
    readonly y: number;
  } | null>(null);
  const [openSubmenu, setOpenSubmenu] = useState<"copy" | "fork" | "split" | null>(null);
  const [hoverApprovalCard, setHoverApprovalCard] = useState<{
    readonly sessionId: string;
    readonly top: number;
  } | null>(null);
  const hoverCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);
  const projectMenuRef = useRef<HTMLDivElement | null>(null);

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

  useEffect(() => {
    if (!projectMenu) return;
    const handlePointerDown = (ev: PointerEvent) => {
      if (projectMenuRef.current && !projectMenuRef.current.contains(ev.target as Node)) {
        setProjectMenu(null);
      }
    };
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        setProjectMenu(null);
      }
    };
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [projectMenu]);

  useEffect(() => {
    if (!pinnedMenuOpen && !filterMenuOpen) return;
    const handleOutside = (ev: PointerEvent) => {
      const target = ev.target as Node;
      if (pinnedMenuOpen && pinnedMenuRef.current && !pinnedMenuRef.current.contains(target)) {
        setPinnedMenuOpen(false);
      }
      if (filterMenuOpen && filterMenuRef.current && !filterMenuRef.current.contains(target)) {
        setFilterMenuOpen(false);
        setFilterSubmenu(null);
      }
    };
    const handleKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        setPinnedMenuOpen(false);
        setFilterMenuOpen(false);
        setFilterSubmenu(null);
      }
    };
    window.addEventListener("pointerdown", handleOutside);
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("pointerdown", handleOutside);
      window.removeEventListener("keydown", handleKey);
    };
  }, [pinnedMenuOpen, filterMenuOpen]);

  const sortSessions = (list: readonly SessionSummary[], mode: SidebarSortMode): SessionSummary[] => {
    const copy = [...list];
    if (mode === "manual") {
      if (manualOrder.length === 0) return copy;
      const rank = new Map<string, number>();
      manualOrder.forEach((id, i) => rank.set(id, i));
      return copy.sort((a, b) => {
        const ra = rank.get(a.id) ?? Number.MAX_SAFE_INTEGER;
        const rb = rank.get(b.id) ?? Number.MAX_SAFE_INTEGER;
        if (ra !== rb) return ra - rb;
        return b.updatedAt - a.updatedAt;
      });
    }
    if (mode === "prompt") {
      return copy.sort(
        (a, b) => (b.lastPromptAt ?? b.updatedAt) - (a.lastPromptAt ?? a.updatedAt),
      );
    }
    return copy.sort((a, b) => b.updatedAt - a.updatedAt);
  };

  const getSessionBucketKey = (s: SessionSummary): string => {
    if (viewPrefs.archivedOnly || s.archived) return "archived";
    if (viewPrefs.groupBy === "project") {
      if (s.pinned && s.status !== "waiting") return "pinned";
      return `proj:${s.projectId && s.projectId.trim().length > 0 ? s.projectId : "__none__"}`;
    }
    if (viewPrefs.groupBy === "none") {
      if (s.pinned && s.status !== "waiting") return "pinned";
      return "all";
    }
    if (s.status === "waiting") return "needsInput";
    if (s.pinned) return "pinned";
    if (s.status === "working") return "working";
    return "idle";
  };

  const canDropInSameBucket = (source: SessionSummary, target: SessionSummary): boolean => {
    if (source.id === target.id) return false;
    return getSessionBucketKey(source) === getSessionBucketKey(target);
  };

  const sessions = useMemo<readonly SidebarSession[]>(() => {
    if (!peerPending || !Object.keys(peerPending).length) return sessionSummaries;
    return sessionSummaries.map((session) => {
      const pendingPeers = !session.archived && peerPending[session.id];
      return pendingPeers ? { ...session, pendingPeers } : session;
    });
  }, [sessionSummaries, peerPending]);

  const visibleSessions = useMemo(() => {
    const filtered = sessions.filter((s) => {
      if (viewPrefs.archivedOnly) {
        if (!s.archived) return false;
      } else if (!viewPrefs.showEmpty && isPristineBlank(s) && !s.pendingPeers &&
          !threadDraftIds?.has(s.id) && s.id !== splitSessionId) {
        return false;
      }
      if (viewPrefs.filterMode === "project" && activeProjectId && s.projectId !== activeProjectId) {
        return false;
      }
      if (viewPrefs.filterMode === "unread" && !(s.unreadCount > 0 || s.pendingPeers)) return false;
      if (viewPrefs.filterMode === "working" && s.status !== "working") return false;
      if (viewPrefs.filterMode === "waiting" && s.status !== "waiting") return false;
      return true;
    });
    return sortSessions(filtered, viewPrefs.sortBy);
  }, [sessions, viewPrefs, activeProjectId, threadDraftIds, splitSessionId, manualOrder]);

  const { needsInputList, pinnedList, workingList, idleList, archivedList, projectGroups } =
    useMemo(() => {
      const needsInput: SessionSummary[] = [];
      const pinned: SessionSummary[] = [];
      const working: SessionSummary[] = [];
      const idle: SessionSummary[] = [];
      const archived: SessionSummary[] = [];
      const byProject = new Map<string, SessionSummary[]>();
      const projectNameById = new Map<string, string>();
      for (const p of projects) {
        projectNameById.set(p.id, p.name);
        if (viewPrefs.filterMode === "all" && !viewPrefs.archivedOnly) {
          byProject.set(p.id, []);
        }
      }

      for (const s of visibleSessions) {
        const pKey = s.projectId && s.projectId.trim().length > 0 ? s.projectId : "__none__";
        const bucket = byProject.get(pKey) ?? [];
        bucket.push(s);
        byProject.set(pKey, bucket);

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

      const groups = Array.from(byProject.entries()).map(([id, items]) => ({
        id,
        label:
          id === "__none__"
            ? isZh
              ? "未分配项目"
              : "No Project"
            : (projectNameById.get(id) ?? id),
        items,
      }));

      return {
        needsInputList: needsInput,
        pinnedList: sortSessions(pinned, viewPrefs.pinnedSortBy),
        workingList: working,
        idleList: idle,
        archivedList: archived,
        projectGroups: groups,
      };
    }, [visibleSessions, projects, isZh, viewPrefs.pinnedSortBy, manualOrder]);

  const archiveManager = open && onDeleteArchived && archivedList.length > 0 ? (
    <ArchiveManager sessions={archivedList} projects={projects} activeProjectId={activeProjectId}
      activeSessionId={activeSessionId} splitSessionId={splitSessionId} draftIds={threadDraftIds}
      compaction={compactionStatusBySession} onDelete={onDeleteArchived} isZh={isZh} />
  ) : null;

  const reorderManualSession = (
    sourceId: string,
    targetId: string,
    position: "before" | "after",
  ) => {
    if (!sourceId || !targetId || sourceId === targetId) return;
    const sourceSession = sessions.find((s) => s.id === sourceId);
    const targetSession = sessions.find((s) => s.id === targetId);
    if (!sourceSession || !targetSession || !canDropInSameBucket(sourceSession, targetSession)) {
      return;
    }

    const isPinnedBucket = getSessionBucketKey(targetSession) === "pinned";

    setManualOrder((prev) => {
      const seen = new Set<string>();
      const baseIds: string[] = [];
      const pushUnique = (id: string) => {
        if (!seen.has(id)) {
          seen.add(id);
          baseIds.push(id);
        }
      };

      // Seed from the currently rendered visible order first so the initial drag never causes unrelated rows to jump
      for (const s of pinnedList) pushUnique(s.id);
      for (const s of visibleSessions) pushUnique(s.id);
      for (const id of prev) {
        if (sessions.some((s) => s.id === id)) pushUnique(id);
      }
      for (const s of sessions) pushUnique(s.id);

      const fromIdx = baseIds.indexOf(sourceId);
      if (fromIdx < 0 || !seen.has(targetId)) return prev;
      const [moved] = baseIds.splice(fromIdx, 1);
      if (!moved) return prev;
      const targetIdx = baseIds.indexOf(targetId);
      if (targetIdx < 0) return prev;
      const insertIdx = position === "after" ? targetIdx + 1 : targetIdx;
      baseIds.splice(insertIdx, 0, moved);
      try {
        window.localStorage.setItem(SIDEBAR_MANUAL_ORDER_KEY, JSON.stringify(baseIds));
      } catch {
        // Ignore storage quota errors
      }
      return baseIds;
    });

    if (isPinnedBucket) {
      if (viewPrefs.pinnedSortBy !== "manual") {
        updateViewPrefs({ pinnedSortBy: "manual" });
      }
    } else if (viewPrefs.sortBy !== "manual") {
      updateViewPrefs({ sortBy: "manual" });
    }
  };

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

  const matchingProject = projectMenu && projectMenu.project.id === pluginProjectId;
  const projectSlots = matchingProject ? pluginSlots : globalPluginSlots;
  const needsGlobalMenu = open && Boolean((projectMenu && !matchingProject) || (contextTarget && contextTarget.id !== activeSessionId));
  useEffect(() => {
    onGlobalMenuChange?.(needsGlobalMenu);
  }, [needsGlobalMenu, onGlobalMenuChange]);
  const sessionSlots = contextTarget?.id === activeSessionId ? pluginSlots : globalPluginSlots;
  const peerSender = sessions.find((s) => s.id === activeSessionId && !s.archived);
  const renderSessionRow = (session: SidebarSession) => {
    const pending = session.pendingPeers ?? 0;
    const isSelected = activeSection === "chat" && session.id === activeSessionId;
    const hasDraft = Boolean(threadDraftIds?.has(session.id)) && !isSelected;
    const isCompacting = compactionStatusBySession?.[session.id]?.phase === "running";
    const showCompaction = isCompacting && !(activeSection === "chat" && (isSelected || session.id === splitSessionId));
    const isWorking = !isCompacting && session.status === "working";
    const isWaiting = session.status === "waiting";
    const isError = session.status === "error";
    const hasUnread =
      session.unreadCount > 0 &&
      !isSelected &&
      !isCompacting &&
      !isWorking &&
      !isWaiting &&
      !isError;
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

    const isDropTarget = dropTarget?.id === session.id;
    const dropPosition = isDropTarget ? dropTarget.position : null;

    return (
      <div
        key={session.id}
        data-selected={isSelected ? "true" : undefined}
        data-thread-status={session.status}
        data-compacting={isCompacting ? "true" : undefined}
        draggable={!isEditing}
        onDragStart={(e) => {
          setDragSessionId(session.id);
          setDropTarget(null);
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", session.id);
        }}
        onDragOver={(e) => {
          if (!dragSessionId || dragSessionId === session.id) return;
          const sourceSession = sessions.find((s) => s.id === dragSessionId);
          if (!sourceSession || !canDropInSameBucket(sourceSession, session)) {
            if (dropTarget?.id === session.id) setDropTarget(null);
            return;
          }
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          const rect = e.currentTarget.getBoundingClientRect();
          const position: "before" | "after" =
            e.clientY < rect.top + rect.height / 2 ? "before" : "after";
          if (dropTarget?.id !== session.id || dropTarget.position !== position) {
            setDropTarget({ id: session.id, position });
          }
        }}
        onDragLeave={(e) => {
          if (
            dropTarget?.id === session.id &&
            !e.currentTarget.contains(e.relatedTarget as Node | null)
          ) {
            setDropTarget(null);
          }
        }}
        onDrop={(e) => {
          e.preventDefault();
          const sourceId = dragSessionId || e.dataTransfer.getData("text/plain");
          const rect = e.currentTarget.getBoundingClientRect();
          const position: "before" | "after" =
            dropTarget?.id === session.id
              ? dropTarget.position
              : e.clientY < rect.top + rect.height / 2
                ? "before"
                : "after";
          setDragSessionId(null);
          setDropTarget(null);
          if (sourceId && sourceId !== session.id) {
            reorderManualSession(sourceId, session.id, position);
          }
        }}
        onDragEnd={() => {
          setDragSessionId(null);
          setDropTarget(null);
        }}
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
          const menuY = Math.max(12, Math.min(e.clientY, window.innerHeight - 390));
          setConfirmDeleteSessionId(null);
          setOpenSubmenu(null);
          setContextMenu({ sessionId: session.id, x: menuX, y: menuY });
        }}
        className={`zenshi-row group/thread relative flex w-full items-center rounded-lg text-sm transition-colors duration-150 ease-out motion-reduce:transition-none ${
          dragSessionId === session.id ? "opacity-50" : ""
        } ${
          isSelected
            ? "bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
            : "text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
        }`}
      >
        {dropPosition ? (
          <span
            aria-hidden="true"
            data-testid="sidebar-drop-indicator"
            data-drop-position={dropPosition}
            className={`pointer-events-none absolute right-2 left-2 z-10 h-0.5 rounded-full bg-zenshi-primary ${
              dropPosition === "before" ? "-top-px" : "-bottom-px"
            }`}
          />
        ) : null}
        {pending > 0 && onOpenPeer ? (
          <button
            type="button"
            data-testid="peer-inbox-count"
            aria-label={isZh ? `${session.title} 有 ${pending} 条待查看消息` : `${pending} pending ${pending === 1 ? "message" : "messages"} in ${session.title}`}
            onClick={() => onOpenPeer({ sessionId: session.id })}
            className="ml-1 inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-1 text-xs font-medium tabular-nums text-zenshi-primary outline-none hover:bg-[var(--zenshi-hover)] focus-visible:ring-2 focus-visible:ring-zenshi-primary"
          >
            <MessageSquareDot className="h-3.5 w-3.5" aria-hidden="true" />
            {pending}
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => {
            onSelectSection("chat");
            onSelectSession(session.id);
          }}
          aria-current={isSelected ? "page" : undefined}
          title={session.title}
          className={`flex min-h-9 min-w-0 flex-1 items-center py-1.5 pl-2.5 text-left ${
            showCompaction ? "pr-20" : "pr-12"
          }`}
        >
          <span
            className={`min-w-0 flex-1 truncate ${
              hasUnread || isCompacting || isWorking || isWaiting ? "text-zenshi-fg" : ""
            }`}
          >
            {session.title === "New Conversation" ? t("sidebar.newConversation") : session.title}
          </span>
        </button>

        <span className="pointer-events-none absolute right-2.5 flex items-center transition-opacity duration-150 group-focus-within/thread:opacity-0 group-hover/thread:opacity-0 motion-reduce:transition-none">
          {showCompaction ? (
            <span
              data-testid="status-compacting"
              aria-label={isZh ? "正在压缩" : "Compacting"}
              className="zenshi-shimmer-text whitespace-nowrap text-[11px] font-medium"
            >
              <span className="shimmer-text-mask">
                <span className="shimmer-text-track">
                  {isZh ? "正在压缩" : "Compacting"}
                </span>
              </span>
            </span>
          ) : isWorking ? (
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
          ) : viewPrefs.showTimestamps ? (
            <span className="tabular-nums text-xs text-zenshi-muted">
              {formatRelativeTime(session.updatedAt)}
            </span>
          ) : null}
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
                y: Math.max(12, Math.min(rect.bottom + 4, window.innerHeight - 390)),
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

  const sortModeLabel = (mode: SidebarSortMode) =>
    mode === "prompt"
      ? isZh
        ? "最近提示词"
        : "Last Prompt"
      : mode === "manual"
        ? isZh
          ? "手动排序"
          : "Manual"
        : isZh
          ? "最近更新"
          : "Last Updated";

  const groupModeLabel = (mode: SidebarGroupMode) =>
    mode === "project"
      ? isZh
        ? "项目"
        : "Project"
      : mode === "none"
        ? isZh
          ? "无"
          : "None"
        : isZh
          ? "状态"
          : "Status";

  const filterModeLabel = (mode: SidebarFilterMode) =>
    mode === "project"
      ? isZh
        ? "当前项目"
        : "Current Project"
      : mode === "unread"
        ? isZh
          ? "未读"
          : "Unread"
        : mode === "working"
          ? isZh
            ? "运行中"
            : "Working"
          : mode === "waiting"
            ? isZh
              ? "需要确认"
              : "Needs Input"
            : isZh
              ? "全部"
              : "All";

  const hasActiveFilter =
    viewPrefs.groupBy !== "status" ||
    viewPrefs.sortBy !== "updated" ||
    viewPrefs.filterMode !== "all" ||
    viewPrefs.archivedOnly;

  const renderPinnedSortMenu = () => (
    <div ref={pinnedMenuRef} className="relative">
      <button
        type="button"
        data-testid="sidebar-pinned-sort-trigger"
        aria-label={isZh ? "已固定排序方式" : "Pinned sort options"}
        aria-expanded={pinnedMenuOpen}
        title={isZh ? "排序方式" : "Sort by"}
        onClick={(e) => {
          e.stopPropagation();
          const rect = e.currentTarget.getBoundingClientRect();
          setPinnedMenuPos({
            left: Math.max(8, Math.min(rect.left, window.innerWidth - 180)),
            top: Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - 180)),
          });
          setFilterMenuOpen(false);
          setPinnedMenuOpen((v) => !v);
        }}
        className={`inline-flex h-6 w-6 items-center justify-center rounded-full transition-colors duration-150 motion-reduce:transition-none ${
          pinnedMenuOpen
            ? "bg-[var(--zenshi-fill-muted)] text-zenshi-fg"
            : "text-zenshi-muted opacity-0 hover:bg-[var(--zenshi-fill-subtle)] hover:text-zenshi-fg group-hover/sec:opacity-100 focus-visible:opacity-100"
        }`}
      >
        <MoreVertical className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      {pinnedMenuOpen ? (
        <div
          role="menu"
          data-testid="sidebar-pinned-sort-menu"
          className="fixed z-50 w-44 rounded-lg border border-zenshi-border-strong bg-zenshi-card p-1 text-[13px]"
          style={{
            left: `${pinnedMenuPos.left}px`,
            top: `${pinnedMenuPos.top}px`,
            boxShadow: "var(--zenshi-shadow-md)",
          }}
        >
          <div className="px-3 py-1.5 text-[11px] font-medium text-zenshi-muted">
            {isZh ? "排序方式" : "Sort by"}
          </div>
          {(["updated", "prompt", "manual"] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              role="menuitem"
              onClick={() => {
                updateViewPrefs({ pinnedSortBy: mode });
                setPinnedMenuOpen(false);
              }}
              className="flex h-9 w-full items-center justify-between rounded-md px-3 text-left text-zenshi-fg transition-colors hover:bg-[var(--zenshi-hover)]"
            >
              <span>{sortModeLabel(mode)}</span>
              {viewPrefs.pinnedSortBy === mode ? (
                <Check className="h-3.5 w-3.5 text-zenshi-fg" aria-hidden="true" />
              ) : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );

  const renderFilterToggle = () => (
    <div ref={filterMenuRef} className="relative">
      <button
        type="button"
        data-testid="sidebar-filter-menu-trigger"
        aria-label={isZh ? "自定义边栏" : "Customize sidebar"}
        aria-expanded={filterMenuOpen}
        title={isZh ? "自定义边栏" : "Customize sidebar"}
        onClick={(e) => {
          e.stopPropagation();
          const rect = e.currentTarget.getBoundingClientRect();
          setFilterMenuPos({
            left: Math.max(8, Math.min(rect.left, window.innerWidth - 248)),
            top: Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - 280)),
          });
          setPinnedMenuOpen(false);
          setFilterMenuOpen((v) => {
            if (v) setFilterSubmenu(null);
            return !v;
          });
        }}
        className={`inline-flex h-6 w-6 items-center justify-center rounded-full transition-colors duration-150 motion-reduce:transition-none ${
          hasActiveFilter || filterMenuOpen
            ? "bg-[var(--zenshi-fill-muted)] text-zenshi-fg"
            : "text-zenshi-muted hover:bg-[var(--zenshi-fill-subtle)] hover:text-zenshi-fg"
        }`}
      >
        <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
      </button>

      {filterMenuOpen ? (
        <div
          role="menu"
          data-testid="sidebar-filter-menu"
          className="fixed z-50 w-[228px] rounded-lg border border-zenshi-border-strong bg-zenshi-card p-0.5 text-[13px]"
          style={{
            left: `${filterMenuPos.left}px`,
            top: `${filterMenuPos.top}px`,
            boxShadow: "var(--zenshi-shadow-md)",
          }}
        >
          {/* 分组方式 › */}
          <div
            className="relative"
            onMouseEnter={() => setFilterSubmenu("group")}
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => setFilterSubmenu((s) => (s === "group" ? null : "group"))}
              className="flex h-9 w-full items-center justify-between rounded-md px-3 text-left text-zenshi-fg transition-colors hover:bg-[var(--zenshi-hover)]"
            >
              <span>{isZh ? "分组方式" : "Group by"}</span>
              <span className="inline-flex items-center gap-1.5 text-zenshi-muted">
                <span>{groupModeLabel(viewPrefs.groupBy)}</span>
                <ChevronRight className="h-3.5 w-3.5 opacity-70" aria-hidden="true" />
              </span>
            </button>
            {filterSubmenu === "group" ? (
              <div
                className="absolute top-0 left-full z-50 ml-1.5 w-36 rounded-md border border-zenshi-border-strong bg-zenshi-card p-1 text-[13px]"
                style={{ boxShadow: "var(--zenshi-shadow-md)" }}
              >
                {(["status", "project", "none"] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      updateViewPrefs({ groupBy: mode });
                      setFilterSubmenu(null);
                    }}
                    className="flex h-8 w-full items-center justify-between rounded-md px-2.5 text-left text-zenshi-fg transition-colors hover:bg-[var(--zenshi-hover)]"
                  >
                    <span>{groupModeLabel(mode)}</span>
                    {viewPrefs.groupBy === mode ? (
                      <Check className="h-3.5 w-3.5 text-zenshi-fg" aria-hidden="true" />
                    ) : null}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          {/* 排序方式 › */}
          <div
            className="relative"
            onMouseEnter={() => setFilterSubmenu("sort")}
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => setFilterSubmenu((s) => (s === "sort" ? null : "sort"))}
              className="flex h-9 w-full items-center justify-between rounded-md px-3 text-left text-zenshi-fg transition-colors hover:bg-[var(--zenshi-hover)]"
            >
              <span>{isZh ? "排序方式" : "Sort by"}</span>
              <span className="inline-flex items-center gap-1.5 text-zenshi-muted">
                <span>{sortModeLabel(viewPrefs.sortBy)}</span>
                <ChevronRight className="h-3.5 w-3.5 opacity-70" aria-hidden="true" />
              </span>
            </button>
            {filterSubmenu === "sort" ? (
              <div
                className="absolute top-0 left-full z-50 ml-1.5 w-36 rounded-md border border-zenshi-border-strong bg-zenshi-card p-1 text-[13px]"
                style={{ boxShadow: "var(--zenshi-shadow-md)" }}
              >
                {(["updated", "prompt", "manual"] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      updateViewPrefs({ sortBy: mode });
                      setFilterSubmenu(null);
                    }}
                    className="flex h-8 w-full items-center justify-between rounded-md px-2.5 text-left text-zenshi-fg transition-colors hover:bg-[var(--zenshi-hover)]"
                  >
                    <span>{sortModeLabel(mode)}</span>
                    {viewPrefs.sortBy === mode ? (
                      <Check className="h-3.5 w-3.5 text-zenshi-fg" aria-hidden="true" />
                    ) : null}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          {/* 筛选条件 › */}
          <div
            className="relative"
            onMouseEnter={() => setFilterSubmenu("filter")}
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => setFilterSubmenu((s) => (s === "filter" ? null : "filter"))}
              className="flex h-9 w-full items-center justify-between rounded-md px-3 text-left text-zenshi-fg transition-colors hover:bg-[var(--zenshi-hover)]"
            >
              <span>{isZh ? "筛选条件" : "Filter"}</span>
              <span className="inline-flex items-center gap-1.5 text-zenshi-muted">
                <span>{viewPrefs.filterMode === "all" ? "" : filterModeLabel(viewPrefs.filterMode)}</span>
                <ChevronRight className="h-3.5 w-3.5 opacity-70" aria-hidden="true" />
              </span>
            </button>
            {filterSubmenu === "filter" ? (
              <div
                className="absolute top-0 left-full z-50 ml-1.5 w-40 rounded-md border border-zenshi-border-strong bg-zenshi-card p-1 text-[13px]"
                style={{ boxShadow: "var(--zenshi-shadow-md)" }}
              >
                {(["all", "project", "unread", "working", "waiting"] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      updateViewPrefs({ filterMode: mode });
                      setFilterSubmenu(null);
                    }}
                    className="flex h-8 w-full items-center justify-between rounded-md px-2.5 text-left text-zenshi-fg transition-colors hover:bg-[var(--zenshi-hover)]"
                  >
                    <span>{filterModeLabel(mode)}</span>
                    {viewPrefs.filterMode === mode ? (
                      <Check className="h-3.5 w-3.5 text-zenshi-fg" aria-hidden="true" />
                    ) : null}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          {/* 仅限已归档 */}
          <div
            onMouseEnter={() => setFilterSubmenu(null)}
            className="flex h-9 w-full items-center justify-between rounded-md px-3 text-zenshi-fg"
          >
            <span>{isZh ? "仅限已归档" : "Archived only"}</span>
            <button
              type="button"
              role="switch"
              aria-checked={viewPrefs.archivedOnly}
              aria-label={isZh ? "仅限已归档" : "Archived only"}
              onClick={() => updateViewPrefs({ archivedOnly: !viewPrefs.archivedOnly })}
              className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                viewPrefs.archivedOnly ? "bg-zenshi-fg" : "bg-zenshi-fg/15"
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 rounded-full bg-zenshi-card transition-transform ${
                  viewPrefs.archivedOnly ? "translate-x-4" : "translate-x-1"
                }`}
              />
            </button>
          </div>

          <div className="my-1 border-t border-zenshi-border" />

          {/* 高级 ⌄ */}
          <button
            type="button"
            aria-expanded={advancedOpen}
            onMouseEnter={() => setFilterSubmenu(null)}
            onClick={() => setAdvancedOpen((v) => !v)}
            className="flex h-9 w-full items-center justify-between rounded-md px-3 text-left text-zenshi-fg transition-colors hover:bg-[var(--zenshi-hover)]"
          >
            <span>{isZh ? "高级" : "Advanced"}</span>
            {advancedOpen ? (
              <ChevronDown className="h-3.5 w-3.5 text-zenshi-muted opacity-70" aria-hidden="true" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 text-zenshi-muted opacity-70" aria-hidden="true" />
            )}
          </button>
          {advancedOpen ? (
            <div className="space-y-0.5 px-3 py-1">
              <div className="flex h-8 items-center justify-between text-xs text-zenshi-fg-secondary">
                <span>{isZh ? "显示空会话" : "Show empty"}</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={viewPrefs.showEmpty}
                  aria-label={isZh ? "显示空会话" : "Show empty"}
                  onClick={() => updateViewPrefs({ showEmpty: !viewPrefs.showEmpty })}
                  className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${
                    viewPrefs.showEmpty ? "bg-zenshi-fg" : "bg-zenshi-fg/15"
                  }`}
                >
                  <span
                    className={`inline-block h-3 w-3 rounded-full bg-zenshi-card transition-transform ${
                      viewPrefs.showEmpty ? "translate-x-3.5" : "translate-x-0.5"
                    }`}
                  />
                </button>
              </div>
              <div className="flex h-8 items-center justify-between text-xs text-zenshi-fg-secondary">
                <span>{isZh ? "显示时间" : "Show time"}</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={viewPrefs.showTimestamps}
                  aria-label={isZh ? "显示时间" : "Show time"}
                  onClick={() => updateViewPrefs({ showTimestamps: !viewPrefs.showTimestamps })}
                  className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${
                    viewPrefs.showTimestamps ? "bg-zenshi-fg" : "bg-zenshi-fg/15"
                  }`}
                >
                  <span
                    className={`inline-block h-3 w-3 rounded-full bg-zenshi-card transition-transform ${
                      viewPrefs.showTimestamps ? "translate-x-3.5" : "translate-x-0.5"
                    }`}
                  />
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );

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
    <div
      data-testid="workbench-sidebar-container"
      data-open={open ? "true" : "false"}
      aria-hidden={!open}
      className={`h-full shrink-0 overflow-hidden ${
        isDraggingSash ? "" : "transition-[width] duration-200 ease-expo-out"
      } motion-reduce:transition-none ${open ? "" : "pointer-events-none"}`}
      style={{ width: open ? `${widthPx}px` : "0px" }}
    >
      <aside
        aria-label="Workbench navigation"
        className={`flex h-full shrink-0 select-none flex-col bg-zenshi-sidebar text-zenshi-fg transition-opacity duration-150 motion-reduce:transition-none ${
          open ? "opacity-100" : "opacity-0"
        }`}
        style={{ width: `${widthPx}px` }}
        data-testid="workbench-sidebar"
      >
      {/* Top Primary Block — top edge aligned flush with main inset sheet */}
      <div className="space-y-1 px-2.5 pt-0 pb-2">
        <button
          type="button"
          onClick={() => onNewConversation(activeProjectId ?? undefined)}
          title={`${t("sidebar.newConversation")} (${formatShortcut("Mod+N")})`}
          className="zenshi-sidebar-raised group/nav flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-sm font-normal text-zenshi-fg motion-reduce:transition-none"
        >
          <Plus className="h-4 w-4 shrink-0 text-zenshi-fg-secondary" aria-hidden="true" />
          <span className="truncate">{t("sidebar.newConversation")}</span>
          <kbd
            aria-hidden="true"
            className="zenshi-keycap ml-auto -mr-0.5 hidden group-focus-visible/nav:inline-flex group-hover/nav:inline-flex"
          >
            {formatShortcut("Mod+N")}
          </kbd>
        </button>

        <nav aria-label="Primary destinations" className="space-y-0.5 pt-1">
          <button
            type="button"
            onClick={() => onSelectSection("scheduled")}
            aria-current={activeSection === "scheduled" ? "page" : undefined}
            title={`${t("sidebar.scheduled")} (${formatShortcut("Mod+Shift+A")})`}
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
              {formatShortcut("Mod+Shift+A")}
            </kbd>
          </button>

          <button
            type="button"
            onClick={() => onSelectSection("plugins")}
            aria-current={activeSection === "plugins" ? "page" : undefined}
            title={`${t("sidebar.plugins")} (${formatShortcut("Mod+Shift+X")})`}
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
              {formatShortcut("Mod+Shift+X")}
            </kbd>
          </button>
          {open && pluginSlots?.length && onPluginSlot ? (
            <SidebarPluginSlots slots={pluginSlots} target={{ slot: "sidebar.navigation" }} onInvoke={onPluginSlot} />
          ) : null}
        </nav>
      </div>

      {/* Middle Scrollable Conversation Feed */}
      <div className="flex min-h-0 flex-1 flex-col space-y-3.5 overflow-y-auto px-2.5 pt-2 pb-2">
        {viewPrefs.archivedOnly ? (
          <div className="space-y-0.5">
            <div className="group/sec flex h-8 items-center justify-between px-2 text-xs font-normal text-zenshi-muted">
              <span>{isZh ? "仅限已归档" : "Archived"}</span>
              <div className="flex items-center gap-1">{archiveManager}{renderFilterToggle()}</div>
            </div>
            {archivedList.length > 0 ? (
              archivedList.map(renderSessionRow)
            ) : (
              <div className="px-2 py-4 text-center text-xs text-zenshi-muted">
                {isZh ? "暂无已归档会话" : "No archived conversations"}
              </div>
            )}
          </div>
        ) : viewPrefs.groupBy === "project" ? (
          <div className="space-y-2.5">
            {/* Pinned section stays accessible at the top even in Project grouping (#26) */}
            {pinnedList.length > 0 ? (
              <div className="space-y-0.5" data-testid="sidebar-pinned-section">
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
                  {renderPinnedSortMenu()}
                </div>
                {!collapsedBuckets["pinned"] ? pinnedList.map(renderSessionRow) : null}
              </div>
            ) : null}

            {/* Dedicated top-level Projects header so New Project & Filter stay unambiguous */}
            <div className="group/sec flex h-8 items-center justify-between px-2 text-xs font-normal text-zenshi-muted">
              <span>{t("sidebar.projects")}</span>
              <div className="flex items-center gap-0.5">
                {onCreateProject ? (
                  <button
                    type="button"
                    data-testid="sidebar-create-project-btn"
                    aria-label={isZh ? "新建项目" : "New project"}
                    title={isZh ? "新建项目" : "New project"}
                    onClick={(e) => {
                      e.stopPropagation();
                      onCreateProject();
                    }}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-full text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-fill-subtle)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zenshi-primary/40 motion-reduce:transition-none"
                  >
                    <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                ) : null}
                {renderFilterToggle()}
              </div>
            </div>

            {projectGroups.length > 0 ? (
              projectGroups.map((grp) => {
                const bucketKey = `proj:${grp.id}`;
                const collapsed = Boolean(collapsedBuckets[bucketKey]);
                const activeItems = grp.items.filter((s) => !s.archived && !s.pinned);
                const matchedProject =
                  grp.id !== "__none__"
                    ? projects.find((p) => p.id === grp.id) ?? null
                    : null;
                return (
                  <div key={grp.id} className="space-y-0.5">
                    <div className="group/proj flex h-8 items-center justify-between gap-1 rounded-md px-2 text-xs font-normal text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none">
                      <button
                        type="button"
                        aria-expanded={!collapsed}
                        onClick={() =>
                          setCollapsedBuckets((p) => ({ ...p, [bucketKey]: !p[bucketKey] }))
                        }
                        className="inline-flex min-w-0 flex-1 items-center gap-1.5 text-left"
                      >
                        <Folder className="h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden="true" />
                        <span className="truncate font-medium text-zenshi-fg-secondary">
                          {grp.label}
                        </span>
                        {collapsed ? (
                          <ChevronRight className="h-3 w-3 shrink-0 opacity-70" aria-hidden="true" />
                        ) : (
                          <ChevronDown className="h-3 w-3 shrink-0 opacity-0 transition-opacity duration-150 group-hover/proj:opacity-70 motion-reduce:transition-none" aria-hidden="true" />
                        )}
                      </button>
                      {matchedProject ? (
                        <div className="flex shrink-0 items-center gap-0.5">
                          <button
                            type="button"
                            data-testid={`sidebar-project-menu-${grp.id}`}
                            aria-label={isZh ? `管理项目 ${grp.label}` : `Project actions for ${grp.label}`}
                            title={isZh ? "项目操作" : "Project actions"}
                            onClick={(e) => {
                              e.stopPropagation();
                              const rect = e.currentTarget.getBoundingClientRect();
                              setProjectMenu((cur) =>
                                cur?.project.id === matchedProject.id
                                  ? null
                                  : {
                                      project: matchedProject,
                                      x: Math.min(rect.left, Math.max(12, window.innerWidth - 210)),
                                      y: Math.min(rect.bottom + 4, Math.max(16, window.innerHeight - 150)),
                                    },
                              );
                            }}
                            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-zenshi-muted opacity-0 transition-all duration-150 hover:bg-[var(--zenshi-fill-muted)] hover:text-zenshi-fg group-hover/proj:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zenshi-primary/40 motion-reduce:transition-none"
                          >
                            <MoreVertical className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            data-testid={`sidebar-project-new-chat-${grp.id}`}
                            aria-label={
                              isZh
                                ? `在 ${grp.label} 新建对话`
                                : `New conversation in ${grp.label}`
                            }
                            title={
                              isZh
                                ? `在 ${grp.label} 新建对话`
                                : `New conversation in ${grp.label}`
                            }
                            onClick={(e) => {
                              e.stopPropagation();
                              onNewConversation(grp.id);
                            }}
                            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-zenshi-muted opacity-0 transition-all duration-150 hover:bg-[var(--zenshi-fill-muted)] hover:text-zenshi-fg group-hover/proj:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zenshi-primary/40 motion-reduce:transition-none"
                          >
                            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      ) : null}
                    </div>
                    {!collapsed ? activeItems.map(renderSessionRow) : null}
                  </div>
                );
              })
            ) : onCreateProject ? (
              <button
                type="button"
                onClick={onCreateProject}
                className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-xs text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zenshi-primary/40 motion-reduce:transition-none"
              >
                <FolderPlus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{isZh ? "打开项目" : "Open project"}</span>
              </button>
            ) : null}
          </div>
        ) : viewPrefs.groupBy === "none" ? (
          <div className="space-y-2">
            {pinnedList.length > 0 ? (
              <div className="space-y-0.5" data-testid="sidebar-pinned-section">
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
                  {renderPinnedSortMenu()}
                </div>
                {!collapsedBuckets["pinned"] ? pinnedList.map(renderSessionRow) : null}
              </div>
            ) : null}
            <div className="space-y-0.5">
              <div className="group/sec flex h-8 items-center justify-between px-2 text-xs font-normal text-zenshi-muted">
                <span>{isZh ? "全部会话" : "All conversations"}</span>
                {renderFilterToggle()}
              </div>
              {visibleSessions.filter((s) => !s.archived && !s.pinned).map(renderSessionRow)}
            </div>
          </div>
        ) : (
          <>
        {!firstVisibleBucket ? (
          <div className="flex h-8 items-center justify-between px-2 text-xs text-zenshi-muted">
            <span>{isZh ? "会话" : "Conversations"}</span>
            {renderFilterToggle()}
          </div>
        ) : null}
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
              <div className="flex items-center gap-0.5">
                {renderPinnedSortMenu()}
                {firstVisibleBucket === "pinned" ? renderFilterToggle() : null}
              </div>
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
              <div className="flex items-center gap-0.5">
                {firstVisibleBucket === "idle" ? renderFilterToggle() : null}
              </div>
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
              {archiveManager}
            </div>
            {!collapsedBuckets["archived"] ? archivedList.map(renderSessionRow) : null}
          </div>
        ) : null}
          </>
        )}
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
            top: sessionSlots?.some((entry) => entry.slot === "sidebar.session.actions")
              ? `max(8px, min(${contextMenu.y}px, 82vh - 420px))` : `${contextMenu.y}px`,
            boxShadow: "var(--zenshi-shadow-md)",
          }}
        >
          {open && sessionSlots?.length && onPluginSlot ? (
            <SidebarPluginSlots slots={sessionSlots} target={{ slot: "sidebar.session.actions", sessionId: contextTarget.id }}
              onInvoke={(entry, target) => { setContextMenu(null); onPluginSlot(entry, target); }} />
          ) : null}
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

              {onOpenPeer ? (
                <button
                  type="button"
                  role="menuitem"
                  data-testid="conversation-peer-menu-item"
                  onMouseEnter={() => setOpenSubmenu(null)}
                  onClick={() => {
                    onOpenPeer(peerSender && peerSender.id !== contextTarget.id
                      ? { sessionId: peerSender.id, to: contextTarget.id }
                      : { sessionId: contextTarget.id });
                    setContextMenu(null);
                  }}
                  className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-zenshi-fg-secondary outline-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:ring-2 focus-visible:ring-zenshi-primary"
                >
                  {peerSender && peerSender.id !== contextTarget.id ? (
                    <><Send className="h-4 w-4 text-zenshi-muted" aria-hidden="true" />{isZh ? "发送消息" : "Send message"}</>
                  ) : (
                    <><MessageSquare className="h-4 w-4 text-zenshi-muted" aria-hidden="true" />{isZh ? "会话协作" : "Session collaboration"}</>
                  )}
                </button>
              ) : null}

              {/* Group 2: Open in Folder · Copy > · Fork > · Split > */}
              <div className="my-1 border-t border-zenshi-border" role="separator" />

              {onRevealPath && contextTarget.cwd ? (
                <button
                  type="button"
                  role="menuitem"
                  data-testid="conversation-reveal-cwd-menu-item"
                  title={contextTarget.cwd}
                  onMouseEnter={() => setOpenSubmenu(null)}
                  onClick={() => {
                    onRevealPath(contextTarget.cwd);
                    setContextMenu(null);
                  }}
                  className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                >
                  <FolderOpen className="h-4 w-4 shrink-0 text-zenshi-muted" aria-hidden="true" />
                  <span>{isZh ? "在资源管理器中打开" : "Open in folder"}</span>
                </button>
              ) : null}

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
                              isZh ? "项目名称" : "Project Name",
                              wsName,
                            );
                            setContextMenu(null);
                          }}
                          className="flex h-8 w-full items-center rounded-md px-2.5 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                        >
                          {isZh ? "项目名称" : "Project Name"}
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

              {(contextTarget.status === "working" || contextTarget.status === "waiting") && onStopSession ? (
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
            {apr.externalDesktopInput && (
              <p className="mt-1.5 text-xs leading-relaxed text-zenshi-warning">
                {isZh ? "外部脚本可能控制鼠标或键盘。“立即停止”和 Esc 无法保证终止脚本。" : apr.reason}
              </p>
            )}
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

      {/* Floating Workspace Context Menu (#21: Reveal / Archive All / Remove) */}
      {projectMenu ? (
        <div
          ref={projectMenuRef}
          role="menu"
          data-testid="workspace-context-menu"
          aria-label={projectMenu.project.name}
          className="fixed z-50 min-w-[188px] rounded-lg border border-zenshi-border-strong bg-zenshi-card p-0.5 text-[13px]"
          style={{
            left: `${projectMenu.x}px`,
            top: projectSlots?.some((entry) => entry.slot === "sidebar.project.actions")
              ? `max(8px, min(${projectMenu.y}px, 82vh - 180px))` : `${projectMenu.y}px`,
            boxShadow: "var(--zenshi-shadow-md)",
          }}
        >
          {open && projectSlots?.length && onPluginSlot ? (
            <SidebarPluginSlots slots={projectSlots} target={{ slot: "sidebar.project.actions", projectId: projectMenu.project.id }}
              onInvoke={(entry, target) => { setProjectMenu(null); onPluginSlot(entry, target); }} />
          ) : null}
          {onRevealPath ? (
            <button
              type="button"
              role="menuitem"
              data-testid="workspace-menu-reveal"
              onClick={() => {
                onRevealPath(projectMenu.project.path);
                setProjectMenu(null);
              }}
              className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
            >
              <FolderOpen className="h-4 w-4 shrink-0 text-zenshi-muted" aria-hidden="true" />
              <span>{isZh ? "在文件夹中显示" : "Reveal in folder"}</span>
            </button>
          ) : null}
          {onArchiveProjectSessions ? (
            <button
              type="button"
              role="menuitem"
              data-testid="workspace-menu-archive-all"
              onClick={() => {
                onArchiveProjectSessions(projectMenu.project.id);
                setProjectMenu(null);
              }}
              className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
            >
              <Archive className="h-4 w-4 shrink-0 text-zenshi-muted" aria-hidden="true" />
              <span>{isZh ? "归档所有会话" : "Archive all conversations"}</span>
            </button>
          ) : null}
          {onRemoveProject ? (
            <>
              <div className="my-1 border-t border-zenshi-border" role="separator" />
              <button
                type="button"
                role="menuitem"
                data-testid="workspace-menu-remove"
                onClick={() => {
                  onRemoveProject(projectMenu.project.id);
                  setProjectMenu(null);
                }}
                className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-zenshi-danger transition-colors duration-150 hover:bg-[var(--zenshi-danger-soft)] motion-reduce:transition-none"
              >
                <Trash2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{isZh ? "删除项目" : "Remove project"}</span>
              </button>
            </>
          ) : null}
        </div>
      ) : null}

      {open && pluginSlots?.some((entry) => entry.slot === "sidebar.footer") && onPluginSlot ? (
        <div className="px-2.5"><SidebarPluginSlots slots={pluginSlots} target={{ slot: "sidebar.footer" }} onInvoke={onPluginSlot} /></div>
      ) : null}
      {/* Bottom Footer: Settings Anchor + Subtle Version / Update Indicator (#23) */}
      <div className="flex items-center gap-1 px-2.5 py-2">
        <button
          type="button"
          onClick={() => onSelectSection("settings")}
          aria-current={activeSection === "settings" ? "page" : undefined}
          title={`${t("sidebar.settings")} (${formatShortcut("Mod+,")})`}
          className={`group/nav flex min-h-9 min-w-0 flex-1 items-center justify-between rounded-lg px-2.5 py-1.5 text-sm font-normal transition-colors duration-150 ease-out motion-reduce:transition-none ${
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
            {formatShortcut("Mod+,")}
          </kbd>
        </button>

        {appVersion ? (
          <button
            type="button"
            data-testid="sidebar-version-btn"
            onClick={() => onOpenSettingsTab("about-app")}
            title={
              updateStatus === "downloaded"
                ? isZh
                  ? "更新已下载，点击重启并更新"
                  : "Update downloaded — click to restart to update"
                : hasPendingUpdate
                  ? isZh
                    ? "发现新版本，点击查看更新"
                    : "Update available — click to view"
                  : isZh
                    ? `查看 v${appVersion} 更新日志`
                    : `What’s new in v${appVersion}`
            }
            aria-label={
              updateStatus === "downloaded"
                ? isZh
                  ? "重启并更新"
                  : "Restart to update"
                : undefined
            }
            className="relative inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2 font-mono text-[11px] tabular-nums text-zenshi-muted outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
          >
            <span>
              {updateStatus === "downloaded"
                ? isZh
                  ? "重启并更新"
                  : "Restart to update"
                : `v${appVersion}`}
            </span>
            {showReleaseHint ? (
              <span
                data-testid="sidebar-release-hint"
                className="rounded-md bg-[var(--zenshi-accent-soft)] px-1.5 py-0.5 font-sans text-[11px] font-medium text-zenshi-primary"
              >
                {widthPx < 250 ? (isZh ? "新" : "New") : (isZh ? "更新日志" : "What’s new")}
              </span>
            ) : null}
            {hasPendingUpdate || updateStatus === "downloaded" ? (
              <span
                data-testid="sidebar-update-dot"
                className="h-1.5 w-1.5 rounded-full bg-zenshi-primary"
                aria-label={
                  updateStatus === "downloaded"
                    ? isZh
                      ? "重启并更新"
                      : "Restart to update"
                    : isZh
                      ? "有可用更新"
                      : "Update available"
                }
              />
            ) : null}
          </button>
        ) : null}
      </div>
      </aside>
    </div>
  );
});
