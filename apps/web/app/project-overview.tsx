"use client";

import { useEffect, useState } from "react";
import { ApiError, request } from "./model";

type ResourceBase = { id: string; title: string };
export type ProjectResource = ResourceBase &
  (
    | { kind: "task"; editable: boolean }
    | { kind: "note" }
    | { kind: "event"; day: string }
    | { kind: "file"; downloadPath: string }
  );

const activityLabels = {
  task_created: "Attività creata",
  task_status: "Stato aggiornato",
  task_assignment: "Assegnazione aggiornata",
  task_comment: "Commento aggiunto",
  note_updated: "Nota aggiornata",
  event_updated: "Evento aggiornato",
  event_cancelled: "Evento annullato",
};

type ProjectOverview = {
  progress: { completed: number; total: number; percentage: number };
  resources: {
    tasks: ProjectResource[];
    notes: ProjectResource[];
    events: ProjectResource[];
    files: ProjectResource[];
  };
  activity: {
    id: string;
    kind: keyof typeof activityLabels;
    occurredAt: string;
    resource: ProjectResource;
  }[];
};

function ResourceAction({
  resource,
  open,
}: {
  resource: ProjectResource;
  open?: (resource: ProjectResource) => void;
}) {
  if (resource.kind === "file")
    return (
      <a href={resource.downloadPath} download>
        {resource.title}
      </a>
    );
  if (!open) return <span>{resource.title}</span>;
  return (
    <button className="text-btn" type="button" onClick={() => open(resource)}>
      {resource.title}
    </button>
  );
}

export function ProjectOverviewPanel({
  path,
  expire,
  openResource,
  timezone = "UTC",
}: {
  path: string;
  expire: () => void;
  openResource?: (resource: ProjectResource) => void;
  timezone?: string;
}) {
  const [overview, setOverview] = useState<ProjectOverview | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let abort: AbortController | undefined;
    function load() {
      abort?.abort();
      const current = new AbortController();
      abort = current;
      setOverview(null);
      setUnavailable(false);
      request<ProjectOverview>(path, { signal: current.signal }).then(
        (result) => {
          if (!current.signal.aborted) setOverview(result);
        },
        (failure: unknown) => {
          if (current.signal.aborted) return;
          if (failure instanceof ApiError && failure.status === 401) expire();
          else setUnavailable(true);
        },
      );
    }
    load();
    window.addEventListener("focus", load);
    return () => {
      abort?.abort();
      window.removeEventListener("focus", load);
    };
  }, [path, expire, attempt]);

  if (unavailable)
    return (
      <div role="alert" className="error">
        <p>Risorse e avanzamento del progetto non disponibili.</p>
        <button
          type="button"
          className="secondary"
          onClick={() => setAttempt((n) => n + 1)}
        >
          Riprova
        </button>
      </div>
    );
  if (!overview) return <p role="status">Caricamento risorse del progetto…</p>;

  const { completed, total, percentage } = overview.progress;
  const groups = [
    { label: "Attività", items: overview.resources.tasks },
    { label: "Note", items: overview.resources.notes },
    { label: "Eventi", items: overview.resources.events },
    { label: "File", items: overview.resources.files },
  ].filter(({ items }) => items.length > 0);

  return (
    <div className="project-overview">
      <section aria-label="Avanzamento">
        <h3>Avanzamento</h3>
        <p>
          {completed} di {total} attività completate
        </p>
        {total > 0 && (
          <progress
            value={completed}
            max={total}
            aria-label="Percentuale di completamento"
            aria-valuetext={percentage + "%"}
          />
        )}
        <small>
          Il calcolo usa le attività visibili ed esclude le annullate.
        </small>
      </section>
      <section aria-label="Risorse del progetto">
        <h3>Risorse del progetto</h3>
        {groups.length === 0 && <p>Nessuna risorsa visibile.</p>}
        {groups.map(({ label, items }) => (
          <div key={label}>
            <h4>{label}</h4>
            <ul>
              {items.map((resource) => (
                <li key={resource.id}>
                  <ResourceAction resource={resource} open={openResource} />
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>
      <section aria-label="Attività recenti">
        <h3>Attività recenti</h3>
        {overview.activity.length === 0 && <p>Nessuna attività recente.</p>}
        <ul>
          {overview.activity.map(({ id, kind, occurredAt, resource }) => (
            <li key={id}>
              <small>
                {activityLabels[kind]} ·{" "}
                <time dateTime={occurredAt}>
                  {new Date(occurredAt).toLocaleString("it-IT", {
                    dateStyle: "medium",
                    timeStyle: "short",
                    timeZone: timezone,
                  })}
                </time>
              </small>
              <ResourceAction resource={resource} open={openResource} />
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
