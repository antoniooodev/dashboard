"use client";

import { useEffect, useState } from "react";
import { ApiError, displayDay, request } from "../../model";

type GuestProject = {
  workspace_id: string;
  project_id: string;
  name: string;
  expires_at: string;
};
type GuestContent = {
  name: string;
  tasks:
    { id: string; title: string; due: string; completed: boolean }[] | null;
  calendar:
    | {
        id: string;
        title: string;
        event_day: string | null;
        starts_at: string | null;
      }[]
    | null;
  notes: { id: string; title: string; content: string }[] | null;
};
const path = "me/guest-projects";

export default function GuestProjectsPage() {
  const [items, setItems] = useState<GuestProject[] | null>(null);
  const [selection, setSelection] = useState("");
  const [detail, setDetail] = useState<GuestContent | null>(null);
  const [problem, setProblem] = useState(0);
  const [generation, reload] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    const update = () => {
      setDetail(null);
      reload((value) => value + 1);
    };
    window.addEventListener("focus", update);
    request<{ items: GuestProject[] }>(path, { signal: abort.signal }).then(
      (result) => {
        if (!abort.signal.aborted) setItems(result.items);
      },
      (error) => {
        if (!abort.signal.aborted)
          setProblem(error instanceof ApiError ? error.status : 500);
      },
    );
    return () => {
      abort.abort();
      window.removeEventListener("focus", update);
    };
  }, [generation]);
  useEffect(() => {
    if (!selection) return;
    const abort = new AbortController();
    request<GuestContent>(path + "/" + selection, {
      signal: abort.signal,
    }).then(
      (result) => {
        if (!abort.signal.aborted) {
          setDetail(result);
          setProblem(0);
        }
      },
      (error) => {
        if (!abort.signal.aborted) {
          setDetail(null);
          setProblem(error instanceof ApiError ? error.status : 500);
        }
      },
    );
    return () => abort.abort();
  }, [selection, generation]);

  return (
    <main className="content workspace-governance">
      <header className="page-heading">
        <h1>Accessi ospite</h1>
        <a href="/" className="secondary">
          Torna a Forma
        </a>
      </header>
      <section className="card">
        {problem === 401 ? (
          <p role="alert">Accedi a Forma per aprire i progetti condivisi.</p>
        ) : (
          problem !== 0 && (
            <p role="alert">L’accesso al progetto non è disponibile.</p>
          )
        )}
        {!items && !problem && <p role="status">Caricamento dei progetti…</p>}
        {items &&
          (items.length ? (
            <ul className="list">
              {items.map((item) => {
                const key = item.workspace_id + "/" + item.project_id;
                return (
                  <li key={key}>
                    <button
                      className="secondary"
                      aria-pressed={key === selection}
                      onClick={() => {
                        if (key !== selection) {
                          setProblem(0);
                          setDetail(null);
                          setSelection(key);
                        }
                      }}
                    >
                      {item.name}
                    </button>
                    <small>
                      Fino al{" "}
                      {new Date(item.expires_at).toLocaleString("it-IT")}
                    </small>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p>Nessun progetto condiviso.</p>
          ))}
      </section>
      {detail && (
        <section className="card">
          <h2>{detail.name}</h2>
          {detail.tasks && (
            <>
              <h3>Attività</h3>
              <ul>
                {detail.tasks.map((task) => (
                  <li key={task.id}>
                    {task.title} · {displayDay(task.due)}
                    {task.completed && " · Completata"}
                  </li>
                ))}
              </ul>
            </>
          )}
          {detail.calendar && (
            <>
              <h3>Calendario</h3>
              <ul>
                {detail.calendar.map((event) => (
                  <li key={event.id}>
                    {event.title}
                    {event.event_day && " · " + displayDay(event.event_day)}
                    {event.starts_at &&
                      " · " + new Date(event.starts_at).toLocaleString("it-IT")}
                  </li>
                ))}
              </ul>
            </>
          )}
          {detail.notes && (
            <>
              <h3>Note</h3>
              <ul>
                {detail.notes.map((note) => (
                  <li key={note.id}>
                    <h4>{note.title}</h4>
                    <p>{note.content}</p>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}
    </main>
  );
}
