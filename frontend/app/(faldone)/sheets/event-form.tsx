"use client";

import { useEffect, useId, useState } from "react";
import { request, type CalendarEvent } from "../../model";
import { type Message, msg, t } from "../../text";
import { meetingScreen, ScreenLink } from "../screen-link";
import { Problem, Sheet, SheetStatus, useSheetFrame } from "../sheet";
import { Face } from "../person";
import {
  DayField,
  likelyDays,
  Parts,
  ProjectField,
  TitleField,
} from "../form-parts";
import {
  addDays,
  eventDays,
  fullDayLabel,
  instant,
  isDay,
  timeLabel,
} from "../week";
import { useAction, useReceipt, useResource, useWorkspace } from "../workspace";
import {
  noRepeat,
  RepeatFields,
  repeatRule,
  validRepeat,
} from "./repeat-fields";

export type EventDetail = CalendarEvent & { can_manage_participants?: boolean };
interface Person {
  id: string;
  name: string;
  organizer: boolean;
  invited?: boolean;
}
interface Checks {
  events: Pick<
    CalendarEvent,
    "id" | "title" | "event_day" | "last_day" | "starts_at" | "ends_at"
  >[];
  more: boolean;
}
type Status = "busy" | "free" | "not_shared";
interface CheckResult {
  key: string;
  /** Overlaps in the reader's own calendar. */
  mine?: Checks;
  people?: { id: string; name: string; status: Status }[];
}
const statusLabels: Record<Status, Message> = {
  busy: msg("busy"),
  free: msg("free::person"),
  not_shared: msg("calendar not shared"),
};
const clockChange = msg(
  "This time doesn’t exist or repeats because the clocks change. Choose another one.",
);

/** Starts from the day, and from the hour or project when they were picked. */
export function AppointmentSheet({
  day,
  time,
  project,
  title,
  created,
}: {
  day: string;
  time?: string;
  project?: string;
  title?: string;
  created: (sheet: string) => void;
}) {
  return <EventForm {...{ day, time, project, title }} saved={created} />;
}

/** Loads the current revision, then changes that event only. */
export function EventEditSheet({ id }: { id: string }) {
  const { id: workspace } = useWorkspace();
  const { close } = useSheetFrame();
  const base = `workspaces/${workspace}/calendar/events/${id}`;
  // Read once: a refresh must not replace what the reader is typing.
  const event = useResource<EventDetail>(base, 0);
  const manages = event.data?.can_manage_participants && !event.data.cancelled;
  const roster = useResource<{ participants: Person[] }>(
    manages ? base + "/participants" : null,
    0,
  );
  const data = event.data;
  const locked = data && (!data.can_edit || data.cancelled) ? 403 : undefined;
  if (!data || locked || (manages && !roster.data))
    return (
      <Sheet title={t("Edit event")} kind={t("Calendar")} object="calendar">
        <SheetStatus
          error={event.error ?? locked ?? roster.error}
          retry={() => {
            event.retry();
            roster.retry();
          }}
        />
      </Sheet>
    );
  return (
    <EventForm event={data} roster={roster.data?.participants} saved={close} />
  );
}

function EventForm({
  event,
  roster,
  day: pickedDay,
  time,
  project: pickedProject,
  title: suggested = "",
  saved,
}: {
  event?: EventDetail;
  roster?: Person[];
  day?: string;
  time?: string;
  project?: string;
  title?: string;
  saved: (sheet: string) => void;
}) {
  const { id, overview, projects, zone, today, refresh } = useWorkspace();
  const calendar = `workspaces/${id}/calendar`;
  const managed = overview.projects.filter(({ can_manage }) => can_manage);
  const [title, setTitle] = useState(event?.title ?? suggested);
  const [description, setDescription] = useState(event?.description ?? "");
  // "personal", "workspace" or a project ID.
  const [audience, setAudience] = useState(
    event
      ? (event.project_id ?? event.visibility)
      : managed.some((entry) => entry.id === pickedProject)
        ? pickedProject!
        : "personal",
  );
  const [chosenZone, setZone] = useState(event?.time_zone ?? "");
  const eventZone =
    chosenZone ||
    (audience === "workspace" ? overview.workspaceTimezone : zone);
  const [initial] = useState(() => {
    if (event?.starts_at && event.ends_at) {
      const source = event.time_zone ?? zone;
      const [from] = eventDays(event, source);
      // The last day here is the day of the end hour, even at midnight.
      const [through] = eventDays(
        {
          ...event,
          starts_at: event.ends_at,
          ends_at: endOfMinute(event.ends_at),
        },
        source,
      );
      return {
        whole: false,
        from,
        through,
        start: timeLabel(event.starts_at, source),
        end: timeLabel(event.ends_at, source),
      };
    }
    const from = event?.event_day ?? pickedDay ?? today;
    // One hour, unless the reader drew the end too.
    const [start = "09:00", drawn] = (time ?? "")
      .split("-")
      .filter((part) => /^([01]\d|2[0-3]):[0-5]\d$/.test(part));
    const hour = Number(start.slice(0, 2)) + 1;
    const end = drawn ?? String(hour % 24).padStart(2, "0") + start.slice(2);
    return {
      whole: Boolean(event),
      from,
      through: event?.last_day ?? (end <= start ? addDays(from, 1) : from),
      start,
      end,
    };
  });
  const form = useId();
  const [opened, setOpened] = useState<
    ReadonlySet<"repeat" | "description" | "zone">
  >(
    () =>
      new Set([
        ...(event?.description ? (["description"] as const) : []),
        // Hours of another zone would mislead without its name.
        ...(event?.time_zone && event.time_zone !== zone
          ? (["zone"] as const)
          : []),
      ]),
  );
  const [when, setWhen] = useState(initial);
  const [repeat, setRepeat] = useState(noRepeat);
  const [select, setSelect] = useState(false);
  const [invited, setInvited] = useState<string[]>(() =>
    (roster ?? [])
      .filter((person) => person.invited || person.organizer)
      .map((person) => person.id),
  );
  const [invalid, setInvalid] = useState("");
  const { run, busy, problem } = useAction(refresh);
  const receipt = useReceipt();
  const project = projects.get(audience);
  const candidates = useResource<Person[]>(
    !event && project && select
      ? `${calendar}/projects/${project.id}/participants`
      : null,
    0,
  );
  const people = event ? roster : select ? candidates.data : undefined;
  const invitedChanged =
    event &&
    roster?.some(
      (person) =>
        !person.organizer && person.invited !== invited.includes(person.id),
    );

  /** The schedule in the form that the service expects, or a problem. */
  function schedule(): { fields: object } | { problem: string } {
    const { whole, from, through, start, end } = when;
    if (!isDay(from) || !isDay(through))
      return { problem: t("Choose the day.") };
    if (whole)
      return through < from
        ? { problem: t("The last day can’t come before the first.") }
        : { fields: { kind: "all_day", event_day: from, last_day: through } };
    // Unchanged hours keep their exact instants, even when a clock repeats.
    const kept =
      !initial.whole &&
      event?.starts_at &&
      event.time_zone === eventZone &&
      from === initial.from &&
      through === initial.through &&
      start === initial.start &&
      end === initial.end;
    const starts = kept ? event.starts_at : instant(from, start, eventZone);
    const ends = kept ? event.ends_at : instant(through, end, eventZone);
    if (!starts || !ends) return { problem: t(clockChange) };
    if (Date.parse(ends) <= Date.parse(starts))
      return { problem: t("The end must come after the start.") };
    return {
      fields: {
        kind: "timed",
        starts_at: starts,
        ends_at: ends,
        time_zone: eventZone,
      },
    };
  }
  const recurrence = event ? undefined : repeatRule(repeat);
  const drafted = schedule();
  const draft =
    "fields" in drafted && validRepeat(repeat)
      ? JSON.stringify({
          ...drafted.fields,
          ...(recurrence && { recurrence }),
          ...(event && { exclude_event_id: event.id }),
        })
      : null;
  const checks = useChecks(
    calendar,
    draft,
    project && (event ? event.can_manage_participants : true)
      ? `projects/${project.id}`
      : event?.visibility === "workspace" && event.can_manage_participants
        ? "workspace"
        : null,
    people ? invited : undefined,
  );
  const status = new Map(
    checks.people?.map((person) => [person.id, person.status]),
  );

  async function submit() {
    setInvalid("");
    if ("problem" in drafted) return setInvalid(drafted.problem);
    const fields = {
      title: title.trim(),
      description: description.trim(),
      ...drafted.fields,
    };
    const body = JSON.stringify(
      event
        ? {
            version: event.event_version,
            ...fields,
            ...(invitedChanged && { participant_ids: invited }),
          }
        : {
            ...fields,
            visibility: project ? "project" : audience,
            ...(project && { project_id: project.id }),
            ...(project && people && { participant_ids: invited }),
            ...(recurrence && { recurrence }),
          },
    );
    const result = await run(
      () =>
        request<{ id: string }>(
          calendar + "/events" + (event ? "/" + event.id : ""),
          {
            method: event ? "PUT" : "POST",
            ...(!event && { headers: receipt(body) }),
            body,
          },
        ),
      event
        ? {
            409: msg(
              "The event changed while you were editing it. Copy what you need, then close and reopen this sheet.",
            ),
          }
        : {},
    );
    if (result) saved("event:" + (event?.id ?? result.value.id));
  }
  const set = (change: Partial<typeof when>) => setWhen({ ...when, ...change });
  const place = project
    ? project.name
    : audience === "workspace"
      ? t("The whole workspace")
      : t("Only you");
  return (
    <Sheet
      title={event ? t("Edit event") : t("New event")}
      kind={event ? place : t("New event")}
      project={project}
      object="calendar"
      field={
        <TitleField
          form={form}
          placeholder={t("What is it about?")}
          value={title}
          change={setTitle}
        />
      }
      foot={
        <button
          form={form}
          className="button primary"
          disabled={busy || !title.trim()}
        >
          {event ? t("Save the changes") : t("Add to the calendar")}
        </button>
      }
    >
      <form
        id={form}
        onSubmit={(submitted) => {
          submitted.preventDefault();
          void submit();
        }}
      >
        {!event &&
          (managed.length > 0 || overview.canPublishWorkspaceEvent) && (
            <ProjectField
              label={t("For whom")}
              value={audience}
              choices={managed}
              others={[
                ["personal", t("Only for me")],
                ...(overview.canPublishWorkspaceEvent
                  ? ([["workspace", t("The whole workspace")]] as const)
                  : []),
              ]}
              change={(next) => {
                setAudience(next);
                setSelect(false);
                setInvited([]);
              }}
            />
          )}
        <DayField
          label={when.whole ? t("From::day") : t("Day")}
          input={when.whole ? t("From::day") : t("Start")}
          value={when.from}
          days={likelyDays(today)}
          change={(from) =>
            // The end follows the start and keeps the same distance.
            set({
              from,
              ...(isDay(from) &&
                isDay(when.from) &&
                isDay(when.through) && {
                  through: addDays(
                    from,
                    Math.max(
                      0,
                      (Date.parse(when.through) - Date.parse(when.from)) /
                        86400000,
                    ),
                  ),
                }),
            })
          }
        />
        <div className="when-fields">
          {!when.whole && (
            <>
              <label className="field">
                {t("From::time")}
                <input
                  className="input"
                  type="time"
                  required
                  value={when.start}
                  onChange={({ target }) => set({ start: target.value })}
                />
              </label>
              <label className="field">
                {t("To::time")}
                <input
                  className="input"
                  type="time"
                  required
                  value={when.end}
                  onChange={({ target }) => set({ end: target.value })}
                />
              </label>
            </>
          )}
          <label className="field">
            {when.whole ? t("To::day") : t("End")}
            <input
              className="input"
              type="date"
              required
              min={when.from}
              value={when.through}
              onChange={({ target }) => set({ through: target.value })}
            />
          </label>
        </div>
        <label className="check">
          <input
            type="checkbox"
            role="switch"
            checked={when.whole}
            onChange={({ target }) =>
              set({
                whole: target.checked,
                ...(target.checked &&
                  when.end === "00:00" &&
                  when.through > when.from && {
                    through: addDays(when.through, -1),
                  }),
              })
            }
          />
          <span>{t("All day")}</span>
        </label>
        <Parts
          open={opened}
          toggle={(part) => {
            const next = new Set(opened);
            if (next.delete(part)) {
              if (part === "repeat") setRepeat(noRepeat);
              else if (part === "description") setDescription("");
              else setZone("");
            } else next.add(part);
            setOpened(next);
          }}
          parts={[
            ...(event
              ? []
              : [
                  {
                    id: "repeat" as const,
                    label: t("Repetition"),
                    content: <RepeatFields value={repeat} change={setRepeat} />,
                  },
                ]),
            {
              id: "description",
              label: t("Description"),
              content: (
                <label className="field">
                  {t("Description")}
                  <textarea
                    className="input"
                    rows={3}
                    maxLength={2000}
                    value={description}
                    onChange={({ target }) => setDescription(target.value)}
                  />
                </label>
              ),
            },
            ...(when.whole
              ? []
              : [
                  {
                    id: "zone" as const,
                    label: t("Time zone"),
                    content: (
                      <label className="field">
                        {t("Time zone")}
                        <select
                          className="input"
                          value={eventZone}
                          onChange={({ target }) => setZone(target.value)}
                        >
                          {[
                            ...new Set([
                              eventZone,
                              zone,
                              "UTC",
                              ...Intl.supportedValuesOf("timeZone"),
                            ]),
                          ].map((name) => (
                            <option key={name} value={name}>
                              {name.replaceAll("_", " ")}
                              {name === zone && ", " + t("yours")}
                            </option>
                          ))}
                        </select>
                      </label>
                    ),
                  },
                ]),
          ]}
        />
        {!event && project && (
          <label className="check">
            <input
              type="checkbox"
              role="switch"
              checked={select}
              onChange={({ target }) => {
                setSelect(target.checked);
                setInvited([]);
              }}
            />
            <span>
              {t("Choose who to invite")}
              <span className="quiet">
                {t("Otherwise the invitation goes to the whole project group")}
              </span>
            </span>
          </label>
        )}
        {people ? (
          <ul className="steps people" aria-label={t("People to invite")}>
            {people.map((person) => {
              const state = status.get(person.id);
              return (
                <li key={person.id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={person.organizer || invited.includes(person.id)}
                      disabled={busy || person.organizer}
                      onChange={({ target }) =>
                        setInvited(
                          target.checked
                            ? [...invited, person.id]
                            : invited.filter((entry) => entry !== person.id),
                        )
                      }
                    />
                    <Face person={person} workspace={id} />
                    <span>
                      {person.name}
                      {person.organizer && ", " + t("organizes")}
                    </span>
                    {state && (
                      <span className="availability" data-state={state}>
                        {t(statusLabels[state])}
                      </span>
                    )}
                  </label>
                </li>
              );
            })}
          </ul>
        ) : (
          select && (
            <SheetStatus error={candidates.error} retry={candidates.retry} />
          )
        )}
        {!people && checks.people && checks.people.length > 0 && (
          <div>
            <h3>{t("Availability")}</h3>
            <ul className="availability-list">
              {checks.people.map((person) => (
                <li key={person.id}>
                  <span>{person.name}</span>
                  <span className="availability" data-state={person.status}>
                    {t(statusLabels[person.status])}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div role="status">
          {checks.mine && checks.mine.events.length > 0 && (
            <div className="overlaps">
              <p>{t("At that time you already have:")}</p>
              <ul>
                {checks.mine.events.map((entry) => (
                  <li key={entry.id}>
                    <strong>{entry.title}</strong>,{" "}
                    {fullDayLabel(eventDays(entry, zone)[0])}
                    {entry.starts_at &&
                      entry.ends_at &&
                      `, ${timeLabel(entry.starts_at, zone)}–${timeLabel(entry.ends_at, zone)}`}
                  </li>
                ))}
              </ul>
              {checks.mine.more && <p>{t("And others too.")}</p>}
            </div>
          )}
        </div>
        <Problem>{invalid || problem}</Problem>
        {!event && overview.canScheduleMeeting && (
          <p>
            <ScreenLink
              className="link"
              href={meetingScreen(id, {
                sheet: `new:${project?.id ?? ""}/${when.from}`,
              })}
            >
              {t("For a meeting with audio and video, go to Meetings")}
            </ScreenLink>
          </p>
        )}
      </form>
    </Sheet>
  );
}

const endOfMinute = (value: string) =>
  new Date(Date.parse(value) + 60_000).toISOString();

/**
 * Looks for overlaps while the reader fills in the form. It only informs, so
 * a failed check stays silent and never blocks saving.
 */
function useChecks(
  calendar: string,
  draft: string | null,
  scope: string | null,
  invited: string[] | undefined,
): CheckResult {
  const [result, setResult] = useState<CheckResult | null>(null);
  const chosen = invited && JSON.stringify(invited);
  const key = JSON.stringify([draft, scope, chosen]);
  useEffect(() => {
    if (!draft) return;
    const abort = new AbortController();
    const post = <T,>(path: string, body: object) =>
      request<T>(calendar + path, {
        method: "POST",
        body: JSON.stringify(body),
        signal: abort.signal,
      }).catch(() => undefined);
    const timer = setTimeout(async () => {
      const fields = JSON.parse(draft);
      const [mine, people] = await Promise.all([
        post<Checks>("/conflicts", fields),
        scope
          ? post<{ id: string; name: string; status: Status }[]>(
              `/${scope}/availability`,
              {
                ...fields,
                ...(chosen && { participant_ids: JSON.parse(chosen) }),
              },
            )
          : undefined,
      ]);
      if (!abort.signal.aborted) setResult({ key, mine, people });
    }, 400);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [calendar, draft, scope, chosen, key]);
  return result?.key === key ? result : { key };
}
