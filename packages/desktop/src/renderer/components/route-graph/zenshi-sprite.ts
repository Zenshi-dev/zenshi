/**
 * Canonical 16x16 original pixel-art SVG geometry for Zenshi, the Zenshi mascot.
 *
 * Unified single source of truth with the CLI startup banner matrix, decomposed
 * into articulated SVG layers (far wing, body, antenna spark, blinking eyes,
 * near wing, and flight trail sparkles) driven exclusively by `--zenshi-mascot-*`
 * CSS custom properties from `design-tokens.css`.
 */

export const ZENSHI_GRID_SIZE = 16;
export const ZENSHI_VIEWBOX = "0 0 16 16" as const;

/**
 * Canonical 16x16 pixel grid for Zenshi:
 * - `.` transparent
 * - `H` warm highlight (antenna tip, upper sheen, wing tips)
 * - `C` coral body & near wing
 * - `D` deep terracotta contour & lower shade
 * - `E` expressive pixel eyes
 * - `S` soft trailing flight sparkles
 */
export const ZENSHI_PIXEL_GRID: readonly string[] = Object.freeze([
  ".......HH.......",
  ".......CC.......",
  "....CCCCCCCC....",
  "...CHHHHHHHHC...",
  "..CHCCCCCCCCCC..",
  ".HHCCCECCCECCCHH",
  "HHCCCEECCEECCCCH",
  "HCCCCCECCCECCCCD",
  ".DCCCCCCCCCCCCD.",
  "..DDCCCCCCCCDD..",
  "...CCCCCCCCCC...",
  "....CCDDDDCC....",
  ".....CC..CC.....",
  "..S..........S..",
  "....S......S....",
  "................",
]);

export type ZenshiPixelToken = "H" | "C" | "D" | "E" | "S" | "W";

/**
 * Semantic CSS variable palette mapping (zero raw hex literals).
 */
export const ZENSHI_COLOR_VARS: Readonly<Record<ZenshiPixelToken, string>> = Object.freeze({
  H: "var(--zenshi-mascot-highlight)",
  C: "var(--zenshi-mascot-body)",
  D: "var(--zenshi-mascot-shade)",
  E: "var(--zenshi-mascot-eye)",
  S: "var(--zenshi-mascot-glow)",
  W: "var(--zenshi-mascot-wing)",
});

export interface ZenshiPixelRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly token: ZenshiPixelToken;
  readonly fill: string;
}

export interface ZenshiWingPivot {
  readonly x: number;
  readonly y: number;
}

export interface ZenshiSpriteGeometry {
  readonly gridSize: number;
  readonly viewBox: string;
  readonly wingFarPivot: ZenshiWingPivot;
  readonly wingNearPivot: ZenshiWingPivot;
  readonly wingFar: readonly ZenshiPixelRect[];
  readonly body: readonly ZenshiPixelRect[];
  readonly antenna: readonly ZenshiPixelRect[];
  readonly eyesOpen: readonly ZenshiPixelRect[];
  readonly eyesClosed: readonly ZenshiPixelRect[];
  readonly wingNear: readonly ZenshiPixelRect[];
  readonly trail: readonly ZenshiPixelRect[];
}

export const WING_FAR_PIVOT: ZenshiWingPivot = Object.freeze({ x: 3, y: 7 });
export const WING_NEAR_PIVOT: ZenshiWingPivot = Object.freeze({ x: 13, y: 7 });

interface RawPixelCell {
  readonly x: number;
  readonly y: number;
  readonly token: ZenshiPixelToken;
}

function mergeHorizontalRuns(cells: readonly RawPixelCell[]): readonly ZenshiPixelRect[] {
  if (cells.length === 0) return Object.freeze([]);
  const sorted = [...cells].sort((a, b) => (a.y !== b.y ? a.y - b.y : a.x - b.x));
  const merged: ZenshiPixelRect[] = [];

  let cur = sorted[0]!;
  let runWidth = 1;

  for (let i = 1; i < sorted.length; i += 1) {
    const next = sorted[i]!;
    if (
      next.y === cur.y &&
      next.token === cur.token &&
      next.x === cur.x + runWidth
    ) {
      runWidth += 1;
    } else {
      merged.push(
        Object.freeze({
          x: cur.x,
          y: cur.y,
          width: runWidth,
          height: 1,
          token: cur.token,
          fill: ZENSHI_COLOR_VARS[cur.token],
        }),
      );
      cur = next;
      runWidth = 1;
    }
  }

  merged.push(
    Object.freeze({
      x: cur.x,
      y: cur.y,
      width: runWidth,
      height: 1,
      token: cur.token,
      fill: ZENSHI_COLOR_VARS[cur.token],
    }),
  );

  return Object.freeze(merged);
}

function isTokenChar(ch: string): ch is Exclude<ZenshiPixelToken, "W"> {
  return ch === "H" || ch === "C" || ch === "D" || ch === "E" || ch === "S";
}

/**
 * Decompose the 16x16 pixel grid into run-length merged, articulated SVG groups
 * suitable for 60fps asymmetric wing-beat animation, blinking eyes, and glow trail.
 */
export function buildZenshiSpriteGeometry(
  grid: readonly string[] = ZENSHI_PIXEL_GRID,
): ZenshiSpriteGeometry {
  const wingFarCells: RawPixelCell[] = [];
  const wingNearCells: RawPixelCell[] = [];
  const antennaCells: RawPixelCell[] = [];
  const bodyCells: RawPixelCell[] = [];
  const eyesOpenCells: RawPixelCell[] = [];
  const trailCells: RawPixelCell[] = [];

  for (let y = 0; y < grid.length; y += 1) {
    const row = grid[y] ?? "";
    for (let x = 0; x < row.length; x += 1) {
      const ch = row[x] ?? ".";
      if (!isTokenChar(ch)) continue;

      if (ch === "S") {
        trailCells.push({ x, y, token: "S" });
        continue;
      }

      if (ch === "E") {
        eyesOpenCells.push({ x, y, token: "E" });
        continue;
      }

      // Antenna stem & spark pixel at top center (rows 0..1)
      if (y <= 1 && x >= 6 && x <= 9) {
        antennaCells.push({ x, y, token: ch === "H" ? "S" : ch });
        continue;
      }

      // Articulated left/far wing (rows 5..8, cols 0..2)
      if (y >= 5 && y <= 8 && x <= 2) {
        const wingToken: ZenshiPixelToken = ch === "C" ? "W" : ch;
        wingFarCells.push({ x, y, token: wingToken });
        continue;
      }

      // Articulated right/near wing (rows 5..8, cols 13..15)
      if (y >= 5 && y <= 8 && x >= 13) {
        const wingToken: ZenshiPixelToken = ch === "C" ? "W" : ch;
        wingNearCells.push({ x, y, token: wingToken });
        continue;
      }

      bodyCells.push({ x, y, token: ch });
    }
  }

  // Blinking closed-eye geometry (crisp 2px horizontal pixel slits at row 6)
  const eyesClosedCells: RawPixelCell[] = [
    { x: 5, y: 6, token: "E" },
    { x: 6, y: 6, token: "E" },
    { x: 9, y: 6, token: "E" },
    { x: 10, y: 6, token: "E" },
  ];

  return Object.freeze({
    gridSize: ZENSHI_GRID_SIZE,
    viewBox: ZENSHI_VIEWBOX,
    wingFarPivot: WING_FAR_PIVOT,
    wingNearPivot: WING_NEAR_PIVOT,
    wingFar: mergeHorizontalRuns(wingFarCells),
    body: mergeHorizontalRuns(bodyCells),
    antenna: mergeHorizontalRuns(antennaCells),
    eyesOpen: mergeHorizontalRuns(eyesOpenCells),
    eyesClosed: mergeHorizontalRuns(eyesClosedCells),
    wingNear: mergeHorizontalRuns(wingNearCells),
    trail: mergeHorizontalRuns(trailCells),
  });
}

/**
 * Frozen precomputed geometry shared across perched and flying Zenshi instances.
 */
export const ZENSHI_SPRITE_GEOMETRY: ZenshiSpriteGeometry = buildZenshiSpriteGeometry();

/**
 * Compute an SVG `transform` string rotating a wing around its shoulder pivot.
 */
export function computeWingFlapTransform(
  pivot: ZenshiWingPivot,
  angleDeg: number,
): string {
  const rounded = Math.round(angleDeg * 100) / 100;
  return `rotate(${rounded} ${pivot.x} ${pivot.y})`;
}
