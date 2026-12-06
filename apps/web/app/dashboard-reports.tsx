import { useEffect, useRef, useState } from "react";
import { ApiError, request, type Project } from "./model";

type TeamOption = { id: string; name: string };
type Report = {
  created: number;
  completed: number;
  scheduled: number;
  estimated_minutes: string;
};
const count = new Intl.NumberFormat("it-IT");

export function DashboardReports({
  workspace,
  projects,
  from,
  today,
  expire,
}: {
  workspace: string;
  projects: Project[];
  from: string;
  today: string;
  expire: () => void;
}) {
  const open = true;
  const [teams, setTeams] = useState<TeamOption[]>([]);
  const [teamsError, setTeamsError] = useState(false);
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  const base = `workspaces/${workspace}`;

  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    setTeamsError(false);
    request<{ teams: TeamOption[] }>(base + "/teams", {
      signal: abort.signal,
    }).then(
      ({ teams }) => {
        if (!abort.signal.aborted) setTeams(teams);
      },
      (reason) => {
        if (abort.signal.aborted) return;
        setTeams([]);
        if (reason instanceof ApiError && reason.status === 401) expire();
        else setTeamsError(true);
      },
    );
    return () => {
      abort.abort();
      pending.current?.abort();
    };
  }, [open, base, expire]);

  return (
    <section
      className="card dashboard-report"
      aria-labelledby="activity-report-title"
    >
      <header className="card-header">
        <h2 id="activity-report-title">Report attività</h2>
      </header>
      {open && (
        <>
          <form
            className="note-controls"
            onChange={() => {
              setReport(null);
              setError("");
            }}
            onSubmit={async (event) => {
              event.preventDefault();
              if (busy) return;
              const fields = new FormData(event.currentTarget);
              const query = new URLSearchParams();
              for (const [key, value] of fields)
                if (value) query.set(key, String(value));
              setBusy(true);
              setError("");
              setReport(null);
              const abort = new AbortController();
              pending.current = abort;
              try {
                const result = await request<Report>(
                  `${base}/overview/reports?${query}`,
                  { signal: abort.signal },
                );
                if (!abort.signal.aborted) setReport(result);
              } catch (reason) {
                if (abort.signal.aborted) return;
                if (reason instanceof ApiError && reason.status === 401)
                  expire();
                else if (reason instanceof ApiError && reason.status === 400)
                  setError(
                    "Scegli un intervallo valido di massimo 366 giorni.",
                  );
                else if (reason instanceof ApiError && reason.status === 404)
                  setError(
                    "Il progetto o il team selezionato non è più disponibile.",
                  );
                else setError("Report non disponibile.");
              } finally {
                if (!abort.signal.aborted) setBusy(false);
              }
            }}
          >
            <label>
              Dal
              <input
                name="from"
                type="date"
                required
                defaultValue={from}
                disabled={busy}
              />
            </label>
            <label>
              Al
              <input
                name="through"
                type="date"
                required
                defaultValue={today}
                disabled={busy}
              />
            </label>
            <label>
              Progetto
              <select name="project" disabled={busy}>
                <option value="">Tutti i progetti</option>
                {projects.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Team
              <select name="team" disabled={busy || teamsError}>
                <option value="">Tutti i team</option>
                {teams.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <button className="secondary" type="submit" disabled={busy}>
              Genera report
            </button>
          </form>
          {teamsError && <p role="status">Filtro per team non disponibile.</p>}
          {busy && <p role="status">Caricamento del report…</p>}
          {error && <p role="alert">{error}</p>}
          {report && (
            <dl className="dashboard-report-results" aria-live="polite">
              <div>
                <dt>Create</dt>
                <dd>{count.format(report.created)}</dd>
              </div>
              <div>
                <dt>Completate</dt>
                <dd>{count.format(report.completed)}</dd>
              </div>
              <div>
                <dt>In scadenza nel periodo</dt>
                <dd>{count.format(report.scheduled)}</dd>
              </div>
              <div>
                <dt>Minuti stimati sulle scadenze</dt>
                <dd>{count.format(BigInt(report.estimated_minutes))}</dd>
              </div>
            </dl>
          )}
        </>
      )}
    </section>
  );
}
