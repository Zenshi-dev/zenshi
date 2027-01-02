import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { openPluginDirectory } from "../src/main/plugin-directory-action.js";
import { PluginSourcePath } from "../src/renderer/components/sidebar/PluginsView.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import type { PluginCatalogItem } from "../src/shared/contracts.js";
import type { ZenshiDesktopClient } from "../src/renderer/lib/client.js";

const local = { id: "sample", installed: true, source: "local", path: __dirname } as PluginCatalogItem;

describe("#155 local source folder", () => {
  it("opens only a directory for a catalog directory or a single entry file", async () => {
    const open = vi.fn(async (_dir: string) => "");
    expect(await openPluginDirectory(local, open)).toBe(true);
    expect(await openPluginDirectory({ ...local, path: __filename }, open)).toBe(true);
    expect(open.mock.calls).toEqual([[__dirname], [__dirname]]);
    for (const item of [undefined, { ...local, installed: false }, { ...local, source: "registry" as const },
      { ...local, path: "https://example.invalid" }, { ...local, path: "relative" },
      { ...local, path: path.join(__dirname, "missing-plugin-folder") }]) {
      expect(await openPluginDirectory(item, open)).toBe(false);
    }
    expect(open).toHaveBeenCalledTimes(2);
    expect(await openPluginDirectory(local, async () => "not accessible")).toBe(false);
    expect(await openPluginDirectory(local, async () => { throw Error("missing"); })).toBe(false);
  });

  it("only offers the action for available local sources in the desktop", () => {
    const render = (plugin: PluginCatalogItem, isElectron = true) => renderToStaticMarkup(
      <I18nProvider mode="zh-CN"><PluginSourcePath plugin={plugin} client={{ isElectron } as ZenshiDesktopClient} /></I18nProvider>,
    );
    expect(render(local)).toContain('aria-label="打开所在文件夹"');
    expect(render(local, false)).not.toContain("plugin-open-folder");
    expect(render({ ...local, source: "builtin" })).not.toContain("plugin-open-folder");
    expect(render({ ...local, path: undefined })).not.toContain("plugin-open-folder");
  });
});
