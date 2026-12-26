"use client";

import { useState } from "react";
import { calendarAudience, request } from "../../model";
import { msg, t } from "../../text";
import { meetingScreen, ScreenLink } from "../screen-link";
import { Face } from "../person";
import { Problem, Sheet, SheetStatus } from "../sheet";
import { eventDays, fullDayLabel, sentence, timeLabel } from "../week";
import { useAction, useResource, useWorkspace } from "../workspace";
import type { EventDetail } from "./event-form";

const answers = [
  ["accepted", msg("I’m going")],
  ["tentative", msg("Maybe")],
  ["declined", msg("I’m not going")],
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
          aria-label={t("Cancel the event?")}
        >
          <p>
            {event.visibility === "personal"
              ? t("Cancel it? It can’t be restored.")
              : t(
                  "Cancel it? The people invited get an alert and it can’t be restored.",
                )}
          </p>
          <div className="actions">
            <button
              type="button"
              className="button primary"
              disabled={busy}
              onClick={() => void cancel(false)}
            >
              {following ? t("Cancel only this one") : t("Cancel the event")}
            </button>
            {following && (
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() => void cancel(true)}
              >
                {t("Cancel this and the following ones")}
              </button>
            )}
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => setAsked(false)}
            >
              {t("Leave it in the calendar")}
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
            {t("Edit")}
          </button>
          <button
            type="button"
            className="button"
            onClick={() => setAsked(true)}
          >
            {t("Cancel event")}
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
      title={event?.title ?? t("Event::outside")}
      kind={sentence(
        (project ? project.name + ", " : "") +
          (event?.meeting_id ? t("meeting") : t("event::outside")),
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
            <p className="problem">{t("The event was cancelled.")}</p>
          )}
          <dl className="facts">
            <dt>{t("With")}</dt>
            <dd>
              {event.external_provider ? (
                t("Connected external calendar")
              ) : event.visibility === "personal" ? (
                t("Only you")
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
                <dt>{t("Repeats")}</dt>
                <dd>
                  {t("{index} of {count}", {
                    index: event.series_ordinal!,
                    count: event.series_size!,
                  })}
                </dd>
              </>
            )}
            {event.starts_at && event.time_zone && event.time_zone !== zone && (
              <>
                <dt>{t("Original time zone")}</dt>
                <dd>{event.time_zone.replaceAll("_", " ")}</dd>
              </>
            )}
          </dl>
          {event.description && (
            <div>
              <h3 className="linked-title">{t("Description")}</h3>
              <p className="prose">{event.description}</p>
            </div>
          )}
          {event.response && !event.cancelled && (
            <div
              className={
                "choices track" + (event.response === "pending" ? " asked" : "")
              }
              role="group"
              aria-label={t("Your answer")}
            >
              {answers.map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={event.response === value}
                  disabled={busy}
                  onClick={() => void answer(value)}
                >
                  {t(label)}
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
                {t("Go to the meeting")}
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
