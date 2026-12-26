"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { localEventDay, type Overview, type Profile } from "../model";
import { t } from "../text";
import { FoundList, moveThroughFound, useFound } from "./cerca/found";
import type { Kind } from "./cerca/matches";
import { SearchBar } from "./cerca/search-bar";
import { grow } from "./grow";
import {
  finderSignal,
  rememberScreen,
  ScreenLink,
  searchScreen,
} from "./screen-link";
import { showSheets } from "./shelf";
import { ScreenProvider, type WorkspaceContext } from "./workspace";

const nothing = () => undefined;

/**
 * The search over any screen. It grows out of the field of the menu, answers
 * while the reader types and opens what was found beside the screen.
 */
export function Finder({
  profile,
  workspace,
  overview,
}: {
  profile: Profile;
  workspace: string;
  overview: Overview;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [kind, setKind] = useState<Kind | "">("");
  // Closed, it holds nothing that a screen could mistake for its own.
  const [filled, setFilled] = useState(false);
  const close = () => dialog.current?.close();
  useEffect(() => {
    function show(event: Event) {
      const panel = dialog.current;
      if (!panel) return;
      event.preventDefault();
      if (panel.open) return field.current?.select();
      setText("");
      setKind("");
      setFilled(true);
      grow(panel, document.querySelector(".rail-search"));
      panel.showModal();
      field.current?.focus();
    }
    window.addEventListener(finderSignal, show);
    return () => window.removeEventListener(finderSignal, show);
  }, []);

  const zone = profile.timezone;
  const context = useMemo<WorkspaceContext>(
    () => ({
      id: workspace,
      profile,
      overview,
      projects: new Map(
        overview.projects.map((project) => [project.id, project]),
      ),
      events: [],
      zone,
      today: localEventDay(new Date().toISOString(), zone),
      revision: 0,
      refresh: nothing,
      open: (sheet) => {
        dialog.current?.close();
        showSheets([sheet]);
      },
    }),
    [workspace, profile, overview, zone],
  );
  const query = text.trim();
  const asked = useSettled(query);
  const found = useFound(context, query, asked);
  const busy = query !== "" && !found.complete;
  return (
    <ScreenProvider value={context}>
      <dialog
        ref={dialog}
        className="lookup"
        aria-label={t("Search")}
        onClose={({ currentTarget: panel }) =>
          // The content stays until the panel has gone back into its field.
          setTimeout(() => panel.open || setFilled(false), 250)
        }
        onKeyDown={(event) => moveThroughFound(event, field.current)}
        onClick={({ target }) => {
          // A click beside the panel, or on a link of a result.
          if (
            target === dialog.current ||
            (target instanceof Element && target.closest("a"))
          )
            close();
        }}
      >
        <div className="lookup-panel">
          <SearchBar
            field={field}
            text={text}
            change={(next) => {
              setText(next);
              if (!next.trim()) setKind("");
            }}
            busy={busy}
            close={close}
          />
          <div className="lookup-body">
            {filled && <FoundList found={found} kind={kind} choose={setKind} />}
            {query && (
              <ScreenLink
                className="link"
                onClick={rememberScreen}
                href={
                  searchScreen(workspace) + "&q=" + encodeURIComponent(query)
                }
              >
                {t("Keep these results on a page")}
              </ScreenLink>
            )}
          </div>
        </div>
      </dialog>
    </ScreenProvider>
  );
}

/** The text after a pause in the typing. An empty field is empty at once. */
function useSettled(text: string) {
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(text), text ? 120 : 0);
    return () => clearTimeout(timer);
  }, [text]);
  return settled;
}
