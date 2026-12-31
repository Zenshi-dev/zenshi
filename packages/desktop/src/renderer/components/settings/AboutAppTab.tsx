import React from "react";
import { ExternalLink, Globe, RefreshCw, Star } from "lucide-react";
import type { AppUpdaterState, DesktopSettings } from "../../../shared/contracts.js";
import { APP_ICON_CATALOG } from "../../lib/app-icons.js";
import type { ZenshiDesktopClient } from "../../lib/client.js";
import { useI18n } from "../../lib/i18n.js";

export interface AboutAppTabProps {
  readonly settings: DesktopSettings;
  readonly client?: ZenshiDesktopClient;
  readonly updaterState: AppUpdaterState;
  readonly updaterBusy: boolean;
  readonly updaterNotice: string | null;
  readonly onSetUpdaterState: (next: AppUpdaterState) => void;
  readonly onSetUpdaterBusy: (busy: boolean) => void;
  readonly onSetUpdaterNotice: (notice: string | null) => void;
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
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-zenshi-border bg-zenshi-card px-5 py-4">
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
              <span className="rounded-md bg-[var(--zenshi-fill-subtle)] px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-zenshi-fg-secondary">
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
        <button
          type="button"
          disabled={updaterBusy}
          onClick={() => {
            if (!client) return;
            onSetUpdaterBusy(true);
            void client
              .invoke("updater.check", { channel: updaterState.channel })
              .then((next) => {
                onSetUpdaterState(next);
                onSetUpdaterNotice(
                  next.status === "available" && next.availableRelease
                    ? isZh
                      ? `发现新版本 v${next.availableRelease.version}`
                      : `v${next.availableRelease.version} available`
                    : isZh
                      ? `当前已是最新版本 v${next.currentVersion}`
                      : `Up to date (v${next.currentVersion})`,
                );
              })
              .catch((err: unknown) =>
                onSetUpdaterNotice(
                  err instanceof Error ? err.message : "Unable to reach update feed.",
                ),
              )
              .finally(() => onSetUpdaterBusy(false));
          }}
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zenshi-border-strong bg-zenshi-bg px-3 text-xs font-medium text-zenshi-fg transition-colors hover:bg-[var(--zenshi-hover)]"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${updaterBusy ? "animate-spin" : ""}`}
            aria-hidden="true"
          />
          <span>{t("settings.checkUpdates")}</span>
        </button>
      </div>

      {updaterNotice ? (
        <div className="rounded-md border border-zenshi-border bg-zenshi-bg px-3 py-2 font-mono text-xs text-zenshi-muted">
          {updaterNotice}
        </div>
      ) : null}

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
