import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: {
    setName: vi.fn(),
    setPath: vi.fn(),
    setAppUserModelId: vi.fn(),
    disableHardwareAcceleration: vi.fn(),
    getPath: vi.fn(() => tmpdir()),
    commandLine: { appendSwitch: vi.fn() },
    requestSingleInstanceLock: vi.fn(() => false),
    quit: vi.fn(),
    on: vi.fn(),
    whenReady: vi.fn(() => new Promise(() => {})),
  },
  BrowserWindow: vi.fn(),
  clipboard: {},
  dialog: {},
  globalShortcut: {},
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  Menu: {},
  MenuItem: {},
  nativeImage: {},
  nativeTheme: { on: vi.fn() },
  net: {},
  Notification: {},
  powerSaveBlocker: { isStarted: vi.fn(() => false), stop: vi.fn() },
  protocol: { registerSchemesAsPrivileged: vi.fn() },
  safeStorage: { isEncryptionAvailable: vi.fn(() => false) },
  screen: {},
  session: {},
  shell: {},
  Tray: vi.fn(),
  WebContentsView: vi.fn(),
}));

import { inferArtifactKindFromPath } from "../src/main/index.js";
import {
  createDefaultSettings,
  WorkspaceService,
} from "../src/main/workspace-service.js";
import { CommandPalette } from "../src/renderer/components/command-palette/CommandPalette.js";
import { McpSettingsTab } from "../src/renderer/components/settings/McpSettingsTab.js";
import { SettingsView } from "../src/renderer/components/settings/SettingsView.js";
import { PluginsView } from "../src/renderer/components/sidebar/PluginsView.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import type {
  PluginCatalogItem,
  PluginMascotContract,
  ProjectWorkspace,
} from "../src/shared/contracts.js";

describe("Issues #57, #60, #61, #62, #63 & #65-7 regressions", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("#57: inferArtifactKindFromPath classifies deliverables and excludes noise directories", () => {
    // Primary rendered kinds
    expect(inferArtifactKindFromPath("/workspace/report.html")).toBe("html");
    expect(inferArtifactKindFromPath("/workspace/preview.htm")).toBe("html");
    expect(inferArtifactKindFromPath("/workspace/README.md")).toBe("markdown");
    expect(inferArtifactKindFromPath("/workspace/notes.markdown")).toBe("markdown");
    expect(inferArtifactKindFromPath("/workspace/arch.mmd")).toBe("mermaid");
    expect(inferArtifactKindFromPath("/workspace/flow.mermaid")).toBe("mermaid");
    expect(inferArtifactKindFromPath("/workspace/fix.diff")).toBe("diff");
    expect(inferArtifactKindFromPath("/workspace/change.patch")).toBe("diff");

    // Comprehensive code / data / config / asset deliverables -> "code"
    for (const file of [
      "src/app.ts",
      "src/App.tsx",
      "scripts/run.py",
      "crates/core/src/lib.rs",
      "cmd/main.go",
      "config/settings.json",
      "deploy/pipeline.yaml",
      "docs/diagram.svg",
      "data/export.csv",
      "assets/chart.png",
      "reports/summary.pdf",
      "reports/brief.docx",
      "reports/metrics.xlsx",
      "reports/deck.pptx",
    ]) {
      expect(inferArtifactKindFromPath(`/workspace/${file}`)).toBe("code");
    }

    // Noise directories must be excluded
    for (const noisyPath of [
      "/workspace/node_modules/pkg/index.ts",
      "/workspace/.git/COMMIT_EDITMSG.md",
      "/workspace/.jj/repo/state.json",
      "/workspace/scratch/temp.py",
      "/workspace/.system_generated/log.json",
      "/workspace/.tempmediaStorage/frame.png",
      "/workspace/browser_sandbox/page.html",
      "/workspace/computer_sandbox/shot.png",
      "/workspace/dist/bundle.js",
      "/workspace/out/index.html",
      "/workspace/.next/server.js",
      "/workspace/build/output.css",
      "/workspace/target/debug/out.rs",
      "/workspace/__pycache__/mod.py",
      "C:\\Repo\\node_modules\\lib\\index.js",
    ]) {
      expect(inferArtifactKindFromPath(noisyPath)).toBeNull();
    }

    // Unknown binary / temp extension
    expect(inferArtifactKindFromPath("/workspace/archive.bin")).toBeNull();

    // Verify maybePromoteArtifact supports extended write/edit tools & per-session retention
    const mainSrc = readFileSync(
      resolve(__dirname, "../src/main/index.ts"),
      "utf8",
    );
    expect(mainSrc).toContain('"file_write"');
    expect(mainSrc).toContain('"write_file"');
    expect(mainSrc).toContain('"edit_file"');
    expect(mainSrc).toContain('"apply_patch"');
    expect(mainSrc).toContain('args["file_path"]');
    expect(mainSrc).toContain('args["filePath"]');
    expect(mainSrc).toContain("MAX_ARTIFACTS_PER_SESSION = 60");
    expect(mainSrc).toContain("MAX_ARTIFACTS_TOTAL = 400");
  });

  it("#60: testMcpServer uses HTTP protocolVersion 2025-03-26 and parses multi-line SSE data payloads", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "zenshi-mcp-probe-"));
    const capturedBodies: string[] = [];
    const capturedHeaders: Record<string, string>[] = [];

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const bodyStr = typeof init?.body === "string" ? init.body : "";
      capturedBodies.push(bodyStr);
      capturedHeaders.push((init?.headers ?? {}) as Record<string, string>);
      const parsed = bodyStr ? (JSON.parse(bodyStr) as { method?: string }) : {};

      if (parsed.method === "initialize") {
        // Multi-line SSE data payload
        const sseBody = [
          "event: message",
          'data: {"jsonrpc":"2.0","id":1,',
          'data: "result":{"protocolVersion":"2025-03-26","serverInfo":{"name":"local-hub","version":"1.2.0"}}}',
          "",
          "",
        ].join("\n");
        return new Response(sseBody, {
          status: 200,
          headers: {
            "content-type": "text/event-stream",
            "mcp-session-id": "sess-xyz",
          },
        });
      }
      if (parsed.method === "notifications/initialized") {
        return new Response("", { status: 202 });
      }
      if (parsed.method === "tools/list") {
        const sseTools = [
          "event: message",
          'data: {"jsonrpc":"2.0","id":2,"result":{"tools":[',
          'data: {"name":"hub_search","description":"Search hub index"},',
          'data: {"name":"hub_status","description":"Check hub health"}',
          "data: ]}}",
          "",
          "",
        ].join("\n");
        return new Response(sseTools, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      return new Response("{}", { status: 200 });
    });

    try {
      const svc = new WorkspaceService({ dataDir: tmpDir });
      const res = await svc.testMcpServer({
        name: "local-hub",
        transport: "http",
        url: "http://127.0.0.1:3425/mcp/hub",
      });
      expect(fetchSpy).toHaveBeenCalled();
      expect(res.ok).toBe(true);
      expect(res.serverName).toBe("local-hub");
      expect(res.tools.map((t) => t.name)).toEqual(["hub_search", "hub_status"]);

      const initPayload = JSON.parse(capturedBodies[0]!) as {
        params?: { protocolVersion?: string };
      };
      expect(initPayload.params?.protocolVersion).toBe("2025-03-26");
      expect(capturedHeaders[0]?.["Accept"]).toBe("application/json, text/event-stream");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("#60: renders dedicated MCP Servers settings tab, nav entry, and PluginsView shortcut", () => {
    const settings = createDefaultSettings();
    const sampleServers: PluginCatalogItem[] = [
      {
        id: "local.mcp.local-hub",
        name: "MCP: local-hub",
        version: "1.0.0",
        description: "Streamable HTTP MCP (http://127.0.0.1:3425/mcp/hub)",
        category: "mcp",
        hasAuxPanel: true,
        author: "local",
        installed: true,
        enabled: true,
        verifiedSignature: false,
        source: "local",
        path: "C:\\Users\\demo\\.zenshi\\extensions\\mcp.json",
      },
      {
        id: "local.mcp.repo-fs",
        name: "MCP: repo-fs",
        version: "1.0.0",
        description: "Stdio MCP (npx)",
        category: "mcp",
        hasAuxPanel: true,
        author: "workspace",
        installed: true,
        enabled: false,
        verifiedSignature: false,
        source: "local",
        path: "D:\\Workspace\\Demo\\.zenshi\\mcp.json",
      },
    ];

    const settingsHtml = renderToStaticMarkup(
      <I18nProvider mode="en">
        <SettingsView
          open={true}
          modal={false}
          settings={settings}
          plugins={sampleServers}
          activeTab="mcp-servers"
        />
      </I18nProvider>,
    );

    // Nav entry exists right after Skills
    const skillsNavIdx = settingsHtml.indexOf("Skills");
    const mcpNavIdx = settingsHtml.indexOf("MCP Servers");
    expect(skillsNavIdx).toBeGreaterThan(-1);
    expect(mcpNavIdx).toBeGreaterThan(skillsNavIdx);

    // Dedicated MCP tab content
    expect(settingsHtml).toContain('data-testid="settings-mcp-servers-panel"');
    expect(settingsHtml).toContain('data-testid="mcp-open-json-btn"');
    expect(settingsHtml).toContain('data-testid="mcp-add-server-btn"');
    expect(settingsHtml).toContain('data-testid="mcp-permissions-link-btn"');
    expect(settingsHtml).toContain("local-hub");
    expect(settingsHtml).toContain("repo-fs");
    expect(settingsHtml).toContain("http://127.0.0.1:3425/mcp/hub");
    expect(settingsHtml).toContain("Global");
    expect(settingsHtml).toContain("Project");

    // Direct McpSettingsTab render check in zh-CN
    const zhTabHtml = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <McpSettingsTab initialServers={sampleServers} />
      </I18nProvider>,
    );
    expect(zhTabHtml).toContain("MCP 服务器");
    expect(zhTabHtml).toContain("打开 mcp.json");
    expect(zhTabHtml).toContain("添加服务器");

    // PluginsView Section 4 shortcut button
    const pluginsHtml = renderToStaticMarkup(
      <I18nProvider mode="en">
        <PluginsView
          plugins={sampleServers}
          activeTopTab="installed"
          onTogglePlugin={async () => {}}
          onInstallLocal={async () => {}}
          onOpenMcpSettings={() => {}}
        />
      </I18nProvider>,
    );
    expect(pluginsHtml).toContain('data-testid="plugins-open-mcp-settings-btn"');
    expect(pluginsHtml).toContain("Manage in Settings → MCP Servers");
  });

  it("#61: Memory & Rules tab renders workspace switcher when projects exist", () => {
    const settings = createDefaultSettings();
    const projects: ProjectWorkspace[] = [
      {
        id: "proj-alpha",
        name: "Alpha App",
        path: "D:\\Workspaces\\alpha",
        createdAt: 1,
        updatedAt: 2,
      },
      {
        id: "proj-beta",
        name: "Beta Service",
        path: "D:\\Workspaces\\beta",
        createdAt: 3,
        updatedAt: 4,
      },
    ];

    const withProjectsHtml = renderToStaticMarkup(
      <I18nProvider mode="en">
        <SettingsView
          open={true}
          modal={false}
          settings={settings}
          projects={projects}
          activeProjectId="proj-alpha"
          activeTab="memory-rules"
        />
      </I18nProvider>,
    );
    expect(withProjectsHtml).toContain('data-testid="memory-workspace-switcher"');
    expect(withProjectsHtml).toContain("Alpha App");
    expect(withProjectsHtml).toContain("Beta Service");

    const withoutProjectsHtml = renderToStaticMarkup(
      <I18nProvider mode="en">
        <SettingsView
          open={true}
          modal={false}
          settings={settings}
          projects={[]}
          activeTab="memory-rules"
        />
      </I18nProvider>,
    );
    expect(withoutProjectsHtml).not.toContain('data-testid="memory-workspace-switcher"');
  });

  it("#62: Settings modal focus-trap effect uses onCloseRef and omits onClose from deps", () => {
    const src = readFileSync(
      resolve(__dirname, "../src/renderer/components/settings/SettingsView.tsx"),
      "utf8",
    );
    expect(src).toContain("const onCloseRef = useRef(onClose);");
    expect(src).toContain("onCloseRef.current = onClose;");
    expect(src).toContain("onCloseRef.current?.();");
    expect(src).toContain("}, [open, modal]);");
    expect(src).not.toContain("}, [open, modal, onClose]);");
  });

  it("#63: CommandPalette locks fixed width and prevents filter bar / count clipping", () => {
    const html = renderToStaticMarkup(
      <I18nProvider mode="en">
        <CommandPalette
          open={true}
          onClose={() => {}}
          sessions={[]}
          projects={[]}
          slashCommands={[]}
          onNewConversation={() => {}}
          onSelectSession={() => {}}
          onSelectProject={() => {}}
          onOpenSettings={() => {}}
          onOpenAuxTab={() => {}}
        />
      </I18nProvider>,
    );

    expect(html).toContain('data-testid="command-palette"');
    expect(html).toContain("w-[640px] max-w-[calc(100vw-32px)]");
    expect(html).toContain('data-testid="command-palette-filter-bar"');
    expect(html).toContain('data-testid="command-palette-filter-tabs"');
    expect(html).toContain("min-w-0 flex-1 items-center gap-1 overflow-x-auto");
    expect(html).toContain('data-testid="command-palette-result-count"');
    expect(html).toContain("shrink-0 pl-2 font-mono text-[11px] tabular-nums");
  });

  it("#65 Item 7: Appearance settings renders registered plugin mascots alongside built-in styles", () => {
    const settings = createDefaultSettings();
    const pluginMascots: PluginMascotContract[] = [
      {
        id: "pixel-fox",
        pluginId: "community.mascot-pack",
        name: "Pixel Fox",
        description: "Compact retro companion",
        poses: { idle: { frames: ["frame-1.png"], fps: 6, loop: true } },
      },
    ];

    const html = renderToStaticMarkup(
      <I18nProvider mode="en">
        <SettingsView
          open={true}
          modal={false}
          settings={settings}
          pluginMascots={pluginMascots}
          activeTab="appearance-shortcuts"
        />
      </I18nProvider>,
    );

    expect(html).toContain('data-testid="settings-plugin-mascots-list"');
    expect(html).toContain('data-testid="plugin-mascot-card-pixel-fox"');
    expect(html).toContain("Pixel Fox");
    expect(html).toContain("Compact retro companion");
  });
});
