import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  ComputerUseApprovalCard,
  ComputerUsePipBadge,
} from "../src/renderer/components/chat/ComputerUseOverlay.js";
import { ComputerUseSettingsTab } from "../src/renderer/components/settings/ComputerUseSettingsTab.js";
import { SettingsView } from "../src/renderer/components/settings/SettingsView.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import {
  DEFAULT_COMPUTER_USE_SETTINGS,
  type ComputerApprovalRequestEvent,
  type ComputerOverlayState,
  type ComputerRuntimeSnapshot,
} from "../src/shared/computer-types.js";
import type { DesktopSettings } from "../src/shared/contracts.js";

function makeSnapshot(overrides: Partial<ComputerRuntimeSnapshot> = {}): ComputerRuntimeSnapshot {
  return {
    platform: "win32",
    permission: "granted",
    active: false,
    busy: false,
    audioRecording: false,
    soundModeSupported: true,
    lockedUseSupported: false,
    messagesSupported: false,
    nativePipeAvailable: true,
    settings: {
      ...DEFAULT_COMPUTER_USE_SETTINGS,
      enabled: true,
      alwaysAllowedAppIds: ["com.example.notes", "com.example.calc"],
    },
    overlay: {
      active: false,
      accentColor: DEFAULT_COMPUTER_USE_SETTINGS.accentColor,
      usingLabel: "Zenshi is using your computer",
      escLabel: "Esc to stop",
      pipHidden: false,
      placement: "top-end",
      cursor: { isActive: false, x: 0, y: 0 },
    },
    pendingApprovals: [],
    ...overrides,
  };
}

function makeApproval(
  overrides: Partial<ComputerApprovalRequestEvent> = {},
): ComputerApprovalRequestEvent {
  return {
    requestId: "req-1",
    sessionId: "sess-1",
    appId: "com.example.notes",
    appDisplayName: "Notes",
    action: "click",
    riskTier: "pre_approvable",
    reason: "Click the Save button to store draft changes.",
    timeoutMs: 300_000,
    createdAt: Date.now(),
    ...overrides,
  };
}

function makeOverlay(overrides: Partial<ComputerOverlayState> = {}): ComputerOverlayState {
  return {
    active: true,
    sessionId: "sess-1",
    appId: "com.example.notes",
    appName: "Notes",
    actionLabel: "click",
    accentColor: DEFAULT_COMPUTER_USE_SETTINGS.accentColor,
    usingLabel: "Zenshi is using your computer",
    escLabel: "Esc to stop",
    escapeRegistered: true,
    pipHidden: false,
    placement: "top-end",
    cursor: { isActive: true, x: 100, y: 200 },
    ...overrides,
  };
}

function makeDesktopSettings(): DesktopSettings {
  return {
    schemaVersion: 1,
    routing: {
      activeGroupId: "group/smart-default",
      secretMaskingEnabled: true,
      groups: [
        {
          id: "group/smart-default",
          label: "Smart Auto-Router",
          strategy: "smart",
          endpointIds: [],
        },
      ],
      endpoints: [],
    },
    execution: {
      policy: "always-proceed",
      nonWorkspaceFileAccess: "ask",
      internetPolicy: "ask",
      commandAllowlist: [],
      commandDenylist: [],
    },
    appearance: {
      theme: "system",
      appIcon: "portrait-light",
      conversationWidth: "760px",
      zoomLevel: 0,
      reducedMotion: false,
      keepAwake: false,
      backgroundRun: true,
      desktopNotifications: true,
      locale: "en-US",
    },
    pluginsRegistry: {
      localPluginDirs: [],
      registryUrl: "https://registry.zenshi.dev",
      requireEd25519Signature: true,
      quarantineEnabled: true,
      autoRollbackOnCrash: true,
    },
    projectOverrides: {},
  };
}

describe("Computer Use UI (Settings, Approval Card, PIP Badge)", () => {
  it("renders ComputerUseSettingsTab with all sections in en-US and platform gating notes", () => {
    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "en-US" },
        createElement(ComputerUseSettingsTab, {
          snapshot: makeSnapshot({
            active: true,
            soundModeSupported: false,
            lockedUseSupported: false,
            messagesSupported: false,
          }),
        }),
      ),
    );

    expect(html).toContain('data-testid="settings-computer-use-view"');
    expect(html).toContain("Computer Use");
    expect(html).toContain('data-testid="computer-request-permissions-btn"');
    expect(html).toContain("disabled");
    expect(html).toContain("Enable Computer Use");
    expect(html).toContain('data-testid="computer-permission-pill"');
    expect(html).toContain("Granted");

    // Always-allowed apps
    expect(html).toContain("com.example.notes");
    expect(html).toContain("com.example.calc");
    expect(html).toContain("Remove");

    // Overlay & PIP
    expect(html).toContain("Always hide PIP");
    expect(html).toContain("Animate screen edges");
    expect(html).toContain("External scripts may keep running");
    expect(html).not.toContain("Esc to stop");
    expect(html).toContain('data-testid="computer-pip-preview"');
    expect(html).toContain('data-testid="computer-accent-color-input"');

    // Click sounds 3-way selector + platform gating note
    expect(html).toContain('data-testid="computer-sound-foregroundClicks"');
    expect(html).toContain('data-testid="computer-sound-foregroundAndBackgroundClicks"');
    expect(html).toContain('data-testid="computer-sound-off"');
    expect(html).toContain('data-testid="computer-sound-platform-note"');

    // Capabilities & Office live control
    expect(html).toContain("Audio capture");
    expect(html).toContain("Appshots");
    expect(html).toContain("Locked use");
    expect(html).toContain("Platform-gated: locked use is unavailable");
    expect(html).toContain("Messages read policy");
    expect(html).toContain('data-testid="computer-messages-platform-note"');
    expect(html).toContain("Excel");
    expect(html).toContain("PowerPoint");
    expect(html).toContain("Word");

    // Safety policy 4 tiers + mandatory blocked keys
    expect(html).toContain('data-testid="computer-safety-tier-handoff"');
    expect(html).toContain('data-testid="computer-safety-tier-always_confirm"');
    expect(html).toContain('data-testid="computer-safety-tier-pre_approvable"');
    expect(html).toContain('data-testid="computer-safety-tier-always_allow"');
    expect(html).toContain("Win");
    expect(html).toContain("Meta");
    expect(html).toContain("Cmd");

    // Live diagnostics bar
    expect(html).toContain('data-testid="computer-diagnostics-bar"');
    expect(html).toContain("Stop active session");
    expect(html).toContain("Refresh Windows");
  });

  it("renders ComputerUseSettingsTab in zh-CN with empty allowed apps state", () => {
    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(ComputerUseSettingsTab, {
          snapshot: makeSnapshot({
            permission: "pending",
            soundModeSupported: true,
            settings: {
              ...DEFAULT_COMPUTER_USE_SETTINGS,
              alwaysAllowedAppIds: [],
            },
          }),
        }),
      ),
    );

    expect(html).toContain("电脑控制");
    expect(html).toContain("请求权限");
    expect(html).toContain("待授权");
    expect(html).toContain('data-testid="computer-allowed-apps-empty"');
    expect(html).toContain("暂无始终允许的应用");
    expect(html).toContain("点击提示音");
    expect(html).toContain("仅前台点击");
    expect(html).toContain("安全策略");
    expect(html).toContain("实时诊断");
    expect(html).not.toContain('data-testid="computer-sound-platform-note"');
  });

  it("renders ComputerUseApprovalCard with app name, risk badge, action, and 3 buttons", () => {
    const onDecision = vi.fn();
    const htmlEn = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "en-US" },
        createElement(ComputerUseApprovalCard, {
          request: makeApproval({ riskTier: "always_confirm", action: "press_key" }),
          onDecision,
        }),
      ),
    );

    expect(htmlEn).toContain('data-testid="computer-approval-card"');
    expect(htmlEn).toContain("Allow Zenshi to use Notes?");
    expect(htmlEn).toContain('data-risk-tier="always_confirm"');
    expect(htmlEn).toContain("Always confirm");
    expect(htmlEn).toContain("press_key");
    expect(htmlEn).toContain("Deny");
    expect(htmlEn).toContain("Allow this conversation");
    expect(htmlEn).toContain("Always allow this app");

    const htmlZh = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(ComputerUseApprovalCard, {
          request: makeApproval({ riskTier: "handoff" }),
          onDecision,
        }),
      ),
    );

    expect(htmlZh).toContain("允许 Zenshi 使用 Notes？");
    expect(htmlZh).toContain("需人工接管");
    expect(htmlZh).toContain("拒绝");
    expect(htmlZh).toContain("本次对话允许");
    expect(htmlZh).toContain("始终允许此应用");
  });

  it("shows ComputerUsePipBadge only when active and not pipHidden", () => {
    const visibleHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "en-US" },
        createElement(ComputerUsePipBadge, {
          overlay: makeOverlay(),
          onHidePip: () => undefined,
          onStop: () => undefined,
        }),
      ),
    );
    expect(visibleHtml).toContain('data-testid="computer-pip-badge"');
    expect(visibleHtml).toContain("Zenshi is using your computer");
    expect(visibleHtml).toContain("Notes");
    expect(visibleHtml).toContain("Esc to stop");
    expect(visibleHtml).toContain('data-testid="computer-pip-hide-btn"');
    expect(visibleHtml).toContain('data-testid="computer-pip-stop-btn"');

    const hiddenHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "en-US" },
        createElement(ComputerUsePipBadge, {
          overlay: makeOverlay({ pipHidden: true }),
        }),
      ),
    );
    expect(hiddenHtml).toBe("");

    const inactiveHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "en-US" },
        createElement(ComputerUsePipBadge, {
          overlay: makeOverlay({ active: false }),
        }),
      ),
    );
    expect(inactiveHtml).toBe("");
  });

  it("localizes the live action and never advertises an unavailable shortcut", () => {
    const render = (overlay: ComputerOverlayState) => renderToStaticMarkup(
      createElement(I18nProvider, { mode: "zh-CN" }, createElement(ComputerUsePipBadge, {
        overlay,
        onStop: vi.fn(),
      })),
    );
    const html = render(makeOverlay({ phase: "operating", action: "type_text", escapeRegistered: false }));
    expect(html).toContain("Zenshi 正在使用电脑");
    expect(html).not.toContain("<kbd");
    expect(html).not.toContain("computer-pip-app-name");
    expect(html).toContain("输入文字 · Notes");
    expect(html).toContain(">停止</button>");
    expect(html).not.toContain("Esc");
    expect(html).not.toContain("aria-keyshortcuts");
    const thinking = render(makeOverlay({ phase: "thinking", action: "click" }));
    expect(thinking).toContain("正在思考");
    expect(thinking).not.toContain("点击");
    expect(thinking).toContain('aria-keyshortcuts="Escape"');
  });

  it("#153 keeps the settings dialog within the workbench below the system controls", () => {
    const render = (modal: boolean) => renderToStaticMarkup(createElement(I18nProvider, { mode: "en-US" },
      createElement(SettingsView, { open: true, modal, settings: makeDesktopSettings(), activeTab: "computer-use" })));
    const modal = render(true);
    expect(modal).toContain('data-testid="settings-modal-backdrop"');
    expect(modal).toContain("top-[var(--zenshi-titlebar-h)]");
    expect(modal).toContain("h-full max-h-[708px] min-h-0 w-full max-w-[940px] min-w-0");
    expect(modal).not.toContain("calc(100vh-32px)");
    expect(modal).toContain("min-h-0 flex-1 overflow-y-auto");
    expect(render(false)).not.toContain('data-testid="settings-modal-backdrop"');
  });

  it("includes computer-use nav entry in SettingsView and renders ComputerUseSettingsTab", () => {
    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "en-US" },
        createElement(SettingsView, {
          open: true,
          modal: false,
          settings: makeDesktopSettings(),
          activeTab: "computer-use",
          computerSnapshot: makeSnapshot(),
        }),
      ),
    );

    const browserIdx = html.indexOf(">Browser<");
    const computerIdx = html.indexOf(">Computer Use<");
    expect(browserIdx).toBeGreaterThan(-1);
    expect(computerIdx).toBeGreaterThan(browserIdx);
    expect(html).toContain('data-testid="settings-computer-use-view"');
    expect(html).toContain("com.example.notes");
  });
});
