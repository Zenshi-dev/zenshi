import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { WorkspaceService } from "../src/main/workspace-service.js";
import { CodeEditorTab } from "../src/renderer/components/aux-pane/CodeEditorTab.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "zenshi-editor-vault-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("WorkspaceService secret vault encryption & workspace file operations", () => {
  it("encrypts endpoint apiKey at rest, masks public settings, and decrypts in memory on reload", () => {
    const rootDir = makeTempDir("zenshi-vault-");
    const stateDir = path.join(rootDir, "zenshi-state");
    const workspaceDir = path.join(rootDir, "repo");
    fs.mkdirSync(workspaceDir, { recursive: true });

    const secretKey = "sk-live-secret-key-9876543210";
    const expectedMask = "sk-liv••••••3210";

    const service = new WorkspaceService({
      dataDir: stateDir,
      defaultWorkspacePath: workspaceDir,
    });

    const currentRouting = service.getSettings().routing;
    service.updateSettings({
      routing: {
        ...currentRouting,
        endpoints: [
          {
            id: "ep-vault-test",
            label: "Vault Test Endpoint",
            dialect: "openai-chat",
            baseUrl: "https://api.example.test",
            model: "demo-model",
            apiKey: secretKey,
            hasApiKey: true,
            tier: "flagship",
            billing: "payg",
            priority: 1,
            weight: 100,
            enabled: true,
            health: "healthy",
            quotaUsedPct: 0,
            costPer1kTokensUsd: 0.005,
          },
        ],
        groups: currentRouting.groups.map((g) => ({
          ...g,
          endpointIds: ["ep-vault-test"],
        })),
      },
    });

    // 1. Disk persistence must encrypt the key at rest and never store plaintext
    const settingsPath = path.join(stateDir, "settings.json");
    expect(fs.existsSync(settingsPath)).toBe(true);
    const rawDiskText = fs.readFileSync(settingsPath, "utf8");
    expect(rawDiskText).not.toContain(secretKey);
    expect(rawDiskText).toContain("enc:aes256gcm:");
    expect(rawDiskText).toContain(expectedMask);

    // 2. Public settings must expose hasApiKey + masked preview and never leak raw key
    const publicSettings = service.getPublicSettings();
    const publicEp = publicSettings.routing.endpoints.find((e) => e.id === "ep-vault-test");
    expect(publicEp).toBeDefined();
    expect(publicEp?.hasApiKey).toBe(true);
    expect(publicEp?.apiKeyMasked).toBe(expectedMask);
    expect(publicEp?.apiKey).not.toBe(secretKey);
    expect(JSON.stringify(publicSettings)).not.toContain(secretKey);
    expect(publicEp?.apiKey === undefined || publicEp?.apiKey === expectedMask).toBe(true);

    // 3. Internal getSettings() keeps the decrypted key in memory (both live and after cold reload)
    const internalEp = service.getSettings().routing.endpoints.find((e) => e.id === "ep-vault-test");
    expect(internalEp?.apiKey).toBe(secretKey);

    const reloaded = new WorkspaceService({
      dataDir: stateDir,
      defaultWorkspacePath: workspaceDir,
    });
    const reloadedEp = reloaded
      .getSettings()
      .routing.endpoints.find((e) => e.id === "ep-vault-test");
    expect(reloadedEp?.apiKey).toBe(secretKey);
    expect(reloadedEp?.hasApiKey).toBe(true);
    expect(reloadedEp?.apiKeyMasked).toBe(expectedMask);
  });

  it("supports listWorkspaceTree, readWorkspaceFile, and writeWorkspaceFile while blocking path traversal", async () => {
    const rootDir = makeTempDir("zenshi-ws-fs-");
    const stateDir = path.join(rootDir, "zenshi-state");
    const workspaceDir = path.join(rootDir, "project");
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.writeFileSync(path.join(rootDir, "outside.txt"), "top-secret-outside\n", "utf8");

    const service = new WorkspaceService({
      dataDir: stateDir,
      defaultWorkspacePath: workspaceDir,
    });

    const writeRes = await service.writeWorkspaceFile(
      workspaceDir,
      "src/app.ts",
      "export const version = 1;\n",
    );
    expect(writeRes.ok).toBe(true);
    expect(writeRes.bytesWritten).toBeGreaterThan(0);

    const rootEntries = await service.listWorkspaceTree(workspaceDir, "");
    expect(rootEntries).toEqual([
      { name: "src", relPath: "src", kind: "folder" },
    ]);

    const srcEntries = await service.listWorkspaceTree(workspaceDir, "src");
    expect(srcEntries).toEqual([
      { name: "app.ts", relPath: "src/app.ts", kind: "file" },
    ]);

    const readDoc = await service.readWorkspaceFile(workspaceDir, "src/app.ts");
    expect(readDoc.relPath).toBe("src/app.ts");
    expect(readDoc.content).toBe("export const version = 1;\n");
    expect(readDoc.isBinary).toBe(false);
    expect(readDoc.truncated).toBe(false);

    await expect(service.readWorkspaceFile(workspaceDir, "../outside.txt")).rejects.toThrow(
      /outside workspace root/i,
    );
    await expect(
      service.writeWorkspaceFile(workspaceDir, "../outside.txt", "pwned"),
    ).rejects.toThrow(/outside workspace root/i);
    await expect(service.listWorkspaceTree(workspaceDir, "..")).rejects.toThrow(
      /outside workspace root/i,
    );
  });
});

describe("CodeEditorTab SSR rendering", () => {
  it("renders cleanly inside I18nProvider mode=zh-CN with code-editor-tab testid", () => {
    const markup = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <CodeEditorTab cwd="." />
      </I18nProvider>,
    );

    expect(markup).toContain('data-testid="code-editor-tab"');
    expect(markup).toContain('data-testid="editor-toggle-tree"');
    expect(markup).toContain('data-testid="editor-file-tree"');
    expect(markup).toContain("筛选文件…");
    expect(markup).toContain("从左侧文件树选择文件，或按 Ctrl+P 快速打开");
  });
});
