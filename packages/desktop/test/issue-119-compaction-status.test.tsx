import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  CompactionStatusStrip,
  formatCompactionDoneLabel,
  getCompactionBlockReason,
} from "../src/renderer/components/composer/Composer.js";
import { QuotaVialPopover } from "../src/renderer/components/composer/QuotaVialPopover.js";
import { Sidebar } from "../src/renderer/components/sidebar/Sidebar.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import type {
  SessionCompactionStatus,
  SessionSummary,
} from "../src/shared/contracts.js";

const APP_PATH = resolve(__dirname, "../src/renderer/App.tsx");
const COMPOSER_PATH = resolve(
  __dirname,
  "../src/renderer/components/composer/Composer.tsx",
);

function renderStrip(status: SessionCompactionStatus | null) {
  return renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      { mode: "zh-CN" },
      React.createElement(CompactionStatusStrip, {
        status,
        onDismiss: () => undefined,
      }),
    ),
  );
}

function renderPopover(overrides: {
  readonly isStreaming?: boolean;
  readonly hasPendingApproval?: boolean;
  readonly compactionStatus?: SessionCompactionStatus | null;
}) {
  return renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      { mode: "zh-CN" },
      React.createElement(QuotaVialPopover, {
        open: true,
        onToggle: () => undefined,
        onClose: () => undefined,
        contextUsed: 42_000,
        contextWindow: 200_000,
        cacheHitPct: 40,
        estCostUsd: 0.05,
        messageCount: 12,
        isStreaming: overrides.isStreaming ?? false,
        hasPendingApproval: overrides.hasPendingApproval ?? false,
        compactionStatus: overrides.compactionStatus ?? null,
        activeGroupLabel: "Default",
        enabledEndpoints: [],
        contextBreakdown: null,
        onCompactSession: () => undefined,
      }),
    ),
  );
}

function makeSession(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: "sess-119",
    title: "Compaction check",
    cwd: "D:/repo/zenshi",
    projectId: null,
    leafId: "msg-1",
    messageCount: 12,
    contextUsedTokens: 42_000,
    contextWindowTokens: 200_000,
    cacheReadTokens: 0,
    totalInputTokens: 42_000,
    totalOutputTokens: 2_000,
    estimatedCostUsd: 0.05,
    status: "working",
    unreadCount: 0,
    createdAt: 1_000,
    updatedAt: 2_000,
    ...overrides,
  };
}

describe("Issue #119 — Session-level compaction status UI (Option A)", () => {
  it("renders running, done, skipped, and error status strips and hides idle", () => {
    expect(renderStrip(null)).toBe("");
    expect(
      renderStrip({
        phase: "idle",
        updatedAt: 1,
        recentlyCompacted: false,
      }),
    ).toBe("");

    const runningHtml = renderStrip({
      phase: "running",
      updatedAt: 2,
      recentlyCompacted: false,
    });
    expect(runningHtml).toContain('data-phase="running"');
    expect(runningHtml).toContain("zenshi-shimmer-text");
    expect(runningHtml).toContain("正在压缩上下文…");

    const doneHtml = renderStrip({
      phase: "done",
      tokensBefore: 42_000,
      tokensAfter: 14_000,
      updatedAt: 3,
      recentlyCompacted: true,
    });
    expect(doneHtml).toContain('data-phase="done"');
    expect(doneHtml).toContain("已压缩上下文 · 42k → 14k tokens");
    expect(doneHtml).toContain('data-testid="compaction-status-dismiss"');

    const skippedHtml = renderStrip({
      phase: "skipped",
      updatedAt: 4,
      recentlyCompacted: false,
    });
    expect(skippedHtml).toContain('data-phase="skipped"');
    expect(skippedHtml).toContain("无需压缩，当前上下文尚未达到压缩阈值");
    expect(skippedHtml).toContain('data-testid="compaction-status-dismiss"');

    const errorHtml = renderStrip({
      phase: "error",
      error: "模型请求超时",
      updatedAt: 5,
      recentlyCompacted: false,
    });
    expect(errorHtml).toContain('data-phase="error"');
    expect(errorHtml).toContain("模型请求超时");
    expect(errorHtml).toContain('data-testid="compaction-status-dismiss"');
  });

  it("formats done labels cleanly with or without token counts", () => {
    expect(
      formatCompactionDoneLabel({ tokensBefore: 42_000, tokensAfter: 14_000 }, true),
    ).toBe("已压缩上下文 · 42k → 14k tokens");
    expect(formatCompactionDoneLabel({}, true)).toBe("已压缩上下文");
    expect(formatCompactionDoneLabel({}, false)).toBe("Context compacted");
  });

  it("returns exact Option A block reasons when streaming, awaiting approval, or running", () => {
    expect(
      getCompactionBlockReason({
        isStreaming: false,
        hasPendingApproval: false,
        compactionPhase: "idle",
        isZh: true,
      }),
    ).toBeNull();

    expect(
      getCompactionBlockReason({
        isStreaming: true,
        hasPendingApproval: false,
        compactionPhase: "idle",
        isZh: true,
      }),
    ).toBe("本轮回复结束后可用");

    expect(
      getCompactionBlockReason({
        isStreaming: false,
        hasPendingApproval: true,
        compactionPhase: "idle",
        isZh: true,
      }),
    ).toBe("请先处理待审批项");

    expect(
      getCompactionBlockReason({
        isStreaming: true,
        hasPendingApproval: true,
        compactionPhase: "running",
        isZh: true,
      }),
    ).toBe("正在压缩上下文…");
  });

  it("disables manual compact button with hint and displays recentlyCompacted in context popover", () => {
    const streamingHtml = renderPopover({ isStreaming: true });
    expect(streamingHtml).toContain('data-testid="composer-compact-btn"');
    expect(streamingHtml).toMatch(/data-testid="composer-compact-btn"[^>]*disabled=""/);
    expect(streamingHtml).toContain("本轮回复结束后可用");

    const approvalHtml = renderPopover({ hasPendingApproval: true });
    expect(approvalHtml).toMatch(/data-testid="composer-compact-btn"[^>]*disabled=""/);
    expect(approvalHtml).toContain("请先处理待审批项");

    const runningHtml = renderPopover({
      compactionStatus: {
        phase: "running",
        updatedAt: 10,
        recentlyCompacted: false,
      },
    });
    expect(runningHtml).toMatch(/data-testid="composer-compact-btn"[^>]*disabled=""/);
    expect(runningHtml).toContain("正在压缩上下文…");

    const compactedHtml = renderPopover({
      compactionStatus: {
        phase: "idle",
        updatedAt: 20,
        recentlyCompacted: true,
      },
    });
    expect(compactedHtml).toContain('data-testid="context-recently-compacted"');
    expect(compactedHtml).toContain("自上次回复后已压缩");
    expect(compactedHtml).not.toMatch(/data-testid="composer-compact-btn"[^>]*disabled=""/);
  });

  it("prioritizes compacting label over working spinner in Sidebar", () => {
    const session = makeSession({ status: "working" });
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { mode: "zh-CN" },
        React.createElement(Sidebar, {
          open: true,
          widthPx: 260,
          projects: [],
          activeProjectId: null,
          sessions: [session],
          activeSessionId: session.id,
          activeSection: "chat",
          activeRoutingGroupLabel: "Default",
          scheduledTasksCount: 0,
          enabledPluginsCount: 0,
          threadDraftIds: new Set<string>(),
          compactionStatusBySession: {
            [session.id]: {
              phase: "running",
              updatedAt: 100,
              recentlyCompacted: false,
            },
          },
          onNewConversation: () => undefined,
          onSelectProject: () => undefined,
          onOpenProjectPath: () => undefined,
          onSelectSession: () => undefined,
          onSelectSection: () => undefined,
          onOpenSettingsTab: () => undefined,
        }),
      ),
    );
    expect(html).toContain('data-compacting="true"');
    expect(html).toContain('data-testid="status-compacting"');
    expect(html).toContain("正在压缩");
    expect(html).not.toContain('data-testid="status-loading-spinner"');
  });

  it("intercepts /compact in both Composer and App and prevents duplicate RPCs", () => {
    const composerSrc = readFileSync(COMPOSER_PATH, "utf8");
    expect(composerSrc).toMatch(/if \(firstWord === "\/compact"\)\s*\{[\s\S]*?getCompactionBlockReason/);

    const appSrc = readFileSync(APP_PATH, "utf8");
    expect(appSrc).toContain("compactingSessionsRef.current.has(sid)");
    expect(appSrc).toContain("compactingSessionsRef.current.add(sid)");
    expect(appSrc).toContain("compactingSessionsRef.current.delete(sid)");
    expect(appSrc).toContain("compactionStatusBySession");
    expect(appSrc).toContain('if (firstWord === "/compact") {');
    expect(appSrc).not.toContain('if (firstWord === "/compact" && !isStreaming)');
  });
});
