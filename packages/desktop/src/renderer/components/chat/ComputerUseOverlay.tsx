import React from "react";
import { CirclePause, Ellipsis, Eye, EyeOff, MousePointer2, ShieldAlert, Square } from "lucide-react";
import type {
  ComputerApprovalDecision,
  ComputerApprovalRequestEvent,
  ComputerOverlayState,
  ComputerRiskTier,
} from "../../../shared/computer-types.js";
import { computerActionLabel, computerOverlayLabels } from "../../../shared/computer-overlay.js";
import { useI18n } from "../../lib/i18n.js";

const FOCUS_RING_CLASS =
  "outline-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]";

export interface ComputerUseApprovalCardProps {
  readonly request: ComputerApprovalRequestEvent;
  readonly onDecision: (requestId: string, decision: ComputerApprovalDecision) => void;
  readonly disabled?: boolean;
}

function getRiskMeta(
  tier: ComputerRiskTier,
  isZh: boolean,
): { readonly label: string; readonly className: string } {
  switch (tier) {
    case "handoff":
      return {
        label: isZh ? "需人工接管" : "Hand-off",
        className: "bg-[var(--zenshi-danger-soft)] text-zenshi-danger",
      };
    case "always_confirm":
      return {
        label: isZh ? "高风险确认" : "Always confirm",
        className: "bg-[var(--zenshi-warning-soft)] text-zenshi-warning",
      };
    case "pre_approvable":
      return {
        label: isZh ? "可预授权" : "Pre-approvable",
        className: "bg-[var(--zenshi-accent-soft)] text-zenshi-primary",
      };
    case "always_allow":
      return {
        label: isZh ? "只读放行" : "Always allow",
        className: "bg-[var(--zenshi-success-soft)] text-zenshi-success",
      };
  }
}

export function ComputerUseApprovalCard({
  request,
  onDecision,
  disabled = false,
}: ComputerUseApprovalCardProps): React.ReactElement {
  const { locale } = useI18n();
  const isZh = locale.startsWith("zh");
  const risk = getRiskMeta(request.riskTier, isZh);
  const title = isZh
    ? `允许 Zenshi 使用 ${request.appDisplayName}？`
    : `Allow Zenshi to use ${request.appDisplayName}?`;

  return (
    <div
      role="alertdialog"
      aria-label={title}
      aria-live="assertive"
      data-testid="computer-approval-card"
      data-request-id={request.requestId}
      className="mx-auto w-full max-w-2xl rounded-2xl border border-zenshi-border-strong bg-zenshi-card p-2 [overflow-wrap:anywhere]"
      style={{ boxShadow: "var(--zenshi-shadow-sm)" }}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <ShieldAlert className="h-4 w-4 shrink-0 text-zenshi-warning" aria-hidden="true" />
          <span className="min-w-0 text-[13px] font-medium text-zenshi-fg">
            {title}
          </span>
        </div>
        <span
          data-testid="computer-approval-risk-badge"
          data-risk-tier={request.riskTier}
          className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${risk.className}`}
        >
          {risk.label}
        </span>
      </div>

      <div className="mt-2 space-y-1">
        <p className="max-w-[65ch] text-xs text-zenshi-fg-secondary">{request.reason}</p>
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-zenshi-muted">
          <span>{isZh ? "操作：" : "Action:"}</span>
          <span
            data-testid="computer-approval-action-name"
            title={request.action}
            className="rounded-md bg-[var(--zenshi-fill-subtle)] px-1.5 py-0.5 text-[11px] text-zenshi-fg-secondary"
          >
            {computerActionLabel(request.action, isZh)}
          </span>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          data-testid="computer-approval-deny-btn"
          disabled={disabled}
          onClick={() => onDecision(request.requestId, "deny")}
          className={`inline-flex h-8 items-center rounded-md border border-zenshi-border-strong bg-zenshi-bg px-3 text-xs font-medium text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] disabled:opacity-50 motion-reduce:transition-none ${FOCUS_RING_CLASS}`}
        >
          {isZh ? "拒绝" : "Deny"}
        </button>
        <button
          type="button"
          data-testid="computer-approval-allow-once-btn"
          disabled={disabled}
          onClick={() => onDecision(request.requestId, "allow_once")}
          className={`inline-flex h-8 items-center rounded-md border border-zenshi-primary bg-[var(--zenshi-accent-soft)] px-3 text-xs font-medium text-zenshi-primary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] disabled:opacity-50 motion-reduce:transition-none ${FOCUS_RING_CLASS}`}
        >
          {isZh ? "本次对话允许" : "Allow this conversation"}
        </button>
        <button
          type="button"
          data-testid="computer-approval-always-allow-btn"
          disabled={disabled}
          onClick={() => onDecision(request.requestId, "always_allow")}
          className={`inline-flex h-8 items-center rounded-md bg-zenshi-fg px-3 text-xs font-medium text-zenshi-bg transition-opacity duration-150 hover:opacity-90 disabled:opacity-50 motion-reduce:transition-none ${FOCUS_RING_CLASS}`}
        >
          {isZh ? "始终允许此应用" : "Always allow this app"}
        </button>
      </div>
    </div>
  );
}

export interface ComputerUsePipBadgeProps {
  readonly overlay: ComputerOverlayState;
  readonly onHidePip?: () => void;
  readonly onStop?: () => void;
}

export function ComputerUsePipBadge({
  overlay,
  onHidePip,
  onStop,
}: ComputerUsePipBadgeProps): React.ReactElement | null {
  const { locale } = useI18n();
  const isZh = locale.startsWith("zh");

  if (!overlay.active || overlay.pipHidden) {
    return null;
  }

  const labels = computerOverlayLabels(overlay, isZh);
  const phase = overlay.phase ?? "operating";
  const Icon = phase === "observing" ? Eye : phase === "waiting" ? CirclePause : phase === "thinking" ? Ellipsis : MousePointer2;
  const validAccent = phase === "waiting" ? "var(--zenshi-warning)"
    : phase === "thinking" ? "var(--zenshi-fg-secondary)"
    : /^#[0-9a-fA-F]{6}$/.test(overlay.accentColor) ? overlay.accentColor : "var(--zenshi-primary)";

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="computer-pip-badge"
      data-phase={phase}
      className="fixed top-12 right-4 z-40 inline-flex max-w-[min(28rem,calc(100vw-2rem))] items-center gap-2 rounded-2xl border border-zenshi-border-strong bg-zenshi-card p-1.5 shadow-md"
    >
      <span
        aria-hidden="true"
        className="ml-1 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full"
        style={{ color: `color-mix(in srgb, ${validAccent} 65%, var(--zenshi-fg))`, backgroundColor: `color-mix(in srgb, ${validAccent} 12%, transparent)` }}
      >
        <Icon className="h-4 w-4" />
      </span>
      <div className="flex min-w-0 flex-col gap-0.5 text-xs text-zenshi-fg">
        <span className="truncate text-[13px] font-medium" title={labels.label}>{labels.label}</span>
        <span data-testid="computer-pip-app-name" className="truncate text-zenshi-muted">
          {labels.detail}
        </span>
      </div>
      {labels.esc ? (
        <kbd
          data-testid="computer-pip-esc-label"
          className="hidden shrink-0 rounded-md border border-zenshi-border bg-[var(--zenshi-fill-subtle)] px-1.5 py-0.5 font-mono text-[11px] text-zenshi-fg-secondary sm:inline-block"
        >
          {labels.esc}
        </kbd>
      ) : null}
      {onHidePip ? (
        <button
          type="button"
          data-testid="computer-pip-hide-btn"
          aria-label={isZh ? "隐藏画中画指示器" : "Hide PIP indicator"}
          title={isZh ? "隐藏画中画指示器" : "Hide PIP indicator"}
          onClick={onHidePip}
          className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none ${FOCUS_RING_CLASS}`}
        >
          <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      ) : null}
      {onStop ? (
        <button
          type="button"
          data-testid="computer-pip-stop-btn"
          aria-label={labels.stopTitle}
          aria-keyshortcuts={labels.esc ? "Escape" : undefined}
          title={labels.stopTitle}
          onClick={onStop}
          className={`inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg border border-transparent bg-[var(--zenshi-danger-soft)] px-3 text-xs font-medium text-zenshi-danger transition-colors duration-150 hover:opacity-90 motion-reduce:transition-none ${FOCUS_RING_CLASS}`}
        >
          <Square className="h-3 w-3" fill="currentColor" aria-hidden="true" />
          <span>{labels.stop}</span>
        </button>
      ) : null}
    </div>
  );
}
