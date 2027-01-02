import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDefaultSettings } from "../src/main/workspace-service.js";
import { SettingsView } from "../src/renderer/components/settings/SettingsView.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import { reorderEndpointPriority } from "../src/renderer/lib/routing-order.js";
import type { ModelEndpointConfig, RoutingPoolConfig } from "../src/shared/contracts.js";

// Select the model subtab for server rendering without mounting the desktop bridge.
const tab = vi.hoisted(() => ({ value: "defaults" }));
vi.mock("react", async (load) => {
  const react = await load<typeof import("react")>();
  return { ...react, useState: (initial: unknown) => react.useState(initial === "providers" ? tab.value : initial) };
});

const endpoints: ModelEndpointConfig[] = ["a", "hidden", "b", "c"].map((id, i) => ({
  id, model: id, label: id, priority: i + 1, weight: 3, enabled: true, tier: "standard", health: "healthy",
  dialect: "openai-chat", billing: "local", baseUrl: "https://provider.invalid/v1",
}));
const routing: RoutingPoolConfig = {
  activeGroupId: "group/team", secretMaskingEnabled: true, providerOrder: ["first"], endpoints,
  groups: [
    { id: "group/team", label: "Team", strategy: "sequential", endpointIds: ["a", "b", "c"], enableFailover: false },
    { id: "group/other", label: "Other", strategy: "smart", endpointIds: ["hidden"] },
  ],
};

afterEach(() => vi.unstubAllEnvs());

function render(subtab: string, mode: "en-US" | "zh-CN", config = routing) {
  tab.value = subtab;
  for (const name of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY"]) vi.stubEnv(name, undefined);
  return renderToStaticMarkup(
    <I18nProvider mode={mode}>
      <SettingsView open modal={false} activeTab="models-routing" settings={{ ...createDefaultSettings(), routing: config }} />
    </I18nProvider>,
  );
}

describe("#156 and #164 priority chain", () => {
  it("moves from the bottom to the top and keeps new edits and group selection", () => {
    const latest = { ...routing, endpoints: endpoints.map((ep) => ep.id === "c" ? { ...ep, weight: 22 } : ep) };
    const moved = reorderEndpointPriority(latest, endpoints, 3, 0)!;
    expect(moved.endpoints.map((ep) => ep.id)).toEqual(["c", "a", "hidden", "b"]);
    expect(moved.endpoints.map((ep) => ep.priority)).toEqual([1, 2, 3, 4]);
    expect(moved.endpoints[0]?.weight).toBe(22);
    expect(moved.groups).toBe(routing.groups);
    expect(moved.providerOrder).toBe(routing.providerOrder);
    expect(moved.activeGroupId).toBe(routing.activeGroupId);
    expect(reorderEndpointPriority(moved, endpoints, 0, 2)).toBeUndefined();
    for (const to of [-1, 0, 4]) expect(reorderEndpointPriority(routing, endpoints, 0, to)).toBeUndefined();
  });

  it("moves only visible pipeline members for both adjacent and multi-row moves", () => {
    const visible = endpoints.filter((ep) => ep.id !== "hidden");
    expect(reorderEndpointPriority(routing, visible, 0, 1)?.endpoints.map((ep) => ep.id))
      .toEqual(["b", "hidden", "a", "c"]);
    expect(reorderEndpointPriority(routing, visible, 0, 2)?.endpoints.map((ep) => ep.id))
      .toEqual(["b", "hidden", "c", "a"]);
  });

  it.each(["en-US", "zh-CN"] as const)("renders both sets of grips, arrows and per-group switches in %s", (mode) => {
    const label = mode === "zh-CN" ? "启用故障转移" : "Enable failover";
    const up = mode === "zh-CN" ? "上移" : "Move up";
    const defaults = render("defaults", mode);
    expect(defaults.match(/data-testid="failover-drag-handle"/g)).toHaveLength(4);
    expect(defaults).toContain('aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"');
    expect(defaults).toContain(`aria-label="${up}"`);
    expect(defaults).toContain(`aria-checked="false" aria-label="${label} · Team"`);
    const pipeline = render("routing", mode);
    expect(pipeline.match(/data-testid="pipeline-drag-handle"/g)).toHaveLength(3);
    expect(pipeline).toContain(`aria-label="${up}"`);
    expect(pipeline).toContain(`aria-checked="false" aria-label="${label} · Team"`);
    expect(pipeline).toContain(`aria-checked="true" aria-label="${label} · Other"`);
  });

  it("never edits a different group's failover setting for a direct pin", () => {
    const defaults = render("defaults", "en-US", { ...routing, activeGroupId: "model/a" });
    expect(defaults).not.toContain('aria-label="Enable failover · Team"');
    expect(defaults.match(/data-testid="failover-drag-handle"/g)).toHaveLength(4);
  });
});
