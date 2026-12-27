"use client";

import { useId, useState } from "react";
import { localEventDay, request } from "../../model";
import { t } from "../../text";
import { mediaErrors, type Meeting, type Person } from "../room/meeting";
import { DayField, likelyDays, ProjectField, TitleField } from "../form-parts";
import { Face } from "../person";
import { Problem, Sheet, SheetStatus } from "../sheet";
import { addDays, instant, isDay, timeLabel } from "../week";
import { useAction, useReceipt, useResource, useWorkspace } from "../workspace";

const maximumPeople = 49;

/** Reads the meeting before editing it. A new one starts from its project. */
export function ScheduleSheet({
  edit,
  project,
  day,
  title,
  saved,
}: {
  edit?: string;
  project?: string;
  day?: string;
  title?: string;
  saved: (meeting: Meeting) => void;
}) {
  const { id } = useWorkspace();
  const { data, error, retry } = useResource<Meeting>(
    edit ? `workspaces/${id}/meetings/${edit}` : null,
    0,
  );
  if (edit && !data)
    return (
      <Sheet
        place="center"
        title={t("Edit meeting")}
        kind={t("Meetings")}
        object="meetings"
      >
        <SheetStatus error={error} retry={retry} />
      </Sheet>
    );
  return <ScheduleForm meeting={data} {...{ project, day, title, saved }} />;
}

function ScheduleForm({
  meeting,
  project: suggested,
  day: suggestedDay,
  title: suggestedTitle = "",
  saved,
}: {
  meeting: Meeting | undefined;
  project?: string;
  day?: string;
  title?: string;
  saved: (meeting: Meeting) => void;
}) {
  const { id, overview, projects, zone, today, refresh } = useWorkspace();
  const path = `workspaces/${id}/meetings`;
  const managed = overview.projects.filter(({ can_manage }) => can_manage);
  const open = Boolean(
    overview.canPublishWorkspaceEvent && overview.canReadMemberDirectory,
  );
  const [projectId, setProjectId] = useState(() => {
    if (meeting) return meeting.project_id ?? "";
    if (managed.some((entry) => entry.id === suggested)) return suggested!;
    return open ? "" : (managed[0]?.id ?? "");
  });
  // A new meeting starts at the next half hour and lasts one hour.
  const [initial] = useState(() => {
    const start = Math.ceil(Date.now() / 1_800_000) * 1_800_000;
    const starts = meeting?.starts_at ?? new Date(start).toISOString();
    return {
      day: meeting ? localEventDay(starts, zone) : (suggestedDay ?? null),
      starts,
      ends: meeting?.ends_at ?? new Date(start + 3_600_000).toISOString(),
    };
  });
  const [title, setTitle] = useState(meeting?.title ?? suggestedTitle);
  const [agenda, setAgenda] = useState(meeting?.agenda ?? "");
  const [day, setDay] = useState(
    initial.day ?? localEventDay(initial.starts, zone),
  );
  const [start, setStart] = useState(timeLabel(initial.starts, zone));
  const [end, setEnd] = useState(timeLabel(initial.ends, zone));
  const [encrypted, setEncrypted] = useState(false);
  const [chosen, setChosen] = useState<Person[]>(meeting?.participants ?? []);
  const [query, setQuery] = useState("");
  const [invalid, setInvalid] = useState("");
  const people = useResource<{ items: Person[]; next: string | null }>(
    `${path}/participants?` +
      new URLSearchParams({
        q: query.trim(),
        ...(projectId && { project: projectId }),
      }),
    0,
  );
  const { run, busy, problem } = useAction(refresh);
  const receipt = useReceipt();
  const form = useId();
  const project = projects.get(projectId);
  const listed = [
    ...chosen,
    ...(people.data?.items ?? []).filter(
      (person) => !chosen.some((entry) => entry.id === person.id),
    ),
  ];

  async function submit() {
    setInvalid("");
    const starts = instant(day, start, zone);
    // An end before the start means the following day.
    const ends = instant(end <= start ? addDays(day, 1) : day, end, zone);
    if (!starts || !ends)
      return setInvalid(
        t(
          "This time doesn’t exist or repeats because the clocks change. Choose another one.",
        ),
      );
    const minutes = (Date.parse(ends) - Date.parse(starts)) / 60_000;
    if (minutes > 480)
      return setInvalid(t("A meeting can last 8 hours at most."));
    if (Date.parse(ends) <= Date.now())
      return setInvalid(t("This time has already passed."));
    const body = JSON.stringify({
      title: title.trim(),
      agenda: agenda.trim(),
      project_id: projectId || null,
      starts_at: starts,
      ends_at: ends,
      time_zone: meeting?.time_zone ?? zone,
      participant_ids: chosen.map((person) => person.id),
      ...(meeting ? { revision: meeting.revision } : { e2ee: encrypted }),
    });
    const result = await run(
      () =>
        request<Meeting>(meeting ? `${path}/${meeting.id}` : path, {
          method: meeting ? "PUT" : "POST",
          headers: receipt(body),
          body,
        }),
      mediaErrors,
    );
    if (result) saved(result.value);
  }

  return (
    <Sheet
      place="center"
      title={meeting ? t("Edit meeting") : t("New meeting")}
      kind={meeting ? t("Edit meeting") : t("New meeting")}
      project={project}
      object="meetings"
      field={
        <TitleField
          form={form}
          placeholder={t("What will you talk about?")}
          value={title}
          change={setTitle}
        />
      }
      foot={
        <button
          form={form}
          className="button primary"
          disabled={busy || !title.trim() || !isDay(day) || !start || !end}
        >
          {meeting ? t("Save the changes") : t("Schedule the meeting")}
        </button>
      }
    >
      <form
        id={form}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {!meeting && (
          <ProjectField
            value={projectId}
            others={open ? [["", t("The whole workspace")]] : []}
            choices={managed}
            change={(next) => {
              setProjectId(next);
              setChosen([]);
            }}
          />
        )}
        <DayField
          label={t("Day")}
          value={day}
          min={today}
          days={likelyDays(today)}
          change={setDay}
        />
        <div className="when-fields">
          <label className="field">
            {t("From::time")}
            <input
              className="input"
              type="time"
              value={start}
              required
              onChange={(event) => setStart(event.target.value)}
            />
          </label>
          <label className="field">
            {t("To::time")}
            <input
              className="input"
              type="time"
              value={end}
              required
              onChange={(event) => setEnd(event.target.value)}
            />
          </label>
        </div>
        <label className="field">
          {t("Agenda")}
          <textarea
            className="input"
            rows={3}
            maxLength={2000}
            placeholder={t("One point per line")}
            value={agenda}
            onChange={(event) => setAgenda(event.target.value)}
          />
        </label>
        <label className="field">
          {t("Invite")}
          <input
            className="input"
            type="search"
            value={query}
            maxLength={160}
            placeholder={t("Search for a person")}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.preventDefault();
            }}
          />
        </label>
        <ul className="steps people" aria-label={t("People to invite")}>
          {listed.map((person) => {
            const checked = chosen.some((entry) => entry.id === person.id);
            return (
              <li key={person.id}>
                <label>
                  <Face person={person} workspace={id} />
                  <span>{person.name}</span>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={
                      busy || (!checked && chosen.length >= maximumPeople)
                    }
                    onChange={() =>
                      setChosen(
                        checked
                          ? chosen.filter((entry) => entry.id !== person.id)
                          : [...chosen, person],
                      )
                    }
                  />
                </label>
              </li>
            );
          })}
        </ul>
        {people.error !== undefined ? (
          <Problem>{t("Couldn’t search for people.")}</Problem>
        ) : (
          people.data && (
            <p className="quiet">
              {listed.length === 0
                ? t("No one found.")
                : people.data.next
                  ? t("There are more: type a name to find them.")
                  : t(
                      "The invitation arrives in the calendar and in notifications.",
                    )}
            </p>
          )
        )}
        {!meeting && (
          <label className="check">
            <input
              type="checkbox"
              role="switch"
              checked={encrypted}
              onChange={(event) => setEncrypted(event.target.checked)}
            />
            <span>
              {t("Encrypt audio and video between the participants")}
              <span className="quiet">
                {t("It needs a key. No chat, guests or recording")}
              </span>
            </span>
          </label>
        )}
        <Problem>{invalid || problem}</Problem>
      </form>
    </Sheet>
  );
}
