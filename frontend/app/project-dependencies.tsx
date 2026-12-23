"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  ApiError,
  projectStatusLabels,
  request,
  type ProjectDetails,
} from "./model";

type Project = Pick<ProjectDetails, "id" | "name" | "status">;
type Page = { items: Project[]; next: string | null; can_manage: boolean };
type Options = { items: Project[]; more: boolean };

export function ProjectDependencies({
  path,
  expire,
}: {
  path: string;
  expire: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="detail-disclosure"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Dipendenze</summary>
      {open && <DependencyList path={path} expire={expire} />}
    </details>
  );
}

function DependencyList({
  path,
  expire,
}: {
  path: string;
  expire: () => void;
}) {
  const [page, setPage] = useState<Page | null>(null);
  const [cursors, setCursors] = useState<string[]>([]);
  const [options, setOptions] = useState<Options | null>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState("");
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [listError, setListError] = useState(false);
  const [optionError, setOptionError] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const active = useRef<AbortController>(null);
  const projectLabel = useId();
  const base = path + "/dependencies";
  const after = cursors.at(-1);
  const canManage = Boolean(page?.can_manage);

  useEffect(() => {
    const abort = new AbortController();
    active.current = abort;
    setPage(null);
    setListError(false);
    request<Page>(base + (after ? "?after=" + after : ""), {
      signal: abort.signal,
    }).then(
      (data) => {
        if (!abort.signal.aborted) setPage(data);
      },
      (reason) => {
        if (abort.signal.aborted) return;
        if (reason instanceof ApiError && reason.status === 401) expire();
        else setListError(true);
      },
    );
    return () => abort.abort();
  }, [base, after, expire, version]);

  useEffect(() => {
    setOptions(null);
    setOptionError(false);
    if (!canManage) return;
    const abort = new AbortController();
    const params = new URLSearchParams({ q: query });
    const timer = setTimeout(() => {
      request<Options>(path + "/dependency-options?" + params, {
        signal: abort.signal,
      }).then(
        (data) => {
          if (!abort.signal.aborted) setOptions(data);
        },
        (reason) => {
          if (abort.signal.aborted) return;
          if (reason instanceof ApiError && reason.status === 401) expire();
          else setOptionError(true);
        },
      );
    }, 150);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [path, canManage, expire, query, version]);

  async function change(id: string, method: "PUT" | "DELETE") {
    const signal = active.current?.signal;
    if (!id || busy || !canManage || !signal) return;
    setBusy(true);
    setError("");
    setFeedback("");
    try {
      await request(base + "/" + id, { method, signal });
      if (signal.aborted) return;
      setSelected("");
      setCursors([]);
      setVersion((value) => value + 1);
      setFeedback(
        method === "PUT" ? "Dipendenza aggiunta." : "Dipendenza rimossa.",
      );
    } catch (reason) {
      if (signal.aborted) return;
      if (reason instanceof ApiError && reason.status === 401) expire();
      else if (reason instanceof ApiError && reason.status === 409)
        setError("Il collegamento creerebbe un ciclo tra i progetti.");
      else {
        setError("Impossibile aggiornare la dipendenza.");
        setVersion((value) => value + 1);
      }
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  return (
    <section aria-label="Dipendenze del progetto">
      {listError && <p role="alert">Dipendenze non disponibili.</p>}
      {(listError || optionError) && (
        <button
          type="button"
          className="secondary"
          onClick={() => setVersion((value) => value + 1)}
        >
          Riprova
        </button>
      )}
      {!page && !listError && (
        <p role="status">Caricamento delle dipendenze…</p>
      )}
      {page?.items.length === 0 && <p>Nessun progetto prerequisito.</p>}
      {page && page.items.length > 0 && (
        <ul className="list">
          {page.items.map((project) => (
            <li className="agenda-row" key={project.id}>
              <span className="row-body">
                <strong>{project.name}</strong>
                <small>{projectStatusLabels[project.status]}</small>
              </span>
              {canManage && (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  aria-label={"Rimuovi dipendenza da " + project.name}
                  onClick={() => void change(project.id, "DELETE")}
                >
                  Rimuovi
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {page && (after || page.next) && (
        <div
          className="toolbar"
          role="group"
          aria-label="Pagine delle dipendenze"
        >
          <button
            type="button"
            className="secondary"
            disabled={!after || busy}
            onClick={() => setCursors(cursors.slice(0, -1))}
          >
            Precedenti
          </button>
          <button
            type="button"
            className="secondary"
            disabled={!page.next || busy}
            onClick={() => {
              if (page.next) setCursors([...cursors, page.next]);
            }}
          >
            Successive
          </button>
        </div>
      )}
      {canManage && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void change(selected, "PUT");
          }}
        >
          <label>
            Cerca un progetto prerequisito
            <input
              type="search"
              value={query}
              maxLength={120}
              disabled={busy}
              onChange={(event) => {
                setSelected("");
                setOptions(null);
                setQuery(event.target.value);
              }}
            />
          </label>
          <label>
            <span id={projectLabel}>Progetto prerequisito</span>
            <select
              aria-labelledby={projectLabel}
              value={selected}
              disabled={!options?.items.length || busy}
              required
              onChange={(event) => setSelected(event.target.value)}
            >
              <option value="">
                {options?.items.length === 0
                  ? "Nessun progetto corrispondente"
                  : "Scegli un progetto"}
              </option>
              {options?.items.map((project) => (
                <option value={project.id} key={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </label>
          {options?.more && (
            <p role="status">Affina la ricerca per trovare altri progetti.</p>
          )}
          {optionError && (
            <p role="alert">Progetti prerequisiti non disponibili.</p>
          )}
          <button className="primary" disabled={!selected || busy}>
            Aggiungi dipendenza
          </button>
        </form>
      )}
      {feedback && <p role="status">{feedback}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
