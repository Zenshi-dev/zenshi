export interface HudBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

type Viewport = Pick<HudBounds, "width" | "height">;
const MARGIN = 12;
const TITLE_BAR = 44;
const MIN_WIDTH = 400;
const MIN_HEIGHT = 300;

function limit(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** Also accepts the original position-only record and malformed local storage. */
export function fitHud(view: Viewport, saved: unknown = {}): HudBounds {
  const data = saved && typeof saved === "object" ? saved as Partial<HudBounds> : {};
  const number = (value: unknown, fallback: number) =>
    typeof value === "number" && Number.isFinite(value) ? value : fallback;
  const width = limit(number(data.width, 620), MIN_WIDTH, Math.max(1, view.width - 2 * MARGIN));
  const height = limit(number(data.height, 376), MIN_HEIGHT, Math.max(1, view.height - TITLE_BAR - MARGIN));
  return {
    x: limit(number(data.x, view.width - width - 20), MARGIN, Math.max(0, view.width - width - MARGIN)),
    y: limit(number(data.y, 56), TITLE_BAR, Math.max(0, view.height - height - MARGIN)),
    width,
    height,
  };
}

export function changeHud(view: Viewport, origin: HudBounds, kind: "move" | "resize" | "resize-left", dx: number, dy: number): HudBounds {
  if (kind === "move") return fitHud(view, { ...origin, x: origin.x + dx, y: origin.y + dy });
  const left = kind === "resize-left";
  const right = origin.x + origin.width;
  const maxWidth = left ? right - MARGIN : view.width - origin.x - MARGIN;
  const width = limit(origin.width + (left ? -dx : dx), MIN_WIDTH, maxWidth);
  const height = limit(origin.height + dy, MIN_HEIGHT, view.height - origin.y - MARGIN);
  return fitHud(view, { x: left ? right - width : origin.x, y: origin.y, width, height });
}
