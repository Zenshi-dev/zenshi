import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChatCanvas, formatCompactionDoneLabel } from "../src/renderer/components/chat/ChatCanvas.js";
import { Composer, getCompactionGuard } from "../src/renderer/components/composer/Composer.js";
import { QuotaVialPopover } from "../src/renderer/components/composer/QuotaVialPopover.js";
import { Sidebar } from "../src/renderer/components/sidebar/Sidebar.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import type {
  ChatMessageItem,
  SessionCompactionStatus,
  SessionSummary,
} from "../src/shared/contracts.js";

const APP_PATH = resolve(__dirname, "../src/renderer/App.tsx");
const COMPOSER_PATH = resolve(
  __dirname,
  "../src/renderer/components/composer/Composer.tsx",
);

function renderTimeline(
  status: SessionCompactionStatus | null,
  messages: readonly ChatMessageItem[] = [],
  mode: "zh-CN" | "en-US" = "zh-CN",
) {
  return renderToStaticMarkup(
    <I18nProvider mode={mode}>
      <ChatCanvas
        session={{ summary: makeSession(), messages, queuedTurns: [], branches: [] }}
        compactionStatus={status}
        onDismissCompactionStatus={() => undefined}
        conversationWidth="760px"
        savedScrollTop={0}
        onScrollPositionChange={() => undefined}
        onForkMessage={() => undefined}
        onOpenArtifact={() => undefined}
        onCancelQueued={() => undefined}
        onReorderQueued={() => undefined}
        onQuickPrompt={() => undefined}
      />
    </I18nProvider>,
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
    projectId: "",
    model: "default",
    groupId: "default",
    reasoningEffort: "medium",
    branchCount: 1,
    leafId: "msg-1",
    messageCount: 12,
    contextUsedTokens: 42_000,
    contextWindowTokens: 200_000,
    cacheHitRatePct: 0,
    estimatedCostUsd: 0.05,
    status: "working",
    unreadCount: 0,
    updatedAt: 2_000,
    ...overrides,
  };
}

describe("Session compaction feedback", () => {
  it("renders manual progress and dismissible results only in the timeline", () => {
    expect(renderTimeline(null)).not.toContain("compaction-timeline-");
    expect(renderTimeline({ phase: "idle", updatedAt: 1, recentlyCompacted: false }))
      .not.toContain("compaction-timeline-");

    const runningHtml = renderTimeline({
      reason: "manual",
      phase: "running",
      updatedAt: 2,
      recentlyCompacted: false,
    });
    expect(runningHtml.match(/data-status="running"/g)).toHaveLength(1);
    expect(runningHtml).not.toContain("compaction-status-strip");
    expect(runningHtml).toContain("zenshi-shimmer-text");
    expect(runningHtml).toContain("正在压缩上下文…");

    const doneHtml = renderTimeline({
      reason: "manual",
      phase: "done",
      tokensBefore: 42_000,
      tokensAfter: 14_000,
      updatedAt: 3,
      recentlyCompacted: true,
    });
    expect(doneHtml).toContain('data-phase="done"');
    expect(doneHtml).toContain("已压缩上下文 · 42k → 14k tokens");
    expect(doneHtml).toContain('data-testid="compaction-status-dismiss"');

    const skippedHtml = renderTimeline({
      phase: "skipped",
      updatedAt: 4,
      recentlyCompacted: false,
    });
    expect(skippedHtml).toContain('data-phase="skipped"');
    expect(skippedHtml).toContain("无需压缩，当前上下文尚未达到压缩阈值");
    expect(skippedHtml).toContain('data-testid="compaction-status-dismiss"');

    const errorHtml = renderTimeline({
      phase: "error",
      error: "模型请求超时",
      updatedAt: 5,
      recentlyCompacted: false,
    });
    expect(errorHtml).toContain('data-phase="error"');
    expect(errorHtml).toContain("模型请求超时");
    expect(errorHtml).toContain('data-testid="compaction-status-dismiss"');
  });

  it("coalesces streamed, inline and session progress while preserving earlier history", () => {
    const history: ChatMessageItem = {
      id: "history", parentId: null, role: "system", content: "", createdAt: 1,
      compaction: { status: "done", reason: "manual", summary: "Earlier context", summaryVersion: 2 },
    };
    const inline: ChatMessageItem = {
      ...history, id: "inline", compaction: { status: "running", reason: "manual" },
    };
    const streamed: ChatMessageItem = {
      id: "turn", parentId: history.id, role: "assistant", content: "", createdAt: 2,
      segments: [{ kind: "compaction", id: "step", status: "running", reason: "auto" }],
    };
    for (const messages of [[history, inline], [history, streamed], [history, inline, streamed]]) {
      for (const status of [null, { phase: "running", reason: "auto", updatedAt: 3, recentlyCompacted: true }] as const) {
        const html = renderTimeline(status, messages);
        expect(html.match(/正在压缩上下文…/g)).toHaveLength(1);
        expect(html).not.toMatch(/正在压缩上下文…[.…]|compaction-status-strip|compaction-timeline-result/);
        expect(html.match(/data-status="running"/g)).toHaveLength(1);
        expect(html).toContain("上下文已压缩 (v2)");
        expect(html).toContain("zenshi-shimmer-text");
      }
    }
    const english = renderTimeline(null, [streamed], "en-US");
    expect(english.match(/Compacting conversation context…/g)).toHaveLength(1);
    const done = renderTimeline({ phase: "done", reason: "manual", updatedAt: 4, recentlyCompacted: true }, [history]);
    expect(done).toContain("上下文已压缩 (v2)");
    expect(done).not.toMatch(/compaction-timeline-result|data-status="running"/);
    const nextTurn = renderTimeline({ phase: "done", reason: "manual", updatedAt: 4, recentlyCompacted: true }, [
      history, { id: "prompt", parentId: history.id, role: "user", content: "Next", createdAt: 5 },
    ]);
    expect(nextTurn).not.toContain("compaction-timeline-result");
    const error = renderTimeline({ phase: "error", updatedAt: 4, recentlyCompacted: false }, [{
      ...streamed, segments: [{ kind: "compaction", id: "step", status: "error", reason: "auto" }],
    }]);
    expect(error).toContain("压缩未完成");
    expect(error).not.toMatch(/compaction-timeline-result|data-status="running"/);
  });

  it("formats done labels cleanly with or without token counts", () => {
    expect(
      formatCompactionDoneLabel({ tokensBefore: 42_000, tokensAfter: 14_000 }, true),
    ).toBe("已压缩上下文 · 42k → 14k tokens");
    expect(formatCompactionDoneLabel({ tokensBefore: 1200, tokensAfter: 0 }, true)).toBe("已压缩上下文 · 1.2k → 0 tokens");
    expect(formatCompactionDoneLabel({}, true)).toBe("已压缩上下文");
    expect(formatCompactionDoneLabel({}, false)).toBe("Context compacted");
  });

  it("silently blocks duplicate compaction and keeps streaming and approval hints", () => {
    expect(
      getCompactionGuard({
        isStreaming: false,
        hasPendingApproval: false,
        compactionPhase: "idle",
        isZh: true,
      }),
    ).toEqual({ blocked: false, hint: null });

    expect(
      getCompactionGuard({
        isStreaming: true,
        hasPendingApproval: false,
        compactionPhase: "idle",
        isZh: true,
      }),
    ).toEqual({ blocked: true, hint: "本轮回复结束后可用" });

    expect(
      getCompactionGuard({
        isStreaming: false,
        hasPendingApproval: true,
        compactionPhase: "idle",
        isZh: true,
      }),
    ).toEqual({ blocked: true, hint: "请先处理待审批项" });

    expect(
      getCompactionGuard({
        isStreaming: true,
        hasPendingApproval: true,
        compactionPhase: "running",
        isZh: true,
      }),
    ).toEqual({ blocked: true, hint: null });
  });

  it.each(["zh-CN", "en-US"] as const)("keeps the composer free of compaction feedback in %s", (mode) => {
    const noop = () => undefined;
    const session = makeSession();
    for (const reason of ["manual", "auto"]) {
      const html = renderToStaticMarkup(
        <I18nProvider mode={mode}>
          <Composer
            session={session} sessions={[session]} terminals={[]} conversationWidth="760px"
            draftText="" attachments={[]} slashCommands={[]} contextCandidates={[]}
            routingGroups={[]} activeGroupId="default" reasoningEffort="medium"
            isStreaming={reason === "auto"} midTurnMode="steer"
            compactionStatus={{ phase: "running", reason, updatedAt: 5, recentlyCompacted: true }}
            onCompactSession={noop} onDraftChange={noop} onAttachmentsChange={noop}
            onMidTurnModeChange={noop} onQueryMentions={noop} onSubmit={noop} onAbort={noop}
            onChangeGroup={noop} onChangeReasoningEffort={noop} onOpenRoutingSettings={noop}
          />
        </I18nProvider>,
      );
      expect(html).toContain('data-testid="agent-input-box"');
      expect(html).not.toMatch(/compaction-status|compaction-timeline|正在压缩|已压缩|Compacting|Compacted since/);
    }
  });

  it("keeps the manual button guarded without status labels or a running tooltip", () => {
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
        recentlyCompacted: true,
      },
    });
    expect(runningHtml).toMatch(/data-testid="composer-compact-btn"[^>]*disabled=""/);
    expect(runningHtml).not.toMatch(/data-testid="composer-compact-btn"[^>]*title=/);
    expect(runningHtml).not.toMatch(/正在压缩|自上次回复后已压缩|composer-compact-blocked-hint|context-recently-compacted/);

    const compactedHtml = renderPopover({
      compactionStatus: {
        phase: "idle",
        updatedAt: 20,
        recentlyCompacted: true,
      },
    });
    expect(compactedHtml).not.toContain('data-testid="context-recently-compacted"');
    expect(compactedHtml).not.toContain("自上次回复后已压缩");
    expect(compactedHtml).not.toMatch(/data-testid="composer-compact-btn"[^>]*disabled=""/);
  });

  it("only shows a sidebar label for background sessions", () => {
    const session = makeSession({ status: "working" });
    const renderSidebar = (activeSessionId: string, splitSessionId: string | null = null) => renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        { mode: "zh-CN" },
        React.createElement(Sidebar, {
          open: true,
          widthPx: 260,
          projects: [],
          activeProjectId: null,
          sessions: [session],
          activeSessionId,
          splitSessionId,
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
    for (const visible of [renderSidebar(session.id), renderSidebar("other", session.id)]) {
      expect(visible).not.toMatch(/status-compacting|正在压缩|status-loading-spinner/);
    }
    const html = renderSidebar("other");
    expect(html).toContain('data-compacting="true"');
    expect(html).toContain('data-testid="status-compacting"');
    expect(html).toContain("正在压缩");
    expect(html).not.toContain('data-testid="status-loading-spinner"');
  });

  it("intercepts /compact in both Composer and App and prevents duplicate RPCs", () => {
    const composerSrc = readFileSync(COMPOSER_PATH, "utf8");
    expect(composerSrc).toMatch(/if \(firstWord === "\/compact"\)\s*\{[\s\S]*?getCompactionGuard/);
    expect(composerSrc).not.toMatch(/CompactionStatusStrip|compaction-status-strip|正在压缩|Compacting session/);
    expect(composerSrc).toContain("if (guard.hint) onNotice?.(guard.hint)");

    const appSrc = readFileSync(APP_PATH, "utf8");
    const compact = appSrc.slice(appSrc.indexOf('if (firstWord === "/compact")'), appSrc.indexOf("compactingSessionsRef.current.delete(sid)"));
    expect(compact.match(/showNotice\(/g)).toHaveLength(1);
    expect(compact).toContain("if (guard.hint) showNotice(guard.hint)");
    expect(appSrc).toContain("compactingSessionsRef.current.has(sid)");
    expect(appSrc).toContain("compactingSessionsRef.current.add(sid)");
    expect(appSrc).toContain("compactingSessionsRef.current.delete(sid)");
    expect(appSrc).toContain("compactionStatusBySession");
    expect(appSrc).toContain('if (firstWord === "/compact") {');
    expect(appSrc).not.toContain('if (firstWord === "/compact" && !isStreaming)');
  });
});
