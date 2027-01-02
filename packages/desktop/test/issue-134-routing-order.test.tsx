import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDefaultSettings } from "../src/main/workspace-service.js";
import type { ModelEndpointConfig, RoutingPoolConfig } from "../src/shared/contracts.js";
import { SettingsView } from "../src/renderer/components/settings/SettingsView.js";
import {
  beginRoutingDrag,
  handleRoutingOrderKey,
  RoutingOrderHandle,
} from "../src/renderer/components/settings/RoutingOrderHandle.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import { resolveProviderKey } from "../src/renderer/lib/model-grouping.js";
import { providerModelRows, reorderRoutingRows } from "../src/renderer/lib/routing-order.js";

function endpoint(id: string, priority: number, model = id): ModelEndpointConfig {
  return {
    id, model, priority, label: model, baseUrl: `https://${id[0]}.example.test`,
    dialect: "openai-chat", enabled: true, tier: "standard", health: "healthy",
    billing: "local", weight: 1,
  };
}

const endpoints = [
  endpoint("a1", 1), endpoint("b1", 2), endpoint("a2", 3),
  endpoint("c1", 4), endpoint("a3", 5), endpoint("a4", 6, " A1 "),
];
const [a, b, , c] = endpoints.map(resolveProviderKey);
const routing: RoutingPoolConfig = {
  endpoints, providerOrder: [c!, a!], activeGroupId: "model/a2", secretMaskingEnabled: true,
  groups: [{ id: "pool", label: "Pool", strategy: "smart", endpointIds: ["a1", "b1"] }],
};

describe("#134 routing order", () => {
  it("moves providers across multiple rows without changing endpoint priority or selection", () => {
    const moved = reorderRoutingRows(routing, null, [c!, a!, b!], 0, 2)!;
    expect(moved).toEqual({ ...routing, providerOrder: [a, b, c] });
    expect(moved.endpoints).toBe(endpoints);
    expect(routing.providerOrder).toEqual([c, a]);
  });

  it("moves duplicate endpoints with their visible row and keeps other providers in their slots", () => {
    const edits = endpoints.map((ep) => ep.id === "a2" ? { ...ep, contextWindow: 64000 } : ep);
    const moved = reorderRoutingRows({ ...routing, endpoints: edits }, a!, ["a1", "a2", "a3"], 0, 2)!;
    expect(moved.endpoints.map((ep) => ep.id)).toEqual(["a2", "b1", "a3", "c1", "a1", "a4"]);
    expect(moved.endpoints.map((ep) => ep.priority)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(moved.endpoints[0]?.contextWindow).toBe(64000);
    expect(moved.groups).toBe(routing.groups);
    expect(moved.activeGroupId).toBe("model/a2");
    expect(moved.providerOrder).toBe(routing.providerOrder);
    const back = reorderRoutingRows(moved, a!, ["a2", "a3", "a1"], 2, 0)!;
    const rows = providerModelRows(back.endpoints.filter((ep) => resolveProviderKey(ep) === a));
    expect(rows.map((row) => row.map((ep) => ep.id))).toEqual([["a1", "a4"], ["a2"], ["a3"]]);
    expect(endpoints[0]?.priority).toBe(1);
  });

  it("ignores boundary, no-op and stale moves", () => {
    for (const to of [-1, 0, 3]) {
      expect(reorderRoutingRows(routing, null, [c!, a!, b!], 0, to)).toBeUndefined();
    }
    expect(reorderRoutingRows(routing, null, [a!, b!, c!], 0, 1)).toBeUndefined();
    expect(reorderRoutingRows(routing, a!, ["a1", "a3"], 1, 0)).toBeUndefined();
    expect(reorderRoutingRows(routing, a!, ["a1", "b1", "a3"], 0, 1)).toBeUndefined();
  });

  it.each(["en-US", "zh-CN"] as const)("renders localized grips and retains arrow controls in %s", (mode) => {
    const html = renderToStaticMarkup(
      <I18nProvider mode={mode}>
        <SettingsView open modal={false} activeTab="models-routing" settings={{ ...createDefaultSettings(), routing }} />
        <RoutingOrderHandle kind="provider-model" name="a1" index={0} onMove={() => {}} />
      </I18nProvider>,
    );
    expect(html.match(/data-testid="provider-drag-handle"/g)).toHaveLength(3);
    expect(html).toContain('data-testid="provider-model-drag-handle"');
    expect(html).toContain('data-testid="provider-move-up-btn"');
    expect(html).toContain('data-testid="provider-move-down-btn"');
    expect(html).toContain('aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"');
    expect(html).toContain(mode === "zh-CN" ? "拖动调整 a1 的顺序" : "Drag to reorder a1");
  });
});

describe("#134 keyboard ordering", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("leaves plain arrows alone and restores focus only when lost during a move", () => {
    const body = {};
    const doc = { body, activeElement: body };
    const handle = {
      isConnected: true,
      focus: vi.fn(() => { doc.activeElement = handle; }),
      scrollIntoView: vi.fn(),
    };
    const move = vi.fn();
    const preventDefault = vi.fn();
    const press = (key: string, altKey: boolean) => handleRoutingOrderKey({
      key, altKey, currentTarget: handle, preventDefault, stopPropagation: vi.fn(),
    } as unknown as React.KeyboardEvent<HTMLButtonElement>, 1, move);
    vi.stubGlobal("document", doc);
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => cb(0));
    press("ArrowUp", false);
    expect(preventDefault).not.toHaveBeenCalled();
    expect(move).not.toHaveBeenCalled();
    press("ArrowDown", true);
    expect(move).toHaveBeenLastCalledWith(2);
    expect(handle.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(handle.scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    doc.activeElement = {};
    press("ArrowUp", true);
    expect(move).toHaveBeenLastCalledWith(0);
    expect(handle.focus).toHaveBeenCalledTimes(1);
    expect(handle.scrollIntoView).toHaveBeenCalledTimes(1);
  });
});

function dragFixture(from = 0) {
  let frame: FrameRequestCallback | undefined;
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { frame = cb; return 1; });
  vi.stubGlobal("cancelAnimationFrame", () => { frame = undefined; });
  const tick = () => { const cb = frame; frame = undefined; cb?.(0); };
  const scroll = {
    scrollTop: 0,
    getBoundingClientRect: () => ({ top: 0, bottom: 180, height: 180 }),
  };
  const list = {
    querySelectorAll: () => rows,
    getBoundingClientRect: () => ({ top: -scroll.scrollTop, bottom: 240 - scroll.scrollTop }),
  };
  const rows = [40, 100, 40, 60].map((height, i) => ({
    parentElement: list,
    dataset: {} as Record<string, string>,
    getBoundingClientRect: () => ({ top: [0, 40, 140, 180][i]! - scroll.scrollTop, height }),
  }));
  const handle = Object.assign(new EventTarget(), {
    isConnected: true,
    closest: (selector: string) => selector === "[data-routing-row]" ? rows[from] : scroll,
    setPointerCapture: vi.fn(), hasPointerCapture: () => true, releasePointerCapture: vi.fn(),
  });
  const pointer = (type: string, clientY: number, pointerId = 1) => Object.assign(new Event(type), {
    clientY, pointerId, button: 0, isPrimary: true,
  }) as PointerEvent;
  const send = (type: string, y: number, id?: number) => handle.dispatchEvent(pointer(type, y, id));
  const move = vi.fn();
  const cancel = beginRoutingDrag(handle as unknown as HTMLButtonElement,
    pointer("pointerdown", rows[from]!.getBoundingClientRect().top + 20), move);
  return { rows, scroll, tick, send, handle, move, cancel };
}

describe("#134 pointer ordering", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows an insertion line after the midpoint, then saves only the release position", () => {
    const { rows, tick, send, move, handle } = dragFixture();
    send("pointermove", 91);
    tick();
    expect(rows[0]!.dataset.sort).toBe("dragging");
    expect(rows[1]!.dataset.sort).toBe("after");
    expect(move).not.toHaveBeenCalled();
    send("pointerup", 162, 2);
    expect(move).not.toHaveBeenCalled();
    send("pointerup", 162);
    expect(move).toHaveBeenCalledExactlyOnceWith(2);
    expect(handle.releasePointerCapture).toHaveBeenCalledWith(1);
    expect(rows.every((row) => !row.dataset.sort)).toBe(true);
  });

  it("scrolls at both edges while held still and stops at the list bounds", () => {
    const { rows, scroll, tick, send, move } = dragFixture(1);
    send("pointermove", 179);
    for (let i = 0; i < 10; i++) tick();
    expect(scroll.scrollTop).toBe(60);
    expect(rows[3]!.dataset.sort).toBe("after");
    send("pointermove", 1);
    for (let i = 0; i < 10; i++) tick();
    expect(scroll.scrollTop).toBe(0);
    expect(rows[3]!.dataset.sort).toBeUndefined();
    expect(rows[0]!.dataset.sort).toBe("before");
    send("pointerup", 1);
    expect(move).toHaveBeenCalledExactlyOnceWith(0);
  });

  it.each(["pointercancel", "lostpointercapture", "Escape", "blur", "unmount", "tap"])(
    "clears feedback without saving on %s", (reason) => {
      const { rows, send, tick, move, cancel } = dragFixture();
      send("pointermove", reason === "tap" ? 22 : 175);
      tick();
      if (reason === "Escape") {
        const escape = Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" });
        window.dispatchEvent(escape);
        expect(escape.defaultPrevented).toBe(true);
      } else if (reason === "blur") window.dispatchEvent(new Event("blur"));
      else if (reason === "unmount") cancel?.();
      else if (reason !== "tap") send(reason, 175);
      send("pointerup", 175);
      tick();
      expect(move).not.toHaveBeenCalled();
      expect(rows.every((row) => !row.dataset.sort)).toBe(true);
    },
  );
});
