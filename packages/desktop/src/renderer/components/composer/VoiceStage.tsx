import { useEffect, useMemo } from "react";
import { createPortal } from "react-dom";
import { Check, X } from "lucide-react";
import { useI18n } from "../../lib/i18n.js";

export interface VoiceStageProps {
  readonly phase: "listening" | "transcribing";
  readonly levels: readonly number[];
  readonly seconds: number;
  readonly onCancel: () => void;
  readonly onFinish: () => void;
}

function formatClock(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/**
 * Full-window hands-free voice stage: a breathing ring that follows the live microphone
 * level, a conic sweep while transcribing, and two round controls. Esc cancels, Enter or
 * Space finishes.
 */
export function VoiceStage({ phase, levels, seconds, onCancel, onFinish }: VoiceStageProps) {
  const { t } = useI18n();

  const level = useMemo(() => {
    if (levels.length === 0) return 0;
    const sum = levels.reduce((acc, v) => acc + v, 0);
    return Math.min(1, Math.max(0, (sum / levels.length - 0.16) / 0.55));
  }, [levels]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      } else if ((event.key === "Enter" || event.key === " ") && phase === "listening") {
        event.preventDefault();
        event.stopPropagation();
        onFinish();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onCancel, onFinish, phase]);

  const bars = useMemo(() => {
    const half = levels.slice(0, 10);
    return [...half].reverse().concat(half);
  }, [levels]);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("composer.voiceInput")}
      data-testid="voice-stage"
      data-phase={phase}
      className="zenshi-voice-stage zenshi-overlay-enter fixed inset-0 z-[9000] flex flex-col items-center justify-center"
    >
      <div
        className="zenshi-voice-ring"
        data-phase={phase}
        style={{ "--voice-level": level.toFixed(3) } as React.CSSProperties}
        aria-hidden="true"
      />

      <div className="zenshi-voice-meta" aria-live="polite">
        <span className="tabular-nums">{formatClock(seconds)}</span>
        <span className="zenshi-voice-meta-sep" aria-hidden="true" />
        <span>
          {phase === "listening" ? t("composer.voiceListening") : t("composer.voiceTranscribing")}
        </span>
      </div>

      <div className="zenshi-voice-bars" aria-hidden="true">
        {bars.map((v, idx) => (
          <span
            key={idx}
            className="zenshi-voice-bar"
            style={{ height: `${Math.round(4 + Math.min(1, v) * 28)}px` }}
          />
        ))}
      </div>

      <div className="absolute bottom-14 flex items-center gap-4">
        <button
          type="button"
          onClick={onCancel}
          aria-label={t("composer.voiceCancel")}
          title={`${t("composer.voiceCancel")} (Esc)`}
          className="zenshi-voice-btn"
        >
          <X className="h-5 w-5" aria-hidden="true" />
        </button>
        {phase === "listening" ? (
          <button
            type="button"
            onClick={onFinish}
            aria-label={t("composer.voiceFinish")}
            title={t("composer.voiceFinish")}
            className="zenshi-voice-btn zenshi-voice-btn-primary"
            autoFocus
          >
            <Check className="h-5 w-5" aria-hidden="true" />
          </button>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}
