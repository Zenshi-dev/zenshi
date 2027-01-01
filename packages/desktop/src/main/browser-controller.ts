import crypto from "node:crypto";
import {
  BrowserWindow,
  desktopCapturer,
  session as electronSession,
  webContents,
  type WebContents,
} from "electron";
import type {
  BrowserActionInput,
  BrowserAnnotationPin,
  BrowserConsoleEntry,
  BrowserCursorAction,
  BrowserEngineMode,
  BrowserInteractiveElement,
  BrowserSnapshotState,
  BrowserTabSummary,
  BrowserViewportPreset,
  DesktopScreenPreviewSource,
} from "../shared/contracts.js";
import {
  isAllowedBrowserPopupUrl,
  isBrowserPermissionAllowed,
  isNoisyConsoleMessage,
  MAX_BROWSER_CONSOLE_ENTRIES,
  MAX_BROWSER_CONSOLE_MESSAGE_CHARS,
  redactBrowserSourceUrl,
  sanitizeExternalBrowserUserAgent,
  shouldIgnoreFailedLoad,
  stripUrlFragment,
} from "../shared/browser-policy.js";
import { CdpBrowserBridge, type CdpPageSession } from "./cdp-bridge.js";

const VIEWPORT_DIMENSIONS: Readonly<
  Record<BrowserViewportPreset, { readonly width: number; readonly height: number }>
> = {
  desktop: { width: 1280, height: 800 },
  tablet: { width: 768, height: 960 },
  mobile: { width: 390, height: 844 },
};

const MAX_TABS = 8;

const configuredBrowserPartitions = new Set<string>();

/**
 * Apply least-privilege permissions and a clean standard Chromium User-Agent on the
 * isolated built-in browser partition (idempotent across controller reloads).
 */
function configureBrowserPartitionSession(partition = "persist:zenshi-browser"): void {
  if (configuredBrowserPartitions.has(partition)) return;
  try {
    const ses = electronSession.fromPartition(partition);
    const cleanUa = sanitizeExternalBrowserUserAgent(ses.getUserAgent());
    if (cleanUa) {
      ses.setUserAgent(cleanUa);
      ses.webRequest.onBeforeSendHeaders((details, callback) => {
        const headers = { ...details.requestHeaders };
        headers["User-Agent"] = cleanUa;
        callback({ requestHeaders: headers });
      });
    }
    ses.setPermissionCheckHandler((_wc, permission) => isBrowserPermissionAllowed(permission));
    ses.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(isBrowserPermissionAllowed(permission));
    });
    if (typeof ses.setDisplayMediaRequestHandler === "function") {
      ses.setDisplayMediaRequestHandler((_req, callback) => callback({}));
    }
    configuredBrowserPartitions.add(partition);
  } catch {
    // Ignore headless test environments without Electron session APIs
  }
}

function parseConsoleMessageEvent(args: readonly unknown[]): {
  readonly level: BrowserConsoleEntry["level"];
  readonly message: string;
  readonly lineNumber?: number;
  readonly sourceId?: string;
} {
  const first = args[0];
  if (
    first &&
    typeof first === "object" &&
    "level" in first &&
    "message" in first
  ) {
    const params = first as {
      readonly level: unknown;
      readonly message: unknown;
      readonly lineNumber?: unknown;
      readonly sourceId?: unknown;
    };
    const rawLevel = params.level;
    const mapped: BrowserConsoleEntry["level"] =
      rawLevel === "error" || (typeof rawLevel === "number" && rawLevel >= 3)
        ? "error"
        : rawLevel === "warning" || rawLevel === "warn" || rawLevel === 2
          ? "warn"
          : "info";
    return {
      level: mapped,
      message: String(params.message ?? ""),
      ...(typeof params.lineNumber === "number" ? { lineNumber: params.lineNumber } : {}),
      ...(typeof params.sourceId === "string" ? { sourceId: params.sourceId } : {}),
    };
  }
  const numLevel = typeof args[1] === "number" ? args[1] : 1;
  const mapped: BrowserConsoleEntry["level"] =
    numLevel >= 3 ? "error" : numLevel === 2 ? "warn" : "info";
  return {
    level: mapped,
    message: String(args[2] ?? ""),
    ...(typeof args[3] === "number" ? { lineNumber: args[3] } : {}),
    ...(typeof args[4] === "string" ? { sourceId: args[4] } : {}),
  };
}

const HIGH_RISK_ACTIVATION_RE =
  /(?:\b(?:buy(?:\s+now)?|purchase|checkout|place\s+order|pay(?:\s+now)?|delete|remove\s+account|publish|transfer|withdraw|submit\s+order)\b|购买|下单|付款|支付|删除|注销|发布|转账|提现|提交订单)/i;

/**
 * Self-contained DOM inventory script with:
 * - `@e1..@eN` stable element handle numbering
 * - Unique CSS selector path extraction (`tag#id`, `tag.cls:nth-of-type(k)`)
 * - Clone-based secret redaction (`password`, `hidden`, `token`, `key`, `secret`, `auth`)
 * - 20-key computed layout/typography CSS snapshot for zero-guesswork code fixes
 */
const DOM_INSPECT_SCRIPT = `(() => {
  const selectors = "a[href], button, input:not([type='hidden']), textarea, select, summary, [role='button'], [role='tab'], [role='link'], [role='menuitem'], [onclick]";
  const cssKeys = [
    "display", "position", "flex-direction", "justify-content", "align-items", "gap",
    "width", "height", "padding", "margin", "font-size", "font-weight", "line-height",
    "color", "background-color", "border", "border-radius", "box-shadow", "opacity", "z-index"
  ];
  const secretRe = /key|token|secret|password|auth|session|credential/i;

  const escCss = (v) => (window.CSS && window.CSS.escape) ? window.CSS.escape(v) : String(v).replace(/([^\\w-])/g, "\\\\$1");

  const buildCssPath = (el) => {
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && parts.length < 5) {
      const tag = cur.tagName.toLowerCase();
      if (cur.id && !secretRe.test(cur.id)) {
        parts.unshift("#" + escCss(cur.id));
        break;
      }
      const cls = (cur.getAttribute("class") || "")
        .trim()
        .split(/\\s+/)
        .filter((c) => c && !secretRe.test(c))
        .slice(0, 2)
        .map((c) => "." + escCss(c))
        .join("");
      let seg = tag + cls;
      const p = cur.parentElement;
      if (p) {
        const siblings = Array.from(p.children).filter((ch) => ch.tagName === cur.tagName);
        if (siblings.length > 1) {
          seg += ":nth-of-type(" + (siblings.indexOf(cur) + 1) + ")";
        }
      }
      parts.unshift(seg);
      cur = p;
      if (cur === document.body || cur === document.documentElement) break;
    }
    return parts.join(" > ");
  };

  const redactHtml = (el) => {
    try {
      const clone = el.cloneNode(true);
      const all = [clone, ...Array.from(clone.querySelectorAll("*"))];
      for (const n of all) {
        for (const attr of n.getAttributeNames()) {
          if (secretRe.test(attr)) n.setAttribute(attr, "[redacted]");
        }
        const t = n.tagName.toLowerCase();
        const tp = (n.getAttribute("type") || "").toLowerCase();
        const isSec =
          (t === "input" && (tp === "password" || tp === "hidden")) ||
          secretRe.test(n.getAttribute("name") || "") ||
          secretRe.test(n.getAttribute("id") || "") ||
          secretRe.test(n.getAttribute("autocomplete") || "") ||
          n.hasAttribute("data-secret");
        if (isSec) {
          if ("value" in n) n.value = "[redacted]";
          n.setAttribute("value", "[redacted]");
          if (t === "textarea") n.textContent = "[redacted]";
        }
      }
      const raw = clone.outerHTML || "";
      return raw.length > 480 ? raw.slice(0, 479) + "…" : raw;
    } catch {
      return "";
    }
  };

  const readStyles = (el) => {
    const cs = window.getComputedStyle(el);
    const out = {};
    for (const k of cssKeys) {
      const v = cs.getPropertyValue(k).trim();
      if (!v || v === "normal" || v === "none" || v === "auto" || v === "0px" || v === "rgba(0, 0, 0, 0)") continue;
      out[k] = v.length > 72 ? v.slice(0, 71) + "…" : v;
    }
    return out;
  };

  const nodes = Array.from(document.querySelectorAll(selectors));
  const out = [];
  for (const el of nodes) {
    if (out.length >= 60) break;
    if (el.hasAttribute("data-zenshi-overlay")) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) continue;
    if (rect.bottom < 0 || rect.right < 0 || rect.top > window.innerHeight || rect.left > window.innerWidth) continue;
    const style = window.getComputedStyle(el);
    if (style.visibility === "hidden" || style.display === "none" || Number(style.opacity) === 0) continue;

    const tp = (el.getAttribute("type") || "").toLowerCase();
    const isProtected = tp === "password";
    const rawLabel =
      el.getAttribute("aria-label") ||
      el.getAttribute("placeholder") ||
      el.getAttribute("title") ||
      (!isProtected && el instanceof HTMLInputElement ? el.value : "") ||
      (el.textContent || "");
    const label = String(rawLabel).replace(/\\s+/g, " ").trim().slice(0, 64) || el.tagName.toLowerCase();
    const role = el.getAttribute("role") || undefined;
    const idx = out.length;
    const ref = "@e" + (idx + 1);
    out.push({
      index: idx,
      ref,
      tag: el.tagName.toLowerCase(),
      ...(role ? { role } : {}),
      label,
      selector: buildCssPath(el),
      left: Math.round(rect.left),
      top: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      x: Math.round(rect.left + rect.width / 2),
      y: Math.round(rect.top + rect.height / 2),
      htmlSnippet: redactHtml(el),
      computedStyles: readStyles(el),
    });
  }
  return {
    width: Math.max(1, Math.round(window.innerWidth || 1280)),
    height: Math.max(1, Math.round(window.innerHeight || 800)),
    elements: out,
  };
})()`;

/**
 * Build a strict-CSP-safe Closed Shadow DOM visual wireframe painter for the
 * guest page (`popover="manual"` top-layer elevation, per-property
 * `style.setProperty`, zero DOM query pollution).
 *
 * Paints three distinct visual wireframe layers onto the captured screenshot:
 * 1. Set-of-Mark Candidate Field (`#1F5FD6` 1.5px wireframe + flush `@eN` tag)
 * 2. Active Agent Target Lock (`#D92672` 2px signal lock frame + action tag)
 * 3. User Selection-Blue Annotation Pins (`#2F80ED` 2px box + 14% blue fill + `#N · note` badge)
 */
function buildGuestWireframeOverlayScript(payload: {
  readonly showField: boolean;
  readonly elements: readonly BrowserInteractiveElement[];
  readonly targetLock?: BrowserCursorAction;
  readonly annotations: readonly BrowserAnnotationPin[];
}): string {
  return `(() => {
    const cfg = ${JSON.stringify(payload)};
    const prev = document.querySelectorAll("[data-zenshi-overlay]");
    for (const n of prev) n.remove();

    const hasAnything =
      (cfg.showField && cfg.elements.length > 0) ||
      Boolean(cfg.targetLock && cfg.targetLock.rect) ||
      (cfg.annotations && cfg.annotations.length > 0);
    if (!hasAnything || !document.documentElement) return true;

    const setProps = (el, map) => {
      for (const k of Object.keys(map)) {
        el.style.setProperty(k, map[k]);
      }
    };

    const host = document.createElement("div");
    host.setAttribute("data-zenshi-overlay", "1");
    host.setAttribute("aria-hidden", "true");
    try { host.setAttribute("popover", "manual"); } catch {}
    setProps(host, {
      position: "fixed",
      inset: "0",
      width: "100%",
      height: "100%",
      margin: "0",
      padding: "0",
      border: "0",
      background: "transparent",
      overflow: "visible",
      "pointer-events": "none",
      "user-select": "none",
      "z-index": "2147483647"
    });
    const shadow = host.attachShadow({ mode: "closed" });
    const fontStack = "-apple-system, 'Segoe UI', Arial, sans-serif";

    const addBox = (rect, strokeColor, strokePx, fillRgba, badgeText) => {
      const box = document.createElement("div");
      setProps(box, {
        position: "fixed",
        left: Math.round(rect.left) + "px",
        top: Math.round(rect.top) + "px",
        width: Math.max(4, Math.round(rect.width)) + "px",
        height: Math.max(4, Math.round(rect.height)) + "px",
        border: strokePx + " solid " + strokeColor,
        background: fillRgba,
        "box-sizing": "border-box",
        "pointer-events": "none"
      });
      if (badgeText) {
        const tag = document.createElement("span");
        tag.textContent = badgeText;
        const placeAbove = rect.top >= 20;
        const alignRight = rect.left + 180 > window.innerWidth;
        setProps(tag, {
          position: "absolute",
          ...(placeAbove ? { bottom: "100%" } : { top: "100%" }),
          ...(alignRight ? { right: "-" + strokePx } : { left: "-" + strokePx }),
          background: strokeColor,
          color: "#FFFFFF",
          "font-family": fontStack,
          "font-size": "10px",
          "font-weight": "700",
          "line-height": "1.35",
          padding: "1px 5px",
          "max-width": "220px",
          overflow: "hidden",
          "text-overflow": "ellipsis",
          "white-space": "nowrap"
        });
        box.appendChild(tag);
      }
      shadow.appendChild(box);
    };

    const pickSomPalette = (el) => {
      const tag = String(el.tag || "").toLowerCase();
      const role = String(el.role || "").toLowerCase();
      if (
        tag === "input" ||
        tag === "textarea" ||
        tag === "select" ||
        role === "textbox" ||
        role === "searchbox" ||
        role === "combobox" ||
        role === "spinbutton" ||
        role === "slider"
      ) {
        return { stroke: "#0D9488", fill: "rgba(13, 148, 136, 0.07)" };
      }
      if (tag === "a" || role === "link") {
        return { stroke: "#0284C7", fill: "rgba(2, 132, 199, 0.06)" };
      }
      if (
        tag === "summary" ||
        role === "tab" ||
        role === "switch" ||
        role === "checkbox" ||
        role === "radio" ||
        role === "menuitem" ||
        role === "option"
      ) {
        return { stroke: "#D97706", fill: "rgba(217, 119, 6, 0.07)" };
      }
      return { stroke: "#1F5FD6", fill: "rgba(31, 95, 214, 0.06)" };
    };

    if (cfg.showField) {
      const showLabels = cfg.elements.length <= 64;
      for (const el of cfg.elements) {
        const pal = pickSomPalette(el);
        addBox(
          { left: el.left, top: el.top, width: el.width, height: el.height },
          pal.stroke,
          "1.5px",
          pal.fill,
          showLabels ? el.ref : ""
        );
      }
    }

    if (cfg.targetLock && cfg.targetLock.rect) {
      const r = cfg.targetLock.rect;
      const pad = 3;
      addBox(
        { left: r.left - pad, top: r.top - pad, width: r.width + pad * 2, height: r.height + pad * 2 },
        "#D92672",
        "2px",
        "rgba(217, 38, 114, 0.09)",
        (cfg.targetLock.ref ? cfg.targetLock.ref + " · " : "") + cfg.targetLock.kind
      );
    }

    if (cfg.annotations) {
      for (const pin of cfg.annotations) {
        const caption = pin.note ? (pin.number + " · " + pin.note) : String(pin.number);
        addBox(
          pin.rect,
          "#2F80ED",
          "2px",
          "rgba(47, 128, 237, 0.14)",
          caption
        );
      }
    }

    document.documentElement.appendChild(host);
    try { if (typeof host.showPopover === "function") host.showPopover(); } catch {}
    return true;
  })()`;
}

function keyDescriptor(rawKey: string): { keyCode: string } {
  const trimmed = rawKey.trim() || "Enter";
  return { keyCode: trimmed };
}

const CLOUD_METADATA_SSRF_HOSTS = new Set([
  "169.254.169.254",
  "metadata.google.internal",
  "metadata.goog",
  "100.100.100.200",
  "fd00:ec2::254",
  "[fd00:ec2::254]",
]);

export function normalizeBrowserTargetUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("URL cannot be empty.");
  }
  if (trimmed === "about:blank") return "about:blank";
  let parsed: URL;
  if (/^(https?:|file:)/i.test(trimmed)) {
    parsed = new URL(trimmed);
  } else if (/^(localhost|127\.0\.0\.1)(:\d+)?(\/.*)?$/i.test(trimmed)) {
    parsed = new URL(`http://${trimmed}`);
  } else {
    parsed = new URL(`https://${trimmed}`);
  }
  const hostLower = parsed.hostname.trim().toLowerCase();
  if (CLOUD_METADATA_SSRF_HOSTS.has(hostLower)) {
    throw new Error(`Blocked cloud instance metadata SSRF target: ${parsed.hostname}`);
  }
  return parsed.toString();
}

interface ManagedBrowserTab {
  readonly id: string;
  win?: BrowserWindow;
  guestWc?: WebContents;
  guestCleanup?: () => void;
  cdp?: CdpPageSession;
  url: string;
  title: string;
  loading: boolean;
  measuredWidth?: number;
  measuredHeight?: number;
  snapshotId: string;
  elements: readonly BrowserInteractiveElement[];
  annotations: readonly BrowserAnnotationPin[];
  cursor?: BrowserCursorAction;
  screenshotDataUrl?: string;
  readonly consoleEntries: BrowserConsoleEntry[];
}

export interface IsolatedBrowserControllerOptions {
  readonly onUpdate?: (state: BrowserSnapshotState) => void;
  readonly initialViewport?: BrowserViewportPreset;
  readonly initialShowWireframes?: boolean;
  readonly userDataDir?: string;
}

/**
 * Multi-tab isolated Chromium browser controller with:
 * - Versioned `@e1..@eN` Snapshot Refs invalidated automatically on navigation
 * - Closed Shadow-DOM Top-Layer Set-of-Mark & Selection-Blue Annotation Wireframes
 * - Secret-redacted DOM & computed CSS inspection
 * - High-risk action guard (`Buy / Pay / Delete / Publish`)
 * - Manual user takeover lock
 */
export class IsolatedBrowserController {
  private readonly tabs = new Map<string, ManagedBrowserTab>();
  private activeTabId: string | null = null;
  private viewport: BrowserViewportPreset = "desktop";
  private engine: BrowserEngineMode = "embedded";
  private readonly cdpBridge: CdpBrowserBridge;
  private userControl = false;
  private showWireframes = true;
  private nextTabSeq = 1;
  private readonly onUpdate?: (state: BrowserSnapshotState) => void;

  constructor(options: IsolatedBrowserControllerOptions = {}) {
    this.onUpdate = options.onUpdate;
    this.cdpBridge = new CdpBrowserBridge(options.userDataDir);
    if (options.initialViewport) {
      this.viewport = options.initialViewport;
    }
    if (options.initialShowWireframes !== undefined) {
      this.showWireframes = options.initialShowWireframes;
    }
    configureBrowserPartitionSession();
  }

  applyDefaults(opts: {
    readonly viewport?: BrowserViewportPreset;
    readonly showWireframes?: boolean;
  }): BrowserSnapshotState {
    if (opts.viewport && opts.viewport !== this.viewport) {
      this.viewport = opts.viewport;
      const dims = VIEWPORT_DIMENSIONS[this.viewport];
      for (const tab of this.tabs.values()) {
        if (tab.win && !tab.win.isDestroyed()) {
          tab.win.setSize(dims.width, dims.height);
        }
        if (tab.cdp) {
          void tab.cdp.setViewport(dims.width, dims.height, this.viewport === "mobile");
        }
      }
    }
    if (opts.showWireframes !== undefined) {
      this.showWireframes = opts.showWireframes;
    }
    const next = this.getState();
    this.onUpdate?.(next);
    return next;
  }

  async clearSessionData(): Promise<BrowserSnapshotState> {
    this.dispose();
    try {
      const part = electronSession.fromPartition("persist:zenshi-browser");
      await part.clearStorageData().catch(() => undefined);
      await part.clearCache().catch(() => undefined);
    } catch {
      // Ignore headless test session cleanup errors
    }
    const next = this.getState();
    this.onUpdate?.(next);
    return next;
  }

  private listTabSummaries(): readonly BrowserTabSummary[] {
    return [...this.tabs.values()].map((t) => ({
      id: t.id,
      title: t.title || t.url || "New Tab",
      url: t.url,
      loading: t.loading,
    }));
  }

  private getTabWebContents(tab: ManagedBrowserTab): WebContents | null {
    if (tab.guestWc && !tab.guestWc.isDestroyed()) {
      return tab.guestWc;
    }
    if (tab.win && !tab.win.isDestroyed()) {
      return tab.win.webContents;
    }
    return null;
  }

  getState(): BrowserSnapshotState {
    const dims = VIEWPORT_DIMENSIONS[this.viewport];
    const active = this.activeTabId ? this.tabs.get(this.activeTabId) : undefined;
    if (!active) {
      return {
        url: "about:blank",
        title: "Isolated Browser",
        loading: false,
        canGoBack: false,
        canGoForward: false,
        viewport: this.viewport,
        width: dims.width,
        height: dims.height,
        engine: this.engine,
        ...(this.cdpBridge.endpoint ? { cdpEndpoint: this.cdpBridge.endpoint } : {}),
        ...(this.cdpBridge.connectedBrowserName
          ? { cdpBrowserName: this.cdpBridge.connectedBrowserName }
          : {}),
        showWireframes: this.showWireframes,
        liveGuestAttached: false,
        tabs: [],
        elements: [],
        annotations: [],
        consoleEntries: [],
        userControl: this.userControl,
        updatedAt: Date.now(),
      };
    }

    const wc = this.getTabWebContents(active);
    const canGoBack = active.cdp ? true : Boolean(wc?.navigationHistory.canGoBack());
    const canGoForward = active.cdp ? true : Boolean(wc?.navigationHistory.canGoForward());
    const liveGuestAttached = Boolean(active.guestWc && !active.guestWc.isDestroyed());
    const mergedConsole = active.cdp ? active.cdp.consoleEntries : active.consoleEntries;
    return {
      activeTabId: active.id,
      tabs: this.listTabSummaries(),
      snapshotId: active.snapshotId,
      url: active.url,
      title: active.title,
      loading: active.loading,
      canGoBack,
      canGoForward,
      viewport: this.viewport,
      width: active.measuredWidth ?? dims.width,
      height: active.measuredHeight ?? dims.height,
      engine: this.engine,
      ...(this.cdpBridge.endpoint ? { cdpEndpoint: this.cdpBridge.endpoint } : {}),
      ...(this.cdpBridge.connectedBrowserName
        ? { cdpBrowserName: this.cdpBridge.connectedBrowserName }
        : {}),
      showWireframes: this.showWireframes,
      liveGuestAttached,
      ...(active.screenshotDataUrl ? { screenshotDataUrl: active.screenshotDataUrl } : {}),
      ...(active.cursor ? { cursor: active.cursor } : {}),
      elements: active.elements,
      annotations: active.annotations,
      consoleEntries: [...mergedConsole],
      userControl: this.userControl,
      updatedAt: Date.now(),
    };
  }

  private createGuestPlaceholderTab(initialUrl = "about:blank"): ManagedBrowserTab {
    const id = `btab_${this.nextTabSeq++}`;
    const tab: ManagedBrowserTab = {
      id,
      url: initialUrl,
      title: initialUrl === "about:blank" ? "New Tab" : initialUrl,
      loading: false,
      snapshotId: `snap_${crypto.randomUUID().slice(0, 8)}`,
      elements: [],
      annotations: [],
      consoleEntries: [],
    };
    this.tabs.set(id, tab);
    this.activeTabId = id;
    return tab;
  }

  private recordConsoleEntry(
    tab: ManagedBrowserTab,
    entry: {
      readonly level: BrowserConsoleEntry["level"];
      readonly message: string;
      readonly lineNumber?: number;
      readonly sourceId?: string;
    },
  ): boolean {
    if (isNoisyConsoleMessage(entry.level, entry.message, entry.sourceId)) {
      return false;
    }
    const cleanSource = redactBrowserSourceUrl(entry.sourceId);
    tab.consoleEntries.push({
      level: entry.level,
      message: entry.message.slice(0, MAX_BROWSER_CONSOLE_MESSAGE_CHARS),
      ...(cleanSource ? { sourceId: cleanSource } : {}),
      ...(entry.lineNumber !== undefined ? { lineNumber: entry.lineNumber } : {}),
      timestamp: Date.now(),
    });
    if (tab.consoleEntries.length > MAX_BROWSER_CONSOLE_ENTRIES) {
      tab.consoleEntries.splice(0, tab.consoleEntries.length - MAX_BROWSER_CONSOLE_ENTRIES);
    }
    return true;
  }

  private handlePopupOpen(url: string): { action: "deny" } {
    if (isAllowedBrowserPopupUrl(url) && this.tabs.size < MAX_TABS) {
      const childTab = this.createTabWindow(url);
      this.activeTabId = childTab.id;
      void childTab.win?.loadURL(url).catch(() => undefined);
      this.emitState();
    }
    return { action: "deny" };
  }

  private attachGuestWebContents(tab: ManagedBrowserTab, wc: WebContents): void {
    configureBrowserPartitionSession();
    if (tab.guestWc === wc && !wc.isDestroyed()) {
      return;
    }
    tab.guestCleanup?.();
    tab.guestWc = wc;

    if (tab.win && !tab.win.isDestroyed()) {
      const pendingUrl = tab.url;
      tab.win.destroy();
      delete tab.win;
      const guestCurrent = wc.getURL() || "about:blank";
      if (pendingUrl && pendingUrl !== "about:blank" && guestCurrent !== pendingUrl) {
        void wc.loadURL(pendingUrl).catch(() => undefined);
      }
    }

    wc.setWindowOpenHandler(({ url }) => this.handlePopupOpen(url));

    const onStartLoad = () => {
      tab.loading = true;
      tab.snapshotId = `snap_${crypto.randomUUID().slice(0, 8)}`;
      this.emitState();
    };
    const onNavigate = () => {
      const nextUrl = wc.getURL() || tab.url;
      const prevBase = stripUrlFragment(tab.url);
      const nextBase = stripUrlFragment(nextUrl);
      if (prevBase && nextBase && prevBase !== nextBase) {
        tab.consoleEntries.length = 0;
      }
      tab.url = nextUrl;
      tab.title = wc.getTitle() || tab.title;
      tab.snapshotId = `snap_${crypto.randomUUID().slice(0, 8)}`;
      tab.annotations = [];
      delete tab.cursor;
      this.emitState();
    };
    const onNavigateInPage = () => {
      tab.url = wc.getURL() || tab.url;
      tab.title = wc.getTitle() || tab.title;
      this.emitState();
    };
    const onStopLoad = () => {
      tab.loading = false;
      tab.url = wc.getURL() || tab.url;
      tab.title = wc.getTitle() || tab.title;
      void this.refreshTabSnapshot(tab, { skipScreenshot: true }).then((s) => this.onUpdate?.(s));
    };
    const onConsole = (...args: unknown[]) => {
      const parsed = parseConsoleMessageEvent(args);
      const recorded = this.recordConsoleEntry(tab, parsed);
      if (recorded && parsed.level === "error") {
        this.emitState();
      }
    };
    const onFailLoad = (
      _event: unknown,
      errorCode: number,
      errorDescription: string,
      validatedURL: string,
      isMainFrame = true,
    ) => {
      if (shouldIgnoreFailedLoad(errorCode, isMainFrame)) return;
      tab.loading = false;
      const recorded = this.recordConsoleEntry(tab, {
        level: "error",
        message: `[load:${errorCode}] ${errorDescription || "Failed to load"} (${validatedURL || tab.url})`,
        sourceId: validatedURL || tab.url,
      });
      if (recorded) {
        this.emitState();
      }
    };
    const onDestroyed = () => {
      if (tab.guestWc === wc) {
        delete tab.guestWc;
        delete tab.guestCleanup;
      }
    };

    wc.on("did-start-loading", onStartLoad);
    wc.on("did-navigate", onNavigate);
    wc.on("did-navigate-in-page", onNavigateInPage);
    wc.on("did-stop-loading", onStopLoad);
    wc.on("console-message", onConsole as (...a: unknown[]) => void);
    wc.on("did-fail-load", onFailLoad);
    wc.once("destroyed", onDestroyed);

    tab.guestCleanup = () => {
      if (!wc.isDestroyed()) {
        wc.removeListener("did-start-loading", onStartLoad);
        wc.removeListener("did-navigate", onNavigate);
        wc.removeListener("did-navigate-in-page", onNavigateInPage);
        wc.removeListener("did-stop-loading", onStopLoad);
        wc.removeListener("console-message", onConsole as (...a: unknown[]) => void);
        wc.removeListener("did-fail-load", onFailLoad);
        try {
          if (wc.debugger.isAttached()) {
            wc.debugger.detach();
          }
        } catch {
          // Ignore detach race
        }
      }
      if (tab.guestWc === wc) {
        delete tab.guestWc;
      }
      delete tab.guestCleanup;
    };
  }

  private createTabWindow(initialUrl = "about:blank"): ManagedBrowserTab {
    configureBrowserPartitionSession();
    if (this.tabs.size >= MAX_TABS) {
      throw new Error(`Browser supports at most ${MAX_TABS} tabs.`);
    }

    const id = `btab_${this.nextTabSeq++}`;
    const dims = VIEWPORT_DIMENSIONS[this.viewport];
    const browserWin = new BrowserWindow({
      width: dims.width,
      height: dims.height,
      show: false,
      webPreferences: {
        partition: "persist:zenshi-browser",
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
      },
    });

    const tab: ManagedBrowserTab = {
      id,
      win: browserWin,
      url: initialUrl,
      title: initialUrl === "about:blank" ? "New Tab" : initialUrl,
      loading: false,
      snapshotId: `snap_${crypto.randomUUID().slice(0, 8)}`,
      elements: [],
      annotations: [],
      consoleEntries: [],
    };

    browserWin.webContents.setWindowOpenHandler(({ url }) => this.handlePopupOpen(url));

    browserWin.webContents.on("did-start-loading", () => {
      tab.loading = true;
      tab.snapshotId = `snap_${crypto.randomUUID().slice(0, 8)}`;
      this.emitState();
    });

    browserWin.webContents.on("did-navigate", () => {
      const nextUrl = browserWin.webContents.getURL() || tab.url;
      const prevBase = stripUrlFragment(tab.url);
      const nextBase = stripUrlFragment(nextUrl);
      if (prevBase && nextBase && prevBase !== nextBase) {
        tab.consoleEntries.length = 0;
      }
      tab.url = nextUrl;
      tab.snapshotId = `snap_${crypto.randomUUID().slice(0, 8)}`;
      tab.annotations = [];
      delete tab.cursor;
    });

    browserWin.webContents.on("did-stop-loading", () => {
      tab.loading = false;
      tab.url = browserWin.webContents.getURL() || tab.url;
      tab.title = browserWin.webContents.getTitle() || tab.title;
      void this.refreshTabSnapshot(tab).then((s) => this.onUpdate?.(s));
    });

    browserWin.webContents.on("did-fail-load", (_ev, errorCode, errorDescription, validatedURL, isMainFrame = true) => {
      if (shouldIgnoreFailedLoad(errorCode, isMainFrame)) return;
      tab.loading = false;
      const recorded = this.recordConsoleEntry(tab, {
        level: "error",
        message: `[load:${errorCode}] ${errorDescription || "Failed to load"} (${validatedURL || tab.url})`,
        sourceId: validatedURL || tab.url,
      });
      if (recorded) {
        this.emitState();
      }
    });

    browserWin.webContents.on("console-message", (...args: unknown[]) => {
      const parsed = parseConsoleMessageEvent(args);
      this.recordConsoleEntry(tab, parsed);
    });

    this.tabs.set(id, tab);
    this.activeTabId = id;
    return tab;
  }

  private async createCdpTab(initialUrl = "about:blank"): Promise<ManagedBrowserTab> {
    if (this.tabs.size >= MAX_TABS) {
      throw new Error(`Browser supports at most ${MAX_TABS} tabs.`);
    }
    const id = `btab_${this.nextTabSeq++}`;
    const dims = VIEWPORT_DIMENSIONS[this.viewport];
    const tab: ManagedBrowserTab = {
      id,
      url: initialUrl,
      title: initialUrl === "about:blank" ? "CDP Tab" : initialUrl,
      loading: false,
      snapshotId: `snap_${crypto.randomUUID().slice(0, 8)}`,
      elements: [],
      annotations: [],
      consoleEntries: [],
    };
    const sess = await this.cdpBridge.openTab(
      initialUrl,
      dims.width,
      dims.height,
      this.viewport === "mobile",
      () => {
        tab.snapshotId = `snap_${crypto.randomUUID().slice(0, 8)}`;
      },
    );
    tab.cdp = sess;
    tab.url = sess.url || initialUrl;
    tab.title = sess.title || tab.title;
    this.tabs.set(id, tab);
    this.activeTabId = id;
    return tab;
  }

  private async ensureActiveTabAsync(requestedTabId?: string): Promise<ManagedBrowserTab> {
    if (requestedTabId && this.tabs.has(requestedTabId)) {
      this.activeTabId = requestedTabId;
      return this.tabs.get(requestedTabId)!;
    }
    if (this.activeTabId && this.tabs.has(this.activeTabId)) {
      return this.tabs.get(this.activeTabId)!;
    }
    if (this.engine === "cdp") {
      return await this.createCdpTab();
    }
    return this.createTabWindow();
  }

  private emitState(): void {
    this.onUpdate?.(this.getState());
  }

  private resolveTargetElement(
    tab: ManagedBrowserTab,
    input: BrowserActionInput,
  ): BrowserInteractiveElement | undefined {
    if (input.snapshotId && input.snapshotId !== tab.snapshotId) {
      throw new Error(
        `Stale snapshotId "${input.snapshotId}" (current is "${tab.snapshotId}"). Call browser action='snapshot' to refresh page refs after navigation.`,
      );
    }
    if (input.ref) {
      const cleanRef = input.ref.startsWith("@") ? input.ref : `@${input.ref}`;
      const byRef = tab.elements.find((e) => e.ref.toLowerCase() === cleanRef.toLowerCase());
      if (!byRef) {
        throw new Error(`Unknown element ref "${input.ref}". Call snapshot to inspect current @eN handles.`);
      }
      return byRef;
    }
    if (typeof input.elementIndex === "number") {
      return tab.elements.find((e) => e.index === input.elementIndex);
    }
    return undefined;
  }

  private async refreshTabSnapshot(
    tab: ManagedBrowserTab,
    opts: { readonly skipScreenshot?: boolean } = {},
  ): Promise<BrowserSnapshotState> {
    const unpackDomInspect = (
      raw: unknown,
    ): { width?: number; height?: number; elements: BrowserInteractiveElement[] } => {
      if (Array.isArray(raw)) {
        return { elements: raw as BrowserInteractiveElement[] };
      }
      if (raw && typeof raw === "object") {
        const obj = raw as {
          width?: unknown;
          height?: unknown;
          elements?: unknown;
        };
        return {
          ...(typeof obj.width === "number" && obj.width > 0 ? { width: obj.width } : {}),
          ...(typeof obj.height === "number" && obj.height > 0 ? { height: obj.height } : {}),
          elements: Array.isArray(obj.elements)
            ? (obj.elements as BrowserInteractiveElement[])
            : [],
        };
      }
      return { elements: [] };
    };

    if (tab.cdp) {
      try {
        await tab.cdp.refreshMeta();
        tab.url = tab.cdp.url || tab.url;
        tab.title = tab.cdp.title || tab.title;
        if (tab.url !== "about:blank") {
          await tab.cdp
            .evaluate(`for (const n of document.querySelectorAll("[data-zenshi-overlay]")) n.remove();`)
            .catch(() => null);
          const rawInspect = await tab.cdp.evaluate<unknown>(DOM_INSPECT_SCRIPT);
          const parsed = unpackDomInspect(rawInspect);
          if (parsed.width) tab.measuredWidth = parsed.width;
          if (parsed.height) tab.measuredHeight = parsed.height;
          tab.elements = parsed.elements.map((el) => ({
            ...el,
            highRisk: HIGH_RISK_ACTIVATION_RE.test(el.label),
          }));
          await tab.cdp
            .evaluate(
              buildGuestWireframeOverlayScript({
                showField: this.showWireframes,
                elements: tab.elements,
                ...(tab.cursor ? { targetLock: tab.cursor } : {}),
                annotations: tab.annotations,
              }),
            )
            .catch(() => null);
          const shot = await tab.cdp.captureScreenshotDataUrl().catch(() => null);
          if (shot) {
            tab.screenshotDataUrl = shot;
          }
        }
      } catch {
        // Keep last good snapshot if CDP page is mid-navigation
      }
      return this.getState();
    }

    const wc = this.getTabWebContents(tab);
    if (!wc || wc.isDestroyed()) {
      return this.getState();
    }
    const isLiveGuest = Boolean(tab.guestWc && !tab.guestWc.isDestroyed());
    try {
      tab.url = wc.getURL() || tab.url;
      tab.title = wc.getTitle() || tab.title;
      if (tab.url !== "about:blank") {
        await wc
          .executeJavaScript(
            `for (const n of document.querySelectorAll("[data-zenshi-overlay]")) n.remove();`,
            true,
          )
          .catch(() => undefined);

        const rawInspect = await wc.executeJavaScript(DOM_INSPECT_SCRIPT, true);
        const parsed = unpackDomInspect(rawInspect);
        if (parsed.width) tab.measuredWidth = parsed.width;
        if (parsed.height) tab.measuredHeight = parsed.height;
        tab.elements = parsed.elements.map((el) => ({
          ...el,
          highRisk: HIGH_RISK_ACTIVATION_RE.test(el.label),
        }));

        // Paint Closed Shadow-DOM Wireframes when enabled or when burning annotations into a screenshot
        if (this.showWireframes || tab.annotations.length > 0 || !isLiveGuest) {
          await wc
            .executeJavaScript(
              buildGuestWireframeOverlayScript({
                showField: this.showWireframes,
                elements: tab.elements,
                ...(tab.cursor && !isLiveGuest ? { targetLock: tab.cursor } : {}),
                annotations: isLiveGuest && opts.skipScreenshot ? [] : tab.annotations,
              }),
              true,
            )
            .catch(() => undefined);
        }

        if (!opts.skipScreenshot || !isLiveGuest) {
          const image = await wc.capturePage();
          if (!image.isEmpty()) {
            tab.screenshotDataUrl = image.toDataURL();
          }
          // On a live interactive <webview>, remove burned-in annotation boxes after capture so React overlay owns live editing cleanly
          if (isLiveGuest && tab.annotations.length > 0 && !this.showWireframes) {
            await wc
              .executeJavaScript(
                `for (const n of document.querySelectorAll("[data-zenshi-overlay]")) n.remove();`,
                true,
              )
              .catch(() => undefined);
          }
        }
      }
    } catch {
      // Keep last good snapshot if page is mid-navigation
    }
    return this.getState();
  }

  async act(
    input: BrowserActionInput,
    options: { readonly fromAgent?: boolean } = {},
  ): Promise<BrowserSnapshotState> {
    if (options.fromAgent && this.userControl && input.action !== "snapshot") {
      throw new Error(
        "Browser is currently in Manual User Control mode. Ask the user to release manual takeover before acting.",
      );
    }

    if (input.action === "attachGuest") {
      if (this.engine === "cdp" || typeof input.guestWebContentsId !== "number") {
        return this.getState();
      }
      const wc = webContents.fromId(input.guestWebContentsId);
      if (!wc || wc.isDestroyed()) {
        return this.getState();
      }
      const targetTab =
        (input.tabId ? this.tabs.get(input.tabId) : undefined) ??
        (this.activeTabId ? this.tabs.get(this.activeTabId) : undefined) ??
        this.createGuestPlaceholderTab(wc.getURL() || "about:blank");
      this.activeTabId = targetTab.id;
      this.attachGuestWebContents(targetTab, wc);
      const guestUrl = wc.getURL();
      if (guestUrl && guestUrl !== "about:blank") {
        targetTab.url = guestUrl;
        targetTab.title = wc.getTitle() || targetTab.title;
      } else if (targetTab.url && targetTab.url !== "about:blank") {
        void wc.loadURL(targetTab.url).catch(() => undefined);
      }
      const next = await this.refreshTabSnapshot(targetTab, { skipScreenshot: true });
      this.onUpdate?.(next);
      return next;
    }

    if (input.action === "detachGuest") {
      const targetTab =
        (input.tabId ? this.tabs.get(input.tabId) : undefined) ??
        (this.activeTabId ? this.tabs.get(this.activeTabId) : undefined);
      targetTab?.guestCleanup?.();
      const next = this.getState();
      this.onUpdate?.(next);
      return next;
    }

    if (input.action === "setUserControl") {
      this.userControl = Boolean(input.userControl);
      const next = this.getState();
      this.onUpdate?.(next);
      return next;
    }

    if (input.action === "setWireframes") {
      this.showWireframes = Boolean(input.showWireframes);
      const tab = this.activeTabId ? this.tabs.get(this.activeTabId) : undefined;
      const next = tab
        ? await this.refreshTabSnapshot(tab, { skipScreenshot: Boolean(tab.guestWc) })
        : this.getState();
      this.onUpdate?.(next);
      return next;
    }

    if (input.action === "setEngine") {
      const nextEngine: BrowserEngineMode = input.engine === "cdp" ? "cdp" : "embedded";
      if (nextEngine !== this.engine || input.cdpEndpoint) {
        const currentUrl =
          (this.activeTabId ? this.tabs.get(this.activeTabId)?.url : undefined) ?? "about:blank";
        for (const t of this.tabs.values()) {
          t.guestCleanup?.();
          if (t.win && !t.win.isDestroyed()) t.win.destroy();
          if (t.cdp) void this.cdpBridge.closeTab(t.cdp.targetId);
        }
        this.tabs.clear();
        this.activeTabId = null;
        this.engine = nextEngine;
        if (nextEngine === "cdp") {
          await this.cdpBridge.ensureConnected(input.cdpEndpoint);
          if (currentUrl !== "about:blank") {
            const migrated = await this.createCdpTab(currentUrl);
            const snap = await this.refreshTabSnapshot(migrated);
            this.onUpdate?.(snap);
            return snap;
          }
        } else if (currentUrl !== "about:blank") {
          const migrated = this.createTabWindow(currentUrl);
          await Promise.race([
            migrated.win!.loadURL(currentUrl),
            new Promise<void>((r) => setTimeout(r, 6_000)),
          ]).catch(() => undefined);
          const snap = await this.refreshTabSnapshot(migrated);
          this.onUpdate?.(snap);
          return snap;
        }
      }
      const next = this.getState();
      this.onUpdate?.(next);
      return next;
    }

    if (input.action === "syncAnnotations") {
      const tab = await this.ensureActiveTabAsync(input.tabId);
      tab.annotations = input.annotations ? [...input.annotations] : [];
      const next = await this.refreshTabSnapshot(tab);
      this.onUpdate?.(next);
      return next;
    }

    if (input.action === "newTab") {
      const initialUrl = input.url ? normalizeBrowserTargetUrl(input.url) : "about:blank";
      if (this.engine === "cdp") {
        const created = await this.createCdpTab(initialUrl);
        const snap = await this.refreshTabSnapshot(created);
        this.onUpdate?.(snap);
        return snap;
      }
      const created = this.createTabWindow(initialUrl);
      if (created.url !== "about:blank" && created.win) {
        await Promise.race([
          created.win.loadURL(created.url),
          new Promise<void>((r) => setTimeout(r, 6_000)),
        ]).catch(() => undefined);
      }
      const snap = await this.refreshTabSnapshot(created);
      this.onUpdate?.(snap);
      return snap;
    }

    if (input.action === "switchTab" && input.tabId && this.tabs.has(input.tabId)) {
      this.activeTabId = input.tabId;
      const snap = await this.refreshTabSnapshot(this.tabs.get(input.tabId)!);
      this.onUpdate?.(snap);
      return snap;
    }

    if (input.action === "closeTab") {
      const targetId = input.tabId ?? this.activeTabId;
      if (targetId && this.tabs.has(targetId)) {
        const closing = this.tabs.get(targetId)!;
        closing.guestCleanup?.();
        if (closing.win && !closing.win.isDestroyed()) closing.win.destroy();
        if (closing.cdp) await this.cdpBridge.closeTab(closing.cdp.targetId);
        this.tabs.delete(targetId);
        const remaining = [...this.tabs.keys()];
        this.activeTabId = remaining[remaining.length - 1] ?? null;
      }
      const next = this.getState();
      this.onUpdate?.(next);
      return next;
    }

    if (input.action === "setViewport" && input.viewport) {
      this.viewport = input.viewport;
      const dims = VIEWPORT_DIMENSIONS[this.viewport];
      for (const t of this.tabs.values()) {
        if (t.win && !t.win.isDestroyed()) {
          t.win.setContentSize(dims.width, dims.height);
        }
        if (t.cdp) {
          await t.cdp.setViewport(dims.width, dims.height, this.viewport === "mobile");
        }
      }
      const active = this.activeTabId ? this.tabs.get(this.activeTabId) : undefined;
      const snap = active ? await this.refreshTabSnapshot(active) : this.getState();
      this.onUpdate?.(snap);
      return snap;
    }

    const tab = await this.ensureActiveTabAsync(input.tabId);
    const wc = this.getTabWebContents(tab);
    const evalJs = async <T>(js: string): Promise<T | null> => {
      if (tab.cdp) return await tab.cdp.evaluate<T>(js);
      if (wc && !wc.isDestroyed()) return (await wc.executeJavaScript(js, true)) as T;
      return null;
    };

    switch (input.action) {
      case "navigate": {
        if (!input.url) throw new Error("Action 'navigate' requires a target 'url'.");
        const normalized = normalizeBrowserTargetUrl(input.url);
        if (stripUrlFragment(tab.url) !== stripUrlFragment(normalized)) {
          tab.consoleEntries.length = 0;
        }
        tab.loading = true;
        tab.url = normalized;
        tab.annotations = [];
        delete tab.cursor;
        this.emitState();
        if (tab.cdp) {
          await tab.cdp.navigate(normalized).catch(() => undefined);
        } else if (wc) {
          await Promise.race([
            wc.loadURL(normalized),
            new Promise<void>((resolve) => setTimeout(resolve, 6_500)),
          ]).catch(() => undefined);
          await new Promise((r) => setTimeout(r, 120));
        }
        break;
      }

      case "back": {
        if (tab.cdp) {
          await tab.cdp.evaluate(`history.back()`);
          await new Promise((r) => setTimeout(r, 200));
        } else if (wc && wc.navigationHistory.canGoBack()) {
          wc.navigationHistory.goBack();
          await new Promise((r) => setTimeout(r, 200));
        }
        break;
      }

      case "forward": {
        if (tab.cdp) {
          await tab.cdp.evaluate(`history.forward()`);
          await new Promise((r) => setTimeout(r, 200));
        } else if (wc && wc.navigationHistory.canGoForward()) {
          wc.navigationHistory.goForward();
          await new Promise((r) => setTimeout(r, 200));
        }
        break;
      }

      case "reload": {
        tab.consoleEntries.length = 0;
        if (tab.cdp) {
          await tab.cdp.send("Page.reload", {}).catch(() => undefined);
          await new Promise((r) => setTimeout(r, 250));
        } else if (wc) {
          wc.reload();
          await new Promise((r) => setTimeout(r, 250));
        }
        break;
      }

      case "click": {
        const resolved = this.resolveTargetElement(tab, input);
        if (options.fromAgent && resolved?.highRisk && !input.allowHighRisk) {
          throw new Error(
            `High-risk action blocked on "${resolved.label}" (${resolved.ref}). Ask the user for explicit confirmation before activating transactional or destructive controls.`,
          );
        }

        let targetX = resolved?.x ?? input.x;
        let targetY = resolved?.y ?? input.y;
        let label = resolved?.label ?? input.selector ?? "coordinate";
        const targetRect = resolved
          ? {
              left: resolved.left,
              top: resolved.top,
              width: resolved.width,
              height: resolved.height,
            }
          : undefined;

        if (!resolved && input.selector) {
          const found = await evalJs<{
            x: number;
            y: number;
            left: number;
            top: number;
            width: number;
            height: number;
            label: string;
          }>(
            `(() => {
              const el = document.querySelector(${JSON.stringify(input.selector)});
              if (!el) return null;
              el.scrollIntoView({ block: "center", inline: "center" });
              const r = el.getBoundingClientRect();
              el.click();
              return {
                x: Math.round(r.left + r.width / 2),
                y: Math.round(r.top + r.height / 2),
                left: Math.round(r.left),
                top: Math.round(r.top),
                width: Math.round(r.width),
                height: Math.round(r.height),
                label: (el.textContent || "").trim().slice(0, 40)
              };
            })()`,
          );
          if (found) {
            tab.cursor = {
              x: found.x,
              y: found.y,
              kind: "click",
              label: found.label || input.selector,
              rect: {
                left: found.left,
                top: found.top,
                width: found.width,
                height: found.height,
              },
              timestamp: Date.now(),
            };
            await new Promise((r) => setTimeout(r, 180));
            break;
          }
        }

        if (typeof targetX === "number" && typeof targetY === "number") {
          const rx = Math.round(targetX);
          const ry = Math.round(targetY);
          if (tab.cdp) {
            await tab.cdp.dispatchClick(rx, ry);
          } else if (wc) {
            wc.sendInputEvent({ type: "mouseMove", x: rx, y: ry });
            wc.sendInputEvent({
              type: "mouseDown",
              x: rx,
              y: ry,
              button: "left",
              clickCount: 1,
            });
            wc.sendInputEvent({
              type: "mouseUp",
              x: rx,
              y: ry,
              button: "left",
              clickCount: 1,
            });
          }
          tab.cursor = {
            x: rx,
            y: ry,
            kind: "click",
            label,
            ...(resolved?.ref ? { ref: resolved.ref } : {}),
            ...(targetRect ? { rect: targetRect } : {}),
            timestamp: Date.now(),
          };
          await new Promise((r) => setTimeout(r, 180));
        }
        break;
      }

      case "fill": {
        const valueText = input.text ?? "";
        const resolved = this.resolveTargetElement(tab, input);
        const targetSelector = resolved?.selector ?? input.selector;

        if (targetSelector) {
          const coords = await evalJs<{
            x: number;
            y: number;
            left: number;
            top: number;
            width: number;
            height: number;
          }>(
            `(() => {
              const el = document.querySelector(${JSON.stringify(targetSelector)});
              if (!el) return null;
              el.scrollIntoView({ block: "center", inline: "center" });
              const r = el.getBoundingClientRect();
              el.focus();
              if ("value" in el) {
                const proto = Object.getPrototypeOf(el);
                const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
                if (setter) setter.call(el, ${JSON.stringify(valueText)});
                else el.value = ${JSON.stringify(valueText)};
                el.dispatchEvent(new Event("input", { bubbles: true }));
                el.dispatchEvent(new Event("change", { bubbles: true }));
              } else if (el.isContentEditable) {
                el.textContent = ${JSON.stringify(valueText)};
                el.dispatchEvent(new Event("input", { bubbles: true }));
              }
              return {
                x: Math.round(r.left + r.width / 2),
                y: Math.round(r.top + r.height / 2),
                left: Math.round(r.left),
                top: Math.round(r.top),
                width: Math.round(r.width),
                height: Math.round(r.height)
              };
            })()`,
          );

          if (coords) {
            tab.cursor = {
              x: coords.x,
              y: coords.y,
              kind: "fill",
              label: `${resolved?.label ?? targetSelector}: "${valueText.slice(0, 20)}"`,
              ...(resolved?.ref ? { ref: resolved.ref } : {}),
              rect: {
                left: coords.left,
                top: coords.top,
                width: coords.width,
                height: coords.height,
              },
              timestamp: Date.now(),
            };
            await new Promise((r) => setTimeout(r, 150));
          }
        }
        break;
      }

      case "press": {
        const keySpec = keyDescriptor(input.key ?? "Enter");
        if (tab.cdp) {
          await tab.cdp.dispatchKey(keySpec.keyCode);
        } else if (wc) {
          wc.sendInputEvent({ type: "keyDown", keyCode: keySpec.keyCode });
          wc.sendInputEvent({ type: "keyUp", keyCode: keySpec.keyCode });
        }
        await new Promise((r) => setTimeout(r, 140));
        break;
      }

      case "scroll": {
        const dy = typeof input.deltaY === "number" ? input.deltaY : 420;
        await evalJs(`window.scrollBy(0, ${dy});`);
        const dims = VIEWPORT_DIMENSIONS[this.viewport];
        tab.cursor = {
          x: Math.round(dims.width / 2),
          y: Math.round(dims.height / 2),
          kind: "scroll",
          label: `${dy > 0 ? "↓" : "↑"} ${Math.abs(dy)}px`,
          timestamp: Date.now(),
        };
        await new Promise((r) => setTimeout(r, 120));
        break;
      }

      case "snapshot":
      default:
        break;
    }

    tab.loading = false;
    const skipShot =
      !options.fromAgent &&
      input.action !== "snapshot" &&
      Boolean(tab.guestWc && !tab.guestWc.isDestroyed());
    const updated = await this.refreshTabSnapshot(tab, { skipScreenshot: skipShot });
    this.onUpdate?.(updated);
    return updated;
  }

  private getPickElementScript(x: number, y: number): string {
    return `(() => {
    const cssKeys = [
      "display", "position", "flex-direction", "justify-content", "align-items", "gap",
      "width", "height", "padding", "margin", "font-size", "font-weight", "line-height",
      "color", "background-color", "border", "border-radius", "box-shadow", "opacity", "z-index"
    ];
    const secretRe = /key|token|secret|password|auth|session|credential/i;
    const escCss = (v) => (window.CSS && window.CSS.escape) ? window.CSS.escape(v) : String(v).replace(/([^\\w-])/g, "\\\\$1");
    const buildCssPath = (el) => {
      const parts = [];
      let cur = el;
      while (cur && cur.nodeType === 1 && parts.length < 5) {
        const tag = cur.tagName.toLowerCase();
        if (cur.id && !secretRe.test(cur.id)) {
          parts.unshift("#" + escCss(cur.id));
          break;
        }
        const cls = (cur.getAttribute("class") || "").trim().split(/\\s+/).filter((c) => c && !secretRe.test(c)).slice(0, 2).map((c) => "." + escCss(c)).join("");
        let seg = tag + cls;
        const p = cur.parentElement;
        if (p) {
          const siblings = Array.from(p.children).filter((ch) => ch.tagName === cur.tagName);
          if (siblings.length > 1) seg += ":nth-of-type(" + (siblings.indexOf(cur) + 1) + ")";
        }
        parts.unshift(seg);
        cur = p;
        if (cur === document.body || cur === document.documentElement) break;
      }
      return parts.join(" > ");
    };
    const redactHtml = (el) => {
      try {
        const clone = el.cloneNode(true);
        const all = [clone, ...Array.from(clone.querySelectorAll("*"))];
        for (const n of all) {
          for (const attr of n.getAttributeNames()) {
            if (secretRe.test(attr)) n.setAttribute(attr, "[redacted]");
          }
          const t = n.tagName.toLowerCase();
          const tp = (n.getAttribute("type") || "").toLowerCase();
          if ((t === "input" && (tp === "password" || tp === "hidden")) || secretRe.test(n.getAttribute("name") || "") || secretRe.test(n.getAttribute("id") || "")) {
            if ("value" in n) n.value = "[redacted]";
            n.setAttribute("value", "[redacted]");
          }
        }
        const raw = clone.outerHTML || "";
        return raw.length > 480 ? raw.slice(0, 479) + "…" : raw;
      } catch { return ""; }
    };
    const readStyles = (el) => {
      const cs = window.getComputedStyle(el);
      const out = {};
      for (const k of cssKeys) {
        const v = cs.getPropertyValue(k).trim();
        if (!v || v === "normal" || v === "none" || v === "auto" || v === "0px" || v === "rgba(0, 0, 0, 0)") continue;
        out[k] = v.length > 72 ? v.slice(0, 71) + "…" : v;
      }
      return out;
    };
    let el = document.elementFromPoint(${Math.round(x)}, ${Math.round(y)});
    while (el && el.hasAttribute && el.hasAttribute("data-zenshi-overlay")) {
      el.style.pointerEvents = "none";
      el = document.elementFromPoint(${Math.round(x)}, ${Math.round(y)});
    }
    if (!el || el.nodeType !== 1) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return null;
    const rawLabel = el.getAttribute("aria-label") || el.getAttribute("alt") || el.getAttribute("placeholder") || el.getAttribute("title") || (el.textContent || "");
    const label = String(rawLabel).replace(/\\s+/g, " ").trim().slice(0, 64) || el.tagName.toLowerCase();
    return {
      index: 0,
      ref: "@dom",
      tag: el.tagName.toLowerCase(),
      ...(el.getAttribute("role") ? { role: el.getAttribute("role") } : {}),
      label,
      selector: buildCssPath(el),
      left: Math.round(rect.left),
      top: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      x: Math.round(rect.left + rect.width / 2),
      y: Math.round(rect.top + rect.height / 2),
      htmlSnippet: redactHtml(el),
      computedStyles: readStyles(el),
    };
  })()`;
  }

  async pickElementAt(
    x: number,
    y: number,
    tabId?: string,
  ): Promise<BrowserInteractiveElement | null> {
    const tab = (tabId ? this.tabs.get(tabId) : undefined) ?? (this.activeTabId ? this.tabs.get(this.activeTabId) : undefined);
    if (!tab) return null;
    const script = this.getPickElementScript(x, y);
    try {
      if (tab.cdp) {
        return (await tab.cdp.evaluate<BrowserInteractiveElement | null>(script)) ?? null;
      }
      const wc = this.getTabWebContents(tab);
      if (!wc || wc.isDestroyed()) return null;
      return ((await wc.executeJavaScript(script, true)) as BrowserInteractiveElement | null) ?? null;
    } catch {
      return null;
    }
  }

  dispose(): void {
    for (const tab of this.tabs.values()) {
      tab.guestCleanup?.();
      if (tab.win && !tab.win.isDestroyed()) {
        tab.win.destroy();
      }
    }
    this.tabs.clear();
    this.activeTabId = null;
    this.cdpBridge.dispose();
  }
}

export async function captureDesktopScreenPreviews(
  maxSources = 4,
): Promise<readonly DesktopScreenPreviewSource[]> {
  const capped = Math.max(1, Math.min(8, maxSources));
  const sources = await desktopCapturer.getSources({
    types: ["screen", "window"],
    thumbnailSize: { width: 960, height: 600 },
  });

  const out: DesktopScreenPreviewSource[] = [];
  for (const src of sources) {
    if (out.length >= capped) break;
    if (src.thumbnail.isEmpty()) continue;
    const size = src.thumbnail.getSize();
    out.push({
      id: src.id,
      name: src.name,
      kind: src.id.startsWith("screen:") ? "screen" : "window",
      width: size.width,
      height: size.height,
      dataUrl: src.thumbnail.toDataURL(),
    });
  }
  return out;
}
