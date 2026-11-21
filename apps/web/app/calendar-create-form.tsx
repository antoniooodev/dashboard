"use client";

import { useEffect, useState } from "react";
import { EventScheduleFields } from "./event-schedule";
import { ApiError, request, type Project } from "./model";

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
}) {
  const [audience, setAudience] = useState<"project" | "workspace">("project");
  const [selectedProject, setSelectedProject] = useState("");
  const [chooseParticipants, setChooseParticipants] = useState(false);
  const [roster, setRoster] = useState<{
    project: string;
    participants: Participant[] | null;
  } | null>(null);
  const [reload, setReload] = useState(0);
  const visibility =
    canPublishWorkspace && (projects.length === 0 || audience === "workspace")
      ? "workspace"
      : "project";
  const choices = canPublishWorkspace && projects.length > 0;
  const unavailable = visibility === "project" && projects.length === 0;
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

  const cannotSubmit = busy || unavailable || (custom && !participants);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (cannotSubmit) return;
        const form = new FormData(event.currentTarget);
        const invitees = form.getAll("participant_ids");
        form.delete("participant_ids");
        const fields = Object.fromEntries(form);
        if (visibility === "workspace") create({ ...fields, visibility });
        else if (custom) create({ ...fields, participant_ids: invitees });
        else create(fields);
      }}
    >
      <label>
        Titolo evento
        <input name="title" required maxLength={160} autoFocus />
      </label>
      {choices && (
        <label>
          Visibilità evento
          <select
            value={visibility}
            onChange={(event) => {
              setAudience(
                event.target.value === "workspace" ? "workspace" : "project",
              );
              selectCustomParticipants(false);
            }}
          >
            <option value="project">Progetto</option>
            <option value="workspace">Aziendale</option>
          </select>
        </label>
      )}
      {visibility === "project" && (
        <label>
          Progetto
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
        </label>
      )}
      <EventScheduleFields
        day={day}
        zone={visibility === "workspace" ? workspaceZone : zone}
      />
      <label>
        Descrizione
        <textarea name="description" rows={3} maxLength={2000} />
      </label>
      {visibility === "workspace" ? (
        <p>I membri attivi del workspace riceveranno un invito in Agenda.</p>
      ) : (
        !unavailable && (
          <fieldset className="calendar-participants" disabled={busy}>
            <legend>Partecipanti</legend>
            <label>
              <input
                type="checkbox"
                checked={chooseParticipants}
                onChange={(event) =>
                  selectCustomParticipants(event.target.checked)
                }
              />
              Scegli i partecipanti
            </label>
            {!custom ? (
              <p>I membri attivi del team riceveranno un invito in Agenda.</p>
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
              <div className="calendar-participant-list">
                {participants.map((person) => (
                  <label key={person.id}>
                    <input
                      type="checkbox"
                      name="participant_ids"
                      value={person.id}
                      defaultChecked={person.organizer}
                      disabled={person.organizer}
                    />
                    <span>
                      {person.name}
                      {person.organizer && " (organizzatore)"}
                    </span>
                  </label>
                ))}
              </div>
            )}
          </fieldset>
        )
      )}
      <footer>
        <button type="button" className="secondary" onClick={close}>
          Annulla
        </button>
        <button className="primary" disabled={cannotSubmit}>
          {visibility === "workspace"
            ? "Pubblica evento aziendale"
            : custom
              ? "Crea evento"
              : "Crea e invita il team"}
        </button>
      </footer>
    </form>
  );
}
