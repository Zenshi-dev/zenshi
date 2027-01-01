import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  FileJson,
  Globe,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Terminal,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import type {
  McpConnectionTestResult,
  PluginCatalogItem,
} from "../../../shared/contracts.js";
import type { ZenshiDesktopClient } from "../../lib/client.js";
import { useI18n } from "../../lib/i18n.js";

export interface McpSettingsTabProps {
  readonly client?: ZenshiDesktopClient;
  readonly activeCwd?: string;
  readonly initialServers?: readonly PluginCatalogItem[];
  readonly onOpenPermissionsMcp?: () => void;
  readonly onNotify?: (message: string) => void;
}

type McpScopeFilter = "all" | "global" | "project";
type McpEditorMode = "http" | "stdio" | "json";

interface McpEditorState {
  readonly open: boolean;
  readonly mode: "create" | "edit";
  readonly inputMode: McpEditorMode;
  readonly name: string;
  readonly url: string;
  readonly headersText: string;
  readonly command: string;
  readonly argsText: string;
  readonly envText: string;
  readonly rawJson: string;
  readonly scope: "global" | "workspace";
}

function getServerScope(item: PluginCatalogItem): "global" | "project" {
  if (
    item.author === "workspace" ||
    item.id.includes("workspace") ||
    (item.path ? /[\\/]\.zenshi[\\/]mcp\.json$/i.test(item.path) : false)
  ) {
    return "project";
  }
  return "global";
}

function getServerTransport(
  item: PluginCatalogItem,
  spec?: Readonly<Record<string, unknown>>,
): "http" | "stdio" {
  if (spec && typeof spec["url"] === "string" && spec["url"].trim()) {
    return "http";
  }
  if (/streamable\s*http|https?:\/\//i.test(item.description)) {
    return "http";
  }
  return "stdio";
}

function getServerDisplayName(item: PluginCatalogItem): string {
  return item.name.replace(/^MCP:\s*/i, "").trim() || item.name;
}

function getServerEndpointPreview(
  item: PluginCatalogItem,
  spec?: Readonly<Record<string, unknown>>,
): string {
  if (spec) {
    if (typeof spec["url"] === "string" && spec["url"].trim()) {
      return spec["url"].trim();
    }
    if (typeof spec["command"] === "string" && spec["command"].trim()) {
      const args = Array.isArray(spec["args"])
        ? (spec["args"] as unknown[]).map((v) => String(v)).join(" ")
        : "";
      return args ? `${spec["command"].trim()} ${args}` : spec["command"].trim();
    }
  }
  const parenMatch = /\(([^)]+)\)/.exec(item.description);
  if (parenMatch?.[1]) return parenMatch[1];
  return item.description;
}

function parseKeyValueOrJsonMap(
  raw: string,
  separator: ":" | "=",
): Record<string, string> | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith("{")) {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Expected a JSON object of string key-value pairs.");
    }
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (k.trim()) out[k.trim()] = String(v ?? "");
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
  const out: Record<string, string> = {};
  for (const line of trimmed.split(/\r?\n/)) {
    const clean = line.trim();
    if (!clean) continue;
    const idx = clean.indexOf(separator);
    if (idx <= 0) continue;
    const key = clean.slice(0, idx).trim();
    const val = clean.slice(idx + 1).trim();
    if (key) out[key] = val;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function McpSettingsTab({
  client,
  activeCwd,
  initialServers,
  onOpenPermissionsMcp,
  onNotify,
}: McpSettingsTabProps) {
  const { locale } = useI18n();
  const isZh = locale.startsWith("zh");

  const [servers, setServers] = useState<readonly PluginCatalogItem[]>(
    () => initialServers ?? [],
  );
  const [loading, setLoading] = useState(false);
  const [scopeFilter, setScopeFilter] = useState<McpScopeFilter>("all");
  const [search, setSearch] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResultsById, setTestResultsById] = useState<
    Readonly<Record<string, McpConnectionTestResult>>
  >({});
  const [specsById, setSpecsById] = useState<
    Readonly<Record<string, Readonly<Record<string, unknown>>>>
  >({});
  const [expandedToolsId, setExpandedToolsId] = useState<string | null>(null);

  const [editor, setEditor] = useState<McpEditorState>({
    open: false,
    mode: "create",
    inputMode: "http",
    name: "",
    url: "",
    headersText: "",
    command: "npx",
    argsText: "",
    envText: "",
    rawJson: "",
    scope: "global",
  });
  const [editorError, setEditorError] = useState<string | null>(null);
  const [editorSaving, setEditorSaving] = useState(false);
  const [editorTesting, setEditorTesting] = useState(false);
  const [editorTestResult, setEditorTestResult] =
    useState<McpConnectionTestResult | null>(null);

  const refreshServers = useCallback(async () => {
    if (!client) return;
    setLoading(true);
    try {
      const list = await client.invoke("plugins.list", {});
      setServers(list.filter((item) => item.category === "mcp"));
    } catch {
      // Keep existing list on offline preview failures
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    void refreshServers();
  }, [refreshServers]);

  useEffect(() => {
    if (!client && initialServers) {
      setServers(initialServers);
    }
  }, [client, initialServers]);

  const counts = useMemo(() => {
    let global = 0;
    let project = 0;
    for (const srv of servers) {
      if (getServerScope(srv) === "project") project += 1;
      else global += 1;
    }
    return { all: servers.length, global, project };
  }, [servers]);

  const filteredServers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return servers.filter((srv) => {
      const scope = getServerScope(srv);
      if (scopeFilter !== "all" && scope !== scopeFilter) return false;
      if (!q) return true;
      const spec = specsById[srv.id];
      const preview = getServerEndpointPreview(srv, spec);
      return `${srv.name} ${srv.description} ${preview} ${scope}`
        .toLowerCase()
        .includes(q);
    });
  }, [scopeFilter, search, servers, specsById]);

  const handleOpenMcpJson = async () => {
    if (!client) {
      onNotify?.(
        isZh
          ? "当前为离线预览，无法打开 mcp.json"
          : "Cannot open mcp.json in offline preview",
      );
      return;
    }
    const existingPath = servers.find((s) => Boolean(s.path))?.path;
    const targetPath = existingPath ?? (activeCwd ? `${activeCwd}/.zenshi/mcp.json` : "");
    if (!targetPath) {
      onNotify?.(
        isZh
          ? "请先添加一个 MCP 服务器以生成 mcp.json"
          : "Add an MCP server first to create mcp.json",
      );
      return;
    }
    try {
      await client.invoke("shell.openPath", {
        filePath: targetPath,
        ...(activeCwd ? { cwd: activeCwd } : {}),
      });
    } catch {
      onNotify?.(
        isZh
          ? "未能直接打开 mcp.json，请检查文件是否已创建"
          : "Could not open mcp.json; ensure it has been created",
      );
    }
  };

  const handleToggleServer = async (item: PluginCatalogItem) => {
    if (!client) return;
    setBusyId(item.id);
    try {
      const updated = await client.invoke("plugins.toggle", {
        id: item.id,
        enabled: !item.enabled,
      });
      setServers((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      onNotify?.(
        updated.enabled
          ? isZh
            ? `已启用 ${getServerDisplayName(updated)}`
            : `Enabled ${getServerDisplayName(updated)}`
          : isZh
            ? `已停用 ${getServerDisplayName(updated)}`
            : `Disabled ${getServerDisplayName(updated)}`,
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleTestServer = async (item: PluginCatalogItem) => {
    if (!client || testingId === item.id) return;
    setTestingId(item.id);
    try {
      const res = await client.invoke("mcp.testServer", {
        pluginId: item.id,
        ...(activeCwd ? { cwd: activeCwd } : {}),
      });
      setTestResultsById((prev) => ({ ...prev, [item.id]: res }));
      if (res.ok) {
        onNotify?.(
          isZh
            ? `${res.serverName} 连接成功（发现 ${res.tools.length} 个工具）`
            : `${res.serverName} connected (${res.tools.length} tools)`,
        );
      } else {
        onNotify?.(
          isZh
            ? `${getServerDisplayName(item)} 测试失败：${res.error ?? "未知错误"}`
            : `${getServerDisplayName(item)} failed: ${res.error ?? "Unknown error"}`,
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setTestResultsById((prev) => ({
        ...prev,
        [item.id]: {
          ok: false,
          serverName: getServerDisplayName(item),
          latencyMs: 0,
          tools: [],
          error: msg,
        },
      }));
    } finally {
      setTestingId(null);
    }
  };

  const handleDeleteServer = async (item: PluginCatalogItem) => {
    if (!client) return;
    setBusyId(item.id);
    try {
      await client.invoke("plugins.uninstall", { id: item.id });
      setServers((prev) => prev.filter((s) => s.id !== item.id));
      onNotify?.(
        isZh
          ? `已删除 MCP 服务器 ${getServerDisplayName(item)}`
          : `Removed MCP server ${getServerDisplayName(item)}`,
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleOpenCreate = () => {
    setEditorError(null);
    setEditorTestResult(null);
    setEditor({
      open: true,
      mode: "create",
      inputMode: "http",
      name: "",
      url: "",
      headersText: "",
      command: "npx",
      argsText: "",
      envText: "",
      rawJson: "",
      scope: "global",
    });
  };

  const handleOpenEdit = async (item: PluginCatalogItem) => {
    setEditorError(null);
    setEditorTestResult(null);
    let spec: Readonly<Record<string, unknown>> | undefined = specsById[item.id];
    let serverName = getServerDisplayName(item);
    if (client && !spec) {
      try {
        const snap = await client.invoke("plugins.readExtensionSource", {
          id: item.id,
          ...(activeCwd ? { cwd: activeCwd } : {}),
        });
        if (snap.mcpServerSpec) {
          spec = snap.mcpServerSpec;
          setSpecsById((prev) => ({ ...prev, [item.id]: snap.mcpServerSpec! }));
        }
        if (snap.mcpServerName) serverName = snap.mcpServerName;
      } catch {
        // Fallback to card metadata
      }
    }
    const transport = getServerTransport(item, spec);
    const scope = getServerScope(item) === "project" ? "workspace" : "global";
    const headersObj =
      spec && typeof spec["headers"] === "object" && spec["headers"] !== null
        ? (spec["headers"] as Record<string, unknown>)
        : undefined;
    const envObj =
      spec && typeof spec["env"] === "object" && spec["env"] !== null
        ? (spec["env"] as Record<string, unknown>)
        : undefined;
    const argsList = Array.isArray(spec?.["args"])
      ? (spec!["args"] as unknown[]).map((v) => String(v)).join(" ")
      : "";

    setEditor({
      open: true,
      mode: "edit",
      inputMode: transport,
      name: serverName,
      url: typeof spec?.["url"] === "string" ? spec["url"] : "",
      headersText: headersObj ? JSON.stringify(headersObj, null, 2) : "",
      command: typeof spec?.["command"] === "string" ? spec["command"] : "npx",
      argsText: argsList,
      envText: envObj
        ? Object.entries(envObj)
            .map(([k, v]) => `${k}=${String(v ?? "")}`)
            .join("\n")
        : "",
      rawJson: spec
        ? JSON.stringify({ mcpServers: { [serverName]: spec } }, null, 2)
        : "",
      scope,
    });
  };

  const buildSavePayload = () => {
    const cwdParam = editor.scope === "workspace" && activeCwd ? { cwd: activeCwd } : {};
    if (editor.inputMode === "json") {
      if (!editor.rawJson.trim()) {
        throw new Error(
          isZh ? "请粘贴有效的 MCP JSON 配置" : "Please paste valid MCP JSON configuration",
        );
      }
      return {
        name: editor.name.trim() || "custom-mcp",
        transport: "http" as const,
        rawJson: editor.rawJson.trim(),
        scope: editor.scope,
        ...cwdParam,
      };
    }
    if (editor.inputMode === "http") {
      const cleanName = editor.name.trim();
      const cleanUrl = editor.url.trim();
      if (!cleanName) {
        throw new Error(isZh ? "请填写服务器名称" : "Server name is required");
      }
      if (!cleanUrl) {
        throw new Error(isZh ? "请填写 Streamable HTTP URL" : "Streamable HTTP URL is required");
      }
      const headers = parseKeyValueOrJsonMap(editor.headersText, ":");
      return {
        name: cleanName,
        transport: "http" as const,
        url: cleanUrl,
        ...(headers ? { headers } : {}),
        scope: editor.scope,
        ...cwdParam,
      };
    }
    const cleanName = editor.name.trim();
    const cleanCmd = editor.command.trim();
    if (!cleanName) {
      throw new Error(isZh ? "请填写服务器名称" : "Server name is required");
    }
    if (!cleanCmd) {
      throw new Error(isZh ? "请填写启动命令" : "Command is required");
    }
    const args = editor.argsText
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    const env = parseKeyValueOrJsonMap(editor.envText, "=");
    return {
      name: cleanName,
      transport: "stdio" as const,
      command: cleanCmd,
      ...(args.length > 0 ? { args } : {}),
      ...(env ? { env } : {}),
      scope: editor.scope,
      ...cwdParam,
    };
  };

  const handleTestEditor = async () => {
    if (!client || editorTesting) return;
    setEditorError(null);
    setEditorTestResult(null);
    let payload: ReturnType<typeof buildSavePayload>;
    try {
      payload = buildSavePayload();
    } catch (err) {
      setEditorError(err instanceof Error ? err.message : String(err));
      return;
    }
    setEditorTesting(true);
    try {
      const res = await client.invoke("mcp.testServer", payload);
      setEditorTestResult(res);
    } catch (err) {
      setEditorError(err instanceof Error ? err.message : String(err));
    } finally {
      setEditorTesting(false);
    }
  };

  const handleSaveEditor = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!client || editorSaving) return;
    setEditorError(null);
    let payload: ReturnType<typeof buildSavePayload>;
    try {
      payload = buildSavePayload();
    } catch (err) {
      setEditorError(err instanceof Error ? err.message : String(err));
      return;
    }
    setEditorSaving(true);
    try {
      const saved = await client.invoke("mcp.saveServer", payload);
      setEditor((prev) => ({ ...prev, open: false }));
      onNotify?.(
        isZh
          ? `已保存 MCP 服务器 ${getServerDisplayName(saved)}`
          : `Saved MCP server ${getServerDisplayName(saved)}`,
      );
      await refreshServers();
    } catch (err) {
      setEditorError(err instanceof Error ? err.message : String(err));
    } finally {
      setEditorSaving(false);
    }
  };

  return (
    <div className="space-y-5" data-testid="settings-mcp-servers-panel">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-medium tracking-tight text-zenshi-fg">
            {isZh ? "MCP 服务器" : "MCP Servers"}
          </h2>
          <p className="mt-1 max-w-[65ch] text-xs text-zenshi-muted">
            {isZh
              ? `共 ${counts.all} 个 · 全局 ${counts.global} · 项目 ${counts.project}`
              : `${counts.all} total · ${counts.global} Global · ${counts.project} Project`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="mcp-open-json-btn"
            onClick={() => void handleOpenMcpJson()}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zenshi-border bg-zenshi-bg px-3 text-xs font-medium text-zenshi-fg-secondary outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
          >
            <FileJson className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{isZh ? "打开 mcp.json" : "Open mcp.json"}</span>
          </button>

          <button
            type="button"
            data-testid="mcp-add-server-btn"
            onClick={handleOpenCreate}
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-zenshi-fg px-3 text-xs font-medium text-zenshi-bg outline-none transition-opacity duration-150 hover:opacity-90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{isZh ? "添加服务器" : "+ Add Server"}</span>
          </button>
        </div>
      </div>

      {/* Filter bar + Permissions shortcut */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div
          role="tablist"
          aria-label={isZh ? "MCP 作用域筛选" : "MCP scope filter"}
          className="inline-flex items-center gap-1 rounded-lg border border-zenshi-border bg-zenshi-card p-1"
        >
          {(
            [
              { id: "all", label: isZh ? `全部 (${counts.all})` : `All (${counts.all})` },
              {
                id: "global",
                label: isZh ? `全局 (${counts.global})` : `Global (${counts.global})`,
              },
              {
                id: "project",
                label: isZh ? `项目 (${counts.project})` : `Project (${counts.project})`,
              },
            ] as const
          ).map((tab) => {
            const active = scopeFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setScopeFilter(tab.id)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium tabular-nums outline-none transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                  active
                    ? "bg-[var(--zenshi-fill-muted)] text-zenshi-fg"
                    : "text-zenshi-muted hover:text-zenshi-fg"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-1 flex-wrap items-center justify-end gap-2">
          <div className="relative min-w-[180px] flex-1 sm:max-w-[240px]">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zenshi-muted"
              aria-hidden="true"
            />
            <input
              type="text"
              value={search}
              onChange={(ev) => setSearch(ev.target.value)}
              placeholder={isZh ? "搜索 MCP 服务器..." : "Search MCP servers..."}
              aria-label={isZh ? "搜索 MCP 服务器" : "Search MCP servers"}
              className="h-8 w-full rounded-md border border-zenshi-border bg-zenshi-bg pl-8 pr-2.5 text-xs text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)] outline-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
            />
          </div>

          {onOpenPermissionsMcp ? (
            <button
              type="button"
              data-testid="mcp-permissions-link-btn"
              onClick={onOpenPermissionsMcp}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zenshi-border bg-zenshi-card px-2.5 text-xs text-zenshi-fg-secondary outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
            >
              <Shield className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {isZh ? "权限 → MCP 工具规则" : "Permissions → MCP Rules"}
              </span>
            </button>
          ) : null}
        </div>
      </div>

      {/* Server List */}
      {loading && servers.length === 0 ? (
        <div className="rounded-xl border border-zenshi-border bg-zenshi-card px-4 py-8 text-center text-xs text-zenshi-muted">
          {isZh ? "正在加载 MCP 服务器..." : "Loading MCP servers..."}
        </div>
      ) : filteredServers.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-zenshi-border bg-zenshi-card px-4 py-10 text-center">
          <Plug className="h-5 w-5 text-zenshi-muted" aria-hidden="true" />
          <div className="text-sm font-medium text-zenshi-fg">
            {servers.length === 0
              ? isZh
                ? "尚未配置 MCP 服务器"
                : "No MCP servers configured yet"
              : isZh
                ? "没有匹配的 MCP 服务器"
                : "No matching MCP servers"}
          </div>
          <p className="max-w-sm text-xs text-zenshi-muted">
            {isZh
              ? "添加 Streamable HTTP 或 Stdio MCP 服务器，或直接粘贴 mcpServers JSON 配置。"
              : "Add a Streamable HTTP or Stdio MCP server, or paste an mcpServers JSON snippet."}
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {filteredServers.map((srv) => {
            const scope = getServerScope(srv);
            const spec = specsById[srv.id];
            const transport = getServerTransport(srv, spec);
            const preview = getServerEndpointPreview(srv, spec);
            const testRes = testResultsById[srv.id];
            const isTesting = testingId === srv.id;
            const isBusy = busyId === srv.id;
            const toolsExpanded = expandedToolsId === srv.id;

            return (
              <div
                key={srv.id}
                data-testid="mcp-server-card"
                className="rounded-xl border border-zenshi-border bg-zenshi-card px-4 py-3.5 transition-colors duration-150 motion-reduce:transition-none"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-medium text-zenshi-fg">
                        {getServerDisplayName(srv)}
                      </span>
                      <span className="rounded-md bg-[var(--zenshi-fill-muted)] px-1.5 py-0.5 text-[11px] font-medium text-zenshi-fg-secondary">
                        {scope === "project"
                          ? isZh
                            ? "项目"
                            : "Project"
                          : isZh
                            ? "全局"
                            : "Global"}
                      </span>
                      <span className="inline-flex items-center gap-1 rounded-md border border-zenshi-border px-1.5 py-0.5 font-mono text-[11px] text-zenshi-muted">
                        {transport === "http" ? (
                          <Globe className="h-2.5 w-2.5" aria-hidden="true" />
                        ) : (
                          <Terminal className="h-2.5 w-2.5" aria-hidden="true" />
                        )}
                        {transport}
                      </span>
                      {testRes ? (
                        testRes.ok ? (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedToolsId(toolsExpanded ? null : srv.id)
                            }
                            className="inline-flex items-center gap-1 rounded-md bg-[var(--zenshi-fill-subtle)] px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-zenshi-success outline-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
                          >
                            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                            <span>
                              {isZh
                                ? `${testRes.tools.length} 个工具 · ${testRes.latencyMs}ms`
                                : `${testRes.tools.length} tools · ${testRes.latencyMs}ms`}
                            </span>
                          </button>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-md bg-[var(--zenshi-fill-subtle)] px-1.5 py-0.5 text-[11px] text-zenshi-danger">
                            <XCircle className="h-3 w-3" aria-hidden="true" />
                            <span className="max-w-[220px] truncate">
                              {testRes.error ?? (isZh ? "连接失败" : "Failed")}
                            </span>
                          </span>
                        )
                      ) : null}
                    </div>

                    <div
                      data-privacy="sensitive"
                      className="truncate font-mono text-xs text-zenshi-muted"
                      title={preview}
                    >
                      {preview}
                    </div>
                  </div>

                  {/* Card Actions */}
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      disabled={isTesting || !client}
                      onClick={() => void handleTestServer(srv)}
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-zenshi-border bg-zenshi-bg px-2 text-xs text-zenshi-fg-secondary outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] disabled:opacity-45 motion-reduce:transition-none"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${isTesting ? "animate-spin" : ""}`}
                        aria-hidden="true"
                      />
                      <span>{isZh ? "测试" : "Test"}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleOpenEdit(srv)}
                      aria-label={isZh ? "编辑服务器" : "Edit server"}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-zenshi-border bg-zenshi-bg text-zenshi-fg-secondary outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                    >
                      <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>

                    <button
                      type="button"
                      disabled={isBusy || !client}
                      onClick={() => void handleDeleteServer(srv)}
                      aria-label={isZh ? "删除服务器" : "Delete server"}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-zenshi-border bg-zenshi-bg text-zenshi-muted outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-danger focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] disabled:opacity-45 motion-reduce:transition-none"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={srv.enabled}
                      aria-label={
                        isZh
                          ? `切换 ${getServerDisplayName(srv)}`
                          : `Toggle ${getServerDisplayName(srv)}`
                      }
                      disabled={isBusy || !client}
                      onClick={() => void handleToggleServer(srv)}
                      className={`relative ml-1 inline-flex h-5 w-9 shrink-0 items-center rounded-full outline-none transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] disabled:opacity-45 motion-reduce:transition-none ${
                        srv.enabled ? "bg-zenshi-fg" : "bg-[var(--zenshi-fill-muted)]"
                      }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 rounded-full bg-zenshi-bg transition-transform duration-150 motion-reduce:transition-none ${
                          srv.enabled ? "translate-x-4" : "translate-x-1"
                        }`}
                      />
                    </button>
                  </div>
                </div>

                {/* Expanded Discovered Tools Preview */}
                {toolsExpanded && testRes?.ok && testRes.tools.length > 0 ? (
                  <div className="mt-3 flex flex-wrap gap-1.5 border-t border-zenshi-border pt-2.5">
                    {testRes.tools.map((tool) => (
                      <span
                        key={tool.name}
                        title={tool.description}
                        className="rounded-md border border-zenshi-border bg-zenshi-bg px-2 py-0.5 font-mono text-[11px] text-zenshi-fg-secondary"
                      >
                        {tool.name}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      {/* Add / Edit Modal */}
      {editor.open ? (
        <div
          data-testid="mcp-editor-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-zenshi-fg/40 p-4"
          onMouseDown={(ev) => {
            if (ev.target === ev.currentTarget) {
              setEditor((prev) => ({ ...prev, open: false }));
            }
          }}
        >
          <form
            onSubmit={(ev) => void handleSaveEditor(ev)}
            className="w-full max-w-lg space-y-4 rounded-xl border border-zenshi-border-strong bg-zenshi-card p-5 text-zenshi-fg shadow-lg"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-zenshi-fg">
                {editor.mode === "edit"
                  ? isZh
                    ? "编辑 MCP 服务器"
                    : "Edit MCP Server"
                  : isZh
                    ? "添加 MCP 服务器"
                    : "Add MCP Server"}
              </h3>
              <button
                type="button"
                aria-label={isZh ? "关闭" : "Close"}
                onClick={() => setEditor((prev) => ({ ...prev, open: false }))}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zenshi-muted outline-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {/* Transport Mode Switcher */}
            <div className="inline-flex items-center gap-1 rounded-lg border border-zenshi-border bg-zenshi-bg p-1">
              {(
                [
                  { id: "http", label: "Streamable HTTP" },
                  { id: "stdio", label: "Stdio" },
                  { id: "json", label: isZh ? "粘贴 JSON" : "Paste JSON" },
                ] as const
              ).map((m) => {
                const active = editor.inputMode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() =>
                      setEditor((prev) => ({ ...prev, inputMode: m.id }))
                    }
                    className={`rounded-md px-2.5 py-1 text-xs font-medium outline-none transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                      active
                        ? "bg-[var(--zenshi-fill-muted)] text-zenshi-fg"
                        : "text-zenshi-muted hover:text-zenshi-fg"
                    }`}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>

            {editor.inputMode === "http" ? (
              <div className="space-y-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-zenshi-fg-secondary">
                    {isZh ? "服务器名称" : "Server Name"}
                  </span>
                  <input
                    type="text"
                    value={editor.name}
                    onChange={(ev) =>
                      setEditor((prev) => ({ ...prev, name: ev.target.value }))
                    }
                    placeholder="local-hub"
                    className="h-8 w-full rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 text-xs text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)] outline-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-medium text-zenshi-fg-secondary">
                    URL
                  </span>
                  <input
                    type="text"
                    value={editor.url}
                    onChange={(ev) =>
                      setEditor((prev) => ({ ...prev, url: ev.target.value }))
                    }
                    placeholder="http://127.0.0.1:3425/mcp/hub"
                    className="h-8 w-full rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 font-mono text-xs text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)] outline-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-medium text-zenshi-fg-secondary">
                    {isZh
                      ? "自定义请求头（可选，JSON 或 Key: Value）"
                      : "Custom Headers (optional, JSON or Key: Value)"}
                  </span>
                  <textarea
                    rows={3}
                    value={editor.headersText}
                    onChange={(ev) =>
                      setEditor((prev) => ({
                        ...prev,
                        headersText: ev.target.value,
                      }))
                    }
                    placeholder={'Authorization: Bearer ...'}
                    className="w-full rounded-md border border-zenshi-border bg-zenshi-bg p-2.5 font-mono text-xs text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)] outline-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
                  />
                </label>
              </div>
            ) : editor.inputMode === "stdio" ? (
              <div className="space-y-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-zenshi-fg-secondary">
                    {isZh ? "服务器名称" : "Server Name"}
                  </span>
                  <input
                    type="text"
                    value={editor.name}
                    onChange={(ev) =>
                      setEditor((prev) => ({ ...prev, name: ev.target.value }))
                    }
                    placeholder="filesystem"
                    className="h-8 w-full rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 text-xs text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)] outline-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
                  />
                </label>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-zenshi-fg-secondary">
                      {isZh ? "命令" : "Command"}
                    </span>
                    <input
                      type="text"
                      value={editor.command}
                      onChange={(ev) =>
                        setEditor((prev) => ({
                          ...prev,
                          command: ev.target.value,
                        }))
                      }
                      placeholder="npx"
                      className="h-8 w-full rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 font-mono text-xs text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)] outline-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
                    />
                  </label>

                  <label className="block space-y-1 sm:col-span-2">
                    <span className="text-xs font-medium text-zenshi-fg-secondary">
                      {isZh ? "参数（空格分隔）" : "Args (space-separated)"}
                    </span>
                    <input
                      type="text"
                      value={editor.argsText}
                      onChange={(ev) =>
                        setEditor((prev) => ({
                          ...prev,
                          argsText: ev.target.value,
                        }))
                      }
                      placeholder="-y @modelcontextprotocol/server-filesystem ."
                      className="h-8 w-full rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 font-mono text-xs text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)] outline-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
                    />
                  </label>
                </div>

                <label className="block space-y-1">
                  <span className="text-xs font-medium text-zenshi-fg-secondary">
                    {isZh
                      ? "环境变量（可选，KEY=VALUE 每行一项或 JSON）"
                      : "Environment Variables (optional, KEY=VALUE per line or JSON)"}
                  </span>
                  <textarea
                    rows={3}
                    value={editor.envText}
                    onChange={(ev) =>
                      setEditor((prev) => ({ ...prev, envText: ev.target.value }))
                    }
                    placeholder="API_TOKEN=..."
                    className="w-full rounded-md border border-zenshi-border bg-zenshi-bg p-2.5 font-mono text-xs text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)] outline-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
                  />
                </label>
              </div>
            ) : (
              <label className="block space-y-1">
                <span className="text-xs font-medium text-zenshi-fg-secondary">
                  {isZh
                    ? '粘贴 JSON（支持 { "mcpServers": { ... } }）'
                    : 'Paste JSON (supports { "mcpServers": { ... } })'}
                </span>
                <textarea
                  rows={7}
                  value={editor.rawJson}
                  onChange={(ev) =>
                    setEditor((prev) => ({ ...prev, rawJson: ev.target.value }))
                  }
                  placeholder={`{\n  "mcpServers": {\n    "local-hub": {\n      "url": "http://127.0.0.1:3425/mcp/hub"\n    }\n  }\n}`}
                  className="w-full rounded-md border border-zenshi-border bg-zenshi-bg p-2.5 font-mono text-xs text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)] outline-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
                />
              </label>
            )}

            {/* Scope Selector */}
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-medium text-zenshi-fg-secondary">
                {isZh ? "保存作用域" : "Scope"}
              </span>
              <div className="inline-flex items-center gap-1 rounded-lg border border-zenshi-border bg-zenshi-bg p-1">
                {(
                  [
                    { id: "global", label: isZh ? "全局" : "Global" },
                    { id: "workspace", label: isZh ? "项目" : "Project" },
                  ] as const
                ).map((sc) => (
                  <button
                    key={sc.id}
                    type="button"
                    disabled={sc.id === "workspace" && !activeCwd}
                    onClick={() =>
                      setEditor((prev) => ({ ...prev, scope: sc.id }))
                    }
                    className={`rounded-md px-2.5 py-1 text-xs font-medium outline-none transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] disabled:opacity-40 motion-reduce:transition-none ${
                      editor.scope === sc.id
                        ? "bg-[var(--zenshi-fill-muted)] text-zenshi-fg"
                        : "text-zenshi-muted hover:text-zenshi-fg"
                    }`}
                  >
                    {sc.label}
                  </button>
                ))}
              </div>
            </div>

            {editorError ? (
              <div className="rounded-md border border-zenshi-danger/40 bg-zenshi-bg px-3 py-2 text-xs text-zenshi-danger">
                {editorError}
              </div>
            ) : null}

            {editorTestResult ? (
              <div
                className={`rounded-md border px-3 py-2 text-xs ${
                  editorTestResult.ok
                    ? "border-zenshi-success/40 bg-zenshi-bg text-zenshi-success"
                    : "border-zenshi-danger/40 bg-zenshi-bg text-zenshi-danger"
                }`}
              >
                {editorTestResult.ok
                  ? isZh
                    ? `连接成功：${editorTestResult.serverName}（${editorTestResult.tools.length} 个工具，${editorTestResult.latencyMs}ms）`
                    : `Connected: ${editorTestResult.serverName} (${editorTestResult.tools.length} tools, ${editorTestResult.latencyMs}ms)`
                  : editorTestResult.error ??
                    (isZh ? "连接测试失败" : "Connection test failed")}
              </div>
            ) : null}

            <div className="flex items-center justify-between gap-2 border-t border-zenshi-border pt-3">
              <button
                type="button"
                disabled={!client || editorTesting}
                onClick={() => void handleTestEditor()}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zenshi-border bg-zenshi-bg px-3 text-xs font-medium text-zenshi-fg-secondary outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] disabled:opacity-45 motion-reduce:transition-none"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${editorTesting ? "animate-spin" : ""}`}
                  aria-hidden="true"
                />
                <span>{isZh ? "测试连接" : "Test Connection"}</span>
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEditor((prev) => ({ ...prev, open: false }))}
                  className="inline-flex h-8 items-center rounded-md border border-zenshi-border bg-zenshi-bg px-3 text-xs font-medium text-zenshi-fg-secondary outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                >
                  {isZh ? "取消" : "Cancel"}
                </button>
                <button
                  type="submit"
                  disabled={!client || editorSaving}
                  className="inline-flex h-8 items-center rounded-md bg-zenshi-fg px-3.5 text-xs font-medium text-zenshi-bg outline-none transition-opacity duration-150 hover:opacity-90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] disabled:opacity-45 motion-reduce:transition-none"
                >
                  {editorSaving
                    ? isZh
                      ? "保存中..."
                      : "Saving..."
                    : isZh
                      ? "保存"
                      : "Save"}
                </button>
              </div>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );
}
