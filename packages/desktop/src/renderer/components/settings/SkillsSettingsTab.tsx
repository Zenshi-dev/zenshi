import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FileText,
  FolderOpen,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type { PluginCatalogItem, SkillEditTarget } from "../../../shared/contracts.js";
import { skillDraft } from "../../../shared/skill-editor.js";
import type { ZenshiDesktopClient } from "../../lib/client.js";
import { useI18n } from "../../lib/i18n.js";

export interface SkillsSettingsTabProps {
  readonly client?: ZenshiDesktopClient;
  readonly activeCwd?: string;
  readonly onTryInChat?: (slashPrompt: string) => void;
  readonly onNotify?: (message: string) => void;
}

type SkillScopeFilter = "all" | "builtin" | "local" | "registry";

interface SkillEditorState {
  readonly open: boolean;
  readonly mode: "create" | "edit";
  readonly edit?: SkillEditTarget;
  readonly cwd?: string;
  readonly name: string;
  readonly description: string;
  readonly slash: string;
  readonly body: string;
  readonly scope: "global" | "workspace";
}

function estimateSkillTokens(items: readonly PluginCatalogItem[]): number {
  let chars = 0;
  for (const s of items) {
    if (!s.enabled) continue;
    chars += s.name.length + s.description.length + 6;
  }
  return Math.ceil(chars / 3.6);
}

export function SkillsSettingsTab({
  client,
  activeCwd,
  onTryInChat,
  onNotify,
}: SkillsSettingsTabProps) {
  const { locale } = useI18n();
  const isZh = locale.startsWith("zh");

  const [skills, setSkills] = useState<readonly PluginCatalogItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [scopeFilter, setScopeFilter] = useState<SkillScopeFilter>("all");
  const [saving, setSaving] = useState(false);
  const [editorError, setEditorError] = useState("");
  const editRequest = useRef(0);
  const listRequest = useRef(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [previewTextById, setPreviewTextById] = useState<Record<string, string>>({});

  const [editor, setEditor] = useState<SkillEditorState>({
    open: false,
    mode: "create",
    name: "",
    description: "",
    slash: "",
    body: "",
    scope: "global",
  });

  const refreshSkills = useCallback(async () => {
    if (!client) return;
    const request = ++listRequest.current;
    setLoading(true);
    try {
      const list = await client.invoke("plugins.list", activeCwd ? { cwd: activeCwd } : {});
      if (request === listRequest.current) setSkills(list.filter((item) => item.category === "skill"));
    } catch {
      // Ignore offline preview failures
    } finally {
      if (request === listRequest.current) setLoading(false);
    }
  }, [client, activeCwd]);

  useEffect(() => {
    setSkills([]);
    setExpandedId(null);
    setPreviewTextById({});
    setEditorError("");
    void refreshSkills();
    return () => {
      editRequest.current++;
      listRequest.current++;
    };
  }, [refreshSkills]);

  const filteredSkills = useMemo(() => {
    const q = search.trim().toLowerCase();
    return skills.filter((s) => {
      if (scopeFilter !== "all" && s.source !== scopeFilter) return false;
      if (!q) return true;
      return `${s.name} ${s.description} ${s.descriptionZh ?? ""} ${s.author}`.toLowerCase().includes(q);
    });
  }, [scopeFilter, search, skills]);

  const catalogTokens = useMemo(() => estimateSkillTokens(skills), [skills]);
  const enabledCount = useMemo(() => skills.filter((s) => s.enabled).length, [skills]);

  const handleToggleSkill = async (item: PluginCatalogItem) => {
    if (!client) return;
    setBusyId(item.id);
    try {
      const updated = await client.invoke("plugins.toggle", {
        id: item.id,
        enabled: !item.enabled,
        ...(activeCwd ? { cwd: activeCwd } : {}),
      });
      setSkills((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      onNotify?.(
        updated.enabled
          ? isZh
            ? `已启用技能 ${updated.name}`
            : `Enabled ${updated.name}`
          : isZh
            ? `已停用技能 ${updated.name}`
            : `Disabled ${updated.name}`,
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleExpandPreview = async (item: PluginCatalogItem) => {
    if (expandedId === item.id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(item.id);
    if (!client || previewTextById[item.id]) return;
    const request = listRequest.current;
    try {
      const snap = await client.invoke("plugins.readExtensionSource", {
        id: item.id,
        ...(activeCwd ? { cwd: activeCwd } : {}),
      });
      if (request !== listRequest.current || (item.path && snap.path !== item.path)) return;
      setPreviewTextById((prev) => ({ ...prev, [item.id]: snap.sourceText }));
    } catch {
      if (request === listRequest.current) setPreviewTextById((prev) => ({ ...prev, [item.id]: "" }));
    }
  };

  const handleOpenEdit = async (item: PluginCatalogItem) => {
    if (!client || saving) return;
    const request = ++editRequest.current;
    setEditorError("");
    try {
      const snap = await client.invoke("plugins.readExtensionSource", {
        id: item.id,
        ...(activeCwd ? { cwd: activeCwd } : {}),
      });
      if (request !== editRequest.current) return;
      setEditor({ open: true, mode: "edit", cwd: activeCwd, ...skillDraft(item, snap) });
    } catch {
      if (request === editRequest.current) {
        setEditorError(isZh ? "无法完整读取此技能，请刷新后重试。" : "Could not load the complete skill. Refresh and try again.");
      }
    }
  };

  const closeEditor = () => {
    editRequest.current++;
    setEditorError("");
    setEditor((prev) => ({ ...prev, open: false }));
  };

  const handleSaveEditor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!client || saving || !editor.name.trim() || !editor.description.trim() ||
        (editor.mode === "edit" && !editor.edit) || editor.cwd !== activeCwd) return;
    const request = ++editRequest.current;
    setSaving(true);
    setEditorError("");
    try {
      const saved = await client.invoke("plugins.saveSkill", {
        name: editor.name,
        description: editor.description,
        slash: editor.slash,
        body: editor.body,
        scope: editor.scope,
        ...(editor.edit ? { edit: editor.edit } : {}),
        ...(editor.scope === "workspace" ? { cwd: editor.cwd } : {}),
      });
      if (request !== editRequest.current) return;
      setEditor((prev) => ({ ...prev, open: false }));
      setPreviewTextById({});
      setExpandedId(null);
      onNotify?.(isZh ? `已保存技能 ${saved.name}` : `Saved skill ${saved.name}`);
      await refreshSkills();
    } catch (err) {
      if (request === editRequest.current) setEditorError(err instanceof Error ? err.message : (isZh ? "保存技能失败" : "Failed to save skill."));
    } finally {
      setSaving(false);
    }
  };

  const handleImportSkill = async () => {
    if (!client) return;
    try {
      const picked = await client.invoke("plugins.pickPath", { kind: "skill" });
      if (!picked.path) return;
      await client.invoke("plugins.installLocal", { path: picked.path, kind: "skill" });
      onNotify?.(isZh ? "已导入技能" : "Skill imported");
      await refreshSkills();
    } catch {
      onNotify?.(isZh ? "导入失败，请确认包含 SKILL.md" : "Import failed: missing SKILL.md");
    }
  };

  const handleDeleteSkill = async (item: PluginCatalogItem) => {
    if (!client || item.source === "builtin" || item.skillReadOnly) return;
    setBusyId(item.id);
    try {
      await client.invoke("plugins.uninstall", { id: item.id, ...(activeCwd ? { cwd: activeCwd } : {}) });
      setSkills((prev) => prev.filter((s) => s.id !== item.id));
      onNotify?.(isZh ? `已移除 ${item.name}` : `Removed ${item.name}`);
    } finally {
      setBusyId(null);
    }
  };

  const scopeBadgeLabel = (s: PluginCatalogItem): string => {
    if (s.source === "builtin") return isZh ? "内置" : "Built-in";
    if (s.skillOrigin === "workspace-agents") return isZh ? "项目 · .agents" : "Project · .agents";
    if (s.skillOrigin === "global-agents") return isZh ? "全局 · .agents" : "Global · .agents";
    if (s.skillOrigin === "workspace-declared" || s.id.startsWith("local.skill.workspace.")) return isZh ? "项目" : "Workspace";
    if (s.source === "registry") return isZh ? "市场" : "Registry";
    return isZh ? "全局" : "Global";
  };

  return (
    <div className="space-y-5" data-testid="settings-skills-panel">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <h2 className="font-display text-xl font-medium tracking-tight text-zenshi-fg">
            {isZh ? "技能" : "Skills"}
          </h2>
          <span className="rounded-md bg-[var(--zenshi-fill-subtle)] px-2 py-0.5 font-mono text-[11px] tabular-nums text-zenshi-muted">
            {enabledCount}/{skills.length} · ~{catalogTokens} tok
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleImportSkill()}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zenshi-border bg-zenshi-card px-2.5 text-xs font-medium text-zenshi-fg-secondary transition-colors hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
          >
            <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{isZh ? "导入" : "Import"}</span>
          </button>
          <button
            type="button"
            data-testid="settings-create-skill-btn"
            disabled={saving}
            onClick={() => {
              editRequest.current++;
              setEditorError("");
              setEditor({
                open: true,
                mode: "create",
                cwd: activeCwd,
                name: "",
                description: "",
                slash: "",
                body: "",
                scope: activeCwd ? "workspace" : "global",
              });
            }}
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-zenshi-primary px-3 text-xs font-medium text-zenshi-primary-fg transition-opacity hover:opacity-90"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{isZh ? "新建技能" : "New Skill"}</span>
          </button>
        </div>
      </div>

      {/* Filter & Search Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center gap-0.5 rounded-md border border-zenshi-border bg-[var(--zenshi-fill-subtle)] p-0.5">
          {(
            [
              { id: "all", zh: "全部", en: "All" },
              { id: "builtin", zh: "内置", en: "Built-in" },
              { id: "local", zh: "本地", en: "Local" },
              { id: "registry", zh: "市场", en: "Registry" },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setScopeFilter(opt.id)}
              className={`inline-flex h-7 items-center rounded-md px-2.5 text-xs transition-colors ${
                scopeFilter === opt.id
                  ? "bg-zenshi-card font-medium text-zenshi-fg"
                  : "text-zenshi-muted hover:text-zenshi-fg"
              }`}
            >
              {isZh ? opt.zh : opt.en}
            </button>
          ))}
        </div>

        <div className="relative flex w-full items-center sm:w-56">
          <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={isZh ? "搜索技能…" : "Filter skills…"}
            className="h-8 w-full rounded-md border border-zenshi-border bg-zenshi-bg pl-8 pr-2.5 text-xs text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)]"
          />
        </div>
      </div>

      {editorError ? <p role="alert" className="text-xs text-zenshi-danger">{editorError}</p> : null}
      {editor.open && editor.cwd !== activeCwd ? (
        <p role="alert" className="text-xs text-zenshi-danger">
          {isZh ? "项目已切换。请返回原项目保存，或重新打开技能。" : "Project changed. Return to the original project to save or reopen the skill."}
        </p>
      ) : null}
      {/* Structured Create / Edit Modal Sheet */}
      {editor.open ? (
        <form
          onSubmit={(e) => void handleSaveEditor(e)}
          data-testid="skill-editor-form"
          className="space-y-3 rounded-xl border border-zenshi-border-strong bg-zenshi-bg p-4 text-xs"
        >
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-sm font-medium text-zenshi-fg">
              <Sparkles className="h-4 w-4 text-zenshi-primary" aria-hidden="true" />
              <span>
                {editor.mode === "create"
                  ? isZh
                    ? "新建 SKILL.md 技能"
                    : "Create SKILL.md"
                  : isZh
                    ? `编辑技能 · ${editor.name}`
                    : `Edit ${editor.name}`}
              </span>
            </span>
            <button
              type="button"
              disabled={saving}
              onClick={closeEditor}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="block">
              <span className="mb-1 block font-medium text-zenshi-fg-secondary">
                {isZh ? "标识名称" : "Name"}
              </span>
              <input
                type="text"
                required
                disabled={editor.mode === "edit"}
                value={editor.name}
                onChange={(e) => setEditor((prev) => ({ ...prev, name: e.target.value }))}
                placeholder="code-review"
                className="h-8 w-full rounded-md border border-zenshi-border-strong bg-zenshi-card px-2.5 font-mono text-xs text-zenshi-fg disabled:opacity-60"
              />
            </label>

            <label className="block">
              <span className="mb-1 block font-medium text-zenshi-fg-secondary">
                {isZh ? "斜杠指令（可选）" : "Slash (optional)"}
              </span>
              <input
                type="text"
                value={editor.slash}
                onChange={(e) => setEditor((prev) => ({ ...prev, slash: e.target.value }))}
                placeholder="/review"
                className="h-8 w-full rounded-md border border-zenshi-border-strong bg-zenshi-card px-2.5 font-mono text-xs text-zenshi-fg"
              />
            </label>

            <div className="block">
              <span className="mb-1 block font-medium text-zenshi-fg-secondary">
                {isZh ? "保存范围" : "Scope"}
              </span>
              <div className="inline-flex h-8 w-full rounded-md border border-zenshi-border-strong bg-zenshi-card p-0.5">
                <button
                  type="button"
                  disabled={editor.mode === "edit"}
                  onClick={() => setEditor((prev) => ({ ...prev, scope: "global" }))}
                  className={`flex-1 rounded-md text-xs ${
                    editor.scope === "global"
                      ? "bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                      : "text-zenshi-muted"
                  }`}
                >
                  {isZh ? "全局" : "Global"}
                </button>
                <button
                  type="button"
                  disabled={!activeCwd || editor.mode === "edit"}
                  onClick={() => setEditor((prev) => ({ ...prev, scope: "workspace" }))}
                  className={`flex-1 rounded-md text-xs disabled:opacity-40 ${
                    editor.scope === "workspace"
                      ? "bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                      : "text-zenshi-muted"
                  }`}
                >
                  {isZh ? "项目" : "Project"}
                </button>
              </div>
            </div>
          </div>

          <label className="block">
            <span className="mb-1 block font-medium text-zenshi-fg-secondary">
              {isZh ? "触发描述" : "Description"}
            </span>
            <input
              type="text"
              required
              value={editor.description}
              onChange={(e) => setEditor((prev) => ({ ...prev, description: e.target.value }))}
              placeholder={isZh ? "简明描述何时调用此技能…" : "Concise trigger description…"}
              className="h-8 w-full rounded-md border border-zenshi-border-strong bg-zenshi-card px-2.5 text-xs text-zenshi-fg"
            />
          </label>

          <label className="block">
            <span className="mb-1 block font-medium text-zenshi-fg-secondary">
              {isZh ? "技能指令正文 (Markdown)" : "Instructions Body (Markdown)"}
            </span>
            <textarea
              rows={7}
              value={editor.body}
              onChange={(e) => setEditor((prev) => ({ ...prev, body: e.target.value }))}
              placeholder={isZh ? "## 执行流程\n1. ..." : "## Workflow\n1. ..."}
              className="w-full resize-y rounded-md border border-zenshi-border-strong bg-zenshi-card px-3 py-2 font-mono text-xs leading-relaxed text-zenshi-fg"
            />
          </label>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={closeEditor}
              className="h-8 rounded-md border border-zenshi-border px-3 text-xs text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)]"
            >
              {isZh ? "取消" : "Cancel"}
            </button>
            <button
              type="submit"
              disabled={saving || editor.cwd !== activeCwd || (editor.mode === "edit" && !editor.edit)}
              className="h-8 rounded-md bg-zenshi-primary px-3.5 text-xs font-medium text-zenshi-primary-fg hover:opacity-90 disabled:opacity-50"
            >
              {saving ? (isZh ? "保存中…" : "Saving…") : isZh ? "保存" : "Save"}
            </button>
          </div>
        </form>
      ) : null}

      {/* Skills List */}
      <div className="divide-y divide-zenshi-border rounded-xl border border-zenshi-border bg-zenshi-card">
        {loading && skills.length === 0 ? (
          <div className="px-4 py-6 text-center text-xs text-zenshi-muted">
            {isZh ? "正在加载技能目录…" : "Loading skills…"}
          </div>
        ) : filteredSkills.length === 0 ? (
          <div className="px-4 py-6 text-center text-xs text-zenshi-muted">
            {isZh ? "未找到匹配的技能" : "No skills match your filter"}
          </div>
        ) : (
          filteredSkills.map((item) => {
            const isExpanded = expandedId === item.id;
            const desc = isZh && item.descriptionZh ? item.descriptionZh : item.description;
            return (
              <div key={item.id} className="px-4 py-3">
                <div className="flex items-start justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => void handleExpandPreview(item)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-medium text-zenshi-fg">
                        {item.name}
                      </span>
                      <span className="rounded-md bg-[var(--zenshi-fill-subtle)] px-1.5 py-0.5 text-[11px] text-zenshi-muted">
                        {scopeBadgeLabel(item)}
                      </span>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-zenshi-fg-secondary">{desc}</p>
                  </button>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {onTryInChat && item.enabled && item.skillSlash !== null ? (
                      <button
                        type="button"
                        onClick={() => onTryInChat(`${item.skillSlash ?? `/${item.name}`} `)}
                        title={isZh ? "在对话中试用" : "Try in chat"}
                        aria-label={isZh ? `试用 ${item.name}` : `Try ${item.name}`}
                        className="inline-flex h-7 items-center rounded-md border border-zenshi-border bg-zenshi-card px-2 text-[11px] font-medium text-zenshi-fg-secondary transition-colors hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                      >
                        {isZh ? "试用" : "Try"}
                      </button>
                    ) : null}
                    {item.source !== "builtin" && !item.skillReadOnly ? (
                      <>
                        {item.source === "local" ? <button
                          type="button"
                          disabled={saving}
                          onClick={() => void handleOpenEdit(item)}
                          title={isZh ? "编辑" : "Edit"}
                          aria-label={isZh ? `编辑 ${item.name}` : `Edit ${item.name}`}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                        </button> : null}
                        <button
                          type="button"
                          disabled={busyId === item.id}
                          onClick={() => void handleDeleteSkill(item)}
                          title={isZh ? "删除" : "Delete"}
                          aria-label={isZh ? `删除 ${item.name}` : `Delete ${item.name}`}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zenshi-muted hover:bg-[var(--zenshi-danger-soft)] hover:text-zenshi-danger"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </>
                    ) : null}

                    <button
                      type="button"
                      role="switch"
                      aria-checked={item.enabled}
                      disabled={busyId === item.id}
                      aria-label={isZh
                        ? `${item.enabled ? "停用" : "启用"} ${item.name}`
                        : `${item.enabled ? "Disable" : "Enable"} ${item.name}`}
                      onClick={() => void handleToggleSkill(item)}
                      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                        item.enabled ? "bg-zenshi-primary" : "bg-zenshi-border-strong"
                      }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 rounded-full bg-zenshi-card transition-transform ${
                          item.enabled ? "translate-x-4" : "translate-x-1"
                        }`}
                      />
                    </button>
                  </div>
                </div>

                {isExpanded ? (
                  <div className="mt-2.5 overflow-hidden rounded-lg border border-zenshi-border bg-zenshi-bg">
                    <div className="flex items-center gap-1.5 border-b border-zenshi-border px-2.5 py-1 text-[11px] text-zenshi-muted">
                      <FileText className="h-3 w-3" aria-hidden="true" />
                      <span className="truncate font-mono">{item.path || "SKILL.md"}</span>
                    </div>
                    <pre className="max-h-56 overflow-auto px-3 py-2 font-mono text-[11px] leading-relaxed text-zenshi-fg-secondary">
                      {previewTextById[item.id] ?? (isZh ? "加载中…" : "Loading…")}
                    </pre>
                  </div>
                ) : null}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
