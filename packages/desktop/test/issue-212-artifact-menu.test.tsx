import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountArtifactMenu } from "../src/renderer/components/chat/artifact-menu.js";
import { ArtifactCardStack } from "../src/renderer/components/chat/ChatCanvas.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";

// Synthetic layout: the chat ends above a composer, well before the window bottom.
function fixture(initial: "first" | "last" = "first", top = 446.5) {
  const view = Object.assign(new EventTarget(), { innerWidth: 1060, innerHeight: 760 });
  const doc = new EventTarget();
  let resize!: () => void;
  const disconnect = vi.fn();
  vi.stubGlobal("window", view);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    disconnect = disconnect;
  });
  const bounds = { top: 60, bottom: 532, left: 240, right: 1060 };
  const anchor = { top, bottom: top + 28, left: 959, right: 987 };
  const pane = Object.assign(new EventTarget(), { getBoundingClientRect: () => bounds });
  const trigger = {
    closest: (selector: string) => selector === "[data-chat-scroller]" ? pane : null,
    getBoundingClientRect: () => anchor, focus: vi.fn(), contains: (target: unknown) => target === trigger,
  };
  const buttons = Array.from({ length: 4 }, () => ({ focus: vi.fn() }));
  const menu = {
    style: {} as CSSStyleDeclaration, dataset: {} as DOMStringMap,
    showPopover: vi.fn(), hidePopover: vi.fn(), matches: () => true, isConnected: true,
    scrollHeight: 136, clientHeight: 136, offsetHeight: 138,
    get offsetWidth() { return Math.min(176, parseFloat(this.style.maxWidth)); },
    querySelectorAll: () => buttons, contains: (target: unknown) => buttons.includes(target as typeof buttons[number]),
  };
  const close = vi.fn();
  const unmount = mountArtifactMenu(trigger as unknown as HTMLButtonElement, menu as unknown as HTMLDivElement, initial, close);
  const dispatch = (type: string, target: unknown, key?: string) => {
    const event = new Event(type, { cancelable: true });
    Object.defineProperties(event, { target: { value: target }, key: { value: key } });
    doc.dispatchEvent(event);
    return event.defaultPrevented;
  };
  return { view, menu, anchor, bounds, trigger, buttons, resize, close, unmount, disconnect, dispatch,
    scroll: () => pane.dispatchEvent(new Event("scroll")) };
}

afterEach(() => vi.unstubAllGlobals());

describe("#212 artifact action menu", () => {
  it.each([409.5, 446.5])("opens above the lower row at %s, aligned to its trailing edge", (top) => {
    const { menu, anchor, view, unmount } = fixture("first", top);
    expect(menu.showPopover).toHaveBeenCalledOnce();
    expect(menu.dataset.side).toBe("top");
    expect(parseFloat(menu.style.left) + menu.offsetWidth).toBe(anchor.right);
    expect(view.innerHeight - parseFloat(menu.style.bottom)).toBe(anchor.top - 4);
    expect(parseFloat(menu.style.maxHeight)).toBeGreaterThanOrEqual(menu.offsetHeight);
    unmount();
  });

  it("repositions on scroll, composer resize and window resize, then dismisses a hidden trigger", () => {
    const { anchor, bounds, menu, view, scroll, resize, close, unmount } = fixture();
    Object.assign(anchor, { top: 272, bottom: 300 });
    scroll();
    expect(menu.style.top).toBe("304px");
    expect(menu.style.bottom).toBe("auto");
    bounds.bottom = 384;
    resize();
    expect(menu.dataset.side).toBe("top");
    bounds.bottom = 532;
    view.innerHeight = 400;
    view.dispatchEvent(new Event("resize"));
    expect(menu.style.bottom).toBe("132px");
    Object.assign(anchor, { top: 20, bottom: 48 });
    scroll();
    expect(close).toHaveBeenCalledOnce();
    unmount();
  });

  it("caps a narrow split pane and compares full content even after the menu was scrolled", () => {
    const { bounds, anchor, menu, resize, unmount } = fixture();
    Object.assign(bounds, { top: 320, bottom: 560, left: 850, right: 1000 });
    resize();
    expect(menu.style.minWidth).toBe("134px");
    expect(menu.style.maxWidth).toBe("134px");
    expect(menu.style.left).toBe("858px");
    expect(menu.style.maxHeight).toBe("114.5px");
    Object.assign(menu, { offsetHeight: 114, clientHeight: 112 });
    Object.assign(anchor, { top: 460, bottom: 488 });
    bounds.bottom = 620;
    resize();
    expect(menu.dataset.side).toBe("top");
    expect(menu.style.maxHeight).toBe("128px");
    unmount();
  });

  it("uses the larger lower space when neither side fits and tracks the pane's left edge", () => {
    const { bounds, anchor, menu, resize, unmount } = fixture();
    Object.assign(bounds, { top: 330, bottom: 520, left: 735, right: 1030 });
    Object.assign(anchor, { top: 370, bottom: 398, left: 764, right: 792 });
    resize();
    expect(menu.style.left).toBe("743px");
    expect(menu.style.top).toBe("402px");
    expect(menu.style.maxHeight).toBe("110px");
    unmount();
  });

  it("uses the full chat height beside the trigger when the composer leaves only one row below it", () => {
    const { view, bounds, menu, anchor, resize, unmount } = fixture();
    Object.assign(view, { innerHeight: 400, innerWidth: 500 });
    Object.assign(bounds, { left: 0, top: 41, bottom: 172, right: 500 });
    Object.assign(anchor, { top: 86, bottom: 114, left: 435, right: 463 });
    resize();
    expect(menu.dataset.side).toBe("left");
    expect(menu.style.top).toBe("49px");
    expect(menu.style.maxHeight).toBe("115px");
    expect(parseFloat(menu.style.left) + menu.offsetWidth).toBe(anchor.left - 4);
    unmount();
  });

  it("focuses and wraps enabled actions, returns focus on Escape and removes listeners", () => {
    const { trigger, menu, buttons, close, dispatch, unmount, disconnect, scroll, anchor } = fixture("last");
    expect(buttons[3]!.focus).toHaveBeenCalledOnce();
    expect(dispatch("keydown", buttons[3], "ArrowDown")).toBe(true);
    expect(buttons[0]!.focus).toHaveBeenCalledOnce();
    dispatch("keydown", buttons[0], "ArrowUp");
    expect(buttons[3]!.focus).toHaveBeenCalledTimes(2);
    dispatch("keydown", buttons[3], "Home");
    dispatch("keydown", buttons[0], "End");
    expect(buttons[0]!.focus).toHaveBeenCalledTimes(2);
    expect(buttons[3]!.focus).toHaveBeenCalledTimes(3);
    expect(dispatch("keydown", buttons[3], "Escape")).toBe(true);
    expect(trigger.focus).toHaveBeenCalledWith({ preventScroll: true });
    unmount();
    expect(disconnect).toHaveBeenCalledOnce();
    expect(menu.hidePopover).toHaveBeenCalledOnce();
    anchor.top = 600;
    scroll();
    dispatch("pointerdown", {});
    expect(close).toHaveBeenCalledOnce();
  });

  it("dismisses on Tab without trapping focus", () => {
    const { buttons, dispatch, trigger, close, unmount } = fixture();
    expect(dispatch("keydown", buttons[0], "Tab")).toBe(false);
    expect(trigger.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(close).toHaveBeenCalledOnce();
    unmount();
  });

  it.each(["pointerdown", "focusin"])("ignores internal %s and dismisses outside without taking focus", (type) => {
    const { dispatch, buttons, close, trigger, unmount } = fixture();
    expect(buttons[0]!.focus).toHaveBeenCalledOnce();
    dispatch(type, trigger);
    dispatch(type, buttons[3]);
    expect(dispatch("keydown", buttons[0], "Enter")).toBe(false);
    expect(close).not.toHaveBeenCalled();
    dispatch(type, {});
    expect(close).toHaveBeenCalledOnce();
    expect(trigger.focus).not.toHaveBeenCalled();
    unmount();
  });

  it.each([1, 4])("keeps %i independently labelled triggers private in streamer mode", (count) => {
    const artifacts = Array.from({ length: count }, (_, i) => ({
      id: `item-${i}`, kind: "markdown" as const, title: `sample-${i}.md`, path: `/docs/sample-${i}.md`,
      content: "sample content", updatedAt: 1,
    }));
    const html = renderToStaticMarkup(<I18nProvider mode="en-US">
      <ArtifactCardStack artifacts={artifacts} streamerMode onOpen={vi.fn()} onOpenWorkspaceFile={vi.fn()} />
    </I18nProvider>);
    expect(html.match(/aria-label="More actions for File"/g)).toHaveLength(count);
    expect(html.match(/aria-haspopup="menu" aria-expanded="false"/g)).toHaveLength(count);
    expect(new Set(Array.from(html.matchAll(/id="([^"]+-trigger)"/g), (match) => match[1])).size).toBe(count);
    expect(html).not.toMatch(/sample|docs/);
  });
});
