import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AuxPane } from "../src/renderer/components/aux-pane/AuxPane.js";
import { BrowserTab } from "../src/renderer/components/aux-pane/BrowserTab.js";
import { createDesktopClient } from "../src/renderer/lib/client.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import {
  isAllowedBrowserPopupUrl,
  isBrowserPermissionAllowed,
  isLocalPreviewUrl,
  isMediaCodecError,
  isNoisyConsoleMessage,
  redactBrowserSourceUrl,
  sanitizeExternalBrowserUserAgent,
  shouldIgnoreFailedLoad,
  stripUrlFragment,
} from "../src/shared/browser-policy.js";
import type { BrowserSnapshotState } from "../src/shared/contracts.js";

function makeBrowserState(overrides: Partial<BrowserSnapshotState> = {}): BrowserSnapshotState {
  return {
    activeTabId: "btab_1",
    tabs: [{ id: "btab_1", title: "Demo", url: "https://www.bilibili.com/", loading: false }],
    url: "https://www.bilibili.com/",
    title: "Bilibili",
    loading: false,
    viewport: "desktop",
    engine: "embedded",
    userControl: false,
    showWireframes: false,
    elements: [],
    annotations: [],
    consoleEntries: [],
    ...overrides,
  };
}

describe("Built-in browser hardening & P0/P1/P2 policy", () => {
  it("sanitizes Electron/Zenshi tokens from User-Agent while preserving standard Chrome identity", () => {
    const raw =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Zenshi/0.1.27 Chrome/134.0.6998.205 Electron/35.7.5 Safari/537.36";
    const clean = sanitizeExternalBrowserUserAgent(raw);
    expect(clean).toBe(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.6998.205 Safari/537.36",
    );
    expect(clean).not.toMatch(/Electron|Zenshi/i);
  });

  it("distinguishes local developer preview origins from public websites", () => {
    expect(isLocalPreviewUrl("http://localhost:5173/app")).toBe(true);
    expect(isLocalPreviewUrl("http://127.0.0.1:3000/")).toBe(true);
    expect(isLocalPreviewUrl("https://dev.localhost:8443/")).toBe(true);
    expect(isLocalPreviewUrl("file:///D:/demo/index.html")).toBe(true);
    expect(isLocalPreviewUrl("https://www.bilibili.com/video/BV1xx")).toBe(false);
    expect(isLocalPreviewUrl("https://fumamx.com/")).toBe(false);
    expect(stripUrlFragment("https://fumamx.com/page#section-2")).toBe("https://fumamx.com/page");
  });

  it("filters known noisy third-party console messages and redacts query tokens", () => {
    expect(isNoisyConsoleMessage("warn", "Error with Permissions-Policy header: Unrecognized feature: 'xr-spatial-tracking'.")).toBe(true);
    expect(isNoisyConsoleMessage("error", "ResizeObserver loop completed with undelivered notifications.")).toBe(true);
    expect(isNoisyConsoleMessage("error", "Failed to load resource: net::ERR_BLOCKED_BY_CLIENT")).toBe(true);
    expect(isNoisyConsoleMessage("error", "Uncaught TypeError: boom", "devtools://devtools/bundled/app.js")).toBe(true);
    expect(isNoisyConsoleMessage("error", "Uncaught TypeError: boom", "node:electron/js2c/sandbox_bundle")).toBe(true);
    expect(isNoisyConsoleMessage("error", "Uncaught ReferenceError: foo is not defined", "http://localhost:5173/main.js")).toBe(false);

    expect(redactBrowserSourceUrl("https://cdn.example.com/a.js?token=secret123#hash")).toBe(
      "https://cdn.example.com/a.js?<redacted>",
    );
  });

  it("ignores subframe and aborted did-fail-load errors, blocks unsafe popups, and restricts permissions", () => {
    expect(shouldIgnoreFailedLoad(-102, false)).toBe(true);
    expect(shouldIgnoreFailedLoad(-3, true)).toBe(true);
    expect(shouldIgnoreFailedLoad(-379, true)).toBe(true);
    expect(shouldIgnoreFailedLoad(-105, true)).toBe(false);

    expect(isAllowedBrowserPopupUrl("https://www.bilibili.com/video/BV1xx")).toBe(true);
    expect(isAllowedBrowserPopupUrl("http://169.254.169.254/latest/meta-data/")).toBe(false);
    expect(isAllowedBrowserPopupUrl("javascript:alert(1)")).toBe(false);

    expect(isBrowserPermissionAllowed("fullscreen")).toBe(true);
    expect(isBrowserPermissionAllowed("clipboard-sanitized-write")).toBe(true);
    expect(isBrowserPermissionAllowed("media")).toBe(false);
    expect(isBrowserPermissionAllowed("geolocation")).toBe(false);
    expect(isBrowserPermissionAllowed("notifications")).toBe(false);

    expect(isMediaCodecError("DOMException: Failed to load because no supported source was found.")).toBe(true);
    expect(isMediaCodecError("MEDIA_ERR_SRC_NOT_SUPPORTED (H.264/HEVC)")).toBe(true);
    expect(isMediaCodecError("Cannot read properties of undefined")).toBe(false);
  });

  it("suppresses the warning banner on public sites, shows it on localhost, and offers system-browser fallback on codec errors", () => {
    const client = createDesktopClient();
    const publicErrorHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(BrowserTab, {
          client,
          browserState: makeBrowserState({
            url: "https://fumamx.com/",
            consoleEntries: [
              { level: "error", message: "Third-party tracker failed", timestamp: Date.now() },
            ],
          }),
        }),
      ),
    );
    expect(publicErrorHtml).not.toContain('data-testid="browser-page-fault-banner"');
    expect(publicErrorHtml).not.toContain('data-testid="browser-codec-fallback-bar"');

    const localErrorHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(BrowserTab, {
          client,
          browserState: makeBrowserState({
            url: "http://localhost:5173/",
            tabs: [{ id: "btab_1", title: "Dev", url: "http://localhost:5173/", loading: false }],
            consoleEntries: [
              { level: "error", message: "Uncaught ReferenceError: app is undefined", timestamp: Date.now() },
            ],
          }),
        }),
      ),
    );
    expect(localErrorHtml).toContain('data-testid="browser-page-fault-banner"');

    const codecFallbackHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(BrowserTab, {
          client,
          browserState: makeBrowserState({
            url: "https://www.bilibili.com/video/BV1test",
            consoleEntries: [
              { level: "error", message: "MEDIA_ERR_SRC_NOT_SUPPORTED: no supported source was found", timestamp: Date.now() },
            ],
          }),
        }),
      ),
    );
    expect(codecFallbackHtml).not.toContain('data-testid="browser-page-fault-banner"');
    expect(codecFallbackHtml).toContain('data-testid="browser-codec-fallback-bar"');
    expect(codecFallbackHtml).toContain("系统浏览器打开");
    expect(codecFallbackHtml).toContain("切换 Chrome/Edge");
  });

  it("keeps BrowserTab mounted inside AuxPane when switching to another tab", () => {
    const client = createDesktopClient();
    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(AuxPane, {
          open: true,
          activeTab: "artifacts",
          onTabChange: () => {},
          onClose: () => {},
          width: 480,
          onWidthChange: () => {},
          client,
          artifacts: [],
          selectedArtifactId: null,
          onSelectArtifact: () => {},
          gitStatus: { cwd: "D:/Zenshi", branch: "main", ahead: 0, behind: 0, files: [] },
          onRefreshGit: () => {},
          swarm: { active: false, members: [], messages: [], threads: [], snapshots: [] },
          subagents: [],
          tasks: [],
          terminals: [],
          onTerminalsChange: () => {},
          browserState: makeBrowserState({ url: "https://www.bilibili.com/" }),
          onBrowserStateChange: () => {},
        }),
      ),
    );
    expect(html).toContain('class="hidden"');
    expect(html).toContain("bilibili.com");
  });
});
