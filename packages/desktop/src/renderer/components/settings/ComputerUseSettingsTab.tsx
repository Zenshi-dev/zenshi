import React, { useState } from "react";
import {
  AlertTriangle,
  AppWindow,
  Check,
  Lock,
  Monitor,
  MousePointer2,
  RefreshCw,
  Shield,
  ShieldAlert,
  Square,
  Trash2,
  Volume2,
} from "lucide-react";
import {
  DEFAULT_COMPUTER_USE_SETTINGS,
  type ComputerMessagesReadPolicy,
  type ComputerPermissionState,
  type ComputerRuntimeSnapshot,
  type ComputerSoundMode,
  type ComputerUseSettings,
} from "../../../shared/computer-types.js";
import { computerPhaseLabel } from "../../../shared/computer-overlay.js";
import { useI18n } from "../../lib/i18n.js";

export interface ComputerUseSettingsTabProps {
  readonly snapshot?: ComputerRuntimeSnapshot | null;
  readonly onUpdateSettings?: (patch: Partial<ComputerUseSettings>) => Promise<void> | void;
  readonly onRequestPermissions?: () => Promise<void> | void;
  readonly onRemoveAppApproval?: (appId: string) => Promise<void> | void;
  readonly onStop?: () => Promise<void> | void;
  readonly onRefreshWindows?: () => Promise<number> | void;
}

const ACCENT_PRESETS: readonly {
  readonly id: string;
  readonly cssVar: string;
  readonly labelZh: string;
  readonly labelEn: string;
}[] = [
  { id: "primary", cssVar: "--zenshi-primary", labelZh: "钴蓝", labelEn: "Cobalt" },
  { id: "success", cssVar: "--zenshi-success", labelZh: "青绿", labelEn: "Emerald" },
  { id: "warning", cssVar: "--zenshi-warning", labelZh: "琥珀", labelEn: "Amber" },
  { id: "danger", cssVar: "--zenshi-danger", labelZh: "绯红", labelEn: "Crimson" },
  { id: "fg", cssVar: "--zenshi-fg", labelZh: "墨黑", labelEn: "Ink" },
];

const FOCUS_RING_CLASS =
  "outline-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]";

function resolveCssVarColor(cssVar: string): string | null {
  if (typeof window === "undefined" || typeof document === "undefined") return null;
  const val = window.getComputedStyle(document.documentElement).getPropertyValue(cssVar).trim();
  return /^#[0-9a-fA-F]{6}$/.test(val) ? val : null;
}

function ToggleRow({
  label,
  description,
  checked,
  disabled = false,
  note,
  testId,
  onChange,
}: {
  readonly label: string;
  readonly description?: string;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly note?: string;
  readonly testId?: string;
  readonly onChange: (next: boolean) => void;
}): React.ReactElement {
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-3.5">
      <div className="min-w-0">
        <div className="text-[13px] font-medium text-zenshi-fg">{label}</div>
        {description ? (
          <p className="mt-0.5 max-w-[65ch] text-xs text-zenshi-muted">{description}</p>
        ) : null}
        {note ? (
          <p className="mt-1 max-w-[65ch] text-[11px] text-zenshi-warning">{note}</p>
        ) : null}
      </div>
      <button
        type="button"
        role="switch"
        data-testid={testId}
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => {
          if (!disabled) onChange(!checked);
        }}
        className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full px-1 transition-colors duration-150 motion-reduce:transition-none disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS_RING_CLASS} ${
          checked ? "bg-zenshi-fg" : "bg-[var(--zenshi-switch-off-bg)]"
        }`}
      >
        <span
          className={`inline-block h-5 w-5 rounded-full bg-zenshi-bg transition-transform duration-150 motion-reduce:transition-none ${
            checked ? "translate-x-5" : "translate-x-0"
          }`}
        />
      </button>
    </div>
  );
}

function PermissionPill({
  state,
  isZh,
}: {
  readonly state: ComputerPermissionState;
  readonly isZh: boolean;
}): React.ReactElement {
  const meta: Record<
    ComputerPermissionState,
    { readonly label: string; readonly className: string }
  > = {
    granted: {
      label: isZh ? "已授权" : "Granted",
      className: "bg-[var(--zenshi-success-soft)] text-zenshi-success",
    },
    pending: {
      label: isZh ? "待授权" : "Pending",
      className: "bg-[var(--zenshi-warning-soft)] text-zenshi-warning",
    },
    denied: {
      label: isZh ? "已拒绝" : "Denied",
      className: "bg-[var(--zenshi-danger-soft)] text-zenshi-danger",
    },
    unsupported: {
      label: isZh ? "当前平台不支持" : "Unsupported",
      className: "bg-[var(--zenshi-fill-subtle)] text-zenshi-muted",
    },
  };
  const info = meta[state];
  return (
    <span
      data-testid="computer-permission-pill"
      data-permission-state={state}
      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${info.className}`}
    >
      {state === "granted" ? (
        <Check className="h-3 w-3" aria-hidden="true" />
      ) : state === "denied" ? (
        <ShieldAlert className="h-3 w-3" aria-hidden="true" />
      ) : (
        <AlertTriangle className="h-3 w-3" aria-hidden="true" />
      )}
      <span>{info.label}</span>
    </span>
  );
}

export function ComputerUseSettingsTab({
  snapshot = null,
  onUpdateSettings,
  onRequestPermissions,
  onRemoveAppApproval,
  onStop,
  onRefreshWindows,
}: ComputerUseSettingsTabProps): React.ReactElement {
  const { locale } = useI18n();
  const isZh = locale.startsWith("zh");

  const settings: ComputerUseSettings = snapshot?.settings ?? DEFAULT_COMPUTER_USE_SETTINGS;
  const permission: ComputerPermissionState = snapshot?.permission ?? "pending";
  const isActive = Boolean(snapshot?.active);
  const soundModeSupported = snapshot?.soundModeSupported ?? false;
  const lockedUseSupported = snapshot?.lockedUseSupported ?? false;
  const messagesSupported = snapshot?.messagesSupported ?? false;

  const [confirmRemoveAppId, setConfirmRemoveAppId] = useState<string | null>(null);
  const [windowCount, setWindowCount] = useState<number | null>(null);
  const [refreshingWindows, setRefreshingWindows] = useState(false);
  const [requestingPerm, setRequestingPerm] = useState(false);
  const [permissionRequested, setPermissionRequested] = useState(false);
  const [permissionError, setPermissionError] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);

  const isGranted = permission === "granted";
  const isUnsupported = permission === "unsupported";

  const patchSettings = (patch: Partial<ComputerUseSettings>) => {
    void onUpdateSettings?.(patch);
  };

  const handleRequestPermissions = () => {
    if (!onRequestPermissions || requestingPerm || isGranted || isUnsupported) return;
    setRequestingPerm(true);
    setPermissionError(null);
    void Promise.resolve()
      .then(() => onRequestPermissions())
      .then(() => {
        setPermissionRequested(true);
      })
      .catch((err: unknown) => {
        setPermissionRequested(true);
        setPermissionError(
          err instanceof Error && err.message.trim().length > 0
            ? err.message.trim()
            : isZh
              ? "请求权限失败，请在系统设置中手动授权。"
              : "Permission request failed. Grant access in system settings.",
        );
      })
      .finally(() => setRequestingPerm(false));
  };

  const permissionFeedback = !isGranted
    ? permissionError ??
      (permissionRequested
        ? permission === "denied"
          ? isZh
            ? "仍未获得授权，请在系统设置中手动开启。"
            : "Still denied — enable access in system settings."
          : isUnsupported
            ? isZh
              ? "当前操作系统暂不支持此权限请求。"
              : "Not supported on this operating system."
            : isZh
              ? "已发起授权请求，请在系统弹窗中确认。"
              : "Permission prompt requested — confirm in the system dialog."
        : null)
    : null;

  const handleStop = () => {
    if (!onStop || stopping) return;
    setStopping(true);
    void Promise.resolve(onStop()).finally(() => setStopping(false));
  };

  const handleRefreshWindows = () => {
    if (!onRefreshWindows || refreshingWindows) return;
    setRefreshingWindows(true);
    void Promise.resolve(onRefreshWindows())
      .then((count) => {
        if (typeof count === "number") setWindowCount(count);
      })
      .finally(() => setRefreshingWindows(false));
  };

  const pickerValue = /^#[0-9a-fA-F]{6}$/.test(settings.accentColor)
    ? settings.accentColor
    : DEFAULT_COMPUTER_USE_SETTINGS.accentColor;

  const soundOptions: readonly {
    readonly id: ComputerSoundMode;
    readonly label: string;
  }[] = [
    {
      id: "foregroundClicks",
      label: isZh ? "仅前台点击" : "Foreground clicks",
    },
    {
      id: "foregroundAndBackgroundClicks",
      label: isZh ? "前台与后台点击" : "Foreground & background",
    },
    {
      id: "off",
      label: isZh ? "关闭" : "Off",
    },
  ];

  const messagesPolicyOptions: readonly {
    readonly id: ComputerMessagesReadPolicy;
    readonly label: string;
  }[] = [
    {
      id: "allowAll",
      label: isZh ? "全部允许" : "Allow all",
    },
    {
      id: "allowUnconfigured",
      label: isZh ? "允许未配置对话" : "Allow unconfigured",
    },
    {
      id: "askPerChat",
      label: isZh ? "每次询问" : "Ask per chat",
    },
  ];

  const safetyTiers: readonly {
    readonly id: string;
    readonly badge: string;
    readonly badgeClass: string;
    readonly title: string;
    readonly description: string;
  }[] = [
    {
      id: "handoff",
      badge: isZh ? "人工接管" : "Hand-off",
      badgeClass: "bg-[var(--zenshi-danger-soft)] text-zenshi-danger",
      title: isZh ? "必须由你亲自操作" : "Hand-off required",
      description: isZh
        ? "涉及支付、系统密码、身份验证或权限提升对话框时，自动暂停并交回控制权。"
        : "Payments, system passwords, MFA prompts, and elevation dialogs always pause for manual control.",
    },
    {
      id: "always_confirm",
      badge: isZh ? "每次确认" : "Confirm",
      badgeClass: "bg-[var(--zenshi-warning-soft)] text-zenshi-warning",
      title: isZh ? "高风险操作逐次审批" : "Always confirm",
      description: isZh
        ? "删除文件、发送消息或执行敏感键盘组合键前，每次都弹出确认卡片。"
        : "File deletions, outbound messages, and sensitive keystrokes require confirmation every time.",
    },
    {
      id: "pre_approvable",
      badge: isZh ? "可预授权" : "Pre-approve",
      badgeClass: "bg-[var(--zenshi-accent-soft)] text-zenshi-primary",
      title: isZh ? "可设为本次对话或始终允许" : "Pre-approvable",
      description: isZh
        ? "常规应用界面点击、输入与滚动可在审批后加入「始终允许」列表。"
        : "Routine UI clicks, typing, and scrolling can be added to the always-allowed list.",
    },
    {
      id: "always_allow",
      badge: isZh ? "只读免审" : "Allowed",
      badgeClass: "bg-[var(--zenshi-success-soft)] text-zenshi-success",
      title: isZh ? "只读探测自动放行" : "Always allowed",
      description: isZh
        ? "枚举运行中的应用与窗口列表等只读查询操作无需打断确认。"
        : "Read-only queries such as listing apps and windows run without interrupting you.",
    },
  ];

  const previewUsingLabel =
    settings.strings?.usingComputer || `Zenshi · ${computerPhaseLabel("operating", isZh)}`;
  const phase = snapshot?.overlay?.phase ?? (isActive ? "operating" : "idle");
  const escAvailable = isActive && snapshot?.overlay?.escapeRegistered === true;

  return (
    <div className="space-y-6" data-testid="settings-computer-use-view">
      {/* Header */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-xl font-medium tracking-tight text-zenshi-fg">
                {isZh ? "电脑控制" : "Computer Use"}
              </h2>
              <PermissionPill state={permission} isZh={isZh} />
            </div>
            <p className="mt-1 max-w-[65ch] text-xs text-zenshi-muted">
              {isZh
                ? "桌面上的「立即停止」只会中止 Zenshi 管理的电脑操作。外部脚本可能继续运行。"
                : "Stop now ends desktop actions managed by Zenshi. External scripts may keep running."}
            </p>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <button
              type="button"
              data-testid="computer-request-permissions-btn"
              disabled={requestingPerm || isGranted || isUnsupported}
              onClick={handleRequestPermissions}
              className={`inline-flex h-8 items-center gap-1.5 rounded-md border px-3 text-xs font-medium transition-colors duration-150 disabled:cursor-not-allowed motion-reduce:transition-none outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] ${
                isGranted
                  ? "border-zenshi-border bg-[var(--zenshi-fill-subtle)] text-zenshi-muted"
                  : "border-zenshi-border-strong bg-zenshi-card text-zenshi-fg hover:bg-[var(--zenshi-hover)] disabled:opacity-50"
              }`}
            >
              {isGranted ? (
                <Check className="h-3.5 w-3.5 text-zenshi-success" aria-hidden="true" />
              ) : requestingPerm ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin text-zenshi-muted" aria-hidden="true" />
              ) : (
                <Shield className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
              )}
              <span>
                {isGranted
                  ? isZh
                    ? "已授权"
                    : "Granted"
                  : requestingPerm
                    ? isZh
                      ? "请求中…"
                      : "Requesting…"
                    : isZh
                      ? "请求权限"
                      : "Request Permissions"}
              </span>
            </button>
            {permissionFeedback ? (
              <p
                data-testid="computer-permission-feedback"
                role="status"
                className="max-w-[32ch] text-right text-[11px] text-zenshi-warning"
              >
                {permissionFeedback}
              </p>
            ) : null}
          </div>
        </div>

        <div className="divide-y divide-zenshi-border rounded-xl border border-zenshi-border bg-zenshi-card">
          <ToggleRow
            testId="computer-enabled-toggle"
            label={isZh ? "启用电脑控制" : "Enable Computer Use"}
            description={
              isZh
                ? "关闭后，Zenshi 将不再执行受管理的电脑操作。"
                : "Turn off to prevent Zenshi from running managed desktop actions."
            }
            checked={settings.enabled}
            onChange={(next) => patchSettings({ enabled: next })}
          />
        </div>
      </div>

      {/* Always-allowed apps */}
      <section className="space-y-2.5" data-testid="computer-allowed-apps-section">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-[13px] font-medium text-zenshi-fg">
            {isZh ? "始终允许的应用" : "Always-allowed apps"}
          </h3>
          <span className="font-mono text-[11px] tabular-nums text-zenshi-muted">
            {settings.alwaysAllowedAppIds.length}
          </span>
        </div>
        <div className="divide-y divide-zenshi-border rounded-xl border border-zenshi-border bg-zenshi-card">
          {settings.alwaysAllowedAppIds.length === 0 ? (
            <div
              data-testid="computer-allowed-apps-empty"
              className="flex flex-col items-center justify-center gap-1.5 px-4 py-6 text-center"
            >
              <AppWindow className="h-5 w-5 text-zenshi-muted" aria-hidden="true" />
              <div className="text-xs font-medium text-zenshi-fg-secondary">
                {isZh ? "暂无始终允许的应用" : "No always-allowed apps yet"}
              </div>
              <p className="max-w-[65ch] text-xs text-zenshi-muted">
                {isZh
                  ? "在对话中审批桌面操作时，选择「始终允许此应用」即可在此管理。"
                  : "Choose “Always allow this app” on an approval prompt to manage it here."}
              </p>
            </div>
          ) : (
            settings.alwaysAllowedAppIds.map((appId) => {
              const confirming = confirmRemoveAppId === appId;
              return (
                <div
                  key={appId}
                  data-testid="computer-allowed-app-row"
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[var(--zenshi-fill-subtle)] text-zenshi-fg-secondary">
                      <AppWindow className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <span className="truncate font-mono text-xs text-zenshi-fg">{appId}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {confirming ? (
                      <>
                        <span className="text-[11px] text-zenshi-muted">
                          {isZh ? "确认移除？" : "Remove?"}
                        </span>
                        <button
                          type="button"
                          data-testid="computer-allowed-app-confirm-remove"
                          onClick={() => {
                            setConfirmRemoveAppId(null);
                            void onRemoveAppApproval?.(appId);
                          }}
                          className={`inline-flex h-7 items-center rounded-md border border-zenshi-danger bg-[var(--zenshi-danger-soft)] px-2.5 text-xs font-medium text-zenshi-danger transition-colors duration-150 motion-reduce:transition-none ${FOCUS_RING_CLASS}`}
                        >
                          {isZh ? "确认" : "Confirm"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmRemoveAppId(null)}
                          className={`inline-flex h-7 items-center rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 text-xs text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none ${FOCUS_RING_CLASS}`}
                        >
                          {isZh ? "取消" : "Cancel"}
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        data-testid="computer-allowed-app-remove-btn"
                        onClick={() => setConfirmRemoveAppId(appId)}
                        className={`inline-flex h-7 items-center gap-1 rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 text-xs text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-danger motion-reduce:transition-none ${FOCUS_RING_CLASS}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{isZh ? "移除" : "Remove"}</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* Overlay & Picture-in-Picture */}
      <section className="space-y-2.5" data-testid="computer-overlay-section">
        <h3 className="text-[13px] font-medium text-zenshi-fg">
          {isZh ? "悬浮指示与画中画" : "Overlay & Picture-in-Picture"}
        </h3>
        <div className="divide-y divide-zenshi-border rounded-xl border border-zenshi-border bg-zenshi-card">
          <ToggleRow
            testId="computer-always-hide-pip-toggle"
            label={isZh ? "始终隐藏应用内画中画" : "Always hide PIP in Zenshi"}
            description={
              isZh
                ? "桌面状态和「立即停止」按钮仍会显示。"
                : "The desktop status and Stop now button stay visible."
            }
            checked={settings.alwaysHidePip}
            onChange={(next) => patchSettings({ alwaysHidePip: next })}
          />
          <ToggleRow
            testId="computer-animate-overlay-toggle"
            label={isZh ? "屏幕边缘流光" : "Animate screen edges"}
            description={isZh
              ? "仅在执行操作时流动。关闭或启用减少动态效果后，边缘保持静止。"
              : "Color moves only during actions. Turn this off or enable reduced motion for a static border."}
            checked={settings.animateOverlay}
            onChange={(next) => patchSettings({ animateOverlay: next })}
          />
          <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5">
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-zenshi-fg">
                {isZh ? "强调色" : "Accent color"}
              </div>
              <p className="mt-0.5 max-w-[65ch] text-xs text-zenshi-muted">
                {isZh
                  ? "用于区分控制状态点与画中画指示高亮。"
                  : "Used for the active control status dot and PIP indicator highlight."}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {ACCENT_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  title={isZh ? preset.labelZh : preset.labelEn}
                  aria-label={isZh ? preset.labelZh : preset.labelEn}
                  data-testid={`computer-accent-preset-${preset.id}`}
                  onClick={() => {
                    const resolved = resolveCssVarColor(preset.cssVar);
                    if (resolved) {
                      patchSettings({ accentColor: resolved });
                    }
                  }}
                  className={`inline-flex h-6 w-6 items-center justify-center rounded-full border border-zenshi-border-strong transition-transform duration-150 hover:scale-105 motion-reduce:transition-none ${FOCUS_RING_CLASS}`}
                  style={{ backgroundColor: `var(${preset.cssVar})` }}
                />
              ))}
              <label
                className={`inline-flex h-7 cursor-pointer items-center gap-2 rounded-md border border-zenshi-border bg-zenshi-bg px-2 text-xs text-zenshi-fg-secondary ${FOCUS_RING_CLASS}`}
              >
                <input
                  type="color"
                  data-testid="computer-accent-color-input"
                  aria-label={isZh ? "自定义强调色" : "Custom accent color"}
                  value={pickerValue}
                  onChange={(e) => patchSettings({ accentColor: e.target.value })}
                  className="h-4 w-5 cursor-pointer border-0 bg-transparent p-0"
                />
                <span className="font-mono text-[11px] uppercase tabular-nums">
                  {pickerValue}
                </span>
              </label>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
            <span className="text-xs text-zenshi-muted">
              {isZh ? "静态预览" : "Static preview"}
            </span>
            <div
              data-testid="computer-pip-preview"
              className="inline-flex min-w-0 max-w-full items-center gap-2 rounded-2xl border border-zenshi-border-strong bg-zenshi-card py-1.5 pr-4 pl-2.5 text-xs text-zenshi-fg shadow-sm"
            >
              <span
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--zenshi-accent-soft)] text-zenshi-primary"
                style={/^#[0-9a-fA-F]{6}$/.test(settings.accentColor) ? { color: `color-mix(in srgb, ${settings.accentColor} 65%, var(--zenshi-fg))`, backgroundColor: `color-mix(in srgb, ${settings.accentColor} 12%, transparent)` } : undefined}
                aria-hidden="true"
              >
                <MousePointer2 className="h-4 w-4" />
              </span>
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="truncate text-[13px] font-medium">{previewUsingLabel}</span>
                <span className="text-zenshi-muted">{isZh ? "点击 · 桌面" : "Click · Desktop"}</span>
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Click sounds */}
      <section className="space-y-2.5" data-testid="computer-sound-section">
        <div className="flex items-center gap-2">
          <Volume2 className="h-4 w-4 text-zenshi-muted" aria-hidden="true" />
          <h3 className="text-[13px] font-medium text-zenshi-fg">
            {isZh ? "点击提示音" : "Click sounds"}
          </h3>
        </div>
        <div className="space-y-3 rounded-xl border border-zenshi-border bg-zenshi-card px-4 py-3.5">
          <div
            role="group"
            aria-label={isZh ? "点击提示音模式" : "Click sound mode"}
            className="inline-flex flex-wrap items-center gap-1 rounded-md border border-zenshi-border bg-[var(--zenshi-fill-subtle)] p-1"
          >
            {soundOptions.map((opt) => {
              const active = settings.soundMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`computer-sound-${opt.id}`}
                  aria-pressed={active}
                  disabled={!soundModeSupported}
                  onClick={() => {
                    if (soundModeSupported) patchSettings({ soundMode: opt.id });
                  }}
                  className={`inline-flex h-7 items-center rounded-md px-2.5 text-xs transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none ${FOCUS_RING_CLASS} ${
                    active
                      ? "bg-zenshi-card font-medium text-zenshi-fg"
                      : "text-zenshi-muted hover:text-zenshi-fg"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
          {!soundModeSupported ? (
            <p
              data-testid="computer-sound-platform-note"
              className="max-w-[65ch] text-xs text-zenshi-warning"
            >
              {isZh
                ? "当前平台暂不支持系统级点击提示音，设置将在支持的平台上自动生效。"
                : "Platform-limited: click sound feedback is not supported on this operating system yet."}
            </p>
          ) : (
            <p className="max-w-[65ch] text-xs text-zenshi-muted">
              {isZh
                ? "在智能体模拟鼠标点击时播放轻微提示音，便于感知后台自动化活动。"
                : "Play a subtle click cue when the agent clicks so automated activity stays noticeable."}
            </p>
          )}
        </div>
      </section>

      {/* Capabilities & Integrations */}
      <section className="space-y-2.5" data-testid="computer-capabilities-section">
        <h3 className="text-[13px] font-medium text-zenshi-fg">
          {isZh ? "能力与集成" : "Capabilities & Integrations"}
        </h3>
        <div className="divide-y divide-zenshi-border rounded-xl border border-zenshi-border bg-zenshi-card">
          <ToggleRow
            testId="computer-audio-toggle"
            label={isZh ? "音频采集" : "Audio capture"}
            description={
              isZh
                ? "允许工具在任务期间按需录制短时系统/麦克风音频。"
                : "Allow tools to capture short audio clips when explicitly requested."
            }
            checked={settings.audioEnabled}
            onChange={(next) => patchSettings({ audioEnabled: next })}
          />
          <ToggleRow
            testId="computer-appshots-toggle"
            label={isZh ? "应用快照（Appshots）" : "Appshots"}
            description={
              isZh
                ? "在执行动作后截取目标窗口局部图像，用于状态核对。"
                : "Capture target window snapshots after actions to verify UI state."
            }
            checked={settings.appshotsEnabled}
            onChange={(next) => patchSettings({ appshotsEnabled: next })}
          />
          <ToggleRow
            testId="computer-locked-use-toggle"
            label={isZh ? "锁屏运行（Locked use）" : "Locked use"}
            description={
              isZh
                ? "在设备锁屏期间继续执行受限的后台桌面任务。"
                : "Allow restricted background desktop tasks while the device is locked."
            }
            checked={settings.lockedUseEnabled}
            disabled={!lockedUseSupported}
            note={
              !lockedUseSupported
                ? isZh
                  ? "当前平台不支持锁屏运行。"
                  : "Platform-gated: locked use is unavailable on this platform."
                : undefined
            }
            onChange={(next) => patchSettings({ lockedUseEnabled: next })}
          />
          <div className="space-y-2 px-4 py-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[13px] font-medium text-zenshi-fg">
                  <span>{isZh ? "消息读取策略" : "Messages read policy"}</span>
                  {!messagesSupported ? (
                    <Lock className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                  ) : null}
                </div>
                <p className="mt-0.5 max-w-[65ch] text-xs text-zenshi-muted">
                  {isZh
                    ? "控制智能体读取本地消息应用对话内容时的确认规则。"
                    : "Control how agents ask before reading conversations from local messaging apps."}
                </p>
              </div>
              <div
                role="group"
                aria-label={isZh ? "消息读取策略" : "Messages read policy"}
                className="inline-flex flex-wrap items-center gap-1 rounded-md border border-zenshi-border bg-[var(--zenshi-fill-subtle)] p-1"
              >
                {messagesPolicyOptions.map((opt) => {
                  const active = settings.messagesReadPolicy === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`computer-messages-${opt.id}`}
                      aria-pressed={active}
                      disabled={!messagesSupported}
                      onClick={() => {
                        if (messagesSupported) patchSettings({ messagesReadPolicy: opt.id });
                      }}
                      className={`inline-flex h-7 items-center rounded-md px-2.5 text-xs transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none ${FOCUS_RING_CLASS} ${
                        active
                          ? "bg-zenshi-card font-medium text-zenshi-fg"
                          : "text-zenshi-muted hover:text-zenshi-fg"
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
            {!messagesSupported ? (
              <p
                data-testid="computer-messages-platform-note"
                className="max-w-[65ch] text-[11px] text-zenshi-warning"
              >
                {isZh
                  ? "当前平台暂不支持本地消息应用集成。"
                  : "Platform-gated: messaging integration is unavailable on this platform."}
              </p>
            ) : null}
          </div>
          <div className="space-y-3 px-4 py-3.5">
            <div>
              <div className="text-[13px] font-medium text-zenshi-fg">
                {isZh ? "Office 实时控制" : "Office live control"}
              </div>
              <p className="mt-0.5 max-w-[65ch] text-xs text-zenshi-muted">
                {isZh
                  ? "分别允许智能体实时联动桌面端表格、演示文稿与文档应用。"
                  : "Individually allow live control of desktop spreadsheet, presentation, and document apps."}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {(
                [
                  { key: "excel" as const, label: "Excel" },
                  { key: "powerpoint" as const, label: "PowerPoint" },
                  { key: "word" as const, label: "Word" },
                ] as const
              ).map((office) => {
                const enabled = settings.officeLiveControl[office.key];
                return (
                  <button
                    key={office.key}
                    type="button"
                    role="switch"
                    aria-checked={enabled}
                    data-testid={`computer-office-${office.key}`}
                    onClick={() =>
                      patchSettings({
                        officeLiveControl: {
                          ...settings.officeLiveControl,
                          [office.key]: !enabled,
                        },
                      })
                    }
                    className={`inline-flex h-8 items-center gap-2 rounded-md border px-3 text-xs font-medium transition-colors duration-150 motion-reduce:transition-none ${FOCUS_RING_CLASS} ${
                      enabled
                        ? "border-zenshi-primary bg-[var(--zenshi-accent-soft)] text-zenshi-primary"
                        : "border-zenshi-border bg-zenshi-bg text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                    }`}
                  >
                    <span>{office.label}</span>
                    <span className="text-[11px]">{enabled ? (isZh ? "开" : "On") : (isZh ? "关" : "Off")}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* Safety policy */}
      <section className="space-y-2.5" data-testid="computer-safety-section">
        <h3 className="text-[13px] font-medium text-zenshi-fg">
          {isZh ? "安全策略" : "Safety policy"}
        </h3>
        <div className="divide-y divide-zenshi-border rounded-xl border border-zenshi-border bg-zenshi-card">
          {safetyTiers.map((tier) => (
            <div
              key={tier.id}
              data-testid={`computer-safety-tier-${tier.id}`}
              className="flex flex-wrap items-start justify-between gap-3 px-4 py-3"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ${tier.badgeClass}`}
                  >
                    {tier.badge}
                  </span>
                  <span className="text-[13px] font-medium text-zenshi-fg">{tier.title}</span>
                </div>
                <p className="mt-1 max-w-[65ch] text-xs text-zenshi-muted">{tier.description}</p>
              </div>
            </div>
          ))}
          <div className="px-4 py-3">
            <div className="text-xs font-medium text-zenshi-fg">
              {isZh ? "强制拦截的应用与系统快捷键" : "Mandatory blocked apps & OS shortcut keys"}
            </div>
            <p className="mt-1 max-w-[65ch] text-xs text-zenshi-muted">
              {isZh
                ? "系统安全中心、密码管理器与权限对话框始终受硬拦截保护；系统级修饰键（"
                : "System security centers, password managers, and credential dialogs are always hard-blocked, along with OS modifier keys ("}
              <span className="font-mono text-[11px] text-zenshi-fg-secondary">Win</span>
              {" / "}
              <span className="font-mono text-[11px] text-zenshi-fg-secondary">Meta</span>
              {" / "}
              <span className="font-mono text-[11px] text-zenshi-fg-secondary">Cmd</span>
              {isZh ? "）。" : ")."}
            </p>
          </div>
        </div>
      </section>

      {/* Live diagnostics */}
      <section
        data-testid="computer-diagnostics-bar"
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zenshi-border bg-zenshi-card px-4 py-3"
      >
        <div className="flex min-w-0 items-center gap-2.5 text-xs text-zenshi-fg-secondary">
          <Monitor className="h-4 w-4 shrink-0 text-zenshi-muted" aria-hidden="true" />
          <span className="font-medium text-zenshi-fg">
            {isZh ? "实时诊断" : "Live diagnostics"}
          </span>
          <span
            className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${
              isActive
                ? "bg-[var(--zenshi-accent-soft)] text-zenshi-primary"
                : "bg-[var(--zenshi-fill-subtle)] text-zenshi-muted"
            }`}
          >
            {computerPhaseLabel(phase, isZh)}
          </span>
          {escAvailable ? <kbd>{isZh ? "按 Esc 停止" : "Esc to stop"}</kbd> : null}
          {windowCount !== null ? (
            <span
              data-testid="computer-windows-count"
              className="font-mono text-xs tabular-nums text-zenshi-muted"
            >
              {isZh ? `${windowCount} 个窗口` : `${windowCount} windows`}
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="computer-refresh-windows-btn"
            disabled={refreshingWindows}
            onClick={handleRefreshWindows}
            className={`inline-flex h-8 items-center gap-1.5 rounded-md border border-zenshi-border bg-zenshi-bg px-3 text-xs text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] disabled:opacity-50 motion-reduce:transition-none ${FOCUS_RING_CLASS}`}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 text-zenshi-muted ${refreshingWindows ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            <span>{isZh ? "刷新窗口" : "Refresh Windows"}</span>
          </button>
          <button
            type="button"
            data-testid="computer-stop-session-btn"
            disabled={!isActive || stopping}
            onClick={handleStop}
            className={`inline-flex h-8 items-center gap-1.5 rounded-md border border-zenshi-danger bg-[var(--zenshi-danger-soft)] px-3 text-xs font-medium text-zenshi-danger transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-40 motion-reduce:transition-none ${FOCUS_RING_CLASS}`}
          >
            <Square className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{isZh ? "停止当前会话" : "Stop active session"}</span>
          </button>
        </div>
      </section>
    </div>
  );
}
