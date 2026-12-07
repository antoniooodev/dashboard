"use client";

import { useEffect, useState } from "react";
import { EventScheduleFields } from "./event-schedule";
import {
  CalendarConflicts,
  calendarFormRecurrence,
} from "./calendar-conflicts";
import { ApiError, request, type CalendarEvent, type Project } from "./model";
import { Eye, FolderKanban, Repeat } from "lucide-react";
import { PropertyChip, Switch } from "./composer-ui";

interface Participant {
  id: string;
  name: string;
  organizer: boolean;
}

export function CalendarCreateForm({
  workspace,
  projects,
  canPublishWorkspace,
  day,
  zone,
  workspaceZone,
  busy,
  expire,
  create,
  close,
  initialTitle = "",
}: {
  workspace: string;
  projects: Project[];
  canPublishWorkspace: boolean;
  day: string;
  zone: string;
  workspaceZone: string;
  busy: boolean;
  expire: () => void;
  create: (fields: object) => void;
  close: () => void;
  /** Title already typed in the Composer. */
  initialTitle?: string;
}) {
  const [audience, setAudience] =
    useState<CalendarEvent["visibility"]>("personal");
  const [selectedProject, setSelectedProject] = useState("");
  const [chooseParticipants, setChooseParticipants] = useState(false);
  const [frequency, setFrequency] = useState("");
  const [roster, setRoster] = useState<{
    project: string;
    participants: Participant[] | null;
  } | null>(null);
  const [reload, setReload] = useState(0);
  const visibility =
    (audience === "project" && !projects.length) ||
    (audience === "workspace" && !canPublishWorkspace)
      ? "personal"
      : audience;
  const project = projects.some((entry) => entry.id === selectedProject)
    ? selectedProject
    : (projects[0]?.id ?? "");
  const custom = visibility === "project" && chooseParticipants && !!project;
  const currentRoster = roster?.project === project ? roster : null;
  const participants = currentRoster?.participants;

  useEffect(() => {
    if (!custom) return;
    const abort = new AbortController();
    request<Participant[]>(
      `workspaces/${workspace}/calendar/projects/${project}/participants`,
      { signal: abort.signal },
    ).then(
      (participants) => {
        if (!abort.signal.aborted) setRoster({ project, participants });
      },
      (error) => {
        if (abort.signal.aborted) return;
        if (error instanceof ApiError && error.status === 401) expire();
        else setRoster({ project, participants: null });
      },
    );
    return () => abort.abort();
  }, [workspace, project, custom, reload, expire]);

  function selectCustomParticipants(selected: boolean) {
    setChooseParticipants(selected);
    setRoster(null);
  }

  const cannotSubmit = busy || (custom && !participants);
  return (
    <form
      className="composer-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (cannotSubmit) return;
        const form = new FormData(event.currentTarget);
        const invitees = form.getAll("participant_ids");
        form.delete("participant_ids");
        const recurrence = calendarFormRecurrence(form, frequency);
        form.delete("repeat_interval");
        form.delete("repeat_count");
        const fields = Object.fromEntries(form);
        create({
          ...fields,
          visibility,
          ...(recurrence && { recurrence }),
          ...(custom && { participant_ids: invitees }),
        });
      }}
    >
      <label className="composer-title">
        <span className="visually-hidden">Titolo evento</span>
        <input
          name="title"
          required
          maxLength={160}
          autoFocus
          defaultValue={initialTitle}
          placeholder="Titolo dell’evento"
          data-autofocus
        />
      </label>
      <label className="composer-body">
        <span className="visually-hidden">Descrizione</span>
        <textarea
          name="description"
          rows={2}
          maxLength={2000}
          placeholder="Aggiungi una descrizione o l’ordine del giorno"
        />
      </label>
      <EventScheduleFields
        composer
        day={day}
        zone={visibility === "workspace" ? workspaceZone : zone}
      />
      {(canPublishWorkspace || projects.length > 0) && (
        <PropertyChip icon={<Eye />} label="Visibilità evento">
          <select
            value={visibility}
            onChange={(event) => {
              setAudience(event.target.value as CalendarEvent["visibility"]);
              selectCustomParticipants(false);
            }}
          >
            <option value="personal">Solo per me</option>
            {projects.length > 0 && <option value="project">Progetto</option>}
            {canPublishWorkspace && (
              <option value="workspace">Tutto il workspace</option>
            )}
          </select>
        </PropertyChip>
      )}
      {visibility === "project" && (
        <PropertyChip icon={<FolderKanban />} label="Progetto">
          <select
            name="project_id"
            value={project}
            required
            onChange={(event) => {
              setSelectedProject(event.target.value);
              selectCustomParticipants(false);
            }}
          >
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        </PropertyChip>
      )}
      <PropertyChip icon={<Repeat />} label="Ripetizione" placeholder="Ripeti">
        <select
          value={frequency}
          onChange={(event) => setFrequency(event.target.value)}
        >
          <option value="">Nessuna</option>
          <option value="daily">Giornaliera</option>
          <option value="weekly">Settimanale</option>
          <option value="monthly">Mensile</option>
          <option value="yearly">Annuale</option>
        </select>
      </PropertyChip>
      {frequency && (
        <>
          <PropertyChip
            label={
              "Intervallo (" +
              (frequency === "daily"
                ? "giorni"
                : frequency === "weekly"
                  ? "settimane"
                  : frequency === "monthly"
                    ? "mesi"
                    : "anni") +
              ")"
            }
            suffix={
              frequency === "daily"
                ? " g"
                : frequency === "weekly"
                  ? " sett."
                  : frequency === "monthly"
                    ? " mesi"
                    : " anni"
            }
          >
            <input
              type="number"
              name="repeat_interval"
              min={1}
              max={30}
              defaultValue={1}
              required
            />
          </PropertyChip>
          <PropertyChip label="Numero di occorrenze" suffix=" volte">
            <input
              type="number"
              name="repeat_count"
              min={2}
              max={100}
              defaultValue={4}
              required
            />
          </PropertyChip>
        </>
      )}
      <div className="composer-section">
        <CalendarConflicts
          workspace={workspace}
          zone={zone}
          frequency={frequency}
          expire={expire}
          project={visibility === "project" ? project : null}
          customParticipants={custom}
        />
      </div>
      {visibility === "project" && (
        <fieldset className="composer-people" disabled={busy}>
          <legend>Partecipanti</legend>
          <Switch
            compact
            label="Scegli i partecipanti"
            checked={chooseParticipants}
            onChange={selectCustomParticipants}
          />
          {!custom ? (
            <p className="composer-note">
              I membri attivi del team riceveranno un invito in Agenda.
            </p>
          ) : !currentRoster ? (
            <p role="status">Caricamento dei partecipanti…</p>
          ) : !participants ? (
            <>
              <p role="alert">Impossibile caricare i membri del progetto.</p>
              <button
                className="secondary"
                type="button"
                onClick={() => {
                  setRoster(null);
                  setReload((count) => count + 1);
                }}
              >
                Riprova
              </button>
            </>
          ) : (
            <div className="people-list">
              {participants.map((person) => (
                <label key={person.id} className="person-row">
                  <span className="person-initials" aria-hidden="true">
                    {[...person.name.trim()].slice(0, 2).join("").toUpperCase()}
                  </span>
                  <span className="person-name">
                    {person.name}
                    {person.organizer && <small> · organizzatore</small>}
                  </span>
                  <input
                    type="checkbox"
                    name="participant_ids"
                    value={person.id}
                    defaultChecked={person.organizer}
                    disabled={person.organizer}
                  />
                </label>
              ))}
            </div>
          )}
        </fieldset>
      )}
      <footer>
        <span className="composer-footnote">
          {visibility === "personal"
            ? "Solo tu puoi vedere questo evento."
            : visibility === "workspace"
              ? "I membri attivi del workspace riceveranno un invito in Agenda."
              : "Gli invitati lo ricevono in Agenda e nelle notifiche."}
        </span>
        <button type="button" className="secondary" onClick={close}>
          Annulla
        </button>
        <button className="primary" disabled={cannotSubmit}>
          {visibility === "workspace"
            ? "Pubblica evento aziendale"
            : visibility === "project" && !custom
              ? "Crea e invita il team"
              : "Crea evento"}
        </button>
      </footer>
    </form>
  );
}
