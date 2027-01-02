import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { Sidebar } from "../src/renderer/components/sidebar/Sidebar.js";
import { SidebarPluginSlots, sidebarEntries } from "../src/renderer/components/sidebar/SidebarPluginSlots.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import type { PluginUiSlotContract } from "../src/shared/contracts.js";

const slots: PluginUiSlotContract[] = [
  { id: "p:a", pluginId: "p", slot: "sidebar.navigation", label: "Alpha", tooltip: "Open Alpha", icon: "book", kind: "button", actionId: "a", order: 10 },
  { id: "p:b", pluginId: "p", slot: "sidebar.navigation", label: "Beta", kind: "button", actionId: "b", priority: 1 },
  { id: "p:c", pluginId: "p", slot: "sidebar.footer", label: "<img src=x>", icon: "<svg>", kind: "badge" },
  { id: "p:d", pluginId: "p", slot: "sidebar.project.actions", label: "Project only", kind: "menuItem", actionId: "a" },
];
const noop = () => {};
function render(open: boolean) {
  return renderToStaticMarkup(<I18nProvider mode="en-US"><Sidebar open={open} widthPx={244} pluginSlots={slots}
    projects={[]} sessions={[]} activeProjectId={null} activeSessionId={null} activeSection="chat"
    activeRoutingGroupLabel="" scheduledTasksCount={0} enabledPluginsCount={1} threadDraftIds={new Set()}
    onNewConversation={noop} onSelectProject={noop} onOpenProjectPath={noop} onSelectSession={noop}
    onSelectSection={noop} onOpenSettingsTab={noop} onPluginSlot={noop} /></I18nProvider>);
}
afterEach(() => vi.unstubAllGlobals());

it("#147 renders global destinations with no chat, escapes labels and removes controls on collapse", () => {
  const html = render(true);
  expect(html).toContain('title="Open Alpha"');
  expect(html).toContain("lucide-book-open");
  expect(html).toContain("&lt;img src=x&gt;");
  expect(html).not.toContain("<img src=x>");
  expect(html).not.toContain("Project only");
  expect(html.indexOf("Beta")).toBeLessThan(html.indexOf("Alpha"));
  expect(render(false)).not.toContain("data-plugin-slot");
});

it("#147 applies local order and per-location hidden/collapsed preferences without losing recovery controls", () => {
  expect(sidebarEntries(slots, "sidebar.navigation", ["p:a"]).map((s) => s.id)).toEqual(["p:a", "p:b"]);
  vi.stubGlobal("window", { localStorage: { getItem: (key: string) => JSON.stringify(key.endsWith("navigation") ? { hidden: ["p:b"] } : { collapsed: true }) } });
  const group = (slot: "sidebar.navigation" | "sidebar.footer") => renderToStaticMarkup(<I18nProvider mode="zh-CN">
    <SidebarPluginSlots target={{ slot }} slots={slots} onInvoke={noop} /></I18nProvider>);
  expect(group("sidebar.navigation")).toContain("Alpha");
  expect(group("sidebar.navigation")).not.toContain("Beta");
  expect(group("sidebar.footer")).not.toContain("&lt;img");
  expect(group("sidebar.footer")).toContain("管理插件条目");
});
