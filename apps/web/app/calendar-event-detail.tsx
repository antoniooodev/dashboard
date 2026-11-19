import { useEffect, useEffectEvent, useRef, useState } from "react";
import { EventScheduleFields } from "./event-schedule";
import {
  scheduleLabel,
  localEventDay,
  ApiError,
  request,
  type CalendarEvent,
  type Project,
} from "./model";

export function CalendarEventDetail({
  path,
  projects,
  refresh,
  zone,
  expire,
  saved,
}: {
  path: string;
  projects: Map<string, Project>;
  refresh: number;
  zone: string;
  expire: () => void;
  saved: (day: string) => void;
}) {
  const [event, setEvent] = useState<CalendarEvent | null>(null);
  const [title, setTitle] = useState(""),
    [scheduleDirty, setScheduleDirty] = useState(false),
    [description, setDescription] = useState("");
  const [reload, setReload] = useState(0),
    [busy, setBusy] = useState(false),
    [conflict, setConflict] = useState(false),
    [confirmCancel, setConfirmCancel] = useState(false);
  const [error, setError] = useState("");
  const active = useRef(false);
  const form = useRef<HTMLFormElement>(null);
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
        scheduleDirty ||
        description !== event.description ||
        confirmCancel)
    ) {
      if (result.event_version !== event.event_version) reportConflict();
      return;
    }
    setEvent(result);
    setTitle(result.title);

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
      const fields = Object.fromEntries(new FormData(form.current!));
      await request(path, {
        method: "PUT",
        body: JSON.stringify(
          cancel
            ? { version: event.event_version, cancelled: true }
            : {
                version: event.event_version,
                title,
                ...fields,
                description,
              },
        ),
      });
      if (active.current)
        saved(
          cancel
            ? event.event_day
            : fields.starts_at
              ? localEventDay(String(fields.starts_at), zone)
              : String(fields.event_day),
        );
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
            ref={form}
            onSubmit={(e) => {
              e.preventDefault();
              if (!confirmCancel) void save(false);
            }}
          >
            <p>
              {projects.get(event.project_id)?.name} ·{" "}
              {event.starts_at ? scheduleLabel(event, zone) : "Tutto il giorno"}
            </p>
            <label>
              Titolo evento
              <input
                required
                maxLength={160}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </label>
            <EventScheduleFields
              key={event.id + ":" + event.event_version + ":" + reload}
              zone={zone}
              day={event.event_day}
              event={event}
              onDirty={setScheduleDirty}
            />
            <label>
              Descrizione
              <textarea
                rows={3}
                maxLength={2000}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </label>
            {scheduleDirty && (
              <p>
                Con la nuova programmazione gli invitati dovranno confermare di
                nuovo la partecipazione.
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
                      !scheduleDirty &&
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
            {event.starts_at && (
              <p>
                {scheduleLabel(event, zone)} · Fuso di origine:{" "}
                {event.time_zone}
              </p>
            )}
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
