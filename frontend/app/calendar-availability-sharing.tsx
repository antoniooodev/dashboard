"use client";

import { useEffect, useRef, useState } from "react";
import { ApiError, request } from "./model";

type Sharing = { project_id: string | null; name: string; enabled: boolean };

export function CalendarAvailabilitySharing({
  workspace,
  expire,
  close,
}: {
  workspace: string;
  expire: () => void;
  close: () => void;
}) {
  const [preferences, setPreferences] = useState<Sharing[] | null>(null);
  const [saving, setSaving] = useState(false);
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
    Promise.all([
      request<Sharing[]>(path + "/availability-sharing", {
        signal: abort.signal,
      }),
      request<{ enabled: boolean }>(path + "/workspace/availability-sharing", {
        signal: abort.signal,
      }),
    ]).then(
      ([projects, company]) => {
        if (!abort.signal.aborted)
          setPreferences([
            {
              project_id: null,
              name: "Eventi aziendali",
              enabled: company.enabled,
            },
            ...projects,
          ]);
      },
      (reason) => {
        if (abort.signal.aborted) return;
        if (reason instanceof ApiError && reason.status === 401) expire();
        else setError("Impossibile caricare le preferenze di disponibilità.");
      },
    );
    return () => abort.abort();
  }, [path, expire, reload]);

  async function change(scope: Sharing, enabled: boolean) {
    if (operation.current) return;
    const abort = new AbortController();
    operation.current = abort;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const saved = await request<{ enabled: boolean }>(
        path +
          (scope.project_id ? "/projects/" + scope.project_id : "/workspace") +
          "/availability-sharing",
        {
          method: "PUT",
          body: JSON.stringify({ enabled }),
          signal: abort.signal,
        },
      );
      if (abort.signal.aborted) return;
      setPreferences(
        (current) =>
          current?.map((row) =>
            row.project_id === scope.project_id
              ? { ...row, enabled: saved.enabled }
              : row,
          ) ?? null,
      );
      setMessage(
        saved.enabled ? "Disponibilità condivisa." : "Condivisione revocata.",
      );
    } catch (reason) {
      if (abort.signal.aborted) return;
      if (reason instanceof ApiError && reason.status === 401) expire();
      else {
        setError("Impossibile aggiornare la condivisione. Riprova.");
        setReload((count) => count + 1);
      }
    } finally {
      if (operation.current === abort) operation.current = null;
      if (!abort.signal.aborted) setSaving(false);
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
          disabled={saving}
          onClick={close}
        >
          Chiudi preferenze
        </button>
      </header>
      <p>
        Gli organizzatori autorizzati possono vedere se sei libero od occupato
        negli orari proposti per gli eventi e i progetti selezionati. I dettagli
        dei tuoi eventi restano privati.
      </p>
      {message && <p role="status">{message}</p>}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {!preferences && !error && (
        <p role="status">Caricamento delle preferenze…</p>
      )}
      {preferences && (
        <fieldset className="calendar-participants" disabled={saving}>
          <legend>Condividi la disponibilità</legend>
          <div className="calendar-participant-list">
            {preferences.map((scope) => (
              <label key={scope.project_id ?? "company"}>
                <input
                  type="checkbox"
                  checked={scope.enabled}
                  onChange={(event) => void change(scope, event.target.checked)}
                />
                {scope.name}
              </label>
            ))}
          </div>
        </fieldset>
      )}
    </section>
  );
}
