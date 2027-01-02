import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  extractMultimodalAttachments,
  MAX_INLINE_TEXT_ATTACHMENT_CHARS,
} from "../src/main/attachment-hydration.js";
import {
  getMediaMimeType,
  parseByteRange,
  serveLocalMediaRequest,
} from "../src/main/media-protocol.js";
import { WorkspaceService } from "../src/main/workspace-service.js";
import { ArtifactsTab } from "../src/renderer/components/aux-pane/ArtifactsTab.js";
import {
  buildSwarmTopologyGraph,
  SwarmTab,
} from "../src/renderer/components/aux-pane/SwarmTab.js";
import {
  ChatCanvas,
  coalesceSegmentRun,
  partitionTurnSegments,
  resolveInlineMediaTarget,
} from "../src/renderer/components/chat/ChatCanvas.js";
import { appendSegmentThinkingDelta } from "../src/shared/contracts.js";
import { buildSandboxedSettingsHtml } from "../src/renderer/components/sidebar/PluginSettingsPanel.js";
import { Sidebar } from "../src/renderer/components/sidebar/Sidebar.js";
import { createDesktopClient } from "../src/renderer/lib/client.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import type {
  ArtifactSummary,
  SessionDetail,
  SessionSummary,
  SwarmOverviewSnapshot,
} from "../src/shared/contracts.js";

function makeSessionSummary(overrides: Partial<SessionSummary> = {}): SessionSummary {
  const now = Date.now();
  return {
    id: "sess-default",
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

describe("Issues #45–#54 desktop regressions", () => {
  it("#45: parseByteRange and serveLocalMediaRequest handle 200, 206, 416, and MIME types cleanly", async () => {
    expect(parseByteRange(null, 100)).toEqual({ status: 200 });
    expect(parseByteRange("bytes=0-9", 100)).toEqual({ status: 206, start: 0, end: 9 });
    expect(parseByteRange("bytes=50-", 100)).toEqual({ status: 206, start: 50, end: 99 });
    expect(parseByteRange("bytes=-20", 100)).toEqual({ status: 206, start: 80, end: 99 });
    expect(parseByteRange("bytes=90-500", 100)).toEqual({ status: 206, start: 90, end: 99 });
    expect(parseByteRange("bytes=100-120", 100)).toEqual({ status: 416 });
    expect(parseByteRange("bytes=50-20", 100)).toEqual({ status: 416 });
    expect(parseByteRange("bytes=0-1", 0)).toEqual({ status: 416 });
    expect(getMediaMimeType("demo.webm")).toBe("video/webm");
    expect(getMediaMimeType("clip.ogv")).toBe("video/ogg");

    const dir = mkdtempSync(join(tmpdir(), "zenshi-media-test-"));
    try {
      const filePath = join(dir, "clip with spaces.webm");
      const payload = Buffer.from("0123456789ABCDEF");
      writeFileSync(filePath, payload);

      const url = `zenshi-media://local/file?path=${encodeURIComponent(filePath)}`;
      const res200 = await serveLocalMediaRequest(new Request(url));
      expect(res200.status).toBe(200);
      expect(res200.headers.get("content-type")).toBe("video/webm");
      expect(res200.headers.get("accept-ranges")).toBe("bytes");
      expect(res200.headers.get("content-length")).toBe(String(payload.length));
      expect(Buffer.from(await res200.arrayBuffer()).toString()).toBe("0123456789ABCDEF");

      const res206 = await serveLocalMediaRequest(
        new Request(url, { headers: { range: "bytes=4-11" } }),
      );
      expect(res206.status).toBe(206);
      expect(res206.headers.get("content-range")).toBe("bytes 4-11/16");
      expect(res206.headers.get("content-length")).toBe("8");
      expect(Buffer.from(await res206.arrayBuffer()).toString()).toBe("456789AB");

      const res416 = await serveLocalMediaRequest(
        new Request(url, { headers: { range: "bytes=100-200" } }),
      );
      expect(res416.status).toBe(416);
      expect(res416.headers.get("content-range")).toBe("bytes */16");

      const resForbidden = await serveLocalMediaRequest(
        new Request("zenshi-media://local/file?path=relative/video.webm"),
      );
      expect(resForbidden.status).toBe(403);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("#45: CSP allows zenshi-media:, bypassCSP is enabled, and inline media resolves paths with spaces & streamer blur", () => {
    const htmlDoc = readFileSync(resolve(__dirname, "../src/renderer/index.html"), "utf8");
    expect(htmlDoc).toMatch(/img-src[^;]*zenshi-media:/);
    expect(htmlDoc).toMatch(/media-src[^;]*zenshi-media:/);

    const mainSrc = readFileSync(resolve(__dirname, "../src/main/index.ts"), "utf8");
    expect(mainSrc).toContain("bypassCSP: true");

    const spaced = resolveInlineMediaTarget("<Saved/My Clips/demo run.ogv>", "D:\\Workspace\\Demo");
    expect(spaced).toEqual({
      mediaKind: "video",
      url: `zenshi-media://local/file?path=${encodeURIComponent("D:\\Workspace\\Demo\\Saved\\My Clips\\demo run.ogv")}`,
      filePath: "D:\\Workspace\\Demo\\Saved\\My Clips\\demo run.ogv",
    });

    const relParent = resolveInlineMediaTarget("../Shared Media/shot 1.png", "D:\\Workspace\\Demo");
    expect(relParent?.filePath).toBe("D:\\Workspace\\Shared Media\\shot 1.png");

    const now = Date.now();
    const streamerHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(ChatCanvas, {
          conversationWidth: "760px",
          savedScrollTop: 0,
          streamerMode: true,
          session: {
            summary: makeSessionSummary({ cwd: "D:\\Workspace\\Demo" }),
            branches: [],
            queuedTurns: [],
            messages: [
              {
                id: "a-media",
                parentId: null,
                role: "assistant",
                content: "Inline preview ![demo clip](Saved/My Clips/flight test.webm) here.",
                createdAt: now,
              },
            ],
          },
          onScrollPositionChange: () => {},
          onForkMessage: () => {},
          onOpenArtifact: () => {},
          onCancelQueued: () => {},
          onReorderQueued: () => {},
          onQuickPrompt: () => {},
        }),
      ),
    );
    expect(streamerHtml).toContain("<video");
    expect(streamerHtml).toContain("zenshi-streamer-blur");
    expect(streamerHtml).toContain(encodeURIComponent("D:\\Workspace\\Demo\\Saved\\My Clips\\flight test.webm"));
  });

  it("#46: mid-turn narration stays visible while streaming (never flashes/vanishes), folds once on completion, and App flushes deltas cleanly", () => {
    const now = Date.now();
    const runningSession: SessionDetail = {
      summary: makeSessionSummary({ status: "working" }),
      branches: [],
      queuedTurns: [],
      messages: [
        { id: "u1", parentId: null, role: "user", content: "Inspect build", createdAt: now - 5000 },
        {
          id: "a1",
          parentId: "u1",
          role: "assistant",
          content: "MID_TURN_NARRATION_STAYS_VISIBLE",
          toolCalls: [
            {
              id: "tc-run-1",
              name: "read",
              argsSummary: "path=package.json",
              argsJson: '{"path":"package.json"}',
              status: "running",
              startedAt: now - 1500,
            },
          ],
          segments: [
            { id: "seg-1", kind: "tools", toolCallIds: ["tc-run-1"] },
            { id: "seg-2", kind: "text", content: "MID_TURN_NARRATION_STAYS_VISIBLE" },
          ],
          createdAt: now - 4000,
        },
      ],
    };

    const htmlWhileRunning = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(ChatCanvas, {
          conversationWidth: "760px",
          savedScrollTop: 0,
          session: runningSession,
          onScrollPositionChange: () => {},
          onForkMessage: () => {},
          onOpenArtifact: () => {},
          onCancelQueued: () => {},
          onReorderQueued: () => {},
          onQuickPrompt: () => {},
        }),
      ),
    );
    expect(htmlWhileRunning).not.toContain('data-testid="worked-summary-group"');
    expect(htmlWhileRunning).toContain("MID_TURN_NARRATION_STAYS_VISIBLE");

    const doneSession: SessionDetail = {
      ...runningSession,
      summary: makeSessionSummary({ status: "idle" }),
      messages: [
        runningSession.messages[0]!,
        {
          ...runningSession.messages[1]!,
          content: "MID_TURN_NARRATION_STAYS_VISIBLE FINAL_VISIBLE_ANSWER_OUTSIDE_FOLD",
          toolCalls: [
            {
              id: "tc-run-1",
              name: "read",
              argsSummary: "path=package.json",
              argsJson: '{"path":"package.json"}',
              status: "done",
              output: "{}",
              durationMs: 42,
              startedAt: now - 1500,
            },
            {
              id: "tc-run-2",
              name: "read",
              argsSummary: "path=tsconfig.json",
              argsJson: '{"path":"tsconfig.json"}',
              status: "done",
              output: "{}",
              durationMs: 18,
              startedAt: now - 900,
            },
          ],
          segments: [
            { id: "seg-1", kind: "tools", toolCallIds: ["tc-run-1"] },
            { id: "seg-2", kind: "text", content: "MID_TURN_NARRATION_STAYS_VISIBLE" },
            { id: "seg-3", kind: "tools", toolCallIds: ["tc-run-2"] },
            { id: "seg-4", kind: "text", content: "FINAL_VISIBLE_ANSWER_OUTSIDE_FOLD" },
          ],
        },
      ],
    };

    const htmlAfterToolDone = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(ChatCanvas, {
          conversationWidth: "760px",
          savedScrollTop: 0,
          session: doneSession,
          onScrollPositionChange: () => {},
          onForkMessage: () => {},
          onOpenArtifact: () => {},
          onCancelQueued: () => {},
          onReorderQueued: () => {},
          onQuickPrompt: () => {},
        }),
      ),
    );
    expect(htmlAfterToolDone).toContain('data-testid="worked-summary-group"');
    expect(htmlAfterToolDone).not.toContain("MID_TURN_NARRATION_STAYS_VISIBLE");
    expect(htmlAfterToolDone).toContain("FINAL_VISIBLE_ANSWER_OUTSIDE_FOLD");

    const appSrc = readFileSync(resolve(__dirname, "../src/renderer/App.tsx"), "utf8");
    expect(appSrc).toContain("const flushPendingDeltaFor =");
    expect(appSrc).toContain("flushPendingDeltaFor(sessionId, messageId)");
    expect(appSrc).toContain("pendingDeltasRef.current.delete(pendingKey)");
  });

  it("#47: SwarmTab topology defaults expandBroadcast off, counts inactive/broadcast edges, and uses switch toggles", () => {
    const now = Date.now();
    const snapshot: SwarmOverviewSnapshot = {
      active: true,
      goal: "Parallel audit",
      updatedAt: now,
      threads: [],
      members: [
        { name: "coordinator", role: "Lead", model: "gpt-5.4", state: "working", workspaceMode: "inherit", lastSeenAt: now },
        { name: "worker-1", role: "Builder", model: "gpt-5.4", state: "working", workspaceMode: "share", lastSeenAt: now },
        { name: "worker-idle", role: "Idle", model: "gpt-5.4", state: "waiting", workspaceMode: "share", lastSeenAt: now },
        { name: "worker-stopped", role: "Stopped", model: "gpt-5.4", state: "stopped", workspaceMode: "share", lastSeenAt: now },
      ],
      messages: [
        {
          seq: 1,
          agent: "coordinator",
          text: "@worker-1 start module A",
          kind: "brief",
          mentions: ["@worker-1"],
          timestamp: new Date(now).toISOString(),
        },
      ],
      screenshots: [],
    };

    const fullGraph = buildSwarmTopologyGraph(snapshot);
    expect(fullGraph.broadcastEdgeCount).toBe(0);
    expect(fullGraph.inactiveCount).toBe(2);
    expect(fullGraph.nodes.length).toBe(4);

    const activeOnlyGraph = buildSwarmTopologyGraph(snapshot, { hideInactive: true });
    expect(activeOnlyGraph.nodes.map((n) => n.name).sort()).toEqual(["coordinator", "worker-1"]);

    const swarmTabSrc = readFileSync(
      resolve(__dirname, "../src/renderer/components/aux-pane/SwarmTab.tsx"),
      "utf8",
    );
    expect(swarmTabSrc).toContain('data-testid="swarm-topology-active-only"');
    expect(swarmTabSrc).toContain('data-testid="swarm-topology-expand-all"');
    expect(swarmTabSrc).toContain('role="switch"');
    expect(swarmTabSrc).toContain("disabled={topology.broadcastEdgeCount === 0}");

    const renderedSwarm = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(SwarmTab, { swarm: snapshot }),
      ),
    );
    expect(renderedSwarm).toContain("aux-swarm-tab");
  });

  it("#48: Artifacts are strictly scoped per session across main promotion, App visibleArtifacts, and AuxPane", () => {
    const mainSrc = readFileSync(resolve(__dirname, "../src/main/index.ts"), "utf8");
    expect(mainSrc).toContain('update(`${sessionId}::${resolved}`)');

    const appSrc = readFileSync(resolve(__dirname, "../src/renderer/App.tsx"), "utf8");
    expect(appSrc).toContain("const visibleArtifacts = useMemo");
    expect(appSrc).toContain("artifacts={visibleArtifacts}");
    expect(appSrc).toContain("setSelectedArtifactId(null)");

    const auxSrc = readFileSync(
      resolve(__dirname, "../src/renderer/components/aux-pane/AuxPane.tsx"),
      "utf8",
    );
    expect(auxSrc).toContain('key={activeSessionId ?? "none"}');

    const sessionAArtifacts: ArtifactSummary[] = [
      {
        id: "art-a",
        title: "Session A Spec",
        kind: "markdown",
        content: "# Spec A",
        updatedAt: Date.now(),
        sessionId: "sess-a",
      },
    ];
    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(ArtifactsTab, {
          artifacts: sessionAArtifacts,
          selectedArtifactId: "art-a",
          onSelectArtifact: () => {},
          resolvedTheme: "dark",
        }),
      ),
    );
    expect(html).toContain("Session A Spec");
    expect(html).not.toContain("Session B Spec");
  });

  it("#49: WorkspaceService.getSwarmOverview sets active=false when all members are waiting and preserves persisted sessionId", () => {
    const root = mkdtempSync(join(tmpdir(), "zenshi-swarm-status-"));
    const stateDir = join(root, "state");
    const wsDir = join(root, "repo");
    const swarmDir = join(wsDir, ".zenshi", "swarm");
    mkdirSync(swarmDir, { recursive: true });
    try {
      writeFileSync(
        join(swarmDir, "members.json"),
        JSON.stringify(
          {
            schemaVersion: 1,
            title: "Build Swarm",
            sessionId: "sess-owner-49",
            updatedAt: new Date().toISOString(),
            members: {
              coordinator: { name: "coordinator", role: "Lead", model: "gpt-5.4", state: "waiting", workspaceMode: "inherit" },
              "worker-1": { name: "worker-1", role: "Dev", model: "gpt-5.4", state: "waiting", workspaceMode: "share" },
            },
          },
          null,
          2,
        ),
        "utf8",
      );
      const svc = new WorkspaceService({ dataDir: stateDir });
      const idleSnap = svc.getSwarmOverview(wsDir);
      expect(idleSnap.active).toBe(false);
      expect(idleSnap.sessionId).toBe("sess-owner-49");
      expect(idleSnap.members.length).toBe(2);

      writeFileSync(
        join(swarmDir, "members.json"),
        JSON.stringify(
          {
            schemaVersion: 1,
            title: "Build Swarm",
            sessionId: "sess-owner-49",
            updatedAt: new Date().toISOString(),
            members: {
              coordinator: { name: "coordinator", role: "Lead", model: "gpt-5.4", state: "working", workspaceMode: "inherit" },
              "worker-1": { name: "worker-1", role: "Dev", model: "gpt-5.4", state: "working", workspaceMode: "share" },
            },
          },
          null,
          2,
        ),
        "utf8",
      );
      const workingSnap = svc.getSwarmOverview(wsDir);
      expect(workingSnap.active).toBe(true);
      expect(workingSnap.sessionId).toBe("sess-owner-49");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("#50: ChatCanvas force-scrolls to bottom on scrollToBottomNonce and tracks queuedTurns length", () => {
    const canvasSrc = readFileSync(
      resolve(__dirname, "../src/renderer/components/chat/ChatCanvas.tsx"),
      "utf8",
    );
    expect(canvasSrc).toContain("readonly scrollToBottomNonce?: number;");
    expect(canvasSrc).toContain("[scrollToBottomNonce]");
    expect(canvasSrc).toContain("const queuedCount = session?.queuedTurns.length ?? 0;");

    const appSrc = readFileSync(resolve(__dirname, "../src/renderer/App.tsx"), "utf8");
    expect(appSrc).toContain("setScrollToBottomNonce((n) => n + 1)");
    expect(appSrc).toContain("scrollToBottomNonce={scrollToBottomNonce}");
  });

  it("#51: Sidebar enables drag-and-drop in default updated sort mode and includes manualOrder in visibleSessions memo", () => {
    const now = Date.now();
    const sessions: SessionSummary[] = [
      makeSessionSummary({ id: "s1", title: "Thread One", updatedAt: now }),
      makeSessionSummary({ id: "s2", title: "Thread Two", updatedAt: now - 10_000 }),
    ];

    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(Sidebar, {
          open: true,
          widthPx: 264,
          projects: [{ id: "proj-1", name: "Demo", path: "D:\\Workspace\\Demo", worktrees: [], lastOpenedAt: now }],
          activeProjectId: "proj-1",
          sessions,
          activeSessionId: "s1",
          activeSection: "chat",
          activeRoutingGroupLabel: "Smart Auto-Router",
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
    expect(html).toContain('draggable="true"');
    expect(html).toContain("Thread One");
    expect(html).toContain("Thread Two");

    const sidebarSrc = readFileSync(
      resolve(__dirname, "../src/renderer/components/sidebar/Sidebar.tsx"),
      "utf8",
    );
    const memo = sidebarSrc.slice(sidebarSrc.indexOf("const visibleSessions = useMemo"));
    const dependencies = memo.match(/\},\s*\[([^\]]+)\]\);/)?.[1]?.split(",").map((name) => name.trim());
    expect(dependencies).toEqual(expect.arrayContaining([
      "sessions", "viewPrefs", "activeProjectId", "activeSessionId", "protectedIds", "splitSessionId", "manualOrder",
    ]));
    const protectedMemo = sidebarSrc.slice(sidebarSrc.indexOf("const protectedIds = useMemo"));
    const protectedDependencies = protectedMemo.match(/\},\s*\[([^\]]+)\]\);/)?.[1]?.split(",").map((name) => name.trim());
    expect(protectedDependencies).toEqual(expect.arrayContaining([
      "threadDraftIds", "protectedSessionIds", "pendingApprovalBySession", "peerPending", "compactionStatusBySession",
    ]));
    expect(sidebarSrc).toContain('updateViewPrefs({ sortBy: "manual" })');
  });

  it("#52: Composer portals pasted snippet modal to document.body with viewport-safe height and pinned footer", () => {
    const composerSrc = readFileSync(
      resolve(__dirname, "../src/renderer/components/composer/Composer.tsx"),
      "utf8",
    );
    expect(composerSrc).toContain('data-testid="composer-attachment-modal"');
    expect(composerSrc).toContain("max-h-[min(85vh,calc(100vh-2rem))]");
    expect(composerSrc).toContain("document.body");
    expect(composerSrc).toContain('data-testid="pasted-attachment-save-btn"');
  });

  it("#53: extractMultimodalAttachments preserves 5,000-line / 60KB pastes losslessly and spills >200K pastes to disk", () => {
    const sessionsDir = mkdtempSync(join(tmpdir(), "zenshi-att-test-"));
    try {
      const fiveThousandLines = Array.from(
        { length: 5000 },
        (_, idx) => `line-${idx + 1}: payload-data-segment`,
      ).join("\n");
      expect(fiveThousandLines.length).toBeGreaterThan(50_000);
      expect(fiveThousandLines.length).toBeLessThan(MAX_INLINE_TEXT_ATTACHMENT_CHARS);

      const inlineRes = extractMultimodalAttachments(
        [
          {
            id: "att-5k",
            kind: "context",
            chipKind: "paste",
            name: "Pasted text",
            textContent: fiveThousandLines,
          },
        ],
        { sessionsDir, sessionId: "sess-53" },
      );
      expect(inlineRes.textContextSuffix).toContain("line-1: payload-data-segment");
      expect(inlineRes.textContextSuffix).toContain("line-5000: payload-data-segment");
      expect(inlineRes.textContextSuffix).not.toContain("Content truncated for inline display");

      const hugePaste = `${"A".repeat(150_000)}\nMIDDLE_MARKER\n${"Z".repeat(80_000)}`;
      expect(hugePaste.length).toBeGreaterThan(MAX_INLINE_TEXT_ATTACHMENT_CHARS);

      const spillRes = extractMultimodalAttachments(
        [
          {
            id: "att-huge",
            kind: "context",
            chipKind: "paste",
            name: "Huge log",
            textContent: hugePaste,
          },
        ],
        { sessionsDir, sessionId: "sess-53" },
      );
      expect(spillRes.textContextSuffix).toContain("Content truncated for inline display");
      expect(spillRes.textContextSuffix).toContain("Use the read tool with offset/limit");

      const pathMatch = /Full untruncated content saved to: ([^\n]+?)\. Use the read tool/.exec(
        spillRes.textContextSuffix,
      );
      expect(pathMatch?.[1]).toBeTruthy();
      const spilledContent = readFileSync(pathMatch![1]!, "utf8");
      expect(spilledContent).toBe(hugePaste);

      const largeDiskFile = join(sessionsDir, "large-report.txt");
      writeFileSync(largeDiskFile, "LINE_CONTENT_1234567890\n".repeat(30_000), "utf8");
      const diskRes = extractMultimodalAttachments(
        [
          {
            id: "att-disk",
            kind: "file",
            chipKind: "file",
            name: "large-report.txt",
            path: largeDiskFile,
          },
        ],
        { sessionsDir, sessionId: "sess-53" },
      );
      expect(diskRes.textContextSuffix).toContain("full file on disk; use read tool with offset/limit");
      expect(diskRes.textContextSuffix).toContain("LINE_CONTENT_1234567890");
    } finally {
      rmSync(sessionsDir, { recursive: true, force: true });
    }
  });

  it("#54 & plugin RPC bridge: ChatCanvas renders attachment-only queued turn clearly and sandbox bridge exposes zenshiPlugin.call", async () => {
    const now = Date.now();
    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(ChatCanvas, {
          conversationWidth: "760px",
          savedScrollTop: 0,
          session: {
            summary: makeSessionSummary({ status: "working" }),
            branches: [],
            messages: [
              { id: "u1", parentId: null, role: "user", content: "Working", createdAt: now - 2000 },
              { id: "a1", parentId: "u1", role: "assistant", content: "Running...", createdAt: now - 1000 },
            ],
            queuedTurns: [
              {
                id: "q-att-only",
                text: "",
                mode: "followUp",
                attachments: [
                  {
                    id: "att-p1",
                    kind: "context",
                    chipKind: "paste",
                    name: "Pasted text",
                    textContent: "const x = 1;\n".repeat(42),
                    meta: { lineCount: 42 },
                  },
                ],
                createdAt: now,
              },
            ],
          },
          onScrollPositionChange: () => {},
          onForkMessage: () => {},
          onOpenArtifact: () => {},
          onCancelQueued: () => {},
          onReorderQueued: () => {},
          onPromoteQueued: () => {},
          onQuickPrompt: () => {},
        }),
      ),
    );
    expect(html).toContain('data-testid="queued-turn-attachment-att-p1"');
    expect(html).toContain("Pasted text");
    expect(html).toContain("(42L)");

    const sandboxHtml = buildSandboxedSettingsHtml("<div>Hello</div>", { enabled: true }, []);
    expect(sandboxHtml).toContain("call: function(method, payload)");
    expect(sandboxHtml).toContain("zenshi:plugin-settings:rpcCall");
    expect(sandboxHtml).toContain("zenshi:plugin-settings:rpcResult");

    const previewClient = createDesktopClient();
    const boot = await previewClient.invoke("system.getBootstrap", {});
    const sid = boot.sessions[0]!.id;
    const queued = await previewClient.invoke("session.followUp", {
      sessionId: sid,
      instruction: "",
      attachments: [
        {
          id: "att-q1",
          kind: "context",
          chipKind: "paste",
          name: "Snippet",
          textContent: "hello world",
        },
      ],
    });
    expect(queued.queuedTurns[0]?.attachments?.[0]?.name).toBe("Snippet");
    const promoted = await previewClient.invoke("session.promoteQueued", {
      sessionId: sid,
      turnId: queued.queuedTurns[0]!.id,
    });
    expect(promoted.ok).toBe(true);
    expect(promoted.mode).toBe("steered");
    expect(promoted.queuedTurns[0]?.mode).toBe("steer");

    const rpcRes = await previewClient.invoke("plugin.rpcCall", {
      pluginId: "demo",
      method: "ping",
    });
    expect(rpcRes.ok).toBe(false);
  });

  it("folding invariant: never folds tool-less interleaved thinking+text into worked-summary-group or shreds prose", () => {
    // 1. Whitespace-only thinking chunk outside an open thinking block is ignored
    const afterBlank = appendSegmentThinkingDelta(
      [{ id: "t1", kind: "text", content: "对。" }],
      "m1",
      "\n\n  ",
      1000,
    );
    expect(afterBlank).toEqual([{ id: "t1", kind: "text", content: "对。" }]);

    // 2. Exact repro: tool-less message with interleaved micro-thinking blocks
    const fragmentedNoTools = [
      { id: "th1", kind: "thinking" as const, thinking: "step 1", startedAt: 1000, durationMs: 800 },
      { id: "tx1", kind: "text" as const, content: "对。" },
      { id: "tx2", kind: "text" as const, content: "在这个" },
      { id: "th2", kind: "thinking" as const, thinking: "step 2", startedAt: 1200, durationMs: 800 },
      { id: "tx3", kind: "text" as const, content: "仓库" },
      { id: "th3", kind: "thinking" as const, thinking: "step 3", startedAt: 1400, durationMs: 800 },
      { id: "tx4", kind: "text" as const, content: "里、在这个会话中，我的身份就是 Zenshi。" },
    ];
    const part = partitionTurnSegments(fragmentedNoTools, {
      isActiveStreaming: false,
      hasRunningWorkTool: false,
    });
    expect(part.hasActionStep).toBe(false);
    expect(part.workSegments).toHaveLength(0);
    expect(part.tailSegments).toHaveLength(2);
    expect(part.tailSegments[0]?.kind).toBe("thinking");
    expect(part.tailSegments[1]).toEqual({
      id: "tx1",
      kind: "text",
      content: "对。在这个仓库里、在这个会话中，我的身份就是 Zenshi。",
    });

    const htmlNoTools = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(ChatCanvas, {
          conversationWidth: "760px",
          savedScrollTop: 0,
          session: {
            summary: makeSessionSummary({ id: "sess-fold-notool", status: "idle" }),
            branches: [],
            queuedTurns: [],
            messages: [
              { id: "u1", parentId: null, role: "user", content: "你是谁", createdAt: 1000 },
              {
                id: "a1",
                parentId: "u1",
                role: "assistant",
                content: "对。在这个仓库里、在这个会话中，我的身份就是 Zenshi。",
                thinking: "step 1\n\nstep 2\n\nstep 3",
                segments: fragmentedNoTools,
                createdAt: 1000,
              },
            ],
          },
          onScrollPositionChange: () => {},
          onForkMessage: () => {},
          onOpenArtifact: () => {},
          onCancelQueued: () => {},
          onReorderQueued: () => {},
          onQuickPrompt: () => {},
        }),
      ),
    );
    expect(htmlNoTools).not.toContain('data-testid="worked-summary-group"');
    expect(htmlNoTools).not.toContain("已工作");
    expect((htmlNoTools.match(/data-testid="thinking-disclosure"/g) ?? [])).toHaveLength(1);
    expect(htmlNoTools).not.toContain("0.8");
    expect(htmlNoTools).toContain("对。在这个仓库里、在这个会话中，我的身份就是 Zenshi。");

    // 3. Post-tool interleaved thinking+text keeps ALL final prose intact and unbroken outside the fold
    const withToolAndFragmentedTail = [
      { id: "th0", kind: "thinking" as const, thinking: "init", startedAt: 1000, durationMs: 900 },
      { id: "tl1", kind: "tools" as const, toolCallIds: ["tc-1"] },
      { id: "th1", kind: "thinking" as const, thinking: "tail a", startedAt: 2000, durationMs: 800 },
      { id: "tx1", kind: "text" as const, content: "前半句" },
      { id: "th2", kind: "thinking" as const, thinking: "tail b", startedAt: 2200, durationMs: 800 },
      { id: "tx2", kind: "text" as const, content: "后半句" },
    ];
    const toolPart = partitionTurnSegments(withToolAndFragmentedTail, {
      isActiveStreaming: false,
      hasRunningWorkTool: false,
      hasVisibleTool: (id) => id === "tc-1",
    });
    expect(toolPart.hasActionStep).toBe(true);
    expect(toolPart.workSegments.map((s) => s.kind)).toEqual(["thinking", "tools"]);
    expect(toolPart.tailSegments).toHaveLength(2);
    expect(toolPart.tailSegments[1]).toEqual({
      id: "tx1",
      kind: "text",
      content: "前半句后半句",
    });
    expect(coalesceSegmentRun(toolPart.tailSegments)).toHaveLength(2);
  });

  it("1:1 timeline alignment: collapses 2+ parallel/mixed tools, hides finished mid-turn thinking, and rides Steps above trailing tool group", () => {
    const now = Date.now();
    const streamingSession: SessionDetail = {
      summary: makeSessionSummary({ id: "sess-1to1-align", status: "working" }),
      branches: [],
      queuedTurns: [],
      messages: [
        { id: "u1", parentId: null, role: "user", content: "检查系统安全", createdAt: now - 8000 },
        {
          id: "a1",
          parentId: "u1",
          role: "assistant",
          content: "基线出来了，继续查安全面。",
          toolCalls: [
            {
              id: "tc-step",
              name: "update_steps",
              argsSummary: "2 steps",
              argsJson: JSON.stringify({
                steps: [
                  { title: "检查基线", status: "done" },
                  { title: "排查暴露面", status: "in_progress" },
                ],
              }),
              status: "done",
              durationMs: 10,
              startedAt: now - 7500,
            },
            {
              id: "tc-cmd-1",
              name: "bash",
              argsSummary: "$os = Get-CimInstance",
              argsJson: '{"command":"$os = Get-CimInstance"}',
              status: "done",
              output: "ok",
              durationMs: 120,
              startedAt: now - 6000,
            },
            {
              id: "tc-cmd-2",
              name: "bash",
              argsSummary: "Write-Output ports",
              argsJson: '{"command":"Write-Output ports"}',
              status: "done",
              output: "ok",
              durationMs: 150,
              startedAt: now - 5900,
            },
            {
              id: "tc-run-1",
              name: "bash",
              argsSummary: "Get-NetTCPConnection",
              argsJson: '{"command":"Get-NetTCPConnection"}',
              status: "running",
              startedAt: now - 1000,
            },
            {
              id: "tc-run-2",
              name: "read",
              argsSummary: "path=hosts",
              argsJson: '{"path":"hosts"}',
              status: "running",
              startedAt: now - 900,
            },
          ],
          segments: [
            { id: "s-step", kind: "tools", toolCallIds: ["tc-step"] },
            { id: "s-th-done", kind: "thinking", thinking: "Done thinking", startedAt: now - 7000, durationMs: 1100 },
            { id: "s-t1", kind: "tools", toolCallIds: ["tc-cmd-1", "tc-cmd-2"] },
            { id: "s-tx1", kind: "text", content: "基线出来了，继续查安全面。" },
            { id: "s-t2", kind: "tools", toolCallIds: ["tc-run-1", "tc-run-2"] },
          ],
          createdAt: now - 7500,
        },
      ],
    };

    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(ChatCanvas, {
          conversationWidth: "760px",
          savedScrollTop: 0,
          session: streamingSession,
          onScrollPositionChange: () => {},
          onForkMessage: () => {},
          onOpenArtifact: () => {},
          onCancelQueued: () => {},
          onReorderQueued: () => {},
          onQuickPrompt: () => {},
        }),
      ),
    );

    // 1. Finished intermediate thinking is hidden during live streaming
    expect(html).not.toContain('data-testid="thinking-disclosure"');
    expect(html).not.toContain("已思考");

    // 2. Parallel 2-command batch AND live mixed batch each collapse into ONE tool-group-collapsible row
    expect(html.match(/data-testid="tool-group-collapsible"/g) ?? []).toHaveLength(2);
    expect(html).toContain("已执行命令");
    expect(html).toContain("正在探索文件…");
    expect(html).not.toContain("$os = Get-CimInstance");
    expect(html).not.toContain("Write-Output ports");

    // 3. Mid-turn text stays visible and Steps card rides AFTER it, directly ABOVE the trailing tool group
    const textIdx = html.indexOf("基线出来了，继续查安全面。");
    const stepsIdx = html.indexOf('data-testid="step-plan-wrapper"');
    const trailingGroupIdx = html.lastIndexOf('data-testid="tool-group-collapsible"');
    expect(textIdx).toBeGreaterThan(-1);
    expect(stepsIdx).toBeGreaterThan(textIdx);
    expect(trailingGroupIdx).toBeGreaterThan(stepsIdx);

    // 4. Single standalone command stays ungrouped (not wrapped in tool-group-collapsible)
    const singleCmdHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(ChatCanvas, {
          conversationWidth: "760px",
          savedScrollTop: 0,
          session: {
            summary: makeSessionSummary({ id: "sess-single-cmd", status: "working" }),
            branches: [],
            queuedTurns: [],
            messages: [
              { id: "u1", parentId: null, role: "user", content: "hi", createdAt: now - 2000 },
              {
                id: "a1",
                parentId: "u1",
                role: "assistant",
                content: "",
                toolCalls: [
                  {
                    id: "tc-only",
                    name: "bash",
                    argsSummary: "echo solo",
                    argsJson: '{"command":"echo solo"}',
                    status: "done",
                    output: "solo",
                    durationMs: 20,
                    startedAt: now - 1000,
                  },
                ],
                segments: [{ id: "s1", kind: "tools", toolCallIds: ["tc-only"] }],
                createdAt: now - 1000,
              },
            ],
          },
          onScrollPositionChange: () => {},
          onForkMessage: () => {},
          onOpenArtifact: () => {},
          onCancelQueued: () => {},
          onReorderQueued: () => {},
          onQuickPrompt: () => {},
        }),
      ),
    );
    expect(singleCmdHtml).not.toContain('data-testid="tool-group-collapsible"');
    expect(singleCmdHtml).toContain("echo solo");
  });
});
