import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Columns2,
  Copy,
  GitFork,
  Globe,
  MessageSquare,
  Minus,
  MoreVertical,
  PanelLeft,
  PanelRight,
  Pencil,
  Pin,
  PinOff,
  Plug,
  Plus,
  Search,
  Settings,
  Square,
  X,
} from "lucide-react";
import type {
  AppIconId,
  AppUpdaterState,
  LocaleMode,
  MascotCompanionStyle,
  PluginCatalogItem,
  ResolvedTheme,
  SessionSummary,
  SidebarSectionId,
  SurfacePaletteId,
  ThemeMode,
} from "../../../shared/contracts.js";
import {
  APP_ICON_CATALOG,
  DEFAULT_APP_ICON_ID,
  getAppIconDescriptor,
} from "../../lib/app-icons.js";
import { getLocaleDescriptor, SUPPORTED_LOCALES, useI18n } from "../../lib/i18n.js";
import { formatShortcut } from "../../lib/shortcuts.js";

export type CelestialSkyVariant = "light" | "sakura" | "dark";

export interface TitleBarProps {
  readonly platform: string;
  readonly isMaximized: boolean;
  readonly resolvedTheme: ResolvedTheme;
  readonly themeMode?: ThemeMode;
  readonly surfacePalette?: SurfacePaletteId;
  readonly appIcon?: AppIconId;
  readonly sidebarOpen: boolean;
  readonly auxPaneOpen: boolean;
  readonly projectName?: string;
  readonly gitBranch?: string;
  readonly activeSection: SidebarSectionId;
  readonly activeSessionId?: string | null;
  readonly activeThreadTitle?: string;
  readonly activeSessionPinned?: boolean;
  readonly activeSessionArchived?: boolean;
  readonly activeSessionUnread?: boolean;
  readonly hasSplitPane?: boolean;
  readonly mascotStyle?: MascotCompanionStyle;
  readonly onRenameSession?: (sessionId: string, title: string) => void;
  readonly onTogglePinSession?: (sessionId: string) => void;
  readonly onToggleUnreadSession?: (sessionId: string, unread?: boolean) => void;
  readonly onToggleArchiveSession?: (sessionId: string, archived?: boolean) => void;
  readonly onSplitSession?: (
    sessionId: string,
    action: "right" | "down" | "replace-new" | "remove",
  ) => void;
  readonly onCopySessionMeta?: (label: string, value: string) => void;
  readonly onDuplicateSession?: (sessionId: string, openInSplit?: "horizontal" | "vertical") => void;
  readonly plugins?: readonly PluginCatalogItem[];
  readonly onOpenPlugins?: () => void;
  readonly onSelectPlugin?: (pluginId: string) => void;
  readonly streamerMode?: boolean;
  readonly onToggleStreamerMode?: () => void;
  readonly activeAgentCount: number;
  readonly canGoBack?: boolean;
  readonly canGoForward?: boolean;
  readonly onGoBack?: () => void;
  readonly onGoForward?: () => void;
  readonly onNewConversation?: () => void;
  readonly onOpenFolder?: () => void;
  readonly onOpenSettings?: () => void;
  readonly onOpenAbout?: () => void;
  readonly onSelectAppIcon?: (iconId: AppIconId) => void;
  readonly appVersion?: string;
  readonly onZoomIn?: () => void;
  readonly onZoomOut?: () => void;
  readonly onZoomReset?: () => void;
  readonly onCheckUpdates?: () => void;
  readonly onToggleSidebar: () => void;
  readonly onToggleAuxPane: () => void;
  readonly onToggleTheme: () => void;
  readonly onSelectCelestialMode?: (
    variant: CelestialSkyVariant,
    origin?: { readonly clientX: number; readonly clientY: number },
  ) => void;
  readonly onSelectThemeSystem?: () => void;
  readonly onSelectSurfacePalette?: (
    palette: SurfacePaletteId,
    origin?: { readonly clientX: number; readonly clientY: number },
  ) => void;
  readonly onTriggerLiquidWave?: (origin?: {
    readonly clientX: number;
    readonly clientY: number;
  }) => void;
  readonly onToggleLanguage?: () => void;
  readonly onSelectLanguage?: (locale: LocaleMode) => void;
  readonly onOpenCommandPalette: () => void;
  readonly onClickActiveAgents: () => void;
  readonly updaterState?: AppUpdaterState | null;
  readonly workingSessions?: readonly SessionSummary[];
  readonly onDownloadUpdate?: () => void;
  readonly onInstallUpdate?: () => void;
  readonly onMinimize: () => void;
  readonly onToggleMaximize: () => void;
  readonly onClose: () => void;
}

/**
 * Official Zenshi brand mark rendering the active user-selected logo variant
 * (defaulting to the white-background Zenshi portrait).
 */
export function ZenshiMiniMark({
  className = "h-5 w-5",
  iconId = DEFAULT_APP_ICON_ID,
}: {
  readonly className?: string;
  readonly iconId?: AppIconId;
}) {
  const desc = getAppIconDescriptor(iconId);
  return (
    <img
      src={desc.dataUrl}
      alt=""
      aria-hidden="true"
      draggable={false}
      className={`select-none object-contain ${className}`}
    />
  );
}

/**
 * Pure borderless transparent-alpha Zenshi ink silhouette (`mask-image`) that
 * adapts automatically to `--zenshi-fg` on both Light and Dark surfaces without
 * any square card frame (used for the large Home watermark & inline starter icons).
 */
export function ZenshiInkMark({
  className = "h-24 w-24",
  iconId = DEFAULT_APP_ICON_ID,
}: {
  readonly className?: string;
  readonly iconId?: AppIconId;
}) {
  const desc = getAppIconDescriptor(iconId);
  return (
    <span
      aria-hidden="true"
      className={`inline-block shrink-0 select-none bg-zenshi-fg ${className}`}
      style={{
        WebkitMaskImage: `url("${desc.maskDataUrl}")`,
        WebkitMaskSize: "contain",
        WebkitMaskRepeat: "no-repeat",
        WebkitMaskPosition: "center",
        maskImage: `url("${desc.maskDataUrl}")`,
        maskSize: "contain",
        maskRepeat: "no-repeat",
        maskPosition: "center",
      }}
    />
  );
}

/**
 * Minimal monochrome rotating arc ring used consistently on running sessions,
 * active chrome badges, step items, subagents, and live tool execution headers.
 */
export function StatusRing({
  className = "text-zenshi-fg-secondary",
  testId,
}: {
  readonly className?: string;
  readonly testId?: string;
}) {
  return (
    <svg
      viewBox="0 0 14 14"
      aria-hidden="true"
      data-testid={testId}
      className={`zenshi-status-ring h-3.5 w-3.5 shrink-0 animate-spin motion-reduce:animate-none ${className}`}
    >
      <circle
        cx="7"
        cy="7"
        r="5"
        fill="none"
        stroke="currentColor"
        strokeOpacity="0.2"
        strokeWidth="1.6"
      />
      <path
        d="M7 2a5 5 0 0 1 5 5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** @deprecated Use StatusRing directly. */
export const AgentPulseMatrix = StatusRing;

export function TitleBar({
  platform,
  isMaximized,
  resolvedTheme,
  themeMode = "system",
  surfacePalette = "default",
  appIcon = DEFAULT_APP_ICON_ID,
  sidebarOpen,
  auxPaneOpen,
  activeSection,
  activeSessionId = null,
  activeThreadTitle,
  activeSessionPinned = false,
  activeSessionArchived = false,
  activeSessionUnread = false,
  hasSplitPane = false,
  mascotStyle = "obsidian",
  onRenameSession,
  onTogglePinSession,
  onToggleUnreadSession,
  onToggleArchiveSession,
  onSplitSession,
  onCopySessionMeta,
  onDuplicateSession,
  plugins = [],
  onOpenPlugins,
  onSelectPlugin,
  streamerMode = false,
  onToggleStreamerMode,
  activeAgentCount,
  canGoBack = false,
  canGoForward = false,
  onGoBack,
  onGoForward,
  onNewConversation,
  onOpenFolder,
  onOpenSettings,
  onOpenAbout,
  onSelectAppIcon,
  appVersion,
  onZoomIn,
  onZoomOut,
  onZoomReset,
  onCheckUpdates,
  onToggleSidebar,
  onToggleAuxPane,
  onToggleTheme,
  onSelectCelestialMode,
  onSelectThemeSystem,
  onSelectSurfacePalette,
  onTriggerLiquidWave,
  onToggleLanguage,
  onSelectLanguage,
  onOpenCommandPalette,
  onClickActiveAgents,
  updaterState,
  workingSessions = [],
  onDownloadUpdate,
  onInstallUpdate,
  onMinimize,
  onToggleMaximize,
  onClose,
}: TitleBarProps) {
  const { t, locale, mode } = useI18n();
  const [brandMenuOpen, setBrandMenuOpen] = useState(false);
  const [brandSubmenu, setBrandSubmenu] = useState<"file" | "zoom" | null>(null);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [activeSubmenu, setActiveSubmenu] = useState<null | "split" | "copy" | "fork" | "plugins">(null);
  const [isWakingMascot, setIsWakingMascot] = useState(false);
  const [allLocalesOpen, setAllLocalesOpen] = useState(false);
  const [langFilter, setLangFilter] = useState("");
  const [updateTooltipOpen, setUpdateTooltipOpen] = useState(false);
  const [updateConfirmOpen, setUpdateConfirmOpen] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const titleDoneRef = useRef(false);
  const titleBtnRef = useRef<HTMLButtonElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const titleReturnFocusRef = useRef(false);

  useEffect(() => {
    if (!editingTitle) return;
    titleDoneRef.current = false;
    const el = titleInputRef.current;
    if (!el) return;
    el.focus();
    el.select();
    el.scrollLeft = 0;
    const timer = window.setTimeout(() => {
      if (titleInputRef.current && titleInputRef.current.value === titleDraft && titleInputRef.current.matches(":focus")) {
        titleInputRef.current.select();
      }
    }, 250);
    return () => window.clearTimeout(timer);
    // Only run selection logic on entering rename mode.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingTitle]);

  const finishTitleEdit = (commit: boolean, returnFocus: boolean) => {
    if (titleDoneRef.current) return;
    titleDoneRef.current = true;
    titleReturnFocusRef.current = returnFocus;
    const trimmed = titleDraft.trim();
    const initial = (activeThreadTitle ?? "").trim();
    setEditingTitle(false);
    if (commit && trimmed && trimmed !== initial && activeSessionId && onRenameSession) {
      onRenameSession(activeSessionId, trimmed);
    }
    if (returnFocus) {
      requestAnimationFrame(() => titleBtnRef.current?.focus());
    }
  };
  const brandMenuRef = useRef<HTMLDivElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const activeDesc = getLocaleDescriptor(locale);
  const isZh = locale.startsWith("zh");

  const activeCelestialVariant: CelestialSkyVariant =
    resolvedTheme === "dark"
      ? "dark"
      : surfacePalette === "sakura"
        ? "sakura"
        : "light";

  const prevVariantRef = useRef<CelestialSkyVariant>(activeCelestialVariant);
  useEffect(() => {
    const prev = prevVariantRef.current;
    prevVariantRef.current = activeCelestialVariant;
    if (prev === "dark" && activeCelestialVariant === "light") {
      setIsWakingMascot(true);
      const t = window.setTimeout(() => setIsWakingMascot(false), 480);
      return () => window.clearTimeout(t);
    }
    return undefined;
  }, [activeCelestialVariant]);

  useEffect(() => {
    if (!brandMenuOpen) setBrandSubmenu(null);
  }, [brandMenuOpen]);

  useEffect(() => {
    if (!moreMenuOpen) setActiveSubmenu(null);
  }, [moreMenuOpen]);

  const mascotBodyColor =
    mascotStyle === "cobalt"
      ? "var(--zenshi-spirit-cobalt-body, #3B82F6)"
      : resolvedTheme === "dark"
        ? "#3B4254"
        : "var(--zenshi-spirit-body, #181B22)";
  const mascotHighlightColor =
    mascotStyle === "cobalt"
      ? "var(--zenshi-spirit-cobalt-highlight, #60A5FA)"
      : resolvedTheme === "dark"
        ? "#64748B"
        : "var(--zenshi-spirit-highlight, #2D3340)";
  const mascotEyeColor =
    mascotStyle === "cobalt"
      ? "var(--zenshi-spirit-cobalt-eye, #FFFFFF)"
      : "var(--zenshi-spirit-eye, #FFFFFF)";

  const handleCelestialClick = (ev: ReactMouseEvent<HTMLButtonElement>) => {
    const rect = ev.currentTarget.getBoundingClientRect();
    const ratio = rect.width > 0 ? (ev.clientX - rect.left) / rect.width : 0.5;
    let nextVariant: CelestialSkyVariant;
    if (ratio < 1 / 3) {
      nextVariant = "light";
    } else if (ratio < 2 / 3) {
      nextVariant = "sakura";
    } else {
      nextVariant = "dark";
    }
    if (nextVariant === activeCelestialVariant && ev.detail === 0) {
      nextVariant =
        activeCelestialVariant === "light"
          ? "sakura"
          : activeCelestialVariant === "sakura"
            ? "dark"
            : "light";
    }
    const origin = { clientX: ev.clientX, clientY: ev.clientY };
    if (onSelectCelestialMode) {
      onSelectCelestialMode(nextVariant, origin);
    } else {
      onToggleTheme();
    }
  };

  useEffect(() => {
    if (!brandMenuOpen && !moreMenuOpen) return;
    const onDocClick = (ev: MouseEvent) => {
      const target = ev.target as Node;
      if (brandMenuOpen && brandMenuRef.current && !brandMenuRef.current.contains(target)) {
        setBrandMenuOpen(false);
      }
      if (moreMenuOpen && moreMenuRef.current && !moreMenuRef.current.contains(target)) {
        setMoreMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [brandMenuOpen, moreMenuOpen]);

  const isMac = platform === "darwin";
  // Match desktop quick-menu restraint: surface only user-facing workspace plugins (defaulting to Swarm)
  const featuredMenuPlugins = plugins.filter(
    (p) => p.installed && p.enabled && (p.category === "plugin" || /swarm/i.test(`${p.id} ${p.name}`)),
  );
  const visibleMenuPlugins =
    featuredMenuPlugins.length > 0
      ? featuredMenuPlugins.slice(0, 6)
      : [{ id: "swarm", name: "Swarm", enabled: true }];
  void onSelectSurfacePalette;
  void onTriggerLiquidWave;
  void onSelectAppIcon;
  void APP_ICON_CATALOG;
  const resolvedAppVersion = appVersion ?? updaterState?.currentVersion ?? "0.1.4";

  const filteredLocales = SUPPORTED_LOCALES.filter((item) => {
    const q = langFilter.trim().toLowerCase();
    if (!q) return true;
    return (
      item.nativeName.toLowerCase().includes(q) ||
      item.code.toLowerCase().includes(q) ||
      item.shortBadge.toLowerCase().includes(q)
    );
  });

  return (
    <header
      className="zenshi-drag-region zenshi-titlebar-frosted relative z-30 flex h-[var(--zenshi-titlebar-h)] shrink-0 select-none items-center justify-between px-2.5 text-xs text-zenshi-fg"
      style={isMac ? { paddingLeft: "80px" } : undefined}
      data-testid="workbench-titlebar"
    >
      {/* Left Cluster: [Brand Logo ▾] [Sidebar] [←] [→] [Search] */}
      <div className="zenshi-no-drag flex items-center gap-1">
        <div ref={brandMenuRef} className="relative">
          <button
            type="button"
            onClick={() => setBrandMenuOpen((v) => !v)}
            aria-label="Zenshi menu"
            aria-expanded={brandMenuOpen}
            title="Zenshi"
            className="inline-flex h-7 items-center gap-0.5 rounded-md px-1.5 text-zenshi-fg-secondary transition-colors duration-150 ease-out hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
          >
            <ZenshiInkMark className="h-4 w-4 shrink-0" iconId={appIcon} />
            <ChevronDown className="h-3 w-3 text-zenshi-muted" aria-hidden="true" />
          </button>

          {brandMenuOpen ? (
            <div
              role="menu"
              aria-label="Zenshi menu"
              data-testid="brand-app-menu"
              className="zenshi-menu absolute top-full left-0 z-50 mt-1 w-48 rounded-xl border border-zenshi-border-strong bg-zenshi-card p-1 text-xs"
              style={{ boxShadow: "var(--zenshi-shadow-md)" }}
            >
              {/* 文件 > */}
              <div
                className="relative"
                onMouseEnter={() => setBrandSubmenu("file")}
              >
                <button
                  type="button"
                  role="menuitem"
                  aria-haspopup="menu"
                  aria-expanded={brandSubmenu === "file"}
                  onClick={() => setBrandSubmenu((v) => (v === "file" ? null : "file"))}
                  className="flex h-8 w-full items-center justify-between rounded-md px-2.5 text-left text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                >
                  <span>{isZh ? "文件" : "File"}</span>
                  <ChevronRight className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                </button>
                {brandSubmenu === "file" ? (
                  <div
                    role="menu"
                    className="zenshi-menu absolute top-0 left-full z-50 ml-1 w-44 rounded-md border border-zenshi-border-strong bg-zenshi-card p-1 text-xs"
                    style={{ boxShadow: "var(--zenshi-shadow-md)" }}
                  >
                    {onNewConversation ? (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setBrandMenuOpen(false);
                          onNewConversation();
                        }}
                        className="flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                      >
                        <Plus className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                        <span>{t("sidebar.newConversation")}</span>
                      </button>
                    ) : null}
                    {onOpenFolder ? (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setBrandMenuOpen(false);
                          onOpenFolder();
                        }}
                        className="flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                      >
                        <span>{isZh ? "打开文件夹…" : "Open Folder…"}</span>
                      </button>
                    ) : null}
                    <div className="my-1 border-t border-zenshi-border" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setBrandMenuOpen(false);
                        onClose();
                      }}
                      className="flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                    >
                      <span>{isZh ? "关闭窗口" : "Close Window"}</span>
                    </button>
                  </div>
                ) : null}
              </div>

              {/* 缩放 > */}
              <div
                className="relative"
                onMouseEnter={() => setBrandSubmenu("zoom")}
              >
                <button
                  type="button"
                  role="menuitem"
                  aria-haspopup="menu"
                  aria-expanded={brandSubmenu === "zoom"}
                  onClick={() => setBrandSubmenu((v) => (v === "zoom" ? null : "zoom"))}
                  className="flex h-8 w-full items-center justify-between rounded-md px-2.5 text-left text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                >
                  <span>{isZh ? "缩放" : "Zoom"}</span>
                  <ChevronRight className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                </button>
                {brandSubmenu === "zoom" ? (
                  <div
                    role="menu"
                    className="zenshi-menu absolute top-0 left-full z-50 ml-1 w-44 rounded-md border border-zenshi-border-strong bg-zenshi-card p-1 text-xs"
                    style={{ boxShadow: "var(--zenshi-shadow-md)" }}
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setBrandMenuOpen(false);
                        onZoomIn?.();
                      }}
                      className="flex h-8 w-full items-center justify-between rounded-md px-2.5 text-left text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                    >
                      <span>{isZh ? "放大" : "Zoom In"}</span>
                      <span className="font-mono text-[11px] text-zenshi-muted">{formatShortcut("Mod+=", isMac)}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setBrandMenuOpen(false);
                        onZoomOut?.();
                      }}
                      className="flex h-8 w-full items-center justify-between rounded-md px-2.5 text-left text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                    >
                      <span>{isZh ? "缩小" : "Zoom Out"}</span>
                      <span className="font-mono text-[11px] text-zenshi-muted">{formatShortcut("Mod+-", isMac)}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setBrandMenuOpen(false);
                        onZoomReset?.();
                      }}
                      className="flex h-8 w-full items-center justify-between rounded-md px-2.5 text-left text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                    >
                      <span>{isZh ? "实际大小" : "Actual Size"}</span>
                      <span className="font-mono text-[11px] text-zenshi-muted">{formatShortcut("Mod+0", isMac)}</span>
                    </button>
                  </div>
                ) : null}
              </div>

              <div className="my-1 border-t border-zenshi-border" />

              {/* 设置 */}
              {onOpenSettings ? (
                <button
                  type="button"
                  role="menuitem"
                  data-testid="brand-menu-settings"
                  onMouseEnter={() => setBrandSubmenu(null)}
                  onClick={() => {
                    setBrandMenuOpen(false);
                    onOpenSettings();
                  }}
                  className="flex h-8 w-full items-center justify-between rounded-md px-2.5 text-left text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                >
                  <span className="inline-flex items-center gap-2">
                    <Settings className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                    <span>{t("sidebar.settings")}</span>
                  </span>
                  <span className="font-mono text-[11px] text-zenshi-muted">
                    {formatShortcut("Mod+,", isMac)}
                  </span>
                </button>
              ) : null}

              <div className="my-1 border-t border-zenshi-border" />

              {/* 版本 x.y.z */}
              <div
                onMouseEnter={() => setBrandSubmenu(null)}
                className="flex h-7 items-center px-2.5 font-mono text-[11px] tabular-nums text-zenshi-muted"
              >
                {isZh ? `版本 ${resolvedAppVersion}` : `Version ${resolvedAppVersion}`}
              </div>

              {/* 检查更新 */}
              <button
                type="button"
                role="menuitem"
                data-testid="brand-menu-check-updates"
                onMouseEnter={() => setBrandSubmenu(null)}
                onClick={() => {
                  setBrandMenuOpen(false);
                  onCheckUpdates?.();
                }}
                className="flex h-8 w-full items-center rounded-md px-2.5 text-left text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
              >
                <span>{t("settings.checkUpdates")}</span>
              </button>

              {/* 关于 Zenshi */}
              {onOpenAbout ? (
                <button
                  type="button"
                  role="menuitem"
                  data-testid="brand-menu-about"
                  onMouseEnter={() => setBrandSubmenu(null)}
                  onClick={() => {
                    setBrandMenuOpen(false);
                    onOpenAbout();
                  }}
                  className="flex h-8 w-full items-center rounded-md px-2.5 text-left text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                >
                  <span>{isZh ? "关于 Zenshi" : "About Zenshi"}</span>
                </button>
              ) : null}
            </div>
          ) : null}
        </div>

        <button
          type="button"
          onClick={onToggleSidebar}
          aria-label={sidebarOpen ? t("titlebar.collapseSidebar") : t("titlebar.expandSidebar")}
          aria-pressed={sidebarOpen}
          title={`${sidebarOpen ? t("titlebar.collapseSidebar") : t("titlebar.expandSidebar")} (${formatShortcut("Mod+B", isMac)})`}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-zenshi-fg-secondary transition-colors duration-150 ease-out hover:bg-[var(--zenshi-fill-subtle)] hover:text-zenshi-fg motion-reduce:transition-none"
        >
          <PanelLeft className="h-4 w-4" aria-hidden="true" />
        </button>

        <button
          type="button"
          disabled={!canGoBack}
          onClick={onGoBack}
          aria-label={t("titlebar.back")}
          title={t("titlebar.back")}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-zenshi-fg-secondary transition-colors duration-150 ease-out hover:bg-[var(--zenshi-fill-subtle)] hover:text-zenshi-fg disabled:opacity-35 disabled:hover:bg-transparent motion-reduce:transition-none"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        </button>

        <button
          type="button"
          disabled={!canGoForward}
          onClick={onGoForward}
          aria-label={t("titlebar.forward")}
          title={t("titlebar.forward")}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-zenshi-fg-secondary transition-colors duration-150 ease-out hover:bg-[var(--zenshi-fill-subtle)] hover:text-zenshi-fg disabled:opacity-35 disabled:hover:bg-transparent motion-reduce:transition-none"
        >
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </button>

        <button
          type="button"
          onClick={onOpenCommandPalette}
          aria-label={t("titlebar.searchCommands")}
          title={`${t("titlebar.searchCommands")} (${formatShortcut("Mod+K", isMac)})`}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-zenshi-fg-secondary transition-colors duration-150 ease-out hover:bg-[var(--zenshi-fill-subtle)] hover:text-zenshi-fg motion-reduce:transition-none"
        >
          <Search className="h-4 w-4" aria-hidden="true" />
        </button>

        {/* Active Conversation Title in Top Chrome (inline click-to-rename) */}
        {activeSection === "chat" &&
        activeThreadTitle &&
        activeThreadTitle !== "New Conversation" &&
        activeThreadTitle !== "新建对话" ? (
          <div
            className="ml-3 hidden min-w-0 items-center gap-1.5 sm:flex"
            data-testid="session-title-split"
          >
            {editingTitle ? (
              <input
                ref={titleInputRef}
                type="text"
                data-title-rename=""
                data-testid="session-title-rename-input"
                dir="auto"
                spellCheck={false}
                autoComplete="off"
                enterKeyHint="done"
                aria-label={isZh ? "名称" : "Name"}
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={() => finishTitleEdit(true, false)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.repeat) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    e.stopPropagation();
                    finishTitleEdit(true, true);
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    finishTitleEdit(false, true);
                  }
                }}
                className="max-w-96 text-sm font-normal text-zenshi-fg"
              />
            ) : onRenameSession && activeSessionId ? (
              <button
                ref={titleBtnRef}
                type="button"
                data-testid="session-title-rename-btn"
                title={isZh ? "重命名" : "Rename"}
                aria-label={`${activeThreadTitle}, ${isZh ? "重命名对话" : "rename chat"}`}
                onClick={() => {
                  setTitleDraft(activeThreadTitle);
                  setEditingTitle(true);
                }}
                className="max-w-96 cursor-text truncate rounded-md px-1.5 py-0.5 text-left text-sm font-normal text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
              >
                {activeThreadTitle}
              </button>
            ) : (
              <span className="max-w-96 truncate text-sm font-normal text-zenshi-fg">
                {activeThreadTitle}
              </span>
            )}
          </div>
        ) : null}
      </div>

      {/* Right Cluster: [Active Agents] [⋮ Quick Menu] [Aux Pane] [Window Controls] */}
      <div className="zenshi-no-drag flex shrink-0 items-center gap-1">
        {updaterState &&
        (updaterState.status === "available" ||
          updaterState.status === "downloading" ||
          updaterState.status === "downloaded") ? (() => {
          const isUpdating = updaterState.status === "downloading";
          const isDownloaded = updaterState.status === "downloaded";
          const targetVer = updaterState.availableRelease?.version;
          const label = isUpdating
            ? isZh
              ? "更新中…"
              : "Updating…"
            : isDownloaded
              ? isZh
                ? "重启并更新"
                : "Restart to update"
              : isZh
                ? "发现更新"
                : "Update Available";
          const verDiff =
            targetVer && updaterState.currentVersion && targetVer !== updaterState.currentVersion
              ? `v${updaterState.currentVersion} → v${targetVer}`
              : targetVer
                ? `v${targetVer}`
                : null;
          const handleUpdateTrigger = () => {
            if (isUpdating) return;
            if (isDownloaded) {
              if (workingSessions.length > 0) {
                setUpdateConfirmOpen(true);
                return;
              }
              onInstallUpdate?.();
              return;
            }
            onDownloadUpdate?.();
          };
          return (
            <div
              className="relative"
              onMouseEnter={() => setUpdateTooltipOpen(true)}
              onMouseLeave={() => setUpdateTooltipOpen(false)}
            >
              <div
                role="button"
                tabIndex={isUpdating ? -1 : 0}
                aria-label={label}
                data-testid="manual-update-button"
                onClick={handleUpdateTrigger}
                onKeyDown={(ev) => {
                  if (ev.key === "Enter" || ev.key === " ") {
                    ev.preventDefault();
                    handleUpdateTrigger();
                  }
                }}
                className={`ml-1 inline-flex h-6 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-[11px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-zenshi-fg/40 transition-colors duration-150 motion-reduce:transition-none ${
                  isUpdating
                    ? "cursor-default bg-[var(--zenshi-fill-muted)] text-zenshi-fg-secondary"
                    : "cursor-pointer bg-zenshi-primary text-zenshi-primary-fg hover:opacity-90"
                }`}
              >
                <span>{label}</span>
                <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center">
                  {isUpdating ? (
                    <span
                      aria-hidden="true"
                      className="h-2.5 w-2.5 animate-spin rounded-full border-2 border-current border-t-transparent motion-reduce:animate-none"
                    />
                  ) : (
                    <svg
                      viewBox="0 0 24 24"
                      className="h-3.5 w-3.5"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M12 3v12" />
                      <path d="m7 10 5 5 5-5" />
                      <path d="M5 20h14" />
                    </svg>
                  )}
                </span>
              </div>

              {updateTooltipOpen ? (
                <div
                  role="tooltip"
                  className="pointer-events-none absolute top-full right-0 z-50 mt-1.5 whitespace-nowrap rounded-md border border-zenshi-border-strong bg-zenshi-card px-2.5 py-1.5 text-[11px]"
                  style={{ boxShadow: "var(--zenshi-shadow-md)" }}
                >
                  <div className="font-medium text-zenshi-fg">
                    {isUpdating
                      ? `${label} ${Math.round(updaterState.downloadProgressPct)}%`
                      : isDownloaded
                        ? isZh
                          ? "已就绪，点击重启更新"
                          : "Ready — click to restart & update"
                        : label}
                  </div>
                  {verDiff ? (
                    <div className="mt-0.5 font-mono text-[11px] tabular-nums text-zenshi-muted">
                      {verDiff}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          );
        })() : null}

        {activeAgentCount > 0 ? (
          <button
            type="button"
            onClick={onClickActiveAgents}
            title="Inspect active agents in Auxiliary Pane"
            className="inline-flex h-7 items-center gap-1.5 rounded-full border border-zenshi-border bg-zenshi-card px-2.5 text-[11px] font-medium text-zenshi-fg transition-colors duration-150 ease-out hover:border-zenshi-border-strong motion-reduce:transition-none"
          >
            <AgentPulseMatrix className="text-zenshi-fg-secondary" />
            <span className="tabular-nums">
              {t("titlebar.workingCount", { count: activeAgentCount })}
            </span>
          </button>
        ) : null}

        <div ref={moreMenuRef} className="relative">
          <button
            type="button"
            onClick={() => setMoreMenuOpen((v) => !v)}
            aria-label={t("titlebar.moreControls")}
            aria-expanded={moreMenuOpen}
            title={t("titlebar.moreControls")}
            data-testid="titlebar-lang-toggle"
            className="inline-flex h-7 w-7 items-center justify-center rounded-full text-zenshi-fg-secondary transition-colors duration-150 ease-out hover:bg-[var(--zenshi-fill-subtle)] hover:text-zenshi-fg motion-reduce:transition-none"
          >
            <MoreVertical className="h-4 w-4" aria-hidden="true" />
          </button>

          {moreMenuOpen ? (
            <div
              role="menu"
              aria-label={t("titlebar.moreControls")}
              data-testid="titlebar-quick-studio-menu"
              className="absolute top-full right-0 z-50 mt-1.5 w-64 rounded-xl border border-zenshi-border-strong bg-zenshi-card p-1 text-xs"
              style={{ boxShadow: "var(--zenshi-shadow-md)" }}
            >
              {/* TOP: Sleeping-Mascot Theme Switch (Light / Sakura / Dark) + System */}
              <div className="flex items-center justify-between gap-2 px-1 py-1">
                <span className="truncate font-medium text-zenshi-fg">
                  {activeCelestialVariant === "sakura"
                    ? isZh
                      ? "粉色"
                      : "Sakura"
                    : activeCelestialVariant === "dark"
                      ? isZh
                        ? "黑色"
                        : "Dark"
                      : isZh
                        ? "浅色"
                        : "Light"}
                </span>

                <div className="flex shrink-0 items-center gap-1.5">
                  {onSelectThemeSystem ? (
                    <button
                      type="button"
                      onClick={() => onSelectThemeSystem()}
                      aria-pressed={themeMode === "system"}
                      className={`inline-flex h-7 items-center rounded-md border px-2 text-[11px] transition-colors duration-150 motion-reduce:transition-none ${
                        themeMode === "system"
                          ? "border-zenshi-border-strong bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                          : "border-zenshi-border text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                      }`}
                    >
                      {t("settings.theme.system")}
                    </button>
                  ) : null}

                  <button
                    type="button"
                    onClick={handleCelestialClick}
                    data-testid="celestial-sky-switch"
                    data-theme-state={activeCelestialVariant}
                    data-mascot-style={mascotStyle}
                    aria-label={
                      isZh
                        ? "切换浅色、粉色或黑色主题"
                        : "Switch Light, Sakura, or Dark theme"
                    }
                    className={`zenshi-celestial-switch ${
                      activeCelestialVariant === "dark"
                        ? "is-night"
                        : activeCelestialVariant === "sakura"
                          ? "is-pink"
                          : "is-day"
                    }${isWakingMascot ? " is-waking" : ""}`}
                  >
                    <span className="z-bed-track">
                      <span className="z-bed-blanket" aria-hidden="true" />
                      <span className="z-bed-knob" aria-hidden="true">
                        <svg
                          viewBox="0 0 16 16"
                          className="z-bed-mascot"
                          aria-hidden="true"
                        >
                          {/* Full-height circular head filling capsule walls cleanly (Zen dark slate / Shi cobalt) */}
                          <circle cx="8" cy="8" r="7.4" fill={mascotBodyColor} />
                          <path
                            d="M2.6 4.4A7.4 7.4 0 0 1 13.4 4.4"
                            fill="none"
                            stroke={mascotHighlightColor}
                            strokeWidth="1.2"
                            strokeOpacity="0.6"
                            strokeLinecap="round"
                          />
                          <g className="z-bed-eyes-awake">
                            <rect x="4.5" y="5.7" width="2.1" height="4.4" rx="1.05" fill={mascotEyeColor} />
                            <rect x="9.4" y="5.7" width="2.1" height="4.4" rx="1.05" fill={mascotEyeColor} />
                          </g>
                          <g className="z-bed-eyes-nap" fill="none" stroke={mascotEyeColor} strokeWidth="1.35" strokeLinecap="round">
                            <path d="M4.2 8.5Q5.4 6.5 6.6 8.5" />
                            <path d="M9.4 8.5Q10.6 6.5 11.8 8.5" />
                          </g>
                          <g className="z-bed-eyes-sleep" fill="none" stroke={mascotEyeColor} strokeWidth="1.35" strokeLinecap="round">
                            <path d="M4.2 7.2Q5.4 9.5 6.6 7.2" />
                            <path d="M9.4 7.2Q10.6 9.5 11.8 7.2" />
                          </g>
                          <g className="z-bed-eyes-peek">
                            <rect x="4.5" y="6.8" width="2.1" height="2.7" rx="0.9" fill={mascotEyeColor} />
                            <path d="M9.4 8Q10.6 9.6 11.8 8" fill="none" stroke={mascotEyeColor} strokeWidth="1.35" strokeLinecap="round" />
                          </g>
                        </svg>
                      </span>
                      <span className="z-bed-zzz" aria-hidden="true">z</span>
                    </span>
                  </button>
                </div>
              </div>

              {/* Active Conversation Actions */}
              {activeSessionId && activeSection === "chat" ? (
                <div
                  data-testid="titlebar-session-actions"
                  className="mt-1.5 space-y-0.5 border-t border-zenshi-border pt-1.5"
                >
                  {onRenameSession ? (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        setTitleDraft(activeThreadTitle ?? "");
                        setEditingTitle(true);
                      }}
                      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                    >
                      <Pencil className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                      <span>{isZh ? "重命名" : "Rename"}</span>
                    </button>
                  ) : null}

                  {onTogglePinSession ? (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        onTogglePinSession(activeSessionId);
                        setMoreMenuOpen(false);
                      }}
                      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                    >
                      {activeSessionPinned ? (
                        <PinOff className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                      ) : (
                        <Pin className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                      )}
                      <span>
                        {activeSessionPinned
                          ? isZh
                            ? "取消固定"
                            : "Unpin"
                          : isZh
                            ? "固定对话"
                            : "Pin"}
                      </span>
                    </button>
                  ) : null}

                  {onToggleUnreadSession ? (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        onToggleUnreadSession(activeSessionId, !activeSessionUnread);
                        setMoreMenuOpen(false);
                      }}
                      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                    >
                      <MessageSquare className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                      <span>
                        {activeSessionUnread
                          ? isZh
                            ? "标记为已读"
                            : "Mark as read"
                          : isZh
                            ? "标记为未读"
                            : "Mark as unread"}
                      </span>
                    </button>
                  ) : null}

                  {onToggleArchiveSession ? (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        onToggleArchiveSession(activeSessionId, !activeSessionArchived);
                        setMoreMenuOpen(false);
                      }}
                      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                    >
                      {activeSessionArchived ? (
                        <ArchiveRestore className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                      ) : (
                        <Archive className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                      )}
                      <span>
                        {activeSessionArchived
                          ? isZh
                            ? "取消归档"
                            : "Unarchive"
                          : isZh
                            ? "归档"
                            : "Archive"}
                      </span>
                    </button>
                  ) : null}

                  {onSplitSession || onCopySessionMeta || onDuplicateSession || onOpenPlugins ? (
                    <div className="my-1 border-t border-zenshi-border pt-1 space-y-0.5">
                      {onSplitSession ? (
                        <div
                          className="relative"
                          onMouseEnter={() => setActiveSubmenu("split")}
                          onMouseLeave={() => setActiveSubmenu((v) => (v === "split" ? null : v))}
                        >
                          <button
                            type="button"
                            role="menuitem"
                            aria-expanded={activeSubmenu === "split"}
                            onClick={() => setActiveSubmenu((v) => (v === "split" ? null : "split"))}
                            className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                          >
                            <span className="inline-flex items-center gap-2">
                              <Columns2 className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                              <span>{isZh ? "分屏" : "Split"}</span>
                            </span>
                            <ChevronRight className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                          </button>
                          {activeSubmenu === "split" ? (
                            <div
                              role="menu"
                              className="absolute top-0 right-full z-50 mr-1.5 w-40 rounded-lg border border-zenshi-border-strong bg-zenshi-card p-1 text-xs"
                              style={{ boxShadow: "var(--zenshi-shadow-md)" }}
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  onSplitSession(activeSessionId, "right");
                                  setMoreMenuOpen(false);
                                }}
                                className="flex w-full items-center rounded-md px-2 py-1.5 text-left text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                              >
                                {isZh ? "向右分屏" : "Split right"}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  onSplitSession(activeSessionId, "down");
                                  setMoreMenuOpen(false);
                                }}
                                className="flex w-full items-center rounded-md px-2 py-1.5 text-left text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                              >
                                {isZh ? "向下分屏" : "Split down"}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  onSplitSession(activeSessionId, "replace-new");
                                  setMoreMenuOpen(false);
                                }}
                                className="flex w-full items-center rounded-md px-2 py-1.5 text-left text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                              >
                                {isZh ? "新对话分屏" : "New split session"}
                              </button>
                              {hasSplitPane ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    onSplitSession(activeSessionId, "remove");
                                    setMoreMenuOpen(false);
                                  }}
                                  className="flex w-full items-center rounded-md px-2 py-1.5 text-left text-zenshi-danger hover:bg-[var(--zenshi-hover)]"
                                >
                                  {isZh ? "关闭分屏" : "Close split"}
                                </button>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      ) : null}

                      {onCopySessionMeta ? (
                        <div
                          className="relative"
                          onMouseEnter={() => setActiveSubmenu("copy")}
                          onMouseLeave={() => setActiveSubmenu((v) => (v === "copy" ? null : v))}
                        >
                          <button
                            type="button"
                            role="menuitem"
                            aria-expanded={activeSubmenu === "copy"}
                            onClick={() => setActiveSubmenu((v) => (v === "copy" ? null : "copy"))}
                            className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                          >
                            <span className="inline-flex items-center gap-2">
                              <Copy className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                              <span>{isZh ? "复制" : "Copy"}</span>
                            </span>
                            <ChevronRight className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                          </button>
                          {activeSubmenu === "copy" ? (
                            <div
                              role="menu"
                              className="absolute top-0 right-full z-50 mr-1.5 w-40 rounded-lg border border-zenshi-border-strong bg-zenshi-card p-1 text-xs"
                              style={{ boxShadow: "var(--zenshi-shadow-md)" }}
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  onCopySessionMeta(isZh ? "已复制标题" : "Copied title", activeThreadTitle ?? "");
                                  setMoreMenuOpen(false);
                                }}
                                className="flex w-full items-center rounded-md px-2 py-1.5 text-left text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                              >
                                {isZh ? "复制标题" : "Copy title"}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  onCopySessionMeta(isZh ? "已复制会话 ID" : "Copied session ID", activeSessionId);
                                  setMoreMenuOpen(false);
                                }}
                                className="flex w-full items-center rounded-md px-2 py-1.5 text-left text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                              >
                                {isZh ? "复制会话 ID" : "Copy session ID"}
                              </button>
                            </div>
                          ) : null}
                        </div>
                      ) : null}

                      {onDuplicateSession ? (
                        <div
                          className="relative"
                          onMouseEnter={() => setActiveSubmenu("fork")}
                          onMouseLeave={() => setActiveSubmenu((v) => (v === "fork" ? null : v))}
                        >
                          <button
                            type="button"
                            role="menuitem"
                            aria-expanded={activeSubmenu === "fork"}
                            onClick={() => setActiveSubmenu((v) => (v === "fork" ? null : "fork"))}
                            className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                          >
                            <span className="inline-flex items-center gap-2">
                              <GitFork className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                              <span>Fork</span>
                            </span>
                            <ChevronRight className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                          </button>
                          {activeSubmenu === "fork" ? (
                            <div
                              role="menu"
                              className="absolute top-0 right-full z-50 mr-1.5 w-44 rounded-lg border border-zenshi-border-strong bg-zenshi-card p-1 text-xs"
                              style={{ boxShadow: "var(--zenshi-shadow-md)" }}
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  onDuplicateSession(activeSessionId);
                                  setMoreMenuOpen(false);
                                }}
                                className="flex w-full items-center rounded-md px-2 py-1.5 text-left text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                              >
                                {isZh ? "Fork 为新对话" : "Fork conversation"}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  onDuplicateSession(activeSessionId, "horizontal");
                                  setMoreMenuOpen(false);
                                }}
                                className="flex w-full items-center rounded-md px-2 py-1.5 text-left text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                              >
                                {isZh ? "在右侧分屏 Fork" : "Fork in right split"}
                              </button>
                            </div>
                          ) : null}
                        </div>
                      ) : null}

                      {onOpenPlugins ? (
                        <div
                          className="relative"
                          onMouseEnter={() => setActiveSubmenu("plugins")}
                          onMouseLeave={() => setActiveSubmenu((v) => (v === "plugins" ? null : v))}
                        >
                          <button
                            type="button"
                            role="menuitem"
                            aria-expanded={activeSubmenu === "plugins"}
                            onClick={() => setActiveSubmenu((v) => (v === "plugins" ? null : "plugins"))}
                            className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                          >
                            <span className="inline-flex items-center gap-2">
                              <Plug className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                              <span>{isZh ? "插件" : "Plugins"}</span>
                            </span>
                            <ChevronRight className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                          </button>
                          {activeSubmenu === "plugins" ? (
                            <div
                              role="menu"
                              data-testid="titlebar-plugins-submenu"
                              className="absolute top-0 right-full z-50 mr-1.5 w-44 rounded-lg border border-zenshi-border-strong bg-zenshi-card p-1 text-xs"
                              style={{ boxShadow: "var(--zenshi-shadow-md)" }}
                            >
                              {visibleMenuPlugins.map((pl) => (
                                <button
                                  key={pl.id}
                                  type="button"
                                  onClick={() => {
                                    if (onSelectPlugin) onSelectPlugin(pl.id);
                                    else onOpenPlugins();
                                    setMoreMenuOpen(false);
                                  }}
                                  className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                                >
                                  <span className="truncate">{pl.name}</span>
                                  <span
                                    aria-hidden="true"
                                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                      pl.enabled ? "bg-zenshi-success" : "bg-zenshi-muted/40"
                                    }`}
                                  />
                                </button>
                              ))}
                              <div className="my-1 border-t border-zenshi-border" />
                              <button
                                type="button"
                                onClick={() => {
                                  onOpenPlugins();
                                  setMoreMenuOpen(false);
                                }}
                                className="flex w-full items-center rounded-md px-2 py-1.5 text-left text-[11px] font-medium text-zenshi-primary hover:bg-[var(--zenshi-hover)]"
                              >
                                {isZh ? "管理全部插件…" : "Manage all plugins…"}
                              </button>
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {/* Row 3: Compact Language Footer (expanded on demand) */}
              {onSelectLanguage ? (
                <div className="mt-2 border-t border-zenshi-border pt-2">
                  <button
                    type="button"
                    onClick={() => setAllLocalesOpen((v) => !v)}
                    aria-expanded={allLocalesOpen}
                    className="flex w-full items-center justify-between rounded-md px-1.5 py-1 text-[11px] text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <Globe className="h-3 w-3" aria-hidden="true" />
                      <span>{activeDesc.nativeName}</span>
                    </span>
                    <span className="inline-flex items-center gap-1 font-mono text-[11px]">
                      <span>{SUPPORTED_LOCALES.length}</span>
                      <ChevronDown
                        className={`h-3 w-3 transition-transform duration-150 motion-reduce:transition-none ${
                          allLocalesOpen ? "rotate-180" : ""
                        }`}
                        aria-hidden="true"
                      />
                    </span>
                  </button>

                  {allLocalesOpen ? (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1">
                      {(
                        [
                          { code: "system" as LocaleMode, label: t("settings.language.system") },
                          { code: "zh-CN" as LocaleMode, label: "简中" },
                          { code: "en-US" as LocaleMode, label: "EN" },
                          { code: "zh-TW" as LocaleMode, label: "繁中" },
                          { code: "ja" as LocaleMode, label: "日本語" },
                          { code: "ko" as LocaleMode, label: "한국어" },
                        ] as const
                      ).map((quick) => {
                        const active =
                          quick.code === "system"
                            ? mode === "system"
                            : mode === quick.code || (mode !== "system" && locale === quick.code);
                        return (
                          <button
                            key={quick.code}
                            type="button"
                            onClick={() => {
                              onSelectLanguage(quick.code);
                              setMoreMenuOpen(false);
                            }}
                            className={`inline-flex h-6 items-center rounded px-2 text-[11px] transition-colors duration-150 motion-reduce:transition-none ${
                              active
                                ? "bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                                : "bg-[var(--zenshi-fill-subtle)] text-zenshi-fg-secondary hover:text-zenshi-fg"
                            }`}
                          >
                            {quick.label}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}

                  {allLocalesOpen ? (
                    <div className="mt-2 border-t border-zenshi-border pt-2">
                      <input
                        type="text"
                        value={langFilter}
                        onChange={(e) => setLangFilter(e.target.value)}
                        placeholder={t("plugins.filterPlaceholder")}
                        aria-label={t("titlebar.toggleLang")}
                        className="mb-1.5 h-7 w-full rounded-md border border-zenshi-border bg-zenshi-bg px-2 text-xs text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)]"
                      />
                      <div className="max-h-44 overflow-y-auto">
                        {filteredLocales.map((item) => {
                          const selected =
                            mode === item.code || (mode !== "system" && locale === item.code);
                          return (
                            <button
                              key={item.code}
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                onSelectLanguage(item.code);
                                setMoreMenuOpen(false);
                                setLangFilter("");
                              }}
                              className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                            >
                              <span className="truncate">{item.nativeName}</span>
                              <span className="ml-2 flex shrink-0 items-center gap-1.5 font-mono text-[11px] text-zenshi-muted">
                                <span>{item.code}</span>
                                {selected ? (
                                  <Check
                                    className="h-3.5 w-3.5 text-zenshi-primary"
                                    aria-hidden="true"
                                  />
                                ) : null}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : onToggleLanguage ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onToggleLanguage();
                    setMoreMenuOpen(false);
                  }}
                  className="mt-2 flex w-full items-center gap-2 border-t border-zenshi-border px-1 pt-2 text-left text-zenshi-fg-secondary transition-colors duration-150 hover:text-zenshi-fg motion-reduce:transition-none"
                >
                  <Globe className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                  <span>{activeDesc.nativeName}</span>
                </button>
              ) : null}
            </div>
          ) : null}
        </div>

        {activeSection === "chat" ? (
          <button
            type="button"
            onClick={onToggleAuxPane}
            aria-label={auxPaneOpen ? t("titlebar.hideAuxPane") : t("titlebar.showAuxPane")}
            aria-pressed={auxPaneOpen}
            title={`${auxPaneOpen ? t("titlebar.hideAuxPane") : t("titlebar.showAuxPane")} (${formatShortcut("Mod+J", isMac)})`}
            className={
              auxPaneOpen
                ? "inline-flex h-7 w-7 items-center justify-center rounded-full bg-[var(--zenshi-fill-muted)] text-zenshi-fg transition-colors duration-150 ease-out hover:bg-[var(--zenshi-press)] motion-reduce:transition-none"
                : "inline-flex h-7 w-7 items-center justify-center rounded-full text-zenshi-fg-secondary transition-colors duration-150 ease-out hover:bg-[var(--zenshi-fill-subtle)] hover:text-zenshi-fg motion-reduce:transition-none"
            }
          >
            <PanelRight className="h-4 w-4" aria-hidden="true" />
          </button>
        ) : null}

        {/* Windows / Linux clean frameless 28x28px window controls */}
        {!isMac ? (
          <div className="ml-0.5 flex items-center gap-0.5" role="group" aria-label="Window controls">
            <button
              type="button"
              onClick={onMinimize}
              aria-label="Minimize window"
              className="inline-flex h-7 w-7 items-center justify-center rounded-full text-zenshi-fg-secondary transition-colors duration-150 ease-out hover:bg-[var(--zenshi-fill-subtle)] hover:text-zenshi-fg motion-reduce:transition-none"
            >
              <Minus className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={onToggleMaximize}
              aria-label={isMaximized ? "Restore window" : "Maximize window"}
              className="inline-flex h-7 w-7 items-center justify-center rounded-full text-zenshi-fg-secondary transition-colors duration-150 ease-out hover:bg-[var(--zenshi-fill-subtle)] hover:text-zenshi-fg motion-reduce:transition-none"
            >
              {isMaximized ? (
                <Copy className="h-3 w-3" aria-hidden="true" />
              ) : (
                <Square className="h-3 w-3" aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close window"
              className="inline-flex h-7 w-7 items-center justify-center rounded-full text-zenshi-fg-secondary transition-colors duration-150 ease-out hover:bg-[var(--zenshi-window-close-hover)] hover:text-[var(--zenshi-window-close-hover-fg)] motion-reduce:transition-none"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        ) : null}
      </div>

      {/* Active-conversation guard modal before restarting to apply update */}
      {updateConfirmOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--zenshi-overlay)] p-4"
          data-testid="update-confirm-modal"
          role="dialog"
          aria-modal="true"
          aria-label={isZh ? "发现更新" : "Update Available"}
        >
          <div className="w-full max-w-md rounded-xl border border-zenshi-border-strong bg-zenshi-card p-5 text-xs">
            <div className="flex items-start gap-3">
              <AlertTriangle
                className="mt-0.5 h-5 w-5 shrink-0 text-zenshi-warning"
                aria-hidden="true"
              />
              <div className="min-w-0 flex-1 space-y-2">
                <h3 className="text-sm font-semibold text-zenshi-fg">
                  {isZh ? "发现更新" : "Update Available"}
                </h3>
                <p className="max-w-[60ch] leading-relaxed text-zenshi-fg-secondary">
                  {isZh
                    ? `您当前有 ${workingSessions.length} 个正在进行的对话。更新会中断这些任务并重启应用。`
                    : workingSessions.length === 1
                      ? "You have a conversation in progress. Updating will cancel it and restart the app."
                      : `You have ${workingSessions.length} conversations in progress. Updating will cancel them and restart the app.`}
                </p>
                {workingSessions.length > 0 ? (
                  <div className="space-y-1 border-t border-zenshi-border pt-2">
                    <div className="text-[11px] font-medium text-zenshi-muted">
                      {isZh ? "运行中的对话：" : "Active Tasks & Conversations:"}
                    </div>
                    {workingSessions.slice(0, 4).map((s) => (
                      <div key={s.id} className="truncate text-zenshi-fg">
                        {s.title}
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setUpdateConfirmOpen(false)}
                className="inline-flex h-8 items-center rounded-md border border-zenshi-border-strong px-3 text-xs text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)]"
              >
                {isZh ? "取消" : "Cancel"}
              </button>
              <button
                type="button"
                data-testid="update-confirm-modal-confirm"
                onClick={() => {
                  setUpdateConfirmOpen(false);
                  onInstallUpdate?.();
                }}
                className="inline-flex h-8 items-center rounded-md bg-zenshi-primary px-3 text-xs font-medium text-zenshi-primary-fg hover:opacity-90"
              >
                {isZh ? "仍然更新" : "Update Anyway"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </header>
  );
}
