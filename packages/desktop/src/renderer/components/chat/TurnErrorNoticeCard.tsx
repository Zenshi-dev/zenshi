import { memo, useCallback, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Info,
  Play,
  RotateCcw,
  SlidersHorizontal,
} from "lucide-react";
import type { TurnErrorCategory, TurnErrorNotice } from "../../../shared/contracts.js";
import { copyTextToClipboard } from "../../lib/clipboard.js";

interface ResolvedTurnErrorCopy {
  readonly headline: string;
  readonly hint: string;
  readonly iconKind: "warning" | "info";
}

function resolveTurnErrorCopy(
  notice: TurnErrorNotice,
  isZh: boolean,
): ResolvedTurnErrorCopy {
  if (notice.code === "ROUTING_PAUSED") {
    return {
      headline: isZh ? "这条路由已暂停" : "This route is paused",
      hint: isZh ? "在“设置 → 模型 → 供应商”中恢复供应商或密钥，或切换模型。"
        : "Resume a provider or key in Settings → Models → Providers, or switch models.",
      iconKind: "info",
    };
  }
  if (notice.code === "NO_ELIGIBLE_KEY") {
    return {
      headline: isZh ? "没有密钥可用于此模型" : "No key can use this model",
      hint: isZh
        ? "在「设置 → 模型 → 供应商」中为已启用的密钥勾选此模型，或切换模型。"
        : "Check Allowed models for an enabled key in Settings → Models → Providers, or switch models.",
      iconKind: "warning",
    };
  }
  if (notice.code === "MCP_REPEATED_FAILURE") {
    return {
      headline: isZh ? "MCP 工具连续返回相同错误，已暂停" : "Paused after repeated MCP tool errors",
      hint: isZh
        ? "请查看上次工具调用的错误，解决后再继续。"
        : "Check the last tool result and correct the problem before continuing.",
      iconKind: "warning",
    };
  }
  const cat: TurnErrorCategory = notice.category;
  switch (cat) {
    case "max_turns":
      return {
        headline: isZh ? "已达到单轮最大步数上限" : "Reached maximum number of turns",
        hint: isZh ? "点击下方继续执行，或发送新消息接着处理。" : "Send a message to continue.",
        iconKind: "info",
      };
    case "max_tokens":
      return {
        headline: isZh ? "回复已达单次输出长度上限" : "Response reached output length limit",
        hint: isZh ? "点击继续执行以补全剩余内容。" : "Continue to generate the rest of the response.",
        iconKind: "info",
      };
    case "rate_limit":
      return {
        headline: isZh ? "请求频率受限" : "Rate limited",
        hint: isZh
          ? "当前请求过多，请稍后重试，或切换其他模型供应商。"
          : "Too many requests right now. Try again in a moment, or switch to a different model.",
        iconKind: "warning",
      };
    case "overloaded":
      return {
        headline: isZh ? "模型服务繁忙" : "Service is busy",
        hint: isZh
          ? "上游模型当前负载过高，请稍后重试或切换其他模型。"
          : "Service is busy. Try again in a moment, or switch to a different model.",
        iconKind: "warning",
      };
    case "server_error":
      return {
        headline: isZh
          ? notice.httpStatus
            ? `上游服务暂时不可用（HTTP ${notice.httpStatus}）`
            : "上游服务暂时不可用"
          : notice.httpStatus
            ? `Server error (HTTP ${notice.httpStatus})`
            : "Server error",
        hint: isZh
          ? "服务暂时异常，请稍后重试或切换其他模型。"
          : "Service is busy. Try again in a moment, or switch to a different model.",
        iconKind: "warning",
      };
    case "auth":
      return {
        headline: isZh ? "身份验证失败" : "Authentication failed",
        hint: isZh
          ? "API Key 可能无效或已过期，请检查模型与路由配置。"
          : "Authentication failed. Check your API key in Models & Routing settings.",
        iconKind: "warning",
      };
    case "forbidden":
      return {
        headline: isZh ? "请求被拒绝" : "Request refused",
        hint: isZh
          ? "当前账号无权访问该模型或额度已用尽，请检查模型配置或切换模型。"
          : "The request was refused. Check your provider permissions or switch models.",
        iconKind: "warning",
      };
    case "context_length":
      return {
        headline: isZh ? "上下文超出模型长度限制" : "Context length limit reached",
        hint: isZh
          ? "可使用 /compact 压缩上下文，或切换到更大上下文窗口的模型。"
          : "Compact the conversation with /compact or switch to a model with a larger context window.",
        iconKind: "warning",
      };
    case "model_not_found":
      return {
        headline: isZh ? "未找到目标模型" : "Model not found",
        hint: isZh
          ? "请检查模型 ID 配置是否正确，或切换到其他可用模型。"
          : "Check the configured model ID or switch to an available model.",
        iconKind: "warning",
      };
    case "content_filter":
      return {
        headline: isZh ? "回复被安全策略拦截" : "Response blocked by content filter",
        hint: isZh
          ? "请调整提问表述后重新发送。"
          : "Adjust your message and try again.",
        iconKind: "warning",
      };
    case "network":
      return {
        headline: isZh ? "网络连接中断" : "Connection interrupted",
        hint: isZh
          ? "请检查网络或代理设置后重试。"
          : "Check your network or proxy settings and try again.",
        iconKind: "warning",
      };
    default:
      return {
        headline: isZh ? "无法完成此次回复" : "Couldn't process that message",
        hint: isZh
          ? "请稍后重试，或展开查看技术详情。"
          : "Try sending your message again, or view details below.",
        iconKind: "warning",
      };
  }
}

export interface TurnErrorNoticeCardProps {
  readonly notice: TurnErrorNotice;
  readonly isZh: boolean;
  readonly isActiveCard: boolean;
  readonly disabled?: boolean;
  readonly onRetry?: () => void;
  readonly onContinue?: () => void;
  readonly onConfigureModels?: () => void;
}

/**
 * Two-tier error presentation:
 * - Active latest turn (`isActiveCard = true`): neutral hairline card (`min(480px, 100%)`),
 *   subtle icon, human headline + actionable hint, collapsible technical details with copy,
 *   and inline recovery actions (`Continue`, `Try again`, `Switch model`).
 * - Superseded historical turn (`isActiveCard = false`): borderless, muted single-line notice
 *   row with expandable technical details so old errors never clutter the transcript.
 */
export const TurnErrorNoticeCard = memo(function TurnErrorNoticeCard({
  notice,
  isZh,
  isActiveCard,
  disabled = false,
  onRetry,
  onContinue,
  onConfigureModels,
}: TurnErrorNoticeCardProps) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const copy = resolveTurnErrorCopy(notice, isZh);
  const Icon = copy.iconKind === "info" ? Info : AlertTriangle;
  const iconTone =
    copy.iconKind === "info" ? "text-zenshi-muted" : "text-zenshi-warning";

  const detailMetaParts: string[] = [];
  if (notice.httpStatus !== undefined) detailMetaParts.push(`HTTP ${notice.httpStatus}`);
  if (notice.code) detailMetaParts.push(notice.code);
  const detailText =
    detailMetaParts.length > 0
      ? `[${detailMetaParts.join(" · ")}] ${notice.rawMessage}`
      : notice.rawMessage;

  const handleCopyDetails = useCallback(() => {
    void copyTextToClipboard(detailText).then((ok) => {
      if (!ok) return;
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    });
  }, [detailText]);

  // Historical / superseded error -> compact borderless notice row
  if (!isActiveCard) {
    return (
      <div
        data-testid="turn-error-notice-row"
        data-error-category={notice.category}
        className="mt-2 flex w-full max-w-[480px] flex-col items-start gap-1 text-xs"
      >
        <div className="flex max-w-full min-w-0 flex-wrap items-center gap-1.5 text-zenshi-muted">
          <Icon className={`h-3.5 w-3.5 shrink-0 ${iconTone}`} aria-hidden="true" />
          <span className="min-w-0 break-words">{copy.headline}</span>
          {detailMetaParts.length > 0 ? (
            <span
              data-testid="turn-error-code-badge"
              className="shrink-0 rounded-md border border-zenshi-border bg-zenshi-surface px-1.5 py-0.5 font-mono text-[11px] font-normal leading-none tabular-nums text-zenshi-muted"
            >
              {detailMetaParts.join(" · ")}
            </span>
          ) : null}
          {notice.rawMessage ? (
            <button
              type="button"
              onClick={() => setDetailsOpen((v) => !v)}
              aria-expanded={detailsOpen}
              className="inline-flex shrink-0 items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zenshi-primary/40 motion-reduce:transition-none"
            >
              <span>{isZh ? "查看详情" : "View details"}</span>
              {detailsOpen ? (
                <ChevronDown className="h-3 w-3" aria-hidden="true" />
              ) : (
                <ChevronRight className="h-3 w-3" aria-hidden="true" />
              )}
            </button>
          ) : null}
        </div>
        {detailsOpen ? (
          <div className="w-full rounded-md border border-zenshi-border bg-zenshi-surface px-2.5 py-2 font-mono text-[11px] leading-relaxed text-zenshi-fg-secondary break-words whitespace-pre-wrap">
            {detailText}
          </div>
        ) : null}
      </div>
    );
  }

  const showContinue = Boolean(notice.continuable && onContinue);
  const showRetry = Boolean(notice.retryable && onRetry);
  const showModelAction = Boolean(notice.modelSwitchHelps && onConfigureModels);

  // Active latest turn -> structured neutral hairline card
  return (
    <div
      role="group"
      aria-label={copy.headline}
      data-testid="turn-error-card"
      data-error-category={notice.category}
      className="mt-2.5 flex w-fit min-w-[min(480px,100%)] max-w-full flex-col overflow-hidden rounded-xl border border-zenshi-border-strong bg-zenshi-card text-xs"
      style={{ boxShadow: "var(--zenshi-shadow-sm)" }}
    >
      <div className="flex items-start gap-2 px-3.5 pt-3 pb-1">
        <span className="flex h-5 shrink-0 items-center">
          <Icon className={`h-3.5 w-3.5 ${iconTone}`} aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 text-[13px] font-medium leading-snug text-zenshi-fg break-words">
            <span>{copy.headline}</span>
            {detailMetaParts.length > 0 ? (
              <span
                data-testid="turn-error-code-badge"
                className="shrink-0 rounded-md border border-zenshi-border bg-zenshi-surface px-1.5 py-0.5 font-mono text-[11px] font-normal leading-none tabular-nums text-zenshi-muted"
              >
                {detailMetaParts.join(" · ")}
              </span>
            ) : null}
          </div>
          <p className="mt-0.5 text-xs leading-relaxed text-zenshi-muted break-words">
            {copy.hint}
          </p>
        </div>
      </div>

      {/* Collapsible technical details */}
      {notice.rawMessage ? (
        <div className="px-3.5 pt-1">
          <button
            type="button"
            onClick={() => setDetailsOpen((v) => !v)}
            aria-expanded={detailsOpen}
            data-testid="turn-error-details-toggle"
            className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 -ml-1.5 text-[11px] text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zenshi-primary/40 motion-reduce:transition-none"
          >
            {detailsOpen ? (
              <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
            ) : (
              <ChevronRight className="h-3 w-3 shrink-0" aria-hidden="true" />
            )}
            <span>{isZh ? "查看详情" : "View details"}</span>
          </button>

          {detailsOpen ? (
            <div className="mt-1.5 mb-1 rounded-md border border-zenshi-border bg-zenshi-surface p-2">
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] text-zenshi-muted">
                  {detailMetaParts.length > 0
                    ? detailMetaParts.join(" · ")
                    : isZh
                      ? "技术详情"
                      : "Details"}
                </span>
                <button
                  type="button"
                  onClick={handleCopyDetails}
                  className="inline-flex h-5 items-center gap-1 px-1.5 text-[11px] text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zenshi-primary/40 motion-reduce:transition-none"
                >
                  {copied ? (
                    <Check className="h-3 w-3 text-zenshi-success" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3 w-3" aria-hidden="true" />
                  )}
                  <span>{copied ? (isZh ? "已复制" : "Copied") : isZh ? "复制" : "Copy"}</span>
                </button>
              </div>
              <pre className="max-h-60 overflow-auto font-mono text-[11px] leading-relaxed text-zenshi-fg-secondary whitespace-pre-wrap break-words">
                {notice.rawMessage}
              </pre>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Inline recovery actions */}
      {showContinue || showRetry || showModelAction ? (
        <div className="flex flex-wrap items-center gap-2 px-3.5 pt-2 pb-3">
          {showContinue ? (
            <button
              type="button"
              disabled={disabled}
              data-testid="turn-error-continue-btn"
              onClick={onContinue}
              className="inline-flex h-7 items-center gap-1.5 rounded-md bg-zenshi-primary px-2.5 text-xs font-medium text-zenshi-primary-fg transition-opacity duration-150 hover:opacity-90 disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zenshi-primary/40 motion-reduce:transition-none"
            >
              <Play className="h-3 w-3" aria-hidden="true" />
              <span>{isZh ? "继续执行" : "Continue"}</span>
            </button>
          ) : null}

          {showRetry ? (
            <button
              type="button"
              disabled={disabled}
              data-testid="turn-error-retry-btn"
              onClick={onRetry}
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-zenshi-border-strong bg-zenshi-bg px-2.5 text-xs font-medium text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zenshi-primary/40 motion-reduce:transition-none"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              <span>{isZh ? "重试" : "Try again"}</span>
            </button>
          ) : null}

          {showModelAction ? (
            <button
              type="button"
              disabled={disabled}
              data-testid="turn-error-switch-model-btn"
              onClick={onConfigureModels}
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-zenshi-border bg-transparent px-2.5 text-xs text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zenshi-primary/40 motion-reduce:transition-none"
            >
              <SlidersHorizontal className="h-3 w-3" aria-hidden="true" />
              <span>
                {notice.category === "auth" || notice.category === "forbidden"
                  ? isZh
                    ? "检查模型配置"
                    : "Model settings"
                  : isZh
                    ? "切换模型"
                    : "Switch model"}
              </span>
            </button>
          ) : null}
        </div>
      ) : (
        <div className="h-2.5" aria-hidden="true" />
      )}
    </div>
  );
});
