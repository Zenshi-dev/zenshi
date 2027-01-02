import React, { useEffect, useRef } from "react";
import { GripVertical } from "lucide-react";
import { useI18n } from "../../lib/i18n.js";

// The slot stays in flow. Lift the mounted card itself so editors, focus and
// nested scroll positions survive without copying any form values.
export function RoutingOrderRow({ className = "", ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      data-routing-row
      className="data-[sort=dragging]:relative data-[sort=dragging]:rounded-xl data-[sort=dragging]:bg-[var(--zenshi-fill-subtle)] data-[sort=dragging]:outline-1 data-[sort=dragging]:-outline-offset-1 data-[sort=dragging]:outline-zenshi-border motion-safe:data-[sort=sorting]:transition-transform motion-safe:data-[sort=sorting]:duration-150 motion-safe:data-[sort=sorting]:ease-out"
    >
      <div
        {...props}
        className={`${className} data-[sort=dragging]:pointer-events-none data-[sort=dragging]:fixed data-[sort=dragging]:left-0 data-[sort=dragging]:top-0 data-[sort=dragging]:z-50 data-[sort=dragging]:bg-zenshi-card data-[sort=dragging]:shadow-[var(--zenshi-shadow-sm)] data-[sort=dragging]:[&_[data-routing-secret]]:[-webkit-text-security:disc]`}
      />
    </div>
  );
}

function edgeStep(y: number, viewport: DOMRect, list: DOMRect): number {
  const edge = Math.min(48, viewport.height / 4);
  if (y < viewport.top + edge && list.top < viewport.top) {
    return -Math.min(14, viewport.top - list.top, Math.ceil((viewport.top + edge - y) / 3));
  }
  if (y > viewport.bottom - edge && list.bottom > viewport.bottom) {
    return Math.min(14, list.bottom - viewport.bottom, Math.ceil((y - viewport.bottom + edge) / 3));
  }
  return 0;
}

export function beginRoutingDrag(
  handle: HTMLElement,
  start: PointerEvent,
  onMove: (to: number) => void,
  onEnd?: () => void,
): (() => void) | undefined {
  if (start.button !== 0 || !start.isPrimary) return;
  const control = (start.target as Element | null)?.closest(
    "button, input, select, textarea, label, a, summary, [role=button], [contenteditable], [tabindex]",
  );
  if (control && handle.contains(control) && !control.hasAttribute("data-routing-grip")) return;
  const source = handle.closest<HTMLElement>("[data-routing-row]");
  const list = source?.parentElement;
  const scroll = handle.closest<HTMLElement>("[data-routing-scroll]");
  const card = source?.firstElementChild as HTMLElement | null | undefined;
  if (!source || !list || !scroll || !card) return;
  const rows = Array.from(list.querySelectorAll<HTMLElement>(":scope > [data-routing-row]"));
  const from = rows.indexOf(source);
  if (from < 0 || rows.length < 2) return;

  const { pointerId, clientX, clientY } = start;
  start.preventDefault();
  handle.setPointerCapture(pointerId);
  const controller = new AbortController();
  const { signal } = controller;
  let x = clientX;
  let y = clientY;
  let frame = 0;
  let target = from;

  const lift = () => {
    // Compare against unshifted row midpoints, even mid-transition. The list
    // origin tracks both wheel scrolling and edge scrolling of nested lists.
    const listStart = list.getBoundingClientRect().top;
    const bounds = rows.map((row) => row.getBoundingClientRect());
    const slot = bounds[from]!;
    const rect = card.getBoundingClientRect();
    const gap = bounds[1]!.top - bounds[0]!.bottom;
    source.style.height = `${slot.height}px`;
    rows.forEach((row) => { row.dataset.sort = row === source ? "dragging" : "sorting"; });
    card.style.width = `${rect.width}px`;
    card.dataset.sort = "dragging";
    // A transformed settings dialog can establish its own fixed origin.
    const origin = card.getBoundingClientRect();
    const follow = () => {
      const left = rect.left - origin.left + x - clientX;
      const top = rect.top - origin.top + y - clientY;
      card.style.transform = `translate3d(${left}px, ${top}px, 0)`;
    };
    const position = (listTop: number) => {
      const pointer = y + listStart - listTop;
      let to = 0;
      for (const [i, row] of bounds.entries()) {
        if (i === from) continue;
        if (pointer < row.top + row.height / 2) break;
        to++;
      }
      if (target === to) return;
      target = to;
      const dest = bounds[to]!;
      source.style.top = `${to < from ? dest.top - slot.top : dest.bottom - slot.bottom}px`;
      const shift = (to < from ? 1 : -1) * (slot.height + gap);
      rows.forEach((row, i) => {
        if (i === from) return;
        row.style.transform = i >= Math.min(from, to) && i <= Math.max(from, to)
          ? `translateY(${shift}px)` : "";
      });
    };
    follow();
    return { follow, position };
  };
  let drag: ReturnType<typeof lift> | undefined;

  const cancel = () => {
    if (signal.aborted) return;
    controller.abort();
    cancelAnimationFrame(frame);
    if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
    if (drag) {
      delete card.dataset.sort;
      card.style.width = card.style.transform = "";
      source.style.top = source.style.height = "";
      for (const row of rows) {
        delete row.dataset.sort;
        row.style.transform = "";
      }
    }
    onEnd?.();
  };
  const paint = () => {
    frame = 0;
    if (!handle.isConnected || !drag) return cancel();
    const before = scroll.scrollTop;
    const box = list.getBoundingClientRect();
    const step = edgeStep(y, scroll.getBoundingClientRect(), box);
    if (step) scroll.scrollTop += step;
    const delta = scroll.scrollTop - before;
    drag.follow();
    drag.position(box.top - delta);
    if (delta) frame = requestAnimationFrame(paint);
  };
  const schedule = () => {
    if (drag && !frame) frame = requestAnimationFrame(paint);
  };
  window.addEventListener("scroll", schedule, { capture: true, signal });
  handle.addEventListener("pointermove", (event) => {
    if (event.pointerId !== pointerId) return;
    x = event.clientX;
    y = event.clientY;
    if (!handle.isConnected) return cancel();
    if (!drag && Math.hypot(x - clientX, y - clientY) < 4) return;
    drag ??= lift();
    schedule();
  }, { signal });
  handle.addEventListener("pointerup", (event) => {
    if (event.pointerId !== pointerId) return;
    y = event.clientY;
    if (!handle.isConnected) return cancel();
    drag?.position(list.getBoundingClientRect().top);
    cancel();
    if (drag && target !== from) onMove(target);
  }, { signal });
  const onCancel = (event: PointerEvent) => {
    if (event.pointerId === pointerId) cancel();
  };
  handle.addEventListener("pointercancel", onCancel, { signal });
  handle.addEventListener("lostpointercapture", onCancel, { signal });
  window.addEventListener("blur", cancel, { signal });
  window.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    cancel();
  }, { capture: true, signal });
  return cancel;
}

export function handleRoutingOrderKey(
  event: React.KeyboardEvent<HTMLButtonElement>,
  index: number,
  onMove: (to: number) => void,
) {
  if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
  event.preventDefault();
  event.stopPropagation();
  const handle = event.currentTarget;
  onMove(index + (event.key === "ArrowUp" ? -1 : 1));
  requestAnimationFrame(() => {
    if (!handle.isConnected) return;
    if (document.activeElement === document.body) handle.focus({ preventScroll: true });
    if (document.activeElement === handle) handle.scrollIntoView({ block: "nearest" });
  });
}

interface RoutingOrderHandleProps {
  readonly kind: "provider" | "provider-model" | "failover" | "pipeline";
  readonly enabled?: boolean;
  readonly children?: React.ReactNode;
  readonly name: string;
  readonly index: number;
  readonly onMove: (to: number) => void;
}

export function RoutingOrderHandle({
  kind, name, index, onMove, enabled = true, children,
}: RoutingOrderHandleProps) {
  const { t } = useI18n();
  const cancel = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => cancel.current?.(), [enabled]);
  const label = t("settings.models.reorder", { name });
  const layout = kind === "provider" ? "gap-3 px-4 py-3 @max-[31rem]/provider:gap-1 @max-[31rem]/provider:px-2.5"
    : kind === "failover" ? "gap-3 px-4 py-3" : "flex-wrap gap-2";
  return (
    <div
      className={`flex items-center justify-between ${layout} ${enabled ? "cursor-grab touch-none select-none active:cursor-grabbing" : ""}`}
      onPointerDown={(event) => {
        if (!enabled || cancel.current) return;
        cancel.current = beginRoutingDrag(event.currentTarget, event.nativeEvent, onMove, () => {
          cancel.current = undefined;
        });
      }}
    >
      {enabled ? (
        <button
          type="button"
          data-routing-grip
          data-testid={`${kind}-drag-handle`}
          title={label}
          aria-label={label}
          aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
          className="inline-flex h-7 w-6 shrink-0 cursor-grab touch-none select-none items-center justify-center rounded-md text-zenshi-muted outline-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg active:cursor-grabbing focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
          onKeyDown={(event) => handleRoutingOrderKey(event, index, onMove)}
        >
          <GripVertical className="h-4 w-4" aria-hidden="true" />
        </button>
      ) : null}
      {children}
    </div>
  );
}
