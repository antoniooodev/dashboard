import { t } from "../../text";
import { dayNumber, fullDayLabel, timeLabel, weekdayLabel } from "../week";
import { useWorkspace } from "../workspace";
import { itemContext, itemsOn, type Item } from "./period";

const shown = 3;

export function MonthGrid({
  days,
  month,
  items,
  sheets,
  showDay,
}: {
  days: string[];
  /** Year and month on screen. Other days complete the weeks. */
  month: string;
  items: Item[];
  sheets: string[];
  showDay: (day: string) => void;
}) {
  const { zone, today, open } = useWorkspace();
  return (
    <div className="month">
      <div className="month-names" aria-hidden="true">
        {days.slice(0, 7).map((day) => (
          <span key={day}>{weekdayLabel(day)}</span>
        ))}
      </div>
      <ol className="month-grid">
        {days.map((day) => {
          const entries = itemsOn(items, day);
          const count =
            entries.length === 1
              ? t("1 entry")
              : entries.length
                ? t("{count} entries", { count: entries.length })
                : t("free");
          return (
            <li
              key={day}
              data-today={day === today || undefined}
              data-outside={!day.startsWith(month) || undefined}
            >
              <button
                type="button"
                className="month-day"
                aria-label={`${fullDayLabel(day)}, ${count}`}
                aria-current={day === today ? "date" : undefined}
                onClick={() => showDay(day)}
              >
                <span>{dayNumber(day)}</span>
                <span className="month-marks" aria-hidden="true">
                  {entries.slice(0, 4).map((item) => (
                    <i
                      key={item.sheet}
                      data-color={item.color}
                      data-kind={item.kind}
                    />
                  ))}
                </span>
              </button>
              <div className="month-entries">
                {entries
                  .slice(0, entries.length > shown + 1 ? shown : undefined)
                  .map((item) => (
                    <button
                      key={item.sheet}
                      type="button"
                      className="appointment"
                      data-color={item.color}
                      data-kind={item.kind}
                      data-done={item.done || undefined}
                      data-late={item.late || undefined}
                      data-opens={item.sheet}
                      aria-expanded={sheets.includes(item.sheet)}
                      onClick={() => open(item.sheet)}
                    >
                      {item.timed && item.from === day && (
                        <span>{timeLabel(item.timed.starts_at, zone)} </span>
                      )}
                      <strong>{item.title}</strong>{" "}
                      <span className="visually-hidden">
                        {itemContext(item, day)}
                      </span>
                    </button>
                  ))}
                {entries.length > shown + 1 && (
                  <button
                    type="button"
                    className="link"
                    aria-label={t("{count} more entries, {day}", {
                      count: entries.length - shown,
                      day: fullDayLabel(day),
                    })}
                    onClick={() => showDay(day)}
                  >
                    {t("{count} more", { count: entries.length - shown })}
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
