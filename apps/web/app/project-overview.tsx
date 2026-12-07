"use client";

import { useEffect, useRef, useState } from "react";
import { claimStatus } from "./expense-claims";
import { formatExpenseAmount } from "./expenses";
import { ApiError, request } from "./model";

type ResourceBase = { id: string; title: string };
export type ProjectResource = ResourceBase &
  (
    | { kind: "task"; editable: boolean; milestone?: boolean }
    | { kind: "note" }
    | { kind: "event"; day: string; meeting_id?: string }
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
  expenseTotals: { currency: string; amount: string }[];
  claimTotals?: {
    currency: string;
    amount: string;
    status: keyof typeof claimStatus;
  }[];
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
  const title =
    resource.title +
    (resource.kind === "task" && resource.milestone ? " · Traguardo" : "");
  if (!open) return <span>{title}</span>;
  return (
    <button className="text-btn" type="button" onClick={() => open(resource)}>
      {title}
    </button>
  );
}

export function ProjectOverviewPanel({
  path,
  exportPath,
  expire,
  openResource,
  openExpenses,
  timezone = "UTC",
}: {
  path: string;
  exportPath: string;
  expire: () => void;
  openResource?: (resource: ProjectResource) => void;
  openExpenses: () => void;
  timezone?: string;
}) {
  const [overview, setOverview] = useState<ProjectOverview | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const downloadRequest = useRef<AbortController>(null);

  useEffect(() => () => downloadRequest.current?.abort(), []);

  async function downloadTaskPlan() {
    if (downloadRequest.current) return;
    const abort = new AbortController();
    downloadRequest.current = abort;
    setExporting(true);
    setExportError("");
    try {
      const response = await fetch("/api/v1/" + exportPath, {
        signal: abort.signal,
        cache: "no-store",
      });
      if (response.status === 401) {
        expire();
        return;
      }
      if (response.status === 413) {
        setExportError("Il piano contiene più di 10.000 attività.");
        return;
      }
      if (
        !response.ok ||
        !response.headers.get("content-type")?.startsWith("text/csv")
      )
        throw new Error("Export failed");
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = "forma-piano-attivita.csv";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      if (!abort.signal.aborted)
        setExportError("Impossibile scaricare il piano attività.");
    } finally {
      downloadRequest.current = null;
      if (!abort.signal.aborted) setExporting(false);
    }
  }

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
  const expenseTotals = overview.expenseTotals ?? [];
  const claimTotals = overview.claimTotals ?? [];
  const hasExpenses = expenseTotals.length > 0 || claimTotals.length > 0;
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
        {overview.resources.tasks.length > 0 && (
          <button
            type="button"
            className="secondary"
            disabled={exporting}
            onClick={() => void downloadTaskPlan()}
          >
            {exporting ? "Esportazione…" : "Esporta piano attività CSV"}
          </button>
        )}
        {exportError && (
          <p className="error" role="alert">
            {exportError}
          </p>
        )}
        {groups.length === 0 && !hasExpenses && (
          <p>Nessuna risorsa visibile.</p>
        )}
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
        {expenseTotals.length > 0 && (
          <div>
            <h4>Le mie bozze spese</h4>
            <dl
              className="expense-totals"
              aria-label="Totali delle mie bozze per valuta"
            >
              {expenseTotals.map(({ currency, amount }) => (
                <div key={currency}>
                  <dt>{currency}</dt>
                  <dd>{formatExpenseAmount(amount, currency)}</dd>
                </div>
              ))}
            </dl>
          </div>
        )}
        {claimTotals.length > 0 && (
          <div>
            <h4>Le mie richieste di rimborso</h4>
            <dl
              className="expense-totals"
              aria-label="Totali delle mie richieste per stato e valuta"
            >
              {claimTotals.map(({ currency, amount, status }) => (
                <div key={currency + status}>
                  <dt>
                    {claimStatus[status]} · {currency}
                  </dt>
                  <dd>{formatExpenseAmount(amount, currency)}</dd>
                </div>
              ))}
            </dl>
          </div>
        )}
        {hasExpenses && (
          <button type="button" className="text-btn" onClick={openExpenses}>
            Apri le spese del progetto
          </button>
        )}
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
