/**
 * Zero-dependency WebGL2 Liquid Glass Theme Peel & Suction Wave Engine.
 *
 * Captures an offscreen 2D viewport snapshot *before* a theme or palette
 * mutation, commits the new theme synchronously underneath, and renders an
 * organic WebGL2 refractive peel wave with 38px inward gravity anticipation,
 * 5-band chromatic dispersion, hardware mipmap progressive blur, continuous
 * squircle perimeter rim glow, OKLab color-space interpolation, and 56 shimmer
 * particles.
 *
 * Automatically skips WebGL animation when `prefers-reduced-motion: reduce` or
 * Zenshi's `data-reduced-motion="true"` calm mode is active.
 */

export type RgbTuple = readonly [number, number, number];
export type LiquidThemeVariant = "light" | "sakura" | "dark";

export interface LiquidWaveOptions {
  readonly mode?: "center" | "bottom";
  readonly peel?: boolean;
  readonly overlayOnly?: boolean;
  readonly snapshot?: HTMLCanvasElement | null;
  readonly palette?: readonly RgbTuple[];
  readonly aheadRgb?: RgbTuple;
  readonly behindRgb?: RgbTuple;
  readonly particleRgb?: string;
  readonly anticDur?: number;
  readonly travelDur?: number;
  readonly totalDur?: number;
}

export const DAYLIGHT_WAVE_PALETTE: readonly RgbTuple[] = [
  [37, 99, 201],
  [56, 189, 248],
  [14, 165, 233],
  [96, 205, 250],
  [59, 130, 246],
  [125, 211, 252],
  [30, 106, 225],
];

export const SAKURA_WAVE_PALETTE: readonly RgbTuple[] = [
  [236, 98, 158],
  [249, 155, 196],
  [214, 62, 122],
  [253, 192, 218],
  [232, 78, 145],
  [252, 214, 231],
  [198, 42, 101],
];

export const SAKURA_TO_NIGHT_WAVE_PALETTE: readonly RgbTuple[] = [
  [236, 98, 158],
  [194, 96, 188],
  [126, 118, 228],
  [79, 143, 247],
  [96, 165, 250],
  [244, 142, 186],
  [59, 130, 246],
];

export const SAKURA_TO_DAY_WAVE_PALETTE: readonly RgbTuple[] = [
  [244, 114, 182],
  [251, 168, 205],
  [147, 197, 253],
  [56, 189, 248],
  [96, 205, 250],
  [252, 205, 226],
  [37, 99, 201],
];

export const NIGHT_WAVE_PALETTE: readonly RgbTuple[] = [
  [56, 189, 248],
  [79, 143, 247],
  [59, 130, 246],
  [103, 232, 249],
  [96, 165, 250],
  [147, 197, 253],
  [37, 99, 235],
];

const maskImageCache = new Map<string, HTMLImageElement>();

function getCachedMaskImage(url: string): HTMLImageElement | null {
  if (typeof Image === "undefined") return null;
  const hit = maskImageCache.get(url);
  if (hit) return hit.complete && hit.naturalWidth > 0 ? hit : null;
  const img = new Image();
  img.decoding = "sync";
  img.src = url;
  maskImageCache.set(url, img);
  return img.complete && img.naturalWidth > 0 ? img : null;
}

function extractMaskUrl(rawMask: string | null | undefined): string | null {
  if (!rawMask || rawMask === "none") return null;
  const m = /url\((['"]?)(.+?)\1\)/.exec(rawMask);
  return m?.[2] ? m[2] : null;
}

function extractGradientColorStops(bgImage: string | null | undefined): readonly string[] {
  if (!bgImage || bgImage === "none" || !bgImage.includes("gradient(")) return [];
  const matches = bgImage.match(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]+\)/g);
  return matches && matches.length >= 2 ? matches : [];
}

function isReducedMotionActive(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return true;
  }
  if (document.documentElement.getAttribute("data-reduced-motion") === "true") {
    return true;
  }
  return Boolean(
    window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
}

function rgbToOklab(rgb: RgbTuple): readonly [number, number, number] {
  const lin = (v0: number): number => {
    const v = v0 / 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  const r = lin(rgb[0]);
  const g = lin(rgb[1]);
  const b = lin(rgb[2]);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function hasVisiblePaint(c: string | null | undefined): c is string {
  if (!c || c === "transparent") return false;
  if (c.endsWith(", 0)") || c.endsWith("/ 0)")) return false;
  return true;
}

export function snapshotViewport(w: number, h: number, dpr: number): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  const cv = document.createElement("canvas");
  cv.width = Math.max(1, Math.round(w * dpr));
  cv.height = Math.max(1, Math.round(h * dpr));
  const ctx = cv.getContext("2d");
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const bodyCs = getComputedStyle(document.body);
  const htmlCs = getComputedStyle(document.documentElement);
  const fallbackBg = htmlCs.getPropertyValue("--zenshi-bg").trim() || "Canvas";
  const bg = hasVisiblePaint(bodyCs.backgroundColor)
    ? bodyCs.backgroundColor
    : hasVisiblePaint(htmlCs.backgroundColor)
      ? htmlCs.backgroundColor
      : fallbackBg;
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Preserve root/body ambient radial or linear gradients (crucial when peeling from Sakura mode)
  const rootGradStops = [
    ...extractGradientColorStops(bodyCs.backgroundImage),
    ...extractGradientColorStops(htmlCs.backgroundImage),
  ];
  if (rootGradStops.length >= 2) {
    const rg = ctx.createRadialGradient(w * 0.78, h * 0.08, 12, w * 0.55, h * 0.35, Math.max(w, h) * 0.75);
    rg.addColorStop(0, rootGradStops[0]!);
    rg.addColorStop(1, rootGradStops[rootGradStops.length - 1]!);
    ctx.fillStyle = rg;
    ctx.fillRect(0, 0, w, h);
  }

  const scratchMask = document.createElement("canvas");
  const scratchCtx = scratchMask.getContext("2d");

  const roundRectPath = (x: number, y: number, rw: number, rh: number, rad: number): void => {
    const r = Math.min(rad, rw / 2, rh / 2);
    ctx.beginPath();
    if (r <= 0.5) {
      ctx.rect(x, y, rw, rh);
      return;
    }
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + rw, y, x + rw, y + rh, r);
    ctx.arcTo(x + rw, y + rh, x, y + rh, r);
    ctx.arcTo(x, y + rh, x, y, r);
    ctx.arcTo(x, y, x + rw, y, r);
    ctx.closePath();
  };

  const range = document.createRange();
  let count = 0;

  const walk = (node: Node | null, parentOp: number): void => {
    if (count > 650 || !node) return;
    if (node.nodeType === 1) {
      const el = node as HTMLElement;
      if (el.classList?.contains("zenshi-liquid-canvas")) return;
      const tag = el.tagName;
      if (
        tag === "SCRIPT" ||
        tag === "STYLE" ||
        tag === "NOSCRIPT" ||
        tag === "HEAD" ||
        tag === "TEMPLATE"
      ) {
        return;
      }
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return;
      const op = parentOp * (Number.parseFloat(cs.opacity) || 0);
      if (op <= 0.01) return;

      const rect = el.getBoundingClientRect();
      if (
        rect.width <= 0 ||
        rect.height <= 0 ||
        rect.bottom < -20 ||
        rect.top > h + 20 ||
        rect.right < -20 ||
        rect.left > w + 20
      ) {
        if (cs.overflow !== "visible") return;
      }
      count += 1;

      const rad = Number.parseFloat(cs.borderTopLeftRadius) || 0;
      const needClip =
        (cs.overflow === "hidden" ||
          cs.overflow === "clip" ||
          cs.overflowX === "hidden" ||
          cs.overflowY === "hidden") &&
        rect.width > 0 &&
        rect.height > 0;
      ctx.save();
      ctx.globalAlpha = op;

      // Handle CSS mask-image silhouettes (such as ZenshiInkMark starflower watermark & brand icon)
      const maskUrl = extractMaskUrl(
        cs.maskImage && cs.maskImage !== "none"
          ? cs.maskImage
          : (cs as unknown as { webkitMaskImage?: string }).webkitMaskImage,
      );

      if (maskUrl && hasVisiblePaint(cs.backgroundColor) && rect.width > 0 && rect.height > 0) {
        const maskImg = getCachedMaskImage(maskUrl);
        if (maskImg && scratchCtx) {
          const mw = Math.max(1, Math.round(rect.width * dpr));
          const mh = Math.max(1, Math.round(rect.height * dpr));
          scratchMask.width = mw;
          scratchMask.height = mh;
          scratchCtx.clearRect(0, 0, mw, mh);
          scratchCtx.globalCompositeOperation = "source-over";
          scratchCtx.drawImage(maskImg, 0, 0, mw, mh);
          scratchCtx.globalCompositeOperation = "source-in";
          scratchCtx.fillStyle = cs.backgroundColor;
          scratchCtx.fillRect(0, 0, mw, mh);
          ctx.drawImage(scratchMask, rect.left, rect.top, rect.width, rect.height);
        }
      } else if (rect.width > 0 && rect.height > 0) {
        if (hasVisiblePaint(cs.backgroundColor)) {
          roundRectPath(rect.left, rect.top, rect.width, rect.height, rad);
          ctx.fillStyle = cs.backgroundColor;
          ctx.fill();
        }
        const gradStops = extractGradientColorStops(cs.backgroundImage);
        if (gradStops.length >= 2) {
          roundRectPath(rect.left, rect.top, rect.width, rect.height, rad);
          if (cs.backgroundImage.includes("radial-gradient")) {
            const rg = ctx.createRadialGradient(
              rect.left + rect.width * 0.4,
              rect.top + rect.height * 0.4,
              1,
              rect.left + rect.width * 0.5,
              rect.top + rect.height * 0.5,
              Math.max(rect.width, rect.height) * 0.65,
            );
            gradStops.forEach((stop, idx) => {
              rg.addColorStop(idx / Math.max(1, gradStops.length - 1), stop);
            });
            ctx.fillStyle = rg;
          } else {
            const lg = ctx.createLinearGradient(
              rect.left,
              rect.top,
              rect.left + rect.width,
              rect.top + rect.height,
            );
            gradStops.forEach((stop, idx) => {
              lg.addColorStop(idx / Math.max(1, gradStops.length - 1), stop);
            });
            ctx.fillStyle = lg;
          }
          ctx.fill();
        }
      }

      const bw = Number.parseFloat(cs.borderTopWidth) || 0;
      if (bw > 0 && hasVisiblePaint(cs.borderTopColor) && rect.width > 0 && rect.height > 0) {
        roundRectPath(
          rect.left + bw / 2,
          rect.top + bw / 2,
          Math.max(0, rect.width - bw),
          Math.max(0, rect.height - bw),
          Math.max(0, rad - bw / 2),
        );
        ctx.strokeStyle = cs.borderTopColor;
        ctx.lineWidth = bw;
        ctx.stroke();
      }

      if (tag === "CANVAS") {
        const cvEl = el as HTMLCanvasElement;
        if (cvEl.width > 0 && cvEl.height > 0) {
          try {
            ctx.drawImage(cvEl, rect.left, rect.top, rect.width, rect.height);
          } catch {
            // Ignore cross-context canvas
          }
        }
      } else if (tag === "IMG") {
        const imgEl = el as HTMLImageElement;
        if (imgEl.complete && imgEl.naturalWidth > 0) {
          try {
            if (rad > 0) {
              roundRectPath(rect.left, rect.top, rect.width, rect.height, rad);
              ctx.clip();
            }
            ctx.drawImage(imgEl, rect.left, rect.top, rect.width, rect.height);
          } catch {
            // Ignore tainted image
          }
        }
      } else if (tag === "INPUT" || tag === "TEXTAREA") {
        const inp = el as HTMLInputElement | HTMLTextAreaElement;
        const val = inp.value || inp.placeholder || "";
        if (val) {
          ctx.font = `${cs.fontWeight || "400"} ${cs.fontSize || "13px"} ${cs.fontFamily || "sans-serif"}`;
          ctx.fillStyle = inp.value ? cs.color : cs.borderTopColor || cs.color;
          ctx.textBaseline = "middle";
          ctx.fillText(
            val,
            rect.left + (Number.parseFloat(cs.paddingLeft) || 10),
            rect.top + rect.height / 2,
            Math.max(10, rect.width - 20),
          );
        }
      } else if (tag === "SVG" || tag === "svg") {
        const svgEl = el as unknown as SVGSVGElement;
        const shapes = svgEl.querySelectorAll(
          "path, circle, rect, ellipse, line, polyline, polygon",
        );
        const vb =
          svgEl.viewBox?.baseVal && svgEl.viewBox.baseVal.width > 0
            ? svgEl.viewBox.baseVal
            : { x: 0, y: 0, width: rect.width, height: rect.height };
        const sx = rect.width / (vb.width || 1);
        const sy = rect.height / (vb.height || 1);
        ctx.save();
        ctx.translate(rect.left - vb.x * sx, rect.top - vb.y * sy);
        ctx.scale(sx, sy);
        for (let pi = 0; pi < Math.min(shapes.length, 64); pi += 1) {
          const pe = shapes[pi]!;
          const pTag = pe.tagName.toLowerCase();
          const pcs = getComputedStyle(pe);
          const st = pcs.stroke;
          const fl = pcs.fill;
          ctx.lineCap = (pcs.strokeLinecap as CanvasLineCap) || "round";
          ctx.lineJoin = (pcs.strokeLinejoin as CanvasLineJoin) || "round";
          const lw = Number.parseFloat(pcs.strokeWidth) || 1.75;

          if (pTag === "circle") {
            ctx.beginPath();
            ctx.arc(
              Number.parseFloat(pe.getAttribute("cx") || "0"),
              Number.parseFloat(pe.getAttribute("cy") || "0"),
              Number.parseFloat(pe.getAttribute("r") || "0"),
              0,
              Math.PI * 2,
            );
            if (fl && fl !== "none" && fl !== "rgba(0, 0, 0, 0)") {
              ctx.fillStyle = fl;
              ctx.fill();
            }
            if (st && st !== "none" && st !== "rgba(0, 0, 0, 0)") {
              ctx.strokeStyle = st;
              ctx.lineWidth = lw;
              ctx.stroke();
            }
          } else if (pTag === "ellipse") {
            ctx.beginPath();
            ctx.ellipse(
              Number.parseFloat(pe.getAttribute("cx") || "0"),
              Number.parseFloat(pe.getAttribute("cy") || "0"),
              Number.parseFloat(pe.getAttribute("rx") || "0"),
              Number.parseFloat(pe.getAttribute("ry") || "0"),
              0,
              0,
              Math.PI * 2,
            );
            if (fl && fl !== "none" && fl !== "rgba(0, 0, 0, 0)") {
              ctx.fillStyle = fl;
              ctx.fill();
            }
            if (st && st !== "none" && st !== "rgba(0, 0, 0, 0)") {
              ctx.strokeStyle = st;
              ctx.lineWidth = lw;
              ctx.stroke();
            }
          } else if (pTag === "rect") {
            const rx = Number.parseFloat(pe.getAttribute("rx") || "0");
            roundRectPath(
              Number.parseFloat(pe.getAttribute("x") || "0"),
              Number.parseFloat(pe.getAttribute("y") || "0"),
              Number.parseFloat(pe.getAttribute("width") || "0"),
              Number.parseFloat(pe.getAttribute("height") || "0"),
              rx,
            );
            if (fl && fl !== "none" && fl !== "rgba(0, 0, 0, 0)") {
              ctx.fillStyle = fl;
              ctx.fill();
            }
            if (st && st !== "none" && st !== "rgba(0, 0, 0, 0)") {
              ctx.strokeStyle = st;
              ctx.lineWidth = lw;
              ctx.stroke();
            }
          } else if (pTag === "line") {
            ctx.beginPath();
            ctx.moveTo(
              Number.parseFloat(pe.getAttribute("x1") || "0"),
              Number.parseFloat(pe.getAttribute("y1") || "0"),
            );
            ctx.lineTo(
              Number.parseFloat(pe.getAttribute("x2") || "0"),
              Number.parseFloat(pe.getAttribute("y2") || "0"),
            );
            if (st && st !== "none" && st !== "rgba(0, 0, 0, 0)") {
              ctx.strokeStyle = st;
              ctx.lineWidth = lw;
              ctx.stroke();
            }
          } else if (pTag === "polyline" || pTag === "polygon") {
            const ptsRaw = (pe.getAttribute("points") || "").trim();
            const nums = ptsRaw
              .split(/[\s,]+/)
              .map((v) => Number.parseFloat(v))
              .filter((n) => Number.isFinite(n));
            if (nums.length >= 4) {
              ctx.beginPath();
              ctx.moveTo(nums[0]!, nums[1]!);
              for (let ni = 2; ni + 1 < nums.length; ni += 2) {
                ctx.lineTo(nums[ni]!, nums[ni + 1]!);
              }
              if (pTag === "polygon") ctx.closePath();
              if (fl && fl !== "none" && fl !== "rgba(0, 0, 0, 0)") {
                ctx.fillStyle = fl;
                ctx.fill();
              }
              if (st && st !== "none" && st !== "rgba(0, 0, 0, 0)") {
                ctx.strokeStyle = st;
                ctx.lineWidth = lw;
                ctx.stroke();
              }
            }
          } else if (pTag === "path") {
            const dStr = pe.getAttribute("d");
            if (dStr && typeof Path2D === "function") {
              try {
                const p2 = new Path2D(dStr);
                if (fl && fl !== "none" && fl !== "rgba(0, 0, 0, 0)") {
                  ctx.fillStyle = fl;
                  ctx.fill(p2);
                }
                if (st && st !== "none" && st !== "rgba(0, 0, 0, 0)") {
                  ctx.strokeStyle = st;
                  ctx.lineWidth = lw;
                  ctx.stroke(p2);
                }
              } catch {
                // Ignore complex path syntax
              }
            }
          }
        }
        ctx.restore();
      }

      if (needClip) {
        roundRectPath(rect.left, rect.top, rect.width, rect.height, rad);
        ctx.clip();
      }

      if (tag !== "SVG" && tag !== "svg" && tag !== "CANVAS" && tag !== "IMG") {
        for (let ch = el.firstChild; ch; ch = ch.nextSibling) {
          walk(ch, op);
        }
      }
      ctx.restore();
    } else if (node.nodeType === 3) {
      const txt = node.nodeValue;
      if (!txt || !txt.trim()) return;
      const parent = node.parentElement;
      if (!parent) return;
      try {
        range.selectNodeContents(node);
        const rects = range.getClientRects();
        if (!rects.length) return;
        const r0 = rects[0]!;
        if (r0.bottom < -10 || r0.top > h + 10 || r0.right < -10 || r0.left > w + 10) return;
        const pcs2 = getComputedStyle(parent);
        ctx.save();
        ctx.globalAlpha = parentOp;
        ctx.font = `${pcs2.fontStyle || "normal"} ${pcs2.fontWeight || "400"} ${pcs2.fontSize || "14px"} ${pcs2.fontFamily || "sans-serif"}`;
        ctx.fillStyle = pcs2.color;
        ctx.textBaseline = "alphabetic";
        const fz = Number.parseFloat(pcs2.fontSize) || 14;
        const clean = txt.replace(/\s+/g, " ").trim();
        if (rects.length === 1) {
          ctx.fillText(clean, r0.left, r0.top + r0.height * 0.78);
        } else {
          ctx.fillText(
            clean,
            r0.left,
            r0.top + fz * 0.88,
            Math.max(40, parent.getBoundingClientRect().width),
          );
        }
        ctx.restore();
      } catch {
        // Ignore detached text node
      }
    }
  };

  try {
    walk(document.body, 1);
  } catch {
    // Ignore partial DOM walk error
  }
  return cv;
}

const WAVE_VS = "#version 300 es\nin vec2 aPos;\nvoid main(){gl_Position=vec4(aPos,0.0,1.0);}\n";

const WAVE_FS = [
  "#version 300 es",
  "precision highp float;",
  "uniform sampler2D uPage;",
  "uniform vec2 uSize;",
  "uniform vec2 uPx;",
  "uniform vec2 uOrigin;",
  "uniform float uSpine;",
  "uniform float uSquash;",
  "uniform float uRadius;",
  "uniform float uClearR;",
  "uniform float uHairClearR;",
  "uniform float uTime;",
  "uniform float uEnergy;",
  "uniform float uGravity;",
  "uniform float uGlow;",
  "uniform float uRim;",
  "uniform float uSwell;",
  "uniform float uLight;",
  "uniform float uPeel;",
  "uniform float uOverlayOnly;",
  "uniform float uDpr;",
  "uniform vec3 uPal[7];",
  "uniform vec3 uAhead;",
  "uniform vec3 uBehind;",
  "uniform vec3 uLumps[7];",
  "out vec4 outColor;",
  "const float PI = 3.14159265;",
  "const vec3 spectrum[5] = vec3[5](",
  "  vec3(0.571, 0.0, 0.0), vec3(0.343, 0.206, 0.0), vec3(0.086, 0.588, 0.086), vec3(0.0, 0.206, 0.343), vec3(0.0, 0.0, 0.571)",
  ");",
  "vec3 samplePage(vec2 p, float lod) {",
  "  vec2 uv = clamp(p, vec2(0.5), uSize - 0.5) / uSize;",
  "  return textureLod(uPage, uv, lod).rgb;",
  "}",
  "vec3 sampleBlur(vec2 p, float blurPx) {",
  "  if (blurPx < 0.6) return samplePage(p, 0.0);",
  "  float lod = clamp(log2(blurPx * uDpr * 0.55), 0.0, 4.2);",
  "  vec3 acc = samplePage(p, lod);",
  "  for (int i = 1; i <= 4; i++) {",
  "    float fi = float(i);",
  "    float a = fi * 2.39996;",
  "    acc += samplePage(p + vec2(cos(a), sin(a)) * sqrt(fi / 4.0) * blurPx * 0.55, lod);",
  "  }",
  "  return acc / 5.0;",
  "}",
  "vec3 lensedPage(vec2 s, vec2 split, float blurPx) {",
  "  if (dot(split, split) < 0.09) return sampleBlur(s, blurPx);",
  "  vec3 o = vec3(0.0);",
  "  for (int i = 0; i < 5; i++) {",
  "    float along = float(i) / 4.0 * 2.0 - 1.0;",
  "    o += sampleBlur(s + split * along, blurPx) * spectrum[i];",
  "  }",
  "  return o;",
  "}",
  "float continuousRectSDF(vec2 p, vec2 hs, float radius) {",
  "  float a = min(radius * 1.528665, min(hs.x, hs.y));",
  "  vec2 q = abs(p) - (hs - a);",
  "  if (q.x <= 0.0 || q.y <= 0.0) return max(abs(p.x) - hs.x, abs(p.y) - hs.y);",
  "  const float n = 3.26;",
  "  vec2 u = q / a;",
  "  float norm = pow(pow(u.x, n) + pow(u.y, n), 1.0 / n);",
  "  vec2 gg = pow(u / max(norm, 1e-4), vec2(n - 1.0));",
  "  return (norm - 1.0) * a / max(length(gg), 1e-3);",
  "}",
  "vec2 perimeterAt(vec2 p, vec2 hs, float r) {",
  "  float ex = max(hs.x - r, 0.0), ey = max(hs.y - r, 0.0);",
  "  float arc = 0.5 * PI * r, P = 4.0 * (ex + ey + arc);",
  "  float ax = abs(p.x), ay = abs(p.y);",
  "  if (ax > ex && ay > ey) {",
  "    vec2 v = p - vec2(sign(p.x) * ex, sign(p.y) * ey);",
  "    float a, base;",
  "    if (p.x >= 0.0 && p.y < 0.0) { a = atan(v.x, -v.y); base = ex; }",
  "    else if (p.x >= 0.0) { a = atan(v.y, v.x); base = ex + arc + 2.0 * ey; }",
  "    else if (p.y >= 0.0) { a = atan(-v.x, v.y); base = 3.0 * ex + 2.0 * arc + 2.0 * ey; }",
  "    else { a = atan(-v.y, -v.x); base = 3.0 * ex + 3.0 * arc + 4.0 * ey; }",
  "    return vec2(base + r * clamp(a, 0.0, 0.5 * PI), P);",
  "  }",
  "  bool sideHit = ax > ex ? true : (ay > ey ? false : (hs.x - ax) < (hs.y - ay));",
  "  if (sideHit) return vec2(p.x >= 0.0 ? ex + arc + (p.y + ey) : 3.0 * ex + 3.0 * arc + 2.0 * ey + (ey - p.y), P);",
  "  return vec2(p.y < 0.0 ? (p.x >= 0.0 ? p.x : P + p.x) : ex + 2.0 * arc + 2.0 * ey + (ex - p.x), P);",
  "}",
  "float rimThickness(float s, float P) {",
  "  float t = 0.10;",
  "  for (int i = 0; i < 7; i++) {",
  "    float ds = s - uLumps[i].x;",
  "    ds -= P * floor(ds / P + 0.5);",
  "    float k = ds / max(uLumps[i].y, 1.0);",
  "    t += uLumps[i].z * exp(-k * k);",
  "  }",
  "  return t / 1.05;",
  "}",
  "vec3 paletteAt(float u) {",
  "  float x = fract(u) * 7.0;",
  "  int i = min(int(x), 6);",
  "  int j = (i == 6) ? 0 : i + 1;",
  "  float m = fract(x); m = m * m * (3.0 - 2.0 * m);",
  "  return mix(uPal[i], uPal[j], m);",
  "}",
  "vec3 oklabToSRGB(vec3 c) {",
  "  float l = c.x + 0.3963377774 * c.y + 0.2158037573 * c.z;",
  "  float m = c.x - 0.1055613458 * c.y - 0.0638541728 * c.z;",
  "  float s = c.x - 0.0894841775 * c.y - 1.2914855480 * c.z;",
  "  l = l*l*l; m = m*m*m; s = s*s*s;",
  "  vec3 lin = clamp(vec3(",
  "    4.0767416621*l - 3.3077115913*m + 0.2309699292*s,",
  "    -1.2684380046*l + 2.6097574011*m - 0.3413193965*s,",
  "    -0.0041960863*l - 0.7034186147*m + 1.7076147010*s",
  "  ), 0.0, 1.0);",
  "  return mix(12.92*lin, 1.055*pow(lin, vec3(1.0/2.4)) - 0.055, step(vec3(0.0031308), lin));",
  "}",
  "float dither(vec2 p){return fract(52.9829189*fract(dot(p,vec2(0.06711056,0.00583715))))-0.5;}",
  "void main() {",
  "  vec2 p = vec2(gl_FragCoord.x, uPx.y - gl_FragCoord.y) * (uSize.x / uPx.x);",
  "  vec2 raw = p - uOrigin;",
  "  float mx = raw.x * uSquash;",
  "  vec2 v = vec2(max(abs(mx) - uSpine, 0.0), raw.y);",
  "  float l = max(length(v), 1e-3);",
  "  vec2 grad = vec2(v.x * sign(raw.x) * uSquash, v.y) / l;",
  "  float g = max(length(grad), 1e-3);",
  "  vec2 n = grad / g;",
  "  float bend;",
  "  if (uSpine <= 1.0) {",
  "    float a0 = atan(raw.y, raw.x);",
  "    bend = 0.62 * sin(2.0 * a0 + uTime * 1.1) + 0.38 * sin(3.0 * a0 - uTime * 1.5 + 1.7);",
  "  } else {",
  "    float sx = mx * 0.0055;",
  "    bend = 0.62 * sin(sx + uTime * 1.15) + 0.38 * sin(sx * 2.1 - uTime * 1.55 + 1.7);",
  "  }",
  "  float d = (l - uRadius) / g + uSwell * bend;",
  "  float lensW = 160.0;",
  "  float lu = d / (lensW * (d > 0.0 ? 0.85 : 1.55));",
  "  float lift = exp(-lu * lu);",
  "  float r = max(length(raw), 1.0);",
  "  vec2 swollen = n * uEnergy * 44.0 * lift;",
  "  vec2 inward = raw / r;",
  "  vec2 s = p - swollen + inward * uGravity * exp(-r / 760.0);",
  "  vec2 split = (swollen - inward * uGravity * exp(-r / 260.0)) * 0.82;",
  "  float bu = d / (d > 0.0 ? 95.0 : 240.0);",
  "  float blurPx = (uEnergy * 16.0 * exp(-bu * bu)) + (uGravity * 0.28 * exp(-r / 420.0));",
  "  float moved = max(smoothstep(0.15, 1.2, length(s - p)), smoothstep(0.15, 1.0, length(split)));",
  "  float own = max(moved, smoothstep(0.2, 1.4, blurPx));",
  "  if (uOverlayOnly > 0.5) {",
  "    own = 0.0;",
  "  } else if (uPeel > 0.5) {",
  "    float cover = smoothstep(-78.0, 78.0, d);",
  "    own = max(own, cover);",
  "  }",
  "  vec3 pageCol = vec3(0.0);",
  "  if (own > 0.002) {",
  "    pageCol = lensedPage(s, split, blurPx);",
  "  }",
  "  vec2 c = p - uSize * 0.5;",
  "  float corner = 62.0;",
  "  float inset = max(-continuousRectSDF(c, uSize * 0.5, corner), 0.0);",
  "  float lead = 140.0, tail = 320.0, rimW = 22.0, rimSoft = 340.0;",
  "  float turn = atan(raw.y, raw.x);",
  "  float along = raw.x * 0.0065;",
  "  float lobes = (uSpine <= 1.0)",
  "    ? (0.5 + 0.5 * sin(2.0 * turn + uTime * 1.4) * cos(turn - uTime * 0.7 + 1.2))",
  "    : (0.5 + 0.5 * sin(along * 1.3 + uTime * 1.4) * cos(along * 0.6 - uTime * 0.7 + 1.2));",
  "  float bandA = 0.0;",
  "  if (uGlow > 0.0 && d < lead) {",
  "    if (d >= 0.0) {",
  "      float k = 1.0 - d / lead;",
  "      bandA = k*k*k*(k*(k*6.0 - 15.0) + 10.0);",
  "    } else {",
  "      bandA = pow(1.0 - clamp(-d / (tail * mix(0.6, 1.3, lobes)), 0.0, 1.0), 2.3);",
  "    }",
  "    bandA *= uGlow * 0.68 * mix(0.55, 1.0, exp(-inset / 145.0));",
  "  }",
  "  float rimA = 0.0, hairA = 0.0;",
  "  if (uRim > 0.0 && inset < rimW * 6.5) {",
  "    vec2 edge = perimeterAt(c, uSize * 0.5, corner);",
  "    float thickness = max(0.22 + rimThickness(edge.x, edge.y) * 1.15, 0.12);",
  "    float hk = inset / (rimW * thickness);",
  "    float hug = exp(-hk * hk);",
  "    float reached = 1.0 - smoothstep(-lead * 0.7, lead * 0.5, d);",
  "    float kept = smoothstep(-rimSoft, rimSoft, d + (uRadius - uClearR) / g);",
  "    float shimmer = 0.5 + 0.5 * sin(uTime * 3.2 - edge.x / max(edge.y, 1.0) * 4.0 * PI);",
  "    rimA = hug * reached * kept * uRim * (0.72 + 0.28 * shimmer);",
  "    float line = 1.0 - smoothstep(0.9, 2.2, inset);",
  "    float hairKept = smoothstep(-rimSoft, rimSoft, d + (uRadius - uHairClearR) / g);",
  "    hairA = line * reached * hairKept * uRim * 0.88 * mix(0.55, 1.0, smoothstep(0.2, 1.4, thickness));",
  "  }",
  "  float colorA = 1.0 - (1.0 - bandA) * (1.0 - rimA);",
  "  float glowTotal = 1.0 - (1.0 - colorA) * (1.0 - hairA);",
  "  float outA = max(own, glowTotal);",
  "  if (outA <= 0.001) { outColor = vec4(0.0); return; }",
  "  vec3 finalRgb = pageCol;",
  "  if (glowTotal > 0.001) {",
  "    float aroundA = atan(c.y / max(uSize.y, 1.0), c.x / max(uSize.x, 1.0));",
  "    float flow = 0.62 + ((uSpine <= 1.0) ? (turn / (2.0 * PI)) : (along * 0.2)) + uTime * 0.13 + d * 0.0015;",
  "    vec3 lab = paletteAt(flow);",
  "    lab = mix(lab, uAhead, 0.48 * exp(-pow(abs((d - 30.0) / 52.0), 2.0)));",
  "    lab = mix(lab, uBehind, 0.48 * exp(-pow(abs((d + 84.0) / 74.0), 2.0)));",
  "    lab.yz *= 1.20;",
  "    lab = mix(lab, vec3(0.985, 0.0, 0.0), 0.55 * exp(-pow(abs((d + 8.0) / 26.0), 2.0)));",
  "    vec3 rimLab = paletteAt(aroundA / (2.0 * PI) + uTime * 0.22 + inset * 0.0012);",
  "    rimLab.yz *= 1.12;",
  "    lab = mix(lab, rimLab, rimA / (rimA + bandA + 1e-4));",
  "    vec3 glowRgb = oklabToSRGB(lab);",
  "    if (hairA > 0.0) glowRgb = mix(glowRgb, mix(glowRgb, vec3(1.0), 0.92), hairA / max(glowTotal, 1e-4));",
  "    if (own > 0.002) {",
  "      vec3 blended = mix(pageCol, glowRgb, glowTotal * 0.86);",
  "      finalRgb = mix(glowRgb, blended, own);",
  "    } else {",
  "      finalRgb = glowRgb;",
  "    }",
  "  }",
  "  finalRgb = clamp(finalRgb + dither(gl_FragCoord.xy) / 255.0, 0.0, 1.0);",
  "  outColor = vec4(finalRgb * outA, outA);",
  "}",
].join("\n");

let activeWaveStop: (() => void) | null = null;

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1);
  return t * t * (3 - 2 * t);
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - Math.min(Math.max(t, 0), 1), 3);
}

function easeInOutQuad(t0: number): number {
  const t = Math.min(Math.max(t0, 0), 1);
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

function waveHash(a: number, b: number, c: number): number {
  const v = Math.sin(a * b + c) * 43758.5453;
  return v - Math.floor(v);
}

let cachedHwWebGL2: boolean | null = null;
let adaptiveWaveScale = 1.0;

function isHardwareWebGL2Supported(): boolean {
  if (cachedHwWebGL2 !== null) return cachedHwWebGL2;
  if (typeof document === "undefined") {
    cachedHwWebGL2 = false;
    return false;
  }
  try {
    const probe = document.createElement("canvas");
    probe.width = 1;
    probe.height = 1;
    const gl = probe.getContext("webgl2", {
      failIfMajorPerformanceCaveat: true,
    });
    if (!gl) {
      cachedHwWebGL2 = false;
      return false;
    }
    let software = false;
    try {
      const ext = gl.getExtension("WEBGL_debug_renderer_info");
      if (ext) {
        const renderer = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) ?? "");
        software = /swiftshader|basic render|llvmpipe|software|mesa offscreen|angle.*warp/i.test(
          renderer,
        );
      }
    } catch {
      // Ignore restricted renderer info
    }
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    cachedHwWebGL2 = !software;
    return cachedHwWebGL2;
  } catch {
    cachedHwWebGL2 = false;
    return false;
  }
}

function spawnLightweightCssPulse(
  ox: number,
  oy: number,
  rgb: RgbTuple,
): void {
  if (typeof document === "undefined") return;
  const el = document.createElement("div");
  el.className = "zenshi-liquid-canvas";
  el.style.position = "fixed";
  el.style.inset = "0";
  el.style.pointerEvents = "none";
  el.style.zIndex = "9999";
  el.style.background = `radial-gradient(circle 340px at ${Math.round(ox)}px ${Math.round(oy)}px, rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.24), transparent 72%)`;
  el.style.opacity = "0";
  el.style.transition = "opacity 160ms ease-out";
  document.body.appendChild(el);
  requestAnimationFrame(() => {
    el.style.opacity = "1";
    setTimeout(() => {
      el.style.transition = "opacity 220ms ease-out";
      el.style.opacity = "0";
      setTimeout(() => el.remove(), 240);
    }, 150);
  });
}

export function spawnLiquidWave(
  x: number | null,
  y: number | null,
  darkWave: boolean,
  opts: LiquidWaveOptions = {},
): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (isReducedMotionActive()) return;

  try {
    if (activeWaveStop) {
      activeWaveStop();
      activeWaveStop = null;
    }

    const w = window.innerWidth;
    const h = window.innerHeight;
    const mode = opts.mode ?? "bottom";
    const ox = x ?? w * 0.5;
    const oy = y ?? (mode === "bottom" ? h * 0.94 : h * 0.48);

    // Avoid 3-5 FPS software-WebGL slideshows on SwiftShader / software-composited setups
    if (!isHardwareWebGL2Supported()) {
      const pal = opts.palette ?? (darkWave ? NIGHT_WAVE_PALETTE : DAYLIGHT_WAVE_PALETTE);
      spawnLightweightCssPulse(ox, oy, pal[0] ?? [56, 189, 248]);
      return;
    }

    // Cap backing framebuffer long edge at 1280px and apply live DRS factor so 2K/4K stays 60fps
    const rawDpr = Math.min(1.5, window.devicePixelRatio || 1);
    const maxEdge = Math.max(w * rawDpr, h * rawDpr, 1);
    const baseDpr = maxEdge > 1280 ? Math.max(0.5, rawDpr * (1280 / maxEdge)) : rawDpr;
    let activeScale = adaptiveWaveScale;
    let dpr = Math.max(0.35, baseDpr * activeScale);
    const baseSpine = mode === "bottom" ? Math.min(w * 0.34, 420) : 0;
    const peel = opts.peel ? 1.0 : 0.0;
    const overlayOnly = opts.overlayOnly ? 1.0 : 0.0;

    let snap: HTMLCanvasElement | null;
    if (opts.overlayOnly) {
      snap = document.createElement("canvas");
      snap.width = 1;
      snap.height = 1;
    } else if (opts.snapshot) {
      snap = opts.snapshot;
    } else {
      // Lightweight 0.55x DPR snapshot keeps the full 38px gravity inhale lens distortion while staying buttery smooth
      snap = snapshotViewport(w, h, Math.min(0.65, dpr * 0.55));
    }
    if (!snap) return;

    const canvas = document.createElement("canvas");
    canvas.className = "zenshi-liquid-canvas";
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    document.body.appendChild(canvas);

    const gl = canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      failIfMajorPerformanceCaveat: true,
    });
    if (!gl) {
      canvas.remove();
      return;
    }

    const makeShader = (type: number, src: string): WebGLShader | null => {
      const sh = gl.createShader(type);
      if (!sh) return null;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      return gl.getShaderParameter(sh, gl.COMPILE_STATUS) ? sh : null;
    };

    const vs = makeShader(gl.VERTEX_SHADER, WAVE_VS);
    const fs = makeShader(gl.FRAGMENT_SHADER, WAVE_FS);
    const prog = gl.createProgram();
    if (!vs || !fs || !prog) {
      canvas.remove();
      return;
    }
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      canvas.remove();
      return;
    }

    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const locPos = gl.getAttribLocation(prog, "aPos");
    gl.enableVertexAttribArray(locPos);
    gl.vertexAttribPointer(locPos, 2, gl.FLOAT, false, 0, 0);

    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, snap);
    gl.generateMipmap(gl.TEXTURE_2D);

    const uniformNames = [
      "uPage",
      "uSize",
      "uPx",
      "uOrigin",
      "uSpine",
      "uSquash",
      "uRadius",
      "uClearR",
      "uHairClearR",
      "uTime",
      "uEnergy",
      "uGravity",
      "uGlow",
      "uRim",
      "uSwell",
      "uLight",
      "uPeel",
      "uOverlayOnly",
      "uDpr",
      "uPal",
      "uAhead",
      "uBehind",
      "uLumps",
    ] as const;
    const u = Object.fromEntries(
      uniformNames.map((k) => [k, gl.getUniformLocation(prog, k)]),
    ) as Record<(typeof uniformNames)[number], WebGLUniformLocation | null>;
    gl.uniform1i(u.uPage, 0);

    const palRaw =
      opts.palette ?? (darkWave ? NIGHT_WAVE_PALETTE : DAYLIGHT_WAVE_PALETTE);
    const palFlat = new Float32Array(21);
    for (let i = 0; i < 7; i += 1) {
      const lab = rgbToOklab(palRaw[i] ?? palRaw[0]!);
      palFlat[i * 3] = lab[0];
      palFlat[i * 3 + 1] = lab[1];
      palFlat[i * 3 + 2] = lab[2];
    }
    const aheadLab = rgbToOklab(opts.aheadRgb ?? (darkWave ? [147, 215, 255] : [135, 215, 255]));
    const behindLab = rgbToOklab(opts.behindRgb ?? (darkWave ? [59, 130, 246] : [96, 165, 250]));
    gl.uniform3fv(u.uPal, palFlat);
    gl.uniform3fv(u.uAhead, new Float32Array(aheadLab));
    gl.uniform3fv(u.uBehind, new Float32Array(behindLab));
    gl.uniform1f(u.uLight, darkWave ? 0.0 : 1.0);
    gl.uniform1f(u.uPeel, peel);
    gl.uniform1f(u.uOverlayOnly, overlayOnly);
    gl.uniform1f(u.uDpr, dpr);

    const anticDur = opts.anticDur ?? (opts.peel ? 0.34 : 0.14);
    const travelDur = opts.travelDur ?? (opts.peel ? 1.98 : 1.05);
    const totalDur = opts.totalDur ?? (opts.peel ? 3.05 : 1.45);
    const particleLifeScale = travelDur / 0.68;

    // 56 Shimmer Particles Layer synchronized with wavefront travel duration
    const pCanvas = document.createElement("canvas");
    pCanvas.className = "zenshi-liquid-canvas";
    pCanvas.width = Math.round(w * dpr);
    pCanvas.height = Math.round(h * dpr);
    document.body.appendChild(pCanvas);
    const pCtx = pCanvas.getContext("2d");
    const particles = Array.from({ length: 56 }, (_, n) => {
      const idx = n + 1;
      const f1 = (idx * 0.7548776662) % 1;
      const f2 = (idx * 0.8191725134) % 1;
      const f3 = (idx * 0.6710436067) % 1;
      return {
        col: (f1 * 2 - 1) * 0.92,
        ang: f1 * Math.PI * 2,
        pace: 0.38 + 0.68 * Math.sqrt(f2),
        drift: 16 + 44 * f3,
        sway: 4 + 10 * ((idx * 0.41421356) % 1),
        swayRate: 2.1 + 2.8 * ((idx * 0.7320508) % 1),
        twinkle: 6 + 10 * ((idx * 0.2360679) % 1),
        phase: ((idx * 0.6180339) % 1) * Math.PI * 2,
        size: 1.25 + 1.35 * ((idx * 0.5497004) % 1),
        life: (0.52 + 0.45 * ((idx * 0.6457513) % 1)) * particleLifeScale,
      };
    });

    const isSakura =
      palRaw === SAKURA_WAVE_PALETTE ||
      palRaw === SAKURA_TO_DAY_WAVE_PALETTE ||
      palRaw === SAKURA_TO_NIGHT_WAVE_PALETTE;
    const particleRgb =
      opts.particleRgb ??
      (isSakura
        ? "244, 114, 182"
        : darkWave
          ? "186, 230, 253"
          : "96, 165, 250");

    const squashMax = mode === "bottom" ? 1.35 : 1.0;
    let maxR = 0;
    for (let c = 0; c < 4; c += 1) {
      const cx = ((c & 1 ? w : 0) - ox) * squashMax;
      const cy = (c & 2 ? h : 0) - oy;
      maxR = Math.max(maxR, Math.hypot(cx, cy));
    }
    const targetR = maxR + 180;
    const lumps = new Float32Array(21);
    const t0 = performance.now();
    let rafId = 0;
    let stopped = false;

    const stop = (): void => {
      if (stopped) return;
      stopped = true;
      if (rafId) cancelAnimationFrame(rafId);
      try {
        canvas.remove();
      } catch {}
      try {
        pCanvas.remove();
      } catch {}
      try {
        gl.deleteTexture(tex);
        gl.deleteBuffer(buf);
        gl.deleteProgram(prog);
        gl.deleteShader(vs);
        gl.deleteShader(fs);
      } catch {}
    };
    activeWaveStop = stop;

    const clearDur = Math.max(0.6, totalDur - anticDur - 0.25);
    const hairClearDur = Math.max(0.55, totalDur - anticDur - 0.42);
    let lastFrameNow = 0;
    let slowFrames = 0;
    let stallFrames = 0;

    const frame = (now: number): void => {
      if (stopped) return;
      const t = (now - t0) / 1000;
      if (t >= totalDur) {
        stop();
        if (activeWaveStop === stop) activeWaveStop = null;
        return;
      }

      const frameDeltaMs = lastFrameNow > 0 ? now - lastFrameNow : 16.7;
      lastFrameNow = now;
      const drawStart = performance.now();

      const l = t - anticDur;
      const inhale = smoothstep(0, anticDur, t);
      const f = Math.min(Math.max(l / travelDur, 0), 1);
      const moved = easeOutCubic(f);

      const gravity = 38 * inhale * (1 - smoothstep(0, 0.26, l));
      const radius = l < 0 ? 18 + 46 * (1 - inhale) : 18 + targetR * moved;
      const spine = baseSpine * (1 - smoothstep(0, 0.52, moved));
      const squash = 1 + (squashMax - 1) * smoothstep(0, 0.45, moved);
      const energy = smoothstep(0, 0.06, f) * (1 - smoothstep(0.28, 0.82, f));
      const glow =
        l < 0
          ? 0.28 * inhale
          : (0.28 + 0.72 * smoothstep(0, 0.08, f)) * (1 - smoothstep(0.32, 0.88, f));
      const clearR = -320 + (maxR + 480) * easeInOutQuad((l - 0.14) / clearDur);
      const hairClearR = -320 + (maxR + 480) * easeInOutQuad((l - 0.38) / hairClearDur);
      const rim = 0.86 * smoothstep(0, 0.14, f) * (1 - smoothstep(0.84, 1.0, t / totalDur));
      const swell = 26 * smoothstep(0, 0.28, moved);

      const perim =
        4 * (Math.max(w / 2 - 62, 0) + Math.max(h / 2 - 62, 0) + 0.5 * Math.PI * 62);
      for (let k = 0; k < 7; k += 1) {
        const h1 = waveHash(k, 12.9898, 1.3);
        const h2 = waveHash(k, 78.233, 4.1);
        const h3 = waveHash(k, 39.425, 2.7);
        lumps[k * 3] = (perim * (k + 0.35 * h1)) / 7 + t * (-36 + 72 * h2);
        lumps[k * 3 + 1] = (perim / 7) * (0.2 + 0.25 * h3);
        lumps[k * 3 + 2] =
          (0.35 + 2.2 * h2) * (1 + 0.3 * Math.sin(t * (1.2 + 1.1 * h1) + k * 2.4));
      }

      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform2f(u.uSize, w, h);
      gl.uniform2f(u.uPx, canvas.width, canvas.height);
      gl.uniform1f(u.uDpr, dpr);
      gl.uniform2f(u.uOrigin, ox, oy);
      gl.uniform1f(u.uSpine, spine);
      gl.uniform1f(u.uSquash, squash);
      gl.uniform1f(u.uRadius, radius);
      gl.uniform1f(u.uClearR, clearR);
      gl.uniform1f(u.uHairClearR, hairClearR);
      gl.uniform1f(u.uTime, t);
      gl.uniform1f(u.uEnergy, energy);
      gl.uniform1f(u.uGravity, gravity);
      gl.uniform1f(u.uGlow, glow);
      gl.uniform1f(u.uRim, rim);
      gl.uniform1f(u.uSwell, swell);
      gl.uniform3fv(u.uLumps, lumps);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      if (pCtx && l > 0) {
        pCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        pCtx.clearRect(0, 0, w, h);
        for (let j = 0; j < particles.length; j += 1) {
          const pt = particles[j]!;
          if (l > pt.life) continue;
          const pa =
            (1 - smoothstep(pt.life * 0.48, pt.life, l)) *
            (0.45 + 0.55 * Math.sin(t * pt.twinkle + pt.phase));
          if (pa <= 0.02) continue;
          let px: number;
          let py: number;
          if (mode === "bottom") {
            const spread = w * 0.48 * (1 + 0.22 * moved * pt.pace);
            px = ox + pt.col * spread + pt.sway * Math.sin(pt.swayRate * l + pt.phase);
            py =
              oy -
              (20 +
                (radius - 20) * pt.pace * (1 - 0.26 * pt.col * pt.col) +
                pt.drift * l);
          } else {
            const distP = 20 + (radius - 20) * pt.pace + pt.drift * (l / particleLifeScale);
            const sw = pt.sway * Math.sin(pt.swayRate * l + pt.phase);
            px = ox + Math.cos(pt.ang) * distP - Math.sin(pt.ang) * sw;
            py = oy + Math.sin(pt.ang) * distP + Math.cos(pt.ang) * sw;
          }
          if (px < -10 || px > w + 10 || py < -10 || py > h + 10) continue;
          const alpha = (pa * (darkWave || isSakura ? 0.72 : 0.58)).toFixed(3);
          pCtx.fillStyle = `rgba(${particleRgb}, ${alpha})`;
          pCtx.beginPath();
          pCtx.arc(px, py, pt.size, 0, Math.PI * 2);
          pCtx.fill();
        }
      }

      const drawCostMs = performance.now() - drawStart;
      if (frameDeltaMs > 50 || drawCostMs > 24) {
        slowFrames += 1;
        if (slowFrames >= 3 && activeScale > 0.48) {
          activeScale = activeScale > 0.72 ? 0.65 : 0.45;
          adaptiveWaveScale = Math.min(adaptiveWaveScale, activeScale);
          dpr = Math.max(0.35, baseDpr * activeScale);
          canvas.width = Math.max(1, Math.round(w * dpr));
          canvas.height = Math.max(1, Math.round(h * dpr));
          slowFrames = 0;
        } else if (activeScale <= 0.48 && (frameDeltaMs > 110 || drawCostMs > 60)) {
          stallFrames += 1;
          if (stallFrames >= 4) {
            cachedHwWebGL2 = false;
            stop();
            if (activeWaveStop === stop) activeWaveStop = null;
            spawnLightweightCssPulse(ox, oy, palRaw[0] ?? [56, 189, 248]);
            return;
          }
        }
      } else {
        slowFrames = 0;
        stallFrames = 0;
      }

      rafId = requestAnimationFrame(frame);
    };
    rafId = requestAnimationFrame(frame);
  } catch {
    // Graceful no-op on environments without WebGL2
  }
}

export function detectCurrentLiquidVariant(): LiquidThemeVariant {
  if (typeof document === "undefined") return "light";
  const root = document.documentElement;
  if (root.classList.contains("dark") || root.dataset.theme === "dark") {
    return "dark";
  }
  if (root.dataset.palette === "sakura") {
    return "sakura";
  }
  return "light";
}

/**
 * Synchronized Liquid Glass Theme Peel:
 * 1. Captures the OLD theme viewport (`oldSnap`) *before* mutating the DOM.
 * 2. Executes `onApply()` synchronously so the live DOM underneath updates to the NEW theme.
 * 3. Mounts a `peel: true` WebGL2 refractive wave (`0.34s` gravity inhale + `1.98s` wave peel + `3.05s` rim dissipation)
 *    with dedicated source->target Sakura/Daylight/Night OKLab harmonies so colors gradually transform
 *    along with the liquid wavefront instead of snapping abruptly.
 */
export function sweepThemeWithLiquid(
  origin: { readonly clientX?: number; readonly clientY?: number } | null | undefined,
  targetVariant: LiquidThemeVariant,
  onApply: () => void,
  explicitSourceVariant?: LiquidThemeVariant,
): void {
  if (typeof window === "undefined" || isReducedMotionActive()) {
    onApply();
    return;
  }

  const sourceVariant = explicitSourceVariant ?? detectCurrentLiquidVariant();
  const x =
    origin && typeof origin.clientX === "number" && origin.clientX > 0
      ? origin.clientX
      : window.innerWidth - 76;
  const y =
    origin && typeof origin.clientY === "number" && origin.clientY > 0
      ? origin.clientY
      : 28;
  const dpr = Math.min(1.0, window.devicePixelRatio || 1);

  // 1. Capture pre-mutation old theme pixels FIRST (skip expensive DOM snapshot when WebGL2 is unavailable)
  const oldSnap = isHardwareWebGL2Supported()
    ? snapshotViewport(window.innerWidth, window.innerHeight, dpr)
    : null;

  // 2. Synchronously commit the new theme to the live DOM underneath
  onApply();

  // 3. Select dedicated OKLab wave & particle harmony (including Sakura->Dark and Sakura->Light bridges)
  let palette: readonly RgbTuple[] = DAYLIGHT_WAVE_PALETTE;
  let aheadRgb: RgbTuple = [135, 215, 255];
  let behindRgb: RgbTuple = [96, 165, 250];
  let particleRgb = "96, 165, 250";

  if (targetVariant === "sakura") {
    palette = SAKURA_WAVE_PALETTE;
    aheadRgb = sourceVariant === "dark" ? [251, 182, 214] : [253, 206, 226];
    behindRgb = [225, 75, 129];
    particleRgb = "244, 114, 182";
  } else if (targetVariant === "dark" && sourceVariant === "sakura") {
    palette = SAKURA_TO_NIGHT_WAVE_PALETTE;
    aheadRgb = [251, 174, 208];
    behindRgb = [79, 143, 247];
    particleRgb = "236, 152, 208";
  } else if (targetVariant === "light" && sourceVariant === "sakura") {
    palette = SAKURA_TO_DAY_WAVE_PALETTE;
    aheadRgb = [251, 174, 208];
    behindRgb = [56, 189, 248];
    particleRgb = "244, 132, 188";
  } else if (targetVariant === "dark") {
    palette = NIGHT_WAVE_PALETTE;
    aheadRgb = [147, 215, 255];
    behindRgb = [59, 130, 246];
    particleRgb = "186, 230, 253";
  }

  spawnLiquidWave(x, y, targetVariant === "dark", {
    mode: "center",
    peel: true,
    snapshot: oldSnap,
    palette,
    aheadRgb,
    behindRgb,
    particleRgb,
    anticDur: 0.34,
    travelDur: 1.98,
    totalDur: 3.05,
  });
}
