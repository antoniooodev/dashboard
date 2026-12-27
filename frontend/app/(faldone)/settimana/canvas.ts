import { useCallback, useEffect, useRef, useState } from "react";
import { readable, type Box, type Size } from "./tree-layout";

interface View {
  x: number;
  y: number;
  k: number;
}
const smallest = 0.2;
const largest = 2;
/** Below this a board is a map, which only "See all" shows. */
const legible = 0.7;
const edge = 28;
const within = (value: number, low: number, high: number) =>
  Math.max(low, Math.min(high, value));
export const calm = () =>
  matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * A surface that moves under the pointer: two fingers or the wheel move it,
 * a pinch or the wheel with Command or Control changes its size. It keeps
 * fitting its content until the reader moves it.
 */
export function useCanvas(active: boolean) {
  const stage = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const view = useRef<View>({ x: edge, y: edge, k: 1 });
  const content = useRef<Size>({ w: 0, h: 0 });
  const moved = useRef(false);
  const frame = useRef(0);
  const [zoom, setZoom] = useState(100);
  const [area, setArea] = useState<Size | null>(null);

  const show = useCallback(() => {
    if (!stage.current || !world.current) return;
    const { x, y, k } = view.current;
    world.current.style.transform = `translate(${x}px,${y}px) scale(${k})`;
    // Small controls stay large enough for a finger while the cards shrink.
    world.current.style.setProperty(
      "--grow",
      String(within(1 / k, 1, 1 / legible)),
    );
    stage.current.style.backgroundPosition = `${x}px ${y}px`;
    stage.current.style.backgroundSize = `${26 * k}px ${26 * k}px`;
    setZoom(Math.round(k * 100));
  }, []);
  const go = useCallback(
    (to: View, smooth: boolean) => {
      cancelAnimationFrame(frame.current);
      if (!smooth || calm()) {
        view.current = to;
        return show();
      }
      const from = view.current;
      const started = performance.now();
      const step = (now: number) => {
        const part = Math.min(1, (now - started) / 260);
        const eased = 1 - (1 - part) ** 3;
        const along = (a: number, b: number) => a + (b - a) * eased;
        view.current =
          part === 1
            ? to
            : {
                x: along(from.x, to.x),
                y: along(from.y, to.y),
                k: from.k * (to.k / from.k) ** eased,
              };
        show();
        if (part < 1) frame.current = requestAnimationFrame(step);
      };
      frame.current = requestAnimationFrame(step);
    },
    [show],
  );
  /** Some of the content always stays in sight. */
  const held = useCallback(({ x, y, k }: View): View => {
    const { clientWidth, clientHeight } = stage.current!;
    const { w, h } = content.current;
    const rest = 90;
    return {
      x: within(x, rest - w * k, clientWidth - rest),
      y: within(y, rest - h * k, clientHeight - rest),
      k,
    };
  }, []);

  /** Shows all the content, or as much as can be read from the top. */
  const fit = useCallback(
    (whole: boolean, smooth = true, first?: Box) => {
      if (!stage.current) return;
      const { clientWidth, clientHeight } = stage.current;
      const { w, h } = content.current;
      const across = (clientWidth - edge * 2) / Math.max(1, w);
      const down = (clientHeight - edge * 2) / Math.max(1, h);
      const k = whole
        ? within(Math.min(across, down), smallest, 1)
        : Math.max(legible, Math.min(1, across, Math.max(readable, down)));
      moved.current = false;
      const middle = first ? first.x + first.w / 2 : w / 2;
      go(
        {
          k,
          x:
            w * k <= clientWidth - edge
              ? (clientWidth - w * k) / 2
              : within(
                  clientWidth / 2 - middle * k,
                  clientWidth - edge - w * k,
                  edge,
                ),
          y: edge,
        },
        smooth,
      );
    },
    [go],
  );
  const zoomBy = useCallback(
    (by: number, at?: { x: number; y: number }, smooth = false) => {
      if (!stage.current) return;
      const { clientWidth, clientHeight } = stage.current;
      const { x, y, k } = view.current;
      const next = within(k * by, smallest, largest);
      const point = at ?? { x: clientWidth / 2, y: clientHeight / 2 };
      moved.current = true;
      go(
        held({
          k: next,
          x: point.x - (point.x - x) * (next / k),
          y: point.y - (point.y - y) * (next / k),
        }),
        smooth,
      );
    },
    [go, held],
  );
  const moveBy = useCallback(
    (dx: number, dy: number) => {
      const { x, y, k } = view.current;
      moved.current = true;
      go(held({ x: x + dx, y: y + dy, k }), false);
    },
    [go, held],
  );
  /** Brings a card into sight, and moves nothing when it already is. */
  const reveal = useCallback(
    (box: Box) => {
      if (!stage.current) return;
      const { clientWidth, clientHeight } = stage.current;
      const { x, y, k } = view.current;
      const shift = (from: number, length: number, room: number) =>
        from < edge
          ? edge - from
          : from + length > room - edge
            ? Math.max(edge - from, room - edge - from - length)
            : 0;
      const dx = shift(x + box.x * k, box.w * k, clientWidth);
      const dy = shift(y + box.y * k, box.h * k, clientHeight);
      if (dx || dy) go({ x: x + dx, y: y + dy, k }, true);
    },
    [go],
  );

  useEffect(() => {
    const surface = stage.current;
    if (!surface) return;
    const observer = new ResizeObserver(() =>
      setArea({ w: surface.clientWidth, h: surface.clientHeight }),
    );
    observer.observe(surface);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const surface = stage.current;
    if (!surface || !active) return;
    const place = (event: { clientX: number; clientY: number }) => {
      const { left, top } = surface.getBoundingClientRect();
      return { x: event.clientX - left, y: event.clientY - top };
    };
    function wheel(event: WheelEvent) {
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : 1;
      if (event.ctrlKey || event.metaKey)
        return zoomBy(Math.exp(-event.deltaY * unit * 0.01), place(event));
      const sideways = event.shiftKey && !event.deltaX;
      moveBy(
        -(sideways ? event.deltaY : event.deltaX) * unit,
        -(sideways ? 0 : event.deltaY) * unit,
      );
    }

    const fingers = new Map<number, { x: number; y: number }>();
    let travelled = 0;
    function down(event: PointerEvent) {
      const card = (event.target as Element).closest(
        ".board-card, .board-tools",
      );
      if (!fingers.size) travelled = 0;
      // A mouse on a card moves the card. A finger always moves the board.
      if ((card && event.pointerType === "mouse") || event.button) return;
      fingers.set(event.pointerId, place(event));
    }
    function move(event: PointerEvent) {
      const last = fingers.get(event.pointerId);
      if (!last) return;
      const next = place(event);
      const [dx, dy] = [next.x - last.x, next.y - last.y];
      travelled += Math.hypot(dx, dy);
      if (travelled < 5) return;
      if (!surface!.hasPointerCapture(event.pointerId))
        surface!.setPointerCapture(event.pointerId);
      const other = [...fingers].find(([id]) => id !== event.pointerId)?.[1];
      fingers.set(event.pointerId, next);
      if (!other) return moveBy(dx, dy);
      const gap = (from: { x: number; y: number }) =>
        Math.max(1, Math.hypot(from.x - other.x, from.y - other.y));
      zoomBy(gap(next) / gap(last), {
        x: (next.x + other.x) / 2,
        y: (next.y + other.y) / 2,
      });
      moveBy(dx / 2, dy / 2);
    }
    const up = (event: PointerEvent) => void fingers.delete(event.pointerId);
    /** The end of a movement is not a click on what lies under it. */
    function click(event: MouseEvent) {
      if (travelled < 5) return;
      travelled = 0;
      event.preventDefault();
      event.stopPropagation();
    }
    surface.addEventListener("wheel", wheel, { passive: false });
    surface.addEventListener("pointerdown", down);
    surface.addEventListener("pointermove", move);
    surface.addEventListener("pointerup", up);
    surface.addEventListener("pointercancel", up);
    surface.addEventListener("click", click, true);
    return () => {
      surface.removeEventListener("wheel", wheel);
      surface.removeEventListener("pointerdown", down);
      surface.removeEventListener("pointermove", move);
      surface.removeEventListener("pointerup", up);
      surface.removeEventListener("pointercancel", up);
      surface.removeEventListener("click", click, true);
    };
  }, [active, moveBy, zoomBy]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  return {
    stage,
    world,
    view,
    content,
    /** The reader chose what to look at. */
    moved,
    area,
    zoom,
    fit,
    zoomBy,
    moveBy,
    reveal,
  };
}
