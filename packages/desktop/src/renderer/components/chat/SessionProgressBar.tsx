import {
  Pause,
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
  const { t } = useI18n();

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

  return (
    <div className="relative z-10 w-full px-4 pt-1.5" data-testid="session-progress-bar">
      <div
        className={`mx-auto flex ${maxWidthClass} flex-wrap items-center justify-between gap-2 text-xs text-zenshi-fg`}
      >
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          {hasActiveGoal && goal ? (
            <div className="inline-flex min-w-0 items-center gap-1.5 rounded-lg border border-zenshi-border bg-zenshi-card px-2.5 py-1">
              <Target className="h-3.5 w-3.5 shrink-0 text-zenshi-fg-secondary" aria-hidden="true" />
              <span className="shrink-0 font-medium text-zenshi-fg">
                {t("progress.goal")}
              </span>
              <span className="shrink-0 font-mono text-[11px] tabular-nums text-zenshi-muted">
                {goal.iterationsUsed}/{goal.maxIterations}
              </span>
              {goal.qualityGateCount > 0 ? (
                <span className="shrink-0 font-mono text-[11px] tabular-nums text-zenshi-muted">
                  · {goal.qualityGateCount} {t("progress.gates")}
                </span>
              ) : null}
              <span className="max-w-[240px] truncate text-zenshi-fg-secondary">
                {goal.goalText}
              </span>
              {goal.status === "active" ? (
                <button
                  type="button"
                  onClick={() => onGoalCommand("/goal pause")}
                  title={t("progress.pauseGoal")}
                  aria-label={t("progress.pauseGoal")}
                  className="inline-flex h-5 w-5 items-center justify-center rounded text-zenshi-muted transition-colors duration-150 motion-reduce:transition-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
                >
                  <Pause className="h-3 w-3" aria-hidden="true" />
                </button>
              ) : goal.status === "paused" ? (
                <button
                  type="button"
                  onClick={() => onGoalCommand("/goal resume")}
                  title={t("progress.resumeGoal")}
                  aria-label={t("progress.resumeGoal")}
                  className="inline-flex h-5 w-5 items-center justify-center rounded text-zenshi-fg transition-colors duration-150 motion-reduce:transition-none hover:bg-[var(--zenshi-hover)] focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
                >
                  <Play className="h-3 w-3" aria-hidden="true" />
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => onGoalCommand("/goal clear")}
                title={t("progress.clearGoal")}
                aria-label={t("progress.clearGoal")}
                className="inline-flex h-5 w-5 items-center justify-center rounded text-zenshi-muted transition-colors duration-150 motion-reduce:transition-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-danger focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            </div>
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
