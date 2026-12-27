import { useEffect, useRef, useState } from "react";
import { type Message, msg, t } from "../../text";
import { Icon } from "../icons";
import { Stale } from "../progetti/stale";
import { ScreenHead } from "../screen-head";
import { splitSheet } from "../shelf";
import { useWorkspace } from "../workspace";
import { itemCount, itemsIn, pathTo, useDesk } from "./desk";
import { DeskView } from "./desk-view";
import { DocumentList, NoteArchive } from "./document-list";
import { folderFacts, type Directory, type Folder } from "./files";
import type { Address, Kind } from "./page";
import { Space } from "./space";
import { Trash, TrashedFolders } from "./trash";

const kinds: [Kind, Message][] = [
  ["", msg("Everything")],
  ["note", msg("Notes")],
  ["file", msg("Files")],
];
type Place = [address: string, name: string];

export function Library({
  address,
  go,
  directory,
  folder,
  stale,
}: {
  address: Address;
  go: (change: Partial<Address>, replace?: boolean) => void;
  directory: { data?: Directory; error?: number; retry: () => void };
  folder?: Folder;
  stale: boolean;
}) {
  const { id, overview, projects, revision, refresh, open } = useWorkspace();
  const { place, kind, query } = address;
  const { notes, storage } = overview.modules;
  const [placeKind, placeId] = splitSheet(place);
  const desk = useDesk(id, revision);
  const folders = desk.data?.folders.filter((entry) => !entry.desk) ?? [];
  const onDesk = !query && (place === "desk" || placeKind === "folder");
  const [text, setText] = useState(query);
  const typed = useRef(query);
  useEffect(() => {
    // Back and forward change the address, not the typed text.
    if (query !== typed.current) setText((typed.current = query));
  }, [query]);
  useEffect(() => {
    if (text.trim() === typed.current) return;
    const timer = setTimeout(() => {
      typed.current = text.trim();
      go({ query: typed.current }, true);
    }, 250);
    return () => clearTimeout(timer);
  }, [text, go]);

  const groups: [string, Place[]][] = [
    [
      "",
      [
        ["desk", t("Desk")],
        ["all", t("All documents")],
        ...(notes ? ([["favorites", t("Favorites")]] as Place[]) : []),
      ],
    ],
    [
      t("Projects"),
      overview.projects.map(({ id, name }): Place => ["project:" + id, name]),
    ],
    [
      t("Folders"),
      folders.map(({ id }): Place => [
        "folder:" + id,
        pathTo(folders, id)
          .map(({ name }) => name)
          .join(" › "),
      ]),
    ],
    [
      t("Set aside"),
      [
        ...(notes ? ([["archive", t("Archived notes")]] as Place[]) : []),
        ...(storage ? ([["trash", t("File trash")]] as Place[]) : []),
        ...(directory.data?.canViewUsage || directory.data?.canManageQuota
          ? ([["space", t("Space for files")]] as Place[])
          : []),
      ],
    ],
  ];
  const name = groups
    .flatMap(([, places]) => places)
    .find(([value]) => value === place)?.[1];
  const missing =
    !name &&
    !(
      (placeKind === "folder" || place === "space") &&
      !directory.data &&
      storage
    );
  const aside = ["archive", "trash", "space"].includes(place);
  const project = placeKind === "project" ? placeId : "";
  const upload = "upload:" + (folder?.writable ? folder.id : "");
  const create = `note-new:${project || (folder?.project_id ?? "")}/${folder?.writable ? folder.id : ""}`;
  const filters = (
    <>
      {notes && storage && !aside && place !== "favorites" && !onDesk && (
        <div className="choices track" role="group" aria-label={t("Type")}>
          {kinds.map(([value, label]) => (
            <button
              key={t(label)}
              type="button"
              aria-pressed={kind === value}
              onClick={() => go({ kind: value }, true)}
            >
              {t(label)}
            </button>
          ))}
        </div>
      )}
      {place !== "space" && (
        <label className="find">
          <Icon name="search" size={16} />
          <input
            type="search"
            aria-label={t("Search documents")}
            placeholder={
              place === "trash"
                ? t("Search the trash")
                : t("Search titles and text")
            }
            maxLength={160}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </label>
      )}
      <select
        className="filter push"
        aria-label={t("Where to search")}
        value={name ? place : "all"}
        onChange={(event) => go({ place: event.target.value })}
      >
        {groups.map(([title, places]) => {
          const options = places.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ));
          return title
            ? places.length > 0 && (
                <optgroup key={title} label={title}>
                  {options}
                </optgroup>
              )
            : options;
        })}
      </select>
    </>
  );
  return (
    <>
      <ScreenHead
        object="documents"
        title={
          place === "desk"
            ? t("Documents")
            : (folder?.name ?? name ?? t("Documents"))
        }
        summary={
          folder
            ? folderFacts(folder, projects.get(folder.project_id ?? "")?.name)
            : place === "desk"
              ? desk.data && itemCount(itemsIn(desk.data, null).length)
              : place === "all"
                ? t("Notes and files, newest first")
                : undefined
        }
      >
        {storage && (
          <button
            type="button"
            className="button"
            data-opens={upload}
            onClick={() => open(upload)}
          >
            <Icon name="upload" size={18} />
            {t("Upload files")}
          </button>
        )}
        {notes && (
          <button
            type="button"
            className="button primary"
            data-opens={create}
            onClick={() => open(create)}
          >
            <Icon name="plus" size={18} />
            {t("New document")}
          </button>
        )}
      </ScreenHead>
      <div className="screen-body library">
        {!(onDesk && desk.data && !missing) && (
          <div className="filters">{filters}</div>
        )}
        {stale && <Stale retry={refresh} />}
        {directory.error !== undefined && (
          <p className="problem" role="alert">
            {t("Couldn’t load the folders.")}{" "}
            <button type="button" className="link" onClick={directory.retry}>
              {t("Try again")}
            </button>
          </p>
        )}
        {missing ? (
          <p className="problem" role="alert">
            {t(
              "This place isn’t available with your permissions, or it no longer exists.",
            )}
          </p>
        ) : place === "archive" ? (
          <NoteArchive query={query} />
        ) : place === "trash" ? (
          <>
            {!query && <TrashedFolders />}
            <Trash query={query} />
          </>
        ) : place === "space" ? (
          directory.data && <Space directory={directory.data} />
        ) : onDesk ? (
          desk.data ? (
            <DeskView
              key={place}
              desk={desk.data}
              place={folder?.id ?? null}
              enter={(next) => go({ place: next ? "folder:" + next : "desk" })}
              openTrash={() => go({ place: "trash" })}
            >
              {filters}
            </DeskView>
          ) : (
            <p role="status" className="loading">
              {desk.error === undefined
                ? t("Loading documents…")
                : t("Couldn’t load the documents.")}
            </p>
          )
        ) : (
          <DocumentList
            filters={{
              ...(query && { q: query }),
              ...(place === "favorites"
                ? { favorite: "true" }
                : placeKind === "project" || placeKind === "folder"
                  ? { [placeKind]: placeId }
                  : {}),
              ...(kind && place !== "favorites" && !folder && { kind }),
            }}
            empty={
              query
                ? t("No documents match the search.")
                : place === "favorites"
                  ? t("Mark a note as a favorite to find it here.")
                  : project
                    ? t(
                        "Notes shared with the project and the files of its folders appear here.",
                      )
                    : t("There are no documents yet.")
            }
          />
        )}
      </div>
    </>
  );
}
