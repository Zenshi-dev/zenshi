import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppUpdaterState, DesktopSettings, ToolCallBlock } from "../src/shared/contracts.js";
import {
  DEFAULT_COMPUTER_USE_SETTINGS,
  type ComputerRuntimeSnapshot,
} from "../src/shared/computer-types.js";
import {
  copyTextWithFallback,
  ErrorBoundary,
} from "../src/renderer/components/ErrorBoundary.js";
import { ComputerUseSettingsTab } from "../src/renderer/components/settings/ComputerUseSettingsTab.js";
import { AboutAppTab } from "../src/renderer/components/settings/AboutAppTab.js";
import { Sidebar } from "../src/renderer/components/sidebar/Sidebar.js";
import {
  extractLiveActivitySummary,
  ThinkingDisclosure,
} from "../src/renderer/components/chat/ChatCanvas.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";

function createUpdaterState(
  overrides: Partial<AppUpdaterState> = {},
): AppUpdaterState {
  return {
    channel: "stable",
    status: "downloaded",
    currentVersion: "0.1.40",
    downloadProgressPct: 100,
    availableRelease: {
      version: "0.1.41",
      channel: "stable",
      publishedAt: 1735689600000,
      downloadUrl: "https://example.com/zenshi-0.1.41.exe",
      notes: "Bug fixes",
      sha256: "abc123",
    },
    runtime: {
      activeVersion: "0.1.40",
      pendingVersion: null,
      lastKnownGoodVersion: "0.1.40",
      updatedAt: 1735689600000,
      bundleDir: "",
    },
    lastCheckedAt: 1735689600000,
    ...overrides,
  };
}

function createMinimalDesktopSettings(): DesktopSettings {
  return {
    appearance: {
      theme: "light",
      locale: "zh-CN",
      zoomLevel: 0,
      appIcon: "portrait-light",
      autoCheckUpdates: true,
    },
  } as unknown as DesktopSettings;
}

function createComputerSnapshot(
  permission: ComputerRuntimeSnapshot["permission"],
): ComputerRuntimeSnapshot {
  return {
    settings: DEFAULT_COMPUTER_USE_SETTINGS,
    permission,
    active: false,
    soundModeSupported: false,
    lockedUseSupported: false,
    messagesSupported: false,
  } as unknown as ComputerRuntimeSnapshot;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Issue #103: ErrorBoundary copy fallback and failure state", () => {
  it("copies via navigator.clipboard.writeText when available", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const ok = await copyTextWithFallback("error details");
    expect(ok).toBe(true);
    expect(writeText).toHaveBeenCalledWith("error details");
  });

  it("falls back to document.execCommand('copy') when clipboard API rejects", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("blocked on file://"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    const appended: unknown[] = [];
    const removed: unknown[] = [];
    const fakeTextarea = {
      value: "",
      style: {} as CSSStyleDeclaration,
      parentNode: {
        removeChild: (node: unknown) => {
          removed.push(node);
        },
      },
      setAttribute: vi.fn(),
      focus: vi.fn(),
      select: vi.fn(),
      setSelectionRange: vi.fn(),
    };
    const fakeDoc = {
      body: {
        appendChild: (node: unknown) => {
          appended.push(node);
        },
      },
      createElement: vi.fn(() => fakeTextarea),
      execCommand: vi.fn(() => true),
    };
    vi.stubGlobal("document", fakeDoc);

    const ok = await copyTextWithFallback("fallback details");
    expect(ok).toBe(true);
    expect(writeText).toHaveBeenCalledWith("fallback details");
    expect(fakeTextarea.value).toBe("fallback details");
    expect(fakeDoc.execCommand).toHaveBeenCalledWith("copy");
    expect(appended).toHaveLength(1);
    expect(removed).toHaveLength(1);
  });

  it("returns false when both clipboard API and execCommand fail", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    vi.stubGlobal("document", {
      body: { appendChild: vi.fn() },
      createElement: vi.fn(() => ({
        value: "",
        style: {},
        parentNode: { removeChild: vi.fn() },
        setAttribute: vi.fn(),
        focus: vi.fn(),
        select: vi.fn(),
        setSelectionRange: vi.fn(),
      })),
      execCommand: vi.fn(() => false),
    });

    const ok = await copyTextWithFallback("cannot copy");
    expect(ok).toBe(false);
  });

  it("renders Copy failed state when copyFailed is true and uses focus-visible ring-2", () => {
    vi.stubGlobal("document", { documentElement: { lang: "zh-CN" } });
    const instance = new ErrorBoundary({
      fallbackVariant: "modal",
      children: null,
    });
    (instance as unknown as { state: unknown }).state = {
      hasError: true,
      error: new Error("boom"),
      componentStack: null,
      copied: false,
      copyFailed: true,
    };

    const html = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">{instance.render()}</I18nProvider>,
    );
    expect(html).toContain("复制失败");
    expect(html).toContain("focus-visible:ring-2");
    expect(html).toContain("focus-visible:ring-[var(--zenshi-focus-ring)]");
  });
});

describe("Issue #105: ComputerUseSettingsTab permission button state", () => {
  it("disables button and shows muted Granted label when permission is already granted", () => {
    const htmlZh = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <ComputerUseSettingsTab snapshot={createComputerSnapshot("granted")} />
      </I18nProvider>,
    );
    expect(htmlZh).toContain('data-testid="computer-request-permissions-btn"');
    expect(htmlZh).toContain("disabled=\"\"");
    expect(htmlZh).toContain("已授权");
    expect(htmlZh).not.toContain("请求权限");
    expect(htmlZh).toContain("focus-visible:ring-2");

    const htmlEn = renderToStaticMarkup(
      <I18nProvider mode="en-US">
        <ComputerUseSettingsTab snapshot={createComputerSnapshot("granted")} />
      </I18nProvider>,
    );
    expect(htmlEn).toContain("Granted");
    expect(htmlEn).not.toContain("Request Permissions");
  });

  it("keeps button clickable when pending or denied and disabled when unsupported", () => {
    const pendingHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <ComputerUseSettingsTab snapshot={createComputerSnapshot("pending")} />
      </I18nProvider>,
    );
    expect(pendingHtml).toContain("请求权限");
    expect(pendingHtml).not.toMatch(/data-testid="computer-request-permissions-btn"[^>]*disabled=""/);

    const unsupportedHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <ComputerUseSettingsTab snapshot={createComputerSnapshot("unsupported")} />
      </I18nProvider>,
    );
    expect(unsupportedHtml).toMatch(/data-testid="computer-request-permissions-btn"[^>]*disabled=""/);
  });
});

describe("Issue #102: Update button shows Restart to update when downloaded", () => {
  it("shows '重启并更新' / 'Restart to update' in AboutAppTab when downloaded", () => {
    const zhHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <AboutAppTab
          settings={createMinimalDesktopSettings()}
          updaterState={createUpdaterState({ status: "downloaded" })}
          updaterBusy={false}
          updaterNotice={null}
          onSetUpdaterState={vi.fn()}
          onSetUpdaterBusy={vi.fn()}
          onSetUpdaterNotice={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(zhHtml).toContain('data-testid="about-install-update-btn"');
    expect(zhHtml).toContain("重启并更新 v0.1.41");
    expect(zhHtml).not.toContain("重启安装");
    expect(zhHtml).toContain("focus-visible:ring-2");

    const enHtml = renderToStaticMarkup(
      <I18nProvider mode="en-US">
        <AboutAppTab
          settings={createMinimalDesktopSettings()}
          updaterState={createUpdaterState({ status: "downloaded" })}
          updaterBusy={false}
          updaterNotice={null}
          onSetUpdaterState={vi.fn()}
          onSetUpdaterBusy={vi.fn()}
          onSetUpdaterNotice={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(enHtml).toContain("Restart to update v0.1.41");
  });

  it("shows '重启并更新' / 'Restart to update' in Sidebar footer when updateStatus is downloaded", () => {
    const baseProps = {
      open: true,
      widthPx: 260,
      projects: [],
      activeProjectId: null,
      sessions: [],
      activeSessionId: null,
      activeSection: "chat" as const,
      appVersion: "0.1.40",
      hasPendingUpdate: true,
      onNewConversation: vi.fn(),
      onSelectProject: vi.fn(),
      onCreateProject: vi.fn(),
      onSelectSession: vi.fn(),
      onSelectSection: vi.fn(),
      onOpenSettingsTab: vi.fn(),
    };

    const zhHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <Sidebar {...baseProps} updateStatus="downloaded" />
      </I18nProvider>,
    );
    expect(zhHtml).toContain("重启并更新");
    expect(zhHtml).not.toContain("发现新版本，点击查看更新");
    expect(zhHtml).toContain("focus-visible:ring-2");

    const enHtml = renderToStaticMarkup(
      <I18nProvider mode="en-US">
        <Sidebar {...baseProps} updateStatus="downloaded" />
      </I18nProvider>,
    );
    expect(enHtml).toContain("Restart to update");

    const fallbackHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <Sidebar {...baseProps} />
      </I18nProvider>,
    );
    expect(fallbackHtml).toContain("v0.1.40");
    expect(fallbackHtml).toContain("sidebar-update-dot");
  });
});

describe("Issue #104: Zero-LLM live 2-line thinking timer + activity summary", () => {
  it("extracts concise active tool labels first and reuses toolSummary", () => {
    const tools: ToolCallBlock[] = [
      {
        id: "t1",
        name: "read_file",
        argsJson: JSON.stringify({ path: "D:/Zenshi/packages/core/src/sdk.ts" }),
        argsSummary: "sdk.ts",
        status: "running",
      },
      {
        id: "t2",
        name: "edit_file",
        argsJson: JSON.stringify({
          path: "D:/Zenshi/packages/desktop/src/renderer/components/chat/ChatCanvas.tsx",
        }),
        argsSummary: "ChatCanvas.tsx",
        status: "running",
      },
      {
        id: "t3",
        name: "run_command",
        argsJson: JSON.stringify({
          command: "pnpm test",
          toolSummary: "运行桌面端测试",
        }),
        argsSummary: "pnpm test",
        status: "running",
      },
    ];

    expect(extractLiveActivitySummary("**Inspecting something**", tools, true)).toBe(
      "正在读取 sdk.ts · 正在编辑 ChatCanvas.tsx · 运行桌面端测试",
    );
    expect(extractLiveActivitySummary("**Inspecting something**", tools.slice(0, 2), false)).toBe(
      "Reading sdk.ts · Editing ChatCanvas.tsx",
    );
  });

  it("extracts bold headings or line clauses from thinking when no tools exist", () => {
    const boldThinking =
      "First line\n**Checking error boundary**\nSome detail\n**Fixing clipboard fallback**";
    expect(extractLiveActivitySummary(boldThinking, undefined, true)).toBe(
      "Checking error boundary · Fixing clipboard fallback",
    );

    const plainThinking = "先检查权限按钮状态。\n然后补充回退复制逻辑。";
    expect(extractLiveActivitySummary(plainThinking, [], true)).toBe(
      "先检查权限按钮状态 · 然后补充回退复制逻辑",
    );

    expect(extractLiveActivitySummary("", [], true)).toBeNull();
  });

  it("renders 2 sleek lines while live and collapses back to 1 line when finished", () => {
    const liveHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <ThinkingDisclosure
          thinking="**检查更新按钮状态**"
          isLive={true}
          startedAt={Date.now() - 4000}
        />
      </I18nProvider>,
    );
    expect(liveHtml).toContain("已思考 ");
    expect(liveHtml).toContain('data-testid="thinking-live-activity"');
    expect(liveHtml).toContain("└ 检查更新按钮状态");
    expect(liveHtml).toContain("focus-visible:ring-2");

    const doneHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <ThinkingDisclosure
          thinking="**检查更新按钮状态**"
          isLive={false}
          startedAt={Date.now() - 5000}
          thinkingDurationMs={5000}
        />
      </I18nProvider>,
    );
    expect(doneHtml).not.toContain('data-testid="thinking-live-activity"');
  });
});
