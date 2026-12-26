import { useState } from "react";
import { locale, lowered, t } from "../../text";
import { saveFile } from "../download";
import { countLabel } from "../piattaforma/parts";
import { addDays, isDay } from "../week";
import { useKept, useWorkspace } from "../workspace";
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
  const teams = useKept<{ teams: { id: string; name: string }[] }>(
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
  const { data, error, retry } = useKept<Report>(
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
      <h2 id="report-title">{t("How the work is going")}</h2>
      <div className="filters">
        <div className="choices track" role="group" aria-label={t("Period")}>
          {periods.map((count) => (
            <button
              key={count}
              type="button"
              aria-pressed={!custom && days === count}
              onClick={() => change({ days: count, from: "", through: "" })}
            >
              {t("{count} days", { count })}
            </button>
          ))}
          <button
            type="button"
            aria-pressed={custom}
            onClick={() => change({ from, through })}
          >
            {t("Choose the dates")}
          </button>
        </div>
        <select
          className="filter"
          aria-label={t("Project")}
          value={project}
          onChange={({ target }) => change({ project: target.value })}
        >
          <option value="">{t("All projects")}</option>
          {overview.projects.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        {(team || !!teams.data?.teams.length) && (
          <select
            className="filter"
            aria-label={t("Team")}
            value={team}
            onChange={({ target }) => change({ team: target.value })}
          >
            <option value="">{t("All teams")}</option>
            {teams.data?.teams.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
            {team && !teams.data?.teams.some(({ id }) => id === team) && (
              <option value={team}>{t("Chosen team")}</option>
            )}
          </select>
        )}
      </div>
      {custom && <Dates key={from + through} {...{ from, through, change }} />}
      {report ? (
        <div className="activity-result" aria-busy={!data}>
          <dl className="figures">
            <Figure
              name={t("Created::tasks")}
              value={countLabel(report.created)}
              meaning={t("Added in the period")}
            />
            <Figure
              name={t("Completed::tasks")}
              value={countLabel(report.completed)}
              meaning={t("Finished in the period")}
            />
            <Figure
              name={t("Due")}
              value={countLabel(report.scheduled)}
              meaning={t("Due in the period, even if already closed")}
            />
            <Figure
              name={t("Estimated time")}
              value={hoursLabel(report.estimated_minutes, locale())}
              meaning={t("Sum of the estimates of the due ones")}
            />
          </dl>
          {view === "table" ? (
            <ActivityTable items={items} />
          ) : report.created || report.completed ? (
            <ActivityChart key={from + through} items={items} />
          ) : (
            <p>{t("No tasks created or completed in this period.")}</p>
          )}
          <div className="actions">
            <button
              type="button"
              className="button"
              onClick={() => change({ view: view === "table" ? "" : "table" })}
            >
              {view === "table" ? t("Show the chart") : t("Show the table")}
            </button>
            <button
              type="button"
              className="button"
              disabled={!data}
              onClick={() =>
                saveFile(
                  new Blob(
                    [
                      activityCsv(report.daily, [
                        t("day"),
                        t("created::tasks"),
                        t("completed::tasks"),
                        t("due::tasks"),
                        t("estimated minutes"),
                      ]),
                    ],
                    {
                      type: "text/csv;charset=utf-8",
                    },
                  ),
                  `${lowered(t("Tasks"))}-${from}-${through}.csv`,
                )
              }
            >
              {t("Download the days as CSV")}
            </button>
          </div>
        </div>
      ) : error === 404 ? (
        <p role="alert">
          {t(
            "The chosen project or team is no longer available. Choose another one.",
          )}
        </p>
      ) : error === undefined ? (
        <p role="status" className="loading">
          {t("Loading the report…")}
        </p>
      ) : (
        <div className="actions">
          <p role="alert" className="problem">
            {t("Couldn’t load the report.")}
          </p>
          <button type="button" className="button" onClick={retry}>
            {t("Try again")}
          </button>
        </div>
      )}
      <p className="quiet">
        {t(
          "It counts only the tasks you can see, without splitting them by person.",
        )}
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
            : t(
                "Choose a period of one year at most, from the first to the last day.",
              ),
        );
        if (next) change(draft);
      }}
    >
      {field("from", t("From::day"))}
      {field("through", t("To::day"))}
      <button className="button">{t("Show")}</button>
      {problem && (
        <p role="alert" className="problem">
          {problem}
        </p>
      )}
    </form>
  );
}
