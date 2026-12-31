import { useEffect, useRef, useState } from "react";
import {
  Check,
  Pause,
  Pencil,
  Play,
  RotateCcw,
  Target,
  X,
} from "lucide-react";
import type {
  ConversationWidthPreset,
  DesktopCheckpointItem,
  DesktopGoalSnapshot,
} from "../../../shared/contracts.js";
import { useI18n } from "../../lib/i18n.js";

export interface SessionProgressBarProps {
  readonly widthPreset: ConversationWidthPreset;
  readonly goal?: DesktopGoalSnapshot;
  readonly checkpoints: readonly DesktopCheckpointItem[];
  readonly onGoalCommand: (cmd: string) => void;
  readonly onRollbackLatest: () => void;
}

const GOAL_MAX_ROUND_PRESETS = [12, 30, 100, 0] as const;

/**
 * Quiet composer-adjacent utility strip reserved strictly for active `/goal`
 * runs and 1-click file checkpoint rollbacks. Turn `steps` / `todo` checklists
 * live exclusively inline inside the conversation stream (`step-plan` card)
 * to avoid duplicate checklists.
 */
export function SessionProgressBar({
  widthPreset,
  goal,
  checkpoints,
  onGoalCommand,
  onRollbackLatest,
}: SessionProgressBarProps) {
  const { t, locale } = useI18n();
  const isZh = locale.startsWith("zh");
  const [editorOpen, setEditorOpen] = useState(false);
  const [objectiveDraft, setObjectiveDraft] = useState(goal?.goalText ?? "");
  const [customMaxDraft, setCustomMaxDraft] = useState(
    goal && goal.maxIterations > 0 ? String(goal.maxIterations) : "",
  );
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setObjectiveDraft(goal?.goalText ?? "");
    setCustomMaxDraft(goal && goal.maxIterations > 0 ? String(goal.maxIterations) : "");
  }, [goal?.goalText, goal?.maxIterations]);

  useEffect(() => {
    if (!editorOpen) return;
    const onPointerDown = (ev: PointerEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(ev.target as Node)) {
        setEditorOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setEditorOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [editorOpen]);

  const hasActiveGoal = Boolean(goal && goal.status !== "idle" && goal.goalText.trim().length > 0);
  const hasCheckpoints = checkpoints.length > 0;

  if (!hasActiveGoal && !hasCheckpoints) {
    return null;
  }

  const maxWidthClass =
    widthPreset === "760px"
      ? "max-w-[760px]"
      : widthPreset === "920px"
        ? "max-w-[920px]"
        : "max-w-full";

  const formatRoundLabel = (g: DesktopGoalSnapshot): string => {
    if (g.maxIterations === 0) {
      return isZh
        ? `第 ${g.iterationsUsed} 轮 · 无限`
        : `Turn ${g.iterationsUsed} · ∞`;
    }
    return isZh
      ? `第 ${g.iterationsUsed}/${g.maxIterations} 轮`
      : `Turn ${g.iterationsUsed}/${g.maxIterations}`;
  };

  const commitObjective = () => {
    const cleaned = objectiveDraft.replace(/\s+/g, " ").trim();
    if (!cleaned) return;
    onGoalCommand(`/goal edit ${cleaned}`);
    setEditorOpen(false);
  };

  const commitCustomMax = () => {
    const raw = customMaxDraft.trim().toLowerCase();
    if (!raw || raw === "0" || raw === "unlimited" || raw === "无限") {
      onGoalCommand("/goal max unlimited");
      return;
    }
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      onGoalCommand(`/goal max ${parsed}`);
    }
  };

  return (
    <div className="relative z-10 w-full px-4 pt-1.5" data-testid="session-progress-bar">
      <div
        className={`mx-auto flex ${maxWidthClass} flex-wrap items-center justify-between gap-2 text-xs text-zenshi-fg`}
      >
        <div className="relative flex min-w-0 flex-1 flex-wrap items-center gap-2" ref={popoverRef}>
          {hasActiveGoal && goal ? (
            <>
              <div className="inline-flex min-w-0 items-center gap-1.5 rounded-lg border border-zenshi-border bg-zenshi-card px-2.5 py-1">
                <button
                  type="button"
                  data-testid="goal-pill-edit-trigger"
                  aria-expanded={editorOpen}
                  onClick={() => setEditorOpen((v) => !v)}
                  title={isZh ? "点击查看或修改目标与轮次上限" : "Edit goal objective & max turns"}
                  className="inline-flex min-w-0 items-center gap-1.5 rounded text-left transition-colors duration-150 hover:text-zenshi-fg focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                >
                  <Target className="h-3.5 w-3.5 shrink-0 text-zenshi-fg-secondary" aria-hidden="true" />
                  <span className="shrink-0 font-medium text-zenshi-fg">
                    {t("progress.goal")}
                  </span>
                  <span
                    data-testid="goal-round-counter"
                    className="shrink-0 font-mono text-[11px] tabular-nums text-zenshi-muted"
                  >
                    {formatRoundLabel(goal)}
                  </span>
                  {goal.qualityGateCount > 0 ? (
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-zenshi-muted">
                      · {goal.qualityGateCount} {t("progress.gates")}
                    </span>
                  ) : null}
                  <span className="max-w-[240px] truncate text-zenshi-fg-secondary">
                    {goal.goalText}
                  </span>
                  <Pencil className="h-3 w-3 shrink-0 text-zenshi-muted opacity-70" aria-hidden="true" />
                </button>

                {goal.status === "active" ? (
                  <button
                    type="button"
                    data-testid="goal-pause-btn"
                    onClick={() => onGoalCommand("/goal pause")}
                    title={t("progress.pauseGoal")}
                    aria-label={t("progress.pauseGoal")}
                    className="inline-flex h-5 w-5 items-center justify-center rounded text-zenshi-muted transition-colors duration-150 motion-reduce:transition-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
                  >
                    <Pause className="h-3 w-3" aria-hidden="true" />
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="goal-resume-btn"
                    onClick={() => onGoalCommand("/goal resume")}
                    title={t("progress.resumeGoal")}
                    aria-label={t("progress.resumeGoal")}
                    className="inline-flex h-5 w-5 items-center justify-center rounded text-zenshi-fg transition-colors duration-150 motion-reduce:transition-none hover:bg-[var(--zenshi-hover)] focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
                  >
                    <Play className="h-3 w-3" aria-hidden="true" />
                  </button>
                )}

                <button
                  type="button"
                  data-testid="goal-clear-btn"
                  onClick={() => {
                    setEditorOpen(false);
                    onGoalCommand("/goal clear");
                  }}
                  title={t("progress.clearGoal")}
                  aria-label={t("progress.clearGoal")}
                  className="inline-flex h-5 w-5 items-center justify-center rounded text-zenshi-muted transition-colors duration-150 motion-reduce:transition-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-danger focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>

              {editorOpen ? (
                <div
                  role="dialog"
                  aria-label={isZh ? "编辑 Goal 目标与轮次" : "Edit Goal & Turn Limit"}
                  data-testid="goal-editor-popover"
                  className="absolute bottom-full left-0 z-30 mb-2 w-[360px] max-w-[92vw] space-y-3 rounded-2xl border border-zenshi-border-strong bg-zenshi-card p-2.5 text-xs"
                  style={{ boxShadow: "var(--zenshi-shadow-md)" }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-zenshi-fg">
                      {isZh ? "Goal 目标与推进轮次" : "Goal Objective & Turn Cap"}
                    </span>
                    <button
                      type="button"
                      onClick={() => setEditorOpen(false)}
                      aria-label={t("common.cancel")}
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>

                  {/* Objective editor (#35) */}
                  <div className="space-y-1.5">
                    <label className="block text-[11px] text-zenshi-muted" htmlFor="zenshi-goal-objective-input">
                      {isZh ? "当前目标描述" : "Objective"}
                    </label>
                    <textarea
                      id="zenshi-goal-objective-input"
                      data-testid="goal-objective-input"
                      rows={3}
                      value={objectiveDraft}
                      onChange={(e) => setObjectiveDraft(e.target.value)}
                      className="w-full resize-none rounded-md border border-zenshi-border-strong bg-zenshi-bg px-2.5 py-1.5 text-xs text-zenshi-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
                    />
                    <div className="flex justify-end">
                      <button
                        type="button"
                        data-testid="goal-save-objective-btn"
                        disabled={!objectiveDraft.trim() || objectiveDraft.trim() === goal.goalText.trim()}
                        onClick={commitObjective}
                        className="inline-flex h-7 items-center gap-1 rounded-md bg-zenshi-primary px-2.5 text-[11px] font-medium text-zenshi-primary-fg transition-opacity hover:opacity-90 disabled:opacity-45"
                      >
                        <Check className="h-3 w-3" aria-hidden="true" />
                        <span>{isZh ? "保存目标" : "Save Objective"}</span>
                      </button>
                    </div>
                  </div>

                  {/* Max rounds selector (#34) */}
                  <div className="space-y-1.5 border-t border-zenshi-border pt-2.5">
                    <div className="flex items-center justify-between text-[11px] text-zenshi-muted">
                      <span>{isZh ? "最大推进轮数" : "Max autonomous turns"}</span>
                      <span className="font-mono tabular-nums text-zenshi-fg-secondary">
                        {formatRoundLabel(goal)}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      {GOAL_MAX_ROUND_PRESETS.map((preset) => {
                        const active = goal.maxIterations === preset;
                        return (
                          <button
                            key={preset}
                            type="button"
                            data-testid={`goal-max-preset-${preset === 0 ? "unlimited" : preset}`}
                            onClick={() =>
                              onGoalCommand(
                                preset === 0 ? "/goal max unlimited" : `/goal max ${preset}`,
                              )
                            }
                            className={`inline-flex h-6 items-center rounded-md border px-2 font-mono text-[11px] transition-colors ${
                              active
                                ? "border-zenshi-primary bg-[var(--zenshi-accent-soft)] font-medium text-zenshi-primary"
                                : "border-zenshi-border bg-zenshi-bg text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)]"
                            }`}
                          >
                            {preset === 0 ? (isZh ? "无限" : "∞") : String(preset)}
                          </button>
                        );
                      })}
                      <div className="ml-auto inline-flex items-center gap-1">
                        <input
                          type="number"
                          min={0}
                          max={9999}
                          data-testid="goal-max-custom-input"
                          value={customMaxDraft}
                          onChange={(e) => setCustomMaxDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              commitCustomMax();
                            }
                          }}
                          placeholder={isZh ? "自定义" : "Custom"}
                          className="h-6 w-16 rounded-md border border-zenshi-border-strong bg-zenshi-bg px-1.5 font-mono text-[11px] tabular-nums text-zenshi-fg"
                        />
                        <button
                          type="button"
                          data-testid="goal-max-custom-apply-btn"
                          onClick={commitCustomMax}
                          className="inline-flex h-6 items-center rounded-md border border-zenshi-border-strong bg-zenshi-bg px-2 text-[11px] text-zenshi-fg hover:bg-[var(--zenshi-hover)]"
                        >
                          {isZh ? "应用" : "Set"}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              ) : null}
            </>
          ) : null}
        </div>

        {hasCheckpoints ? (
          <button
            type="button"
            onClick={onRollbackLatest}
            title={t("progress.rollbackTitle", {
              label: checkpoints[checkpoints.length - 1]?.label ?? "",
            })}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-zenshi-border bg-zenshi-card px-2.5 py-1 font-mono text-[11px] tabular-nums text-zenshi-fg-secondary transition-colors duration-150 motion-reduce:transition-none hover:border-zenshi-border-strong hover:text-zenshi-fg focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
          >
            <RotateCcw className="h-3 w-3 text-zenshi-muted" aria-hidden="true" />
            <span>
              {t("progress.rollback")} ({checkpoints.length})
            </span>
          </button>
        ) : null}
      </div>
    </div>
  );
}
