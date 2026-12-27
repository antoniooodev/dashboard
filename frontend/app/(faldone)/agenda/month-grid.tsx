import { useLayoutEffect, useRef, useState } from "react";
import { t } from "../../text";
import { dayNumber, fullDayLabel, weekdayLabel } from "../week";
import { useWorkspace } from "../workspace";
import { Bar, MoreEntries } from "./bar";
import { itemsOn, placeSpans, type Item } from "./period";

/** The height of one line, and of the number above the lines. */
const line = 24;
const head = 40;

/** How many lines fit in a week, whatever the size of the window. */
function useLines(weeks: number) {
  const grid = useRef<HTMLOListElement>(null);
  const [lines, setLines] = useState(3);
  useLayoutEffect(() => {
    const element = grid.current!;
    const measure = () =>
      setLines(
        Math.max(2, Math.floor((element.offsetHeight / weeks - head) / line)),
      );
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, [weeks]);
  return [grid, lines] as const;
}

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
  const { today } = useWorkspace();
  const weeks = Array.from({ length: days.length / 7 }, (_, index) =>
    days.slice(index * 7, index * 7 + 7),
  );
  const [grid, lines] = useLines(weeks.length);
  return (
    <div className="month">
      <div className="month-names" aria-hidden="true">
        {weeks[0].map((day) => (
          <span key={day}>{weekdayLabel(day)}</span>
        ))}
      </div>
      <ol className="month-grid" ref={grid}>
        {weeks.map((week) => {
          const spans = placeSpans(items, week);
          const over = Math.max(-1, ...spans.map(({ lane }) => lane)) >= lines;
          const shown = over ? lines - 1 : lines;
          return (
            <li key={week[0]}>
              <div className="month-days">
                {week.map((day) => {
                  const entries = itemsOn(items, day);
                  const count =
                    entries.length === 1
                      ? t("1 entry")
                      : entries.length
                        ? t("{count} entries", { count: entries.length })
                        : t("free");
                  return (
                    <button
                      key={day}
                      type="button"
                      className="month-day"
                      data-outside={!day.startsWith(month) || undefined}
                      aria-label={`${fullDayLabel(day)}, ${count}`}
                      aria-current={day === today ? "date" : undefined}
                      onClick={() => showDay(day)}
                    >
                      <span className="day-disc">{dayNumber(day)}</span>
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
                  );
                })}
              </div>
              <div className="bars">
                {spans
                  .filter(({ lane }) => lane < shown)
                  .map((span) => (
                    <Bar key={span.item.sheet} {...{ span, sheets }} />
                  ))}
                {over &&
                  week.map((day, column) => {
                    const count = spans.filter(
                      ({ lane, from, to }) =>
                        lane >= shown && from <= column && to >= column,
                    ).length;
                    return (
                      count > 0 && (
                        <MoreEntries
                          key={day}
                          {...{ day, count, column }}
                          row={shown + 1}
                          show={() => showDay(day)}
                        />
                      )
                    );
                  })}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
