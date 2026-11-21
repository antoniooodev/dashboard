"use client";

import { useEffect, useState } from "react";
import { ApiError, projectStatusLabels, request } from "./model";
import type { ProjectDetails as Details } from "./model";
import { ProjectOverviewPanel } from "./project-overview";
import type { ProjectResource } from "./project-overview";

export type { ProjectResource } from "./project-overview";

type ProjectDraft = {
  name: string;
  category: string;
  color: string;
  code?: string;
  description: string;
  status: string;
  starts_on: string | null;
  ends_on: string | null;
};

export function ProjectForm({
  details,
  busy,
  onSave,
  onCancel,
}: {
  details?: Details;
  busy: boolean;
  onSave: (draft: ProjectDraft) => void;
  onCancel: () => void;
}) {
  const [validation, setValidation] = useState("");
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        const data = new FormData(event.currentTarget);
        const code = String(data.get("code")).trim();
        const start = String(data.get("starts_on"));
        const end = String(data.get("ends_on"));
        if (code && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,35}$/.test(code)) {
          setValidation(
            "Usa lettere, numeri, trattini o trattini bassi per il codice.",
          );
          return;
        }
        if (start && end && start > end) {
          setValidation(
            "La data d’inizio deve precedere o coincidere con la data di fine.",
          );
          return;
        }
        setValidation("");
        onSave({
          name: String(data.get("name")),
          category: String(data.get("category")),
          color: String(data.get("color")),
          code: code || undefined,
          description: String(data.get("description")),
          status: String(data.get("status")),
          starts_on: start || null,
          ends_on: end || null,
        });
      }}
    >
      <label>
        Nome progetto
        <input
          name="name"
          defaultValue={details?.name ?? ""}
          autoFocus
          required
          maxLength={100}
        />
      </label>
      <div className="form-pair">
        <label>
          Area
          <input
            name="category"
            defaultValue={details?.category ?? ""}
            required
            maxLength={60}
          />
        </label>
        <label>
          Codice progetto
          <input
            name="code"
            defaultValue={details?.code ?? ""}
            required={Boolean(details)}
            placeholder={details ? undefined : "Automatico se vuoto"}
            maxLength={36}
          />
        </label>
      </div>
      <label>
        Descrizione progetto
        <textarea
          className="project-description"
          name="description"
          rows={3}
          maxLength={4000}
          defaultValue={details?.description ?? ""}
        />
      </label>
      <div className="form-pair">
        <label>
          Stato progetto
          <select name="status" defaultValue={details?.status ?? "active"}>
            {Object.entries(projectStatusLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Colore
          <select name="color" defaultValue={details?.color ?? "violet"}>
            <option value="violet">Viola</option>
            <option value="blue">Blu</option>
            <option value="teal">Verde</option>
            <option value="amber">Ambra</option>
          </select>
        </label>
      </div>
      <div className="form-pair">
        <label>
          Data d’inizio
          <input
            name="starts_on"
            type="date"
            defaultValue={details?.starts_on ?? ""}
          />
        </label>
        <label>
          Data di fine
          <input
            name="ends_on"
            type="date"
            defaultValue={details?.ends_on ?? ""}
          />
        </label>
      </div>
      {validation && (
        <p role="alert" className="error">
          {validation}
        </p>
      )}
      <footer>
        <button className="secondary" type="button" onClick={onCancel}>
          Annulla
        </button>
        <button className="primary" disabled={busy}>
          {busy ? "Salvataggio…" : details ? "Salva progetto" : "Crea progetto"}
        </button>
      </footer>
    </form>
  );
}

function formatDate(date: string | null) {
  return date
    ? new Date(date + "T12:00:00Z").toLocaleDateString("it-IT", {
        dateStyle: "medium",
        timeZone: "UTC",
      })
    : "—";
}

export function ProjectDetails({
  path,
  expire,
  changed,
  openResource,
  timezone,
}: {
  path: string;
  expire: () => void;
  changed: () => void;
  openResource?: (resource: ProjectResource) => void;
  timezone?: string;
}) {
  const [details, setDetails] = useState<Details | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    const abort = new AbortController();
    request<Details>(path, { signal: abort.signal }).then(
      (current) => {
        if (!abort.signal.aborted) setDetails(current);
      },
      (failure: unknown) => {
        if (abort.signal.aborted) return;
        if (failure instanceof ApiError && failure.status === 401) expire();
        else setError("Scheda progetto non disponibile.");
      },
    );
    return () => abort.abort();
  }, [path, reload, expire]);

  function refresh() {
    setDetails(null);
    setEditing(false);
    setError("");
    setConflict(false);
    setReload((n) => n + 1);
  }

  async function save(draft: ProjectDraft, version: number) {
    setBusy(true);
    setError("");
    setConflict(false);
    try {
      await request(path, {
        method: "PUT",
        body: JSON.stringify({ ...draft, version }),
      });
      setSaved(true);
      refresh();
      changed();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) expire();
      else if (failure instanceof ApiError && failure.status === 409) {
        setConflict(true);
        setError(
          "Il codice è già in uso o il progetto è stato aggiornato. Verifica il codice oppure ricarica la scheda.",
        );
      } else setError("Impossibile salvare le modifiche al progetto.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {error && (
        <p className="error" role="alert">
          {error}{" "}
          {(!details || conflict) && (
            <button className="secondary" type="button" onClick={refresh}>
              Ricarica scheda
            </button>
          )}
        </p>
      )}
      {!details && !error && <p role="status">Caricamento progetto…</p>}
      {details &&
        (editing ? (
          <ProjectForm
            details={details}
            busy={busy}
            onSave={(draft) => void save(draft, details.version)}
            onCancel={() => {
              setEditing(false);
              setError("");
              setConflict(false);
            }}
          />
        ) : (
          <section className="project-details" aria-label="Dati del progetto">
            <h3>{details.name}</h3>
            {details.description && <p>{details.description}</p>}
            <dl>
              <div>
                <dt>Codice</dt>
                <dd>{details.code}</dd>
              </div>
              <div>
                <dt>Area</dt>
                <dd>{details.category}</dd>
              </div>
              <div>
                <dt>Stato</dt>
                <dd>{projectStatusLabels[details.status]}</dd>
              </div>
              <div>
                <dt>Responsabile</dt>
                <dd>{details.lead_name ?? "Da assegnare"}</dd>
              </div>
              <div>
                <dt>Data d’inizio</dt>
                <dd>{formatDate(details.starts_on)}</dd>
              </div>
              <div>
                <dt>Data di fine</dt>
                <dd>{formatDate(details.ends_on)}</dd>
              </div>
            </dl>
            {saved && <p role="status">Progetto aggiornato.</p>}
            {details.can_edit && (
              <button
                className="secondary"
                type="button"
                onClick={() => {
                  setSaved(false);
                  setEditing(true);
                }}
              >
                Modifica progetto
              </button>
            )}
            <ProjectOverviewPanel
              path={path.replace(/\/details$/, "/overview")}
              expire={expire}
              openResource={openResource}
              timezone={timezone}
            />
          </section>
        ))}
    </>
  );
}
