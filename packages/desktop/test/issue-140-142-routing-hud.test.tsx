import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { readRouteKeyActivity } from "../src/main/route-key-activity.js";
import { changeHud, fitHud } from "../src/renderer/components/route-graph/hud-bounds.js";
import { FloatingRouteHud } from "../src/renderer/components/route-graph/FloatingRouteHud.js";
import { RouteGraphCanvas } from "../src/renderer/components/route-graph/RouteGraphCanvas.js";
import { ZenshiDesktopClient } from "../src/renderer/lib/client.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import type { DesktopEvent, ModelEndpointConfig, RouteKeyActivity, ZenshiDesktopBridge } from "../src/shared/contracts.js";

const endpoint: ModelEndpointConfig = {
  id: "primary", providerLabel: "North Pool", label: "Pool", dialect: "openai-chat", baseUrl: "https://example.invalid", model: "model",
  tier: "standard", billing: "payg", priority: 1, weight: 1, enabled: true, health: "healthy", hasApiKey: true,
  apiKeyEntries: [
    { id: "opaque-a", key: "private-a", note: "private-note", isPrimary: true },
    { id: "opaque-b", key: "private-b", keyMasked: "private-mask" },
    { id: "opaque-c", key: "private-c", enabled: false },
  ],
};
const group = { id: "group/a", label: "Group", endpointIds: [endpoint.id], strategy: "smart" as const };
const routing = { endpoints: [endpoint], groups: [group], activeGroupId: group.id, secretMaskingEnabled: true };
const active: RouteKeyActivity = { endpointId: endpoint.id, keyId: "opaque-a", inflight: 2, timestamp: 10, cooldownUntil: 0, status: "active" };

describe("#140 floating route monitor", () => {
  const view = { width: 1440, height: 840 };
  it("restores saved geometry, migrates position-only records and fits a shrinking viewport", () => {
    const bounds = fitHud(view, { x: 50, y: 60 });
    expect(bounds).toMatchObject({ x: 50, y: 60 });
    const resized = changeHud(view, bounds, "resize", 113, 52);
    expect(resized).toEqual({ ...bounds, width: bounds.width + 113, height: bounds.height + 52 });
    expect(fitHud(view, JSON.parse(JSON.stringify(resized)))).toEqual(resized);
    expect(fitHud(view, { x: Infinity, y: "abc", width: NaN })).toEqual(fitHud(view));
    expect(fitHud({ width: 320, height: 270 }, resized)).toEqual({ x: 12, y: 44, width: 296, height: 214 });
  });
  it("keeps the opposite corner anchored and never drags outside the desktop", () => {
    const origin = fitHud(view);
    const larger = changeHud(view, origin, "resize-left", -260, 240);
    expect(larger.x + larger.width).toBe(origin.x + origin.width);
    expect(larger.width).toBe(origin.width + 260);
    expect(changeHud(view, larger, "move", -5000, -5000)).toMatchObject({ x: 12, y: 44 });
    const moved = changeHud(view, larger, "move", 5000, 5000);
    expect(moved.x + moved.width).toBe(view.width - 12);
    expect(moved.y + moved.height).toBe(view.height - 12);
  });
});

describe("#142 live key rows", () => {
  it("rejects unknown IDs and malformed snapshots and projects only numeric HTTP errors", () => {
    const read = (patch: Record<string, unknown>) => readRouteKeyActivity({ ...active, ...patch }, [endpoint]);
    expect(read({ keyId: "private-a" })).toBeUndefined();
    expect(read({ endpointId: "other" })).toBeUndefined();
    expect(read({ inflight: -1 })).toBeUndefined();
    expect(read({ endpointInflight: 3 })).toBeUndefined();
    expect(read({ endpointInflight: 1 })?.endpointInflight).toBe(1);
    expect(read({ cooldownUntil: Infinity })).toBeUndefined();
    expect(read({ lastErrorCode: "private-error", headers: { auth: "private-header" } })).toEqual(active);
    expect(read({ lastErrorCode: "502" })?.lastErrorCode).toBe(502);
  });
  it("restores active and cooling keys when opening either graph, clears on release/restart, and hides all key material", () => {
    let emit!: (event: DesktopEvent) => void;
    const client = new ZenshiDesktopClient({ onEvent: (fn) => { emit = fn; return () => {}; } } as ZenshiDesktopBridge);
    const publish = (payload: RouteKeyActivity) => emit({ type: "route:key-activity", payload });
    publish(active);
    publish({ ...active, inflight: 0, status: "idle", timestamp: 9 });
    publish({ ...active, keyId: "opaque-b", status: "cooldown", inflight: 0, lastErrorCode: 429, cooldownUntil: Date.now() + 30000 });
    const props = { client, routing, activeGroup: group, endpoints: [endpoint], reducedMotion: true };
    const render = (floating: boolean) => renderToStaticMarkup(<I18nProvider mode="zh-CN">
      {floating ? <FloatingRouteHud {...props} open onClose={() => {}} /> : <RouteGraphCanvas {...props} />}
    </I18nProvider>);
    for (const html of [render(false), render(true)]) {
      expect(html).toContain("North Pool");
      expect(html).toContain('aria-expanded="true"');
      expect(html).toContain('data-state="active"');
      expect(html).toContain("使用中 ×2");
      expect(html).toContain('data-state="cooldown"');
      expect(html).toContain("429");
      expect(html).toContain('data-state="disabled"');
      expect(html).toContain('data-reduced-motion="true"');
      expect(html).not.toMatch(/private-|opaque-/);
    }
    expect(render(true)).toContain("floating-route-hud-resize-left");
    expect(render(true)).toContain("floating-route-hud-reset");
    publish({ ...active, keyId: "opaque-b", status: "cooldown", inflight: 0, lastErrorCode: 429, cooldownUntil: 1 });
    expect(render(true)).not.toContain('data-state="cooldown"');
    publish({ ...active, timestamp: 11, endpointInflight: 1 });
    publish({ ...active, timestamp: 11, endpointId: "other-model", endpointInflight: 1 });
    expect(render(true)).toContain("使用中 ×1");
    expect(client.getRouteKeyActivity(active.keyId)?.inflight).toBe(2);
    publish({ ...active, timestamp: 12, endpointInflight: 0, inflight: 1 });
    expect(render(true)).not.toContain('data-state="active"');
    expect(client.getRouteKeyActivity(active.keyId, "other-model")?.endpointInflight).toBe(1);
    publish({ ...active, timestamp: 12, endpointId: "other-model", inflight: 0, status: "idle" });
    expect(render(true)).not.toContain('data-state="active"');
    emit({ type: "sidecar:status", payload: { state: "restarting", pid: null, mode: "stdio-rpc", restartCount: 1, updatedAt: 15 } });
    expect(client.getRouteKeyActivity("opaque-b")).toBeUndefined();
    client.dispose();
  });
});
