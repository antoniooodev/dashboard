import { useState } from "react";
import { dateFormat, locale, t } from "../../text";
import { countLabel } from "../piattaforma/parts";
import { addDays, dayMonthLabel, fullDayLabel, sentence } from "../week";
import { hoursLabel, scaleTop, type Column } from "./activity";

const most = 8;
const month = (day: string, options: Intl.DateTimeFormatOptions) =>
  dateFormat({ ...options, timeZone: "UTC" }).format(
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
    : t("from {from} to {to}", {
        from: dayMonthLabel(first),
        to: dayMonthLabel(last),
      });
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
          {t("Created::tasks")}
        </span>
        <span className="activity-key" data-series="completed">
          {t("Completed::tasks")}
        </span>
        <span role="status">
          {current
            ? t("{period}: {created} created, {completed} completed", {
                period: sentence(periodName(current)),
                created: countLabel(current.created),
                completed: countLabel(current.completed),
              })
            : t("Point at a column to read its numbers")}
        </span>
      </figcaption>
      <div
        className="activity-plot"
        role="group"
        aria-label={t(
          "Tasks created and completed. Use the arrows to read each period.",
        )}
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
            <th scope="col">{t("Period")}</th>
            <th scope="col">{t("Created::tasks")}</th>
            <th scope="col">{t("Completed::tasks")}</th>
            <th scope="col">{t("Due")}</th>
            <th scope="col">{t("Estimated time")}</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.first}>
              <th scope="row">{sentence(periodName(item))}</th>
              <td>{countLabel(item.created)}</td>
              <td>{countLabel(item.completed)}</td>
              <td>{countLabel(item.scheduled)}</td>
              <td>{hoursLabel(item.estimated_minutes, locale())}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
