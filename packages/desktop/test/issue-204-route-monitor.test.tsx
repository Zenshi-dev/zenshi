import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ModelEndpointConfig } from "../src/shared/contracts.js";
import { isRoutingPaused } from "../src/shared/provider-defaults.js";
import { classifyTurnError } from "../src/shared/turn-error.js";
import { TurnErrorNoticeCard } from "../src/renderer/components/chat/TurnErrorNoticeCard.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import { RouteGraphCanvas } from "../src/renderer/components/route-graph/RouteGraphCanvas.js";
import { routePause } from "../src/renderer/components/route-graph/route-pauses.js";
import { createDefaultStageLayout, RouteFlightEngine } from "../src/renderer/components/route-graph/flight-engine.js";

const endpoint: ModelEndpointConfig = {
  id: "a", providerLabel: "Studio", label: "Studio", dialect: "openai-chat", baseUrl: "https://example.invalid", model: "alias",
  wireModel: "wire-*", tier: "standard", billing: "payg", priority: 1, weight: 1, enabled: true, health: "healthy", hasApiKey: true,
  apiKeyEntries: [
    { id: "opaque-a", key: "private-a", note: "private-note", isPrimary: true, pausedUntil: -1 },
    { id: "opaque-b", key: "private-b", enabled: false },
    { id: "opaque-c", key: "private-c", allowedModels: ["other"] },
  ],
};
const group = { id: "group/a", label: "Group", endpointIds: [endpoint.id], strategy: "smart" as const };
const routing = { endpoints: [endpoint], groups: [group], activeGroupId: group.id, secretMaskingEnabled: true };

describe("#204 route monitor", () => {
  it("matches the model's eligible accounts and releases at the exact deadline", () => {
    expect(isRoutingPaused(-1, 1000)).toBe(true);
    for (const until of [0, undefined, Infinity, NaN, -2]) expect(isRoutingPaused(until, 1000)).toBe(false);
    expect(routePause(endpoint, 1)).toBe("keys");
    expect(routePause({ ...endpoint, pausedUntil: 2 }, 1)).toBe("provider");
    expect(routePause({ ...endpoint, pausedUntil: 2 }, 2)).toBe("keys");
    const timed = { ...endpoint, apiKeyEntries: [{ id: "one", allowedModels: ["wire-alias"], pausedUntil: 1000 }] };
    expect(routePause(timed, 999)).toBe("keys");
    expect(routePause(timed, 1000)).toBeUndefined();
    expect(routePause({ ...timed, enabled: false }, 999)).toBeUndefined();
    expect(routePause({ ...timed, apiKeyEntries: [{ id: "r", allowedModels: [] }] }, 999)).toBeUndefined();
  });

  it.each(["en-US", "zh-CN"] as const)("separates paused, disabled, and excluded rows with no key content in %s", (mode) => {
    const zh = mode === "zh-CN";
    const notice = classifyTurnError({ code: "ROUTING_PAUSED", message: "Routing is paused for this request.", retryable: true });
    expect(notice).toMatchObject({ retryable: false, modelSwitchHelps: true, continuable: false });
    const markup = renderToStaticMarkup(<I18nProvider mode={mode}>
      <RouteGraphCanvas routing={routing} activeGroup={group} endpoints={[endpoint]} reducedMotion />
      <TurnErrorNoticeCard isZh={zh} isActiveCard notice={notice} />
    </I18nProvider>);
    expect(markup).toContain(zh ? "密钥已暂停" : "Keys paused");
    expect(markup).toContain(zh ? "这条路由已暂停" : "This route is paused");
    for (const state of ["paused", "disabled", "excluded"]) expect(markup).toContain(`data-state="${state}"`);
    expect(markup).not.toMatch(/private-|opaque-|data-state="error"|data-state="cooldown"/);
  });

  it("settles a paused request without animating a failed upstream call", () => {
    const engine = new RouteFlightEngine({ layout: createDefaultStageLayout(["chat"], ["a"]) });
    try {
      engine.restoreRequest({ reqId: "request", sourceId: "chat", targetNode: "a", groupId: group.id, strategy: "smart", timestamp: 5 });
      expect(engine.getSnapshot().heldPackets).toHaveLength(1);
      engine.onError({ reqId: "request", code: "ROUTING_PAUSED", error: "Paused", timestamp: 7 });
      const after = engine.getSnapshot();
      expect(after.heldPackets).toHaveLength(0);
      expect(after.activeWires).toHaveLength(0);
      expect(after.flights).toHaveLength(0);
      expect(after.endpointShakes).toHaveLength(0);
    } finally { engine.dispose(); }
  });
});
