"use client";

import { useState } from "react";
import { calendarAudience, request } from "../../model";
import { meetingScreen, ScreenLink } from "../screen-link";
import { Face } from "../person";
import { Problem, Sheet, SheetStatus } from "../sheet";
import { eventDays, fullDayLabel, sentence, timeLabel } from "../week";
import { useAction, useResource, useWorkspace } from "../workspace";
import type { EventDetail } from "./event-form";

const answers = [
  ["accepted", "Partecipo"],
  ["tentative", "Forse"],
  ["declined", "Non partecipo"],
] as const;

/** Cancelling reaches everyone invited, so it asks once more. */
function Changes({ event }: { event: EventDetail }) {
  const { id: workspace, open, refresh } = useWorkspace();
  const [asked, setAsked] = useState(false);
  const { run, busy, problem } = useAction(refresh);
  const base = `workspaces/${workspace}/calendar/events/${event.id}`;
  const cancel = (series: boolean) =>
    run(() =>
      request(base + (series ? "/series-cancellation" : ""), {
        method: "PUT",
        body: JSON.stringify({
          version: event.event_version,
          ...(!series && { cancelled: true }),
        }),
      }),
    );
  const following =
    event.series_id && (event.series_ordinal ?? 0) < (event.series_size ?? 0);
  return (
    <div>
      {asked ? (
        <div
          className="confirm"
          role="group"
          aria-label="Annullare l’appuntamento?"
        >
          <p>
            {event.visibility === "personal"
              ? "Lo annulli? Non si può ripristinare."
              : "Lo annulli? Chi è invitato riceve un avviso e non si può ripristinare."}
          </p>
          <div className="actions">
            <button
              type="button"
              className="button primary"
              disabled={busy}
              onClick={() => void cancel(false)}
            >
              {following ? "Annulla solo questo" : "Annulla l’appuntamento"}
            </button>
            {following && (
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() => void cancel(true)}
              >
                Annulla questo e i successivi
              </button>
            )}
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => setAsked(false)}
            >
              Lascialo in agenda
            </button>
          </div>
        </div>
      ) : (
        <div className="actions">
          <button
            type="button"
            className="button"
            data-opens={"event-edit:" + event.id}
            onClick={() => open("event-edit:" + event.id)}
          >
            Modifica
          </button>
          <button
            type="button"
            className="button"
            onClick={() => setAsked(true)}
          >
            Annulla appuntamento
          </button>
        </div>
      )}
      <Problem>{problem}</Problem>
    </div>
  );
}

export function EventSheet({ id }: { id: string }) {
  const workspace = useWorkspace();
  const { events, projects, overview, zone, revision, refresh } = workspace;
  const listed: EventDetail | undefined = events.find(
    (event) => event.id === id,
  );
  const base = `workspaces/${workspace.id}/calendar/events/`;
  // Events imported from Google or Outlook exist only in the list.
  const path = listed?.external_provider ? null : base + id;
  const { data, error, retry } = useResource<EventDetail>(path, revision);
  const event = data ?? (error === undefined ? listed : undefined);
  const roster = useResource<{
    participants: { id: string; name: string; invited: boolean }[];
  }>(
    event?.can_manage_participants &&
      event.visibility !== "personal" &&
      !event.cancelled
      ? base + id + "/participants"
      : null,
    // The service refuses the list of a cancelled event, so wait for its state.
    event?.event_version ?? 0,
  );
  const { run, busy, problem } = useAction(refresh);

  const project = event && projects.get(event.project_id ?? "");
  const invited = roster.data?.participants.filter((person) => person.invited);
  const answer = (response: (typeof answers)[number][0]) =>
    run(() =>
      request(base + id + "/rsvp", {
        method: "PUT",
        body: JSON.stringify({ response, version: event?.version }),
      }),
    );
  let when = "";
  if (event) {
    const [first, last] = eventDays(event, zone);
    when =
      fullDayLabel(first) + (last === first ? "" : " – " + fullDayLabel(last));
    if (event.starts_at && event.ends_at)
      when += `, ${timeLabel(event.starts_at, zone)}\u2060–\u2060${timeLabel(event.ends_at, zone)}`;
  }
  return (
    <Sheet
      title={event?.title ?? "Evento"}
      kind={sentence(
        (project ? project.name + ", " : "") +
          (event?.meeting_id ? "riunione" : "evento"),
      )}
      project={project}
      object="calendar"
    >
      {!event ? (
        <SheetStatus error={error} retry={retry} />
      ) : (
        <div>
          <p className="when">{sentence(when)}</p>
          {event.cancelled && (
            <p className="problem">L’evento è stato annullato.</p>
          )}
          <dl className="facts">
            <dt>Con</dt>
            <dd>
              {event.external_provider ? (
                "Calendario esterno collegato"
              ) : event.visibility === "personal" ? (
                "Solo tu"
              ) : invited?.length ? (
                <ul className="attendees">
                  {invited.map((person) => (
                    <li key={person.id}>
                      <Face person={person} workspace={workspace.id} />
                      {person.name}
                    </li>
                  ))}
                </ul>
              ) : (
                calendarAudience(event, projects)
              )}
            </dd>
            {event.series_id && (
              <>
                <dt>Si ripete</dt>
                <dd>
                  {event.series_ordinal} di {event.series_size}
                </dd>
              </>
            )}
            {event.starts_at && event.time_zone && event.time_zone !== zone && (
              <>
                <dt>Fuso d’origine</dt>
                <dd>{event.time_zone.replaceAll("_", " ")}</dd>
              </>
            )}
          </dl>
          {event.description && (
            <div>
              <h3 className="linked-title">Descrizione</h3>
              <p className="prose">{event.description}</p>
            </div>
          )}
          {event.response && !event.cancelled && (
            <div
              className={
                "choices track" + (event.response === "pending" ? " asked" : "")
              }
              role="group"
              aria-label="La tua risposta"
            >
              {answers.map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={event.response === value}
                  disabled={busy}
                  onClick={() => void answer(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          <Problem>{problem}</Problem>
          {event.meeting_id && overview.modules.meetings && (
            <div className="actions">
              <ScreenLink
                className="button primary"
                href={meetingScreen(workspace.id, {
                  meeting: event.meeting_id,
                })}
              >
                Vai alla riunione
              </ScreenLink>
            </div>
          )}
          {event.can_edit && !event.cancelled && !event.meeting_id && (
            <Changes key={event.event_version} event={event} />
          )}
        </div>
      )}
    </Sheet>
  );
}
