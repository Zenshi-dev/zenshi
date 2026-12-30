import React, {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";

const useIsoLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

export interface StudioSelectOption<T extends string> {
  readonly value: T;
  readonly label: string;
}

export interface StudioSelectProps<T extends string> {
  readonly id?: string;
  readonly testId?: string;
  readonly ariaLabel?: string;
  readonly value: T;
  readonly options: readonly StudioSelectOption<T>[];
  readonly onChange: (next: T) => void;
  readonly className?: string;
  readonly align?: "left" | "right";
  readonly mono?: boolean;
  readonly disabled?: boolean;
}

interface FloatingPosition {
  readonly placement: "bottom" | "top";
  readonly top?: number;
  readonly bottom?: number;
  readonly left?: number;
  readonly right?: number;
  readonly minWidth: number;
  readonly maxHeight: number;
}

export function StudioSelect<T extends string>({
  id,
  testId,
  ariaLabel,
  value,
  options,
  onChange,
  className = "",
  align = "right",
  mono = false,
  disabled = false,
}: StudioSelectProps<T>): React.ReactElement {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState<number>(() =>
    Math.max(
      0,
      options.findIndex((o) => o.value === value),
    ),
  );
  const [pos, setPos] = useState<FloatingPosition | null>(null);

  const listboxId = useId();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const keyboardNavRef = useRef(false);

  const selectedIndex = Math.max(
    0,
    options.findIndex((opt) => opt.value === value),
  );
  const activeOption = options[selectedIndex] ?? options[0];

  const updateFloatingPosition = useCallback(() => {
    if (typeof window === "undefined" || !triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const vw = Math.max(320, window.innerWidth);
    const vh = Math.max(240, window.innerHeight);
    const estHeight = Math.min(256, options.length * 28 + 10);
    const spaceBelow = vh - rect.bottom - 10;
    const spaceAbove = rect.top - 10;
    const flipTop = spaceBelow < Math.min(180, estHeight) && spaceAbove > spaceBelow;

    const minWidth = Math.max(136, Math.round(rect.width));
    const maxHeight = Math.min(
      256,
      Math.max(112, Math.floor(flipTop ? spaceAbove : spaceBelow)),
    );

    if (align === "left") {
      const clampedLeft = Math.max(8, Math.min(Math.round(rect.left), vw - minWidth - 8));
      setPos(
        flipTop
          ? {
              placement: "top",
              bottom: Math.round(vh - rect.top + 4),
              left: clampedLeft,
              minWidth,
              maxHeight,
            }
          : {
              placement: "bottom",
              top: Math.round(rect.bottom + 4),
              left: clampedLeft,
              minWidth,
              maxHeight,
            },
      );
    } else {
      const clampedRight = Math.max(8, Math.round(vw - rect.right));
      setPos(
        flipTop
          ? {
              placement: "top",
              bottom: Math.round(vh - rect.top + 4),
              right: clampedRight,
              minWidth,
              maxHeight,
            }
          : {
              placement: "bottom",
              top: Math.round(rect.bottom + 4),
              right: clampedRight,
              minWidth,
              maxHeight,
            },
      );
    }
  }, [align, options.length]);

  useIsoLayoutEffect(() => {
    if (!open) return;
    setActiveIndex(selectedIndex);
    updateFloatingPosition();
  }, [open, selectedIndex, updateFloatingPosition]);

  useIsoLayoutEffect(() => {
    if (!open || !keyboardNavRef.current) return;
    keyboardNavRef.current = false;
    optionRefs.current[activeIndex]?.scrollIntoView?.({ block: "nearest" });
  }, [open, activeIndex]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (rootRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const handleViewportChange = (e: Event) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) {
        return;
      }
      updateFloatingPosition();
    };
    document.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("resize", handleViewportChange);
    window.addEventListener("scroll", handleViewportChange, true);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("resize", handleViewportChange);
      window.removeEventListener("scroll", handleViewportChange, true);
    };
  }, [open, updateFloatingPosition]);

  const commitSelection = useCallback(
    (idx: number) => {
      const chosen = options[idx];
      if (!chosen) return;
      onChange(chosen.value);
      setOpen(false);
      triggerRef.current?.focus();
    },
    [onChange, options],
  );

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement | HTMLDivElement>) => {
    if (disabled || options.length === 0) return;

    if (!open) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        keyboardNavRef.current = true;
        setActiveIndex(selectedIndex);
        setOpen(true);
      }
      return;
    }

    switch (e.key) {
      case "Escape": {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
        break;
      }
      case "Tab": {
        setOpen(false);
        break;
      }
      case "ArrowDown": {
        e.preventDefault();
        keyboardNavRef.current = true;
        setActiveIndex((prev) => (prev + 1) % options.length);
        break;
      }
      case "ArrowUp": {
        e.preventDefault();
        keyboardNavRef.current = true;
        setActiveIndex((prev) => (prev - 1 + options.length) % options.length);
        break;
      }
      case "Home": {
        e.preventDefault();
        keyboardNavRef.current = true;
        setActiveIndex(0);
        break;
      }
      case "End": {
        e.preventDefault();
        keyboardNavRef.current = true;
        setActiveIndex(options.length - 1);
        break;
      }
      case "Enter":
      case " ": {
        e.preventDefault();
        commitSelection(activeIndex);
        break;
      }
      default: {
        if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          const ch = e.key.toLowerCase();
          const start = (activeIndex + 1) % options.length;
          for (let offset = 0; offset < options.length; offset += 1) {
            const idx = (start + offset) % options.length;
            if (options[idx]?.label.trim().toLowerCase().startsWith(ch)) {
              keyboardNavRef.current = true;
              setActiveIndex(idx);
              break;
            }
          }
        }
        break;
      }
    }
  };

  const activeDescendantId =
    open && options[activeIndex] ? `${listboxId}-opt-${activeIndex}` : undefined;

  const menuElement =
    open && pos ? (
      <div
        ref={menuRef}
        id={listboxId}
        role="listbox"
        aria-label={ariaLabel}
        data-placement={pos.placement}
        onKeyDown={handleKeyDown}
        className="fixed z-[120] w-max max-w-80 overflow-y-auto rounded-xl border border-zenshi-border-strong bg-zenshi-card p-1 text-xs"
        style={{
          ...(pos.top !== undefined ? { top: `${pos.top}px` } : {}),
          ...(pos.bottom !== undefined ? { bottom: `${pos.bottom}px` } : {}),
          ...(pos.left !== undefined ? { left: `${pos.left}px` } : {}),
          ...(pos.right !== undefined ? { right: `${pos.right}px` } : {}),
          minWidth: `${pos.minWidth}px`,
          maxHeight: `${pos.maxHeight}px`,
          boxShadow: "var(--zenshi-shadow-md)",
        }}
      >
        {options.map((opt, idx) => {
          const selected = opt.value === value;
          const highlighted = idx === activeIndex;
          return (
            <button
              key={opt.value}
              id={`${listboxId}-opt-${idx}`}
              ref={(el) => {
                optionRefs.current[idx] = el;
              }}
              type="button"
              role="option"
              aria-selected={selected}
              onMouseEnter={() => setActiveIndex(idx)}
              onClick={() => commitSelection(idx)}
              className={`flex h-7 w-full items-center justify-between gap-3 rounded-md px-2.5 text-left transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none ${
                mono ? "font-mono" : ""
              } ${
                selected
                  ? "bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                  : highlighted
                    ? "bg-[var(--zenshi-hover)] text-zenshi-fg"
                    : "text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
              }`}
            >
              <span className="truncate">{opt.label}</span>
              {selected ? (
                <Check className="h-3.5 w-3.5 shrink-0 text-zenshi-fg" aria-hidden="true" />
              ) : null}
            </button>
          );
        })}
      </div>
    ) : null;

  return (
    <div ref={rootRef} className={`relative inline-flex ${className}`}>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        data-testid={testId}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={activeDescendantId}
        disabled={disabled || options.length === 0}
        onClick={() => setOpen((prev) => !prev)}
        onKeyDown={handleKeyDown}
        className={`inline-flex h-8 w-full min-w-[8.5rem] items-center justify-between gap-2 rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 text-xs text-zenshi-fg transition-colors duration-150 hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] disabled:opacity-45 motion-reduce:transition-none ${
          mono ? "font-mono" : ""
        }`}
      >
        <span className="truncate">{activeOption?.label ?? value}</span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-zenshi-muted transition-transform duration-150 motion-reduce:transition-none ${
            open ? "rotate-180" : ""
          }`}
          aria-hidden="true"
        />
      </button>

      {menuElement && typeof document !== "undefined"
        ? createPortal(menuElement, document.body)
        : menuElement}
    </div>
  );
}
