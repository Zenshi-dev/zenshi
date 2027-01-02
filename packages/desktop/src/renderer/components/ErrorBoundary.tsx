import {
  Component,
  lazy,
  type ComponentType,
  type ErrorInfo,
  type LazyExoticComponent,
  type ReactNode,
} from "react";

export type ErrorBoundaryVariant = "page" | "modal" | "panel";

export interface ErrorBoundaryProps {
  readonly children: ReactNode;
  readonly resetKeys?: readonly unknown[];
  readonly title?: string;
  readonly fallbackVariant?: ErrorBoundaryVariant;
  readonly onClose?: () => void;
  readonly onError?: (error: Error, info: ErrorInfo) => void;
}

interface ErrorBoundaryState {
  readonly hasError: boolean;
  readonly error: Error | null;
  readonly componentStack: string | null;
  readonly copied: boolean;
  readonly copyFailed?: boolean;
}

/**
 * Copies text to the clipboard using the async Clipboard API when available,
 * falling back to an offscreen textarea with `document.execCommand("copy")`
 * so copying still works in restricted Electron `file://` contexts.
 */
export async function copyTextWithFallback(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && typeof navigator.clipboard?.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback below.
    }
  }
  if (typeof document !== "undefined" && document.body && typeof document.execCommand === "function") {
    let textarea: HTMLTextAreaElement | null = null;
    try {
      textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.top = "-9999px";
      textarea.style.left = "-9999px";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      textarea.setSelectionRange(0, text.length);
      return Boolean(document.execCommand("copy"));
    } catch {
      return false;
    } finally {
      if (textarea && textarea.parentNode) {
        textarea.parentNode.removeChild(textarea);
      }
    }
  }
  return false;
}

const FOCUS_RING_CLASS =
  "outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]";

function isZhLocale(): boolean {
  if (typeof document !== "undefined" && document.documentElement.lang) {
    return document.documentElement.lang.toLowerCase().startsWith("zh");
  }
  if (typeof navigator !== "undefined" && navigator.language) {
    return navigator.language.toLowerCase().startsWith("zh");
  }
  return false;
}

function areResetKeysEqual(
  prevKeys: readonly unknown[] | undefined,
  nextKeys: readonly unknown[] | undefined,
): boolean {
  if (prevKeys === nextKeys) return true;
  if (!prevKeys || !nextKeys || prevKeys.length !== nextKeys.length) return false;
  for (let i = 0; i < prevKeys.length; i += 1) {
    if (!Object.is(prevKeys[i], nextKeys[i])) return false;
  }
  return true;
}

/**
 * Retries a transient dynamic import failure before rejecting into an ErrorBoundary.
 */
export function lazyWithRetry<T extends ComponentType<any>>(
  loader: () => Promise<{ default: T }>,
  retries = 1,
): LazyExoticComponent<T> {
  return lazy(async () => {
    let lastError: unknown;
    const totalAttempts = Math.max(1, Math.floor(retries) + 1);
    for (let attempt = 0; attempt < totalAttempts; attempt += 1) {
      try {
        return await loader();
      } catch (err) {
        lastError = err;
        if (attempt + 1 < totalAttempts) {
          await new Promise<void>((resolve) => {
            setTimeout(resolve, 150);
          });
        }
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error(String(lastError ?? "Failed to load module"));
  });
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  private copiedTimer: ReturnType<typeof setTimeout> | null = null;
  private isMountedFlag = true;

  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      componentStack: null,
      copied: false,
      copyFailed: false,
    };
  }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return {
      hasError: true,
      error,
      copied: false,
      copyFailed: false,
    };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    this.setState({ componentStack: info.componentStack ?? null });
    this.props.onError?.(error, info);
  }

  override componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (
      this.state.hasError &&
      !areResetKeysEqual(prevProps.resetKeys, this.props.resetKeys)
    ) {
      this.reset();
    }
  }

  override componentWillUnmount(): void {
    this.isMountedFlag = false;
    if (this.copiedTimer) {
      clearTimeout(this.copiedTimer);
      this.copiedTimer = null;
    }
  }

  private readonly reset = (): void => {
    if (this.copiedTimer) {
      clearTimeout(this.copiedTimer);
      this.copiedTimer = null;
    }
    this.setState({
      hasError: false,
      error: null,
      componentStack: null,
      copied: false,
      ...(this.state.copyFailed ? { copyFailed: false } : {}),
    });
  };

  private readonly handleCopy = (): void => {
    const { error, componentStack } = this.state;
    const message = error?.message ?? "Unknown error";
    const details = [
      `${error?.name ?? "Error"}: ${message}`,
      error?.stack ? `\n${error.stack}` : "",
      componentStack ? `\nComponent stack:${componentStack}` : "",
    ].join("");
    void copyTextWithFallback(details).then((ok) => {
      if (!this.isMountedFlag) return;
      if (ok) {
        this.setState({ copied: true, copyFailed: false });
      } else {
        this.setState({ copied: false, copyFailed: true });
      }
      if (this.copiedTimer) clearTimeout(this.copiedTimer);
      this.copiedTimer = setTimeout(() => {
        this.copiedTimer = null;
        if (this.isMountedFlag) {
          this.setState({ copied: false, copyFailed: false });
        }
      }, ok ? 1500 : 2000);
    });
  };

  private readonly handleReload = (): void => {
    if (typeof window !== "undefined") {
      window.location.reload();
    }
  };

  override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const variant = this.props.fallbackVariant ?? "panel";
    const zh = isZhLocale();
    const heading =
      this.props.title ??
      (variant === "page"
        ? zh
          ? "界面渲染异常"
          : "Something went wrong"
        : variant === "modal"
          ? zh
            ? "窗口加载失败"
            : "Unable to open view"
          : zh
            ? "面板渲染失败"
            : "Panel failed to render");

    const errorMessage =
      this.state.error?.message?.trim() ||
      (zh ? "发生了未预期的渲染错误。" : "An unexpected rendering error occurred.");
    const detailsText = [this.state.error?.stack, this.state.componentStack]
      .filter((part): part is string => Boolean(part && part.trim().length > 0))
      .join("\n\n");

    const wrapperClass =
      variant === "page"
        ? "flex min-h-screen w-full items-center justify-center bg-zenshi-bg p-6 text-zenshi-fg"
        : variant === "modal"
          ? "fixed inset-x-0 bottom-0 top-[var(--zenshi-titlebar-h)] z-50 flex items-center justify-center overflow-y-auto bg-[var(--zenshi-scrim)] p-4 text-zenshi-fg"
          : "flex h-full w-full items-center justify-center p-4 text-zenshi-fg";

    return (
      <div
        role="alert"
        data-testid="error-boundary-fallback"
        data-variant={variant}
        className={wrapperClass}
      >
        <div
          className="w-full max-w-md rounded-2xl border border-zenshi-border bg-zenshi-card p-2 text-zenshi-fg"
          style={variant === "modal" ? { boxShadow: "var(--zenshi-shadow-modal)" } : undefined}
        >
          <div className="p-3">
          <h2 className="text-sm font-semibold text-zenshi-fg">{heading}</h2>
          <p className="mt-1.5 text-xs leading-relaxed text-zenshi-muted break-words">
            {errorMessage}
          </p>

          {detailsText ? (
            <details className="mt-3 rounded-lg border border-zenshi-border bg-zenshi-bg">
              <summary className="cursor-pointer select-none px-3 py-2 text-xs text-zenshi-muted hover:text-zenshi-fg">
                {zh ? "错误详情" : "Error details"}
              </summary>
              <pre className="max-h-48 overflow-auto border-t border-zenshi-border px-3 py-2 font-mono text-[11px] leading-relaxed text-zenshi-muted whitespace-pre-wrap break-all">
                {detailsText}
              </pre>
            </details>
          ) : null}

          <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              data-testid="error-boundary-copy"
              onClick={this.handleCopy}
              className={`h-8 rounded-lg border border-zenshi-border bg-zenshi-bg px-3 text-xs text-zenshi-fg hover:bg-[var(--zenshi-hover)] ${FOCUS_RING_CLASS}`}
            >
              {this.state.copied
                ? zh
                  ? "已复制"
                  : "Copied"
                : this.state.copyFailed
                  ? zh
                    ? "复制失败"
                    : "Copy failed"
                  : zh
                    ? "复制错误"
                    : "Copy error"}
            </button>

            {this.props.onClose ? (
              <button
                type="button"
                data-testid="error-boundary-close"
                onClick={this.props.onClose}
                className={`h-8 rounded-lg border border-zenshi-border bg-zenshi-bg px-3 text-xs text-zenshi-fg hover:bg-[var(--zenshi-hover)] ${FOCUS_RING_CLASS}`}
              >
                {zh ? "关闭" : "Close"}
              </button>
            ) : null}

            {variant === "page" ? (
              <button
                type="button"
                data-testid="error-boundary-reload"
                onClick={this.handleReload}
                className={`h-8 rounded-lg border border-zenshi-border bg-zenshi-bg px-3 text-xs text-zenshi-fg hover:bg-[var(--zenshi-hover)] ${FOCUS_RING_CLASS}`}
              >
                {zh ? "重载窗口" : "Reload window"}
              </button>
            ) : null}

            <button
              type="button"
              data-testid="error-boundary-retry"
              onClick={this.reset}
              className={`h-8 rounded-lg border border-zenshi-border bg-zenshi-fg px-3 text-xs font-medium text-zenshi-bg hover:opacity-90 ${FOCUS_RING_CLASS}`}
            >
              {zh ? "重试" : "Retry"}
            </button>
          </div>
          </div>
        </div>
      </div>
    );
  }
}
