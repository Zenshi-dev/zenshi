import { useEffect, useState } from "react";

/**
 * Keeps a surface mounted for `exitMs` after `open` flips to false so a CSS exit animation
 * can play. `state` drives `data-state="open|closed"` selectors.
 */
export function usePresence(open: boolean, exitMs = 150): {
  readonly mounted: boolean;
  readonly state: "open" | "closed";
} {
  const [mounted, setMounted] = useState(open);

  useEffect(() => {
    if (open) {
      setMounted(true);
      return undefined;
    }
    const timer = setTimeout(() => setMounted(false), exitMs);
    return () => clearTimeout(timer);
  }, [open, exitMs]);

  return { mounted: open || mounted, state: open ? "open" : "closed" };
}
