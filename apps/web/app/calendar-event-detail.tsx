import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ApiError, request, type CalendarEvent, type Project } from "./model";

export function CalendarEventDetail({
  path,
  projects,
  refresh,
  expire,
  saved,
}: {
  path: string;
  projects: Map<string, Project>;
  refresh: number;
  expire: () => void;
  saved: (day: string) => void;
}) {
  const [event, setEvent] = useState<CalendarEvent | null>(null);
  const [title, setTitle] = useState(""),
    [day, setDay] = useState(""),
    [description, setDescription] = useState("");
  const [reload, setReload] = useState(0),
    [busy, setBusy] = useState(false),
    [conflict, setConflict] = useState(false),
    [confirmCancel, setConfirmCancel] = useState(false);
  const [error, setError] = useState("");
  const active = useRef(false);
  function reportConflict() {
    setConflict(true);
    setConfirmCancel(false);
    setError(
      "L’evento è cambiato. Copia le modifiche che vuoi conservare prima di ricaricare.",
    );
  }
  const applyResult = useEffectEvent((result: CalendarEvent) => {
    if (
      event &&
      projects.get(result.project_id)?.can_manage &&
      (title !== event.title ||
        day !== event.event_day ||
        description !== event.description ||
        confirmCancel)
    ) {
      if (result.event_version !== event.event_version) reportConflict();
      return;
    }
    setEvent(result);
    setTitle(result.title);
    setDay(result.event_day);
    setDescription(result.description);
    setConflict(false);
    setError("");
  });
  useEffect(() => {
    active.current = true;
    const abort = new AbortController();
    request<CalendarEvent>(path, { signal: abort.signal }).then(
      (result) => {
        if (!abort.signal.aborted) applyResult(result);
      },
      (reason) => {
        if (abort.signal.aborted) return;
        setEvent(null);
        setConflict(false);
        setConfirmCancel(false);
        if (reason instanceof ApiError && reason.status === 401) expire();
        else
          setError(
            "Impossibile aprire l’evento. Potrebbe non essere più disponibile.",
          );
      },
    );
    return () => {
      active.current = false;
      abort.abort();
    };
  }, [path, reload, refresh, expire]);
  async function save(cancel: boolean) {
    if (!event || busy || conflict) return;
    setBusy(true);
    setError("");
    try {
      await request(path, {
        method: "PUT",
        body: JSON.stringify(
          cancel
            ? { version: event.event_version, cancelled: true }
            : {
                version: event.event_version,
                title,
                event_day: day,
                description,
              },
        ),
      });
      if (active.current) saved(cancel ? event.event_day : day);
    } catch (reason) {
      if (!active.current) return;
      if (reason instanceof ApiError && reason.status === 401) expire();
      else if (reason instanceof ApiError && reason.status === 409) {
        reportConflict();
      } else if (
        reason instanceof ApiError &&
        (reason.status === 404 || reason.status === 403)
      ) {
        setEvent(null);
        setError("L’evento non è più modificabile con i tuoi permessi.");
      } else setError("Salvataggio non riuscito. Riprova.");
    } finally {
      if (active.current) setBusy(false);
    }
  }
  const edit =
    event && !event.cancelled && projects.get(event.project_id)?.can_manage;
  return (
    <>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!event && !error && <p role="status">Caricamento evento…</p>}
      {event &&
        (edit ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!confirmCancel) void save(false);
            }}
          >
            <p>{projects.get(event.project_id)?.name} · Tutto il giorno</p>
            <label>
              Titolo evento
              <input
                required
                maxLength={160}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </label>
            <label>
              Data evento
              <input
                type="date"
                required
                min="0001-01-01"
                max="9999-12-31"
                value={day}
                onChange={(e) => setDay(e.target.value)}
              />
            </label>
            <label>
              Descrizione
              <textarea
                rows={3}
                maxLength={2000}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </label>
            {day !== event.event_day && (
              <p>
                Con la nuova data gli invitati dovranno confermare di nuovo la
                partecipazione.
              </p>
            )}
            {confirmCancel ? (
              <>
                <p role="status">
                  Vuoi annullare l’evento per tutti gli invitati?
                </p>
                <footer>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => setConfirmCancel(false)}
                  >
                    Mantieni evento
                  </button>
                  <button
                    type="button"
                    className="primary"
                    disabled={busy}
                    onClick={() => void save(true)}
                  >
                    Conferma annullamento
                  </button>
                </footer>
              </>
            ) : (
              <footer>
                <button
                  type="button"
                  className="secondary"
                  disabled={busy || conflict}
                  onClick={() => setConfirmCancel(true)}
                >
                  Annulla evento
                </button>
                <button
                  className="primary"
                  disabled={
                    busy ||
                    conflict ||
                    (title === event.title &&
                      day === event.event_day &&
                      description === event.description)
                  }
                >
                  Salva modifiche
                </button>
              </footer>
            )}
          </form>
        ) : (
          <div className="event-details">
            <h3>{event.title}</h3>
            <p>
              {projects.get(event.project_id)?.name} ·{" "}
              {new Intl.DateTimeFormat("it-IT", {
                dateStyle: "long",
                timeZone: "UTC",
              }).format(new Date(event.event_day + "T00:00:00Z"))}
            </p>
            {event.cancelled && <strong>Evento annullato</strong>}
            {event.description && <p>{event.description}</p>}
          </div>
        ))}
      {(conflict || (!event && error)) && (
        <button
          type="button"
          className="secondary"
          onClick={() => {
            setEvent(null);
            setConflict(false);
            setConfirmCancel(false);
            setError("");
            setReload((n) => n + 1);
          }}
        >
          {conflict ? "Scarta la bozza e ricarica" : "Riprova"}
        </button>
      )}
    </>
  );
}
