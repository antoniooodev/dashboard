import { t } from "../../text";
import { fullDayLabel, nearDayLabel, timeLabel } from "../week";
import { useWorkspace } from "../workspace";
import { itemState, itemsOn, type Item } from "./period";

export function DayList({
  days,
  items,
  sheets,
}: {
  days: string[];
  items: Item[];
  sheets: string[];
}) {
  const { zone, today, open } = useWorkspace();
  const filled = days
    .map((day) => ({ day, entries: itemsOn(items, day) }))
    .filter(({ entries }) => entries.length);
  if (!filled.length)
    return (
      <p className="agenda-empty quiet">
        {t("Nothing scheduled in this period.")}
      </p>
    );
  return (
    <div className="day-list">
      {filled.map(({ day, entries }) => (
        <section key={day} data-today={day === today || undefined}>
          <h2>{nearDayLabel(day, today)}</h2>
          <ul>
            {entries.map((item) => (
              <li key={item.sheet} data-color={item.color}>
                <button
                  type="button"
                  className="day-item"
                  data-kind={item.kind}
                  data-opens={item.sheet}
                  aria-expanded={sheets.includes(item.sheet)}
                  onClick={() => open(item.sheet)}
                >
                  <span className="day-hours">
                    {item.timed
                      ? item.from === day
                        ? `${timeLabel(item.timed.starts_at, zone)}–${timeLabel(item.timed.ends_at, zone)}`
                        : t("Continue")
                      : item.kind === "task"
                        ? t("Due date")
                        : t("All day")}
                  </span>
                  <span className="day-text">
                    <strong>{item.title}</strong>
                    <span className="quiet">
                      {[item.place, itemState(item)].filter(Boolean).join(", ")}
                      <span className="visually-hidden">
                        , {fullDayLabel(day)}
                      </span>
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
