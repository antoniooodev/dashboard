import { useEffect, useRef, useState } from "react";
import {
  ApiError,
  request,
  workspaceModuleLabels,
  type WorkspaceModule,
} from "./model";
import { FreshLogin } from "./project-team";

interface Preview {
  modules: WorkspaceModule[];
  team_count: number;
  department_count: number;
  timezone: string;
  quota_bytes: string | null;
  retention_days: number | null;
  snapshot: string;
}

export function WorkspaceConfigurationClone({
  source,
  close,
  created,
}: {
  source: { id: string; name: string };
  close: () => void;
  created: () => void;
}) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [reload, setReload] = useState(0);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState(0);
  const scope = useRef<AbortController | null>(null);
  const receipt = useRef<{
    name: string;
    snapshot: string;
    key: string;
  } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const path = `platform/workspaces/${source.id}/clone`;

  useEffect(() => {
    const abort = new AbortController();
    scope.current = abort;
    setLoading(true);
    setPreview(null);
    setProblem(0);
    request<Preview>(path, { signal: abort.signal }).then(
      (data) => {
        if (abort.signal.aborted) return;
        setPreview(data);
        setLoading(false);
      },
      (reason) => {
        if (abort.signal.aborted) return;
        setProblem(reason instanceof ApiError ? reason.status : 500);
        setLoading(false);
      },
    );
    return () => abort.abort();
  }, [path, reload]);

  useEffect(() => {
    if (preview) input.current?.focus();
  }, [preview]);
  const refresh = () => setReload((value) => value + 1);

  return (
    <form
      onSubmit={async (event) => {
        event.preventDefault();
        const signal = scope.current?.signal;
        const trimmed = name.trim();
        if (!preview || !trimmed || busy || !signal) return;
        const snapshot = preview.snapshot;
        if (
          receipt.current?.name !== trimmed ||
          receipt.current.snapshot !== snapshot
        )
          receipt.current = {
            name: trimmed,
            snapshot,
            key: crypto.randomUUID(),
          };
        setBusy(true);
        setProblem(0);
        try {
          await request(path, {
            method: "POST",
            signal,
            headers: { "Idempotency-Key": receipt.current.key },
            body: JSON.stringify({ name: trimmed, snapshot }),
          });
          if (!signal.aborted) created();
        } catch (reason) {
          if (signal.aborted) return;
          setProblem(reason instanceof ApiError ? reason.status : 500);
        } finally {
          if (!signal.aborted) setBusy(false);
        }
      }}
    >
      <fieldset disabled={busy || loading}>
        <legend>Duplica configurazione di {source.name}</legend>
        {loading && <p role="status">Caricamento configurazione…</p>}
        {preview && (
          <>
            <dl className="dashboard-report-results">
              <div>
                <dt>Moduli</dt>
                <dd>
                  {preview.modules
                    .map((module) => workspaceModuleLabels[module])
                    .join(", ") || "Nessuno"}
                </dd>
              </div>
              <div>
                <dt>Fuso orario</dt>
                <dd>{preview.timezone}</dd>
              </div>
              <div>
                <dt>Struttura</dt>
                <dd>
                  {preview.team_count} team · {preview.department_count} reparti
                </dd>
              </div>
              {preview.quota_bytes !== null && (
                <div>
                  <dt>Quota file</dt>
                  <dd>
                    {BigInt(preview.quota_bytes).toLocaleString("it-IT")} byte
                  </dd>
                </div>
              )}
              {preview.retention_days !== null && (
                <div>
                  <dt>Conservazione file</dt>
                  <dd>{preview.retention_days} giorni</dd>
                </div>
              )}
            </dl>
            <p>
              La bozza avrà un nuovo ID e partirà senza membri e dati operativi.
            </p>
            <label>
              Nome del nuovo workspace
              <input
                ref={input}
                required
                maxLength={120}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <button
              type="submit"
              className="primary"
              disabled={!name.trim() || [401, 403, 409, 428].includes(problem)}
            >
              Crea copia in bozza
            </button>
          </>
        )}
        {problem === 428 ? (
          <FreshLogin
            membership
            newTab
            confirmed={refresh}
            description="Verifica nuovamente la tua identità per proseguire."
          />
        ) : (
          problem !== 0 && (
            <p role="alert">
              {problem === 409
                ? "La configurazione del workspace è cambiata. Ricaricala prima di confermare."
                : problem === 403
                  ? "La delega per duplicare questo workspace non è più disponibile."
                  : problem === 401
                    ? "Accedi a Forma per continuare."
                    : "Duplicazione non disponibile."}
            </p>
          )
        )}
        {(problem === 409 || (problem >= 500 && !preview)) && (
          <button className="secondary" type="button" onClick={refresh}>
            Ricarica configurazione
          </button>
        )}
      </fieldset>
      <button
        className="secondary"
        type="button"
        disabled={busy}
        onClick={close}
      >
        Annulla
      </button>
    </form>
  );
}
