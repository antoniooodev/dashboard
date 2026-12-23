"use client";

import { useEffect, useRef, useState } from "react";
import { ApiError, request } from "./model";
import type { Overview, Project } from "./model";

const labels = {
  note: "Pagina",
  event: "Evento",
  file: "File",
  meeting: "Riunione",
};
type Kind = keyof typeof labels;
type Candidate = { id: string; title: string };
type TaskLink = Candidate & {
  kind: Kind;
  resource_id: string;
  meeting_id?: string;
  folder_id: string | null;
  page_id: string | null;
};
type LinkPage<T> = { entries: T[]; next: string | null };

function useLinkPage<T>(path: string, revision: number, expire: () => void) {
  const [result, setResult] = useState<{
    path: string;
    revision: number;
    page?: LinkPage<T>;
    error?: boolean;
  }>();
  useEffect(() => {
    if (!path) return;
    const abort = new AbortController();
    request<LinkPage<T>>(path, { signal: abort.signal }).then(
      (page) => {
        if (!abort.signal.aborted) setResult({ path, revision, page });
      },
      (error: unknown) => {
        if (abort.signal.aborted) return;
        if (error instanceof ApiError && error.status === 401) expire();
        else setResult({ path, revision, error: true });
      },
    );
    return () => abort.abort();
  }, [path, revision, expire]);
  return result?.path === path && result.revision === revision ? result : null;
}

export function TaskLinks({
  workspace,
  task,
  modules,
  project,
  expire,
  openProject,
  openNote,
  openEvent,
  openMeeting,
}: {
  workspace: string;
  task: string;
  modules: Overview["modules"];
  project?: Project;
  expire: () => void;
  openProject: (id: string) => void;
  openNote: (id: string) => void;
  openEvent: (id: string) => void;
  openMeeting?: (id: string) => void;
}) {
  const kinds: Kind[] = [];
  if (modules.notes) kinds.push("note");
  if (modules.calendar) kinds.push("event");
  if (openMeeting) kinds.push("meeting");
  if (modules.storage) kinds.push("file");
  const [preferredKind, setKind] = useState<Kind>("note");
  const kind = kinds.includes(preferredKind) ? preferredKind : kinds[0];
  const expanded = true;
  const [query, setQuery] = useState("");
  const [candidateCursor, setCandidateCursor] = useState("");
  const [linkCursor, setLinkCursor] = useState("");
  const [resource, setResource] = useState("");
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const receipt = useRef<{ target: string; key: string }>(null);

  const base = "workspaces/" + workspace;
  const path = base + "/tasks/" + task + "/links";
  const candidates = useLinkPage<Candidate>(
    expanded && kind
      ? path +
          "/candidates?" +
          new URLSearchParams({
            kind,
            q: query,
            ...(candidateCursor ? { after: candidateCursor } : {}),
          })
      : "",
    revision,
    expire,
  );
  const links = useLinkPage<TaskLink>(
    expanded ? path + (linkCursor ? "?after=" + linkCursor : "") : "",
    revision,
    expire,
  );
  const selected = candidates?.page?.entries.find(
    (entry) => entry.id === resource,
  );
  const nextLink = links?.page?.next;
  const nextCandidate = candidates?.page?.next;

  useEffect(() => {
    if (!expanded) return;
    const reload = () => {
      setResource("");
      setRevision((n) => n + 1);
    };
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, [expanded]);

  async function change(link?: string) {
    if (busy || (!link && !selected)) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      if (link) {
        await request(path + "/" + link, { method: "DELETE" });
      } else if (selected) {
        const target = kind + "/" + selected.id;
        if (receipt.current?.target !== target)
          receipt.current = { target, key: crypto.randomUUID() };
        await request(path, {
          method: "POST",
          headers: { "Idempotency-Key": receipt.current.key },
          body: JSON.stringify({ kind, resource_id: selected.id }),
        });
        receipt.current = null;
      }
      setResource("");
      setLinkCursor("");
      setCandidateCursor("");
      setMessage(link ? "Collegamento rimosso." : "Collegamento aggiunto.");
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) expire();
      else setError("Impossibile aggiornare i collegamenti.");
    } finally {
      setRevision((n) => n + 1);
      setBusy(false);
    }
  }

  const body = (
    <>
      <div className="task-links">
        {project && (
          <p>
            Progetto ·{" "}
            <button
              className="text-btn"
              type="button"
              onClick={() => openProject(project.id)}
            >
              {project.name}
            </button>
          </p>
        )}
        {links?.page?.entries.length ? (
          <ul aria-label="Risorse collegate">
            {links.page.entries.map((link) => (
              <li key={link.id}>
                <div className="task-link-name">
                  <small>
                    {labels[link.meeting_id ? "meeting" : link.kind]}
                  </small>
                  {link.kind === "file" ? (
                    <a
                      href={
                        "/api/v1/" +
                        base +
                        (link.folder_id
                          ? "/storage/folders/" + link.folder_id + "/files/"
                          : "/notes/" + link.page_id + "/attachments/") +
                        link.resource_id
                      }
                      download
                    >
                      {link.title}
                    </a>
                  ) : (
                    <button
                      className="text-btn"
                      type="button"
                      onClick={() =>
                        link.meeting_id && openMeeting
                          ? openMeeting(link.meeting_id)
                          : (link.kind === "note" ? openNote : openEvent)(
                              link.resource_id,
                            )
                      }
                    >
                      {link.title}
                    </button>
                  )}
                </div>
                <button
                  className="secondary"
                  type="button"
                  disabled={busy}
                  aria-label={"Rimuovi collegamento a " + link.title}
                  onClick={() => void change(link.id)}
                >
                  Rimuovi
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p role="status">
            {links?.error
              ? "Impossibile caricare i collegamenti."
              : links
                ? "Nessun collegamento disponibile."
                : "Caricamento dei collegamenti…"}
          </p>
        )}
        {(linkCursor || nextLink) && (
          <div className="task-link-pagination">
            {linkCursor && (
              <button
                type="button"
                className="secondary"
                onClick={() => setLinkCursor("")}
              >
                Primi collegamenti
              </button>
            )}
            {nextLink && (
              <button
                type="button"
                className="secondary"
                onClick={() => setLinkCursor(nextLink)}
              >
                Altri collegamenti
              </button>
            )}
          </div>
        )}
        {kind && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void change();
            }}
          >
            <div className="form-pair">
              <label>
                Tipo di risorsa
                <select
                  value={kind}
                  onChange={(event) => {
                    setKind(event.target.value as Kind);
                    setResource("");
                    setCandidateCursor("");
                  }}
                >
                  {kinds.map((value) => (
                    <option key={value} value={value}>
                      {labels[value]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Cerca risorsa
                <input
                  type="search"
                  value={query}
                  maxLength={160}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setResource("");
                    setCandidateCursor("");
                  }}
                />
              </label>
            </div>
            <label>
              Risorsa da collegare
              <select
                value={selected?.id ?? ""}
                onChange={(event) => setResource(event.target.value)}
                disabled={!candidates?.page?.entries.length}
              >
                <option value="">
                  {candidates?.error
                    ? "Risorse non disponibili"
                    : candidates?.page?.entries.length
                      ? "Seleziona una risorsa"
                      : candidates
                        ? "Nessuna risorsa trovata"
                        : "Caricamento…"}
                </option>
                {candidates?.page?.entries.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.title}
                  </option>
                ))}
              </select>
            </label>
            <div className="task-link-pagination">
              {candidateCursor && (
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    setResource("");
                    setCandidateCursor("");
                  }}
                >
                  Prime risorse
                </button>
              )}
              {nextCandidate && (
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    setResource("");
                    setCandidateCursor(nextCandidate);
                  }}
                >
                  Altre risorse
                </button>
              )}
              <button className="primary" disabled={!selected || busy}>
                Collega risorsa
              </button>
            </div>
          </form>
        )}
        <div role="status">{message}</div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>
    </>
  );
  return <div className="task-tab-panel">{body}</div>;
}
