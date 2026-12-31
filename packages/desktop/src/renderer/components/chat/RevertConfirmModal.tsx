import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FileCode2, Info } from "lucide-react";
import type { RevertFilePreviewItem } from "../../../shared/contracts.js";

export interface RevertConfirmModalProps {
  readonly isOpen: boolean;
  readonly locale: string;
  readonly loading: boolean;
  readonly submitting: boolean;
  readonly files: readonly RevertFilePreviewItem[];
  readonly fetchError: string | null;
  readonly fileRevertBlockedByFork: boolean;
  readonly conversationOnly: boolean;
  readonly onConversationOnlyChange: (next: boolean) => void;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
}

function getBasename(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

export function RevertConfirmModalContent({
  locale,
  loading,
  submitting,
  files,
  fetchError,
  fileRevertBlockedByFork,
  conversationOnly,
  onConversationOnlyChange,
  onClose,
  onConfirm,
}: Omit<RevertConfirmModalProps, "isOpen">) {
  const isZh = locale.startsWith("zh");
  const confirmBtnRef = useRef<HTMLButtonElement | null>(null);
  const [expandedDiffPath, setExpandedDiffPath] = useState<string | null>(null);

  useEffect(() => {
    const raf =
      typeof window !== "undefined" && typeof window.requestAnimationFrame === "function"
        ? window.requestAnimationFrame(() => confirmBtnRef.current?.focus())
        : null;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        onClose();
      } else if (ev.key === "Enter" && !submitting) {
        const tag = (ev.target as HTMLElement | null)?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA") return;
        if (ev.target instanceof HTMLButtonElement && ev.target !== confirmBtnRef.current) return;
        ev.preventDefault();
        onConfirm();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      if (raf !== null) window.cancelAnimationFrame(raf);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [submitting, onClose, onConfirm]);

  const hasFiles = files.length > 0;
  let subtitle: string;
  let infoTooltip: string | null = null;

  if (conversationOnly) {
    subtitle = isZh
      ? "仅会还原对话；您的文件将保持不变。"
      : "Only the conversation will be rewound; your files will be left as-is.";
  } else if (fetchError) {
    subtitle = isZh
      ? `确定此撤销操作将产生的代码更改时出错：${fetchError}`
      : `There was an error determining the code changes that this undo action will make: ${fetchError}`;
  } else if (loading) {
    subtitle = isZh
      ? "正在检查此撤销操作涉及的工作区更改…"
      : "Checking workspace changes affected by this undo action…";
  } else if (hasFiles) {
    subtitle = isZh
      ? "撤销操作会将您的整个工作区恢复到此时间点的状态。"
      : "Undo restores your entire workspace to its state at this point.";
    infoTooltip = isZh
      ? "以下文件曾由智能体更改，系统将还原这些文件；但如果您的工作区在此期间因其他原因（例如同步）而发生更改，其他文件也可能会受到影响。"
      : "The files below were changed by the agent and will be reverted, but other files may also be affected if your workspace changed for other reasons in the meantime.";
  } else {
    subtitle = isZh
      ? "此撤销操作不会进行任何代码更改。"
      : "This undo action will not make any code changes.";
  }

  return (
    <div
      data-testid="revert-confirm-modal"
      className="fixed inset-0 z-[9500] flex items-center justify-center bg-[var(--zenshi-scrim,rgba(15,18,24,0.35))] p-4"
      onMouseDown={(ev) => {
        if (ev.target === ev.currentTarget && !submitting) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="revert-confirm-modal-title"
        className="w-full max-w-[460px] overflow-hidden rounded-lg border border-zenshi-border bg-zenshi-card text-zenshi-fg"
        style={{ boxShadow: "var(--zenshi-shadow-lg)" }}
      >
        <div className="px-5 pt-5 pb-4">
          <h2
            id="revert-confirm-modal-title"
            className="mb-2 text-base font-semibold tracking-tight text-zenshi-fg"
          >
            {isZh ? "确认撤销" : "Confirm Undo"}
          </h2>

          <p className="mb-4 max-w-[65ch] text-[13px] leading-relaxed text-zenshi-muted">
            <span>{subtitle}</span>
            {infoTooltip ? (
              <span
                title={infoTooltip}
                aria-label={infoTooltip}
                className="ml-1 inline-flex cursor-help items-center align-text-bottom text-zenshi-muted transition-colors hover:text-zenshi-fg"
              >
                <Info className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
            ) : null}
          </p>

          <div className="mb-2" data-testid="revert-workspace-checkbox">
            <label
              className={`inline-flex select-none items-center gap-2 text-[13px] text-zenshi-fg ${
                fileRevertBlockedByFork || submitting
                  ? "cursor-not-allowed opacity-55"
                  : "cursor-pointer"
              }`}
            >
              <input
                type="checkbox"
                checked={!conversationOnly}
                disabled={fileRevertBlockedByFork || submitting}
                onChange={(ev) => {
                  if (!fileRevertBlockedByFork) {
                    onConversationOnlyChange(!ev.target.checked);
                  }
                }}
                className="h-3.5 w-3.5 border-zenshi-border-strong accent-[var(--zenshi-primary)]"
              />
              <span>{isZh ? "还原文件更改" : "Revert file changes"}</span>
            </label>
            {fileRevertBlockedByFork ? (
              <p
                className="mt-1 max-w-[65ch] pl-5 text-xs text-zenshi-muted"
                data-testid="revert-prefork-note"
              >
                {isZh
                  ? "无法还原 Fork 点之前的文件更改，因为它们属于原对话。"
                  : "File changes before the fork point can't be reverted because they belong to the original conversation."}
              </p>
            ) : null}
          </div>

          {hasFiles && !fileRevertBlockedByFork ? (
            <div
              data-testid="revert-file-preview-list"
              className={`mt-2 max-h-52 space-y-1 overflow-y-auto border-t border-zenshi-border pt-2 transition-all duration-150 motion-reduce:transition-none ${
                conversationOnly ? "pointer-events-none opacity-40 grayscale" : ""
              }`}
            >
              {files.map((item) => {
                const name = getBasename(item.filePath);
                const isExpanded = expandedDiffPath === item.filePath;
                const hasDiff = item.diff.trim().length > 0;
                return (
                  <div
                    key={item.filePath}
                    className="rounded-md px-1.5 py-1 hover:bg-[var(--zenshi-hover)]"
                  >
                    <div className="group/file-summary flex items-center justify-between gap-2 text-xs">
                      <div className="flex min-w-0 items-center gap-1.5" title={item.filePath}>
                        <FileCode2
                          className="h-3.5 w-3.5 shrink-0 text-zenshi-muted"
                          aria-hidden="true"
                        />
                        <span className="truncate font-medium text-zenshi-fg">{name}</span>
                        {item.actionType === "create" ? (
                          <span className="shrink-0 text-zenshi-success">
                            {isZh ? "创建" : "Create"}
                          </span>
                        ) : item.actionType === "delete" ? (
                          <span className="shrink-0 text-zenshi-danger">
                            {isZh ? "删除" : "Delete"}
                          </span>
                        ) : item.additions > 0 || item.deletions > 0 ? (
                          <span className="inline-flex shrink-0 items-center gap-1 tabular-nums">
                            {item.additions > 0 ? (
                              <span className="text-zenshi-success">+{item.additions}</span>
                            ) : null}
                            {item.deletions > 0 ? (
                              <span className="text-zenshi-danger">-{item.deletions}</span>
                            ) : null}
                          </span>
                        ) : (
                          <span className="shrink-0 text-zenshi-warning">
                            {isZh ? "已修改" : "Modified"}
                          </span>
                        )}
                      </div>
                      {hasDiff ? (
                        <button
                          type="button"
                          tabIndex={conversationOnly ? -1 : 0}
                          onClick={() =>
                            setExpandedDiffPath((cur) =>
                              cur === item.filePath ? null : item.filePath,
                            )
                          }
                          aria-label={isZh ? `查看“${name}”的差异` : `View Diff for ${name}`}
                          className="shrink-0 rounded-md px-1.5 py-0.5 text-[11px] text-zenshi-muted opacity-0 transition-opacity hover:bg-[var(--zenshi-fill-muted)] hover:text-zenshi-fg focus:opacity-100 group-hover/file-summary:opacity-100 group-focus-within/file-summary:opacity-100"
                        >
                          {isExpanded
                            ? isZh
                              ? "收起差异"
                              : "Hide Diff"
                            : isZh
                              ? "查看差异"
                              : "View Diff"}
                        </button>
                      ) : null}
                    </div>
                    {isExpanded && hasDiff ? (
                      <pre className="mt-1.5 max-h-40 overflow-auto border-l-2 border-zenshi-border bg-zenshi-surface py-1.5 pl-2.5 pr-2 font-mono text-[11px] leading-relaxed text-zenshi-fg-secondary">
                        {item.diff.split("\n").map((line, li) => (
                          <div
                            key={li}
                            className={
                              line.startsWith("+") && !line.startsWith("+++")
                                ? "text-zenshi-success"
                                : line.startsWith("-") && !line.startsWith("---")
                                  ? "text-zenshi-danger"
                                  : line.startsWith("@@")
                                    ? "text-zenshi-primary"
                                    : ""
                            }
                          >
                            {line}
                          </div>
                        ))}
                      </pre>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}

          <div className="flex items-center justify-end gap-3 pt-4">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="inline-flex h-8 items-center justify-center rounded-md px-3 text-[13px] font-medium text-zenshi-fg-secondary transition-colors hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:opacity-50"
            >
              {isZh ? "取消" : "Cancel"}
            </button>
            <button
              ref={confirmBtnRef}
              type="button"
              data-testid="revert-confirm-submit"
              disabled={submitting}
              onClick={onConfirm}
              className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md bg-zenshi-primary px-3.5 text-[13px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              <span>{isZh ? "确认" : "Confirm"}</span>
              <span className="text-xs opacity-65" aria-hidden="true">
                ↵
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function RevertConfirmModal(props: RevertConfirmModalProps) {
  if (!props.isOpen || typeof document === "undefined") return null;
  return createPortal(<RevertConfirmModalContent {...props} />, document.body);
}
