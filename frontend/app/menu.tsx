"use client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

/**
 * Anchored floating layer (layer 2). The panel renders in the top layer
 * through the Popover API, so it sits above dialogs and is never clipped by a
 * scrolling ancestor. Placement flips when the viewport has no room. The
 * panel grows from its trigger and plays a short exit before it hides.
 * Escape closes only this layer and returns focus to the trigger.
 */
export type Placement =
  | "bottom-start"
  | "bottom-end"
  | "top-start"
  | "top-end"
  | "right-start"
  | "right-end";

const gap = 6;
const margin = 8;
/** Matches --dur-exit; the panel stays in the top layer while it leaves. */
const exitMs = 160;

function exitDelay() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ? 0
    : exitMs;
}

function place(trigger: HTMLElement, panel: HTMLElement, placement: Placement) {
  const anchor = trigger.getBoundingClientRect();
  const width = panel.offsetWidth;
  const height = panel.offsetHeight;
  const viewW = document.documentElement.clientWidth;
  const viewH = document.documentElement.clientHeight;
  const [side, align] = placement.split("-") as [string, string];
  let top: number;
  let left: number;
  if (side === "right") {
    left = anchor.right + gap;
    if (left + width > viewW - margin) left = anchor.left - gap - width;
    top = align === "start" ? anchor.top : anchor.bottom - height;
  } else {
    left = align === "start" ? anchor.left : anchor.right - width;
    const below = anchor.bottom + gap;
    const above = anchor.top - gap - height;
    const preferBelow = side === "bottom";
    top = preferBelow
      ? below + height > viewH - margin && above >= margin
        ? above
        : below
      : above < margin && below + height <= viewH - margin
        ? below
        : above;
  }
  left = Math.min(Math.max(left, margin), viewW - width - margin);
  top = Math.min(
    Math.max(top, margin),
    Math.max(margin, viewH - height - margin),
  );
  panel.style.top = top + "px";
  panel.style.left = left + "px";
  // Grow from the side that faces the trigger.
  const clamp = (value: number, max: number) =>
    Math.min(Math.max(value, 0), max);
  const originX =
    side === "right"
      ? left >= anchor.right
        ? 0
        : width
      : clamp(anchor.left + anchor.width / 2 - left, width);
  const originY =
    side === "right"
      ? clamp(anchor.top + anchor.height / 2 - top, height)
      : top >= anchor.bottom
        ? 0
        : height;
  panel.style.transformOrigin = originX + "px " + originY + "px";
}

type Layer = {
  open: boolean;
  /** True while the panel is open or playing its exit. */
  present: boolean;
  setOpen: (open: boolean) => void;
  close: (restoreFocus?: boolean) => void;
  trigger: React.RefObject<HTMLButtonElement | null>;
  panel: React.RefObject<HTMLDivElement | null>;
  id: string;
};

function useFloatingLayer(
  placement: Placement,
  onOpenChange?: (open: boolean) => void,
): Layer {
  const [open, setOpenState] = useState(false);
  const [present, setPresent] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const setOpen = useCallback(
    (next: boolean) => {
      setOpenState(next);
      onOpenChange?.(next);
    },
    [onOpenChange],
  );
  const close = useCallback(
    (restoreFocus = true) => {
      setOpen(false);
      if (restoreFocus) trigger.current?.focus();
    },
    [setOpen],
  );
  useLayoutEffect(() => {
    const element = panel.current;
    const anchor = trigger.current;
    if (!element || !anchor) return;
    if (!open) {
      if (!element.matches(":popover-open")) return;
      element.dataset.state = "closed";
      element.inert = true;
      const timer = window.setTimeout(() => {
        element.hidePopover();
        setPresent(false);
      }, exitDelay());
      return () => window.clearTimeout(timer);
    }
    setPresent(true);
    element.dataset.state = "open";
    element.inert = false;
    if (!element.matches(":popover-open")) element.showPopover();
    place(anchor, element, placement);
    const reposition = () => place(anchor, element, placement);
    const observer = new ResizeObserver(reposition);
    observer.observe(element);
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
    };
  }, [open, placement]);
  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      const target = event.target as Node;
      if (panel.current?.contains(target)) return;
      if (trigger.current?.contains(target)) return;
      close(false);
    }
    function keys(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      // Close only the topmost layer; a surrounding dialog stays open.
      event.preventDefault();
      event.stopPropagation();
      close();
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", keys, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", keys, true);
    };
  }, [open, close]);
  return { open, present, setOpen, close, trigger, panel, id };
}

const MenuClose = createContext<(restoreFocus?: boolean) => void>(() => {});

function items(panel: HTMLElement | null) {
  return Array.from(
    panel?.querySelectorAll<HTMLElement>(
      '[role="menuitem"]:not([aria-disabled="true"])',
    ) ?? [],
  );
}

/** A button that opens an anchored action menu. */
export function MenuButton({
  label,
  children,
  content,
  className = "secondary",
  menuClassName = "",
  placement = "bottom-start",
  disabled,
  buttonLabel,
  onOpenChange,
}: {
  /** Accessible name of the menu panel. */
  label: string;
  children: ReactNode;
  content: ReactNode;
  className?: string;
  menuClassName?: string;
  placement?: Placement;
  disabled?: boolean;
  /** Accessible name of an icon-only trigger. */
  buttonLabel?: string;
  onOpenChange?: (open: boolean) => void;
}) {
  const layer = useFloatingLayer(placement, onOpenChange);
  const { open, present, setOpen, close, trigger, panel, id } = layer;
  const focusFirst = useRef<"first" | "last">("first");
  useEffect(() => {
    if (!open) return;
    const list = items(panel.current);
    (focusFirst.current === "first" ? list[0] : list.at(-1))?.focus();
  }, [open, panel]);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={className}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={id}
        aria-label={buttonLabel}
        title={buttonLabel}
        disabled={disabled}
        onClick={() => {
          focusFirst.current = "first";
          setOpen(!open);
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          focusFirst.current = event.key === "ArrowDown" ? "first" : "last";
          setOpen(true);
        }}
      >
        {children}
      </button>
      <div
        ref={panel}
        id={id}
        popover="manual"
        role="menu"
        aria-label={label}
        className={"float-menu " + menuClassName}
        onKeyDown={(event) => {
          const list = items(panel.current);
          const index = list.indexOf(document.activeElement as HTMLElement);
          const move = (next: number) => {
            event.preventDefault();
            list[(next + list.length) % list.length]?.focus();
          };
          if (event.key === "ArrowDown") move(index + 1);
          else if (event.key === "ArrowUp") move(index - 1);
          else if (event.key === "Home") move(0);
          else if (event.key === "End") move(list.length - 1);
          else if (event.key === "Tab") close(false);
        }}
      >
        <MenuClose.Provider value={close}>
          {(open || present) && content}
        </MenuClose.Provider>
      </div>
    </>
  );
}

/** One action inside a MenuButton. Selecting it closes the menu first. */
export function MenuItem({
  children,
  onSelect,
  icon,
  hint,
  shortcut,
  tone,
  disabled,
}: {
  children: ReactNode;
  onSelect: () => void;
  icon?: ReactNode;
  hint?: string;
  shortcut?: string;
  tone?: "danger";
  disabled?: boolean;
}) {
  const close = useContext(MenuClose);
  return (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      aria-disabled={disabled || undefined}
      className={"float-menu-item" + (tone ? " " + tone : "")}
      onClick={() => {
        if (disabled) return;
        close(false);
        onSelect();
      }}
    >
      {icon && (
        <span className="float-menu-icon" aria-hidden="true">
          {icon}
        </span>
      )}
      <span className="float-menu-text">
        {children}
        {hint && <small>{hint}</small>}
      </span>
      {shortcut && (
        <kbd className="float-menu-key" aria-hidden="true">
          {shortcut}
        </kbd>
      )}
    </button>
  );
}

export function MenuSeparator() {
  return <span role="separator" className="float-menu-separator" />;
}

export function MenuNote({ children }: { children: ReactNode }) {
  return <p className="float-menu-note">{children}</p>;
}

/**
 * A button that opens an anchored, non-modal panel (layer 2) for small
 * forms and pickers. Focus moves into the panel and returns on close.
 */
export function PopoverButton({
  label,
  children,
  content,
  className = "secondary",
  panelClassName = "",
  placement = "bottom-start",
  disabled,
  onOpenChange,
}: {
  label: string;
  children: ReactNode;
  content: (close: (restoreFocus?: boolean) => void) => ReactNode;
  className?: string;
  panelClassName?: string;
  placement?: Placement;
  disabled?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const { open, present, setOpen, close, trigger, panel, id } =
    useFloatingLayer(placement, onOpenChange);
  useEffect(() => {
    if (!open) return;
    panel.current
      ?.querySelector<HTMLElement>(
        "input:not(:disabled),select:not(:disabled),textarea:not(:disabled),button:not(:disabled)",
      )
      ?.focus();
  }, [open, panel]);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={className}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={id}
        disabled={disabled}
        onClick={() => setOpen(!open)}
      >
        {children}
      </button>
      <div
        ref={panel}
        id={id}
        popover="manual"
        role="dialog"
        aria-label={label}
        className={"float-panel " + panelClassName}
      >
        {(open || present) && content(close)}
      </div>
    </>
  );
}
