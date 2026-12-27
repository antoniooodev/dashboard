"use client";

import { useEffect, useRef, useState } from "react";
import { SheetFrameProvider } from "./sheet";
import { NewSheet, newSheetKind } from "./sheets/new-sheet";
import { lastWindow, showSheets, useShelf } from "./shelf";
import { pressedSpot, watchControls, type Spot } from "./window-place";
import { ScreenProvider, type ScreenContext } from "./workspace";

/** What stays in use while a window is open, and never closes it. */
const beyond =
  ".windows, .reader-ground, .chat-float, .create, .lookup, [popover], dialog, [role=listbox], .toast";

/**
 * Shows the open sheets as one window over the screen. The last one is in
 * view, and the earlier ones are the way back in its head.
 */
export function SheetStack({
  sheets,
  context,
  open,
  keep,
  content,
}: {
  sheets: string[];
  context: ScreenContext;
  /** Opens a sheet after the one at the given index. */
  open: (sheet: string, after: number) => void;
  /** Keeps only the first sheets. */
  keep: (count: number) => void;
  content: (sheet: string, index: number) => React.ReactNode;
}) {
  const shelf = useShelf(sheets);
  const [trail, setTrail] = useState<HTMLElement | null>(null);
  const first = sheets[0];
  const [origin, setOrigin] = useState<{ sheet?: string; spot: Spot | null }>({
    spot: null,
  });
  // Read while rendering, so that the window never shows in another place first.
  if (first && origin.sheet !== first)
    setOrigin({ sheet: first, spot: pressedSpot() ?? null });
  else if (!first && !shelf.length && origin.sheet) setOrigin({ spot: null });
  useEffect(watchControls, []);

  const windows = useRef<HTMLDivElement>(null);
  const top = lastWindow(sheets);
  const latest = useRef({ top, keep });
  useEffect(() => {
    latest.current = { top, keep };
  });
  // A click elsewhere puts the window away, unless it opened something itself.
  useEffect(() => {
    let address = "";
    const down = () => (address = location.search);
    const click = (event: MouseEvent) => {
      const { top, keep } = latest.current;
      const target = event.target as Element;
      if (
        top < 0 ||
        event.button !== 0 ||
        !target.isConnected ||
        target.closest(beyond) ||
        location.search !== address
      )
        return;
      leave(windows.current, () => keep(0));
    };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("click", click);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("click", click);
    };
  }, []);

  return (
    <div className="windows" ref={windows}>
      <div
        className="windows-ground"
        aria-hidden="true"
        onClick={() => leave(windows.current, () => keep(0))}
      />
      {shelf.map((sheet, index) => {
        const leaving = index >= sheets.length;
        return (
          <ScreenProvider
            key={index + sheet}
            value={{ ...context, open: (next) => open(next, index) }}
          >
            <SheetFrameProvider
              value={{
                leaving,
                behind: !leaving && index < top,
                reopen: () => keep(index + 1),
                close: () => keep(index),
                replace: (next) =>
                  showSheets([...sheets.slice(0, index), next], true),
                spot: origin.spot,
                trail,
                setTrail,
              }}
            >
              {sheet.startsWith(newSheetKind) ? (
                <NewSheet sheet={sheet} />
              ) : (
                content(sheet, index)
              )}
            </SheetFrameProvider>
          </ScreenProvider>
        );
      })}
    </div>
  );
}

/** Typed words are not lost to a stray click: the window asks for its cross. */
function leave(windows: HTMLElement | null, close: () => void) {
  const written = windows?.querySelector<HTMLElement>(
    ".sheet[data-typed]:not([data-leaving])",
  );
  // A comment that was sent leaves its field empty.
  const words = [
    ...(written?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      "textarea, input:not([type=search], [type=checkbox], [type=radio], [type=file])",
    ) ?? []),
  ].some(({ value }) => value.trim());
  if (!written || !words) return close();
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  written.querySelector(".sheet-close")?.animate(
    {
      scale: still ? [1, 1] : [1, 1.35, 1],
      background: ["#ffd84d", "#ffd84d00"],
    },
    { duration: 700, easing: "ease-out" },
  );
}
