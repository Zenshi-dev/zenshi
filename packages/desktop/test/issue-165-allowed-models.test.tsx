import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceService } from "../src/main/workspace-service.js";
import { engineKeyPool, keyOverrides } from "../src/main/routing-connection.js";
import type { ModelEndpointConfig, ProviderKeyEntry } from "../src/shared/contracts.js";
import { classifyTurnError } from "../src/shared/turn-error.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import { TurnErrorNoticeCard } from "../src/renderer/components/chat/TurnErrorNoticeCard.js";
import { RouteKeyRows } from "../src/renderer/components/route-graph/RouteKeyRows.js";
import { AllowedModelOptions, ProviderConnectionEditor } from "../src/renderer/components/settings/ProviderConnectionEditor.js";
import { patchConnection, providerKeyPool, toggleAllowedModel } from "../src/renderer/components/settings/provider-connection.js";

const provider = { baseUrl: "http://127.0.0.1:3181/v1", dialect: "openai-chat" } as const;
const entries: ProviderKeyEntry[] = [
  { id: "first", key: "prefix-alpha-same", isPrimary: true, allowedModels: ["X"], maxConcurrency: 2 },
  { id: "second", key: "prefix-beta-same", allowedModels: ["X", "Y"], maxConcurrency: 5 },
  { id: "third", key: "prefix-gamma-same", allowedModels: [] },
];
function endpoint(id: string, model = id): ModelEndpointConfig {
  return { ...provider, id, model, label: id, apiKeyEntries: entries, enabled: true, health: "healthy",
    tier: "standard", billing: "payg", priority: 1, weight: 1 };
}

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-165-"));
  vi.spyOn(os, "homedir").mockReturnValue(dir);
  for (const name of ["ANTHROPIC_BASE_URL", "OPENAI_BASE_URL", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN",
    "OPENAI_API_KEY", "GEMINI_API_KEY", "ZENSHI_API_KEY"]) vi.stubEnv(name, "");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("#165 desktop model access", () => {
  it("preserves restrictions, equal masks and stable IDs on reload, cloning, selection reset and JSON export", () => {
    const ws = new WorkspaceService({ dataDir: dir });
    ws.updateRoutingConfig({ ...ws.getSettings().routing, endpoints: [endpoint("X"), { ...endpoint("alias"), wireModel: "Y" }] });
    const loaded = new WorkspaceService({ dataDir: dir });
    const pub = loaded.getPublicSettings().routing;
    const keys = providerKeyPool(pub.endpoints);
    expect(keys.map((key) => key.allowedModels)).toEqual([["X"], ["X", "Y"], []]);
    expect(new Set(keys.map((key) => key.keyMasked)).size).toBe(1);
    const disk = fs.readFileSync(path.join(dir, "settings.json"), "utf8");
    for (const key of entries) {
      expect(disk).not.toContain(key.key);
      expect(JSON.stringify(pub)).not.toContain(key.key);
    }
    loaded.updateRoutingConfig({ ...pub, endpoints: [...pub.endpoints, { ...endpoint("future"), apiKeyEntries: keys }] });
    const reopened = new WorkspaceService({ dataDir: dir });
    const [x, y, future] = reopened.getSettings().routing.endpoints;
    expect(x?.apiKeyEntries).toEqual(y?.apiKeyEntries);
    expect(y?.apiKeyEntries).toEqual(future?.apiKeyEntries);
    expect(y?.apiKey).toBe(entries[1]!.key);
    expect(y?.apiKeys).toEqual([entries[1]!.key]);
    expect(future?.apiKey).toBeUndefined();
    expect(future?.apiKeys).toBeUndefined();
    expect(engineKeyPool(x!).apiKeys).toEqual([entries[0]!.key, entries[1]!.key]);
    expect(engineKeyPool(y!).apiKeyEntries).toMatchObject([entries[1]!]);
    expect(engineKeyPool({ ...future!, apiKey: "stale", apiKeys: ["stale"] })).toEqual({ apiKeyEntries: [], apiKeys: [] });
    expect(reopened.getEndpointKeyEntriesForCopy({ ...provider, all: true })).toMatchObject(entries);
    const current = reopened.getPublicSettings().routing;
    reopened.updateRoutingConfig({ ...current, endpoints: current.endpoints.map((ep) => ({ ...ep,
      apiKeyEntries: ep.apiKeyEntries!.map((entry) => entry.id === "first"
        ? patchConnection(entry, { allowedModels: undefined }) : entry),
    })) });
    const updated = new WorkspaceService({ dataDir: dir }).getSettings().routing.endpoints[2]!;
    expect(updated.apiKey).toBe(entries[0]!.key);
    expect(updated.apiKeyEntries![0]).not.toHaveProperty("allowedModels");
    expect(updated.apiKeyEntries![2]!.allowedModels).toEqual([]);
  });

  it("keeps explicit lists when importing providers and rejects malformed access lists", () => {
    const ws = new WorkspaceService({ dataDir: dir });
    fs.mkdirSync(path.join(dir, ".zenshi"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".zenshi", "providers.json"), JSON.stringify({ providers: {
      team: { options: { baseURL: provider.baseUrl, apiKey: "stale", apiKeyEntries: entries }, models: { X: {}, Y: {}, Z: {} } },
    } }));
    const result = ws.importLocalProviders();
    expect(result.importedCount).toBe(3);
    expect(JSON.stringify(result)).not.toContain(entries[0]!.key);
    const [x, y, z] = ws.getSettings().routing.endpoints;
    expect(x?.apiKeyEntries).toMatchObject(entries);
    expect(y?.apiKeys).toEqual([entries[1]!.key]);
    expect(z?.apiKey).toBeUndefined();
    expect(keyOverrides({ allowedModels: [" X ", "", "X", "y"] })).toEqual({ allowedModels: ["X", "y"] });
    expect(keyOverrides({ allowedModels: "X" as unknown as string[] })).toEqual({ allowedModels: [] });
  });

  it("uses an eligible key and the wire ID for model probes and blocks stale or environment keys", async () => {
    const ws = new WorkspaceService({ dataDir: dir });
    const alias = { ...endpoint("alias"), wireModel: "Y" };
    ws.updateRoutingConfig({ ...ws.getSettings().routing, endpoints: [alias, endpoint("future")] });
    vi.stubEnv("OPENAI_API_KEY", "fallback");
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => init?.method === "POST"
      ? new Response("ok") : new Response("unsupported", { status: 404 }));
    vi.stubGlobal("fetch", fetch);
    expect((await ws.testEndpoint(endpoint("future"))).message).toContain("Allowed models");
    expect((await ws.testEndpoint({ ...alias, apiKey: entries[0]!.key })).ok).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
    expect((await ws.testEndpoint(alias)).ok).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const [, init] of fetch.mock.calls) expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${entries[1]!.key}`);
    expect(JSON.parse(String(fetch.mock.calls[1]![1]?.body)).model).toBe("Y");
  });

  it("keeps a fixed selection fixed when all present models are checked, and supports an empty selection", () => {
    const models = ["X", "Y"];
    const single = toggleAllowedModel(models, undefined, "Y");
    expect(single).toEqual(["X"]);
    expect(toggleAllowedModel(models, single, "X")).toEqual([]);
    expect(toggleAllowedModel(models, single, "Y")).toEqual(models);
    expect(toggleAllowedModel(models, ["archived"], "X")).toEqual(["archived", "X"]);
  });

  it.each(["en-US", "zh-CN"] as const)("localizes selection, exclusion and actionable feedback in %s", (mode) => {
    const zh = mode === "zh-CN";
    const html = renderToStaticMarkup(<I18nProvider mode={mode}>
      <ProviderConnectionEditor dialect={provider.dialect} defaults={{}} entry={entries[2]} models={["X", "Y"]} onPatch={() => {}} />
      <AllowedModelOptions models={["X", "Y"]} allowed={["Y"]} onChange={() => {}} />
      <RouteKeyRows endpoint={{ ...endpoint("alias"), wireModel: "Y" }} />
      <TurnErrorNoticeCard isZh={zh} isActiveCard notice={classifyTurnError({ code: "NO_ELIGIBLE_KEY", message: "denied" })} />
    </I18nProvider>);
    expect(html).toContain(zh ? "允许的模型 · 无" : "Allowed models · None");
    expect(html).toContain(zh ? "全部模型（含后续新增）" : "All models, including future models");
    expect(html.match(/checked=""/g)).toHaveLength(1);
    expect(html.match(/data-state="excluded"/g)).toHaveLength(2);
    expect(html).toContain("1 Key");
    expect(html).toContain(zh ? "未允许此模型" : "Model excluded");
    expect(html).toContain(zh ? "没有密钥可用于此模型" : "No key can use this model");
    expect(html).not.toContain("prefix-");
  });
});
