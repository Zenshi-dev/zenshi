import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_MARKETPLACE_MIRROR_URL,
  DEFAULT_MARKETPLACE_REGISTRY_URL,
  DEFAULT_TAGGED_CATALOG_MIRROR_URL,
  DEFAULT_TAGGED_CATALOG_URL,
  fetchCuratedMarketplaceIndex,
  fetchGitHubTopicPlugins,
  fetchPrebuiltTaggedCatalog,
} from "../src/main/plugin-marketplace-service.js";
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
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("Not Found", { status: 404 }))
      .mockResolvedValueOnce(new Response("Not Found", { status: 404 }))
      .mockResolvedValueOnce(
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
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(String(fetchSpy.mock.calls[0]?.[0])).toBe(DEFAULT_TAGGED_CATALOG_URL);
    expect(String(fetchSpy.mock.calls[1]?.[0])).toBe(DEFAULT_TAGGED_CATALOG_MIRROR_URL);
    expect(String(fetchSpy.mock.calls[2]?.[0])).toContain("per_page=50");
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

    // Simulate offline/rate-limit failure: falls back cleanly to cached disk results with error warning
    fetchSpy
      .mockRejectedValueOnce(new Error("catalog offline"))
      .mockRejectedValueOnce(new Error("mirror offline"))
      .mockRejectedValueOnce(new Error("offline"));
    const cached = await svc.discoverCommunityTopicPlugins("zenshi-plugin");
    expect(cached.fromCache).toBe(true);
    expect(cached.discoveredCount).toBe(1);
    expect(cached.error).toContain("offline");
  });

  it("parses valid pre-built tagged.json catalog without hitting GitHub search API", async () => {
    const freshTimestamp = new Date().toISOString();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          version: 1,
          generated: freshTimestamp,
          plugins: [
            {
              installSpec: "acme/zenshi-fast-mcp",
              description: "Fast MCP bridge for local docs",
              stars: 128,
              topics: ["zenshi-plugin", "mcp"],
            },
            {
              installSpec: "invalid-spec-no-slash",
              description: "Should be skipped",
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const res = await fetchGitHubTopicPlugins("zenshi-plugin");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0]?.[0])).toBe(DEFAULT_TAGGED_CATALOG_URL);
    expect(res.topic).toBe("zenshi-plugin");
    expect(res.updatedAt).toBe(freshTimestamp);
    expect(res.plugins).toHaveLength(1);
    expect(res.plugins[0]).toMatchObject({
      id: "gh-topic.acme.zenshi-fast-mcp",
      name: "zenshi-fast-mcp",
      category: "mcp",
      shelf: "community",
      stars: 128,
      installSpec: { sourceKind: "github", spec: "acme/zenshi-fast-mcp" },
      installSource: "github-topic",
    });
  });

  it("falls back to live GitHub search API when tagged.json generated timestamp is stale", async () => {
    const staleTimestamp = new Date(Date.now() - 72 * 3600 * 1000).toISOString();
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            version: 1,
            generated: staleTimestamp,
            plugins: [{ installSpec: "acme/stale-plugin" }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );

    await expect(fetchPrebuiltTaggedCatalog(DEFAULT_TAGGED_CATALOG_URL)).rejects.toThrow(/stale/i);

    fetchSpy
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            version: 1,
            generated: staleTimestamp,
            plugins: [{ installSpec: "acme/stale-plugin" }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            version: 1,
            generated: staleTimestamp,
            plugins: [{ installSpec: "acme/stale-plugin" }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            items: [
              {
                full_name: "acme/fresh-live-plugin",
                name: "fresh-live-plugin",
                description: "Fresh from live search",
                html_url: "https://github.com/acme/fresh-live-plugin",
                stargazers_count: 15,
                topics: ["zenshi-plugin"],
                owner: { login: "acme" },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );

    const res = await fetchGitHubTopicPlugins("zenshi-plugin");
    expect(res.plugins).toHaveLength(1);
    expect(res.plugins[0]?.id).toBe("gh-topic.acme.fresh-live-plugin");
  });

  it("propagates clear rate-limit error on GitHub 403/429 responses", async () => {
    const resetEpoch = Math.floor((Date.now() + 1800 * 1000) / 1000);
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("Not Found", { status: 404 }))
      .mockResolvedValueOnce(new Response("Not Found", { status: 404 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
          status: 403,
          headers: {
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": String(resetEpoch),
          },
        }),
      );

    await expect(fetchGitHubTopicPlugins("zenshi-plugin")).rejects.toThrow(/rate limit/i);

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("Not Found", { status: 404 }))
      .mockResolvedValueOnce(new Response("Not Found", { status: 404 }))
      .mockResolvedValueOnce(
        new Response("Too Many Requests", {
          status: 429,
          headers: { "retry-after": "60" },
        }),
      );

    await expect(fetchGitHubTopicPlugins("zenshi-plugin")).rejects.toThrow(/retry after 60s/i);
  });

  it("uses injected marketplaceFetch and falls back to jsDelivr mirror for index and tagged catalog", async () => {
    const freshTimestamp = new Date().toISOString();
    const customFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === DEFAULT_MARKETPLACE_REGISTRY_URL) {
        throw new Error("primary blocked");
      }
      if (url === DEFAULT_MARKETPLACE_MIRROR_URL) {
        return new Response(
          JSON.stringify({
            schemaVersion: 1,
            updatedAt: freshTimestamp,
            plugins: [
              {
                id: "mirror-demo",
                name: "Mirror Demo",
                version: "1.0.0",
                description: "Loaded via mirror",
                category: "plugin",
                shelf: "productivity",
                author: "zenshi",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === DEFAULT_TAGGED_CATALOG_URL) {
        throw new Error("tagged primary blocked");
      }
      if (url === DEFAULT_TAGGED_CATALOG_MIRROR_URL) {
        return new Response(
          JSON.stringify({
            version: 1,
            generated: freshTimestamp,
            plugins: [{ installSpec: "acme/mirror-topic-plugin", stars: 9 }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const curated = await fetchCuratedMarketplaceIndex(DEFAULT_MARKETPLACE_REGISTRY_URL, customFetch);
    expect(curated.plugins.map((p) => p.id)).toEqual(["mirror-demo"]);

    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-mirror-data-"));
    const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-mirror-ws-"));
    tmpDirs.push(dataDir, wsDir);

    const svc = new WorkspaceService({
      dataDir,
      defaultWorkspacePath: wsDir,
      marketplaceFetch: customFetch,
    });
    const synced = await svc.syncMarketplaceRegistry(undefined, { includeCommunity: true });
    expect(synced.fromCache).toBe(false);
    expect(synced.syncedCount).toBe(1);
    expect(synced.discoveredCount).toBe(1);
    expect(synced.plugins.some((p) => p.id === "mirror-demo")).toBe(true);
    expect(synced.plugins.some((p) => p.id === "gh-topic.acme.mirror-topic-plugin")).toBe(true);
  });

  it("propagates error when syncMarketplaceRegistry falls back to cached data", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-cache-err-data-"));
    const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-cache-err-ws-"));
    tmpDirs.push(dataDir, wsDir);

    let failAll = false;
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      if (failAll) throw new Error("proxy handshake timeout");
      const url = String(input);
      if (url === DEFAULT_MARKETPLACE_REGISTRY_URL) {
        return new Response(
          JSON.stringify({
            schemaVersion: 1,
            updatedAt: new Date().toISOString(),
            plugins: [
              {
                id: "cached-one",
                name: "Cached One",
                version: "1.0.0",
                description: "Cached plugin",
                category: "plugin",
                author: "zenshi",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof fetch;

    const svc = new WorkspaceService({
      dataDir,
      defaultWorkspacePath: wsDir,
      marketplaceFetch: mockFetch,
    });
    const first = await svc.syncMarketplaceRegistry(undefined, { includeCommunity: false });
    expect(first.fromCache).toBe(false);
    expect(first.syncedCount).toBe(1);

    failAll = true;
    const fallback = await svc.syncMarketplaceRegistry(undefined, { includeCommunity: false });
    expect(fallback.fromCache).toBe(true);
    expect(fallback.syncedCount).toBe(1);
    expect(fallback.error).toContain("proxy handshake timeout");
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
