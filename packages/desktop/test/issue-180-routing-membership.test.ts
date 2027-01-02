import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceService } from "../src/main/workspace-service.js";
import { withRoutingEndpoints, withoutRoutingMembers } from "../src/shared/routing-membership.js";
import type { ModelEndpointConfig, RoutingGroupConfig, RoutingPoolConfig } from "../src/shared/contracts.js";

function endpoint(id: string): ModelEndpointConfig {
  return { id, label: id, model: id, baseUrl: "https://provider.invalid/v1", dialect: "openai-chat",
    weight: 1, priority: 1, enabled: true, billing: "local", tier: "standard", health: "healthy" };
}

const child: RoutingGroupConfig = {
  id: "group/child", label: "Child", strategy: "smart", endpointIds: ["a"],
};
const parent: RoutingGroupConfig = {
  id: "group/parent", label: "Parent", strategy: "smart", endpointIds: [child.id], enableFailover: false,
  memberRoles: { [child.id]: ["main"], a: ["worker"] }, pinnedEndpointId: child.id,
};
const virtual: RoutingGroupConfig = {
  id: "group/virtual", label: "Virtual", strategy: "manual", endpointIds: ["auto/shared", "model/a", "later"],
  memberRoles: { "auto/shared": ["main"], "model/a": ["worker"], later: [] },
};
const builtIn = { ...child, id: "group/smart-default" };
const routing: RoutingPoolConfig = { activeGroupId: parent.id, secretMaskingEnabled: true,
  groups: [parent, child, virtual, builtIn], endpoints: [endpoint("a")] };

describe("#180 provider edits", () => {
  it("preserves a parent with one child and a custom pool covering every previous endpoint", () => {
    const added = withRoutingEndpoints(routing, [...routing.endpoints, endpoint("b"), endpoint("c")]);
    expect(added.groups.slice(0, 3)).toEqual([parent, child, virtual]);
    expect(added.groups[3]?.endpointIds).toEqual(["a", "b", "c"]);
    expect(added.activeGroupId).toBe(parent.id);
    const edited = withRoutingEndpoints(added, added.endpoints.map((ep) => ({ ...ep, enabled: false })));
    expect(edited.groups).toBe(added.groups);
  });

  it("does not expand a customized built-in pool, a pin, or an empty manual group", () => {
    const groups: RoutingGroupConfig[] = [
      { ...builtIn, endpointIds: [child.id] }, { ...builtIn, id: "group/free-first", pinnedEndpointId: "a" },
      { ...builtIn, id: "group/high-throughput", memberRoles: { a: ["worker"] } },
      { ...builtIn, id: "group/orchestrator", strategy: "manual" }, { ...child, endpointIds: [] },
    ];
    expect(withRoutingEndpoints({ ...routing, groups }, [endpoint("a"), endpoint("b")]).groups).toEqual(groups);
  });

  it("removes only deleted concrete members and their pins and role entries", () => {
    const added = withRoutingEndpoints(routing, [endpoint("a"), endpoint("b")]);
    const removed = withRoutingEndpoints(added, [endpoint("b")]);
    expect(removed.groups[0]).toEqual({ ...parent, memberRoles: { [child.id]: ["main"] } });
    expect(removed.groups[1]?.endpointIds).toEqual([]);
    expect(removed.groups[2]).toEqual({ ...virtual, endpointIds: ["auto/shared", "later"],
      memberRoles: { "auto/shared": ["main"], later: [] } });
    expect(removed.groups[3]?.endpointIds).toEqual(["b"]);
    const unlinked = withoutRoutingMembers(parent, new Set([child.id]));
    expect(unlinked.endpointIds).toEqual([]);
    expect(unlinked.pinnedEndpointId).toBeUndefined();
    expect(unlinked.memberRoles).toEqual({ a: ["worker"] });
    expect(unlinked.enableFailover).toBe(false);
  });
});

describe("#180 service updates and imports", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "routing-membership-"));
    vi.spyOn(os, "homedir").mockReturnValue(dir);
    for (const name of ["ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY",
      "OPENAI_BASE_URL", "OPENAI_MODEL", "GEMINI_API_KEY"]) vi.stubEnv(name, undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("remaps only affected member and role IDs when an update consolidates duplicate models", () => {
    const service = new WorkspaceService({ dataDir: dir });
    const duplicate = { ...endpoint("a-copy"), model: "a" };
    const updated = service.updateRoutingConfig({
      ...routing, activeGroupId: "model/a-copy", endpoints: [endpoint("a"), duplicate],
      groups: [child, {
        ...parent, endpointIds: [child.id, "model/a-copy", "auto/shared"],
        memberRoles: { [child.id]: ["main"], "model/a-copy": ["worker"], "auto/shared": [] },
      }],
    });
    expect(updated.activeGroupId).toBe("model/a");
    expect(updated.groups[1]).toEqual({ ...parent, endpointIds: [child.id, "model/a", "auto/shared"],
      memberRoles: { [child.id]: ["main"], "model/a": ["worker"], "auto/shared": [] } });
  });

  it("keeps nested roles, virtual IDs, and disabled failover across save, import, update and reload", () => {
    const service = new WorkspaceService({ dataDir: dir });
    service.updateRoutingConfig(routing);
    vi.stubEnv("OPENAI_BASE_URL", "https://import.invalid/v1");
    vi.stubEnv("OPENAI_MODEL", "b");
    vi.stubEnv("OPENAI_API_KEY", "synthetic-import-value");
    const result = service.importLocalProviders();
    expect(result.importedCount).toBe(1);
    expect(result.routing.groups.slice(0, 3)).toEqual([parent, child, virtual]);
    expect(result.routing.groups[3]?.endpointIds).toHaveLength(2);
    service.updateSettings({ routing: { ...result.routing, endpoints: [...result.routing.endpoints, endpoint("c")] } });
    const reloaded = new WorkspaceService({ dataDir: dir }).getPublicSettings().routing;
    expect(reloaded.groups.filter((g) => [parent.id, child.id, virtual.id].includes(g.id))).toEqual([parent, child, virtual]);
    const deleted = service.updateRoutingConfig({ ...reloaded, endpoints: reloaded.endpoints.filter((ep) => ep.id !== "a") });
    expect(deleted.groups.find((g) => g.id === parent.id)?.endpointIds).toEqual([child.id]);
    expect(deleted.groups.find((g) => g.id === virtual.id)?.endpointIds).toEqual(["auto/shared", "later"]);
  });
});
