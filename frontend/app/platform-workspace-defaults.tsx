"use client";

import { useEffect, useRef, useState } from "react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./project-team";

const modules = {
  projects: "Progetti",
  tasks: "Attività",
  calendar: "Agenda",
  notes: "Note",
  finance: "Spese",
  storage: "Archiviazione",
};
type Module = keyof typeof modules;
type Defaults = {
  revision: number;
  modules: Module[];
  storage: { quota_bytes: string; retention_days: number } | null;
};
const path = "platform/workspace-defaults";
const errors: Record<number, string> = {
  401: "Accedi di nuovo a Forma.",
  403: "I valori iniziali sono riservati all’Owner corrente.",
  409: "I valori iniziali sono cambiati. Ricaricali prima di salvare.",
  422: "Verifica i moduli selezionati, la quota e il periodo di conservazione.",
};

export function PlatformWorkspaceDefaults() {
  const [snapshot, setSnapshot] = useState<Defaults | null>(null);
  const [enabled, setEnabled] = useState<Module[]>([]);
  const [policy, setPolicy] = useState(false);
  const [quota, setQuota] = useState("");
  const [retention, setRetention] = useState("");
  const [problem, setProblem] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const active = useRef<AbortController>(null);
  const pending = useRef<{ body: string; key: string } | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function load(save = false) {
    if (busy) return;
    let options: RequestInit = {};
    if (save && snapshot) {
      if (
        (enabled.includes("tasks") || enabled.includes("calendar")) &&
        !enabled.includes("projects")
      ) {
        setProblem(422);
        return;
      }
      const body = JSON.stringify({
        revision: snapshot.revision,
        modules: enabled,
        storage: policy
          ? { quota_bytes: quota, retention_days: Number(retention) }
          : null,
      });
      if (pending.current?.body !== body)
        pending.current = { body, key: crypto.randomUUID() };
      options = {
        method: "PUT",
        body,
        headers: { "Idempotency-Key": pending.current.key },
      };
    }
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setProblem(null);
    setSaved(false);
    try {
      const result = await request<Defaults>(path, {
        ...options,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      pending.current = null;
      setSnapshot(result);
      setEnabled(result.modules);
      setPolicy(Boolean(result.storage));
      setQuota(result.storage?.quota_bytes ?? "");
      setRetention(result.storage?.retention_days.toString() ?? "");
      setSaved(save);
    } catch (failure) {
      if (!controller.signal.aborted) {
        const code = failure instanceof ApiError ? failure.status : 500;
        if ([401, 403, 428].includes(code)) setSnapshot(null);
        setProblem(code);
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <section
      className="card"
      aria-labelledby="platform-defaults-heading"
      aria-busy={busy}
    >
      <h2 id="platform-defaults-heading">Valori iniziali dei workspace</h2>
      <p>
        Moduli e policy di archiviazione applicati alla creazione di un nuovo
        workspace.
      </p>
      {!snapshot && !busy && problem === null && (
        <button type="button" className="secondary" onClick={() => void load()}>
          Apri configurazione
        </button>
      )}
      {!snapshot && busy && <p role="status">Caricamento configurazione…</p>}
      {problem === 428 ? (
        <>
          <FreshLogin
            membership
            newTab
            confirmed={() => void load()}
            description="Conferma l’accesso con autenticazione a più fattori per configurare i nuovi workspace."
          />
          <button
            type="button"
            className="secondary"
            onClick={() => void load()}
          >
            Ricarica dopo la verifica
          </button>
        </>
      ) : (
        problem !== null && (
          <>
            <p role="alert">
              {errors[problem] ??
                ([400, 422].includes(problem)
                  ? errors[422]
                  : "Configurazione al momento non disponibile.")}
            </p>
            {(problem === 409 || (!snapshot && problem >= 500)) && (
              <button
                type="button"
                className="secondary"
                onClick={() => void load()}
              >
                Ricarica valori iniziali
              </button>
            )}
          </>
        )
      )}
      {saved && <p role="status">Valori iniziali salvati.</p>}
      {snapshot && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void load(true);
          }}
        >
          <fieldset disabled={busy || problem === 409}>
            <legend>Moduli disponibili alla creazione</legend>
            {Object.entries(modules).map(([key, label]) => (
              <label key={key}>
                <input
                  type="checkbox"
                  checked={enabled.includes(key as Module)}
                  onChange={(event) => {
                    const module = key as Module;
                    setSaved(false);
                    setEnabled((current) =>
                      event.target.checked
                        ? [...current, module]
                        : current.filter((value) => value !== module),
                    );
                    if (module === "storage" && event.target.checked)
                      setPolicy(true);
                  }}
                />
                {label}
              </label>
            ))}
            <small>Attività e Agenda richiedono Progetti.</small>
          </fieldset>
          <fieldset disabled={busy || problem === 409}>
            <legend>Policy di archiviazione</legend>
            <label>
              <input
                type="checkbox"
                checked={policy}
                readOnly={enabled.includes("storage")}
                disabled={enabled.includes("storage")}
                onChange={(event) => {
                  setSaved(false);
                  setPolicy(event.target.checked);
                }}
              />
              Imposta quota e conservazione
            </label>
            {policy && (
              <>
                <label>
                  Quota in byte
                  <input
                    value={quota}
                    inputMode="numeric"
                    pattern="[0-9]+"
                    maxLength={19}
                    onChange={(event) => {
                      setSaved(false);
                      setQuota(event.target.value);
                    }}
                    required
                  />
                </label>
                <label>
                  Conservazione in giorni
                  <input
                    type="number"
                    min={0}
                    max={36500}
                    step={1}
                    value={retention}
                    onChange={(event) => {
                      setSaved(false);
                      setRetention(event.target.value);
                    }}
                    required
                  />
                </label>
              </>
            )}
          </fieldset>
          <button
            type="submit"
            className="secondary"
            disabled={busy || problem === 409}
          >
            Salva valori iniziali
          </button>
        </form>
      )}
    </section>
  );
}
