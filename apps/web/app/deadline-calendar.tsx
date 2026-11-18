import { useEffect, useRef, useState } from "react";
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
const periodLabel = new Intl.DateTimeFormat("it-IT", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const modes = ["Giorno", "Settimana", "Mese", "Elenco"] as const;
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
  const [mode, setMode] = useState<(typeof modes)[number]>("Mese");
  const active = new Date(selected + "T00:00:00Z");
  const month = active.getUTCMonth();
  const monthStart = new Date(active);
  monthStart.setUTCDate(1);
  const nextMonth = new Date(monthStart);
  nextMonth.setUTCMonth(month + 1);
  const previousMonth = new Date(monthStart);
  previousMonth.setUTCMonth(month - 1);
  const leading = (monthStart.getUTCDay() + 6) % 7;
  const weekStart = offsetDay(active, -(active.getUTCDay() + 6) % 7);
  const gridStart =
    mode === "Settimana" ? weekStart : offsetDay(monthStart, -leading);
  const daysInMonth = offsetDay(nextMonth, -1).getUTCDate();
  const weeks =
    mode === "Settimana" ? 1 : Math.ceil((leading + daysInMonth) / 7);
  const stride = mode === "Giorno" ? 1 : 7;
  const monthNavigation = mode === "Mese" || mode === "Elenco";
  const previous = monthNavigation ? previousMonth : offsetDay(active, -stride);
  const next = monthNavigation ? nextMonth : offsetDay(active, stride);
  const period = monthNavigation ? "Mese" : mode;
  const title =
    mode === "Giorno"
      ? dayLabel.format(active)
      : mode === "Settimana"
        ? periodLabel.formatRange(weekStart, offsetDay(weekStart, 6))
        : monthLabel.format(active);

  const byDay = new Map<string, Task[]>();
  for (const task of tasks) {
    const bucket = byDay.get(task.due);
    if (bucket) bucket.push(task);
    else byDay.set(task.due, [task]);
  }
  const monthDays =
    mode === "Elenco"
      ? [...byDay.keys()]
          .filter((day) => day.slice(0, 7) === selected.slice(0, 7))
          .sort()
      : [];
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
      <div
        className="task-modes calendar-modes"
        role="group"
        aria-label="Vista calendario"
      >
        {modes.map((name) => (
          <button
            key={name}
            aria-pressed={mode === name}
            onClick={() => setMode(name)}
          >
            {name}
          </button>
        ))}
      </div>
      <section className="card" aria-label="Calendario scadenze">
        <header className="card-header calendar-header">
          <h2 aria-live="polite">{title}</h2>
          <div className="calendar-controls">
            <button className="secondary" onClick={() => select(today)}>
              Oggi
            </button>
            <button
              className="icon-btn"
              aria-label={period + " precedente"}
              disabled={!supportedDay(previous)}
              onClick={() => select(isoDay(previous))}
            >
              <ChevronLeft size={18} />
            </button>
            <button
              className="icon-btn"
              aria-label={
                period + (mode === "Settimana" ? " successiva" : " successivo")
              }
              disabled={!supportedDay(next)}
              onClick={() => select(isoDay(next))}
            >
              <ChevronRight size={18} />
            </button>
          </div>
        </header>
        {(mode === "Mese" || mode === "Settimana") && (
          <table aria-label={title} className="calendar-grid">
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
        )}
        {mode === "Elenco" && (
          <div className="list">
            {monthDays.map((day) => (
              <section className="agenda-date-group" key={day}>
                <h3>
                  <button
                    onClick={() => {
                      select(day);
                      setMode("Giorno");
                    }}
                  >
                    {dayLabel.format(new Date(day + "T00:00:00Z"))}
                  </button>
                </h3>
                {byDay.get(day)?.map(renderTask)}
              </section>
            ))}
            {!monthDays.length && (
              <p className="empty">Nessuna scadenza aperta in questo mese.</p>
            )}
          </div>
        )}
      </section>
      {mode !== "Elenco" && (
        <section className="card" aria-label="Scadenze del giorno">
          <header className="card-header calendar-header">
            <h2>
              {mode === "Giorno"
                ? "Scadenze del giorno"
                : dayLabel.format(active)}
            </h2>
            <small>
              {selectedTasks.length}{" "}
              {selectedTasks.length === 1 ? "scadenza" : "scadenze"}
            </small>
          </header>
          <div className="list">
            {selectedTasks.length ? (
              selectedTasks.map(renderTask)
            ) : (
              <p className="empty">
                Nessuna scadenza aperta per questo giorno.
              </p>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
