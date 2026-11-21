import { useEffect, useId, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import {
  ApiError,
  scheduleLabel,
  request,
  type CalendarEvent,
  type Task,
  type Project,
} from "./model";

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
  workspace,
  zone,
  calendarEnabled,
  refresh,
  expire,
  busy,
  openEvent,
  respond,
  selected,
  today,
  select,
  tasks,
  projects,
  renderTask,
}: {
  workspace: string;
  zone: string;
  calendarEnabled: boolean;
  refresh: number;
  expire: () => void;
  busy: boolean;
  openEvent: (id: string) => void;
  respond: (event: CalendarEvent, response: string) => void;
  selected: string;
  today: string;
  select: (day: string) => void;
  tasks: Task[];
  projects: Map<string, Project>;
  renderTask: (task: Task) => React.ReactNode;
}) {
  const [mode, setMode] = useState<(typeof modes)[number]>("Mese");
  const [scope, setScope] = useState("all");
  const scopeId = useId();
  const workspaceOnly = calendarEnabled && scope === "workspace";
  const personalOnly = calendarEnabled && scope === "personal";
  const projectOnly =
    calendarEnabled && !workspaceOnly && !personalOnly && scope !== "all";
  const projectId = projectOnly && projects.has(scope) ? scope : null;
  const showEvents = calendarEnabled && !personalOnly;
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

  const first = mode === "Giorno" ? active : gridStart;
  const last = mode === "Giorno" ? active : offsetDay(gridStart, weeks * 7 - 1);
  const from = supportedDay(first) ? isoDay(first) : "0001-01-01";
  const to = supportedDay(last) ? isoDay(last) : "9999-12-31";
  const path =
    "workspaces/" + workspace + "/calendar/events?from=" + from + "&to=" + to;
  const [load, setLoad] = useState<{
    path: string;
    refresh: number;
    events: CalendarEvent[];
    failed: boolean;
  } | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!showEvents) return;
    const abort = new AbortController();
    request<CalendarEvent[]>(path, { signal: abort.signal }).then(
      (events) => {
        if (!abort.signal.aborted)
          setLoad({ path, refresh, events, failed: false });
      },
      (error) => {
        if (!abort.signal.aborted) {
          setLoad({ path, refresh, events: [], failed: true });
          if (error instanceof ApiError && error.status === 401) expire();
        }
      },
    );
    return () => abort.abort();
  }, [showEvents, path, refresh, expire, retry]);
  const current =
    showEvents && load?.path === path && load.refresh === refresh ? load : null;
  const byDay = new Map<string, (Task | CalendarEvent)[]>();
  function addItem(day: string, item: Task | CalendarEvent) {
    const bucket = byDay.get(day);
    if (bucket) bucket.push(item);
    else byDay.set(day, [item]);
  }
  for (const event of current?.events ?? []) {
    if (workspaceOnly && event.visibility !== "workspace") continue;
    if (
      projectOnly &&
      (!event.project_id || (projectId && event.project_id !== projectId))
    )
      continue;
    const firstDay = event.event_day > from ? event.event_day : from;
    const lastDay = event.last_day < to ? event.last_day : to;
    for (
      let date = new Date(firstDay + "T00:00:00Z");
      date.valueOf() <= Date.parse(lastDay);
      date = offsetDay(date, 1)
    )
      addItem(isoDay(date), event);
  }
  if (!workspaceOnly)
    for (const task of tasks)
      if (!projectId || task.project_id === projectId) addItem(task.due, task);
  const clock = new Intl.DateTimeFormat("it-IT", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
  });
  function chipTitle(item: CalendarEvent | Task, day: string) {
    if (!("event_day" in item)) return item.title;
    if (item.cancelled) return "Annullato · " + item.title;
    if (!item.starts_at) return item.title;
    return (
      (item.event_day === day
        ? clock.format(new Date(item.starts_at))
        : "Continua") +
      " · " +
      item.title
    );
  }
  function renderItem(item: Task | CalendarEvent) {
    if (!("event_day" in item)) return renderTask(item);
    return (
      <div className="task-row event-row" key={"event-" + item.id}>
        <button
          className="row-body edit-task"
          onClick={() => openEvent(item.id)}
        >
          <strong>{item.title}</strong>
          <small>
            {item.project_id
              ? (projects.get(item.project_id)?.name ?? "Progetto")
              : "Aziendale"}{" "}
            ·{" "}
            {item.cancelled
              ? "Evento annullato"
              : item.starts_at
                ? scheduleLabel(item, zone)
                : "Evento di un giorno"}
          </small>
        </button>
        {!item.cancelled && item.response !== null && (
          <select
            className="task-status-control"
            aria-label={"Partecipazione a " + item.title}
            value={item.response}
            disabled={busy}
            onChange={(e) => respond(item, e.target.value)}
          >
            <option value="pending" disabled>
              Da confermare
            </option>
            <option value="accepted">Partecipo</option>
            <option value="tentative">Forse</option>
            <option value="declined">Non partecipo</option>
          </select>
        )}
      </div>
    );
  }
  const monthDays =
    mode === "Elenco"
      ? [...byDay.keys()]
          .filter((day) => day.slice(0, 7) === selected.slice(0, 7))
          .sort()
      : [];
  const selectedItems = byDay.get(selected) ?? [];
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
      {calendarEnabled && (
        <div className="priority-filter">
          <label htmlFor={scopeId}>Calendario</label>
          <select
            id={scopeId}
            className="task-status-control"
            value={projectOnly && !projectId ? "project" : scope}
            onChange={(event) => setScope(event.target.value)}
          >
            <option value="all">Tutti gli impegni</option>
            <option value="personal">Scadenze personali</option>
            <optgroup label="Progetti">
              <option value="project">Tutti i progetti</option>
              {[...projects.values()].map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </optgroup>
            <option value="workspace">Eventi aziendali</option>
          </select>
        </div>
      )}
      {showEvents && !current && <p role="status">Caricamento degli eventi…</p>}
      {current?.failed && (
        <p role="alert" className="error">
          Caricamento degli eventi non riuscito.{" "}
          <button onClick={() => setRetry((n) => n + 1)}>Riprova</button>
        </p>
      )}
      <section className="card" aria-label="Calendario scadenze ed eventi">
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
                        ? "1 impegno"
                        : items.length + " impegni";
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
                                    (items[0].project_id
                                      ? projects.get(items[0].project_id)?.color
                                      : "blue")
                                  }
                                />
                                <span>{chipTitle(items[0], day)}</span>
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
                {byDay.get(day)?.map(renderItem)}
              </section>
            ))}
            {!monthDays.length &&
              (!showEvents || (current && !current.failed)) && (
                <p className="empty">Nessun impegno in questo mese.</p>
              )}
          </div>
        )}
      </section>
      {mode !== "Elenco" && (
        <section className="card" aria-label="Impegni del giorno">
          <header className="card-header calendar-header">
            <h2>
              {mode === "Giorno"
                ? "Impegni del giorno"
                : dayLabel.format(active)}
            </h2>
            <small>
              {selectedItems.length}{" "}
              {selectedItems.length === 1 ? "impegno" : "impegni"}
            </small>
          </header>
          <div className="list">
            {selectedItems.length
              ? selectedItems.map(renderItem)
              : (!showEvents || (current && !current.failed)) && (
                  <p className="empty">Nessun impegno per questo giorno.</p>
                )}
          </div>
        </section>
      )}
    </div>
  );
}
