import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { PluginsView } from "../src/renderer/components/sidebar/PluginsView.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import { enabledPluginUi } from "../src/shared/plugin-lifecycle.js";

it("#130 filters every disabled surface while retaining unrelated plugin entries", () => {
  const ids = ["test.live", "ext.example", "other"];
  const ui = enabledPluginUi({
    revision: 2,
    actions: ids.map((pluginId) => ({ id: `${pluginId}:run`, pluginId, label: "Run" })),
    slots: ids.map((pluginId) => ({ id: "slot", pluginId, label: "Run", slot: "statusbar.right", kind: "button" })),
    mascots: ids.map((pluginId) => ({ id: "mascot", pluginId, name: "Mascot", poses: {} })),
  }, new Set(["local.plugin.test.live", "local.ext.example"]));
  expect(ui.revision).toBe(2);
  for (const entries of [ui.actions, ui.slots, ui.mascots]) {
    expect(entries?.map((entry) => entry.pluginId)).toEqual(["other"]);
  }
});

it.each(["zh-CN", "en-US"] as const)("#130 locks the pending detail switch in %s", (mode) => {
  const id = "test.live";
  const markup = renderToStaticMarkup(<I18nProvider mode={mode}>
    <PluginsView selectedPluginId={id} pendingPluginIds={new Set([id])}
      plugins={[{ id, author: "test", name: "Live", version: "1.0.0", description: "Test",
        installed: true, enabled: true, verifiedSignature: false, category: "plugin", source: "local" }]}
      onTogglePlugin={async () => {}} onInstallLocal={async () => {}} />
  </I18nProvider>);
  expect(markup).toMatch(/role="switch"[^>]*disabled=""[^>]*aria-busy="true"/);
});
