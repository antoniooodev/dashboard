"use client";

import { useEffect, useRef, useState } from "react";
import { ApiError, request } from "./model";

type ProjectSharing = { project_id: string; name: string; enabled: boolean };

export function CalendarAvailabilitySharing({
  workspace,
  expire,
  close,
}: {
  workspace: string;
  expire: () => void;
  close: () => void;
}) {
  const [projects, setProjects] = useState<ProjectSharing[] | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const operation = useRef<AbortController>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const path = "workspaces/" + workspace + "/calendar";

  useEffect(() => {
    heading.current?.focus();
    return () => operation.current?.abort();
  }, []);

  useEffect(() => {
    const abort = new AbortController();
    request<ProjectSharing[]>(path + "/availability-sharing", {
      signal: abort.signal,
    }).then(
      (data) => {
        if (!abort.signal.aborted) setProjects(data);
      },
      (reason) => {
        if (abort.signal.aborted) return;
        if (reason instanceof ApiError && reason.status === 401) expire();
        else setError("Impossibile caricare le preferenze di disponibilità.");
      },
    );
    return () => abort.abort();
  }, [path, expire, reload]);

  async function change(project: ProjectSharing, enabled: boolean) {
    if (operation.current) return;
    const abort = new AbortController();
    operation.current = abort;
    setSaving(project.project_id);
    setError("");
    setMessage("");
    try {
      const saved = await request<{ enabled: boolean }>(
        path + "/projects/" + project.project_id + "/availability-sharing",
        {
          method: "PUT",
          body: JSON.stringify({ enabled }),
          signal: abort.signal,
        },
      );
      if (abort.signal.aborted) return;
      setProjects(
        (current) =>
          current?.map((row) =>
            row.project_id === project.project_id
              ? { ...row, enabled: saved.enabled }
              : row,
          ) ?? null,
      );
      setMessage(
        saved.enabled
          ? "Disponibilità condivisa con " + project.name + "."
          : "Condivisione revocata per " + project.name + ".",
      );
    } catch (reason) {
      if (abort.signal.aborted) return;
      if (reason instanceof ApiError && reason.status === 401) expire();
      else {
        setError(
          "Aggiornamento non riuscito. Verifica l’accesso al progetto e riprova.",
        );
        setReload((count) => count + 1);
      }
    } finally {
      if (operation.current === abort) operation.current = null;
      if (!abort.signal.aborted) setSaving(null);
    }
  }

  return (
    <section
      className="card calendar-availability-panel"
      aria-label="Condivisione della disponibilità"
    >
      <header className="card-header">
        <h2 ref={heading} tabIndex={-1}>
          Condivisione della disponibilità
        </h2>
        <button
          type="button"
          className="secondary"
          disabled={saving !== null}
          onClick={close}
        >
          Chiudi preferenze
        </button>
      </header>
      <p>
        Per i progetti selezionati, i responsabili possono vedere se sei libero
        od occupato negli orari proposti. I dettagli dei tuoi eventi restano
        privati.
      </p>
      {message && <p role="status">{message}</p>}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {!projects && !error && <p role="status">Caricamento dei progetti…</p>}
      {projects?.length === 0 && <p>Nessun progetto attivo.</p>}
      {projects && projects.length > 0 && (
        <fieldset className="calendar-participants" disabled={saving !== null}>
          <legend>Condividi per progetto</legend>
          <div className="calendar-participant-list">
            {projects.map((project) => (
              <label key={project.project_id}>
                <input
                  type="checkbox"
                  checked={project.enabled}
                  onChange={(event) =>
                    void change(project, event.target.checked)
                  }
                />
                {project.name}
              </label>
            ))}
          </div>
        </fieldset>
      )}
    </section>
  );
}
