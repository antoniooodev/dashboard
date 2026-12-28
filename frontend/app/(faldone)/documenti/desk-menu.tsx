import { useEffect, useRef } from "react";
import { Icon, type IconName } from "../icons";

export interface MenuEntry {
  id: string;
  label: string;
  icon?: IconName;
  keys?: string;
  disabled?: boolean;
  /** Starts a new group. */
  apart?: boolean;
  /** How deep a folder lies, in a list of folders. */
  depth?: number;
  run: () => void;
}

/** The menu of the right button, at the pointer or below its button. */
export function DeskMenu({
  label,
  at,
  entries,
  head,
  close,
}: {
  label: string;
  at: { x: number; y: number };
  entries: MenuEntry[];
  /** More to choose from, above the entries. */
  head?: React.ReactNode;
  close: () => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const leave = useRef(close);
  useEffect(() => {
    leave.current = close;
  });
  useEffect(() => {
    const element = menu.current!;
    const before = document.activeElement as HTMLElement | null;
    element.showPopover();
    // The opening animation scales what a bounding box would measure.
    const { offsetWidth: width, offsetHeight: height } = element;
    element.style.left =
      Math.max(8, Math.min(at.x, innerWidth - width - 8)) + "px";
    element.style.top =
      Math.max(8, Math.min(at.y, innerHeight - height - 8)) + "px";
    element.querySelector<HTMLElement>("button:enabled")?.focus();
    // A right press opens the menu before its button is released, which would
    // close an automatic popover at once.
    const outside = (event: Event) => {
      if (!element.contains(event.target as Node)) leave.current();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" && event.key !== "Tab") return;
      event.preventDefault();
      event.stopPropagation();
      leave.current();
    };
    const away = () => leave.current();
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    window.addEventListener("resize", away);
    window.addEventListener("blur", away);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
      window.removeEventListener("resize", away);
      window.removeEventListener("blur", away);
      if (element.contains(document.activeElement)) before?.focus();
      element.hidePopover();
    };
  }, [at]);
  function move(event: React.KeyboardEvent) {
    const items = [
      ...menu.current!.querySelectorAll<HTMLElement>("button:enabled"),
    ];
    const now = items.indexOf(document.activeElement as HTMLElement);
    const next = {
      ArrowDown: now + 1,
      ArrowUp: now - 1 + items.length,
      Home: 0,
      End: items.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    items[next % items.length]?.focus();
  }
  return (
    <div
      ref={menu}
      popover="manual"
      className="desk-menu"
      role="menu"
      aria-label={label}
      onKeyDown={move}
    >
      {head}
      {entries.map(
        ({ id, label, icon, keys, disabled, apart, depth, run }, index) => (
          <button
            key={id}
            type="button"
            role="menuitem"
            data-apart={(apart && index > 0) || undefined}
            disabled={disabled}
            style={depth ? { paddingInlineStart: 12 + depth * 16 } : undefined}
            onClick={() => {
              close();
              run();
            }}
          >
            {icon && <Icon name={icon} size={18} />}
            <span>{label}</span>
            {keys && <kbd aria-hidden="true">{keys}</kbd>}
          </button>
        ),
      )}
    </div>
  );
}
