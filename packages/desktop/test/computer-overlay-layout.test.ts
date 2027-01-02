import { describe, expect, it } from "vitest";
import { controlBounds } from "../src/main/computer-overlay.js";
import { COMPUTER_CONTROL_HTML, COMPUTER_RIM_HTML } from "../src/main/computer-overlay-html.js";

const displays = [
  [1280, 720, 1], [1366, 768, 1], [1920, 1080, 1.25], [2560, 1440, 1.5],
  [3840, 2160, 2], [3440, 1440, 1], [1080, 1920, 1.5], [640, 480, 2],
] as const;

describe("Computer Use status layout", () => {
  it.each(displays)("keeps the stop target on the active %i × %i display at %f scale", (w, h, scale) => {
    const width = Math.round(w / scale);
    const height = Math.round(h / scale) - 50;
    const area = { x: -width, y: -height + 18, width, height };
    const top = controlBounds(area, { x: area.x, y: area.y + height - 1 });
    const bottom = controlBounds(area, { x: top.x + top.width - 18, y: top.y + 10 });
    for (const box of [top, bottom]) {
      expect(box.x).toBeGreaterThanOrEqual(area.x);
      expect(box.x + box.width).toBeLessThanOrEqual(area.x + width);
      expect(box.y).toBeGreaterThanOrEqual(area.y);
      expect(box.y + box.height).toBeLessThanOrEqual(area.y + height);
      expect(box.height).toBe(40);
      expect(box.width).toBe(280);
    }
    expect(top.y + top.height).toBeLessThan(bottom.y);
    expect(bottom.width).toBe(top.width);
  });

  it("bounds long custom labels and keeps the stop target stable", () => {
    const workArea = { x: 32, y: 10, width: 280, height: 460 };
    const anchor = { x: 40, y: 400 };
    const narrow = controlBounds(workArea, anchor, 0);
    const wide = controlBounds(workArea, anchor, 920);
    expect(narrow.width).toBe(152);
    expect(wide.x).toBeGreaterThan(workArea.x);
    expect(wide.x + wide.width).toBe(narrow.x + narrow.width);
  });

  it("uses a single-line control that works without motion or injected scripts", () => {
    expect(COMPUTER_CONTROL_HTML).not.toMatch(/<svg|<kbd|id="detail"/);
    expect(COMPUTER_CONTROL_HTML).toContain('id="label" role="status"');
    for (const html of [COMPUTER_CONTROL_HTML, COMPUTER_RIM_HTML]) {
      expect(html).toContain("prefers-reduced-motion: no-preference");
      expect(html).toContain('data-animate="true"');
      expect(html).not.toMatch(/<script|<iframe|<canvas/);
    }
    expect(COMPUTER_RIM_HTML).toContain("clamp(18px, 2.6vmin, 34px)");
    expect(COMPUTER_CONTROL_HTML).toContain("border-radius: 999px");
    expect(COMPUTER_CONTROL_HTML).toContain("color-scheme: light dark");
  });
});
