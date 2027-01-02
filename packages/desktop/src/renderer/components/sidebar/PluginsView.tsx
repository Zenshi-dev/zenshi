import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Blocks,
  Bot,
  Check,
  ChevronDown,
  Cpu,
  FileCode2,
  Flame,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Heart,
  Link2,
  Package,
  PanelRight,
  Play,
  Plug,
  Plus,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Star,
  Trash2,
  Upload,
  Users,
  X,
} from "lucide-react";
import type {
  ExtensionSourceSnapshot,
  McpConnectionTestResult,
  PluginCatalogItem,
  PluginCategory,
  PluginMarketplaceShelf,
  PluginProviderSummaryContract,
  PluginSettingsPageContract,
} from "../../../shared/contracts.js";
import { skillDraft } from "../../../shared/skill-editor.js";
import type { ZenshiDesktopClient } from "../../lib/client.js";
import { useI18n } from "../../lib/i18n.js";
import { mcpTestSummary, useMcpTest } from "../../lib/mcp-test.js";
import { StudioSelect } from "../common/StudioSelect.js";
import { PluginSettingsPanel } from "./PluginSettingsPanel.js";

export type PluginsTopTabId = "browse" | "installed" | "dev-links";

export function pluginSettingsScope(plugin: PluginCatalogItem, cwd?: string) {
  return JSON.stringify([cwd, plugin.id, plugin.path, plugin.version, plugin.installationId]);
}

export function pluginSettingsEditorKey(scope: string, page: PluginSettingsPageContract) {
  return JSON.stringify([scope, page.pluginId, page.id, page.fields, page.html]);
}

export function PluginSourcePath({ plugin, client, cwd }: {
  readonly plugin: PluginCatalogItem;
  readonly client?: ZenshiDesktopClient;
  readonly cwd?: string;
}) {
  const { isZh } = useI18n();
  const [failed, setFailed] = useState(false);
  const [opening, setOpening] = useState(false);
  const label = isZh ? "打开所在文件夹" : "Open containing folder";
  const available = client?.isElectron && plugin.installed && plugin.source === "local" && plugin.path;
  return (
    <div className="min-w-0">
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="min-w-0 select-text font-mono text-zenshi-fg [overflow-wrap:anywhere]">{plugin.path ?? plugin.source}</span>
        {available && client ? (
          <button type="button" data-testid="plugin-open-folder" title={label} aria-label={label}
            disabled={opening}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zenshi-muted outline-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:ring-2 focus-visible:ring-zenshi-primary disabled:opacity-50"
            onClick={async () => {
              setOpening(true);
              setFailed(false);
              try {
                const result = await client.invoke("plugins.openSourceDirectory", { id: plugin.id, ...(cwd ? { cwd } : {}) });
                setFailed(!result.ok);
              } catch {
                setFailed(true);
              } finally {
                setOpening(false);
              }
            }}>
            <FolderOpen className="h-4 w-4" aria-hidden="true" />
          </button>
        ) : null}
      </div>
      {failed && available ? <span role="alert" className="text-xs text-zenshi-danger">{isZh ? "无法打开该文件夹" : "Could not open this folder"}</span> : null}
    </div>
  );
}

export interface PluginsPanelProps {
  readonly plugins: readonly PluginCatalogItem[];
  readonly client?: ZenshiDesktopClient;
  readonly activeCwd?: string;
  readonly activeTopTab?: PluginsTopTabId;
  readonly onChangeTopTab?: (tab: PluginsTopTabId) => void;
  readonly selectedPluginId?: string | null;
  readonly onSelectPlugin?: (pluginId: string | null) => void;
  readonly onOpenInAuxPane?: (plugin: PluginCatalogItem) => void;
  readonly onOpenMcpSettings?: () => void;
  readonly onPluginUpserted?: (plugin: PluginCatalogItem) => void;
  readonly onTogglePlugin: (id: string, enabled: boolean) => Promise<void>;
  readonly pendingPluginIds?: ReadonlySet<string>;
  readonly onUninstallPlugin?: (id: string) => Promise<void>;
  readonly onInstallLocal: (
    path: string,
    kind?: "plugin" | "skill" | "mcp",
  ) => Promise<void>;
  readonly onSyncMarketplace?: () => Promise<{
    readonly syncedCount: number;
    readonly discoveredCount?: number;
    readonly fromCache: boolean;
    readonly error?: string;
  }>;
}

function CategoryGlyph({
  category,
  className = "h-5 w-5",
}: {
  readonly category: PluginCategory;
  readonly className?: string;
}) {
  switch (category) {
    case "plugin":
      return <Blocks className={`${className} text-zenshi-fg-secondary`} aria-hidden="true" />;
    case "skill":
      return <FileCode2 className={`${className} text-zenshi-fg-secondary`} aria-hidden="true" />;
    case "agent":
      return <Bot className={`${className} text-zenshi-fg-secondary`} aria-hidden="true" />;
    case "mcp":
      return <Plug className={`${className} text-zenshi-fg-secondary`} aria-hidden="true" />;
  }
}

function PluginIconBadge({
  item,
  className = "h-4 w-4",
}: {
  readonly item: PluginCatalogItem;
  readonly className?: string;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  if (item.iconUrl && !imgFailed) {
    return (
      <img
        src={item.iconUrl}
        alt=""
        aria-hidden="true"
        onError={() => setImgFailed(true)}
        className="h-6 w-6 rounded-md object-contain"
      />
    );
  }
  if (item.iconEmoji) {
    return (
      <span aria-hidden="true" className="text-base leading-none">
        {item.iconEmoji}
      </span>
    );
  }
  return <CategoryGlyph category={item.category} className={className} />;
}

function formatCompactUsers(count: number): string {
  if (count >= 1000) return `${(count / 1000).toFixed(1)}k`;
  return String(count);
}

export function PluginsView({
  plugins,
  client,
  activeCwd,
  activeTopTab: controlledTopTab,
  onChangeTopTab,
  selectedPluginId: controlledPluginId,
  onSelectPlugin,
  onOpenInAuxPane,
  onOpenMcpSettings,
  onPluginUpserted,
  onTogglePlugin,
  pendingPluginIds,
  onUninstallPlugin,
  onInstallLocal,
  onSyncMarketplace,
}: PluginsPanelProps) {
  const { t, locale } = useI18n();
  const isZh = locale === "zh-CN" || locale === "zh-TW";

  // Default tab is `browse` (`插件市场`)
  const [internalTopTab, setInternalTopTab] = useState<PluginsTopTabId>("browse");
  const topTab = controlledTopTab ?? internalTopTab;
  const setTopTab = (next: PluginsTopTabId) => {
    if (onChangeTopTab) onChangeTopTab(next);
    else setInternalTopTab(next);
  };

  const [internalPluginId, setInternalPluginId] = useState<string | null>(null);
  const selectedPluginId =
    controlledPluginId !== undefined ? controlledPluginId : internalPluginId;
  const selectPlugin = (nextId: string | null) => {
    if (onSelectPlugin) onSelectPlugin(nextId);
    else setInternalPluginId(nextId);
  };

  const [query, setQuery] = useState("");
  const [installedStateFilter, setInstalledStateFilter] = useState<"all" | "enabled" | "disabled">(
    "all",
  );
  const [reviewFilter, setReviewFilter] = useState<"all" | "verified" | "unverified">("all");
  const [marketplaceSort, setMarketplaceSort] = useState<"default" | "hot" | "likes" | "users">(
    "default",
  );
  const [categoryFilter, setCategoryFilter] = useState<PluginMarketplaceShelf | null>(null);
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [addModalMode, setAddModalMode] = useState<"plugin" | "skill" | "mcp" | null>(null);
  const [studioInputMode, setStudioInputMode] = useState<"builder" | "path">("builder");
  const [installSourceKind, setInstallSourceKind] = useState<
    "github" | "npm" | "local" | "dev-link"
  >("github");
  const [remoteSpec, setRemoteSpec] = useState("");
  const [catalogId, setCatalogId] = useState<string>();
  const [trustConfirmed, setTrustConfirmed] = useState(false);
  const [localPath, setLocalPath] = useState("");
  const [requestedDetailTab, setDetailTab] = useState<
    "overview" | "settings" | "capabilities" | "permissions" | "source"
  >("overview");
  const [pluginSettings, setPluginSettings] = useState<{
    scope: string;
    pages: readonly PluginSettingsPageContract[];
    providers: readonly PluginProviderSummaryContract[];
  }>();
  const [settingsRefreshSeq, setSettingsRefreshSeq] = useState(0);

  // Visual Skill Creator state
  const [skillName, setSkillName] = useState("");
  const [skillSlash, setSkillSlash] = useState("");
  const [skillDesc, setSkillDesc] = useState("");
  const [skillScope, setSkillScope] = useState<"global" | "workspace">("global");
  const [skillBody, setSkillBody] = useState("");
  const [studioSaving, setStudioSaving] = useState(false);
  const [studioError, setStudioError] = useState<string | null>(null);
  const [marketplaceSyncing, setMarketplaceSyncing] = useState(false);
  const [marketplaceStatus, setMarketplaceStatus] = useState<string | null>(null);
  const [marketplaceError, setMarketplaceError] = useState<string | null>(null);
  const autoSyncedMarketplaceRef = useRef(false);

  // Visual MCP Server Configurator & Live Tester state
  const [mcpName, setMcpName] = useState("");
  const [mcpTransport, setMcpTransport] = useState<"stdio" | "http" | "json">("stdio");
  const [mcpCommand, setMcpCommand] = useState("npx");
  const [mcpArgs, setMcpArgs] = useState("-y @modelcontextprotocol/server-filesystem .");
  const [mcpUrl, setMcpUrl] = useState("https://");
  const [mcpRawJson, setMcpRawJson] = useState("");
  const [mcpScope, setMcpScope] = useState<"global" | "workspace">("global");
  const studioProbe = useMcpTest(client, `${activeCwd}:${addModalMode}:${studioInputMode}:${mcpTransport}:${mcpScope}`);
  const [mcpTrusted, setMcpTrusted] = useState(false);
  const [mcpTestResult, setMcpTestResult] = useState<McpConnectionTestResult | null>(null);
  useEffect(() => {
    setMcpTrusted(false);
    setMcpTestResult(null);
  }, [addModalMode, studioInputMode, activeCwd, mcpTransport, mcpScope]);

  // Detail Source & MCP Inspector state
  const [detailSource, setDetailSource] = useState<ExtensionSourceSnapshot | null>(null);
  const [detailSourceDraft, setDetailSourceDraft] = useState("");
  const [detailSaving, setDetailSaving] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [sourceRefresh, setSourceRefresh] = useState(0);
  const sourceRequest = useRef(0);
  const [detailMcpResult, setDetailMcpResult] = useState<McpConnectionTestResult | null>(null);
  const detailProbe = useMcpTest(client, `${activeCwd}:${selectedPluginId}`);

  const filterMenuRef = useRef<HTMLDivElement | null>(null);
  const addMenuRef = useRef<HTMLDivElement | null>(null);

  const communityPluginCount = useMemo(
    () =>
      plugins.filter(
        (item) => item.shelf === "community" || item.installSource === "github-topic",
      ).length,
    [plugins],
  );

  const runMarketplaceSync = () => {
    if (!onSyncMarketplace || marketplaceSyncing) return;
    setMarketplaceSyncing(true);
    setMarketplaceStatus(null);
    setMarketplaceError(null);
    void onSyncMarketplace()
      .then((res) => {
        const extra =
          res.discoveredCount && res.discoveredCount > 0
            ? isZh
              ? ` + ${res.discoveredCount} 个社区`
              : ` + ${res.discoveredCount} community`
            : "";
        if (res.error) {
          setMarketplaceError(res.error);
        }
        setMarketplaceStatus(
          isZh
            ? `${res.fromCache ? "离线缓存" : "已同步"} ${res.syncedCount}${extra}`
            : `${res.fromCache ? "Cached" : "Synced"} ${res.syncedCount}${extra}`,
        );
      })
      .catch((err) => {
        const msg =
          err instanceof Error && err.message.trim().length > 0
            ? err.message.trim()
            : isZh
              ? "网络或 GitHub 接口限流"
              : "Network or GitHub rate limit";
        setMarketplaceError(msg);
        setMarketplaceStatus(isZh ? "同步失败" : "Sync failed");
      })
      .finally(() => setMarketplaceSyncing(false));
  };

  // Once-per-mount quiet auto-discovery when opening the Marketplace tab with 0 community plugins
  useEffect(() => {
    if (autoSyncedMarketplaceRef.current) return;
    if (topTab !== "browse" || !onSyncMarketplace) return;
    if (communityPluginCount > 0) return;
    autoSyncedMarketplaceRef.current = true;
    runMarketplaceSync();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topTab, onSyncMarketplace, communityPluginCount]);

  useEffect(() => {
    if (!filterMenuOpen && !addMenuOpen) return;
    const onDocDown = (ev: MouseEvent) => {
      const target = ev.target as Node;
      if (filterMenuOpen && filterMenuRef.current && !filterMenuRef.current.contains(target)) {
        setFilterMenuOpen(false);
      }
      if (addMenuOpen && addMenuRef.current && !addMenuRef.current.contains(target)) {
        setAddMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocDown);
    return () => document.removeEventListener("mousedown", onDocDown);
  }, [filterMenuOpen, addMenuOpen]);

  const shelfDefinitions: readonly {
    readonly id: PluginMarketplaceShelf;
    readonly title: string;
    readonly subtitle: string;
  }[] = useMemo(
    () => [
      {
        id: "featured",
        title: t("plugins.shelfFeatured"),
        subtitle: t("plugins.shelfFeaturedDesc"),
      },
      {
        id: "developer-tools",
        title: t("plugins.shelfDevTools"),
        subtitle: t("plugins.shelfDevToolsDesc"),
      },
      {
        id: "cloud-deploy",
        title: t("plugins.shelfCloud"),
        subtitle: t("plugins.shelfCloudDesc"),
      },
      {
        id: "research-browser",
        title: t("plugins.shelfResearch"),
        subtitle: t("plugins.shelfResearchDesc"),
      },
      {
        id: "productivity",
        title: t("plugins.shelfProductivity"),
        subtitle: t("plugins.shelfProductivityDesc"),
      },
      {
        id: "community",
        title: t("plugins.shelfCommunity"),
        subtitle: t("plugins.shelfCommunityDesc"),
      },
    ],
    [t],
  );

  const resolveDesc = (item: PluginCatalogItem) =>
    (locale === "zh-CN" || locale === "zh-TW") && item.descriptionZh
      ? item.descriptionZh
      : item.description;

  const matchesSearch = (item: PluginCatalogItem, q: string) => {
    if (!q) return true;
    const hay = `${item.name} ${item.id} ${item.repository ?? ""} ${item.installSpec?.spec ?? ""} ${item.description} ${item.descriptionZh ?? ""} ${(item.capabilities ?? []).join(" ")}`.toLowerCase();
    return hay.includes(q);
  };

  const normalizedQuery = query.trim().toLowerCase();

  // Marketplace items: show registry entries with review status & leaderboard sorting
  const marketplaceEntries = useMemo(() => {
    const list = plugins.filter((item) => {
      const linked = item.source === "local" && item.shelf &&
        (item.installSource === "github-topic" || item.installSource === "curated");
      if (item.source !== "registry" && item.shelf !== "featured" && !linked) return false;
      if (categoryFilter && item.shelf !== categoryFilter) return false;
      if (reviewFilter === "verified" && !item.verifiedSignature) return false;
      if (reviewFilter === "unverified" && item.verifiedSignature) return false;
      return matchesSearch(item, normalizedQuery);
    });
    if (marketplaceSort === "default") return list;
    const scoreOf = (item: PluginCatalogItem): number => {
      const likes = item.likes ?? item.stars ?? Math.round((item.userCount ?? 0) * 0.12);
      const users = item.userCount ?? 0;
      const weekly = item.weeklyInstalls ?? Math.round(users * 0.18 + likes * 2);
      if (marketplaceSort === "likes") return likes;
      if (marketplaceSort === "users") return users;
      return weekly + likes * 3 + Math.round(users * 0.1);
    };
    return [...list].sort((a, b) => scoreOf(b) - scoreOf(a));
  }, [plugins, categoryFilter, reviewFilter, marketplaceSort, normalizedQuery]);

  // Installed items grouped into 4 clean stacked sections on ONE page
  const installedGroups = useMemo(() => {
    const installed = plugins.filter((item) => {
      if (!item.installed) return false;
      if (installedStateFilter === "enabled" && !item.enabled) return false;
      if (installedStateFilter === "disabled" && item.enabled) return false;
      return matchesSearch(item, normalizedQuery);
    });
    return {
      plugins: installed.filter((i) => i.category === "plugin"),
      skills: installed.filter((i) => i.category === "skill"),
      agents: installed.filter((i) => i.category === "agent"),
      mcp: installed.filter((i) => i.category === "mcp"),
    };
  }, [plugins, normalizedQuery, installedStateFilter]);

  const devLinkedEntries = useMemo(
    () =>
      plugins.filter((item) => {
        if (!item.developmentLink) return false;
        if (installedStateFilter === "enabled" && !item.enabled) return false;
        if (installedStateFilter === "disabled" && item.enabled) return false;
        return matchesSearch(item, normalizedQuery);
      }),
    [plugins, normalizedQuery, installedStateFilter],
  );

  const resetInstallSource = () => {
    setCatalogId(undefined);
    setTrustConfirmed(false);
  };

  const startInstall = (item: PluginCatalogItem) => {
    if (!item.installSpec) {
      void onTogglePlugin(item.id, true);
      return;
    }
    if (selectedPluginId) selectPlugin(null);
    setStudioError(null);
    setTrustConfirmed(false);
    setCatalogId(item.id);
    setStudioInputMode("path");
    setInstallSourceKind(item.installSpec.sourceKind);
    setRemoteSpec(item.installSpec.spec);
    setAddModalMode(item.category === "skill" || item.category === "mcp" ? item.category : "plugin");
  };

  const handleMultiSourceInstall = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setStudioError(null);
    if (installSourceKind === "local") {
      const trimmed = localPath.trim();
      if (!trimmed) return;
      await onInstallLocal(trimmed, addModalMode ?? undefined);
      setLocalPath("");
      setAddModalMode(null);
      setTopTab("installed");
      return;
    }
    if (!client) return;
    const spec = installSourceKind === "dev-link" ? localPath.trim() : remoteSpec.trim();
    if (!spec) return;
    if ((installSourceKind === "github" || installSourceKind === "npm") && !trustConfirmed) {
      setStudioError(
        isZh
          ? "请先勾选确认信任第三方仓库/包源码后再执行安装。"
          : "Please confirm third-party source trust before installing.",
      );
      return;
    }
    setStudioSaving(true);
    try {
      const installed = await client.invoke("plugins.installRemote", {
        sourceKind: installSourceKind,
        spec,
        ...(catalogId ? { catalogId } : {}),
        ...(addModalMode ? { kind: addModalMode } : {}),
        trusted: installSourceKind === "dev-link" ? true : trustConfirmed,
        developmentLink: installSourceKind === "dev-link",
      });
      onPluginUpserted?.(installed);
      setRemoteSpec("");
      setLocalPath("");
      resetInstallSource();
      setAddModalMode(null);
      setTopTab(installSourceKind === "dev-link" ? "dev-links" : "installed");
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : "Failed to install extension.");
    } finally {
      setStudioSaving(false);
    }
  };

  const selectedPlugin = useMemo(
    () => (selectedPluginId ? (plugins.find((p) => p.id === selectedPluginId) ?? null) : null),
    [plugins, selectedPluginId],
  );

  const settingsScope = selectedPlugin?.enabled && !pendingPluginIds?.has(selectedPlugin.id)
    ? pluginSettingsScope(selectedPlugin, activeCwd) : undefined;
  const matchedSettingsPage = useMemo(() => {
    if (!selectedPlugin || !settingsScope || pluginSettings?.scope !== settingsScope) return null;
    const exact = pluginSettings.pages.find((p) => p.pluginId === selectedPlugin.id);
    if (exact) return exact;
    const stripPrefix = (id: string) => id.replace(/^(?:local\.(?:(?:plugin|extension|pkg)\.)?|dev\.plugin\.)/, "");
    const target = stripPrefix(selectedPlugin.id);
    return pluginSettings.pages.find((p) => stripPrefix(p.pluginId) === target) ?? null;
  }, [pluginSettings, settingsScope, selectedPlugin]);
  const detailTab = requestedDetailTab === "settings" && !matchedSettingsPage ? "overview" : requestedDetailTab;

  useEffect(() => {
    if (!client || !settingsScope) {
      setPluginSettings(undefined);
      return;
    }
    let cancelled = false;
    void client
      .invoke("plugins.listSettingsPages", {
        ...(activeCwd ? { cwd: activeCwd } : {}),
      })
      .then((res) => {
        if (!cancelled) {
          setPluginSettings({ scope: settingsScope, pages: res.pages ?? [], providers: res.providers ?? [] });
        }
      })
      .catch(() => {
        if (!cancelled) setPluginSettings(undefined);
      });
    return () => {
      cancelled = true;
    };
  }, [activeCwd, client, selectedPlugin, settingsScope, settingsRefreshSeq]);

  useEffect(() => {
    setDetailMcpResult(null);
    setDetailSource(null);
    setDetailSourceDraft("");
    setDetailError("");
    const request = ++sourceRequest.current;
    if (!client || !selectedPlugin) return;
    let cancelled = false;
    void client
      .invoke("plugins.readExtensionSource", {
        id: selectedPlugin.id,
        ...(activeCwd ? { cwd: activeCwd } : {}),
      })
      .then((snap) => {
        if (!cancelled) {
          if (selectedPlugin.category === "skill" && snap.editable) skillDraft(selectedPlugin, snap);
          setDetailSource(snap);
          setDetailSourceDraft(snap.sourceText);
        }
      })
      .catch(() => {
        if (!cancelled) {
          if (selectedPlugin.category === "skill") {
            setDetailError(isZh ? "无法完整读取此技能，请重新打开。" : "Could not load the complete skill. Reopen it before saving.");
          }
        }
      });
    return () => {
      cancelled = true;
      if (sourceRequest.current === request) sourceRequest.current++;
    };
  }, [activeCwd, client, selectedPlugin?.id, selectedPlugin?.path, selectedPlugin?.version, selectedPlugin?.installationId, sourceRefresh]);

  const handleBrowsePath = async (kind: "plugin" | "skill" | "mcp") => {
    if (!client) return;
    try {
      const picked = await client.invoke("plugins.pickPath", { kind });
      if (picked.path) {
        setLocalPath(picked.path);
      }
    } catch {
      // Ignore canceled dialog
    }
  };

  const handleSaveVisualSkill = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!client || !skillName.trim() || studioSaving) return;
    setStudioSaving(true);
    setStudioError(null);
    try {
      const saved = await client.invoke("plugins.saveSkill", {
        name: skillName.trim(),
        description: skillDesc.trim() || `Skill (${skillName.trim()})`,
        ...(skillSlash.trim() ? { slash: skillSlash.trim() } : {}),
        body: skillBody,
        scope: skillScope,
        ...(activeCwd ? { cwd: activeCwd } : {}),
      });
      onPluginUpserted?.(saved);
      setSkillName("");
      setSkillSlash("");
      setSkillDesc("");
      setSkillBody("");
      setAddModalMode(null);
      setTopTab("installed");
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : "Failed to save skill.");
    } finally {
      setStudioSaving(false);
    }
  };

  const buildMcpPayload = () => {
    if (mcpTransport === "json") {
      return {
        name: mcpName.trim() || "custom-mcp",
        transport: "stdio" as const,
        rawJson: mcpRawJson,
        scope: mcpScope,
        ...(activeCwd ? { cwd: activeCwd } : {}),
      };
    }
    if (mcpTransport === "http") {
      return {
        name: mcpName.trim(),
        transport: "http" as const,
        url: mcpUrl.trim(),
        scope: mcpScope,
        ...(activeCwd ? { cwd: activeCwd } : {}),
      };
    }
    const parsedArgs = mcpArgs
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    return {
      name: mcpName.trim(),
      transport: "stdio" as const,
      command: mcpCommand.trim(),
      args: parsedArgs,
      scope: mcpScope,
      ...(activeCwd ? { cwd: activeCwd } : {}),
    };
  };

  const handleTestVisualMcp = async () => {
    if (!client) return;
    if (studioProbe.testing) return studioProbe.cancel();
    if (!mcpTrusted) return;
    setStudioError(null);
    setMcpTestResult(null);
    const res = await studioProbe.run({ ...buildMcpPayload(), trusted: mcpTrusted });
    if (res) setMcpTestResult(res);
  };

  const handleSaveVisualMcp = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!client || studioSaving || studioProbe.testing || !mcpTrusted) return;
    setStudioSaving(true);
    setStudioError(null);
    try {
      const saved = await client.invoke("mcp.saveServer", { ...buildMcpPayload(), trusted: mcpTrusted });
      onPluginUpserted?.(saved);
      setMcpName("");
      setMcpRawJson("");
      setMcpTestResult(null);
      setAddModalMode(null);
      setTopTab("installed");
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : "Failed to save MCP server.");
    } finally {
      setStudioSaving(false);
    }
  };

  // Drill-down Plugin Detail Page (`/customizations/plugins/$pluginId`)
  if (selectedPlugin) {
    const canRemove = selectedPlugin.installed && selectedPlugin.source !== "builtin" && !selectedPlugin.skillReadOnly;
    return (
      <section
        aria-label={selectedPlugin.name}
        data-testid="plugin-detail"
        className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto bg-zenshi-card"
      >
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-6 sm:px-8 sm:py-8">
          <div>
            <button
              type="button"
              onClick={() => selectPlugin(null)}
              data-testid="plugin-detail-back"
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t("plugins.backToPlugins")}</span>
            </button>
          </div>

          {/* Detail Hero Header */}
          <div className="flex flex-col justify-between gap-4 px-2 sm:flex-row sm:items-center">
            <div className="flex min-w-0 items-center gap-4">
              <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl border border-zenshi-border bg-[var(--zenshi-fill-subtle)]">
                <CategoryGlyph category={selectedPlugin.category} className="h-7 w-7" />
              </div>
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="truncate text-xl font-medium text-zenshi-fg">
                    {selectedPlugin.name}
                  </h1>
                  <span className="font-mono text-xs tabular-nums text-zenshi-muted">
                    v{selectedPlugin.version}
                  </span>
                  {selectedPlugin.source === "builtin" ? (
                    <span className="rounded-md bg-[var(--zenshi-fill-subtle)] px-2 py-0.5 text-[11px] font-medium text-zenshi-muted">
                      {t("plugins.builtinBadge")}
                    </span>
                  ) : null}
                  {selectedPlugin.verifiedSignature ? (
                    <span className="inline-flex items-center gap-1 rounded-md bg-[var(--zenshi-success-soft)] px-2 py-0.5 text-[11px] font-medium text-zenshi-success">
                      <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                      <span>{t("plugins.verified")}</span>
                    </span>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-3 text-xs text-zenshi-muted">
                  <span>{selectedPlugin.author}</span>
                  <span className="font-mono">{selectedPlugin.id}</span>
                  {selectedPlugin.userCount ? (
                    <span className="inline-flex items-center gap-1 tabular-nums">
                      <Users className="h-3 w-3" aria-hidden="true" />
                      <span>{formatCompactUsers(selectedPlugin.userCount)}</span>
                    </span>
                  ) : null}
                </div>
              </div>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {selectedPlugin.installed && selectedPlugin.enabled && selectedPlugin.hasAuxPanel && onOpenInAuxPane ? (
                <button
                  type="button"
                  onClick={() => onOpenInAuxPane(selectedPlugin)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zenshi-border bg-zenshi-card px-3 text-xs font-medium text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                >
                  <PanelRight className="h-3.5 w-3.5 text-zenshi-fg-secondary" aria-hidden="true" />
                  <span>{t("plugins.openInAux")}</span>
                </button>
              ) : null}

              {selectedPlugin.installed ? (
                <>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={selectedPlugin.enabled}
                    disabled={pendingPluginIds?.has(selectedPlugin.id)}
                    aria-busy={pendingPluginIds?.has(selectedPlugin.id)}
                    aria-label={`Toggle ${selectedPlugin.name}`}
                    onClick={() => {
                      void onTogglePlugin(selectedPlugin.id, !selectedPlugin.enabled);
                    }}
                    className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full px-1 transition-colors duration-150 motion-reduce:transition-none ${
                      selectedPlugin.enabled
                        ? "bg-zenshi-fg"
                        : "bg-[var(--zenshi-switch-off-bg)]"
                    }`}
                  >
                    <span
                      className={`inline-block h-5 w-5 rounded-full bg-zenshi-bg transition-transform duration-150 motion-reduce:transition-none ${
                        selectedPlugin.enabled ? "translate-x-5" : "translate-x-0"
                      }`}
                    />
                  </button>

                  {canRemove && onUninstallPlugin ? (
                    <button
                      type="button"
                      disabled={pendingPluginIds?.has(selectedPlugin.id)}
                      onClick={() => {
                        void onUninstallPlugin(selectedPlugin.id).then(() => selectPlugin(null));
                      }}
                      className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zenshi-border px-3 text-xs font-medium text-zenshi-danger transition-colors duration-150 hover:bg-[var(--zenshi-danger-soft)] motion-reduce:transition-none"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t("plugins.uninstall")}</span>
                    </button>
                  ) : null}
                </>
              ) : (
                <button
                  type="button"
                  data-testid="plugin-detail-install"
                  disabled={pendingPluginIds?.has(selectedPlugin.id)}
                  onClick={() => startInstall(selectedPlugin)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md bg-zenshi-primary px-4 text-xs font-medium text-zenshi-primary-fg transition-opacity duration-150 hover:opacity-90 motion-reduce:transition-none"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t("plugins.install")}</span>
                </button>
              )}
            </div>
          </div>

          {/* Detail Tabs */}
          <div
            role="tablist"
            aria-label="Plugin detail sections"
            className="flex items-center gap-1 border-b border-zenshi-border px-2 pb-2"
          >
            {(
              [
                { id: "overview" as const, label: t("plugins.detailOverview") },
                ...(matchedSettingsPage
                  ? [
                      {
                        id: "settings" as const,
                        label: isZh ? "插件设置" : "Settings",
                      },
                    ]
                  : []),
                { id: "capabilities" as const, label: t("plugins.detailCapabilities") },
                { id: "permissions" as const, label: t("plugins.detailPermissions") },
                { id: "source" as const, label: t("plugins.sourceAndTest") },
              ]
            ).map((tab) => {
              const active = detailTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setDetailTab(tab.id)}
                  className={`inline-flex h-8 items-center rounded-md px-3 text-xs transition-colors duration-150 motion-reduce:transition-none ${
                    active
                      ? "bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                      : "text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* Tab Body */}
          {detailTab === "settings" && matchedSettingsPage && client && pluginSettings ? (
            <PluginSettingsPanel
              key={pluginSettingsEditorKey(pluginSettings.scope, matchedSettingsPage)}
              page={matchedSettingsPage}
              providers={pluginSettings.providers}
              client={client}
              isZh={isZh}
              onRefreshProviders={() => setSettingsRefreshSeq((n) => n + 1)}
            />
          ) : detailTab === "overview" ? (
            <div className="space-y-4 px-2">
              <p className="max-w-[68ch] text-[13px] leading-relaxed text-zenshi-fg">
                {resolveDesc(selectedPlugin)}
              </p>
              {selectedPlugin.capabilities && selectedPlugin.capabilities.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  {selectedPlugin.capabilities.map((cap) => (
                    <span
                      key={cap}
                      className="inline-flex items-center gap-1 rounded-md border border-zenshi-border bg-[var(--zenshi-fill-subtle)] px-2 py-1 font-mono text-xs text-zenshi-fg-secondary"
                    >
                      <Cpu className="h-3 w-3 text-zenshi-muted" aria-hidden="true" />
                      <span>{cap}</span>
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          ) : detailTab === "capabilities" ? (
            <div className="space-y-2 px-2">
              <div className="rounded-xl border border-zenshi-border bg-[var(--zenshi-fill-subtle)] px-4 py-3 text-xs">
                <div className="font-medium text-zenshi-fg">{selectedPlugin.category.toUpperCase()}</div>
                <p className="mt-1 max-w-[65ch] text-zenshi-fg-secondary">
                  {selectedPlugin.capabilities && selectedPlugin.capabilities.length > 0
                    ? selectedPlugin.capabilities.join(" · ")
                    : selectedPlugin.id}
                </p>
              </div>
            </div>
          ) : detailTab === "permissions" ? (
            <div className="space-y-2 px-2 text-xs">
              <div className="grid grid-cols-[120px_minmax(0,1fr)] gap-x-4 gap-y-2 rounded-xl border border-zenshi-border bg-[var(--zenshi-fill-subtle)] px-4 py-3">
                <span className="text-zenshi-muted">ID</span>
                <span className="font-mono text-zenshi-fg">{selectedPlugin.id}</span>
                <span className="text-zenshi-muted">{t("plugins.sourceLabel")}</span>
                <PluginSourcePath key={selectedPlugin.id} plugin={selectedPlugin} client={client} cwd={activeCwd} />
                <span className="text-zenshi-muted">Ed25519</span>
                <span className="text-zenshi-fg">
                  {selectedPlugin.verifiedSignature
                    ? t("plugins.verified")
                    : t("plugins.localUnverified")}
                </span>
              </div>
            </div>
          ) : (
            <div className="space-y-3 px-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="truncate font-mono text-zenshi-muted">
                  {detailSource?.path ?? selectedPlugin.id}
                </span>
                <div className="flex items-center gap-2">
                  {selectedPlugin.category === "mcp" && client ? (
                    <button
                      type="button"
                      data-testid="plugin-detail-test-mcp"
                      onClick={() => {
                        if (detailProbe.testing) return detailProbe.cancel();
                        void detailProbe.run({ pluginId: selectedPlugin.id, cwd: activeCwd, trusted: true })
                          .then((result) => { if (result) setDetailMcpResult(result); });
                      }}
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 text-xs text-zenshi-fg hover:bg-[var(--zenshi-hover)] disabled:opacity-45"
                    >
                      <Play className="h-3 w-3" aria-hidden="true" />
                      <span>
                        {detailProbe.testing ? (isZh ? "取消" : "Cancel") : (isZh ? "信任并测试" : "Trust & test")}
                      </span>
                    </button>
                  ) : null}

                  {detailSource?.editable && detailSource.skillEdit &&
                  detailSource.pluginId === selectedPlugin.id && detailSource.path === selectedPlugin.path &&
                  selectedPlugin.category === "skill" &&
                  client ? (
                    <button
                      type="button"
                      data-testid="plugin-detail-save-skill"
                      disabled={
                        detailSaving || detailSourceDraft === detailSource.sourceText
                      }
                      onClick={() => {
                        const edit = detailSource.skillEdit;
                        if (!edit || detailSaving) return;
                        const request = sourceRequest.current;
                        setDetailSaving(true);
                        setDetailError("");
                        void client
                          .invoke("plugins.saveSkill", {
                            edit, format: "source", scope: edit.scope,
                            name: selectedPlugin.name,
                            description: selectedPlugin.description,
                            body: detailSourceDraft,
                            ...(activeCwd ? { cwd: activeCwd } : {}),
                          })
                          .then((saved) => {
                            if (request !== sourceRequest.current) return;
                            onPluginUpserted?.(saved);
                            setDetailSource(null);
                            setSourceRefresh((seq) => seq + 1);
                          })
                          .catch((err) => {
                            if (request === sourceRequest.current) setDetailError(err instanceof Error ? err.message : (isZh ? "保存技能失败" : "Failed to save skill."));
                          })
                          .finally(() => setDetailSaving(false));
                      }}
                      className="inline-flex h-7 items-center gap-1 rounded-md bg-zenshi-primary px-2.5 text-xs font-medium text-zenshi-primary-fg disabled:opacity-45"
                    >
                      <Save className="h-3 w-3" aria-hidden="true" />
                      <span>{t("plugins.saveSkill")}</span>
                    </button>
                  ) : null}
                </div>
              </div>

              {detailMcpResult ? (
                <div className="space-y-2 rounded-xl border border-zenshi-border bg-[var(--zenshi-fill-subtle)] px-4 py-3">
                  <div
                    className={
                      detailMcpResult.ok
                        ? "font-medium text-zenshi-success"
                        : "font-medium text-zenshi-danger"
                    }
                  >
                    {mcpTestSummary(detailMcpResult, isZh)}
                  </div>
                  {detailMcpResult.tools.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {detailMcpResult.tools.map((toolItem) => (
                        <span
                          key={toolItem.name}
                          title={toolItem.description}
                          className="rounded-md border border-zenshi-border bg-zenshi-card px-2 py-0.5 font-mono text-[11px] text-zenshi-fg"
                        >
                          {toolItem.name}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {detailError ? <p role="alert" className="text-zenshi-danger">{detailError}</p> : null}
              {detailSource?.editable ? (
                <textarea
                  rows={14}
                  disabled={detailSaving}
                  value={detailSourceDraft}
                  onChange={(e) => setDetailSourceDraft(e.target.value)}
                  aria-label="Extension source editor"
                  className="w-full rounded-xl border border-zenshi-border-strong bg-zenshi-bg px-3.5 py-3 font-mono text-xs leading-relaxed text-zenshi-fg"
                />
              ) : (
                <pre className="max-h-96 overflow-auto rounded-xl border border-zenshi-border bg-[var(--zenshi-fill-subtle)] px-4 py-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-zenshi-fg">
                  {detailSource?.sourceText ?? selectedPlugin.description}
                </pre>
              )}
            </div>
          )}
        </div>
      </section>
    );
  }

  // `z1`-style borderless card (`customization-card`) with rich PluginCardMetadata strip
  const renderPluginCard = (
    item: PluginCatalogItem,
    mode: "browse" | "installed" | "dev-links",
    rankIndex?: number,
  ) => {
    const showSwitch = mode !== "browse" || item.installed;
    const sourceBadge = item.developmentLink
      ? "Dev Link"
      : item.packageName || item.installSpec?.sourceKind === "npm"
        ? "npm"
        : item.repository
          ? "GitHub"
          : item.source === "builtin"
            ? t("plugins.builtinBadge")
            : item.source === "registry"
              ? "Registry"
              : item.skillOrigin === "workspace-agents"
                ? (isZh ? "项目 · .agents" : "Project · .agents")
                : item.skillOrigin === "global-agents"
                  ? (isZh ? "全局 · .agents" : "Global · .agents")
                  : "Local";

    return (
      <div
        key={`${mode}-${item.id}`}
        data-testid="customization-card"
        data-card-name={item.name}
        className="group relative flex min-h-20 items-center justify-between gap-3 rounded-xl border border-transparent px-3 py-2.5 transition-colors duration-150 hover:border-zenshi-border hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
      >
        <button
          type="button"
          onClick={() => {
            setDetailTab("overview");
            selectPlugin(item.id);
          }}
          className="flex min-w-0 flex-1 items-start gap-3 py-0.5 text-left"
        >
          <div className="relative mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-zenshi-border bg-[var(--zenshi-fill-subtle)]">
            <PluginIconBadge item={item} className="h-4 w-4" />
            {rankIndex !== undefined ? (
              <span className="absolute -top-1.5 -left-1.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-zenshi-fg px-1 font-mono text-[11px] font-semibold tabular-nums text-zenshi-bg">
                {rankIndex + 1}
              </span>
            ) : null}
          </div>

          <div className="flex min-w-0 flex-1 flex-col gap-1 pr-1">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span className="max-w-full truncate text-[13px] font-medium text-zenshi-fg">
                {item.name}
              </span>

              {item.developmentLink ? (
                <span className="inline-flex items-center gap-1 rounded-md bg-[var(--zenshi-fill-muted)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-zenshi-fg">
                  <Link2 className="h-3 w-3" aria-hidden="true" />
                  <span>Dev Link</span>
                </span>
              ) : item.category === "skill" ? (
                <span className="rounded-md bg-[var(--zenshi-fill-subtle)] px-1.5 py-0.5 text-[11px] font-medium text-zenshi-muted">
                  Skill
                </span>
              ) : null}

              {item.verifiedSignature ? (
                <ShieldCheck
                  className="h-3.5 w-3.5 shrink-0 text-zenshi-success"
                  aria-label={t("plugins.verified")}
                />
              ) : item.installSource === "github-topic" ? (
                <span
                  data-testid="community-unreviewed-badge"
                  className="rounded-md bg-[var(--zenshi-warning-soft)] px-1.5 py-0.5 text-[11px] font-medium text-zenshi-warning"
                >
                  {isZh ? "社区 · 未审核" : "Community · Unreviewed"}
                </span>
              ) : mode === "browse" ? (
                <span className="rounded-md bg-[var(--zenshi-warning-soft)] px-1.5 py-0.5 text-[11px] font-medium text-zenshi-warning">
                  {isZh ? "未审核" : "Unverified"}
                </span>
              ) : null}

              {item.installed && !item.enabled ? (
                <span className="rounded-md bg-[var(--zenshi-fill-subtle)] px-1.5 py-0.5 text-[11px] font-medium text-zenshi-muted">
                  {t("plugins.disabledBadge")}
                </span>
              ) : null}

              {mode === "browse" && (item.likes ?? item.stars) !== undefined ? (
                <span className="inline-flex items-center gap-0.5 text-[11px] tabular-nums text-zenshi-muted">
                  <Star className="h-3 w-3" aria-hidden="true" />
                  <span>{formatCompactUsers(item.likes ?? item.stars ?? 0)}</span>
                </span>
              ) : null}
              {mode === "browse" && item.userCount ? (
                <span className="inline-flex items-center gap-0.5 text-[11px] tabular-nums text-zenshi-muted">
                  <Users className="h-3 w-3" aria-hidden="true" />
                  <span>{formatCompactUsers(item.userCount)}</span>
                </span>
              ) : null}
            </div>

            <div className="truncate text-xs text-zenshi-muted">{resolveDesc(item)}</div>

            {/* Structured PluginCardMetadata Row (Author · Source · Version · Capabilities) */}
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-zenshi-muted">
              <span className="truncate">{item.author}</span>
              <span>·</span>
              <span className="font-mono tabular-nums">v{item.version}</span>
              <span>·</span>
              <span className="rounded-md bg-[var(--zenshi-fill-subtle)] px-1.5 py-0.5 font-mono text-[11px] text-zenshi-fg-secondary">
                {sourceBadge}
              </span>
              {(item.capabilities ?? []).slice(0, 2).map((cap) => (
                <span
                  key={cap}
                  className="rounded-md border border-zenshi-border px-1.5 py-0.5 font-mono text-[11px] text-zenshi-muted"
                >
                  {cap}
                </span>
              ))}
            </div>
          </div>
        </button>

        <div className="relative z-10 flex shrink-0 items-center gap-1.5">
          {item.developmentLink && item.path && client ? (
            <button
              type="button"
              title={isZh ? "热重载开发链接目录" : "Hot-reload development link"}
              aria-label={`Reload ${item.name}`}
              onClick={() => {
                void client
                  .invoke("plugins.installRemote", {
                    sourceKind: "dev-link",
                    spec: item.path!,
                    kind:
                      item.category === "skill" || item.category === "mcp"
                        ? item.category
                        : "plugin",
                    trusted: true,
                    developmentLink: true,
                  })
                  .then((reloaded) => onPluginUpserted?.(reloaded));
              }}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-zenshi-border bg-zenshi-card text-zenshi-muted transition-colors duration-150 hover:text-zenshi-fg motion-reduce:transition-none"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ) : null}

          {showSwitch ? (
            <button
              type="button"
              role="switch"
              aria-checked={item.enabled}
              disabled={pendingPluginIds?.has(item.id)}
              aria-busy={pendingPluginIds?.has(item.id)}
              aria-label={`Toggle ${item.name}`}
              onClick={() => {
                void onTogglePlugin(item.id, !item.enabled);
              }}
              className={`relative inline-flex h-7 w-12 items-center rounded-full px-1 transition-colors duration-150 motion-reduce:transition-none ${
                item.enabled ? "bg-zenshi-fg" : "bg-[var(--zenshi-switch-off-bg)]"
              }`}
            >
              <span
                className={`inline-block h-5 w-5 rounded-full bg-zenshi-bg transition-transform duration-150 motion-reduce:transition-none ${
                  item.enabled ? "translate-x-5" : "translate-x-0"
                }`}
              />
            </button>
          ) : (
            <button
              type="button"
              disabled={pendingPluginIds?.has(item.id)}
              aria-label={`${t("plugins.install")} ${item.name}`}
              onClick={() => startInstall(item)}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-zenshi-border-strong bg-zenshi-card px-2.5 text-xs font-medium text-zenshi-fg transition-colors duration-150 hover:bg-zenshi-primary hover:text-zenshi-primary-fg motion-reduce:transition-none"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t("plugins.install")}</span>
            </button>
          )}
        </div>
      </div>
    );
  };

  const activeShelfMeta = categoryFilter
    ? shelfDefinitions.find((s) => s.id === categoryFilter)
    : null;
  const isFilteringBrowse = Boolean(
    normalizedQuery ||
      categoryFilter ||
      reviewFilter !== "all" ||
      marketplaceSort !== "default",
  );

  return (
    <section
      aria-label={t("plugins.title")}
      data-testid="plugins-panel"
      className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto bg-zenshi-card"
    >
      {/* Sticky Header (`sme`): Row 1 [Title + Segmented Pill] & Row 2 [Search + Filter / + Add ▾] */}
      <div className="sticky top-0 z-20 bg-zenshi-card">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 px-4 pt-7 pb-4 sm:px-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h1 className="select-none text-xl font-medium text-zenshi-fg sm:px-2">
              {t("plugins.title")}
            </h1>

            {/* Segmented Pill (`plugins-tabs`): [ 插件市场 | 已安装 | 开发链接 ] */}
            <nav
              aria-label={t("plugins.title")}
              data-testid="plugins-tabs"
              className="inline-flex h-9 select-none items-center gap-0.5 rounded-xl border border-zenshi-border bg-[var(--zenshi-fill-subtle)] px-1"
            >
              <button
                type="button"
                data-testid="plugins-tab-browse"
                aria-current={topTab === "browse" ? "page" : undefined}
                onClick={() => setTopTab("browse")}
                className={`inline-flex h-7 items-center justify-center rounded-md px-3 text-xs font-medium transition-colors duration-150 motion-reduce:transition-none ${
                  topTab === "browse"
                    ? "bg-zenshi-card text-zenshi-fg"
                    : "text-zenshi-fg-secondary hover:text-zenshi-fg"
                }`}
              >
                {t("plugins.marketplace")}
              </button>
              <button
                type="button"
                data-testid="plugins-tab-installed"
                aria-current={topTab === "installed" ? "page" : undefined}
                onClick={() => setTopTab("installed")}
                className={`inline-flex h-7 items-center justify-center rounded-md px-3 text-xs font-medium transition-colors duration-150 motion-reduce:transition-none ${
                  topTab === "installed"
                    ? "bg-zenshi-card text-zenshi-fg"
                    : "text-zenshi-fg-secondary hover:text-zenshi-fg"
                }`}
              >
                {t("plugins.installed")}
              </button>
              <button
                type="button"
                data-testid="plugins-tab-dev-links"
                aria-current={topTab === "dev-links" ? "page" : undefined}
                onClick={() => setTopTab("dev-links")}
                className={`inline-flex h-7 items-center justify-center gap-1 rounded-md px-3 text-xs font-medium transition-colors duration-150 motion-reduce:transition-none ${
                  topTab === "dev-links"
                    ? "bg-zenshi-card text-zenshi-fg"
                    : "text-zenshi-fg-secondary hover:text-zenshi-fg"
                }`}
              >
                <span>{isZh ? "开发链接" : "Dev Links"}</span>
                {devLinkedEntries.length > 0 ? (
                  <span className="rounded-md bg-[var(--zenshi-fill-muted)] px-1.5 font-mono text-[11px] tabular-nums text-zenshi-fg">
                    {devLinkedEntries.length}
                  </span>
                ) : null}
              </button>
            </nav>
          </div>

          {/* Search Bar + Right Contextual Control (`Filter` on Marketplace, `+ Add ▾` on Installed) */}
          <div className="flex items-center gap-2 sm:px-2">
            <div className="relative flex h-8 min-w-0 flex-1 items-center rounded-md border border-zenshi-border bg-[var(--zenshi-fill-subtle)]">
              <Search
                className="pointer-events-none ml-2.5 h-3.5 w-3.5 shrink-0 text-zenshi-muted"
                aria-hidden="true"
              />
              {activeShelfMeta && topTab === "browse" ? (
                <span className="ml-2 inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-zenshi-border bg-zenshi-card pl-2 pr-0.5 text-xs text-zenshi-fg">
                  <span>{activeShelfMeta.title}</span>
                  <button
                    type="button"
                    onClick={() => setCategoryFilter(null)}
                    aria-label={`${t("plugins.clearSearch")} ${activeShelfMeta.title}`}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zenshi-muted hover:text-zenshi-fg"
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                </span>
              ) : null}
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("plugins.filterPlaceholder")}
                aria-label="Filter plugins"
                data-testid="plugins-search-input"
                className="h-full min-w-0 flex-1 bg-transparent px-2.5 text-xs text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)]"
              />
              {query || (activeShelfMeta && topTab === "browse") ? (
                <button
                  type="button"
                  onClick={() => {
                    setQuery("");
                    setCategoryFilter(null);
                  }}
                  aria-label={t("plugins.clearSearch")}
                  className="mr-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zenshi-muted hover:text-zenshi-fg"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              ) : null}
            </div>

            {topTab === "browse" ? (
              <div className="flex items-center gap-1.5">
                {onSyncMarketplace ? (
                  <button
                    type="button"
                    data-testid="marketplace-sync-button"
                    disabled={marketplaceSyncing}
                    title={isZh ? "从 GitHub 插件市场同步最新索引" : "Sync latest registry index from GitHub"}
                    aria-label={isZh ? "同步插件市场" : "Sync marketplace"}
                    onClick={runMarketplaceSync}
                    className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-zenshi-border bg-[var(--zenshi-fill-subtle)] px-2.5 text-xs text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:opacity-50 motion-reduce:transition-none"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${marketplaceSyncing ? "animate-spin" : ""}`}
                      aria-hidden="true"
                    />
                    <span>{marketplaceStatus ?? (isZh ? "同步" : "Sync")}</span>
                  </button>
                ) : null}

              <div ref={filterMenuRef} className="relative">
                <button
                  type="button"
                  data-testid="marketplace-filter-button"
                  aria-label={t("plugins.categoryLabel")}
                  aria-expanded={filterMenuOpen}
                  title={t("plugins.categoryLabel")}
                  onClick={() => setFilterMenuOpen((v) => !v)}
                  className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border transition-colors duration-150 motion-reduce:transition-none ${
                    categoryFilter
                      ? "border-zenshi-border-strong bg-[var(--zenshi-fill-muted)] text-zenshi-fg"
                      : "border-zenshi-border bg-[var(--zenshi-fill-subtle)] text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                  }`}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                </button>

                {filterMenuOpen ? (
                  <div
                    role="menu"
                    data-testid="marketplace-filter-menu"
                    className="absolute top-full right-0 z-30 mt-1.5 w-56 rounded-xl border border-zenshi-border-strong bg-zenshi-card py-1.5 text-xs"
                    style={{ boxShadow: "var(--zenshi-shadow-md)" }}
                  >
                    <div className="px-3 py-1 text-[11px] font-medium text-zenshi-muted">
                      {isZh ? "审核状态" : "Review Status"}
                    </div>
                    <div className="flex items-center gap-1 px-2.5 pb-1.5">
                      {(
                        [
                          { id: "all", zh: "全部", en: "All" },
                          { id: "verified", zh: "已审核", en: "Verified" },
                          { id: "unverified", zh: "未审核", en: "Unverified" },
                        ] as const
                      ).map((rv) => (
                        <button
                          key={rv.id}
                          type="button"
                          data-testid={`marketplace-review-${rv.id}`}
                          onClick={() => setReviewFilter(rv.id)}
                          className={`h-7 flex-1 rounded-md px-1.5 text-[11px] font-medium transition-colors ${
                            reviewFilter === rv.id
                              ? "bg-[var(--zenshi-fill-muted)] text-zenshi-fg"
                              : "text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                          }`}
                        >
                          {isZh ? rv.zh : rv.en}
                        </button>
                      ))}
                    </div>

                    <div className="my-1 border-t border-zenshi-border" />
                    <div className="px-3 py-1 text-[11px] font-medium text-zenshi-muted">
                      {isZh ? "榜单排序" : "Leaderboard"}
                    </div>
                    {(
                      [
                        { id: "default", zh: "默认货架", en: "Featured Shelves", Icon: Blocks },
                        { id: "hot", zh: "最热榜", en: "Trending / Hot", Icon: Flame },
                        { id: "likes", zh: "点赞最多", en: "Most Liked", Icon: Heart },
                        { id: "users", zh: "使用人数最多", en: "Most Used", Icon: Users },
                      ] as const
                    ).map((opt) => {
                      const SortIcon = opt.Icon;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          role="menuitem"
                          data-testid={`marketplace-sort-${opt.id}`}
                          onClick={() => {
                            setMarketplaceSort(opt.id);
                            setFilterMenuOpen(false);
                          }}
                          className="flex h-8 w-full items-center justify-between px-3 text-left text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                        >
                          <span className="inline-flex items-center gap-2">
                            <SortIcon className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                            <span>{isZh ? opt.zh : opt.en}</span>
                          </span>
                          {marketplaceSort === opt.id ? (
                            <Check className="h-3.5 w-3.5 text-zenshi-primary" aria-hidden="true" />
                          ) : null}
                        </button>
                      );
                    })}

                    <div className="my-1 border-t border-zenshi-border" />
                    <div className="px-3 py-1 text-[11px] font-medium text-zenshi-muted">
                      {t("plugins.categoryLabel")}
                    </div>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setCategoryFilter(null);
                        setFilterMenuOpen(false);
                      }}
                      className="flex h-8 w-full items-center justify-between px-3 text-left text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                    >
                      <span>{t("plugins.allCategories")}</span>
                      {categoryFilter === null ? (
                        <Check className="h-3.5 w-3.5 text-zenshi-primary" aria-hidden="true" />
                      ) : null}
                    </button>
                    {shelfDefinitions.map((shelf) => (
                      <button
                        key={shelf.id}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setCategoryFilter(categoryFilter === shelf.id ? null : shelf.id);
                          setFilterMenuOpen(false);
                        }}
                        className="flex h-8 w-full items-center justify-between px-3 text-left text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                      >
                        <span className="truncate">{shelf.title}</span>
                        {categoryFilter === shelf.id ? (
                          <Check className="h-3.5 w-3.5 text-zenshi-primary" aria-hidden="true" />
                        ) : null}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
              </div>
            ) : null}

            {topTab !== "browse" ? (
              <div className="inline-flex h-8 shrink-0 items-center gap-0.5 rounded-md border border-zenshi-border bg-[var(--zenshi-fill-subtle)] p-0.5 text-xs">
                {(
                  [
                    { id: "all", zh: "全部", en: "All" },
                    { id: "enabled", zh: "已启用", en: "Enabled" },
                    { id: "disabled", zh: "已禁用", en: "Disabled" },
                  ] as const
                ).map((st) => (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => setInstalledStateFilter(st.id)}
                    className={`h-7 rounded-md px-2 text-[11px] font-medium transition-colors duration-150 motion-reduce:transition-none ${
                      installedStateFilter === st.id
                        ? "bg-zenshi-card text-zenshi-fg"
                        : "text-zenshi-muted hover:text-zenshi-fg"
                    }`}
                  >
                    {isZh ? st.zh : st.en}
                  </button>
                ))}
              </div>
            ) : null}

            {/* `+ 添加 ▾` (`customizations-add-button`) */}
            <div ref={addMenuRef} className="relative">
              <button
                type="button"
                data-testid="customizations-add-button"
                aria-expanded={addMenuOpen}
                onClick={() => setAddMenuOpen((v) => !v)}
                className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-zenshi-border bg-[var(--zenshi-fill-subtle)] px-2.5 text-xs font-medium text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t("plugins.addButton")}</span>
                <ChevronDown className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
              </button>

              {addMenuOpen ? (
                <div
                  role="menu"
                  data-testid="customizations-add-menu"
                  className="absolute top-full right-0 z-30 mt-1.5 w-56 rounded-xl border border-zenshi-border-strong bg-zenshi-card py-1.5 text-xs"
                  style={{ boxShadow: "var(--zenshi-shadow-md)" }}
                >
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="customizations-add-skill-item"
                    onClick={() => {
                      setAddMenuOpen(false);
                      resetInstallSource();
                      setStudioError(null);
                      setStudioInputMode(client ? "builder" : "path");
                      setAddModalMode("skill");
                    }}
                    className="flex h-8 w-full items-center gap-2 px-3 text-left text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                  >
                    <Upload className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                    <span>{t("plugins.addUploadSkill")}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="customizations-add-mcp-item"
                    onClick={() => {
                      setAddMenuOpen(false);
                      resetInstallSource();
                      setStudioError(null);
                      setMcpTestResult(null);
                      setStudioInputMode(client ? "builder" : "path");
                      setAddModalMode("mcp");
                    }}
                    className="flex h-8 w-full items-center gap-2 px-3 text-left text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                  >
                    <Plug className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                    <span>{t("plugins.addMcpServer")}</span>
                  </button>
                  <div className="my-1 border-t border-zenshi-border" />
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="customizations-add-plugin-item"
                    onClick={() => {
                      setAddMenuOpen(false);
                      resetInstallSource();
                      setStudioError(null);
                      setStudioInputMode("path");
                      setInstallSourceKind("github");
                      setAddModalMode("plugin");
                    }}
                    className="flex h-8 w-full items-center gap-2 px-3 text-left text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                  >
                    <GitBranch className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                    <span>{isZh ? "从 GitHub / npm 安装..." : "Install from GitHub / npm..."}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="customizations-add-devlink-item"
                    onClick={() => {
                      setAddMenuOpen(false);
                      resetInstallSource();
                      setStudioError(null);
                      setStudioInputMode("path");
                      setInstallSourceKind("dev-link");
                      setAddModalMode("plugin");
                    }}
                    className="flex h-8 w-full items-center gap-2 px-3 text-left text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                  >
                    <Link2 className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                    <span>{isZh ? "链接开发目录" : "Link Dev Directory"}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setAddMenuOpen(false);
                      resetInstallSource();
                      setStudioError(null);
                      setStudioInputMode("path");
                      setInstallSourceKind("local");
                      setAddModalMode("plugin");
                    }}
                    className="flex h-8 w-full items-center gap-2 px-3 text-left text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                  >
                    <FolderPlus className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                    <span>{t("plugins.addCreatePlugin")}</span>
                  </button>
                </div>
              ) : null}
            </div>
          </div>

          {/* Visual Extension Studio & Local Linker Drawer when triggered from `+ 添加 ▾` */}
          {addModalMode ? (
            <div
              data-testid="extension-studio-drawer"
              className="space-y-3 rounded-xl border border-zenshi-border-strong bg-[var(--zenshi-fill-subtle)] px-4 py-3.5 sm:mx-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium text-zenshi-fg">
                    {addModalMode === "skill"
                      ? t("plugins.addUploadSkill")
                      : addModalMode === "mcp"
                        ? t("plugins.addMcpServer")
                        : t("plugins.addCreatePlugin")}
                  </span>
                  {addModalMode !== "plugin" && client ? (
                    <div className="inline-flex items-center gap-0.5 rounded-lg border border-zenshi-border bg-[var(--zenshi-fill-subtle)] p-0.5">
                      <button
                        type="button"
                        aria-pressed={studioInputMode === "builder"}
                        onClick={() => setStudioInputMode("builder")}
                        className={`inline-flex h-6 items-center rounded-md px-2 text-[11px] transition-colors duration-150 motion-reduce:transition-none ${
                          studioInputMode === "builder"
                            ? "bg-zenshi-card font-medium text-zenshi-fg"
                            : "text-zenshi-muted hover:text-zenshi-fg"
                        }`}
                      >
                        {t("plugins.visualStudio")}
                      </button>
                      <button
                        type="button"
                        aria-pressed={studioInputMode === "path"}
                        onClick={() => setStudioInputMode("path")}
                        className={`inline-flex h-6 items-center rounded-md px-2 text-[11px] transition-colors duration-150 motion-reduce:transition-none ${
                          studioInputMode === "path"
                            ? "bg-zenshi-card font-medium text-zenshi-fg"
                            : "text-zenshi-muted hover:text-zenshi-fg"
                        }`}
                      >
                        {t("plugins.importFile")}
                      </button>
                    </div>
                  ) : null}
                </div>

                <button
                  type="button"
                  onClick={() => {
                    resetInstallSource();
                    setAddModalMode(null);
                  }}
                  aria-label={t("common.cancel")}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              {studioInputMode === "builder" && addModalMode === "skill" && client ? (
                <form
                  onSubmit={(e) => {
                    void handleSaveVisualSkill(e);
                  }}
                  className="space-y-2.5"
                >
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    <input
                      type="text"
                      required
                      value={skillName}
                      onChange={(e) => setSkillName(e.target.value)}
                      placeholder={t("plugins.skillNamePlaceholder")}
                      aria-label="Skill name"
                      className="h-8 rounded-md border border-zenshi-border-strong bg-zenshi-card px-2.5 font-mono text-xs text-zenshi-fg"
                    />
                    <input
                      type="text"
                      value={skillSlash}
                      onChange={(e) => setSkillSlash(e.target.value)}
                      placeholder={t("plugins.skillSlashPlaceholder")}
                      aria-label="Skill slash trigger"
                      className="h-8 rounded-md border border-zenshi-border-strong bg-zenshi-card px-2.5 font-mono text-xs text-zenshi-fg"
                    />
                    <StudioSelect<"global" | "workspace">
                      ariaLabel="Skill scope"
                      value={skillScope}
                      options={[
                        { value: "global", label: t("plugins.scopeGlobalSkill") },
                        { value: "workspace", label: t("plugins.scopeWorkspaceSkill") },
                      ]}
                      onChange={setSkillScope}
                      align="left"
                      className="w-full"
                    />
                  </div>
                  <input
                    type="text"
                    required
                    value={skillDesc}
                    onChange={(e) => setSkillDesc(e.target.value)}
                    placeholder={t("plugins.skillDescPlaceholder")}
                    aria-label="Skill description"
                    className="h-8 w-full rounded-md border border-zenshi-border-strong bg-zenshi-card px-2.5 text-xs text-zenshi-fg"
                  />
                  <textarea
                    rows={5}
                    value={skillBody}
                    onChange={(e) => setSkillBody(e.target.value)}
                    placeholder={t("plugins.skillBodyPlaceholder")}
                    aria-label="Skill markdown instructions"
                    className="w-full rounded-md border border-zenshi-border-strong bg-zenshi-card px-3 py-2 font-mono text-xs text-zenshi-fg"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="submit"
                      data-testid="skill-studio-save-btn"
                      disabled={studioSaving || !skillName.trim()}
                      className="inline-flex h-8 items-center gap-1.5 rounded-md bg-zenshi-primary px-3 text-xs font-medium text-zenshi-primary-fg disabled:opacity-45"
                    >
                      <Save className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t("plugins.createAndReload")}</span>
                    </button>
                  </div>
                </form>
              ) : studioInputMode === "builder" && addModalMode === "mcp" && client ? (
                <form
                  onSubmit={(e) => {
                    void handleSaveVisualMcp(e);
                  }}
                  onChange={(ev) => {
                    if (ev.target.getAttribute("type") !== "checkbox") {
                      studioProbe.cancel();
                      setMcpTestResult(null);
                      setMcpTrusted(false);
                    }
                  }}
                  data-privacy="sensitive"
                  className="space-y-2.5"
                >
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    <input
                      type="text"
                      required={mcpTransport !== "json"}
                      value={mcpName}
                      onChange={(e) => setMcpName(e.target.value)}
                      placeholder={t("plugins.mcpIdPlaceholder")}
                      aria-label="MCP server name"
                      className="h-8 rounded-md border border-zenshi-border-strong bg-zenshi-card px-2.5 font-mono text-xs text-zenshi-fg"
                    />
                    <StudioSelect<"stdio" | "http" | "json">
                      ariaLabel="MCP transport"
                      value={mcpTransport}
                      options={[
                        { value: "stdio", label: "Stdio" },
                        { value: "http", label: "Streamable HTTP" },
                        { value: "json", label: "JSON" },
                      ]}
                      onChange={setMcpTransport}
                      align="left"
                      className="w-full"
                    />
                    <StudioSelect<"global" | "workspace">
                      ariaLabel="MCP scope"
                      value={mcpScope}
                      options={[
                        { value: "global", label: t("plugins.scopeGlobal") },
                        { value: "workspace", label: t("plugins.scopeWorkspaceMcp") },
                      ]}
                      onChange={setMcpScope}
                      align="left"
                      className="w-full"
                    />
                  </div>

                  {mcpTransport === "stdio" ? (
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[160px_minmax(0,1fr)]">
                      <input
                        type="text"
                        required
                        value={mcpCommand}
                        onChange={(e) => setMcpCommand(e.target.value)}
                        placeholder="npx"
                        aria-label="MCP command"
                        className="h-8 rounded-md border border-zenshi-border-strong bg-zenshi-card px-2.5 font-mono text-xs text-zenshi-fg"
                      />
                      <input
                        type="text"
                        value={mcpArgs}
                        onChange={(e) => setMcpArgs(e.target.value)}
                        placeholder="-y @modelcontextprotocol/server-filesystem ."
                        aria-label="MCP arguments"
                        className="h-8 rounded-md border border-zenshi-border-strong bg-zenshi-card px-2.5 font-mono text-xs text-zenshi-fg"
                      />
                    </div>
                  ) : mcpTransport === "http" ? (
                    <input
                      type="url"
                      required
                      value={mcpUrl}
                      onChange={(e) => setMcpUrl(e.target.value)}
                      placeholder="https://mcp.context7.com/mcp"
                      aria-label="MCP HTTP URL"
                      className="h-8 w-full rounded-md border border-zenshi-border-strong bg-zenshi-card px-2.5 font-mono text-xs text-zenshi-fg"
                    />
                  ) : (
                    <textarea
                      rows={4}
                      required
                      value={mcpRawJson}
                      onChange={(e) => setMcpRawJson(e.target.value)}
                      placeholder={'{\n  "mcpServers": {\n    "my-server": { "command": "node", "args": ["server.js"] }\n  }\n}'}
                      aria-label="MCP JSON configuration"
                      className="w-full rounded-md border border-zenshi-border-strong bg-zenshi-card px-3 py-2 font-mono text-xs text-zenshi-fg"
                    />
                  )}

                  <label className="flex items-center gap-2 text-xs text-zenshi-fg-secondary">
                    <input type="checkbox" checked={mcpTrusted} onChange={(ev) => setMcpTrusted(ev.target.checked)} />
                    {isZh ? "我信任此服务器并允许连接或启动本地命令" : "I trust this server and allow connecting or starting its local command"}
                  </label>
                  {mcpTestResult ? (
                    <div className="space-y-1.5 rounded-md border border-zenshi-border bg-zenshi-card px-3 py-2 text-xs">
                      <div
                        className={
                          mcpTestResult.ok ? "text-zenshi-success" : "text-zenshi-danger"
                        }
                      >
                        {mcpTestSummary(mcpTestResult, isZh)}
                      </div>
                      {mcpTestResult.tools.length > 0 ? (
                        <div className="flex flex-wrap gap-1">
                          {mcpTestResult.tools.map((tl) => (
                            <span
                              key={tl.name}
                              className="rounded-md bg-[var(--zenshi-fill-subtle)] px-2 py-0.5 font-mono text-[11px] text-zenshi-fg"
                            >
                              {tl.name}
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  <div className="flex flex-wrap justify-between gap-2">
                    <button
                      type="button"
                      data-testid="mcp-studio-test-btn"
                      disabled={!studioProbe.testing && !mcpTrusted}
                      onClick={() => {
                        void handleTestVisualMcp();
                      }}
                      className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zenshi-border bg-zenshi-card px-3 text-xs text-zenshi-fg hover:bg-[var(--zenshi-hover)] disabled:opacity-45"
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {studioProbe.testing ? (isZh ? "取消" : "Cancel") : t("aux.testMcpConnection")}
                      </span>
                    </button>
                    <button
                      type="submit"
                      data-testid="mcp-studio-save-btn"
                      disabled={studioSaving || studioProbe.testing || !mcpTrusted}
                      className="inline-flex h-8 items-center gap-1.5 rounded-md bg-zenshi-primary px-3 text-xs font-medium text-zenshi-primary-fg disabled:opacity-45"
                    >
                      <Save className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t("plugins.saveMcp")}</span>
                    </button>
                  </div>
                </form>
              ) : (
                <form
                  onSubmit={(e) => {
                    void handleMultiSourceInstall(e);
                  }}
                  className="space-y-2.5"
                >
                  {/* 4-Source Switcher: GitHub / npm / Local / Dev Link */}
                  <div className="inline-flex flex-wrap items-center gap-0.5 rounded-lg border border-zenshi-border bg-[var(--zenshi-fill-subtle)] p-0.5">
                    {(
                      [
                        { id: "github", label: "GitHub", Icon: GitBranch },
                        { id: "npm", label: "npm", Icon: Package },
                        {
                          id: "dev-link",
                          label: isZh ? "开发链接" : "Dev Link",
                          Icon: Link2,
                        },
                        {
                          id: "local",
                          label: isZh ? "导入本地目录" : "Local Copy",
                          Icon: FolderOpen,
                        },
                      ] as const
                    ).map((src) => {
                      const SrcIcon = src.Icon;
                      const active = installSourceKind === src.id;
                      return (
                        <button
                          key={src.id}
                          type="button"
                          onClick={() => {
                            if (!active) resetInstallSource();
                            setInstallSourceKind(src.id);
                            setStudioError(null);
                          }}
                          className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs transition-colors duration-150 motion-reduce:transition-none ${
                            active
                              ? "bg-zenshi-card font-medium text-zenshi-fg"
                              : "text-zenshi-fg-secondary hover:text-zenshi-fg"
                          }`}
                        >
                          <SrcIcon className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{src.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  {installSourceKind === "github" || installSourceKind === "npm" ? (
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={remoteSpec}
                          onChange={(e) => {
                            resetInstallSource();
                            setRemoteSpec(e.target.value);
                          }}
                          placeholder={
                            installSourceKind === "github"
                              ? "github:owner/repo  or  owner/repo  or  https://github.com/owner/repo"
                              : "npm:pkg@1.0.0  or  @scope/zenshi-plugin@1.0.0"
                          }
                          aria-label={
                            installSourceKind === "github"
                              ? "GitHub repository URL"
                              : "npm package spec"
                          }
                          className="h-8 min-w-52 flex-1 rounded-md border border-zenshi-border-strong bg-zenshi-card px-2.5 font-mono text-xs text-zenshi-fg"
                          autoFocus
                        />
                        <button
                          type="submit"
                          disabled={studioSaving || !remoteSpec.trim()}
                          className="inline-flex h-8 items-center gap-1.5 rounded-md bg-zenshi-primary px-3 text-xs font-medium text-zenshi-primary-fg disabled:opacity-45"
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>
                            {studioSaving
                              ? isZh
                                ? "正在安装..."
                                : "Installing..."
                              : t("plugins.install")}
                          </span>
                        </button>
                      </div>

                      <label className="flex cursor-pointer items-center gap-2 text-xs text-zenshi-fg-secondary">
                        <input
                          type="checkbox"
                          checked={trustConfirmed}
                          onChange={(e) => setTrustConfirmed(e.target.checked)}
                          className="h-3.5 w-3.5 rounded-md border-zenshi-border-strong"
                        />
                        <span>
                          {installSourceKind === "npm"
                            ? isZh
                              ? "我信任此 npm 包源码（默认启用 --ignore-scripts 禁用安装钩子）"
                              : "I trust this npm package (--ignore-scripts enforced)"
                            : isZh
                              ? "我信任此 GitHub 仓库源码并允许加载到本地扩展沙箱"
                              : "I trust this GitHub repository and allow loading it locally"}
                        </span>
                      </label>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={localPath}
                        onChange={(e) => setLocalPath(e.target.value)}
                        placeholder={
                          installSourceKind === "dev-link"
                            ? "D:/dev/my-zenshi-plugin (live hot-reload without copying)"
                            : addModalMode === "skill"
                              ? "D:/workspace/.zenshi/skills/my-skill"
                              : addModalMode === "mcp"
                                ? "D:/workspace/.zenshi/mcp.json"
                                : "D:/path/to/local-plugin"
                        }
                        aria-label="Local customization path"
                        className="h-8 min-w-52 flex-1 rounded-md border border-zenshi-border-strong bg-zenshi-card px-2.5 font-mono text-xs text-zenshi-fg"
                        autoFocus
                      />
                      {client ? (
                        <button
                          type="button"
                          onClick={() => {
                            void handleBrowsePath(addModalMode);
                          }}
                          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zenshi-border bg-zenshi-card px-2.5 text-xs text-zenshi-fg hover:bg-[var(--zenshi-hover)]"
                        >
                          <FolderOpen className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                          <span>{t("plugins.browse")}</span>
                        </button>
                      ) : null}
                      <button
                        type="submit"
                        disabled={studioSaving || !localPath.trim()}
                        className="inline-flex h-8 items-center rounded-md bg-zenshi-primary px-3 text-xs font-medium text-zenshi-primary-fg disabled:opacity-45"
                      >
                        {installSourceKind === "dev-link"
                          ? isZh
                            ? "挂载开发链接"
                            : "Mount Dev Link"
                          : t("plugins.linkAction")}
                      </button>
                    </div>
                  )}
                </form>
              )}

              {studioError ? (
                <div className="text-xs text-zenshi-danger">{studioError}</div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      {/* Main Content Area */}
      <div className="mx-auto w-full max-w-4xl px-4 pt-2 pb-16 sm:px-8">
        {topTab === "browse" ? (
          /* TAB 1: Marketplace (`插件市场`) — Quick Leaderboard & Review Strip + Curated Shelves or Ranked Grid */
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 px-1">
              <div className="inline-flex flex-wrap items-center gap-1" data-testid="marketplace-sort-bar">
                {(
                  [
                    { id: "default", zh: "全部货架", en: "Shelves", Icon: Blocks },
                    { id: "hot", zh: "最热榜", en: "Trending", Icon: Flame },
                    { id: "likes", zh: "点赞最多", en: "Most Liked", Icon: Heart },
                    { id: "users", zh: "使用人数最多", en: "Most Used", Icon: Users },
                  ] as const
                ).map((s) => {
                  const SIcon = s.Icon;
                  const active = marketplaceSort === s.id;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setMarketplaceSort(s.id)}
                      className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs transition-colors duration-150 motion-reduce:transition-none ${
                        active
                          ? "bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                          : "text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                      }`}
                    >
                      <SIcon className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{isZh ? s.zh : s.en}</span>
                    </button>
                  );
                })}
              </div>

              <div className="inline-flex items-center gap-0.5 rounded-md border border-zenshi-border bg-[var(--zenshi-fill-subtle)] p-0.5 text-xs">
                {(
                  [
                    { id: "all", zh: "全部", en: "All" },
                    { id: "verified", zh: "已审核", en: "Verified" },
                    { id: "unverified", zh: "未审核", en: "Unverified" },
                  ] as const
                ).map((rv) => (
                  <button
                    key={rv.id}
                    type="button"
                    onClick={() => setReviewFilter(rv.id)}
                    className={`h-6 rounded-md px-2 text-[11px] font-medium transition-colors duration-150 motion-reduce:transition-none ${
                      reviewFilter === rv.id
                        ? "bg-zenshi-card text-zenshi-fg"
                        : "text-zenshi-muted hover:text-zenshi-fg"
                    }`}
                  >
                    {isZh ? rv.zh : rv.en}
                  </button>
                ))}
              </div>
            </div>

          {marketplaceError && !isFilteringBrowse && plugins.some((p) => p.shelf === "community" || p.installSource === "github-topic") ? (
            <div
              data-testid="marketplace-sync-error"
              role="status"
              className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zenshi-border bg-[var(--zenshi-fill-subtle)] px-4 py-2.5 text-xs text-zenshi-muted"
            >
              <span>
                {isZh
                  ? `市场同步失败，当前显示缓存数据：${marketplaceError}`
                  : `Marketplace sync failed (showing cached data): ${marketplaceError}`}
              </span>
              {onSyncMarketplace ? (
                <button
                  type="button"
                  disabled={marketplaceSyncing}
                  onClick={runMarketplaceSync}
                  className="rounded-md px-2 py-0.5 text-[11px] font-medium text-zenshi-fg outline-none transition-colors hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] disabled:opacity-50"
                >
                  {isZh ? "重试" : "Retry"}
                </button>
              ) : null}
            </div>
          ) : null}

          {isFilteringBrowse ? (
            marketplaceEntries.length === 0 ? (
              <div className="px-3 py-12 text-[13px] text-zenshi-muted">
                {t("plugins.empty")}
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {marketplaceEntries.map((item, idx) =>
                  renderPluginCard(item, "browse", marketplaceSort !== "default" ? idx : undefined),
                )}
              </div>
            )
          ) : (
            <div className="flex flex-col gap-8">
              {shelfDefinitions.map((shelf) => {
                const shelfItems = marketplaceEntries.filter((i) => i.shelf === shelf.id);
                if (shelfItems.length === 0 && shelf.id !== "community") return null;
                return (
                  <div key={shelf.id} className="flex flex-col gap-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 px-2">
                      <h2 className="text-sm font-medium text-zenshi-fg">{shelf.title}</h2>
                      {shelf.id === "community" ? (
                        <span className="max-w-[65ch] text-[11px] text-zenshi-muted">
                          {isZh
                            ? "给 GitHub 仓库打上 zenshi-plugin 标签即可自动发现"
                            : "Tag any GitHub repo with zenshi-plugin for automatic discovery"}
                        </span>
                      ) : null}
                    </div>
                    {shelfItems.length === 0 && shelf.id === "community" ? (
                      <div className="flex flex-col gap-1.5 rounded-xl border border-zenshi-border bg-[var(--zenshi-fill-subtle)] px-4 py-3 text-xs text-zenshi-muted">
                        {marketplaceError ? (
                          <div
                            data-testid="community-discovery-error"
                            className="flex flex-wrap items-center justify-between gap-2 text-zenshi-muted"
                          >
                            <span>
                              {isZh
                                ? `社区自动发现失败：${marketplaceError}`
                                : `Community auto-discovery failed: ${marketplaceError}`}
                            </span>
                            {onSyncMarketplace ? (
                              <button
                                type="button"
                                disabled={marketplaceSyncing}
                                onClick={runMarketplaceSync}
                                className="rounded-md px-2 py-0.5 text-[11px] font-medium text-zenshi-fg outline-none transition-colors hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] disabled:opacity-50"
                              >
                                {isZh ? "重试" : "Retry"}
                              </button>
                            ) : null}
                          </div>
                        ) : (
                          <p className="max-w-[65ch]">
                            {isZh
                              ? "暂未发现标记 zenshi-plugin topic 的公开仓库。作者只需给仓库添加该标签，或点击右上角「+ 添加」直接输入 owner/repo、github:owner/repo、npm:包名 安装。"
                              : "No public repositories tagged zenshi-plugin discovered yet. Authors can add the topic, or install any repo directly via owner/repo, github:owner/repo, or npm:package."}
                          </p>
                        )}
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {shelfItems.map((item) => renderPluginCard(item, "browse"))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          </div>
        ) : topTab === "dev-links" ? (
          /* TAB 3: Development Links (`开发链接`) — Zero-Copy Live Hot-Reload Extensions */
          <div data-testid="customizations-dev-links" className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zenshi-border bg-[var(--zenshi-fill-subtle)] px-4 py-3 text-xs">
              <div className="min-w-0">
                <div className="font-medium text-zenshi-fg">
                  {isZh ? "本地开发链接 (Live Dev Links)" : "Live Development Links"}
                </div>
                <div className="mt-0.5 text-zenshi-muted">
                  {isZh
                    ? "直接链接本地源码目录。修改插件清单、TS/JS 或 SKILL.md 后可刷新加载。"
                    : "Zero-copy links to local extension source folders with one-click hot reload."}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setStudioError(null);
                  resetInstallSource();
                  setStudioInputMode("path");
                  setInstallSourceKind("dev-link");
                  setAddModalMode("plugin");
                }}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md bg-zenshi-primary px-3 text-xs font-medium text-zenshi-primary-fg"
              >
                <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{isZh ? "挂载开发目录" : "Link Directory"}</span>
              </button>
            </div>

            {devLinkedEntries.length === 0 ? (
              <div className="px-3 py-10 text-center text-xs text-zenshi-muted">
                {isZh
                  ? "暂未挂载任何开发链接目录。点击右上角「挂载开发目录」即可绑定您正在编写的插件或 Skill。"
                  : "No development directories linked yet."}
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {devLinkedEntries.map((item) => renderPluginCard(item, "dev-links"))}
              </div>
            )}
          </div>
        ) : (
          /* TAB 2: Installed (`已安装`) — Unified Stacked Sections (`插件` / `Skill 与规则` / `自定义智能体` / `MCP 服务器`) */
          <div data-testid="customizations-installed" className="flex flex-col gap-8">
            {/* Section 1: Installed Plugins */}
            <div data-testid="customizations-installed-plugins" className="flex flex-col gap-2.5">
              <div className="flex items-center gap-2 px-2">
                <h2 className="text-sm font-medium text-zenshi-fg">{t("plugins.catPlugin")}</h2>
                <span className="font-mono text-xs tabular-nums text-zenshi-muted">
                  {installedGroups.plugins.length}
                </span>
              </div>
              {installedGroups.plugins.length === 0 ? (
                <div className="flex flex-col items-start gap-2.5 rounded-xl border border-zenshi-border bg-[var(--zenshi-fill-subtle)] px-4 py-4">
                  <p className="max-w-[58ch] text-xs text-zenshi-muted">
                    {t("plugins.marketplaceInvite")}
                  </p>
                  <button
                    type="button"
                    data-testid="marketplace-invitation"
                    onClick={() => setTopTab("browse")}
                    className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zenshi-border-strong bg-zenshi-card px-3 text-xs font-medium text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                  >
                    <Blocks className="h-3.5 w-3.5 text-zenshi-fg-secondary" aria-hidden="true" />
                    <span>{t("plugins.browseMarketplace")}</span>
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {installedGroups.plugins.map((item) => renderPluginCard(item, "installed"))}
                </div>
              )}
            </div>

            {/* Section 2: Skills & Rules */}
            <div className="flex flex-col gap-2.5">
              <div className="flex items-center gap-2 px-2">
                <h2 className="text-sm font-medium text-zenshi-fg">{t("plugins.skills")}</h2>
                <span className="font-mono text-xs tabular-nums text-zenshi-muted">
                  {installedGroups.skills.length}
                </span>
              </div>
              {installedGroups.skills.length === 0 ? (
                <div className="px-2 text-xs text-zenshi-muted">{t("plugins.empty")}</div>
              ) : (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {installedGroups.skills.map((item) => renderPluginCard(item, "installed"))}
                </div>
              )}
            </div>

            {/* Section 3: Custom Agents */}
            <div className="flex flex-col gap-2.5">
              <div className="flex items-center gap-2 px-2">
                <h2 className="text-sm font-medium text-zenshi-fg">{t("plugins.catAgent")}</h2>
                <span className="font-mono text-xs tabular-nums text-zenshi-muted">
                  {installedGroups.agents.length}
                </span>
              </div>
              {installedGroups.agents.length === 0 ? (
                <div className="px-2 text-xs text-zenshi-muted">{t("plugins.empty")}</div>
              ) : (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {installedGroups.agents.map((item) => renderPluginCard(item, "installed"))}
                </div>
              )}
            </div>

            {/* Section 4: MCP Servers */}
            <div className="flex flex-col gap-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 px-2">
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-medium text-zenshi-fg">{t("plugins.catMcp")}</h2>
                  <span className="font-mono text-xs tabular-nums text-zenshi-muted">
                    {installedGroups.mcp.length}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  {onOpenMcpSettings ? (
                    <button
                      type="button"
                      data-testid="plugins-open-mcp-settings-btn"
                      onClick={onOpenMcpSettings}
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-zenshi-border px-2 text-xs text-zenshi-fg-secondary outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {isZh ? "在设置中管理 → MCP 服务器" : "Manage in Settings → MCP Servers"}
                      </span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => {
                      setStudioError(null);
                      setMcpTestResult(null);
                      resetInstallSource();
                      setStudioInputMode(client ? "builder" : "path");
                      setAddModalMode("mcp");
                    }}
                    className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-zenshi-fg-secondary outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t("plugins.addMcpServer")}</span>
                  </button>
                </div>
              </div>
              {installedGroups.mcp.length === 0 ? (
                <div className="px-2 text-xs text-zenshi-muted">{t("plugins.empty")}</div>
              ) : (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {installedGroups.mcp.map((item) => renderPluginCard(item, "installed"))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
