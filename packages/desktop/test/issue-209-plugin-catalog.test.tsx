import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginCatalogItem, PluginSettingsPageContract } from "../src/shared/contracts.js";
import { WorkspaceService } from "../src/main/workspace-service.js";
import { fetchPrebuiltTaggedCatalog } from "../src/main/plugin-marketplace-service.js";
import { PluginsView, pluginSettingsEditorKey, pluginSettingsScope } from "../src/renderer/components/sidebar/PluginsView.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";

const command = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execFile: command, spawn: vi.fn() }));

const repo = "example/collection";
const repository = `https://github.com/${repo}`;
const topic: PluginCatalogItem = {
  id: "gh-topic.example.collection", name: "collection", version: "0.0.0", description: "Public listing",
  category: "plugin", shelf: "community", author: "example", installed: false, enabled: false, stars: 52,
  source: "registry", installSource: "github-topic", verifiedSignature: false, repository,
  installSpec: { sourceKind: "github", spec: repo },
};
const local: PluginCatalogItem = {
  id: "example.real", name: "Sample", description: "Installed copy", version: "2.1.0", author: "local",
  category: "plugin", source: "local", installed: true, enabled: true, verifiedSignature: false, repository,
};
const fromTopic = { ...topic.installSpec!, kind: "plugin", trusted: true, catalogId: topic.id } as const;
let root: string;
let project: string;
let dataDir: string;
const write = (file: string, data: unknown) => fs.writeFileSync(path.join(dataDir, file), JSON.stringify(data));
const open = () => new WorkspaceService({ dataDir, defaultWorkspacePath: project, marketplaceFetch: async () => {
  throw new Error("Offline");
} });
const rows = (service: WorkspaceService, cwd = project) => service.listPlugins(cwd).filter((item) =>
  item.id.startsWith("example.") || item.id.startsWith("gh-topic."));

function manifest(dir: string, id = local.id, source = repository) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify({
    id, name: local.name, version: local.version, description: local.description, repository: source,
    catalogId: topic.id, installSource: "github-topic", verifiedSignature: true,
  }));
}

function cloneFixture(populate: (dest: string) => void) {
  command.mockImplementation((bin: string, args: string[], _options: unknown, done: (error: null) => void) => {
    expect(bin).toBe("git");
    expect(args[0]).toBe("clone");
    populate(args.at(-1)!);
    done(null);
  });
}

function render(items: readonly PluginCatalogItem[], tab: "installed" | "browse", selectedPluginId?: string) {
  return renderToStaticMarkup(<I18nProvider mode="en-US">
    <PluginsView plugins={items} activeTopTab={tab} selectedPluginId={selectedPluginId}
      onTogglePlugin={async () => {}} onInstallLocal={async () => {}} onUninstallPlugin={async () => {}} />
  </I18nProvider>);
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "plugin-catalog-"));
  project = path.join(root, "project");
  dataDir = path.join(root, "data");
  fs.mkdirSync(project);
  fs.mkdirSync(dataDir);
  vi.spyOn(os, "homedir").mockReturnValue(root);
  write("topic-discovery-cache.json", { plugins: [topic] });
  cloneFixture((dest) => manifest(dest, local.id, "https://github.com/another/claim"));
});

afterEach(() => {
  command.mockReset();
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("#209 marketplace identity", () => {
  it("uses one installation for both tabs, toggles, workspace changes, cached refresh and reinstall", async () => {
    const service = open();
    const other = path.join(root, "other");
    fs.mkdirSync(other);
    expect(() => service.togglePlugin(topic.id, true)).toThrow(/install/i);
    const first = await service.installRemotePlugin(fromTopic);
    expect(first).toMatchObject({ id: local.id, version: local.version, source: "local", installSource: "github-topic",
      enabled: true, verifiedSignature: false, repository, stars: 52, installationId: expect.any(String) });
    expect(rows(service)).toEqual([first]);
    expect(rows(service, other)).toEqual([first]);
    for (const tab of ["browse", "installed"] as const) {
      const html = render(rows(service), tab);
      expect(html.match(/data-testid="customization-card"/g)).toHaveLength(1);
      expect(html).toContain("Community · Unreviewed");
      expect(html).toContain("v2.1.0");
      expect(html).not.toContain("v0.0.0");
      expect(html).toContain('aria-label="Toggle Sample"');
    }
    expect(render(rows(service), "installed", first.id)).toContain("<span>Remove</span>");
    expect(service.togglePlugin(first.id, false, other)).toMatchObject({ id: local.id, enabled: false });
    expect(JSON.parse(fs.readFileSync(path.join(dataDir, "plugins-state.json"), "utf8"))).toEqual({ [local.id]: false });
    const restarted = open();
    const refreshed = await restarted.discoverCommunityTopicPlugins();
    expect(refreshed.fromCache).toBe(true);
    expect(refreshed.plugins.filter((p) => p.repository === repository)).toEqual([{ ...first, enabled: false }]);
    expect(restarted.getDisabledPluginIds()).toContain(local.id);
    expect(restarted.getDisabledPluginIds()).not.toContain(topic.id);
    const replacement = await restarted.installRemotePlugin(fromTopic);
    expect(replacement.installationId).not.toBe(first.installationId);
    expect(replacement.enabled).toBe(false);
    expect(rows(restarted)).toEqual([replacement]);
    restarted.uninstallPlugin(local.id);
    expect(fs.existsSync(first.path!)).toBe(false);
    expect(rows(open())).toMatchObject([{ id: topic.id, installed: false, enabled: false }]);
    expect(render(rows(restarted), "browse")).toContain('aria-label="Install collection"');
    expect(render(rows(restarted), "installed")).not.toContain('data-testid="customization-card"');
    expect((await restarted.installRemotePlugin(fromTopic)).enabled).toBe(true);
    expect(rows(restarted)).toHaveLength(1);
  });

  it("keeps a legacy topic installable when its cache predates the install spec", async () => {
    const { installSpec: _spec, ...old } = topic;
    write("topic-discovery-cache.json", { plugins: [old] });
    const service = open();
    expect(rows(service)).toMatchObject([{ id: topic.id, installSpec: topic.installSpec, installed: false }]);
    const installed = await service.installRemotePlugin(fromTopic);
    service.uninstallPlugin(installed.id);
    expect(rows(open())).toMatchObject([{ id: topic.id, installSpec: topic.installSpec, installed: false }]);
  });

  it("ignores synthetic toggle state and only associates a unique legacy repository", () => {
    write("custom-plugins.json", [{ ...local, repository: `${repository.toUpperCase()}.git/` }]);
    write("plugins-state.json", { [topic.id]: true, [local.id]: false });
    const service = open();
    expect(rows(service)).toMatchObject([{ id: local.id, enabled: false, version: local.version,
      author: topic.author, installSource: "github-topic", verifiedSignature: false }]);
    service.uninstallPlugin(local.id);
    expect(rows(open())).toMatchObject([{ id: topic.id, installed: false, enabled: false }]);
    write("custom-plugins.json", [local, { ...local, id: "example.second" }]);
    expect(rows(open()).filter((item) => item.installed).map((item) => item.id)).toEqual([local.id, "example.second"]);
    expect(rows(open()).find((item) => item.id === topic.id)?.installed).toBe(false);
    write("custom-plugins.json", [local]);
    write("topic-discovery-cache.json", { plugins: [topic, { ...topic, id: "example.alternate" }] });
    expect(rows(open()).filter((item) => item.installed)).toEqual([local]);
  });

  it("keeps imports, workspace manifests, development links and unrelated same-name repositories separate", async () => {
    const service = open();
    const dir = path.join(root, "source");
    manifest(dir);
    manifest(path.join(project, ".zenshi", "plugins", "other"), "example.disk");
    service.installLocalPlugin(dir);
    expect(rows(service).find((item) => item.id === topic.id)?.installed).toBe(false);
    const dev = await service.installRemotePlugin({ sourceKind: "dev-link", spec: dir });
    expect(dev.developmentLink).toBe(true);
    expect(rows(open()).filter((item) => item.installed)).toHaveLength(2);
    expect(rows(open()).find((item) => item.id === topic.id)?.installed).toBe(false);
    service.uninstallPlugin(dev.id);
    expect(fs.existsSync(dir)).toBe(true);
    write("custom-plugins.json", [{ ...local, name: topic.name, repository: "https://github.com/other/collection" }]);
    expect(rows(open()).find((item) => item.id === topic.id)?.installed).toBe(false);
    write("custom-plugins.json", [{ ...local, path: dir, repository: undefined }]);
    expect(rows(open()).find((item) => item.id === topic.id)?.installed).toBe(false);
  });

  it("does not borrow another listing's review, provenance or repository when the catalog changes", async () => {
    const curated = { ...topic, id: "example.curated", verifiedSignature: true, shelf: "featured", version: "3.0.0" };
    write("marketplace-cache.json", { plugins: [curated] });
    const service = open();
    await service.installRemotePlugin(fromTopic);
    expect(rows(open()).find((item) => item.id === curated.id)).toMatchObject({ installed: false, verifiedSignature: true });
    expect(rows(open()).filter((item) => item.installed)).toMatchObject([
      { id: local.id, verifiedSignature: false, installSource: "github-topic" },
    ]);
    write("topic-discovery-cache.json", { plugins: [{ ...topic, installSpec: { sourceKind: "github", spec: "other/collection" } }] });
    expect(rows(open()).find((item) => item.id === topic.id)?.installed).toBe(false);
    service.uninstallPlugin(local.id);
    await service.installRemotePlugin({ ...fromTopic, catalogId: curated.id });
    expect(rows(open()).filter((item) => item.installed)).toMatchObject([
      { id: local.id, version: local.version, publishedVersion: "3.0.0", installSource: "curated", verifiedSignature: false },
    ]);
  });

  it("selects distinct manifests in the same bundle by ID, even with identical names", async () => {
    const a = { ...topic, id: "example.alpha" };
    const b = { ...topic, id: "example.beta" };
    write("marketplace-cache.json", { plugins: [a, b] });
    cloneFixture((dest) => {
      manifest(path.join(dest, "plugins", "a"), a.id);
      manifest(path.join(dest, "plugins", "b"), b.id);
    });
    const service = open();
    await expect(service.installRemotePlugin({ ...fromTopic, catalogId: b.id })).resolves.toMatchObject({ id: b.id });
    service.togglePlugin(b.id, false);
    await expect(service.installRemotePlugin({ ...fromTopic, catalogId: a.id })).resolves.toMatchObject({ id: a.id });
    const installed = rows(open()).filter((item) => item.installed);
    expect(installed).toMatchObject([{ id: a.id, enabled: true }, { id: b.id, enabled: false }]);
    expect(rows(open()).find((item) => item.id === topic.id)).toMatchObject({ installed: false, enabled: false });
    await expect(service.installRemotePlugin(fromTopic)).rejects.toThrow(/multiple plugins/i);
    service.uninstallPlugin(a.id);
    expect(rows(open()).filter((item) => item.installed)).toMatchObject([{ id: b.id, enabled: false }]);
  });

  it("keeps same-name installs from different GitHub repositories independent", async () => {
    const other = { ...topic, id: "gh-topic.other.collection", repository: "https://github.com/other/collection",
      installSpec: { sourceKind: "github", spec: "other/collection" } } as const;
    write("topic-discovery-cache.json", { plugins: [topic, other] });
    const service = open();
    await service.installRemotePlugin(fromTopic);
    service.togglePlugin(local.id, false);
    cloneFixture((dest) => manifest(dest, "example.other", other.repository));
    await service.installRemotePlugin({ ...fromTopic, catalogId: other.id, spec: other.installSpec.spec });
    expect(rows(open())).toMatchObject([
      { id: "example.other", name: local.name, repository: other.repository, enabled: true },
      { id: local.id, name: local.name, repository, enabled: false },
    ]);
    service.uninstallPlugin("example.other");
    expect(rows(open())).toMatchObject([
      { id: other.id, installed: false }, { id: local.id, installed: true, enabled: false },
    ]);
  });

  it("keeps an npm install separate from a topic even when the manifest declares its repository", async () => {
    const spec = "@example/collection@2.1.0";
    const entry = { ...topic, id: "example.package", installSpec: { sourceKind: "npm", spec } } as const;
    write("marketplace-cache.json", { plugins: [entry] });
    command.mockImplementation((bin: string, args: string[], _options: unknown, done: (error: null, result: object) => void) => {
      if (bin === "tar") manifest(args[args.indexOf("-C") + 1]!);
      else {
        expect(bin).toMatch(/^npm(?:\.cmd)?$/);
        expect(args).toContain("--ignore-scripts");
      }
      done(null, { stdout: "synthetic.tgz" });
    });
    await open().installRemotePlugin({ ...entry.installSpec, catalogId: entry.id, trusted: true });
    expect(rows(open()).filter((item) => item.installed)).toMatchObject([
      { id: local.id, packageName: spec, installSource: "curated", verifiedSignature: false },
    ]);
    expect(rows(open()).find((item) => item.id === topic.id)?.installed).toBe(false);
  });

  it("rejects stale, redirected and unconfirmed selections before any external work", async () => {
    const service = open();
    await expect(service.installRemotePlugin({ ...fromTopic, trusted: false })).rejects.toThrow(/trust/i);
    await expect(service.installRemotePlugin({ ...fromTopic, catalogId: "nonexistent" })).rejects.toThrow(/source changed/i);
    await expect(service.installRemotePlugin({ ...fromTopic, spec: "other/collection" })).rejects.toThrow(/source changed/i);
    await expect(service.installRemotePlugin({ ...fromTopic, kind: "skill" })).rejects.toThrow(/source changed/i);
    expect(command).not.toHaveBeenCalled();
    expect(rows(service)).toEqual([topic]);
  });

  it("uses only the downloaded topic's actual source and never its self-reported verification", async () => {
    const result = await fetchPrebuiltTaggedCatalog(undefined, undefined, async () => Response.json({
      version: 1, generated: new Date().toISOString(), plugins: [{
        installSpec: repo, verifiedSignature: true, repository: "https://github.com/other/collection",
      }],
    }));
    expect(result.plugins).toMatchObject([{ repository, verifiedSignature: false, installSource: "github-topic" }]);
  });
});

it("refreshes settings on a new install, project or schema and preserves the key on unrelated updates", () => {
  const item = { ...local, installationId: "first" };
  const page: PluginSettingsPageContract = { pluginId: item.id, id: "settings", title: "Settings", fields: [] };
  const key = (plugin = item, schema = page, cwd = project) => pluginSettingsEditorKey(pluginSettingsScope(plugin, cwd), schema);
  expect(key({ ...item, stars: 400 }, { ...page })).toBe(key());
  expect(key({ ...item, installationId: "second" })).not.toBe(key());
  expect(key(item, page, "other-project")).not.toBe(key());
  expect(key(item, { ...page, fields: [{ key: "choice", label: "Choice", type: "boolean" }] })).not.toBe(key());
  expect(key(item, { ...page, html: "<main>New settings</main>" })).not.toBe(key());
});
