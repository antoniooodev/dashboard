import { useState } from "react";
import { countLabel } from "../piattaforma/parts";
import { addDays, dayMonthLabel, fullDayLabel, sentence } from "../week";
import { hoursLabel, scaleTop, type Column } from "./activity";

const most = 8;
const month = (day: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("it-IT", { ...options, timeZone: "UTC" }).format(
    new Date(day + "T00:00:00Z"),
  );
const axisLabel = ({ size, first }: Column) =>
  size === "month" ? month(first, { month: "short" }) : dayMonthLabel(first);
function periodName({ size, first, last }: Column) {
  if (first === last) return fullDayLabel(first);
  return size === "month" &&
    first.endsWith("-01") &&
    addDays(last, 1).endsWith("-01")
    ? month(first, { month: "long", year: "numeric" })
    : `dal ${dayMonthLabel(first)} al ${dayMonthLabel(last)}`;
}

/** Two columns for each period. The line above reads the one pointed at. */
export function ActivityChart({ items }: { items: Column[] }) {
  const [chosen, setChosen] = useState<number>();
  const top = scaleTop(
    Math.max(
      ...items.flatMap(({ created, completed }) => [created, completed]),
    ),
  );
  const every = Math.ceil(items.length / most);
  const current = chosen === undefined ? undefined : items[chosen];
  const height = (value: number) => ({ height: (value / top) * 100 + "%" });
  return (
    <figure className="activity">
      <figcaption>
        <span className="activity-key" data-series="created">
          Create
        </span>
        <span className="activity-key" data-series="completed">
          Completate
        </span>
        <span role="status">
          {current
            ? `${sentence(periodName(current))}: ${countLabel(current.created)} create, ${countLabel(current.completed)} completate`
            : "Indica una colonna per leggerne i numeri"}
        </span>
      </figcaption>
      <div
        className="activity-plot"
        role="group"
        aria-label="Attività create e completate. Usa le frecce per leggere ogni periodo."
        tabIndex={0}
        onKeyDown={(event) => {
          const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
          if (!step) return;
          event.preventDefault();
          const next = chosen === undefined ? 0 : chosen + step;
          setChosen(Math.min(Math.max(next, 0), items.length - 1));
        }}
        onPointerLeave={() => setChosen(undefined)}
        onBlur={() => setChosen(undefined)}
      >
        <div className="activity-scale" aria-hidden="true">
          <span>{countLabel(top)}</span>
          <span>{countLabel(top / 2)}</span>
          <span>0</span>
        </div>
        <ol aria-hidden="true">
          {items.map((item, index) => (
            <li
              key={item.first}
              data-chosen={index === chosen || undefined}
              // After a reload Firefox may report the movement but not the entry.
              onPointerMove={() => setChosen(index)}
              onPointerDown={() => setChosen(index)}
            >
              <div>
                <span data-series="created" style={height(item.created)} />
                <span data-series="completed" style={height(item.completed)} />
              </div>
              <span className="activity-day">
                {index % every === 0 && axisLabel(item)}
              </span>
            </li>
          ))}
        </ol>
      </div>
    </figure>
  );
}

export function ActivityTable({ items }: { items: Column[] }) {
  return (
    <div className="activity-table">
      <table className="report">
        <thead>
          <tr>
            <th scope="col">Periodo</th>
            <th scope="col">Create</th>
            <th scope="col">Completate</th>
            <th scope="col">In scadenza</th>
            <th scope="col">Tempo stimato</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.first}>
              <th scope="row">{sentence(periodName(item))}</th>
              <td>{countLabel(item.created)}</td>
              <td>{countLabel(item.completed)}</td>
              <td>{countLabel(item.scheduled)}</td>
              <td>{hoursLabel(item.estimated_minutes)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
