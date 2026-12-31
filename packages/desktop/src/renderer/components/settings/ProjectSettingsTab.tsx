import React, { useState } from "react";
import {
  Check,
  ChevronDown,
  Copy,
  Folder,
  Pencil,
  Plus,
  Shield,
  ShieldAlert,
  ShieldCheck,
  X,
} from "lucide-react";
import type {
  DesktopSettings,
  PluginCatalogItem,
  ProjectSettingsOverride,
  ProjectWorkspace,
} from "../../../shared/contracts.js";
import type { ZenshiDesktopClient } from "../../lib/client.js";
import { useI18n } from "../../lib/i18n.js";

export interface ProjectSettingsTabProps {
  readonly project: ProjectWorkspace | null;
  readonly settings: DesktopSettings;
  readonly plugins: readonly PluginCatalogItem[];
  readonly client?: ZenshiDesktopClient;
  readonly onSettingsChange?: (next: DesktopSettings) => void;
  readonly onSavedFeedback: (text: string) => void;
  readonly onOpenProjectPermissions: (projectId: string) => void;
}

const CUSTOMIZATION_BUDGET_LIMIT = 20_000;

export function ProjectSettingsTab({
  project,
  settings,
  plugins,
  client,
  onSettingsChange,
  onSavedFeedback,
  onOpenProjectPermissions,
}: ProjectSettingsTabProps): React.ReactElement {
  const { t, locale } = useI18n();
  const isZh = locale.startsWith("zh");

  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [expandedGroups, setExpandedGroups] = useState<ReadonlySet<string>>(() => new Set());
  const [skillsOpen, setSkillsOpen] = useState(true);
  const [copiedSkillId, setCopiedSkillId] = useState<string | null>(null);

  if (!project) {
    return (
      <div className="py-12 text-center text-sm text-zenshi-muted">
        {isZh ? "暂未打开任何项目工作区。" : "No project workspaces opened yet."}
      </div>
    );
  }

  const projOverride = settings.projectOverrides[project.id];
  const displayName = projOverride?.customName?.trim() || project.name;
  const isTrusted = projOverride?.trusted === true;
  const extraFolders = projOverride?.extraFolders ?? [];
  const allFolders = [
    { path: project.path, label: `${project.name}/`, isPrimary: true },
    ...extraFolders.map((f) => ({
      path: f,
      label: `${f.split(/[\\/]/).filter(Boolean).pop() ?? f}/`,
      isPrimary: false,
    })),
  ];

  const savePatch = (patch: Partial<ProjectSettingsOverride>) => {
    const nextOverride: ProjectSettingsOverride = {
      ...(projOverride ?? { projectId: project.id }),
      ...patch,
      projectId: project.id,
    };
    const nextSettings: DesktopSettings = {
      ...settings,
      projectOverrides: {
        ...settings.projectOverrides,
        [project.id]: nextOverride,
      },
    };
    onSettingsChange?.(nextSettings);
    onSavedFeedback(t("settings.saved"));
    if (client) {
      void client
        .invoke("settings.updateProjectOverride", { override: nextOverride })
        .then((updated) => onSettingsChange?.(updated))
        .catch(() => {});
    }
  };

  const installedSkills = plugins.filter((p) => p.category === "skill" && p.installed);
  const installedMcps = plugins.filter((p) => p.category === "mcp" && p.installed);
  const skillItems = installedSkills
    .map((p) => ({
      id: p.id,
      name: p.name,
      desc: isZh && p.descriptionZh ? p.descriptionZh : p.description,
      source: p.source,
      author: p.author,
      tokens: Math.max(85, Math.round((p.name.length + p.description.length) * 1.6)),
    }))
    .sort((a, b) => b.tokens - a.tokens);
  const mcpItems = installedMcps
    .map((p) => ({
      id: p.id,
      name: p.name,
      desc: isZh && p.descriptionZh ? p.descriptionZh : p.description,
      tokens: Math.max(140, (p.capabilities?.length ?? 2) * 120 + p.description.length),
    }))
    .sort((a, b) => b.tokens - a.tokens);

  const skillTokens = skillItems.reduce((sum, x) => sum + x.tokens, 0);
  const mcpTokens = mcpItems.reduce((sum, x) => sum + x.tokens, 0);
  const totalTokens = skillTokens + mcpTokens;
  const totalPct = Math.min(100, (totalTokens / CUSTOMIZATION_BUDGET_LIMIT) * 100);
  const skillPct = (skillTokens / CUSTOMIZATION_BUDGET_LIMIT) * 100;
  const mcpPct = (mcpTokens / CUSTOMIZATION_BUDGET_LIMIT) * 100;

  const toggleGroup = (gid: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(gid)) next.delete(gid);
      else next.add(gid);
      return next;
    });
  };

  return (
    <div className="space-y-6" data-testid="settings-project-view">
      {/* Header + Inline Rename */}
      <div>
        <div className="flex items-center gap-2">
          {editingName ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const clean = nameDraft.trim();
                if (clean) savePatch({ customName: clean });
                setEditingName(false);
              }}
              className="flex items-center gap-1.5"
            >
              <input
                type="text"
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                autoFocus
                aria-label={isZh ? "项目名称" : "Project name"}
                className="h-8 rounded-md border border-zenshi-border-strong bg-zenshi-bg px-2.5 font-display text-base font-medium text-zenshi-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zenshi-primary/40"
              />
              <button
                type="submit"
                className="inline-flex h-8 items-center rounded-md bg-zenshi-primary px-2.5 text-xs font-medium text-zenshi-primary-fg"
              >
                {t("settings.save")}
              </button>
              <button
                type="button"
                onClick={() => setEditingName(false)}
                className="inline-flex h-8 items-center rounded-md border border-zenshi-border px-2.5 text-xs text-zenshi-muted hover:text-zenshi-fg"
              >
                {t("common.cancel")}
              </button>
            </form>
          ) : (
            <>
              <h2 className="font-display text-xl font-medium tracking-tight text-zenshi-fg">
                {displayName}
              </h2>
              <button
                type="button"
                aria-label={isZh ? "重命名项目" : "Rename project"}
                title={isZh ? "重命名项目" : "Rename project"}
                onClick={() => {
                  setNameDraft(displayName);
                  setEditingName(true);
                }}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zenshi-muted transition-colors hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </>
          )}
        </div>
        <p className="mt-1 max-w-[65ch] text-xs text-zenshi-muted">
          {isZh ? "管理项目文件夹和设置。" : "Manage project folders and settings."}
        </p>
      </div>

      {/* Folders & Trust Card */}
      <div className="space-y-2">
        <div className="text-xs font-medium text-zenshi-fg">{isZh ? "文件夹" : "Folders"}</div>
        <div className="overflow-hidden rounded-xl border border-zenshi-border bg-zenshi-card">
          <div className="divide-y divide-zenshi-border">
            {allFolders.map((folder) => (
              <div
                key={folder.path}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <Folder className="h-4 w-4 shrink-0 text-zenshi-muted" aria-hidden="true" />
                  <span className="truncate font-medium text-zenshi-fg" title={folder.path}>
                    {folder.label}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {isTrusted ? (
                    <span className="inline-flex items-center gap-1 text-zenshi-success">
                      <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{isZh ? "受信任" : "Trusted"}</span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-zenshi-warning">
                      <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{isZh ? "不受信任" : "Untrusted"}</span>
                    </span>
                  )}
                  <button
                    type="button"
                    data-testid="project-trust-toggle-btn"
                    onClick={() => savePatch({ trusted: !isTrusted })}
                    className="inline-flex h-7 items-center rounded-md px-2 text-xs font-medium text-zenshi-fg-secondary transition-colors hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                  >
                    {isTrusted ? (isZh ? "取消信任" : "Revoke") : isZh ? "信任" : "Trust"}
                  </button>
                  {!folder.isPrimary ? (
                    <button
                      type="button"
                      aria-label={isZh ? "移除文件夹" : "Remove folder"}
                      onClick={() =>
                        savePatch({
                          extraFolders: extraFolders.filter((p) => p !== folder.path),
                        })
                      }
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-danger"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
          <button
            type="button"
            data-testid="project-add-folder-btn"
            onClick={() => {
              if (!client) return;
              void client
                .invoke("projects.pickDirectory", {})
                .then((res) => {
                  if (
                    res.path &&
                    res.path !== project.path &&
                    !extraFolders.includes(res.path)
                  ) {
                    savePatch({ extraFolders: [...extraFolders, res.path] });
                  }
                })
                .catch(() => {});
            }}
            className="flex h-10 w-full items-center justify-center gap-1.5 border-t border-zenshi-border bg-[var(--zenshi-fill-subtle)] text-xs font-medium text-zenshi-fg-secondary transition-colors hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{isZh ? "添加文件夹" : "Add folder"}</span>
          </button>
        </div>
      </div>

      {/* Customizations Token Budget Card */}
      <div className="space-y-2">
        <div className="text-xs font-medium text-zenshi-fg">
          {isZh ? "插件与自定义项" : "Customizations"}
        </div>
        <div
          data-testid="project-token-budget-card"
          className="space-y-3 rounded-xl border border-zenshi-border bg-zenshi-card px-4 py-3.5"
        >
          <p className="max-w-[65ch] text-xs leading-relaxed text-zenshi-muted">
            {isZh
              ? "下方明细显示了来自规则、技能和 MCP 等自定义项的 token 使用情况。如果超出预算，大型规则将自动降级为路径指针，大型自定义项将被自动排除。"
              : "Breakdown of context tokens used by rules, skills, and MCP tools. If the budget is exceeded, large rules are demoted to path pointers and oversized items are excluded."}
          </p>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-zenshi-fg">
                {isZh ? "自定义项" : "Customizations"}
              </span>
              <span className="font-mono tabular-nums text-zenshi-muted">
                {totalTokens.toLocaleString()} / {CUSTOMIZATION_BUDGET_LIMIT.toLocaleString()}{" "}
                {isZh ? "个 token" : "tokens"} ({totalPct.toFixed(1)}%)
              </span>
            </div>
            <div className="flex h-2 w-full overflow-hidden rounded-full bg-[var(--zenshi-fill-muted)]">
              {skillTokens > 0 ? (
                <div
                  className="h-full bg-zenshi-primary transition-all duration-300"
                  style={{ width: `${Math.min(100, skillPct)}%` }}
                  title={`Skills: ${skillTokens.toLocaleString()}`}
                />
              ) : null}
              {mcpTokens > 0 ? (
                <div
                  className="h-full bg-zenshi-success transition-all duration-300"
                  style={{ width: `${Math.min(100 - Math.min(100, skillPct), mcpPct)}%` }}
                  title={`MCP Tools: ${mcpTokens.toLocaleString()}`}
                />
              ) : null}
            </div>
          </div>

          <div className="space-y-1.5 pt-1 text-xs">
            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="h-2 w-2 shrink-0 rounded-full bg-zenshi-primary" aria-hidden="true" />
                  <span className="text-zenshi-fg">Skills</span>
                  <span className="font-mono tabular-nums text-zenshi-muted">
                    ({skillTokens.toLocaleString()} {isZh ? "个 token" : "tokens"}){" "}
                    {skillPct.toFixed(1)}%
                  </span>
                </div>
                {skillItems.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => toggleGroup("skills")}
                    className="text-xs font-medium text-zenshi-primary hover:underline"
                  >
                    {expandedGroups.has("skills")
                      ? isZh
                        ? "收起明细"
                        : "Hide details"
                      : isZh
                        ? `显示 ${skillItems.length} 项明细`
                        : `Show ${skillItems.length} details`}
                  </button>
                ) : null}
              </div>
              {expandedGroups.has("skills") ? (
                <div className="mt-1.5 ml-4 max-h-40 space-y-1 overflow-y-auto border-l border-zenshi-border pl-3 text-[11px]">
                  {skillItems.map((it) => (
                    <div key={it.id} className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono text-zenshi-fg-secondary">{it.name}</span>
                      <span className="shrink-0 font-mono tabular-nums text-zenshi-muted">
                        {it.tokens.toLocaleString()} tok
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>

            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="h-2 w-2 shrink-0 rounded-full bg-zenshi-success" aria-hidden="true" />
                  <span className="text-zenshi-fg">MCP Tools</span>
                  <span className="font-mono tabular-nums text-zenshi-muted">
                    ({mcpTokens.toLocaleString()} {isZh ? "个 token" : "tokens"}){" "}
                    {mcpPct.toFixed(1)}%
                  </span>
                </div>
                {mcpItems.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => toggleGroup("mcp")}
                    className="text-xs font-medium text-zenshi-primary hover:underline"
                  >
                    {expandedGroups.has("mcp")
                      ? isZh
                        ? "收起明细"
                        : "Hide details"
                      : isZh
                        ? `显示 ${mcpItems.length} 项明细`
                        : `Show ${mcpItems.length} details`}
                  </button>
                ) : null}
              </div>
              {expandedGroups.has("mcp") ? (
                <div className="mt-1.5 ml-4 max-h-40 space-y-1 overflow-y-auto border-l border-zenshi-border pl-3 text-[11px]">
                  {mcpItems.map((it) => (
                    <div key={it.id} className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono text-zenshi-fg-secondary">{it.name}</span>
                      <span className="shrink-0 font-mono tabular-nums text-zenshi-muted">
                        {it.tokens.toLocaleString()} tok
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      {/* Collapsible Skills List */}
      <div className="space-y-2">
        <button
          type="button"
          onClick={() => setSkillsOpen((v) => !v)}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-zenshi-fg hover:text-zenshi-primary"
        >
          <span>Skill</span>
          <span className="rounded-md bg-[var(--zenshi-fill-subtle)] px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-zenshi-muted">
            {skillItems.length}
          </span>
          <ChevronDown
            className={`h-3.5 w-3.5 text-zenshi-muted transition-transform duration-150 ${
              skillsOpen ? "rotate-0" : "-rotate-90"
            }`}
            aria-hidden="true"
          />
        </button>

        {skillsOpen ? (
          skillItems.length === 0 ? (
            <div className="rounded-xl border border-zenshi-border bg-zenshi-card px-4 py-4 text-xs text-zenshi-muted">
              {isZh ? "当前未安装任何 Skill。" : "No installed skills yet."}
            </div>
          ) : (
            <div className="divide-y divide-zenshi-border rounded-xl border border-zenshi-border bg-zenshi-card">
              {skillItems.map((sk) => (
                <div
                  key={sk.id}
                  className="flex items-start justify-between gap-3 px-4 py-3"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-xs font-medium text-zenshi-fg">
                        {sk.name}
                      </span>
                      <span className="rounded-md bg-[var(--zenshi-accent-soft)] px-1.5 py-0.5 text-[11px] font-medium text-zenshi-primary">
                        {sk.source === "local"
                          ? isZh
                            ? "本地"
                            : "Local"
                          : isZh
                            ? "全局"
                            : "Global"}
                      </span>
                      {sk.author && sk.author !== "local" ? (
                        <span className="rounded-md bg-[var(--zenshi-fill-subtle)] px-1.5 py-0.5 text-[11px] text-zenshi-muted">
                          {isZh ? `插件: ${sk.author}` : `Plugin: ${sk.author}`}
                        </span>
                      ) : null}
                    </div>
                    <p className="line-clamp-2 max-w-[65ch] text-xs leading-relaxed text-zenshi-muted">
                      {sk.desc}
                    </p>
                  </div>
                  <button
                    type="button"
                    title={isZh ? "复制 Skill 名称" : "Copy skill name"}
                    aria-label={isZh ? `复制 ${sk.name}` : `Copy ${sk.name}`}
                    onClick={() => {
                      if (typeof navigator !== "undefined" && navigator.clipboard) {
                        void navigator.clipboard.writeText(sk.name);
                      }
                      setCopiedSkillId(sk.id);
                      setTimeout(() => setCopiedSkillId(null), 1200);
                    }}
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zenshi-muted transition-colors hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                  >
                    {copiedSkillId === sk.id ? (
                      <Check className="h-3.5 w-3.5 text-zenshi-success" aria-hidden="true" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                  </button>
                </div>
              ))}
            </div>
          )
        ) : null}
      </div>

      {/* Quick Link to Project Execution Permissions */}
      <div className="flex items-center justify-between rounded-xl border border-zenshi-border bg-zenshi-card px-4 py-3 text-xs">
        <div className="min-w-0">
          <div className="font-medium text-zenshi-fg">
            {isZh ? "项目级权限与沙箱覆盖" : "Project Permissions & Sandbox Overrides"}
          </div>
          <div className="text-zenshi-muted">
            {isZh
              ? "为此项目单独配置命令审批、文件边界与默认路由组。"
              : "Configure per-project command approvals, file policies, and routing overrides."}
          </div>
        </div>
        <button
          type="button"
          onClick={() => onOpenProjectPermissions(project.id)}
          className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-zenshi-border-strong bg-zenshi-bg px-3 text-xs font-medium text-zenshi-fg hover:bg-[var(--zenshi-hover)]"
        >
          <Shield className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
          <span>{isZh ? "配置权限" : "Permissions"}</span>
        </button>
      </div>
    </div>
  );
}
