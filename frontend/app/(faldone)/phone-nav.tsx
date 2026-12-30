"use client";

import { t } from "../text";
import { AreaObject } from "./art";
import { CreateButton } from "./create-menu";
import { ScreenLink, SearchLink } from "./screen-link";

/** Main destinations on phones, where the side menu has no room. */
export function PhoneNav({
  workspace,
  current,
  board,
  areas,
  search,
}: {
  workspace: string;
  current: "board" | "areas" | "search" | null;
  /** Screens other than the board omit these handlers and use links. */
  board?: () => void;
  areas: () => void;
  /** Only the search itself has it. Other screens use a link. */
  search?: () => void;
}) {
  const home = "/settimana?w=" + workspace;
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
      <CreateButton phone />
    </nav>
  );
}
