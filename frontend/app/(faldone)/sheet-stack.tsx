"use client";

import { SheetFrameProvider } from "./sheet";
import { NewSheet, newSheetKind } from "./sheets/new-sheet";
import { lastBeside, showSheets, useShelf } from "./shelf";
import { ScreenProvider, type ScreenContext } from "./workspace";

/** Shows the open sheets side by side, after the ones that became spines. */
export function SheetStack({
  sheets,
  firstOpen = lastBeside(sheets),
  context,
  open,
  keep,
  content,
}: {
  sheets: string[];
  /** Earlier sheets show as spines. Only the last one is open by default. */
  firstOpen?: number;
  context: ScreenContext;
  /** Opens a sheet after the one at the given index. */
  open: (sheet: string, after: number) => void;
  /** Keeps only the first sheets. */
  keep: (count: number) => void;
  content: (sheet: string, index: number) => React.ReactNode;
}) {
  const shelf = useShelf(sheets);
  return shelf.map((sheet, index) => {
    const leaving = index >= sheets.length;
    return (
      <ScreenProvider
        key={index + sheet}
        value={{ ...context, open: (next) => open(next, index) }}
      >
        <SheetFrameProvider
          value={{
            leaving,
            spine: !leaving && index < firstOpen,
            reopen: () => keep(index + 1),
            close: () => keep(index),
            replace: (next) =>
              showSheets([...sheets.slice(0, index), next], true),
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
  });
}
