/** Where a window stands: beside the control that opened it, or in the middle. */
export type Place = "near" | "center" | "wide";

export interface Spot {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
interface Size {
  width: number;
  height: number;
}

const gap = 10;
const margin = 12;

/**
 * Beside the control where there is room, then below or above it. A window that
 * fits nowhere stays inside the screen, over the control if it must.
 */
export function placeNear(spot: Spot, window: Size, screen: Size) {
  const inside = (value: number, size: number, limit: number) =>
    Math.max(margin, Math.min(value, limit - size - margin));
  const top = inside(spot.top - margin, window.height, screen.height);
  if (spot.right + gap + window.width + margin <= screen.width)
    return { left: spot.right + gap, top, from: "left" as const };
  if (spot.left - gap - window.width >= margin)
    return {
      left: spot.left - gap - window.width,
      top,
      from: "right" as const,
    };
  const left = inside(spot.left, window.width, screen.width);
  const below = spot.bottom + gap;
  if (below + window.height + margin <= screen.height)
    return { left, top: below, from: "top" as const };
  return {
    left,
    top: inside(spot.top - gap - window.height, window.height, screen.height),
    from: "bottom" as const,
  };
}

let last: { spot: Spot; at: number } | null = null;

/** Remembers what the reader pressed, with a pointer or with the keyboard. */
export function watchControls() {
  const remember = (event: MouseEvent) => {
    const target = event.target as Element | null;
    const control = target?.closest?.("button, a, [data-opens], [role=option]");
    // What opens from a window or from a panel that closes has no place to keep.
    if (!target || target.closest(".windows, .create, .lookup, dialog")) {
      last = null;
      return;
    }
    const { clientX: x, clientY: y } = event;
    const box = control?.getBoundingClientRect();
    const pointed = x > 0 || y > 0;
    // A long row says little about where the reader looks. The pointer does.
    const spot = !box
      ? { left: x, right: x, top: y, bottom: y }
      : box.width > 260 && pointed
        ? { left: x, right: x, top: box.top, bottom: box.bottom }
        : {
            left: box.left,
            right: box.right,
            top: box.top,
            bottom: box.bottom,
          };
    last = { spot, at: performance.now() };
  };
  document.addEventListener("click", remember, true);
  document.addEventListener("dblclick", remember, true);
  return () => {
    document.removeEventListener("click", remember, true);
    document.removeEventListener("dblclick", remember, true);
  };
}

/** The control pressed just now. An address or a shortcut has none. */
export const pressedSpot = () =>
  last && performance.now() - last.at < 1500 ? last.spot : null;
