import React, { useEffect, useRef } from "react";
import { GripVertical } from "lucide-react";
import { useI18n } from "../../lib/i18n.js";

export const routingRowFeedback = [
  "data-[sort=dragging]:opacity-50",
  "data-[sort=before]:shadow-[inset_0_3px_var(--zenshi-primary)]",
  "data-[sort=after]:shadow-[inset_0_-3px_var(--zenshi-primary)]",
].join(" ");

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
  handle: HTMLButtonElement,
  start: PointerEvent,
  onMove: (to: number) => void,
  onEnd?: () => void,
): (() => void) | undefined {
  if (start.button !== 0 || !start.isPrimary) return;
  const source = handle.closest<HTMLElement>("[data-routing-row]");
  const list = source?.parentElement;
  const scroll = handle.closest<HTMLElement>("[data-routing-scroll]");
  if (!source || !list || !scroll) return;
  const rows = Array.from(list.querySelectorAll<HTMLElement>(":scope > [data-routing-row]"));
  const from = rows.indexOf(source);
  if (from < 0 || rows.length < 2) return;

  const { pointerId, clientY } = start;
  handle.setPointerCapture(pointerId);
  const controller = new AbortController();
  const { signal } = controller;
  let y = clientY;
  let frame = 0;
  let dragging = false;
  let target = from;

  function markPosition() {
    // Compare against the other rows only, including variable-height expanded cards.
    let to = 0;
    for (const row of rows) {
      if (row === source) continue;
      const bounds = row.getBoundingClientRect();
      if (y < bounds.top + bounds.height / 2) break;
      to++;
    }
    if (to === target) return;
    if (target !== from) delete rows[target]!.dataset.sort;
    target = to;
    if (target !== from) rows[target]!.dataset.sort = target < from ? "before" : "after";
  }

  const cancel = () => {
    if (signal.aborted) return;
    controller.abort();
    cancelAnimationFrame(frame);
    if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
    delete source.dataset.sort;
    delete rows[target]!.dataset.sort;
    onEnd?.();
  };
  const paint = () => {
    frame = 0;
    if (!handle.isConnected) return cancel();
    const before = scroll.scrollTop;
    const step = edgeStep(y, scroll.getBoundingClientRect(), list.getBoundingClientRect());
    if (step) scroll.scrollTop += step;
    markPosition();
    if (scroll.scrollTop !== before) frame = requestAnimationFrame(paint);
  };
  handle.addEventListener("pointermove", (event) => {
    if (event.pointerId !== pointerId) return;
    y = event.clientY;
    if (!dragging && Math.abs(y - clientY) < 4) return;
    dragging = true;
    source.dataset.sort = "dragging";
    if (!frame) frame = requestAnimationFrame(paint);
  }, { signal });
  handle.addEventListener("pointerup", (event) => {
    if (event.pointerId !== pointerId) return;
    y = event.clientY;
    if (dragging) markPosition();
    cancel();
    if (dragging && handle.isConnected && target !== from) onMove(target);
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
  readonly kind: "provider" | "provider-model";
  readonly name: string;
  readonly index: number;
  readonly onMove: (to: number) => void;
}

export function RoutingOrderHandle({ kind, name, index, onMove }: RoutingOrderHandleProps) {
  const { t } = useI18n();
  const cancel = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => cancel.current?.(), []);
  const label = t("settings.models.reorder", { name });
  return (
    <button
      type="button"
      data-testid={`${kind}-drag-handle`}
      title={label}
      aria-label={label}
      aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
      className="inline-flex h-7 w-6 shrink-0 cursor-grab touch-none select-none items-center justify-center rounded-md text-zenshi-muted outline-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg active:cursor-grabbing focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return;
        // Keep any open editor focused while dragging past it.
        event.preventDefault();
        cancel.current?.();
        cancel.current = beginRoutingDrag(event.currentTarget, event.nativeEvent, onMove, () => {
          cancel.current = undefined;
        });
      }}
      onKeyDown={(event) => handleRoutingOrderKey(event, index, onMove)}
    >
      <GripVertical className="h-4 w-4" aria-hidden="true" />
    </button>
  );
}
