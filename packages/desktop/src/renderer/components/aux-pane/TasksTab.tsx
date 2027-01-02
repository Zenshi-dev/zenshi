import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Clock,
  Copy,
  Send,
  Square,
  Terminal,
} from "lucide-react";
import type { BackgroundTaskItem } from "../../../shared/contracts.js";
import type { ZenshiDesktopClient } from "../../lib/client.js";
import { useI18n } from "../../lib/i18n.js";
import { StatusRing } from "../chrome/TitleBar.js";

export interface TasksTabProps {
  readonly tasks: readonly BackgroundTaskItem[];
  readonly client: ZenshiDesktopClient;
  readonly onTasksChange?: (tasks: readonly BackgroundTaskItem[]) => void;
}

type TaskFilter = "all" | "running" | "command" | "scheduler";

function getTaskStatusStyle(status: BackgroundTaskItem["status"]): {
  readonly backgroundColor: string;
  readonly color: string;
} {
  switch (status) {
    case "running":
      return { backgroundColor: "var(--zenshi-accent-soft)", color: "var(--zenshi-primary)" };
    case "done":
      return { backgroundColor: "var(--zenshi-success-soft)", color: "var(--zenshi-success)" };
    case "failed":
      return { backgroundColor: "var(--zenshi-danger-soft)", color: "var(--zenshi-danger)" };
    case "stopped":
      return { backgroundColor: "var(--zenshi-fill-muted)", color: "var(--zenshi-muted)" };
  }
}

export function TasksTab({ tasks, client, onTasksChange }: TasksTabProps) {
  const { t } = useI18n();
  const [localTasks, setLocalTasks] = useState<readonly BackgroundTaskItem[]>(tasks);
  const [filter, setFilter] = useState<TaskFilter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(tasks[0]?.id ?? null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const logEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    setLocalTasks(tasks);
  }, [tasks]);

  useEffect(() => {
    const unsubscribe = client.on("task:updated", (updated) => {
      setLocalTasks((prev) => {
        const exists = prev.some((t) => t.id === updated.id);
        const next = exists
          ? prev.map((t) => (t.id === updated.id ? updated : t))
          : [updated, ...prev];
        onTasksChange?.(next);
        return next;
      });
    });
    return unsubscribe;
  }, [client, onTasksChange]);

  const filteredTasks = useMemo(() => {
    return localTasks.filter((task) => {
      if (filter === "running") return task.status === "running";
      if (filter === "command") return task.source === "command";
      if (filter === "scheduler") return task.source === "scheduler";
      return true;
    });
  }, [localTasks, filter]);

  const selectedTask = useMemo(() => {
    return filteredTasks.find((t) => t.id === selectedId) ?? filteredTasks[0] ?? null;
  }, [filteredTasks, selectedId]);
  const stdinValue = selectedTask ? drafts[selectedTask.id] ?? "" : "";

  useEffect(() => {
    // Pin an automatic selection too, so an incoming row cannot steal focus or input.
    if (selectedTask) setSelectedId(selectedTask.id);
  }, [selectedTask?.id]);

  useEffect(() => {
    if (selectedTask && logEndRef.current && typeof logEndRef.current.scrollIntoView === "function") {
      logEndRef.current.scrollIntoView({ block: "end" });
    }
  }, [selectedTask?.id, selectedTask?.logLines.length]);

  const counts = useMemo(() => {
    let running = 0;
    let done = 0;
    let failed = 0;
    for (const task of localTasks) {
      if (task.status === "running") running += 1;
      else if (task.status === "done") done += 1;
      else if (task.status === "failed") failed += 1;
    }
    return { running, done, failed };
  }, [localTasks]);

  const controlTask = async (task: BackgroundTaskItem, input?: string): Promise<void> => {
    if (task.status !== "running" || pending.has(task.id)) return;
    if (input !== undefined && (task.source !== "command" || !input.trim())) return;
    setPending((prev) => new Set(prev).add(task.id));
    try {
      // The engine publishes the input echo and terminal state via task:updated.
      if (input === undefined) {
        await client.invoke("tasks.kill", { taskId: task.id });
      } else {
        const ack = await client.invoke("tasks.sendInput", { taskId: task.id, input: `${input}\n` });
        if (ack?.ok === true) {
          setDrafts((prev) => prev[task.id] === input ? { ...prev, [task.id]: "" } : prev);
        }
      }
    } catch {
      // Leave the draft and the last confirmed task snapshot available for retry.
    } finally {
      setPending((prev) => {
        const next = new Set(prev);
        next.delete(task.id);
        return next;
      });
    }
  };

  const handleCopyLogs = async (task: BackgroundTaskItem): Promise<void> => {
    try {
      await navigator.clipboard.writeText(task.logLines.join("\n"));
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      setCopiedId(task.id);
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedId((prev) => (prev === task.id ? null : prev));
      }, 1500);
    } catch {
      // Clipboard unavailable in headless test environments.
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden text-zenshi-fg" data-testid="aux-tasks-tab">
      {/* Header & Filter Bar */}
      <div className="border-b border-zenshi-border px-4 py-2.5">
        <div className="flex items-center justify-between text-[11px] text-zenshi-muted">
          <span className="font-mono tabular-nums">
            {counts.running} {t("tasks.running")} · {counts.done} {t("tasks.done")} ·{" "}
            {counts.failed} {t("tasks.failed")}
          </span>
          <div className="flex items-center gap-1">
            {(["all", "running", "command", "scheduler"] as const).map((item) => (
              <button
                key={item}
                type="button"
                data-testid={`tasks-filter-${item}`}
                onClick={() => setFilter(item)}
                className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                  filter === item
                    ? "bg-[var(--zenshi-fill-muted)] text-zenshi-fg"
                    : "text-zenshi-muted hover:text-zenshi-fg"
                }`}
              >
                {t(`tasks.filter.${item}`)}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Task List */}
      <div className="max-h-48 shrink-0 overflow-y-auto border-b border-zenshi-border">
        {filteredTasks.length === 0 ? (
          <p className="px-4 py-6 text-center text-xs text-zenshi-muted">{t("tasks.empty")}</p>
        ) : (
          <div className="divide-y divide-zenshi-border">
            {filteredTasks.map((task) => {
              const isSelected = selectedTask?.id === task.id;
              return (
                <button
                  key={task.id}
                  type="button"
                  onClick={() => setSelectedId(task.id)}
                  className={`flex w-full items-center justify-between gap-2 px-4 py-2 text-left transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                    isSelected ? "bg-[var(--zenshi-fill-muted)]" : "hover:bg-[var(--zenshi-hover)]"
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {task.source === "scheduler" ? (
                      <Clock className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" />
                    ) : (
                      <Terminal className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" />
                    )}
                    <div className="min-w-0">
                      <div className="truncate text-xs font-medium text-zenshi-fg">{task.title}</div>
                      <div className="truncate font-mono text-[11px] text-zenshi-muted">
                        {task.command}
                      </div>
                    </div>
                  </div>
                  <span
                    className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[11px] font-medium"
                    style={getTaskStatusStyle(task.status)}
                  >
                    {task.status === "running" ? (
                      <StatusRing
                        testId={`task-status-ring-${task.id}`}
                        className="h-3 w-3 text-current"
                      />
                    ) : null}
                    <span>{t(`tasks.status.${task.status}`)}</span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Selected Task Log Tail & Controls */}
      {selectedTask ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex items-center justify-between gap-2 border-b border-zenshi-border px-4 py-2">
            <div className="min-w-0 flex-1">
              <div className="truncate font-mono text-xs font-medium text-zenshi-fg">
                {selectedTask.command}
              </div>
              <div className="truncate font-mono text-[11px] tabular-nums text-zenshi-muted">
                {selectedTask.cwd}
                {selectedTask.exitCode !== undefined ? ` · exit ${selectedTask.exitCode}` : ""}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  void handleCopyLogs(selectedTask);
                }}
                className="inline-flex h-7 items-center gap-1 rounded border border-zenshi-border px-2 text-[11px] text-zenshi-muted transition-colors duration-150 motion-reduce:transition-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
                title={t("tasks.copyLogs")}
              >
                {copiedId === selectedTask.id ? (
                  <Check className="h-3 w-3" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
                <span>{copiedId === selectedTask.id ? t("chat.copied") : t("chat.copy")}</span>
              </button>

              {selectedTask.status === "running" && (
                <button
                  type="button"
                  disabled={pending.has(selectedTask.id)}
                  onClick={() => {
                    void controlTask(selectedTask);
                  }}
                  className="inline-flex h-7 items-center gap-1 rounded border border-zenshi-border px-2 text-[11px] font-medium transition-colors duration-150 motion-reduce:transition-none hover:bg-[var(--zenshi-danger-soft)] focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
                  style={{ color: "var(--zenshi-danger)" }}
                >
                  <Square className="h-3 w-3" />
                  <span>{t("composer.stop")}</span>
                </button>
              )}
            </div>
          </div>

          {/* Monospace Live Log Tail */}
          <div className="flex-1 overflow-auto bg-[var(--zenshi-viewport)] px-3 py-2 font-mono text-xs leading-relaxed">
            {selectedTask.logLines.length === 0 ? (
              <div className="text-zenshi-muted">{t("tasks.waitingOutput")}</div>
            ) : (
              selectedTask.logLines.map((line, index) => (
                <div key={index} className="flex gap-2 whitespace-pre-wrap break-all">
                  <span className="w-7 shrink-0 select-none text-right text-[11px] tabular-nums text-zenshi-muted">
                    {index + 1}
                  </span>
                  <span className="text-zenshi-fg-secondary">{line}</span>
                </div>
              ))
            )}
            <div ref={logEndRef} />
          </div>

          {/* Send Input Form */}
          {selectedTask.source === "command" && <form
            onSubmit={(e) => {
              e.preventDefault();
              void controlTask(selectedTask, stdinValue);
            }}
            className="flex items-center gap-2 border-t border-zenshi-border px-3 py-2"
          >
            <input
              type="text"
              value={stdinValue}
              onChange={(e) => {
                const value = e.target.value;
                setDrafts((prev) => ({ ...prev, [selectedTask.id]: value }));
              }}
              disabled={selectedTask.status !== "running" || pending.has(selectedTask.id)}
              aria-label="Standard input"
              placeholder={
                selectedTask.status === "running"
                  ? t("tasks.stdinPlaceholder")
                  : t("tasks.processExited")
              }
              className="h-7 flex-1 rounded border border-zenshi-border bg-zenshi-surface px-2 font-mono text-xs text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)] disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
            />
            <button
              type="submit"
              disabled={
                selectedTask.status !== "running" ||
                !stdinValue.trim() ||
                pending.has(selectedTask.id)
              }
              className="inline-flex h-7 items-center gap-1 rounded border border-zenshi-border px-2.5 text-xs font-medium text-zenshi-fg transition-colors duration-150 motion-reduce:transition-none hover:bg-[var(--zenshi-hover)] disabled:opacity-40 focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
            >
              <Send className="h-3 w-3" />
              <span>{t("composer.send")}</span>
            </button>
          </form>}
        </div>
      ) : null}
    </div>
  );
}
