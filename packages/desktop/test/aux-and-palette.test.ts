import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { SwarmOverviewSnapshot } from "../src/shared/contracts.js";
import {
  ARTIFACT_IFRAME_SANDBOX,
  ARTIFACT_SANDBOX_CSP,
  buildArtifactSandboxAttributes,
  parseMermaidSummary,
} from "../src/renderer/components/aux-pane/ArtifactsTab.js";
import {
  buildBrowserAnnotationPrompt,
  hitTestBrowserElement,
} from "../src/renderer/components/aux-pane/BrowserTab.js";
import {
  AUX_PANE_MAX_WIDTH,
  AUX_PANE_MIN_WIDTH,
  AuxPane,
  AuxSashDragShield,
  INITIAL_AUX_SASH_DRAG_STATE,
  auxSashDragReducer,
  clampAuxPaneWidth,
  computeAuxSashDragWidth,
} from "../src/renderer/components/aux-pane/AuxPane.js";
import {
  buildSplitDiffRows,
  parseUnifiedDiff,
} from "../src/renderer/components/aux-pane/FilesChangedTab.js";
import {
  buildSwarmTopologyGraph,
  collapseRecipientGroups,
  groupSwarmThreadsAndMembers,
  ZenshiSwarmUnitSprite,
  tokenizeBoardMessage,
} from "../src/renderer/components/aux-pane/SwarmTab.js";
import {
  I18nProvider,
  parseLocaleArg,
  preloadExtraLocales,
  SUPPORTED_LOCALES,
  translateMessage,
} from "../src/renderer/lib/i18n.js";
import {
  parseAnsiSegments,
  stripAnsi,
} from "../src/renderer/components/aux-pane/TerminalsTab.js";
import {
  filterAndRankPaletteItems,
  fuzzyMatch,
} from "../src/renderer/components/command-palette/CommandPalette.js";
import { PluginsView as PluginsPanel } from "../src/renderer/components/sidebar/PluginsView.js";
import { AutomationsView as ScheduledTasksPanel } from "../src/renderer/components/sidebar/AutomationsView.js";
import { OnboardingGate } from "../src/renderer/components/onboarding/OnboardingGate.js";

describe("CommandPalette fuzzy matching & ranking", () => {
  it("scores exact and prefix matches above scattered subsequence matches", () => {
    const exact = fuzzyMatch("swarm", "Swarm");
    const prefix = fuzzyMatch("swarm", "Swarm Overview");
    const scattered = fuzzyMatch("swarm", "Settings Workspace Archive Manager");

    expect(exact.matched).toBe(true);
    expect(prefix.matched).toBe(true);
    expect(scattered.matched).toBe(true);
    expect(exact.score).toBeGreaterThan(prefix.score);
    expect(prefix.score).toBeGreaterThan(scattered.score);
  });

  it("matches acronyms across word boundaries with exact character indices", () => {
    const target = "Settings → Models & Smart Routing";
    const result = fuzzyMatch("msr", target);

    expect(result.matched).toBe(true);
    expect(result.indices.length).toBe(3);
    const extracted = result.indices.map((idx) => target[idx]?.toLowerCase()).join("");
    expect(extracted).toBe("msr");
  });

  it("rejects queries whose characters do not appear in order", () => {
    const result = fuzzyMatch("xyz", "Models & Smart Routing");
    expect(result.matched).toBe(false);
    expect(result.indices).toEqual([]);
  });

  it("ranks slash skills first when query starts with / and supports multi-token queries", () => {
    const items = [
      {
        id: "settings:models",
        label: "Settings → Models & Smart Routing",
        subtitle: "Route graph, failover, endpoints",
        category: "settings",
        keywords: ["router", "zenshi"],
      },
      {
        id: "skill:ui-craft",
        label: "/ui-craft",
        subtitle: "Generate token-verified UI",
        category: "skill",
        keywords: ["skill"],
      },
      {
        id: "aux:files",
        label: "Aux Pane → Files Changed",
        subtitle: "Unified and split git diff viewer",
        category: "aux-tab",
        keywords: ["git", "diff"],
      },
    ];

    const slashResults = filterAndRankPaletteItems(items, "/ui");
    expect(slashResults.length).toBe(1);
    expect(slashResults[0]?.item.id).toBe("skill:ui-craft");

    const multiToken = filterAndRankPaletteItems(items, "settings zenshi");
    expect(multiToken.length).toBe(1);
    expect(multiToken[0]?.item.id).toBe("settings:models");

    const emptyQuery = filterAndRankPaletteItems(items, "   ");
    expect(emptyQuery.length).toBe(3);
  });
});

describe("FilesChangedTab unified diff parser & split hunk alignment", () => {
  it("parses multi-hunk unified diffs with accurate old/new line numbers and totals", () => {
    const diff = [
      "diff --git a/src/app.ts b/src/app.ts",
      "index 1111111..2222222 100644",
      "--- a/src/app.ts",
      "+++ b/src/app.ts",
      "@@ -10,4 +10,5 @@ export function boot() {",
      " const mode = 'desktop';",
      "-const width = 320;",
      "+const width = 368;",
      "+const resizable = true;",
      " return { mode, width };",
      "@@ -40,2 +41,1 @@ export function close() {",
      "-cleanupLegacy();",
      " return true;",
    ].join("\n");

    const parsed = parseUnifiedDiff(diff);
    expect(parsed.hunks).toHaveLength(2);
    expect(parsed.additions).toBe(2);
    expect(parsed.deletions).toBe(2);

    const first = parsed.hunks[0]!;
    expect(first.oldStart).toBe(10);
    expect(first.newStart).toBe(10);
    expect(first.lines).toEqual([
      { kind: "context", content: "const mode = 'desktop';", oldLineNumber: 10, newLineNumber: 10 },
      { kind: "del", content: "const width = 320;", oldLineNumber: 11, newLineNumber: null },
      { kind: "add", content: "const width = 368;", oldLineNumber: null, newLineNumber: 11 },
      { kind: "add", content: "const resizable = true;", oldLineNumber: null, newLineNumber: 12 },
      { kind: "context", content: "return { mode, width };", oldLineNumber: 12, newLineNumber: 13 },
    ]);

    const second = parsed.hunks[1]!;
    expect(second.oldStart).toBe(40);
    expect(second.newStart).toBe(41);
    expect(second.lines[0]).toEqual({
      kind: "del",
      content: "cleanupLegacy();",
      oldLineNumber: 40,
      newLineNumber: null,
    });
    expect(second.lines[1]).toEqual({
      kind: "context",
      content: "return true;",
      oldLineNumber: 41,
      newLineNumber: 41,
    });
  });

  it("aligns deletion/addition blocks side-by-side and pads asymmetric runs with null", () => {
    const diff = [
      "@@ -1,4 +1,5 @@",
      " header",
      "-oldA",
      "+newA",
      "+newB",
      " footer",
    ].join("\n");

    const parsed = parseUnifiedDiff(diff);
    const rows = buildSplitDiffRows(parsed.hunks[0]!);

    expect(rows).toHaveLength(4);
    expect(rows[0]?.left?.content).toBe("header");
    expect(rows[0]?.right?.content).toBe("header");
    expect(rows[1]?.left?.content).toBe("oldA");
    expect(rows[1]?.right?.content).toBe("newA");
    expect(rows[2]?.left).toBeNull();
    expect(rows[2]?.right?.content).toBe("newB");
    expect(rows[3]?.left?.content).toBe("footer");
    expect(rows[3]?.right?.content).toBe("footer");
  });

  it("handles empty diff input safely", () => {
    const parsed = parseUnifiedDiff("");
    expect(parsed.hunks).toEqual([]);
    expect(parsed.additions).toBe(0);
    expect(parsed.deletions).toBe(0);
  });
});

describe("SwarmTab thread/member grouping & board message tokenization", () => {
  const snapshot: SwarmOverviewSnapshot = {
    active: true,
    goal: "Ship Zenshi Phase 3 Desktop",
    updatedAt: 1_700_000_000_000,
    threads: [
      {
        id: "th-1",
        title: "Shell & IPC",
        status: "done",
        tasks: [
          { id: "t-1", title: "Window state clamp", status: "done", owner: "desktop-shell" },
          { id: "t-2", title: "Single RPC bus", status: "done", owner: "desktop-shell" },
        ],
      },
      {
        id: "th-2",
        title: "Auxiliary Surfaces",
        status: "active",
        tasks: [
          { id: "t-3", title: "Swarm tab", status: "done", owner: "desktop-aux" },
          { id: "t-4", title: "Diff viewer", status: "in_progress", owner: "desktop-aux" },
          { id: "t-5", title: "Terminal panel", status: "blocked", owner: "desktop-aux" },
          { id: "t-6", title: "Command palette", status: "pending", owner: "desktop-aux" },
        ],
      },
    ],
    members: [
      {
        name: "worker-b",
        role: "Aux Builder",
        model: "gpt-4.1",
        state: "working",
        workspaceMode: "share",
        branch: "feat/aux",
        lastSeenAt: 100,
      },
      {
        name: "worker-a",
        role: "Core Builder",
        model: "sonnet-4-5",
        state: "working",
        workspaceMode: "share",
        branch: "feat/core",
        lastSeenAt: 100,
      },
      {
        name: "shell-lead",
        role: "Shell Architect",
        model: "sonnet-4-5",
        state: "waiting",
        workspaceMode: "inherit",
        lastSeenAt: 100,
      },
      {
        name: "old-helper",
        role: "Retired Helper",
        model: "gemini-2.5-flash",
        state: "killed",
        workspaceMode: "branch",
        lastSeenAt: 50,
      },
      {
        name: "paused-worker",
        role: "Verifier",
        model: "gemini-2.5-flash",
        state: "stopped",
        workspaceMode: "inherit",
        lastSeenAt: 60,
      },
    ],
    messages: [],
    screenshots: [],
  };

  it("groups members into lifecycle buckets sorted alphabetically and computes thread progress", () => {
    const grouped = groupSwarmThreadsAndMembers(snapshot);

    expect(grouped.counts).toEqual({
      working: 2,
      waiting: 1,
      stopped: 1,
      killed: 1,
      totalMembers: 5,
      tasksDone: 3,
      tasksTotal: 6,
    });
    expect(grouped.memberGroups.working.map((m) => m.name)).toEqual(["worker-a", "worker-b"]);
    expect(grouped.memberGroups.waiting.map((m) => m.name)).toEqual(["shell-lead"]);
    expect(grouped.memberGroups.stopped.map((m) => m.name)).toEqual(["paused-worker"]);
    expect(grouped.memberGroups.killed.map((m) => m.name)).toEqual(["old-helper"]);

    expect(grouped.threadSummaries[0]?.progressPct).toBe(100);
    expect(grouped.threadSummaries[1]?.doneCount).toBe(1);
    expect(grouped.threadSummaries[1]?.inProgressCount).toBe(1);
    expect(grouped.threadSummaries[1]?.blockedCount).toBe(1);
    expect(grouped.threadSummaries[1]?.pendingCount).toBe(1);
    expect(grouped.threadSummaries[1]?.progressPct).toBe(25);
  });

  it("tokenizes @mentions and [done]/[stall] tags while ignoring email addresses", () => {
    const segments = tokenizeBoardMessage(
      "@reviewer [done] Verified by koko@example.com — notify @desktop-core and [stall] watch",
    );

    const mentions = segments.filter((s) => s.kind === "mention").map((s) => s.value);
    const tags = segments.filter((s) => s.kind === "tag");

    expect(mentions).toEqual(["@reviewer", "@desktop-core"]);
    expect(tags).toEqual([
      { kind: "tag", value: "[done]", tagKind: "done" },
      { kind: "tag", value: "[stall]", tagKind: "stall" },
    ]);

    expect(
      collapseRecipientGroups(
        ["researcher-1", "researcher-2", "researcher-3", "reviewer"],
        ["researcher-1", "researcher-2", "researcher-3", "reviewer"],
      ),
    ).toEqual(["@researcher (×3)", "@reviewer"]);
  });
});

describe("ArtifactsTab sandbox CSP & Mermaid preview parser", () => {
  it("locks iframe sandbox strictly to allow-scripts with strict CSP and themechange sync", () => {
    const attrs = buildArtifactSandboxAttributes(
      "<!doctype html><html><head></head><body><div>Widget</div></body></html>",
      "dark",
      {
        "--zenshi-bg": "var(--zenshi-surface)",
        "--zenshi-fg": "CanvasText",
        "--malicious-key": "red; body{display:none}",
      },
    );

    expect(attrs.sandbox).toBe(ARTIFACT_IFRAME_SANDBOX);
    expect(attrs.sandbox).toBe("allow-scripts");
    expect(attrs.sandbox).not.toContain("allow-same-origin");
    expect(attrs.sandbox).not.toContain("allow-top-navigation");
    expect(attrs.referrerPolicy).toBe("no-referrer");
    expect(attrs.csp).toBe(ARTIFACT_SANDBOX_CSP);
    expect(attrs.csp).toContain("default-src 'none'");
    expect(attrs.csp).toContain("connect-src 'none'");
    expect(attrs.srcDoc).toContain('http-equiv="Content-Security-Policy"');
    expect(attrs.srcDoc).toContain("zenshi:theme-sync");
    expect(attrs.srcDoc).toContain("themechange");
    expect(attrs.srcDoc).toContain("--zenshi-bg:");
    expect(attrs.srcDoc).not.toContain("--malicious-key");
  });

  it("parses Mermaid flowchart nodes and labeled edges cleanly", () => {
    const summary = parseMermaidSummary([
      "flowchart LR",
      "  Client[Workbench Session] --> Hub[Smart Router Hub]",
      "  Hub -->|primary| Ep1[Flagship Endpoint]",
      "  Ep1 -.->|429 failover| Hub",
    ].join("\n"));

    expect(summary.diagramType).toBe("flowchart");
    expect(summary.nodes.map((n) => n.id)).toEqual(["Client", "Hub", "Ep1"]);
    expect(summary.nodes[1]?.label).toBe("Smart Router Hub");
    expect(summary.edges).toHaveLength(3);
    expect(summary.edges[1]).toEqual({ from: "Hub", to: "Ep1", label: "primary" });
  });
});

describe("TerminalsTab ANSI parsing & AuxPane width clamping", () => {
  it("strips ANSI control codes and maps SGR colors to semantic tones", () => {
    const raw = "\u001b[1;32mPASS\u001b[0m suite \u001b[31merror\u001b[0m";
    expect(stripAnsi(raw)).toBe("PASS suite error");

    const segments = parseAnsiSegments(raw);
    expect(segments).toEqual([
      { text: "PASS", tone: "success", bold: true },
      { text: " suite ", tone: "default", bold: false },
      { text: "error", tone: "danger", bold: false },
    ]);
  });

  it("clamps auxiliary pane width within ergonomic bounds", () => {
    expect(clampAuxPaneWidth(120)).toBe(AUX_PANE_MIN_WIDTH);
    expect(clampAuxPaneWidth(1200)).toBe(AUX_PANE_MAX_WIDTH);
    expect(clampAuxPaneWidth(412.4)).toBe(412);
  });

  it("mounts and unmounts aux-sash-drag-shield across sash drag lifecycle", () => {
    const emptySwarm: SwarmOverviewSnapshot = {
      active: false,
      goal: "",
      updatedAt: 0,
      threads: [],
      members: [],
      messages: [],
      screenshots: [],
    };
    const idleMarkup = renderToStaticMarkup(
      createElement(AuxPane, {
        open: true,
        activeTab: "artifacts",
        onTabChange: () => {},
        onClose: () => {},
        swarm: emptySwarm,
        subagents: [],
        tasks: [],
        artifacts: [],
        gitStatus: { cwd: "D:/Zenshi", branch: "main", ahead: 0, behind: 0, files: [], updatedAt: 0 },
        terminals: [],
      }),
    );

    expect(idleMarkup).toContain('data-testid="aux-pane-sash"');
    expect(idleMarkup).toContain('role="separator"');
    expect(idleMarkup).not.toContain('data-testid="aux-sash-drag-shield"');

    // Start dragging sash -> shield mounts over iframes
    const draggingState = auxSashDragReducer(INITIAL_AUX_SASH_DRAG_STATE, {
      type: "start",
      clientX: 1000,
      startWidth: 368,
    });
    expect(draggingState.dragging).toBe(true);
    expect(computeAuxSashDragWidth(draggingState, 900)).toBe(468);
    expect(computeAuxSashDragWidth(draggingState, 200)).toBe(AUX_PANE_MAX_WIDTH);
    expect(computeAuxSashDragWidth(draggingState, 1400)).toBe(AUX_PANE_MIN_WIDTH);

    const mountedShield = renderToStaticMarkup(
      createElement(AuxSashDragShield, { dragging: draggingState.dragging }),
    );
    expect(mountedShield).toContain('data-testid="aux-sash-drag-shield"');
    expect(mountedShield).toContain("fixed inset-0 z-40 cursor-col-resize");

    // End dragging sash (pointerup / pointercancel / blur) -> shield unmounts
    const releasedState = auxSashDragReducer(draggingState, { type: "end" });
    expect(releasedState.dragging).toBe(false);

    const unmountedShield = renderToStaticMarkup(
      createElement(AuxSashDragShield, { dragging: releasedState.dragging }),
    );
    expect(unmountedShield).toBe("");
  });

  it("renders Chinese bilingual AuxPane tabs, animated Zenshi swarm sprites, and @mention topology edges", () => {
    expect(translateMessage("zh-CN", "aux.swarm")).toBe("Swarm");
    expect(translateMessage("zh-CN", "aux.browser")).toBe("浏览器");
    expect(translateMessage("en-US", "aux.browser")).toBe("Browser");

    const swarmWithEdges: SwarmOverviewSnapshot = {
      active: true,
      goal: "构建多智能体蜂群",
      updatedAt: 100,
      threads: [],
      members: [
        {
          name: "coordinator",
          role: "Coordinator",
          model: "sonnet-4-5",
          state: "working",
          workspaceMode: "inherit",
          lastSeenAt: 100,
        },
        {
          name: "ui-worker",
          role: "UI Specialist",
          model: "gpt-4.1",
          state: "stopped",
          workspaceMode: "share",
          branch: "swarm/ui",
          lastSeenAt: 100,
        },
      ],
      messages: [
        {
          seq: 1,
          agent: "coordinator",
          text: "@ui-worker Build the topology canvas",
          mentions: ["ui-worker"],
          timestamp: "2026-12-25T00:00:00Z",
        },
        {
          seq: 2,
          agent: "ui-worker",
          text: "@coordinator [done] Topology canvas verified",
          kind: "done",
          mentions: ["coordinator"],
          timestamp: "2026-12-25T00:01:00Z",
        },
      ],
      screenshots: [],
    };

    const graph = buildSwarmTopologyGraph(swarmWithEdges);
    expect(graph.nodes).toHaveLength(2);
    expect(graph.nodes[0]?.isCoordinator).toBe(true);
    expect(graph.nodes[0]?.w).toBeGreaterThanOrEqual(88);
    expect(graph.nodes[0]?.h).toBe(28);
    expect(graph.edges).toHaveLength(2);
    expect(graph.edges.find((e) => e.from === "ui-worker")?.lastKind).toBe("done");

    const step1Graph = buildSwarmTopologyGraph(swarmWithEdges, { maxStep: 1 });
    expect(step1Graph.edges).toHaveLength(1);
    expect(step1Graph.edges[0]?.from).toBe("coordinator");

    // Large swarm (>16 members) switches to hierarchical staggered grid with coordinator anchored at top
    const largeSwarm: SwarmOverviewSnapshot = {
      ...swarmWithEdges,
      members: [
        swarmWithEdges.members[0]!,
        ...Array.from({ length: 20 }, (_, i) => ({
          name: `worker-${i + 1}`,
          role: "worker",
          model: "deepseek-v4.1-flash-1017",
          state: (i % 3 === 0 ? "working" : "waiting") as "working" | "waiting",
          workspaceMode: "share" as const,
          unreadCount: 0,
        })),
      ],
      messages: [
        {
          seq: 1,
          agent: "coordinator",
          text: "@all kick off batch",
          kind: "post",
          mentions: ["all"],
          timestamp: "2026-12-25T00:00:00Z",
        },
        {
          seq: 2,
          agent: "worker-1",
          text: "@coordinator done",
          kind: "done",
          mentions: ["coordinator"],
          timestamp: "2026-12-25T00:01:00Z",
        },
      ],
    };
    const largeGraph = buildSwarmTopologyGraph(largeSwarm, { width: 720, expandBroadcast: false });
    expect(largeGraph.nodes).toHaveLength(21);
    const coordNode = largeGraph.nodes.find((n) => n.isCoordinator)!;
    const workerNodes = largeGraph.nodes.filter((n) => !n.isCoordinator);
    expect(coordNode.y).toBeLessThan(Math.min(...workerNodes.map((w) => w.y)));
    expect(coordNode.broadcastCount).toBe(1);
    expect(largeGraph.height).toBeGreaterThan(220);

    const spriteMarkup = renderToStaticMarkup(
      createElement(ZenshiSwarmUnitSprite, { state: "working", isCoordinator: true }),
    );
    expect(spriteMarkup).toContain("<animate");
    expect(spriteMarkup).toContain("var(--zenshi-success)");

    const zhAuxMarkup = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(AuxPane, {
          open: true,
          activeTab: "swarm",
          onTabChange: () => {},
          onClose: () => {},
          swarm: swarmWithEdges,
          subagents: [],
          tasks: [],
          artifacts: [],
          gitStatus: { cwd: "D:/Zenshi", branch: "main", ahead: 0, behind: 0, files: [], updatedAt: 0 },
          terminals: [],
        }),
      ),
    );
    expect(zhAuxMarkup).toContain("aux-tab-hamburger-trigger");
    expect(zhAuxMarkup).toContain("Swarm");
    expect(zhAuxMarkup).toContain("总览");

    const launcherMarkup = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(AuxPane, {
          open: true,
          activeTab: "launcher",
          onTabChange: () => {},
          onClose: () => {},
          swarm: swarmWithEdges,
          subagents: [],
          tasks: [],
          artifacts: [],
          gitStatus: { cwd: "D:/Zenshi", branch: "main", ahead: 0, behind: 0, files: [], updatedAt: 0 },
          terminals: [],
        }),
      ),
    );
    expect(launcherMarkup).toContain('data-testid="side-panel-new-tab-view"');
    expect(launcherMarkup).toContain('data-testid="new-tab-search-input"');
    expect(launcherMarkup).toContain('data-testid="new-tab-card-extensions"');
    expect(launcherMarkup).toContain('data-testid="overview-panel-customize-trigger"');
    expect(launcherMarkup).toContain("搜索或输入 URL");
    expect(launcherMarkup).toContain("审查");
    expect(launcherMarkup).toContain("支线提问");

    const inlinePluginMarkup = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(AuxPane, {
          open: true,
          activeTab: "plugin-view",
          onTabChange: () => {},
          onClose: () => {},
          swarm: swarmWithEdges,
          subagents: [],
          tasks: [],
          artifacts: [],
          plugins: [
            {
              id: "zenshi.mcp.filesystem",
              name: "MCP Client Bridge",
              version: "0.1.0",
              description: "Stdio and SSE MCP bridge.",
              descriptionZh: "支持 Stdio 与 Streamable HTTP 的 MCP 工具桥接器。",
              category: "mcp",
              hasAuxPanel: true,
              author: "Zenshi",
              installed: true,
              enabled: true,
              verifiedSignature: true,
              source: "builtin",
              capabilities: ["mcp.stdio", "mcp.sse"],
            },
          ],
          selectedAuxPluginId: "zenshi.mcp.filesystem",
          gitStatus: { cwd: "D:/Zenshi", branch: "main", ahead: 0, behind: 0, files: [], updatedAt: 0 },
          terminals: [],
        }),
      ),
    );
    expect(inlinePluginMarkup).toContain('data-testid="aux-plugin-view"');
    expect(inlinePluginMarkup).toContain("MCP Client Bridge");
    expect(inlinePluginMarkup).toContain("mcp.stdio");
  });

  it("renders first-class Automations (/sidecars) and Plugins (/customizations) views with detail drill-down", () => {
    const emptyAutomationsMarkup = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(ScheduledTasksPanel, {
          tasks: [],
          activeProjectId: null,
          onSetupInChat: () => {},
          onCreateTask: async () => {},
          onToggleTask: async () => {},
          onRunNow: async () => {},
          onDeleteTask: async () => {},
        }),
      ),
    );
    expect(emptyAutomationsMarkup).toContain('data-testid="sidecars-view"');
    expect(emptyAutomationsMarkup).toContain('data-testid="sidecar-create-with-prompt"');
    expect(emptyAutomationsMarkup).toContain('data-testid="sidecar-new-button"');
    expect(emptyAutomationsMarkup).toContain("暂无自动化任务");

    const detailAutomationMarkup = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(ScheduledTasksPanel, {
          tasks: [
            {
              id: "sched-1",
              name: "每日变更早报",
              prompt: "汇总昨日提交与未完成测试",
              kind: "cron",
              cronExpression: "0 9 * * 1-5",
              enabled: true,
              status: "active",
              runCount: 2,
            },
          ],
          selectedTaskId: "sched-1",
          activeProjectId: null,
          onCreateTask: async () => {},
          onToggleTask: async () => {},
          onRunNow: async () => {},
          onDeleteTask: async () => {},
        }),
      ),
    );
    expect(detailAutomationMarkup).toContain('data-testid="automation-detail-view"');
    expect(detailAutomationMarkup).toContain("每日变更早报");
    expect(detailAutomationMarkup).toContain("触发记录");

    const sampleCatalog = [
      {
        id: "zenshi.bundle.swarm",
        name: "Swarm Coordinator",
        version: "0.1.0",
        description: "Multi-agent coordinator.",
        descriptionZh: "多智能体并行编排器。",
        category: "plugin" as const,
        shelf: "featured" as const,
        hasAuxPanel: true,
        author: "Zenshi",
        installed: true,
        enabled: true,
        verifiedSignature: true,
        source: "builtin" as const,
        capabilities: ["swarm.board"],
      },
      {
        id: "zenshi.skill.ui-craft",
        name: "zenshi-ui-craft",
        version: "0.1.0",
        description: "UI craft skill.",
        category: "skill" as const,
        author: "Zenshi",
        installed: true,
        enabled: true,
        verifiedSignature: true,
        source: "builtin" as const,
      },
      {
        id: "zenshi.registry.postgres-inspector",
        name: "Postgres Schema Inspector",
        version: "1.2.0",
        description: "Postgres schema explorer.",
        descriptionZh: "PostgreSQL 表结构透视面板。",
        category: "mcp" as const,
        shelf: "developer-tools" as const,
        userCount: 9600,
        author: "Zenshi",
        installed: false,
        enabled: false,
        verifiedSignature: true,
        source: "registry" as const,
      },
    ];

    const marketplaceMarkup = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(PluginsPanel, {
          plugins: sampleCatalog,
          activeTopTab: "browse",
          onTogglePlugin: async () => {},
          onInstallLocal: async () => {},
        }),
      ),
    );
    expect(marketplaceMarkup).toContain('data-testid="plugins-tabs"');
    expect(marketplaceMarkup).toContain("插件市场");
    expect(marketplaceMarkup).toContain("已安装");
    expect(marketplaceMarkup).toContain('data-testid="customization-card"');
    expect(marketplaceMarkup).toContain("Postgres Schema Inspector");

    const installedMarkup = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(PluginsPanel, {
          plugins: sampleCatalog,
          activeTopTab: "installed",
          onTogglePlugin: async () => {},
          onInstallLocal: async () => {},
        }),
      ),
    );
    expect(installedMarkup).toContain('data-testid="customizations-installed"');
    expect(installedMarkup).toContain("Skill 与规则");
    expect(installedMarkup).toContain("自定义智能体");
    expect(installedMarkup).toContain("MCP 服务器");

    const pluginDetailMarkup = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(PluginsPanel, {
          plugins: sampleCatalog,
          selectedPluginId: "zenshi.registry.postgres-inspector",
          onTogglePlugin: async () => {},
          onInstallLocal: async () => {},
        }),
      ),
    );
    expect(pluginDetailMarkup).toContain('data-testid="plugin-detail"');
    expect(pluginDetailMarkup).toContain("返回插件");

    const onboardingMarkup = renderToStaticMarkup(
      createElement(
        I18nProvider,
        { mode: "zh-CN" },
        createElement(OnboardingGate, {
          authStatus: { authenticated: false, hasAccounts: false, currentUser: null, accounts: [] },
          platform: "win32",
          isMaximized: false,
          resolvedTheme: "light",
          themeMode: "system",
          appIcon: "portrait-light",
          onSelectTheme: () => {},
          onRegister: async () => {},
          onLogin: async () => {},
          onMinimize: () => {},
          onToggleMaximize: () => {},
          onClose: () => {},
        }),
      ),
    );
    expect(onboardingMarkup).toContain('data-testid="onboarding-brand-shell"');
    expect(onboardingMarkup).toContain('data-testid="onboarding-brand-glow"');
    expect(onboardingMarkup).toContain("欢迎使用 Zenshi");
    expect(onboardingMarkup).not.toContain("scrypt");
    expect(onboardingMarkup).not.toContain("零外部遥测");
  });

  it("supports all 30 international locale packs with clean-room translations and BCP-47 alias resolution", async () => {
    await preloadExtraLocales();
    expect(SUPPORTED_LOCALES).toHaveLength(30);
    expect(parseLocaleArg("zh")).toBe("zh-CN");
    expect(parseLocaleArg("zh-Hant")).toBe("zh-TW");
    expect(parseLocaleArg("ja-JP")).toBe("ja");
    expect(parseLocaleArg("ko-KR")).toBe("ko");
    expect(parseLocaleArg("pt")).toBe("pt-BR");
    expect(parseLocaleArg("es-MX")).toBe("es-419");

    expect(translateMessage("zh-TW", "section.settings")).toBeTruthy();
    expect(translateMessage("ja", "aux.browser")).toBe("ブラウザ");
    expect(translateMessage("ko", "aux.swarm")).toBe("스웜");
    expect(translateMessage("de", "aux.swarm")).toBe("Schwarm");
    expect(translateMessage("fr", "aux.swarm")).toBe("Essaim");
    expect(translateMessage("ru", "aux.swarm")).toBe("Рой");
  });

  it("hit-tests nested browser elements accurately and groups 3+ blue-wireframe annotations by disjoint DOM subtrees", () => {
    const elements = [
      {
        index: 0,
        ref: "@e1",
        tag: "div",
        label: "Hero Container",
        selector: "main > section.hero",
        left: 20,
        top: 20,
        width: 600,
        height: 300,
        x: 320,
        y: 170,
      },
      {
        index: 1,
        ref: "@e2",
        tag: "button",
        label: "Primary CTA",
        selector: "main > section.hero > button.cta",
        left: 60,
        top: 120,
        width: 140,
        height: 40,
        x: 130,
        y: 140,
      },
    ];

    // Point inside inner button picks smallest nested element (@e2), not outer container (@e1)
    const innerHit = hitTestBrowserElement(elements, 100, 135);
    expect(innerHit?.ref).toBe("@e2");

    // Point outside inner button but inside outer hero container picks @e1
    const outerHit = hitTestBrowserElement(elements, 400, 200);
    expect(outerHit?.ref).toBe("@e1");

    const prompt = buildBrowserAnnotationPrompt(
      [
        {
          number: 1,
          mode: "element",
          rect: { left: 60, top: 120, width: 140, height: 40 },
          ref: "@e2",
          tag: "button",
          label: "Primary CTA",
          selector: "main > section.hero > button.cta",
          htmlSnippet: '<button class="cta">Start</button>',
          computedStyles: { display: "inline-flex", padding: "8px 16px" },
          note: "Align center and increase horizontal padding",
        },
        {
          number: 2,
          mode: "element",
          rect: { left: 60, top: 180, width: 220, height: 32 },
          ref: "@e3",
          tag: "a",
          label: "Read Docs",
          selector: "main > section.hero > a.docs",
          note: "Use muted secondary color",
        },
        {
          number: 3,
          mode: "element",
          rect: { left: 10, top: 10, width: 100, height: 32 },
          ref: "@e4",
          tag: "nav",
          label: "Top Nav",
          selector: "header > nav.topbar > button.login",
          note: "Tighten gap to 8px",
        },
      ],
      "http://localhost:5173",
    );

    expect(prompt).toContain("http://localhost:5173");
    expect(prompt).toContain("2 disjoint DOM subtrees");
    expect(prompt).toContain("### Group 1 — `main > section.hero` (2 annotations)");
    expect(prompt).toContain("### Group 2 — `header > nav.topbar` (1 annotation)");
    expect(prompt).toContain("Selector: main > section.hero > button.cta");
    expect(prompt).toContain("Styles: display: inline-flex; padding: 8px 16px");
    expect(prompt).toContain("blue wireframe box");
  });
});
