import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  AlertTriangle,
  BoxSelect,
  Camera,
  Crosshair,
  ExternalLink,
  Globe,
  Hand,
  Laptop,
  Lock,
  Monitor,
  MousePointerClick,
  Play,
  Plus,
  RefreshCw,
  Scan,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Square,
  Tablet,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import {
  isLocalPreviewUrl,
  isMediaCodecError,
  stripUrlFragment,
} from "../../../shared/browser-policy.js";
import type {
  BrowserActionInput,
  BrowserAnnotationPin,
  BrowserInteractiveElement,
  BrowserSnapshotState,
  BrowserViewportPreset,
  ConversationAttachment,
  DesktopScreenPreviewSource,
  DetectedDevServerItem,
} from "../../../shared/contracts.js";
import type { ZenshiDesktopClient } from "../../lib/client.js";
import { useI18n } from "../../lib/i18n.js";

export interface BrowserAnnotationSubmission {
  readonly prompt: string;
  readonly attachments: readonly ConversationAttachment[];
}

export interface BrowserTabProps {
  readonly client: ZenshiDesktopClient;
  readonly browserState?: BrowserSnapshotState | null;
  readonly onBrowserStateChange?: (next: BrowserSnapshotState) => void;
  readonly onSubmitAnnotations?: (submission: BrowserAnnotationSubmission) => void;
}

type InspectorDrawerTab = "elements" | "console" | "screens";
type ViewportInteractMode = "browse" | "pick-element" | "drag-region";

interface NormalizedBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

interface ElectronWebviewElement extends HTMLElement {
  src: string;
  getWebContentsId?: () => number;
  getURL?: () => string;
}

const DEFAULT_BROWSER_STATE: BrowserSnapshotState = {
  url: "about:blank",
  title: "Isolated Browser",
  loading: false,
  canGoBack: false,
  canGoForward: false,
  viewport: "desktop",
  width: 1280,
  height: 800,
  showWireframes: false,
  tabs: [],
  elements: [],
  annotations: [],
  consoleEntries: [],
  userControl: false,
  updatedAt: 0,
};

function extractSubtreeKey(selector: string | undefined): string {
  if (!selector) return "unanchored-regions";
  const segments = selector
    .split(">")
    .map((s) => s.trim())
    .filter(Boolean);
  if (segments.length <= 1) return segments[0] ?? "root";
  return segments.slice(0, 2).join(" > ");
}

function formatSingleAnnotationBlock(pin: BrowserAnnotationPin): string {
  const targetLine =
    pin.mode === "element"
      ? `<${pin.tag ?? "element"}>${pin.label ? ` "${pin.label}"` : ""}${pin.ref ? ` (${pin.ref})` : ""} [${Math.round(pin.rect.width)}x${Math.round(pin.rect.height)}px]`
      : `Region (${Math.round(pin.rect.width)}x${Math.round(pin.rect.height)}px at ${Math.round(pin.rect.left)},${Math.round(pin.rect.top)})`;

  const styleEntries = pin.computedStyles ? Object.entries(pin.computedStyles) : [];
  const styleLine =
    styleEntries.length > 0
      ? `Styles: ${styleEntries.map(([k, v]) => `${k}: ${v}`).join("; ")}`
      : "";

  return [
    `Annotation #${pin.number}`,
    `Target: ${targetLine}`,
    pin.selector ? `Selector: ${pin.selector}` : "",
    pin.htmlSnippet ? `HTML: ${pin.htmlSnippet}` : "",
    styleLine,
    pin.note.trim() ? `Instruction: ${pin.note.trim()}` : "",
    `Visual mark #${pin.number} is highlighted with a blue wireframe box in the attached screenshot.`,
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Package visual blue-wireframe browser annotations into a structured,
 * DOM-grounded prompt with automatic disjoint DOM subtree grouping when 3+
 * annotations span multiple independent page regions.
 */
export function buildBrowserAnnotationPrompt(
  pins: readonly BrowserAnnotationPin[],
  pageUrl?: string,
): string {
  if (pins.length === 0) return "";
  const locationSuffix = pageUrl && pageUrl !== "about:blank" ? ` on ${pageUrl}` : "";

  if (pins.length < 3) {
    return [
      `Please address ${pins.length === 1 ? "this visual browser annotation" : `these ${pins.length} visual browser annotations`}${locationSuffix} with minimal, targeted code edits:`,
      "",
      ...pins.map(formatSingleAnnotationBlock),
    ].join("\n\n");
  }

  const groups = new Map<string, BrowserAnnotationPin[]>();
  for (const pin of pins) {
    const key = extractSubtreeKey(pin.selector);
    const bucket = groups.get(key);
    if (bucket) bucket.push(pin);
    else groups.set(key, [pin]);
  }

  if (groups.size < 2) {
    return [
      `Please address these ${pins.length} visual browser annotations${locationSuffix} in a single cohesive component update:`,
      "",
      ...pins.map(formatSingleAnnotationBlock),
    ].join("\n\n");
  }

  const groupEntries = [...groups.entries()];
  const sections = groupEntries.map(([subtree, items], idx) =>
    [
      `### Group ${idx + 1} — \`${subtree}\` (${items.length} annotation${items.length > 1 ? "s" : ""})`,
      ...items.map(formatSingleAnnotationBlock),
    ].join("\n\n"),
  );

  return [
    `Please address these ${pins.length} visual browser annotations${locationSuffix}.`,
    `They are pre-grouped into ${groupEntries.length} disjoint DOM subtrees so items inside the same subtree can be folded into one edit while separate groups can run in parallel without file collisions:`,
    "",
    ...sections,
  ].join("\n\n");
}

/**
 * Hit-test the smallest visible interactive element containing `(pageX, pageY)`.
 */
export function hitTestBrowserElement(
  elements: readonly BrowserInteractiveElement[],
  pageX: number,
  pageY: number,
): BrowserInteractiveElement | null {
  let best: BrowserInteractiveElement | null = null;
  let bestArea = Infinity;
  for (const el of elements) {
    const withinX = pageX >= el.left && pageX <= el.left + el.width;
    const withinY = pageY >= el.top && pageY <= el.top + el.height;
    if (!withinX || !withinY) continue;
    const area = el.width * el.height;
    if (area < bestArea) {
      bestArea = area;
      best = el;
    }
  }
  return best;
}

function toPctStyle(
  rect: NormalizedBox,
  pageW: number,
  pageH: number,
): {
  readonly left: string;
  readonly top: string;
  readonly width: string;
  readonly height: string;
} {
  const safeW = Math.max(1, pageW);
  const safeH = Math.max(1, pageH);
  return {
    left: `${Math.max(0, Math.min(100, (rect.left / safeW) * 100))}%`,
    top: `${Math.max(0, Math.min(100, (rect.top / safeH) * 100))}%`,
    width: `${Math.max(0.5, Math.min(100, (rect.width / safeW) * 100))}%`,
    height: `${Math.max(0.5, Math.min(100, (rect.height / safeH) * 100))}%`,
  };
}

function normalizeUserOmniboxInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^(localhost|127\.0\.0\.1)(:\d+)?(\/.*)?$/i.test(trimmed)) {
    return `http://${trimmed}`;
  }
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(trimmed) && !/\s/.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return `https://duckduckgo.com/?q=${encodeURIComponent(trimmed)}`;
}

/**
 * Smooth 2px loading bar attached to the bottom edge of the browser toolbar.
 */
function BrowserLoadingBar({ loading }: { readonly loading: boolean }): React.ReactElement | null {
  const [phase, setPhase] = useState<"idle" | "loading" | "completing">(
    loading ? "loading" : "idle",
  );
  const [progress, setProgress] = useState(loading ? 18 : 0);
  const prevLoadingRef = useRef(loading);

  useEffect(() => {
    if (loading !== prevLoadingRef.current) {
      prevLoadingRef.current = loading;
      if (loading) {
        setPhase("loading");
        setProgress(18);
      } else if (phase === "loading") {
        setPhase("completing");
        setProgress(100);
      }
    }
  }, [loading, phase]);

  useEffect(() => {
    if (phase === "loading") {
      let cur = 18;
      const timer = window.setInterval(() => {
        cur = Math.min(90, Math.round((cur + Math.max(1.5, (90 - cur) * 0.14)) * 10) / 10);
        if (cur >= 90) window.clearInterval(timer);
        setProgress(cur);
      }, 120);
      return () => window.clearInterval(timer);
    }
    if (phase === "completing") {
      const timer = window.setTimeout(() => {
        setPhase("idle");
        setProgress(0);
      }, 220);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [phase]);

  if (phase === "idle") return null;
  const isCompleting = phase === "completing";

  return (
    <div
      data-testid="builtin-browser-loading-bar"
      data-phase={phase}
      aria-hidden="true"
      className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 overflow-hidden"
    >
      <div
        data-testid="builtin-browser-loading-bar-fill"
        className={`h-full w-full origin-left bg-zenshi-primary transition-all duration-200 ease-out motion-reduce:transition-none ${
          isCompleting ? "opacity-0" : "opacity-100"
        }`}
        style={{ transform: `scaleX(${progress / 100})` }}
      />
    </div>
  );
}

export function BrowserTab({
  client,
  browserState: controlledState,
  onBrowserStateChange,
  onSubmitAnnotations,
}: BrowserTabProps) {
  const { t, locale } = useI18n();
  const isZh = locale.startsWith("zh");
  const [localState, setLocalState] = useState<BrowserSnapshotState>(
    controlledState ?? DEFAULT_BROWSER_STATE,
  );
  const [urlInput, setUrlInput] = useState(
    controlledState && controlledState.url !== "about:blank" ? controlledState.url : "",
  );
  const [urlFocused, setUrlFocused] = useState(false);
  const [interactMode, setInteractMode] = useState<ViewportInteractMode>("browse");
  const [hoveredElement, setHoveredElement] = useState<BrowserInteractiveElement | null>(null);
  const [dragStart, setDragStart] = useState<{ readonly x: number; readonly y: number } | null>(
    null,
  );
  const [dragBox, setDragBox] = useState<NormalizedBox | null>(null);
  const [draftPin, setDraftPin] = useState<Omit<BrowserAnnotationPin, "note"> | null>(null);
  const [draftNote, setDraftNote] = useState("");
  const [pins, setPins] = useState<readonly BrowserAnnotationPin[]>(
    controlledState?.annotations ?? [],
  );
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<InspectorDrawerTab>("elements");
  const [screenSources, setScreenSources] = useState<readonly DesktopScreenPreviewSource[]>([]);
  const [siteMenuOpen, setSiteMenuOpen] = useState(false);
  const [toolsMenuOpen, setToolsMenuOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [detectedServers, setDetectedServers] = useState<readonly DetectedDevServerItem[]>([]);
  const [detectingServers, setDetectingServers] = useState(false);
  const [togglingServerId, setTogglingServerId] = useState<string | null>(null);
  const [dismissedErrorCount, setDismissedErrorCount] = useState(0);
  const [dismissedCodecUrl, setDismissedCodecUrl] = useState<string | null>(null);
  const livePickSeqRef = useRef(0);

  const webviewRef = useRef<ElectronWebviewElement | null>(null);
  const readyWebviewElRef = useRef<ElectronWebviewElement | null>(null);
  const initialWebviewUrlRef = useRef<string>("");
  const siteMenuRef = useRef<HTMLDivElement | null>(null);
  const toolsMenuRef = useRef<HTMLDivElement | null>(null);

  const isElectronRuntime =
    typeof window !== "undefined" &&
    Boolean((window as unknown as { zenshiBridge?: unknown }).zenshiBridge);
  const useLiveWebview = isElectronRuntime && localState.engine !== "cdp";
  const hasActivePage = Boolean(localState.url && localState.url !== "about:blank");
  if (useLiveWebview && hasActivePage && !initialWebviewUrlRef.current) {
    initialWebviewUrlRef.current = localState.url;
  }

  const refreshDetectedServers = useCallback(async () => {
    setDetectingServers(true);
    try {
      const list = await client.invoke("browser.detectDevServers", {});
      setDetectedServers(list);
    } catch {
      // Ignore offline preview environments without dev-server RPC
    } finally {
      setDetectingServers(false);
    }
  }, [client]);

  useEffect(() => {
    if (!hasActivePage) {
      void refreshDetectedServers();
    }
  }, [hasActivePage, refreshDetectedServers]);

  const runAction = useCallback(
    async (params: BrowserActionInput): Promise<BrowserSnapshotState | null> => {
      setBusy(true);
      try {
        const updated = await client.invoke("browser.act", params);
        setLocalState(updated);
        onBrowserStateChange?.(updated);
        return updated;
      } catch {
        return null;
      } finally {
        setBusy(false);
      }
    },
    [client, onBrowserStateChange],
  );

  const handleToggleServer = useCallback(
    async (server: DetectedDevServerItem, action: "start" | "stop") => {
      setTogglingServerId(server.id);
      try {
        const res = await client.invoke("browser.toggleDevServer", {
          id: server.id,
          action,
        });
        setDetectedServers(res.servers);
        if (action === "start" && res.server && res.server.status === "running") {
          void runAction({ action: "navigate", url: res.server.url });
        }
      } catch {
        // Ignore start/stop errors in offline preview
      } finally {
        setTogglingServerId(null);
      }
    },
    [client, runAction],
  );

  const consoleErrors = useMemo(
    () => localState.consoleEntries.filter((e) => e.level === "error"),
    [localState.consoleEntries],
  );
  const isLocalPage = useMemo(
    () => isLocalPreviewUrl(localState.url),
    [localState.url],
  );
  const pageBaseUrl = useMemo(
    () => stripUrlFragment(localState.url),
    [localState.url],
  );
  const hasMediaCodecFault = useMemo(
    () =>
      !isLocalPage &&
      localState.engine !== "cdp" &&
      localState.consoleEntries.some(
        (e) => (e.level === "error" || e.level === "warn") && isMediaCodecError(e.message),
      ),
    [isLocalPage, localState.engine, localState.consoleEntries],
  );
  const unreadErrorCount = Math.max(0, consoleErrors.length - dismissedErrorCount);

  useEffect(() => {
    setDismissedErrorCount(0);
  }, [pageBaseUrl]);

  useEffect(() => {
    if (consoleErrors.length < dismissedErrorCount) {
      setDismissedErrorCount(0);
    }
  }, [consoleErrors.length, dismissedErrorCount]);

  const handleSendConsoleErrorsToChat = useCallback(() => {
    if (!onSubmitAnnotations || consoleErrors.length === 0) return;
    const summaryText = consoleErrors
      .slice(-12)
      .map((e, i) => `${i + 1}. ${e.message}`)
      .join("\n");
    onSubmitAnnotations({
      prompt: "",
      attachments: [
        {
          id: `att-browser-err-${Date.now().toString(36)}`,
          kind: "context",
          chipKind: "console-errors",
          name: isZh
            ? `控制台报错 (${consoleErrors.length})`
            : `Console Errors (${consoleErrors.length})`,
          mimeType: "text/plain",
          textContent: `Page: ${localState.url}\nConsole Errors:\n${summaryText}`,
          meta: { url: localState.url, errorCount: consoleErrors.length },
        },
      ],
    });
    setDismissedErrorCount(consoleErrors.length);
  }, [consoleErrors, isZh, localState.url, onSubmitAnnotations]);

  useEffect(() => {
    if (controlledState) {
      setLocalState(controlledState);
      if (!urlFocused) {
        setUrlInput(controlledState.url !== "about:blank" ? controlledState.url : "");
      }
      if (controlledState.annotations) {
        setPins(controlledState.annotations);
      }
    }
  }, [controlledState, urlFocused]);

  useEffect(() => {
    const unsub = client.on("browser:updated", (next) => {
      setLocalState(next);
      if (!urlFocused) {
        setUrlInput(next.url !== "about:blank" ? next.url : "");
      }
      if (next.annotations) {
        setPins(next.annotations);
      }
      onBrowserStateChange?.(next);
    });
    return unsub;
  }, [client, onBrowserStateChange, urlFocused]);

  useEffect(() => {
    if (!siteMenuOpen && !toolsMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (siteMenuOpen && !siteMenuRef.current?.contains(target)) {
        setSiteMenuOpen(false);
      }
      if (toolsMenuOpen && !toolsMenuRef.current?.contains(target)) {
        setToolsMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [siteMenuOpen, toolsMenuOpen]);

  // Bind real Electron <webview> guest WebContents to IsolatedBrowserController once dom-ready fires
  useEffect(() => {
    if (!useLiveWebview || !hasActivePage) {
      readyWebviewElRef.current = null;
      return;
    }
    const el = webviewRef.current;
    if (!el) return;

    const attachLiveGuest = () => {
      if (readyWebviewElRef.current !== el) return;
      let wcId: number | undefined;
      try {
        wcId = el.getWebContentsId?.();
      } catch {
        return;
      }
      if (typeof wcId === "number" && wcId > 0) {
        void client
          .invoke("browser.act", {
            action: "attachGuest",
            ...(localState.activeTabId ? { tabId: localState.activeTabId } : {}),
            guestWebContentsId: wcId,
          })
          .then((snap) => {
            setLocalState(snap);
            onBrowserStateChange?.(snap);
          })
          .catch(() => {});
      }
    };

    const handleDomReady = () => {
      readyWebviewElRef.current = el;
      attachLiveGuest();
    };

    el.addEventListener("dom-ready", handleDomReady);
    if (readyWebviewElRef.current === el) {
      attachLiveGuest();
    }
    return () => {
      el.removeEventListener("dom-ready", handleDomReady);
    };
  }, [
    client,
    hasActivePage,
    localState.activeTabId,
    onBrowserStateChange,
    useLiveWebview,
  ]);

  // Keep <webview> navigated when state URL changes before guest attach completed
  useEffect(() => {
    if (!useLiveWebview || !hasActivePage) {
      initialWebviewUrlRef.current = "";
      readyWebviewElRef.current = null;
      return;
    }
    const el = webviewRef.current;
    if (!el) return;
    let currentGuestUrl = el.getAttribute("src") || "";
    if (readyWebviewElRef.current === el) {
      try {
        currentGuestUrl = el.getURL?.() || currentGuestUrl;
      } catch {
        // Ignore pre-dom-ready Electron webview query
      }
    }
    if (!currentGuestUrl || currentGuestUrl === "about:blank") {
      initialWebviewUrlRef.current = localState.url;
      el.setAttribute("src", localState.url);
    }
  }, [hasActivePage, localState.url, useLiveWebview]);

  const navigateToUrl = useCallback(
    (rawTarget: string) => {
      const normalized = normalizeUserOmniboxInput(rawTarget);
      if (!normalized) return;
      setPins([]);
      setDraftPin(null);
      setInteractMode("browse");
      setUrlInput(normalized);
      if (!initialWebviewUrlRef.current) {
        initialWebviewUrlRef.current = normalized;
      }
      void runAction({ action: "navigate", url: normalized });
    },
    [runAction],
  );

  const handleNavigateSubmit = (ev: React.FormEvent): void => {
    ev.preventDefault();
    navigateToUrl(urlInput);
  };

  const toggleAnnotationMode = (nextMode: "pick-element" | "drag-region"): void => {
    setHoveredElement(null);
    setInteractMode((cur) => {
      const target = cur === nextMode ? "browse" : nextMode;
      if (target !== "browse" && hasActivePage) {
        // Refresh @e1..@eN DOM bounding boxes at the user's current live scroll offset
        void runAction({ action: "snapshot" });
      }
      return target;
    });
  };

  const mapPointerToPage = (
    ev: React.MouseEvent<HTMLDivElement> | React.PointerEvent<HTMLDivElement>,
  ): { readonly x: number; readonly y: number } | null => {
    const rect = ev.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const relX = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
    const relY = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height));
    return {
      x: Math.round(relX * Math.max(1, localState.width)),
      y: Math.round(relY * Math.max(1, localState.height)),
    };
  };

  const handlePointerMove = (ev: React.PointerEvent<HTMLDivElement>): void => {
    const pt = mapPointerToPage(ev);
    if (!pt) return;

    if (interactMode === "pick-element") {
      const localHit = hitTestBrowserElement(localState.elements, pt.x, pt.y);
      setHoveredElement(localHit);
      const seq = ++livePickSeqRef.current;
      void client
        .invoke("browser.pickElementAt", {
          x: pt.x,
          y: pt.y,
          ...(localState.activeTabId ? { tabId: localState.activeTabId } : {}),
        })
        .then((domHit) => {
          if (livePickSeqRef.current === seq && domHit) {
            setHoveredElement(domHit);
          }
        })
        .catch(() => {});
      return;
    }

    if (interactMode === "drag-region" && dragStart) {
      setDragBox({
        left: Math.min(dragStart.x, pt.x),
        top: Math.min(dragStart.y, pt.y),
        width: Math.abs(pt.x - dragStart.x),
        height: Math.abs(pt.y - dragStart.y),
      });
    }
  };

  const handlePointerDown = (ev: React.PointerEvent<HTMLDivElement>): void => {
    if (!hasActivePage) return;
    const pt = mapPointerToPage(ev);
    if (!pt) return;

    if (interactMode === "drag-region") {
      ev.preventDefault();
      ev.currentTarget.setPointerCapture(ev.pointerId);
      setDragStart(pt);
      setDragBox({ left: pt.x, top: pt.y, width: 0, height: 0 });
    }
  };

  const handlePointerUp = (ev: React.PointerEvent<HTMLDivElement>): void => {
    if (!hasActivePage) return;
    const pt = mapPointerToPage(ev);
    if (!pt) return;

    if (interactMode === "drag-region" && dragStart) {
      const box: NormalizedBox = {
        left: Math.min(dragStart.x, pt.x),
        top: Math.min(dragStart.y, pt.y),
        width: Math.abs(pt.x - dragStart.x),
        height: Math.abs(pt.y - dragStart.y),
      };
      setDragStart(null);
      setDragBox(null);
      if (box.width >= 10 && box.height >= 10) {
        setDraftPin({
          number: pins.length + 1,
          mode: "region",
          rect: box,
        });
        setDraftNote("");
      }
      return;
    }

    if (interactMode === "pick-element") {
      const applyPicked = (hit: BrowserInteractiveElement | null) => {
        if (!hit) return;
        setDraftPin({
          number: pins.length + 1,
          mode: "element",
          rect: { left: hit.left, top: hit.top, width: hit.width, height: hit.height },
          ref: hit.ref,
          tag: hit.tag,
          label: hit.label,
          selector: hit.selector,
          ...(hit.htmlSnippet ? { htmlSnippet: hit.htmlSnippet } : {}),
          ...(hit.computedStyles ? { computedStyles: hit.computedStyles } : {}),
        });
        setDraftNote("");
      };
      void client
        .invoke("browser.pickElementAt", {
          x: pt.x,
          y: pt.y,
          ...(localState.activeTabId ? { tabId: localState.activeTabId } : {}),
        })
        .catch(() => null)
        .then((liveHit) => {
          applyPicked(liveHit ?? hitTestBrowserElement(localState.elements, pt.x, pt.y));
        });
      return;
    }

    // Fallback click forwarding only when rendering static/CDP frame instead of live <webview>
    if (!useLiveWebview) {
      void runAction({ action: "click", x: pt.x, y: pt.y });
    }
  };

  const commitDraftPin = async (): Promise<readonly BrowserAnnotationPin[]> => {
    if (!draftPin) return pins;
    const created: BrowserAnnotationPin = {
      ...draftPin,
      note: draftNote.trim(),
    };
    const nextPins = [...pins, created];
    setPins(nextPins);
    setDraftPin(null);
    setDraftNote("");
    await runAction({ action: "syncAnnotations", annotations: nextPins });
    return nextPins;
  };

  const clearAllPins = async (): Promise<void> => {
    setPins([]);
    setDraftPin(null);
    setDraftNote("");
    await runAction({ action: "syncAnnotations", annotations: [] });
  };

  const handleSendPinsToChat = async (): Promise<void> => {
    const finalPins = draftPin ? await commitDraftPin() : pins;
    if (finalPins.length === 0 || !onSubmitAnnotations) return;

    const synced = await runAction({ action: "syncAnnotations", annotations: finalPins });
    const shotUrl = synced?.screenshotDataUrl ?? localState.screenshotDataUrl;
    const structuredXml = buildBrowserAnnotationPrompt(finalPins, localState.url);
    const firstPin = finalPins[0]!;
    const chipLabel =
      finalPins.length === 1
        ? `<${firstPin.tag ?? "region"}> ${firstPin.label ? firstPin.label.slice(0, 18) : firstPin.selector ?? ""}`.trim()
        : isZh
          ? `${finalPins.length} 处页面标注`
          : `${finalPins.length} page annotations`;

    const attachments: ConversationAttachment[] = [
      {
        id: `att-browser-ctx-${Date.now().toString(36)}`,
        kind: "context",
        chipKind: "browser-element",
        name: chipLabel,
        mimeType: "text/plain",
        textContent: structuredXml,
        meta: {
          url: localState.url,
          ...(firstPin.selector ? { selector: firstPin.selector } : {}),
          ...(firstPin.tag ? { tag: firstPin.tag } : {}),
        },
      },
      ...(shotUrl
        ? [
            {
              id: `att-browser-${Date.now().toString(36)}`,
              kind: "image" as const,
              chipKind: "image" as const,
              name: `browser-wireframes-${finalPins.length}.png`,
              mimeType: "image/png",
              previewDataUrl: shotUrl,
            },
          ]
        : []),
    ];

    onSubmitAnnotations({ prompt: "", attachments });
    setInteractMode("browse");
    await clearAllPins();
  };

  const handleQuickScreenshotToChat = async (): Promise<void> => {
    const snap = await runAction({ action: "snapshot" });
    const shotUrl = snap?.screenshotDataUrl ?? localState.screenshotDataUrl;
    if (!shotUrl || !onSubmitAnnotations) return;
    onSubmitAnnotations({
      prompt: "",
      attachments: [
        {
          id: `att-browser-shot-${Date.now().toString(36)}`,
          kind: "image",
          name: "browser-snapshot.png",
          mimeType: "image/png",
          previewDataUrl: shotUrl,
        },
      ],
    });
  };

  const handleCaptureDesktopScreens = async (): Promise<void> => {
    setBusy(true);
    setToolsMenuOpen(false);
    setInspectorOpen(true);
    setDrawerTab("screens");
    try {
      const res = await client.invoke("computer.capturePreview", { maxSources: 4 });
      setScreenSources(res.sources);
    } catch {
      setScreenSources([]);
    } finally {
      setBusy(false);
    }
  };

  const showWireframes = localState.showWireframes === true;
  const tabs = localState.tabs ?? [];
  const totalAnnotationCount = pins.length + (draftPin ? 1 : 0);
  const isSecureHttps = /^https:\/\//i.test(localState.url);
  const isAnnotating = interactMode !== "browse";
  const hasDragSelection = Boolean(dragBox && dragBox.width > 2 && dragBox.height > 2);

  const pointerPct = useMemo(() => {
    if (!localState.cursor || localState.width <= 0 || localState.height <= 0) return null;
    // Hide idle cursor marker after 12 seconds so it never obscures live browsing
    if (localState.cursor.timestamp && Date.now() - localState.cursor.timestamp > 12_000) {
      return null;
    }
    const xPct = Math.max(2, Math.min(96, (localState.cursor.x / localState.width) * 100));
    const yPct = Math.max(2, Math.min(96, (localState.cursor.y / localState.height) * 100));
    return {
      x: xPct,
      y: yPct,
      flipLeft: xPct > 62,
      seqKey: `${localState.cursor.timestamp}-${localState.cursor.x}-${localState.cursor.y}`,
    };
  }, [localState.cursor, localState.height, localState.width]);

  const viewportConstraintClass =
    localState.viewport === "mobile"
      ? "mx-auto max-w-96 border-x border-zenshi-border"
      : localState.viewport === "tablet"
        ? "mx-auto max-w-[768px] border-x border-zenshi-border"
        : "w-full";

  if (!initialWebviewUrlRef.current && hasActivePage) {
    initialWebviewUrlRef.current = localState.url;
  }

  return (
    <div
      className="flex h-full flex-col overflow-hidden bg-zenshi-bg text-zenshi-fg"
      data-testid="aux-browser-tab"
    >
      {/* Multi-Tab Strip (only rendered when 2+ tabs exist to keep single-tab surface ultra-clean) */}
      {tabs.length > 1 ? (
        <div className="flex items-center gap-1 overflow-x-auto border-b border-zenshi-border bg-[var(--zenshi-fill-subtle)] px-2 py-1">
          {tabs.map((tab) => {
            const isActive = tab.id === localState.activeTabId;
            return (
              <div
                key={tab.id}
                className={`inline-flex h-6 max-w-40 shrink-0 items-center gap-1 rounded-md border px-2 text-[11px] transition-colors duration-150 motion-reduce:transition-none ${
                  isActive
                    ? "border-zenshi-border-strong bg-zenshi-card font-medium text-zenshi-fg"
                    : "border-transparent text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                }`}
              >
                <button
                  type="button"
                  onClick={() => void runAction({ action: "switchTab", tabId: tab.id })}
                  className="truncate text-left"
                >
                  {tab.title || t("browser.newTab")}
                </button>
                <button
                  type="button"
                  onClick={() => void runAction({ action: "closeTab", tabId: tab.id })}
                  aria-label={`Close ${tab.title}`}
                  className="inline-flex h-4 w-4 items-center justify-center rounded-md text-zenshi-muted hover:text-zenshi-fg"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            );
          })}
          <button
            type="button"
            onClick={() => void runAction({ action: "newTab" })}
            aria-label={t("browser.newTab")}
            title={t("browser.newTab")}
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {/* Single-Row Unified Omnibox Chrome + 2px Smooth Loading Progress Bar */}
      <div className="relative flex items-center gap-1 border-b border-zenshi-border bg-zenshi-card px-2 py-1.5">
        <button
          type="button"
          data-testid="builtin-browser-back"
          disabled={localState.canGoBack === false || busy}
          onClick={() => void runAction({ action: "back" })}
          aria-label={isZh ? "后退" : "Back"}
          title={isZh ? "后退" : "Back"}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:pointer-events-none disabled:opacity-35 motion-reduce:transition-none"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          data-testid="builtin-browser-forward"
          disabled={localState.canGoForward === false || busy}
          onClick={() => void runAction({ action: "forward" })}
          aria-label={isZh ? "前进" : "Forward"}
          title={isZh ? "前进" : "Forward"}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:pointer-events-none disabled:opacity-35 motion-reduce:transition-none"
        >
          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          data-testid="builtin-browser-reload"
          disabled={!hasActivePage || busy}
          onClick={() => void runAction({ action: "reload" })}
          aria-label={isZh ? "刷新" : "Reload"}
          title={isZh ? "刷新" : "Reload"}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:pointer-events-none disabled:opacity-35 motion-reduce:transition-none"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${localState.loading ? "animate-spin" : ""}`}
            aria-hidden="true"
          />
        </button>

        {/* Unified Rounded Omnibox Pill */}
        <form
          onSubmit={handleNavigateSubmit}
          data-testid="browser-url-bar"
          className="flex min-w-0 flex-1 items-center gap-1"
        >
          <div
            data-testid="browser-omnibox-pill"
            className="relative flex h-7 min-w-0 flex-1 items-center gap-1 rounded-full border border-zenshi-border bg-[var(--zenshi-fill-subtle)] pl-1 pr-1 transition-colors duration-150 focus-within:border-zenshi-border-strong focus-within:bg-zenshi-bg motion-reduce:transition-none"
          >
            {/* Leading Security & Site Data Button */}
            <div ref={siteMenuRef} className="relative shrink-0">
              <button
                type="button"
                onClick={() => setSiteMenuOpen((v) => !v)}
                aria-label={isZh ? "站点信息与沙箱隔离" : "Site security & sandbox"}
                title={isZh ? "站点信息与清理数据" : "Site info & clear data"}
                className="inline-flex h-5 w-5 items-center justify-center rounded-full text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
              >
                {isSecureHttps ? (
                  <Lock className="h-3 w-3 text-zenshi-success" aria-hidden="true" />
                ) : (
                  <Globe className="h-3 w-3" aria-hidden="true" />
                )}
              </button>

              {siteMenuOpen ? (
                <div
                  role="dialog"
                  className="absolute top-full left-0 z-40 mt-1.5 w-60 space-y-2 rounded-xl border border-zenshi-border-strong bg-zenshi-card p-3 text-xs"
                  style={{ boxShadow: "var(--zenshi-shadow-md)" }}
                >
                  <div className="flex items-center gap-1.5 font-medium text-zenshi-fg">
                    <ShieldCheck className="h-3.5 w-3.5 text-zenshi-success" aria-hidden="true" />
                    <span>
                      {localState.engine === "cdp"
                        ? localState.cdpBrowserName ?? "System Chrome (CDP)"
                        : isZh
                          ? "独立沙箱会话"
                          : "Isolated Sandbox Session"}
                    </span>
                  </div>
                  <div className="truncate font-mono text-[11px] text-zenshi-muted">
                    {localState.engine === "cdp"
                      ? localState.cdpEndpoint ?? "CDP WebSocket"
                      : "persist:zenshi-browser"}
                  </div>
                  <div className="border-t border-zenshi-border pt-2">
                    <button
                      type="button"
                      onClick={() => {
                        setSiteMenuOpen(false);
                        void client
                          .invoke("browser.clearSession", {})
                          .then((next) => {
                            setLocalState(next);
                            setUrlInput("");
                            onBrowserStateChange?.(next);
                          })
                          .catch(() => {});
                      }}
                      className="inline-flex h-7 w-full items-center justify-center gap-1.5 rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 text-xs text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-danger"
                    >
                      <Trash2 className="h-3 w-3" aria-hidden="true" />
                      <span>{t("settings.clearSessionData")}</span>
                    </button>
                  </div>
                </div>
              ) : null}
            </div>

            {/* Omnibox URL / Search Input */}
            <input
              type="text"
              value={urlInput}
              onFocus={(e) => {
                setUrlFocused(true);
                e.currentTarget.select();
              }}
              onBlur={() => setUrlFocused(false)}
              onChange={(e) => setUrlInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setUrlInput(hasActivePage ? localState.url : "");
                  e.currentTarget.blur();
                }
              }}
              spellCheck={false}
              autoComplete="off"
              aria-label="URL"
              placeholder={
                isZh ? "输入 http://localhost:3000 或网址…" : "Enter http://localhost:3000 or URL…"
              }
              className="zenshi-bare-input h-full min-w-0 flex-1 bg-transparent px-1 font-mono text-xs text-zenshi-fg placeholder:font-sans placeholder:text-[var(--zenshi-placeholder)]"
            />

            {/* Inline Parked Annotation Capsule (`webview-url-bar-draft-capsule`) */}
            {totalAnnotationCount > 0 ? (
              <div
                data-testid="webview-url-bar-draft-capsule"
                className="inline-flex h-5 shrink-0 items-center rounded-full bg-zenshi-primary text-[11px] font-medium text-zenshi-primary-fg"
              >
                <button
                  type="button"
                  onClick={() => void handleSendPinsToChat()}
                  title={isZh ? "将蓝框标注发送至对话" : "Send wireframe annotations to chat"}
                  className="inline-flex h-full items-center gap-1 rounded-l-full pl-2 pr-1.5 hover:opacity-90"
                >
                  <Send className="h-2.5 w-2.5" aria-hidden="true" />
                  <span className="font-mono tabular-nums">{totalAnnotationCount}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void clearAllPins()}
                  aria-label={t("browser.clearPins")}
                  title={t("browser.clearPins")}
                  className="inline-flex h-full items-center justify-center rounded-r-full pr-1.5 pl-0.5 hover:opacity-85"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            ) : null}
          </div>
        </form>

        {/* Inline Trailing Browser Studio Tools (Element Pick / Marquee / Wireframe / Screenshot / External / More) */}
        <button
          type="button"
          disabled={!hasActivePage}
          aria-pressed={interactMode === "pick-element"}
          data-testid="browser-pick-element-btn"
          onClick={() => toggleAnnotationMode("pick-element")}
          title={t("browser.pickElement")}
          aria-label={t("browser.pickElement")}
          className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors duration-150 disabled:pointer-events-none disabled:opacity-35 motion-reduce:transition-none ${
            interactMode === "pick-element"
              ? "bg-zenshi-primary text-zenshi-primary-fg"
              : "text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
          }`}
        >
          <Crosshair className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        <button
          type="button"
          disabled={!hasActivePage}
          aria-pressed={interactMode === "drag-region"}
          data-testid="browser-drag-region-btn"
          onClick={() => toggleAnnotationMode("drag-region")}
          title={t("browser.dragRegion")}
          aria-label={t("browser.dragRegion")}
          className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors duration-150 disabled:pointer-events-none disabled:opacity-35 motion-reduce:transition-none ${
            interactMode === "drag-region"
              ? "bg-zenshi-primary text-zenshi-primary-fg"
              : "text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
          }`}
        >
          <BoxSelect className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        <button
          type="button"
          disabled={!hasActivePage}
          aria-pressed={showWireframes}
          data-testid="browser-wireframe-toggle"
          onClick={() =>
            void runAction({ action: "setWireframes", showWireframes: !showWireframes })
          }
          title={t("browser.wireframes")}
          aria-label={t("browser.wireframes")}
          className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors duration-150 disabled:pointer-events-none disabled:opacity-35 motion-reduce:transition-none ${
            showWireframes
              ? "bg-[var(--zenshi-fill-muted)] text-zenshi-fg"
              : "text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
          }`}
        >
          <Scan className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        {onSubmitAnnotations ? (
          <button
            type="button"
            disabled={!hasActivePage || busy}
            data-testid="webview-url-bar-screenshot"
            onClick={() => void handleQuickScreenshotToChat()}
            title={isZh ? "截图添加至对话" : "Capture screenshot to chat"}
            aria-label={isZh ? "截图添加至对话" : "Capture screenshot to chat"}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:pointer-events-none disabled:opacity-35 motion-reduce:transition-none"
          >
            <Camera className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        ) : null}

        <button
          type="button"
          disabled={!hasActivePage}
          data-testid="webview-url-bar-open-external"
          onClick={() => {
            if (hasActivePage) {
              void client.invoke("shell.openExternal", { url: localState.url });
            }
          }}
          title={isZh ? "在系统浏览器中打开" : "Open in external browser"}
          aria-label={isZh ? "在系统浏览器中打开" : "Open in external browser"}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:pointer-events-none disabled:opacity-35 motion-reduce:transition-none"
        >
          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        {/* Compact Studio Controls Menu (Viewport / CDP / Takeover / New Tab / Inspector Toggle) */}
        <div ref={toolsMenuRef} className="relative shrink-0">
          <button
            type="button"
            data-testid="browser-more-tools-btn"
            aria-expanded={toolsMenuOpen}
            onClick={() => setToolsMenuOpen((v) => !v)}
            title={isZh ? "视图与开发者工具" : "Viewport & DevTools"}
            aria-label={isZh ? "视图与开发者工具" : "Viewport & DevTools"}
            className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors duration-150 motion-reduce:transition-none ${
              toolsMenuOpen || inspectorOpen || localState.engine === "cdp" || localState.userControl
                ? "bg-[var(--zenshi-fill-muted)] text-zenshi-fg"
                : "text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          {toolsMenuOpen ? (
            <div
              role="menu"
              className="absolute top-full right-0 z-40 mt-1.5 w-56 space-y-2 rounded-xl border border-zenshi-border-strong bg-zenshi-card p-1.5 text-xs"
              style={{ boxShadow: "var(--zenshi-shadow-md)" }}
            >
              {/* Viewport Size Switcher */}
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-zenshi-muted">
                  {t("settings.defaultViewport")}
                </span>
                <div className="inline-flex items-center gap-0.5 rounded-md border border-zenshi-border bg-[var(--zenshi-fill-subtle)] p-0.5">
                  {(
                    [
                      { id: "desktop", Icon: Monitor, label: "Desktop" },
                      { id: "tablet", Icon: Tablet, label: "Tablet" },
                      { id: "mobile", Icon: Smartphone, label: "Mobile" },
                    ] as const
                  ).map(({ id, Icon, label }) => {
                    const active = localState.viewport === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        aria-label={label}
                        title={label}
                        onClick={() =>
                          void runAction({
                            action: "setViewport",
                            viewport: id as BrowserViewportPreset,
                          })
                        }
                        className={`inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors duration-150 motion-reduce:transition-none ${
                          active
                            ? "bg-zenshi-card text-zenshi-fg"
                            : "text-zenshi-muted hover:text-zenshi-fg"
                        }`}
                      >
                        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Engine Toggle (Embedded Live Webview vs System Chrome CDP) */}
              <button
                type="button"
                data-testid="browser-engine-toggle"
                onClick={() => {
                  setToolsMenuOpen(false);
                  void runAction({
                    action: "setEngine",
                    engine: localState.engine === "cdp" ? "embedded" : "cdp",
                  });
                }}
                className="flex h-7 w-full items-center justify-between rounded-md px-2 text-left text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
              >
                <span className="inline-flex items-center gap-2">
                  <Globe className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                  <span>{isZh ? "接管本机 Chrome (CDP)" : "System Chrome (CDP)"}</span>
                </span>
                <span className="font-mono text-[11px] text-zenshi-muted">
                  {localState.engine === "cdp" ? "ON" : "OFF"}
                </span>
              </button>

              {/* Manual User Takeover */}
              <button
                type="button"
                onClick={() => {
                  setToolsMenuOpen(false);
                  void runAction({
                    action: "setUserControl",
                    userControl: !localState.userControl,
                  });
                }}
                className="flex h-7 w-full items-center justify-between rounded-md px-2 text-left text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
              >
                <span className="inline-flex items-center gap-2">
                  <Hand className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                  <span>
                    {localState.userControl
                      ? t("browser.userControlOn")
                      : t("browser.userControlOff")}
                  </span>
                </span>
                {localState.userControl ? (
                  <span className="h-2 w-2 rounded-full bg-zenshi-warning" aria-hidden="true" />
                ) : null}
              </button>

              <div className="border-t border-zenshi-border pt-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setToolsMenuOpen(false);
                    void runAction({ action: "newTab" });
                  }}
                  className="flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                >
                  <Plus className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                  <span>{t("browser.newTab")}</span>
                </button>

                <button
                  type="button"
                  data-testid="browser-inspector-toggle"
                  onClick={() => {
                    setToolsMenuOpen(false);
                    setInspectorOpen((v) => !v);
                    if (!inspectorOpen && hasActivePage) {
                      void runAction({ action: "snapshot" });
                    }
                  }}
                  className="flex h-7 w-full items-center justify-between rounded-md px-2 text-left text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                >
                  <span className="inline-flex items-center gap-2">
                    <Terminal className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                    <span>{isZh ? "DOM 与控制台抽屉" : "DOM & Console Drawer"}</span>
                  </span>
                  <span className="font-mono text-[11px] text-zenshi-muted">
                    {inspectorOpen ? "ON" : "OFF"}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleCaptureDesktopScreens()}
                  className="flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                >
                  <Laptop className="h-3.5 w-3.5 text-zenshi-muted" aria-hidden="true" />
                  <span>{t("browser.desktopPreview")}</span>
                </button>
              </div>
            </div>
          ) : null}
        </div>

        <BrowserLoadingBar loading={localState.loading} />
      </div>

      {/* Proactive Console Error Banner (local developer previews only — public sites stay quiet inside console drawer) */}
      {hasActivePage && isLocalPage && unreadErrorCount > 0 ? (
        <div
          data-testid="browser-page-fault-banner"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-zenshi-border bg-[var(--zenshi-warning-soft)] px-3 py-1.5 text-xs"
        >
          <div className="flex min-w-0 items-center gap-2 text-zenshi-fg">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-zenshi-warning" aria-hidden="true" />
            <span className="truncate">
              {isZh
                ? `检测到 ${Math.min(99, unreadErrorCount)} 条控制台报错：${consoleErrors.at(-1)?.message ?? ""}`
                : `${Math.min(99, unreadErrorCount)} console error(s): ${consoleErrors.at(-1)?.message ?? ""}`}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {onSubmitAnnotations ? (
              <button
                type="button"
                onClick={handleSendConsoleErrorsToChat}
                className="inline-flex h-6 items-center rounded-md border border-zenshi-border bg-zenshi-card px-2 text-[11px] font-medium text-zenshi-fg hover:bg-[var(--zenshi-hover)]"
              >
                {isZh ? "发回修复" : "Fix in chat"}
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setDismissedErrorCount(consoleErrors.length)}
              aria-label={isZh ? "忽略" : "Dismiss"}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : null}

      {/* Compact Codec Fallback Bar (public video sites needing full system browser codecs / DRM) */}
      {hasActivePage && hasMediaCodecFault && dismissedCodecUrl !== pageBaseUrl ? (
        <div
          data-testid="browser-codec-fallback-bar"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-zenshi-border bg-zenshi-card px-3 py-1.5 text-xs"
        >
          <span className="truncate text-zenshi-muted">
            {isZh
              ? "当前视频编码受内置内核限制，可切换至本机浏览器完整播放"
              : "This media format is limited in the built-in kernel; open in your system browser for full playback."}
          </span>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() =>
                void client.invoke("shell.openExternal", { url: localState.url })
              }
              className="inline-flex h-6 items-center rounded-md border border-zenshi-border bg-zenshi-bg px-2 text-[11px] font-medium text-zenshi-fg outline-none hover:bg-[var(--zenshi-hover)] focus-visible:ring-1 focus-visible:ring-zenshi-primary/40"
            >
              {isZh ? "系统浏览器打开" : "Open externally"}
            </button>
            <button
              type="button"
              onClick={() =>
                void runAction({ action: "setEngine", engine: "cdp" })
              }
              className="inline-flex h-6 items-center rounded-md border border-zenshi-border bg-zenshi-bg px-2 text-[11px] font-medium text-zenshi-fg outline-none hover:bg-[var(--zenshi-hover)] focus-visible:ring-1 focus-visible:ring-zenshi-primary/40"
            >
              {isZh ? "切换 Chrome/Edge" : "Use Chrome/Edge"}
            </button>
            <button
              type="button"
              onClick={() => setDismissedCodecUrl(pageBaseUrl)}
              aria-label={isZh ? "忽略" : "Dismiss"}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zenshi-muted outline-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:ring-1 focus-visible:ring-zenshi-primary/40"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : null}

      {/* Compact Draft Annotation Note Strip (only visible right after clicking/dragging a blue box) */}
      {draftPin ? (
        <div className="flex items-center gap-1.5 border-b border-zenshi-border bg-zenshi-card px-2.5 py-1.5">
          <span className="inline-flex h-5 shrink-0 items-center rounded-md bg-zenshi-primary px-1.5 font-mono text-[11px] font-semibold text-zenshi-primary-fg">
            #{draftPin.number}
          </span>
          <input
            type="text"
            autoFocus
            value={draftNote}
            onChange={(e) => setDraftNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void commitDraftPin();
              } else if (e.key === "Escape") {
                setDraftPin(null);
              }
            }}
            aria-label={t("browser.annotateNotePlaceholder")}
            placeholder={t("browser.annotateNotePlaceholder")}
            className="h-7 min-w-0 flex-1 rounded-md border border-zenshi-border bg-zenshi-bg px-2 text-xs text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)]"
          />
          <button
            type="button"
            onClick={() => void commitDraftPin()}
            className="h-7 shrink-0 rounded-md bg-zenshi-primary px-2.5 text-xs font-medium text-zenshi-primary-fg"
          >
            {t("browser.addPin")}
          </button>
          {onSubmitAnnotations ? (
            <button
              type="button"
              onClick={() => void handleSendPinsToChat()}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-zenshi-border-strong bg-zenshi-bg px-2.5 text-xs font-medium text-zenshi-fg hover:bg-[var(--zenshi-hover)]"
            >
              <Send className="h-3 w-3" aria-hidden="true" />
              <span>{isZh ? "发送" : "Send"}</span>
            </button>
          ) : null}
        </div>
      ) : null}

      {/* Full-Height Live Interactive Web Surface + Selection-Blue Wireframes + Smooth Agent Pointer */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-zenshi-bg">
        {hasActivePage ? (
          <div className={`relative h-full min-h-0 flex-1 overflow-hidden ${viewportConstraintClass}`}>
            {useLiveWebview ? (
              React.createElement("webview", {
                ref: webviewRef,
                src: initialWebviewUrlRef.current || localState.url,
                partition: "persist:zenshi-browser",
                allowpopups: "true",
                "data-testid": "builtin-browser-live-webview",
                className: "h-full w-full border-0 bg-zenshi-card",
              })
            ) : localState.screenshotDataUrl ? (
              <img
                src={localState.screenshotDataUrl}
                alt={localState.title}
                draggable={false}
                className="h-full w-full bg-zenshi-card object-contain object-top"
              />
            ) : (
              <div className="flex h-full items-center justify-center text-xs text-zenshi-muted">
                {localState.url}
              </div>
            )}

            {/* Overlay Hit & Wireframe Plane (pointer-events-none in normal live browsing!) */}
            <div
              data-testid="builtin-browser-overlay-host"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerLeave={() => setHoveredElement(null)}
              className={`absolute inset-0 select-none overflow-hidden ${
                isAnnotating || !useLiveWebview
                  ? "pointer-events-auto cursor-crosshair"
                  : "pointer-events-none"
              }`}
            >
              {/* Live Hover Selection-Blue Element Wireframe Box */}
              {hoveredElement ? (
                <div
                  className="pointer-events-none absolute border-2 border-zenshi-primary bg-[var(--zenshi-accent-soft)]"
                  style={toPctStyle(hoveredElement, localState.width, localState.height)}
                  data-testid="browser-hover-wireframe"
                >
                  <span className="absolute -top-5 left-0 whitespace-nowrap bg-zenshi-primary px-1.5 py-0.5 font-mono text-[11px] font-semibold text-zenshi-primary-fg">
                    {hoveredElement.ref} · &lt;{hoveredElement.tag}&gt; {hoveredElement.width}×
                    {hoveredElement.height}
                  </span>
                </div>
              ) : null}

              {/* Live Freeform Dragged Selection-Blue Marquee Box */}
              {hasDragSelection && dragBox ? (
                <div
                  className="pointer-events-none absolute border-2 border-zenshi-primary bg-[var(--zenshi-accent-soft)]"
                  style={toPctStyle(dragBox, localState.width, localState.height)}
                  data-testid="browser-drag-wireframe"
                />
              ) : null}

              {/* Committed & Draft Numbered Selection-Blue Wireframe Pins */}
              {[...pins, ...(draftPin ? [{ ...draftPin, note: draftNote }] : [])].map((pin) => (
                <div
                  key={`overlay-pin-${pin.number}`}
                  className="pointer-events-none absolute border-2 border-zenshi-primary bg-[var(--zenshi-accent-soft)]"
                  style={toPctStyle(pin.rect, localState.width, localState.height)}
                >
                  <span className="absolute -top-5 left-0 max-w-48 truncate bg-zenshi-primary px-1.5 py-0.5 font-mono text-[11px] font-semibold text-zenshi-primary-fg">
                    #{pin.number}
                    {pin.note ? ` · ${pin.note}` : ""}
                  </span>
                </div>
              ))}

              {/* Smooth Animated Agent Pointer + Ripple Ring + Frosted Action Pill */}
              {pointerPct && localState.cursor ? (
                <div
                  className="zenshi-agent-pointer pointer-events-none absolute z-30"
                  style={{ left: `${pointerPct.x}%`, top: `${pointerPct.y}%` }}
                  data-testid="browser-virtual-pointer"
                >
                  <span
                    key={pointerPct.seqKey}
                    className="zenshi-agent-pointer-ring"
                    aria-hidden="true"
                  />
                  <svg
                    width="24"
                    height="24"
                    viewBox="0 0 24 24"
                    className="-ml-1 -mt-0.5 block overflow-visible"
                    aria-hidden="true"
                  >
                    <path
                      className="zenshi-agent-pointer-arrow"
                      d="M4.2 2.6L19.4 10.7C20.2 11.1 20.1 12.3 19.2 12.6L12.7 14.5L9.7 20.6C9.3 21.4 8.1 21.3 7.8 20.4L3.1 3.9C2.9 3.0 3.5 2.2 4.2 2.6Z"
                    />
                  </svg>
                  <div
                    className={`zenshi-agent-pointer-pill absolute top-3.5 inline-flex h-5 max-w-56 items-center truncate rounded-full px-2.5 font-mono text-[11px] font-medium ${
                      pointerPct.flipLeft ? "right-5" : "left-5"
                    }`}
                  >
                    {localState.cursor.ref ? `${localState.cursor.ref} · ` : ""}
                    {localState.cursor.kind}: {localState.cursor.label}
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        ) : (
          /* Zero-Bloat Preview Start Page (`url === "about:blank"`) */
          <div
            data-testid="builtin-browser-placeholder"
            className="flex flex-1 flex-col items-center justify-center px-6 text-center"
          >
            {detectedServers.length > 0 ? (
              <div className="w-full max-w-sm space-y-3 text-left">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-zenshi-muted">
                    {detectedServers.some((s) => s.status === "running")
                      ? isZh
                        ? "打开服务预览应用，或在上方输入地址。"
                        : "Open a server to preview your app, or enter a URL."
                      : isZh
                        ? "启动服务预览应用，或在上方输入地址。"
                        : "Run a server to preview your app, or enter a URL."}
                  </span>
                  <button
                    type="button"
                    disabled={detectingServers}
                    onClick={() => void refreshDetectedServers()}
                    aria-label={isZh ? "重新检测" : "Refresh servers"}
                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:opacity-40"
                  >
                    <RefreshCw className={`h-3 w-3 ${detectingServers ? "animate-spin" : ""}`} aria-hidden="true" />
                  </button>
                </div>

                <ul className="space-y-1.5" data-testid="detected-dev-servers-list">
                  {detectedServers.slice(0, 5).map((srv) => {
                    const isRunning = srv.status === "running";
                    const isStarting = srv.status === "starting" || togglingServerId === srv.id;
                    return (
                      <li
                        key={srv.id}
                        className="flex items-center justify-between gap-2 rounded-xl border border-zenshi-border bg-zenshi-card px-3 py-2"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            if (isRunning) {
                              navigateToUrl(srv.url);
                            } else if (srv.source !== "listening-port") {
                              void handleToggleServer(srv, "start");
                            }
                          }}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        >
                          <span
                            className={`h-2 w-2 shrink-0 rounded-full ${
                              isRunning
                                ? "bg-zenshi-success"
                                : isStarting
                                  ? "bg-zenshi-warning"
                                  : "bg-zenshi-border-strong"
                            }`}
                          />
                          <span className="truncate text-xs font-medium text-zenshi-fg">
                            {srv.name}
                          </span>
                          <span className="shrink-0 font-mono text-[11px] tabular-nums text-zenshi-muted">
                            :{srv.port}
                          </span>
                        </button>

                        {srv.source !== "listening-port" ? (
                          <button
                            type="button"
                            disabled={togglingServerId === srv.id}
                            aria-label={isRunning ? `Stop ${srv.name}` : `Run ${srv.name}`}
                            onClick={() =>
                              void handleToggleServer(srv, isRunning ? "stop" : "start")
                            }
                            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-zenshi-border text-zenshi-fg-secondary transition-colors hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:opacity-40"
                          >
                            {isRunning ? (
                              <Square className="h-3 w-3" aria-hidden="true" />
                            ) : (
                              <Play className="h-3 w-3" aria-hidden="true" />
                            )}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => navigateToUrl(srv.url)}
                            className="inline-flex h-7 items-center rounded-md px-2 text-[11px] font-medium text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                          >
                            {isZh ? "打开" : "Open"}
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="text-sm font-medium text-zenshi-fg">
                  {isZh ? "要预览您的应用吗？" : "Preview your app instead?"}
                </div>
                <button
                  type="button"
                  disabled={detectingServers}
                  data-testid="detect-dev-server-btn"
                  onClick={() => void refreshDetectedServers()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zenshi-border bg-zenshi-card px-3 text-xs font-medium text-zenshi-fg transition-colors hover:bg-[var(--zenshi-hover)] disabled:opacity-45"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${detectingServers ? "animate-spin" : ""}`} aria-hidden="true" />
                  <span>{isZh ? "检测开发服务器" : "Detect dev server"}</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Collapsible On-Demand DevTools Drawer (@eN Elements / Console / Desktop Screens) */}
      {inspectorOpen ? (
        <div className="flex h-44 shrink-0 flex-col overflow-hidden border-t border-zenshi-border bg-zenshi-card">
          <div className="flex items-center justify-between gap-2 border-b border-zenshi-border px-2.5 py-1">
            <div className="inline-flex items-center gap-0.5 rounded-md border border-zenshi-border bg-[var(--zenshi-fill-subtle)] p-0.5">
              {(
                [
                  {
                    id: "elements",
                    icon: MousePointerClick,
                    label: `${t("browser.elements")} (${localState.elements.length})`,
                  },
                  {
                    id: "console",
                    icon: Terminal,
                    label: `${t("browser.console")} (${localState.consoleEntries.length})`,
                  },
                  {
                    id: "screens",
                    icon: Laptop,
                    label: `${t("browser.desktopPreview")} (${screenSources.length})`,
                  },
                ] as const
              ).map((item) => {
                const Icon = item.icon;
                const active = drawerTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setDrawerTab(item.id)}
                    className={`inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] transition-colors duration-150 motion-reduce:transition-none ${
                      active
                        ? "bg-zenshi-card font-medium text-zenshi-fg"
                        : "text-zenshi-muted hover:text-zenshi-fg"
                    }`}
                  >
                    <Icon className="h-3 w-3" aria-hidden="true" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={!hasActivePage || busy}
                onClick={() => void runAction({ action: "snapshot" })}
                className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:opacity-35"
              >
                <RefreshCw className="h-3 w-3" aria-hidden="true" />
                <span>{isZh ? "刷新节点" : "Sync DOM"}</span>
              </button>
              <button
                type="button"
                onClick={() => setInspectorOpen(false)}
                aria-label={t("common.cancel")}
                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto px-3 py-1.5">
            {drawerTab === "elements" ? (
              localState.elements.length === 0 ? (
                <p className="py-2 text-xs text-zenshi-muted">{t("browser.noElements")}</p>
              ) : (
                <div className="divide-y divide-zenshi-border">
                  {localState.elements.map((el) => (
                    <button
                      key={el.ref}
                      type="button"
                      onMouseEnter={() => setHoveredElement(el)}
                      onMouseLeave={() => setHoveredElement(null)}
                      onClick={() => void runAction({ action: "click", ref: el.ref })}
                      className="flex w-full items-center justify-between gap-2 py-1.5 text-left text-xs transition-colors duration-150 hover:bg-[var(--zenshi-hover)] motion-reduce:transition-none"
                    >
                      <span className="truncate">
                        <span className="rounded-md bg-[var(--zenshi-fill-muted)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-zenshi-fg">
                          {el.ref}
                        </span>{" "}
                        <span className="font-mono text-[11px] text-zenshi-muted">
                          &lt;{el.tag}&gt;
                        </span>{" "}
                        <span className="text-zenshi-fg">{el.label}</span>
                        {el.highRisk ? (
                          <span className="ml-1 rounded-md bg-[var(--zenshi-warning-soft)] px-1 font-mono text-[11px] text-zenshi-warning">
                            {t("browser.highRisk")}
                          </span>
                        ) : null}
                      </span>
                      <span className="shrink-0 font-mono text-[11px] tabular-nums text-zenshi-muted">
                        {el.width}×{el.height}
                      </span>
                    </button>
                  ))}
                </div>
              )
            ) : drawerTab === "console" ? (
              localState.consoleEntries.length === 0 ? (
                <p className="py-2 text-xs text-zenshi-muted">{t("browser.noOutput")}</p>
              ) : (
                <div className="space-y-1 font-mono text-[11px]">
                  {localState.consoleEntries.map((entry, idx) => (
                    <div
                      key={idx}
                      className="truncate"
                      style={{
                        color:
                          entry.level === "error"
                            ? "var(--zenshi-danger)"
                            : entry.level === "warn"
                              ? "var(--zenshi-warning)"
                              : "var(--zenshi-fg-secondary)",
                      }}
                    >
                      [{entry.level}] {entry.message}
                    </div>
                  ))}
                </div>
              )
            ) : screenSources.length === 0 ? (
              <p className="py-2 text-xs text-zenshi-muted">{t("browser.noCaptures")}</p>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                {screenSources.map((src) => (
                  <div
                    key={src.id}
                    className="overflow-hidden rounded-md border border-zenshi-border bg-zenshi-bg"
                  >
                    <img src={src.dataUrl} alt={src.name} className="h-20 w-full object-cover" />
                    <div className="truncate px-2 py-1 text-[11px] text-zenshi-fg-secondary">
                      {src.name}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
