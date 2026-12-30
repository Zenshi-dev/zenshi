import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_WINDOW_HEIGHT,
  DEFAULT_WINDOW_WIDTH,
  MAX_ZOOM_LEVEL,
  MIN_VISIBLE_PX,
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  MIN_ZOOM_LEVEL,
  ZOOM_STEP,
  type ThemeMode,
} from "../shared/contracts.js";

export interface DisplayWorkArea {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface WindowBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PersistedWindowState {
  readonly x?: number;
  readonly y?: number;
  readonly width: number;
  readonly height: number;
  readonly isMaximized: boolean;
  readonly isFullScreen: boolean;
  readonly zoomLevel: number;
  readonly theme: ThemeMode;
}

export const CASCADE_OFFSET_PX = 28;

export function createDefaultWindowState(): PersistedWindowState {
  return {
    width: DEFAULT_WINDOW_WIDTH,
    height: DEFAULT_WINDOW_HEIGHT,
    isMaximized: false,
    isFullScreen: false,
    zoomLevel: 0,
    theme: "system",
  };
}

export function clampZoomLevel(level: number): number {
  if (!Number.isFinite(level)) return 0;
  const snapped = Math.round(level / ZOOM_STEP) * ZOOM_STEP;
  return Math.max(MIN_ZOOM_LEVEL, Math.min(MAX_ZOOM_LEVEL, snapped));
}

export function stepZoomLevel(current: number, direction: "in" | "out" | "reset"): number {
  if (direction === "reset") return 0;
  const delta = direction === "in" ? ZOOM_STEP : -ZOOM_STEP;
  return clampZoomLevel(current + delta);
}

function intersectionArea(a: WindowBounds, b: DisplayWorkArea): number {
  const left = Math.max(a.x, b.x);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const top = Math.max(a.y, b.y);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  if (right <= left || bottom <= top) return 0;
  return (right - left) * (bottom - top);
}

function hasMinimumVisibility(
  bounds: WindowBounds,
  area: DisplayWorkArea,
  minVisiblePx: number,
): boolean {
  const overlapW = Math.min(bounds.x + bounds.width, area.x + area.width) - Math.max(bounds.x, area.x);
  const overlapH = Math.min(bounds.y + bounds.height, area.y + area.height) - Math.max(bounds.y, area.y);
  const topVisible = bounds.y >= area.y && bounds.y <= area.y + area.height - minVisiblePx;
  return overlapW >= minVisiblePx && overlapH >= minVisiblePx && topVisible;
}

/**
 * Clamp window bounds across multi-monitor work areas so at least `MIN_VISIBLE_PX`
 * (64px) of the window titlebar and content remain reachable on a live display.
 */
export function clampWindowBoundsToDisplays(
  desired: Partial<WindowBounds>,
  displays: readonly DisplayWorkArea[],
  minVisiblePx = MIN_VISIBLE_PX,
): WindowBounds {
  const primary: DisplayWorkArea = displays[0] ?? {
    x: 0,
    y: 0,
    width: DEFAULT_WINDOW_WIDTH,
    height: DEFAULT_WINDOW_HEIGHT,
  };

  const rawWidth =
    typeof desired.width === "number" && Number.isFinite(desired.width)
      ? Math.round(desired.width)
      : DEFAULT_WINDOW_WIDTH;
  const rawHeight =
    typeof desired.height === "number" && Number.isFinite(desired.height)
      ? Math.round(desired.height)
      : DEFAULT_WINDOW_HEIGHT;

  const baseWidth = Math.max(MIN_WINDOW_WIDTH, rawWidth);
  const baseHeight = Math.max(MIN_WINDOW_HEIGHT, rawHeight);

  const hasCoords =
    typeof desired.x === "number" &&
    Number.isFinite(desired.x) &&
    typeof desired.y === "number" &&
    Number.isFinite(desired.y);

  if (!hasCoords) {
    const fittedW = Math.min(baseWidth, Math.max(MIN_WINDOW_WIDTH, primary.width));
    const fittedH = Math.min(baseHeight, Math.max(MIN_WINDOW_HEIGHT, primary.height));
    return {
      x: Math.round(primary.x + (primary.width - fittedW) / 2),
      y: Math.round(primary.y + (primary.height - fittedH) / 2),
      width: fittedW,
      height: fittedH,
    };
  }

  const candidate: WindowBounds = {
    x: Math.round(desired.x!),
    y: Math.round(desired.y!),
    width: baseWidth,
    height: baseHeight,
  };

  // Already adequately visible on at least one display?
  for (const area of displays) {
    if (hasMinimumVisibility(candidate, area, minVisiblePx)) {
      return candidate;
    }
  }

  // Pick the display with largest overlap, or nearest display center.
  let target = primary;
  let bestOverlap = -1;
  for (const area of displays) {
    const overlap = intersectionArea(candidate, area);
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      target = area;
    }
  }

  if (bestOverlap <= 0 && displays.length > 1) {
    const cx = candidate.x + candidate.width / 2;
    const cy = candidate.y + candidate.height / 2;
    let bestDist = Number.POSITIVE_INFINITY;
    for (const area of displays) {
      const acx = area.x + area.width / 2;
      const acy = area.y + area.height / 2;
      const dist = Math.hypot(cx - acx, cy - acy);
      if (dist < bestDist) {
        bestDist = dist;
        target = area;
      }
    }
  }

  const clampedWidth = Math.min(
    Math.max(MIN_WINDOW_WIDTH, candidate.width),
    Math.max(MIN_WINDOW_WIDTH, target.width),
  );
  const clampedHeight = Math.min(
    Math.max(MIN_WINDOW_HEIGHT, candidate.height),
    Math.max(MIN_WINDOW_HEIGHT, target.height),
  );

  const visibleGuard = Math.min(minVisiblePx, clampedWidth, clampedHeight);
  const minX = target.x - clampedWidth + visibleGuard;
  const maxX = target.x + target.width - visibleGuard;
  const minY = target.y;
  const maxY = Math.max(minY, target.y + target.height - visibleGuard);

  return {
    x: Math.round(Math.max(minX, Math.min(maxX, candidate.x))),
    y: Math.round(Math.max(minY, Math.min(maxY, candidate.y))),
    width: clampedWidth,
    height: clampedHeight,
  };
}

/**
 * Compute cascaded coordinates for additional top-level windows without sliding
 * off the active display work area.
 */
export function computeCascadeBounds(
  existing: WindowBounds,
  displays: readonly DisplayWorkArea[],
  offsetPx = CASCADE_OFFSET_PX,
): WindowBounds {
  return clampWindowBoundsToDisplays(
    {
      x: existing.x + offsetPx,
      y: existing.y + offsetPx,
      width: existing.width,
      height: existing.height,
    },
    displays,
  );
}

export function loadWindowState(filePath: string): PersistedWindowState {
  const defaults = createDefaultWindowState();
  try {
    if (!fs.existsSync(filePath)) return defaults;
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>;
    const themeRaw = raw["theme"];
    const theme: ThemeMode =
      themeRaw === "light" || themeRaw === "dark" || themeRaw === "system" ? themeRaw : "system";

    return {
      ...(typeof raw["x"] === "number" && Number.isFinite(raw["x"]) ? { x: Math.round(raw["x"]) } : {}),
      ...(typeof raw["y"] === "number" && Number.isFinite(raw["y"]) ? { y: Math.round(raw["y"]) } : {}),
      width:
        typeof raw["width"] === "number" && Number.isFinite(raw["width"])
          ? Math.max(MIN_WINDOW_WIDTH, Math.round(raw["width"]))
          : defaults.width,
      height:
        typeof raw["height"] === "number" && Number.isFinite(raw["height"])
          ? Math.max(MIN_WINDOW_HEIGHT, Math.round(raw["height"]))
          : defaults.height,
      isMaximized: raw["isMaximized"] === true,
      isFullScreen: raw["isFullScreen"] === true,
      zoomLevel:
        typeof raw["zoomLevel"] === "number" ? clampZoomLevel(raw["zoomLevel"]) : defaults.zoomLevel,
      theme,
    };
  } catch {
    return defaults;
  }
}

export function saveWindowState(filePath: string, state: PersistedWindowState): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tempPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  fs.renameSync(tempPath, filePath);
}
