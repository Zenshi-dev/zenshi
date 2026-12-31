import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceService } from "../src/main/workspace-service.js";

describe("GitHub topic discovery and smart plugin install", () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    for (const d of tmpDirs) {
      fs.rmSync(d, { recursive: true, force: true });
    }
    tmpDirs.length = 0;
  });

  it("discovers zenshi-plugin GitHub repos, caches offline, and infers category from topics", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-topic-data-"));
    const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-topic-ws-"));
    tmpDirs.push(dataDir, wsDir);

    const svc = new WorkspaceService({ dataDir, defaultWorkspacePath: wsDir });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          items: [
            {
              full_name: "acme/zenshi-demo-skill",
              name: "zenshi-demo-skill",
              description: "Reusable coding workflow skill",
              html_url: "https://github.com/acme/zenshi-demo-skill",
              homepage: "https://example.com/demo",
              stargazers_count: 42,
              topics: ["zenshi-plugin", "skill"],
              owner: { login: "acme" },
            },
            {
              full_name: "acme/archived-repo",
              name: "archived-repo",
              html_url: "https://github.com/acme/archived-repo",
              archived: true,
              owner: { login: "acme" },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const res = await svc.discoverCommunityTopicPlugins("zenshi-plugin");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(res.fromCache).toBe(false);
    expect(res.discoveredCount).toBe(1);
    const found = res.plugins.find((p) => p.id === "gh-topic.acme.zenshi-demo-skill");
    expect(found).toBeDefined();
    expect(found?.shelf).toBe("community");
    expect(found?.category).toBe("skill");
    expect(found?.stars).toBe(42);
    expect(found?.verifiedSignature).toBe(false);
    expect(found?.installSpec).toEqual({
      sourceKind: "github",
      spec: "acme/zenshi-demo-skill",
    });

    // Simulate offline/rate-limit failure: falls back cleanly to cached disk results
    fetchSpy.mockRejectedValueOnce(new Error("offline"));
    const cached = await svc.discoverCommunityTopicPlugins("zenshi-plugin");
    expect(cached.fromCache).toBe(true);
    expect(cached.discoveredCount).toBe(1);
  });

  it("auto-detects local paths and rejects untrusted remote specs cleanly", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-auto-data-"));
    const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-auto-ws-"));
    const skillDir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-auto-skill-"));
    tmpDirs.push(dataDir, wsDir, skillDir);
    fs.writeFileSync(
      path.join(skillDir, "SKILL.md"),
      "---\nname: auto-demo\ndescription: Auto local skill\n---\n\n# Demo\n",
      "utf8",
    );

    const svc = new WorkspaceService({ dataDir, defaultWorkspacePath: wsDir });
    const installed = await svc.installRemotePlugin({
      sourceKind: "auto",
      spec: skillDir,
    });
    expect(installed.installed).toBe(true);
    expect(installed.category).toBe("skill");

    await expect(
      svc.installRemotePlugin({
        sourceKind: "auto",
        spec: "github:acme/untrusted-ext",
        trusted: false,
      }),
    ).rejects.toThrow(/trust/i);
  });

  it("extracts custom SVG/emoji icons from local plugin manifests", () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-icon-data-"));
    const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-icon-ws-"));
    const pluginDir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-icon-plug-"));
    tmpDirs.push(dataDir, wsDir, pluginDir);

    fs.writeFileSync(
      path.join(pluginDir, "icon.svg"),
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>',
      "utf8",
    );
    fs.writeFileSync(
      path.join(pluginDir, "plugin.json"),
      JSON.stringify({ name: "icon-demo", version: "1.0.0", description: "Custom icon plugin" }),
      "utf8",
    );

    const svc = new WorkspaceService({ dataDir, defaultWorkspacePath: wsDir });
    const installed = svc.installLocalPlugin(pluginDir, "plugin");
    expect(installed.iconUrl).toMatch(/^data:image\/svg\+xml;base64,/);
  });
});
