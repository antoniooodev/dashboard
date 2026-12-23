"use client";

import { calendarAudience, request, type CalendarEvent } from "../../model";
import { meetingScreen, ScreenLink } from "../screen-link";
import { Problem, Sheet, SheetStatus } from "../sheet";
import { eventDays, fullDayLabel, sentence, timeLabel } from "../week";
import {
  previousScreen,
  useAction,
  useResource,
  useWorkspace,
} from "../workspace";

type EventDetail = CalendarEvent & { can_manage_participants?: boolean };
const answers = [
  ["accepted", "Partecipo"],
  ["tentative", "Forse"],
  ["declined", "Non partecipo"],
] as const;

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
    event?.can_manage_participants && event.visibility !== "personal"
      ? base + id + "/participants"
      : null,
    revision,
  );
  const { run, busy, problem } = useAction(refresh);

  const project = event && projects.get(event.project_id ?? "");
  const invited = roster.data?.participants
    .filter((person) => person.invited)
    .map((person) => person.name);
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
      color={project?.color ?? "none"}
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
              {event.external_provider
                ? "Calendario esterno collegato"
                : event.visibility === "personal"
                  ? "Solo tu"
                  : invited?.length
                    ? invited.join(", ")
                    : calendarAudience(event, projects)}
            </dd>
          </dl>
          {event.description && (
            <div>
              <h3 className="linked-title">Descrizione</h3>
              <p className="prose">{event.description}</p>
            </div>
          )}
          {event.response && !event.cancelled && (
            <div className="actions" role="group" aria-label="La tua risposta">
              {answers.map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className="button"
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
          {!event.external_provider && (
            <p>
              <a
                className="link"
                href={previousScreen(workspace.id, { event: id })}
              >
                {event.can_edit ? "Modifica nell’agenda" : "Apri nell’agenda"}
              </a>
            </p>
          )}
        </div>
      )}
    </Sheet>
  );
}
