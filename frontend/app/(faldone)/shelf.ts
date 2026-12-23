"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { previousScreen } from "./workspace";

export const maximumSheets = 8;
const wideScreen = "(min-width: 1100px)";

export function useWide() {
  return useSyncExternalStore(
    (changed) => {
      const query = matchMedia(wideScreen);
      query.addEventListener("change", changed);
      return () => query.removeEventListener("change", changed);
    },
    () => matchMedia(wideScreen).matches,
    () => true,
  );
}

/** Keeps a closed sheet on the shelf while it slides out. */
export function useShelf(sheets: string[]) {
  const [shown, setShown] = useState(sheets);
  const joined = sheets.join("\n");
  useEffect(() => {
    const target = joined ? joined.split("\n") : [];
    setShown((previous) =>
      previous.length > target.length &&
      target.every((sheet, index) => sheet === previous[index])
        ? previous
        : target,
    );
    const timer = setTimeout(() => setShown(target), 320);
    return () => clearTimeout(timer);
  }, [joined]);
  return shown.length > sheets.length ? shown : sheets;
}

/** Returns focus to the control that opened the sheet that just closed. */
export function useFocusReturn(sheets: string[]) {
  const previous = useRef(sheets);
  useEffect(() => {
    const closed = previous.current[sheets.length];
    const shrunk = previous.current.length > sheets.length;
    previous.current = sheets;
    if (!shrunk || !closed) return;
    [...document.querySelectorAll<HTMLElement>("[data-opens]")]
      .find((control) => control.dataset.opens === closed)
      ?.focus();
  });
}

/** Escape closes the last sheet, and Command or Control K opens the search. */
export function useShelfKeys(
  workspace: string,
  sheets: string[],
  close: (index: number) => void,
) {
  const latest = useRef({ workspace, sheets, close });
  useEffect(() => {
    latest.current = { workspace, sheets, close };
  });
  useEffect(() => {
    function keys(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      const { workspace, sheets, close } = latest.current;
      if ((event.metaKey || event.ctrlKey) && event.key === "k") {
        event.preventDefault();
        location.assign(previousScreen(workspace, { area: "cerca" }));
      } else if (
        event.key === "Escape" &&
        sheets.length &&
        !document.querySelector(":popover-open")
      )
        close(sheets.length - 1);
    }
    document.addEventListener("keydown", keys);
    return () => document.removeEventListener("keydown", keys);
  }, []);
}

/** Splits a sheet key such as "task:<id>" at its first colon. */
export function splitSheet(sheet: string): [string, string] {
  const at = sheet.indexOf(":");
  return at < 0 ? [sheet, ""] : [sheet.slice(0, at), sheet.slice(at + 1)];
}
