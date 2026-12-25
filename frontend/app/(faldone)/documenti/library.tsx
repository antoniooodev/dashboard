import { useEffect, useRef, useState } from "react";
import { noteTitle, type Note } from "../note/model";
import { Icon } from "../icons";
import { Stale } from "../progetti/stale";
import { Problem } from "../sheet";
import { splitSheet } from "../shelf";
import { useTemplates } from "../templates";
import { useWorkspace } from "../workspace";
import { DocumentList, NoteArchive } from "./document-list";
import type { Directory, Folder } from "./files";
import type { Address, Kind } from "./page";
import { Space } from "./space";
import { Trash } from "./trash";

const kinds: [Kind, string][] = [
  ["", "Tutto"],
  ["note", "Note"],
  ["file", "File"],
];

/** The address value, the name and the project color of a place. */
type Place = [string, string, string];
const entry = (value: string, label: string, color = "none"): Place => [
  value,
  label,
  color,
];

export function Library({
  address,
  go,
  directory,
  folder,
  stale,
  create,
  importNote,
  busy,
  problem,
}: {
  address: Address;
  go: (change: Partial<Address>, replace?: boolean) => void;
  directory: { data?: Directory; error?: number; retry: () => void };
  folder?: Folder;
  stale: boolean;
  create: (fields?: NoteTemplate) => void;
  importNote: (title: string, markdown: string) => void;
  busy: boolean;
  problem: string;
}) {
  const { overview, projects, refresh, open } = useWorkspace();
  const { place, kind, query } = address;
  const { notes, storage } = overview.modules;
  const [placeKind, placeId] = splitSheet(place);
  const folders = directory.data?.folders ?? [];
  const [refused, setRefused] = useState("");
  const picker = useRef<HTMLInputElement>(null);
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
        entry("all", "Tutti"),
        ...(notes ? [entry("favorites", "Preferite")] : []),
      ],
    ],
    [
      "Progetti",
      overview.projects.map(({ id, name, color }) =>
        entry("project:" + id, name, color),
      ),
    ],
    [
      "Cartelle",
      folders.map(({ id, name, project_id }) =>
        entry("folder:" + id, name, projects.get(project_id ?? "")?.color),
      ),
    ],
    [
      "Da parte",
      [
        ...(notes ? [entry("archive", "Note archiviate")] : []),
        ...(storage ? [entry("trash", "Cestino dei file")] : []),
        ...(directory.data?.canViewUsage || directory.data?.canManageQuota
          ? [entry("space", "Spazio per i file")]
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
  const choose = (next: string) => go({ place: next });
  const aside = ["archive", "trash", "space"].includes(place);
  const upload = "upload:" + (folder?.writable ? folder.id : "");

  async function pick(file: File) {
    setRefused("");
    if (file.size > 65536) return setRefused("Il file Markdown supera 64 kB.");
    importNote(
      noteTitle(file.name.replace(/\.(md|markdown)$/i, "").trim()) ||
        "Nota importata",
      await file.text(),
    );
  }

  return (
    <div className="library-body">
      <nav className="places" aria-label="Dove cercare">
        {groups.map(
          ([title, places]) =>
            places.length > 0 && (
              <section key={title}>
                {title && <h2>{title}</h2>}
                <ul>
                  {places.map(([value, label, color]) => (
                    <li key={value} data-color={color}>
                      <button
                        type="button"
                        aria-current={value === place ? "true" : undefined}
                        onClick={() => choose(value)}
                      >
                        {label}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ),
        )}
        {storage && (
          <button
            type="button"
            className="link"
            data-opens="folder:new"
            onClick={() => open("folder:new")}
          >
            Nuova cartella
          </button>
        )}
      </nav>
      <div className="library-main">
        <header className="library-head">
          <h1>{place === "all" ? "Documenti" : (name ?? "Documenti")}</h1>
          <label className="places-choice">
            <span className="visually-hidden">Dove cercare</span>
            <select
              className="input"
              value={name ? place : "all"}
              onChange={(event) => choose(event.target.value)}
            >
              {groups.map(([title, places]) =>
                title
                  ? places.length > 0 && (
                      <optgroup key={title} label={title}>
                        {places.map(([value, label]) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ))}
                      </optgroup>
                    )
                  : places.map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    )),
              )}
            </select>
          </label>
          <div className="actions">
            {notes && (
              <button
                type="button"
                className="button primary"
                disabled={busy}
                onClick={() => create()}
              >
                Nuova nota
              </button>
            )}
            {storage && (
              <button
                type="button"
                className="button"
                data-opens={upload}
                onClick={() => open(upload)}
              >
                Carica file
              </button>
            )}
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
        </header>
        {place !== "space" && (
          <div className="library-filters">
            <label className="library-search">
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
            {notes && storage && !aside && place !== "favorites" && !folder && (
              <div className="choices" role="group" aria-label="Tipo">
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
          </div>
        )}
        {stale && <Stale retry={refresh} />}
        <Problem>{refused || problem}</Problem>
        {directory.error !== undefined && (
          <p className="problem" role="alert">
            Non riesco a caricare le cartelle.{" "}
            <button type="button" className="link" onClick={directory.retry}>
              Riprova
            </button>
          </p>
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
                    : placeKind === "project"
                      ? "Qui compaiono le note condivise con il progetto e i file delle sue cartelle."
                      : "Non ci sono ancora documenti."
            }
          />
        )}
        {notes && !aside && (
          <NoteTemplates busy={busy} choose={(fields) => create(fields)} />
        )}
        {notes && !aside && (
          <p className="library-import">
            <button
              type="button"
              className="link"
              disabled={busy}
              onClick={() => picker.current?.click()}
            >
              Importa una nota da Markdown
            </button>
            <input
              ref={picker}
              type="file"
              hidden
              aria-label="File Markdown da importare"
              accept=".md,.markdown,text/markdown"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void pick(file);
              }}
            />
          </p>
        )}
      </div>
    </div>
  );
}

export type NoteTemplate = Pick<Note, "title" | "content" | "blocks" | "tags">;

/** Each template starts a new note. */
function NoteTemplates({
  busy,
  choose,
}: {
  busy: boolean;
  choose: (fields: NoteTemplate) => void;
}) {
  const [shown, setShown] = useState(false);
  return (
    <div className="library-import">
      <button
        type="button"
        className="link"
        aria-expanded={shown}
        onClick={() => setShown(!shown)}
      >
        Nuova nota da un modello
      </button>
      {shown && <TemplateList busy={busy} choose={choose} />}
    </div>
  );
}

function TemplateList({
  busy,
  choose,
}: {
  busy: boolean;
  choose: (fields: NoteTemplate) => void;
}) {
  const { revision } = useWorkspace();
  const { data, error } = useTemplates<NoteTemplate>("note", revision).own;
  if (!data)
    return (
      <p role="status">
        {error === undefined
          ? "Carico i modelli…"
          : "I modelli non sono disponibili ora."}
      </p>
    );
  if (!data.length)
    return (
      <p className="quiet">
        Non hai ancora modelli. Apri una nota e salvala come modello da “Altro”.
      </p>
    );
  return (
    <div className="choices" role="group" aria-label="Modelli di nota">
      {data.map(({ id, name, fields }) => (
        <button
          key={id}
          type="button"
          disabled={busy}
          onClick={() => fields && choose(fields)}
        >
          {name}
        </button>
      ))}
    </div>
  );
}
