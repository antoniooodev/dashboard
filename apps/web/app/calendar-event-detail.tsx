import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { EventScheduleFields } from "./event-schedule";
import { CalendarConflicts } from "./calendar-conflicts";
import {
  calendarAudience,
  calendarDateLabel,
  scheduleLabel,
  localEventDay,
  ApiError,
  request,
  type CalendarEvent,
  type Project,
} from "./model";

type EventDetail = CalendarEvent & { can_manage_participants?: boolean };
type ParticipantRoster = {
  version: number;
  participants: {
    id: string;
    name: string;
    organizer: boolean;
    invited: boolean;
  }[];
};

export function CalendarEventDetail({
  workspace,
  path,
  projects,
  refresh,
  zone,
  expire,
  saved,
  openMeeting,
}: {
  workspace: string;
  path: string;
  projects: Map<string, Project>;
  refresh: number;
  zone: string;
  expire: () => void;
  saved: (day: string) => void;
  openMeeting?: (id: string) => void;
}) {
  const [event, setEvent] = useState<EventDetail | null>(null);
  const [title, setTitle] = useState(""),
    [scheduleDirty, setScheduleDirty] = useState(false),
    [description, setDescription] = useState("");
  const [reload, setReload] = useState(0),
    [busy, setBusy] = useState(false),
    [conflict, setConflict] = useState(false),
    [confirmCancel, setConfirmCancel] = useState<"event" | "series" | null>(
      null,
    );
  const [error, setError] = useState("");
  const [participantsOpen, setParticipantsOpen] = useState(false);
  const [roster, setRoster] = useState<ParticipantRoster | "failed" | null>(
    null,
  );
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const participantsPanel = useId();
  const active = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const participantsDirty =
    roster &&
    roster !== "failed" &&
    roster.participants.some(
      (person) => person.invited !== selected.has(person.id),
    );
  const dirty =
    event &&
    (title !== event.title ||
      scheduleDirty ||
      description !== event.description ||
      participantsDirty);
  const retryRoster =
    roster === "failed" || (error && participantsDirty && !conflict);
  function reportConflict() {
    setConflict(true);
    setConfirmCancel(null);
    setError(
      "L’evento è cambiato. Copia le modifiche che vuoi conservare prima di ricaricare.",
    );
  }
  const applyResult = useEffectEvent((result: EventDetail) => {
    if (event && result.can_edit && (dirty || confirmCancel)) {
      if (result.event_version !== event.event_version) reportConflict();
      return;
    }
    if (
      result.event_version !== event?.event_version ||
      !result.can_manage_participants
    ) {
      setRoster(null);
      setSelected(new Set());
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
    request<EventDetail>(path, { signal: abort.signal }).then(
      (result) => {
        if (!abort.signal.aborted) applyResult(result);
      },
      (reason) => {
        if (abort.signal.aborted) return;
        setEvent(null);
        setRoster(null);
        setSelected(new Set());
        setConflict(false);
        setConfirmCancel(null);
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
  const receiveRoster = useEffectEvent((result: ParticipantRoster) => {
    if (result.version !== event?.event_version) {
      reportConflict();
      return;
    }
    setRoster(result);
    setSelected(
      new Set(
        result.participants
          .filter((person) => person.invited || person.organizer)
          .map((person) => person.id),
      ),
    );
  });
  const loadingRoster =
    participantsOpen &&
    event?.can_manage_participants &&
    !event.cancelled &&
    !roster &&
    !conflict;
  useEffect(() => {
    if (!loadingRoster) return;
    const abort = new AbortController();
    request<ParticipantRoster>(path + "/participants", {
      signal: abort.signal,
    }).then(
      (result) => {
        if (!abort.signal.aborted) receiveRoster(result);
      },
      (reason) => {
        if (abort.signal.aborted) return;
        if (reason instanceof ApiError && reason.status === 401) expire();
        else setRoster("failed");
      },
    );
    return () => abort.abort();
  }, [loadingRoster, path, expire]);

  async function save(cancel: boolean) {
    if (!event || busy || conflict) return;
    setBusy(true);
    setError("");
    try {
      const fields = Object.fromEntries(new FormData(form.current!));
      const cancelSeries = cancel && confirmCancel === "series";
      await request(cancelSeries ? path + "/series-cancellation" : path, {
        method: "PUT",
        body: JSON.stringify(
          cancel
            ? {
                version: event.event_version,
                ...(cancelSeries ? {} : { cancelled: true }),
              }
            : {
                version: event.event_version,
                title,
                ...fields,
                description,
                ...(participantsDirty && { participant_ids: [...selected] }),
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
        setRoster(null);
        setSelected(new Set());
        setError("L’evento non è più modificabile con i tuoi permessi.");
      } else if (
        reason instanceof ApiError &&
        reason.status === 400 &&
        participantsDirty
      ) {
        setError(
          "Verifica la programmazione o ricarica gli invitati se il team è cambiato.",
        );
        setParticipantsOpen(true);
      } else setError("Salvataggio non riuscito. Riprova.");
    } finally {
      if (active.current) setBusy(false);
    }
  }
  const edit = event?.can_edit && !event.cancelled;
  const audience = event && calendarAudience(event, projects);
  return (
    <>
      {event?.meeting_id && openMeeting && (
        <button
          type="button"
          className="secondary"
          onClick={() => openMeeting(event.meeting_id!)}
        >
          Apri riunione
        </button>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!event && !error && <p role="status">Caricamento evento…</p>}
      {event?.series_id && (
        <p>
          Evento ricorrente · Occorrenza {event.series_ordinal} di{" "}
          {event.series_size}
        </p>
      )}
      {event &&
        (edit ? (
          <form
            ref={form}
            className="composer-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!confirmCancel) void save(false);
            }}
          >
            <p className="composer-eyebrow">
              {audience} ·{" "}
              {event.starts_at
                ? scheduleLabel(event, zone)
                : event.event_day === event.last_day
                  ? "Tutto il giorno"
                  : calendarDateLabel(event)}
            </p>
            <label className="composer-title">
              <span className="visually-hidden">Titolo evento</span>
              <input
                required
                maxLength={160}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Titolo dell’evento"
              />
            </label>
            <label className="composer-body">
              <span className="visually-hidden">Descrizione</span>
              <textarea
                rows={2}
                maxLength={2000}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Aggiungi una descrizione o l’ordine del giorno"
              />
            </label>
            <EventScheduleFields
              composer
              key={event.id + ":" + event.event_version + ":" + reload}
              zone={zone}
              day={event.event_day}
              event={event}
              onDirty={setScheduleDirty}
            />
            <div className="composer-section">
              <CalendarConflicts
                key={event.event_version}
                workspace={workspace}
                zone={zone}
                eventId={event.id}
                expire={expire}
                project={event.project_id}
                workspaceEvent={
                  event.visibility === "workspace" &&
                  event.can_manage_participants
                }
                participantIds={participantsDirty ? [...selected] : undefined}
              />
            </div>
            {event.can_manage_participants && (
              <div className="composer-section">
                <button
                  type="button"
                  className="secondary"
                  aria-expanded={participantsOpen}
                  aria-controls={participantsPanel}
                  onClick={() => setParticipantsOpen(!participantsOpen)}
                >
                  Modifica invitati
                </button>
                <div id={participantsPanel} hidden={!participantsOpen}>
                  {participantsOpen && (
                    <fieldset
                      className="composer-people"
                      disabled={busy || conflict || confirmCancel !== null}
                    >
                      <legend>Invitati</legend>
                      {event.visibility === "workspace" && (
                        <p>
                          L’evento resta visibile al workspace. Solo le persone
                          selezionate ricevono l’invito e possono rispondere.
                        </p>
                      )}
                      {loadingRoster && (
                        <p role="status">Caricamento degli invitati…</p>
                      )}
                      {roster === "failed" && (
                        <p role="alert">Impossibile caricare gli invitati.</p>
                      )}
                      {roster && roster !== "failed" && (
                        <div className="people-list">
                          {roster.participants.map((person) => (
                            <label key={person.id} className="person-row">
                              <span
                                className="person-initials"
                                aria-hidden="true"
                              >
                                {[...person.name.trim()]
                                  .slice(0, 2)
                                  .join("")
                                  .toUpperCase()}
                              </span>
                              <input
                                type="checkbox"
                                checked={selected.has(person.id)}
                                disabled={person.organizer}
                                onChange={(e) => {
                                  const checked = e.currentTarget.checked;
                                  setSelected((current) => {
                                    const next = new Set(current);
                                    if (checked) next.add(person.id);
                                    else next.delete(person.id);
                                    return next;
                                  });
                                }}
                              />
                              <span>
                                {person.name}
                                {person.organizer && " (organizzatore)"}
                              </span>
                            </label>
                          ))}
                        </div>
                      )}
                      {retryRoster && (
                        <button
                          type="button"
                          className="secondary"
                          onClick={() => {
                            setRoster(null);
                            setError("");
                          }}
                        >
                          Ricarica invitati
                        </button>
                      )}
                    </fieldset>
                  )}
                </div>
              </div>
            )}
            {scheduleDirty && event.visibility !== "personal" && (
              <p className="composer-note">
                Con la nuova programmazione gli invitati dovranno confermare di
                nuovo la partecipazione.
              </p>
            )}
            {confirmCancel ? (
              <>
                <p role="status">
                  {confirmCancel === "series"
                    ? "Annullare questa occorrenza e tutte le successive?"
                    : event.visibility === "personal"
                      ? "Vuoi annullare questo evento personale?"
                      : "Vuoi annullare l’evento per tutti gli invitati?"}
                </p>
                <footer>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => setConfirmCancel(null)}
                  >
                    Mantieni evento
                  </button>
                  <button
                    type="button"
                    className="danger"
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
                  onClick={() => setConfirmCancel("event")}
                >
                  {event.series_id ? "Annulla occorrenza" : "Annulla evento"}
                </button>
                {event.series_id &&
                  (event.series_ordinal ?? 0) < (event.series_size ?? 0) && (
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy || conflict}
                      onClick={() => setConfirmCancel("series")}
                    >
                      Annulla anche le successive
                    </button>
                  )}
                <button
                  className="primary"
                  disabled={busy || conflict || !dirty}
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
              {audience} ·{" "}
              {!event.starts_at && event.event_day !== event.last_day
                ? calendarDateLabel(event)
                : new Intl.DateTimeFormat("it-IT", {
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
            setRoster(null);
            setSelected(new Set());
            setParticipantsOpen(false);
            setConflict(false);
            setConfirmCancel(null);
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
