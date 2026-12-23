"use client";

import { useEffect, useRef, useState } from "react";
import { EventScheduleFields } from "./event-schedule";
import {
  ApiError,
  displayDay,
  localEventDay,
  request,
  scheduleLabel,
} from "./model";
import { FreshLogin } from "./project-team";

type Resource = {
  id: string;
  name: string;
  kind: "room" | "equipment";
  location: string;
  active: boolean;
  revision: number;
};
type Booking = { id: string | null; starts_at: string; ends_at: string };

export function CalendarResources({
  workspace,
  day,
  zone,
  expire,
  selectDay,
  close,
}: {
  workspace: string;
  day: string;
  zone: string;
  expire: () => void;
  selectDay: (day: string) => void;
  close: () => void;
}) {
  const path = "workspaces/" + workspace + "/calendar/resources";
  const [catalog, setCatalog] = useState<{
    resources: Resource[];
    can_manage: boolean;
  } | null>(null);
  const [selected, setSelected] = useState("");
  const [bookings, setBookings] = useState<{
    key: string;
    entries: Booking[];
  } | null>(null);
  const [editor, setEditor] = useState<Resource | "create" | null>(null);
  const [cancel, setCancel] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const operation = useRef<AbortController>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const receipt = useRef<{ fingerprint: string; key: string }>(null);
  const resource =
    catalog?.resources.find(({ id }) => id === selected) ??
    catalog?.resources[0];
  const bookingPath = resource ? path + "/" + resource.id + "/bookings" : null;
  const bookingKey = bookingPath
    ? bookingPath + "?from=" + day + "&to=" + day
    : "";
  const entries = bookings?.key === bookingKey ? bookings.entries : null;

  useEffect(() => () => operation.current?.abort(), []);
  useEffect(() => heading.current?.focus(), []);

  useEffect(() => {
    const abort = new AbortController();
    request<NonNullable<typeof catalog>>(path, { signal: abort.signal }).then(
      (data) => {
        if (!abort.signal.aborted) setCatalog(data);
      },
      (reason) => {
        if (abort.signal.aborted) return;
        if (reason instanceof ApiError && reason.status === 401) expire();
        else setError("Impossibile caricare le risorse.");
      },
    );
    return () => abort.abort();
  }, [path, reload, expire]);

  useEffect(() => {
    if (!bookingKey) return;
    const abort = new AbortController();
    request<Booking[]>(bookingKey, { signal: abort.signal }).then(
      (entries) => {
        if (!abort.signal.aborted) setBookings({ key: bookingKey, entries });
      },
      (reason) => {
        if (abort.signal.aborted) return;
        if (reason instanceof ApiError && reason.status === 401) expire();
        else setError("Impossibile caricare le prenotazioni.");
      },
    );
    return () => abort.abort();
  }, [bookingKey, reload, expire]);

  async function mutate<T>(
    url: string,
    options: RequestInit,
    feedback: string,
    conflict: string,
    done: (value: T) => void,
  ) {
    if (operation.current) return;
    const abort = new AbortController();
    operation.current = abort;
    setBusy(true);
    setError("");
    setMessage("");
    setFresh(false);
    try {
      const value = await request<T>(url, { ...options, signal: abort.signal });
      if (abort.signal.aborted) return;
      done(value);
      setReload((count) => count + 1);
      setMessage(feedback);
    } catch (reason) {
      if (abort.signal.aborted) return;
      if (reason instanceof ApiError && reason.status === 401) expire();
      else if (reason instanceof ApiError && reason.status === 428)
        setFresh(true);
      else if (reason instanceof ApiError && reason.status === 409) {
        setError(conflict);
        setReload((count) => count + 1);
      } else if (reason instanceof ApiError && reason.status === 400)
        setError(
          "Verifica i dati inseriti. Le prenotazioni devono iniziare nel futuro.",
        );
      else setError("Operazione non riuscita. Riprova.");
    } finally {
      if (operation.current === abort) operation.current = null;
      if (!abort.signal.aborted) setBusy(false);
    }
  }

  const edited = editor === "create" ? null : editor;
  return (
    <section
      className="card calendar-resource-panel"
      aria-label="Sale e risorse"
    >
      <header className="card-header">
        <h2 ref={heading} tabIndex={-1}>
          Sale e risorse
        </h2>
        <div className="toolbar">
          {catalog?.can_manage && !editor && (
            <button
              type="button"
              className="secondary"
              onClick={() => setEditor("create")}
            >
              Aggiungi risorsa
            </button>
          )}
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={close}
          >
            Chiudi risorse
          </button>
        </div>
      </header>
      {message && <p role="status">{message}</p>}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {fresh && (
        <FreshLogin membership newTab confirmed={() => setFresh(false)} />
      )}
      {editor && (
        <form
          className="form"
          key={editor === "create" ? editor : editor.id + ":" + editor.revision}
          onSubmit={(event) => {
            event.preventDefault();
            const fields = new FormData(event.currentTarget);
            void mutate<{ id: string }>(
              edited ? path + "/" + edited.id : path,
              {
                method: edited ? "PUT" : "POST",
                body: JSON.stringify({
                  name: fields.get("name"),
                  kind: fields.get("kind"),
                  location: fields.get("location"),
                  ...(edited && {
                    revision: edited.revision,
                    active: fields.get("active") === "on",
                  }),
                }),
              },
              "Risorsa salvata.",
              "La risorsa è cambiata, il nome è già in uso o ci sono prenotazioni in corso.",
              ({ id }) => {
                setSelected(id);
                setEditor(null);
              },
            );
          }}
        >
          <label>
            Nome risorsa
            <input
              name="name"
              required
              maxLength={120}
              defaultValue={edited?.name}
            />
          </label>
          <label>
            Tipo risorsa
            <select name="kind" defaultValue={edited?.kind ?? "room"}>
              <option value="room">Sala</option>
              <option value="equipment">Attrezzatura</option>
            </select>
          </label>
          <label>
            Posizione
            <input
              name="location"
              maxLength={200}
              defaultValue={edited?.location}
            />
          </label>
          {edited && (
            <label>
              <input
                name="active"
                type="checkbox"
                defaultChecked={edited.active}
              />{" "}
              Prenotabile
            </label>
          )}
          <footer>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => setEditor(null)}
            >
              Chiudi modifica
            </button>
            <button className="primary" disabled={busy}>
              Salva risorsa
            </button>
          </footer>
        </form>
      )}
      {!catalog && !error && <p role="status">Caricamento delle risorse…</p>}
      {catalog && !resource && (
        <p className="empty">Nessuna risorsa disponibile.</p>
      )}
      {resource && (
        <div className="calendar-resource-details">
          <label>
            Risorsa
            <select
              value={resource.id}
              disabled={busy}
              onChange={(event) => {
                setSelected(event.target.value);
                setEditor(null);
                setCancel(null);
                setError("");
              }}
            >
              {catalog?.resources.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                  {item.active ? "" : " · Archiviata"}
                </option>
              ))}
            </select>
          </label>
          <p>
            {resource.kind === "room" ? "Sala" : "Attrezzatura"}
            {resource.location && " · " + resource.location}
          </p>
          {catalog?.can_manage && !editor && (
            <button
              type="button"
              className="secondary"
              onClick={() => setEditor(resource)}
            >
              Modifica risorsa
            </button>
          )}
          <h3>Prenotazioni · {displayDay(day)}</h3>
          {entries === null && !error && (
            <p role="status">Caricamento delle prenotazioni…</p>
          )}
          {entries?.length === 0 && (
            <p>Nessuna prenotazione per questo giorno.</p>
          )}
          {entries && entries.length > 0 && (
            <ul className="list">
              {entries.map((entry) => (
                <li className="task-row" key={entry.id ?? entry.starts_at}>
                  <span>
                    {entry.id ? "Tua prenotazione" : "Occupato"} ·{" "}
                    {scheduleLabel({ ...entry, time_zone: zone }, zone)}
                  </span>
                  {entry.id &&
                    Date.parse(entry.ends_at) > Date.now() &&
                    (cancel === entry.id ? (
                      <div className="toolbar">
                        <button
                          type="button"
                          className="secondary"
                          disabled={busy}
                          onClick={() => setCancel(null)}
                        >
                          Mantieni prenotazione
                        </button>
                        <button
                          type="button"
                          className="danger"
                          disabled={busy}
                          onClick={() =>
                            void mutate(
                              bookingPath + "/" + entry.id,
                              { method: "DELETE" },
                              "Prenotazione annullata.",
                              "La prenotazione è terminata.",
                              () => setCancel(null),
                            )
                          }
                        >
                          Conferma annullamento
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy}
                        onClick={() => setCancel(entry.id)}
                      >
                        Annulla prenotazione
                      </button>
                    ))}
                </li>
              ))}
            </ul>
          )}
          {resource.active && bookingPath && !editor && (
            <form
              className="form"
              key={resource.id + ":" + day}
              onSubmit={(event) => {
                event.preventDefault();
                const fields = new FormData(event.currentTarget);
                const first = String(fields.get("starts_at") ?? "");
                const body = JSON.stringify({
                  starts_at: first,
                  ends_at: fields.get("ends_at"),
                });
                const fingerprint = bookingPath + body;
                if (receipt.current?.fingerprint !== fingerprint)
                  receipt.current = { fingerprint, key: crypto.randomUUID() };
                void mutate(
                  bookingPath,
                  {
                    method: "POST",
                    body,
                    headers: { "Idempotency-Key": receipt.current.key },
                  },
                  "Prenotazione confermata.",
                  "La risorsa è già occupata in questo intervallo.",
                  () => {
                    receipt.current = null;
                    selectDay(localEventDay(first, zone));
                  },
                );
              }}
            >
              <EventScheduleFields day={day} zone={zone} timedOnly booking />
              <footer>
                <button className="primary" disabled={busy}>
                  Prenota risorsa
                </button>
              </footer>
            </form>
          )}
        </div>
      )}
    </section>
  );
}
