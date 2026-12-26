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
      <span className="queue-count">{count} </span>
      {t("Your turn")}
    </>
  );
  const day = (
    <>
      <AreaObject name="week" />
      {t("Today")}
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
      {today ? (
        <button
          type="button"
          aria-current={current === "today" ? "page" : undefined}
          onClick={today}
        >
          {day}
        </button>
      ) : (
        <ScreenLink href={week}>{day}</ScreenLink>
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
          href={week + "&queue=1"}
        >
          {waiting}
        </ScreenLink>
      )}
    </nav>
  );
}
