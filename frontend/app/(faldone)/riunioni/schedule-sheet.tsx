"use client";

import { useState } from "react";
import { localEventDay, request } from "../../model";
import { mediaErrors, type Meeting, type Person } from "../room/meeting";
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
      <Sheet title="Modifica riunione" kind="Riunioni" object="meetings">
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
        "Quest’ora non esiste o si ripete per il cambio dell’ora. Scegline un’altra.",
      );
    const minutes = (Date.parse(ends) - Date.parse(starts)) / 60_000;
    if (minutes > 480)
      return setInvalid("Una riunione può durare al massimo 8 ore.");
    if (Date.parse(ends) <= Date.now())
      return setInvalid("Quest’orario è già passato.");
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
      title={meeting ? "Modifica riunione" : "Nuova riunione"}
      kind={project?.name ?? "Tutto il workspace"}
      project={project}
      object="meetings"
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label className="field">
          Titolo
          <input
            className="input"
            value={title}
            maxLength={160}
            required
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        {!meeting && (
          <label className="field">
            Progetto
            <select
              className="input"
              value={projectId}
              onChange={(event) => {
                setProjectId(event.target.value);
                setChosen([]);
              }}
            >
              {open && <option value="">Tutto il workspace</option>}
              {managed.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="schedule">
          <label className="field">
            Giorno
            <input
              className="input"
              type="date"
              value={day}
              min={today}
              required
              onChange={(event) => setDay(event.target.value)}
            />
          </label>
          <label className="field">
            Dalle
            <input
              className="input"
              type="time"
              value={start}
              required
              onChange={(event) => setStart(event.target.value)}
            />
          </label>
          <label className="field">
            Alle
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
          Ordine del giorno
          <textarea
            className="input"
            rows={3}
            maxLength={2000}
            placeholder="Un punto per riga"
            value={agenda}
            onChange={(event) => setAgenda(event.target.value)}
          />
        </label>
        <label className="field">
          Invita
          <input
            className="input"
            type="search"
            value={query}
            maxLength={160}
            placeholder="Cerca una persona"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.preventDefault();
            }}
          />
        </label>
        <ul className="steps people" aria-label="Persone da invitare">
          {listed.map((person) => {
            const checked = chosen.some((entry) => entry.id === person.id);
            return (
              <li key={person.id}>
                <label>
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
                  <span>{person.name}</span>
                </label>
              </li>
            );
          })}
        </ul>
        {people.error !== undefined ? (
          <Problem>Non riesco a cercare le persone.</Problem>
        ) : (
          people.data && (
            <p className="quiet">
              {listed.length === 0
                ? "Nessuna persona trovata."
                : people.data.next
                  ? "Ce ne sono altre: scrivi un nome per trovarle."
                  : "L’invito arriva in agenda e nelle notifiche."}
            </p>
          )
        )}
        {!meeting && (
          <label className="check">
            <input
              type="checkbox"
              checked={encrypted}
              onChange={(event) => setEncrypted(event.target.checked)}
            />
            <span>
              Cifra audio e video tra i partecipanti
              <span className="quiet">
                Serve una chiave. Niente chat, ospiti e registrazione
              </span>
            </span>
          </label>
        )}
        <Problem>{invalid || problem}</Problem>
        <div className="actions">
          <button
            className="button primary"
            disabled={busy || !title.trim() || !isDay(day) || !start || !end}
          >
            {meeting ? "Salva le modifiche" : "Programma la riunione"}
          </button>
        </div>
      </form>
    </Sheet>
  );
}
