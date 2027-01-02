import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { movingIntoMenu, submenuPosition, TitlebarSubmenu } from "../src/renderer/components/chrome/TitlebarSubmenu.js";

const view = { width: 500, height: 400 };
const row = { left: 185, right: 431, top: 286, bottom: 314 };
describe("#207 quick menu", () => {
  it("overlaps the trigger on the available side and shifts above the bottom edge", () => {
    expect(submenuPosition(row, 176, 188, view)).toEqual({ side: "left", left: 13, top: 204 });
    expect(submenuPosition({ ...row, left: 25, right: 250 }, 160, 66, view))
      .toEqual({ side: "right", left: 246, top: 286 });
    expect(submenuPosition({ ...row, top: -10 }, 176, 130, view).top).toBe(8);
  });
  it("protects diagonal pointer movement toward either panel, without trapping unrelated rows", () => {
    const from = { x: 300, y: 285 };
    const left = { left: 13, right: 189, top: 204, bottom: 392 };
    expect(movingIntoMenu(from, { x: 231, y: 320 }, left)).toBe(true);
    expect(movingIntoMenu(from, { x: 280, y: 320 }, left)).toBe(false);
    expect(movingIntoMenu(from, { x: 357, y: 290 }, left)).toBe(false);
    expect(movingIntoMenu(from, { x: 365, y: 275 }, { ...left, left: 410, right: 570 })).toBe(true);
  });
  it.each(["split", "copy", "fork", "plugins"] as const)("associates the %s menu with one expandable trigger", (name) => {
    const markup = renderToStaticMarkup(<TitlebarSubmenu name={name} icon={null} label={name} open onOpen={vi.fn()}>
      <button type="button" role="menuitem">Item</button>
    </TitlebarSubmenu>);
    expect(markup).toContain(`data-submenu="${name}"`);
    expect(markup).toContain('aria-expanded="true"');
    expect(markup).toContain('aria-haspopup="menu"');
    expect(markup).toContain(`data-testid="titlebar-${name}-submenu"`);
    expect(markup).toContain(`id="${markup.match(/aria-controls="([^"]+)"/)?.[1]}"`);
    expect(markup).toContain('popover="manual"');
  });
});
