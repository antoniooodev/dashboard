"use client";

import { WorkspaceOperations } from "./workspace-operations";
import { ArrowLeft } from "./icons";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./project-team";

interface Report {
  outcome: "passed" | "failed";
  occurred_at: string;
  backup_point_at: string | null;
}

interface RecoveryStatus {
  id: string;
  name: string;
  backup: Report | null;
  restore_preflight: (Report & { objects_checked: boolean }) | null;
  last_successful_backup_point_at: string | null;
}

interface RecoveryPage {
  items: RecoveryStatus[];
  next: string | null;
}

const clock = new Intl.DateTimeFormat("it-IT", {
  dateStyle: "short",
  timeStyle: "medium",
  timeZone: "UTC",
});

function Timestamp({ value }: { value: string }) {
  return <time dateTime={value}>{clock.format(new Date(value))} UTC</time>;
}

function RecoveryRow({ status }: { status: RecoveryStatus }) {
  const { backup, restore_preflight: preflight } = status;
  const [operating, setOperating] = useState(false);
  return (
    <li className="platform-recovery-row">
      <h3>{status.name}</h3>
      <dl>
        <div>
          <dt>Ultimo backup</dt>
          <dd>
            {backup ? (
              <>
                <strong data-outcome={backup.outcome}>
                  {backup.outcome === "passed" ? "Completato" : "Fallito"}
                </strong>
                <Timestamp value={backup.occurred_at} />
              </>
            ) : (
              <span>Nessun esito registrato</span>
            )}
          </dd>
          {status.last_successful_backup_point_at && (
            <dd>
              <small>
                Ultimo punto di recupero{" "}
                <Timestamp value={status.last_successful_backup_point_at} />
              </small>
            </dd>
          )}
        </div>
        <div>
          <dt>Ultima verifica di ripristino</dt>
          <dd>
            {preflight ? (
              <>
                <strong data-outcome={preflight.outcome}>
                  {preflight.outcome === "passed" ? "Superata" : "Non superata"}
                </strong>
                <Timestamp value={preflight.occurred_at} />
                <small>
                  {preflight.objects_checked
                    ? "Database e allegati"
                    : "Solo database"}
                </small>
              </>
            ) : (
              <span>Nessun esito registrato</span>
            )}
          </dd>
          {preflight?.backup_point_at && (
            <dd>
              <small>
                Punto di recupero esaminato{" "}
                <Timestamp value={preflight.backup_point_at} />
              </small>
            </dd>
          )}
        </div>
      </dl>
      <details onToggle={(event) => setOperating(event.currentTarget.open)}>
        <summary>Richieste di operazioni</summary>
        {operating && <WorkspaceOperations workspace={status.id} />}
      </details>
    </li>
  );
}

export function PlatformRecoveryConsole() {
  const [data, setData] = useState<RecoveryPage | null>(null);
  const [busy, setBusy] = useState(true);
  const [problem, setProblem] = useState<number | null>(null);
  const active = useRef<AbortController>(null);
  const load = useCallback(async (after?: string) => {
    const signal = active.current?.signal;
    if (!signal) return;
    setBusy(true);
    setProblem(null);
    try {
      const result = await request<RecoveryPage>(
        "platform/recovery" +
          (after ? "?after=" + encodeURIComponent(after) : ""),
        { signal },
      );
      if (signal.aborted) return;
      setData((previous) => ({
        items:
          after && previous
            ? [...previous.items, ...result.items]
            : result.items,
        next: result.next,
      }));
    } catch (error) {
      if (signal.aborted) return;
      setData(null);
      setProblem(error instanceof ApiError ? error.status : 500);
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    void load();
    return () => controller.abort();
  }, [load]);

  const next = data?.next;
  return (
    <main className="content workspace-governance">
      <header className="page-heading">
        <h1>Backup e ripristino</h1>
        <a href="/precedente" className="secondary">
          <ArrowLeft size={16} aria-hidden="true" /> Torna a Forma
        </a>
      </header>
      <section
        className="card"
        aria-labelledby="recovery-heading"
        aria-busy={busy}
      >
        <h2 id="recovery-heading">Workspace assegnati</h2>
        {busy && !data && <p role="status">Caricamento degli esiti…</p>}
        {problem === 428 && (
          <>
            <FreshLogin
              membership
              newTab
              confirmed={() => void load()}
              description="Conferma l’accesso con autenticazione a più fattori per consultare gli esiti."
            />
            <button
              type="button"
              className="secondary"
              onClick={() => void load()}
            >
              Ricarica dopo la verifica
            </button>
          </>
        )}
        {problem === 401 && (
          <p role="alert">Accedi a Forma per consultare gli esiti.</p>
        )}
        {problem === 403 && (
          <p role="alert">La consultazione richiede una delega attiva.</p>
        )}
        {problem !== null && ![401, 403, 428].includes(problem) && (
          <>
            <p role="alert">Impossibile caricare gli esiti.</p>
            <button
              type="button"
              className="secondary"
              onClick={() => void load()}
            >
              Riprova
            </button>
          </>
        )}
        {data &&
          (data.items.length ? (
            <ul className="list" role="list">
              {data.items.map((status) => (
                <RecoveryRow key={status.id} status={status} />
              ))}
            </ul>
          ) : (
            <p className="empty">Nessun workspace assegnato.</p>
          ))}
        {next && (
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => void load(next)}
          >
            {busy ? "Caricamento…" : "Mostra altri workspace"}
          </button>
        )}
      </section>
    </main>
  );
}
