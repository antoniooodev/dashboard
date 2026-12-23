import { useEffect, useRef, useState } from "react";
import { ApiError, request, type Project } from "./model";

type TeamOption = { id: string; name: string };
type Report = {
  created: number;
  completed: number;
  scheduled: number;
  estimated_minutes: string;
};
type DayReport = Report & { day: string };
type ActivityReport = Report & { daily?: DayReport[] };
const count = new Intl.NumberFormat("it-IT");
const date = new Intl.DateTimeFormat("it-IT", {
  dateStyle: "medium",
  timeZone: "UTC",
});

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
  const [result, setResult] = useState<{
    report: ActivityReport;
    path: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  const base = `workspaces/${workspace}`;
  const report = result?.report;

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

  async function exportDaily() {
    if (!result || busy) return;
    const abort = new AbortController();
    pending.current = abort;
    setBusy(true);
    setError("");
    try {
      const { daily } = await request<ActivityReport>(result.path, {
        signal: abort.signal,
      });
      if (abort.signal.aborted) return;
      if (!daily?.length) throw new Error("Missing daily activity");
      const lines = daily.map(
        ({ day, created, completed, scheduled, estimated_minutes }) =>
          [day, created, completed, scheduled, estimated_minutes].join(","),
      );
      const csv = [
        "date,created,completed,scheduled,estimated_minutes",
        ...lines,
        "",
      ].join("\r\n");
      const url = URL.createObjectURL(
        new Blob([csv], { type: "text/csv;charset=utf-8" }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = `forma-attivita-${daily[0].day}-${daily.at(-1)?.day}.csv`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (reason) {
      if (abort.signal.aborted) return;
      if (reason instanceof ApiError && reason.status === 401) expire();
      else setError("Impossibile esportare il report.");
    } finally {
      if (!abort.signal.aborted) setBusy(false);
    }
  }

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
              setResult(null);
              setError("");
            }}
            onSubmit={async (event) => {
              event.preventDefault();
              if (busy) return;
              const fields = new FormData(event.currentTarget);
              const query = new URLSearchParams({ group: "day" });
              for (const [key, value] of fields)
                if (value) query.set(key, String(value));
              setBusy(true);
              setError("");
              setResult(null);
              const abort = new AbortController();
              pending.current = abort;
              try {
                const path = `${base}/overview/reports?${query}`;
                const report = await request<ActivityReport>(path, {
                  signal: abort.signal,
                });
                if (!abort.signal.aborted) setResult({ path, report });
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
          {report?.daily && (
            <details className="detail-disclosure">
              <summary>Andamento giornaliero</summary>
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => void exportDaily()}
              >
                Esporta andamento CSV
              </button>
              <div
                className="dashboard-report-trend"
                role="region"
                aria-label="Attività per giorno"
                tabIndex={0}
              >
                <table aria-label="Andamento giornaliero delle attività">
                  <thead>
                    <tr>
                      <th scope="col">Giorno</th>
                      <th scope="col">Create</th>
                      <th scope="col">Completate</th>
                      <th scope="col">In scadenza</th>
                      <th scope="col">Minuti stimati</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.daily.map((day) => (
                      <tr key={day.day}>
                        <th scope="row">
                          <time dateTime={day.day}>
                            {date.format(new Date(day.day))}
                          </time>
                        </th>
                        <td>{count.format(day.created)}</td>
                        <td>{count.format(day.completed)}</td>
                        <td>{count.format(day.scheduled)}</td>
                        <td>{count.format(BigInt(day.estimated_minutes))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
        </>
      )}
    </section>
  );
}
