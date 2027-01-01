import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import { QuotaVialPopover } from "../src/renderer/components/composer/QuotaVialPopover.js";
import {
  resolveSessionRouting,
  type ModelEndpointConfig,
  type RouteTraceRecord,
  type RoutingPoolConfig,
} from "../src/shared/contracts.js";

const endpoint: ModelEndpointConfig = {
  id: "b", label: "Node B", model: "beta", baseUrl: "https://b.invalid", dialect: "openai-chat",
  billing: "payg", tier: "standard", priority: 2, weight: 1, enabled: true,
  health: "healthy", contextWindow: 48_000,
};
const routing: RoutingPoolConfig = {
  activeGroupId: "group/all", secretMaskingEnabled: false, endpoints: [endpoint],
  groups: [{ id: "group/all", label: "All", endpointIds: ["b"], strategy: "sequential" }],
};
const settings = {
  routing,
  projectOverrides: { project: { projectId: "project", activeRoutingGroupId: "model/b" } },
};

function showRoute(trace?: RouteTraceRecord) {
  return renderToStaticMarkup(
    <I18nProvider mode="zh-CN">
      <QuotaVialPopover
        open onToggle={() => {}} onClose={() => {}} isStreaming={false}
        contextUsed={3} contextWindow={48_000} cacheHitPct={0} estCostUsd={0} messageCount={1}
        enabledEndpoints={[endpoint]} activeGroupLabel="All" latestRouteTrace={trace} contextBreakdown={null}
      />
    </I18nProvider>,
  );
}

describe("desktop session routing", () => {
  it("preserves session choices even when they equal an earlier default", () => {
    const selected = resolveSessionRouting(settings, "project", "group/all");
    expect(selected).toMatchObject({ groupId: "group/all", model: "group/all", groupSource: "session" });
    expect(resolveSessionRouting(settings, "project")).toEqual({
      groupId: "model/b", model: "beta", groupSource: "inherited", contextWindowTokens: 48_000,
    });
    expect(resolveSessionRouting(settings, "other")).toMatchObject({ groupId: "group/all", groupSource: "inherited" });
    const updated = { ...settings, routing: { ...routing, activeGroupId: "model/b" } };
    expect(resolveSessionRouting(updated, "project", selected.groupId)).toEqual(selected);
    expect(resolveSessionRouting(updated, "other").groupId).toBe("model/b");
    expect(resolveSessionRouting(updated, "project", "model/gone")).toMatchObject({
      groupId: "model/gone", groupSource: "session", model: "model/gone",
    });
  });

  it("shows the configured selection, real target and switch reason, never an assumed first node", () => {
    const empty = showRoute();
    expect(empty).toContain("已选 · All");
    expect(empty).not.toContain("Node B");
    const trace: RouteTraceRecord = {
      reqId: "r1", sourceId: "s1", groupId: "group/all", strategy: "sequential", targetNode: "b",
      status: "complete", timestamp: 123, failovers: 1, reason: "TTFT timeout",
    };
    const failedOver = showRoute(trace);
    expect(failedOver).toContain("上次响应 · beta · Node B");
    expect(failedOver).toContain("故障切换 · 首响应超时");
    expect(showRoute({ ...trace, reason: "429: private upstream details" })).not.toContain("private upstream details");
    expect(showRoute({ ...trace, failovers: 0, reason: "cache-affinity:b" })).toContain("缓存亲和");
    expect(showRoute({ ...trace, status: "error" })).toContain("上次尝试");
    const historic = showRoute({ ...trace, targetModel: "previous-model" });
    expect(historic).toContain("上次响应 · previous-model · b");
    expect(historic).not.toContain("beta · Node B");
  });
});
