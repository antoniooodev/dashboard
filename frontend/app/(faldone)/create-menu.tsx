"use client";

import { useRef, useState } from "react";
import type { Overview } from "../model";
import { t } from "../text";
import { AreaObject } from "./art";
import { grow } from "./grow";
import { Icon } from "./icons";
import { ScreenLink } from "./screen-link";
import { newKinds, newSheet } from "./sheets/new-sheet";
import { showSheets } from "./shelf";

const menu = "create-menu";

/** Opens the menu below. Phones have the same button in their bar. */
export const CreateButton = ({ phone = false }: { phone?: boolean }) =>
  phone ? (
    <button
      type="button"
      className="phone-create"
      popoverTarget={menu}
      aria-label={t("Create")}
    >
      <Icon name="plus" size={24} />
    </button>
  ) : (
    <button
      type="button"
      className="button primary rail-create"
      popoverTarget={menu}
    >
      <Icon name="plus" />
      {t("Create")}
    </button>
  );

/**
 * Everything that the reader can start. The title comes first when there is
 * one, and the form opens beside the screen instead of leaving it.
 */
export function CreateMenu({
  workspace,
  overview,
}: {
  workspace: string;
  overview: Overview;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState("");
  const { modules } = overview;
  const available = newKinds.filter(([, , , allows]) => allows(overview));
  const close = () => panel.current?.hidePopover();
  const link = (path: string, sheet: string) =>
    path + "?" + new URLSearchParams({ w: workspace, sheet });

  /** Arrows follow the grid, whatever its columns, and start from the field. */
  function move(event: React.KeyboardEvent<HTMLElement>) {
    const { key, target } = event;
    const kinds = [
      ...event.currentTarget.querySelectorAll<HTMLElement>(".create-kind"),
    ];
    const at = kinds.indexOf(target as HTMLElement);
    if (at < 0) {
      if (key !== "ArrowDown" && !(key === "Enter" && title.trim())) return;
      event.preventDefault();
      if (key === "Enter") kinds[0]?.click();
      else kinds[0]?.focus();
      return;
    }
    const top = kinds[0]!.offsetTop;
    const columns = kinds.filter((kind) => kind.offsetTop === top).length;
    const steps: Record<string, number> = {
      ArrowRight: 1,
      ArrowLeft: -1,
      ArrowDown: columns,
      ArrowUp: -columns,
    };
    if (!(key in steps)) return;
    event.preventDefault();
    const next = at + steps[key]!;
    if (next < 0) field.current?.focus();
    else kinds[next]?.focus();
  }

  return (
    <div
      ref={panel}
      id={menu}
      popover="auto"
      className="create"
      role="dialog"
      aria-label={t("Create")}
      onBeforeToggle={({ newState, currentTarget }) => {
        if (newState !== "open") return;
        setTitle("");
        grow(currentTarget, document.querySelector(".rail-create"));
      }}
      onToggle={({ newState }) => {
        // On a touch screen the keyboard would cover the choices.
        if (newState === "open" && matchMedia("(pointer: fine)").matches)
          field.current?.focus();
      }}
      onKeyDown={move}
    >
      <input
        ref={field}
        className="create-title"
        aria-label={t("What are you adding?")}
        placeholder={t("What are you adding?")}
        autoComplete="off"
        maxLength={160}
        value={title}
        onChange={({ target }) => setTitle(target.value)}
      />
      <div
        className="create-kinds"
        role="group"
        aria-label={t("What to create")}
        data-titled={title.trim() ? "" : undefined}
      >
        {available.map(([kind, label, area]) => (
          <button
            key={kind}
            type="button"
            className="create-kind"
            onClick={() => {
              close();
              showSheets([newSheet(kind, title)]);
            }}
          >
            <AreaObject name={area} />
            {t(label)}
          </button>
        ))}
        {/* These two need the folders and the people of their own screen. */}
        {modules.storage && (
          <ScreenLink
            className="create-kind"
            href={link("/documenti", "upload:")}
            onClick={close}
          >
            <AreaObject name="documents" />
            {t("Files")}
          </ScreenLink>
        )}
        {modules.chat && (
          <ScreenLink
            className="create-kind"
            href={link("/messaggi", "start:")}
            onClick={close}
          >
            <AreaObject name="messages" />
            {t("Message")}
          </ScreenLink>
        )}
      </div>
    </div>
  );
}
