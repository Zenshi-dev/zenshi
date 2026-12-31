import { useEffect, useLayoutEffect, useRef, useState } from "react";

interface TooltipState {
  readonly text: string;
  readonly keys: string | null;
  readonly anchorX: number;
  readonly anchorTop: number;
  readonly anchorBottom: number;
  readonly placement: "top" | "bottom";
  readonly warm: boolean;
}

const useIsoLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

const SHOW_DELAY_MS = 320;
const WARM_DELAY_MS = 35;
const WARM_COOLDOWN_MS = 420;
const KEYBINDING_TAIL =
  /\s*[（(]((?:Ctrl|Cmd|Alt|Shift)(?:\+[A-Za-z0-9,./=+-]+)+|[⌘⇧⌥⌃]+[A-Za-z0-9,./=+-⏎]+|[A-Z])[)）]\s*$/;

function splitKeybinding(raw: string): { readonly text: string; readonly keys: string | null } {
  const match = KEYBINDING_TAIL.exec(raw);
  if (!match) return { text: raw, keys: null };
  return { text: raw.slice(0, match.index).trim(), keys: match[1] ?? null };
}

function estimateTextPixelWidth(str: string): number {
  let width = 0;
  for (const ch of str) {
    width += ch.charCodeAt(0) > 0x02ff ? 13 : 7;
  }
  return width;
}

function findTooltipHost(start: EventTarget | null): HTMLElement | null {
  let node = start instanceof Element ? start : null;
  while (node && node !== document.body) {
    if (node instanceof HTMLElement) {
      if (node.hasAttribute("data-zenshi-tip") || node.hasAttribute("title")) return node;
    }
    node = node.parentElement;
  }
  return null;
}

/**
 * Replaces the delayed native `title` bubble with a glass tooltip (320ms intent delay, 35ms
 * warm handoff across sibling toolbar icons within 420ms, exact CJK-safe DOM measurement clamping,
 * dynamic `aria-label` refresh, and keycap rendering for trailing `(Ctrl+X)` hints).
 */
export function TooltipLayer() {
  const [tip, setTip] = useState<TooltipState | null>(null);
  const [clampedLeft, setClampedLeft] = useState<number | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hostRef = useRef<HTMLElement | null>(null);
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const lastShownAtRef = useRef<number>(0);

  useEffect(() => {
    const clearTimer = () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
    const hide = (markWarm = false) => {
      clearTimer();
      if (markWarm && hostRef.current) {
        lastShownAtRef.current = Date.now();
      }
      hostRef.current = null;
      setTip(null);
      setClampedLeft(null);
    };
    const liftTitle = (el: HTMLElement): string => {
      const native = el.getAttribute("title");
      if (native !== null) {
        el.setAttribute("data-zenshi-tip", native);
        el.removeAttribute("title");
        if (
          (!el.hasAttribute("aria-label") || el.getAttribute("data-zenshi-auto-aria") === "true") &&
          !el.textContent?.trim()
        ) {
          el.setAttribute("aria-label", native);
          el.setAttribute("data-zenshi-auto-aria", "true");
        }
      }
      return el.getAttribute("data-zenshi-tip") ?? "";
    };
    const show = (el: HTMLElement, warm: boolean) => {
      const raw = liftTitle(el);
      if (!raw.trim() || !el.isConnected) return;
      const rect = el.getBoundingClientRect();
      const { text, keys } = splitKeybinding(raw);
      const estHalfWidth = Math.min(
        170,
        Math.max(
          36,
          (estimateTextPixelWidth(text) + (keys ? keys.length * 7 + 22 : 0)) / 2 + 12,
        ),
      );
      const preferTop = rect.top > 56 && rect.bottom > window.innerHeight * 0.65;
      const placement: "top" | "bottom" = preferTop ? "top" : "bottom";
      const anchorX = Math.min(
        Math.max(estHalfWidth + 8, rect.left + rect.width / 2),
        Math.max(estHalfWidth + 8, window.innerWidth - estHalfWidth - 8),
      );
      lastShownAtRef.current = Date.now();
      setClampedLeft(null);
      setTip({
        text,
        keys,
        anchorX,
        anchorTop: rect.top,
        anchorBottom: rect.bottom,
        placement,
        warm,
      });
    };

    const onOver = (event: PointerEvent) => {
      const host = findTooltipHost(event.target);
      if (host === hostRef.current) return;
      const isWarm = Date.now() - lastShownAtRef.current <= WARM_COOLDOWN_MS;
      hide(false);
      if (!host) return;
      const text = liftTitle(host);
      if (!text.trim()) return;
      hostRef.current = host;
      timerRef.current = setTimeout(
        () => show(host, isWarm),
        isWarm ? WARM_DELAY_MS : SHOW_DELAY_MS,
      );
    };
    const onOut = (event: PointerEvent) => {
      const host = hostRef.current;
      if (!host) return;
      const to = event.relatedTarget;
      if (to instanceof Node && host.contains(to)) return;
      hide(true);
    };
    const onFocus = (event: FocusEvent) => {
      const host = findTooltipHost(event.target);
      if (
        !host ||
        !(event.target instanceof HTMLElement) ||
        !event.target.matches(":focus-visible")
      ) {
        return;
      }
      liftTitle(host);
      hostRef.current = host;
      show(host, true);
    };
    const dismissHard = () => hide(false);

    document.addEventListener("pointerover", onOver, true);
    document.addEventListener("pointerout", onOut, true);
    document.addEventListener("pointerdown", dismissHard, true);
    document.addEventListener("focusin", onFocus, true);
    document.addEventListener("focusout", dismissHard, true);
    document.addEventListener("keydown", dismissHard, true);
    document.addEventListener("scroll", dismissHard, { capture: true, passive: true });
    window.addEventListener("blur", dismissHard);
    return () => {
      document.removeEventListener("pointerover", onOver, true);
      document.removeEventListener("pointerout", onOut, true);
      document.removeEventListener("pointerdown", dismissHard, true);
      document.removeEventListener("focusin", onFocus, true);
      document.removeEventListener("focusout", dismissHard, true);
      document.removeEventListener("keydown", dismissHard, true);
      document.removeEventListener("scroll", dismissHard, true);
      window.removeEventListener("blur", dismissHard);
      clearTimer();
    };
  }, []);

  useIsoLayoutEffect(() => {
    if (!tip || !bubbleRef.current || typeof window === "undefined") return;
    const width = bubbleRef.current.getBoundingClientRect().width;
    if (width <= 0) return;
    const half = width / 2;
    const safeLeft = Math.min(
      Math.max(half + 8, tip.anchorX),
      Math.max(half + 8, window.innerWidth - half - 8),
    );
    setClampedLeft(safeLeft);
  }, [tip]);

  if (!tip) return null;
  const effectiveLeft = clampedLeft ?? tip.anchorX;
  const topPx = tip.placement === "bottom" ? tip.anchorBottom + 6 : tip.anchorTop - 6;

  return (
    <div
      ref={bubbleRef}
      role="tooltip"
      data-warm={tip.warm ? "true" : undefined}
      className="zenshi-tooltip pointer-events-none fixed z-[10000] flex max-w-80 items-center gap-2 px-2 py-1 text-xs"
      style={{
        left: `${Math.round(effectiveLeft)}px`,
        top: `${Math.round(topPx)}px`,
        transform: tip.placement === "bottom" ? "translateX(-50%)" : "translate(-50%, -100%)",
      }}
    >
      <span className="break-words">{tip.text}</span>
      {tip.keys ? <kbd className="zenshi-keycap">{tip.keys}</kbd> : null}
    </div>
  );
}
