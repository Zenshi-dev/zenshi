import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getEndpointApiKeys } from "../../ai/src/router/pool.js";
import type { ModelEndpoint } from "../../ai/src/router/types.js";
import { DesktopMainRuntime } from "../src/main/index.js";
import type { RpcHandlerRegistry } from "../src/main/ipc-bus.js";
import { engineKeyPool, isEndpointPaused, keyOverrides } from "../src/main/routing-connection.js";
import { WorkspaceService } from "../src/main/workspace-service.js";
import type { DesktopEvent, ModelEndpointConfig, ProviderKeyEntry, RouteTraceRecord } from "../src/shared/contracts.js";

vi.mock("electron", () => ({
  app: {
    setName: vi.fn(), setPath: vi.fn(), setAppUserModelId: vi.fn(), disableHardwareAcceleration: vi.fn(),
    getPath: () => path.join(os.tmpdir(), "zenshi-routing-shell-unused"), isPackaged: true,
    commandLine: { appendSwitch: vi.fn() }, requestSingleInstanceLock: () => false, quit: vi.fn(), on: vi.fn(),
  },
  BrowserWindow: vi.fn(), clipboard: {}, dialog: {}, globalShortcut: {}, ipcMain: {}, Menu: {}, MenuItem: {},
  nativeImage: {}, nativeTheme: {}, net: {}, Notification: {}, powerSaveBlocker: {},
  protocol: { registerSchemesAsPrivileged: vi.fn() }, safeStorage: {}, screen: {}, session: {}, shell: {},
  Tray: vi.fn(), WebContentsView: vi.fn(),
}));

const provider = { dialect: "openai-chat", baseUrl: "http://127.0.0.1:3104/v1" } as const;
const now = 1_800_000_000_000;
const until = now + 60_000;
const primary = "prefix-alpha-same";
const secondary = "prefix-beta-same";
const keys: ProviderKeyEntry[] = [
  { id: "backup", key: secondary, pausedUntil: until, headers: { "X-Org": "backup" } },
  { id: "main", key: primary, isPrimary: true, pausedUntil: -1, allowedModels: ["A", "whisper-1"],
    proxyUrl: "https://proxy.invalid/?name=private-query", headers: { "X-Api-Key": "private-value" } },
  { id: "off", key: "disabled-secret", enabled: false, pausedUntil: -1 },
  { id: "excluded", key: "excluded-secret", allowedModels: [] },
];
function endpoint(id: string, patch: Partial<ModelEndpointConfig> = {}): ModelEndpointConfig {
  return { ...provider, id, label: id, model: id, enabled: true, health: "healthy", tier: "standard",
    billing: "payg", priority: 1, weight: 1, ...patch };
}
let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-204-"));
  vi.spyOn(os, "homedir").mockReturnValue(dir);
  vi.spyOn(Date, "now").mockReturnValue(now);
  for (const name of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "ZENSHI_API_KEY"]) vi.stubEnv(name, "");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(dir, { recursive: true, force: true });
});

function workspace() {
  return new WorkspaceService({ dataDir: dir });
}
function runtime(ws: WorkspaceService) {
  const request = vi.fn(async (_method: string, _params: unknown) => ({ ok: true }));
  const recordUsageLedgerEvent = vi.fn();
  const main = Object.assign(Object.create(DesktopMainRuntime.prototype), {
    workspace: ws, sessions: new Map(), routeTraces: [], recordUsageLedgerEvent, schedulePersistTraces: vi.fn(),
    sidecar: { getStatus: () => ({ state: "ready" }), request },
  }) as {
    buildRpcHandlers(): Required<RpcHandlerRegistry>;
    syncRouterToEngine(): Promise<boolean>;
    routerConfigured: boolean;
    captureRouteTrace(event: DesktopEvent): void;
    routeTraces: RouteTraceRecord[];
  };
  return { main, request, handlers: main.buildRpcHandlers(), recordUsageLedgerEvent };
}

describe("#204 desktop routing pauses", () => {
  it("round-trips masked keys and provider state across restart, model creation, omitted fields and explicit resume", () => {
    const ws = workspace();
    ws.updateRoutingConfig({ ...ws.getSettings().routing, endpoints: [
      endpoint("A", { pausedUntil: -1, apiKeyEntries: keys, health: "degraded" }),
      endpoint("B", { enabled: false, enabledBeforeProviderDisable: false, apiKeyEntries: keys }),
    ] });
    const loaded = workspace();
    const pub = loaded.getPublicSettings().routing;
    const disk = fs.readFileSync(path.join(dir, "settings.json"), "utf8");
    for (const secret of [primary, secondary, "private-value", "private-query"]) {
      expect(JSON.stringify(pub)).not.toContain(secret);
      expect(disk).not.toContain(secret);
    }
    expect(pub.endpoints.map((ep) => ep.pausedUntil)).toEqual([-1, -1]);
    const first = pub.endpoints[0]!;
    expect(first.apiKeyEntries![0]!.key).toBe(first.apiKeyEntries![1]!.key);
    expect(first.apiKeyEntries!.map((entry) => entry.pausedUntil)).toEqual([until, -1, -1, undefined]);
    const omitted = pub.endpoints.map(({ pausedUntil, ...ep }) => ({ ...ep, health: "paused" as const,
      apiKeyEntries: ep.apiKeyEntries!.map(({ pausedUntil, ...key }) => key) }));
    loaded.updateSettings({ routing: { ...pub, endpoints: [
      endpoint("C", { baseUrl: `${provider.baseUrl}/`, apiKeyEntries: omitted[0]!.apiKeyEntries }),
      ...omitted, endpoint("D", { baseUrl: "https://other.invalid" }),
    ] } });
    const reopened = workspace();
    const saved = reopened.getSettings().routing.endpoints;
    expect(saved.map((e) => e.pausedUntil)).toEqual([-1, -1, -1, undefined]);
    expect(saved[0]?.apiKeyEntries).toMatchObject(keys);
    expect(saved[1]).toMatchObject({ enabled: true, health: "degraded", apiKey: primary, apiKeys: [primary, secondary], hasApiKey: true });
    expect(saved[2]).toMatchObject({ enabled: false, enabledBeforeProviderDisable: false, apiKeys: [secondary] });
    expect(engineKeyPool(saved[1]!).apiKeyEntries.map((e) => e.pausedUntil)).toEqual([-1, until]);
    const next = reopened.getPublicSettings().routing;
    reopened.updateRoutingConfig({ ...next, endpoints: next.endpoints.map(({ enabledBeforeProviderDisable, ...ep }) => ({
      ...ep, pausedUntil: 0, apiKeyEntries: ep.apiKeyEntries?.map((e) => e.id === "main" ? { ...e, pausedUntil: 0 } : e),
    })) });
    const resumed = workspace().getSettings().routing.endpoints;
    expect(resumed.every((ep) => ep.pausedUntil === undefined && ep.health !== "paused")).toBe(true);
    expect(resumed[2]).not.toHaveProperty("enabledBeforeProviderDisable");
    expect(resumed[2]?.enabled).toBe(false);
    expect(resumed[1]?.apiKeyEntries?.map((e) => e.pausedUntil)).toEqual([until, undefined, -1, undefined]);
    const { pausedUntil: _pause, ...originalPrimary } = keys[1]!;
    expect(resumed[1]?.apiKeyEntries?.[1]).toMatchObject(originalPrimary);
    expect(resumed[1]?.apiKeyEntries?.[1]).not.toHaveProperty("pausedUntil");
    expect(resumed[1]?.apiKeyEntries?.[2]?.enabled).toBe(false);
    expect(keyOverrides({ pausedUntil: -5 })).toEqual({});
  });

  it("sends paused providers, all paused keys, model pins and the real deadlines on both hot update paths", async () => {
    const ws = workspace();
    const { main, handlers, request } = runtime(ws);
    const routing = { ...ws.getSettings().routing, endpoints: [endpoint("A", { apiKeyEntries: keys, pausedUntil: until })] };
    const pub = await handlers["router.updateConfig"]({ routing });
    expect(main.routerConfigured).toBe(true);
    expect(request).toHaveBeenCalledWith("router.configure", expect.objectContaining({
      groups: expect.arrayContaining([expect.objectContaining({ id: "model/A", endpointIds: ["A"] })]),
      endpoints: [expect.objectContaining({ id: "A", enabled: true, pausedUntil: until,
        apiKeys: [primary, secondary], apiKeyEntries: [
          expect.objectContaining({ id: "main", pausedUntil: -1, key: primary, allowedModels: ["A", "whisper-1"] }),
          expect.objectContaining({ id: "backup", pausedUntil: until, key: secondary }),
        ] })],
    }));
    const payload = request.mock.calls[0]![1] as { endpoints: ModelEndpoint[] };
    expect(getEndpointApiKeys(payload.endpoints[0]!, until - 1)).toEqual([]);
    expect(getEndpointApiKeys(payload.endpoints[0]!, until)).toEqual([secondary]);
    await handlers["settings.update"]({ patch: { routing: { ...pub, endpoints: [{ ...pub.endpoints[0]!, pausedUntil: 0 }] } } });
    const updated = request.mock.calls[1]![1] as { endpoints: ModelEndpoint[] };
    expect(updated.endpoints[0]!.pausedUntil).toBeUndefined();
    expect(updated.endpoints[0]!.apiKeyEntries).toEqual(payload.endpoints[0]!.apiKeyEntries);
    expect(await main.syncRouterToEngine()).toBe(false);
    expect(main.routerConfigured).toBe(true);
    vi.mocked(Date.now).mockReturnValue(until);
    expect(await main.syncRouterToEngine()).toBe(true);
  });

  it("skips paused keys in probes, discovery and warm-ups without falling through to environment credentials", async () => {
    const ws = workspace();
    const ep = endpoint("A", { apiKeyEntries: keys });
    ws.updateRoutingConfig({ ...ws.getSettings().routing, endpoints: [ep] });
    vi.stubEnv("OPENAI_API_KEY", "env-fallback");
    vi.spyOn(ws, "detectSubscriptions").mockReturnValue([]);
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response('{"data":[{"id":"A"}]}'));
    vi.stubGlobal("fetch", fetch);
    expect((await ws.testEndpoint(ep)).message).toMatch(/paused/i);
    expect((await ws.testEndpoint({ ...ep, model: "" })).ok).toBe(false);
    expect((await ws.warmupSubscription({ endpointId: "A" })).ok).toBe(false);
    expect(ws.getSettings().routing.endpoints[0]?.lastWarmupAt).toBeUndefined();
    expect(ws.simulateRoute().ok).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
    vi.mocked(Date.now).mockReturnValue(until);
    expect((await ws.testEndpoint({ ...ep, apiKey: primary })).ok).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
    expect((await ws.testEndpoint({ ...ep, model: "" })).discoveredModels).toEqual(["A"]);
    expect((await ws.warmupSubscription({ endpointId: "A" })).ok).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const [, init] of fetch.mock.calls) {
      expect(init.headers).toMatchObject({ Authorization: `Bearer ${secondary}`, "X-Org": "backup" });
      expect(init.headers).not.toHaveProperty("X-Api-Key");
    }
    ws.updateRoutingConfig({ ...ws.getSettings().routing, endpoints: [endpoint("A", { pausedUntil: -1, apiKeyEntries: [] })] });
    expect((await ws.testEndpoint({ ...provider, model: "", apiKey: "new-key" })).message).toMatch(/paused/i);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("uses another eligible key for native voice requests without sending the paused primary", async () => {
    const ws = workspace();
    ws.updateRoutingConfig({ ...ws.getSettings().routing, endpoints: [
      endpoint("A", { apiKeyEntries: keys, pausedUntil: -1 }),
      endpoint("B", { apiKeyEntries: keys, baseUrl: "http://localhost:3105/v1" }),
    ] });
    vi.stubEnv("OPENAI_API_KEY", "env-fallback");
    vi.mocked(Date.now).mockReturnValue(until);
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response('{"text":"ready"}'));
    vi.stubGlobal("fetch", fetch);
    expect((await ws.transcribeVoice({ audioWavBase64: Buffer.alloc(512).toString("base64") })).text).toBe("ready");
    expect(fetch).toHaveBeenCalledWith("http://localhost:3105/v1/audio/transcriptions", expect.objectContaining({
      headers: { Authorization: `Bearer ${secondary}` },
    }));
    expect(isEndpointPaused(ws.getSettings().routing.endpoints[0]!)).toBe(true);
  });

  it("settles paused traces without incrementing usage or error counters", () => {
    const { main, recordUsageLedgerEvent } = runtime(workspace());
    for (const code of ["ROUTING_PAUSED", "OTHER"]) {
      main.captureRouteTrace({ type: "route:dispatch", payload: { reqId: code, groupId: "group/test", strategy: "smart", timestamp: now } });
      main.captureRouteTrace({ type: "route:error", payload: { reqId: code, error: "stopped", code, timestamp: now } });
    }
    expect(main.routeTraces).toMatchObject([
      { reqId: "OTHER", status: "error", error: "stopped" },
      { reqId: "ROUTING_PAUSED", status: "paused", reason: "stopped" },
    ]);
    expect(main.routeTraces[1]).not.toHaveProperty("error");
    expect(recordUsageLedgerEvent).toHaveBeenCalledTimes(1);
    expect(recordUsageLedgerEvent).toHaveBeenCalledWith(expect.objectContaining({ isError: true }));
  });
});
