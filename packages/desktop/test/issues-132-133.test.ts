import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it } from "vitest";
import { WorkspaceService } from "../src/main/workspace-service.js";
import { createDesktopClient } from "../src/renderer/lib/client.js";
import { buildSandboxedSettingsHtml } from "../src/renderer/components/sidebar/PluginSettingsPanel.js";

const roots: string[] = [];
const sdk = {
  schemaVersion: 1, apiVersion: "1.0", id: "sample.metrics", name: "Metrics", version: "2.1.0",
  engines: { zenshi: "*" }, kind: "code", entry: "./main.mjs", publisher: "Sample",
};
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-plugin-"));
  roots.push(root);
  const dataDir = path.join(root, "data");
  const workspace = path.join(root, "project");
  const dir = path.join(workspace, ".zenshi", "plugins", "folder");
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(dataDir);
  fs.writeFileSync(path.join(dir, "main.mjs"), "export default () => {};");
  const write = (name: string, value: unknown) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
  const service = () => new WorkspaceService({ dataDir, defaultWorkspacePath: workspace });
  return { dir, dataDir, write, service };
}
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

describe("#133 desktop directory plugins", () => {
  it("accepts the development guide's sample without a second manifest", () => {
    const { dir, write, service } = fixture();
    const guide = fs.readFileSync(new URL("../../../docs/PLUGIN-DEVELOPMENT.md", import.meta.url), "utf8");
    const sample = JSON.parse(guide.match(/```json\s*([\s\S]*?)```/)![1]!);
    write("zenshi-plugin.json", sample);
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(path.join(dir, "src", "index.ts"), "export default () => {};");
    expect(service().installLocalPlugin(dir)).toMatchObject({ id: sample.id, name: sample.name, version: sample.version });
  });

  it("scans, copies and reads a directory with only the SDK manifest", () => {
    const { dir, write, service } = fixture();
    write("zenshi-plugin.json", sdk);
    const svc = service();
    const expected = { id: sdk.id, name: sdk.name, version: sdk.version, author: sdk.publisher };
    expect(svc.listPlugins().find((item) => item.id === sdk.id)).toMatchObject(expected);
    const installed = svc.installLocalPlugin(dir);
    expect(installed).toMatchObject(expected);
    expect(installed.path).not.toBe(dir);
    expect(svc.readExtensionSource(sdk.id).path).toBe(path.join(installed.path!, "zenshi-plugin.json"));
    expect(svc.listPlugins().filter((item) => item.id === sdk.id)).toHaveLength(1);
    svc.togglePlugin(sdk.id, false);
    expect(svc.installLocalPlugin(dir).enabled).toBe(false);
    expect(service().getDisabledPluginIds()).toContain(sdk.id);
  });

  it("migrates old package state and uses the same ID for development links", async () => {
    const { dir, dataDir, write, service } = fixture();
    write("zenshi-plugin.json", sdk);
    write("plugin.json", { name: "Old title" });
    write("package.json", { name: "old-package" });
    fs.writeFileSync(path.join(dataDir, "plugins-state.json"), JSON.stringify({ "local.pkg.old-package": false }));
    const svc = service();
    expect(svc.getDisabledPluginIds()).toContain(sdk.id);
    const link = await svc.installRemotePlugin({ sourceKind: "dev-link", spec: dir });
    expect(link).toMatchObject({ id: sdk.id, name: sdk.name, path: dir, enabled: false, developmentLink: true });
    svc.togglePlugin(sdk.id, true);
    expect(service().getDisabledPluginIds()).not.toContain(sdk.id);
    expect(service().getDisabledPluginIds()).not.toContain("local.pkg.old-package");
    svc.uninstallPlugin(sdk.id);
    expect(svc.getSettings().pluginsRegistry.localPluginDirs).not.toContain(dir);
    expect(fs.existsSync(dir)).toBe(true);
  });

  it("keeps only the selected source active when switching from a copy to a development link", async () => {
    const { dir, service, write } = fixture();
    write("zenshi-plugin.json", sdk);
    const svc = service();
    const copy = svc.installLocalPlugin(dir);
    const link = await svc.installRemotePlugin({ sourceKind: "dev-link", spec: dir });
    expect(link.id).toBe(copy.id);
    expect(fs.existsSync(copy.path!)).toBe(false);
    expect(svc.getSettings().pluginsRegistry.localPluginDirs).toContain(dir);
    const replacement = svc.installLocalPlugin(dir);
    expect(svc.getSettings().pluginsRegistry.localPluginDirs).not.toContain(dir);
    expect(fs.existsSync(replacement.path!)).toBe(true);
    expect(fs.existsSync(dir)).toBe(true);
  });

  it("restores a disabled installation whose saved ID used the package name", () => {
    const { dataDir, dir, write, service } = fixture();
    write("package.json", { name: "legacy-name", main: "main.mjs" });
    const old = service().installLocalPlugin(dir);
    fs.writeFileSync(path.join(old.path!, "zenshi-plugin.json"), JSON.stringify(sdk));
    fs.writeFileSync(path.join(dataDir, "plugins-state.json"), JSON.stringify({ [old.id]: false }));
    const svc = service();
    expect(svc.listPlugins().find((p) => p.path === old.path)).toMatchObject({ id: sdk.id, enabled: false });
    svc.togglePlugin(sdk.id, true);
    expect(service().getDisabledPluginIds()).not.toContain(old.id);
  });

  it("refuses invalid SDK installs and links even if a legacy manifest is available", async () => {
    const { dir, write, service } = fixture();
    write("package.json", { name: "old-package" });
    write("zenshi-plugin.json", { ...sdk, entry: "missing.mjs" });
    const svc = service();
    expect(() => svc.installLocalPlugin(dir)).toThrow(/missing/i);
    await expect(svc.installRemotePlugin({ sourceKind: "dev-link", spec: dir })).rejects.toThrow(/missing/i);
    expect(svc.listPlugins().some((item) => item.path === dir)).toBe(false);
  });
});

it("#132 exposes provider display labels without endpoint credentials through the preview and panel bridge", async () => {
  const client = createDesktopClient();
  const endpoints = ["  甲 ", "乙", "  "].map((providerLabel, index) => ({
    id: `id-${index}`, label: "Same", providerLabel, model: "shared", dialect: "openai-chat" as const,
    baseUrl: "https://gateway.invalid", enabled: true, apiKey: "private", headers: { authorization: "private" },
  }));
  await client.invoke("settings.update", { patch: { routing: { endpoints } } });
  const { providers } = await client.invoke("plugins.listSettingsPages", {});
  expect(providers.map((p) => p.providerLabel)).toEqual(["甲", "乙", undefined]);
  expect(providers[2]).not.toHaveProperty("providerLabel");
  const html = buildSandboxedSettingsHtml("<div></div>", {}, providers);
  const window = { addEventListener() {}, zenshiPlugin: undefined as unknown as { getProviders(): Promise<unknown> } };
  runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)![1]!, { window, parent: { postMessage() {} } });
  expect(await window.zenshiPlugin.getProviders()).toEqual(providers);
  expect(JSON.stringify(providers)).not.toContain("private");
});
