"use client";

import { useEffect, useRef, useState } from "react";
import {
  ApiError,
  displayDay,
  request,
  statusLabels,
  type Task,
  type TaskDetails,
  type TaskStatus,
} from "./model";

type RelatedTask = {
  id: string;
  task_id: string;
  title: string;
  due: string;
  milestone: boolean;
  status: TaskStatus;
};
type Relationship = RelatedTask & {
  kind: "child" | "prerequisite" | "dependent";
};
type Page<T> = { entries: T[]; next: string | null };
type Relationships = Page<Relationship> & {
  parent: RelatedTask | null;
  can_edit: boolean;
};
type Candidate = { id: string; title: string };
const directions = {
  child: "Sottoattività",
  prerequisite: "Dipende da",
  dependent: "Necessaria per",
};

function PageControls({
  cursors,
  next,
  label,
  select,
}: {
  cursors: string[];
  next: string | null;
  label: string;
  select: (cursors: string[]) => void;
}) {
  if (!cursors.length && !next) return null;
  return (
    <div className="toolbar" role="group" aria-label={label}>
      <button
        type="button"
        className="secondary"
        disabled={!cursors.length}
        onClick={() => select(cursors.slice(0, -1))}
      >
        Precedenti
      </button>
      <button
        type="button"
        className="secondary"
        disabled={!next}
        onClick={() => {
          if (next) select([...cursors, next]);
        }}
      >
        Successivi
      </button>
    </div>
  );
}

export function TaskRelationships({
  workspace,
  task,
  activities,
  open,
  expire,
  changed,
}: {
  workspace: string;
  task: TaskDetails;
  activities: Task[];
  open: (task: Task) => void;
  expire: () => void;
  changed: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [mode, setMode] = useState<"child" | "parent" | "dependency" | null>(
    null,
  );
  const [relationships, setRelationships] = useState<Relationships | null>(
    null,
  );
  const [candidates, setCandidates] = useState<Page<Candidate> | null>(null);
  const [cursors, setCursors] = useState<string[]>([]);
  const [candidateCursors, setCandidateCursors] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState("");
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const pending = useRef<AbortController>(null);
  const receipt = useRef<{ data: string; key: string }>(null);
  const tasks = "workspaces/" + workspace + "/tasks";
  const path = tasks + "/" + task.id + "/relationships";
  const cursor = cursors.at(-1);
  const candidateCursor = candidateCursors.at(-1);

  useEffect(() => () => pending.current?.abort(), []);

  useEffect(() => {
    if (!expanded) return;
    const abort = new AbortController();
    request<Relationships>(path + (cursor ? "?after=" + cursor : ""), {
      signal: abort.signal,
    }).then(
      (data) => {
        if (!abort.signal.aborted) setRelationships(data);
      },
      (cause) => {
        if (abort.signal.aborted) return;
        if (cause instanceof ApiError && cause.status === 401) expire();
        else setError("Impossibile caricare le attività collegate.");
      },
    );
    return () => abort.abort();
  }, [path, expanded, cursor, revision, expire]);

  useEffect(() => {
    if (!mode || mode === "child") return;
    const abort = new AbortController();
    const params = new URLSearchParams({ q: query });
    if (candidateCursor) params.set("after", candidateCursor);
    request<Page<Candidate>>(path + "/candidates?" + params, {
      signal: abort.signal,
    }).then(
      (data) => {
        if (!abort.signal.aborted) setCandidates(data);
      },
      (cause) => {
        if (abort.signal.aborted) return;
        if (cause instanceof ApiError && cause.status === 401) expire();
        else setError("Impossibile caricare le attività disponibili.");
      },
    );
    return () => abort.abort();
  }, [path, mode, query, candidateCursor, revision, expire]);

  function choose(action: typeof mode) {
    setMode(action);
    setTarget("");
    setCandidates(null);
    setCandidateCursors([]);
    setQuery("");
  }

  async function mutate(
    url: string,
    method: "POST" | "PUT" | "DELETE",
    body: object | null,
    feedback: string,
  ) {
    if (pending.current) return;
    const encoded = body ? JSON.stringify(body) : undefined;
    const data = JSON.stringify([url, method, encoded]);
    if (receipt.current?.data !== data)
      receipt.current = { data, key: crypto.randomUUID() };
    const abort = new AbortController();
    pending.current = abort;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await request(url, {
        method,
        body: encoded,
        signal: abort.signal,
        headers:
          method === "POST"
            ? { "Idempotency-Key": receipt.current.key }
            : undefined,
      });
      if (abort.signal.aborted) return;
      receipt.current = null;
      choose(null);
      setCursors([]);
      setRevision((n) => n + 1);
      setMessage(feedback);
      changed();
    } catch (cause) {
      if (abort.signal.aborted) return;
      if (cause instanceof ApiError && cause.status === 401) expire();
      else if (cause instanceof ApiError && cause.status === 409) {
        setError(
          "Il collegamento creerebbe un ciclo o è già stato modificato. Riprova dopo aver verificato le relazioni.",
        );
        setRevision((n) => n + 1);
      } else
        setError(
          "Impossibile salvare il collegamento. Verifica l’attività selezionata.",
        );
    } finally {
      if (pending.current === abort) pending.current = null;
      if (!abort.signal.aborted) setBusy(false);
    }
  }

  function taskLabel(related: RelatedTask) {
    const current = activities.find(
      (candidate) => candidate.id === related.task_id,
    );
    const title = related.title + (related.milestone ? " · Traguardo" : "");
    return current ? (
      <button type="button" className="text-btn" onClick={() => open(current)}>
        {title}
      </button>
    ) : (
      <strong>{title}</strong>
    );
  }

  return (
    <section aria-label="Gerarchia e dipendenze">
      <button
        type="button"
        className="secondary"
        aria-expanded={expanded}
        disabled={busy}
        onClick={() => {
          setExpanded(!expanded);
          if (expanded) choose(null);
        }}
      >
        Gerarchia e dipendenze
      </button>
      {expanded && (
        <div className="task-links-panel">
          {!relationships && !error && (
            <p role="status">Caricamento delle attività collegate…</p>
          )}
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          {message && <p role="status">{message}</p>}
          {relationships && (
            <>
              {relationships.parent && (
                <p>Attività padre · {taskLabel(relationships.parent)}</p>
              )}
              {!!relationships.entries.length && (
                <ul className="list">
                  {relationships.entries.map((entry) => (
                    <li key={entry.id} className="task-row">
                      <div>
                        {taskLabel(entry)}
                        <br />
                        <small>
                          {directions[entry.kind]} ·{" "}
                          {statusLabels[entry.status]} · {displayDay(entry.due)}
                        </small>
                      </div>
                      {entry.kind === "prerequisite" &&
                        relationships.can_edit && (
                          <button
                            type="button"
                            className="secondary"
                            disabled={busy}
                            onClick={() =>
                              void mutate(
                                path + "/dependencies/" + entry.id,
                                "DELETE",
                                null,
                                "Dipendenza rimossa.",
                              )
                            }
                          >
                            Rimuovi dipendenza
                          </button>
                        )}
                    </li>
                  ))}
                </ul>
              )}
              {!relationships.parent && relationships.entries.length === 0 && (
                <p>Nessun collegamento tra attività.</p>
              )}
              <PageControls
                cursors={cursors}
                next={relationships.next}
                label="Pagine delle relazioni"
                select={(next) => {
                  setRelationships(null);
                  setCursors(next);
                }}
              />
              {relationships.can_edit && (
                <div className="toolbar">
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    aria-pressed={mode === "child"}
                    onClick={() => choose(mode === "child" ? null : "child")}
                  >
                    Nuova sottoattività
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    aria-pressed={mode === "parent"}
                    onClick={() => choose(mode === "parent" ? null : "parent")}
                  >
                    Imposta attività padre
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    aria-pressed={mode === "dependency"}
                    onClick={() =>
                      choose(mode === "dependency" ? null : "dependency")
                    }
                  >
                    Aggiungi dipendenza
                  </button>
                  {relationships.parent && (
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() =>
                        void mutate(
                          path + "/parent",
                          "PUT",
                          {
                            parent_id: null,
                            expected_relationship_id: relationships.parent?.id,
                          },
                          "Attività padre rimossa.",
                        )
                      }
                    >
                      Rimuovi attività padre
                    </button>
                  )}
                </div>
              )}
              {mode === "child" && (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    const fields = new FormData(event.currentTarget);
                    void mutate(
                      tasks,
                      "POST",
                      {
                        title: fields.get("title"),
                        due: fields.get("due"),
                        priority: task.priority,
                        project_id: task.project_id,
                        share_with_project: task.shared,
                        parent_id: task.id,
                      },
                      "Sottoattività creata.",
                    );
                  }}
                >
                  <label>
                    Titolo sottoattività
                    <input name="title" required maxLength={160} />
                  </label>
                  <label>
                    Scadenza sottoattività
                    <input
                      name="due"
                      type="date"
                      required
                      defaultValue={task.due}
                    />
                  </label>
                  <button className="primary" disabled={busy}>
                    Crea sottoattività
                  </button>
                </form>
              )}
              {(mode === "parent" || mode === "dependency") && (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (!target) return;
                    if (mode === "parent")
                      void mutate(
                        path + "/parent",
                        "PUT",
                        {
                          parent_id: target,
                          expected_relationship_id:
                            relationships.parent?.id ?? null,
                        },
                        "Attività padre salvata.",
                      );
                    else
                      void mutate(
                        path + "/dependencies",
                        "POST",
                        { task_id: target },
                        "Dipendenza aggiunta.",
                      );
                  }}
                >
                  <label>
                    Cerca attività
                    <input
                      type="search"
                      value={query}
                      maxLength={160}
                      onChange={(event) => {
                        setQuery(event.target.value);
                        setTarget("");
                        setCandidates(null);
                        setCandidateCursors([]);
                      }}
                    />
                  </label>
                  <label>
                    Attività da collegare
                    <select
                      required
                      disabled={busy || !candidates}
                      value={target}
                      onChange={(event) => setTarget(event.target.value)}
                    >
                      <option value="">
                        {candidates ? "Seleziona attività" : "Caricamento…"}
                      </option>
                      {candidates?.entries.map((candidate) => (
                        <option key={candidate.id} value={candidate.id}>
                          {candidate.title}
                        </option>
                      ))}
                    </select>
                  </label>
                  <PageControls
                    cursors={candidateCursors}
                    next={candidates?.next ?? null}
                    label="Pagine delle attività disponibili"
                    select={(next) => {
                      setCandidateCursors(next);
                      setCandidates(null);
                      setTarget("");
                    }}
                  />
                  <button className="primary" disabled={busy || !target}>
                    Salva collegamento
                  </button>
                </form>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
