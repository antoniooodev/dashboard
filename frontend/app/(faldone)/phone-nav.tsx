"use client";

import { t } from "../text";
import { AreaObject } from "./art";
import { CreateButton } from "./create-menu";
import { ScreenLink, SearchLink } from "./screen-link";

/** Main destinations on phones, where the side menu has no room. */
export function PhoneNav({
  workspace,
  count,
  current,
  board,
  areas,
  queue,
  search,
}: {
  workspace: string;
  count: number;
  current: "board" | "areas" | "queue" | "search" | null;
  /** Screens other than the board omit these handlers and use links. */
  board?: () => void;
  areas: () => void;
  queue?: () => void;
  /** Only the search itself has it. Other screens use a link. */
  search?: () => void;
}) {
  const home = "/settimana?w=" + workspace;
  const waiting = (
    <>
      <span className="queue-count">{count} </span>
      {t("Your turn")}
    </>
  );
  const trees = (
    <>
      <AreaObject name="week" />
      {t("Board")}
    </>
  );
  const find = (
    <>
      <AreaObject name="search" />
      {t("Search")}
    </>
  );
  return (
    <nav className="phone-nav" aria-label={t("Main")}>
      {board ? (
        <button
          type="button"
          aria-current={current === "board" ? "page" : undefined}
          onClick={board}
        >
          {trees}
        </button>
      ) : (
        <ScreenLink href={home}>{trees}</ScreenLink>
      )}
      <button
        type="button"
        aria-current={current === "areas" ? "page" : undefined}
        onClick={areas}
      >
        <AreaObject name="projects" />
        {t("Areas")}
      </button>
      <CreateButton phone />
      {search ? (
        <button
          type="button"
          aria-current={current === "search" ? "page" : undefined}
          onClick={search}
        >
          {find}
        </button>
      ) : (
        <SearchLink workspace={workspace}>{find}</SearchLink>
      )}
      {queue ? (
        <button
          type="button"
          className="phone-queue"
          data-calm={!count || undefined}
          aria-pressed={current === "queue"}
          onClick={queue}
        >
          {waiting}
        </button>
      ) : (
        <ScreenLink
          className="phone-queue"
          data-calm={!count || undefined}
          href={home + "&queue=1"}
        >
          {waiting}
        </ScreenLink>
      )}
    </nav>
  );
}
