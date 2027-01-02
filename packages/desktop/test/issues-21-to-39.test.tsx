import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  AUX_PANE_MAX_WIDTH,
  clampAuxPaneWidth,
} from "../src/renderer/components/aux-pane/AuxPane.js";
import { SessionProgressBar } from "../src/renderer/components/chat/SessionProgressBar.js";
import { PeriodicModelConsole } from "../src/renderer/components/composer/PeriodicModelConsole.js";
import { AboutAppTab } from "../src/renderer/components/settings/AboutAppTab.js";
import { Sidebar } from "../src/renderer/components/sidebar/Sidebar.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import { WorkspaceService } from "../src/main/workspace-service.js";
import type { DesktopSettings, ModelEndpointConfig, SessionSummary } from "../src/shared/contracts.js";

function makeMinimalSettings(): DesktopSettings {
  return {
    appearance: {
      theme: "light",
      accentColor: "#2563eb",
      fontSizePx: 14,
      compactMode: false,
      reducedMotion: false,
      keepAwake: false,
      backgroundRun: false,
      autoCheckUpdates: true,
      locale: "zh-CN",
      conversationWidth: "regular",
      appIcon: "portrait-light",
    },
    execution: {
      policy: "default",
      autoApproveSafeReads: true,
      shellTimeoutSec: 120,
      maxParallelTools: 4,
      sandboxMode: "workspace-write",
    },
    routing: {
      activeGroupId: "group/default",
      endpoints: [],
      groups: [],
      rules: [],
    },
    projectOverrides: {},
  } as unknown as DesktopSettings;
}

describe("Issues #21–#39 regressions", () => {
  it("#23 & #26: Sidebar renders bottom-left version indicator with update dot and supports Pinned section", () => {
    const now = Date.now();
    const sessions: SessionSummary[] = [
      {
        id: "s-pin",
        projectId: "p-1",
        title: "Pinned Task",
        cwd: "/repo/a",
        model: "gpt-5.4",
        groupId: "group/default",
        reasoningEffort: "medium",
        status: "idle",
        pinned: true,
        unreadCount: 0,
        messageCount: 2,
        leafId: "m2",
        branchCount: 1,
        updatedAt: now,
        contextUsedTokens: 0,
        contextWindowTokens: 128000,
        cacheHitRatePct: 0,
        estimatedCostUsd: 0,
      },
    ];

    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(Sidebar, {
          open: true,
          widthPx: 264,
          projects: [{ id: "p-1", name: "Repo A", path: "/repo/a", lastOpenedAt: now }],
          activeProjectId: "p-1",
          sessions,
          activeSessionId: "s-pin",
          activeSection: "chat",
          activeRoutingGroupLabel: "Smart Auto-Router",
          scheduledTasksCount: 0,
          enabledPluginsCount: 0,
          threadDraftIds: new Set<string>(),
          appVersion: "0.1.23",
          hasPendingUpdate: true,
          onNewConversation: () => {},
          onSelectProject: () => {},
          onOpenProjectPath: () => {},
          onSelectSession: () => {},
          onSelectSection: () => {},
          onOpenSettingsTab: () => {},
        }),
      ),
    );

    expect(html).toContain("sidebar-version-btn");
    expect(html).toContain("v0.1.23");
    expect(html).toContain("sidebar-update-dot");
    expect(html).toContain("Pinned Task");
  });

  it("#25: design-tokens.css suppresses default :focus outline on .zenshi-bare-input", () => {
    const css = readFileSync(
      resolve(__dirname, "../src/renderer/styles/design-tokens.css"),
      "utf8",
    );
    expect(css).toContain(".zenshi-bare-input:focus");
    expect(css).toContain("outline: none;");
  });

  it("#27: PeriodicModelConsole distinguishes duplicate models by provider name or host", () => {
    const endpoints: ModelEndpointConfig[] = [
      {
        id: "ep-1",
        label: "gpt-5.4",
        providerLabel: "Relay Alpha",
        dialect: "openai-responses",
        baseUrl: "https://alpha.example.test/v1",
        model: "gpt-5.4",
        enabled: true,
      },
      {
        id: "ep-2",
        label: "gpt-5.4",
        dialect: "openai-responses",
        baseUrl: "https://beta.example.test/v1",
        model: "gpt-5.4",
        enabled: true,
      },
    ];

    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(PeriodicModelConsole, {
          enabledEndpoints: endpoints,
          routingGroups: [],
          activeGroupId: "model/ep-1",
          reasoningEffort: "medium",
          onSelectGroup: () => {},
          onChangeReasoningEffort: () => {},
          onOpenRoutingSettings: () => {},
          onClose: () => {},
          effortLabelFor: (e) => e,
        }),
      ),
    );

    expect(html).toContain("Relay Alpha");
    expect(html).toContain("beta.example.test");
    expect(html.match(/data-testid="model-selector-provider-header"/g)).toHaveLength(2);
    expect(html).not.toContain("model-selector-provider-badge");
  });

  it("#28, #34, #35: SessionProgressBar shows unambiguous round counts, unlimited mode, edit trigger, and resume CTA", () => {
    const htmlAchieved = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(SessionProgressBar, {
          widthPreset: "regular",
          goal: {
            goalText: "Fix all bugs",
            status: "achieved",
            iterationsUsed: 12,
            maxIterations: 12,
            qualityGateCount: 1,
          },
          checkpoints: [],
          onGoalCommand: () => {},
          onRollbackLatest: () => {},
        }),
      ),
    );

    expect(htmlAchieved).toContain("第 12/12 轮");
    expect(htmlAchieved).toContain("goal-pill-edit-trigger");
    expect(htmlAchieved).toContain("goal-resume-btn");

    const htmlUnlimited = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(SessionProgressBar, {
          widthPreset: "regular",
          goal: {
            goalText: "Continuous polish",
            status: "active",
            iterationsUsed: 5,
            maxIterations: 0,
            qualityGateCount: 0,
          },
          checkpoints: [],
          onGoalCommand: () => {},
          onRollbackLatest: () => {},
        }),
      ),
    );

    expect(htmlUnlimited).toContain("第 5 轮 · 无限");
    expect(htmlUnlimited).toContain("goal-pause-btn");
  });

  it("#30: AboutAppTab reflects synchronized available/downloaded update state instead of claiming up-to-date", () => {
    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(AboutAppTab, {
          settings: makeMinimalSettings(),
          updaterState: {
            currentVersion: "0.1.22",
            channel: "stable",
            feedUrl: "https://example.test/latest.yml",
            status: "available",
            isPackaged: true,
            downloadProgressPct: 0,
            availableRelease: {
              version: "0.1.23",
              channel: "stable",
              publishedAt: "2026-12-31T00:00:00Z",
              releaseNotes: "Updates",
              downloadUrl: "https://example.test/v0.1.23",
              sha256: "abc",
              sizeBytes: 1024,
            },
            runtime: {
              activeVersion: "0.1.22",
              activeEntryPath: null,
              lastKnownGoodVersion: null,
              lastKnownGoodEntryPath: null,
              installedVersions: ["0.1.22"],
              updatedAt: Date.now(),
            },
          },
          updaterBusy: false,
          updaterNotice: null,
          onSetUpdaterState: () => {},
          onSetUpdaterBusy: () => {},
          onSetUpdaterNotice: () => {},
        }),
      ),
    );

    expect(html).toContain("about-update-status-banner");
    expect(html).toContain("发现新版本 v0.1.23");
    expect(html).toContain("about-download-update-btn");
    expect(html).not.toContain("当前已是最新版本");
  });

  it("#32, #37, #38: supports wide AuxPane maxWidth and streams external large media files via zenshi-media://", async () => {
    expect(clampAuxPaneWidth(1400)).toBe(AUX_PANE_MAX_WIDTH);
    expect(clampAuxPaneWidth(1400, 1920)).toBe(1400);

    const workspaceDir = mkdtempSync(join(tmpdir(), "zenshi-ws-"));
    const externalDir = mkdtempSync(join(tmpdir(), "zenshi-ext-"));
    try {
      const videoPath = join(externalDir, "clip.mp4");
      writeFileSync(videoPath, Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]));

      const ws = new WorkspaceService({ dataDir: workspaceDir });
      const doc = await ws.readWorkspaceFile(workspaceDir, videoPath, { allowExternal: true });
      expect(doc.mediaKind).toBe("video");
      expect(doc.mediaUrl).toContain("zenshi-media://local/file?path=");
      expect(doc.isBinary).toBe(true);
    } finally {
      rmSync(workspaceDir, { recursive: true, force: true });
      rmSync(externalDir, { recursive: true, force: true });
    }
  });
});
