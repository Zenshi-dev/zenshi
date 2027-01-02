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
      expect(box.height).toBe(60);
      expect(box.width).toBeGreaterThanOrEqual(288);
    }
    expect(top.y + top.height).toBeLessThan(bottom.y);
    expect(bottom.width).toBe(top.width);
  });

  it("distinguishes all live states without motion or injected scripts", () => {
    for (const [phase, icon] of Object.entries({ operating: "pointer", observing: "eye", waiting: "pause", thinking: "dots" })) {
      expect(COMPUTER_CONTROL_HTML).toContain(`[data-phase="${phase}"] .${icon}`);
      expect(COMPUTER_CONTROL_HTML).toContain(`<svg class="${icon}"`);
    }
    for (const html of [COMPUTER_CONTROL_HTML, COMPUTER_RIM_HTML]) {
      expect(html).toContain("prefers-reduced-motion: no-preference");
      expect(html).toContain('data-animate="true"');
      expect(html).not.toMatch(/<script|<iframe|<canvas/);
    }
    expect(COMPUTER_RIM_HTML).toContain("clamp(18px, 2.6vmin, 34px)");
    expect(COMPUTER_CONTROL_HTML).toContain("calc(var(--outer) - var(--inset))");
  });
});
