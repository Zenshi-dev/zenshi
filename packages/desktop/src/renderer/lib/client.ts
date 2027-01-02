import { assertSkillEdit, newSkillSlug, skillSourceForSave } from "../../shared/skill-editor.js";
import { withRoutingEndpoints } from "../../shared/routing-membership.js";
import type {
  AppUpdaterState,
  ArtifactSummary,
  BackgroundTaskItem,
  ChatMessageItem,
  ContextMentionCandidate,
  DesktopBootstrapPayload,
  DesktopEvent,
  DesktopEventMap,
  DesktopEventType,
  DesktopRpcMap,
  DesktopRpcMethod,
  DesktopSettings,
  DiagnosticsExportResult,
  EffectiveProjectSettings,
  LocalAuthStatus,
  LocalUserProfile,
  MemoryRuleFileEntry,
  MemoryRuleTargetId,
  ZenshiDesktopBridge,
  ZenshiPluginViewHostBridge,
  ZenshiWindowControls,
  PluginCatalogItem,
  ProjectWorkspace,
  ProviderKeyEntry,
  QueuedTurnItem,
  ResolvedTheme,
  RouteKeyActivity,
  RouteTraceRecord,
  RoutingPoolConfig,
  ScheduledTaskItem,
  SessionDetail,
  SessionSummary,
  SidecarStatusSnapshot,
  SlashCommandItem,
  SubagentItem,
  SwarmOverviewSnapshot,
  TerminalSessionInfo,
  UpdateChannel,
  WindowInfo,
  WorkspaceGitStatus,
} from "../../shared/contracts.js";

import { formatSessionAsMarkdown } from "../../shared/session-markdown.js";
import { RouteActivity } from "../../shared/route-activity.js";
import { findWorkspaceBlank } from "../../shared/blank-session.js";
import { duplicateDirectory, sessionDirectory } from "../../shared/session-directory.js";
import { canDeleteConfirmed, deleteArchived, manageConversations } from "../../shared/archive-deletion.js";

declare global {
  interface Window {
    zenshiBridge?: ZenshiDesktopBridge;
    zenshiViewHost?: ZenshiPluginViewHostBridge;
  }
}

export type DesktopEventListener<K extends DesktopEventType = DesktopEventType> = (
  payload: DesktopEventMap[K],
) => void;

export type DesktopAnyEventListener = (event: DesktopEvent) => void;

const PREVIEW_SLASH_COMMANDS: readonly SlashCommandItem[] = [
  { name: "/goal", description: "Relentless autonomous loop with quality gates & verification judge", category: "workflow", usage: "/goal <objective|status|pause|clear|gate add <cmd>>" },
  { name: "/subgoal", description: "Add or manage acceptance criteria on the active /goal", category: "workflow", usage: "/subgoal <criterion|remove N|clear>" },
  { name: "/moa", description: "Parallel multi-model Mixture-of-Agents advisory consultation", category: "workflow", usage: "/moa <question or task>" },
  { name: "/boost", description: "Alias for /moa multi-perspective deep architectural synthesis", category: "workflow", usage: "/boost <task>" },
  { name: "/review", description: "Independent read-only audit of current workspace git diff", category: "workflow", usage: "/review [focus]" },
  { name: "/grill-me", description: "Interactive specification interview before coding", category: "workflow", usage: "/grill-me <topic>" },
  { name: "/swarm", description: "Coordinate multi-agent workers over shared board", category: "workflow", usage: "/swarm <goal>" },
  { name: "/ui-craft", description: "Generate token-verified, anti-slop checked UI", category: "skill", usage: "/ui-craft <view>" },
  { name: "/plan", description: "Create a read-only dependency-ordered implementation plan", category: "workflow", usage: "/plan <feature>" },
  { name: "/workflow", description: "Run a staged multi-step orchestration script", category: "workflow", usage: "/workflow <script>" },
  { name: "/btw", description: "Ask an ephemeral side-question without mutating conversation history", category: "session", usage: "/btw <question>" },
  { name: "/rollback", description: "Restore pre-edit file checkpoints while preserving manual edits", category: "session", usage: "/rollback [N|--all]" },
  { name: "/undo", description: "Rewind N turns and restore modified workspace files", category: "session", usage: "/undo [N]" },
  { name: "/init", description: "Scan repository manifests and synthesize or update AGENTS.md", category: "skill", usage: "/init [notes]" },
  { name: "/refine", description: "Distill session fixes into MEMORY.md and reusable SKILL.md", category: "skill", usage: "/refine [focus]" },
  { name: "/loop", description: "Run a recurring proactive check when the session is idle", category: "workflow", usage: "/loop <interval> <prompt>" },
  { name: "/verify", description: "Toggle automatic verify-on-stop check after code edits", category: "system", usage: "/verify [on|off]" },
  { name: "/browser", description: "Open built-in visual browser pane and optionally navigate", category: "system", usage: "/browser [url]" },
  { name: "/lang", description: "Switch interface language (30 locales supported)", category: "system", usage: "/lang [code]" },
  { name: "/context", description: "Inspect context token breakdown across system, tools, memory, and turns", category: "session", usage: "/context" },
  { name: "/theme", description: "Switch Light, Dark, or System desktop palette", category: "system", usage: "/theme [light|dark|system]" },
  { name: "/plugin", description: "Inspect, enable, or install local plugins", category: "system", usage: "/plugin [list|install]" },
  { name: "/ui", description: "Toggle workbench panes and layout density", category: "system", usage: "/ui [aux|sidebar|wide]" },
  { name: "/learn", description: "Propose a workspace memory entry from this session", category: "skill", usage: "/learn <insight>" },
  { name: "/memory", description: "Review or curate project memory rules with confirmation", category: "skill", usage: "/memory [list|review]" },
  { name: "/compact", description: "Summarize older turns while keeping the prefix cache stable", category: "session", usage: "/compact" },
  { name: "/fork", description: "Fork the conversation tree from the active or selected turn", category: "session", usage: "/fork [entryId]" },
  { name: "/tree", description: "Inspect branches and switch leaf nodes in this session", category: "session", usage: "/tree" },
  { name: "/reload", description: "Reload skills, plugins, and workspace configuration", category: "system", usage: "/reload" },
];

function createPreviewSettings(): DesktopSettings {
  return {
    schemaVersion: 1,
    routing: {
      activeGroupId: "group/smart-default",
      secretMaskingEnabled: true,
      groups: [
        {
          id: "group/smart-default",
          label: "Smart Auto-Router",
          description: "Classifies task complexity and routes with automatic 429 failover.",
          strategy: "smart",
          endpointIds: [],
        },
        {
          id: "group/free-first",
          label: "Free & Local First",
          description: "Tries local and zero-cost endpoints before metered providers.",
          strategy: "free-first",
          endpointIds: [],
        },
        {
          id: "group/weighted-swarm",
          label: "Weighted Parallel Pool",
          description: "Distributes parallel swarm worker turns across endpoints.",
          strategy: "weighted",
          endpointIds: [],
        },
      ],
      endpoints: [],
    },
    execution: {
      policy: "always-proceed",
      nonWorkspaceFileAccess: "ask",
      internetPolicy: "ask",
      commandAllowlist: ["git status", "git diff", "pnpm test", "pnpm typecheck"],
      commandDenylist: ["rm -rf /", "format c:"],
    },
    appearance: {
      theme: "system",
      appIcon: "portrait-light",
      conversationWidth: "760px",
      zoomLevel: 0,
      reducedMotion: false,
      keepAwake: false,
      backgroundRun: true,
      desktopNotifications: true,
    },
    pluginsRegistry: {
      localPluginDirs: ["./bundles", "./skills"],
      registryUrl: "https://registry.zenshi.dev",
      requireEd25519Signature: true,
      quarantineEnabled: true,
      autoRollbackOnCrash: true,
    },
    projectOverrides: {},
  };
}

function createBrowserPreviewBridge(): ZenshiDesktopBridge {
  const listeners = new Set<(event: DesktopEvent) => void>();
  const previewFiles = new Map<string, DesktopRpcMap["workspace.readFile"]["result"]>();
  let previewRevision = 0;
  const previewPath = (cwd: string, file: string) => file.startsWith(`${cwd}/`) ? file.slice(cwd.length + 1) : file;
  const previewFile = (cwd: string, relPath: string, content: string) => {
    const doc = {
      relPath, absPath: `${cwd}/${relPath}`, content, isBinary: false, truncated: false,
      sizeBytes: new TextEncoder().encode(content).length, mtimeMs: Date.now(),
      revision: String(++previewRevision), format: { encoding: "utf8", eol: "\n" } as const,
    };
    previewFiles.set(doc.absPath, doc);
    return doc;
  };
  const emit = (event: DesktopEvent): void => {
    for (const listener of [...listeners]) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber faults.
      }
    }
  };

  let settings = createPreviewSettings();
  const scratchRoot = () => {
    const custom = settings.appearance.defaultScratchDir?.trim();
    return custom && /^(?:\/|[a-z]:[\\/]|\\\\)/i.test(custom) ? custom : "/workspace/scratch";
  };
  const createScratch = () => {
    const root = scratchRoot();
    const separator = root.includes("\\") ? "\\" : "/";
    return { root, cwd: `${root.replace(/[\\/]+$/, "")}${separator}chat-${Math.random().toString(36).slice(2, 10)}` };
  };
  let zoomLevel = 0;
  let isMaximized = false;
  let resolvedTheme: ResolvedTheme =
    typeof document !== "undefined" && document.documentElement.classList.contains("dark")
      ? "dark"
      : "light";

  interface PreviewAccount {
    readonly id: string;
    readonly username: string;
    readonly displayName: string;
    readonly password: string;
    readonly createdAt: number;
    readonly lastLoginAt: number;
  }

  let previewAccounts: PreviewAccount[] = [];
  let activePreviewUserId: string | null = null;

  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const raw = window.localStorage.getItem("zenshi:preview-accounts");
      if (raw) {
        const parsed = JSON.parse(raw) as {
          activeUserId?: string | null;
          accounts?: PreviewAccount[];
        };
        if (Array.isArray(parsed.accounts)) {
          previewAccounts = parsed.accounts;
          activePreviewUserId =
            parsed.activeUserId && parsed.accounts.some((a) => a.id === parsed.activeUserId)
              ? parsed.activeUserId
              : null;
        }
      }
    }
  } catch {
    // Ignore restricted preview storage
  }

  const persistPreviewAuth = (): void => {
    try {
      if (typeof window !== "undefined" && window.localStorage) {
        window.localStorage.setItem(
          "zenshi:preview-accounts",
          JSON.stringify({ activeUserId: activePreviewUserId, accounts: previewAccounts }),
        );
      }
    } catch {
      // Ignore storage write errors
    }
  };

  const getPreviewAuthStatus = (): LocalAuthStatus => {
    const active = activePreviewUserId
      ? (previewAccounts.find((a) => a.id === activePreviewUserId) ?? null)
      : null;
    const currentUser: LocalUserProfile | null = active
      ? {
          id: active.id,
          username: active.username,
          displayName: active.displayName,
          createdAt: active.createdAt,
          lastLoginAt: active.lastLoginAt,
        }
      : null;
    return {
      authenticated: currentUser !== null,
      hasAccounts: previewAccounts.length > 0,
      currentUser,
      accounts: previewAccounts.map((a) => ({
        id: a.id,
        username: a.username,
        displayName: a.displayName,
      })),
    };
  };

  const now = Date.now();
  const projects: ProjectWorkspace[] = [
    {
      id: "proj-zenshi",
      name: "Zenshi",
      path: "/workspace/zenshi",
      gitBranch: "main",
      worktrees: [
        { path: "/workspace/zenshi", branch: "main", isMain: true, dirtyCount: 2 },
        { path: "/workspace/zenshi/.worktrees/desktop-ui", branch: "feat/desktop-ui", isMain: false, dirtyCount: 1 },
      ],
      lastOpenedAt: now,
    },
  ];

  const sampleArtifacts: ArtifactSummary[] = [
    {
      id: "art-arch-overview",
      title: "Desktop Shell Architecture",
      kind: "markdown",
      content:
        "# Zenshi Desktop Shell\n\n- **Single RPC Bus**: `zenshi:rpc` + `zenshi:event`\n- **Isolated Views**: `zenshi-view://` with `persist:zenshi-view-<id>`\n- **Token System**: Centralized `--zenshi-*` semantic tokens in `design-tokens.css`",
      updatedAt: now - 120_000,
      sessionId: "sess-preview-1",
    },
    {
      id: "art-flow-diagram",
      title: "Smart Router Pipeline",
      kind: "mermaid",
      content:
        "flowchart LR\n  Client[Workbench Session] --> Hub[Smart Router Hub]\n  Hub -->|primary| Ep1[Flagship Endpoint]\n  Ep1 -.->|429 failover| Hub\n  Hub -->|backup| Ep2[Backup Pool]",
      updatedAt: now - 90_000,
      sessionId: "sess-preview-1",
    },
    {
      id: "art-widget-preview",
      title: "Cache Efficiency Snapshot",
      kind: "html",
      content:
        "<!doctype html><html><head><style>body{margin:0;padding:16px;font-family:var(--zenshi-font-sans,system-ui);color:var(--zenshi-fg);background:var(--zenshi-bg);} .card{border:1px solid var(--zenshi-border);border-radius:8px;padding:12px;background:var(--zenshi-card);} .kpi{font-size:20px;font-weight:600;font-variant-numeric:tabular-nums;color:var(--zenshi-primary);}</style></head><body><div class=\"card\"><div>Prefix Cache Hit Rate</div><div class=\"kpi\">92.4%</div></div></body></html>",
      updatedAt: now - 60_000,
      sessionId: "sess-preview-1",
    },
  ];

  const sessions = new Map<string, SessionDetail>([
    [
      "sess-preview-draft",
      {
        summary: {
          id: "sess-preview-draft",
          projectId: "proj-zenshi",
          title: "New Conversation",
          cwd: "/workspace/zenshi",
          model: "group/smart-default",
          groupId: "group/smart-default",
          reasoningEffort: "medium",
          status: "idle",
          unreadCount: 0,
          messageCount: 0,
          leafId: null,
          branchCount: 1,
          updatedAt: now,
          contextUsedTokens: 0,
          contextWindowTokens: 200_000,
          cacheHitRatePct: 0,
          estimatedCostUsd: 0,
        },
        messages: [],
        queuedTurns: [],
        branches: [
          {
            branchId: "main",
            leafId: "root",
            label: "main",
            messageCount: 0,
            updatedAt: now,
          },
        ],
      },
    ],
  ]);

  let scheduledTasks: ScheduledTaskItem[] = [];
  let previewMemoryFiles: Record<MemoryRuleTargetId, string> = {
    "user-memory": "",
    "global-agents": "",
    "workspace-memory": "",
    "workspace-agents": "",
  };

  const previewSkills = new Map<string, {
    item: PluginCatalogItem;
    source: DesktopRpcMap["plugins.readExtensionSource"]["result"];
  }>();
  const previewSkill = (id: string, cwd?: string) => [...previewSkills.values()].find(({ source }) =>
    source.pluginId === id && (!source.skillEdit?.cwd || source.skillEdit.cwd === cwd));
  let plugins: PluginCatalogItem[] = [
    {
      id: "zenshi.bundle.swarm",
      name: "Swarm Coordinator",
      version: "0.1.0",
      description: "Multi-agent message board, plan tracking, and Git worktree isolation.",
      descriptionZh: "多智能体消息看板、并行任务编排与 Git Worktree 隔离工作流。",
      category: "plugin",
      shelf: "featured",
      hasAuxPanel: true,
      author: "Zenshi",
      installed: true,
      enabled: true,
      verifiedSignature: true,
      source: "builtin",
      capabilities: ["swarm.board", "git.worktree"],
    },
    {
      id: "zenshi.bundle.scheduler",
      name: "Cron & Timer Scheduler",
      version: "0.1.0",
      description: "Persistent 5-field cron schedules and one-shot background runs.",
      descriptionZh: "持久化五段式 Cron 定时调度与后台自动化提示词执行引擎。",
      category: "plugin",
      shelf: "productivity",
      author: "Zenshi",
      installed: true,
      enabled: true,
      verifiedSignature: true,
      source: "builtin",
      capabilities: ["scheduler.cron"],
    },
    {
      id: "zenshi.bundle.ui-slop-linter",
      name: "UI Craft & Slop Gate",
      version: "0.1.0",
      description: "20-rule anti-slop AST linter and WCAG 2.2 AA contrast verifier.",
      descriptionZh: "20 条反粗糙设计 AST 静态门禁与 WCAG 2.2 AA 对比度校验面板。",
      category: "plugin",
      shelf: "developer-tools",
      hasAuxPanel: true,
      author: "Zenshi",
      installed: true,
      enabled: true,
      verifiedSignature: true,
      source: "builtin",
      capabilities: ["lint.ui", "tokens.wcag"],
    },
    {
      id: "zenshi.skill.ui-craft",
      name: "zenshi-ui-craft",
      version: "0.1.0",
      description: "Progressive-disclosure UI craftsmanship protocol and token workflow.",
      descriptionZh: "渐进式前端设计规范、语义 Token 约束与无障碍交互打磨技能。",
      category: "skill",
      shelf: "developer-tools",
      author: "Zenshi",
      installed: true,
      enabled: true,
      verifiedSignature: true,
      source: "builtin",
    },
    {
      id: "zenshi.skill.zenshi-development",
      name: "zenshi-development",
      version: "0.1.0",
      description: "Zenshi plugin SDK, examples, testing and distribution.",
      descriptionZh: "Zenshi 插件开发指南、示例、测试与分发。",
      category: "skill",
      shelf: "developer-tools",
      author: "Zenshi",
      installed: true,
      enabled: true,
      verifiedSignature: true,
      source: "builtin",
      skillReadOnly: true,
      skillSlash: null,
    },
    {
      id: "zenshi.skill.grill-me",
      name: "grill-me",
      version: "0.1.0",
      description: "Structured ambiguity resolution before implementation.",
      descriptionZh: "在编码实现前通过结构化追问快速对齐架构决策与边界条件。",
      category: "skill",
      shelf: "productivity",
      author: "Zenshi",
      installed: true,
      enabled: true,
      verifiedSignature: true,
      source: "builtin",
    },
    {
      id: "zenshi.agent.reviewer",
      name: "Security & Diff Reviewer",
      version: "0.1.0",
      description: "Read-only verification agent auditing regressions and security boundaries.",
      descriptionZh: "只读代码审查子智能体，专注检测回归缺陷、类型断裂与安全边界。",
      category: "agent",
      shelf: "developer-tools",
      author: "Zenshi",
      installed: true,
      enabled: true,
      verifiedSignature: true,
      source: "builtin",
    },
    {
      id: "zenshi.mcp.filesystem",
      name: "MCP Client Bridge",
      version: "0.1.0",
      description: "Stdio and SSE Model Context Protocol bridge with isolated views.",
      descriptionZh: "支持 Stdio 与 Streamable HTTP 的 MCP 工具桥接器与隔离视图容器。",
      category: "mcp",
      shelf: "developer-tools",
      hasAuxPanel: true,
      author: "Zenshi",
      installed: true,
      enabled: true,
      verifiedSignature: true,
      source: "builtin",
      capabilities: ["mcp.stdio", "mcp.sse"],
    },
    {
      id: "zenshi.registry.github-workflow",
      name: "GitHub PR & Actions",
      version: "1.4.0",
      description: "Review pull requests, triage issues, and inspect CI workflow logs.",
      descriptionZh: "审查 Pull Request、分流 Issue 并在对话内诊断 GitHub Actions 构建日志。",
      category: "plugin",
      shelf: "featured",
      hasAuxPanel: true,
      author: "Zenshi Official",
      installed: false,
      enabled: false,
      verifiedSignature: true,
      source: "registry",
      capabilities: ["github.pulls", "github.actions", "mcp.http"],
    },
    {
      id: "zenshi.registry.chrome-devtools",
      name: "Chrome DevTools & Trace",
      version: "1.3.2",
      description: "Live DOM inspection, console capture, network waterfall, and performance profiling.",
      descriptionZh: "实时 DOM 检查、控制台抓取、网络瀑布流与页面性能火焰图分析。",
      category: "plugin",
      shelf: "featured",
      hasAuxPanel: true,
      author: "Zenshi Official",
      installed: false,
      enabled: false,
      verifiedSignature: true,
      source: "registry",
      capabilities: ["cdp.dom", "cdp.network", "cdp.performance"],
    },
    {
      id: "zenshi.registry.context7-docs",
      name: "Context7 Live Docs",
      version: "1.1.5",
      description: "Version-pinned framework documentation and SDK API reference lookup.",
      descriptionZh: "按版本精确检索最新框架官方文档与 SDK API 参考，消除过时接口幻觉。",
      category: "mcp",
      shelf: "developer-tools",
      hasAuxPanel: true,
      author: "Partners",
      installed: false,
      enabled: false,
      verifiedSignature: true,
      source: "registry",
      capabilities: ["docs.search", "mcp.http"],
    },
    {
      id: "zenshi.registry.postgres-inspector",
      name: "Postgres Schema Inspector",
      version: "1.2.0",
      description: "Read-only schema explorer and query plan visualizer.",
      descriptionZh: "只读 PostgreSQL 表结构拓扑可视化与 EXPLAIN 查询执行计划分析面板。",
      category: "mcp",
      shelf: "developer-tools",
      hasAuxPanel: true,
      author: "Zenshi",
      installed: false,
      enabled: false,
      verifiedSignature: true,
      source: "registry",
      capabilities: ["sql.schema", "sql.explain"],
    },
    {
      id: "zenshi.registry.supabase",
      name: "Supabase Platform",
      version: "1.2.4",
      description: "Manage Postgres migrations, Edge Functions, RLS policies, and Auth schemas.",
      descriptionZh: "管理 Supabase 数据库迁移、Edge Functions、RLS 权限策略与存储桶。",
      category: "plugin",
      shelf: "cloud-deploy",
      author: "Partners",
      installed: false,
      enabled: false,
      verifiedSignature: true,
      source: "registry",
      capabilities: ["db.migrations", "edge.functions"],
    },
    {
      id: "zenshi.registry.cloudflare-workers",
      name: "Cloudflare Workers & D1",
      version: "1.1.8",
      description: "Deploy Workers, inspect KV/D1/R2 bindings, and stream edge tail logs.",
      descriptionZh: "部署 Cloudflare Workers、检查 KV/D1/R2 绑定并实时订阅边缘日志流。",
      category: "plugin",
      shelf: "cloud-deploy",
      author: "Partners",
      installed: false,
      enabled: false,
      verifiedSignature: true,
      source: "registry",
      capabilities: ["workers.deploy", "d1.query"],
    },
    {
      id: "zenshi.registry.exa-research",
      name: "Exa Deep Web Research",
      version: "1.0.9",
      description: "Semantic code, paper, and technical documentation search across the live web.",
      descriptionZh: "面向技术文档、开源代码与学术论文的高精度语义网页深度检索。",
      category: "mcp",
      shelf: "research-browser",
      hasAuxPanel: true,
      author: "Partners",
      installed: false,
      enabled: false,
      verifiedSignature: true,
      source: "registry",
      capabilities: ["web.semantic", "web.contents"],
    },
    {
      id: "zenshi.registry.linear-tracker",
      name: "Linear Project Sync",
      version: "1.2.1",
      description: "Link issues, update sprint cycles, and draft implementation specs from tickets.",
      descriptionZh: "同步 Linear 迭代任务、关联代码分支并从工单直接生成技术实现方案。",
      category: "plugin",
      shelf: "productivity",
      author: "Partners",
      installed: false,
      enabled: false,
      verifiedSignature: true,
      source: "registry",
      capabilities: ["issues.read", "issues.write"],
    },
  ];

  const terminalOutput = new Map<string, { scrollback: string; offset: number }>();
  const emitTerminalData = (terminalId: string, stream: "system" | "stdout", data: string) => {
    const previous = terminalOutput.get(terminalId);
    const offset = (previous?.offset ?? 0) + data.length;
    terminalOutput.set(terminalId, { scrollback: ((previous?.scrollback ?? "") + data).slice(-64_000), offset });
    emit({ type: "terminal:data", payload: { terminalId, stream, data, timestamp: Date.now(), offset } });
  };
  let terminals: TerminalSessionInfo[] = [
    {
      id: "term-preview-1",
      title: "PowerShell 1",
      shell: "PowerShell",
      cwd: "/workspace/zenshi",
      status: "running",
      cols: 100,
      rows: 28,
      createdAt: now - 300_000,
    },
  ];

  let swarmSnapshot: SwarmOverviewSnapshot = {
    active: true,
    goal: "Deliver Zenshi Desktop Workbench (M3.1 - M3.4)",
    updatedAt: now - 5_000,
    threads: [
      {
        id: "thread-shell",
        title: "Desktop Shell & Single Bus",
        status: "done",
        tasks: [
          { id: "t-1", title: "Window clamping & anti-flash hostTheme", status: "done", owner: "desktop-shell" },
          { id: "t-2", title: "Isolated WebContentsView plugin host", status: "done", owner: "desktop-shell" },
        ],
      },
      {
        id: "thread-ui",
        title: "Renderer Workbench & Route Graph",
        status: "active",
        tasks: [
          { id: "t-3", title: "Sidebar, ChatCanvas & Composer", status: "in_progress", owner: "desktop-core" },
          { id: "t-4", title: "6-Tab Auxiliary Pane & Command Palette", status: "in_progress", owner: "desktop-aux" },
          { id: "t-5", title: "Settings Center & Zenshi Flight Engine", status: "in_progress", owner: "desktop-settings" },
        ],
      },
    ],
    members: [
      {
        name: "desktop-shell",
        role: "Shell & IPC Architect",
        model: "sonnet-4-5",
        state: "waiting",
        workspaceMode: "inherit",
        branch: "main",
        lastSeenAt: now - 8_000,
        taskSummary: "M3.1 shell, contracts & design tokens complete",
      },
      {
        name: "desktop-core",
        role: "Core Workbench UI",
        model: "sonnet-4-5",
        state: "waiting",
        workspaceMode: "share",
        branch: "feat/desktop-core",
        lastSeenAt: now - 2_000,
        taskSummary: "Building TitleBar, Sidebar, ChatCanvas, Composer",
      },
      {
        name: "desktop-aux",
        role: "Aux Pane & Palette",
        model: "gpt-4.1",
        state: "waiting",
        workspaceMode: "share",
        branch: "feat/desktop-aux",
        lastSeenAt: now - 3_000,
        taskSummary: "Building 6-tab AuxPane & CommandPalette",
      },
      {
        name: "desktop-settings",
        role: "Settings & Route Graph",
        model: "sonnet-4-5",
        state: "waiting",
        workspaceMode: "share",
        branch: "feat/desktop-settings",
        lastSeenAt: now - 1_500,
        taskSummary: "Building SettingsView & Zenshi flight canvas",
      },
    ],
    messages: [
      {
        seq: 1,
        agent: "desktop-shell",
        text: "@desktop-core @desktop-aux @desktop-settings [done] M3.1 single RPC bus and design-tokens.css ready.",
        kind: "done",
        mentions: ["desktop-core", "desktop-aux", "desktop-settings"],
        timestamp: new Date(now - 30_000).toISOString(),
      },
      {
        seq: 2,
        agent: "desktop-settings",
        text: "@desktop-core Mounting SettingsView with Models & Smart Routing flight graph.",
        kind: "message",
        mentions: ["desktop-core"],
        timestamp: new Date(now - 10_000).toISOString(),
      },
    ],
    screenshots: [],
  };

  const forkedSwarms = new Map<string, SwarmOverviewSnapshot>();
  const subagents: SubagentItem[] = [
    {
      id: "sub-audit-1",
      parentSessionId: "sess-preview-1",
      name: "type-verifier",
      role: "Workspace Typecheck Verifier",
      status: "done",
      model: "gemini-2.5-flash",
      tokenUsage: {
        inputTokens: 1620,
        outputTokens: 310,
        cacheReadTokens: 1200,
        cacheWriteTokens: 0,
        totalTokens: 1930,
        estimatedCostUsd: 0.0012,
      },
      startedAt: now - 120_000,
      completedAt: now - 95_000,
      summary: "Verified 0 any leaks across exported .d.ts files.",
    },
  ];

  let backgroundTasks: BackgroundTaskItem[] = [
    {
      id: "task-vitest",
      title: "Unit test watch",
      command: "pnpm.cmd test",
      cwd: "/workspace/zenshi",
      status: "done",
      startedAt: now - 180_000,
      finishedAt: now - 165_000,
      exitCode: 0,
      logLines: [
        "RUN  v3.1.3 /workspace/zenshi",
        "PASS packages/desktop/test/shell.test.ts",
        "Test Files  1 passed (1)",
      ],
      source: "command",
    },
  ];

  let gitStatus: WorkspaceGitStatus = {
    cwd: "/workspace/zenshi",
    branch: "main",
    ahead: 1,
    behind: 0,
    updatedAt: now,
    files: [
      {
        path: "packages/desktop/src/shared/contracts.ts",
        status: "added",
        additions: 420,
        deletions: 0,
        staged: false,
        diff: "@@ -0,0 +1,6 @@\n+export const DESKTOP_IPC_CHANNELS = Object.freeze({\n+  RPC: \"zenshi:rpc\",\n+  WINDOW: \"zenshi:window\",\n+  EVENT: \"zenshi:event\",\n+});",
      },
      {
        path: "packages/desktop/src/renderer/styles/design-tokens.css",
        status: "modified",
        additions: 148,
        deletions: 12,
        staged: false,
        diff: "@@ -1,4 +1,6 @@\n :root {\n-  --zenshi-bg: #FFFFFF;\n+  --zenshi-bg: #FAFAFA;\n+  --zenshi-col-max: 760px;\n }",
      },
    ],
  };

  const routeTraces: RouteTraceRecord[] = [
    {
      reqId: "req-seed-01",
      sourceId: "sess-preview-1",
      groupId: "group/smart-default",
      strategy: "smart",
      targetNode: "ep-flagship-primary",
      status: "complete",
      failovers: 0,
      ttftMs: 310,
      durationMs: 1480,
      savedUsd: 0.0048,
      reason: "smart: complex-coding -> ep-flagship-primary",
      usage: {
        inputTokens: 1840,
        outputTokens: 420,
        cacheReadTokens: 1520,
        cacheWriteTokens: 0,
        totalTokens: 2260,
        estimatedCostUsd: 0.0052,
      },
      timestamp: now - 45_000,
    },
  ];

  const sidecar: SidecarStatusSnapshot = {
    state: "fallback",
    pid: null,
    restartCount: 0,
    mode: "in-process-fallback",
    updatedAt: now,
  };

  let updaterState: AppUpdaterState = {
    currentVersion: "0.1.4",
    channel: "stable",
    feedUrl: "https://github.com/Zenshi-dev/zenshi/releases/latest/download/latest.yml",
    status: "idle",
    isPackaged: false,
    downloadProgressPct: 0,
    runtime: {
      activeVersion: "0.1.4",
      activeEntryPath: "packages/cli/dist/bin.js",
      lastKnownGoodVersion: "0.1.4",
      lastKnownGoodEntryPath: "packages/cli/dist/bin.js",
      installedVersions: ["0.1.0"],
      updatedAt: now,
    },
  };

  const setUpdaterState = (patch: Partial<AppUpdaterState>): AppUpdaterState => {
    updaterState = { ...updaterState, ...patch };
    emit({ type: "updater:state", payload: updaterState });
    return updaterState;
  };

  const getWindowInfo = (): WindowInfo => ({
    platform: typeof navigator !== "undefined" && /Mac/i.test(navigator.platform) ? "darwin" : "win32",
    isMaximized,
    isFullScreen: false,
    zoomLevel,
    resolvedTheme,
  });

  const simulateRoute = (params: DesktopRpcMap["router.simulateRoute"]["params"]): { readonly reqId: string; readonly ok: boolean } => {
    const reqId = `sim-${Math.random().toString(36).slice(2, 10)}`;
    const group =
      settings.routing.groups.find((g) => g.id === params.groupId) ??
      settings.routing.groups.find((g) => g.id === settings.routing.activeGroupId) ??
      settings.routing.groups[0];
    const groupId = group?.id ?? "group/smart-default";
    const strategy = group?.strategy ?? "smart";
    const sourceId = params.sourceId ?? "route-simulator";
    const candidates = settings.routing.endpoints.filter(
      (ep) => ep.enabled && (!group || group.endpointIds.includes(ep.id)),
    );
    const primary = candidates[0]?.id ?? "ep-flagship-primary";
    const backup =
      candidates[1]?.id ?? (params.triggerFailover ? "ep-reasoning-backup" : primary);
    const failover = group?.enableFailover !== false && params.triggerFailover === true && backup !== primary;
    const statusCode = params.statusCode ?? 429;

    emit({
      type: "route:dispatch",
      payload: { reqId, sourceId, groupId, strategy, timestamp: Date.now() },
    });

    setTimeout(() => {
      emit({
        type: "route:hop",
        payload: {
          reqId,
          fromNode: "hub",
          toNode: primary,
          reason: `${strategy}: selected ${primary}`,
          timestamp: Date.now(),
        },
      });
    }, 320);

    if (failover) {
      setTimeout(() => {
        emit({
          type: "route:failover",
          payload: {
            reqId,
            failedNode: primary,
            nextNode: backup,
            statusCode,
            reason: `${statusCode} rate limited — rerouting to ${backup}`,
            timestamp: Date.now(),
          },
        });
      }, 1050);

      setTimeout(() => {
        emit({
          type: "route:hop",
          payload: {
            reqId,
            fromNode: "hub",
            toNode: backup,
            reason: `failover: rerouted to ${backup}`,
            timestamp: Date.now(),
          },
        });
      }, 1680);

      setTimeout(() => {
        emit({
          type: "route:complete",
          payload: {
            reqId,
            targetNode: backup,
            ttftMs: 365,
            durationMs: 2380,
            savedUsd: 0.0054,
            usage: {
              inputTokens: 1380,
              outputTokens: 390,
              cacheReadTokens: 1020,
              cacheWriteTokens: 0,
              totalTokens: 1770,
              estimatedCostUsd: 0.0034,
            },
            timestamp: Date.now(),
          },
        });
      }, 2600);
    } else {
      setTimeout(() => {
        emit({
          type: "route:complete",
          payload: {
            reqId,
            targetNode: primary,
            ttftMs: 260,
            durationMs: 1380,
            savedUsd: 0.0062,
            usage: {
              inputTokens: 1120,
              outputTokens: 340,
              cacheReadTokens: 890,
              cacheWriteTokens: 0,
              totalTokens: 1460,
              estimatedCostUsd: 0.0021,
            },
            timestamp: Date.now(),
          },
        });
      }, 1480);
    }

    return { reqId, ok: true };
  };

  const windowControls: ZenshiWindowControls = {
    async minimize() {},
    async maximize() {
      isMaximized = true;
      emit({ type: "window:state", payload: getWindowInfo() });
    },
    async unmaximize() {
      isMaximized = false;
      emit({ type: "window:state", payload: getWindowInfo() });
    },
    async close() {},
    async isMaximized() {
      return isMaximized;
    },
    async setTheme(theme: ResolvedTheme) {
      resolvedTheme = theme;
      emit({ type: "window:state", payload: getWindowInfo() });
    },
    async zoomIn() {
      zoomLevel = Math.min(4, zoomLevel + 0.5);
      emit({ type: "window:state", payload: getWindowInfo() });
      return zoomLevel;
    },
    async zoomOut() {
      zoomLevel = Math.max(-3, zoomLevel - 0.5);
      emit({ type: "window:state", payload: getWindowInfo() });
      return zoomLevel;
    },
    async resetZoom() {
      zoomLevel = 0;
      emit({ type: "window:state", payload: getWindowInfo() });
      return zoomLevel;
    },
  };

  return {
    async invoke<M extends DesktopRpcMethod>(
      method: M,
      params: DesktopRpcMap[M]["params"],
    ): Promise<DesktopRpcMap[M]["result"]> {
      const dispatch = async (): Promise<unknown> => {
        switch (method) {
          case "system.getBootstrap": {
            const first = [...sessions.values()].find((s) => !s.summary.archived) ?? null;
            const auth = getPreviewAuthStatus();
            const configuredName = (
              auth.currentUser?.displayName ??
              settings.appearance.displayName ??
              ""
            ).trim();
            const payload: DesktopBootstrapPayload = {
              auth,
              ...(configuredName ? { userName: configuredName } : {}),
              projects,
              sessions: [...sessions.values()].map((s) => s.summary),
              activeSession: first,
              settings,
              plugins,
              slashCommands: PREVIEW_SLASH_COMMANDS,
              scheduledTasks,
              swarm: swarmSnapshot,
              subagents: [],
              backgroundTasks: [],
              terminals,
              artifacts: [],
              gitStatus,
              routeTraces,
              sidecar,
              windowInfo: getWindowInfo(),
            };
            return payload;
          }
          case "auth.getStatus":
            return getPreviewAuthStatus();
          case "auth.register": {
            const p = params as DesktopRpcMap["auth.register"]["params"];
            const cleanUsername = p.username.trim();
            if (cleanUsername.length < 2 || cleanUsername.length > 32) {
              throw new Error("Username must be between 2 and 32 characters.");
            }
            if (p.password.length < 4) {
              throw new Error("Password must be at least 4 characters.");
            }
            if (
              previewAccounts.some(
                (a) => a.username.toLowerCase() === cleanUsername.toLowerCase(),
              )
            ) {
              throw new Error(`Account "${cleanUsername}" already exists on this machine.`);
            }
            const tNow = Date.now();
            const id = `usr-${Math.random().toString(36).slice(2, 10)}`;
            const displayName = p.displayName?.trim() || cleanUsername;
            previewAccounts = [
              ...previewAccounts,
              {
                id,
                username: cleanUsername,
                displayName,
                password: p.password,
                createdAt: tNow,
                lastLoginAt: tNow,
              },
            ];
            activePreviewUserId = id;
            persistPreviewAuth();
            settings = {
              ...settings,
              appearance: {
                ...settings.appearance,
                displayName,
                ...(p.theme ? { theme: p.theme } : {}),
              },
            };
            emit({ type: "settings:updated", payload: settings });
            const nextStatus = getPreviewAuthStatus();
            emit({ type: "auth:updated", payload: nextStatus });
            return nextStatus;
          }
          case "auth.login": {
            const p = params as DesktopRpcMap["auth.login"]["params"];
            const found = previewAccounts.find(
              (a) => a.username.toLowerCase() === p.username.trim().toLowerCase(),
            );
            if (!found || found.password !== p.password) {
              throw new Error("Invalid username or password.");
            }
            activePreviewUserId = found.id;
            persistPreviewAuth();
            settings = {
              ...settings,
              appearance: {
                ...settings.appearance,
                displayName: found.displayName,
              },
            };
            emit({ type: "settings:updated", payload: settings });
            const nextStatus = getPreviewAuthStatus();
            emit({ type: "auth:updated", payload: nextStatus });
            return nextStatus;
          }
          case "auth.logout": {
            activePreviewUserId = null;
            persistPreviewAuth();
            const nextStatus = getPreviewAuthStatus();
            emit({ type: "auth:updated", payload: nextStatus });
            return nextStatus;
          }
          case "auth.updateProfile": {
            const p = params as DesktopRpcMap["auth.updateProfile"]["params"];
            const activeAcc = activePreviewUserId
              ? previewAccounts.find((a) => a.id === activePreviewUserId)
              : undefined;
            if (activeAcc) {
              if (p.newPassword && p.newPassword.length > 0) {
                if (!p.currentPassword || p.currentPassword !== activeAcc.password) {
                  throw new Error("Current password is incorrect.");
                }
                if (p.newPassword.length < 4) {
                  throw new Error("New password must be at least 4 characters.");
                }
              }
              const nextName =
                p.displayName && p.displayName.trim()
                  ? p.displayName.trim()
                  : activeAcc.displayName;
              previewAccounts = previewAccounts.map((a) =>
                a.id === activeAcc.id
                  ? {
                      ...a,
                      displayName: nextName,
                      password:
                        p.newPassword && p.newPassword.length >= 4 ? p.newPassword : a.password,
                    }
                  : a,
              );
              persistPreviewAuth();
              settings = {
                ...settings,
                appearance: { ...settings.appearance, displayName: nextName },
              };
              emit({ type: "settings:updated", payload: settings });
            } else if (p.displayName && p.displayName.trim()) {
              settings = {
                ...settings,
                appearance: { ...settings.appearance, displayName: p.displayName.trim() },
              };
              emit({ type: "settings:updated", payload: settings });
            }
            const nextStatus = getPreviewAuthStatus();
            emit({ type: "auth:updated", payload: nextStatus });
            return nextStatus;
          }
          case "memory.getFiles": {
            const cwd =
              (params as DesktopRpcMap["memory.getFiles"]["params"]).cwd ??
              projects[0]?.path;
            const items: MemoryRuleFileEntry[] = [
              {
                id: "user-memory",
                label: "USER.md",
                path: "~/.zenshi/USER.md",
                exists: previewMemoryFiles["user-memory"].length > 0,
                content: previewMemoryFiles["user-memory"],
                sizeBytes: previewMemoryFiles["user-memory"].length,
                updatedAt: Date.now(),
              },
              {
                id: "global-agents",
                label: "AGENTS.md (Global)",
                path: "~/.zenshi/AGENTS.md",
                exists: previewMemoryFiles["global-agents"].length > 0,
                content: previewMemoryFiles["global-agents"],
                sizeBytes: previewMemoryFiles["global-agents"].length,
                updatedAt: Date.now(),
              },
              {
                id: "workspace-memory",
                label: cwd ? ".zenshi/MEMORY.md" : "MEMORY.md",
                path: cwd ? `${cwd}/.zenshi/MEMORY.md` : "~/.zenshi/MEMORY.md",
                exists: previewMemoryFiles["workspace-memory"].length > 0,
                content: previewMemoryFiles["workspace-memory"],
                sizeBytes: previewMemoryFiles["workspace-memory"].length,
                updatedAt: Date.now(),
              },
            ];
            if (cwd) {
              items.push({
                id: "workspace-agents",
                label: "AGENTS.md (Project)",
                path: `${cwd}/AGENTS.md`,
                exists: previewMemoryFiles["workspace-agents"].length > 0,
                content: previewMemoryFiles["workspace-agents"],
                sizeBytes: previewMemoryFiles["workspace-agents"].length,
                updatedAt: Date.now(),
              });
            }
            return items;
          }
          case "memory.saveFile": {
            const p = params as DesktopRpcMap["memory.saveFile"]["params"];
            previewMemoryFiles = { ...previewMemoryFiles, [p.id]: p.content };
            const cwd = p.cwd ?? projects[0]?.path;
            const labelMap: Record<MemoryRuleTargetId, { label: string; path: string }> = {
              "user-memory": { label: "USER.md", path: "~/.zenshi/USER.md" },
              "global-agents": { label: "AGENTS.md (Global)", path: "~/.zenshi/AGENTS.md" },
              "workspace-memory": {
                label: cwd ? ".zenshi/MEMORY.md" : "MEMORY.md",
                path: cwd ? `${cwd}/.zenshi/MEMORY.md` : "~/.zenshi/MEMORY.md",
              },
              "workspace-agents": {
                label: "AGENTS.md (Project)",
                path: `${cwd ?? "/workspace/zenshi"}/AGENTS.md`,
              },
            };
            const meta = labelMap[p.id];
            return {
              id: p.id,
              label: meta.label,
              path: meta.path,
              exists: true,
              content: p.content,
              sizeBytes: p.content.length,
              updatedAt: Date.now(),
            };
          }
          case "clipboard.writeText": {
            const p = params as DesktopRpcMap["clipboard.writeText"]["params"];
            if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
              await navigator.clipboard.writeText(p.text).catch(() => undefined);
            }
            return { ok: true };
          }
          case "voice.transcribe": {
            const p = params as DesktopRpcMap["voice.transcribe"]["params"];
            const isZh = (p.locale ?? "").toLowerCase().startsWith("zh");
            return {
              ok: true,
              text: isZh ? "检查当前工作区代码架构" : "Inspect current workspace architecture",
              provider: "preview",
            };
          }
          case "sidecar.status":
          case "sidecar.restart":
            return sidecar;
          case "projects.list":
            return projects;
          case "projects.pickDirectory":
            return { path: null };
          case "projects.open": {
            const p = params as DesktopRpcMap["projects.open"]["params"];
            const ws: ProjectWorkspace = {
              id: `proj-${Math.random().toString(36).slice(2, 8)}`,
              name: p.path.split(/[\\/]/).filter(Boolean).pop() ?? "Project",
              path: p.path,
              gitBranch: "main",
              worktrees: [{ path: p.path, branch: "main", isMain: true, dirtyCount: 0 }],
              lastOpenedAt: Date.now(),
            };
            projects.unshift(ws);
            return ws;
          }
          case "projects.remove": {
            const p = params as DesktopRpcMap["projects.remove"]["params"];
            const idx = projects.findIndex((x) => x.id === p.projectId);
            if (idx >= 0) projects.splice(idx, 1);
            return { projects: [...projects] };
          }
          case "projects.archiveAllSessions": {
            const p = params as DesktopRpcMap["projects.archiveAllSessions"]["params"];
            const archivedIds: string[] = [];
            for (const [sid, sess] of sessions.entries()) {
              if (sess.summary.projectId !== p.projectId || sess.summary.archived) continue;
              const summary = { ...sess.summary, archived: true, updatedAt: Date.now() };
              sessions.set(sid, { ...sess, summary });
              emit({ type: "session:updated", payload: { session: summary } });
              archivedIds.push(sid);
            }
            const other = [...sessions.values()].find((entry) => !entry.summary.archived);
            const nextSessionId = other?.summary.id ?? (archivedIds.length
              ? (await this.invoke("session.create", { projectId: p.projectId })).summary.id : undefined);
            return { archivedCount: archivedIds.length, archivedIds, nextSessionId };
          }
          case "projects.gitStatus":
            return gitStatus;
          case "git.stage": {
            const p = params as DesktopRpcMap["git.stage"]["params"];
            const set = new Set(p.paths);
            gitStatus = {
              ...gitStatus,
              files: gitStatus.files.map((f) => (set.has(f.path) ? { ...f, staged: p.stage } : f)),
              updatedAt: Date.now(),
            };
            return gitStatus;
          }
          case "git.discard": {
            const p = params as DesktopRpcMap["git.discard"]["params"];
            if (p.patch === undefined && p.reverse === undefined && p.paths && p.paths.length > 0) {
              const set = new Set(p.paths);
              gitStatus = {
                ...gitStatus,
                files: gitStatus.files.filter((f) => !set.has(f.path)),
                updatedAt: Date.now(),
              };
            }
            return gitStatus;
          }
          case "git.commit": {
            const p = params as DesktopRpcMap["git.commit"]["params"];
            gitStatus = {
              ...gitStatus,
              files: gitStatus.files.filter((f) => !f.staged),
              ahead: gitStatus.ahead + 1,
              updatedAt: Date.now(),
            };
            return {
              ok: true,
              commitHash: "a1b2c3d",
              summary: `[${gitStatus.branch} a1b2c3d] ${p.message}`,
              status: gitStatus,
            };
          }
          case "shell.openPath":
            return { ok: true, openedWith: "system" };
          case "shell.revealPath":
            return { ok: true };
          case "editors.detect":
            return {
              editors: [
                { id: "zed", label: "Zed", available: true },
                { id: "vscode", label: "VS Code", available: true },
                { id: "system", label: "System Default", available: true },
              ],
              preferred: settings.appearance.preferredExternalEditor ?? "zed",
            };
          case "workspace.listTree": {
            const p = params as DesktopRpcMap["workspace.listTree"]["params"];
            if (!p.relDir) {
              return [
                { name: "packages", relPath: "packages", kind: "folder" },
                { name: "bundles", relPath: "bundles", kind: "folder" },
                { name: "package.json", relPath: "package.json", kind: "file" },
                { name: "tsconfig.json", relPath: "tsconfig.json", kind: "file" },
              ];
            }
            return [
              {
                name: "contracts.ts",
                relPath: "packages/desktop/src/shared/contracts.ts",
                kind: "file",
              },
              {
                name: "design-tokens.css",
                relPath: "packages/desktop/src/renderer/styles/design-tokens.css",
                kind: "file",
              },
            ];
          }
          case "workspace.readFile": {
            const p = params as DesktopRpcMap["workspace.readFile"]["params"];
            const rel = previewPath(p.cwd, p.filePath);
            return previewFiles.get(`${p.cwd}/${rel}`) ??
              previewFile(p.cwd, rel, `// ${rel}\nexport const ZENSHI_PREVIEW = true;\n`);
          }
          case "workspace.writeFile": {
            const p = params as DesktopRpcMap["workspace.writeFile"]["params"];
            const rel = previewPath(p.cwd, p.filePath);
            const current = previewFiles.get(`${p.cwd}/${rel}`);
            if (p.createOnly && current) return { ok: false, reason: "exists" };
            if (!p.createOnly && (!current || current.revision !== p.expectedRevision)) {
              return { ok: false, reason: "conflict" };
            }
            const doc = previewFile(p.cwd, rel, p.content);
            return { ok: true, ...doc, bytesWritten: doc.sizeBytes };
          }
          case "workspace.createEntry": {
            const p = params as DesktopRpcMap["workspace.createEntry"]["params"];
            if (p.kind === "file") previewFile(p.cwd, p.relPath, p.content ?? "");
            return { ok: true, relPath: p.relPath };
          }
          case "workspace.renameEntry": {
            const p = params as DesktopRpcMap["workspace.renameEntry"]["params"];
            const from = `${p.cwd}/${p.oldRelPath}`;
            for (const [key, doc] of [...previewFiles]) {
              if (key !== from && !key.startsWith(`${from}/`)) continue;
              const relPath = p.newRelPath + key.slice(from.length);
              const absPath = `${p.cwd}/${relPath}`;
              previewFiles.delete(key);
              previewFiles.set(absPath, { ...doc, relPath, absPath });
            }
            return { ok: true, relPath: p.newRelPath };
          }
          case "workspace.deleteEntry": {
            return { ok: true };
          }
          case "projects.listContextCandidates": {
            const p = params as DesktopRpcMap["projects.listContextCandidates"]["params"];
            const q = (p.query ?? "").toLowerCase();
            const candidates: ContextMentionCandidate[] = [
              { id: "file:contracts", kind: "file", label: "contracts.ts", detail: "packages/desktop/src/shared/contracts.ts", value: "@packages/desktop/src/shared/contracts.ts" },
              { id: "file:tokens", kind: "file", label: "design-tokens.css", detail: "packages/desktop/src/renderer/styles/design-tokens.css", value: "@packages/desktop/src/renderer/styles/design-tokens.css" },
              { id: "dir:main", kind: "folder", label: "main/", detail: "packages/desktop/src/main", value: "@packages/desktop/src/main" },
              { id: "term:1", kind: "terminal", label: "PowerShell 1", detail: "Active terminal session", value: "@terminal:PowerShell-1" },
              { id: "rule:ui", kind: "rule", label: "zenshi-ui-craft", detail: "Anti-slop token verification rule", value: "@rule:zenshi-ui-craft" },
              { id: "mcp:fs", kind: "mcp-tool", label: "mcp.inspect", detail: "MCP Client Bridge tool", value: "@mcp:inspect" },
            ];
            return q ? candidates.filter((c) => `${c.label} ${c.detail}`.toLowerCase().includes(q)) : candidates;
          }
          case "session.list":
            return [...sessions.values()].map((s) => s.summary);
          case "session.get": {
            const p = params as DesktopRpcMap["session.get"]["params"];
            const found = sessions.get(p.sessionId);
            if (!found) throw new Error(`Unknown session "${p.sessionId}".`);
            return found;
          }
          case "session.openBlank": {
            const { projectId, protectedIds, preferredId, ...defaults } = params as DesktopRpcMap["session.openBlank"]["params"];
            const project = projects.find((p) => p.id === projectId);
            if (projectId && !project) throw new Error("Workspace not found.");
            const existing = findWorkspaceBlank(sessions.values(), projectId ?? "", project?.path ?? scratchRoot(),
              preferredId ?? null, new Set(protectedIds));
            return existing ? sessions.get(existing.id) : this.invoke("session.create", { projectId, ...defaults });
          }
          case "session.create": {
            const p = params as DesktopRpcMap["session.create"]["params"];
            const project = projects.find((item) => item.id === p.projectId);
            const id = `sess-${Math.random().toString(36).slice(2, 8)}`;
            const detail: SessionDetail = {
              summary: {
                id,
                projectId: project?.id ?? "",
                title: p.title?.trim() || "New Conversation",
                ...sessionDirectory(p.cwd ?? project?.path, createScratch),
                model: p.groupId ?? settings.routing.activeGroupId,
                groupId: p.groupId ?? settings.routing.activeGroupId,
                groupSource: p.groupId ? "session" : "inherited",
                reasoningEffort: p.reasoningEffort ?? "medium",
                status: "idle",
                unreadCount: 0,
                messageCount: 0,
                leafId: null,
                branchCount: 1,
                updatedAt: Date.now(),
                contextUsedTokens: 0,
                contextWindowTokens: 200_000,
                cacheHitRatePct: 0,
                estimatedCostUsd: 0,
              },
              messages: [],
              queuedTurns: [],
              branches: [{ branchId: "main", leafId: "root", label: "main", messageCount: 0, updatedAt: Date.now() }],
            };
            sessions.set(id, detail);
            emit({ type: "session:updated", payload: { session: detail.summary } });
            return detail;
          }
          case "session.prompt": {
            const p = params as DesktopRpcMap["session.prompt"]["params"];
            const current = sessions.get(p.sessionId);
            if (!current) throw new Error(`Unknown session "${p.sessionId}".`);
            const userMsg: ChatMessageItem = {
              id: `msg-${Math.random().toString(36).slice(2, 8)}`,
              parentId: current.summary.leafId,
              role: "user",
              content: p.prompt,
              ...(p.attachments && p.attachments.length > 0 ? { attachments: p.attachments } : {}),
              createdAt: Date.now(),
            };
            const assistantId = `msg-${Math.random().toString(36).slice(2, 8)}`;
            const assistantMsg: ChatMessageItem = {
              id: assistantId,
              parentId: userMsg.id,
              role: "assistant",
              content: "",
              model: current.summary.model,
              createdAt: Date.now(),
            };
            const nextSummary: SessionSummary = {
              ...current.summary,
              title: current.messages.length === 0 ? p.prompt.slice(0, 48) : current.summary.title,
              status: "working",
              messageCount: current.messages.length + 2,
              leafId: assistantId,
              updatedAt: Date.now(),
            };
            sessions.set(p.sessionId, {
              ...current,
              summary: nextSummary,
              messages: [...current.messages, userMsg, assistantMsg],
            });
            emit({ type: "session:message", payload: { sessionId: p.sessionId, message: userMsg } });
            emit({ type: "session:message", payload: { sessionId: p.sessionId, message: assistantMsg } });
            emit({ type: "session:updated", payload: { session: nextSummary } });

            simulateRoute({ groupId: nextSummary.groupId, sourceId: p.sessionId });

            const thinkingText = "Inspecting workspace configuration.";
            const toolCallItem = {
              id: `tc-${Math.random().toString(36).slice(2, 7)}`,
              name: "read",
              argsSummary: "packages/desktop/src/main/ipc-bus.ts",
              argsJson: JSON.stringify({ path: "packages/desktop/src/main/ipc-bus.ts" }, null, 2),
              status: "done" as const,
              output: "Verified senderFrame origin validation and typed RPC dispatch.",
              durationMs: 18,
              startedAt: Date.now() - 900,
            };
            const replyText =
              settings.routing.endpoints.length === 0
                ? "尚未配置模型。请在「设置 → 模型」中添加 API 密钥或本地节点。"
                : "预览模式：请通过 Electron 桌面端连接已配置的模型节点执行完整对话。";
            setTimeout(() => {
              const latest = sessions.get(p.sessionId);
              if (!latest) return;
              const updatedMsgs = latest.messages.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      thinking: thinkingText,
                      toolCalls: [toolCallItem],
                      content: replyText,
                    }
                  : m,
              );
              const doneSummary: SessionSummary = {
                ...latest.summary,
                status: "done",
                contextUsedTokens: latest.summary.contextUsedTokens + 160,
                updatedAt: Date.now(),
              };
              sessions.set(p.sessionId, { ...latest, summary: doneSummary, messages: updatedMsgs });
              emit({
                type: "session:tool",
                payload: { sessionId: p.sessionId, messageId: assistantId, toolCall: toolCallItem },
              });
              emit({
                type: "session:delta",
                payload: {
                  sessionId: p.sessionId,
                  messageId: assistantId,
                  delta: replyText,
                  thinkingDelta: thinkingText,
                },
              });
              emit({ type: "session:done", payload: { sessionId: p.sessionId, messageId: assistantId } });
              emit({ type: "session:updated", payload: { session: doneSummary } });
            }, 220);

            return { ok: true, messageId: userMsg.id };
          }
          case "session.steer":
          case "session.followUp": {
            const p = params as DesktopRpcMap["session.steer"]["params"];
            const current = sessions.get(p.sessionId);
            if (!current) throw new Error(`Unknown session "${p.sessionId}".`);
            const item: QueuedTurnItem = {
              id: `q-${Math.random().toString(36).slice(2, 8)}`,
              text: p.instruction,
              mode: method === "session.steer" ? "steer" : "followUp",
              ...(p.attachments && p.attachments.length > 0 ? { attachments: p.attachments } : {}),
              createdAt: Date.now(),
            };
            const queuedTurns = [...current.queuedTurns, item];
            const summary = { ...current.summary, hasSessionActivity: true };
            sessions.set(p.sessionId, { ...current, summary, queuedTurns });
            emit({ type: "session:updated", payload: { session: summary } });
            emit({ type: "session:queue", payload: { sessionId: p.sessionId, queuedTurns } });
            return { ok: true, queuedTurns };
          }
          case "session.promoteQueued": {
            const p = params as DesktopRpcMap["session.promoteQueued"]["params"];
            const current = sessions.get(p.sessionId);
            if (!current) throw new Error(`Unknown session "${p.sessionId}".`);
            const target = current.queuedTurns.find((q) => q.id === p.turnId);
            if (!target) {
              return { ok: false, error: "Queued turn not found.", queuedTurns: current.queuedTurns };
            }
            const promoted: QueuedTurnItem = { ...target, mode: "steer" };
            const queuedTurns = [
              promoted,
              ...current.queuedTurns.filter((q) => q.id !== p.turnId),
            ];
            sessions.set(p.sessionId, { ...current, queuedTurns });
            emit({ type: "session:queue", payload: { sessionId: p.sessionId, queuedTurns } });
            return { ok: true, mode: "steered" as const, queuedTurns };
          }
          case "session.cancelQueued": {
            const p = params as DesktopRpcMap["session.cancelQueued"]["params"];
            const current = sessions.get(p.sessionId);
            if (!current) throw new Error(`Unknown session "${p.sessionId}".`);
            const queuedTurns = current.queuedTurns.filter((q) => q.id !== p.turnId);
            sessions.set(p.sessionId, { ...current, queuedTurns });
            emit({ type: "session:queue", payload: { sessionId: p.sessionId, queuedTurns } });
            return { ok: true, queuedTurns };
          }
          case "session.reorderQueued": {
            const p = params as DesktopRpcMap["session.reorderQueued"]["params"];
            const current = sessions.get(p.sessionId);
            if (!current) throw new Error(`Unknown session "${p.sessionId}".`);
            const byId = new Map(current.queuedTurns.map((q) => [q.id, q]));
            const queuedTurns = p.orderedIds
              .map((id) => byId.get(id))
              .filter((x): x is QueuedTurnItem => x !== undefined);
            sessions.set(p.sessionId, { ...current, queuedTurns });
            return { ok: true, queuedTurns };
          }
          case "session.abort": {
            const p = params as DesktopRpcMap["session.abort"]["params"];
            const current = sessions.get(p.sessionId);
            if (swarmSnapshot.sessionId === p.sessionId) {
              swarmSnapshot = { ...swarmSnapshot, paused: !p.discardSwarm, active: false, updatedAt: Date.now(),
                ...(p.discardSwarm ? { pendingCount: 0 } : {}),
                members: swarmSnapshot.members.map((m) => m.state === "working" ? { ...m, state: "waiting" } : m) };
              emit({ type: "swarm:updated", payload: swarmSnapshot });
            }
            if (current) {
              emit({ type: "route:cancel", payload: { sessionId: p.sessionId } });
              const nextSummary: SessionSummary = { ...current.summary, status: "idle", updatedAt: Date.now() };
              sessions.set(p.sessionId, { ...current, summary: nextSummary, queuedTurns: [] });
              if (current.queuedTurns.length) emit({ type: "session:queue", payload: { sessionId: p.sessionId, queuedTurns: [] } });
              emit({ type: "session:updated", payload: { session: nextSummary } });
            }
            return { ok: true };
          }
          case "session.fork": {
            const p = params as DesktopRpcMap["session.fork"]["params"];
            const current = sessions.get(p.sessionId);
            if (!current) throw new Error(`Unknown session "${p.sessionId}".`);
            const sliced =
              p.entryId === null
                ? []
                : (() => {
                    const idx = current.messages.findIndex((m) => m.id === p.entryId);
                    return idx >= 0 ? current.messages.slice(0, idx + 1) : [];
                  })();
            const nextBranchNum = current.branches.length + 1;
            const next: SessionDetail = {
              ...current,
              messages: sliced,
              branches: [
                ...current.branches,
                {
                  branchId: `branch-${nextBranchNum}`,
                  leafId: sliced[sliced.length - 1]?.id ?? "root",
                  label: `fork-${nextBranchNum}`,
                  messageCount: sliced.length,
                  updatedAt: Date.now(),
                },
              ],
              summary: {
                ...current.summary,
                leafId: sliced[sliced.length - 1]?.id ?? null,
                messageCount: sliced.length,
                branchCount: nextBranchNum,
                updatedAt: Date.now(),
              },
            };
            sessions.set(p.sessionId, next);
            emit({ type: "session:updated", payload: { session: next.summary } });
            return next;
          }
          case "session.btw": {
            const p = params as DesktopRpcMap["session.btw"]["params"];
            return {
              sessionId: p.sessionId,
              answer:
                settings.routing.endpoints.length === 0
                  ? "尚未配置模型节点，配置 API 密钥后即可在此进行无历史污染的支线问答。"
                  : `[Preview /btw] ${p.question}`,
            };
          }
          case "session.compact":
            return { ok: true, compacted: true, summary: "Session context compacted." };
          case "session.rollback":
            return {
              ok: false,
              restoredFiles: [],
              deletedNewFiles: [],
              skippedHandEditedFiles: [],
              checkpoints: [],
            };
          case "session.revertPreview":
            return {
              ok: true,
              checkpointId: null,
              files: [],
              fileRevertBlockedByFork: false,
            };
          case "session.revert": {
            const p = params as DesktopRpcMap["session.revert"]["params"];
            const current = sessions.get(p.sessionId);
            if (!current) throw new Error(`Unknown session "${p.sessionId}".`);
            const idx = current.messages.findIndex((m) => m.id === p.messageId);
            if (idx === -1) throw new Error(`Message "${p.messageId}" not found.`);
            const target = current.messages[idx]!;
            const sliced = current.messages.slice(0, idx);
            const nextSummary: SessionSummary = {
              ...current.summary,
              ...(sliced.length === 0 ? { title: "New Conversation", contextUsedTokens: 0 } : {}),
              leafId: sliced[sliced.length - 1]?.id ?? null,
              messageCount: sliced.length,
              updatedAt: Date.now(),
            };
            const nextDetail: SessionDetail = {
              ...current,
              summary: nextSummary,
              messages: sliced,
            };
            sessions.set(p.sessionId, nextDetail);
            emit({ type: "session:updated", payload: { session: nextSummary } });
            return {
              ok: true,
              session: nextDetail,
              restoredText: target.content,
              restoredAttachments: target.attachments ?? [],
              restoredFiles: [],
              deletedNewFiles: [],
              skippedHandEditedFiles: [],
            };
          }
          case "session.setGroup": {
            const p = params as DesktopRpcMap["session.setGroup"]["params"];
            const current = sessions.get(p.sessionId);
            if (!current) throw new Error(`Unknown session "${p.sessionId}".`);
            const summary: SessionSummary = { ...current.summary, groupId: p.groupId, groupSource: "session", model: p.groupId, updatedAt: Date.now() };
            sessions.set(p.sessionId, { ...current, summary });
            emit({ type: "session:updated", payload: { session: summary } });
            return summary;
          }
          case "session.setWorkspace": {
            const p = params as DesktopRpcMap["session.setWorkspace"]["params"];
            const current = sessions.get(p.sessionId);
            if (!current) throw new Error(`Unknown session "${p.sessionId}".`);
            const proj = p.projectId ? projects.find((pr) => pr.id === p.projectId) : undefined;
            const summary: SessionSummary = {
              ...current.summary,
              projectId: proj?.id ?? "",
              ...sessionDirectory(p.cwd ?? proj?.path, createScratch, current.summary),
              updatedAt: Date.now(),
            };
            sessions.set(p.sessionId, { ...current, summary });
            emit({ type: "session:updated", payload: { session: summary } });
            return summary;
          }
          case "session.setReasoningEffort": {
            const p = params as DesktopRpcMap["session.setReasoningEffort"]["params"];
            const current = sessions.get(p.sessionId);
            if (!current) throw new Error(`Unknown session "${p.sessionId}".`);
            const summary: SessionSummary = { ...current.summary, reasoningEffort: p.reasoningEffort, updatedAt: Date.now() };
            sessions.set(p.sessionId, { ...current, summary });
            emit({ type: "session:updated", payload: { session: summary } });
            return summary;
          }
          case "session.togglePin": {
            const p = params as DesktopRpcMap["session.togglePin"]["params"];
            const current = sessions.get(p.sessionId);
            if (!current) throw new Error(`Unknown session "${p.sessionId}".`);
            const summary: SessionSummary = {
              ...current.summary,
              pinned: p.pinned ?? !Boolean(current.summary.pinned),
            };
            sessions.set(p.sessionId, { ...current, summary });
            emit({ type: "session:updated", payload: { session: summary } });
            return summary;
          }
          case "session.toggleArchive": {
            const p = params as DesktopRpcMap["session.toggleArchive"]["params"];
            const current = sessions.get(p.sessionId);
            if (!current) throw new Error(`Unknown session "${p.sessionId}".`);
            const nextArchived = p.archived ?? !Boolean(current.summary.archived);
            const summary: SessionSummary = {
              ...current.summary,
              archived: nextArchived,
              ...(nextArchived ? { pinned: false } : {}),
            };
            sessions.set(p.sessionId, { ...current, summary });
            emit({ type: "session:updated", payload: { session: summary } });
            return summary;
          }
          case "session.toggleUnread": {
            const p = params as DesktopRpcMap["session.toggleUnread"]["params"];
            const current = sessions.get(p.sessionId);
            if (!current) throw new Error(`Unknown session "${p.sessionId}".`);
            const nextUnread = p.unread ?? current.summary.unreadCount === 0;
            const summary: SessionSummary = {
              ...current.summary,
              unreadCount: nextUnread ? Math.max(1, current.summary.unreadCount || 1) : 0,
            };
            sessions.set(p.sessionId, { ...current, summary });
            emit({ type: "session:updated", payload: { session: summary } });
            return summary;
          }
          case "session.rename": {
            const p = params as DesktopRpcMap["session.rename"]["params"];
            const current = sessions.get(p.sessionId);
            if (!current) throw new Error(`Unknown session "${p.sessionId}".`);
            const cleanTitle = p.title.trim();
            if (!cleanTitle) return current.summary;
            const summary: SessionSummary = {
              ...current.summary,
              title: cleanTitle,
              updatedAt: Date.now(),
            };
            sessions.set(p.sessionId, { ...current, summary });
            emit({ type: "session:updated", payload: { session: summary } });
            return summary;
          }
          case "session.manage": {
            const request = params as DesktopRpcMap["session.manage"]["params"];
            const result = manageConversations(request, sessions, new Set(), (id) => sessions.delete(id), (id) => {
              const current = sessions.get(id);
              if (!current) return false;
              const summary = { ...current.summary, archived: true, pinned: false };
              sessions.set(id, { ...current, summary });
              emit({ type: "session:updated", payload: { session: summary } });
              return true;
            }, settings.projectOverrides[request.projectId]?.activeRoutingGroupId ?? settings.routing.activeGroupId);
            if (sessions.size === 0) await this.invoke("session.create", {});
            return result;
          }
          case "session.deleteArchived": {
            const request = params as DesktopRpcMap["session.deleteArchived"]["params"];
            const result = deleteArchived(request, sessions, new Set(), (id) => sessions.delete(id));
            if (sessions.size === 0) await this.invoke("session.create", {});
            return result;
          }
          case "session.delete": {
            const p = params as DesktopRpcMap["session.delete"]["params"];
            if (p.expected && (p.expected.id !== p.sessionId || !canDeleteConfirmed(sessions.get(p.sessionId), p.expected))) {
              return { ok: false };
            }
            const ok = sessions.delete(p.sessionId);
            if (sessions.size === 0) await this.invoke("session.create", {});
            return { ok };
          }
          case "session.search": {
            const p = params as DesktopRpcMap["session.search"]["params"];
            const q = p.query.trim().toLowerCase();
            if (!q) return [];
            const out: DesktopRpcMap["session.search"]["result"] = [...sessions.values()]
              .filter(
                (s) =>
                  (!p.projectId || s.summary.projectId === p.projectId) &&
                  (s.summary.title.toLowerCase().includes(q) ||
                    s.messages.some((m) => m.content.toLowerCase().includes(q))),
              )
              .map((s) => ({
                sessionId: s.summary.id,
                snippet: s.summary.title,
              }));
            return out;
          }
          case "session.duplicate": {
            const p = params as DesktopRpcMap["session.duplicate"]["params"];
            const src = sessions.get(p.sessionId);
            if (!src) throw new Error(`Unknown session "${p.sessionId}".`);
            const id = `sess-${Math.random().toString(36).slice(2, 8)}`;
            const dup: SessionDetail = {
              ...src,
              summary: {
                ...src.summary,
                ...duplicateDirectory(src.summary, createScratch),
                id,
                title: `${src.summary.title} (Fork)`,
                pinned: false,
                unreadCount: 0,
                updatedAt: Date.now(),
              },
            };
            sessions.set(id, dup);
            const origin = forkedSwarms.get(p.sessionId) ?? (swarmSnapshot.sessionId === p.sessionId ||
              (!swarmSnapshot.sessionId && p.sessionId === "sess-preview-1") ? swarmSnapshot : undefined);
            if (origin) {
              const fork: SwarmOverviewSnapshot = {
                ...structuredClone(origin), sessionId: id, cwd: dup.summary.cwd, updatedAt: Date.now(),
                active: false, paused: Boolean(origin.paused || origin.active || origin.pendingCount),
                members: origin.members.map((member) => member.state === "working"
                  ? { ...member, state: "frozen" as const } : structuredClone(member)),
              };
              forkedSwarms.set(id, fork);
              emit({ type: "swarm:updated", payload: fork });
            }
            emit({ type: "session:updated", payload: { session: dup.summary } });
            return dup;
          }
          case "session.exportMarkdown": {
            const p = params as DesktopRpcMap["session.exportMarkdown"]["params"];
            const src = sessions.get(p.sessionId);
            if (!src) throw new Error(`Unknown session "${p.sessionId}".`);
            const md = formatSessionAsMarkdown(src, settings.appearance.streamerMode);
            return { ok: true, filePath: p.targetPath ?? `${src.summary.id}.md`, markdown: md };
          }
          case "session.getContextBreakdown": {
            const p = params as DesktopRpcMap["session.getContextBreakdown"]["params"];
            const current = sessions.get(p.sessionId);
            const msgCount = current?.messages.length ?? 0;
            const msgChars =
              current?.messages.reduce((acc, m) => acc + m.content.length, 0) ?? 0;
            const msgTok = Math.ceil(msgChars / 4);
            const total = current?.summary.contextUsedTokens || msgTok;
            return {
              sessionId: p.sessionId,
              systemTokens: 0,
              toolTokens: 0,
              memoryTokens: 0,
              messageTokens: msgTok,
              totalTokens: total,
              windowTokens: current?.summary.contextWindowTokens ?? 200_000,
              toolCount: 4,
              messageCount: msgCount,
              prefixHash: "preview-measured",
            };
          }
          case "session.respondApproval": {
            const p = params as DesktopRpcMap["session.respondApproval"]["params"];
            emit({
              type: "approval:resolved",
              payload: { requestId: p.requestId, sessionId: "sess-preview-1", decision: p.decision },
            });
            return { ok: true };
          }
          case "session.respondQuestion": {
            const p = params as DesktopRpcMap["session.respondQuestion"]["params"];
            emit({
              type: "question:resolved",
              payload: { requestId: p.requestId, sessionId: "sess-preview-1" },
            });
            return { ok: true };
          }
          case "browser.getState": {
            return {
              url: "about:blank",
              title: "Preview Browser",
              loading: false,
              viewport: "desktop",
              width: 1280,
              height: 800,
              elements: [],
              consoleEntries: [],
              userControl: false,
              updatedAt: Date.now(),
            };
          }
          case "browser.act": {
            const p = params as DesktopRpcMap["browser.act"]["params"];
            const nextState = {
              url: p.url ?? "http://localhost:3000",
              title: "Preview Browser",
              loading: false,
              viewport: p.viewport ?? "desktop",
              width: 1280,
              height: 800,
              elements: [],
              consoleEntries: [],
              userControl: p.userControl ?? false,
              updatedAt: Date.now(),
            };
            emit({ type: "browser:updated", payload: nextState });
            return nextState;
          }
          case "browser.clearSession": {
            const clearedState = {
              url: "about:blank",
              title: "Preview Browser",
              loading: false,
              viewport: settings.appearance.browserDefaultViewport ?? ("desktop" as const),
              width: 1280,
              height: 800,
              showWireframes: settings.appearance.browserDefaultWireframes ?? true,
              elements: [],
              consoleEntries: [],
              userControl: false,
              updatedAt: Date.now(),
            };
            emit({ type: "browser:updated", payload: clearedState });
            return clearedState;
          }
          case "computer.capturePreview": {
            return { sources: [] };
          }
          case "ui.auditArtifact": {
            return {
              passed: true,
              totalDefects: 0,
              durationMs: 12,
              viewports: [
                { viewport: "mobile", width: 320, height: 720, defectCount: 0, defects: [] },
                { viewport: "tablet", width: 768, height: 1024, defectCount: 0, defects: [] },
                { viewport: "desktop", width: 1440, height: 900, defectCount: 0, defects: [] },
              ],
            };
          }
          case "router.getConfig":
            return settings.routing;
          case "router.updateConfig": {
            const p = params as DesktopRpcMap["router.updateConfig"]["params"];
            settings = { ...settings, routing: withRoutingEndpoints(
              { ...p.routing, endpoints: settings.routing.endpoints }, p.routing.endpoints,
            ) };
            emit({ type: "settings:updated", payload: settings });
            return settings.routing;
          }
          case "router.simulateRoute":
            return simulateRoute(params as DesktopRpcMap["router.simulateRoute"]["params"]);
          case "router.testEndpoint": {
            const p = params as DesktopRpcMap["router.testEndpoint"]["params"];
            const isLocal = p.baseUrl.includes("127.0.0.1") || p.baseUrl.includes("localhost");
            const hasKey = Boolean(p.apiKey && p.apiKey.trim().length > 4);
            if (!isLocal && !hasKey) {
              return {
                ok: false,
                status: 401,
                latencyMs: 18,
                message: "API key required — paste a valid key and retry.",
              };
            }
            return {
              ok: true,
              status: 200,
              latencyMs: 142,
              message: `Connected (200) in 142ms`,
              discoveredModels: [p.model],
            };
          }
          case "router.copyKeys": {
            const p = params as DesktopRpcMap["router.copyKeys"]["params"];
            const norm = (u: string) => u.trim().replace(/\/+$/, "").toLowerCase();
            const keys = new Set<string>();
            const entries = new Map<string, ProviderKeyEntry>();
            for (const ep of settings.routing.endpoints) {
              if (ep.dialect !== p.dialect || norm(ep.baseUrl) !== norm(p.baseUrl)) continue;
              if (Array.isArray(ep.apiKeyEntries)) {
                for (const entry of ep.apiKeyEntries) {
                  if (p.keyId && entry.id !== p.keyId) continue;
                  const val = entry.keyMasked || entry.key;
                  if (val) keys.add(val);
                  if (entry.key && !entry.key.includes("••••")) entries.set(entry.id, entry);
                }
              } else if (ep.apiKeyMasked || ep.apiKey) {
                keys.add(ep.apiKeyMasked || ep.apiKey!);
                if (ep.apiKey && !ep.apiKey.includes("••••")) {
                  entries.set(ep.id, { id: ep.id, key: ep.apiKey });
                }
              }
            }
            if (p.format === "json") {
              if (!entries.size || typeof navigator === "undefined" || !navigator.clipboard) {
                return { ok: false, count: 0 };
              }
              await navigator.clipboard.writeText(JSON.stringify({ apiKeyEntries: [...entries.values()] }));
              return { ok: true, count: entries.size };
            }
            const list = Array.from(keys);
            if (list.length > 0 && typeof navigator !== "undefined" && navigator.clipboard) {
              void navigator.clipboard.writeText(p.all ? list.join("\n") : list[0]!);
            }
            return { ok: list.length > 0, count: p.all ? list.length : Math.min(1, list.length) };
          }
          case "router.detectSubscriptions": {
            return [
              {
                id: "sub-claude",
                vendor: "claude",
                title: "Claude Subscription",
                subtitle: "Claude Pro / Max / Team official OAuth quota",
                detected: false,
                connected: settings.routing.endpoints.some(
                  (e) => e.billing === "subscription" && e.id.includes("sub-claude"),
                ),
                cliInstalled: false,
                loginCommand: "claude auth login",
                dialect: "anthropic-messages",
                baseUrl: "https://api.anthropic.com",
                defaultModel: "claude-sonnet-5-5",
              },
              {
                id: "sub-chatgpt",
                vendor: "chatgpt",
                title: "ChatGPT / OpenAI CLI",
                subtitle: "ChatGPT Plus / Pro / Team subscription quota",
                detected: false,
                connected: settings.routing.endpoints.some(
                  (e) => e.billing === "subscription" && e.id.includes("sub-chatgpt"),
                ),
                cliInstalled: false,
                loginCommand: "openai auth login",
                dialect: "openai-responses",
                baseUrl: "https://api.openai.com/v1",
                defaultModel: "gpt-6.3a",
              },
              {
                id: "sub-copilot",
                vendor: "copilot",
                title: "GitHub Copilot",
                subtitle: "GitHub Copilot Pro / Enterprise model pool",
                detected: false,
                connected: settings.routing.endpoints.some(
                  (e) => e.billing === "subscription" && e.id.includes("sub-copilot"),
                ),
                cliInstalled: false,
                loginCommand: "gh auth login",
                dialect: "openai-chat",
                baseUrl: "https://api.githubcopilot.com",
                defaultModel: "claude-sonnet-5-5",
              },
              {
                id: "sub-gemini",
                vendor: "gemini",
                title: "Google Gemini CLI",
                subtitle: "Google One AI / Workspace subscription quota",
                detected: false,
                connected: settings.routing.endpoints.some(
                  (e) => e.billing === "subscription" && e.id.includes("sub-gemini"),
                ),
                cliInstalled: false,
                loginCommand: "gemini",
                dialect: "gemini",
                baseUrl: "https://generativelanguage.googleapis.com",
                defaultModel: "gemini-4.0-pro",
              },
            ];
          }
          case "router.connectSubscription": {
            const p = params as DesktopRpcMap["router.connectSubscription"]["params"];
            if (p.action === "launch-login") {
              return {
                ok: true,
                message: `Launched official ${p.vendor} login flow in terminal.`,
                routing: settings.routing,
                subscriptions: [],
              };
            }
            const epId = `ep-sub-${p.vendor}`;
            const nextEndpoint = {
              id: epId,
              label: `${p.vendor.toUpperCase()} Subscription`,
              dialect:
                p.vendor === "claude"
                  ? ("anthropic-messages" as const)
                  : p.vendor === "gemini"
                    ? ("gemini" as const)
                    : ("openai-responses" as const),
              baseUrl:
                p.vendor === "claude"
                  ? "https://api.anthropic.com"
                  : p.vendor === "gemini"
                    ? "https://generativelanguage.googleapis.com"
                    : "https://api.openai.com/v1",
              model: p.model?.trim() || (p.vendor === "claude" ? "claude-sonnet-5-5" : "gpt-6.3a"),
              tier: "flagship" as const,
              billing: "subscription" as const,
              weight: 100,
              priority: 1,
              enabled: true,
              hasApiKey: true,
              apiKeyMasked: "oauth••••sub",
              health: "healthy" as const,
            };
            const nextEndpoints = [
              nextEndpoint,
              ...settings.routing.endpoints.filter((e) => e.id !== epId),
            ];
            settings = {
              ...settings,
              routing: withRoutingEndpoints(settings.routing, nextEndpoints),
            };
            emit({ type: "settings:updated", payload: settings });
            return {
              ok: true,
              message: `Connected ${p.vendor} subscription to routing pool.`,
              endpoint: nextEndpoint,
              routing: settings.routing,
              subscriptions: [],
            };
          }
          case "router.warmupSubscription": {
            const resetAt = Date.now() + 5 * 3_600_000;
            return {
              ok: true,
              message: "5h quota window warmed.",
              latencyMs: 42,
              quotaResetAt: resetAt,
              routing: settings.routing,
              subscriptions: [],
            };
          }
          case "traces.exportOtlp": {
            const json = JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: routeTraces }] }] }, null, 2);
            return {
              ok: true,
              filePath: "otlp-traces-preview.json",
              spanCount: routeTraces.length,
              json,
            };
          }
          case "usage.getLedger":
          case "usage.resetLedger": {
            if (method === "usage.resetLedger") {
              routeTraces.length = 0;
            }
            const emptyRollup = {
              requests: 0,
              errors: 0,
              inputTokens: 0,
              outputTokens: 0,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
              totalTokens: 0,
              estimatedCostUsd: 0,
              savedUsd: 0,
            };
            return {
              updatedAt: Date.now(),
              totals: emptyRollup,
              byDay: {},
              byModel: {},
            };
          }
          case "settings.get":
            return settings;
          case "settings.update": {
            const p = params as DesktopRpcMap["settings.update"]["params"];
            settings = {
              schemaVersion: 1,
              routing: p.patch.routing ? withRoutingEndpoints(
                { ...settings.routing, ...p.patch.routing, endpoints: settings.routing.endpoints },
                p.patch.routing.endpoints ?? settings.routing.endpoints,
              ) : settings.routing,
              execution: p.patch.execution ? { ...settings.execution, ...p.patch.execution } : settings.execution,
              appearance: p.patch.appearance ? { ...settings.appearance, ...p.patch.appearance } : settings.appearance,
              pluginsRegistry: p.patch.pluginsRegistry
                ? { ...settings.pluginsRegistry, ...p.patch.pluginsRegistry }
                : settings.pluginsRegistry,
              projectOverrides: p.patch.projectOverrides ?? settings.projectOverrides,
            };
            emit({ type: "settings:updated", payload: settings });
            return settings;
          }
          case "settings.getEffective": {
            const p = params as DesktopRpcMap["settings.getEffective"]["params"];
            const ov = settings.projectOverrides[p.projectId];
            const eff: EffectiveProjectSettings = {
              projectId: p.projectId,
              hasOverride: Boolean(ov),
              execution: { ...settings.execution, ...(ov?.execution ?? {}) },
              activeRoutingGroupId: ov?.activeRoutingGroupId ?? settings.routing.activeGroupId,
              reasoningEffort: ov?.reasoningEffort ?? "medium",
            };
            return eff;
          }
          case "settings.updateProjectOverride": {
            const p = params as DesktopRpcMap["settings.updateProjectOverride"]["params"];
            settings = {
              ...settings,
              projectOverrides: {
                ...settings.projectOverrides,
                [p.override.projectId]: p.override,
              },
            };
            emit({ type: "settings:updated", payload: settings });
            return settings;
          }
          case "settings.resetProjectOverride": {
            const p = params as DesktopRpcMap["settings.resetProjectOverride"]["params"];
            const next = { ...settings.projectOverrides };
            delete next[p.projectId];
            settings = { ...settings, projectOverrides: next };
            emit({ type: "settings:updated", payload: settings });
            return settings;
          }
          case "swarm.updateMemberModels": {
            const { updates, sessionId } = params as DesktopRpcMap["swarm.updateMemberModels"]["params"];
            const current = forkedSwarms.get(sessionId) ?? swarmSnapshot;
            const edited: SwarmOverviewSnapshot = {
              ...current,
              updatedAt: Date.now(),
              members: current.members.map((member) => {
                const update = updates.find((entry) => entry.name === member.name);
                if (!update) return member;
                const { reasoningEffort, ...rest } = member;
                const effort = update.reasoningEffort === undefined ? reasoningEffort : update.reasoningEffort;
                return {
                  ...rest,
                  ...(update.model === undefined ? {} : update.model === null
                    ? { model: "inherit", modelSource: "main" as const }
                    : { model: update.model, modelSource: "fixed" as const }),
                  ...(effort ? { reasoningEffort: effort } : {}),
                };
              }),
            };
            if (forkedSwarms.has(sessionId)) forkedSwarms.set(sessionId, edited);
            else swarmSnapshot = edited;
            return edited;
          }
          case "swarm.discard":
          case "swarm.resume": {
            const { sessionId } = params as DesktopRpcMap["swarm.resume"]["params"];
            const current = forkedSwarms.get(sessionId) ?? swarmSnapshot;
            if (sessionId !== current.sessionId || !current.paused) throw new Error("No paused swarm.");
            const resume = method === "swarm.resume";
            const changed: SwarmOverviewSnapshot = { ...current, paused: false, discarded: !resume, updatedAt: Date.now(),
              active: resume, pendingCount: 0, members: current.members.map((m) => m.state === "frozen" || m.state === "stopped" || m.state === "working"
                ? { ...m, state: resume ? "working" : "waiting" } : m) };
            if (forkedSwarms.has(sessionId)) forkedSwarms.set(sessionId, changed);
            else swarmSnapshot = changed;
            emit({ type: "swarm:updated", payload: changed });
            return changed;
          }
          case "swarm.readBoard": {
            const { sessionId } = params as DesktopRpcMap["swarm.readBoard"]["params"];
            const { messages } = forkedSwarms.get(sessionId) ?? swarmSnapshot;
            return { messages, total: messages.length, raw: messages.map((m) => JSON.stringify(m)).join("\n") };
          }
          case "swarm.getOverview":
            return forkedSwarms.get((params as DesktopRpcMap["swarm.getOverview"]["params"]).sessionId ?? "") ?? swarmSnapshot;
          case "tasks.list":
            return backgroundTasks;
          case "tasks.sendInput":
          case "tasks.kill": {
            const { taskId } = params as DesktopRpcMap["tasks.kill"]["params"];
            const task = backgroundTasks.find((t) => t.id === taskId);
            if (task?.status !== "running" || task.source !== "command") return { ok: false };
            const updated: BackgroundTaskItem = method === "tasks.kill"
              ? { ...task, status: "stopped", finishedAt: Date.now() }
              : { ...task, logLines: [...task.logLines, `> ${(params as DesktopRpcMap["tasks.sendInput"]["params"]).input.trimEnd()}`] };
            backgroundTasks = backgroundTasks.map((t) => t.id === taskId ? updated : t);
            emit({ type: "task:updated", payload: updated });
            return { ok: true };
          }
          case "scheduled.list":
            return scheduledTasks;
          case "scheduled.create": {
            const p = params as DesktopRpcMap["scheduled.create"]["params"];
            const item: ScheduledTaskItem = {
              id: `sched-${Math.random().toString(36).slice(2, 8)}`,
              name: p.name,
              prompt: p.prompt,
              kind: p.kind,
              ...(p.cronExpression ? { cronExpression: p.cronExpression } : {}),
              ...(p.runAt !== undefined ? { runAt: p.runAt } : {}),
              enabled: true,
              status: "active",
              nextRunAt: p.runAt ?? Date.now() + 3_600_000,
              runCount: 0,
            };
            scheduledTasks = [item, ...scheduledTasks];
            return item;
          }
          case "scheduled.toggle": {
            const p = params as DesktopRpcMap["scheduled.toggle"]["params"];
            let out: ScheduledTaskItem | null = null;
            scheduledTasks = scheduledTasks.map((t) => {
              if (t.id !== p.id) return t;
              out = { ...t, enabled: p.enabled, status: p.enabled ? "active" : "paused" };
              return out;
            });
            if (!out) throw new Error(`Unknown scheduled task "${p.id}".`);
            return out;
          }
          case "scheduled.update": {
            const p = params as DesktopRpcMap["scheduled.update"]["params"];
            let out: ScheduledTaskItem | null = null;
            scheduledTasks = scheduledTasks.map((t) => {
              if (t.id !== p.id) return t;
              const nextKind = p.kind ?? t.kind;
              const nextProj =
                p.projectId === null || p.projectId === ""
                  ? undefined
                  : (p.projectId ?? t.projectId);
              const { projectId: _omitP, ...restT } = t;
              out = {
                ...restT,
                kind: nextKind,
                ...(p.name !== undefined && p.name.trim() ? { name: p.name.trim() } : {}),
                ...(p.prompt !== undefined && p.prompt.trim() ? { prompt: p.prompt.trim() } : {}),
                ...(p.cronExpression !== undefined ? { cronExpression: p.cronExpression } : {}),
                ...(p.runAt !== undefined ? { runAt: p.runAt, nextRunAt: p.runAt } : {}),
                ...(nextProj ? { projectId: nextProj } : {}),
              };
              return out;
            });
            if (!out) throw new Error(`Unknown scheduled task "${p.id}".`);
            return out;
          }
          case "scheduled.runNow": {
            const p = params as DesktopRpcMap["scheduled.runNow"]["params"];
            let out: ScheduledTaskItem | null = null;
            const ranAt = Date.now();
            scheduledTasks = scheduledTasks.map((t) => {
              if (t.id !== p.id) return t;
              out = { ...t, lastRunAt: ranAt, lastStatus: "success", runCount: t.runCount + 1 };
              return out;
            });
            if (!out) throw new Error(`Unknown scheduled task "${p.id}".`);
            const chosenTask: ScheduledTaskItem = out;
            const bgRun: BackgroundTaskItem = {
              id: `sched-run-${Math.random().toString(36).slice(2, 8)}`,
              title: `[Schedule] ${chosenTask.name}`,
              command: chosenTask.prompt,
              cwd: projects[0]?.path ?? "/workspace/zenshi",
              status: "done",
              startedAt: ranAt,
              finishedAt: ranAt + 120,
              exitCode: 0,
              logLines: [`[${new Date(ranAt).toISOString()}] Triggered: ${chosenTask.prompt}`],
              source: "scheduler",
              scheduledTaskId: chosenTask.id,
            };
            backgroundTasks = [bgRun, ...backgroundTasks];
            emit({ type: "task:updated", payload: bgRun });
            return { ok: true, task: chosenTask };
          }
          case "scheduled.delete": {
            const p = params as DesktopRpcMap["scheduled.delete"]["params"];
            scheduledTasks = scheduledTasks.filter((t) => t.id !== p.id);
            return { ok: true };
          }
          case "plugins.list": {
            const { cwd } = params as DesktopRpcMap["plugins.list"]["params"];
            const skills = [...previewSkills.values()].filter(({ source }) => !source.skillEdit?.cwd || source.skillEdit.cwd === cwd);
            return [...skills.map(({ item }) => item), ...plugins];
          }
          case "plugins.openSourceDirectory":
            return { ok: false };
          case "plugins.toggle": {
            const p = params as DesktopRpcMap["plugins.toggle"]["params"];
            const skill = previewSkill(p.id, p.cwd);
            if (skill) {
              skill.item = { ...skill.item, enabled: p.enabled };
              return skill.item;
            }
            let out: PluginCatalogItem | null = null;
            plugins = plugins.map((pl) => {
              if (pl.id !== p.id) return pl;
              out = { ...pl, enabled: p.enabled, installed: true };
              return out;
            });
            if (!out) throw new Error(`Unknown plugin "${p.id}".`);
            return out;
          }
          case "plugins.uninstall": {
            const p = params as DesktopRpcMap["plugins.uninstall"]["params"];
            const skill = previewSkill(p.id, p.cwd);
            if (skill?.item.path) {
              previewSkills.delete(skill.item.path);
              return null;
            }
            const existing = plugins.find((pl) => pl.id === p.id);
            if (!existing) throw new Error(`Unknown plugin "${p.id}".`);
            if (existing.source === "local" && !existing.skillReadOnly) {
              plugins = plugins.filter((pl) => pl.id !== p.id);
              return null;
            }
            let out: PluginCatalogItem | null = null;
            plugins = plugins.map((pl) => {
              if (pl.id !== p.id) return pl;
              out =
                pl.source === "builtin" || pl.skillReadOnly
                  ? { ...pl, enabled: false }
                  : { ...pl, installed: false, enabled: false };
              return out;
            });
            return out;
          }
          case "plugins.installLocal": {
            const p = params as DesktopRpcMap["plugins.installLocal"]["params"];
            const item: PluginCatalogItem = {
              id: `local.${Math.random().toString(36).slice(2, 8)}`,
              name: p.path.split(/[\\/]/).filter(Boolean).pop() ?? "local-plugin",
              version: "0.1.0",
              description: `Linked local plugin (${p.path})`,
              category: p.kind ?? "plugin",
              author: "local",
              installed: true,
              enabled: true,
              verifiedSignature: false,
              source: "local",
              path: p.path,
            };
            plugins = [item, ...plugins];
            return item;
          }
          case "plugins.listSettingsPages": {
            const providers = settings.routing.endpoints.map((ep) => ({
              id: ep.id,
              name: ep.label?.trim() || ep.id,
              ...(ep.providerLabel?.trim() ? { providerLabel: ep.providerLabel.trim() } : {}),
              model: ep.model,
              protocol: ep.dialect,
              ...(ep.baseUrl ? { baseUrl: ep.baseUrl } : {}),
              enabled: ep.enabled !== false,
            }));
            return { pages: [], providers };
          }
          case "plugins.listComposerActions": {
            return { actions: [] };
          }
          case "plugins.invokeSidebarAction":
          case "plugins.invokeComposerAction": {
            return { action: "noop" };
          }
          case "plugin.rpcCall": {
            return { ok: false, error: "Plugin RPC is unavailable in browser preview mode." };
          }
          case "plugins.getConfig": {
            const p = params as DesktopRpcMap["plugins.getConfig"]["params"];
            return { pluginId: p.pluginId, config: {} };
          }
          case "plugins.setConfig": {
            const p = params as DesktopRpcMap["plugins.setConfig"]["params"];
            return { ok: true, pluginId: p.pluginId, config: p.patch };
          }
          case "plugins.installRemote": {
            const p = params as DesktopRpcMap["plugins.installRemote"]["params"];
            const cleanSpec = p.spec.trim();
            const slug =
              cleanSpec
                .replace(/^https?:\/\/github\.com\//i, "")
                .split(/[/@#]/)
                .filter(Boolean)
                .pop() ?? "remote-plugin";
            const item: PluginCatalogItem = {
              id: `${p.sourceKind}.${slug.toLowerCase().replace(/[^a-z0-9._-]/g, "-")}`,
              name: slug,
              version: "1.0.0",
              description:
                p.sourceKind === "dev-link"
                  ? `Live development link (${cleanSpec})`
                  : `Installed from ${p.sourceKind} (${cleanSpec})`,
              category: p.kind ?? "plugin",
              author: p.sourceKind === "github" ? cleanSpec.split("/")[3] ?? "github" : p.sourceKind,
              repository: p.sourceKind === "github" ? cleanSpec : undefined,
              packageName: p.sourceKind === "npm" ? cleanSpec : undefined,
              developmentLink: p.sourceKind === "dev-link" || Boolean(p.developmentLink),
              installed: true,
              enabled: true,
              verifiedSignature: false,
              source: p.sourceKind === "dev-link" ? "local" : "registry",
              path: cleanSpec,
            };
            plugins = [item, ...plugins.filter((pl) => pl.id !== item.id)];
            return item;
          }
          case "plugins.pickPath":
            return { path: null };
          case "plugins.readExtensionSource": {
            const p = params as DesktopRpcMap["plugins.readExtensionSource"]["params"];
            const skill = previewSkill(p.id, p.cwd);
            if (skill) return structuredClone(skill.source);
            const hit = plugins.find((pl) => pl.id === p.id);
            return {
              pluginId: p.id,
              kind: hit?.category === "skill" ? "skill" : hit?.category === "mcp" ? "mcp" : "plugin",
              editable: false,
              sourceText: `# ${hit?.name ?? p.id}\n${hit?.description ?? ""}\n`,
            };
          }
          case "plugins.saveSkill": {
            const p = params as DesktopRpcMap["plugins.saveSkill"]["params"];
            const scope = p.scope ?? "global";
            if (scope === "workspace" && !p.cwd) throw new Error("Select a project before saving a project skill.");
            const original = p.edit && previewSkill(p.edit.id, p.cwd);
            if (p.edit) assertSkillEdit(p, original?.source.skillEdit, original?.item.name ?? "");
            const name = original?.item.name ?? newSkillSlug(p.name);
            const id = scope === "workspace" ? `local.skill.workspace.${name}` : `local.skill.${name}`;
            const root = scope === "workspace" ? `${p.cwd}/.zenshi` : "~/.zenshi/extensions";
            const file = `${root}/skills/${name}/SKILL.md`;
            if (!original && previewSkills.has(file)) throw new Error("A skill with this name already exists.");
            const sourceText = skillSourceForSave(p, original?.source);
            const header = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)(?:\r?\n|$)/.exec(sourceText);
            const field = (key: string) => {
              const raw = new RegExp(`^${key}:[ \\t]*(.+)$`, "m").exec(header?.[1] ?? "")?.[1]?.trim() ?? "";
              return raw.startsWith('"') ? String(JSON.parse(raw)) : raw.replace(/^'|'$/g, "");
            };
            if (!header || field("name") !== name) throw new Error("The skill name cannot be changed while saving.");
            const description = field("description");
            const command = field("command") || field("slashCommand");
            const item: PluginCatalogItem = {
              id, name, version: "0.1.0", description, category: "skill", hasAuxPanel: true,
              author: scope === "workspace" ? "workspace" : "local", installed: true,
              enabled: original?.item.enabled ?? true, verifiedSignature: false, source: "local", path: file,
            };
            previewSkills.set(file, { item, source: {
              pluginId: id, kind: "skill", editable: true, path: file, sourceText,
              skillEdit: { id, path: file, scope, revision: String(++previewRevision), ...(scope === "workspace" ? { cwd: p.cwd } : {}) },
              skillFields: { description, command, bodyOffset: header[0].length, sourceLength: sourceText.length },
            } });
            return item;
          }
          case "mcp.saveServer": {
            const p = params as DesktopRpcMap["mcp.saveServer"]["params"];
            const cleanName = p.name.trim() || "custom-mcp";
            const item: PluginCatalogItem = {
              id: `local.mcp.${cleanName}`,
              name: `MCP: ${cleanName}`,
              version: "1.0.0",
              description:
                p.transport === "http"
                  ? `Streamable HTTP MCP (${p.url ?? ""})`
                  : `Stdio MCP (${p.command ?? "command"})`,
              category: "mcp",
              hasAuxPanel: true,
              author: p.scope === "workspace" ? "workspace" : "local",
              installed: true,
              enabled: true,
              verifiedSignature: false,
              source: "local",
              path: "~/.zenshi/extensions/mcp.json",
            };
            plugins = [item, ...plugins.filter((pl) => pl.id !== item.id)];
            return item;
          }
          case "mcp.cancelTest":
            return { ok: true };
          case "mcp.testServer": {
            const p = params as DesktopRpcMap["mcp.testServer"]["params"];
            return {
              ok: true,
              serverName: p.name ?? p.pluginId ?? "preview-mcp",
              serverVersion: "1.0.0",
              latencyMs: 38,
              tools: [{ name: "ping", description: "Preview MCP connectivity probe" }],
            };
          }
          case "terminal.create": {
            const p = params as DesktopRpcMap["terminal.create"]["params"];
            const info: TerminalSessionInfo = {
              id: `term-${Math.random().toString(36).slice(2, 8)}`,
              title: p.title ?? `PowerShell ${terminals.length + 1}`,
              shell: "PowerShell",
              cwd: p.cwd ?? projects[0]!.path,
              status: "running",
              cols: p.cols ?? 100,
              rows: p.rows ?? 28,
              createdAt: Date.now(),
            };
            terminals = [...terminals, info];
            emitTerminalData(info.id, "system", `Zenshi preview terminal attached (${info.cwd})\n`);
            return info;
          }
          case "terminal.list":
            return terminals;
          case "terminal.getScrollback": {
            const { terminalId, maxChars } = params as DesktopRpcMap["terminal.getScrollback"]["params"];
            const output = terminalOutput.get(terminalId);
            return { scrollback: output?.scrollback.slice(-(maxChars ?? 32_000)) ?? "", offset: output?.offset ?? 0 };
          }
          case "terminal.write": {
            const p = params as DesktopRpcMap["terminal.write"]["params"];
            if (!terminals.some((s) => s.id === p.terminalId && s.status === "running")) return { ok: false };
            emitTerminalData(p.terminalId, "stdout", `$ ${p.data.trim()}\n[preview] command received\n`);
            return { ok: true };
          }
          case "terminal.resize":
            return { ok: true };
          case "terminal.kill": {
            const p = params as DesktopRpcMap["terminal.kill"]["params"];
            if (!terminals.some((s) => s.id === p.terminalId)) return { ok: false };
            terminals = terminals.filter((t) => t.id !== p.terminalId);
            terminalOutput.delete(p.terminalId);
            return { ok: true };
          }
          case "pluginView.open": {
            const p = params as DesktopRpcMap["pluginView.open"]["params"];
            return {
              viewId: p.viewId,
              pluginId: p.pluginId,
              title: p.title,
              partition: `persist:zenshi-view-${p.pluginId}`,
              attached: Boolean(p.bounds),
              byteLength: p.html.length,
              createdAt: Date.now(),
            };
          }
          case "pluginView.attach": {
            const p = params as DesktopRpcMap["pluginView.attach"]["params"];
            return {
              viewId: p.viewId,
              pluginId: "preview",
              title: "Plugin View",
              partition: "persist:zenshi-view-preview",
              attached: true,
              byteLength: 0,
              createdAt: Date.now(),
            };
          }
          case "pluginView.detach":
          case "pluginView.send":
          case "pluginView.close":
          case "shell.openExternal":
            return { ok: true };
          case "updater.getState":
            return updaterState;
          case "updater.setChannel": {
            const p = params as DesktopRpcMap["updater.setChannel"]["params"];
            const ch: UpdateChannel = p.channel;
            const file = ch === "canary" ? "canary.yml" : ch === "beta" ? "beta.yml" : "latest.yml";
            return setUpdaterState({
              channel: ch,
              feedUrl: `https://github.com/Zenshi-dev/zenshi/releases/latest/download/${file}`,
              status: "idle",
              downloadProgressPct: 0,
              availableRelease: undefined,
              downloadedPath: undefined,
              lastError: undefined,
            });
          }
          case "updater.check": {
            const p = params as DesktopRpcMap["updater.check"]["params"];
            const ch = p.channel ?? updaterState.channel;
            const file = ch === "canary" ? "canary.yml" : ch === "beta" ? "beta.yml" : "latest.yml";
            return setUpdaterState({
              channel: ch,
              feedUrl: `https://github.com/Zenshi-dev/zenshi/releases/latest/download/${file}`,
              status: "up-to-date",
              lastCheckedAt: Date.now(),
              lastError: undefined,
            });
          }
          case "updater.download":
            return setUpdaterState({ status: "up-to-date", downloadProgressPct: 100 });
          case "updater.install":
            return {
              ok: true,
              restarting: false,
              message: "Preview mode: no pending desktop update to install.",
            };
          case "updater.rollbackRuntime": {
            const p = params as DesktopRpcMap["updater.rollbackRuntime"]["params"];
            const nextState = setUpdaterState({
              runtime: {
                ...updaterState.runtime,
                lastRollbackReason: p.reason ?? "Manual runtime rollback requested",
                updatedAt: Date.now(),
              },
            });
            return { ok: true, rolledBack: false, state: nextState };
          }
          case "updater.exportDiagnostics": {
            const result: DiagnosticsExportResult = {
              ok: true,
              bundle: {
                schemaVersion: 1,
                generatedAt: new Date().toISOString(),
                appVersion: updaterState.currentVersion,
                channel: updaterState.channel,
                isPackaged: updaterState.isPackaged,
                platform: getWindowInfo().platform,
                arch: "x64",
                osRelease: "preview",
                nodeVersion: "v24",
                electronVersion: null,
                sidecar,
                runtime: updaterState.runtime,
                updaterStatus: updaterState.status,
                recentErrors: [],
                redactedFieldsNote:
                  "API keys, bearer tokens, environment secrets, and conversation prompts are excluded.",
              },
            };
            return result;
          }
        }
      };

      return (await dispatch()) as DesktopRpcMap[M]["result"];
    },

    onEvent(listener: (event: DesktopEvent) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    window: windowControls,
  };
}

/**
 * Typed Renderer RPC client + multiplexed Event Stream hub.
 * Uses `window.zenshiBridge` inside Electron and falls back cleanly to an
 * interactive browser/Vitest preview bridge outside Electron.
 */
export class ZenshiDesktopClient {
  private readonly bridge: ZenshiDesktopBridge;
  readonly isElectron: boolean;

  private readonly typedListeners = new Map<
    DesktopEventType,
    Set<(payload: unknown) => void>
  >();
  // Provider-scoped IDs are shared by models. Keep the latest aggregate even
  // while both routing views are closed, without persisting activity to disk.
  private readonly keyActivity = new Map<string, RouteKeyActivity>();
  readonly routeActivity = new RouteActivity();
  private readonly activeKeyModels = new Map<string, Map<string, number>>();
  private readonly anyListeners = new Set<DesktopAnyEventListener>();
  private readonly unsubscribeBridge: () => void;

  constructor(bridge?: ZenshiDesktopBridge) {
    if (bridge) {
      this.bridge = bridge;
      this.isElectron = true;
    } else if (typeof window !== "undefined" && window.zenshiBridge) {
      this.bridge = window.zenshiBridge;
      this.isElectron = true;
    } else {
      this.bridge = createBrowserPreviewBridge();
      this.isElectron = false;
    }

    this.unsubscribeBridge = this.bridge.onEvent((event) => {
      this.routeActivity.accept(event);
      if (event.type === "route:key-activity") {
        const activity = event.payload;
        const previous = this.keyActivity.get(activity.keyId);
        if (previous && previous.timestamp > activity.timestamp) return;
        this.keyActivity.set(activity.keyId, activity);
        if (!activity.inflight || activity.endpointInflight === undefined) {
          this.activeKeyModels.delete(activity.keyId);
        } else {
          const counts = this.activeKeyModels.get(activity.keyId) ?? new Map<string, number>();
          if (activity.endpointInflight) counts.set(activity.endpointId, activity.endpointInflight);
          else counts.delete(activity.endpointId);
          this.activeKeyModels.set(activity.keyId, counts);
        }
      } else if (event.type === "sidecar:status" && event.payload.state !== "ready") {
        this.keyActivity.clear();
        this.activeKeyModels.clear();
      } else if (event.type === "settings:updated" && this.keyActivity.size) {
        const configured = new Set(event.payload.routing.endpoints.flatMap((endpoint) =>
          endpoint.apiKeyEntries?.map((entry) => entry.id) ?? []));
        for (const key of this.keyActivity.keys()) {
          if (!configured.has(key)) {
            this.keyActivity.delete(key);
            this.activeKeyModels.delete(key);
          }
        }
      }
      const bucket = this.typedListeners.get(event.type);
      if (bucket) {
        for (const fn of [...bucket]) {
          try {
            fn(event.payload);
          } catch {
            // Isolate UI subscriber faults.
          }
        }
      }
      for (const fn of [...this.anyListeners]) {
        try {
          fn(event);
        } catch {
          // Isolate UI subscriber faults.
        }
      }
    });
  }

  get window(): ZenshiWindowControls {
    return this.bridge.window;
  }

  invoke<M extends DesktopRpcMethod>(
    method: M,
    params: DesktopRpcMap[M]["params"],
  ): Promise<DesktopRpcMap[M]["result"]> {
    return this.bridge.invoke(method, params);
  }

  on<K extends DesktopEventType>(
    eventType: K,
    listener: DesktopEventListener<K>,
  ): () => void {
    let bucket = this.typedListeners.get(eventType);
    if (!bucket) {
      bucket = new Set();
      this.typedListeners.set(eventType, bucket);
    }
    const wrapped = listener as (payload: unknown) => void;
    bucket.add(wrapped);
    return () => {
      bucket?.delete(wrapped);
    };
  }

  getRouteKeyActivity(keyId: string, endpointId?: string): RouteKeyActivity | undefined {
    const latest = this.keyActivity.get(keyId);
    if (!latest || !endpointId) return latest;
    const count = latest.endpointInflight === undefined
      ? (latest.endpointId === endpointId ? latest.inflight : 0)
      : (this.activeKeyModels.get(keyId)?.get(endpointId) ?? 0);
    return { ...latest, endpointId, endpointInflight: count };
  }

  onAny(listener: DesktopAnyEventListener): () => void {
    this.anyListeners.add(listener);
    return () => {
      this.anyListeners.delete(listener);
    };
  }

  /** Convenience helper to synchronize DOM classes, localStorage, and Electron titlebar theme. */
  async applyTheme(mode: "light" | "dark" | "system"): Promise<ResolvedTheme> {
    const queryHostTheme =
      typeof window !== "undefined"
        ? new URLSearchParams(window.location.search).get("hostTheme")
        : null;
    const prefersDark =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches;
    const resolved: ResolvedTheme =
      mode === "light" || mode === "dark"
        ? mode
        : queryHostTheme === "dark" || queryHostTheme === "light"
          ? queryHostTheme
          : prefersDark
            ? "dark"
            : "light";

    if (typeof document !== "undefined") {
      const root = document.documentElement;
      root.style.colorScheme = resolved;
      root.dataset.theme = resolved;
      root.classList.toggle("dark", resolved === "dark");
      root.classList.toggle("light", resolved === "light");
      try {
        window.localStorage.setItem("zenshi:theme", mode);
      } catch {
        // Ignore storage restrictions.
      }
      window.dispatchEvent(new CustomEvent("themechange", { detail: { theme: resolved, mode } }));
    }

    await this.bridge.window.setTheme(resolved);
    return resolved;
  }

  /** Convenience helper to trigger routing pool update. */
  updateRouting(routing: RoutingPoolConfig): Promise<RoutingPoolConfig> {
    return this.invoke("router.updateConfig", { routing });
  }

  dispose(): void {
    this.unsubscribeBridge();
    this.typedListeners.clear();
    this.keyActivity.clear();
    this.activeKeyModels.clear();
    this.anyListeners.clear();
  }
}

let sharedClient: ZenshiDesktopClient | null = null;

export function getDesktopClient(): ZenshiDesktopClient {
  if (!sharedClient) {
    sharedClient = new ZenshiDesktopClient();
  }
  return sharedClient;
}

export function createDesktopClient(bridge?: ZenshiDesktopBridge): ZenshiDesktopClient {
  return new ZenshiDesktopClient(bridge);
}
