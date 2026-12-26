import { useEffect, useRef, useState } from "react";
import { AreaObject, ProjectSolid } from "../art";
import { Icon } from "../icons";
import { Stale } from "../progetti/stale";
import { ScreenHead } from "../screen-head";
import { splitSheet } from "../shelf";
import { useWorkspace } from "../workspace";
import { DocumentList, NoteArchive } from "./document-list";
import { folderFacts, type Directory, type Folder } from "./files";
import type { Address, Kind } from "./page";
import { Space } from "./space";
import { Trash } from "./trash";

const kinds: [Kind, string][] = [
  ["", "Tutto"],
  ["note", "Note"],
  ["file", "File"],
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
  const { overview, projects, refresh, open } = useWorkspace();
  const { place, kind, query } = address;
  const { notes, storage } = overview.modules;
  const [placeKind, placeId] = splitSheet(place);
  const folders = directory.data?.folders ?? [];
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
        ["all", "Tutti i documenti"],
        ...(notes ? ([["favorites", "Preferite"]] as Place[]) : []),
      ],
    ],
    [
      "Progetti",
      overview.projects.map(({ id, name }): Place => ["project:" + id, name]),
    ],
    ["Cartelle", folders.map(({ id, name }): Place => ["folder:" + id, name])],
    [
      "Da parte",
      [
        ...(notes ? ([["archive", "Note archiviate"]] as Place[]) : []),
        ...(storage ? ([["trash", "Cestino dei file"]] as Place[]) : []),
        ...(directory.data?.canViewUsage || directory.data?.canManageQuota
          ? ([["space", "Spazio per i file"]] as Place[])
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
  const create = "note-new:" + project;
  const shownFolders =
    place === "all" || project
      ? folders.filter((entry) => !project || entry.project_id === project)
      : [];
  return (
    <>
      <ScreenHead
        object="documents"
        title={place === "all" ? "Documenti" : (name ?? "Documenti")}
        summary={
          folder
            ? folderFacts(folder, projects.get(folder.project_id ?? "")?.name)
            : place === "all"
              ? "Note e file, dal più recente"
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
            Carica file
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
            Nuova nota
          </button>
        )}
      </ScreenHead>
      <div className="screen-body library">
        <div className="filters">
          {notes && storage && !aside && place !== "favorites" && !folder && (
            <div className="choices track" role="group" aria-label="Tipo">
              {kinds.map(([value, label]) => (
                <button
                  key={label}
                  type="button"
                  aria-pressed={kind === value}
                  onClick={() => go({ kind: value }, true)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          {place !== "space" && (
            <label className="find">
              <Icon name="search" size={16} />
              <input
                type="search"
                aria-label="Cerca nei documenti"
                placeholder={
                  place === "trash"
                    ? "Cerca nel cestino"
                    : "Cerca nei titoli e nel testo"
                }
                maxLength={160}
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
            </label>
          )}
          <select
            className="filter push"
            aria-label="Dove cercare"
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
          {folder?.owned && (
            <button
              type="button"
              className="button"
              data-opens={"folder:" + folder.id}
              onClick={() => open("folder:" + folder.id)}
            >
              Modifica cartella
            </button>
          )}
        </div>
        {stale && <Stale retry={refresh} />}
        {directory.error !== undefined && (
          <p className="problem" role="alert">
            Non riesco a caricare le cartelle.{" "}
            <button type="button" className="link" onClick={directory.retry}>
              Riprova
            </button>
          </p>
        )}
        {storage &&
          directory.data &&
          !query &&
          kind !== "note" &&
          (place === "all" || project) && (
            <nav aria-label="Cartelle">
              <ul className="folders">
                {shownFolders.map((entry) => {
                  const owner = projects.get(entry.project_id ?? "");
                  return (
                    <li key={entry.id} data-color={owner?.color ?? "none"}>
                      <button
                        type="button"
                        onClick={() => go({ place: "folder:" + entry.id })}
                      >
                        {owner ? (
                          <ProjectSolid project={owner} />
                        ) : (
                          <AreaObject name="documents" />
                        )}
                        {entry.name}
                      </button>
                    </li>
                  );
                })}
                <li>
                  <button
                    type="button"
                    className="folder-new"
                    data-opens="folder:new"
                    onClick={() => open("folder:new")}
                  >
                    <Icon name="plus" size={16} />
                    Nuova cartella
                  </button>
                </li>
              </ul>
            </nav>
          )}
        {missing ? (
          <p className="problem" role="alert">
            Questo posto non è disponibile con i tuoi permessi, oppure non
            esiste più.
          </p>
        ) : place === "archive" ? (
          <NoteArchive query={query} />
        ) : place === "trash" ? (
          <Trash query={query} />
        ) : place === "space" ? (
          directory.data && <Space directory={directory.data} />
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
                ? "Nessun documento corrisponde alla ricerca."
                : place === "favorites"
                  ? "Segna una nota come preferita per ritrovarla qui."
                  : folder
                    ? "La cartella è vuota."
                    : project
                      ? "Qui compaiono le note condivise con il progetto e i file delle sue cartelle."
                      : "Non ci sono ancora documenti."
            }
          />
        )}
      </div>
    </>
  );
}
