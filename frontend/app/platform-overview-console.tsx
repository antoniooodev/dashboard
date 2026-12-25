"use client";

import { ArrowLeft } from "./icons";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./project-team";

interface LifecycleCounts {
  draft: string;
  active: string;
  suspended: string;
  archived: string;
}

interface ReportCoverage {
  passed: string;
  failed: string;
  unreported: string;
}

interface Snapshot {
  as_of: string;
  services: { core_api: "reachable"; database: "reachable" };
  workspaces: LifecycleCounts;
  holdings: LifecycleCounts;
  accounts: { enabled: string; disabled: string };
  storage: {
    workspace_count: string;
    quota_bytes: string;
    charged_bytes: string;
  };
  security: { invitation_mismatches_30d: string };
  recovery: { backup: ReportCoverage; restore_preflight: ReportCoverage };
}

const clock = new Intl.DateTimeFormat("it-IT", {
  dateStyle: "short",
  timeStyle: "medium",
  timeZone: "UTC",
});
const count = new Intl.NumberFormat("it-IT");
const bytes = new Intl.NumberFormat("it-IT", { style: "unit", unit: "byte" });
const serviceStatus = { reachable: "Raggiungibile" };

function Metrics({ values }: { values: [string, ReactNode][] }) {
  return (
    <dl className="platform-overview-metrics">
      {values.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function formatCount(value: string) {
  return count.format(BigInt(value));
}

function LifecycleMetrics({ data }: { data: LifecycleCounts }) {
  return (
    <Metrics
      values={[
        ["In bozza", formatCount(data.draft)],
        ["Attivi", formatCount(data.active)],
        ["Sospesi", formatCount(data.suspended)],
        ["Archiviati", formatCount(data.archived)],
      ]}
    />
  );
}

function RecoveryMetrics({ data }: { data: ReportCoverage }) {
  return (
    <Metrics
      values={[
        ["Ultimo esito positivo", formatCount(data.passed)],
        ["Ultimo esito negativo", formatCount(data.failed)],
        ["Nessun esito registrato", formatCount(data.unreported)],
      ]}
    />
  );
}

function OverviewMetrics({ data }: { data: Snapshot }) {
  return (
    <div className="platform-overview-groups">
      <section aria-labelledby="platform-services">
        <h3 id="platform-services">Servizi core</h3>
        <Metrics
          values={[
            ["API", serviceStatus[data.services.core_api]],
            ["Database", serviceStatus[data.services.database]],
          ]}
        />
      </section>
      <section aria-labelledby="platform-accounts">
        <h3 id="platform-accounts">Account</h3>
        <Metrics
          values={[
            ["Abilitati", formatCount(data.accounts.enabled)],
            ["Disabilitati", formatCount(data.accounts.disabled)],
          ]}
        />
      </section>
      <section aria-labelledby="platform-workspaces">
        <h3 id="platform-workspaces">Workspace</h3>
        <LifecycleMetrics data={data.workspaces} />
      </section>
      <section aria-labelledby="platform-holdings">
        <h3 id="platform-holdings">Holding</h3>
        <LifecycleMetrics data={data.holdings} />
      </section>
      <section aria-labelledby="platform-storage">
        <h3 id="platform-storage">Archiviazione</h3>
        <Metrics
          values={[
            [
              "Workspace attivi con quota",
              formatCount(data.storage.workspace_count),
            ],
            ["Quota totale", bytes.format(BigInt(data.storage.quota_bytes))],
            [
              "Spazio conteggiato",
              bytes.format(BigInt(data.storage.charged_bytes)),
            ],
          ]}
        />
      </section>
      <section aria-labelledby="platform-security">
        <h3 id="platform-security">Sicurezza degli inviti</h3>
        <Metrics
          values={[
            [
              "Rifiuti per indirizzo diverso negli ultimi 30 giorni",
              formatCount(data.security.invitation_mismatches_30d),
            ],
          ]}
        />
      </section>
      <section aria-labelledby="platform-backups">
        <h3 id="platform-backups">Backup dei workspace attivi</h3>
        <RecoveryMetrics data={data.recovery.backup} />
      </section>
      <section aria-labelledby="platform-restore-checks">
        <h3 id="platform-restore-checks">Ripristino dei workspace attivi</h3>
        <RecoveryMetrics data={data.recovery.restore_preflight} />
      </section>
    </div>
  );
}

export function PlatformOverviewConsole() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [busy, setBusy] = useState(true);
  const [problem, setProblem] = useState<number | null>(null);
  const active = useRef<AbortController>(null);

  const load = useCallback(async () => {
    active.current?.abort();
    const attempt = new AbortController();
    active.current = attempt;
    setBusy(true);
    setProblem(null);
    setSnapshot(null);
    try {
      const data = await request<Snapshot>("platform/overview", {
        signal: attempt.signal,
      });
      if (!attempt.signal.aborted) setSnapshot(data);
    } catch (error) {
      if (!attempt.signal.aborted)
        setProblem(error instanceof ApiError ? error.status : 500);
    } finally {
      if (!attempt.signal.aborted) setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => active.current?.abort();
  }, [load]);

  return (
    <main className="content workspace-governance platform-overview">
      <header className="page-heading">
        <h1>Panoramica di piattaforma</h1>
        <a href="/precedente" className="secondary">
          <ArrowLeft size={16} aria-hidden="true" /> Torna a Forma
        </a>
      </header>
      <section
        className="card"
        aria-labelledby="platform-metrics"
        aria-busy={busy}
      >
        <div className="card-header">
          <h2 id="platform-metrics">Indicatori operativi</h2>
          {problem === null && (
            <button
              type="button"
              className="secondary"
              aria-disabled={busy}
              onClick={() => {
                if (!busy) void load();
              }}
            >
              Aggiorna indicatori
            </button>
          )}
        </div>
        {busy && <p role="status">Caricamento degli indicatori…</p>}
        {snapshot && (
          <>
            <p className="metric-snapshot" role="status">
              Aggiornati il{" "}
              <time dateTime={snapshot.as_of}>
                {clock.format(new Date(snapshot.as_of))} UTC
              </time>
            </p>
            <OverviewMetrics data={snapshot} />
          </>
        )}
        {problem === 428 && (
          <>
            <FreshLogin
              membership
              newTab
              confirmed={() => void load()}
              description="Conferma l’accesso con autenticazione a più fattori per consultare gli indicatori."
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
          <p role="alert">Accedi a Forma per consultare gli indicatori.</p>
        )}
        {problem === 403 && (
          <p role="alert">
            La panoramica è riservata all’Owner di piattaforma.
          </p>
        )}
        {problem !== null && ![401, 403, 428].includes(problem) && (
          <>
            <p role="alert">Impossibile caricare gli indicatori.</p>
            <button
              type="button"
              className="secondary"
              onClick={() => void load()}
            >
              Riprova
            </button>
          </>
        )}
      </section>
    </main>
  );
}
