import { useEffect, useRef } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { Task, Project } from "./model";

const arrowOffsets: Record<string, number | undefined> = {
  ArrowRight: 1,
  ArrowLeft: -1,
  ArrowDown: 7,
  ArrowUp: -7,
};
const weekdays = ["Lun", "Mar", "Mer", "Gio", "Ven", "Sab", "Dom"];
const monthLabel = new Intl.DateTimeFormat("it-IT", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
const dayLabel = new Intl.DateTimeFormat("it-IT", {
  dateStyle: "full",
  timeZone: "UTC",
});
const isoDay = (date: Date) => date.toISOString().slice(0, 10);
function supportedDay(date: Date) {
  return date.getUTCFullYear() >= 1 && date.getUTCFullYear() <= 9999;
}
function offsetDay(date: Date, offset: number) {
  const result = new Date(date);
  result.setUTCDate(result.getUTCDate() + offset);
  return result;
}

export function DeadlineCalendar({
  selected,
  today,
  select,
  tasks,
  projects,
  renderTask,
}: {
  selected: string;
  today: string;
  select: (day: string) => void;
  tasks: Task[];
  projects: Map<string, Project>;
  renderTask: (task: Task) => React.ReactNode;
}) {
  const active = new Date(selected + "T00:00:00Z");
  const month = active.getUTCMonth();
  const monthStart = new Date(active);
  monthStart.setUTCDate(1);
  const nextMonth = new Date(monthStart);
  nextMonth.setUTCMonth(month + 1);
  const previousMonth = new Date(monthStart);
  previousMonth.setUTCMonth(month - 1);
  const leading = (monthStart.getUTCDay() + 6) % 7;
  const gridStart = offsetDay(monthStart, -leading);
  const daysInMonth = offsetDay(nextMonth, -1).getUTCDate();
  const weeks = Math.ceil((leading + daysInMonth) / 7);
  const byDay = new Map<string, Task[]>();
  for (const task of tasks) {
    const bucket = byDay.get(task.due);
    if (bucket) bucket.push(task);
    else byDay.set(task.due, [task]);
  }
  const selectedTasks = byDay.get(selected) ?? [];
  const focusDay = useRef(false);
  const selectedButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focusDay.current) selectedButton.current?.focus();
    focusDay.current = false;
  }, [selected]);
  function selectCell(date: Date) {
    if (!supportedDay(date) || isoDay(date) === selected) return;
    focusDay.current = true;
    select(isoDay(date));
  }
  return (
    <div className="agenda-calendar">
      <section className="card" aria-label="Calendario scadenze">
        <header className="card-header calendar-header">
          <h2 aria-live="polite">{monthLabel.format(active)}</h2>
          <div className="calendar-controls">
            <button className="secondary" onClick={() => select(today)}>
              Oggi
            </button>
            <button
              className="icon-btn"
              aria-label="Mese precedente"
              disabled={!supportedDay(previousMonth)}
              onClick={() => select(isoDay(previousMonth))}
            >
              <ChevronLeft size={18} />
            </button>
            <button
              className="icon-btn"
              aria-label="Mese successivo"
              disabled={!supportedDay(nextMonth)}
              onClick={() => select(isoDay(nextMonth))}
            >
              <ChevronRight size={18} />
            </button>
          </div>
        </header>
        <table aria-label={monthLabel.format(active)} className="calendar-grid">
          <thead>
            <tr>
              {weekdays.map((weekday) => (
                <th key={weekday} scope="col">
                  {weekday}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: weeks }, (_, week) => (
              <tr key={week}>
                {weekdays.map((weekday, index) => {
                  const date = offsetDay(gridStart, week * 7 + index);
                  if (!supportedDay(date)) return <td key={weekday} />;
                  const day = isoDay(date);
                  const items = byDay.get(day) ?? [];
                  const count =
                    items.length === 1
                      ? "1 scadenza"
                      : items.length + " scadenze";
                  return (
                    <td key={weekday}>
                      <button
                        className={
                          "calendar-day" +
                          (date.getUTCMonth() === month ? "" : " adjacent")
                        }
                        aria-pressed={day === selected}
                        aria-current={day === today ? "date" : undefined}
                        ref={day === selected ? selectedButton : undefined}
                        tabIndex={day === selected ? 0 : -1}
                        onKeyDown={(event) => {
                          const offset = arrowOffsets[event.key];
                          if (offset === undefined) return;
                          event.preventDefault();
                          selectCell(offsetDay(date, offset));
                        }}
                        onClick={() => selectCell(date)}
                      >
                        <span className="calendar-number">
                          {date.getUTCDate()}
                        </span>
                        {items.length > 0 && (
                          <>
                            <span className="calendar-chip">
                              <i
                                className={
                                  "dot " +
                                  projects.get(items[0].project_id)?.color
                                }
                              />
                              <span>{items[0].title}</span>
                            </span>
                            {items.length > 1 && (
                              <small className="calendar-extra">
                                +{items.length - 1}
                              </small>
                            )}
                            <span className="calendar-count">
                              {items.length}
                            </span>
                          </>
                        )}
                        <span className="visually-hidden">
                          {dayLabel.format(date)}, {count}
                        </span>
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="card" aria-label="Scadenze del giorno">
        <header className="card-header calendar-header">
          <h2>{dayLabel.format(active)}</h2>
          <small>
            {selectedTasks.length}{" "}
            {selectedTasks.length === 1 ? "scadenza" : "scadenze"}
          </small>
        </header>
        <div className="list">
          {selectedTasks.length ? (
            selectedTasks.map(renderTask)
          ) : (
            <p className="empty">Nessuna scadenza aperta per questo giorno.</p>
          )}
        </div>
      </section>
    </div>
  );
}
