import { useState } from "react";
import { saveFile } from "../download";
import { countLabel } from "../piattaforma/parts";
import { addDays, isDay } from "../week";
import { useResource, useWorkspace } from "../workspace";
import {
  activityCsv,
  columns,
  hoursLabel,
  validPeriod,
  type Activity,
  type Day,
} from "./activity";
import { ActivityChart, ActivityTable } from "./chart";

type Report = Activity & { daily: Day[] };
export interface Scope {
  project: string;
  team: string;
  /** Both days are empty while a ready period is chosen. */
  from: string;
  through: string;
  days: string;
  view: string;
}
export const periods = ["7", "30", "90"];

/** Work created, finished and due in a period, never person by person. */
export function ActivityReport({
  scope,
  change,
}: {
  scope: Scope;
  change: (next: Partial<Scope>) => void;
}) {
  const { id: workspace, overview, today, revision } = useWorkspace();
  const { project, team, days, view } = scope;
  const custom = scope.from !== "";
  const from = custom ? scope.from : addDays(today, 1 - Number(days));
  const through = custom ? scope.through : today;
  const base = `workspaces/${workspace}`;
  const teams = useResource<{ teams: { id: string; name: string }[] }>(
    base + "/teams",
    revision,
  );
  const query = new URLSearchParams({
    from,
    through,
    group: "day",
    ...(project && { project }),
    ...(team && { team }),
  });
  const { data, error, retry } = useResource<Report>(
    `${base}/overview/reports?${query}`,
    revision,
  );
  // The last answer stays in place, dimmed, until the next one arrives.
  const [shown, setShown] = useState<Report>();
  if (data && data !== shown) setShown(data);
  const report = data ?? (error === undefined ? shown : undefined);
  const items = report ? columns(report.daily) : [];

  return (
    <section aria-labelledby="report-title" className="activity-report">
      <h2 id="report-title">Come procede il lavoro</h2>
      <div className="filters">
        <div className="choices track" role="group" aria-label="Periodo">
          {periods.map((count) => (
            <button
              key={count}
              type="button"
              aria-pressed={!custom && days === count}
              onClick={() => change({ days: count, from: "", through: "" })}
            >
              {count} giorni
            </button>
          ))}
          <button
            type="button"
            aria-pressed={custom}
            onClick={() => change({ from, through })}
          >
            Scegli le date
          </button>
        </div>
        <select
          className="filter"
          aria-label="Progetto"
          value={project}
          onChange={({ target }) => change({ project: target.value })}
        >
          <option value="">Tutti i progetti</option>
          {overview.projects.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        {(team || teams.data?.teams.length) && (
          <select
            className="filter"
            aria-label="Team"
            value={team}
            onChange={({ target }) => change({ team: target.value })}
          >
            <option value="">Tutti i team</option>
            {teams.data?.teams.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
            {team && !teams.data?.teams.some(({ id }) => id === team) && (
              <option value={team}>Team scelto</option>
            )}
          </select>
        )}
      </div>
      {custom && <Dates key={from + through} {...{ from, through, change }} />}
      {report ? (
        <div className="activity-result" aria-busy={!data}>
          <dl className="figures">
            <Figure
              name="Create"
              value={countLabel(report.created)}
              meaning="Aggiunte nel periodo"
            />
            <Figure
              name="Completate"
              value={countLabel(report.completed)}
              meaning="Finite nel periodo"
            />
            <Figure
              name="In scadenza"
              value={countLabel(report.scheduled)}
              meaning="Con la scadenza nel periodo, anche se già chiuse"
            />
            <Figure
              name="Tempo stimato"
              value={hoursLabel(report.estimated_minutes)}
              meaning="Somma delle stime di quelle in scadenza"
            />
          </dl>
          {view === "table" ? (
            <ActivityTable items={items} />
          ) : report.created || report.completed ? (
            <ActivityChart key={from + through} items={items} />
          ) : (
            <p>Nessuna attività creata o completata in questo periodo.</p>
          )}
          <div className="actions">
            <button
              type="button"
              className="button"
              onClick={() => change({ view: view === "table" ? "" : "table" })}
            >
              {view === "table" ? "Mostra il grafico" : "Mostra la tabella"}
            </button>
            <button
              type="button"
              className="button"
              disabled={!data}
              onClick={() =>
                saveFile(
                  new Blob([activityCsv(report.daily)], {
                    type: "text/csv;charset=utf-8",
                  }),
                  `attivita-${from}-${through}.csv`,
                )
              }
            >
              Scarica i giorni in CSV
            </button>
          </div>
        </div>
      ) : error === 404 ? (
        <p role="alert">
          Il progetto o il team scelto non è più disponibile. Scegline un altro.
        </p>
      ) : error === undefined ? (
        <p role="status">Carico il report…</p>
      ) : (
        <div className="actions">
          <p role="alert" className="problem">
            Non riesco a caricare il report.
          </p>
          <button type="button" className="button" onClick={retry}>
            Riprova
          </button>
        </div>
      )}
      <p className="quiet">
        Conta solo le attività che puoi vedere, senza dividerle per persona.
      </p>
    </section>
  );
}

function Figure({
  name,
  value,
  meaning,
}: {
  name: string;
  value: string;
  meaning: string;
}) {
  return (
    <div>
      <dt>
        <strong>{name}</strong>
        <small>{meaning}</small>
      </dt>
      <dd>{value}</dd>
    </div>
  );
}

/** Typed days reach the address together, once they make a valid period. */
function Dates({
  from,
  through,
  change,
}: {
  from: string;
  through: string;
  change: (next: Partial<Scope>) => void;
}) {
  const [draft, setDraft] = useState({ from, through });
  const [problem, setProblem] = useState("");
  const field = (name: "from" | "through", label: string) => (
    <label className="field">
      {label}
      <input
        className="input"
        type="date"
        required
        value={draft[name]}
        onChange={({ target }) => setDraft({ ...draft, [name]: target.value })}
      />
    </label>
  );
  return (
    <form
      className="activity-dates"
      onSubmit={(event) => {
        event.preventDefault();
        const next =
          isDay(draft.from) &&
          isDay(draft.through) &&
          validPeriod(draft.from, draft.through);
        setProblem(
          next
            ? ""
            : "Scegli un periodo di un anno al massimo, dal primo all’ultimo giorno.",
        );
        if (next) change(draft);
      }}
    >
      {field("from", "Dal")}
      {field("through", "Al")}
      <button className="button">Mostra</button>
      {problem && (
        <p role="alert" className="problem">
          {problem}
        </p>
      )}
    </form>
  );
}
