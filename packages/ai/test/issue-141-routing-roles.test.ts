import { describe, expect, it } from "vitest";
import { AccountPool, SmartRouter, type RoutingGroup } from "../src/router/index.js";
import type { RoutingRole } from "../src/ir.js";

function routerFor(groups: RoutingGroup[]) {
  const pool = new AccountPool({
    endpoints: ["a", "b", "c", "off"].map((id) => ({
      id, model: "shared", dialect: "openai-chat" as const,
      enabled: id !== "off", baseUrl: "https://example.invalid",
    })),
    groups,
  });
  const router = new SmartRouter({ pool, defaultGroupId: groups[0]!.id });
  const ids = (model: string, routingRole?: RoutingRole) => router.peekRoute({
    model, routingRole, messages: [],
  }).candidates.map((ep) => ep.id);
  return { router, ids };
}

describe("delegated routing roles", () => {
  it("filters primary, manual pin, rule targets and backups before fallback", () => {
    const { ids } = routerFor([{
      id: "group/split", strategy: "sequential", endpointIds: ["a", "b", "c", "off"],
      memberRoles: { a: ["main", "coordinator"], b: ["worker"], c: ["subagent", "worker"] },
      pinnedEndpointId: "a",
      rules: [{ id: "first", condition: "always", targetEndpointId: "a", fallbackTargets: ["b", "off"] }],
    }]);
    expect(ids("group/split")).toEqual(["a"]);
    expect(ids("missing", "worker")).toEqual(["b", "c"]);
    expect(ids("group/split", "subagent")).toEqual(["c"]);
    expect(ids("group/split", "coordinator")).toEqual(["a"]);
  });

  it("keeps nested group roles and cycle guards through virtual pools and default fallback", () => {
    const { ids } = routerFor([
      { id: "group/root", strategy: "sequential", endpointIds: ["group/child", "c"],
        memberRoles: { c: ["main"], b: ["coordinator"] }, pinnedEndpointId: "group/child" },
      { id: "group/child", strategy: "sequential", endpointIds: ["auto/shared", "group/root"],
        allowedRoles: ["worker"], memberRoles: { c: [] } },
    ]);
    expect(ids("group/root", "main")).toEqual(["c"]);
    expect(ids("missing", "worker")).toEqual(["a"]);
    expect(ids("group/root", "coordinator")).toEqual([]);
    expect(ids("group/child", "subagent")).toEqual([]);
  });

  it("blocks denied defaults, disabled pins and stale explicit selections", () => {
    const { ids, router } = routerFor([
      { id: "group/team", strategy: "round-robin", endpointIds: ["a", "b"], allowedRoles: ["worker"] },
    ]);
    expect(ids("missing")).toEqual([]);
    expect(ids("group/team", "worker")).toHaveLength(2);
    expect(() => router.resolveExplicitModelReference("group/missing", "worker")).toThrow();
    expect(() => router.resolveExplicitModelReference("model/off", "worker")).toThrow();
    expect(ids("model/b", "worker")).toEqual(["b"]);
  });
});
