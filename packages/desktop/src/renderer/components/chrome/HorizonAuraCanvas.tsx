import { memo, useEffect, useRef } from "react";
import type { ResolvedTheme, SurfacePaletteId } from "../../../shared/contracts.js";

/**
 * Clean-room WebGL2 (with pixel-level Canvas2D fallback) bottom Horizon Aura.
 *
 * Renders an organic, continuously breathing liquid horizon anchored across the
 * lower 32% of the main canvas behind both the message scrollback and the
 * floating composer card — visible subtly in `idle`, swelling with energy in
 * `running`, pulsing upward on `start`, receding outward on `complete` /
 * `long-task-complete`, holding amber on `awaiting-decision`, and fading coral
 * on `error-halted`.
 *
 * Features:
 *  - Domain-warped organic fBm wave crest (no flat symmetric ellipse)
 *  - Perspective-projected anti-aliased halftone dot matrix along the rim
 *  - Theme-adaptive multi-stop non-violet spectrum (daylight cobalt/sky/emerald,
 *    sakura rose/blush/coral, warm terracotta/amber/gold, dark luminous variants)
 *  - Interleaved gradient noise dithering to eliminate 8-bit gradient banding
 *  - Zero-cost static pause on hidden tab, unfocused window, or reduced motion
 */

export type HorizonAuraPhase =
  | "idle"
  | "start"
  | "running"
  | "awaiting-decision"
  | "error-halted"
  | "complete"
  | "long-task-complete";

export interface HorizonAuraCanvasProps {
  readonly phase: HorizonAuraPhase;
  readonly resolvedTheme: ResolvedTheme;
  readonly surfacePalette?: SurfacePaletteId;
  readonly reducedMotion?: boolean;
}

const START_MS = 1150;
const COMPLETE_MS = 1400;
const LONG_COMPLETE_MS = 1200;
const DECISION_MS = 1600;
const ERROR_MS = 900;

const VERT_SRC = `#version 300 es
precision highp float;
const vec2 VERTS[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
void main() {
  gl_Position = vec4(VERTS[gl_VertexID], 0.0, 1.0);
}`;

const FRAG_SRC = `#version 300 es
precision mediump float;
uniform highp vec2 uRes;
uniform highp float uTime;
uniform float uDpr;
uniform float uDark;
uniform float uStrength;
uniform float uReach;
uniform float uChroma;
uniform float uSurge;
uniform float uSemantic;
uniform vec3 uStopA;
uniform vec3 uStopB;
uniform vec3 uStopC;
uniform vec3 uStopD;
out vec4 outColor;

const float TAU = 6.2831853;

float hash21(highp vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 41.3);
  return fract(p.x * p.y);
}

float ign(highp vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

float noise2(highp vec2 p) {
  highp vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm3(highp vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 3; i++) {
    v += a * noise2(p);
    p = p * 2.07 + 13.7;
    a *= 0.5;
  }
  return v;
}

vec3 cycleStops(float t) {
  float x = fract(t) * 4.0;
  float f = smoothstep(0.0, 1.0, fract(x));
  if (x < 1.0) return mix(uStopA, uStopB, f);
  if (x < 2.0) return mix(uStopB, uStopC, f);
  if (x < 3.0) return mix(uStopC, uStopD, f);
  return mix(uStopD, uStopA, f);
}

float halftoneDots(highp vec2 px, highp vec2 res, float ny, highp float t, float cell, float msk) {
  float persp = 1.0 / (0.58 + ny);
  highp vec2 g = vec2((px.x - res.x * 0.5) * persp, res.y * log(0.58 + ny));
  g.y += 9.0 * sin(g.x * 0.008 + t * 0.44) + 3.0 * sin(g.x * 0.02 - t * 0.29) - t * 1.6;
  float d = length(fract(g / cell) - 0.5);
  float aa = clamp(fwidth(d) * 1.15, 0.04, 0.14);
  float rad = 0.075 + 0.155 * msk;
  return (1.0 - smoothstep(rad - aa, rad + aa * 0.4, d)) * msk;
}

void main() {
  highp vec2 uv = gl_FragCoord.xy / max(uRes, vec2(1.0));
  // Canvas host spans the clean lower 32% horizon band of the main stage.
  float bandUvY = uv.y;
  float reach = max(uReach, 0.08);
  float y = bandUvY / reach;
  float surgeUp = max(uSurge, 0.0);
  float surgeOut = max(-uSurge, 0.0);

  highp float t = uTime;
  highp vec2 px = gl_FragCoord.xy / max(uDpr, 0.5);
  highp vec2 res = uRes / max(uDpr, 0.5);
  highp vec2 p = (px - res * 0.5) / max(res.y, 1.0);

  highp float waveA = sin(uv.x * 4.8 - t * 0.62);
  highp float waveB = sin(uv.x * 8.1 + t * 0.41 + 1.25);
  float crest = 0.5 + 0.30 * waveA + 0.18 * waveB;

  highp vec2 warp = vec2(
    fbm3(p * 2.1 + vec2(t * 0.14, 0.0)),
    fbm3(p * 2.1 + vec2(3.7, -t * 0.11))
  ) - 0.5;
  highp float ridgeNoise = fbm3(vec2(px.x / 210.0 + t * 0.16, bandUvY * 1.25 + t * 0.10) + warp * 0.38) - 0.5;
  highp float fineNoise = fbm3(vec2(px.x / 88.0 - t * 0.19, bandUvY * 1.8 - t * 0.13)) - 0.5;

  float edgeX = mix(0.42, 1.0, smoothstep(0.0, 0.22, uv.x) * (1.0 - smoothstep(0.78, 1.0, uv.x)));
  float shoulder = 1.0 + 0.14 * exp(-pow((abs(uv.x - 0.5) - 0.30) / 0.15, 2.0));
  float h = max(y + 0.26 * (ridgeNoise * 0.72 + (waveA * 0.6 + waveB * 0.4) * 0.22) + 0.08 * fineNoise, 0.0);

  float body = (0.74 * exp(-h * h * 2.85) + 0.26 * exp(-h * 2.15)) * (0.80 + 0.36 * crest) * edgeX * shoulder;
  float topFeather = (1.0 - smoothstep(0.88 + 0.18 * surgeUp, 1.56 + 0.26 * surgeUp, y)) * (1.0 - smoothstep(0.58, 0.99, bandUvY));
  float density = bandUvY < 1.15 ? (1.0 - exp(-1.75 * body * (0.78 + 0.42 * (fineNoise + 0.5)))) * topFeather : 0.0;

  float arcBoost = 0.0;
  float dotBoost = 0.0;
  if (bandUvY < 1.25 && surgeUp > 0.001) {
    float xr = (uv.x - 0.5) * 2.0;
    float arcY = 0.98 * (1.0 - pow(1.0 - surgeUp, 1.55)) - 0.16 * xr * xr + 0.05 * ridgeNoise;
    float dy = y - arcY;
    float env = sin(surgeUp * 3.14159265) * smoothstep(0.0, 0.20, uv.x) * (1.0 - smoothstep(0.80, 1.0, uv.x));
    arcBoost = (dy >= 0.0 ? exp(-dy * dy * 22.0) : exp(-dy * dy * 5.2)) * env * topFeather;
    density = clamp(density + arcBoost * 0.44, 0.0, 1.0);
    dotBoost = arcBoost * 0.55;
  } else if (bandUvY < 1.25 && surgeOut > 0.001) {
    float rx = abs(uv.x - 0.5);
    float ringPos = 0.04 + 0.48 * (1.0 - pow(1.0 - surgeOut, 1.4));
    float dr = (rx - ringPos) / 0.14;
    float ds = y - (0.62 * pow(1.0 - surgeOut, 1.3) + 0.06);
    float env = sin(surgeOut * 3.14159265);
    float chime = exp(-dr * dr) * exp(-ds * ds * 11.5) * env * topFeather;
    density = clamp(density + chime * 0.38, 0.0, 1.0);
    dotBoost = chime * 0.46;
  }

  float phaseA = uv.x * 0.82 + t * 0.09 + 0.22 * warp.x;
  float phaseB = uv.x * 1.15 - t * 0.12 + 0.28 * warp.y + 0.18 * y;
  vec3 colBase = cycleStops(phaseA);
  vec3 colPrism = cycleStops(phaseB + 0.33);
  vec3 col = mix(colBase, colPrism, clamp(uChroma * (0.55 + 0.45 * sin(uv.x * TAU + t * 0.35)), 0.0, 1.0));

  if (uSemantic > 0.5 && uSemantic < 1.5) {
    col = mix(col, vec3(0.96, 0.65, 0.14), 0.72);
  } else if (uSemantic > 1.5 && uSemantic < 2.5) {
    col = mix(col, vec3(0.92, 0.34, 0.30), 0.78);
  } else if (uSemantic > 2.5) {
    col = mix(col, vec3(0.14, 0.76, 0.56), 0.74);
  }

  if (arcBoost > 0.01) {
    col = mix(col, mix(uStopB, vec3(0.84, 0.94, 1.0), uDark * 0.5), clamp(arcBoost * 0.65, 0.0, 0.78));
  }

  float sideFade = smoothstep(0.0, 0.14, uv.x) * (1.0 - smoothstep(0.86, 1.0, uv.x));
  float dotMask = clamp((smoothstep(0.22, 0.50, density) * (1.0 - smoothstep(0.76, 0.99, density)) * 0.46 + dotBoost) * topFeather * sideFade, 0.0, 1.0);
  float dots = dotMask > 0.003 ? halftoneDots(px, res, bandUvY, t, 11.0, dotMask) : 0.0;

  float darkScale = mix(0.54, 0.68, uDark);
  float alpha = clamp(density * uStrength * darkScale * sideFade, 0.0, uDark > 0.5 ? 0.56 : 0.36);
  float dotAlpha = clamp(dots * sqrt(max(alpha, 0.03)) * (uDark > 0.5 ? 0.50 : 0.34), 0.0, 0.42);

  vec3 rgb = uDark > 0.5 ? col * (1.05 + 0.18 * density) : mix(col, col * 0.88, 0.35);
  vec3 dotRgb = uDark > 0.5 ? min(col * 1.28 + 0.08, vec3(1.0)) : col * 0.82;

  float outA = clamp(alpha + dotAlpha * (1.0 - alpha), 0.0, 1.0);
  vec3 premul = clamp(rgb, 0.0, 1.0) * alpha * (1.0 - dotAlpha) + clamp(dotRgb, 0.0, 1.0) * dotAlpha;

  if (outA > 0.0006) {
    highp vec2 dp = gl_FragCoord.xy + fract(t * 1.3) * vec2(29.0, 17.0);
    float dither = (ign(dp) - ign(dp.yx + vec2(11.3, 27.1))) * (1.15 / 255.0);
    outA = clamp(outA + dither * 0.7, 0.0, 1.0);
    premul = clamp(premul + vec3(dither), vec3(0.0), vec3(outA));
  }

  outColor = vec4(premul, outA);
}`;

type Rgb01 = readonly [number, number, number];
type PaletteStops = readonly [Rgb01, Rgb01, Rgb01, Rgb01];

function resolveSpectrumStops(dark: boolean, palette: SurfacePaletteId): PaletteStops {
  if (palette === "sakura") {
    return dark
      ? [
          [0.92, 0.36, 0.60],
          [0.96, 0.60, 0.76],
          [0.90, 0.46, 0.40],
          [0.36, 0.74, 0.96],
        ]
      : [
          [0.88, 0.30, 0.52],
          [0.96, 0.56, 0.74],
          [0.90, 0.48, 0.36],
          [0.14, 0.56, 0.82],
        ];
  }
  if (palette === "warm" || palette === "alabaster") {
    return dark
      ? [
          [0.86, 0.42, 0.25],
          [0.95, 0.64, 0.26],
          [0.96, 0.78, 0.42],
          [0.72, 0.36, 0.24],
        ]
      : [
          [0.76, 0.35, 0.20],
          [0.86, 0.52, 0.16],
          [0.82, 0.64, 0.24],
          [0.18, 0.52, 0.72],
        ];
  }
  if (dark) {
    // Non-violet luminous aurora: cobalt -> sky cyan -> seafoam emerald -> crisp ice-blue
    return [
      [0.22, 0.50, 0.96],
      [0.20, 0.72, 0.98],
      [0.18, 0.68, 0.68],
      [0.36, 0.64, 0.96],
    ];
  }
  // Clean airy daylight cobalt -> sky cyan -> cerulean -> ice mist (zero muddy green/yellow wash)
  return [
    [0.18, 0.44, 0.92],
    [0.12, 0.66, 0.95],
    [0.32, 0.74, 0.96],
    [0.22, 0.56, 0.90],
  ];
}

interface OpticsFrame {
  strength: number;
  reach: number;
  chroma: number;
  surge: number;
  semantic: number;
  speed: number;
}

function computeOptics(
  phase: HorizonAuraPhase,
  phaseAgeMs: number,
  nowMs: number,
  dark: boolean,
): OpticsFrame {
  const tSec = nowMs * 0.001;
  const idleWave = 0.65 * Math.sin(tSec * 0.84) + 0.35 * Math.sin(tSec * 0.51 + 1.3);
  const idleStr = dark ? 0.36 : 0.34;
  const idleReach = dark ? 0.64 : 0.52;
  const idleChroma = dark ? 0.58 : 0.26;

  if (phase === "start") {
    const p = Math.min(1, Math.max(0, phaseAgeMs / START_MS));
    const s = Math.sin(p * Math.PI);
    return {
      strength: idleStr + (dark ? 0.42 : 0.36) * s,
      reach: idleReach + 0.26 * s,
      chroma: idleChroma + 0.45 * s,
      surge: p,
      semantic: 0,
      speed: 1.8 - 0.35 * p,
    };
  }
  if (phase === "running") {
    return {
      strength: (dark ? 0.68 : 0.62) + 0.05 * Math.sin(tSec * 2.1),
      reach: (dark ? 0.84 : 0.72) + 0.04 * Math.sin(tSec * 1.6),
      chroma: dark ? 0.86 : 0.64,
      surge: 0.03 * (1 + Math.sin(tSec * 1.6)),
      semantic: 0,
      speed: 1.45,
    };
  }
  if (phase === "awaiting-decision") {
    const p = Math.min(1, Math.max(0, phaseAgeMs / DECISION_MS));
    const wv = p < 1 ? Math.sin(p * Math.PI * 2) * (1 - 0.35 * p) : 0;
    return {
      strength: Math.max(0.24, (dark ? 0.42 : 0.48) + 0.08 * wv),
      reach: 0.56 + 0.06 * Math.max(0, wv),
      chroma: 0.4,
      surge: p < 1 ? 0.14 * wv : 0,
      semantic: 1,
      speed: p < 1 ? 0.9 : 0.35,
    };
  }
  if (phase === "error-halted") {
    const p = Math.min(1, Math.max(0, phaseAgeMs / ERROR_MS));
    const ease = 1 - Math.pow(1 - p, 2.2);
    return {
      strength: (dark ? 0.54 : 0.58) * (1 - ease) + idleStr * ease,
      reach: 0.62 * (1 - ease) + idleReach * ease,
      chroma: 0.36 * (1 - ease) + idleChroma * ease,
      surge: -0.45 * (1 - ease),
      semantic: 2 * (1 - ease),
      speed: 0.95,
    };
  }
  if (phase === "long-task-complete") {
    const p = Math.min(1, Math.max(0, phaseAgeMs / LONG_COMPLETE_MS));
    const ease = 1 - Math.pow(1 - p, 2.05);
    return {
      strength: (dark ? 0.58 : 0.56) * (1 - ease) + idleStr * ease,
      reach: 0.72 * (1 - ease) + idleReach * ease,
      chroma: 0.54 * (1 - ease) + idleChroma * ease,
      surge: -p,
      semantic: 3 * (1 - ease * 0.75),
      speed: 1.25 - 0.5 * ease,
    };
  }
  if (phase === "complete") {
    const p = Math.min(1, Math.max(0, phaseAgeMs / COMPLETE_MS));
    const ease = 1 - Math.pow(1 - p, 2.1);
    return {
      strength: (dark ? 0.64 : 0.62) * (1 - ease) + idleStr * ease,
      reach: 0.70 * (1 - ease) + idleReach * ease,
      chroma: 0.76 * (1 - ease) + idleChroma * ease,
      surge: -p,
      semantic: 0,
      speed: 1.4 - 0.68 * ease,
    };
  }
  // Idle: always softly alive with gentle organic dual-frequency breathing
  return {
    strength: idleStr * (1 + (dark ? 0.08 : 0.07) * idleWave),
    reach: idleReach + 0.025 * idleWave,
    chroma: idleChroma,
    surge: 0,
    semantic: 0,
    speed: 0.72,
  };
}

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

function draw2DFallback(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  tSec: number,
  dark: boolean,
  stops: PaletteStops,
  opt: OpticsFrame,
): void {
  ctx.clearRect(0, 0, w, h);
  const toRgba = (c: Rgb01, a: number) =>
    `rgba(${Math.round(c[0] * 255)}, ${Math.round(c[1] * 255)}, ${Math.round(c[2] * 255)}, ${a.toFixed(3)})`;

  const sway = Math.sin(tSec * 0.7) * w * 0.06;
  const cx = w * 0.5 + sway;
  const bandH = h * Math.min(1, Math.max(0.24, opt.reach * 1.05));
  const c0 = opt.semantic === 1 ? ([0.96, 0.65, 0.14] as const) : opt.semantic > 1.5 && opt.semantic < 2.5 ? ([0.92, 0.34, 0.30] as const) : opt.semantic > 2.5 ? ([0.14, 0.76, 0.56] as const) : stops[0];
  const c1 = opt.semantic > 0.5 ? c0 : stops[1];
  const c2 = opt.semantic > 0.5 ? c0 : stops[2];

  const g = ctx.createRadialGradient(cx, h * 1.24, 0, cx, h * 1.24, Math.max(w * 0.58, bandH * 1.8));
  g.addColorStop(0, toRgba(c0, opt.strength * (dark ? 0.34 : 0.22)));
  g.addColorStop(0.45, toRgba(c1, opt.strength * (dark ? 0.16 : 0.10)));
  g.addColorStop(0.75, toRgba(c2, opt.strength * 0.03));
  g.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);

  // Subtle undulating halftone dot veil along the crest
  const dotSpacing = 12;
  ctx.fillStyle = toRgba(c1, opt.strength * (dark ? 0.22 : 0.14));
  for (let x = 16; x < w - 16; x += dotSpacing) {
    const waveY = h - bandH * (0.34 + 0.12 * Math.sin(x * 0.012 - tSec * 0.8) + 0.05 * Math.sin(x * 0.025 + tSec * 0.5));
    for (let row = 0; row < 3; row += 1) {
      const y = waveY + row * dotSpacing;
      if (y < 0 || y > h) continue;
      const r = Math.max(0.5, (1.25 - row * 0.26) * (0.65 + 0.35 * opt.strength));
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function isSoftwareWebGLRenderer(gl: WebGL2RenderingContext): boolean {
  try {
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    if (!ext) return false;
    const renderer = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) ?? "");
    return /swiftshader|basic render|llvmpipe|software|mesa offscreen|angle.*warp/i.test(renderer);
  } catch {
    return false;
  }
}

export const HorizonAuraCanvas = memo(function HorizonAuraCanvas({
  phase,
  resolvedTheme,
  surfacePalette = "default",
  reducedMotion = false,
}: HorizonAuraCanvasProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const redrawAndWakeRef = useRef<(() => void) | null>(null);
  const stateRef = useRef<{
    phase: HorizonAuraPhase;
    effectivePhase: HorizonAuraPhase;
    phaseAt: number;
    dark: boolean;
    palette: SurfacePaletteId;
    reducedMotion: boolean;
  }>({
    phase,
    effectivePhase: phase,
    phaseAt: typeof performance !== "undefined" ? performance.now() : 0,
    dark: resolvedTheme === "dark",
    palette: surfacePalette,
    reducedMotion,
  });

  useEffect(() => {
    const st = stateRef.current;
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (st.phase !== phase) {
      if (phase === "running" && st.phase !== "start") {
        st.effectivePhase = "start";
      } else {
        st.effectivePhase = phase;
      }
      st.phase = phase;
      st.phaseAt = now;
    }
    st.dark = resolvedTheme === "dark";
    st.palette = surfacePalette;
    st.reducedMotion = reducedMotion;
  }, [phase, resolvedTheme, surfacePalette, reducedMotion]);

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas || typeof window === "undefined") return;

    // Probe hardware WebGL2 on a throwaway 1x1 canvas first so the visible canvas
    // stays pristine for Canvas2D fallback on software renderers (avoiding lost-context white boxes).
    let hardwareWebGL2Available = false;
    try {
      const probe = document.createElement("canvas");
      probe.width = 1;
      probe.height = 1;
      const probeGl = probe.getContext("webgl2", {
        failIfMajorPerformanceCaveat: true,
      });
      if (probeGl) {
        hardwareWebGL2Available = !isSoftwareWebGLRenderer(probeGl);
        probeGl.getExtension("WEBGL_lose_context")?.loseContext();
      }
    } catch {
      hardwareWebGL2Available = false;
    }

    const gl = hardwareWebGL2Available
      ? canvas.getContext("webgl2", {
          alpha: true,
          premultipliedAlpha: true,
          antialias: false,
          preserveDrawingBuffer: false,
          failIfMajorPerformanceCaveat: true,
        })
      : null;

    let prog: WebGLProgram | null = null;
    let ctx2d: CanvasRenderingContext2D | null = null;
    const uniforms: Record<string, WebGLUniformLocation | null> = {};

    if (gl) {
      const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
      const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
      if (vs && fs) {
        const linked = gl.createProgram();
        if (linked) {
          gl.attachShader(linked, vs);
          gl.attachShader(linked, fs);
          gl.linkProgram(linked);
          if (gl.getProgramParameter(linked, gl.LINK_STATUS)) {
            prog = linked;
            for (const name of [
              "uRes",
              "uTime",
              "uDpr",
              "uDark",
              "uStrength",
              "uReach",
              "uChroma",
              "uSurge",
              "uSemantic",
              "uStopA",
              "uStopB",
              "uStopC",
              "uStopD",
            ]) {
              uniforms[name] = gl.getUniformLocation(prog, name);
            }
          } else {
            gl.deleteProgram(linked);
          }
        }
        gl.deleteShader(vs);
        gl.deleteShader(fs);
      }
    }

    // Software-renderer / no-WebGL2 fallback: render ONE lightweight static gradient frame
    // instead of burning CPU on a continuous 2D canvas loop.
    if (!prog) {
      ctx2d = canvas.getContext("2d");
    }

    let rafId = 0;
    let lastDrawMs = 0;
    let simTimeSec = 0;
    let lastNowMs = performance.now();
    let disposed = false;
    // Dynamic Resolution Scaling (DRS): automatically adapts framebuffer scale
    // if real-world frame cost spikes (e.g. 4K + third-party DWM hooks), keeping
    // the exact same visual look while guaranteeing smooth 60fps input responsiveness.
    let qualityScale = 1.0;
    let slowFrameStreak = 0;
    let extremeLagStreak = 0;
    let staticLocked = false;

    const resize = () => {
      const rect = host.getBoundingClientRect();
      // Cap ambient horizon framebuffer to <= 960x320; bilinear CSS upscaling is
      // visually identical for a soft aura while cutting 4K fragment work by up to 12x.
      const baseDpr = Math.min(1.0, (window.devicePixelRatio || 1) * 0.75) * qualityScale;
      const rawW = Math.max(1, rect.width * baseDpr);
      const rawH = Math.max(1, rect.height * baseDpr);
      const capScale = Math.min(1, 960 / Math.max(rawW, 1), 320 / Math.max(rawH, 1));
      const dpr = Math.max(0.2, baseDpr * capScale);
      const w = Math.max(1, Math.round(rect.width * dpr));
      const h = Math.max(1, Math.round(rect.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      return dpr;
    };

    const drawFrame = (nowMs: number, dpr: number) => {
      const st = stateRef.current;
      const age = Math.max(0, nowMs - st.phaseAt);
      if (st.effectivePhase === "start" && age >= START_MS && st.phase === "running") {
        st.effectivePhase = "running";
        st.phaseAt = nowMs;
      }
      const opt = computeOptics(st.effectivePhase, age, nowMs, st.dark);
      const dt = Math.min(0.08, Math.max(0, (nowMs - lastNowMs) * 0.001));
      lastNowMs = nowMs;
      simTimeSec += dt * opt.speed;
      const stops = resolveSpectrumStops(st.dark, st.palette);

      if (gl && prog && !gl.isContextLost()) {
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.useProgram(prog);
        gl.uniform2f(uniforms["uRes"] ?? null, canvas.width, canvas.height);
        gl.uniform1f(uniforms["uTime"] ?? null, simTimeSec);
        gl.uniform1f(uniforms["uDpr"] ?? null, dpr);
        gl.uniform1f(uniforms["uDark"] ?? null, st.dark ? 1 : 0);
        gl.uniform1f(uniforms["uStrength"] ?? null, opt.strength);
        gl.uniform1f(uniforms["uReach"] ?? null, opt.reach);
        gl.uniform1f(uniforms["uChroma"] ?? null, opt.chroma);
        gl.uniform1f(uniforms["uSurge"] ?? null, opt.surge);
        gl.uniform1f(uniforms["uSemantic"] ?? null, opt.semantic);
        gl.uniform3f(uniforms["uStopA"] ?? null, stops[0][0], stops[0][1], stops[0][2]);
        gl.uniform3f(uniforms["uStopB"] ?? null, stops[1][0], stops[1][1], stops[1][2]);
        gl.uniform3f(uniforms["uStopC"] ?? null, stops[2][0], stops[2][1], stops[2][2]);
        gl.uniform3f(uniforms["uStopD"] ?? null, stops[3][0], stops[3][1], stops[3][2]);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      } else if (ctx2d) {
        draw2DFallback(ctx2d, canvas.width, canvas.height, simTimeSec, st.dark, stops, opt);
      }
    };

    const isPaused = () => {
      if (stateRef.current.reducedMotion) return true;
      if (!prog || staticLocked) return true;
      if (typeof document !== "undefined" && document.hidden) return true;
      if (
        typeof document !== "undefined" &&
        typeof document.hasFocus === "function" &&
        !document.hasFocus() &&
        stateRef.current.effectivePhase === "idle"
      ) {
        return true;
      }
      return false;
    };

    const scheduleNext = () => {
      if (disposed || rafId || isPaused()) return;
      rafId = window.requestAnimationFrame(tick);
    };

    const tick = (nowMs: number) => {
      rafId = 0;
      if (disposed) return;
      if (isPaused()) return;
      const st = stateRef.current;
      const gapMs = st.effectivePhase !== "idle" ? 33 : 95;
      const elapsed = lastDrawMs === 0 ? gapMs : nowMs - lastDrawMs;
      if (elapsed >= gapMs || lastDrawMs === 0) {
        const prevDraw = lastDrawMs;
        lastDrawMs = nowMs;
        const tStart = performance.now();
        const dpr = resize();
        drawFrame(nowMs, dpr);
        const drawCostMs = performance.now() - tStart;

        if (prevDraw > 0) {
          const isSlow = drawCostMs > 16 || elapsed > gapMs + 55;
          if (isSlow) {
            slowFrameStreak += 1;
            if (slowFrameStreak >= 4 && qualityScale > 0.5) {
              qualityScale = qualityScale > 0.72 ? 0.7 : 0.5;
              slowFrameStreak = 0;
            } else if (qualityScale <= 0.5 && (drawCostMs > 45 || elapsed > gapMs + 140)) {
              extremeLagStreak += 1;
              if (extremeLagStreak >= 6) {
                staticLocked = true;
                return;
              }
            }
          } else {
            slowFrameStreak = 0;
            extremeLagStreak = 0;
          }
        }
      }
      scheduleNext();
    };

    const handleWake = () => {
      if (disposed) return;
      const d = resize();
      drawFrame(performance.now(), d);
      if (!isPaused()) {
        lastNowMs = performance.now();
        scheduleNext();
      }
    };
    redrawAndWakeRef.current = handleWake;

    const handleContextLost = (ev: Event) => {
      ev.preventDefault();
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };
    canvas.addEventListener("webglcontextlost", handleContextLost);

    const dpr0 = resize();
    drawFrame(performance.now(), dpr0);
    scheduleNext();

    if (typeof window !== "undefined") {
      window.addEventListener("focus", handleWake);
      document.addEventListener("visibilitychange", handleWake);
    }

    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            if (!disposed) {
              const d = resize();
              drawFrame(performance.now(), d);
            }
          })
        : null;
    ro?.observe(host);

    return () => {
      disposed = true;
      redrawAndWakeRef.current = null;
      if (rafId) window.cancelAnimationFrame(rafId);
      canvas.removeEventListener("webglcontextlost", handleContextLost);
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", handleWake);
        document.removeEventListener("visibilitychange", handleWake);
      }
      ro?.disconnect();
      if (gl && prog && !gl.isContextLost()) {
        gl.deleteProgram(prog);
      }
    };
  }, []);

  useEffect(() => {
    redrawAndWakeRef.current?.();
  }, [reducedMotion, resolvedTheme, surfacePalette, phase]);

  return (
    <div
      ref={hostRef}
      className="zenshi-conv-aura-host"
      data-aura-phase={phase}
      data-testid="conv-horizon-aura"
      aria-hidden="true"
    >
      <canvas ref={canvasRef} className="zenshi-conv-aura-canvas" />
    </div>
  );
});
