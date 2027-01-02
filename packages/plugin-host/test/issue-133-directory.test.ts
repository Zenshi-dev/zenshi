import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { discoverLocalPlugins, findPluginBundleEntries, readPluginDirectory, ZenshiPluginHost } from "@zenshi/plugin-host";

const roots: string[] = [];
function fixture() {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "directory-host-"));
  roots.push(homeDir);
  const workspaceDir = path.join(homeDir, "work");
  const dir = path.join(workspaceDir, ".zenshi", "plugins", "unrelated-folder");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "boot.mjs"), `export default {activate(ctx) {ctx.rpc.handle("identity", () => ctx.pluginId)}}`);
  const write = (name: string, value: unknown) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
  return { homeDir, workspaceDir, dir, write };
}
afterEach(() => { for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

const sdk = {
  schemaVersion: 1, apiVersion: "1.0", id: "sample.canonical", name: "Demo", version: "2.3.4",
  engines: { zenshi: "*" }, kind: "code", entry: "./boot.mjs",
};

describe("#133 plugin directory resolution", () => {
  it.each(["plugin.json", "package.json"])("loads %s under its declared ID only after trust", async (file) => {
    const { homeDir, workspaceDir, write } = fixture();
    write(file, { id: "demo.legacy", name: "Demo", main: "./boot.mjs" });
    const discovery = { homeDir, workspaceDir };
    expect(discoverLocalPlugins(discovery).issues[0]?.code).toBe("UNTRUSTED_WORKSPACE_CODE");
    const host = new ZenshiPluginHost({ discovery: { ...discovery, workspaceTrusted: true } });
    try {
      const result = await host.loadLocalPlugins();
      expect(result.errors).toEqual([]);
      expect(result.mounted.map((p) => p.pluginId)).toEqual(["demo.legacy"]);
    } finally { await host.dispose(); }
  });

  it("uses SDK metadata and carries disabled aliases from older installations", async () => {
    const { homeDir, dir, write } = fixture();
    write("package.json", { name: "old-pkg", main: "missing.mjs" });
    write("plugin.json", { name: "Old Display", entry: "missing.mjs" });
    write("zenshi-plugin.json", sdk);
    expect(readPluginDirectory(dir)).toMatchObject({ id: sdk.id, name: sdk.name, version: sdk.version });
    const host = new ZenshiPluginHost({ discovery: { homeDir, cliPluginDirs: [dir] } });
    try {
      for (const alias of ["local.old-display", "local.pkg.old-pkg", "dev.plugin.old-display", sdk.id]) {
        const result = await host.loadLocalPlugins({}, { disabled: new Set([alias]), preserveMounted: false });
        expect(result.skippedDisabled).toEqual([sdk.id]);
        expect(result.mounted).toEqual([]);
      }
    } finally { await host.dispose(); }
  });

  it("rejects invalid SDK manifests, traversal, absent files and directory entries without fallback", () => {
    const { homeDir, dir, write } = fixture();
    write("plugin.json", { name: "one", id: "first", main: "./boot.mjs" });
    write("package.json", { name: "two", id: "second", main: "./boot.mjs" });
    expect(readPluginDirectory(dir)?.id).toBe("first");
    for (const value of [{ id: sdk.id }, { ...sdk, entry: "../boot.mjs" }, { ...sdk, entry: "absent.mjs" }, { ...sdk, entry: "." }]) {
      write("zenshi-plugin.json", value);
      const result = discoverLocalPlugins({ homeDir, cliPluginDirs: [dir] });
      expect(result.plugins).toEqual([]);
      expect(result.issues).toHaveLength(1);
    }
    fs.unlinkSync(path.join(dir, "zenshi-plugin.json"));
    write("plugin.json", { id: "../outside", main: "./boot.mjs" });
    expect(() => readPluginDirectory(dir)).toThrow(/invalid plugin id/i);
    write("plugin.json", { id: "safe", main: "../boot.mjs" });
    expect(() => readPluginDirectory(dir)).toThrow(/entry/i);
  });

  it("rejects a real entry outside the directory reached through a directory link", () => {
    const { dir, homeDir, write } = fixture();
    const outside = path.join(homeDir, "outside");
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "index.mjs"), "export default () => {};");
    fs.symlinkSync(outside, path.join(dir, "linked"), process.platform === "win32" ? "junction" : "dir");
    write("package.json", { name: "legacy", main: "linked/index.mjs" });
    expect(() => readPluginDirectory(dir)).toThrow(/escapes/);
    write("zenshi-plugin.json", { ...sdk, entry: "./linked/index.mjs" });
    expect(() => readPluginDirectory(dir)).toThrow(/escapes/);
  });

  it("does not execute ordinary packages under mixed skill and bundle roots", () => {
    const { homeDir } = fixture();
    for (const name of ["bundles", "skills"]) {
      const root = path.join(homeDir, name);
      const dir = path.join(root, "ordinary");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "ordinary", main: "index.js" }));
      fs.writeFileSync(path.join(dir, "index.js"), "export default () => {};");
      expect(discoverLocalPlugins({ homeDir, cliPluginDirs: [root] }).plugins).toEqual([]);
      expect(discoverLocalPlugins({ homeDir, cliPluginDirs: [dir] }).plugins).toHaveLength(1);
    }
  });

  it("finds nested SDK-only bundles and gives a root SDK manifest priority", () => {
    const { dir, workspaceDir, write } = fixture();
    const root = path.join(workspaceDir, ".zenshi");
    write("zenshi-plugin.json", sdk);
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ private: true }));
    expect(findPluginBundleEntries(root)).toEqual([dir]);
    fs.writeFileSync(path.join(root, "zenshi-plugin.json"), JSON.stringify({ ...sdk, kind: "declarative", entry: undefined }));
    expect(findPluginBundleEntries(root)).toEqual([root]);
    expect(readPluginDirectory(root)?.entryPath).toBeUndefined();
  });
});
