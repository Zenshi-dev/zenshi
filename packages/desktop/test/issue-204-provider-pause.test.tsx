import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDefaultSettings } from "../src/main/workspace-service.js";
import type { ModelEndpointConfig, ProviderKeyEntry, RoutingPoolConfig } from "../src/shared/contracts.js";
import { SettingsView } from "../src/renderer/components/settings/SettingsView.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import { resolveProviderKey } from "../src/renderer/lib/model-grouping.js";
import { providerKeyPool } from "../src/renderer/components/settings/provider-connection.js";
import {
  keyPauseSummary, newModelAvailability, nextPauseTick, pauseDeadline, pauseRemaining,
  setProviderEnabled, setRoutingPause, toggleModelEnabled,
} from "../src/renderer/components/settings/provider-pause.js";

// Retain state by component position across server renders, and drive the actual controls.
const surface = vi.hoisted(() => ({ state: new Map<string, unknown>(), elements: [] as Record<string, any>[] }));
vi.mock("react", async (load) => {
  const react = await load<typeof import("react")>();
  return { ...react, useState(initial: unknown) {
    const id = react.useId();
    const [value] = react.useState(initial);
    const current = surface.state.has(id) ? surface.state.get(id) : value;
    return [current, (next: unknown) => surface.state.set(id, typeof next === "function" ? next(current) : next)];
  } };
});
vi.mock("react/jsx-dev-runtime", async (load) => {
  const dev = await load<typeof import("react/jsx-dev-runtime")>();
  return { ...dev, jsxDEV(...args: Parameters<typeof dev.jsxDEV>) {
    if (typeof args[0] === "string") surface.elements.push(args[1]);
    return dev.jsxDEV(...args);
  } };
});
vi.mock("react/jsx-runtime", async (load) => {
  const jsx = await load<typeof import("react/jsx-runtime")>();
  const listen = (create: typeof jsx.jsx) => (type: Parameters<typeof jsx.jsx>[0], props: any, key?: string) => {
    if (typeof type === "string") surface.elements.push(props);
    return create(type, props, key);
  };
  return { ...jsx, jsx: listen(jsx.jsx), jsxs: listen(jsx.jsxs) };
});

const now = new Date(2027, 0, 2, 22, 51, 10).getTime();
const first: ProviderKeyEntry = { id: "first", keyMasked: "same••••mask", enabled: true, isPrimary: true,
  allowedModels: ["alpha"], headers: { Team: "A" }, maxConcurrency: 1 };
const other: ProviderKeyEntry = { id: "other", keyMasked: first.keyMasked, enabled: false, allowedModels: [] };
const third: ProviderKeyEntry = { id: "third", keyMasked: "••••••••", enabled: true };
const alpha: ModelEndpointConfig = {
  id: "a", model: "alpha", label: "alpha", dialect: "openai-chat", baseUrl: "https://example.test/v1/",
  tier: "standard", billing: "payg", priority: 1, weight: 1, enabled: true, health: "healthy",
  cooldownUntil: now + 5_000, hasApiKey: true, apiKeyEntries: [first, other, third], keySelectionMode: "sticky-primary",
};
const beta: ModelEndpointConfig = { ...alpha, baseUrl: "https://EXAMPLE.test/v1", id: "b", model: "beta", label: "beta",
  enabled: false, apiKeyEntries: [{ ...first, allowedModels: ["beta"] }, other] };
const builtin = { ...alpha, baseUrl: "https://api.openai.com/v1", id: "c" };
const group = resolveProviderKey(alpha);
const routing: RoutingPoolConfig = { endpoints: [alpha, beta, builtin], groups: [], activeGroupId: "model/a", secretMaskingEnabled: true };

function control(id: string, index = 0) {
  const match = surface.elements.filter((props) => props["data-testid"] === id)[index];
  if (!match) throw new Error(`Missing control ${id} #${index}`);
  return match;
}
function panel(mode: "en-US" | "zh-CN" = "en-US") {
  let settings = { ...createDefaultSettings(), routing };
  const draw = () => {
    surface.elements = [];
    return renderToStaticMarkup(<I18nProvider mode={mode}>
      <SettingsView open modal={false} settings={settings} activeTab="models-routing" onSettingsChange={(next) => { settings = next; }} />
    </I18nProvider>);
  };
  const choose = (id: string, label: string, index = 0) => {
    const popover = control(id, index).popoverTarget;
    const menu = surface.elements.find((props) => props.id === popover && props.popover === "auto")!;
    menu.onBeforeToggle({ newState: "open" });
    const html = draw();
    expect(html).toContain("Custom minutes");
    const button = surface.elements.find((props) => props.children === label);
    expect(button).toBeDefined();
    menu.onBeforeToggle({ newState: "closed" });
    button!.onClick();
    return draw();
  };
  return { draw, choose, current: () => settings.routing.endpoints };
}

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(now);
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 1; });
});
afterEach(() => {
  surface.state.clear();
  surface.elements = [];
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("#204 provider and key pause settings", () => {
  it("pauses and resumes either collapsed card without expanding, reordering, or altering key metadata", () => {
    const view = panel();
    const html = view.draw();
    expect(html.match(/data-testid="provider-pause-btn"/g)).toHaveLength(2);
    expect(html.match(/data-testid="provider-drag-handle"/g)).toHaveLength(2);
    expect(html).toContain('data-testid="provider-move-up-btn"');
    expect(view.choose("provider-pause-btn", "15 minutes")).toContain("Paused · 15m left");
    const until = now + 900_000;
    expect(view.current()).toEqual([{ ...alpha, pausedUntil: until }, { ...beta, pausedUntil: until }, builtin]);
    control("provider-resume-btn").onClick();
    expect(view.draw()).not.toContain('data-testid="provider-pause-status"');
    expect(view.current()[0]!.pausedUntil).toBe(0);
    expect(view.current()[1]!.pausedUntil).toBe(0);
    expect(view.choose("provider-pause-btn", "Until resumed", 1)).toContain("Paused · Manual");
    expect(view.current()[2]).toEqual({ ...builtin, pausedUntil: -1 });
    expect(view.draw()).not.toContain('data-testid="provider-key-row"');
  });

  it("uses a stable key ID for both tick and text, preserves endpoint-local permissions, and sends explicit resume", () => {
    const view = panel();
    view.draw();
    control("provider-edit-btn").onClick();
    expect(view.draw()).not.toContain('data-testid="provider-key-selection"');
    const trigger = control("key-pause-btn");
    expect(surface.elements.filter((props) => props.popoverTarget === trigger.popoverTarget)).toHaveLength(2);
    const html = view.choose("key-pause-btn", "1 hour");
    expect(html).toContain("1 key paused · 1h left");
    expect(html).toContain('data-paused="true"');
    const until = now + 3_600_000;
    expect(view.current()[0]).toEqual({ ...alpha, apiKeyEntries: [{ ...first, pausedUntil: until }, other, third] });
    expect(view.current()[1]).toEqual({ ...beta, apiKeyEntries: [{ ...beta.apiKeyEntries![0], pausedUntil: until }, other] });
    expect(view.current()[2]).toBe(builtin);
    control("key-resume-btn").onClick();
    expect(view.current()[0]!.apiKeyEntries![0]).toEqual({ ...first, pausedUntil: 0 });
    expect(view.current()[1]!.apiKeyEntries![0]!.pausedUntil).toBe(0);
    expect(view.draw()).not.toContain('data-paused="true"');
  });

  it("selects multiple keys, reports all available keys paused, and resumes a mixed selection", () => {
    const view = panel();
    view.draw();
    control("provider-edit-btn").onClick();
    view.draw();
    control("provider-key-select-btn").onClick();
    view.draw();
    expect(control("bulk-pause-btn").disabled).toBe(true);
    for (const index of [1, 3]) {
      surface.elements.find((el) => el["aria-label"] === `Select Key ${index}`)!.onChange({ currentTarget: { checked: true } });
      view.draw();
    }
    expect(view.choose("bulk-pause-btn", "Until tomorrow")).toContain("All keys paused");
    const until = new Date(2027, 0, 3).getTime();
    expect(view.current()[0]!.apiKeyEntries).toEqual([{ ...first, pausedUntil: until }, other, { ...third, pausedUntil: until }]);
    expect(view.current()[1]!.apiKeyEntries).toHaveLength(2);
    control("provider-key-select-btn").onClick();
    view.draw();
    const all = surface.elements.find((el) => el.type === "checkbox" && !el["aria-label"])!;
    all.onChange({ currentTarget: { checked: true } });
    expect(view.draw()).toContain("3 selected");
    expect(control("bulk-pause-btn").disabled).toBe(false);
    control("bulk-resume-btn").onClick();
    expect(view.current()[0]!.apiKeyEntries!.every((key) => key.pausedUntil === 0)).toBe(true);
    expect(view.current()[0]!.apiKeyEntries![1]!.enabled).toBe(false);
    expect(view.draw()).not.toContain('data-testid="provider-key-selection"');
  });

  it("leaves selection on Done and Escape without writing routing", () => {
    const view = panel("zh-CN");
    view.draw();
    control("provider-edit-btn").onClick();
    for (const exit of ["escape", "done"]) {
      view.draw();
      control("provider-key-select-btn").onClick();
      expect(view.draw()).toContain("全选");
      if (exit === "done") control("provider-key-select-done").onClick();
      else {
        const stopPropagation = vi.fn();
        control("provider-key-selection").onKeyDown({ key: "Escape", preventDefault: vi.fn(), stopPropagation });
        expect(stopPropagation).toHaveBeenCalledOnce();
      }
      expect(view.draw()).not.toContain('data-testid="provider-key-selection"');
      expect(view.current()).toBe(routing.endpoints);
    }
  });

  it("adds a key and a model under a paused provider without broadening existing permissions", () => {
    const view = panel();
    view.draw();
    view.choose("provider-pause-btn", "Until resumed");
    control("provider-edit-btn").onClick();
    view.draw();
    view.choose("key-pause-btn", "15 minutes");
    control("provider-add-key-btn").onClick();
    view.draw();
    const secret = () => surface.elements.find((props) => props["data-routing-secret"])!;
    secret().onChange({ target: { value: "temporary-key" } });
    view.draw();
    secret().onKeyDown({ key: "Enter", preventDefault: vi.fn() });
    view.draw();
    const [a, b] = view.current();
    expect(a!.apiKeyEntries).toHaveLength(4);
    expect(b!.apiKeyEntries).toHaveLength(3);
    expect(b!.apiKeyEntries![0]).toEqual({ ...beta.apiKeyEntries![0], pausedUntil: now + 900_000 });
    expect(b!.apiKeyEntries!.at(-1)).toEqual(a!.apiKeyEntries!.at(-1));
    expect(b!.apiKeyEntries!.at(-1)).not.toHaveProperty("pausedUntil");
    expect(b!.enabled).toBe(false);
    const field = surface.elements.find((props) => props.placeholder?.startsWith("Add model ID"))!;
    field.onChange({ target: { value: "delta" } });
    view.draw();
    surface.elements.find((props) => props.onSubmit && props.className.includes("px-4 py-2.5"))!.onSubmit({ preventDefault: vi.fn() });
    expect(view.current().at(-1)).toMatchObject({ model: "delta", pausedUntil: -1, apiKeyEntries: a!.apiKeyEntries });
  });

  it("retains independent manual pauses, flags and limits on master restore and new models or keys", () => {
    const keysPaused = setRoutingPause(routing, group, -1, [first.id]);
    const providerPaused = setRoutingPause(keysPaused, group, now + 90_000);
    const off = setProviderEnabled(providerPaused, group, false);
    expect(off.endpoints.map((ep) => ep.enabledBeforeProviderDisable)).toEqual([true, false, undefined]);
    const peers = off.endpoints.slice(0, 2);
    const added = { ...alpha, id: "new", ...newModelAvailability(peers), apiKeyEntries: providerKeyPool(peers, "new-account") };
    expect(added).toMatchObject({ enabled: false, pausedUntil: now + 90_000, enabledBeforeProviderDisable: true });
    expect(added.apiKeyEntries[0]).toEqual({ ...first, pausedUntil: -1 });
    expect(added.apiKeyEntries.at(-1)).not.toHaveProperty("pausedUntil");
    const restored = setProviderEnabled({ ...off, endpoints: [...off.endpoints, added] }, group, true);
    expect(restored.endpoints.slice(0, 3)).toEqual(providerPaused.endpoints);
    expect(restored.endpoints[3]!.enabled).toBe(true);
    expect(toggleModelEnabled(off.endpoints[1]!)).not.toHaveProperty("enabledBeforeProviderDisable");
    const resumed = setRoutingPause(restored, group, 0);
    expect(resumed.endpoints[0]!.apiKeyEntries![0]).toEqual({ ...first, pausedUntil: -1 });
    expect(resumed.endpoints[1]!.enabled).toBe(false);
    expect(setRoutingPause(resumed, group, -1, [])).toBe(resumed);
    expect(newModelAvailability(peers, now + 90_000)).not.toHaveProperty("pausedUntil");
  });

  it("uses local midnight, validates minutes, and stops scheduling updates at the exact deadline", () => {
    expect(pauseDeadline("tomorrow")).toBe(new Date(2027, 0, 3).getTime());
    expect(pauseDeadline(37)).toBe(now + 37 * 60_000);
    for (const invalid of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER]) expect(pauseDeadline(invalid)).toBeUndefined();
    expect(nextPauseTick([undefined, -1, now, now + 11_000, now + 67_001], now)).toBe(now + 7_001);
    expect(nextPauseTick([-1, 0, undefined, now], now)).toBeUndefined();
    expect(pauseRemaining(now + 1, now, true)).toBe("剩余 1 分钟");
    expect(pauseRemaining(now, now, false)).toBe("");
    expect(keyPauseSummary([{ ...first, pausedUntil: -1 }, { ...other, pausedUntil: -1 }], now, true)).toBe("全部 Key 已暂停");
    expect(keyPauseSummary([{ ...first, pausedUntil: now }], now, true)).toBe("");
    const partial = [{ ...first, pausedUntil: now + 3_600_000 }, { ...other, enabled: true, pausedUntil: 0 }];
    expect(keyPauseSummary(partial, now, true, true)).toBe("暂停 1 把密钥 · 1 小时");
    expect(keyPauseSummary(partial, now, false, true)).toBe("1 key paused · 1h");
  });
});
