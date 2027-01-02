import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { WorkspaceService } from "../src/main/workspace-service.js";
import type { ModelEndpointConfig, RoutingPoolConfig } from "../src/shared/contracts.js";
import { withRoutingEndpoints } from "../src/shared/routing-membership.js";
import { buildOrderedProviderGroups, resolveProviderKey } from "../src/renderer/lib/model-grouping.js";

const model = (id: string): ModelEndpointConfig => ({
  id, model: id, label: id, dialect: "openai-chat", baseUrl: `https://${id[0]}.example.test/v1`,
  priority: 1, weight: 1, tier: "standard", billing: "local", enabled: true, health: "healthy",
});
const endpoints = [model("a"), model("b"), model("c1"), model("c2")];
const [a, b, c] = endpoints.map(resolveProviderKey) as [string, string, string, string];
const routing: RoutingPoolConfig = {
  groups: [{ id: "group/test", strategy: "smart", label: "Test", endpointIds: ["c2", "a"] }],
  activeGroupId: "group/test", endpoints, providerOrder: [c, a, b], secretMaskingEnabled: true,
};
const change = (ep: ModelEndpointConfig) => ep.id.startsWith("c") ? { ...ep, dialect: "openai-responses" as const } : ep;
const display = (r: RoutingPoolConfig) => buildOrderedProviderGroups(r.endpoints, r.providerOrder).map((g) => g.key);

describe("#206 provider order after editing connection settings", () => {
  it("preserves C, A, B for a protocol change followed by an address change", () => {
    const protocol = withRoutingEndpoints(routing, endpoints.map(change));
    const c2 = "openai-responses::https://c.example.test/v1";
    expect(protocol.providerOrder).toEqual([c2, a, b]);
    expect(display(protocol)).toEqual([c2, a, b]);
    const address = withRoutingEndpoints(protocol, protocol.endpoints.map((ep) => ep.id.startsWith("c")
      ? { ...ep, baseUrl: " https://NEW.example.test/v1/// " } : ep));
    expect(address.providerOrder).toEqual(["openai-responses::https://new.example.test/v1", a, b]);
    expect(display(address)).toEqual(address.providerOrder);
    expect(address.endpoints.map((ep) => ep.id)).toEqual(endpoints.map((ep) => ep.id));
    expect(address.groups).toBe(routing.groups);
    expect(routing.providerOrder).toEqual([c, a, b]);
  });

  it("deduplicates merged providers, respects partial moves and never requires a custom order", () => {
    const merged = withRoutingEndpoints(routing, endpoints.map((ep) => ep.id.startsWith("c")
      ? { ...ep, baseUrl: endpoints[1]!.baseUrl } : ep));
    expect(merged.providerOrder).toEqual([b, a]);
    const split = withRoutingEndpoints(routing, endpoints.map((ep) => ep.id === "c1" ? change(ep) : ep));
    expect(split.providerOrder).toEqual([c, a, b]);
    expect(display(split)).toEqual([c, a, b, resolveProviderKey(change(endpoints[2]!))]);
    expect(withRoutingEndpoints({ ...routing, providerOrder: undefined }, endpoints.map(change)).providerOrder).toBeUndefined();
    expect(withRoutingEndpoints(routing, endpoints.slice(0, 2)).providerOrder).toEqual([a, b]);
  });

  it("persists the same order on native config updates and after restart", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-provider-order-"));
    try {
      const workspace = new WorkspaceService({ dataDir: dir });
      workspace.updateRoutingConfig(routing);
      const stored = workspace.getPublicSettings().routing;
      workspace.updateRoutingConfig({ ...stored, endpoints: stored.endpoints.map(change) });
      const restarted = new WorkspaceService({ dataDir: dir }).getPublicSettings().routing;
      const target = resolveProviderKey(change(endpoints[2]!));
      expect(restarted.providerOrder).toEqual([target, a, b]);
      expect(display(restarted).slice(0, 3)).toEqual([target, a, b]);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
