import { ChevronRight } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";

export type SubmenuName = "split" | "copy" | "fork" | "plugins";
interface Point { x: number; y: number }
type Bounds = Pick<DOMRect, "left" | "right" | "top" | "bottom">;
const margin = 8;
const overlap = 4;

/** Prefer the trailing edge. Flip before clamping, retaining contact with the trigger. */
export function submenuPosition(row: Bounds, width: number, height: number, view: { width: number; height: number }) {
  const right = view.width - margin - row.right + overlap;
  const left = row.left - margin + overlap;
  const side = right >= width || right >= left ? "right" : "left";
  const x = side === "right" ? row.right - overlap : row.left - width + overlap;
  return {
    side,
    left: Math.max(margin, Math.min(x, view.width - width - margin)),
    top: Math.max(margin, Math.min(row.top, view.height - height - margin)),
  };
}

/** A diagonal path into the popup can cross adjacent triggers. */
export function movingIntoMenu(from: Point, to: Point, popup: Bounds): boolean {
  const edge = from.x >= popup.right ? popup.right : from.x <= popup.left ? popup.left : undefined;
  if (edge === undefined || edge === from.x) return false;
  const progress = (to.x - from.x) / (edge - from.x);
  if (progress <= 0 || progress > 1) return false;
  const y = from.y + (to.y - from.y) / progress;
  return y >= popup.top - margin && y <= popup.bottom + margin;
}

export function useMoreMenu(open: boolean, active: SubmenuName | null, setActive: (name: SubmenuName | null) => void,
  close: () => void) {
  const root = useRef<HTMLDivElement>(null);
  const last = useRef<Point | undefined>(undefined);
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancel = () => { clearTimeout(pending.current); pending.current = undefined; };
  useEffect(() => () => cancel(), [open, active]);
  useLayoutEffect(() => {
    const menu = root.current;
    const anchor = menu?.parentElement;
    if (!open || !menu || !anchor) return;
    const place = () => {
      const trigger = anchor.getBoundingClientRect();
      const width = menu.offsetWidth;
      const room = 176 + margin - overlap;
      const preferred = trigger.right - width;
      const min = preferred + width + room <= window.innerWidth ? margin : room;
      const left = Math.max(margin, Math.min(Math.max(min, preferred), window.innerWidth - width - margin));
      menu.style.left = `${left - trigger.left}px`;
      menu.style.maxHeight = `${Math.max(0, window.innerHeight - menu.getBoundingClientRect().top - margin)}px`;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(anchor);
    observer.observe(menu);
    window.addEventListener("resize", place);
    return () => { observer.disconnect(); window.removeEventListener("resize", place); };
  }, [open]);

  function point(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerType !== "mouse" || !(event.target instanceof Element)) return;
    const menu = root.current;
    if (!menu) return;
    cancel();
    if (event.target.closest("[data-submenu-popup]")) { last.current = undefined; return; }
    const button = event.target.closest<HTMLButtonElement>("button");
    if (!button) return;
    const name = button.dataset.submenu as SubmenuName | undefined;
    const position = { x: event.clientX, y: event.clientY };
    const popup = menu.querySelector<HTMLElement>("[data-submenu-popup]");
    if (active && name !== active && last.current && popup && movingIntoMenu(last.current, position, popup.getBoundingClientRect())) {
      pending.current = setTimeout(() => setActive(name ?? null), 250);
      return;
    }
    last.current = position;
    if ((name ?? null) !== active) setActive(name ?? null);
  }

  function key(event: KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || !(event.target instanceof HTMLElement)) return;
    const menu = root.current;
    if (!menu) return;
    const popup = event.target.closest<HTMLElement>("[data-submenu-popup]");
    if (event.key === "Escape" || (popup && event.key === "ArrowLeft")) {
      event.preventDefault();
      event.stopPropagation();
      cancel();
      if (active) {
        menu.querySelector<HTMLButtonElement>(`[data-submenu="${active}"]`)?.focus();
        setActive(null);
      } else {
        menu.parentElement?.querySelector("button")?.focus();
        close();
      }
      return;
    }
    if (event.target instanceof HTMLInputElement || !["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
    const items = Array.from((popup ?? menu).querySelectorAll<HTMLButtonElement>("button:not(:disabled)"))
      .filter((button) => button.closest("[role=menu]") === (popup ?? menu));
    if (!items.length) return;
    event.preventDefault();
    event.stopPropagation();
    cancel();
    if (!popup) setActive(null);
    const index = items.findIndex((button) => button === event.target);
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
      : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  }
  return { ref: root, onPointerMove: point, onKeyDown: key, onPointerDownCapture: cancel, onPointerLeave: cancel };
}

export function TitlebarSubmenu({ name, label, icon, open, onOpen, children }: {
  name: SubmenuName; label: string; icon: ReactNode; open: boolean; onOpen: () => void; children: ReactNode;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const focusChild = useRef(false);
  const first = () => panel.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
  const show = (keyboard: boolean) => {
    if (open) { if (keyboard) first(); return; }
    focusChild.current = keyboard;
    onOpen();
  };
  useLayoutEffect(() => {
    const button = trigger.current;
    const popup = panel.current;
    if (!open || !button || !popup) return;
    const place = () => {
      const position = submenuPosition(button.getBoundingClientRect(), popup.offsetWidth, popup.offsetHeight,
        { width: window.innerWidth, height: window.innerHeight });
      popup.style.left = `${position.left}px`;
      popup.style.top = `${position.top}px`;
      popup.dataset.side = position.side;
    };
    popup.showPopover();
    place();
    if (focusChild.current) first();
    focusChild.current = false;
    const observer = new ResizeObserver(place);
    observer.observe(popup);
    observer.observe(button);
    const parent = button.closest('[role="menu"]');
    parent?.addEventListener("scroll", place);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      parent?.removeEventListener("scroll", place);
      window.removeEventListener("resize", place);
      if (popup.isConnected && popup.matches(":popover-open")) popup.hidePopover();
    };
  }, [open]);
  return <div>
    <button type="button" role="menuitem" ref={trigger} data-submenu={name} aria-haspopup="menu"
      aria-expanded={open} aria-controls={open ? id : undefined} onClick={(e) => show(e.detail === 0)}
      onKeyDown={(e) => {
        if (e.key === "ArrowRight") { e.preventDefault(); e.stopPropagation(); show(true); }
      }}
      className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-zenshi-fg-secondary outline-none hover:bg-[var(--zenshi-hover)] aria-expanded:bg-[var(--zenshi-fill-muted)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--zenshi-focus-ring)]">
      <span className="inline-flex min-w-0 items-center gap-1.5">{icon}<span className="truncate">{label}</span></span>
      <ChevronRight className="h-4 w-4 shrink-0 text-zenshi-muted" aria-hidden="true" />
    </button>
    {open && <div ref={panel} role="menu" aria-label={label} id={id} popover="manual" data-submenu-popup={name}
      data-testid={`titlebar-${name}-submenu`}
      className={`zenshi-no-drag fixed inset-auto z-50 m-0 max-h-[calc(100dvh-16px)] max-w-[calc(100vw-16px)] flex-col gap-px overflow-y-auto overscroll-contain rounded-lg border border-zenshi-border-strong bg-zenshi-card p-1 text-xs text-zenshi-fg shadow-[var(--zenshi-shadow-md)] [&:popover-open]:flex ${name === "plugins" || name === "fork" ? "w-44" : "w-40"}`}>
      {children}
    </div>}
  </div>;
}
