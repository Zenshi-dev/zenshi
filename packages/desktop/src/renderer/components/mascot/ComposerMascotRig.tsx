import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  MascotCompanionStyle,
  PluginMascotContract,
  ReasoningEffort,
} from "../../../shared/contracts.js";

/**
 * Zenshi Exclusive Composer-Roof Pixel Monster Mascot Rig:
 * "星花墨灵" (Starflower Ink Spirit) & Swarm Star-Sprout Companions.
 *
 * Clean-room flat-block voxel sprite rig (`PX = 3`, zero outlines, integer grid
 * seam squash-and-stretch, 4-phase articulated Pinwheel-Starflower Crest,
 * 9 cursor/caret-tracking pixel eye states, 6px dangling rim legs, 5-stage
 * poke combo + solar-aurora easter egg, hover-rub petting, drag/hop ballistics,
 * shy peek yield behind open composer menus, and 0 Hz deep sleep).
 *
 * 100% tokenized via `--zenshi-spirit-*` CSS custom properties (zero raw colors).
 */

export type MascotPoseId =
  | "idle"
  | "walk"
  | "typing"
  | "pondering"
  | "streaming"
  | "tool-search"
  | "tool-bash"
  | "tool-shield"
  | "goal"
  | "swarm"
  | "happy"
  | "pet"
  | "jiggle"
  | "tilt"
  | "wow"
  | "sulk"
  | "treat"
  | "error"
  | "dangle"
  | "peek"
  | "sleep";

export type MascotEmoteId =
  | "none"
  | "heart"
  | "spark"
  | "question"
  | "exclaim"
  | "zzz"
  | "note"
  | "sweat"
  | "vein";

export type MascotEyeMode =
  | "center"
  | "lookL"
  | "lookR"
  | "lookDownL"
  | "lookDown"
  | "lookDownR"
  | "blink"
  | "happy"
  | "focused"
  | "dizzy";

export interface MascotPixelRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly fill: string;
}

interface RawCell {
  readonly x: number;
  readonly y: number;
  readonly fill: string;
}

export interface ComposerMascotRigProps {
  readonly styleMode: MascotCompanionStyle;
  readonly pluginMascots?: readonly PluginMascotContract[];
  readonly isStreaming: boolean;
  readonly isThinking?: boolean;
  readonly hasError?: boolean;
  readonly hasPendingApproval?: boolean;
  readonly activeToolName?: string;
  readonly activeGoalRunning?: boolean;
  readonly swarmWorkerCount?: number;
  readonly reasoningEffort?: ReasoningEffort;
  readonly draftText: string;
  readonly caretRatio: number;
  readonly isInputFocused: boolean;
  readonly yieldPeek: boolean;
  readonly reducedMotion?: boolean;
}

function mergeCellsToRects(cells: readonly RawCell[]): readonly MascotPixelRect[] {
  if (cells.length === 0) return [];
  const dedup = new Map<string, RawCell>();
  for (const c of cells) {
    if (c.x < 0 || c.x >= 28 || c.y < 0 || c.y >= 22) continue;
    dedup.set(`${c.x},${c.y}`, c);
  }
  const sorted = [...dedup.values()].sort((a, b) => (a.y !== b.y ? a.y - b.y : a.x - b.x));
  if (sorted.length === 0) return [];

  const out: MascotPixelRect[] = [];
  let cur = sorted[0]!;
  let w = 1;
  for (let i = 1; i < sorted.length; i += 1) {
    const next = sorted[i]!;
    if (next.y === cur.y && next.fill === cur.fill && next.x === cur.x + w) {
      w += 1;
    } else {
      out.push({ x: cur.x, y: cur.y, width: w, height: 1, fill: cur.fill });
      cur = next;
      w = 1;
    }
  }
  out.push({ x: cur.x, y: cur.y, width: w, height: 1, fill: cur.fill });
  return out;
}

/**
 * Integer grid squash-and-stretch preserving razor-sharp square pixels (never
 * warping square pixels into non-uniform rectangles).
 */
export function squashBodyCells(
  cells: readonly RawCell[],
  sqW: -1 | 0 | 1 | 2,
  sqH: -1 | 0 | 1,
  footBaselineY = 14,
): readonly RawCell[] {
  if (sqW === 0 && sqH === 0) return cells;
  const centerX = 11;
  const result: RawCell[] = [];

  for (const c of cells) {
    // Keep dangling leg pegs anchored below footBaselineY un-squashed
    if (c.y >= footBaselineY) {
      result.push(c);
      continue;
    }
    let ny = c.y;
    if (sqH === -1) {
      // Compress 1 interior torso row (drop row 10, shift upper rows down +1)
      if (c.y === 10) continue;
      if (c.y < 10) ny = c.y + 1;
    } else if (sqH === 1) {
      // Stretch 1 interior torso row upward
      if (c.y <= 9) ny = c.y - 1;
      if (c.y === 10) {
        result.push({ x: c.x, y: 9, fill: c.fill });
      }
    }

    if (sqW > 0) {
      if (c.x < centerX) {
        result.push({ x: c.x - 1, y: ny, fill: c.fill });
        if (c.x === centerX - 1) result.push({ x: c.x, y: ny, fill: c.fill });
      } else {
        result.push({ x: c.x + 1, y: ny, fill: c.fill });
        if (c.x === centerX) result.push({ x: c.x, y: ny, fill: c.fill });
      }
    } else if (sqW < 0) {
      if (c.x === centerX - 1) continue;
      result.push({ x: c.x < centerX ? c.x + 1 : c.x, y: ny, fill: c.fill });
    } else {
      result.push({ x: c.x, y: ny, fill: c.fill });
    }
  }
  return result;
}

export function resolveMascotLifecyclePose(input: {
  readonly yieldPeek: boolean;
  readonly isDragging: boolean;
  readonly overridePose: MascotPoseId | null;
  readonly hasError: boolean;
  readonly hasPendingApproval: boolean;
  readonly isThinking: boolean;
  readonly isStreaming: boolean;
  readonly activeToolName?: string;
  readonly activeGoalRunning: boolean;
  readonly swarmWorkerCount: number;
  readonly recentlyTyped: boolean;
  readonly isSleeping: boolean;
  readonly isWalking: boolean;
}): MascotPoseId {
  if (input.isDragging) return "dangle";
  if (input.yieldPeek) return "peek";
  if (input.overridePose) return input.overridePose;
  if (input.hasError) return "error";
  if (input.hasPendingApproval) return "tool-shield";
  if (input.activeToolName) {
    const tool = input.activeToolName.toLowerCase();
    if (tool.includes("bash") || tool.includes("terminal")) return "tool-bash";
    if (tool.includes("grep") || tool.includes("glob") || tool.includes("read") || tool.includes("search")) {
      return "tool-search";
    }
  }
  if (input.isThinking) return "pondering";
  if (input.isStreaming) return "streaming";
  if (input.activeGoalRunning) return "goal";
  if (input.swarmWorkerCount > 0 && input.isWalking) return "swarm";
  if (input.recentlyTyped) return "typing";
  if (input.isSleeping) return "sleep";
  if (input.isWalking) return "walk";
  return "idle";
}

interface PaletteVars {
  readonly body: string;
  readonly highlight: string;
  readonly shade: string;
  readonly eye: string;
  readonly pupil: string;
  readonly crest: string;
  readonly crestCore: string;
  readonly blush: string;
}

export function getCoatVars(styleMode: "obsidian" | "cobalt"): PaletteVars {
  if (styleMode === "cobalt") {
    return {
      body: "var(--zenshi-spirit-cobalt-body)",
      highlight: "var(--zenshi-spirit-cobalt-highlight)",
      shade: "var(--zenshi-spirit-cobalt-shade)",
      eye: "var(--zenshi-spirit-cobalt-eye)",
      pupil: "var(--zenshi-spirit-cobalt-pupil)",
      crest: "var(--zenshi-spirit-cobalt-crest)",
      crestCore: "var(--zenshi-spirit-crest-core)",
      blush: "var(--zenshi-spirit-blush)",
    };
  }
  return {
    body: "var(--zenshi-spirit-body)",
    highlight: "var(--zenshi-spirit-highlight)",
    shade: "var(--zenshi-spirit-shade)",
    eye: "var(--zenshi-spirit-eye)",
    pupil: "var(--zenshi-spirit-pupil)",
    crest: "var(--zenshi-spirit-crest)",
    crestCore: "var(--zenshi-spirit-crest-core)",
    blush: "var(--zenshi-spirit-blush)",
  };
}

const AURORA_BANDS = [
  "var(--zenshi-spirit-aurora-1)",
  "var(--zenshi-spirit-aurora-2)",
  "var(--zenshi-spirit-aurora-3)",
  "var(--zenshi-spirit-aurora-4)",
  "var(--zenshi-spirit-aurora-5)",
] as const;

function buildEmoteCells(emote: MascotEmoteId, ox: number, oy: number): RawCell[] {
  const cells: RawCell[] = [];
  const put = (dx: number, dy: number, fill: string) => cells.push({ x: ox + dx, y: oy + dy, fill });
  const warm = "var(--zenshi-spirit-prop-warm)";
  const blush = "var(--zenshi-spirit-blush)";
  const cyan = "var(--zenshi-spirit-crest-core)";

  switch (emote) {
    case "heart": {
      const rows = [".BB.BB.", "BBBBBBB", "BBBBBBB", ".BBBBB.", "..BBB..", "...B..."];
      rows.forEach((r, y) =>
        [...r].forEach((ch, x) => {
          if (ch === "B") put(x, y, blush);
        }),
      );
      break;
    }
    case "spark": {
      const rows = ["..W..", "..W..", "WWCWW", "..W..", "..W.."];
      rows.forEach((r, y) =>
        [...r].forEach((ch, x) => {
          if (ch === "W") put(x, y, warm);
          else if (ch === "C") put(x, y, cyan);
        }),
      );
      break;
    }
    case "question": {
      const rows = [".WWW.", "W...W", "...W.", "..W..", ".....", "..W.."];
      rows.forEach((r, y) =>
        [...r].forEach((ch, x) => {
          if (ch === "W") put(x, y, warm);
        }),
      );
      break;
    }
    case "exclaim": {
      const rows = [".W.", ".W.", ".W.", ".W.", "...", ".W."];
      rows.forEach((r, y) =>
        [...r].forEach((ch, x) => {
          if (ch === "W") put(x, y, blush);
        }),
      );
      break;
    }
    case "zzz": {
      const rows = ["CCC..", "..C..", ".C...", "CCC..", "....c", "...c."];
      rows.forEach((r, y) =>
        [...r].forEach((ch, x) => {
          if (ch === "C" || ch === "c") put(x, y, cyan);
        }),
      );
      break;
    }
    case "note": {
      const rows = ["..CCCC", "..C..C", "..C..C", ".CC.CC", ".CC..."];
      rows.forEach((r, y) =>
        [...r].forEach((ch, x) => {
          if (ch === "C") put(x, y, cyan);
        }),
      );
      break;
    }
    case "sweat": {
      const rows = [".C.", "CCC", "CCC", ".C."];
      rows.forEach((r, y) =>
        [...r].forEach((ch, x) => {
          if (ch === "C") put(x, y, cyan);
        }),
      );
      break;
    }
    case "vein": {
      const rows = ["B.B.B", ".B.B.", "BB.BB", ".B.B.", "B.B.B"];
      rows.forEach((r, y) =>
        [...r].forEach((ch, x) => {
          if (ch === "B") put(x, y, blush);
        }),
      );
      break;
    }
    default:
      break;
  }
  return cells;
}

/**
 * Assemble a complete 28x20 logical pixel frame (`PX = 3` -> `84 x 60px`) for
 * Zenshi's Starflower Ink Spirit monster.
 * Torso bottom sits at `y = 14`; stubby legs occupy `y = 15..16` (`6px` dangling over composer rim!).
 */
export function buildStarflowerSpiritFrame(opts: {
  readonly coat: PaletteVars;
  readonly pose: MascotPoseId;
  readonly eyeMode: MascotEyeMode;
  readonly crestPhase: number;
  readonly tick: number;
  readonly sqW: -1 | 0 | 1 | 2;
  readonly sqH: -1 | 0 | 1;
  readonly auroraActive: boolean;
  readonly emote: MascotEmoteId;
}): readonly MascotPixelRect[] {
  const { coat, pose, eyeMode, crestPhase, tick, sqW, sqH, auroraActive, emote } = opts;
  const cells: RawCell[] = [];
  const bodyFillAt = (x: number, y: number, fallback: string): string => {
    if (!auroraActive) return fallback;
    const idx = Math.abs((x + y + tick) % AURORA_BANDS.length);
    return AURORA_BANDS[idx] ?? fallback;
  };
  const put = (x: number, y: number, fill: string) => cells.push({ x, y, fill });

  const isPeek = pose === "peek";
  const isSleep = pose === "sleep";
  const breathSink =
    (pose === "idle" || pose === "typing") && tick % 18 >= 15 ? 1 : 0;
  const bounceY =
    pose === "streaming" || pose === "jiggle"
      ? -(tick % 2)
      : pose === "walk" || pose === "swarm"
        ? -(tick % 2)
        : isPeek
          ? 3
          : breathSink;

  // Clean crown top (`centerX = 11`, `crownY = 6 + bounceY`) without top flower crest.
  const crownTop = 6 + bounceY;
  void crestPhase;

  // 2. Chamfered Flat-Block Spirit-Monster Torso (`cols 5..17`, `rows 6..14` + `bounceY`)
  // Chunky voxel monster silhouette (13 cells wide x 9 cells tall, zero outline)
  for (let ry = 0; ry <= 8; ry += 1) {
    const y = crownTop + ry;
    if (isPeek && y > 14) continue;
    const inset = ry === 0 ? 2 : ry === 1 || ry === 8 ? 1 : 0;
    const x0 = 5 + inset;
    const x1 = 17 - inset;
    for (let x = x0; x <= x1; x += 1) {
      let fill = coat.body;
      if (ry === 0 || (ry === 1 && (x === x0 || x === x1))) {
        fill = coat.highlight;
      } else if (ry === 8 || (ry === 7 && (x === x0 || x === x1))) {
        fill = coat.shade;
      }
      put(x, y, bodyFillAt(x, y, fill));
    }
  }

  // 3. Articulated Spirit Winglets / Stubby Monster Arms (`cols 3..4` and `cols 18..19`)
  if (!isPeek && !isSleep) {
    const raiseL =
      pose === "happy" ||
      pose === "pet" ||
      pose === "wow" ||
      pose === "dangle" ||
      pose === "swarm" ||
      (pose === "jiggle" && tick % 2 === 0);
    const raiseR =
      pose === "happy" ||
      pose === "pet" ||
      pose === "wow" ||
      pose === "dangle" ||
      pose === "goal" ||
      pose === "pondering" ||
      (pose === "jiggle" && tick % 2 === 1);
    const armYL = crownTop + (raiseL ? 2 : 4);
    const armYR = crownTop + (raiseR ? 2 : 4);

    for (let dy = 0; dy < 2; dy += 1) {
      put(3, armYL + dy, bodyFillAt(3, armYL + dy, dy === 0 ? coat.highlight : coat.body));
      put(4, armYL + dy, bodyFillAt(4, armYL + dy, coat.body));
      put(18, armYR + dy, bodyFillAt(18, armYR + dy, coat.body));
      put(19, armYR + dy, bodyFillAt(19, armYR + dy, dy === 1 ? coat.shade : coat.body));
    }
  }

  // 4. Expressive Pixel Monster Eyes (`left eye base x=7..8`, `right eye base x=14..15`, `y=crownTop+3..5`)
  const eyeY = crownTop + 3;
  if (pose === "sulk") {
    // Turned-away back of head (no front eyes, subtle back crease)
    put(10, eyeY + 1, coat.shade);
    put(11, eyeY + 1, coat.shade);
    put(12, eyeY + 1, coat.shade);
  } else if (isSleep || eyeMode === "blink") {
    // Horizontal closed-lid pixel slits
    put(7, eyeY + 1, coat.eye);
    put(8, eyeY + 1, coat.eye);
    put(14, eyeY + 1, coat.eye);
    put(15, eyeY + 1, coat.eye);
  } else if (eyeMode === "happy" || pose === "pet" || pose === "happy" || pose === "treat") {
    // Happy curved `^ ^` pixel arcs + rosy cheek pixels!
    put(7, eyeY + 1, coat.eye);
    put(8, eyeY, coat.eye);
    put(9, eyeY + 1, coat.eye);
    put(13, eyeY + 1, coat.eye);
    put(14, eyeY, coat.eye);
    put(15, eyeY + 1, coat.eye);
    put(6, eyeY + 2, coat.blush);
    put(16, eyeY + 2, coat.blush);
  } else if (eyeMode === "dizzy" || pose === "error") {
    // `x x` dizzy pixel eyes
    put(7, eyeY, coat.eye);
    put(9, eyeY, coat.eye);
    put(8, eyeY + 1, coat.eye);
    put(7, eyeY + 2, coat.eye);
    put(9, eyeY + 2, coat.eye);

    put(13, eyeY, coat.eye);
    put(15, eyeY, coat.eye);
    put(14, eyeY + 1, coat.eye);
    put(13, eyeY + 2, coat.eye);
    put(15, eyeY + 2, coat.eye);
  } else {
    // Crisp 2x3 vertical monster eyes with shifting catchlight / gaze offset
    const shiftX =
      eyeMode === "lookL" || eyeMode === "lookDownL"
        ? -1
        : eyeMode === "lookR" || eyeMode === "lookDownR"
          ? 1
          : 0;
    const shiftY =
      eyeMode === "lookDown" || eyeMode === "lookDownL" || eyeMode === "lookDownR"
        ? 1
        : 0;

    for (const baseX of [7 + shiftX, 14 + shiftX]) {
      for (let dy = 0; dy < 3; dy += 1) {
        if (isPeek && eyeY + shiftY + dy > 14) continue;
        put(baseX, eyeY + shiftY + dy, coat.eye);
        put(baseX + 1, eyeY + shiftY + dy, coat.eye);
      }
      // Starlight pupil catchlight
      const catchY = eyeY + shiftY + (shiftY > 0 ? 2 : 0);
      const catchX = shiftX < 0 ? baseX : baseX + 1;
      if (!isPeek || catchY <= 14) {
        put(catchX, catchY, coat.pupil);
      }
    }

    if (eyeMode === "focused" || pose === "goal" || pose === "tool-bash") {
      // Determined angled brows
      put(7 + shiftX, eyeY, coat.shade);
      put(15 + shiftX, eyeY, coat.shade);
    }
  }

  // 5. Four Stubby Dangling Monster Peg Legs (`y = 15..16` — dangling 6px over composer top border!)
  if (!isPeek && !isSleep) {
    const legCols = [7, 9, 13, 15] as const;
    legCols.forEach((lx, idx) => {
      const lift =
        pose === "dangle"
          ? (tick + idx) % 2
          : pose === "walk" || pose === "swarm"
            ? (tick + idx) % 2
            : 0;
      put(lx, 15 - lift, coat.shade);
      if (lift === 0) {
        put(lx, 16, coat.body);
      }
    });
  }

  // 6. Context-Aware Pixel Props (Ink-brush, Magnifier, Console, Shield, Coffee Mug, Banner)
  const propWarm = "var(--zenshi-spirit-prop-warm)";
  const propWood = "var(--zenshi-spirit-prop-wood)";
  const propLeaf = "var(--zenshi-spirit-prop-leaf)";

  if (pose === "streaming" || pose === "typing") {
    // Glowing pixel ink-quill & floating sheet on right
    put(20, crownTop + 4, propWarm);
    put(21, crownTop + 3, propWarm);
    put(22, crownTop + 2, coat.crestCore);
  } else if (pose === "tool-search") {
    // Pixel magnifying glass
    put(20, crownTop + 2, coat.crestCore);
    put(21, crownTop + 2, coat.crestCore);
    put(20, crownTop + 3, coat.crestCore);
    put(21, crownTop + 3, coat.eye);
    put(22, crownTop + 4, propWood);
  } else if (pose === "tool-bash") {
    // Tiny `>_` console tile
    for (let px = 20; px <= 23; px += 1) {
      for (let py = crownTop + 2; py <= crownTop + 5; py += 1) {
        put(px, py, coat.shade);
      }
    }
    put(21, crownTop + 3, propLeaf);
    put(22, crownTop + 4, propLeaf);
  } else if (pose === "tool-shield") {
    // Cobalt pixel approval shield
    put(20, crownTop + 2, coat.crestCore);
    put(21, crownTop + 2, coat.crestCore);
    put(22, crownTop + 2, coat.crestCore);
    put(20, crownTop + 3, coat.crest);
    put(21, crownTop + 3, coat.eye);
    put(22, crownTop + 3, coat.crest);
    put(21, crownTop + 4, coat.crest);
  } else if (pose === "treat") {
    // Steaming pixel coffee mug
    put(20, crownTop + 4, coat.eye);
    put(21, crownTop + 4, coat.eye);
    put(20, crownTop + 5, propWood);
    put(21, crownTop + 5, propWood);
    put(22, crownTop + 4, coat.eye);
    if (tick % 2 === 0) put(20, crownTop + 2, coat.crestCore);
    else put(21, crownTop + 2, coat.crestCore);
  } else if (pose === "goal" || pose === "swarm") {
    // Rallying starlight banner / flame
    put(20, crownTop + 1, propWarm);
    put(20, crownTop + 2, propWood);
    put(20, crownTop + 3, propWood);
    put(20, crownTop + 4, propWood);
    put(21, crownTop + 1, propWarm);
    put(22, crownTop + 1, coat.blush);
    put(21, crownTop + 2, propWarm);
  }

  // Apply integer grid seam squash-and-stretch before adding floating emote symbol
  const squashed = squashBodyCells(cells, sqW, sqH, 15);
  const withEmote =
    emote !== "none" ? [...squashed, ...buildEmoteCells(emote, 19, 1)] : squashed;

  return mergeCellsToRects(withEmote);
}

/**
 * Miniature `10x9` (`PX = 2` -> `20x18px`) Swarm Star-Sprout companion sprite
 * that hops out onto the composer roof whenever Swarm workers are active!
 */
function buildMiniSproutRects(tick: number, index: number): readonly MascotPixelRect[] {
  const cells: RawCell[] = [];
  const bounce = (tick + index) % 2 === 0 ? 0 : -1;
  const body =
    index % 2 === 0
      ? "var(--zenshi-spirit-cobalt-body)"
      : "var(--zenshi-spirit-body)";
  const eye = "var(--zenshi-spirit-eye)";

  // Compact 6x4 body (clean crown, no bud)
  for (let y = 2; y <= 5; y += 1) {
    for (let x = 2; x <= 7; x += 1) {
      cells.push({ x, y: y + bounce, fill: body });
    }
  }
  cells.push({ x: 3, y: 3 + bounce, fill: eye });
  cells.push({ x: 6, y: 3 + bounce, fill: eye });
  // 2 tiny dangling feet (`y = 6..7`)
  cells.push({ x: 3, y: 6, fill: body });
  cells.push({ x: 6, y: 6, fill: body });
  return mergeCellsToRects(cells);
}

/**
 * Time-of-day pixel desk habitat prop (`8x8` at `PX = 3` -> `24x24px`) anchored
 * quietly on the right corner of the composer roof.
 */
function buildHabitatPropRects(hour: number, tick: number): readonly MascotPixelRect[] {
  const cells: RawCell[] = [];
  const put = (x: number, y: number, fill: string) => cells.push({ x, y, fill });
  const wood = "var(--zenshi-spirit-prop-wood)";
  const leaf = "var(--zenshi-spirit-prop-leaf)";
  const warm = "var(--zenshi-spirit-prop-warm)";
  const light = "var(--zenshi-spirit-eye)";
  const cyan = "var(--zenshi-spirit-crest-core)";

  if (hour >= 6 && hour < 12) {
    // Morning steaming ceramic espresso cup (high contrast on both light & dark canvases)
    if (tick % 2 === 0) put(3, 1, cyan);
    else put(4, 1, cyan);
    for (let x = 2; x <= 5; x += 1) {
      put(x, 3, wood);
      put(x, 4, warm);
      put(x, 5, warm);
    }
    put(6, 4, warm);
    for (let x = 1; x <= 6; x += 1) put(x, 6, wood);
  } else if (hour >= 12 && hour < 18) {
    // Afternoon potted star-sprout plant
    put(3, 1, leaf);
    put(5, 1, leaf);
    put(4, 2, leaf);
    put(3, 2, leaf);
    put(4, 3, leaf);
    for (let x = 2; x <= 6; x += 1) put(x, 4, wood);
    for (let x = 3; x <= 5; x += 1) {
      put(x, 5, wood);
      put(x, 6, wood);
    }
  } else {
    // Evening / Night warm desk lantern / star-jar
    put(3, 1, wood);
    put(4, 1, wood);
    for (let y = 2; y <= 5; y += 1) {
      put(2, y, cyan);
      put(5, y, cyan);
      put(3, y, tick % 4 === 0 ? light : warm);
      put(4, y, warm);
    }
    for (let x = 2; x <= 5; x += 1) put(x, 6, wood);
  }

  return mergeCellsToRects(cells);
}

export function resolvePluginMascot(style: MascotCompanionStyle, mascots?: readonly PluginMascotContract[]) {
  if (!style.startsWith("plugin:")) return undefined;
  const id = style.slice("plugin:".length);
  return mascots?.find((mascot) => mascot.id === id || mascot.id === style);
}

export function pluginFramePosition(frame: string | undefined, index: number) {
  const [x, y] = frame?.split(",") ?? [];
  const col = Number.parseInt(x ?? "", 10);
  const row = Number.parseInt(y ?? "", 10);
  return {
    col: Number.isFinite(col) && (y !== undefined || /^\d+$/.test(x ?? "")) ? col : index,
    row: Number.isFinite(row) ? row : 0,
  };
}

function PluginSpriteSheetRenderer({
  mascot,
  pose,
  reducedMotion,
}: {
  readonly mascot: PluginMascotContract;
  readonly pose: MascotPoseId;
  readonly reducedMotion: boolean;
}) {
  const poseSpec = useMemo(() => {
    return (
      mascot.poses[pose] ??
      mascot.poses["idle"] ??
      Object.values(mascot.poses)[0] ?? { frames: [] }
    );
  }, [mascot.poses, pose]);

  const frames = poseSpec.frames;
  const fps = Math.max(1, Math.min(30, poseSpec.fps ?? mascot.defaultFps ?? 6));
  const loop = poseSpec.loop !== false;
  const [frameIdx, setFrameIdx] = useState(0);

  useEffect(() => {
    setFrameIdx(0);
  }, [pose, mascot.id]);

  useEffect(() => {
    if (reducedMotion || frames.length <= 1) return;
    const intervalMs = Math.max(33, Math.round(1000 / fps));
    const timer = setInterval(() => {
      setFrameIdx((prev) => {
        const next = prev + 1;
        if (next < frames.length) return next;
        return loop ? 0 : frames.length - 1;
      });
    }, intervalMs);
    return () => clearInterval(timer);
  }, [reducedMotion, frames.length, fps, loop]);

  const width = mascot.width ?? mascot.frameWidth ?? 64;
  const height = mascot.height ?? mascot.frameHeight ?? 54;

  if (reducedMotion && mascot.staticFrame) {
    return (
      <img
        src={mascot.staticFrame}
        alt={mascot.name}
        draggable={false}
        data-testid="zenshi-plugin-mascot-static"
        style={{ width: `${width}px`, height: `${height}px`, imageRendering: "pixelated" }}
        className="pointer-events-none select-none object-contain"
      />
    );
  }

  const currentFrame = frames[Math.min(frameIdx, Math.max(0, frames.length - 1))];

  if (mascot.spriteSheet && mascot.frameWidth && mascot.frameHeight) {
    const { col, row } = pluginFramePosition(currentFrame, frameIdx);
    return (
      <div
        role="img"
        aria-label={mascot.name}
        data-testid="zenshi-plugin-mascot-sheet"
        style={{
          width: `${mascot.frameWidth}px`,
          height: `${mascot.frameHeight}px`,
          backgroundImage: `url("${mascot.spriteSheet.replace(/"/g, '\\"')}")`,
          backgroundRepeat: "no-repeat",
          backgroundPosition: `${-col * mascot.frameWidth}px ${-row * mascot.frameHeight}px`,
          imageRendering: "pixelated",
        }}
        className="pointer-events-none select-none"
      />
    );
  }

  const src = currentFrame ?? mascot.staticFrame;
  if (!src) return null;

  return (
    <img
      src={src}
      alt={mascot.name}
      draggable={false}
      data-testid="zenshi-plugin-mascot-frame"
      style={{ width: `${width}px`, height: `${height}px`, imageRendering: "pixelated" }}
      className="pointer-events-none select-none object-contain"
    />
  );
}

export const ComposerMascotRig = memo(function ComposerMascotRig({
  styleMode,
  pluginMascots = [],
  isStreaming,
  isThinking = false,
  hasError = false,
  hasPendingApproval = false,
  activeToolName,
  activeGoalRunning = false,
  swarmWorkerCount = 0,
  reasoningEffort = "medium",
  draftText,
  caretRatio,
  isInputFocused,
  yieldPeek,
  reducedMotion = false,
}: ComposerMascotRigProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [tick, setTick] = useState(0);
  const [crestPhase, setCrestPhase] = useState(0);
  const [offsetX, setOffsetX] = useState(0); // Relative px offset from right resting perch
  const [hopY, setHopY] = useState(0);
  const [tiltDeg, setTiltDeg] = useState(0);
  const [sqState, setSqState] = useState<{ readonly w: -1 | 0 | 1 | 2; readonly h: -1 | 0 | 1 }>({
    w: 0,
    h: 0,
  });
  const [overridePose, setOverridePose] = useState<MascotPoseId | null>(null);
  const [emote, setEmote] = useState<MascotEmoteId>("none");
  const [pointerGaze, setPointerGaze] = useState<"left" | "center" | "right" | null>(null);
  const [recentlyTyped, setRecentlyTyped] = useState(false);
  const [isSleeping, setIsSleeping] = useState(false);
  const [isWalking, setIsWalking] = useState(false);
  const [auroraUntil, setAuroraUntil] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [windowFocused, setWindowFocused] = useState(true);

  const lastActivityAtRef = useRef<number>(Date.now());
  const pokeCountRef = useRef<{ count: number; lastAt: number }>({ count: 0, lastAt: 0 });
  const hoverRubRef = useRef<{ lastX: number; dir: number; flips: number; resetAt: number }>({
    lastX: 0,
    dir: 0,
    flips: 0,
    resetAt: 0,
  });
  const overrideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dragOriginRef = useRef<{ startX: number; baseOffsetX: number; lastX: number }>({
    startX: 0,
    baseOffsetX: 0,
    lastX: 0,
  });

  const triggerTimedPose = useCallback(
    (
      nextPose: MascotPoseId,
      nextEmote: MascotEmoteId,
      durationMs: number,
      hopPx = 0,
      tilt = 0,
    ) => {
      lastActivityAtRef.current = Date.now();
      setIsSleeping(false);
      setOverridePose(nextPose);
      setEmote(nextEmote);
      setTiltDeg(tilt);
      if (!reducedMotion && hopPx !== 0) {
        setSqState({ w: 1, h: -1 });
        setTimeout(() => {
          setHopY(hopPx);
          setSqState({ w: -1, h: 1 });
        }, 70);
        setTimeout(() => {
          setHopY(0);
          setSqState({ w: 1, h: -1 });
        }, 210);
        setTimeout(() => {
          setSqState({ w: 0, h: 0 });
        }, 310);
      }
      if (overrideTimerRef.current) clearTimeout(overrideTimerRef.current);
      overrideTimerRef.current = setTimeout(() => {
        setOverridePose(null);
        setEmote("none");
        setTiltDeg(0);
      }, durationMs);
    },
    [reducedMotion],
  );

  // Track window focus to drop animation loop to 0 Hz when unfocused
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onFocus = () => setWindowFocused(true);
    const onBlur = () => setWindowFocused(false);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  // React to user typing, punctuation (`?`, `!`), and slash commands
  const prevDraftRef = useRef(draftText);
  useEffect(() => {
    if (draftText === prevDraftRef.current) return;
    const prev = prevDraftRef.current;
    prevDraftRef.current = draftText;
    lastActivityAtRef.current = Date.now();
    setIsSleeping(false);

    if (draftText.length > prev.length) {
      setRecentlyTyped(true);
      const lastChar = draftText.slice(-1);
      if (lastChar === "?" || lastChar === "？") {
        triggerTimedPose("tilt", "question", 1100, 0, -8);
      } else if (lastChar === "!" || lastChar === "！") {
        triggerTimedPose("wow", "exclaim", 1000, -5, 0);
      } else if (draftText.startsWith("/swarm")) {
        triggerTimedPose("swarm", "spark", 1400, -4, 0);
      } else if (draftText.startsWith("/goal")) {
        triggerTimedPose("goal", "spark", 1400, -4, 0);
      }
    }
    const timer = setTimeout(() => setRecentlyTyped(false), 750);
    return () => clearTimeout(timer);
  }, [draftText, triggerTimedPose]);

  // Wake up & celebrate when streaming finishes cleanly
  const wasStreamingRef = useRef(isStreaming);
  useEffect(() => {
    if (wasStreamingRef.current && !isStreaming && !hasError) {
      triggerTimedPose("happy", "spark", 1500, -6, 0);
    } else if (isStreaming || isThinking) {
      lastActivityAtRef.current = Date.now();
      setIsSleeping(false);
    }
    wasStreamingRef.current = isStreaming;
  }, [isStreaming, isThinking, hasError, triggerTimedPose]);

  // Adaptive power-saving heartbeat ticker (10 Hz active -> 2.5 Hz idle -> 0 Hz deep sleep / blur / reducedMotion)
  useEffect(() => {
    if (styleMode === "off" || reducedMotion || !windowFocused) return;

    const busy =
      isStreaming ||
      isThinking ||
      recentlyTyped ||
      overridePose !== null ||
      Date.now() < auroraUntil;

    // Halt timer completely (0 Hz) once quietly sleeping for >12s!
    if (isSleeping && !busy && Date.now() - lastActivityAtRef.current > 57_000) {
      return;
    }

    const intervalMs = busy ? 110 : isSleeping ? 500 : 280;
    const timer = setInterval(() => {
      const now = Date.now();
      if (!busy && !isSleeping && now - lastActivityAtRef.current > 45_000) {
        setIsSleeping(true);
        setEmote("zzz");
      }

      setTick((t) => {
        const next = t + 1;
        // Spin Starflower Crest pinwheel smoothly when pondering/streaming/goal, or occasional glint at rest
        if (isThinking || reasoningEffort === "high" || reasoningEffort === "max") {
          setCrestPhase((p) => (p + 1) % 4);
        } else if (isStreaming || activeGoalRunning) {
          if (next % 2 === 0) setCrestPhase((p) => (p + 1) % 4);
        } else if (!isSleeping && next % 18 === 0) {
          setCrestPhase((p) => (p + 1) % 4);
        }

        // Gentle autonomous short patrol steps along the composer roof when idle
        if (!busy && !isSleeping && !isDragging && !yieldPeek && next % 32 === 0) {
          setIsWalking(true);
          setOffsetX((cur) => {
            const delta = next % 64 === 0 ? -18 : 18;
            return Math.max(-160, Math.min(24, cur + delta));
          });
          setTimeout(() => setIsWalking(false), 650);
        }
        return next;
      });
    }, intervalMs);

    return () => clearInterval(timer);
  }, [
    styleMode,
    reducedMotion,
    windowFocused,
    isStreaming,
    isThinking,
    recentlyTyped,
    overridePose,
    auroraUntil,
    isSleeping,
    isDragging,
    yieldPeek,
    reasoningEffort,
    activeGoalRunning,
  ]);

  // Pointer drag release & movement handler
  useEffect(() => {
    if (!isDragging) return;
    const onMove = (e: PointerEvent) => {
      const dx = e.clientX - dragOriginRef.current.startX;
      const vx = e.clientX - dragOriginRef.current.lastX;
      dragOriginRef.current.lastX = e.clientX;
      setOffsetX(Math.max(-340, Math.min(36, dragOriginRef.current.baseOffsetX + dx)));
      if (!reducedMotion) {
        setTiltDeg(Math.max(-12, Math.min(12, Math.round(-vx * 0.6))));
      }
    };
    const onUp = () => {
      setIsDragging(false);
      setHopY(0);
      setTiltDeg(0);
      if (!reducedMotion) {
        setSqState({ w: 2, h: -1 });
        setTimeout(() => setSqState({ w: 0, h: 0 }), 180);
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp, { once: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [isDragging, reducedMotion]);

  if (styleMode === "off") {
    return null;
  }

  const auroraActive = Date.now() < auroraUntil;
  const activePose = resolveMascotLifecyclePose({
    yieldPeek,
    isDragging,
    overridePose,
    hasError,
    hasPendingApproval,
    isThinking,
    isStreaming,
    ...(activeToolName ? { activeToolName } : {}),
    activeGoalRunning,
    swarmWorkerCount,
    recentlyTyped,
    isSleeping,
    isWalking,
  });

  const activeEmote: MascotEmoteId =
    overridePose !== null
      ? emote
      : hasError
        ? "sweat"
        : isSleeping
          ? "zzz"
          : "none";

  const eyeMode: MascotEyeMode = useMemo(() => {
    if (activePose === "sleep") return "blink";
    if (activePose === "error") return "dizzy";
    if (activePose === "happy" || activePose === "pet" || activePose === "treat") return "happy";
    if (!reducedMotion && tick % 23 === 0) return "blink";
    if (isInputFocused && draftText.length > 0) {
      if (caretRatio < 0.34) return "lookDownL";
      if (caretRatio > 0.68) return "lookDownR";
      return "lookDown";
    }
    if (pointerGaze === "left") return "lookL";
    if (pointerGaze === "right") return "lookR";
    if (activePose === "goal" || activePose === "tool-bash") return "focused";
    return "center";
  }, [activePose, reducedMotion, tick, isInputFocused, draftText.length, caretRatio, pointerGaze]);

  const activePluginMascot = useMemo(
    () => resolvePluginMascot(styleMode, pluginMascots),
    [pluginMascots, styleMode],
  );

  const builtinCoatMode: "obsidian" | "cobalt" =
    styleMode === "cobalt" ? "cobalt" : "obsidian";
  const coat = useMemo(() => getCoatVars(builtinCoatMode), [builtinCoatMode]);
  const spriteRects = useMemo(
    () =>
      buildStarflowerSpiritFrame({
        coat,
        pose: activePose,
        eyeMode,
        crestPhase,
        tick,
        sqW: sqState.w,
        sqH: sqState.h,
        auroraActive,
        emote: activeEmote,
      }),
    [coat, activePose, eyeMode, crestPhase, tick, sqState.w, sqState.h, auroraActive, activeEmote],
  );

  const hour = new Date().getHours();
  const habitatPropRects = useMemo(() => buildHabitatPropRects(hour, tick), [hour, tick]);
  const visibleSprouts = Math.min(3, Math.max(0, swarmWorkerCount));

  const handleMascotClick = (e: React.MouseEvent) => {
    if (e.altKey) {
      e.preventDefault();
      triggerTimedPose("treat", "heart", 1800, -4, 0);
      return;
    }
    const now = Date.now();
    const withinWindow = now - pokeCountRef.current.lastAt < 4_200;
    const nextCount = withinWindow ? pokeCountRef.current.count + 1 : 1;
    pokeCountRef.current = { count: nextCount, lastAt: now };

    if (nextCount >= 5) {
      // 5-Click Solar-Aurora Starflower Shimmer Easter Egg + Sulk/Cheer cycle!
      setAuroraUntil(now + 4_500);
      pokeCountRef.current.count = 0;
      triggerTimedPose("happy", "spark", 2200, -8, 0);
      return;
    }

    if (nextCount === 1) {
      triggerTimedPose("happy", "spark", 1200, -6, 0);
    } else if (nextCount === 2) {
      triggerTimedPose("jiggle", "note", 1200, -4, 0);
    } else if (nextCount === 3) {
      triggerTimedPose("tilt", "question", 1300, 0, -9);
    } else {
      triggerTimedPose("sulk", "vein", 2200, 0, 0);
    }
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    // Right-click serves a soothing steaming pixel coffee treat!
    triggerTimedPose("treat", "heart", 1900, -4, 0);
  };

  return (
    <div
      ref={stageRef}
      data-testid="zenshi-composer-mascot-stage"
      data-mascot-pose={activePose}
      aria-hidden="true"
      onPointerMove={(e) => {
        const rect = stageRef.current?.getBoundingClientRect();
        if (!rect) return;
        const mascotCenter = rect.right - 92 + offsetX;
        const diff = e.clientX - mascotCenter;
        setPointerGaze(diff < -28 ? "left" : diff > 28 ? "right" : "center");
      }}
      onPointerLeave={() => setPointerGaze(null)}
      className={`pointer-events-none absolute inset-x-0 select-none ${
        yieldPeek ? "z-0 opacity-75" : "z-20 opacity-100"
      } transition-opacity duration-150 ease-out motion-reduce:transition-none`}
      style={{
        bottom: "calc(100% - 9px)",
        height: "60px",
      }}
    >
      {/* Time-of-Day Quiet Pixel Desk Prop on Far Right Corner of Composer Roof */}
      {!yieldPeek ? (
        <div
          className="pointer-events-none absolute right-5"
          style={{ bottom: "8px", width: "24px", height: "21px" }}
        >
          <svg
            viewBox="0 0 8 7"
            width="24"
            height="21"
            shapeRendering="crispEdges"
            className="overflow-visible"
          >
            {habitatPropRects.map((r, idx) => (
              <rect key={idx} x={r.x} y={r.y} width={r.width} height={r.height} fill={r.fill} />
            ))}
          </svg>
        </div>
      ) : null}

      {/* Swarm Star-Sprout Mini Companions (appear automatically when Swarm workers run!) */}
      {!yieldPeek &&
        Array.from({ length: visibleSprouts }).map((_, sIdx) => {
          const miniRects = buildMiniSproutRects(tick, sIdx);
          const rightPx = 132 + sIdx * 28 - offsetX * 0.35;
          return (
            <div
              key={`sprout-${sIdx}`}
              data-testid={`zenshi-mascot-sprout-${sIdx}`}
              className="pointer-events-none absolute"
              style={{
                right: `${Math.round(rightPx)}px`,
                bottom: "4px",
                width: "20px",
                height: "16px",
              }}
            >
              <svg
                viewBox="0 0 10 8"
                width="20"
                height="16"
                shapeRendering="crispEdges"
                className="overflow-visible"
              >
                {miniRects.map((r, idx) => (
                  <rect
                    key={idx}
                    x={r.x}
                    y={r.y}
                    width={r.width}
                    height={r.height}
                    fill={r.fill}
                  />
                ))}
              </svg>
            </div>
          );
        })}

      {/* Main Zenshi Starflower Ink Spirit Monster Actor (`84 x 54px`, 6px legs dangling over rim!) */}
      <button
        type="button"
        tabIndex={-1}
        data-testid="zenshi-composer-mascot"
        aria-label={
          activePluginMascot
            ? activePluginMascot.name
            : styleMode === "cobalt"
              ? "Shi"
              : "Zen"
        }
        onClick={handleMascotClick}
        onContextMenu={handleContextMenu}
        onPointerDown={(e) => {
          if (e.button !== 0 || yieldPeek) return;
          dragOriginRef.current = {
            startX: e.clientX,
            baseOffsetX: offsetX,
            lastX: e.clientX,
          };
          const startX = e.clientX;
          const detectDrag = (mv: PointerEvent) => {
            if (Math.abs(mv.clientX - startX) > 6) {
              window.removeEventListener("pointermove", detectDrag);
              setIsDragging(true);
              setHopY(-8);
            }
          };
          const clearDetect = () => window.removeEventListener("pointermove", detectDrag);
          window.addEventListener("pointermove", detectDrag);
          window.addEventListener("pointerup", clearDetect, { once: true });
        }}
        onPointerMove={(e) => {
          if (isDragging || yieldPeek) return;
          const now = Date.now();
          const dx = e.clientX - hoverRubRef.current.lastX;
          if (Math.abs(dx) >= 5) {
            const dir = dx > 0 ? 1 : -1;
            if (now > hoverRubRef.current.resetAt) {
              hoverRubRef.current = { lastX: e.clientX, dir, flips: 0, resetAt: now + 900 };
            } else if (hoverRubRef.current.dir !== 0 && dir !== hoverRubRef.current.dir) {
              const flips = hoverRubRef.current.flips + 1;
              hoverRubRef.current = { lastX: e.clientX, dir, flips, resetAt: now + 900 };
              if (flips >= 3) {
                hoverRubRef.current.flips = 0;
                triggerTimedPose("pet", "heart", 1500, -3, 0);
              }
            } else {
              hoverRubRef.current.lastX = e.clientX;
            }
          }
        }}
        className={`${
          yieldPeek ? "pointer-events-none" : "pointer-events-auto cursor-grab active:cursor-grabbing"
        } absolute right-12 bottom-0 flex items-end justify-center bg-transparent p-0 focus-visible:ring-2 focus-visible:ring-zenshi-primary`}
        style={{
          width: "84px",
          height: "54px",
          transform: `translate3d(${Math.round(offsetX)}px, ${Math.round(hopY)}px, 0) rotate(${tiltDeg}deg)`,
          transformOrigin: "42px 45px",
          transition: isDragging
            ? "none"
            : "transform 160ms var(--zenshi-ease-expo-out)",
        }}
      >
        {/* Subtle Contact Shadow Resting Directly on Top Rim of Composer Card */}
        {!yieldPeek ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute rounded-full"
            style={{
              width: "38px",
              height: "5px",
              left: "14px",
              bottom: "6px",
              backgroundColor: "var(--zenshi-spirit-shadow)",
            }}
          />
        ) : null}

        {activePluginMascot ? (
          <PluginSpriteSheetRenderer
            mascot={activePluginMascot}
            pose={activePose}
            reducedMotion={reducedMotion}
          />
        ) : (
          <svg
            viewBox="0 0 28 18"
            width="84"
            height="54"
            shapeRendering="crispEdges"
            className="overflow-visible"
          >
            {spriteRects.map((r, idx) => (
              <rect
                key={idx}
                x={r.x}
                y={r.y}
                width={r.width}
                height={r.height}
                fill={r.fill}
              />
            ))}
          </svg>
        )}
      </button>
    </div>
  );
});
