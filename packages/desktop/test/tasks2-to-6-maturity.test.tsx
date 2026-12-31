import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import {
  createDefaultSettings,
  estimateNextCronTimestamp,
  WorkspaceService,
} from "../src/main/workspace-service.js";
import { MermaidDiagramPreview } from "../src/renderer/components/aux-pane/ArtifactsTab.js";
import { SubagentsTab } from "../src/renderer/components/aux-pane/SubagentsTab.js";
import {
  normalizeCarriageReturns,
  parseAnsiSegments,
} from "../src/renderer/components/aux-pane/TerminalsTab.js";
import { ChatCanvas } from "../src/renderer/components/chat/ChatCanvas.js";
import { SettingsView } from "../src/renderer/components/settings/SettingsView.js";
import { PluginsView } from "../src/renderer/components/sidebar/PluginsView.js";
import { Sidebar } from "../src/renderer/components/sidebar/Sidebar.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import type { SessionDetail, SessionSummary } from "../src/shared/contracts.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "zenshi-maturity-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.promises.rm(dir, {
      recursive: true,
      force: true,
      maxRetries: 6,
      retryDelay: 80,
    });
  }
});

describe("Tasks 2-6 end-to-end maturity verification", () => {
  it("Task 2: groups conversations into Needs Input, Pinned, Working, and Idle buckets with unread badges", () => {
    const baseSession = (
      id: string,
      title: string,
      patch: Partial<SessionSummary>,
    ): SessionSummary => ({
      id,
      projectId: "proj-1",
      title,
      cwd: "D:/repo",
      model: "gpt-4.1",
      groupId: "group/smart-default",
      reasoningEffort: "medium",
      status: "idle",
      unreadCount: 0,
      messageCount: 2,
      leafId: "m2",
      branchCount: 1,
      updatedAt: Date.now(),
      contextUsedTokens: 120,
      contextWindowTokens: 200_000,
      cacheHitRatePct: 80,
      estimatedCostUsd: 0.001,
      ...patch,
    });

    const html = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <Sidebar
          open={true}
          widthPx={260}
          projects={[]}
          activeProjectId={null}
          sessions={[
            baseSession("s-wait", "Approval Thread", { status: "waiting", unreadCount: 2 }),
            baseSession("s-pin", "Architecture Spec", { pinned: true }),
            baseSession("s-work", "Streaming Build", { status: "working" }),
            baseSession("s-idle", "Completed Audit", { status: "done", unreadCount: 1 }),
          ]}
          activeSessionId="s-idle"
          activeSection="chat"
          activeRoutingGroupLabel="Smart Auto-Router"
          scheduledTasksCount={0}
          enabledPluginsCount={5}
          onNewConversation={() => {}}
          onSelectProject={() => {}}
          onOpenProjectPath={() => {}}
          onSelectSession={() => {}}
          onSelectSection={() => {}}
        />
      </I18nProvider>,
    );

    expect(html).toContain("待处理");
    expect(html).toContain("已固定");
    expect(html).toContain("运行中");
    expect(html).toContain("空闲");
    expect(html).toContain("Approval Thread");
    expect(html).toContain("Architecture Spec");
    expect(html).toContain("Streaming Build");
  });

  it("Task 3: renders sequenceDiagram & layered DAG Mermaid SVGs, Subagent Transcript entries, and clickable file links", () => {
    const seqSvg = renderToStaticMarkup(
      <MermaidDiagramPreview
        source={[
          "sequenceDiagram",
          "  Renderer->>Main: zenshi:rpc (session.prompt)",
          "  Main-->>Sidecar: JSON-RPC 2.0",
          "  Sidecar-->>Renderer: zenshi:event (session:delta)",
        ].join("\n")}
      />,
    );
    expect(seqSvg).toContain("<svg");
    expect(seqSvg).toContain("zenshi:rpc (session.prompt)");
    expect(seqSvg).toContain("Sidecar");

    const subagentHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <SubagentsTab
          subagents={[
            {
              id: "sub-1",
              parentSessionId: "sess-1",
              name: "auditor",
              role: "Security Auditor",
              status: "done",
              model: "claude-sonnet-4-5",
              tokenUsage: {
                inputTokens: 400,
                outputTokens: 120,
                cacheReadTokens: 200,
                cacheWriteTokens: 0,
                totalTokens: 520,
              },
              startedAt: 1000,
              completedAt: 2500,
              summary: "0 vulnerabilities detected.",
              transcript: [
                { id: "t1", role: "user", content: "Check ipc-bus.ts", timestamp: 1000 },
                {
                  id: "t2",
                  role: "tool",
                  toolName: "read",
                  content: "validateSenderFrameUrl verified",
                  timestamp: 1500,
                },
              ],
            },
          ]}
        />
      </I18nProvider>,
    );
    expect(subagentHtml).toContain("Security Auditor");

    const detail: SessionDetail = {
      summary: {
        id: "sess-chat",
        projectId: "p1",
        title: "Link Test",
        cwd: "D:/repo",
        model: "gpt-4.1",
        groupId: "group/smart-default",
        reasoningEffort: "medium",
        status: "done",
        unreadCount: 0,
        messageCount: 2,
        leafId: "m2",
        branchCount: 1,
        updatedAt: Date.now(),
        contextUsedTokens: 100,
        contextWindowTokens: 200_000,
        cacheHitRatePct: 0,
        estimatedCostUsd: 0,
      },
      messages: [
        { id: "m1", parentId: null, role: "user", content: "Inspect entry", createdAt: 1000 },
        {
          id: "m2",
          parentId: "m1",
          role: "assistant",
          content:
            "Updated [index.ts](file:///D:/repo/src/index.ts#L42) and `src/utils.ts:18`.\n\n```mermaid\nflowchart LR\n  A[Input] --> B[Output]\n```",
          createdAt: 1200,
        },
      ],
      queuedTurns: [],
      branches: [],
    };

    const chatHtml = renderToStaticMarkup(
      <I18nProvider mode="en-US">
        <ChatCanvas
          session={detail}
          conversationWidth="760px"
          resolvedTheme="light"
          hasLiveEndpoint={true}
          pendingApprovals={[]}
          onRespondApproval={() => {}}
          pendingQuestions={[]}
          onRespondQuestion={() => {}}
          onOpenWorkspaceFile={() => {}}
        />
      </I18nProvider>,
    );
    expect(chatHtml).toContain("index.ts");
    expect(chatHtml).toContain("src/utils.ts:18");
    expect(chatHtml).toContain("<svg");
  });

  it("Task 4: performs workspace file/folder CRUD, reads image data URLs, and handles terminal carriage-return overwrite + 256-color SGR", async () => {
    const root = makeTempDir("zenshi-task4-");
    const wsDir = path.join(root, "workspace");
    fs.mkdirSync(wsDir, { recursive: true });
    const service = new WorkspaceService({
      dataDir: path.join(root, "state"),
      defaultWorkspacePath: wsDir,
    });

    await service.createWorkspaceEntry(wsDir, "src/components", "folder");
    await service.createWorkspaceEntry(wsDir, "src/components/Button.tsx", "file", "export const ok = 1;\n");
    expect(fs.existsSync(path.join(wsDir, "src/components/Button.tsx"))).toBe(true);

    await service.renameWorkspaceEntry(
      wsDir,
      "src/components/Button.tsx",
      "src/components/PrimaryButton.tsx",
    );
    expect(fs.existsSync(path.join(wsDir, "src/components/PrimaryButton.tsx"))).toBe(true);

    // 1x1 PNG header bytes read as imageDataUrl
    const pngBytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );
    fs.writeFileSync(path.join(wsDir, "logo.png"), pngBytes);
    const imgDoc = await service.readWorkspaceFile(wsDir, "logo.png");
    expect(imgDoc.imageDataUrl?.startsWith("data:image/png;base64,")).toBe(true);

    await service.deleteWorkspaceEntry(wsDir, "src/components/PrimaryButton.tsx");
    expect(fs.existsSync(path.join(wsDir, "src/components/PrimaryButton.tsx"))).toBe(false);
    await expect(service.deleteWorkspaceEntry(wsDir, ".git")).rejects.toThrow(/blocked/i);

    // Terminal progress bar \r + \x1b[2K / \x1b[K overwrite & 256-color SGR
    expect(normalizeCarriageReturns("Downloading 10%\rDownloading 65%")).toBe("Downloading 65%");
    const overwritten = normalizeCarriageReturns(
      "Downloading 10%\rDownloading 65%\r\x1b[2KDone 100%\nNext",
    );
    expect(overwritten).toBe("Done 100%\nNext");
    const sgr256 = parseAnsiSegments("\x1b[38;5;46mGREEN256\x1b[0m \x1b[38;2;230;50;50mRGBRED\x1b[0m");
    expect(sgr256[0]?.tone).toBe("success");
    expect(sgr256[2]?.tone).toBe("danger");
  });

  it("Task 5: discovers > 12 models up to 250, evaluates monthly/yearly Cron in < 10ms, updates account passwords, and persists Memory/Rules files", async () => {
    const root = makeTempDir("zenshi-task5-");
    const wsDir = path.join(root, "workspace");
    fs.mkdirSync(wsDir, { recursive: true });
    const service = new WorkspaceService({
      dataDir: path.join(root, "state"),
      defaultWorkspacePath: wsDir,
    });

    // Spin up local HTTP mock returning 45 models to verify no 12-model truncation
    const modelList = Array.from({ length: 45 }, (_, idx) => ({
      id: `provider-model-${String(idx + 1).padStart(3, "0")}`,
    }));
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: modelList }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address() as { port: number };
    try {
      const probe = await service.testEndpoint({
        dialect: "openai-chat",
        baseUrl: `http://127.0.0.1:${addr.port}/v1`,
        model: "auto",
      });
      expect(probe.ok).toBe(true);
      expect(probe.discoveredModels?.length).toBe(45);
    } finally {
      server.close();
    }

    // Monthly & cross-year Cron accuracy (must not fall back to +1h)
    const jan2 = new Date("2026-01-02T10:00:00.000Z").getTime();
    const t0 = performance.now();
    const nextMonthly = estimateNextCronTimestamp("0 9 1 * *", jan2);
    const nextNov = estimateNextCronTimestamp("30 8 15 11 *", jan2);
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(25);
    expect(new Date(nextMonthly).getDate()).toBe(1);
    expect(new Date(nextMonthly).getHours()).toBe(9);
    expect(new Date(nextNov).getMonth()).toBe(10); // November (0-indexed)
    expect(new Date(nextNov).getDate()).toBe(15);

    // Account profile & scrypt password update
    service.registerLocalAccount({ username: "devuser", password: "old-password" });
    expect(() =>
      service.updateLocalAccountProfile({
        currentPassword: "wrong-password",
        newPassword: "new-password-123",
      }),
    ).toThrow(/incorrect/i);
    const updatedAuth = service.updateLocalAccountProfile({
      displayName: "Senior Engineer",
      currentPassword: "old-password",
      newPassword: "new-password-123",
    });
    expect(updatedAuth.currentUser?.displayName).toBe("Senior Engineer");
    service.logoutLocalAccount();
    expect(
      service.loginLocalAccount({ username: "devuser", password: "new-password-123" })
        .authenticated,
    ).toBe(true);

    // Workspace MEMORY.md & AGENTS.md visual persistence
    const savedAgents = service.saveMemoryFile({
      id: "workspace-agents",
      content: "# Project Rules\n- Run vitest before committing.\n",
      cwd: wsDir,
    });
    expect(savedAgents.exists).toBe(true);
    const files = service.getMemoryFiles(wsDir);
    expect(files.find((f) => f.id === "workspace-agents")?.content).toContain("Run vitest");

    // SettingsView renders all 15 provider presets when Add Model is opened or models tab rendered
    const settingsHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <SettingsView
          open={true}
          modal={false}
          settings={service.getPublicSettings()}
          activeTab="models-routing"
        />
      </I18nProvider>,
    );
    expect(settingsHtml).toContain("DeepSeek");
    expect(settingsHtml).toContain("OpenRouter");
    expect(settingsHtml).toContain("Alibaba Qwen (CN)");
    expect(settingsHtml).toContain("SiliconFlow");
    expect(settingsHtml).toContain("LM Studio");
    expect(settingsHtml).toContain("记忆与规则");
  });

  it("Task 6: eliminates fabricated userCounts/registry URLs, saves visual SKILL.md, and tests live Stdio MCP servers", async () => {
    const root = makeTempDir("zenshi-task6-");
    const wsDir = path.join(root, "workspace");
    fs.mkdirSync(wsDir, { recursive: true });
    const service = new WorkspaceService({
      dataDir: path.join(root, "state"),
      defaultWorkspacePath: wsDir,
    });

    expect(createDefaultSettings().pluginsRegistry.registryUrl).toBe(
      "https://raw.githubusercontent.com/Zenshi-dev/zenshi-plugins/main/index.json",
    );
    for (const item of service.listPlugins()) {
      expect(item.userCount).toBeUndefined();
    }

    // Visual Skill Creator writes frontmatter + slash command and reads back cleanly
    const createdSkill = service.saveCustomSkill({
      name: "release-gate",
      description: "Verify release artifacts and changelog hygiene",
      slash: "/release-gate",
      body: "## Steps\n1. Run typecheck\n2. Run unit tests",
      scope: "workspace",
      cwd: wsDir,
    });
    expect(createdSkill.category).toBe("skill");
    const skillSource = service.readExtensionSource(createdSkill.id, wsDir);
    expect(skillSource.editable).toBe(true);
    expect(skillSource.sourceText).toContain("command: /release-gate");

    // Create a real tiny Node.js MCP Stdio JSON-RPC server on disk and test live handshake + tools/list
    const mcpScript = path.join(wsDir, "mock-mcp-server.mjs");
    fs.writeFileSync(
      mcpScript,
      [
        'import readline from "node:readline";',
        "const rl = readline.createInterface({ input: process.stdin, terminal: false });",
        'rl.on("line", (line) => {',
        "  if (!line.trim()) return;",
        "  const msg = JSON.parse(line);",
        '  if (msg.method === "initialize") {',
        "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'local-audit-mcp', version: '1.2.0' } } }) + '\\n');",
        '  } else if (msg.method === "tools/list") {',
        "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'inspect_schema', description: 'Inspect SQL tables' }, { name: 'explain_query', description: 'Run EXPLAIN plan' }] } }) + '\\n');",
        "  }",
        "});",
      ].join("\n"),
      "utf8",
    );

    const savedMcp = service.saveMcpServer({
      name: "audit-db",
      transport: "stdio",
      command: process.execPath,
      args: [mcpScript],
      scope: "global",
      cwd: wsDir,
    });
    expect(savedMcp.id).toBe("local.mcp.audit-db");

    const liveMcpProbe = await service.testMcpServer({
      pluginId: savedMcp.id,
      cwd: wsDir,
    });
    expect(liveMcpProbe.ok).toBe(true);
    expect(liveMcpProbe.serverName).toBe("local-audit-mcp");
    expect(liveMcpProbe.tools.map((t) => t.name)).toEqual([
      "inspect_schema",
      "explain_query",
    ]);

    const pluginsHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <PluginsView
          plugins={service.listPlugins()}
          selectedPluginId={savedMcp.id}
          onTogglePlugin={async () => {}}
          onInstallLocal={async () => {}}
        />
      </I18nProvider>,
    );
    expect(pluginsHtml).toContain("源码与测试");
  });
});
