"use client";

import { useId, useState } from "react";
import { request } from "../../model";
import { expenseScreen, meetingScreen, ScreenLink } from "../screen-link";
import { TitleField } from "../form-parts";
import { Problem, Sheet } from "../sheet";
import { fullDayLabel, instant } from "../week";
import { useAction, useReceipt, useWorkspace } from "../workspace";
import { NewTaskSheet } from "./task-form";

/** The project and the day come from the cell the reader picked. */
export function CreateSheet({
  project: projectId,
  day,
  created,
}: {
  project: string;
  day: string;
  created: (sheet: string) => void;
}) {
  const { id, overview, projects, zone, refresh } = useWorkspace();
  const project = projects.get(projectId);
  const kinds = [
    ...(project && overview.modules.tasks
      ? ([["task", "Attività"]] as const)
      : []),
    ...(overview.modules.calendar && (!project || project.can_manage)
      ? ([["event", "Evento"]] as const)
      : []),
  ];
  const [choice, setChoice] = useState<"task" | "event">();
  const kind = choice ?? kinds[0]?.[0];
  const form = useId();
  const [title, setTitle] = useState("");
  const [detailed, setDetailed] = useState(false);
  const [start, setStart] = useState("09:00");
  const [end, setEnd] = useState("10:00");
  const [invalid, setInvalid] = useState("");
  const { run, busy, problem } = useAction(refresh);
  const receipt = useReceipt();

  async function submit() {
    const name = title.trim();
    if (!name) return;
    setInvalid("");
    let route = "tasks";
    let fields: object = {
      title: name,
      project_id: projectId,
      due: day,
      priority: "Media",
    };
    if (kind === "event") {
      const [starts, ends] = [start, end].map((time) =>
        instant(day, time, zone),
      );
      if (!starts || !ends)
        return setInvalid(
          "Quest’ora non esiste o si ripete per il cambio dell’ora. Scegline un’altra.",
        );
      if (ends <= starts) return setInvalid("La fine deve seguire l’inizio.");
      route = "calendar/events";
      fields = {
        title: name,
        kind: "timed",
        starts_at: starts,
        ends_at: ends,
        time_zone: zone,
        visibility: project ? "project" : "personal",
        ...(project && { project_id: projectId }),
      };
    }
    const body = JSON.stringify(fields);
    const saved = await run(() =>
      request<{ id: string }>(`workspaces/${id}/${route}`, {
        method: "POST",
        headers: receipt(body),
        body,
      }),
    );
    if (saved) created(kind + ":" + saved.value.id);
  }

  // The same sheet grows, so that the typed title stays.
  if (detailed)
    return (
      <NewTaskSheet {...{ title, day, created }} project={projectId} detailed />
    );
  const place = project?.name ?? "Senza progetto";
  return (
    <Sheet
      title="Nuova voce"
      kind={place + ", " + fullDayLabel(day)}
      project={project}
      object="week"
      field={
        kind && (
          <TitleField
            form={form}
            placeholder="Che cosa aggiungi?"
            value={title}
            change={setTitle}
          />
        )
      }
      foot={
        kind && (
          <button
            form={form}
            className="button primary"
            disabled={busy || !title.trim()}
          >
            Aggiungi
          </button>
        )
      }
    >
      {!kind ? (
        <p>Qui non puoi aggiungere voci con i tuoi permessi.</p>
      ) : (
        <form
          id={form}
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {kinds.length > 1 && (
            <div className="choices track" role="group" aria-label="Tipo">
              {kinds.map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={kind === value}
                  onClick={() => setChoice(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          {kind === "event" && (
            <div className="when-fields">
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
          )}
          <p className="quiet">
            {kind === "task"
              ? "L’attività è assegnata a te."
              : project
                ? "Il gruppo del progetto riceve un invito."
                : "Solo tu vedi questo evento."}
          </p>
          <Problem>{invalid || problem}</Problem>
          {kind === "task" && (
            <p>
              <button
                type="button"
                className="link"
                onClick={() => setDetailed(true)}
              >
                Modello, passi, ripetizione e altri dettagli
              </button>
            </p>
          )}
          {kind === "event" && (
            <p>
              <ScreenLink
                className="link"
                href={
                  "/agenda?" +
                  new URLSearchParams({
                    w: id,
                    day,
                    sheet: `appointment:${day}//${projectId}`,
                  })
                }
              >
                Ripetizioni, invitati e altri dettagli
              </ScreenLink>
            </p>
          )}
          {overview.modules.finance && (
            <p>
              <ScreenLink
                className="link"
                href={expenseScreen(id, {
                  sheet: `expense-new:${projectId}/${day}`,
                })}
              >
                Per una spesa, vai a Spese
              </ScreenLink>
            </p>
          )}
          {overview.canScheduleMeeting && (
            <p>
              <ScreenLink
                className="link"
                href={meetingScreen(id, { sheet: `new:${projectId}/${day}` })}
              >
                Per una riunione con audio e video, vai a Riunioni
              </ScreenLink>
            </p>
          )}
        </form>
      )}
    </Sheet>
  );
}
