"use client";

import { ArrowLeft } from "./icons";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./project-team";

interface AuditScope {
  id: string;
  kind: "workspace" | "holding";
  name: string;
}

const lifecycleStates = {
  draft: "Bozza",
  active: "Attivazione",
  suspended: "Sospensione",
  archived: "Archiviazione",
};

type LifecycleState = keyof typeof lifecycleStates;
type AuditEvent = {
  revision: number;
  actor_id: string;
  occurred_at: string;
} & (
  | {
      kind: "lifecycle";
      name: string;
      state: LifecycleState;
      previous_name: string | null;
      previous_state: LifecycleState | null;
    }
  | {
      kind: "association";
      action: "attached" | "moved" | "detached";
      previous_holding_id: string | null;
      holding_id: string | null;
    }
);

interface AuditPage<T> {
  items: T[];
  next: string | null;
}

const clock = new Intl.DateTimeFormat("it-IT", {
  dateStyle: "short",
  timeStyle: "medium",
  timeZone: "UTC",
});
const scopeLabels = { workspace: "Workspace", holding: "Holding" };
const associationActions = {
  attached: "Collegamento a holding",
  moved: "Spostamento tra holding",
  detached: "Rimozione del collegamento",
};

function changeTitle(event: AuditEvent) {
  if (event.kind === "association") return associationActions[event.action];
  if (!event.previous_state) return "Creazione in bozza";
  if (event.previous_state === event.state) return "Modifica del nome";
  if (event.state === "active" && event.previous_state !== "draft")
    return "Riattivazione";
  return lifecycleStates[event.state];
}

function AuditDetails({ event }: { event: AuditEvent }) {
  if (event.kind === "lifecycle")
    return (
      <small>
        {event.previous_name && event.previous_name !== event.name
          ? event.previous_name + " → " + event.name
          : event.name}
      </small>
    );

  return (
    <>
      {event.action !== "attached" && (
        <small>
          Holding precedente ·{" "}
          {event.previous_holding_id ?? "Identità riservata"}
        </small>
      )}
      {event.action !== "detached" && (
        <small>
          Holding di destinazione · {event.holding_id ?? "Identità riservata"}
        </small>
      )}
    </>
  );
}

function AuditList<T>({
  path,
  title,
  empty,
  more,
  focusHeading,
  rows,
}: {
  path: string;
  title: string;
  empty: string;
  more: string;
  focusHeading: boolean;
  rows: (items: T[]) => ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const active = useRef<AbortController>(null);
  const [data, setData] = useState<AuditPage<T> | null>(null);
  const [problem, setProblem] = useState<number | null>(null);
  const [busy, setBusy] = useState(true);

  const load = useCallback(
    async (cursor?: string) => {
      const signal = active.current?.signal;
      if (!signal) return;
      setProblem(null);
      setBusy(true);
      try {
        const page = await request<AuditPage<T>>(
          path + (cursor ? "?after=" + encodeURIComponent(cursor) : ""),
          { signal },
        );
        if (signal.aborted) return;
        setData((previous) => ({
          items:
            cursor && previous
              ? [...previous.items, ...page.items]
              : page.items,
          next: page.next,
        }));
      } catch (error) {
        if (signal.aborted) return;
        setData(null);
        setProblem(error instanceof ApiError ? error.status : 500);
      } finally {
        if (!signal.aborted) setBusy(false);
      }
    },
    [path],
  );

  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    if (focusHeading) heading.current?.focus();
    void load();
    return () => controller.abort();
  }, [focusHeading, load]);

  return (
    <section className="card" aria-labelledby="audit-heading" aria-busy={busy}>
      <h2
        className="platform-audit-heading"
        id="audit-heading"
        ref={heading}
        tabIndex={-1}
      >
        {data && title ? title : "Registro di audit"}
      </h2>
      {busy && !data && <p role="status">Caricamento del registro…</p>}
      {problem === 428 && (
        <>
          <FreshLogin
            membership
            newTab
            confirmed={() => void load()}
            description="Conferma l’accesso con autenticazione a più fattori per leggere il registro."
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
      {problem === 403 && (
        <p role="alert">La lettura del registro richiede una delega attiva.</p>
      )}
      {problem === 401 && (
        <p role="alert">Accedi a Forma per leggere il registro.</p>
      )}
      {problem !== null && ![401, 403, 428].includes(problem) && (
        <>
          <p role="alert">Impossibile caricare il registro.</p>
          <button
            type="button"
            className="secondary"
            onClick={() => void load()}
          >
            Riprova
          </button>
        </>
      )}
      {data && (
        <>
          {data.items.length ? (
            rows(data.items)
          ) : (
            <p className="empty">{empty}</p>
          )}
          {data.next && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => void load(data.next ?? undefined)}
            >
              {busy ? "Caricamento…" : more}
            </button>
          )}
        </>
      )}
    </section>
  );
}

export function PlatformAuditConsole() {
  const [scope, setScope] = useState<AuditScope | null>(null);
  const [returning, setReturning] = useState(false);

  return (
    <main className="content workspace-governance">
      <header className="page-heading">
        <h1>Audit piattaforma</h1>
        <a href="/precedente" className="secondary">
          <ArrowLeft size={16} aria-hidden="true" /> Torna a Forma
        </a>
      </header>
      {scope ? (
        <>
          <div>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setReturning(true);
                setScope(null);
              }}
            >
              <ArrowLeft size={16} aria-hidden="true" /> Tutti gli ambiti
            </button>
          </div>
          <AuditList<AuditEvent>
            key={scope.id}
            path={`platform/${scope.kind === "holding" ? "holdings" : "workspaces"}/${scope.id}/audit`}
            title={scopeLabels[scope.kind] + " · " + scope.name}
            empty="Nessun evento registrato per questo ambito."
            more="Mostra eventi precedenti"
            focusHeading
            rows={(items) => (
              <ul className="list platform-audit-events">
                {items.map((event) => (
                  <li
                    className="project-row"
                    key={event.kind + ":" + event.revision}
                  >
                    <div className="row-body">
                      <strong>{changeTitle(event)}</strong>
                      <AuditDetails event={event} />
                      <small>Operatore · {event.actor_id}</small>
                    </div>
                    <small>
                      <time dateTime={event.occurred_at}>
                        {clock.format(new Date(event.occurred_at))} UTC
                      </time>
                    </small>
                  </li>
                ))}
              </ul>
            )}
          />
        </>
      ) : (
        <AuditList<AuditScope>
          key="scopes"
          path="platform/audit"
          title="Ambiti assegnati"
          empty="Nessun ambito assegnato."
          more="Mostra altri ambiti"
          focusHeading={returning}
          rows={(items) => (
            <ul className="list">
              {items.map((item) => (
                <li
                  className="project-team-row"
                  key={item.kind + ":" + item.id}
                >
                  <div className="project-row">
                    <div className="row-body">
                      <strong title={item.name}>{item.name}</strong>
                      <small>{scopeLabels[item.kind]}</small>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="secondary"
                    aria-label={"Apri registro di " + item.name}
                    onClick={() => setScope(item)}
                  >
                    Apri registro
                  </button>
                </li>
              ))}
            </ul>
          )}
        />
      )}
    </main>
  );
}
