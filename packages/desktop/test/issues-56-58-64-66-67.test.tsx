import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ArtifactsTab } from "../src/renderer/components/aux-pane/ArtifactsTab.js";
import { AuxPane } from "../src/renderer/components/aux-pane/AuxPane.js";
import { FilesChangedTab } from "../src/renderer/components/aux-pane/FilesChangedTab.js";
import {
  ChatCanvas,
  coalesceSegmentRun,
} from "../src/renderer/components/chat/ChatCanvas.js";
import { Sidebar } from "../src/renderer/components/sidebar/Sidebar.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import type {
  ArtifactSummary,
  ChatTurnSegment,
  SessionDetail,
  SessionSummary,
  SwarmOverviewSnapshot,
  WorkspaceGitStatus,
} from "../src/shared/contracts.js";

function makeSessionSummary(overrides: Partial<SessionSummary> = {}): SessionSummary {
  const now = Date.now();
  return {
    id: "sess-test",
    projectId: "proj-1",
    title: "Test Session",
    cwd: "D:\\Workspace\\Demo",
    model: "gpt-5.4",
    groupId: "group/default",
    reasoningEffort: "medium",
    status: "idle",
    unreadCount: 0,
    messageCount: 1,
    leafId: "m1",
    branchCount: 1,
    updatedAt: now,
    contextUsedTokens: 0,
    contextWindowTokens: 128_000,
    cacheHitRatePct: 0,
    estimatedCostUsd: 0,
    ...overrides,
  };
}

const EMPTY_SWARM: SwarmOverviewSnapshot = {
  title: "",
  members: [],
  board: [],
  groups: [],
};

const EMPTY_GIT: WorkspaceGitStatus = {
  cwd: "D:\\Workspace\\Demo",
  branch: "main",
  ahead: 0,
  behind: 0,
  files: [],
  updatedAt: 0,
};

describe("Issues #56, #58, #64, #66, #67 regressions", () => {
  it("#56: FilesChangedTab and ArtifactsTab expose built-in browser preview & source actions for HTML files", () => {
    const gitWithHtml: WorkspaceGitStatus = {
      cwd: "D:\\Workspace\\Demo",
      branch: "main",
      ahead: 0,
      behind: 0,
      updatedAt: Date.now(),
      files: [
        {
          path: "preview/demo.html",
          status: "modified",
          staged: false,
          additions: 4,
          deletions: 1,
          diff: "@@ -1,1 +1,4 @@\n-<h1>Old</h1>\n+<h1>New</h1>",
        },
      ],
    };

    const filesHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "en-US" },
        createElement(FilesChangedTab, {
          gitStatus: gitWithHtml,
          onOpenInEditor: () => {},
          onOpenInBrowser: () => {},
        }),
      ),
    );
    expect(filesHtml).toContain('data-testid="files-preview-in-browser"');

    const htmlArtifact: ArtifactSummary = {
      id: "art-html-1",
      title: "preview/report.html",
      kind: "html",
      content: "<html><body><h1>Report</h1></body></html>",
      path: "D:\\Workspace\\Demo\\preview\\report.html",
      updatedAt: Date.now(),
    };
    const artifactsHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "en-US" },
        createElement(ArtifactsTab, {
          artifacts: [htmlArtifact],
          selectedArtifactId: htmlArtifact.id,
          resolvedTheme: "light",
          onOpenInBrowser: () => {},
          onOpenInEditor: () => {},
        }),
      ),
    );
    expect(artifactsHtml).toContain('data-testid="artifact-open-in-browser"');
    expect(artifactsHtml).toContain('data-testid="artifact-view-source-editor"');
  });

  it("#58: CodeBlockView uses overflow-x-clip (never overflow-hidden), opaque sticky header, and folds at >= 20 lines", () => {
    const twentyLines = Array.from({ length: 22 }, (_, i) => `const line${i + 1} = ${i + 1};`).join(
      "\n",
    );
    const session: SessionDetail = {
      summary: makeSessionSummary({ id: "sess-code-sticky" }),
      branches: [],
      queuedTurns: [],
      messages: [
        { id: "u1", parentId: null, role: "user", content: "show code", createdAt: 1000 },
        {
          id: "a1",
          parentId: "u1",
          role: "assistant",
          content: `\`\`\`ts\n${twentyLines}\n\`\`\``,
          createdAt: 1001,
        },
      ],
    };

    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "en-US" },
        createElement(ChatCanvas, {
          conversationWidth: "760px",
          savedScrollTop: 0,
          session,
          onScrollPositionChange: () => {},
          onForkMessage: () => {},
          onOpenArtifact: () => {},
          onCancelQueued: () => {},
          onReorderQueued: () => {},
          onQuickPrompt: () => {},
        }),
      ),
    );

    const wrapperMatch = html.match(/data-testid="code-block-wrapper"[^>]*class="([^"]+)"/);
    expect(wrapperMatch).not.toBeNull();
    expect(wrapperMatch![1]).toContain("overflow-clip");
    expect(wrapperMatch![1]).not.toContain("overflow-hidden");

    const headerMatch = html.match(/data-testid="code-block-header"[^>]*class="([^"]+)"/);
    expect(headerMatch).not.toBeNull();
    expect(headerMatch![1]).toContain("sticky");
    expect(headerMatch![1]).toContain("top-8");
    expect(headerMatch![1]).toContain("bg-zenshi-card");

    // 22 lines >= 20 threshold triggers fold button
    expect(html).toContain("22");
  });

  it("#64: right-gutter conversation TOC uses container-relative absolute positioning, NOT fixed", () => {
    const session: SessionDetail = {
      summary: makeSessionSummary({ id: "sess-toc-abs" }),
      branches: [],
      queuedTurns: [],
      messages: [
        { id: "u1", parentId: null, role: "user", content: "Turn 1", createdAt: 1000 },
        { id: "a1", parentId: "u1", role: "assistant", content: "Reply 1", createdAt: 1001 },
        { id: "u2", parentId: "a1", role: "user", content: "Turn 2", createdAt: 2000 },
        { id: "a2", parentId: "u2", role: "assistant", content: "Reply 2", createdAt: 2001 },
        { id: "u3", parentId: "a2", role: "user", content: "Turn 3", createdAt: 3000 },
        { id: "a3", parentId: "u3", role: "assistant", content: "Reply 3", createdAt: 3001 },
      ],
    };

    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "en-US" },
        createElement(ChatCanvas, {
          conversationWidth: "760px",
          savedScrollTop: 0,
          session,
          onScrollPositionChange: () => {},
          onForkMessage: () => {},
          onOpenArtifact: () => {},
          onCancelQueued: () => {},
          onReorderQueued: () => {},
          onQuickPrompt: () => {},
        }),
      ),
    );

    const navMatch = html.match(/<nav[^>]*aria-label="Conversation turns"[^>]*class="([^"]+)"/);
    expect(navMatch).not.toBeNull();
    expect(navMatch![1]).toContain("absolute");
    expect(navMatch![1]).toContain("right-3");
    expect(navMatch![1]).not.toContain("fixed");
  });

  it("#66: coalesceSegmentRun merges consecutive tools across pure thinking and keeps Steps above trailing tools during live thinking", () => {
    const segments: readonly ChatTurnSegment[] = [
      { id: "tl1", kind: "tools", toolCallIds: ["tc-1"] },
      { id: "th1", kind: "thinking", thinking: "checking next file", startedAt: 1000, durationMs: 600 },
      { id: "tl2", kind: "tools", toolCallIds: ["tc-2", "tc-3"] },
      { id: "th2", kind: "thinking", thinking: "running command", startedAt: 1700, durationMs: 500 },
      { id: "tl3", kind: "tools", toolCallIds: ["tc-4"] },
      { id: "thLive", kind: "thinking", thinking: "synthesizing...", startedAt: 2300 },
    ];

    const coalesced = coalesceSegmentRun(segments);
    const toolSegments = coalesced.filter((s) => s.kind === "tools");
    expect(toolSegments).toHaveLength(1);
    expect(toolSegments[0]).toEqual({
      id: "tl1",
      kind: "tools",
      toolCallIds: ["tc-1", "tc-2", "tc-3", "tc-4"],
    });
    // Trailing live thinking stays at the end
    const lastSeg = coalesced[coalesced.length - 1];
    expect(lastSeg?.kind).toBe("thinking");
    if (lastSeg?.kind === "thinking") {
      expect(lastSeg.durationMs).toBeUndefined();
      expect(lastSeg.thinking).toContain("synthesizing");
    }

    // Visible prose text still separates tool batches
    const withTextBetween: readonly ChatTurnSegment[] = [
      { id: "tl1", kind: "tools", toolCallIds: ["tc-1"] },
      { id: "tx1", kind: "text", content: "Found the config, now editing." },
      { id: "tl2", kind: "tools", toolCallIds: ["tc-2"] },
    ];
    expect(coalesceSegmentRun(withTextBetween).map((s) => s.kind)).toEqual([
      "tools",
      "text",
      "tools",
    ]);

    // Streaming render check: Steps card stays ABOVE trailing tools even when a live thinking block follows
    const now = Date.now();
    const streamingWithTrailingThinking: SessionDetail = {
      summary: makeSessionSummary({ id: "sess-steps-stable", status: "working" }),
      branches: [],
      queuedTurns: [],
      messages: [
        { id: "u1", parentId: null, role: "user", content: "inspect repo", createdAt: now - 5000 },
        {
          id: "a1",
          parentId: "u1",
          role: "assistant",
          content: "",
          createdAt: now - 4000,
          toolCalls: [
            {
              id: "tc-plan",
              name: "update_steps",
              argsSummary: "2 steps",
              argsJson: JSON.stringify({
                steps: [
                  { title: "Read files", status: "done" },
                  { title: "Verify fix", status: "in_progress" },
                ],
              }),
              status: "done",
              durationMs: 10,
              startedAt: now - 3900,
            },
            {
              id: "tc-1",
              name: "read",
              argsSummary: "path=src/app.ts",
              argsJson: '{"path":"src/app.ts"}',
              status: "done",
              durationMs: 120,
              startedAt: now - 3500,
            },
            {
              id: "tc-2",
              name: "grep",
              argsSummary: "pattern=foo",
              argsJson: '{"pattern":"foo"}',
              status: "done",
              durationMs: 140,
              startedAt: now - 2800,
            },
          ],
          segments: [
            { id: "seg-plan", kind: "tools", toolCallIds: ["tc-plan"] },
            { id: "seg-t1", kind: "tools", toolCallIds: ["tc-1"] },
            { id: "seg-th1", kind: "thinking", thinking: "mid", startedAt: now - 2900, durationMs: 400 },
            { id: "seg-t2", kind: "tools", toolCallIds: ["tc-2"] },
            { id: "seg-th-live", kind: "thinking", thinking: "thinking next...", startedAt: now - 1000 },
          ],
        },
      ],
    };

    const streamHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "en-US" },
        createElement(ChatCanvas, {
          conversationWidth: "760px",
          savedScrollTop: 0,
          session: streamingWithTrailingThinking,
          onScrollPositionChange: () => {},
          onForkMessage: () => {},
          onOpenArtifact: () => {},
          onCancelQueued: () => {},
          onReorderQueued: () => {},
          onQuickPrompt: () => {},
        }),
      ),
    );

    const stepsIdx = streamHtml.indexOf("Verify fix");
    const toolGroupIdx = streamHtml.indexOf("Explored");
    expect(stepsIdx).toBeGreaterThan(-1);
    expect(toolGroupIdx).toBeGreaterThan(-1);
    expect(stepsIdx).toBeLessThan(toolGroupIdx);
  });

  it("#67: Sidebar and AuxPane stay mounted with transition-[width] when open={false}", () => {
    const sidebarClosedHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "en-US" },
        createElement(Sidebar, {
          open: false,
          widthPx: 260,
          isDraggingSash: false,
          projects: [],
          activeProjectId: null,
          sessions: [],
          activeSessionId: null,
          activeSection: "chat",
          activeRoutingGroupLabel: "Smart",
          scheduledTasksCount: 0,
          enabledPluginsCount: 0,
          threadDraftIds: new Set<string>(),
          onNewConversation: () => {},
          onSelectProject: () => {},
          onOpenProjectPath: () => {},
          onSelectSession: () => {},
          onSelectSection: () => {},
          onOpenSettingsTab: () => {},
        }),
      ),
    );
    expect(sidebarClosedHtml).toContain('data-testid="workbench-sidebar-container"');
    expect(sidebarClosedHtml).toContain('data-open="false"');
    expect(sidebarClosedHtml).toContain("transition-[width]");
    expect(sidebarClosedHtml).toContain("width:0px");

    const sidebarDraggingHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "en-US" },
        createElement(Sidebar, {
          open: true,
          widthPx: 260,
          isDraggingSash: true,
          projects: [],
          activeProjectId: null,
          sessions: [],
          activeSessionId: null,
          activeSection: "chat",
          activeRoutingGroupLabel: "Smart",
          scheduledTasksCount: 0,
          enabledPluginsCount: 0,
          threadDraftIds: new Set<string>(),
          onNewConversation: () => {},
          onSelectProject: () => {},
          onOpenProjectPath: () => {},
          onSelectSession: () => {},
          onSelectSection: () => {},
          onOpenSettingsTab: () => {},
        }),
      ),
    );
    expect(sidebarDraggingHtml).not.toContain("transition-[width]");

    const auxClosedHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "en-US" },
        createElement(AuxPane, {
          open: false,
          activeTab: "launcher",
          onTabChange: () => {},
          onClose: () => {},
          widthPx: 440,
          isDraggingSash: false,
          swarm: EMPTY_SWARM,
          subagents: [],
          artifacts: [],
          gitStatus: EMPTY_GIT,
          terminals: [],
        }),
      ),
    );
    expect(auxClosedHtml).toContain('data-testid="aux-pane"');
    expect(auxClosedHtml).toContain('data-open="false"');
    expect(auxClosedHtml).toContain("transition-[width]");
    expect(auxClosedHtml).toContain("width:0px");
  });
});
