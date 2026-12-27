"use client";

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useRouter } from "next/navigation";
import { openFinder, rememberScreen, searchScreen } from "./screen-link";

export const maximumSheets = 8;

function useScreenSize(query: string, expected: boolean) {
  return useSyncExternalStore(
    (changed) => {
      const list = matchMedia(query);
      list.addEventListener("change", changed);
      return () => list.removeEventListener("change", changed);
    },
    () => matchMedia(query).matches,
    () => expected,
  );
}
export const useWide = () => useScreenSize("(min-width: 1100px)", true);
export const usePhone = () => useScreenSize("(max-width: 820px)", false);

/** Documents open in a window over the screen, and not beside it. */
const inWindow = (sheet: string) => /^(file|attachment|receipt):/.test(sheet);

/** How many sheets take room beside the screen. */
export const beside = (sheets: string[]) =>
  sheets.filter((sheet) => !inWindow(sheet)).length;

/** The last sheet that stands on the shelf, which a window leaves open. */
export const lastBeside = (sheets: string[]) =>
  sheets.findLastIndex((sheet) => !inWindow(sheet));

/** Puts these sheets in the address, which every screen reads. */
export function showSheets(sheets: string[], replace = false) {
  const address = new URLSearchParams(location.search);
  // The board gives the room of its queue to the sheets.
  for (const name of ["sheet", "queue"]) address.delete(name);
  for (const sheet of sheets) address.append("sheet", sheet);
  if (replace) history.replaceState(null, "", "?" + address);
  else history.pushState(null, "", "?" + address);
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

/**
 * Escape closes the last sheet, and Command or Control K opens the search.
 * On the search itself the same keys select its field and leave it.
 */
export function useShelfKeys(
  workspace: string,
  sheets: string[],
  close: (index: number) => void,
  search?: { focus: () => void; leave: () => void },
) {
  const router = useRouter();
  const latest = useRef({ workspace, sheets, close, search });
  // Before the paint: Escape must close a sheet as soon as it is visible.
  useLayoutEffect(() => {
    latest.current = { workspace, sheets, close, search };
  });
  useEffect(() => {
    function keys(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      const { workspace, sheets, close, search } = latest.current;
      if ((event.metaKey || event.ctrlKey) && event.key === "k") {
        event.preventDefault();
        if (search) return search.focus();
        if (openFinder()) return;
        rememberScreen();
        router.push(searchScreen(workspace));
      } else if (
        event.key === "Escape" &&
        !document.querySelector(":popover-open, dialog[open]")
      ) {
        if (sheets.length) close(sheets.length - 1);
        else search?.leave();
      }
    }
    document.addEventListener("keydown", keys);
    return () => document.removeEventListener("keydown", keys);
  }, [router]);
}

/** Splits a sheet key such as "task:<id>" at its first colon. */
export function splitSheet(sheet: string): [string, string] {
  const at = sheet.indexOf(":");
  return at < 0 ? [sheet, ""] : [sheet.slice(0, at), sheet.slice(at + 1)];
}
