import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  Eye,
  EyeOff,
  Minus,
  Square,
  X,
} from "lucide-react";
import type {
  AppIconId,
  LocalAuthStatus,
  LocaleMode,
  ResolvedTheme,
  ThemeMode,
} from "../../../shared/contracts.js";
import { useI18n } from "../../lib/i18n.js";
import { ZenshiInkMark } from "../chrome/TitleBar.js";

export interface OnboardingGateProps {
  readonly authStatus: LocalAuthStatus;
  readonly platform: string;
  readonly isMaximized: boolean;
  readonly resolvedTheme: ResolvedTheme;
  readonly themeMode: ThemeMode;
  readonly appIcon: AppIconId;
  readonly onSelectTheme: (mode: ThemeMode) => void;
  readonly onSelectLanguage?: (locale: LocaleMode) => void;
  readonly onRegister: (input: {
    readonly username: string;
    readonly password: string;
    readonly theme: ThemeMode;
    readonly layoutPreset?: "knowledge" | "engineering";
  }) => Promise<void>;
  readonly onLogin: (input: {
    readonly username: string;
    readonly password: string;
  }) => Promise<void>;
  readonly onMinimize: () => void;
  readonly onToggleMaximize: () => void;
  readonly onClose: () => void;
}

type IntroPhase = "logo" | "content" | "done";
type OnboardingStep = "account" | "theme" | "persona";
type StepDirection = "forward" | "backward" | "up";

// ---------------------------------------------------------------------------
// 1. Velocity-Matched Cubic-Bezier Physics
// ---------------------------------------------------------------------------

const RISE_BEZIER = [0.55, 0, 0.24, 1] as const;
const CONTENT_BEZIER = [0.16, 1, 0.3, 1] as const;
const FADE_BEZIER = [0.5, 1, 0.89, 1] as const;

function computeLinearUnblurEasing(scale: number): string {
  const stops: string[] = [];
  const [x1, y1, x2, y2] = FADE_BEZIER;
  for (let i = 0; i <= 16; i += 1) {
    const progress = i / 16;
    let lo = 0;
    let hi = 1;
    for (let iter = 0; iter < 30; iter += 1) {
      const mid = (lo + hi) / 2;
      const bx =
        3 * (1 - mid) * (1 - mid) * mid * x1 +
        3 * (1 - mid) * mid * mid * x2 +
        mid * mid * mid;
      if (bx < progress) lo = mid;
      else hi = mid;
    }
    const t = (lo + hi) / 2;
    const by =
      3 * (1 - t) * (1 - t) * t * y1 +
      3 * (1 - t) * t * t * y2 +
      t * t * t;
    const val = Math.min(1, scale * by * by);
    stops.push(`${val.toFixed(3)} ${(progress * 100).toFixed(2)}%`);
  }
  return `linear(${stops.join(", ")})`;
}

const PEAK_RISE = (() => {
  const [a, b, c, d] = RISE_BEZIER;
  let best = { t: 0, y: 0, slope: 0 };
  for (let i = 1; i < 1000; i += 1) {
    const h = i / 1000;
    const dy = 3 * (1 - h) * (1 - h) * b + 6 * (1 - h) * h * (d - b) + 3 * h * h * (1 - d);
    const dx = 3 * (1 - h) * (1 - h) * a + 6 * (1 - h) * h * (c - a) + 3 * h * h * (1 - c);
    const slope = dy / dx;
    if (slope > best.slope) {
      best = {
        t: 3 * (1 - h) * (1 - h) * h * a + 3 * (1 - h) * h * h * c + h * h * h,
        y: 3 * (1 - h) * (1 - h) * h * b + 3 * (1 - h) * h * h * d + h * h * h,
        slope,
      };
    }
  }
  return best;
})();

const INTRO_HANDOFF_MS = Math.round(1750 + PEAK_RISE.t * 1750);
const INTRO_CONTENT_MS = Math.round(
  ((CONTENT_BEZIER[1] / CONTENT_BEZIER[0]) * (1 - PEAK_RISE.y) * 1750) / PEAK_RISE.slope,
);
const INTRO_DONE_MS = Math.max(3500, INTRO_HANDOFF_MS + 120 + INTRO_CONTENT_MS);
const UNBLUR_EASE = computeLinearUnblurEasing(1);
const SHARP_EASE = computeLinearUnblurEasing(2);
let hasPlayedIntroOnce = false;

// ---------------------------------------------------------------------------
// 2. Two-Pass WebGL Halftone Aurora Horizon Shader
// ---------------------------------------------------------------------------

const VERTEX_SHADER_SRC = `
attribute vec2 p;
void main() { gl_Position = vec4(p, 0., 1.); }
`;

const FIELD_PASS_FRAGMENT_SRC = `
precision highp float;
uniform vec2 uRes;
uniform float uDpr, uTime, uFieldCell;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x),
             mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0., a = .5;
  for (int i = 0; i < 4; i++) { v += a * noise(p); p = p * 2.03 + 17.1; a *= .5; }
  return v;
}

void main() {
  vec2 px = gl_FragCoord.xy * uFieldCell;
  vec2 res = uRes / uDpr;
  float t = uTime;
  vec2 p = (px - res * .5) / res.y;
  vec2 q = p + .08 * vec2(fbm(p * 2. + vec2(t * .05, 0.)),
                          fbm(p * 2. + vec2(3.1, -t * .04))) - .04;
  gl_FragColor = vec4(
    fbm(vec2(px.x / 240. + t * .05, t * .03)),
    fbm(vec2(px.x / 90. + t * .07, t * .05 + 3.)),
    fbm(q * 1.5),
    fbm(q * 3. + t * .05));
}
`;

const HORIZON_FRAGMENT_SRC = `
precision highp float;
uniform vec2 uRes, uFieldRes;
uniform float uDpr, uTime, uDark, uReach, uIntensity, uStretch, uPresence, uFieldCell;
uniform sampler2D uField;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float halftone(vec2 px, vec2 res, float y, float t, float cell, float mask) {
  float persp = 1. / (.55 + y);
  vec2 g = vec2((px.x - res.x * .5) * persp, res.y * log(.55 + y));
  g.y += 10. * sin(g.x * .007 + t * .22) + 3. * sin(g.x * .019 - t * .15);
  vec2 c = fract(g / cell) - .5;
  float r = .08 + .16 * mask;
  return (1. - smoothstep(r - .06, r, length(c))) * mask;
}

const vec3 DEEP_SPACE_BLUE = vec3(.059, .090, .227);
const vec3 ZENITH_BLUE = vec3(.192, .525, 1.000);
const vec3 SKY_BLUE = vec3(.361, .776, .988);
const vec3 HAZE_BLUE = vec3(.733, .886, 1.000);

vec3 blueLoop(float x) {
  x = fract(x) * 4.;
  float f = smoothstep(0., 1., fract(x));
  vec3 indigo = mix(DEEP_SPACE_BLUE, ZENITH_BLUE, .84);
  vec3 ice = mix(SKY_BLUE, HAZE_BLUE, .35);
  return x < 1. ? mix(ZENITH_BLUE, indigo, f)
       : x < 2. ? mix(indigo, SKY_BLUE, f)
       : x < 3. ? mix(SKY_BLUE, ice, f)
       : mix(ice, ZENITH_BLUE, f);
}

void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  if (uv.y / max(uReach, .01) - .25 * uStretch > 1.6) {
    gl_FragColor = vec4(0.);
    return;
  }
  vec2 px = gl_FragCoord.xy / uDpr;
  vec2 res = uRes / uDpr;
  float t = uTime;
  vec4 noise = texture2D(uField, px / (uFieldCell * uFieldRes));

  float y = uv.y / max(uReach, .01);
  float jut = noise.r - .5;
  float h = y + uStretch * (.35 * jut + .1 * (noise.g - .5));
  float glow = exp(-max(h, 0.) * max(h, 0.) * 4.) *
      mix(.35, 1., smoothstep(0., .3, uv.x) * (1. - smoothstep(.7, 1., uv.x)));
  vec3 base = blueLoop(px.x / res.x * .9 + t * .025 + .2 * noise.b);
  float n = noise.a;
  float field = (1. - exp(-1.8 * glow * (.75 + .45 * n))) / (1. - exp(-1.8 * 1.2));
  float hot = .75 * smoothstep(.65, 1., field);

  float band = smoothstep(.3, .55, field) * (1. - smoothstep(.7, .98, field));
  float mask = band * .8 * smoothstep(.12, .32, -jut);
  float dA = mask > 0. ? halftone(px, res, uv.y, t, 7., mask) : 0.;
  float grain = hash(px + fract(t * 7.) * 91.) - .5;

  vec3 c, dc;
  float a, da;
  if (uDark > .5) {
    vec3 fill = base * (1. + .25 * hot) * mix(.7, 1.1, uIntensity);
    c = fill + grain * .07;
    dc = min(fill * 1.6, 1.);
    a = field * .6;
    a = clamp(a * mix(1., uIntensity, smoothstep(0., .5, a)) * uPresence, 0., 1.);
    da = clamp(dA * sqrt(a) * .75, 0., 1.);
  } else {
    float bl = dot(base, vec3(.299, .587, .114));
    float sky = .5 * smoothstep(.5, .73, bl);
    vec3 tint = mix(base, vec3(.02, .675, .99), sky);
    vec3 fill = mix(
      vec3(1.),
      mix(tint, vec3(1.), (.05 + hot * .3) * (1. - .65 * sky)),
      mix(.7, .94, sky)
    );
    c = mix(vec3(1.), fill, smoothstep(0., .08, field)) + grain * .05;
    dc = clamp(mix(vec3(bl), tint, 1.45) * mix(.65, .7, sky), 0., 1.);
    a = field * mix(.6, .7, sky) * 1.8;
    a = clamp(a * mix(1., uIntensity, smoothstep(0., .5, a)) * uPresence, 0., 1.);
    da = clamp(dA * mix(.86, .95, sky) * 1.8 * uIntensity * uPresence, 0., 1.);
  }
  vec4 o = vec4(clamp(c, 0., 1.) * a * (1. - da) + dc * da, a + da * (1. - a));
  o += (hash(px * 1.7 + fract(t * 3.) * 57.) - .5) / 255. * (1. - uDark);
  gl_FragColor = clamp(o, 0., 1.);
}
`;

interface HorizonRenderer {
  draw(uniforms: Readonly<Record<string, number>>): void;
  resize(widthCss: number, heightCss: number): boolean;
  dispose(): void;
}

function createHorizonWebglRenderer(
  canvas: HTMLCanvasElement,
  initWidth: number,
  initHeight: number,
): HorizonRenderer | null {
  const dpr = Math.min(2, typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1);
  let gl: WebGLRenderingContext | null = null;
  try {
    gl = canvas.getContext("webgl", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      powerPreference: "low-power",
    });
  } catch {
    return null;
  }
  if (!gl) return null;
  const ctx = gl;

  const shaders: WebGLShader[] = [];
  const programs: WebGLProgram[] = [];

  const compile = (type: number, src: string): WebGLShader | null => {
    const sh = ctx.createShader(type);
    if (!sh) return null;
    shaders.push(sh);
    ctx.shaderSource(sh, src);
    ctx.compileShader(sh);
    if (!ctx.getShaderParameter(sh, ctx.COMPILE_STATUS)) return null;
    return sh;
  };

  const link = (vs: WebGLShader, fragSrc: string): WebGLProgram | null => {
    const fs = compile(ctx.FRAGMENT_SHADER, fragSrc);
    const prog = ctx.createProgram();
    if (!fs || !prog) return null;
    programs.push(prog);
    ctx.attachShader(prog, vs);
    ctx.attachShader(prog, fs);
    ctx.linkProgram(prog);
    if (!ctx.getProgramParameter(prog, ctx.LINK_STATUS)) return null;
    return prog;
  };

  const cleanup = () => {
    for (const pr of programs) ctx.deleteProgram(pr);
    for (const sh of shaders) ctx.deleteShader(sh);
  };

  const vs = compile(ctx.VERTEX_SHADER, VERTEX_SHADER_SRC);
  if (!vs) {
    cleanup();
    return null;
  }
  const fieldProg = link(vs, FIELD_PASS_FRAGMENT_SRC);
  const mainProg = link(vs, HORIZON_FRAGMENT_SRC);
  if (!fieldProg || !mainProg) {
    cleanup();
    return null;
  }

  const quadBuf = ctx.createBuffer();
  ctx.bindBuffer(ctx.ARRAY_BUFFER, quadBuf);
  ctx.bufferData(ctx.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), ctx.STATIC_DRAW);

  const attrLoc = ctx.getAttribLocation(mainProg, "p");
  if (ctx.getAttribLocation(fieldProg, "p") !== attrLoc || attrLoc < 0) {
    ctx.deleteBuffer(quadBuf);
    cleanup();
    return null;
  }
  ctx.enableVertexAttribArray(attrLoc);
  ctx.vertexAttribPointer(attrLoc, 2, ctx.FLOAT, false, 0, 0);

  const uniformCache = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();
  const loc = (prog: WebGLProgram, name: string): WebGLUniformLocation | null => {
    let map = uniformCache.get(prog);
    if (!map) {
      map = new Map();
      uniformCache.set(prog, map);
    }
    if (!map.has(name)) {
      map.set(name, ctx.getUniformLocation(prog, name));
    }
    return map.get(name) ?? null;
  };

  const fieldTex = ctx.createTexture();
  const fieldFbo = ctx.createFramebuffer();
  ctx.bindTexture(ctx.TEXTURE_2D, fieldTex);
  ctx.texParameteri(ctx.TEXTURE_2D, ctx.TEXTURE_MIN_FILTER, ctx.LINEAR);
  ctx.texParameteri(ctx.TEXTURE_2D, ctx.TEXTURE_MAG_FILTER, ctx.LINEAR);
  ctx.texParameteri(ctx.TEXTURE_2D, ctx.TEXTURE_WRAP_S, ctx.CLAMP_TO_EDGE);
  ctx.texParameteri(ctx.TEXTURE_2D, ctx.TEXTURE_WRAP_T, ctx.CLAMP_TO_EDGE);

  const cellCssPx = 2;
  let pixelW = 0;
  let pixelH = 0;
  let fieldW = 0;
  let fieldH = 0;

  const resize = (wCss: number, hCss: number): boolean => {
    const nextW = Math.max(1, Math.round(wCss * dpr));
    const nextH = Math.max(1, Math.round(hCss * dpr));
    if (pixelW && nextW === canvas.width && nextH === canvas.height) return false;
    pixelW = nextW;
    pixelH = nextH;
    canvas.width = pixelW;
    canvas.height = pixelH;

    for (const pr of programs) {
      ctx.useProgram(pr);
      ctx.uniform2f(loc(pr, "uRes"), pixelW, pixelH);
      ctx.uniform1f(loc(pr, "uDpr"), dpr);
    }

    fieldW = Math.ceil(pixelW / dpr / cellCssPx) + 1;
    fieldH = Math.ceil(pixelH / dpr / cellCssPx) + 1;
    ctx.bindTexture(ctx.TEXTURE_2D, fieldTex);
    ctx.texImage2D(
      ctx.TEXTURE_2D,
      0,
      ctx.RGBA,
      fieldW,
      fieldH,
      0,
      ctx.RGBA,
      ctx.UNSIGNED_BYTE,
      null,
    );
    ctx.bindFramebuffer(ctx.FRAMEBUFFER, fieldFbo);
    ctx.framebufferTexture2D(
      ctx.FRAMEBUFFER,
      ctx.COLOR_ATTACHMENT0,
      ctx.TEXTURE_2D,
      fieldTex,
      0,
    );
    ctx.bindFramebuffer(ctx.FRAMEBUFFER, null);

    ctx.useProgram(fieldProg);
    ctx.uniform1f(loc(fieldProg, "uFieldCell"), cellCssPx);

    ctx.useProgram(mainProg);
    ctx.uniform1f(loc(mainProg, "uFieldCell"), cellCssPx);
    ctx.uniform2f(loc(mainProg, "uFieldRes"), fieldW, fieldH);
    ctx.uniform1i(loc(mainProg, "uField"), 0);
    ctx.viewport(0, 0, pixelW, pixelH);
    return true;
  };

  resize(initWidth || 1280, initHeight || 800);

  const applyUniforms = (prog: WebGLProgram, uniforms: Readonly<Record<string, number>>) => {
    for (const [k, val] of Object.entries(uniforms)) {
      ctx.uniform1f(loc(prog, k), val);
    }
  };

  return {
    draw(uniforms) {
      if (ctx.isContextLost()) return;
      ctx.bindFramebuffer(ctx.FRAMEBUFFER, fieldFbo);
      ctx.viewport(0, 0, fieldW, fieldH);
      ctx.useProgram(fieldProg);
      applyUniforms(fieldProg, uniforms);
      ctx.drawArrays(ctx.TRIANGLES, 0, 3);

      ctx.bindFramebuffer(ctx.FRAMEBUFFER, null);
      ctx.viewport(0, 0, pixelW, pixelH);
      ctx.useProgram(mainProg);
      ctx.activeTexture(ctx.TEXTURE0);
      ctx.bindTexture(ctx.TEXTURE_2D, fieldTex);
      applyUniforms(mainProg, uniforms);
      ctx.drawArrays(ctx.TRIANGLES, 0, 3);
    },
    resize,
    dispose() {
      ctx.deleteBuffer(quadBuf);
      if (fieldTex) ctx.deleteTexture(fieldTex);
      if (fieldFbo) ctx.deleteFramebuffer(fieldFbo);
      cleanup();
    },
  };
}

function OnboardingHorizonGlow({
  fadeIn,
  isDark,
  reducedMotion,
}: {
  readonly fadeIn: boolean;
  readonly isDark: boolean;
  readonly reducedMotion: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [fallbackMode, setFallbackMode] = useState(false);
  const isDarkRef = useRef(isDark);
  isDarkRef.current = isDark;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const renderer = createHorizonWebglRenderer(
      canvas,
      canvas.clientWidth || 1280,
      canvas.clientHeight || 800,
    );
    if (!renderer) {
      setFallbackMode(true);
      return;
    }
    setFallbackMode(false);

    const startTime = performance.now();
    let lastDraw = -Infinity;
    let rafId = 0;

    const presenceAt = (now: number): number => {
      if (reducedMotion || !fadeIn) return 1;
      const clamped = Math.min(1, Math.max(0, (now - startTime) / 2800));
      return -(Math.cos(Math.PI * clamped) - 1) / 2;
    };

    const drawFrame = (now: number) => {
      lastDraw = now;
      renderer.draw({
        uTime: 12 + (reducedMotion ? 0 : (now - startTime) / 1000),
        uDark: isDarkRef.current ? 1 : 0,
        uReach: 0.47,
        uIntensity: 0.6,
        uPresence: presenceAt(now),
        uStretch: 0.6,
      });
    };

    const tick = (now: number) => {
      rafId = window.requestAnimationFrame(tick);
      const minInterval = presenceAt(now) < 1 ? 33 : 66;
      if (now - lastDraw >= minInterval) {
        drawFrame(now);
      }
    };

    const syncLoop = () => {
      window.cancelAnimationFrame(rafId);
      if (document.hidden) return;
      if (reducedMotion) {
        drawFrame(performance.now());
      } else {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    syncLoop();

    const ro = new ResizeObserver(() => {
      if (renderer.resize(canvas.clientWidth, canvas.clientHeight) && !document.hidden) {
        drawFrame(performance.now());
      }
    });
    ro.observe(canvas);

    const onContextLost = () => {
      window.cancelAnimationFrame(rafId);
      setFallbackMode(true);
    };
    canvas.addEventListener("webglcontextlost", onContextLost);
    document.addEventListener("visibilitychange", syncLoop);

    return () => {
      canvas.removeEventListener("webglcontextlost", onContextLost);
      document.removeEventListener("visibilitychange", syncLoop);
      ro.disconnect();
      window.cancelAnimationFrame(rafId);
      renderer.dispose();
    };
  }, [fadeIn, reducedMotion]);

  // Immediate redraw when user toggles Light / Dark on Step 2 under reducedMotion
  useEffect(() => {
    if (reducedMotion && canvasRef.current) {
      window.dispatchEvent(new Event("resize"));
    }
  }, [isDark, reducedMotion]);

  return (
    <div
      aria-hidden="true"
      data-testid="onboarding-brand-glow"
      className="pointer-events-none absolute inset-0 -z-10 overflow-hidden"
      style={fallbackMode ? { background: "var(--zenshi-onboarding-glow)" } : undefined}
    >
      <canvas
        ref={canvasRef}
        hidden={fallbackMode}
        className="block h-full w-full"
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// 3. Visual IDE Miniature Artwork
// ---------------------------------------------------------------------------

function ThemePreviewArtwork({
  variant,
  className = "h-full w-full",
  style,
}: {
  readonly variant: "light" | "dark";
  readonly className?: string;
  readonly style?: CSSProperties;
}) {
  const p = variant === "light" ? "--zenshi-preview-light" : "--zenshi-preview-dark";
  return (
    <svg
      viewBox="0 0 160 96"
      aria-hidden="true"
      className={className}
      style={style}
    >
      {/* Outer Frame */}
      <rect width="160" height="96" rx="6" fill={`var(${p}-frame)`} />
      {/* Inner Sidebar Surface */}
      <rect x="3" y="3" width="154" height="90" rx="4" fill={`var(${p}-sidebar)`} />
      {/* Editor Tab + Active Sheet */}
      <rect x="58" y="8" width="52" height="14" rx="2" fill={`var(${p}-canvas)`} />
      <rect x="58" y="20" width="99" height="73" fill={`var(${p}-canvas)`} />

      {/* Left Sidebar Pills */}
      <rect x="14" y="13" width="27" height="4" rx="2" fill={`var(${p}-pill)`} />
      <rect x="14" y="22" width="27" height="4" rx="2" fill={`var(${p}-pill)`} />
      <rect x="14" y="31" width="17" height="4" rx="2" fill={`var(${p}-pill)`} />
      <rect x="14" y="40" width="23" height="4" rx="2" fill={`var(${p}-pill)`} />
      <rect x="14" y="49" width="19" height="4" rx="2" fill={`var(${p}-pill)`} />
      <rect x="14" y="58" width="22" height="4" rx="2" fill={`var(${p}-pill)`} />

      {/* Tab Title Pill */}
      <rect x="65" y="13" width="38" height="4" rx="2" fill={`var(${p}-pill)`} />

      {/* Syntax-Colored Code Pills */}
      <rect x="65" y="28" width="15" height="4.5" rx="2.25" fill={`var(${p}-c4)`} />
      <rect x="84" y="28" width="46" height="4.5" rx="2.25" fill={`var(${p}-c2)`} />

      <rect x="65" y="41" width="26" height="4.5" rx="2.25" fill={`var(${p}-c3)`} />
      <rect x="95" y="41" width="42" height="4.5" rx="2.25" fill={`var(${p}-c4)`} />

      <rect x="65" y="50" width="28" height="4.5" rx="2.25" fill={`var(${p}-c4)`} />
      <rect x="97" y="50" width="28" height="4.5" rx="2.25" fill={`var(${p}-c5)`} />

      <rect x="65" y="59" width="18" height="4.5" rx="2.25" fill={`var(${p}-c4)`} />
      <rect x="87" y="59" width="38" height="4.5" rx="2.25" fill={`var(${p}-c5)`} />

      <rect x="65" y="72" width="43" height="4.5" rx="2.25" fill={`var(${p}-c1)`} />
      <rect x="112" y="72" width="26" height="4.5" rx="2.25" fill={`var(${p}-c3)`} />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// 4. Main Multi-Step Onboarding Gate (`account` -> `theme` -> `persona`)
// ---------------------------------------------------------------------------

interface PersonaOption {
  readonly id: string;
  readonly label: string;
  readonly preset: "engineering" | "knowledge";
}

export function OnboardingGate({
  authStatus,
  platform,
  isMaximized,
  resolvedTheme,
  themeMode,
  appIcon,
  onSelectTheme,
  onRegister,
  onLogin,
  onMinimize,
  onToggleMaximize,
  onClose,
}: OnboardingGateProps) {
  const { t } = useI18n();
  const shellRef = useRef<HTMLDivElement | null>(null);
  const logoAnchorRef = useRef<HTMLDivElement | null>(null);
  const usernameInputRef = useRef<HTMLInputElement | null>(null);
  const personaGroupRef = useRef<HTMLDivElement | null>(null);

  const prefersReduced =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const [shouldPlayIntro] = useState(() => !prefersReduced && !hasPlayedIntroOnce);
  const [introPhase, setIntroPhase] = useState<IntroPhase>(
    shouldPlayIntro ? "logo" : "done",
  );
  const introTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const [exiting, setExiting] = useState(false);
  const [step, setStep] = useState<OnboardingStep>("account");
  const [stepDirection, setStepDirection] = useState<StepDirection>("forward");
  const [transitioningStep, setTransitioningStep] = useState(false);

  const [mode, setMode] = useState<"register" | "login">(
    authStatus.hasAccounts ? "login" : "register",
  );
  const [username, setUsername] = useState(
    authStatus.accounts[0]?.username ?? "",
  );
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [selectedPersonaId, setSelectedPersonaId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (step !== "account") return;
    setMode(authStatus.hasAccounts ? "login" : "register");
    if (authStatus.accounts[0] && !username) {
      setUsername(authStatus.accounts[0].username);
    }
  }, [authStatus.hasAccounts, authStatus.accounts, step, username]);

  // Center-to-crown measurement & velocity-matched reveal
  useLayoutEffect(() => {
    if (!shouldPlayIntro) {
      setIntroPhase("done");
      return;
    }
    const shell = shellRef.current;
    const logo = logoAnchorRef.current;
    if (!shell || !logo) return;
    hasPlayedIntroOnce = true;

    const shellRect = shell.getBoundingClientRect();
    const logoRect = logo.getBoundingClientRect();
    const dx =
      shellRect.left + shellRect.width / 2 - (logoRect.left + logoRect.width / 2);
    const dy =
      shellRect.top + shellRect.height / 2 - (logoRect.top + logoRect.height / 2);

    const vars: Readonly<Record<string, string>> = {
      "--intro-in": "1400ms",
      "--intro-in-at": "500ms",
      "--intro-in-ease": `cubic-bezier(${FADE_BEZIER.join(", ")})`,
      "--intro-unblur-ease": UNBLUR_EASE,
      "--intro-sharp-ease": SHARP_EASE,
      "--intro-rise": "1750ms",
      "--intro-rise-at": "1750ms",
      "--intro-rise-ease": `cubic-bezier(${RISE_BEZIER.join(", ")})`,
      "--intro-content": `${INTRO_CONTENT_MS}ms`,
      "--intro-content-ease": `cubic-bezier(${CONTENT_BEZIER.join(", ")})`,
      "--intro-card-at": "60ms",
      "--intro-footer-at": "120ms",
      "--intro-dx": `${Math.round(dx)}px`,
      "--intro-dy": `${Math.round(dy)}px`,
      "--intro-scale-from": "2.25",
      "--intro-content-dy": `${Math.round(dy * (1 - PEAK_RISE.y))}px`,
    };
    for (const [k, v] of Object.entries(vars)) {
      shell.style.setProperty(k, v);
    }

    const contentTimer = setTimeout(() => {
      setIntroPhase("content");
    }, INTRO_HANDOFF_MS);

    const doneTimer = setTimeout(() => {
      setIntroPhase("done");
    }, INTRO_DONE_MS);

    introTimersRef.current = [contentTimer, doneTimer];
    return () => {
      for (const tId of introTimersRef.current) clearTimeout(tId);
      introTimersRef.current = [];
    };
  }, [shouldPlayIntro]);

  useEffect(() => {
    if (introPhase === "done" && step === "account") {
      usernameInputRef.current?.focus();
    }
  }, [introPhase, mode, step]);

  const navigateStep = useCallback(
    (nextStep: OnboardingStep, dir: StepDirection) => {
      if (prefersReduced) {
        setStepDirection(dir);
        setStep(nextStep);
        return;
      }
      setStepDirection(dir);
      setTransitioningStep(true);
      setTimeout(() => {
        setStep(nextStep);
        setTransitioningStep(false);
      }, dir === "up" ? 350 : 200);
    },
    [prefersReduced],
  );

  // Keyboard ArrowLeft / ArrowRight & Enter handling on Step 2 (`theme`)
  const themeChoices: readonly { readonly id: ThemeMode; readonly label: string }[] = useMemo(
    () => [
      { id: "system", label: t("settings.theme.system") },
      { id: "light", label: t("settings.theme.light") },
      { id: "dark", label: t("settings.theme.dark") },
    ],
    [t],
  );

  const personaChoices: readonly PersonaOption[] = useMemo(
    () => [
      { id: "engineering", label: t("onboarding.personaEngineering"), preset: "engineering" },
      { id: "fullstack", label: t("onboarding.personaFullstack"), preset: "engineering" },
      { id: "systems", label: t("onboarding.personaSystems"), preset: "engineering" },
      { id: "automation", label: t("onboarding.personaAutomation"), preset: "engineering" },
      { id: "design", label: t("onboarding.personaDesign"), preset: "knowledge" },
      { id: "research", label: t("onboarding.personaResearch"), preset: "knowledge" },
    ],
    [t],
  );

  const handleFinishRegistration = useCallback(async () => {
    if (submitting || exiting) return;
    const cleanUser = username.trim();
    if (!cleanUser || password.length < 4) {
      navigateStep("account", "backward");
      return;
    }
    const chosenPersona = personaChoices.find((p) => p.id === selectedPersonaId);
    const layoutPreset = chosenPersona?.preset ?? "engineering";

    setSubmitting(true);
    setErrorMessage(null);
    try {
      setExiting(true);
      await new Promise((r) => setTimeout(r, 380));
      await onRegister({
        username: cleanUser,
        password,
        theme: themeMode,
        layoutPreset,
      });
    } catch (err) {
      setExiting(false);
      setErrorMessage(err instanceof Error ? err.message : String(err));
      navigateStep("account", "backward");
    } finally {
      setSubmitting(false);
    }
  }, [
    exiting,
    navigateStep,
    onRegister,
    password,
    personaChoices,
    selectedPersonaId,
    submitting,
    themeMode,
    username,
  ]);

  useEffect(() => {
    if (step !== "theme") return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "ArrowLeft" || ev.key === "ArrowRight") {
        ev.preventDefault();
        const idx = themeChoices.findIndex((c) => c.id === themeMode);
        if (idx === -1) return;
        const delta = ev.key === "ArrowRight" ? 1 : -1;
        const next = themeChoices[(idx + delta + themeChoices.length) % themeChoices.length]!;
        onSelectTheme(next.id);
      } else if (ev.key === "Enter") {
        ev.preventDefault();
        navigateStep("persona", "up");
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        navigateStep("account", "backward");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [navigateStep, onSelectTheme, step, themeChoices, themeMode]);

  const handleSkipIntro = () => {
    if (introPhase !== "done") {
      for (const tId of introTimersRef.current) clearTimeout(tId);
      introTimersRef.current = [];
      setIntroPhase("done");
    }
  };

  const handleAccountSubmit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (submitting || exiting) return;
    setErrorMessage(null);

    const cleanUser = username.trim();
    if (!cleanUser) {
      setErrorMessage(t("onboarding.username"));
      return;
    }
    if (password.length < 4) {
      setErrorMessage(t("onboarding.passwordPlaceholder"));
      return;
    }

    if (mode === "register") {
      navigateStep("theme", "forward");
      return;
    }

    setSubmitting(true);
    try {
      setExiting(true);
      await new Promise((r) => setTimeout(r, 380));
      await onLogin({
        username: cleanUser,
        password,
      });
    } catch (err) {
      setExiting(false);
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const isMac = platform === "darwin";
  const canSubmitAccount = !submitting && username.trim().length > 0 && password.length > 0;
  const firstName = username.trim().split(/\s+/)[0] || "Zenshi";

  const shellMotion = exiting
    ? "up-exit"
    : step === "persona" && stepDirection === "up" && !transitioningStep
      ? "up-enter"
      : undefined;

  return (
    <div className="relative isolate h-full w-full overflow-hidden bg-zenshi-bg text-zenshi-fg">
      <OnboardingHorizonGlow
        fadeIn={!prefersReduced}
        isDark={resolvedTheme === "dark"}
        reducedMotion={prefersReduced}
      />

      <div
        ref={shellRef}
        onClick={handleSkipIntro}
        data-testid="onboarding-brand-shell"
        data-intro={introPhase === "done" ? undefined : introPhase}
        data-motion={shellMotion}
        className="onboarding-shell zenshi-drag-region relative isolate flex h-full w-full select-none flex-col items-center justify-start overflow-x-hidden overflow-y-auto"
      >
        {/* Minimal Frameless Window Chrome (Back Button on Steps 2-3 + Window Controls) */}
        <header className="flex h-10 w-full shrink-0 items-center justify-between px-3">
          <div className="zenshi-no-drag flex items-center">
            {step !== "account" ? (
              <button
                type="button"
                data-testid="onboarding-back-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  navigateStep(step === "persona" ? "theme" : "account", "backward");
                }}
                aria-label={t("titlebar.back")}
                title={t("titlebar.back")}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              </button>
            ) : null}
          </div>

          {!isMac ? (
            <div
              className="zenshi-no-drag flex items-center gap-0.5"
              role="group"
              aria-label="Window controls"
            >
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onMinimize();
                }}
                aria-label="Minimize window"
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
              >
                <Minus className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleMaximize();
                }}
                aria-label={isMaximized ? "Restore window" : "Maximize window"}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
              >
                {isMaximized ? (
                  <Copy className="h-3 w-3" aria-hidden="true" />
                ) : (
                  <Square className="h-3 w-3" aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onClose();
                }}
                aria-label="Close window"
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-window-close-hover)] hover:text-[var(--zenshi-window-close-hover-fg)] motion-reduce:transition-none"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          ) : null}
        </header>

        {/* Centered 56x56 Brand Emblem (starts at 126x126 in window center and scales down to crown) */}
        <div className="mt-auto flex max-w-full shrink-0 flex-col items-center pt-8 pb-6">
          <div ref={logoAnchorRef} className="h-14 w-14 text-zenshi-fg">
            <div
              data-testid="onboarding-logo"
              className={`relative h-full w-full ${
                introPhase === "done" ? "" : "onboarding-intro-mark"
              }`}
            >
              <ZenshiInkMark
                className="onboarding-intro-mark-sharp h-full w-full"
                iconId={appIcon}
              />
              {introPhase !== "done" ? (
                <ZenshiInkMark
                  className="onboarding-intro-mark-blur absolute inset-0 h-full w-full"
                  iconId={appIcon}
                />
              ) : null}
            </div>
          </div>
        </div>

        {/* Active Step Stage */}
        <main
          onClick={(e) => e.stopPropagation()}
          className="zenshi-no-drag mb-auto flex w-full shrink-0 flex-col items-center px-4 pb-10 transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none"
          style={{
            opacity: transitioningStep ? 0 : 1,
            transform: transitioningStep
              ? stepDirection === "forward"
                ? "translateX(-24px)"
                : "translateX(24px)"
              : "translateX(0)",
          }}
        >
          {/* STEP 1: Welcome Hero + Clean Local Account Panel */}
          {step === "account" ? (
            <div className="flex w-full flex-col items-center">
              <h1 className="entrance-title max-w-full px-4 text-center font-display text-3xl font-normal tracking-tight text-zenshi-fg">
                {t("onboarding.welcomeTitle")}
              </h1>

              <div className="entrance-auth-panel z-10 mt-7 flex w-full max-w-full flex-col items-center">
                <section
                  data-testid="onboarding-auth-card"
                  aria-label={
                    mode === "register"
                      ? t("onboarding.registerTitle")
                      : t("onboarding.loginTitle")
                  }
                  className="w-[420px] max-w-full rounded-2xl border border-zenshi-border bg-zenshi-card px-6 py-6"
                  style={{ boxShadow: "var(--zenshi-shadow-sm)" }}
                >
                  {mode === "login" && authStatus.accounts.length > 1 ? (
                    <div className="mb-4 flex flex-wrap gap-1.5">
                      {authStatus.accounts.map((acc) => {
                        const selected =
                          acc.username.toLowerCase() === username.trim().toLowerCase();
                        return (
                          <button
                            key={acc.id}
                            type="button"
                            onClick={() => {
                              setUsername(acc.username);
                              setErrorMessage(null);
                            }}
                            className={`inline-flex h-7 items-center rounded-md border px-2.5 text-xs transition-colors duration-150 motion-reduce:transition-none ${
                              selected
                                ? "border-zenshi-border-strong bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                                : "border-zenshi-border bg-zenshi-surface text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)]"
                            }`}
                          >
                            {acc.username}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}

                  <form
                    onSubmit={(e) => {
                      void handleAccountSubmit(e);
                    }}
                    className="flex flex-col gap-4"
                  >
                    <div className="flex flex-col gap-1.5">
                      <label
                        htmlFor="zenshi-onboarding-username"
                        className="text-sm font-medium text-zenshi-fg"
                      >
                        {t("onboarding.username")}
                      </label>
                      <input
                        ref={usernameInputRef}
                        id="zenshi-onboarding-username"
                        data-testid="onboarding-username-input"
                        type="text"
                        autoComplete="username"
                        spellCheck={false}
                        value={username}
                        onChange={(e) => {
                          setUsername(e.target.value);
                          if (errorMessage) setErrorMessage(null);
                        }}
                        disabled={submitting}
                        className="h-9 w-full rounded-lg border border-zenshi-border bg-zenshi-bg px-3 text-sm text-zenshi-fg transition-colors duration-150 motion-reduce:transition-none"
                      />
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <label
                        htmlFor="zenshi-onboarding-password"
                        className="text-sm font-medium text-zenshi-fg"
                      >
                        {t("onboarding.password")}
                      </label>
                      <div className="relative flex items-center">
                        <input
                          id="zenshi-onboarding-password"
                          data-testid="onboarding-password-input"
                          type={showPassword ? "text" : "password"}
                          autoComplete={mode === "register" ? "new-password" : "current-password"}
                          value={password}
                          onChange={(e) => {
                            setPassword(e.target.value);
                            if (errorMessage) setErrorMessage(null);
                          }}
                          disabled={submitting}
                          className="h-9 w-full rounded-lg border border-zenshi-border bg-zenshi-bg pr-9 pl-3 text-sm text-zenshi-fg transition-colors duration-150 motion-reduce:transition-none"
                        />
                        {password.length > 0 ? (
                          <button
                            type="button"
                            onClick={() => setShowPassword((v) => !v)}
                            aria-label={showPassword ? "Hide password" : "Show password"}
                            className="absolute right-1.5 inline-flex h-7 w-7 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                          >
                            {showPassword ? (
                              <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                            ) : (
                              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                          </button>
                        ) : null}
                      </div>
                    </div>

                    {errorMessage ? (
                      <div
                        role="alert"
                        data-testid="onboarding-auth-error"
                        className="text-xs leading-snug text-zenshi-danger"
                      >
                        {errorMessage}
                      </div>
                    ) : null}

                    <button
                      type="submit"
                      data-testid="onboarding-submit-btn"
                      disabled={!canSubmitAccount}
                      className={`mt-1 inline-flex h-9 w-full shrink-0 items-center justify-center gap-2 rounded-lg text-sm font-medium transition-colors duration-150 motion-reduce:transition-none ${
                        canSubmitAccount
                          ? "bg-zenshi-fg text-zenshi-bg hover:opacity-90"
                          : "cursor-not-allowed bg-[var(--zenshi-fill-muted)] text-zenshi-muted"
                      }`}
                    >
                      <span>
                        {mode === "register"
                          ? t("onboarding.registerSubmit")
                          : t("onboarding.loginSubmit")}
                      </span>
                      <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
                    </button>
                  </form>
                </section>

                {authStatus.hasAccounts ? (
                  <button
                    type="button"
                    onClick={() => {
                      setMode((m) => (m === "login" ? "register" : "login"));
                      setErrorMessage(null);
                      setPassword("");
                    }}
                    className="mt-4 inline-flex h-7 items-center px-2 text-sm text-zenshi-muted underline underline-offset-2 transition-colors duration-150 hover:text-zenshi-fg motion-reduce:transition-none"
                  >
                    {mode === "login"
                      ? t("onboarding.switchToRegister")
                      : t("onboarding.switchToLogin")}
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}

          {/* STEP 2: Visual Theme Preview Cards (`lie` + `kie` + `Fhe`) */}
          {step === "theme" ? (
            <div
              data-testid="onboarding-theme-step"
              className="entrance-body flex w-full flex-col items-center"
            >
              <h2 className="mb-8 text-center text-xl font-medium text-zenshi-fg">
                {t("onboarding.selectThemeTitle")}
              </h2>

              <div className="flex flex-wrap items-center justify-center gap-6">
                {themeChoices.map((choice) => {
                  const selected = themeMode === choice.id;
                  return (
                    <div
                      key={choice.id}
                      className="flex flex-col items-center justify-center gap-1.5"
                    >
                      <button
                        type="button"
                        aria-pressed={selected}
                        aria-label={choice.label}
                        data-testid={`onboarding-theme-card-${choice.id}`}
                        onClick={() => onSelectTheme(choice.id)}
                        className={`relative h-24 w-40 cursor-pointer overflow-hidden rounded-md p-0 transition-[transform,opacity,box-shadow] duration-200 ease-out motion-reduce:transition-none ${
                          selected
                            ? "z-10 scale-105 ring-4 ring-zenshi-primary"
                            : "opacity-75 hover:scale-[1.03] hover:opacity-100 hover:ring-2 hover:ring-zenshi-primary"
                        }`}
                        style={selected ? { boxShadow: "var(--zenshi-shadow-md)" } : undefined}
                      >
                        {choice.id === "system" ? (
                          <>
                            <ThemePreviewArtwork
                              variant="light"
                              className="absolute inset-0 h-full w-full"
                            />
                            <ThemePreviewArtwork
                              variant="dark"
                              className="absolute inset-0 h-full w-full"
                              style={{ clipPath: "polygon(100% 0, 100% 100%, 0 100%)" }}
                            />
                          </>
                        ) : (
                          <ThemePreviewArtwork
                            variant={choice.id}
                            className="h-full w-full"
                          />
                        )}

                        {selected ? (
                          <span
                            aria-hidden="true"
                            className="absolute top-1.5 right-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-zenshi-primary text-zenshi-primary-fg"
                          >
                            <Check className="h-3.5 w-3.5" />
                          </span>
                        ) : null}
                      </button>

                      <span
                        className={`mt-1 text-sm transition-colors duration-200 motion-reduce:transition-none ${
                          selected ? "font-medium text-zenshi-primary" : "text-zenshi-muted"
                        }`}
                      >
                        {choice.label}
                      </span>
                    </div>
                  );
                })}
              </div>

              <div className="entrance-footer mt-10 flex flex-col items-center">
                <button
                  type="button"
                  data-testid="onboarding-theme-next"
                  onClick={() => navigateStep("persona", "up")}
                  className="inline-flex h-9 w-64 items-center justify-center rounded-lg bg-zenshi-primary px-4 text-sm font-medium text-zenshi-primary-fg transition-opacity duration-150 hover:opacity-90 motion-reduce:transition-none"
                  style={{ boxShadow: "var(--zenshi-shadow-sm)" }}
                >
                  {t("onboarding.next")}
                </button>
              </div>
            </div>
          ) : null}

          {/* STEP 3: Work Role Tailoring (`jie` + `Fhe`) */}
          {step === "persona" ? (
            <div
              data-testid="onboarding-persona-step"
              className="flex w-full max-w-[580px] flex-col items-center text-center"
            >
              <p
                className="entrance-step mb-2 text-xl font-medium text-zenshi-fg"
                style={{ "--entrance-step": 0 } as CSSProperties}
              >
                {t("onboarding.heyUser", { name: firstName })}
              </p>
              <p
                id="zenshi-persona-heading"
                className="entrance-step mb-6 text-sm text-zenshi-muted"
                style={{ "--entrance-step": 1 } as CSSProperties}
              >
                {t("onboarding.personaQuestion")}
              </p>

              <div
                ref={personaGroupRef}
                role="radiogroup"
                aria-labelledby="zenshi-persona-heading"
                style={{ "--entrance-step": 2 } as CSSProperties}
                onKeyDown={(ev) => {
                  const total = personaChoices.length;
                  const currIdx = personaChoices.findIndex((p) => p.id === selectedPersonaId);
                  const dx = ev.key === "ArrowRight" ? 1 : ev.key === "ArrowLeft" ? -1 : 0;
                  const dy = ev.key === "ArrowDown" ? 1 : ev.key === "ArrowUp" ? -1 : 0;
                  if (dx !== 0 || dy !== 0) {
                    ev.preventDefault();
                    const base = currIdx >= 0 ? currIdx : 0;
                    const stepDelta = dx !== 0 ? dx : dy * 3;
                    const nextIdx = (base + stepDelta + total * 2) % total;
                    const nextItem = personaChoices[nextIdx]!;
                    setSelectedPersonaId(nextItem.id);
                    const radios =
                      personaGroupRef.current?.querySelectorAll<HTMLElement>('[role="radio"]');
                    radios?.[nextIdx]?.focus();
                  } else if (ev.key === "Enter") {
                    ev.preventDefault();
                    void handleFinishRegistration();
                  }
                }}
                className="entrance-step grid w-full grid-cols-2 gap-2 sm:grid-cols-3"
              >
                {personaChoices.map((opt, idx) => {
                  const checked = selectedPersonaId === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={checked}
                      tabIndex={checked || (selectedPersonaId === null && idx === 0) ? 0 : -1}
                      data-testid={`persona-option-${opt.id}`}
                      onClick={() =>
                        setSelectedPersonaId((cur) => (cur === opt.id ? null : opt.id))
                      }
                      className={`relative flex min-h-11 cursor-pointer items-center rounded-lg border py-2 pr-7 pl-3.5 text-left text-[13px] leading-tight transition-colors duration-150 motion-reduce:transition-none ${
                        checked
                          ? "border-zenshi-border-strong bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                          : "border-zenshi-border bg-zenshi-card text-zenshi-fg hover:bg-[var(--zenshi-hover)]"
                      }`}
                    >
                      <span className="line-clamp-2">{opt.label}</span>
                      {checked ? (
                        <Check
                          className="pointer-events-none absolute top-1/2 right-2.5 h-4 w-4 -translate-y-1/2 text-zenshi-fg"
                          aria-hidden="true"
                        />
                      ) : null}
                    </button>
                  );
                })}
              </div>

              <div
                className="entrance-footer entrance-step mt-8 flex flex-col items-center"
                style={{ "--entrance-step": 3 } as CSSProperties}
              >
                <button
                  type="button"
                  data-testid="onboarding-finish-btn"
                  disabled={submitting}
                  onClick={() => {
                    void handleFinishRegistration();
                  }}
                  className={`inline-flex h-9 w-64 items-center justify-center rounded-lg px-4 text-sm font-medium transition-colors duration-150 motion-reduce:transition-none ${
                    selectedPersonaId
                      ? "bg-zenshi-primary text-zenshi-primary-fg hover:opacity-90"
                      : "bg-transparent text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                  }`}
                >
                  {selectedPersonaId ? t("onboarding.getStarted") : t("onboarding.skip")}
                </button>
              </div>
            </div>
          ) : null}
        </main>
      </div>
    </div>
  );
}
