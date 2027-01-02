import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PeriodicModelConsole } from "../src/renderer/components/composer/PeriodicModelConsole.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import {
  buildOrderedProviderGroups,
  filterProviderGroups,
  resolveProviderKey,
} from "../src/renderer/lib/model-grouping.js";
import type { ModelEndpointConfig } from "../src/shared/contracts.js";

function endpoint(id: string, model: string, overrides: Partial<ModelEndpointConfig> = {}): ModelEndpointConfig {
  return {
    id, model, label: model, baseUrl: `https://${id[0]}.example.test/v1`, dialect: "openai-chat",
    enabled: true, tier: "standard", billing: "local", priority: 1, weight: 1, health: "healthy",
    ...overrides,
  };
}

const alpha = endpoint("a1", "shared", { providerLabel: "North Relay" });
const beta = endpoint("b1", "shared", { baseUrl: "https://api.openai.com/v1" });
const alpha2 = endpoint("a2", "fast-2026", {
  label: "Quick", billing: "subscription", quotaUsedPct: 34, contextWindow: 128_000,
});
const other = endpoint("c1", "custom");
const endpoints = [alpha, beta, alpha2, other];
const order = [resolveProviderKey(beta), resolveProviderKey(alpha)];

function renderPicker(list: readonly ModelEndpointConfig[], current = "model/a2") {
  return renderToStaticMarkup(
    <I18nProvider mode="en-US">
      <PeriodicModelConsole
        enabledEndpoints={list}
        providerOrder={order}
        routingGroups={[
          { id: "smart", label: "Automatic", strategy: "smart", endpointIds: [] },
          { id: "pair", label: "Team", strategy: "orchestrator", endpointIds: ["a1", "b1"] },
        ]}
        activeGroupId={current}
        reasoningEffort="medium"
        effortLabelFor={String}
        onChangeReasoningEffort={() => {}}
        onSelectGroup={() => {}}
        onOpenRoutingSettings={() => {}}
        onClose={() => {}}
      />
    </I18nProvider>,
  );
}

describe("#205 composer model providers", () => {
  it("keeps routers first, respects provider order, and preserves interleaved model priority and metadata", () => {
    const html = renderPicker(endpoints);
    expect(html.indexOf(">AUTO<")).toBeLessThan(html.indexOf(">PAIR<"));
    expect(html.indexOf(">PAIR<")).toBeLessThan(html.indexOf("model-selector-provider-header"));
    expect(html.match(/data-testid="model-selector-provider-header"/g)).toHaveLength(3);
    expect(html.match(/aria-expanded="true"/g)).toHaveLength(3);
    expect(html).toMatch(/>North Relay<\/span><span[^>]*>2<\/span>/);
    expect(html).toContain(">c.example.test<");
    expect(html).toContain(">OpenAI<");
    expect(html).not.toContain("model-selector-provider-badge");
    expect([...html.matchAll(/data-endpoint-id="([^"]+)"/g)].map((m) => m[1])).toEqual(["b1", "a1", "a2", "c1"]);
    expect(html).toMatch(/data-endpoint-id="a2"[^>]*aria-current="true"/);
    expect(html).toContain(">Quick<");
    expect(html).toContain(">fast-2026<");
    expect(html).toContain("5h 66%");
    expect(html).toContain("128K");
    expect(html).toContain('data-testid="model-selector-filter"');
  });

  it("filters whole resolved providers and individual aliases or raw model IDs without losing headings", () => {
    const groups = buildOrderedProviderGroups(endpoints, order);
    expect(filterProviderGroups(groups, "  ")).toBe(groups);
    expect(filterProviderGroups(groups, " north ReLaY ")).toEqual([groups[1]]);
    expect(filterProviderGroups(groups, "openai")).toEqual([groups[0]]);
    expect(filterProviderGroups(groups, "quick")).toEqual([{ ...groups[1], endpoints: [alpha2] }]);
    expect(filterProviderGroups(groups, "fast-2026")).toEqual([{ ...groups[1], endpoints: [alpha2] }]);
    expect(filterProviderGroups(groups, "shared").map((group) => group.endpoints)).toEqual([[beta], [alpha]]);
    expect(filterProviderGroups(groups, "c.example")).toEqual([groups[2]]);
    expect(filterProviderGroups(groups, "missing")).toEqual([]);
    expect(groups[1]?.endpoints).toEqual([alpha, alpha2]);
  });

  it("retains a paused selection and blocks only endpoints whose provider or eligible keys are paused", () => {
    const html = renderPicker([
      { ...alpha, pausedUntil: -1 },
      { ...beta, pausedUntil: 1 },
      { ...alpha2, apiKeyEntries: [{ id: "paused", pausedUntil: -1 }, { id: "other", allowedModels: ["shared"] }] },
      { ...other, apiKeyEntries: [{ id: "paused", pausedUntil: -1 }, { id: "ready" }] },
    ]);
    expect(html).toMatch(/data-endpoint-id="a1"[^>]*data-paused="provider"[^>]*disabled=""/);
    expect(html).toMatch(/data-endpoint-id="a2"[^>]*data-paused="keys"[^>]*disabled=""[^>]*aria-current="true"/);
    expect(html).toContain(">Keys paused<");
    expect(html).toContain(">Paused<");
    expect(html).not.toMatch(/data-endpoint-id="(?:b1|c1)"[^>]*disabled=/);
  });
});
