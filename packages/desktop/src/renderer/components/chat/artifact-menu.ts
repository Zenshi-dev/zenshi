const inset = 8;
const gap = 4;

/** Keep the popup in this conversation, including when the composer or a split pane resizes. */
export function mountArtifactMenu(
  trigger: HTMLButtonElement,
  menu: HTMLDivElement,
  initialFocus: "first" | "last",
  close: () => void,
) {
  const pane = trigger.closest<HTMLElement>("[data-chat-scroller]");
  const place = () => {
    const anchor = trigger.getBoundingClientRect();
    const bounds = pane?.getBoundingClientRect();
    const left = Math.max(0, bounds?.left ?? 0);
    const top = Math.max(0, bounds?.top ?? 0);
    const right = Math.min(window.innerWidth, bounds?.right ?? window.innerWidth);
    const bottom = Math.min(window.innerHeight, bounds?.bottom ?? window.innerHeight);
    if (anchor.bottom <= top || anchor.top >= bottom || anchor.right <= left || anchor.left >= right) {
      close();
      return;
    }

    const width = Math.max(0, right - left - 2 * inset);
    menu.style.minWidth = `${Math.min(176, width)}px`;
    menu.style.maxWidth = `${width}px`;
    const above = anchor.top - gap - top - inset;
    const below = bottom - inset - anchor.bottom - gap;
    // A previous placement may already have capped the box. Compare the full content plus borders.
    const height = menu.scrollHeight + menu.offsetHeight - menu.clientHeight;
    // With a tall composer, both sides can shrink to a single row. Use the full
    // height next to the trigger when the pane is wide enough for a side menu.
    const beside = anchor.left - gap - menu.offsetWidth;
    if (Math.max(above, below) < Math.min(height, 96) && beside >= left + inset) {
      const room = Math.max(0, bottom - top - 2 * inset);
      menu.style.left = `${beside}px`;
      menu.style.maxHeight = `${room}px`;
      menu.style.top = `${Math.max(top + inset, Math.min(anchor.top, bottom - inset - height))}px`;
      menu.style.bottom = "auto";
      menu.dataset.side = "left";
      return;
    }
    const up = below < height && above > below;
    menu.style.left = `${Math.max(left + inset, Math.min(anchor.right, right - inset) - menu.offsetWidth)}px`;
    menu.style.maxHeight = `${Math.max(0, up ? above : below)}px`;
    menu.style.top = up ? "auto" : `${anchor.bottom + gap}px`;
    menu.style.bottom = up ? `${window.innerHeight - anchor.top + gap}px` : "auto";
    menu.dataset.side = up ? "top" : "bottom";
  };

  const outside = (event: Event) => {
    const target = event.target as Node;
    if (!trigger.contains(target) && !menu.contains(target)) close();
  };
  const items = () => Array.from(menu.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)'));
  const keyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" || event.key === "Tab") {
      // Let Tab continue from the invoker in the normal document order.
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
      }
      trigger.focus({ preventScroll: true });
      close();
      return;
    }
    if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
    const buttons = items();
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;
    event.preventDefault();
    event.stopPropagation();
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
      : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  };

  menu.showPopover();
  place();
  items().at(initialFocus === "last" ? -1 : 0)?.focus();
  const observer = new ResizeObserver(place);
  observer.observe(trigger);
  observer.observe(menu);
  if (pane) observer.observe(pane);
  const controller = new AbortController();
  const { signal } = controller;
  pane?.addEventListener("scroll", place, { signal });
  window.addEventListener("resize", place, { signal });
  document.addEventListener("pointerdown", outside, { capture: true, signal });
  document.addEventListener("focusin", outside, { capture: true, signal });
  document.addEventListener("keydown", keyDown, { capture: true, signal });
  return () => {
    controller.abort();
    observer.disconnect();
    if (menu.isConnected && menu.matches(":popover-open")) menu.hidePopover();
  };
}
