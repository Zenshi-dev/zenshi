import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Bot,
  CornerDownLeft,
  FileCode2,
  FileDiff,
  FolderGit2,
  Globe,
  Layers,
  MessageSquare,
  Network,
  PanelLeft,
  PanelRight,
  Plus,
  Route,
  Search,
  Settings,
  SunMoon,
  Terminal,
  X,
} from "lucide-react";
import type {
  AuxPaneTabId,
  ContextMentionCandidate,
  ProjectWorkspace,
  SessionSummary,
  SettingsTabId,
  SidebarSectionId,
  SlashCommandItem,
} from "../../../shared/contracts.js";
import { useI18n } from "../../lib/i18n.js";
import { usePresence } from "../../lib/use-presence.js";
import { SLASH_DESCRIPTIONS_ZH } from "../composer/Composer.js";

export type CommandPaletteCategory =
  | "action"
  | "file"
  | "settings"
  | "aux-tab"
  | "skill"
  | "session"
  | "project";

export interface CommandPaletteActionItem {
  readonly id: string;
  readonly label: string;
  readonly subtitle?: string;
  readonly category: CommandPaletteCategory;
  readonly keywords?: readonly string[];
  readonly shortcut?: readonly string[];
  readonly badge?: string;
  readonly onSelect: () => void;
}

export interface CommandPaletteProps {
  readonly open: boolean;
  readonly initialCategory?: "all" | CommandPaletteCategory;
  readonly workspaceFiles?: readonly ContextMentionCandidate[];
  readonly onQueryWorkspaceFiles?: (query: string) => void;
  readonly onOpenWorkspaceFile?: (relPath: string) => void;
  readonly onClose: () => void;
  readonly onToggle?: () => void;
  readonly sessions: readonly SessionSummary[];
  readonly activeSessionId?: string | null;
  readonly projects: readonly ProjectWorkspace[];
  readonly activeProjectId?: string | null;
  readonly slashCommands: readonly SlashCommandItem[];
  readonly activeAuxTab?: AuxPaneTabId;
  readonly auxPaneOpen?: boolean;
  readonly customActions?: readonly CommandPaletteActionItem[];
  readonly onNewConversation: () => void;
  readonly onSelectSession: (sessionId: string) => void;
  readonly onSelectProject: (projectId: string) => void;
  readonly onSelectSlashCommand?: (commandName: string) => void;
  readonly onRunSlashCommand?: (command: SlashCommandItem) => void;
  readonly onOpenSettings: (tab: SettingsTabId) => void;
  readonly onOpenAuxTab: (tab: AuxPaneTabId) => void;
  readonly onToggleTheme?: () => void;
  readonly onToggleSidebar?: () => void;
  readonly onToggleAuxPane?: () => void;
  readonly onSwitchSidebarSection?: (section: SidebarSectionId) => void;
}

export interface FuzzyMatchResult {
  readonly matched: boolean;
  readonly score: number;
  readonly indices: readonly number[];
}

export interface PaletteSearchable {
  readonly label: string;
  readonly subtitle?: string;
  readonly keywords?: readonly string[];
  readonly category?: string;
}

export interface RankedPaletteItem<T extends PaletteSearchable> {
  readonly item: T;
  readonly score: number;
  readonly labelIndices: readonly number[];
}

const WORD_BOUNDARY_RE = /[\s/\\._:\-→&]+/;

function isWordBoundary(target: string, index: number): boolean {
  if (index === 0) return true;
  const prev = target[index - 1] ?? "";
  const curr = target[index] ?? "";
  if (WORD_BOUNDARY_RE.test(prev)) return true;
  // CamelCase boundary
  if (prev >= "a" && prev <= "z" && curr >= "A" && curr <= "Z") return true;
  return false;
}

/**
 * Keyboard-first fuzzy subsequence matcher scoring exact matches, prefix
 * matches, word-boundary / acronym matches, and contiguous character runs.
 */
export function fuzzyMatch(query: string, target: string): FuzzyMatchResult {
  const cleanQuery = query.trim().toLowerCase();
  if (!cleanQuery) {
    return { matched: true, score: 0, indices: [] };
  }
  const lowerTarget = target.toLowerCase();
  if (cleanQuery.length > lowerTarget.length) {
    return { matched: false, score: -Infinity, indices: [] };
  }

  if (lowerTarget === cleanQuery) {
    const indices = Array.from({ length: cleanQuery.length }, (_, i) => i);
    return { matched: true, score: 1000 + cleanQuery.length * 10, indices };
  }

  const indices: number[] = [];
  let searchFrom = 0;
  let score = 0;
  let prevMatchIndex = -2;
  let consecutiveRun = 0;

  for (let qi = 0; qi < cleanQuery.length; qi += 1) {
    const ch = cleanQuery[qi]!;
    // Prefer a word-boundary match if available ahead of a mid-word match.
    let bestIdx = -1;
    let firstIdx = -1;
    for (let ti = searchFrom; ti < lowerTarget.length; ti += 1) {
      if (lowerTarget[ti] !== ch) continue;
      if (firstIdx === -1) firstIdx = ti;
      if (ti === prevMatchIndex + 1 || isWordBoundary(target, ti)) {
        bestIdx = ti;
        break;
      }
    }
    const chosen = bestIdx !== -1 ? bestIdx : firstIdx;
    if (chosen === -1) {
      return { matched: false, score: -Infinity, indices: [] };
    }

    indices.push(chosen);

    if (chosen === 0) {
      score += 40;
    }
    if (isWordBoundary(target, chosen)) {
      score += 28;
    }
    if (chosen === prevMatchIndex + 1) {
      consecutiveRun += 1;
      score += 18 + consecutiveRun * 4;
    } else {
      consecutiveRun = 0;
      if (prevMatchIndex >= 0) {
        score -= Math.min(12, chosen - prevMatchIndex - 1);
      }
    }

    score += 10;
    prevMatchIndex = chosen;
    searchFrom = chosen + 1;
  }

  if (lowerTarget.startsWith(cleanQuery)) {
    score += 120;
  } else if (lowerTarget.includes(cleanQuery)) {
    score += 65;
  }

  // Slight tie-breaker favoring tighter spans and shorter labels.
  const span = (indices[indices.length - 1] ?? 0) - (indices[0] ?? 0) + 1;
  score -= Math.round((span - cleanQuery.length) * 0.5);
  score -= Math.round(target.length * 0.15);

  return { matched: true, score, indices };
}

/**
 * Filter and rank palette entries using fuzzy matching across label, subtitle,
 * category, and keywords. Supports leading `/` prefix to prioritize slash skills.
 */
export function filterAndRankPaletteItems<T extends PaletteSearchable>(
  items: readonly T[],
  query: string,
): readonly RankedPaletteItem<T>[] {
  const trimmed = query.trim();
  if (!trimmed) {
    return items.map((item) => ({ item, score: 0, labelIndices: [] }));
  }

  const slashBoost = trimmed.startsWith("/");
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  const ranked: RankedPaletteItem<T>[] = [];

  for (const item of items) {
    const labelResult = fuzzyMatch(trimmed, item.label);
    const subtitleResult = item.subtitle ? fuzzyMatch(trimmed, item.subtitle) : null;
    const keywordsText = (item.keywords ?? []).join(" ");
    const keywordsResult = keywordsText ? fuzzyMatch(trimmed, keywordsText) : null;

    let bestScore = -Infinity;
    let labelIndices: readonly number[] = [];

    if (labelResult.matched) {
      bestScore = Math.max(bestScore, labelResult.score + 45);
      labelIndices = labelResult.indices;
    }
    if (subtitleResult?.matched) {
      bestScore = Math.max(bestScore, subtitleResult.score + 10);
    }
    if (keywordsResult?.matched) {
      bestScore = Math.max(bestScore, keywordsResult.score);
    }

    // Multi-token fallback: every token must match somewhere in combined fields.
    if (bestScore === -Infinity && tokens.length > 1) {
      const combined = `${item.label} ${item.subtitle ?? ""} ${keywordsText} ${item.category ?? ""}`;
      let total = 0;
      let allMatched = true;
      for (const token of tokens) {
        const res = fuzzyMatch(token, combined);
        if (!res.matched) {
          allMatched = false;
          break;
        }
        total += res.score;
      }
      if (allMatched) {
        bestScore = total;
      }
    }

    if (bestScore === -Infinity) continue;

    if (slashBoost && item.category === "skill") {
      bestScore += 60;
    }

    ranked.push({ item, score: bestScore, labelIndices });
  }

  ranked.sort((a, b) => b.score - a.score || a.item.label.localeCompare(b.item.label));
  return ranked;
}

const CATEGORY_LABELS_EN: Readonly<Record<CommandPaletteCategory, string>> = {
  action: "Actions",
  file: "Files",
  settings: "Settings",
  "aux-tab": "Panels",
  skill: "Skills",
  session: "Sessions",
  project: "Projects",
};

const CATEGORY_LABELS_ZH: Readonly<Record<CommandPaletteCategory, string>> = {
  action: "操作",
  file: "文件",
  settings: "设置",
  "aux-tab": "面板",
  skill: "Skill",
  session: "对话",
  project: "项目",
};

const FILTER_TAB_IDS: readonly ("all" | CommandPaletteCategory)[] = [
  "all",
  "file",
  "action",
  "settings",
  "aux-tab",
  "skill",
  "session",
  "project",
];

interface InternalPaletteItem extends CommandPaletteActionItem {
  readonly icon: typeof Search;
}

function HighlightedLabel({
  text,
  indices,
}: {
  readonly text: string;
  readonly indices: readonly number[];
}) {
  if (indices.length === 0) return <>{text}</>;
  const matchSet = new Set(indices);
  return (
    <>
      {Array.from(text).map((char, idx) =>
        matchSet.has(idx) ? (
          <mark
            key={idx}
            className="bg-transparent font-semibold text-zenshi-primary"
          >
            {char}
          </mark>
        ) : (
          <span key={idx}>{char}</span>
        ),
      )}
    </>
  );
}

export function CommandPalette(props: CommandPaletteProps) {
  const {
    open,
    initialCategory = "all",
    workspaceFiles = [],
    onOpenWorkspaceFile,
    onClose,
    onToggle,
    sessions,
    activeSessionId,
    projects,
    activeProjectId,
    slashCommands,
    activeAuxTab,
    auxPaneOpen,
    customActions,
    onNewConversation,
    onSelectSession,
    onSelectProject,
    onSelectSlashCommand,
    onRunSlashCommand,
    onOpenSettings,
    onOpenAuxTab,
    onToggleTheme,
    onToggleSidebar,
    onToggleAuxPane,
    onSwitchSidebarSection,
  } = props;

  const { t, locale } = useI18n();
  const categoryLabels: Readonly<Record<CommandPaletteCategory, string>> = useMemo(
    () => ({
      action: t("palette.catAction"),
      file: t("palette.catFile"),
      settings: t("palette.catSettings"),
      "aux-tab": t("palette.catPanel"),
      skill: t("palette.catSkill"),
      session: t("palette.catSession"),
      project: t("palette.catProject"),
    }),
    [t],
  );
  const [query, setQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<"all" | CommandPaletteCategory>("all");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  // Global Cmd/Ctrl+K binding when `onToggle` is supplied by host.
  useEffect(() => {
    if (!onToggle || typeof window === "undefined") return;
    const handleGlobalKey = (ev: KeyboardEvent): void => {
      if (ev.defaultPrevented) return;
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "k") {
        ev.preventDefault();
        onToggle();
      }
    };
    window.addEventListener("keydown", handleGlobalKey);
    return () => {
      window.removeEventListener("keydown", handleGlobalKey);
    };
  }, [onToggle]);

  // Reset search state, focus input, and bind window-level Escape close when opened.
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setCategoryFilter(initialCategory);
    setActiveIndex(0);
    const timer = setTimeout(() => {
      inputRef.current?.focus();
    }, 0);
    const onWinKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onWinKeyDown);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("keydown", onWinKeyDown);
    };
  }, [open, initialCategory, onClose]);

  const allItems = useMemo<readonly InternalPaletteItem[]>(() => {
    const items: InternalPaletteItem[] = [];

    // 1. Core Actions
    items.push({
      id: "action:new-conversation",
      label: t("sidebar.newConversation"),
      category: "action",
      keywords: ["chat", "thread", "create", "session", "new conversation"],
      shortcut: ["Ctrl", "N"],
      icon: Plus,
      onSelect: onNewConversation,
    });

    if (onToggleTheme) {
      items.push({
        id: "action:toggle-theme",
        label: t("settings.theme.label"),
        category: "action",
        keywords: ["appearance", "dark", "light", "color", "theme"],
        icon: SunMoon,
        onSelect: onToggleTheme,
      });
    }

    if (onToggleAuxPane) {
      items.push({
        id: "action:toggle-aux",
        label: auxPaneOpen ? t("titlebar.hideAuxPane") : t("titlebar.showAuxPane"),
        category: "action",
        keywords: ["panel", "right", "drawer", "sidecar", "auxiliary"],
        shortcut: ["Ctrl", "J"],
        icon: PanelRight,
        onSelect: onToggleAuxPane,
      });
    }

    if (onToggleSidebar) {
      items.push({
        id: "action:toggle-sidebar",
        label: t("titlebar.collapseSidebar"),
        category: "action",
        keywords: ["panel", "left", "navigation", "sidebar"],
        shortcut: ["Ctrl", "B"],
        icon: PanelLeft,
        onSelect: onToggleSidebar,
      });
    }

    if (onSwitchSidebarSection) {
      items.push(
        {
          id: "action:nav-scheduled",
          label: t("sidebar.scheduled"),
          category: "action",
          keywords: ["cron", "timer", "automation", "scheduled"],
          icon: Activity,
          onSelect: () => onSwitchSidebarSection("scheduled"),
        },
        {
          id: "action:nav-plugins",
          label: t("sidebar.plugins"),
          category: "action",
          keywords: ["extensions", "mcp", "skills", "plugins"],
          icon: Layers,
          onSelect: () => onSwitchSidebarSection("plugins"),
        },
      );
    }

    if (customActions) {
      for (const act of customActions) {
        items.push({ ...act, icon: Terminal });
      }
    }

    // 2. Settings Pages (all 12 live Settings destinations)
    const isZhPal = locale.startsWith("zh");
    const settingsEntries: readonly {
      readonly tab: SettingsTabId;
      readonly label: string;
      readonly keywords: readonly string[];
      readonly icon: typeof Settings;
      readonly badge?: string;
    }[] = [
      {
        tab: "general",
        label: `${t("settings.title")} → ${t("settings.tab.general")}`,
        keywords: ["general", "layout", "editor", "send", "queue", "settings"],
        icon: Settings,
      },
      {
        tab: "appearance-shortcuts",
        label: `${t("settings.title")} → ${t("settings.tab.appearance")}`,
        keywords: ["theme", "zoom", "contrast", "wallpaper", "mascot", "language", "locale", "settings"],
        icon: Settings,
      },
      {
        tab: "voice",
        label: `${t("settings.title")} → ${t("settings.tab.voice")}`,
        keywords: ["voice", "speech", "microphone", "whisper", "dictation", "settings"],
        icon: Settings,
      },
      {
        tab: "shortcuts",
        label: `${t("settings.title")} → ${t("settings.tab.shortcuts")}`,
        keywords: ["keyboard", "shortcuts", "keybindings", "hotkeys", "settings"],
        icon: Settings,
      },
      {
        tab: "notifications",
        label: `${t("settings.title")} → ${t("settings.tab.notifications")}`,
        keywords: ["notifications", "alerts", "toast", "settings"],
        icon: Settings,
      },
      {
        tab: "models-routing",
        label: `${t("settings.title")} → ${t("settings.nav.models")}`,
        keywords: ["router", "subscriptions", "api", "endpoints", "failover", "providers", "models", "settings"],
        icon: Route,
      },
      {
        tab: "usage",
        label: `${t("settings.title")} → ${t("settings.tab.usage")}`,
        keywords: ["usage", "tokens", "cost", "heatmap", "quota", "spend", "settings"],
        icon: Activity,
      },
      {
        tab: "execution-permissions",
        label: `${t("settings.title")} → ${t("settings.tab.permissions")}`,
        keywords: ["security", "permissions", "policy", "sandbox", "allowlist", "settings"],
        icon: Settings,
      },
      {
        tab: "browser",
        label: `${t("settings.title")} → ${t("settings.tab.browser")}`,
        keywords: ["browser", "web", "search", "exa", "tavily", "wireframes", "settings"],
        icon: Globe,
      },
      {
        tab: "memory-rules",
        label: `${t("settings.title")} → ${t("settings.tab.memoryRules")}`,
        keywords: ["memory", "rules", "user.md", "memory.md", "agents.md", "settings"],
        icon: Settings,
      },
      {
        tab: "about",
        label: `${t("settings.title")} → ${t("settings.tab.environment")}`,
        keywords: ["version", "environment", "update", "plugins", "diagnostics", "settings"],
        icon: Settings,
      },
      {
        tab: "account",
        label: `${t("settings.title")} → ${isZhPal ? "本地账户" : "Account"}`,
        keywords: ["account", "profile", "password", "user", "logout", "settings"],
        icon: Settings,
      },
    ];

    for (const entry of settingsEntries) {
      items.push({
        id: `settings:${entry.tab}`,
        label: entry.label,
        category: "settings",
        keywords: entry.keywords,
        badge: entry.badge,
        icon: entry.icon,
        onSelect: () => onOpenSettings(entry.tab),
      });
    }

    // 3. Auxiliary Pane Tabs (all 7 tabs)
    const auxEntries: readonly {
      readonly tab: AuxPaneTabId;
      readonly label: string;
      readonly keywords: readonly string[];
      readonly icon: typeof Network;
    }[] = [
      {
        tab: "swarm",
        label: t("aux.swarm"),
        keywords: ["swarm", "board", "roster", "workers", "plan"],
        icon: Network,
      },
      {
        tab: "subagents",
        label: t("aux.subagents"),
        keywords: ["subagents", "agents", "tree", "transcript"],
        icon: Bot,
      },
      {
        tab: "tasks",
        label: t("aux.tasks"),
        keywords: ["tasks", "jobs", "logs", "processes", "background"],
        icon: Activity,
      },
      {
        tab: "browser",
        label: t("aux.browser"),
        keywords: ["browser", "wireframes", "dom", "url", "web"],
        icon: Globe,
      },
      {
        tab: "artifacts",
        label: t("aux.artifacts"),
        keywords: ["artifacts", "markdown", "mermaid", "html", "preview", "ui"],
        icon: Layers,
      },
      {
        tab: "editor",
        label: t("aux.editor"),
        keywords: ["editor", "open file", "code", "zed", "vscode", "tree"],
        icon: FileCode2,
      },
      {
        tab: "files",
        label: t("aux.files"),
        keywords: ["files", "git", "diff", "changes", "patch"],
        icon: FileDiff,
      },
      {
        tab: "terminals",
        label: t("aux.terminals"),
        keywords: ["terminals", "shell", "console", "powershell", "bash"],
        icon: Terminal,
      },
    ];

    for (const entry of auxEntries) {
      items.push({
        id: `aux:${entry.tab}`,
        label: entry.label,
        category: "aux-tab",
        keywords: entry.keywords,
        badge: activeAuxTab === entry.tab && auxPaneOpen ? t("chat.openInAux") : undefined,
        icon: entry.icon,
        onSelect: () => onOpenAuxTab(entry.tab),
      });
    }

    // 4. Skills (`/slash` commands)
    for (const cmd of slashCommands) {
      items.push({
        id: `skill:${cmd.name}`,
        label: cmd.name,
        subtitle:
          (locale === "zh-CN" || locale === "zh-TW")
            ? (SLASH_DESCRIPTIONS_ZH[cmd.name] ?? cmd.description)
            : cmd.description,
        category: "skill",
        keywords: [cmd.category, cmd.usage ?? "", cmd.description],
        badge: undefined,
        icon: Terminal,
        onSelect: () => {
          onRunSlashCommand?.(cmd);
          onSelectSlashCommand?.(cmd.name);
        },
      });
    }

    // 4b. Workspace Files (`Ctrl+P` quick open into built-in CodeEditorTab)
    if (onOpenWorkspaceFile) {
      for (const fileCand of workspaceFiles) {
        if (fileCand.kind !== "file") continue;
        items.push({
          id: `file:${fileCand.detail}`,
          label: fileCand.label,
          subtitle: fileCand.detail,
          category: "file",
          keywords: [fileCand.detail, "file", "open"],
          icon: FileCode2,
          onSelect: () => onOpenWorkspaceFile(fileCand.detail),
        });
      }
    }

    // 5. Sessions
    for (const sess of sessions) {
      items.push({
        id: `session:${sess.id}`,
        label: sess.title,
        subtitle: t("palette.sessionMessages", { cwd: sess.cwd, count: sess.messageCount }),
        category: "session",
        keywords: [sess.model, sess.status, sess.id],
        badge: sess.id === activeSessionId ? t("palette.current") : undefined,
        icon: MessageSquare,
        onSelect: () => onSelectSession(sess.id),
      });
    }

    // 6. Projects
    for (const proj of projects) {
      items.push({
        id: `project:${proj.id}`,
        label: proj.name,
        subtitle: `${proj.path}${proj.gitBranch ? ` (${proj.gitBranch})` : ""}`,
        category: "project",
        keywords: [proj.path, proj.gitBranch ?? ""],
        badge: proj.id === activeProjectId ? t("palette.active") : undefined,
        icon: FolderGit2,
        onSelect: () => onSelectProject(proj.id),
      });
    }

    return items;
  }, [
    onNewConversation,
    onToggleTheme,
    onToggleAuxPane,
    auxPaneOpen,
    onToggleSidebar,
    onSwitchSidebarSection,
    customActions,
    onOpenSettings,
    onOpenAuxTab,
    activeAuxTab,
    slashCommands,
    onRunSlashCommand,
    onSelectSlashCommand,
    sessions,
    activeSessionId,
    onSelectSession,
    projects,
    activeProjectId,
    onSelectProject,
    workspaceFiles,
    onOpenWorkspaceFile,
    locale,
    t,
  ]);

  const rankedItems = useMemo(() => {
    const scoped =
      categoryFilter === "all"
        ? allItems
        : allItems.filter((item) => item.category === categoryFilter);
    return filterAndRankPaletteItems(scoped, query);
  }, [allItems, categoryFilter, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, categoryFilter]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const activeEl = listRef.current.querySelector<HTMLElement>('[data-active="true"]');
    if (activeEl && typeof activeEl.scrollIntoView === "function") {
      activeEl.scrollIntoView({ block: "nearest" });
    }
  }, [activeIndex, open]);

  const presence = usePresence(open, 150);
  if (!presence.mounted) {
    return null;
  }

  const clampedIndex =
    rankedItems.length === 0 ? -1 : Math.min(activeIndex, rankedItems.length - 1);

  const executeSelected = (index: number): void => {
    const chosen = rankedItems[index];
    if (!chosen) return;
    onClose();
    chosen.item.onSelect();
  };

  const handleKeyDown = (ev: React.KeyboardEvent): void => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      onClose();
      return;
    }
    if (ev.key === "ArrowDown") {
      ev.preventDefault();
      if (rankedItems.length > 0) {
        setActiveIndex((prev) => (prev + 1) % rankedItems.length);
      }
      return;
    }
    if (ev.key === "ArrowUp") {
      ev.preventDefault();
      if (rankedItems.length > 0) {
        setActiveIndex((prev) => (prev - 1 + rankedItems.length) % rankedItems.length);
      }
      return;
    }
    if (ev.key === "Enter") {
      ev.preventDefault();
      if (clampedIndex >= 0) {
        executeSelected(clampedIndex);
      }
      return;
    }
    if (ev.key === "Tab") {
      ev.preventDefault();
      const idx = FILTER_TAB_IDS.findIndex((id) => id === categoryFilter);
      const step = ev.shiftKey ? -1 : 1;
      const next = FILTER_TAB_IDS[(idx + step + FILTER_TAB_IDS.length) % FILTER_TAB_IDS.length]!;
      setCategoryFilter(next);
    }
  };

  return (
    <div
      className="zenshi-scrim fixed inset-0 z-50 flex items-start justify-center px-4 pt-20"
      style={{ backgroundColor: "color-mix(in srgb, var(--zenshi-viewport) 68%, transparent)" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      data-testid="command-palette-backdrop"
      data-state={presence.state}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("palette.dialogLabel")}
        data-testid="command-palette"
        data-state={presence.state}
        onKeyDown={handleKeyDown}
        className="zenshi-dialog flex max-h-[540px] w-[640px] max-w-[calc(100vw-32px)] flex-col overflow-hidden rounded-lg border border-zenshi-border-strong bg-zenshi-card text-zenshi-fg"
        style={{ boxShadow: "var(--zenshi-shadow-md)" }}
      >
        {/* Search Input Row */}
        <div className="flex shrink-0 items-center gap-2 border-b border-zenshi-border px-3 py-2.5">
          <Search className="h-4 w-4 shrink-0 text-zenshi-muted" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              const val = e.target.value;
              setQuery(val);
              props.onQueryWorkspaceFiles?.(val);
            }}
            placeholder={t("palette.placeholder")}
            aria-label={t("titlebar.searchCommands")}
            aria-controls="zenshi-command-palette-list"
            aria-activedescendant={
              clampedIndex >= 0 ? `zenshi-palette-opt-${clampedIndex}` : undefined
            }
            className="zenshi-bare-input h-7 flex-1 bg-transparent text-sm text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)]"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              className="inline-flex h-7 w-7 items-center justify-center rounded text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
              aria-label={t("palette.clearSearch")}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* Category Filter Strip */}
        <div
          data-testid="command-palette-filter-bar"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-zenshi-border px-3 py-1.5"
        >
          <div
            data-testid="command-palette-filter-tabs"
            className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
          >
            {FILTER_TAB_IDS.map((id) => {
              const tab = {
                id,
                label: id === "all" ? t("palette.catAll") : categoryLabels[id],
              };
              const selected = categoryFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setCategoryFilter(tab.id)}
                  className={`shrink-0 rounded px-2 py-1 text-[11px] font-medium outline-none transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                    selected
                      ? "bg-[var(--zenshi-fill-muted)] text-zenshi-fg"
                      : "text-zenshi-muted hover:text-zenshi-fg"
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
          <span
            data-testid="command-palette-result-count"
            className="shrink-0 pl-2 font-mono text-[11px] tabular-nums text-zenshi-muted"
          >
            {rankedItems.length}
          </span>
        </div>

        {/* Results List */}
        <div
          ref={listRef}
          id="zenshi-command-palette-list"
          role="listbox"
          aria-label={t("palette.resultsLabel")}
          className="min-h-0 flex-1 overflow-y-auto py-1"
        >
          {rankedItems.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-zenshi-muted">
              {t("palette.noResults")}
            </div>
          ) : (
            rankedItems.map((entry, idx) => {
              const { item, labelIndices } = entry;
              const Icon = item.icon;
              const isActive = idx === clampedIndex;

              return (
                <button
                  key={item.id}
                  id={`zenshi-palette-opt-${idx}`}
                  role="option"
                  type="button"
                  aria-selected={isActive}
                  data-active={isActive ? "true" : "false"}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => executeSelected(idx)}
                  className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition-colors duration-150 motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
                  style={isActive ? { backgroundColor: "var(--zenshi-fill-muted)" } : undefined}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <Icon
                      className="h-4 w-4 shrink-0"
                      style={{
                        color: "var(--zenshi-muted)",
                      }}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-medium text-zenshi-fg">
                        <HighlightedLabel text={item.label} indices={labelIndices} />
                      </div>
                      {item.subtitle && (
                        <div className="truncate text-[11px] text-zenshi-muted">
                          {item.subtitle}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {item.badge && (
                      <span
                        className="rounded px-1.5 py-0.5 font-mono text-[11px]"
                        style={{
                          backgroundColor: "var(--zenshi-fill-muted)",
                          color: "var(--zenshi-fg-secondary)",
                        }}
                      >
                        {item.badge}
                      </span>
                    )}
                    {item.shortcut && item.shortcut.length > 0 && (
                      <span className="flex items-center gap-0.5">
                        {item.shortcut.map((keyCap) => (
                          <kbd key={keyCap} className="zenshi-kbd">
                            {keyCap}
                          </kbd>
                        ))}
                      </span>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Footer Keyboard Hints */}
        <footer className="flex shrink-0 items-center justify-between border-t border-zenshi-border px-3 py-1.5 text-[11px] text-zenshi-muted">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <kbd className="zenshi-kbd">↑</kbd>
              <kbd className="zenshi-kbd">↓</kbd>
              <span>{t("palette.navigate")}</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="zenshi-kbd">
                <CornerDownLeft className="h-2.5 w-2.5" />
              </kbd>
              <span>{t("palette.select")}</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="zenshi-kbd">Tab</kbd>
              <span>{t("palette.category")}</span>
            </span>
          </div>
          <span className="inline-flex items-center gap-1">
            <kbd className="zenshi-kbd">Ctrl</kbd>
            <kbd className="zenshi-kbd">K</kbd>
          </span>
        </footer>
      </div>
    </div>
  );
}
