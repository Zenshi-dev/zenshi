import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as transport from "../../ai/src/router/transport.js";
import { WorkspaceService } from "../src/main/workspace-service.js";
import { connectionOverrides, engineKeyPool, engineWorkerBudget } from "../src/main/routing-connection.js";
import type { ModelEndpointConfig } from "../src/shared/contracts.js";

const provider = { dialect: "openai-chat", baseUrl: "https://provider.invalid/v1" } as const;
function endpoint(id: string): ModelEndpointConfig {
  return {
    ...provider, id, label: id, model: id, enabled: true, health: "healthy", tier: "flagship",
    billing: "payg", priority: 1, weight: 1,
  };
}
let dir: string;
function workspace() {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-connection-"));
  return new WorkspaceService({ dataDir: dir });
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

const overrides = {
  headers: { "X-Org": "example", "X-Api-Key": "gateway-secret" },
  proxyUrl: "https://user:credential@proxy.invalid",
  maxConcurrency: 3, requestsPerMinute: 33, minIntervalMs: 100,
};
const keys = [
  { id: "first", key: "prefix-left-same", note: "test", enabled: false },
  { id: "second", key: "prefix-right-same", isPrimary: true, ...overrides },
];

describe("routing connection settings", () => {
  it("#219 sends a live worker budget and explicitly clears a deleted cap", () => {
    const ws = workspace();
    const routing = ws.getSettings().routing;
    for (const maxParallelWorkers of [3, 1, 0, 2.5]) {
      ws.updateSettings({ routing: { ...routing, maxParallelWorkers } });
      expect(engineWorkerBudget(ws.getSettings().routing)).toEqual({ maxParallelWorkers: Math.floor(maxParallelWorkers) });
    }
    ws.updateSettings({ routing });
    expect(engineWorkerBudget(ws.getSettings().routing)).toEqual({ maxParallelWorkers: 0 });
  });

  it("keeps equal masks distinct across reload, adding a model and exporting keys", () => {
    const ws = workspace();
    ws.updateRoutingConfig({ ...ws.getSettings().routing, endpoints: [{
      ...endpoint("A"), providerLabel: "Team", apiKeyEntries: keys,
      providerMaxConcurrency: 7, modelMaxConcurrency: 2, maxConcurrency: 999,
      authMode: "bearer", proxyUrl: "direct", headers: { "X-Account": "team" },
      keySelectionMode: "sticky-primary", requestsPerMinute: 60, minIntervalMs: 40,
    }] });
    const disk = fs.readFileSync(path.join(dir, "settings.json"), "utf8");
    const loaded = new WorkspaceService({ dataDir: dir });
    const pub = loaded.getPublicSettings().routing;
    for (const secret of [keys[1]!.key, "gateway-secret", overrides.proxyUrl]) {
      expect(disk).not.toContain(secret);
      expect(JSON.stringify(pub)).not.toContain(secret);
    }
    const donor = pub.endpoints[0]!;
    expect(donor.apiKeyEntries![0]!.key).toEqual(donor.apiKeyEntries![1]!.key);
    expect(donor.apiKeyEntries![1]!.headers?.["X-Org"]).toBe("example");
    expect(donor.maxConcurrency).toBe(2);
    loaded.updateSettings({ routing: { ...pub, endpoints: [donor, {
      ...endpoint("B"), apiKeyEntries: donor.apiKeyEntries, baseUrl: `${provider.baseUrl}/`,
    }] } });
    const reopened = new WorkspaceService({ dataDir: dir });
    const [first, second] = reopened.getSettings().routing.endpoints;
    expect(second).toMatchObject({
      providerLabel: "Team", providerMaxConcurrency: 7, maxConcurrency: 7, authMode: "bearer",
      proxyUrl: "direct", headers: { "X-Account": "team" }, keySelectionMode: "sticky-primary",
      requestsPerMinute: 60, minIntervalMs: 40,
    });
    expect(second?.modelMaxConcurrency).toBeUndefined();
    expect(first?.apiKeyEntries).toEqual(second?.apiKeyEntries);
    expect(second?.apiKeyEntries).toMatchObject(keys);
    expect(reopened.getEndpointKeyEntriesForCopy({ ...provider, all: true })).toMatchObject(keys);
    expect(reopened.getEndpointKeysForCopy({ ...provider, keyId: "second" })).toEqual([keys[1]!.key]);
    expect(engineKeyPool(second!)).toEqual({
      apiKeys: [keys[1]!.key], apiKeyEntries: [{ ...overrides, id: "second", key: keys[1]!.key }],
    });
  });

  it("clears key overrides and preserves explicit per-model limits when changing defaults", () => {
    const ws = workspace();
    ws.updateRoutingConfig({ ...ws.getSettings().routing, endpoints: [
      { ...endpoint("A"), apiKeyEntries: keys, maxConcurrency: 4 },
      { ...endpoint("B"), apiKeyEntries: keys, maxConcurrency: 8 },
    ] });
    const pub = ws.getPublicSettings().routing;
    expect(pub.endpoints.map((ep) => ep.modelMaxConcurrency)).toEqual([4, 8]);
    ws.updateRoutingConfig({ ...pub, endpoints: pub.endpoints.map((ep) => ({
      ...ep, providerMaxConcurrency: 5,
      apiKeyEntries: ep.apiKeyEntries!.map(({ id, key, enabled, isPrimary }) => ({ id, key, enabled, isPrimary })),
    })) });
    const loaded = new WorkspaceService({ dataDir: dir }).getSettings().routing.endpoints;
    expect(loaded.map((ep) => ep.maxConcurrency)).toEqual([4, 8]);
    expect(loaded[0]?.apiKeyEntries?.[1]?.key).toBe(keys[1]!.key);
    expect(connectionOverrides(loaded[0]!.apiKeyEntries![1]!)).toEqual({});
  });

  it("normalizes ids and rejects invalid limits, header injection and unsupported proxy protocols", () => {
    const ws = workspace();
    ws.updateRoutingConfig({ ...ws.getSettings().routing, endpoints: [
      { ...endpoint("A"), apiKeyEntries: [
        { id: "a", key: "first-key" }, { id: "a", key: "another-key" },
      ], maxConcurrency: 4 },
      { ...endpoint("B"), apiKeyEntries: [{ id: "b", key: "first-key" }], maxConcurrency: 4 },
    ] });
    const [a, b] = ws.getSettings().routing.endpoints;
    expect(a!.apiKeyEntries![0]!.id).toBe(b!.apiKeyEntries![0]!.id);
    expect(a!.apiKeyEntries![0]!.id).not.toBe(a!.apiKeyEntries![1]!.id);
    expect(a?.providerMaxConcurrency).toBe(4);
    expect(connectionOverrides({
      maxConcurrency: 0, minIntervalMs: Number.POSITIVE_INFINITY, requestsPerMinute: 3.4,
      headers: { "x-org": "old", "X-Org": "new", "Bad Name": "x", Test: "foo\r\nbar" },
      proxyUrl: "file:///invalid",
    })).toEqual({ headers: { "X-Org": "new" } });
  });

  it("projects only active keys in primary order and ignores stale legacy keys", () => {
    const ep = { ...endpoint("A"), apiKeys: ["disabled"], apiKeyEntries: [
      { id: "a", key: "A", note: "private" }, { id: "b", key: "B", isPrimary: true },
      { id: "c", key: "disabled", enabled: false }, { id: "d", key: "••••" },
    ] };
    expect(engineKeyPool(ep)).toEqual({
      apiKeys: ["B", "A"], apiKeyEntries: [{ id: "b", key: "B" }, { id: "a", key: "A" }],
    });
    expect(engineKeyPool({ ...ep, apiKeyEntries: [ep.apiKeyEntries[2]!] }).apiKeys).toEqual([]);
    expect(engineKeyPool({ ...endpoint("A"), apiKeys: ["A", "B"] }).apiKeys).toEqual(["A", "B"]);
  });

  it("probes with primary key headers and does not reuse them for a different key", async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response('{"data":[]}'));
    const resolveFetch = vi.spyOn(transport, "resolveEndpointFetch");
    vi.stubGlobal("fetch", fetch);
    const ws = workspace();
    const ep = {
      ...endpoint("A"), baseUrl: "http://127.0.0.1:3019/v1", headers: { "x-org": "default" },
      apiKeyEntries: [{ ...keys[0]!, enabled: true }, keys[1]!],
    };
    ws.updateRoutingConfig({ ...ws.getSettings().routing, endpoints: [ep] });
    await ws.testEndpoint(ep);
    expect(resolveFetch.mock.calls[0]?.[0].proxyUrl).toBe(overrides.proxyUrl);
    expect(fetch.mock.calls[0]?.[1].headers).toMatchObject({
      Authorization: `Bearer ${keys[1]!.key}`, "X-Org": "example", "X-Api-Key": "gateway-secret",
    });
    expect(fetch.mock.calls[0]?.[1].headers).not.toHaveProperty("x-org");
    await ws.testEndpoint({ ...ep, apiKey: keys[0]!.key });
    expect(resolveFetch.mock.calls[1]?.[0].proxyUrl).toBeUndefined();
    expect(fetch.mock.calls[1]?.[1].headers).not.toHaveProperty("X-Api-Key");
    expect(fetch.mock.calls[1]?.[1].headers).toMatchObject({ "x-org": "default" });
  });

  it("imports portable connection metadata without returning raw keys to the renderer", () => {
    const ws = workspace();
    vi.spyOn(os, "homedir").mockReturnValue(dir);
    vi.stubEnv("ANTHROPIC_BASE_URL", "");
    vi.stubEnv("OPENAI_BASE_URL", "");
    fs.mkdirSync(path.join(dir, ".zenshi"));
    fs.writeFileSync(path.join(dir, ".zenshi", "providers.json"), JSON.stringify({ providers: {
      team: { options: { baseURL: provider.baseUrl, apiKeyEntries: keys, maxConcurrency: 6, authMode: "bearer" },
        models: { A: { maxConcurrency: 1 }, B: {} } },
    } }));
    const result = ws.importLocalProviders();
    expect(result.importedCount).toBe(2);
    expect(JSON.stringify(result)).not.toContain(keys[1]!.key);
    const loaded = ws.getSettings().routing.endpoints;
    expect(loaded.map((ep) => ep.maxConcurrency)).toEqual([1, 6]);
    expect(loaded[1]?.apiKeyEntries).toMatchObject(keys);
    expect(loaded[1]?.authMode).toBe("bearer");
    vi.stubEnv("OPENAI_BASE_URL", provider.baseUrl);
    vi.stubEnv("OPENAI_API_KEY", keys[0]!.key);
    vi.stubEnv("OPENAI_MODEL", "via-env");
    expect(ws.importLocalProviders().importedCount).toBe(1);
    const fromEnvironment = ws.getSettings().routing.endpoints[2];
    expect(fromEnvironment?.apiKeyEntries).toMatchObject(keys);
    expect(fromEnvironment?.apiKey).toBe(keys[1]!.key);
    expect(fromEnvironment?.maxConcurrency).toBe(6);
    expect(fromEnvironment?.modelMaxConcurrency).toBeUndefined();
  });
});
