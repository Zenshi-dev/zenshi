/**
 * Shared security, noise-filtering, and compatibility helpers for the built-in browser.
 */

export const MAX_BROWSER_CONSOLE_ENTRIES = 500;
export const MAX_BROWSER_CONSOLE_MESSAGE_CHARS = 2_048;

const INTERNAL_SOURCE_PREFIX_RE = /^(?:node:electron\/|devtools:\/\/|chrome-extension:\/\/)/i;
const NOISY_PERMISSIONS_POLICY_RE = /Error with Permissions-Policy header/i;
const NOISY_RESIZE_OBSERVER_RE = /ResizeObserver loop (?:completed with undelivered notifications|limit exceeded)/i;
const NOISY_BLOCKED_BY_CLIENT_RE = /net::ERR_BLOCKED_BY_CLIENT/i;
const MEDIA_CODEC_ERROR_RE =
  /(?:MEDIA_ERR_SRC_NOT_SUPPORTED|MEDIA_ERR_DECODE|no supported source was found|play\(\)\s*failed.*(?:not supported|decode)|widevine|drm|eme|hevc|h\.?264|avc1|mp4a|codec.*not\s+supported)/i;
const METADATA_HOST_RE =
  /^(?:169\.254\.\d+\.\d+|metadata\.google\.internal|metadata\.azure\.internal|100\.100\.100\.200|fe80:)/i;

const ALLOWED_BROWSER_PERMISSIONS = new Set<string>([
  "fullscreen",
  "clipboard-sanitized-write",
]);

/**
 * Normalize the embedded browser User-Agent so external websites see a clean standard
 * Chromium identity without host shell or Electron version tokens.
 */
export function sanitizeExternalBrowserUserAgent(rawUa: string): string {
  const input = (rawUa ?? "").trim();
  if (!input) return input;
  const cleaned = input
    .replace(/\s+(?:Electron|Zenshi|AtomShell)\/\S+/gi, "")
    .replace(/\s+MSIX\b/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return cleaned || input;
}

/**
 * Strip hash fragments so in-page anchor updates are not mistaken for top-level navigation.
 */
export function stripUrlFragment(url: string): string {
  if (!url) return "";
  const hashIdx = url.indexOf("#");
  return hashIdx >= 0 ? url.slice(0, hashIdx) : url;
}

/**
 * Identify local developer preview origins where surfacing console errors proactively
 * helps debugging without interrupting normal public web browsing.
 */
export function isLocalPreviewUrl(rawUrl: string): boolean {
  if (!rawUrl || rawUrl === "about:blank") return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "file:") return true;
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "0.0.0.0" ||
      host === "::1" ||
      host === "[::1]" ||
      host.endsWith(".localhost")
    );
  } catch {
    return false;
  }
}

/**
 * Strip query strings and fragments from logged source URLs to avoid leaking tokens.
 */
export function redactBrowserSourceUrl(sourceId: string | undefined): string | undefined {
  if (!sourceId) return undefined;
  const trimmed = sourceId.trim();
  if (!trimmed) return undefined;
  const qIdx = trimmed.indexOf("?");
  const hIdx = trimmed.indexOf("#");
  const cutAt =
    qIdx >= 0 && hIdx >= 0 ? Math.min(qIdx, hIdx) : qIdx >= 0 ? qIdx : hIdx;
  const base = cutAt >= 0 ? `${trimmed.slice(0, cutAt)}?<redacted>` : trimmed;
  return base.slice(0, 240);
}

/**
 * Filter known low-signal browser/third-party noise messages from the retained console buffer.
 */
export function isNoisyConsoleMessage(
  level: "info" | "warn" | "error",
  message: string,
  sourceId?: string,
): boolean {
  if (sourceId && INTERNAL_SOURCE_PREFIX_RE.test(sourceId.trim())) {
    return true;
  }
  if (level === "warn" && NOISY_PERMISSIONS_POLICY_RE.test(message)) {
    return true;
  }
  if (level === "error" && NOISY_RESIZE_OBSERVER_RE.test(message)) {
    return true;
  }
  if (NOISY_BLOCKED_BY_CLIENT_RE.test(message)) {
    return true;
  }
  return false;
}

/**
 * Ignore aborted navigations and non-main-frame resource failures so third-party ad,
 * tracker, and iframe errors never masquerade as top-level page faults.
 */
export function shouldIgnoreFailedLoad(
  errorCode: number,
  isMainFrame = true,
): boolean {
  if (!isMainFrame) return true;
  return errorCode === -3 || errorCode === -379;
}

/**
 * Check whether a popup URL may be opened inside a managed browser tab.
 */
export function isAllowedBrowserPopupUrl(rawUrl: string): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    if (METADATA_HOST_RE.test(parsed.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Least-privilege permission gate for the isolated browser partition.
 */
export function isBrowserPermissionAllowed(permission: string): boolean {
  return ALLOWED_BROWSER_PERMISSIONS.has(permission);
}

/**
 * Detect media decoding/DRM failures where switching to a full system Chromium browser
 * resolves playback without bundling proprietary codecs.
 */
export function isMediaCodecError(message: string): boolean {
  return MEDIA_CODEC_ERROR_RE.test(message);
}
