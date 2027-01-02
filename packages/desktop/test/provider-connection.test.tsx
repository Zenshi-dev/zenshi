import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ModelEndpointConfig, ProviderKeyEntry } from "../src/shared/contracts.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import {
  modelOverride,
  patchConnection,
  patchProvider,
  providerDefaults,
  providerKeyPool,
  putHeader,
  withConcurrency,
} from "../src/renderer/components/settings/provider-connection.js";
import { ModelConcurrencyInput, ProviderConnectionEditor } from "../src/renderer/components/settings/ProviderConnectionEditor.js";

function model(id: string, fields: Partial<ModelEndpointConfig> = {}): ModelEndpointConfig {
  return {
    id, model: id, label: id, dialect: "openai-chat", baseUrl: "https://example.test",
    billing: "payg", tier: "flagship", priority: 1, weight: 1, enabled: true, health: "healthy",
    ...fields,
  };
}

const key: ProviderKeyEntry = {
  id: "key-1", keyMasked: "same••••mask", enabled: true, isPrimary: true, note: "Team A",
  headers: { "X-Org": "team-a" }, proxyUrl: "direct", maxConcurrency: 5,
  requestsPerMinute: 40, minIntervalMs: 10,
};

describe("provider connection settings", () => {
  it("uses uniform legacy limits as defaults but preserves heterogeneous legacy models", () => {
    const first = model("a", { maxConcurrency: 5 });
    const second = model("b", { maxConcurrency: 20 });
    expect(providerDefaults([first, first]).maxConcurrency).toBe(5);
    const defaults = providerDefaults([first, second]);
    expect(defaults.maxConcurrency).toBeUndefined();
    expect(providerDefaults([second, first])).toEqual(defaults);
    expect([first, second].map((ep) => patchProvider(ep, defaults, { maxConcurrency: 8 }).maxConcurrency)).toEqual([5, 20]);
  });

  it("retains explicit overrides even when equal to the provider, and clears both scopes separately", () => {
    const a = withConcurrency(model("a"), 12, 12);
    const b = withConcurrency(model("b"), 12, undefined);
    const defaults = providerDefaults([a, b]);
    const next = [a, b].map((ep) => patchProvider(ep, defaults, { maxConcurrency: 8 }));
    expect(next.map((ep) => ep.maxConcurrency)).toEqual([12, 8]);
    expect(providerDefaults(next).maxConcurrency).toBe(8);
    expect(providerDefaults([...next].reverse())).toEqual(providerDefaults(next));
    const reset = withConcurrency(next[0]!, 8, undefined);
    expect(reset).not.toHaveProperty("modelMaxConcurrency");
    expect(reset.maxConcurrency).toBe(8);
    const cleared = patchProvider(reset, providerDefaults(next), { maxConcurrency: undefined });
    expect(cleared).not.toHaveProperty("maxConcurrency");
    expect(cleared).not.toHaveProperty("providerMaxConcurrency");
    const onlyOverride = patchProvider(a, defaults, { maxConcurrency: undefined });
    expect(providerDefaults([onlyOverride]).maxConcurrency).toBeUndefined();
    expect(modelOverride(onlyOverride, {})).toBe(12);
  });

  it("inherits provider settings for new models without copying an individual cap", () => {
    const fields = {
      authMode: "bearer", keySelectionMode: "sticky-primary", proxyUrl: "direct",
      requestsPerMinute: 600, minIntervalMs: 120, headers: { "X-Channel": "prod" },
    } as const;
    const donor = withConcurrency(model("a", { ...fields, apiKeyEntries: [key] }), 10, 2);
    const defaults = providerDefaults([donor]);
    expect(defaults).toEqual({ ...fields, providerMaxConcurrency: 10, maxConcurrency: 10 });
    const copied = model("b", { ...defaults, apiKeyEntries: providerKeyPool([donor]) });
    expect(copied.apiKeyEntries).toEqual([key]);
    expect(modelOverride(copied, defaults)).toBeUndefined();
    expect(donor.maxConcurrency).toBe(2);
  });

  it("deduplicates shared IDs, keeps distinct accounts with identical masks and preserves masked secrets", () => {
    const other = { ...key, id: "key-2", maxConcurrency: 20, isPrimary: false, enabled: false };
    const peers = [model("a", { apiKeyEntries: [key, other] }), model("b", { apiKeyEntries: [key] })];
    expect(providerKeyPool(peers)).toEqual([key, other]);
    const extended = providerKeyPool(peers, "third-account");
    expect(extended).toHaveLength(3);
    expect(extended.slice(0, 2)).toEqual([key, other]);
    expect(providerKeyPool([model("legacy", { apiKeys: ["same-1-mask", "same-2-mask"] })])).toHaveLength(2);
    const masked = { ...key, headers: { Authorization: "••••••••" }, proxyUrl: "http://••••••••@example.test" };
    expect(patchConnection(masked, { minIntervalMs: 20 })).toEqual({ ...masked, minIntervalMs: 20 });
  });

  it("replaces case-insensitive header names and removes only explicitly cleared key overrides", () => {
    const headers = putHeader(key.headers, "x-org", "team-b");
    expect(headers).toEqual({ "x-org": "team-b" });
    const next = patchConnection(key, { headers: {}, maxConcurrency: undefined, proxyUrl: undefined });
    expect(next).not.toHaveProperty("headers");
    expect(next).not.toHaveProperty("proxyUrl");
    expect(next).not.toHaveProperty("maxConcurrency");
    expect(next.requestsPerMinute).toBe(40);
    expect(next.minIntervalMs).toBe(10);
    expect(key.headers).toEqual({ "X-Org": "team-a" });
  });

  it("shows the effective inherited limit and localizes independent key and model states", () => {
    const defaults = { maxConcurrency: 30 };
    const html = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <ModelConcurrencyInput endpoint={model("a", defaults)} defaults={defaults} onCommit={() => {}} />
        <ModelConcurrencyInput endpoint={withConcurrency(model("b"), 30, 7)} defaults={defaults} onCommit={() => {}} />
        <ProviderConnectionEditor dialect="openai-chat" defaults={defaults} entry={key} onPatch={() => {}} />
      </I18nProvider>,
    );
    expect(html).toContain('placeholder="30"');
    expect(html).toContain('value="7"');
    expect(html).toContain("继承");
    expect(html).toContain("独立");
    expect(html).toContain("已覆盖");
    expect(html).not.toContain("team-a");
  });
});
