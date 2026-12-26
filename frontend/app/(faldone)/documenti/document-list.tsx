import { useEffect, useState } from "react";
import { localEventDay, request } from "../../model";
import { AreaObject, ProjectSolid } from "../art";
import type { Note } from "../note/model";
import { nearDayLabel, sentence, timeLabel } from "../week";
import { useResource, useWorkspace } from "../workspace";
import { sizeLabel } from "./files";

interface NoteDetail {
  favorite: boolean;
  tags: string[];
  parent: string | null;
  scope: string | null;
  excerpt: string;
}
interface FileDetail {
  folder_id: string;
  folder: string;
  size_bytes: number;
}
type Entry = {
  id: string;
  title: string;
  at: string;
  project_id: string | null;
  own: boolean;
} & (
  { kind: "note"; detail: NoteDetail } | { kind: "file"; detail: FileDetail }
);
interface Page {
  items: Entry[];
  next: string | null;
}

function noteFacts({ own, detail }: { own: boolean; detail: NoteDetail }) {
  return [
    !own
      ? "di un’altra persona"
      : detail.scope === "private"
        ? "solo tu"
        : "condivisa",
    detail.favorite && "preferita",
    detail.parent && "in " + detail.parent,
    ...detail.tags.slice(0, 3),
  ]
    .filter(Boolean)
    .join(", ");
}

/** A document drawn as its first page: words for a note, the format for a file. */
function Card({ entry }: { entry: Entry }) {
  const { projects, today, zone, open } = useWorkspace();
  const { kind, title, at, detail } = entry;
  const day = localEventDay(at, zone);
  const project = projects.get(entry.project_id ?? "");
  const format = title.split(".").at(-1)!.toUpperCase();
  const sheet =
    kind === "note"
      ? "note:" + entry.id
      : `file:${detail.folder_id}/${entry.id}`;
  return (
    <li data-color={project?.color ?? "none"}>
      <button
        type="button"
        className="page-card"
        data-kind={kind}
        data-opens={sheet}
        onClick={() => open(sheet)}
      >
        <span className="page" aria-hidden="true">
          {kind === "note" ? (
            <span>{detail.excerpt || title}</span>
          ) : (
            <>
              <b>{format}</b>
              {project && <ProjectSolid project={project} />}
            </>
          )}
        </span>
        <span className="visually-hidden">
          {kind === "note" ? "Nota" : format}
        </span>
        <strong>{title}</strong>
        <span className="quiet">
          <time dateTime={at}>
            {day === today
              ? timeLabel(at, zone)
              : sentence(nearDayLabel(day, today))}
          </time>
          {", "}
          {kind === "note"
            ? noteFacts(entry)
            : `${detail.folder}, ${sizeLabel(detail.size_bytes)}`}
        </span>
      </button>
    </li>
  );
}

export function DocumentList({
  filters,
  empty,
}: {
  filters: Record<string, string>;
  empty: string;
}) {
  const { id: workspace, revision } = useWorkspace();
  const base = `workspaces/${workspace}/documents`;
  const query = new URLSearchParams(filters).toString();
  const path = base + (query && "?" + query);
  const first = useResource<Page>(path, revision);
  // Later pages belong to one first page and leave with it.
  const [more, setMore] = useState<Page | null>(null);
  const [state, setState] = useState<"" | "busy" | "failed">("");
  useEffect(() => {
    setMore(null);
    setState("");
  }, [first.data]);
  if (!first.data)
    return first.error === undefined ? (
      <p role="status">Carico i documenti…</p>
    ) : (
      <p className="problem" role="alert">
        Non riesco a caricare i documenti.{" "}
        <button type="button" className="link" onClick={first.retry}>
          Riprova
        </button>
      </p>
    );
  const known = first.data;
  const next = more ? more.next : known.next;
  const items = [...known.items, ...(more?.items ?? [])];
  async function load() {
    if (!next) return;
    setState("busy");
    try {
      const page = await request<Page>(
        base + "?" + new URLSearchParams({ ...filters, before: next }),
      );
      setMore((previous) => ({
        items: [...(previous?.items ?? []), ...page.items],
        next: page.next,
      }));
      setState("");
    } catch {
      setState("failed");
    }
  }
  if (!items.length)
    return (
      <div className="empty">
        <AreaObject name="documents" />
        <p>{empty}</p>
      </div>
    );
  return (
    <>
      <ul className="pages">
        {items.map((entry) => (
          <Card key={entry.kind + entry.id} entry={entry} />
        ))}
      </ul>
      {next && (
        <div className="actions">
          <button
            type="button"
            className="button"
            disabled={state === "busy"}
            onClick={() => void load()}
          >
            {state === "busy" ? "Carico…" : "Mostra altri"}
          </button>
        </div>
      )}
      {state === "failed" && (
        <p className="problem" role="alert">
          Non riesco a caricare gli altri. Riprova.
        </p>
      )}
    </>
  );
}

export function NoteArchive({ query }: { query: string }) {
  const { id: workspace, revision } = useWorkspace();
  const { data, error, retry } = useResource<Note[]>(
    `workspaces/${workspace}/notes?` +
      new URLSearchParams({ archived: "true", ...(query && { q: query }) }),
    revision,
  );
  if (!data)
    return error === undefined ? (
      <p role="status">Carico le note archiviate…</p>
    ) : (
      <p className="problem" role="alert">
        Non riesco a caricare le note archiviate.{" "}
        <button type="button" className="link" onClick={retry}>
          Riprova
        </button>
      </p>
    );
  if (!data.length)
    return (
      <p className="quiet">
        {query
          ? "Nessuna nota archiviata corrisponde alla ricerca."
          : "Non hai note archiviate."}
      </p>
    );
  return (
    <ul className="pages">
      {data.map((note) => (
        <Card
          key={note.id}
          entry={{
            kind: "note",
            id: note.id,
            title: note.title,
            at: note.updated_at,
            project_id: null,
            own: true,
            detail: {
              favorite: note.favorite,
              tags: ["Archiviata", ...note.tags],
              parent: null,
              scope: "private",
              excerpt: "",
            },
          }}
        />
      ))}
    </ul>
  );
}
