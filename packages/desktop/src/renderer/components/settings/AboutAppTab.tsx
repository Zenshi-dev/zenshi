import React from "react";
import { Download, ExternalLink, Globe, RefreshCw, RotateCcw, Star } from "lucide-react";
import type { AppUpdaterState, DesktopSettings } from "../../../shared/contracts.js";
import { APP_ICON_CATALOG } from "../../lib/app-icons.js";
import type { ZenshiDesktopClient } from "../../lib/client.js";
import { useI18n } from "../../lib/i18n.js";
import { ErrorBoundary, lazyWithRetry } from "../ErrorBoundary.js";

const ReleaseNotesPanel = lazyWithRetry(() => import("./ReleaseNotesPanel.js"));

export interface AboutAppTabProps {
  readonly settings: DesktopSettings;
  readonly client?: ZenshiDesktopClient;
  readonly updaterState: AppUpdaterState;
  readonly updaterBusy: boolean;
  readonly updaterNotice: string | null;
  readonly onSetUpdaterState: (next: AppUpdaterState) => void;
  readonly onSetUpdaterBusy: (busy: boolean) => void;
  readonly onSetUpdaterNotice: (notice: string | null) => void;
  readonly onToggleAutoCheckUpdates?: (next: boolean) => void;
}

export function AboutAppTab({
  settings,
  client,
  updaterState,
  updaterBusy,
  updaterNotice,
  onSetUpdaterState,
  onSetUpdaterBusy,
  onSetUpdaterNotice,
  onToggleAutoCheckUpdates,
}: AboutAppTabProps): React.ReactElement {
  const { t, locale } = useI18n();
  const isZh = locale.startsWith("zh");
  const activeIcon =
    APP_ICON_CATALOG.find((i) => i.id === (settings.appearance.appIcon ?? "portrait-light")) ??
    APP_ICON_CATALOG[0]!;

  const openExternal = (url: string) => {
    if (client) {
      void client.invoke("shell.openExternal", { url }).catch(() => {});
    } else if (typeof window !== "undefined") {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  };

  const hasAvailableUpdate =
    updaterState.status === "available" ||
    updaterState.status === "downloading" ||
    updaterState.status === "downloaded";
  const pendingVersion = updaterState.availableRelease?.version;

  return (
    <div className="space-y-6" data-testid="settings-about-app-view">
      <div>
        <h2 className="font-display text-xl font-medium tracking-tight text-zenshi-fg">
          {isZh ? "关于 Zenshi" : "About Zenshi"}
        </h2>
        <p className="mt-1 max-w-[65ch] text-xs text-zenshi-muted">
          {isZh
            ? "开源、轻量、低开销的桌面端与终端多智能体工作台。"
            : "Open-source, lightweight desktop and terminal coding agent workbench."}
        </p>
      </div>

      {/* Brand & Version Card */}
      <div className="space-y-3 rounded-xl border border-zenshi-border bg-zenshi-card px-5 py-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <img
              src={activeIcon.dataUrl}
              alt=""
              aria-hidden="true"
              className="h-12 w-12 rounded-xl border border-zenshi-border object-contain p-1"
            />
            <div>
              <div className="flex items-center gap-2">
                <span className="font-display text-base font-semibold text-zenshi-fg">
                  Zenshi Desktop
                </span>
                <span
                  data-testid="about-current-version"
                  className="rounded-md bg-[var(--zenshi-fill-subtle)] px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-zenshi-fg-secondary"
                >
                  v{updaterState.currentVersion}
                </span>
                <span className="rounded-md bg-[var(--zenshi-accent-soft)] px-1.5 py-0.5 font-mono text-[11px] text-zenshi-primary">
                  Apache-2.0
                </span>
              </div>
              <div className="mt-0.5 text-xs text-zenshi-muted">
                {isZh
                  ? "Electron + React 19 + TypeScript + Rust 2024 原生核心"
                  : "Electron + React 19 + TypeScript + Rust 2024 native core"}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {updaterState.status === "available" && pendingVersion ? (
              <button
                type="button"
                data-testid="about-download-update-btn"
                disabled={updaterBusy}
                onClick={() => {
                  if (!client) return;
                  onSetUpdaterBusy(true);
                  void client
                    .invoke("updater.download", {})
                    .then((next) => {
                      onSetUpdaterState(next);
                      onSetUpdaterNotice(
                        next.status === "downloaded"
                          ? isZh
                            ? `v${next.availableRelease?.version ?? pendingVersion} 已下载完成，可立即重启并更新`
                            : `v${next.availableRelease?.version ?? pendingVersion} ready to restart and update`
                          : null,
                      );
                    })
                    .catch((err: unknown) =>
                      onSetUpdaterNotice(
                        err instanceof Error ? err.message : "Download failed.",
                      ),
                    )
                    .finally(() => onSetUpdaterBusy(false));
                }}
                className="inline-flex h-8 items-center gap-1.5 rounded-md bg-zenshi-primary px-3 text-xs font-medium text-zenshi-primary-fg outline-none transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{isZh ? `下载 v${pendingVersion}` : `Download v${pendingVersion}`}</span>
              </button>
            ) : null}

            {updaterState.status === "downloaded" ? (
              <button
                type="button"
                data-testid="about-install-update-btn"
                onClick={() => {
                  if (!client) return;
                  void client.invoke("updater.install", {}).catch(() => {});
                }}
                className="inline-flex h-8 items-center gap-1.5 rounded-md bg-zenshi-primary px-3 text-xs font-medium text-zenshi-primary-fg outline-none transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {isZh
                    ? `重启并更新${pendingVersion ? ` v${pendingVersion}` : ""}`
                    : `Restart to update${pendingVersion ? ` v${pendingVersion}` : ""}`}
                </span>
              </button>
            ) : null}

            <button
              type="button"
              data-testid="about-check-updates-btn"
              disabled={updaterBusy || updaterState.status === "downloading"}
              onClick={() => {
                if (!client) return;
                onSetUpdaterBusy(true);
                void client
                  .invoke("updater.check", { channel: updaterState.channel })
                  .then((next) => {
                    onSetUpdaterState(next);
                    if (
                      (next.status === "available" ||
                        next.status === "downloading" ||
                        next.status === "downloaded") &&
                      next.availableRelease
                    ) {
                      onSetUpdaterNotice(
                        next.status === "downloaded"
                          ? isZh
                            ? `v${next.availableRelease.version} 已下载完成，可立即重启并更新`
                            : `v${next.availableRelease.version} downloaded — restart to update`
                          : isZh
                            ? `发现新版本 v${next.availableRelease.version}`
                            : `v${next.availableRelease.version} available`,
                      );
                    } else if (next.status === "error") {
                      onSetUpdaterNotice(
                        next.lastError ??
                          (isZh ? "检查更新失败，请稍后重试" : "Update check failed."),
                      );
                    } else {
                      onSetUpdaterNotice(
                        isZh
                          ? `当前已是最新版本 v${next.currentVersion}`
                          : `Up to date (v${next.currentVersion})`,
                      );
                    }
                  })
                  .catch((err: unknown) =>
                    onSetUpdaterNotice(
                      err instanceof Error ? err.message : "Unable to reach update feed.",
                    ),
                  )
                  .finally(() => onSetUpdaterBusy(false));
              }}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zenshi-border-strong bg-zenshi-bg px-3 text-xs font-medium text-zenshi-fg outline-none transition-colors hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${updaterBusy ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              <span>{t("settings.checkUpdates")}</span>
            </button>
          </div>
        </div>

        {/* Live Synchronized Update Banner (shares single source of truth with TitleBar & Sidebar) */}
        {hasAvailableUpdate && pendingVersion ? (
          <div
            data-testid="about-update-status-banner"
            className="flex flex-wrap items-center justify-between gap-2 border-t border-zenshi-border pt-3 text-xs"
          >
            <span className="font-medium text-zenshi-fg">
              {updaterState.status === "downloading"
                ? isZh
                  ? `正在下载 v${pendingVersion} (${Math.round(updaterState.downloadProgressPct)}%)`
                  : `Downloading v${pendingVersion} (${Math.round(updaterState.downloadProgressPct)}%)`
                : updaterState.status === "downloaded"
                  ? isZh
                    ? `新版本 v${pendingVersion} 已就绪`
                    : `Update v${pendingVersion} ready to install`
                  : isZh
                    ? `发现新版本 v${pendingVersion}`
                    : `New version v${pendingVersion} available`}
            </span>
            {updaterState.status === "downloading" ? (
              <span className="font-mono text-[11px] tabular-nums text-zenshi-primary">
                {Math.round(updaterState.downloadProgressPct)}%
              </span>
            ) : null}
          </div>
        ) : null}

        {onToggleAutoCheckUpdates ? (
          <div className="flex items-center justify-between border-t border-zenshi-border pt-3 text-xs">
            <span className="text-zenshi-fg-secondary">
              {t("settings.general.autoUpdate")}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.appearance.autoCheckUpdates ?? true}
              data-testid="about-auto-check-updates-switch"
              onClick={() =>
                onToggleAutoCheckUpdates(!(settings.appearance.autoCheckUpdates ?? true))
              }
              className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors duration-150 ${
                (settings.appearance.autoCheckUpdates ?? true)
                  ? "bg-zenshi-primary"
                  : "bg-zenshi-border-strong"
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform duration-150 ${
                  (settings.appearance.autoCheckUpdates ?? true)
                    ? "translate-x-4.5"
                    : "translate-x-0.5"
                }`}
              />
            </button>
          </div>
        ) : null}
      </div>

      {updaterNotice && !hasAvailableUpdate ? (
        <div
          data-testid="about-updater-notice"
          className="rounded-md border border-zenshi-border bg-zenshi-bg px-3 py-2 font-mono text-xs text-zenshi-muted"
        >
          {updaterNotice}
        </div>
      ) : null}

      <ErrorBoundary fallbackVariant="panel" resetKeys={[updaterState.currentVersion]}>
        <React.Suspense fallback={null}>
          <ReleaseNotesPanel currentVersion={updaterState.currentVersion} openExternal={openExternal} />
        </React.Suspense>
      </ErrorBoundary>

      {/* GitHub Open-Source Card with Bright Gold Star CTA */}
      <button
        type="button"
        data-testid="about-github-star-card"
        onClick={() => openExternal("https://github.com/Zenshi-dev/zenshi")}
        className="group flex w-full flex-wrap items-center justify-between gap-4 rounded-xl border border-zenshi-border bg-zenshi-card px-5 py-4 text-left transition-colors duration-150 hover:border-zenshi-border-strong hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
      >
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-center gap-2">
            <Globe className="h-4 w-4 shrink-0 text-zenshi-fg" aria-hidden="true" />
            <span className="font-mono text-sm font-semibold text-zenshi-fg">
              github.com/Zenshi-dev/zenshi
            </span>
            <ExternalLink
              className="h-3.5 w-3.5 text-zenshi-muted transition-transform duration-150 group-hover:translate-x-0.5"
              aria-hidden="true"
            />
          </div>
          <p className="max-w-[65ch] text-xs text-zenshi-muted">
            {isZh
              ? "如果 Zenshi 对你的日常开发有帮助，欢迎前往 GitHub 仓库点一颗 Star 支持开源发展！"
              : "If Zenshi helps your daily workflow, star the repository on GitHub to support open-source development."}
          </p>
        </div>

        <span
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-zenshi-border-strong bg-[var(--zenshi-fill-subtle)] px-3 text-xs font-medium text-zenshi-fg transition-colors group-hover:bg-[var(--zenshi-hover)]"
        >
          <Star
            className="h-3.5 w-3.5"
            style={{
              color: "var(--zenshi-star-gold-stroke)",
              fill: "var(--zenshi-star-gold)",
            }}
            aria-hidden="true"
          />
          <span>{isZh ? "点个 Star" : "Star on GitHub"}</span>
        </span>
      </button>

      {/* Community Ecosystem Links */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <button
          type="button"
          onClick={() => openExternal("https://github.com/Zenshi-dev/zenshi-plugins")}
          className="flex items-center justify-between gap-2 rounded-xl border border-zenshi-border bg-zenshi-card px-4 py-3 text-left text-xs transition-colors hover:bg-[var(--zenshi-hover)]"
        >
          <div className="min-w-0">
            <div className="font-medium text-zenshi-fg">
              {isZh ? "社区插件索引仓库" : "Community Plugin Registry"}
            </div>
            <div className="truncate font-mono text-[11px] text-zenshi-muted">
              Zenshi-dev/zenshi-plugins
            </div>
          </div>
          <ExternalLink className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
        </button>

        <button
          type="button"
          onClick={() => openExternal("https://github.com/Zenshi-dev/zenshi/issues")}
          className="flex items-center justify-between gap-2 rounded-xl border border-zenshi-border bg-zenshi-card px-4 py-3 text-left text-xs transition-colors hover:bg-[var(--zenshi-hover)]"
        >
          <div className="min-w-0">
            <div className="font-medium text-zenshi-fg">
              {isZh ? "反馈与功能建议" : "Issues & Feature Requests"}
            </div>
            <div className="truncate font-mono text-[11px] text-zenshi-muted">
              Zenshi-dev/zenshi/issues
            </div>
          </div>
          <ExternalLink className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
