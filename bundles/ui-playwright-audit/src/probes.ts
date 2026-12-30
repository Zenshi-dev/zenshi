import type { AuditProbeId, AuditProbeThresholds } from "./types.js";

export const DEFAULT_AUDIT_THRESHOLDS: Required<AuditProbeThresholds> = {
  maxHorizontalOverflowPx: 0,
  maxAnimationDurationMs: 400,
  minContrastNormalText: 4.5,
  minContrastLargeText: 3.0,
  clipTolerancePx: 1,
  maxSamplesPerProbe: 50,
} as const;

export const PROBE_SCRIPT_MARKERS: Readonly<Record<AuditProbeId, string>> = {
  "horizontal-overflow": "/* zenshi-probe:horizontal-overflow */",
  "wcag-contrast": "/* zenshi-probe:wcag-contrast */",
  "animation-duration": "/* zenshi-probe:animation-duration */",
  "broken-images": "/* zenshi-probe:broken-images */",
  "accessible-buttons": "/* zenshi-probe:accessible-buttons */",
  "clipped-controls": "/* zenshi-probe:clipped-controls */",
} as const;

export function resolveAuditThresholds(
  input?: AuditProbeThresholds,
): Required<AuditProbeThresholds> {
  return {
    maxHorizontalOverflowPx:
      input?.maxHorizontalOverflowPx ?? DEFAULT_AUDIT_THRESHOLDS.maxHorizontalOverflowPx,
    maxAnimationDurationMs:
      input?.maxAnimationDurationMs ?? DEFAULT_AUDIT_THRESHOLDS.maxAnimationDurationMs,
    minContrastNormalText:
      input?.minContrastNormalText ?? DEFAULT_AUDIT_THRESHOLDS.minContrastNormalText,
    minContrastLargeText:
      input?.minContrastLargeText ?? DEFAULT_AUDIT_THRESHOLDS.minContrastLargeText,
    clipTolerancePx: input?.clipTolerancePx ?? DEFAULT_AUDIT_THRESHOLDS.clipTolerancePx,
    maxSamplesPerProbe: input?.maxSamplesPerProbe ?? DEFAULT_AUDIT_THRESHOLDS.maxSamplesPerProbe,
  };
}

/**
 * Identify which built-in probe generated a browser evaluation script string.
 */
export function detectProbeIdFromScript(script: string): AuditProbeId | null {
  for (const [probeId, marker] of Object.entries(PROBE_SCRIPT_MARKERS) as [
    AuditProbeId,
    string,
  ][]) {
    if (script.includes(marker)) {
      return probeId;
    }
  }
  return null;
}

/**
 * Pure Node WCAG 2.2 sRGB relative luminance helper (channels 0..255).
 */
export function computeSrgbRelativeLuminance(r: number, g: number, b: number): number {
  const linearize = (channel: number): number => {
    const s = Math.min(255, Math.max(0, channel)) / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

/**
 * Pure Node WCAG 2.2 contrast ratio calculator for two sRGB colors.
 */
export function computeContrastRatio(
  fg: { readonly r: number; readonly g: number; readonly b: number },
  bg: { readonly r: number; readonly g: number; readonly b: number },
): number {
  const l1 = computeSrgbRelativeLuminance(fg.r, fg.g, fg.b);
  const l2 = computeSrgbRelativeLuminance(bg.r, bg.g, bg.b);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return Math.round(((lighter + 0.05) / (darker + 0.05)) * 100) / 100;
}

/**
 * Parse a comma-separated CSS duration list (e.g. `"150ms, 0.6s"`) into
 * millisecond numbers.
 */
export function parseCssDurationToMs(raw: string): readonly number[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const out: number[] = [];
  for (const token of trimmed.split(",")) {
    const part = token.trim().toLowerCase();
    if (!part) continue;
    if (part.endsWith("ms")) {
      const value = Number.parseFloat(part.slice(0, -2));
      if (Number.isFinite(value) && value >= 0) out.push(value);
    } else if (part.endsWith("s")) {
      const value = Number.parseFloat(part.slice(0, -1));
      if (Number.isFinite(value) && value >= 0) out.push(value * 1000);
    }
  }
  return out;
}

const SHARED_DOM_HELPERS_JS = `
  function describeEl(el) {
    if (!el || !el.tagName) return "unknown";
    var tag = String(el.tagName).toLowerCase();
    if (el.id) return tag + "#" + el.id;
    var cls = typeof el.className === "string" ? el.className.trim() : "";
    if (cls) {
      var parts = cls.split(/\\s+/).slice(0, 2).join(".");
      if (parts) return tag + "." + parts;
    }
    var aria = el.getAttribute ? el.getAttribute("aria-label") : null;
    if (aria) return tag + '[aria-label="' + String(aria).slice(0, 32) + '"]';
    return tag;
  }

  function isElementVisible(el, style) {
    if (!el || !style) return false;
    if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") {
      return false;
    }
    var opacity = parseFloat(style.opacity);
    if (!isNaN(opacity) && opacity <= 0.01) return false;
    if (typeof el.getBoundingClientRect === "function") {
      var rect = el.getBoundingClientRect();
      if (rect.width <= 0 && rect.height <= 0) return false;
    }
    return true;
  }
`;

/**
 * Browser evaluation probe checking document horizontal overflow
 * (`scrollWidth > clientWidth`) and identifying overflowing elements.
 */
export function buildHorizontalOverflowProbeScript(thresholds?: AuditProbeThresholds): string {
  const t = resolveAuditThresholds(thresholds);
  const maxOverflowPx = t.maxHorizontalOverflowPx;
  const maxSamples = t.maxSamplesPerProbe;

  return `${PROBE_SCRIPT_MARKERS["horizontal-overflow"]}
(() => {
${SHARED_DOM_HELPERS_JS}
  var docEl = document.documentElement;
  var body = document.body;
  var clientWidth = Math.max(
    docEl && typeof docEl.clientWidth === "number" ? docEl.clientWidth : 0,
    typeof window !== "undefined" && typeof window.innerWidth === "number" ? window.innerWidth : 0
  );
  var scrollWidth = Math.max(
    docEl && typeof docEl.scrollWidth === "number" ? docEl.scrollWidth : 0,
    body && typeof body.scrollWidth === "number" ? body.scrollWidth : 0
  );
  var overflowPx = Math.max(0, Math.round((scrollWidth - clientWidth) * 100) / 100);
  var offenders = [];
  if (overflowPx > ${maxOverflowPx} && typeof document.querySelectorAll === "function") {
    var nodes = document.querySelectorAll("*");
    for (var i = 0; i < nodes.length && offenders.length < ${maxSamples}; i += 1) {
      var el = nodes[i];
      if (!el || el === docEl || el === body) continue;
      var style = getComputedStyle(el);
      if (!isElementVisible(el, style)) continue;
      var rect = el.getBoundingClientRect();
      var rightOverflow = rect.right - clientWidth;
      var leftOverflow = -rect.left;
      var elOverflow = Math.max(rightOverflow, leftOverflow);
      if (elOverflow > ${maxOverflowPx}) {
        offenders.push({
          selector: describeEl(el),
          tagName: String(el.tagName || "").toLowerCase(),
          rightPx: Math.round(rect.right * 10) / 10,
          leftPx: Math.round(rect.left * 10) / 10,
          widthPx: Math.round(rect.width * 10) / 10,
          overflowPx: Math.round(elOverflow * 10) / 10
        });
      }
    }
  }
  return {
    scrollWidth: scrollWidth,
    clientWidth: clientWidth,
    overflowPx: overflowPx,
    hasOverflow: overflowPx > ${maxOverflowPx},
    offenders: offenders
  };
})()`;
}

/**
 * Browser evaluation probe computing WCAG 2.2 contrast ratios for visible text
 * elements by resolving alpha-composited foreground & ancestor background colors.
 */
export function buildWcagContrastProbeScript(thresholds?: AuditProbeThresholds): string {
  const t = resolveAuditThresholds(thresholds);
  const minNormal = t.minContrastNormalText;
  const minLarge = t.minContrastLargeText;
  const maxSamples = t.maxSamplesPerProbe;

  return `${PROBE_SCRIPT_MARKERS["wcag-contrast"]}
(() => {
${SHARED_DOM_HELPERS_JS}
  function parseColor(raw) {
    if (!raw || typeof raw !== "string") return null;
    var s = raw.trim().toLowerCase();
    if (s === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
    var m = /^rgba?\\(\\s*([0-9.]+)\\s*[,\\s]\\s*([0-9.]+)\\s*[,\\s]\\s*([0-9.]+)(?:\\s*[,\\/]\\s*([0-9.]+))?\\s*\\)$/.exec(s);
    if (m) {
      return {
        r: parseFloat(m[1]),
        g: parseFloat(m[2]),
        b: parseFloat(m[3]),
        a: m[4] !== undefined ? parseFloat(m[4]) : 1
      };
    }
    var hm = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(s);
    if (hm) {
      var h = hm[1];
      if (h.length === 3) {
        return {
          r: parseInt(h[0] + h[0], 16),
          g: parseInt(h[1] + h[1], 16),
          b: parseInt(h[2] + h[2], 16),
          a: 1
        };
      }
      return {
        r: parseInt(h.slice(0, 2), 16),
        g: parseInt(h.slice(2, 4), 16),
        b: parseInt(h.slice(4, 6), 16),
        a: 1
      };
    }
    return null;
  }

  function composite(fg, bg) {
    var a = Math.min(1, Math.max(0, fg.a));
    return {
      r: fg.r * a + bg.r * (1 - a),
      g: fg.g * a + bg.g * (1 - a),
      b: fg.b * a + bg.b * (1 - a),
      a: 1
    };
  }

  function resolveEffectiveBackground(el) {
    var chain = [];
    var cur = el;
    while (cur && cur.nodeType === 1) {
      var st = getComputedStyle(cur);
      var parsed = parseColor(st.backgroundColor);
      if (parsed && parsed.a > 0) {
        chain.push(parsed);
        if (parsed.a >= 0.999) break;
      }
      cur = cur.parentElement;
    }
    var base = { r: 255, g: 255, b: 255, a: 1 };
    for (var i = chain.length - 1; i >= 0; i -= 1) {
      base = composite(chain[i], base);
    }
    return base;
  }

  function lum(c) {
    function lin(v) {
      var s = Math.min(255, Math.max(0, v)) / 255;
      return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    }
    return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
  }

  function ratio(fg, bg) {
    var l1 = lum(fg);
    var l2 = lum(bg);
    var lighter = Math.max(l1, l2);
    var darker = Math.min(l1, l2);
    return Math.round(((lighter + 0.05) / (darker + 0.05)) * 100) / 100;
  }

  function formatRgb(c) {
    return "rgb(" + Math.round(c.r) + ", " + Math.round(c.g) + ", " + Math.round(c.b) + ")";
  }

  function hasDirectVisibleText(el) {
    if (!el.childNodes) return false;
    for (var i = 0; i < el.childNodes.length; i += 1) {
      var node = el.childNodes[i];
      if (node && node.nodeType === 3 && typeof node.nodeValue === "string" && node.nodeValue.trim().length > 0) {
        return true;
      }
    }
    return false;
  }

  var nodes = typeof document.querySelectorAll === "function" ? document.querySelectorAll("*") : [];
  var checkedCount = 0;
  var failureCount = 0;
  var violations = [];
  for (var i = 0; i < nodes.length; i += 1) {
    var el = nodes[i];
    if (!el || !hasDirectVisibleText(el)) continue;
    var tag = String(el.tagName || "").toLowerCase();
    if (tag === "script" || tag === "style" || tag === "noscript" || tag === "template") continue;
    var style = getComputedStyle(el);
    if (!isElementVisible(el, style)) continue;
    var fgRaw = parseColor(style.color);
    if (!fgRaw) continue;
    var bg = resolveEffectiveBackground(el);
    var fg = fgRaw.a < 1 ? composite(fgRaw, bg) : fgRaw;
    var fontSizePx = parseFloat(style.fontSize) || 14;
    var fontWeight = parseInt(style.fontWeight, 10);
    if (isNaN(fontWeight)) {
      fontWeight = String(style.fontWeight).toLowerCase() === "bold" ? 700 : 400;
    }
    var isLargeText = fontSizePx >= 24 || (fontSizePx >= 18.66 && fontWeight >= 700);
    var requiredRatio = isLargeText ? ${minLarge} : ${minNormal};
    var measured = ratio(fg, bg);
    checkedCount += 1;
    if (measured < requiredRatio) {
      failureCount += 1;
      if (violations.length < ${maxSamples}) {
        var textSample = String(el.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 48);
        violations.push({
          selector: describeEl(el),
          textSample: textSample,
          foreground: formatRgb(fg),
          background: formatRgb(bg),
          fontSizePx: Math.round(fontSizePx * 10) / 10,
          fontWeight: fontWeight,
          isLargeText: isLargeText,
          contrastRatio: measured,
          requiredRatio: requiredRatio
        });
      }
    }
  }
  return {
    checkedCount: checkedCount,
    failureCount: failureCount,
    violations: violations
  };
})()`;
}

/**
 * Browser evaluation probe detecting sluggish CSS animation or transition
 * durations exceeding `maxAnimationDurationMs` (default: `400ms`).
 */
export function buildAnimationDurationProbeScript(thresholds?: AuditProbeThresholds): string {
  const t = resolveAuditThresholds(thresholds);
  const maxDurationMs = t.maxAnimationDurationMs;
  const maxSamples = t.maxSamplesPerProbe;

  return `${PROBE_SCRIPT_MARKERS["animation-duration"]}
(() => {
${SHARED_DOM_HELPERS_JS}
  function parseMaxMs(raw) {
    if (!raw || typeof raw !== "string") return 0;
    var maxVal = 0;
    var parts = raw.split(",");
    for (var i = 0; i < parts.length; i += 1) {
      var token = parts[i].trim().toLowerCase();
      var ms = 0;
      if (token.endsWith("ms")) {
        ms = parseFloat(token.slice(0, -2));
      } else if (token.endsWith("s")) {
        ms = parseFloat(token.slice(0, -1)) * 1000;
      }
      if (!isNaN(ms) && ms > maxVal) maxVal = ms;
    }
    return Math.round(maxVal * 10) / 10;
  }

  var nodes = typeof document.querySelectorAll === "function" ? document.querySelectorAll("*") : [];
  var checkedCount = 0;
  var violationCount = 0;
  var violations = [];
  for (var i = 0; i < nodes.length; i += 1) {
    var el = nodes[i];
    if (!el) continue;
    var style = getComputedStyle(el);
    if (!isElementVisible(el, style)) continue;
    checkedCount += 1;

    var animName = String(style.animationName || "none").trim();
    var animRaw = String(style.animationDuration || "0s");
    var animMs = animName !== "none" ? parseMaxMs(animRaw) : 0;
    if (animMs > ${maxDurationMs}) {
      violationCount += 1;
      if (violations.length < ${maxSamples}) {
        violations.push({
          selector: describeEl(el),
          property: "animation",
          durationMs: animMs,
          maxAllowedMs: ${maxDurationMs},
          rawDuration: animRaw
        });
      }
    }

    var transProp = String(style.transitionProperty || "none").trim();
    var transRaw = String(style.transitionDuration || "0s");
    var transMs = transProp !== "none" ? parseMaxMs(transRaw) : 0;
    if (transMs > ${maxDurationMs}) {
      violationCount += 1;
      if (violations.length < ${maxSamples}) {
        violations.push({
          selector: describeEl(el),
          property: "transition",
          durationMs: transMs,
          maxAllowedMs: ${maxDurationMs},
          rawDuration: transRaw
        });
      }
    }
  }
  return {
    checkedCount: checkedCount,
    violationCount: violationCount,
    violations: violations
  };
})()`;
}

/**
 * Browser evaluation probe detecting broken `<img>` elements (missing `src`,
 * failed/incomplete load, or `naturalWidth === 0`).
 */
export function buildBrokenImagesProbeScript(thresholds?: AuditProbeThresholds): string {
  const t = resolveAuditThresholds(thresholds);
  const maxSamples = t.maxSamplesPerProbe;

  return `${PROBE_SCRIPT_MARKERS["broken-images"]}
(() => {
${SHARED_DOM_HELPERS_JS}
  var imgs = typeof document.querySelectorAll === "function" ? document.querySelectorAll("img") : [];
  var checkedCount = 0;
  var brokenCount = 0;
  var brokenImages = [];
  for (var i = 0; i < imgs.length; i += 1) {
    var img = imgs[i];
    if (!img) continue;
    var style = getComputedStyle(img);
    if (style.display === "none" || style.visibility === "hidden") continue;
    checkedCount += 1;
    var src = img.getAttribute ? (img.getAttribute("src") || "") : (img.src || "");
    var alt = img.getAttribute ? (img.getAttribute("alt") || "") : (img.alt || "");
    var reason = null;
    if (!src.trim()) {
      reason = "missing-src";
    } else if (img.complete === false) {
      reason = "incomplete";
    } else if (typeof img.naturalWidth === "number" && img.naturalWidth === 0) {
      reason = "zero-natural-width";
    }
    if (reason) {
      brokenCount += 1;
      if (brokenImages.length < ${maxSamples}) {
        brokenImages.push({
          selector: describeEl(img),
          src: String(src).slice(0, 120),
          alt: String(alt).slice(0, 64),
          reason: reason
        });
      }
    }
  }
  return {
    checkedCount: checkedCount,
    brokenCount: brokenCount,
    brokenImages: brokenImages
  };
})()`;
}

/**
 * Browser evaluation probe checking that interactive button controls expose a
 * non-empty accessible name (`textContent`, `aria-label`, `aria-labelledby`,
 * `value`, `title`, or child `<img alt>` / `<svg><title>`).
 */
export function buildAccessibleButtonsProbeScript(thresholds?: AuditProbeThresholds): string {
  const t = resolveAuditThresholds(thresholds);
  const maxSamples = t.maxSamplesPerProbe;

  return `${PROBE_SCRIPT_MARKERS["accessible-buttons"]}
(() => {
${SHARED_DOM_HELPERS_JS}
  function resolveAccessibleName(el) {
    var ariaLabel = el.getAttribute ? el.getAttribute("aria-label") : null;
    if (ariaLabel && ariaLabel.trim()) return ariaLabel.trim();
    var labelledBy = el.getAttribute ? el.getAttribute("aria-labelledby") : null;
    if (labelledBy && typeof document.getElementById === "function") {
      var ids = labelledBy.trim().split(/\\s+/);
      var parts = [];
      for (var i = 0; i < ids.length; i += 1) {
        var ref = document.getElementById(ids[i]);
        if (ref && ref.textContent && ref.textContent.trim()) {
          parts.push(ref.textContent.trim());
        }
      }
      if (parts.length > 0) return parts.join(" ");
    }
    var tag = String(el.tagName || "").toLowerCase();
    if (tag === "input" && typeof el.value === "string" && el.value.trim()) {
      return el.value.trim();
    }
    var text = typeof el.textContent === "string" ? el.textContent.trim() : "";
    if (text) return text;
    var title = el.getAttribute ? el.getAttribute("title") : null;
    if (title && title.trim()) return title.trim();
    if (typeof el.querySelector === "function") {
      var imgWithAlt = el.querySelector("img[alt]");
      if (imgWithAlt && imgWithAlt.getAttribute("alt") && imgWithAlt.getAttribute("alt").trim()) {
        return imgWithAlt.getAttribute("alt").trim();
      }
      var svgTitle = el.querySelector("svg title");
      if (svgTitle && svgTitle.textContent && svgTitle.textContent.trim()) {
        return svgTitle.textContent.trim();
      }
    }
    return "";
  }

  var selector = 'button, [role="button"], input[type="button"], input[type="submit"], input[type="reset"]';
  var buttons = typeof document.querySelectorAll === "function" ? document.querySelectorAll(selector) : [];
  var checkedCount = 0;
  var violationCount = 0;
  var violations = [];
  for (var i = 0; i < buttons.length; i += 1) {
    var btn = buttons[i];
    if (!btn) continue;
    if (btn.getAttribute && btn.getAttribute("aria-hidden") === "true") continue;
    var style = getComputedStyle(btn);
    if (!isElementVisible(btn, style)) continue;
    checkedCount += 1;
    var name = resolveAccessibleName(btn);
    if (!name) {
      violationCount += 1;
      if (violations.length < ${maxSamples}) {
        violations.push({
          selector: describeEl(btn),
          tagName: String(btn.tagName || "").toLowerCase(),
          role: (btn.getAttribute && btn.getAttribute("role")) || "button",
          reason: "empty-accessible-name"
        });
      }
    }
  }
  return {
    checkedCount: checkedCount,
    violationCount: violationCount,
    violations: violations
  };
})()`;
}

/**
 * Browser evaluation probe detecting visible interactive controls that are
 * clipped by the viewport horizontal boundaries or by an `overflow: hidden|clip`
 * ancestor container.
 */
export function buildClippedControlsProbeScript(thresholds?: AuditProbeThresholds): string {
  const t = resolveAuditThresholds(thresholds);
  const tol = t.clipTolerancePx;
  const maxSamples = t.maxSamplesPerProbe;

  return `${PROBE_SCRIPT_MARKERS["clipped-controls"]}
(() => {
${SHARED_DOM_HELPERS_JS}
  var docEl = document.documentElement;
  var viewportWidth = Math.max(
    docEl && typeof docEl.clientWidth === "number" ? docEl.clientWidth : 0,
    typeof window !== "undefined" && typeof window.innerWidth === "number" ? window.innerWidth : 0
  );
  var selector = 'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="link"], [tabindex]:not([tabindex="-1"])';
  var controls = typeof document.querySelectorAll === "function" ? document.querySelectorAll(selector) : [];
  var checkedCount = 0;
  var clippedCount = 0;
  var violations = [];

  for (var i = 0; i < controls.length; i += 1) {
    var el = controls[i];
    if (!el) continue;
    if (el.getAttribute && el.getAttribute("aria-hidden") === "true") continue;
    var style = getComputedStyle(el);
    if (!isElementVisible(el, style)) continue;
    var rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    checkedCount += 1;

    var clipReason = null;
    var clippedPx = 0;
    if (rect.left < -${tol}) {
      clipReason = "viewport-left";
      clippedPx = Math.round(Math.abs(rect.left) * 10) / 10;
    } else if (viewportWidth > 0 && rect.right > viewportWidth + ${tol}) {
      clipReason = "viewport-right";
      clippedPx = Math.round((rect.right - viewportWidth) * 10) / 10;
    } else {
      var anc = el.parentElement;
      while (anc && anc.nodeType === 1 && anc !== docEl && anc !== document.body) {
        var ancStyle = getComputedStyle(anc);
        var ox = String(ancStyle.overflowX || ancStyle.overflow || "");
        if (ox === "hidden" || ox === "clip") {
          var ancRect = anc.getBoundingClientRect();
          var rightClip = rect.right - ancRect.right;
          var leftClip = ancRect.left - rect.left;
          var maxClip = Math.max(rightClip, leftClip);
          if (maxClip > ${tol}) {
            clipReason = "ancestor-overflow";
            clippedPx = Math.round(maxClip * 10) / 10;
            break;
          }
        }
        anc = anc.parentElement;
      }
    }

    if (clipReason) {
      clippedCount += 1;
      if (violations.length < ${maxSamples}) {
        var label = String(
          (el.getAttribute && el.getAttribute("aria-label")) ||
          el.textContent ||
          el.value ||
          ""
        ).trim().slice(0, 40);
        violations.push({
          selector: describeEl(el),
          tagName: String(el.tagName || "").toLowerCase(),
          label: label,
          clipReason: clipReason,
          clippedPx: clippedPx
        });
      }
    }
  }
  return {
    checkedCount: checkedCount,
    clippedCount: clippedCount,
    violations: violations
  };
})()`;
}

/**
 * Build the browser evaluation script for any named `AuditProbeId`.
 */
export function buildProbeScript(
  probeId: AuditProbeId,
  thresholds?: AuditProbeThresholds,
): string {
  switch (probeId) {
    case "horizontal-overflow":
      return buildHorizontalOverflowProbeScript(thresholds);
    case "wcag-contrast":
      return buildWcagContrastProbeScript(thresholds);
    case "animation-duration":
      return buildAnimationDurationProbeScript(thresholds);
    case "broken-images":
      return buildBrokenImagesProbeScript(thresholds);
    case "accessible-buttons":
      return buildAccessibleButtonsProbeScript(thresholds);
    case "clipped-controls":
      return buildClippedControlsProbeScript(thresholds);
  }
}
