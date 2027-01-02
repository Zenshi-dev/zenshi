import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  Clock,
  FolderGit2,
  Laptop,
  MessageSquare,
  Pause,
  Pencil,
  Play,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import type {
  BackgroundTaskItem,
  ProjectWorkspace,
  ScheduledTaskItem,
} from "../../../shared/contracts.js";
import { useI18n } from "../../lib/i18n.js";
import { StudioSelect } from "../common/StudioSelect.js";

export interface ScheduledTasksPanelProps {
  readonly tasks: readonly ScheduledTaskItem[];
  readonly projects?: readonly ProjectWorkspace[];
  readonly activeProjectId: string | null;
  readonly activeModelLabel?: string;
  readonly runLogs?: readonly BackgroundTaskItem[];
  readonly selectedTaskId?: string | null;
  readonly onSelectTask?: (taskId: string | null) => void;
  readonly onSetupInChat?: (draftPrompt: string) => void;
  readonly onCreateTask: (input: {
    readonly name: string;
    readonly prompt: string;
    readonly kind: "cron" | "once";
    readonly cronExpression?: string;
    readonly runAt?: number;
    readonly projectId?: string;
  }) => Promise<void>;
  readonly onUpdateTask?: (input: {
    readonly id: string;
    readonly name?: string;
    readonly prompt?: string;
    readonly kind?: "cron" | "once";
    readonly cronExpression?: string;
    readonly runAt?: number;
    readonly projectId?: string | null;
  }) => Promise<void>;
  readonly onToggleTask: (id: string, enabled: boolean) => Promise<void>;
  readonly onRunNow: (id: string) => Promise<void>;
  readonly onDeleteTask: (id: string) => Promise<void>;
}

type SchedulePresetId = "weekdays" | "daily" | "hourly" | "once" | "custom";

export function AutomationsView({
  tasks,
  projects = [],
  activeProjectId,
  activeModelLabel = "Smart Auto-Router",
  runLogs = [],
  selectedTaskId: controlledTaskId,
  onSelectTask,
  onSetupInChat,
  onCreateTask,
  onUpdateTask,
  onToggleTask,
  onRunNow,
  onDeleteTask,
}: ScheduledTasksPanelProps) {
  const { t, locale } = useI18n();
  const isZh = locale === "zh-CN" || locale === "zh-TW";

  const [internalSelectedId, setInternalSelectedId] = useState<string | null>(null);
  const selectedId = controlledTaskId !== undefined ? controlledTaskId : internalSelectedId;
  const selectTask = (nextId: string | null) => {
    if (onSelectTask) onSelectTask(nextId);
    else setInternalSelectedId(nextId);
  };

  const [searchQuery, setSearchQuery] = useState("");
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardStep, setWizardStep] = useState<0 | 1 | 2>(0);
  const [prompt, setPrompt] = useState("");
  const [name, setName] = useState("");
  const [whereScope, setWhereScope] = useState<"local" | "project">(
    activeProjectId ? "project" : "local",
  );
  const [chosenProjectId, setChosenProjectId] = useState<string>(
    activeProjectId ?? projects[0]?.id ?? "",
  );
  const [preset, setPreset] = useState<SchedulePresetId>("weekdays");
  const [cronExpression, setCronExpression] = useState("0 9 * * 1-5");
  const [delayMinutes, setDelayMinutes] = useState("30");
  const [submitting, setSubmitting] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Detail inline title & full form editing
  const [editingDetailTitle, setEditingDetailTitle] = useState(false);
  const [detailTitleDraft, setDetailTitleDraft] = useState("");
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [editName, setEditName] = useState("");
  const [editPrompt, setEditPrompt] = useState("");
  const [editKind, setEditKind] = useState<"cron" | "once">("cron");
  const [editCron, setEditCron] = useState("0 9 * * 1-5");
  const [editProjectId, setEditProjectId] = useState<string>("");

  const modalRef = useRef<HTMLDivElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!wizardOpen) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        setWizardOpen(false);
        openerRef.current?.focus();
      } else if (ev.key === "Tab" && modalRef.current) {
        const focusables = Array.from(
          modalRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        );
        if (focusables.length === 0) return;
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        if (ev.shiftKey && document.activeElement === first) {
          ev.preventDefault();
          last.focus();
        } else if (!ev.shiftKey && document.activeElement === last) {
          ev.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [wizardOpen]);

  const openWizard = (triggerEl?: HTMLElement | null) => {
    if (triggerEl) openerRef.current = triggerEl;
    setWizardStep(0);
    setPrompt("");
    setName("");
    setWhereScope(activeProjectId ? "project" : "local");
    setChosenProjectId(activeProjectId ?? projects[0]?.id ?? "");
    setPreset("weekdays");
    setCronExpression("0 9 * * 1-5");
    setDelayMinutes("30");
    setWizardOpen(true);
  };

  const applyPreset = (nextPreset: SchedulePresetId) => {
    setPreset(nextPreset);
    if (nextPreset === "weekdays") setCronExpression("0 9 * * 1-5");
    else if (nextPreset === "daily") setCronExpression("0 9 * * *");
    else if (nextPreset === "hourly") setCronExpression("0 * * * *");
  };

  const handleSubmitWizard = async () => {
    if (!prompt.trim() || !name.trim() || submitting) return;
    setSubmitting(true);
    try {
      const kind: "cron" | "once" = preset === "once" ? "once" : "cron";
      const minutes = Math.max(1, Number.parseInt(delayMinutes, 10) || 30);
      const targetProjectId =
        whereScope === "project" && chosenProjectId ? chosenProjectId : undefined;
      await onCreateTask({
        name: name.trim(),
        prompt: prompt.trim(),
        kind,
        ...(kind === "cron"
          ? { cronExpression: cronExpression.trim() || "0 9 * * 1-5" }
          : { runAt: Date.now() + minutes * 60_000 }),
        ...(targetProjectId ? { projectId: targetProjectId } : {}),
      });
      setWizardOpen(false);
      openerRef.current?.focus();
    } finally {
      setSubmitting(false);
    }
  };

  const filteredTasks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return tasks;
    return tasks.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.prompt.toLowerCase().includes(q) ||
        (item.cronExpression ?? "").toLowerCase().includes(q),
    );
  }, [tasks, searchQuery]);

  const activeTask = useMemo(
    () => (selectedId ? (tasks.find((item) => item.id === selectedId) ?? null) : null),
    [selectedId, tasks],
  );

  // Drill-down Detail Page (`/sidecars/$sidecarId`)
  if (activeTask) {
    const taskProject = activeTask.projectId
      ? projects.find((p) => p.id === activeTask.projectId)
      : null;
    const matchingRuns = runLogs.filter(
      (r) =>
        r.source === "scheduler" &&
        (r.scheduledTaskId === activeTask.id ||
          (!r.scheduledTaskId &&
            (r.title.includes(activeTask.name) || r.command === activeTask.prompt))),
    );

    const openEditModal = () => {
      setEditName(activeTask.name);
      setEditPrompt(activeTask.prompt);
      setEditKind(activeTask.kind);
      setEditCron(activeTask.cronExpression ?? "0 9 * * 1-5");
      setEditProjectId(activeTask.projectId ?? "");
      setEditModalOpen(true);
    };

    const commitTitleRename = async () => {
      const clean = detailTitleDraft.trim();
      setEditingDetailTitle(false);
      if (clean && clean !== activeTask.name && onUpdateTask) {
        await onUpdateTask({ id: activeTask.id, name: clean });
      }
    };

    return (
      <section
        aria-label={activeTask.name}
        data-testid="automation-detail-view"
        className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto bg-zenshi-card"
      >
        <div className="mx-auto flex w-full max-w-[760px] flex-col gap-6 px-4 pt-6 pb-20 sm:px-8 sm:pt-8">
          {/* Top Breadcrumb + Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => selectTask(null)}
              data-testid="automation-back-button"
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t("scheduled.backToList")}</span>
            </button>

            <div className="flex flex-wrap items-center gap-2">
              {onUpdateTask ? (
                <button
                  type="button"
                  data-testid="automation-detail-edit"
                  onClick={openEditModal}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zenshi-border bg-zenshi-card px-3 text-xs font-medium text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                >
                  <Pencil className="h-3.5 w-3.5 text-zenshi-fg-secondary" aria-hidden="true" />
                  <span>{t("scheduled.editConfig")}</span>
                </button>
              ) : null}
              {onSetupInChat ? (
                <button
                  type="button"
                  onClick={() =>
                    onSetupInChat(
                      t("scheduled.editChatPrompt", {
                        name: activeTask.name,
                        schedule: activeTask.cronExpression ?? t("scheduled.kindOnce"),
                      }),
                    )
                  }
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zenshi-border bg-zenshi-card px-3 text-xs font-medium text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                >
                  <MessageSquare className="h-3.5 w-3.5 text-zenshi-fg-secondary" aria-hidden="true" />
                  <span>{t("scheduled.editInChat")}</span>
                </button>
              ) : null}

              <button
                type="button"
                onClick={() => {
                  void onRunNow(activeTask.id);
                }}
                data-testid="automation-detail-run-now"
                className="inline-flex h-8 items-center gap-1.5 rounded-md bg-zenshi-fg px-3 text-xs font-medium text-zenshi-bg transition-opacity duration-150 hover:opacity-90 motion-reduce:transition-none"
              >
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t("scheduled.run")}</span>
              </button>

              <button
                type="button"
                role="switch"
                aria-checked={activeTask.enabled}
                aria-label={
                  activeTask.enabled ? `Pause ${activeTask.name}` : `Resume ${activeTask.name}`
                }
                onClick={() => {
                  void onToggleTask(activeTask.id, !activeTask.enabled);
                }}
                className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full px-1 transition-colors duration-150 motion-reduce:transition-none ${
                  activeTask.enabled ? "bg-zenshi-fg" : "bg-[var(--zenshi-switch-off-bg)]"
                }`}
              >
                <span
                  className={`inline-block h-5 w-5 rounded-full bg-zenshi-bg transition-transform duration-150 motion-reduce:transition-none ${
                    activeTask.enabled ? "translate-x-5" : "translate-x-0"
                  }`}
                />
              </button>

              {confirmDeleteId === activeTask.id ? (
                <button
                  type="button"
                  onClick={() => {
                    setConfirmDeleteId(null);
                    selectTask(null);
                    void onDeleteTask(activeTask.id);
                  }}
                  onBlur={() => setConfirmDeleteId(null)}
                  className="inline-flex h-8 items-center rounded-md bg-[var(--zenshi-danger-soft)] px-3 text-xs font-medium text-zenshi-danger"
                >
                  {t("common.confirm")}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteId(activeTask.id)}
                  aria-label={`${t("common.delete")} ${activeTask.name}`}
                  title={t("common.delete")}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-danger-soft)] hover:text-zenshi-danger motion-reduce:transition-none"
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          {/* Title & Schedule Metadata */}
          <div className="space-y-2 px-2">
            <div className="flex flex-wrap items-center gap-2.5">
              {editingDetailTitle ? (
                <input
                  type="text"
                  value={detailTitleDraft}
                  onChange={(e) => setDetailTitleDraft(e.target.value)}
                  onBlur={() => {
                    void commitTitleRename();
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void commitTitleRename();
                    } else if (e.key === "Escape") {
                      setEditingDetailTitle(false);
                    }
                  }}
                  aria-label={t("scheduled.taskName")}
                  className="h-9 min-w-60 rounded-md border border-zenshi-primary bg-zenshi-bg px-2.5 text-lg font-medium text-zenshi-fg"
                  autoFocus
                />
              ) : (
                <h1 className="text-xl font-medium text-zenshi-fg">{activeTask.name}</h1>
              )}

              {!editingDetailTitle && onUpdateTask ? (
                <button
                  type="button"
                  onClick={() => {
                    setDetailTitleDraft(activeTask.name);
                    setEditingDetailTitle(true);
                  }}
                  aria-label={t("sidebar.rename")}
                  title={t("sidebar.rename")}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                >
                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              ) : null}

              <span
                className={`rounded-md px-2 py-0.5 text-xs font-medium ${
                  activeTask.enabled
                    ? "bg-[var(--zenshi-success-soft)] text-zenshi-success"
                    : "bg-[var(--zenshi-fill-subtle)] text-zenshi-muted"
                }`}
              >
                {activeTask.enabled ? t("scheduled.active") : t("scheduled.paused")}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs text-zenshi-muted">
              <span className="inline-flex items-center gap-1.5 font-mono tabular-nums">
                <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {activeTask.kind === "cron"
                    ? (activeTask.cronExpression ?? "0 9 * * 1-5")
                    : t("scheduled.kindOnce")}
                </span>
              </span>
              {taskProject ? (
                <span className="inline-flex items-center gap-1">
                  <FolderGit2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{taskProject.name}</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1">
                  <Laptop className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t("scheduled.whereLocalTitle")}</span>
                </span>
              )}
              <span className="tabular-nums">
                {t("scheduled.runs", { count: activeTask.runCount })}
              </span>
            </div>
          </div>

          {/* Prompt Specification Card */}
          <div className="rounded-xl border border-zenshi-border bg-[var(--zenshi-fill-subtle)] px-4 py-3.5">
            <div className="mb-1.5 text-xs font-medium text-zenshi-muted">
              {t("scheduled.prompt")}
            </div>
            <p className="max-w-[68ch] whitespace-pre-wrap text-[13px] leading-relaxed text-zenshi-fg">
              {activeTask.prompt}
            </p>
          </div>

          {editModalOpen && onUpdateTask ? (
            <form
              data-testid="automation-edit-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (!editName.trim() || !editPrompt.trim()) return;
                void onUpdateTask({
                  id: activeTask.id,
                  name: editName.trim(),
                  prompt: editPrompt.trim(),
                  kind: editKind,
                  ...(editKind === "cron"
                    ? { cronExpression: editCron.trim() || "0 9 * * 1-5" }
                    : { runAt: Date.now() + 30 * 60_000 }),
                  projectId: editProjectId || null,
                }).then(() => {
                  setEditModalOpen(false);
                });
              }}
              className="space-y-3.5 rounded-xl border border-zenshi-border-strong bg-zenshi-bg px-4 py-4"
            >
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block text-xs text-zenshi-fg-secondary">
                  <span className="mb-1 block font-medium text-zenshi-fg">
                    {t("scheduled.taskName")}
                  </span>
                  <input
                    type="text"
                    required
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className="h-8 w-full rounded-md border border-zenshi-border-strong bg-zenshi-card px-2.5 text-xs text-zenshi-fg"
                  />
                </label>

                <div className="block text-xs text-zenshi-fg-secondary">
                  <span className="mb-1 block font-medium text-zenshi-fg">
                    {t("scheduled.detailProject")}
                  </span>
                  <StudioSelect<string>
                    ariaLabel={t("scheduled.detailProject")}
                    value={editProjectId}
                    options={[
                      { value: "", label: t("scheduled.whereLocalTitle") },
                      ...projects.map((p) => ({ value: p.id, label: p.name })),
                    ]}
                    onChange={setEditProjectId}
                    align="left"
                    className="w-full"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex items-center gap-0.5 rounded-md border border-zenshi-border bg-[var(--zenshi-fill-subtle)] p-0.5">
                  <button
                    type="button"
                    aria-pressed={editKind === "cron"}
                    onClick={() => setEditKind("cron")}
                    className={`inline-flex h-7 items-center rounded-md px-2.5 text-xs ${
                      editKind === "cron"
                        ? "bg-zenshi-card font-medium text-zenshi-fg"
                        : "text-zenshi-fg-secondary hover:text-zenshi-fg"
                    }`}
                  >
                    Cron
                  </button>
                  <button
                    type="button"
                    aria-pressed={editKind === "once"}
                    onClick={() => setEditKind("once")}
                    className={`inline-flex h-7 items-center rounded-md px-2.5 text-xs ${
                      editKind === "once"
                        ? "bg-zenshi-card font-medium text-zenshi-fg"
                        : "text-zenshi-fg-secondary hover:text-zenshi-fg"
                    }`}
                  >
                    {t("scheduled.kindOnce")}
                  </button>
                </div>
                {editKind === "cron" ? (
                  <input
                    type="text"
                    value={editCron}
                    onChange={(e) => setEditCron(e.target.value)}
                    aria-label={t("scheduled.cronExpr")}
                    className="h-8 min-w-44 flex-1 rounded-md border border-zenshi-border-strong bg-zenshi-card px-2.5 font-mono text-xs text-zenshi-fg"
                  />
                ) : null}
              </div>

              <label className="block text-xs text-zenshi-fg-secondary">
                <span className="mb-1 block font-medium text-zenshi-fg">
                  {t("scheduled.prompt")}
                </span>
                <textarea
                  rows={3}
                  required
                  value={editPrompt}
                  onChange={(e) => setEditPrompt(e.target.value)}
                  className="w-full rounded-md border border-zenshi-border-strong bg-zenshi-card px-3 py-2 text-xs text-zenshi-fg"
                />
              </label>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditModalOpen(false)}
                  className="inline-flex h-8 items-center rounded-md border border-zenshi-border bg-zenshi-card px-3 text-xs text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)]"
                >
                  {t("scheduled.cancel")}
                </button>
                <button
                  type="submit"
                  className="inline-flex h-8 items-center rounded-md bg-zenshi-primary px-3 text-xs font-medium text-zenshi-primary-fg"
                >
                  {t("common.confirm")}
                </button>
              </div>
            </form>
          ) : null}

          {/* Run History Timeline */}
          <div className="space-y-3 px-1">
            <h2 className="text-sm font-medium text-zenshi-fg">{t("scheduled.runHistory")}</h2>
            {matchingRuns.length === 0 && !activeTask.lastRunAt ? (
              <p className="max-w-[60ch] py-4 text-[13px] text-zenshi-muted">
                {t("scheduled.noRunHistory")}
              </p>
            ) : (
              <div className="divide-y divide-zenshi-border rounded-xl border border-zenshi-border bg-zenshi-card">
                {matchingRuns.length > 0 ? (
                  matchingRuns.slice(0, 12).map((runItem) => (
                    <div key={runItem.id} className="space-y-1 px-4 py-3">
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-[13px] font-medium text-zenshi-fg">
                          {runItem.title} · {t(`tasks.status.${runItem.status}`)}
                        </span>
                        <span className="font-mono text-xs tabular-nums text-zenshi-muted">
                          {t("scheduled.triggeredAt", {
                            time: new Date(runItem.startedAt).toLocaleString(),
                          })}
                        </span>
                      </div>
                      {runItem.logLines.length > 0 ? (
                        <div className="font-mono text-xs text-zenshi-fg-secondary">
                          {runItem.logLines[runItem.logLines.length - 1]}
                        </div>
                      ) : null}
                    </div>
                  ))
                ) : activeTask.lastRunAt ? (
                  <div className="flex items-center justify-between gap-3 px-4 py-3">
                    <span className="text-[13px] font-medium text-zenshi-fg">
                      {activeTask.name}
                    </span>
                    <span className="font-mono text-xs tabular-nums text-zenshi-muted">
                      {t("scheduled.triggeredAt", {
                        time: new Date(activeTask.lastRunAt).toLocaleString(),
                      })}
                    </span>
                  </div>
                ) : null}
              </div>
            )}
          </div>
        </div>
      </section>
    );
  }

  const stepMeta = [
    { index: 0 as const, label: t("scheduled.stepTask") },
    { index: 1 as const, label: t("scheduled.stepWhere") },
    { index: 2 as const, label: t("scheduled.stepWhen") },
  ];

  const canAdvanceStep0 = prompt.trim().length > 0 && name.trim().length > 0;
  const isFinalStep = wizardStep === 2;

  return (
    <section
      aria-label={t("scheduled.title")}
      data-testid="sidecars-view"
      className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto bg-zenshi-card"
    >
      <div
        data-testid="scheduled-tasks-panel"
        className="mx-auto flex w-full max-w-[760px] flex-col gap-5 px-4 pt-6 pb-20 sm:px-8 sm:pt-8"
      >
        {/* Top Header Row: Title + [Create with prompt] + [+ New] */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-2">
          <h1 className="select-none text-xl font-medium text-zenshi-fg">
            {t("scheduled.title")}
          </h1>

          <div className="flex flex-wrap items-center gap-2">
            {onSetupInChat ? (
              <button
                type="button"
                data-testid="sidecar-create-with-prompt"
                onClick={() => onSetupInChat(t("scheduled.createChatPrompt"))}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zenshi-border bg-[var(--zenshi-fill-subtle)] px-3 text-xs font-medium text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
              >
                <MessageSquare className="h-3.5 w-3.5 text-zenshi-fg-secondary" aria-hidden="true" />
                <span>{t("scheduled.createWithPrompt")}</span>
              </button>
            ) : null}

            <button
              type="button"
              data-testid="sidecar-new-button"
              onClick={(e) => openWizard(e.currentTarget)}
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-zenshi-primary px-3 text-xs font-medium text-zenshi-primary-fg transition-opacity duration-150 hover:opacity-90 motion-reduce:transition-none"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t("scheduled.new")}</span>
            </button>
          </div>
        </div>

        {/* Search Input when automations exist */}
        {tasks.length > 0 ? (
          <div className="px-2">
            <div className="relative flex items-center">
              <Search
                className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-zenshi-muted"
                aria-hidden="true"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t("scheduled.searchPlaceholder")}
                aria-label={t("scheduled.searchPlaceholder")}
                data-testid="sidecars-search-input"
                className="h-8 w-full rounded-md border border-zenshi-border bg-[var(--zenshi-fill-subtle)] pr-8 pl-8 text-xs text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)]"
              />
              {searchQuery ? (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  aria-label={t("plugins.clearSearch")}
                  className="absolute right-0.5 inline-flex h-7 w-7 items-center justify-center rounded-md text-zenshi-muted hover:text-zenshi-fg"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* Automation Rows or Calm Left-Aligned Editorial Empty State */}
        <div className="px-2">
          {tasks.length === 0 ? (
            <div data-testid="sidecar-list-empty" className="px-1 py-12">
              <div className="text-base font-medium text-zenshi-muted">
                {t("scheduled.emptyTitle")}
              </div>
            </div>
          ) : filteredTasks.length === 0 ? (
            <p
              data-testid="sidecar-list-empty"
              className="max-w-[56ch] px-1 py-10 text-[13px] text-zenshi-muted"
            >
              {t("scheduled.noSearchMatch", { query: searchQuery })}
            </p>
          ) : (
            <div className="flex flex-col gap-1">
              {filteredTasks.map((task) => (
                <div
                  key={task.id}
                  data-testid="sidecar-list-item"
                  className="group relative flex items-center justify-between gap-4 rounded-xl px-3.5 py-3 transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                >
                  <button
                    type="button"
                    onClick={() => selectTask(task.id)}
                    className="flex min-w-0 flex-1 flex-col items-start gap-1 text-left"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-medium text-zenshi-fg">{task.name}</span>
                      <span className="inline-flex items-center gap-1 rounded-md border border-zenshi-border bg-[var(--zenshi-fill-subtle)] px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-zenshi-muted">
                        <Clock className="h-3 w-3" aria-hidden="true" />
                        <span>
                          {task.kind === "cron"
                            ? (task.cronExpression ?? "0 9 * * 1-5")
                            : t("scheduled.kindOnce")}
                        </span>
                      </span>
                      <span
                        className={`rounded-md px-1.5 py-0.5 text-[11px] font-medium ${
                          task.enabled
                            ? "bg-[var(--zenshi-success-soft)] text-zenshi-success"
                            : "bg-[var(--zenshi-fill-subtle)] text-zenshi-muted"
                        }`}
                      >
                        {task.enabled ? t("scheduled.active") : t("scheduled.paused")}
                      </span>
                    </div>
                    <span className="max-w-full truncate text-xs text-zenshi-muted">
                      {task.prompt}
                    </span>
                  </button>

                  <div
                    className={`flex shrink-0 items-center gap-1.5 transition-opacity duration-150 motion-reduce:transition-none ${
                      confirmDeleteId === task.id
                        ? "opacity-100"
                        : "opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        void onRunNow(task.id);
                      }}
                      title={t("scheduled.run")}
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-zenshi-border bg-zenshi-card px-2.5 text-xs text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                    >
                      <Play className="h-3 w-3" aria-hidden="true" />
                      <span>{t("scheduled.run")}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        void onToggleTask(task.id, !task.enabled);
                      }}
                      aria-label={task.enabled ? `Pause ${task.name}` : `Resume ${task.name}`}
                      title={task.enabled ? t("scheduled.paused") : t("scheduled.active")}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-zenshi-border bg-zenshi-card text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                    >
                      {task.enabled ? (
                        <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <Play className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                    </button>

                    {confirmDeleteId === task.id ? (
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmDeleteId(null);
                          void onDeleteTask(task.id);
                        }}
                        onBlur={() => setConfirmDeleteId(null)}
                        className="inline-flex h-7 items-center rounded-md bg-[var(--zenshi-danger-soft)] px-2.5 text-xs font-medium text-zenshi-danger"
                      >
                        {t("common.confirm")}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(task.id)}
                        aria-label={`${t("common.delete")} ${task.name}`}
                        title={t("common.delete")}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-danger-soft)] hover:text-zenshi-danger motion-reduce:transition-none"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Centered 3-Step Automation Creation Wizard Modal (`new-sidecar-modal`) */}
      {wizardOpen ? (
        <div
          data-state="open"
          className="zenshi-scrim fixed inset-0 z-50 flex items-center justify-center px-4 py-6"
          style={{ backgroundColor: "var(--zenshi-scrim)" }}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setWizardOpen(false);
              openerRef.current?.focus();
            }
          }}
        >
          <div
            ref={modalRef}
            role="dialog"
            aria-modal="true"
            aria-label={t("scheduled.create")}
            data-testid="new-sidecar-modal"
            data-state="open"
            className="zenshi-dialog flex w-full max-w-[620px] flex-col gap-5 rounded-2xl border border-zenshi-border-strong bg-zenshi-card px-6 py-5 text-zenshi-fg"
            style={{ boxShadow: "var(--zenshi-shadow-modal)" }}
          >
            {/* Modal Header */}
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-base font-medium text-zenshi-fg">{t("scheduled.create")}</h2>
              <button
                type="button"
                onClick={() => {
                  setWizardOpen(false);
                  openerRef.current?.focus();
                }}
                aria-label={t("scheduled.cancel")}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {/* 3-Step Indicator Bar (`new-sidecar-steps`) */}
            <ol
              data-testid="new-sidecar-steps"
              className="flex flex-wrap items-center gap-2 text-xs"
            >
              {stepMeta.map((s, idx) => {
                const done = idx < wizardStep;
                const current = idx === wizardStep;
                return (
                  <li key={s.index} className="flex items-center gap-2">
                    {idx > 0 ? (
                      <span aria-hidden="true" className="h-px w-5 bg-zenshi-border" />
                    ) : null}
                    <span
                      className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-mono tabular-nums font-medium ${
                        current
                          ? "bg-zenshi-fg text-zenshi-bg"
                          : done
                            ? "bg-[var(--zenshi-fill-muted)] text-zenshi-fg"
                            : "bg-[var(--zenshi-fill-subtle)] text-zenshi-muted"
                      }`}
                    >
                      {done ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : idx + 1}
                    </span>
                    <span
                      className={
                        current ? "font-medium text-zenshi-fg" : "text-zenshi-muted"
                      }
                    >
                      {s.label}
                    </span>
                  </li>
                );
              })}
            </ol>

            {/* Step 0: Task Prompt & Name */}
            {wizardStep === 0 ? (
              <div className="space-y-3.5">
                <label className="block text-xs text-zenshi-fg-secondary">
                  <span className="mb-1.5 block font-medium text-zenshi-fg">
                    {t("scheduled.prompt")}
                  </span>
                  <textarea
                    rows={3}
                    value={prompt}
                    onChange={(e) => {
                      const val = e.target.value;
                      setPrompt(val);
                      if (!name.trim() && val.trim().length >= 4) {
                        setName(val.trim().slice(0, 28));
                      }
                    }}
                    data-testid="new-sidecar-prompt"
                    className="w-full rounded-xl border border-zenshi-border-strong bg-zenshi-bg px-3 py-2 text-[13px] text-zenshi-fg"
                    autoFocus
                  />
                </label>

                <label className="block text-xs text-zenshi-fg-secondary">
                  <span className="mb-1.5 block font-medium text-zenshi-fg">
                    {t("scheduled.taskName")}
                  </span>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    data-testid="new-sidecar-name"
                    className="h-9 w-full rounded-xl border border-zenshi-border-strong bg-zenshi-bg px-3 text-[13px] text-zenshi-fg"
                  />
                </label>
              </div>
            ) : null}

            {/* Step 1: Where should it run? */}
            {wizardStep === 1 ? (
              <div className="space-y-3">
                <div className="text-xs font-medium text-zenshi-fg">
                  {t("scheduled.stepWhere")}
                </div>
                <div
                  data-testid="automation-kind-toggle"
                  className="grid grid-cols-1 gap-2.5 sm:grid-cols-2"
                >
                  <button
                    type="button"
                    onClick={() => setWhereScope("local")}
                    aria-pressed={whereScope === "local"}
                    className={`flex items-center gap-2 rounded-xl border px-3.5 py-3 text-left transition-colors duration-150 motion-reduce:transition-none ${
                      whereScope === "local"
                        ? "border-zenshi-border-strong bg-[var(--zenshi-fill-subtle)]"
                        : "border-zenshi-border bg-zenshi-card hover:bg-[var(--zenshi-hover)]"
                    }`}
                  >
                    <Laptop className="h-4 w-4 shrink-0 text-zenshi-fg" aria-hidden="true" />
                    <span className="text-[13px] font-medium text-zenshi-fg">
                      {t("scheduled.whereLocalTitle")}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setWhereScope("project")}
                    aria-pressed={whereScope === "project"}
                    className={`flex items-center gap-2 rounded-xl border px-3.5 py-3 text-left transition-colors duration-150 motion-reduce:transition-none ${
                      whereScope === "project"
                        ? "border-zenshi-border-strong bg-[var(--zenshi-fill-subtle)]"
                        : "border-zenshi-border bg-zenshi-card hover:bg-[var(--zenshi-hover)]"
                    }`}
                  >
                    <FolderGit2 className="h-4 w-4 shrink-0 text-zenshi-fg" aria-hidden="true" />
                    <span className="text-[13px] font-medium text-zenshi-fg">
                      {t("scheduled.whereProjectTitle")}
                    </span>
                  </button>
                </div>

                {whereScope === "project" && projects.length > 0 ? (
                  <div className="block pt-1 text-xs text-zenshi-fg-secondary">
                    <span className="mb-1 block font-medium text-zenshi-fg">
                      {t("scheduled.detailProject")}
                    </span>
                    <StudioSelect<string>
                      ariaLabel={t("scheduled.detailProject")}
                      value={chosenProjectId}
                      options={projects.map((p) => ({
                        value: p.id,
                        label: `${p.name} (${p.path})`,
                      }))}
                      onChange={setChosenProjectId}
                      align="left"
                      className="w-full"
                    />
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* Step 2: When should it run & Details */}
            {wizardStep === 2 ? (
              <div className="space-y-4">
                <div className="space-y-2">
                  <div className="text-xs font-medium text-zenshi-fg">
                    {t("scheduled.whenQuestion")}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        { id: "weekdays", label: t("scheduled.presetWeekdays") },
                        { id: "daily", label: t("scheduled.presetDaily") },
                        { id: "hourly", label: t("scheduled.presetHourly") },
                        { id: "once", label: t("scheduled.presetOnce") },
                        { id: "custom", label: t("scheduled.presetCustom") },
                      ] as const
                    ).map((opt) => {
                      const selected = preset === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => applyPreset(opt.id)}
                          aria-pressed={selected}
                          className={`inline-flex h-8 items-center rounded-md border px-3 text-xs transition-colors duration-150 motion-reduce:transition-none ${
                            selected
                              ? "border-zenshi-border-strong bg-[var(--zenshi-fill-subtle)] font-medium text-zenshi-fg"
                              : "border-zenshi-border bg-zenshi-card text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>

                  {preset === "once" ? (
                    <label className="block pt-1 text-xs text-zenshi-fg-secondary">
                      <span className="mb-1 block font-medium text-zenshi-fg">
                        {t("scheduled.delayMin")}
                      </span>
                      <input
                        type="number"
                        min={1}
                        value={delayMinutes}
                        onChange={(e) => setDelayMinutes(e.target.value)}
                        className="h-9 w-40 rounded-xl border border-zenshi-border-strong bg-zenshi-bg px-3 font-mono tabular-nums text-xs text-zenshi-fg"
                      />
                    </label>
                  ) : (
                    <label className="block pt-1 text-xs text-zenshi-fg-secondary">
                      <span className="mb-1 block font-medium text-zenshi-fg">
                        {t("scheduled.cronExpr")}
                      </span>
                      <input
                        type="text"
                        value={cronExpression}
                        onChange={(e) => {
                          setPreset("custom");
                          setCronExpression(e.target.value);
                        }}
                        className="h-9 w-full rounded-xl border border-zenshi-border-strong bg-zenshi-bg px-3 font-mono tabular-nums text-xs text-zenshi-fg"
                      />
                    </label>
                  )}
                </div>

                <div className="space-y-2 rounded-xl border border-zenshi-border bg-[var(--zenshi-fill-subtle)] px-3.5 py-3 text-xs">
                  <div className="font-medium text-zenshi-fg">{t("scheduled.detailsHeader")}</div>
                  <div className="grid grid-cols-[88px_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5">
                    <span className="text-zenshi-muted">{t("scheduled.detailProject")}</span>
                    <span className="truncate text-zenshi-fg">
                      {whereScope === "project" && chosenProjectId
                        ? (projects.find((p) => p.id === chosenProjectId)?.name ??
                          t("scheduled.whereLocalTitle"))
                        : t("scheduled.whereLocalTitle")}
                    </span>
                    <span className="text-zenshi-muted">{t("scheduled.detailModel")}</span>
                    <span className="truncate text-zenshi-fg">{activeModelLabel}</span>
                  </div>
                </div>
              </div>
            ) : null}

            {/* Modal Footer: Step Counter + Back/Cancel + Next/Create */}
            <div className="flex items-center justify-between gap-4 border-t border-zenshi-border pt-4">
              <span
                data-testid="new-sidecar-summary"
                className="text-xs tabular-nums text-zenshi-muted"
              >
                {t("scheduled.stepCounter", { current: wizardStep + 1, total: 3 })}
              </span>

              <div className="flex items-center gap-2">
                {wizardStep > 0 ? (
                  <button
                    type="button"
                    data-testid="new-sidecar-back"
                    onClick={() => setWizardStep((wizardStep - 1) as 0 | 1)}
                    className="inline-flex h-8 items-center rounded-md border border-zenshi-border-strong bg-zenshi-card px-3 text-xs font-medium text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                  >
                    {t("scheduled.prevStep")}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setWizardOpen(false);
                      openerRef.current?.focus();
                    }}
                    className="inline-flex h-8 items-center rounded-md border border-zenshi-border-strong bg-zenshi-card px-3 text-xs font-medium text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                  >
                    {t("scheduled.cancel")}
                  </button>
                )}

                {isFinalStep ? (
                  <button
                    type="button"
                    disabled={!canAdvanceStep0 || submitting}
                    data-testid="new-sidecar-submit"
                    onClick={() => {
                      void handleSubmitWizard();
                    }}
                    className="inline-flex h-8 items-center rounded-md bg-zenshi-primary px-3.5 text-xs font-medium text-zenshi-primary-fg transition-opacity duration-150 hover:opacity-90 disabled:opacity-45 motion-reduce:transition-none"
                  >
                    {t("scheduled.create")}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={wizardStep === 0 && !canAdvanceStep0}
                    data-testid="new-sidecar-next"
                    onClick={() => setWizardStep((wizardStep + 1) as 1 | 2)}
                    className="inline-flex h-8 items-center rounded-md bg-zenshi-primary px-3.5 text-xs font-medium text-zenshi-primary-fg transition-opacity duration-150 hover:opacity-90 disabled:opacity-45 motion-reduce:transition-none"
                  >
                    {t("scheduled.nextStep")}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
