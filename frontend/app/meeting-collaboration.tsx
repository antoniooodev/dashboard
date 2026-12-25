"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, request } from "./model";

const reactions = {
  like: "Mi piace",
  clap: "Applauso",
  heart: "Cuore",
};

type Reaction = keyof typeof reactions;
type Message = {
  id: string;
  body: string;
  author: string;
  reactions: { reaction: Reaction; count: number; mine: boolean }[];
};
type RoomMessages = { items: Message[]; can_moderate: boolean };

export function MeetingChat({
  path,
  expire,
}: {
  path: string;
  expire: () => void;
}) {
  const [room, setRoom] = useState<RoomMessages | null>(null);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const pending = useRef<{ id: string; body: string } | null>(null);

  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const current = await request<RoomMessages>(path + "/messages", {
          signal,
        });
        if (!signal?.aborted) setRoom(current);
      } catch (error) {
        if (signal?.aborted) return;
        if (error instanceof ApiError && error.status === 401) expire();
        if (error instanceof ApiError && [403, 404].includes(error.status)) {
          setRoom(null);
          setBody("");
          setStatus("La chat della sala non è disponibile.");
        }
      }
    },
    [path, expire],
  );

  useEffect(() => {
    const controller = new AbortController();
    const load = () => {
      if (!document.hidden) void refresh(controller.signal);
    };
    load();
    const interval = window.setInterval(load, 2500);
    document.addEventListener("visibilitychange", load);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", load);
    };
  }, [refresh]);

  async function mutate(
    url: string,
    method: "PUT" | "DELETE",
    value?: unknown,
  ) {
    setBusy(true);
    setStatus("");
    try {
      await request(url, {
        method,
        body: value === undefined ? undefined : JSON.stringify(value),
      });
      await refresh();
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) expire();
      setStatus(
        error instanceof ApiError && error.status === 429
          ? "Attendi qualche secondo prima di inviare altri messaggi."
          : "Impossibile aggiornare la chat della sala.",
      );
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card" aria-labelledby="meeting-chat-title">
      <h2 id="meeting-chat-title">Chat della sala</h2>
      <p role="status">{status}</p>
      {room && (
        <>
          <ul className="list">
            {room.items.map((item) => (
              <li key={item.id} className="agenda-row">
                <div className="row-body">
                  <strong>{item.author}</strong>
                  <p className="meeting-agenda">{item.body}</p>
                  <div className="toolbar">
                    {Object.entries(reactions).map(([key, label]) => {
                      const reaction = item.reactions.find(
                        (entry) => entry.reaction === key,
                      );
                      return (
                        <button
                          key={key}
                          type="button"
                          className="secondary"
                          disabled={busy}
                          aria-pressed={reaction?.mine ?? false}
                          onClick={() =>
                            void mutate(
                              path +
                                "/messages/" +
                                item.id +
                                "/reactions/" +
                                key,
                              "PUT",
                              { active: !reaction?.mine },
                            )
                          }
                        >
                          {label}
                          {reaction ? " " + reaction.count : ""}
                        </button>
                      );
                    })}
                    {room.can_moderate && (
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy}
                        onClick={() =>
                          void mutate(path + "/messages/" + item.id, "DELETE")
                        }
                      >
                        Rimuovi messaggio
                      </button>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
          <form
            onSubmit={async (event) => {
              event.preventDefault();
              const value = body.trim();
              if (!value || busy) return;
              if (pending.current?.body !== value)
                pending.current = { id: crypto.randomUUID(), body: value };
              if (
                await mutate(path + "/messages/" + pending.current.id, "PUT", {
                  body: value,
                })
              ) {
                setBody("");
                pending.current = null;
              }
            }}
          >
            <label>
              Messaggio alla sala
              <textarea
                value={body}
                disabled={busy}
                onChange={(event) => setBody(event.target.value)}
                maxLength={2000}
                required
              />
            </label>
            <button
              type="submit"
              className="primary"
              disabled={busy || !body.trim()}
            >
              Invia messaggio
            </button>
          </form>
        </>
      )}
    </section>
  );
}

type Note = { id: string; title: string };
type ActionItem = {
  id: string;
  title: string;
  task_id: string | null;
  converted: boolean;
};
type Minutes = {
  revision: number;
  summary: string;
  decisions: string;
  note_id: string | null;
  can_edit: boolean;
  actions: ActionItem[];
};

export function MeetingMinutes({
  path,
  workspace,
  meeting,
  project,
  date,
  expire,
  changed,
}: {
  path: string;
  workspace: string;
  meeting: string;
  project: string | null;
  date: string;
  expire: () => void;
  changed: () => void;
}) {
  const minutesPath = path + "/minutes";
  const [value, setValue] = useState<Minutes | null>(null);
  const [summary, setSummary] = useState("");
  const [decisions, setDecisions] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [notes, setNotes] = useState<Note[]>([]);
  const [noteQuery, setNoteQuery] = useState("");
  const [action, setAction] = useState("");
  const [selected, setSelected] = useState<ActionItem | null>(null);
  const [due, setDue] = useState(date);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const pending = useRef<{ id: string; title: string } | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal, reset = false) => {
      try {
        const received = await request<Minutes>(minutesPath, { signal });
        if (signal?.aborted) return;
        setValue(received);
        if (reset) {
          setSummary(received.summary);
          setDecisions(received.decisions);
          setNote(received.note_id);
        }
      } catch (error) {
        if (
          !signal?.aborted &&
          error instanceof ApiError &&
          error.status === 401
        )
          expire();
      }
    },
    [minutesPath, expire],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal, true);
    return () => controller.abort();
  }, [load]);

  async function mutate(
    url: string,
    method: "PUT" | "POST",
    body: object,
    ok: string,
    key?: string,
  ) {
    setBusy(true);
    setStatus("");
    try {
      await request(url, {
        method,
        body: JSON.stringify(body),
        headers: key ? { "Idempotency-Key": key } : undefined,
      });
      await load(undefined, url === minutesPath);
      setStatus(ok);
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) expire();
      setStatus(
        error instanceof ApiError && error.status === 409
          ? "Il verbale è cambiato. Ricaricalo prima di riprovare."
          : "Impossibile completare l’operazione.",
      );
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function findNotes() {
    try {
      const data = await request<{ items: Note[] }>(
        "workspaces/" +
          workspace +
          "/search?" +
          new URLSearchParams({ q: noteQuery.trim(), type: "notes" }),
      );
      setNotes(data.items);
      if (!data.items.length) setStatus("Nessuna nota trovata.");
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) expire();
      else setStatus("Impossibile cercare le note.");
    }
  }

  if (!value || (!value.can_edit && !value.revision)) return null;
  return (
    <section className="card" aria-labelledby="meeting-minutes-title">
      <h2 id="meeting-minutes-title">Verbale</h2>
      {value.can_edit ? (
        <form
          className="list"
          onSubmit={(event) => {
            event.preventDefault();
            void mutate(
              minutesPath,
              "PUT",
              { revision: value.revision, summary, decisions, note_id: note },
              "Verbale salvato.",
            );
          }}
        >
          <label>
            Riepilogo
            <textarea
              value={summary}
              onChange={(event) => setSummary(event.target.value)}
              maxLength={12000}
            />
          </label>
          <label>
            Decisioni
            <textarea
              value={decisions}
              onChange={(event) => setDecisions(event.target.value)}
              maxLength={8000}
            />
          </label>
          <div className="toolbar">
            <label>
              Cerca nota
              <input
                type="search"
                value={noteQuery}
                maxLength={160}
                onChange={(event) => setNoteQuery(event.target.value)}
              />
            </label>
            <button
              type="button"
              className="secondary"
              disabled={!noteQuery.trim() || busy}
              onClick={() => void findNotes()}
            >
              Cerca nota
            </button>
          </div>
          {notes.length > 0 && (
            <label>
              Nota da collegare
              <select
                value={notes.some(({ id }) => id === note) ? (note ?? "") : ""}
                onChange={(event) => setNote(event.target.value || null)}
              >
                <option value="">Scegli una nota</option>
                {notes.map(({ id, title }) => (
                  <option key={id} value={id}>
                    {title}
                  </option>
                ))}
              </select>
            </label>
          )}
          {note && (
            <div className="toolbar">
              <a
                href={
                  "/precedente?" + new URLSearchParams({ w: workspace, note })
                }
              >
                Apri nota collegata
              </a>
              <button
                type="button"
                className="secondary"
                onClick={() => setNote(null)}
              >
                Rimuovi collegamento
              </button>
            </div>
          )}
          <div className="toolbar">
            <button type="submit" className="primary" disabled={busy}>
              Salva verbale
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => void load(undefined, true)}
            >
              Ricarica verbale
            </button>
          </div>
        </form>
      ) : (
        <>
          {value.summary && <p className="meeting-agenda">{value.summary}</p>}
          {value.decisions && (
            <>
              <h3>Decisioni</h3>
              <p className="meeting-agenda">{value.decisions}</p>
            </>
          )}
          {value.note_id && (
            <a
              href={
                "/precedente?" +
                new URLSearchParams({ w: workspace, note: value.note_id })
              }
            >
              Apri nota collegata
            </a>
          )}
        </>
      )}
      {value.revision > 0 && (
        <>
          <h3>Azioni</h3>
          <ul className="list">
            {value.actions.map((item) => (
              <li className="agenda-row" key={item.id}>
                <span className="row-body">{item.title}</span>
                {item.converted ? (
                  <small>Attività creata</small>
                ) : (
                  value.can_edit &&
                  project && (
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => setSelected(item)}
                    >
                      Crea attività
                    </button>
                  )
                )}
              </li>
            ))}
          </ul>
          {selected && project && (
            <form
              onSubmit={async (event) => {
                event.preventDefault();
                if (
                  await mutate(
                    "workspaces/" + workspace + "/tasks",
                    "POST",
                    {
                      title: selected.title,
                      due,
                      priority: "Media",
                      project_id: project,
                      meeting_action: {
                        meeting_id: meeting,
                        item_id: selected.id,
                      },
                    },
                    "Attività creata.",
                    selected.id,
                  )
                ) {
                  setSelected(null);
                  changed();
                }
              }}
            >
              <fieldset disabled={busy}>
                <legend>{selected.title}</legend>
                <label>
                  Scadenza
                  <input
                    type="date"
                    required
                    value={due}
                    onChange={(event) => setDue(event.target.value)}
                  />
                </label>
                <div className="toolbar">
                  <button type="submit" className="primary">
                    Conferma attività
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setSelected(null)}
                  >
                    Annulla
                  </button>
                </div>
              </fieldset>
            </form>
          )}
          {value.can_edit && (
            <form
              onSubmit={async (event) => {
                event.preventDefault();
                const title = action.trim();
                if (!title || busy) return;
                if (pending.current?.title !== title)
                  pending.current = { id: crypto.randomUUID(), title };
                if (
                  await mutate(
                    minutesPath + "/actions/" + pending.current.id,
                    "PUT",
                    { title },
                    "Azione aggiunta.",
                  )
                ) {
                  setAction("");
                  pending.current = null;
                }
              }}
            >
              <label>
                Nuova azione
                <input
                  required
                  maxLength={160}
                  value={action}
                  onChange={(event) => setAction(event.target.value)}
                />
              </label>
              <button
                type="submit"
                className="secondary"
                disabled={busy || !action.trim()}
              >
                Aggiungi azione
              </button>
            </form>
          )}
        </>
      )}
      <p role="status">{status}</p>
    </section>
  );
}
