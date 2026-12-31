import { memo, useEffect, useRef } from "react";
import type { ResolvedTheme, SurfacePaletteId } from "../../../shared/contracts.js";

/**
 * Clean-room Canvas2D glyph wave-field layer.
 *
 * Simulates a lightweight 2D damped wave equation over a discrete character
 * lattice (`0-9`, `a-z`, `A-Z`) with theme-linked four-stop chromatic crests.
 * Pointer sweeps and background clicks inject gentle ripples into the lattice,
 * while edge feathering and subtle ambient drift keep the surface alive without
 * competing with foreground text or composer controls.
 *
 * Automatically pauses when the document is hidden, unfocused, or when
 * reduced motion is enabled.
 */

export interface GlyphWaveFieldProps {
  readonly mode: "home" | "chat";
  readonly resolvedTheme: ResolvedTheme;
  readonly surfacePalette?: SurfacePaletteId;
  readonly reducedMotion?: boolean;
}

type Rgb = readonly [number, number, number];
type Spectrum4 = readonly [Rgb, Rgb, Rgb, Rgb];

const CELL_W = 8;
const CELL_H = 15;
const FONT_SIZE = 10;
const GLYPH_POOL = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
const MAX_DPR = 1.5;

function latticeHash(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function smoothNoise(x: number, y: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const top = latticeHash(x0, y0) + (latticeHash(x0 + 1, y0) - latticeHash(x0, y0)) * sx;
  const bot = latticeHash(x0, y0 + 1) + (latticeHash(x0 + 1, y0 + 1) - latticeHash(x0, y0 + 1)) * sx;
  return top + (bot - top) * sy;
}

function resolveWavePalette(dark: boolean, palette: SurfacePaletteId): {
  readonly idleInk: Rgb;
  readonly spectrum: Spectrum4;
} {
  if (palette === "sakura") {
    return {
      idleInk: dark ? [164, 138, 152] : [132, 92, 110],
      spectrum: dark
        ? [
            [236, 92, 148],
            [244, 114, 182],
            [242, 160, 144],
            [116, 192, 252],
          ]
        : [
            [225, 75, 129],
            [236, 92, 148],
            [230, 118, 96],
            [37, 99, 235],
          ],
    };
  }
  if (palette === "warm" || palette === "alabaster") {
    return {
      idleInk: dark ? [174, 166, 154] : [116, 102, 86],
      spectrum: dark
        ? [
            [184, 96, 62],
            [224, 122, 86],
            [238, 158, 122],
            [246, 192, 104],
          ]
        : [
            [154, 58, 24],
            [194, 89, 52],
            [217, 119, 87],
            [217, 119, 6],
          ],
    };
  }
  return {
    idleInk: dark ? [146, 150, 162] : [76, 92, 120],
    spectrum: dark
      ? [
          [49, 134, 255],
          [92, 198, 252],
          [76, 195, 154],
          [140, 224, 255],
        ]
      : [
          [37, 99, 235],
          [2, 132, 199],
          [13, 148, 136],
          [56, 189, 248],
        ],
  };
}

function sampleSpectrum(stops: Spectrum4, t: number): readonly [number, number, number] {
  const f = (t - Math.floor(t)) * 4;
  const i = Math.min(3, Math.floor(f));
  const frac = f - i;
  const a = stops[i]!;
  const b = stops[(i + 1) & 3]!;
  return [
    Math.round(a[0] + (b[0] - a[0]) * frac),
    Math.round(a[1] + (b[1] - a[1]) * frac),
    Math.round(a[2] + (b[2] - a[2]) * frac),
  ];
}

function shouldIgnorePressTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (
    target.closest(
      "button,a,input,textarea,select,label,summary,[contenteditable='true'],[role='button'],[role='dialog'],[role='menu'],[role='listbox'],[role='menuitem'],aside,.surface-composer-card",
    )
  ) {
    return true;
  }
  return false;
}

export const GlyphWaveField = memo(function GlyphWaveField({
  mode,
  resolvedTheme,
  surfacePalette = "default",
  reducedMotion = false,
}: GlyphWaveFieldProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const configRef = useRef({
    mode,
    dark: resolvedTheme === "dark",
    palette: surfacePalette,
    reducedMotion,
  });

  useEffect(() => {
    configRef.current = {
      mode,
      dark: resolvedTheme === "dark",
      palette: surfacePalette,
      reducedMotion,
    };
  }, [mode, resolvedTheme, surfacePalette, reducedMotion]);

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas || typeof window === "undefined") return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let width = 1;
    let height = 1;
    let cols = 1;
    let rows = 1;
    let prev = new Float32Array(1);
    let curr = new Float32Array(1);
    let next = new Float32Array(1);
    let glyphSeed = new Uint8Array(1);
    let baseAlpha = new Float32Array(1);
    let activeEnergy = 0;

    const rebuildGrid = () => {
      const rect = host.getBoundingClientRect();
      const dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1);
      width = Math.max(1, Math.round(rect.width));
      height = Math.max(1, Math.round(rect.height));
      const targetW = Math.max(1, Math.round(width * dpr));
      const targetH = Math.max(1, Math.round(height * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.font = `400 ${FONT_SIZE}px var(--font-mono, "JetBrains Mono Variable", Consolas, monospace)`;
      ctx.textBaseline = "middle";
      ctx.textAlign = "center";

      const nextCols = Math.max(4, Math.ceil(width / CELL_W));
      const nextRows = Math.max(4, Math.ceil(height / CELL_H));
      if (nextCols === cols && nextRows === rows && curr.length === nextCols * nextRows) {
        return;
      }
      cols = nextCols;
      rows = nextRows;
      const count = cols * rows;
      prev = new Float32Array(count);
      curr = new Float32Array(count);
      next = new Float32Array(count);
      glyphSeed = new Uint8Array(count);
      baseAlpha = new Float32Array(count);

      for (let r = 0; r < rows; r += 1) {
        const ny = (r + 0.5) / rows;
        const vy = Math.min(ny / 0.14, (1 - ny) / 0.14, 1);
        for (let c = 0; c < cols; c += 1) {
          const nx = (c + 0.5) / cols;
          const vx = Math.min(nx / 0.08, (1 - nx) / 0.08, 1);
          const edge = Math.max(0, Math.min(1, vx * vx * (3 - 2 * vx))) * Math.max(0, Math.min(1, vy * vy * (3 - 2 * vy)));
          const idx = r * cols + c;
          const patch =
            0.35 +
            0.65 *
              smoothNoise((c * CELL_W) / 110 + 13.7, (r * CELL_H) / 110 + 7.1);
          baseAlpha[idx] = edge * patch;
          glyphSeed[idx] = Math.floor(latticeHash(c * 19 + 3, r * 31 + 7) * GLYPH_POOL.length);
        }
      }
    };

    const injectRipple = (clientX: number, clientY: number, strength: number, radiusPx: number) => {
      const rect = host.getBoundingClientRect();
      if (
        clientX < rect.left ||
        clientX > rect.right ||
        clientY < rect.top ||
        clientY > rect.bottom
      ) {
        return;
      }
      const cx = (clientX - rect.left) / CELL_W;
      const cy = (clientY - rect.top) / CELL_H;
      const rx = Math.max(1, radiusPx / CELL_W);
      const ry = Math.max(1, radiusPx / CELL_H);
      const cMin = Math.max(1, Math.floor(cx - rx));
      const cMax = Math.min(cols - 2, Math.ceil(cx + rx));
      const rMin = Math.max(1, Math.floor(cy - ry));
      const rMax = Math.min(rows - 2, Math.ceil(cy + ry));
      for (let r = rMin; r <= rMax; r += 1) {
        const dy = (r - cy) / ry;
        for (let c = cMin; c <= cMax; c += 1) {
          const dx = (c - cx) / rx;
          const d2 = dx * dx + dy * dy;
          if (d2 >= 1) continue;
          const falloff = (1 - d2) * (1 - d2);
          const idx = r * cols + c;
          curr[idx] = Math.max(-1.6, Math.min(1.6, curr[idx]! + strength * falloff));
        }
      }
      activeEnergy = 1;
    };

    let lastMoveAt = 0;
    let lastMoveX = 0;
    let lastMoveY = 0;

    const onPointerMove = (ev: PointerEvent) => {
      if (configRef.current.reducedMotion) return;
      const now = performance.now();
      if (now - lastMoveAt < 26) return;
      const dist = Math.hypot(ev.clientX - lastMoveX, ev.clientY - lastMoveY);
      if (dist < 10) return;
      lastMoveAt = now;
      lastMoveX = ev.clientX;
      lastMoveY = ev.clientY;
      injectRipple(ev.clientX, ev.clientY, 0.55, 28);
    };

    const onPointerDown = (ev: PointerEvent) => {
      if (configRef.current.reducedMotion) return;
      if (shouldIgnorePressTarget(ev.target)) return;
      injectRipple(ev.clientX, ev.clientY, 1.35, 44);
    };

    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerdown", onPointerDown, { passive: true });

    const stepSimulation = () => {
      let maxAbs = 0;
      const damp = 0.945;
      const spread = 0.48;
      for (let r = 1; r < rows - 1; r += 1) {
        const rowOff = r * cols;
        for (let c = 1; c < cols - 1; c += 1) {
          const i = rowOff + c;
          const laplacian =
            (curr[i - 1]! + curr[i + 1]! + curr[i - cols]! + curr[i + cols]!) * spread -
            prev[i]!;
          const v = laplacian * damp;
          next[i] = v;
          const av = v < 0 ? -v : v;
          if (av > maxAbs) maxAbs = av;
        }
      }
      const oldPrev = prev;
      prev = curr;
      curr = next;
      next = oldPrev;
      activeEnergy = maxAbs;
    };

    const renderFrame = (timeSec: number) => {
      const cfg = configRef.current;
      const { idleInk, spectrum } = resolveWavePalette(cfg.dark, cfg.palette);
      const isHome = cfg.mode === "home";
      const modeScale = isHome ? 1.0 : 0.36;
      const idleAlpha = (cfg.dark ? 0.125 : 0.155) * modeScale;
      const tickBucket = Math.floor(timeSec * 1.4);

      ctx.clearRect(0, 0, width, height);

      for (let r = 0; r < rows; r += 1) {
        const py = r * CELL_H + CELL_H * 0.5;
        const rowOff = r * cols;
        for (let c = 0; c < cols; c += 1) {
          const i = rowOff + c;
          const mask = baseAlpha[i]!;
          if (mask < 0.04) continue;
          const px = c * CELL_W + CELL_W * 0.5;
          const wv = curr[i]!;
          const amp = Math.abs(wv);
          const breath =
            0.78 +
            0.22 *
              Math.sin(
                timeSec * 0.62 + (px * 0.011 + py * 0.008),
              );

          const baseA = idleAlpha * mask * breath;
          const waveBoost = Math.min(0.62, amp * 1.55) * modeScale;
          const alpha = Math.min(cfg.dark ? 0.72 : 0.58, baseA + waveBoost);
          if (alpha < 0.018) continue;

          const chShift =
            amp > 0.12
              ? Math.floor(latticeHash(c + tickBucket * 5, r + tickBucket * 3) * GLYPH_POOL.length)
              : (glyphSeed[i]! + (latticeHash(c, r + tickBucket) > 0.965 ? 1 : 0)) %
                GLYPH_POOL.length;
          const ch = GLYPH_POOL.charAt(chShift);

          if (amp > 0.045) {
            const hueT = px / Math.max(width, 1) * 0.8 + timeSec * 0.06 + wv * 0.45;
            const [sr, sg, sb] = sampleSpectrum(spectrum, hueT);
            const mix = Math.min(1, amp * 2.4);
            const cr = Math.round(idleInk[0] + (sr - idleInk[0]) * mix);
            const cg = Math.round(idleInk[1] + (sg - idleInk[1]) * mix);
            const cb = Math.round(idleInk[2] + (sb - idleInk[2]) * mix);
            ctx.fillStyle = `rgba(${cr},${cg},${cb},${alpha.toFixed(3)})`;
          } else {
            ctx.fillStyle = `rgba(${idleInk[0]},${idleInk[1]},${idleInk[2]},${alpha.toFixed(3)})`;
          }
          ctx.fillText(ch, px, py);
        }
      }
    };

    rebuildGrid();
    renderFrame(performance.now() * 0.001);

    let rafId = 0;
    let lastDrawMs = 0;
    let disposed = false;

    const tick = (nowMs: number) => {
      if (disposed) return;
      const cfg = configRef.current;
      const hidden = typeof document !== "undefined" && document.hidden;
      const blurred =
        typeof document !== "undefined" &&
        typeof document.hasFocus === "function" &&
        !document.hasFocus();
      const gapMs =
        cfg.reducedMotion || hidden || blurred
          ? 2000
          : activeEnergy > 0.008
            ? 28
            : 180;
      if (nowMs - lastDrawMs >= gapMs || lastDrawMs === 0) {
        lastDrawMs = nowMs;
        if (activeEnergy > 0.004 && !cfg.reducedMotion && !hidden) {
          stepSimulation();
        }
        renderFrame(nowMs * 0.001);
      }
      if (!cfg.reducedMotion) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    if (!configRef.current.reducedMotion) {
      rafId = window.requestAnimationFrame(tick);
    }

    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            if (!disposed) {
              rebuildGrid();
              renderFrame(performance.now() * 0.001);
            }
          })
        : null;
    ro?.observe(host);

    return () => {
      disposed = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerdown", onPointerDown);
      ro?.disconnect();
    };
  }, [reducedMotion]);

  return (
    <div
      ref={hostRef}
      data-testid="glyph-wave-field"
      data-wave-mode={mode}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-0 overflow-hidden select-none"
    >
      <canvas ref={canvasRef} className="block h-full w-full pointer-events-none" />
    </div>
  );
});
