import { useState } from "react";
import { ChevronDown, Activity } from "lucide-react";
import { displayDay, type Day } from "./model";

export function ActivityPanel({ days }: { days: Day[] }) {
  const [period, setPeriod] = useState(7);
  const values = days.slice(-period),
    peak = Math.max(4, ...values.map((d) => Math.max(d.opened, d.closed)));
  const ceiling = Math.ceil(peak / 4) * 4;
  const total = values.reduce((n, d) => n + d.closed, 0);
  return (
    <section className="card activity">
      <header className="card-header">
        <h2>
          <Activity />
          Andamento attività
        </h2>
        <label className="period">
          <select
            aria-label="Periodo del grafico"
            value={period}
            onChange={(e) => setPeriod(+e.target.value)}
          >
            <option value={7}>7 giorni</option>
            <option value={14}>14 giorni</option>
          </select>
          <ChevronDown size={13} />
        </label>
      </header>
      <div className="plot-summary">
        <strong>{total}</strong>
        <span>completate nel periodo</span>
      </div>
      <div
        className="chart"
        role="img"
        aria-label={values
          .map(
            (d) =>
              displayDay(d.day) +
              ": " +
              d.opened +
              " create, " +
              d.closed +
              " completate",
          )
          .join(". ")}
      >
        <div className="axis">
          {[4, 3, 2, 1, 0].map((n) => (
            <span key={n}>{(ceiling * n) / 4}</span>
          ))}
        </div>
        <div className="bars">
          {values.map((d, i) => (
            <div
              className="column"
              key={d.day}
              title={
                displayDay(d.day) +
                " · " +
                d.opened +
                " create, " +
                d.closed +
                " completate"
              }
            >
              <i style={{ height: (100 * d.opened) / ceiling + "%" }} />
              <i style={{ height: (100 * d.closed) / ceiling + "%" }} />
              <small>
                {period === 7 || i % 2 === 0 ? displayDay(d.day) : ""}
              </small>
            </div>
          ))}
        </div>
      </div>
      <div className="legend">
        <span>
          <i />
          Create
        </span>
        <span>
          <i />
          Completate
        </span>
      </div>
    </section>
  );
}
