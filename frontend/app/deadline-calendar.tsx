import { useEffect, useId, useRef, useState } from "react";
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  DoorOpen,
  Download,
  Upload,
  Users,
} from "./icons";
import { PropertyChip } from "./composer-ui";
import { PopoverButton } from "./menu";
import { CalendarResources } from "./calendar-resources";
import { CalendarAvailabilitySharing } from "./calendar-availability-sharing";
import {
  CalendarProviderSettings,
  calendarProviderLabels,
} from "./calendar-provider-settings";
import { WeekTimeline } from "./week-timeline";
import {
  ApiError,
  calendarAudience,
  calendarDateLabel,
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
  createEvent,
  openCreate,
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
  createEvent?: (fields: object) => void;
  openCreate?: (day: string) => void;
}) {
  const [mode, setMode] = useState<(typeof modes)[number]>("Settimana");
  const [showResources, setShowResources] = useState(false);
  const resourcesPanel = useId();
  const resourcesButton = useRef<HTMLButtonElement>(null);
  const [showAvailability, setShowAvailability] = useState(false);
  const availabilityPanel = useId();
  const availabilityButton = useRef<HTMLButtonElement>(null);
  const [scope, setScope] = useState("all");
  const scopeId = useId();
  const workspaceOnly = calendarEnabled && scope === "workspace";
  const personalOnly = calendarEnabled && scope === "personal";
  const projectOnly =
    calendarEnabled && !workspaceOnly && !personalOnly && scope !== "all";
  const projectId = projectOnly && projects.has(scope) ? scope : null;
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
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const exportRequest = useRef<AbortController>(null);
  useEffect(() => () => exportRequest.current?.abort(), []);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState({
    message: "",
    failed: false,
  });
  const importFile = useRef<HTMLInputElement>(null);
  const importRequest = useRef<AbortController>(null);
  const importWindow = useRef<{ from: string; through: string } | null>(null);
  useEffect(() => () => importRequest.current?.abort(), []);

  async function uploadCalendar(
    file: File,
    window: { from: string; through: string } | null,
  ) {
    if (importRequest.current) return;
    if (file.size > 65536) {
      setImportResult({ message: "Il file ICS supera 64 KiB.", failed: true });
      return;
    }
    const operation = new AbortController();
    importRequest.current = operation;
    setImporting(true);
    setImportResult({ message: "", failed: false });
    try {
      const { created, existing } = await request<{
        created: number;
        existing: number;
      }>("workspaces/" + workspace + "/calendar/import.ics", {
        method: "POST",
        body: JSON.stringify({
          ics: await file.text(),
          ...(window && { open_series: window }),
        }),
        signal: operation.signal,
      });
      if (!operation.signal.aborted) {
        setImportResult({
          message: `Calendario personale. Eventi importati: ${created}. Già presenti: ${existing}.`,
          failed: false,
        });
        setRetry((count) => count + 1);
      }
    } catch (error) {
      if (operation.signal.aborted) return;
      if (error instanceof ApiError && error.status === 401) {
        expire();
        return;
      }
      const message =
        error instanceof ApiError && error.status === 409
          ? "Il file contiene una versione diversa di un evento già importato."
          : error instanceof ApiError && error.status === 400
            ? "Controlla il file ICS e il limite di 100 occorrenze. Per le serie senza fine, scegli un intervallo."
            : "Importazione non riuscita. Riprova.";
      setImportResult({ message, failed: true });
    } finally {
      importRequest.current = null;
      if (!operation.signal.aborted) setImporting(false);
    }
  }

  async function downloadCalendar() {
    if (exportRequest.current) return;
    const request = new AbortController();
    exportRequest.current = request;
    setExporting(true);
    setExportError("");
    const start = mode === "Elenco" ? isoDay(monthStart) : from;
    const end = mode === "Elenco" ? isoDay(offsetDay(nextMonth, -1)) : to;
    const params = new URLSearchParams({ from: start, to: end });
    if (scope !== "all")
      params.set("visibility", projectOnly ? "project" : scope);
    if (projectId) params.set("project", projectId);
    try {
      const response = await fetch(
        "/api/v1/workspaces/" + workspace + "/calendar/export.ics?" + params,
        { cache: "no-store", signal: request.signal },
      );
      if (response.status === 401) {
        expire();
        return;
      }
      if (
        !response.ok ||
        !response.headers.get("content-type")?.startsWith("text/calendar")
      )
        throw new Error("Export failed");
      const documentUrl = URL.createObjectURL(await response.blob());
      const anchor = document.createElement("a");
      anchor.href = documentUrl;
      anchor.download = "forma-calendar-" + start + "-" + end + ".ics";
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(documentUrl), 1000);
    } catch {
      if (!request.signal.aborted)
        setExportError("Impossibile scaricare il calendario. Riprova.");
    } finally {
      if (exportRequest.current === request) {
        exportRequest.current = null;
        if (!request.signal.aborted) setExporting(false);
      }
    }
  }
  useEffect(() => {
    if (!calendarEnabled) return;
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
  }, [calendarEnabled, path, refresh, expire, retry]);
  const current =
    calendarEnabled && load?.path === path && load.refresh === refresh
      ? load
      : null;
  const byDay = new Map<string, (Task | CalendarEvent)[]>();
  function addItem(day: string, item: Task | CalendarEvent) {
    const bucket = byDay.get(day);
    if (bucket) bucket.push(item);
    else byDay.set(day, [item]);
  }
  for (const event of current?.events ?? []) {
    if (workspaceOnly && event.visibility !== "workspace") continue;
    if (personalOnly && event.visibility !== "personal") continue;
    if (
      projectOnly &&
      (event.visibility !== "project" ||
        (projectId && event.project_id !== projectId))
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
  if (!workspaceOnly) {
    for (const task of tasks) {
      if (personalOnly && task.shared) continue;
      if (
        projectOnly &&
        (!task.shared || (projectId && task.project_id !== projectId))
      )
        continue;
      addItem(task.due, task);
    }
  }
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
    if (item.external_provider)
      return (
        <div className="task-row event-row" key={"event-" + item.id}>
          <div className="row-body">
            <strong>{item.title}</strong>
            <small>
              {calendarProviderLabels[item.external_provider]} ·{" "}
              {item.starts_at
                ? scheduleLabel(item, zone)
                : calendarDateLabel(item)}
            </small>
          </div>
        </div>
      );
    return (
      <div className="task-row event-row" key={"event-" + item.id}>
        <button
          className="row-body edit-task"
          onClick={() => openEvent(item.id)}
        >
          <strong>{item.title}</strong>
          <small>
            {calendarAudience(item, projects)} ·{" "}
            {item.cancelled
              ? "Evento annullato"
              : item.starts_at
                ? scheduleLabel(item, zone)
                : item.event_day === item.last_day
                  ? "Evento di un giorno"
                  : calendarDateLabel(item)}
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
  const weekDays = Array.from({ length: 7 }, (_, index) =>
    isoDay(offsetDay(weekStart, index)),
  );
  const weekEvents = [
    ...new Set(
      weekDays.flatMap((day) =>
        (byDay.get(day) ?? []).filter(
          (item): item is CalendarEvent => "event_day" in item,
        ),
      ),
    ),
  ];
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
          <PropertyChip icon={<CalendarDays />} label="Calendario">
            <select
              id={scopeId}
              value={projectOnly && !projectId ? "project" : scope}
              onChange={(event) => setScope(event.target.value)}
            >
              <option value="all">Tutti gli impegni</option>
              <option value="personal">Impegni personali</option>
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
          </PropertyChip>
        </div>
      )}
      {calendarEnabled && !current && (
        <p role="status">Caricamento degli eventi…</p>
      )}
      {current?.failed && (
        <p role="alert" className="error">
          Caricamento degli eventi non riuscito.{" "}
          <button onClick={() => setRetry((n) => n + 1)}>Riprova</button>
        </p>
      )}
      {exportError && (
        <p role="alert" className="error">
          {exportError}
        </p>
      )}
      {importResult.message && (
        <p
          role={importResult.failed ? "alert" : "status"}
          className={importResult.failed ? "error" : undefined}
        >
          {importResult.message}
        </p>
      )}
      {calendarEnabled && (
        <div id={availabilityPanel} hidden={!showAvailability}>
          {showAvailability && (
            <CalendarAvailabilitySharing
              workspace={workspace}
              expire={expire}
              close={() => {
                setShowAvailability(false);
                availabilityButton.current?.focus();
              }}
            />
          )}
        </div>
      )}
      <section className="card" aria-label="Calendario scadenze ed eventi">
        <header className="card-header calendar-header">
          <h2 aria-live="polite">{title}</h2>
          <div className="calendar-controls">
            <span className="quiet-tools">
              {calendarEnabled && (
                <button
                  ref={availabilityButton}
                  type="button"
                  aria-controls={availabilityPanel}
                  aria-expanded={showAvailability}
                  onClick={() => setShowAvailability((visible) => !visible)}
                >
                  <Users size={15} aria-hidden="true" />
                  Disponibilità
                </button>
              )}
              {calendarEnabled && (
                <button
                  ref={resourcesButton}
                  type="button"
                  aria-expanded={showResources}
                  aria-controls={resourcesPanel}
                  onClick={() => setShowResources((visible) => !visible)}
                >
                  <DoorOpen size={15} aria-hidden="true" />
                  Sale e risorse
                </button>
              )}
              {calendarEnabled && (
                <>
                  <input
                    type="file"
                    accept=".ics,text/calendar"
                    aria-label="File ICS per il calendario personale"
                    hidden
                    ref={importFile}
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0];
                      const window = importWindow.current;
                      importWindow.current = null;
                      event.currentTarget.value = "";
                      if (file) void uploadCalendar(file, window);
                    }}
                  />
                  <button
                    type="button"
                    disabled={importing}
                    onClick={() => {
                      importWindow.current = null;
                      importFile.current?.click();
                    }}
                    title="Importa nel calendario personale"
                  >
                    <Upload size={15} aria-hidden="true" />
                    {importing ? "Importazione…" : "Importa ICS"}
                  </button>
                  <PopoverButton
                    label="Importa serie ICS senza fine"
                    placement="bottom-end"
                    disabled={importing}
                    content={(close) => (
                      <form
                        aria-label="Intervallo della serie ICS"
                        onSubmit={(event) => {
                          event.preventDefault();
                          const values = new FormData(event.currentTarget);
                          importWindow.current = {
                            from: String(values.get("from")),
                            through: String(values.get("through")),
                          };
                          importFile.current?.click();
                          close();
                        }}
                      >
                        <label>
                          Dal{" "}
                          <input
                            name="from"
                            type="date"
                            defaultValue={from}
                            required
                          />
                        </label>
                        <label>
                          Al{" "}
                          <input
                            name="through"
                            type="date"
                            defaultValue={to}
                            required
                          />
                        </label>
                        <p>
                          Le occorrenze importate diventano eventi personali
                          modificabili singolarmente.
                        </p>
                        <button type="submit">Scegli file ICS</button>
                      </form>
                    )}
                  >
                    Serie senza fine
                  </PopoverButton>
                </>
              )}
              {calendarEnabled && (
                <button
                  type="button"
                  disabled={exporting}
                  onClick={() => void downloadCalendar()}
                >
                  <Download size={15} aria-hidden="true" />
                  {exporting ? "Esportazione…" : "Esporta ICS"}
                </button>
              )}
            </span>
            <span className="calendar-nav">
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
                  period +
                  (mode === "Settimana" ? " successiva" : " successivo")
                }
                disabled={!supportedDay(next)}
                onClick={() => select(isoDay(next))}
              >
                <ChevronRight size={18} />
              </button>
            </span>
          </div>
        </header>
        {calendarEnabled && (
          <CalendarProviderSettings
            key={workspace}
            workspace={workspace}
            changed={() => setRetry((count) => count + 1)}
            expire={expire}
          />
        )}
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
        {mode === "Settimana" && calendarEnabled && current && (
          <WeekTimeline
            days={weekDays}
            events={weekEvents}
            zone={zone}
            today={today}
            projects={projects}
            openEvent={openEvent}
            create={createEvent}
            more={openCreate}
            busy={busy}
          />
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
              (!calendarEnabled || (current && !current.failed)) && (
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
              : (!calendarEnabled || (current && !current.failed)) && (
                  <p className="empty">Nessun impegno per questo giorno.</p>
                )}
          </div>
        </section>
      )}
      {calendarEnabled && (
        <div id={resourcesPanel} hidden={!showResources}>
          {showResources && (
            <CalendarResources
              workspace={workspace}
              day={selected}
              zone={zone}
              expire={expire}
              selectDay={select}
              close={() => {
                setShowResources(false);
                resourcesButton.current?.focus();
              }}
            />
          )}
        </div>
      )}
    </div>
  );
}
