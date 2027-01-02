import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  Blocks,
  Bot,
  Check,
  CheckCircle2,
  ChevronRight,
  Cpu,
  ExternalLink,
  FileCode2,
  FileDiff,
  FileText,
  Globe,
  Layers,
  Menu,
  MessageSquarePlus,
  MoreVertical,
  Network,
  Plug,
  RefreshCw,
  Search,
  ShieldCheck,
  Terminal,
  X,
  XCircle,
} from "lucide-react";
import type {
  ArtifactSummary,
  AuxPaneTabId,
  BackgroundTaskItem,
  BrowserSnapshotState,
  ExtensionSourceSnapshot,
  McpConnectionTestResult,
  ModelEndpointConfig,
  RoutingGroupConfig,
  PluginCatalogItem,
  ReasoningEffort,
  ResolvedTheme,
  SubagentItem,
  SwarmOverviewSnapshot,
  TerminalSessionInfo,
  WorkspaceGitStatus,
} from "../../../shared/contracts.js";
import { getDesktopClient, type ZenshiDesktopClient } from "../../lib/client.js";
import { useI18n, type TranslationKey } from "../../lib/i18n.js";
import { mcpTestSummary, useMcpTest } from "../../lib/mcp-test.js";
import { ArtifactsTab } from "./ArtifactsTab.js";
import { BrowserTab, type BrowserAnnotationSubmission } from "./BrowserTab.js";
import { CodeEditorTab } from "./CodeEditorTab.js";
import { FilesChangedTab } from "./FilesChangedTab.js";
import { SubagentsTab } from "./SubagentsTab.js";
import { SwarmTab, type SwarmTabProps } from "./SwarmTab.js";
import { TasksTab } from "./TasksTab.js";
import { TerminalsTab } from "./TerminalsTab.js";
import type { TerminalSessions } from "../../lib/terminal-sessions.js";

export const AUX_PANE_MIN_WIDTH = 280;
export const AUX_PANE_MAX_WIDTH = 760;
export const AUX_PANE_DEFAULT_WIDTH = 440;

export interface AuxPaneProps {
  readonly open: boolean;
  readonly activeTab: AuxPaneTabId;
  readonly onTabChange: (tab: AuxPaneTabId) => void;
  readonly onClose: () => void;
  readonly compactOverlay?: boolean;
  readonly isDraggingSash?: boolean;
  readonly width?: number;
  readonly widthPx?: number;
  readonly maxWidthPx?: number;
  readonly onWidthChange?: (width: number) => void;
  readonly client?: ZenshiDesktopClient;
  readonly resolvedTheme?: ResolvedTheme;
  readonly activeSessionId?: string | null;
  readonly activeCwd?: string;
  readonly swarm: SwarmOverviewSnapshot;
  readonly subagents: readonly SubagentItem[];
  readonly subagentSessionTitles?: ReadonlyMap<string, string>;
  readonly shareAgentsAcrossSessions?: boolean;
  readonly endpoints?: readonly ModelEndpointConfig[];
  readonly streamerMode?: boolean;
  readonly routingGroups?: readonly RoutingGroupConfig[];
  readonly activeSubagentModel?: string;
  readonly activeSwarmModel?: string;
  readonly activeSubagentEffort?: ReasoningEffort;
  readonly onUpdateAgentModels?: (next: {
    readonly subagentModel?: string | null;
    readonly swarmModel?: string | null;
    readonly subagentReasoningEffort?: ReasoningEffort | null;
  }) => void;
  readonly tasks?: readonly BackgroundTaskItem[];
  readonly backgroundTasks?: readonly BackgroundTaskItem[];
  readonly artifacts: readonly ArtifactSummary[];
  readonly selectedArtifactId?: string | null;
  readonly onSelectArtifact?: (artifactId: string) => void;
  readonly browserState?: BrowserSnapshotState | null;
  readonly onBrowserStateChange?: (next: BrowserSnapshotState) => void;
  readonly onSubmitBrowserAnnotations?: (submission: BrowserAnnotationSubmission) => void;
  readonly gitStatus: WorkspaceGitStatus;
  readonly terminals: readonly TerminalSessionInfo[];
  readonly plugins?: readonly PluginCatalogItem[];
  readonly selectedAuxPluginId?: string | null;
  readonly onSelectAuxPlugin?: (pluginId: string) => void;
  readonly onOpenPluginDetail?: (pluginId: string) => void;
  readonly onRefreshSwarm?: () => void;
  readonly onPauseSwarm?: SwarmTabProps["onPauseSwarm"];
  readonly onResumeSwarm?: SwarmTabProps["onResumeSwarm"];
  readonly onDiscardSwarm?: SwarmTabProps["onDiscardSwarm"];
  readonly onUpdateMemberModels?: SwarmTabProps["onUpdateMemberModels"];
  readonly swarmMainModel?: string;
  readonly swarmDefaultModel?: string;
  readonly maxParallelWorkers?: number;
  readonly onUpdateMaxParallelWorkers?: (next: number | undefined) => void;
  readonly onOpenConcurrencySettings?: () => void;
  readonly onRefreshGit?: () => void;
  readonly onOpenPlugins?: () => void;
  readonly onOpenFileQuickSearch?: () => void;
  readonly requestedEditorFile?: {
    readonly path: string;
    readonly line?: number;
    readonly nonce: number;
  } | null;
  readonly onAskSideQuestion?: (question: string) => Promise<string> | void;
  readonly onOpenTranscript?: (subagent: SubagentItem) => void;
  readonly onJumpToSubagentTranscript?: (subagent: SubagentItem) => void;
  readonly terminalSessions?: TerminalSessions;
  readonly onBackgroundTasksChange?: (tasks: readonly BackgroundTaskItem[]) => void;
  readonly onOpenInBrowser?: (filePath: string) => void;
}

interface AuxTabMeta {
  readonly id: Exclude<AuxPaneTabId, "launcher" | "side-question" | "plugin-view">;
  readonly labelKey: TranslationKey;
  readonly icon: typeof Network;
}

const AUX_TABS: readonly AuxTabMeta[] = [
  { id: "editor", labelKey: "aux.editor", icon: FileCode2 },
  { id: "files", labelKey: "aux.files", icon: FileDiff },
  { id: "terminals", labelKey: "aux.terminals", icon: Terminal },
  { id: "browser", labelKey: "aux.browser", icon: Globe },
  { id: "artifacts", labelKey: "aux.artifacts", icon: Layers },
  { id: "subagents", labelKey: "aux.subagents", icon: Bot },
  { id: "tasks", labelKey: "aux.tasks", icon: Activity },
  { id: "swarm", labelKey: "aux.swarm", icon: Network },
];

export interface AuxSashDragState {
  readonly dragging: boolean;
  readonly startX: number;
  readonly startWidth: number;
}

export type AuxSashDragAction =
  | { readonly type: "start"; readonly clientX: number; readonly startWidth: number; readonly maxWidth?: number }
  | { readonly type: "end" };

export const INITIAL_AUX_SASH_DRAG_STATE: AuxSashDragState = Object.freeze({
  dragging: false,
  startX: 0,
  startWidth: AUX_PANE_DEFAULT_WIDTH,
});

export function auxSashDragReducer(
  state: AuxSashDragState,
  action: AuxSashDragAction,
): AuxSashDragState {
  switch (action.type) {
    case "start":
      return {
        dragging: true,
        startX: action.clientX,
        startWidth: clampAuxPaneWidth(action.startWidth, action.maxWidth),
      };
    case "end":
      if (!state.dragging) return state;
      return {
        dragging: false,
        startX: 0,
        startWidth: state.startWidth,
      };
  }
}

export function computeAuxSashDragWidth(
  dragState: AuxSashDragState,
  clientX: number,
  maxWidth = AUX_PANE_MAX_WIDTH,
): number {
  const delta = dragState.startX - clientX;
  return clampAuxPaneWidth(dragState.startWidth + delta, maxWidth);
}

export function AuxSashDragShield({ dragging }: { readonly dragging: boolean }) {
  if (!dragging) return null;
  return (
    <div
      className="fixed inset-0 z-40 cursor-col-resize"
      data-testid="aux-sash-drag-shield"
      aria-hidden="true"
    />
  );
}

export function clampAuxPaneWidth(width: number, maxWidth = AUX_PANE_MAX_WIDTH): number {
  const boundMax = Math.max(AUX_PANE_MIN_WIDTH, Math.round(maxWidth));
  return Math.max(AUX_PANE_MIN_WIDTH, Math.min(boundMax, Math.round(width)));
}

function readDocumentTheme(): ResolvedTheme {
  if (typeof document === "undefined") return "light";
  const root = document.documentElement;
  if (root.dataset.theme === "dark" || root.classList.contains("dark")) return "dark";
  return "light";
}

function looksLikeUrl(raw: string): boolean {
  const s = raw.trim();
  if (!s || /\s/.test(s)) return false;
  if (/^https?:\/\//i.test(s)) return true;
  if (/^(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/.*)?$/i.test(s)) return true;
  return /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/.*)?$/i.test(s);
}

export function AuxPane(props: AuxPaneProps) {
  const {
    open,
    activeTab,
    onTabChange,
    onClose,
    compactOverlay = false,
    isDraggingSash = false,
    width,
    widthPx,
    maxWidthPx,
    onWidthChange,
    client: providedClient,
    resolvedTheme: controlledTheme,
    activeSessionId,
    activeCwd,
    swarm,
    subagents,
    subagentSessionTitles,
    shareAgentsAcrossSessions = false,
    endpoints = [],
    streamerMode = false,
    routingGroups,
    activeSubagentModel,
    activeSwarmModel,
    activeSubagentEffort,
    onUpdateAgentModels,
    tasks,
    backgroundTasks,
    artifacts,
    selectedArtifactId,
    onSelectArtifact,
    browserState,
    onBrowserStateChange,
    onSubmitBrowserAnnotations,
    gitStatus,
    terminals,
    plugins = [],
    selectedAuxPluginId: controlledAuxPluginId,
    onSelectAuxPlugin,
    onOpenPluginDetail,
    onRefreshSwarm,
    onPauseSwarm,
    onResumeSwarm,
    onDiscardSwarm,
    onUpdateMemberModels,
    swarmMainModel,
    swarmDefaultModel,
  maxParallelWorkers,
  onUpdateMaxParallelWorkers,
  onOpenConcurrencySettings,
    onRefreshGit,
    onOpenPlugins,
    onOpenInBrowser,
    onOpenFileQuickSearch,
    requestedEditorFile,
    onAskSideQuestion,
    onOpenTranscript,
    onJumpToSubagentTranscript,
    terminalSessions,
    onBackgroundTasksChange,
  } = props;

  const { t, locale } = useI18n();
  const isZh = locale === "zh-CN" || locale === "zh-TW";
  const client = useMemo(() => providedClient ?? getDesktopClient(), [providedClient]);
  const effectiveTasks = tasks ?? backgroundTasks ?? [];
  const transcriptHandler = onOpenTranscript ?? onJumpToSubagentTranscript;

  const effectiveMaxWidth = Math.max(
    AUX_PANE_MAX_WIDTH,
    Math.round(maxWidthPx ?? AUX_PANE_MAX_WIDTH),
  );
  const controlledWidth = width ?? widthPx;
  const [internalWidth, setInternalWidth] = useState<number>(
    clampAuxPaneWidth(controlledWidth ?? AUX_PANE_DEFAULT_WIDTH, effectiveMaxWidth),
  );
  const [dragState, dispatchDrag] = useReducer(
    auxSashDragReducer,
    INITIAL_AUX_SASH_DRAG_STATE,
  );
  const [domTheme, setDomTheme] = useState<ResolvedTheme>(readDocumentTheme);
  const [omniboxQuery, setOmniboxQuery] = useState("");
  const [pluginsSubmenuOpen, setPluginsSubmenuOpen] = useState(false);
  const [customizeMenuOpen, setCustomizeMenuOpen] = useState(false);
  const [tabMenuOpen, setTabMenuOpen] = useState(false);
  const tabMenuRef = useRef<HTMLDivElement | null>(null);
  const [enabledSections, setEnabledSections] = useState<{
    readonly artifacts: boolean;
    readonly subagents: boolean;
    readonly tasks: boolean;
  }>({
    artifacts: true,
    subagents: true,
    tasks: true,
  });
  const [internalAuxPluginId, setInternalAuxPluginId] = useState<string | null>(null);
  const activeAuxPluginId =
    controlledAuxPluginId !== undefined ? controlledAuxPluginId : internalAuxPluginId;

  const pluginsMenuRef = useRef<HTMLDivElement | null>(null);
  const customizeMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!pluginsSubmenuOpen && !customizeMenuOpen && !tabMenuOpen) return;
    const onDocDown = (ev: MouseEvent) => {
      const target = ev.target as Node;
      if (
        tabMenuOpen &&
        tabMenuRef.current &&
        !tabMenuRef.current.contains(target)
      ) {
        setTabMenuOpen(false);
      }
      if (
        pluginsSubmenuOpen &&
        pluginsMenuRef.current &&
        !pluginsMenuRef.current.contains(target)
      ) {
        setPluginsSubmenuOpen(false);
      }
      if (
        customizeMenuOpen &&
        customizeMenuRef.current &&
        !customizeMenuRef.current.contains(target)
      ) {
        setCustomizeMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocDown);
    return () => document.removeEventListener("mousedown", onDocDown);
  }, [pluginsSubmenuOpen, customizeMenuOpen, tabMenuOpen]);
  const [sideQuestionInput, setSideQuestionInput] = useState("");
  const [sideQuestionHistory, setSideQuestionHistory] = useState<
    readonly { readonly id: string; readonly q: string; readonly a: string }[]
  >([]);
  const [sideQuestionBusy, setSideQuestionBusy] = useState(false);
  const [internalEditorFile, setInternalEditorFile] = useState<{
    readonly path: string;
    readonly line?: number;
    readonly nonce: number;
  } | null>(null);
  const effectiveEditorFile = useMemo(() => {
    if (!requestedEditorFile) return internalEditorFile;
    if (!internalEditorFile) return requestedEditorFile;
    return requestedEditorFile.nonce >= internalEditorFile.nonce
      ? requestedEditorFile
      : internalEditorFile;
  }, [requestedEditorFile, internalEditorFile]);

  const [hasOpenedEditor, setHasOpenedEditor] = useState(
    () => activeTab === "editor" || Boolean(requestedEditorFile),
  );
  const [hasOpenedTerminals, setHasOpenedTerminals] = useState(
    () => activeTab === "terminals" || terminals.length > 0,
  );
  const [hasOpenedBrowser, setHasOpenedBrowser] = useState(
    () => activeTab === "browser" || Boolean(browserState && browserState.url !== "about:blank"),
  );

  useEffect(() => {
    if (activeTab === "editor" || effectiveEditorFile) {
      setHasOpenedEditor(true);
    }
  }, [activeTab, effectiveEditorFile]);

  useEffect(() => {
    if (activeTab === "terminals" || terminals.length > 0) {
      setHasOpenedTerminals(true);
    }
  }, [activeTab, terminals.length]);

  useEffect(() => {
    if (activeTab === "browser" || Boolean(browserState && browserState.url !== "about:blank")) {
      setHasOpenedBrowser(true);
    }
  }, [activeTab, browserState]);

  const effectiveWidth = clampAuxPaneWidth(
    controlledWidth ?? internalWidth,
    effectiveMaxWidth,
  );
  const effectiveTheme = controlledTheme ?? domTheme;

  useEffect(() => {
    if (controlledWidth !== undefined) {
      setInternalWidth(clampAuxPaneWidth(controlledWidth, effectiveMaxWidth));
    }
  }, [controlledWidth, effectiveMaxWidth]);

  useEffect(() => {
    if (controlledTheme !== undefined || typeof window === "undefined") return;
    const sync = (ev: Event): void => {
      const detail = (ev as CustomEvent<{ theme?: ResolvedTheme }>).detail;
      setDomTheme(detail?.theme ?? readDocumentTheme());
    };
    window.addEventListener("themechange", sync);
    return () => {
      window.removeEventListener("themechange", sync);
    };
  }, [controlledTheme]);

  const applyWidth = useCallback(
    (nextWidth: number): void => {
      const clamped = clampAuxPaneWidth(nextWidth, effectiveMaxWidth);
      setInternalWidth(clamped);
      onWidthChange?.(clamped);
    },
    [effectiveMaxWidth, onWidthChange],
  );

  useEffect(() => {
    if (!dragState.dragging) return;
    const handlePointerMove = (ev: PointerEvent): void => {
      applyWidth(computeAuxSashDragWidth(dragState, ev.clientX, effectiveMaxWidth));
    };
    const handlePointerUp = (): void => {
      dispatchDrag({ type: "end" });
    };
    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerUp);
    window.addEventListener("blur", handlePointerUp);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
      window.removeEventListener("blur", handlePointerUp);
    };
  }, [dragState, applyWidth, effectiveMaxWidth]);

  const badgeCounts = useMemo(() => {
    const workingSwarm = swarm.members.filter((m) => m.state === "working").length;
    const runningSubagents = subagents.filter((s) => s.status === "running").length;
    const runningTasks = effectiveTasks.filter((tItem) => tItem.status === "running").length;
    const runningTerminals = terminals.filter((tItem) => tItem.status === "running").length;
    const activeBrowser = browserState && browserState.url !== "about:blank" ? 1 : 0;
    return {
      editor: 0,
      swarm: workingSwarm,
      subagents: runningSubagents,
      tasks: runningTasks,
      browser: activeBrowser,
      artifacts: artifacts.length,
      files: gitStatus.files.length,
      terminals: runningTerminals,
    };
  }, [
    swarm.members,
    subagents,
    effectiveTasks,
    browserState,
    artifacts.length,
    gitStatus.files.length,
    terminals,
  ]);

  const launcherActions = useMemo(
    () => [
      {
        id: "review",
        label: t("aux.action.review"),
        Icon: FileDiff,
        badge: gitStatus.files.length > 0 ? gitStatus.files.length : undefined,
        onSelect: () => onTabChange("files"),
      },
      {
        id: "open-file",
        label: t("aux.action.openFile"),
        Icon: FileCode2,
        onSelect: () => {
          onTabChange("editor");
        },
      },
      {
        id: "terminal",
        label: t("aux.action.terminal"),
        Icon: Terminal,
        badge: badgeCounts.terminals > 0 ? badgeCounts.terminals : undefined,
        onSelect: () => onTabChange("terminals"),
      },
      {
        id: "browser",
        label: t("aux.action.browser"),
        Icon: Globe,
        onSelect: () => onTabChange("browser"),
      },
      {
        id: "side-question",
        label: t("aux.action.sideQuestion"),
        Icon: MessageSquarePlus,
        onSelect: () => onTabChange("side-question"),
      },
      {
        id: "swarm",
        label: t("aux.action.swarm"),
        Icon: Network,
        badge: badgeCounts.swarm > 0 ? badgeCounts.swarm : undefined,
        onSelect: () => onTabChange("swarm"),
      },
      {
        id: "plugins",
        label: t("aux.action.plugins"),
        Icon: Blocks,
        hasChevron: true,
        onSelect: () => {
          setPluginsSubmenuOpen((v) => !v);
        },
      },
    ],
    [
      t,
      gitStatus.files.length,
      badgeCounts.terminals,
      badgeCounts.swarm,
      onTabChange,
      onOpenFileQuickSearch,
    ],
  );

  const auxPanelPlugins = useMemo(
    () =>
      plugins.filter(
        (p) => p.installed && p.enabled && (Boolean(p.hasAuxPanel) || p.category === "mcp"),
      ),
    [plugins],
  );

  const activeAuxPlugin = useMemo(
    () =>
      (activeAuxPluginId
        ? plugins.find((p) => p.id === activeAuxPluginId)
        : auxPanelPlugins[0]) ?? null,
    [activeAuxPluginId, auxPanelPlugins, plugins],
  );

  const [auxPluginSource, setAuxPluginSource] = useState<ExtensionSourceSnapshot | null>(null);
  const [auxMcpTest, setAuxMcpTest] = useState<McpConnectionTestResult | null>(null);
  const auxProbe = useMcpTest(client, `${open}:${activeTab}:${activeCwd}:${activeAuxPlugin?.id}`);

  useEffect(() => {
    setAuxMcpTest(null);
    if (!open || activeTab !== "plugin-view" || !activeAuxPlugin) {
      setAuxPluginSource(null);
      return;
    }
    let cancelled = false;
    void client
      .invoke("plugins.readExtensionSource", {
        id: activeAuxPlugin.id,
        ...(activeCwd ? { cwd: activeCwd } : {}),
      })
      .then((snap) => {
        if (!cancelled) setAuxPluginSource(snap);
      })
      .catch(() => {
        if (!cancelled) setAuxPluginSource(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeAuxPlugin, activeCwd, activeTab, client, open]);

  const isAnyDragging = dragState.dragging || isDraggingSash;

  const normalizedOmnibox = omniboxQuery.trim().toLowerCase();
  const visibleActions = normalizedOmnibox
    ? launcherActions.filter((a) => a.label.toLowerCase().includes(normalizedOmnibox))
    : launcherActions;

  const handleOmniboxSubmit = (ev: React.FormEvent) => {
    ev.preventDefault();
    const raw = omniboxQuery.trim();
    if (!raw) return;
    if (looksLikeUrl(raw)) {
      const targetUrl = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
      setOmniboxQuery("");
      onTabChange("browser");
      void client
        .invoke("browser.act", { action: "navigate", url: targetUrl })
        .then((snap) => onBrowserStateChange?.(snap))
        .catch(() => {});
      return;
    }
    const exactAction = visibleActions[0];
    if (exactAction && visibleActions.length === 1) {
      setOmniboxQuery("");
      exactAction.onSelect();
      return;
    }
    setSideQuestionInput(raw);
    setOmniboxQuery("");
    onTabChange("side-question");
  };

  const handleSubmitSideQuestion = async (ev: React.FormEvent) => {
    ev.preventDefault();
    const q = sideQuestionInput.trim();
    if (!q || sideQuestionBusy) return;
    setSideQuestionInput("");
    setSideQuestionBusy(true);
    try {
      const answer = onAskSideQuestion ? await onAskSideQuestion(q) : undefined;
      setSideQuestionHistory((prev) => [
        ...prev,
        {
          id: `sq-${Date.now()}`,
          q,
          a:
            typeof answer === "string" && answer.trim().length > 0
              ? answer
              : t("aux.sent"),
        },
      ]);
    } finally {
      setSideQuestionBusy(false);
    }
  };

  return (
    <aside
      aria-label="Auxiliary Workbench Pane"
      aria-hidden={!open}
      data-testid="aux-pane"
      data-open={open ? "true" : "false"}
      className={
        compactOverlay
          ? `absolute inset-0 z-20 flex overflow-hidden bg-zenshi-card text-zenshi-fg transition-opacity duration-200 ease-expo-out motion-reduce:transition-none ${
              open ? "opacity-100" : "pointer-events-none opacity-0"
            }`
          : `relative flex h-full shrink-0 overflow-hidden bg-zenshi-card text-zenshi-fg ${
              open ? "border-l border-zenshi-border" : "pointer-events-none border-l-0"
            } ${
              isAnyDragging
                ? ""
                : "transition-[width] duration-200 ease-expo-out"
            } motion-reduce:transition-none`
      }
      style={
        compactOverlay
          ? undefined
          : { width: open ? `${effectiveWidth}px` : "0px" }
      }
    >
      <AuxSashDragShield dragging={dragState.dragging} />

      {/* Drag-Resizable Left Hairline Sash (desktop split mode) */}
      {open && !compactOverlay ? (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize auxiliary pane"
          aria-valuemin={AUX_PANE_MIN_WIDTH}
          aria-valuemax={effectiveMaxWidth}
          aria-valuenow={effectiveWidth}
          tabIndex={0}
          data-testid="aux-pane-sash"
          onPointerDown={(e) => {
            e.preventDefault();
            dispatchDrag({
              type: "start",
              clientX: e.clientX,
              startWidth: effectiveWidth,
              maxWidth: effectiveMaxWidth,
            });
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft") {
              e.preventDefault();
              applyWidth(effectiveWidth + 16);
            } else if (e.key === "ArrowRight") {
              e.preventDefault();
              applyWidth(effectiveWidth - 16);
            }
          }}
          className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize transition-colors duration-150 hover:bg-zenshi-border-strong motion-reduce:transition-none"
          style={dragState.dragging ? { backgroundColor: "var(--zenshi-border-strong)" } : undefined}
        />
      ) : null}

      <div
        className={`flex min-w-0 flex-1 flex-col overflow-hidden transition-opacity duration-150 motion-reduce:transition-none ${
          open ? "opacity-100" : "opacity-0"
        }`}
        style={compactOverlay ? undefined : { minWidth: `${effectiveWidth}px` }}
      >
        {activeTab === "launcher" ? (
          /* Default Omnibox & Action Launcher Home View */
          <div
            data-testid="side-panel-new-tab-view"
            className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pt-6 pb-8 sm:px-8"
          >
            <div className="mx-auto w-full max-w-lg">
              {/* Top Omnibox Pill + Customize Sections (⋮) + Close (×) */}
              <div className="flex items-center gap-1.5">
                <form onSubmit={handleOmniboxSubmit} className="relative min-w-0 flex-1">
                  <Search
                    className="pointer-events-none absolute top-1/2 left-3.5 h-3.5 w-3.5 -translate-y-1/2 text-zenshi-muted"
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    value={omniboxQuery}
                    onChange={(e) => setOmniboxQuery(e.target.value)}
                    placeholder={t("aux.omniboxPlaceholder")}
                    aria-label={t("aux.omniboxPlaceholder")}
                    data-testid="new-tab-search-input"
                    className={`h-9 w-full rounded-full border border-zenshi-border bg-zenshi-card pl-9 text-[13px] text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)] focus:border-zenshi-border-strong ${
                      omniboxQuery.length > 0 ? "pr-9" : "pr-4"
                    }`}
                  />
                  {omniboxQuery.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => setOmniboxQuery("")}
                      aria-label={t("plugins.clearSearch")}
                      data-testid="new-tab-search-clear"
                      className="absolute top-1/2 right-1 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  ) : null}
                </form>

                <div ref={customizeMenuRef} className="relative">
                  <button
                    type="button"
                    onClick={() => setCustomizeMenuOpen((v) => !v)}
                    aria-label={t("aux.customizeSections")}
                    aria-expanded={customizeMenuOpen}
                    title={t("aux.customizeSections")}
                    data-testid="overview-panel-customize-trigger"
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                  >
                    <MoreVertical className="h-4 w-4" aria-hidden="true" />
                  </button>

                  {customizeMenuOpen ? (
                    <div
                      role="menu"
                      data-testid="overview-panel-customize-menu"
                      className="absolute top-full right-0 z-30 mt-1.5 w-48 rounded-xl border border-zenshi-border-strong bg-zenshi-card py-1.5 text-xs"
                      style={{ boxShadow: "var(--zenshi-shadow-md)" }}
                    >
                      <div className="px-3 py-1 text-[11px] font-medium text-zenshi-muted">
                        {t("aux.customizeSections")}
                      </div>
                      {(
                        [
                          { key: "artifacts", label: t("aux.section.artifacts") },
                          { key: "subagents", label: t("aux.section.subagents") },
                          { key: "tasks", label: t("aux.section.backgroundTasks") },
                        ] as const
                      ).map((sec) => (
                        <button
                          key={sec.key}
                          type="button"
                          role="menuitem"
                          onClick={() =>
                            setEnabledSections((prev) => ({
                              ...prev,
                              [sec.key]: !prev[sec.key],
                            }))
                          }
                          className="flex h-8 w-full items-center justify-between px-3 text-left text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                        >
                          <span>{sec.label}</span>
                          {enabledSections[sec.key] ? (
                            <Check
                              className="h-3.5 w-3.5 text-zenshi-primary"
                              aria-hidden="true"
                            />
                          ) : null}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>

                <button
                  type="button"
                  onClick={onClose}
                  aria-label={t("aux.close")}
                  title={t("aux.close")}
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              {/* Clean Borderless Launcher Actions + Inline `插件 ›` Submenu */}
              <div className="mt-4 space-y-0.5">
                {visibleActions.map((act) => {
                  const ActIcon = act.Icon;
                  if (act.id === "plugins") {
                    return (
                      <div key={act.id} ref={pluginsMenuRef} className="relative">
                        <button
                          type="button"
                          data-testid="new-tab-card-extensions"
                          aria-expanded={pluginsSubmenuOpen}
                          onClick={act.onSelect}
                          className="flex h-9 w-full items-center justify-between rounded-md px-2.5 text-left text-[13px] text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                        >
                          <span className="inline-flex items-center gap-3">
                            <ActIcon
                              className="h-4 w-4 shrink-0 text-zenshi-fg-secondary"
                              aria-hidden="true"
                            />
                            <span>{act.label}</span>
                          </span>
                          <ChevronRight
                            className="h-3.5 w-3.5 text-zenshi-muted"
                            aria-hidden="true"
                          />
                        </button>

                        {pluginsSubmenuOpen ? (
                          <div
                            role="menu"
                            data-testid="plugins-submenu"
                            className="absolute top-full left-0 z-30 mt-1 max-h-64 min-w-[224px] overflow-y-auto rounded-xl border border-zenshi-border-strong bg-zenshi-card py-1.5 text-xs"
                            style={{ boxShadow: "var(--zenshi-shadow-md)" }}
                          >
                            <div className="px-3 py-1 text-[11px] font-medium text-zenshi-muted">
                              {t("aux.action.plugins")}
                            </div>

                            {auxPanelPlugins.length === 0 ? (
                              <div
                                data-testid="plugins-submenu-empty"
                                className="px-3 py-1.5 text-xs text-zenshi-muted"
                              >
                                {t("aux.noPluginsAvailable")}
                              </div>
                            ) : (
                              auxPanelPlugins.map((pl) => (
                                <button
                                  key={pl.id}
                                  type="button"
                                  role="menuitem"
                                  data-testid="plugins-submenu-item"
                                  onClick={() => {
                                    setPluginsSubmenuOpen(false);
                                    if (onSelectAuxPlugin) {
                                      onSelectAuxPlugin(pl.id);
                                    } else {
                                      setInternalAuxPluginId(pl.id);
                                      onTabChange("plugin-view");
                                    }
                                  }}
                                  className="flex h-8 w-full items-center gap-2.5 px-3 text-left text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                                >
                                  {pl.category === "mcp" ? (
                                    <Plug
                                      className="h-3.5 w-3.5 shrink-0 text-zenshi-fg-secondary"
                                      aria-hidden="true"
                                    />
                                  ) : pl.category === "skill" ? (
                                    <FileCode2
                                      className="h-3.5 w-3.5 shrink-0 text-zenshi-fg-secondary"
                                      aria-hidden="true"
                                    />
                                  ) : (
                                    <Blocks
                                      className="h-3.5 w-3.5 shrink-0 text-zenshi-fg-secondary"
                                      aria-hidden="true"
                                    />
                                  )}
                                  <span className="truncate">{pl.name}</span>
                                </button>
                              ))
                            )}

                            {onOpenPlugins ? (
                              <>
                                <div className="my-1 border-t border-zenshi-border" />
                                <button
                                  type="button"
                                  role="menuitem"
                                  data-testid="plugins-submenu-browse"
                                  onClick={() => {
                                    setPluginsSubmenuOpen(false);
                                    onOpenPlugins();
                                  }}
                                  className="flex h-8 w-full items-center justify-between px-3 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                                >
                                  <span>{t("aux.browsePlugins")}</span>
                                  <ExternalLink
                                    className="h-3.5 w-3.5 text-zenshi-muted"
                                    aria-hidden="true"
                                  />
                                </button>
                              </>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    );
                  }

                  return (
                    <button
                      key={act.id}
                      type="button"
                      data-testid={`new-tab-card-${act.id}`}
                      onClick={act.onSelect}
                      className="flex h-9 w-full items-center justify-between rounded-md px-2.5 text-left text-[13px] text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                    >
                      <span className="inline-flex items-center gap-3">
                        <ActIcon
                          className="h-4 w-4 shrink-0 text-zenshi-fg-secondary"
                          aria-hidden="true"
                        />
                        <span>{act.label}</span>
                      </span>
                      {act.badge !== undefined ? (
                        <span className="font-mono text-xs tabular-nums text-zenshi-muted">
                          {act.badge}
                        </span>
                      ) : act.hasChevron ? (
                        <ChevronRight
                          className="h-3.5 w-3.5 text-zenshi-muted"
                          aria-hidden="true"
                        />
                      ) : null}
                    </button>
                  );
                })}
              </div>

              {/* Conditional Live Sections: Artifacts / Subagents / Background Tasks */}
              {enabledSections.artifacts && artifacts.length > 0 ? (
                <div className="mt-6 space-y-1">
                  <div className="flex items-center gap-2 px-2.5 text-xs text-zenshi-muted">
                    <span>{t("aux.section.artifacts")}</span>
                    <span className="tabular-nums">{artifacts.length}</span>
                  </div>
                  {artifacts.slice(0, 4).map((art) => (
                    <button
                      key={art.id}
                      type="button"
                      onClick={() => {
                        onSelectArtifact?.(art.id);
                        onTabChange("artifacts");
                      }}
                      className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                    >
                      <FileText className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
                      <span className="truncate">{art.title}</span>
                    </button>
                  ))}
                </div>
              ) : null}

              {enabledSections.subagents && subagents.length > 0 ? (
                <div className="mt-5 space-y-1">
                  <div className="flex items-center gap-2 px-2.5 text-xs text-zenshi-muted">
                    <span>{t("aux.section.subagents")}</span>
                    <span className="tabular-nums">{subagents.length}</span>
                  </div>
                  {subagents.slice(0, 4).map((sub) => (
                    <button
                      key={sub.id}
                      type="button"
                      onClick={() => onTabChange("subagents")}
                      className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                    >
                      {sub.status === "running" ? (
                        <RefreshCw
                          className="h-3.5 w-3.5 shrink-0 text-zenshi-primary"
                          aria-hidden="true"
                        />
                      ) : (
                        <CheckCircle2
                          className="h-3.5 w-3.5 shrink-0 text-zenshi-muted"
                          aria-hidden="true"
                        />
                      )}
                      <span className="truncate">{sub.role || sub.name}</span>
                    </button>
                  ))}
                </div>
              ) : null}

              {enabledSections.tasks && effectiveTasks.length > 0 ? (
                <div className="mt-5 space-y-1">
                  <div className="flex items-center gap-2 px-2.5 text-xs text-zenshi-muted">
                    <span>{t("aux.section.backgroundTasks")}</span>
                    <span className="tabular-nums">{effectiveTasks.length}</span>
                  </div>
                  {effectiveTasks.slice(0, 4).map((taskItem) => (
                    <button
                      key={taskItem.id}
                      type="button"
                      onClick={() => onTabChange("tasks")}
                      className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                    >
                      {taskItem.status === "failed" ? (
                        <XCircle
                          className="h-3.5 w-3.5 shrink-0 text-zenshi-muted"
                          aria-hidden="true"
                        />
                      ) : (
                        <Terminal
                          className="h-3.5 w-3.5 shrink-0 text-zenshi-muted"
                          aria-hidden="true"
                        />
                      )}
                      <span className="truncate">{taskItem.title}</span>
                    </button>
                  ))}
                  {effectiveTasks.length > 4 ? (
                    <button
                      type="button"
                      onClick={() => onTabChange("tasks")}
                      className="inline-flex h-7 items-center px-2.5 text-xs text-zenshi-muted underline underline-offset-2 hover:text-zenshi-fg"
                    >
                      {t("aux.viewAll")}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        ) : (
          /* Active Sub-Surface View with Clean Single-Line Header + Hamburger Menu */
          <>
            <header className="relative flex h-10 shrink-0 items-center justify-between gap-2 border-b border-zenshi-border px-2">
              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onTabChange("launcher")}
                  aria-label={t("aux.launcher")}
                  title={t("aux.launcher")}
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                >
                  <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                </button>

                <div ref={tabMenuRef} className="relative flex min-w-0 items-center gap-1">
                  {(() => {
                    const currentMeta = AUX_TABS.find((tb) => tb.id === activeTab);
                    const CurrentIcon = currentMeta?.icon ?? Layers;
                    const currentCount = currentMeta ? badgeCounts[currentMeta.id] : 0;
                    const totalAlerts = Object.values(badgeCounts).reduce((a, b) => a + b, 0);
                    return (
                      <>
                        <button
                          type="button"
                          onClick={() => setTabMenuOpen((v) => !v)}
                          aria-haspopup="menu"
                          aria-expanded={tabMenuOpen}
                          data-testid="aux-tab-hamburger-trigger"
                          className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-md px-2 text-xs font-medium text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                        >
                          <Menu className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
                          <CurrentIcon className="h-3.5 w-3.5 shrink-0 text-zenshi-primary" aria-hidden="true" />
                          <span className="truncate">
                            {currentMeta ? t(currentMeta.labelKey) : t("aux.launcher")}
                          </span>
                          {currentCount > 0 ? (
                            <span className="font-mono text-[11px] tabular-nums text-zenshi-muted">
                              {currentCount}
                            </span>
                          ) : totalAlerts > 0 ? (
                            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-zenshi-primary" aria-hidden="true" />
                          ) : null}
                        </button>
                        {tabMenuOpen ? (
                          <div
                            role="menu"
                            aria-label="Auxiliary pane surfaces"
                            data-testid="aux-tab-hamburger-menu"
                            className="zenshi-menu absolute left-0 top-full z-40 mt-1 w-52 rounded-xl border border-zenshi-border-strong bg-zenshi-card p-1"
                            style={{ boxShadow: "var(--zenshi-shadow-md)" }}
                          >
                            {AUX_TABS.map((tab) => {
                              const Icon = tab.icon;
                              const isSelected = activeTab === tab.id;
                              const count = badgeCounts[tab.id];
                              const tabLabel = t(tab.labelKey);
                              return (
                                <button
                                  key={tab.id}
                                  role="menuitem"
                                  type="button"
                                  id={`zenshi-aux-tab-${tab.id}`}
                                  onClick={() => {
                                    onTabChange(tab.id);
                                    setTabMenuOpen(false);
                                  }}
                                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors duration-150 motion-reduce:transition-none ${
                                    isSelected
                                      ? "bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                                      : "text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                                  }`}
                                >
                                  <span className="inline-flex min-w-0 items-center gap-2">
                                    <Icon className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
                                    <span className="truncate">{tabLabel}</span>
                                  </span>
                                  <span className="inline-flex shrink-0 items-center gap-1.5">
                                    {count > 0 ? (
                                      <span className="font-mono text-[11px] tabular-nums text-zenshi-muted">
                                        {count}
                                      </span>
                                    ) : null}
                                    {isSelected ? (
                                      <Check className="h-3.5 w-3.5 text-zenshi-primary" aria-hidden="true" />
                                    ) : null}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        ) : null}
                      </>
                    );
                  })()}
                </div>
              </div>

              <button
                type="button"
                onClick={onClose}
                aria-label={t("aux.close")}
                title={t("aux.close")}
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </header>

            <div
              role="tabpanel"
              id={`zenshi-aux-panel-${activeTab}`}
              aria-labelledby={
                activeTab === "side-question" || activeTab === "plugin-view"
                  ? undefined
                  : `zenshi-aux-tab-${activeTab}`
              }
              className={
                activeTab === "editor" || activeTab === "terminals"
                  ? "hidden"
                  : "min-h-0 flex-1 overflow-hidden bg-zenshi-card"
              }
            >
              {activeTab === "plugin-view" ? (
                <div
                  data-testid="aux-plugin-view"
                  className="flex h-full flex-col gap-4 overflow-y-auto px-5 py-5"
                >
                  {activeAuxPlugin ? (
                    <>
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-3">
                          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-zenshi-border bg-[var(--zenshi-fill-subtle)]">
                            {activeAuxPlugin.category === "mcp" ? (
                              <Plug className="h-4 w-4 text-zenshi-fg-secondary" aria-hidden="true" />
                            ) : (
                              <Blocks className="h-4 w-4 text-zenshi-fg-secondary" aria-hidden="true" />
                            )}
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-[13px] font-medium text-zenshi-fg">
                                {activeAuxPlugin.name}
                              </span>
                              <span className="font-mono text-[11px] tabular-nums text-zenshi-muted">
                                v{activeAuxPlugin.version}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5 text-[11px] text-zenshi-muted">
                              <span>{activeAuxPlugin.author}</span>
                              {activeAuxPlugin.verifiedSignature ? (
                                <span className="inline-flex items-center gap-0.5 text-zenshi-success">
                                  <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                                  <span>{t("plugins.verified")}</span>
                                </span>
                              ) : null}
                            </div>
                          </div>
                        </div>

                        {onOpenPluginDetail ? (
                          <button
                            type="button"
                            onClick={() => onOpenPluginDetail(activeAuxPlugin.id)}
                            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-zenshi-border px-2.5 text-xs text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                          >
                            <span>{t("plugins.detailOverview")}</span>
                            <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          </button>
                        ) : null}
                      </div>

                      <p className="max-w-[58ch] text-xs leading-relaxed text-zenshi-fg-secondary">
                        {(locale === "zh-CN" || locale === "zh-TW") && activeAuxPlugin.descriptionZh
                          ? activeAuxPlugin.descriptionZh
                          : activeAuxPlugin.description}
                      </p>

                      {activeAuxPlugin.capabilities && activeAuxPlugin.capabilities.length > 0 ? (
                        <div className="space-y-1.5">
                          <div className="text-[11px] font-medium text-zenshi-muted">
                            {t("plugins.detailCapabilities")}
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {activeAuxPlugin.capabilities.map((cap) => (
                              <span
                                key={cap}
                                className="inline-flex items-center gap-1 rounded-md border border-zenshi-border bg-[var(--zenshi-fill-subtle)] px-2 py-1 font-mono text-xs text-zenshi-fg"
                              >
                                <Cpu className="h-3 w-3 text-zenshi-muted" aria-hidden="true" />
                                <span>{cap}</span>
                              </span>
                            ))}
                          </div>
                        </div>
                      ) : null}

                      {activeAuxPlugin.id === "zenshi.bundle.swarm" ? (
                        <div>
                          <button
                            type="button"
                            onClick={() => onTabChange("swarm")}
                            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-zenshi-primary px-3 text-xs font-medium text-zenshi-primary-fg"
                          >
                            <Network className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{t("aux.swarm")}</span>
                          </button>
                        </div>
                      ) : null}

                      {activeAuxPlugin.category === "mcp" ? (
                        <div className="space-y-2">
                          <button
                            type="button"
                            onClick={() => {
                              if (auxProbe.testing) return auxProbe.cancel();
                              void auxProbe.run({ pluginId: activeAuxPlugin.id, cwd: activeCwd, trusted: true })
                                .then((result) => { if (result) setAuxMcpTest(result); });
                            }}
                            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zenshi-border-strong bg-zenshi-bg px-3 text-xs font-medium text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] disabled:opacity-45 motion-reduce:transition-none"
                          >
                            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>
                              {auxProbe.testing ? (isZh ? "取消" : "Cancel") : (isZh ? "信任并测试" : "Trust & test")}
                            </span>
                          </button>

                          {auxMcpTest ? (
                            <div className="space-y-1.5 rounded-xl border border-zenshi-border bg-[var(--zenshi-fill-subtle)] px-3.5 py-2.5 text-xs">
                              <div
                                className={
                                  auxMcpTest.ok
                                    ? "font-medium text-zenshi-success"
                                    : "font-medium text-zenshi-danger"
                                }
                              >
                                {mcpTestSummary(auxMcpTest, isZh)}
                              </div>
                              {auxMcpTest.tools.length > 0 ? (
                                <div className="flex flex-wrap gap-1">
                                  {auxMcpTest.tools.map((tl) => (
                                    <span
                                      key={tl.name}
                                      title={tl.description}
                                      className="rounded-md border border-zenshi-border bg-zenshi-card px-2 py-0.5 font-mono text-[11px] text-zenshi-fg"
                                    >
                                      {tl.name}
                                    </span>
                                  ))}
                                </div>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      ) : null}

                      {auxPluginSource ? (
                        <div className="space-y-1.5">
                          <div className="truncate font-mono text-[11px] text-zenshi-muted">
                            {auxPluginSource.path ?? activeAuxPlugin.id}
                          </div>
                          <pre className="max-h-64 overflow-auto rounded-xl border border-zenshi-border bg-[var(--zenshi-fill-subtle)] px-3.5 py-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-zenshi-fg">
                            {auxPluginSource.sourceText}
                          </pre>
                        </div>
                      ) : null}
                    </>
                  ) : (
                    <p className="max-w-[50ch] text-xs text-zenshi-muted">
                      {t("aux.noPluginsAvailable")}
                    </p>
                  )}
                </div>
              ) : null}

              {activeTab === "side-question" ? (
                <div className="flex h-full flex-col justify-between p-4">
                  <div className="min-h-0 flex-1 space-y-3 overflow-y-auto">
                    {sideQuestionHistory.map((entry) => (
                      <div
                        key={entry.id}
                        className="space-y-1.5 rounded-xl border border-zenshi-border bg-zenshi-bg px-3.5 py-2.5 text-xs"
                      >
                        <div className="font-medium text-zenshi-fg">{entry.q}</div>
                        <div className="leading-relaxed text-zenshi-fg-secondary">{entry.a}</div>
                      </div>
                    ))}
                  </div>
                  <form
                    onSubmit={(e) => {
                      void handleSubmitSideQuestion(e);
                    }}
                    className="mt-3 flex items-center gap-2"
                  >
                    <input
                      type="text"
                      value={sideQuestionInput}
                      onChange={(e) => setSideQuestionInput(e.target.value)}
                      placeholder={t("aux.sideQuestionPlaceholder")}
                      aria-label={t("aux.action.sideQuestion")}
                      className="h-9 min-w-0 flex-1 rounded-xl border border-zenshi-border-strong bg-zenshi-bg px-3 text-xs text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)]"
                      autoFocus
                    />
                    <button
                      type="submit"
                      disabled={!sideQuestionInput.trim() || sideQuestionBusy}
                      aria-label={t("aux.sideQuestionSend")}
                      className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-zenshi-primary text-zenshi-primary-fg disabled:opacity-45"
                    >
                      <ArrowRight className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </form>
                </div>
              ) : null}

              {activeTab === "editor" ? null : null}
              {activeTab === "swarm" ? (
                <SwarmTab
                  key={activeSessionId ?? "none"}
                  swarm={swarm}
                  endpoints={endpoints}
                  routingGroups={routingGroups}
                  activeSwarmModel={activeSwarmModel}
                  onUpdateSwarmModel={
                    onUpdateAgentModels
                      ? (model) => onUpdateAgentModels({ swarmModel: model })
                      : undefined
                  }
                  maxParallelWorkers={maxParallelWorkers}
                  onUpdateMaxParallelWorkers={onUpdateMaxParallelWorkers}
                  onOpenConcurrencySettings={onOpenConcurrencySettings}
                  onRefresh={onRefreshSwarm}
                  swarmPaused={swarm.paused}
                  onPauseSwarm={onPauseSwarm}
                  onResumeSwarm={onResumeSwarm}
                  onDiscardSwarm={onDiscardSwarm}
                  onReadBoard={swarm.sessionId || activeSessionId ? (request) => client.invoke("swarm.readBoard", {
                    ...request, sessionId: (swarm.sessionId ?? activeSessionId)!,
                  }) : undefined}
                  onUpdateMemberModels={onUpdateMemberModels}
                  mainModel={swarmMainModel}
                  defaultModel={swarmDefaultModel}
                />
              ) : null}
              {activeTab === "subagents" ? (
                <SubagentsTab
                  key={`${activeSessionId ?? "none"}:${shareAgentsAcrossSessions}`}
                  subagents={subagents}
                  sessionTitles={subagentSessionTitles}
                  shareAgentsAcrossSessions={shareAgentsAcrossSessions}
                  endpoints={endpoints}
                  streamerMode={streamerMode}
                  routingGroups={routingGroups}
                  activeSubagentModel={activeSubagentModel}
                  activeSubagentEffort={activeSubagentEffort}
                  onUpdateAgentModels={onUpdateAgentModels}
                  onOpenTranscript={transcriptHandler}
                />
              ) : null}
              {activeTab === "tasks" ? (
                <TasksTab
                  tasks={effectiveTasks}
                  client={client}
                  onTasksChange={onBackgroundTasksChange}
                />
              ) : null}
              {activeTab === "artifacts" ? (
                <ArtifactsTab
                  key={activeSessionId ?? "none"}
                  artifacts={artifacts}
                  selectedArtifactId={selectedArtifactId}
                  onSelectArtifact={onSelectArtifact}
                  resolvedTheme={effectiveTheme}
                  client={client}
                  activeCwd={activeCwd ?? gitStatus.cwd}
                  onOpenInBrowser={onOpenInBrowser}
                  onOpenInEditor={(filePath, line) => {
                    setInternalEditorFile({
                      path: filePath,
                      ...(line !== undefined ? { line } : {}),
                      nonce: Date.now(),
                    });
                    onTabChange("editor");
                  }}
                />
              ) : null}
              {activeTab === "files" ? (
                <FilesChangedTab
                  gitStatus={gitStatus}
                  client={client}
                  onRefresh={onRefreshGit}
                  onOpenInBrowser={onOpenInBrowser}
                  onOpenInEditor={(filePath, line) => {
                    setInternalEditorFile({
                      path: filePath,
                      ...(line !== undefined ? { line } : {}),
                      nonce: Date.now(),
                    });
                    onTabChange("editor");
                  }}
                />
              ) : null}
            </div>
          </>
        )}

        {/* Single Persistent Fiber Instances for Editor, Terminals & Browser (never unmounted when switching tabs) */}
        {hasOpenedBrowser ? (
          <div
            role={activeTab === "browser" ? "tabpanel" : undefined}
            id={activeTab === "browser" ? "zenshi-aux-panel-browser" : undefined}
            aria-labelledby={activeTab === "browser" ? "zenshi-aux-tab-browser" : undefined}
            className={
              activeTab === "browser"
                ? "flex min-h-0 flex-1 flex-col overflow-hidden bg-zenshi-card"
                : "hidden"
            }
          >
            <BrowserTab
              client={client}
              browserState={browserState}
              onBrowserStateChange={onBrowserStateChange}
              onSubmitAnnotations={onSubmitBrowserAnnotations}
            />
          </div>
        ) : null}
        {hasOpenedEditor ? (
          <div
            role={activeTab === "editor" ? "tabpanel" : undefined}
            id={activeTab === "editor" ? "zenshi-aux-panel-editor" : undefined}
            aria-labelledby={activeTab === "editor" ? "zenshi-aux-tab-editor" : undefined}
            className={
              activeTab === "editor"
                ? "min-h-0 flex-1 overflow-hidden bg-zenshi-card"
                : "hidden"
            }
          >
            <CodeEditorTab
              cwd={activeCwd ?? gitStatus.cwd}
              client={client}
              requestedFile={effectiveEditorFile}
              onOpenInBrowser={onOpenInBrowser}
            />
          </div>
        ) : null}
        {hasOpenedTerminals ? (
          <div
            role={activeTab === "terminals" ? "tabpanel" : undefined}
            id={activeTab === "terminals" ? "zenshi-aux-panel-terminals" : undefined}
            aria-labelledby={activeTab === "terminals" ? "zenshi-aux-tab-terminals" : undefined}
            className={
              activeTab === "terminals"
                ? "min-h-0 flex-1 overflow-hidden bg-zenshi-card"
                : "hidden"
            }
          >
            <TerminalsTab
              terminals={terminals}
              client={client}
              activeCwd={activeCwd}
              terminalSessions={terminalSessions}
            />
          </div>
        ) : null}
      </div>
    </aside>
  );
}
