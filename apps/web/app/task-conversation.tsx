"use client";

import { useEffect, useRef, useState } from "react";
import { ApiError, request } from "./model";
import { NoteAttachments } from "./note-attachments";

type CommentPage = {
  items: { id: string; body: string; author: string; created_at: string }[];
  next: string | null;
};

function TaskComments({
  path,
  timezone,
  refresh,
  expire,
}: {
  path: string;
  timezone: string;
  refresh: number;
  expire: () => void;
}) {
  const [cursors, setCursors] = useState<string[]>([]);
  const [data, setData] = useState<CommentPage | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [reload, setReload] = useState(0);
  const submission = useRef<{ body: string; key: string }>(null);
  const before = cursors.at(-1);
  const base = path + "/comments";

  useEffect(() => {
    const abort = new AbortController();
    setData(null);
    request<CommentPage>(base + (before ? "?before=" + before : ""), {
      signal: abort.signal,
    }).then(
      (response) => {
        if (!abort.signal.aborted) {
          setData(response);
          setError("");
        }
      },
      (failure: unknown) => {
        if (abort.signal.aborted) return;
        if (failure instanceof ApiError && failure.status === 401) expire();
        else setError("Commenti non disponibili.");
      },
    );
    return () => abort.abort();
  }, [base, before, expire, refresh, reload]);

  async function post() {
    const body = draft.trim();
    if (!body || busy) return;
    if (submission.current?.body !== body)
      submission.current = { body, key: crypto.randomUUID() };
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await request(base, {
        method: "POST",
        headers: { "Idempotency-Key": submission.current.key },
        body: JSON.stringify({ body }),
      });
      submission.current = null;
      setDraft("");
      setCursors([]);
      setReload((n) => n + 1);
      setStatus("Commento pubblicato.");
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) expire();
      else setError("Impossibile pubblicare il commento. Riprova.");
    } finally {
      setBusy(false);
    }
  }

  const next = data?.next;
  return (
    <section className="task-comments" aria-label="Commenti">
      <h3>Commenti</h3>
      {error && (
        <p role="alert" className="error">
          {error}{" "}
          {!data && (
            <button
              className="secondary"
              type="button"
              onClick={() => {
                setError("");
                setReload((n) => n + 1);
              }}
            >
              Riprova
            </button>
          )}
        </p>
      )}
      {!data && !error && <p role="status">Caricamento commenti…</p>}
      {data && (
        <>
          {data.items.length === 0 && <p>Nessun commento.</p>}
          <ul>
            {data.items.map((item) => (
              <li key={item.id}>
                <strong>{item.author}</strong>{" "}
                <time dateTime={item.created_at}>
                  {new Date(item.created_at).toLocaleString("it-IT", {
                    dateStyle: "short",
                    timeStyle: "short",
                    timeZone: timezone,
                  })}
                </time>
                <p>{item.body}</p>
              </li>
            ))}
          </ul>
          <div className="task-link-pagination">
            {before && (
              <button
                className="secondary"
                type="button"
                onClick={() => setCursors((p) => p.slice(0, -1))}
              >
                Più recenti
              </button>
            )}
            {next && (
              <button
                className="secondary"
                type="button"
                onClick={() => setCursors((p) => [...p, next])}
              >
                Precedenti
              </button>
            )}
          </div>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void post();
            }}
          >
            <label>
              Nuovo commento
              <textarea
                className="task-description"
                rows={3}
                maxLength={4000}
                value={draft}
                disabled={busy}
                onChange={(event) => setDraft(event.target.value)}
                required
              />
            </label>
            <button className="primary" disabled={busy || !draft.trim()}>
              Pubblica commento
            </button>
          </form>
        </>
      )}
      <p role="status">{status}</p>
    </section>
  );
}

export function TaskConversation({
  path,
  timezone,
  refresh,
  expire,
  canUpload,
  storage,
  expanded = false,
}: {
  path: string;
  timezone: string;
  refresh: number;
  expire: () => void;
  canUpload: boolean;
  storage: boolean;
  expanded?: boolean;
}) {
  const [open, setOpen] = useState(expanded);
  return (
    <details
      className="task-conversation task-history"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>{storage ? "Commenti e allegati" : "Commenti"}</summary>
      {open && (
        <>
          <TaskComments
            path={path}
            timezone={timezone}
            refresh={refresh}
            expire={expire}
          />
          {storage && (
            <NoteAttachments
              path={path}
              owned={canUpload}
              task
              refresh={refresh}
            />
          )}
        </>
      )}
    </details>
  );
}
