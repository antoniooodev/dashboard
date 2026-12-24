"use client";

import { ScreenLink, SearchLink } from "./screen-link";

/** Main destinations on phones, where the rail has no room. */
export function PhoneNav({
  workspace,
  count,
  current,
  today,
  areas,
  queue,
  search,
}: {
  workspace: string;
  count: number;
  current: "today" | "areas" | "queue" | "search" | null;
  /** Screens other than the week omit these handlers and use links. */
  today?: () => void;
  areas: () => void;
  queue?: () => void;
  /** Only the search itself has it. Other screens use a link. */
  search?: () => void;
}) {
  const week = "/settimana?w=" + workspace;
  const waiting = (
    <>
      <span className="queue-count">{count}</span>
      Tocca a te
    </>
  );
  return (
    <nav className="phone-nav" aria-label="Principale">
      {today ? (
        <button
          type="button"
          aria-current={current === "today" ? "page" : undefined}
          onClick={today}
        >
          Oggi
        </button>
      ) : (
        <ScreenLink href={week}>Oggi</ScreenLink>
      )}
      <button
        type="button"
        aria-current={current === "areas" ? "page" : undefined}
        onClick={areas}
      >
        Aree
      </button>
      {search ? (
        <button
          type="button"
          aria-current={current === "search" ? "page" : undefined}
          onClick={search}
        >
          Cerca
        </button>
      ) : (
        <SearchLink workspace={workspace}>Cerca</SearchLink>
      )}
      {queue ? (
        <button
          type="button"
          className="phone-queue"
          aria-pressed={current === "queue"}
          onClick={queue}
        >
          {waiting}
        </button>
      ) : (
        <ScreenLink className="phone-queue" href={week + "&queue=1"}>
          {waiting}
        </ScreenLink>
      )}
    </nav>
  );
}
