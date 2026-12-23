"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useMemo, useState } from "react";
import { localEventDay, type CalendarEvent } from "../../model";
import { useAttention } from "../attention";
import { Icon } from "../icons";
import { PhoneNav } from "../phone-nav";
import { Stale } from "../progetti/stale";
import { Areas, Rail } from "../rail";
import { WorkspaceSession, type Session } from "../session";
import { SheetStack } from "../sheet-stack";
import { ResourceSheet } from "../sheets";
import { AppointmentSheet } from "../sheets/event-form";
import {
  maximumSheets,
  splitSheet,
  useFocusReturn,
  useShelfKeys,
  useWide,
} from "../shelf";
import { dayNumber, isDay, weekdayLabel } from "../week";
import {
  useResource,
  WorkspaceProvider,
  type WorkspaceContext,
} from "../workspace";
import { CalendarsSheet } from "./calendars-sheet";
import { DayList } from "./day-list";
import { HourGrid } from "./hour-grid";
import { MonthGrid } from "./month-grid";
import { agendaItems, period, views, type View } from "./period";
import { RoomEditSheet, RoomSheet, RoomsSheet } from "./rooms";

/** The address holds the view, the day, the filter and the open sheets. */
function useAgendaAddress() {
  const parameters = useSearchParams();
  const go = useCallback(
    (
      change: {
        workspace?: string;
        view?: View;
        day?: string;
        show?: string;
        sheets?: string[];
      },
      replace = false,
    ) => {
      const next = new URLSearchParams(location.search);
      next.delete("calendar_sync");
      if (change.workspace) next.set("w", change.workspace);
      if (change.view) next.set("view", change.view);
      if (change.day) next.set("day", change.day);
      if (change.show === "all") next.delete("show");
      else if (change.show) next.set("show", change.show);
      if (change.sheets) {
        next.delete("sheet");
        for (const sheet of change.sheets) next.append("sheet", sheet);
      }
      const url = "?" + next;
      if (replace) history.replaceState(null, "", url);
      else history.pushState(null, "", url);
    },
    [],
  );
  const view = parameters.get("view");
  return {
    workspace: parameters.get("w"),
    view: views.find(([name]) => name === view)?.[0] ?? "week",
    day: parameters.get("day"),
    show: parameters.get("show") ?? "all",
    sync: parameters.get("calendar_sync"),
    sheets: parameters.getAll("sheet").slice(0, maximumSheets),
    go,
  };
}

export default function AgendaPage() {
  const { workspace: wanted, ...address } = useAgendaAddress();
  const { go } = address;
  const choose = useCallback(
    (workspace: string) => go({ workspace, show: "all", sheets: [] }, true),
    [go],
  );
  return (
    <WorkspaceSession wanted={wanted} choose={choose} subject="l’agenda">
      {(session) => (
        <Agenda key={session.workspace} {...session} address={address} />
      )}
    </WorkspaceSession>
  );
}

function Agenda({
  workspace,
  profile,
  overview,
  stale,
  revision,
  refresh,
  address,
}: Session & {
  address: Omit<ReturnType<typeof useAgendaAddress>, "workspace">;
}) {
  const { view, show, sheets, sync, go } = address;
  const wide = useWide();
  const [areas, setAreas] = useState(false);
  const attention = useAttention(workspace, revision);
  const zone = profile.timezone;
  const today = localEventDay(new Date().toISOString(), zone);
  const day = isDay(address.day) ? address.day : today;
  const { days, title, previous, next, unit } = useMemo(
    () => period(view, day),
    [view, day],
  );
  const calendar = useResource<CalendarEvent[]>(
    overview.modules.calendar
      ? `workspaces/${workspace}/calendar/events?from=${days[0]}&to=${days.at(-1)}`
      : null,
    revision,
  );
  const events = useMemo(() => calendar.data ?? [], [calendar.data]);
  const projects = useMemo(
    () => new Map(overview.projects.map((project) => [project.id, project])),
    [overview.projects],
  );
  const items = useMemo(
    () => agendaItems(overview, events, projects, show, today, zone),
    [overview, events, projects, show, today, zone],
  );
  const ready =
    !overview.modules.calendar ||
    calendar.data !== undefined ||
    calendar.error !== undefined;
  const open = (sheet: string, after = -1) =>
    go({
      sheets: [...sheets.slice(0, after + 1), sheet].slice(-maximumSheets),
    });
  const keep = (count: number) => go({ sheets: sheets.slice(0, count) });
  useFocusReturn(sheets);
  useShelfKeys(workspace, sheets, keep);
  const showDay = (chosen: string) => go({ view: "day", day: chosen });

  const context: WorkspaceContext = {
    id: workspace,
    profile,
    overview,
    projects,
    events,
    zone,
    today,
    revision,
    refresh,
    open,
  };
  function content(sheet: string, index: number) {
    const [kind, id] = splitSheet(sheet);
    // A finished form must not come back with the Back button.
    const finish = (...following: string[]) =>
      go({ sheets: [...sheets.slice(0, index), ...following] }, true);
    if (kind === "appointment") {
      const [picked, time, project] = id.split("/");
      return (
        <AppointmentSheet
          day={isDay(picked) ? picked : day}
          time={time}
          project={project}
          created={finish}
        />
      );
    }
    if (kind === "calendars") return <CalendarsSheet sync={sync} />;
    if (kind === "rooms") return <RoomsSheet />;
    if (kind === "room") {
      const [room, picked] = id.split("/");
      return <RoomSheet id={room} day={picked ?? day} />;
    }
    if (kind === "room-edit")
      return <RoomEditSheet id={id} saved={() => finish()} />;
    const [parent, parentId] = splitSheet(sheets[index - 1] ?? "");
    const project =
      parent === "task"
        ? overview.tasks.find((task) => task.id === parentId)?.project_id
        : events.find((event) => event.id === parentId)?.project_id;
    return (
      <ResourceSheet
        kind={kind}
        id={id}
        color={projects.get(project ?? "")?.color ?? "none"}
      />
    );
  }
  const spine = sheets.length > (wide ? 1 : 0);
  const filter = projects.get(show);
  const create = `appointment:${days.includes(today) && view !== "day" ? today : day}//${filter?.can_manage ? show : ""}`;
  return (
    <WorkspaceProvider value={context}>
      <div className="shell">
        <Rail {...{ profile, workspace, overview }} current="Agenda" />
        {areas ? (
          <Areas {...{ profile, workspace, overview }} current="Agenda" />
        ) : (
          <main className={"shelf" + (sheets.length ? " with-sheet" : "")}>
            <section
              className="panel agenda"
              aria-label="Agenda"
              data-view={view}
              data-spine={spine || undefined}
            >
              {spine ? (
                <button type="button" className="spine" onClick={() => keep(0)}>
                  <span className="visually-hidden">Torna a </span>
                  <span className="spine-title">Agenda, {title}</span>
                </button>
              ) : !overview.modules.calendar && !overview.modules.tasks ? (
                <p className="project-wait">
                  L’agenda non è attiva in questo workspace.
                </p>
              ) : (
                <>
                  <header className="agenda-head">
                    <h1 aria-live="polite">{title}</h1>
                    <div className="actions">
                      <button
                        type="button"
                        className="square"
                        aria-label={unit + " precedente"}
                        onClick={() => go({ day: previous })}
                      >
                        <Icon name="back" size={16} />
                      </button>
                      <button
                        type="button"
                        className="button"
                        disabled={day === today}
                        onClick={() => go({ day: today })}
                      >
                        Oggi
                      </button>
                      <button
                        type="button"
                        className="square"
                        aria-label={
                          unit +
                          (unit === "Settimana" ? " successiva" : " successivo")
                        }
                        onClick={() => go({ day: next })}
                      >
                        <Icon name="forward" size={16} />
                      </button>
                    </div>
                    {overview.modules.calendar && (
                      <div className="actions agenda-create">
                        <button
                          type="button"
                          className="button primary"
                          data-opens={create}
                          onClick={() => open(create)}
                        >
                          Nuovo appuntamento
                        </button>
                        <button
                          type="button"
                          className="button"
                          data-opens="calendars:"
                          onClick={() => open("calendars:")}
                        >
                          Calendari
                        </button>
                      </div>
                    )}
                  </header>
                  <div className="agenda-filters">
                    <div className="choices" role="group" aria-label="Vista">
                      {views.map(([name, label]) => (
                        <button
                          key={name}
                          type="button"
                          data-choice={name}
                          aria-pressed={view === name}
                          onClick={() => go({ view: name, day })}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <label>
                      <span className="visually-hidden">Mostra</span>
                      <select
                        className="input"
                        value={
                          filter || show === "personal" || show === "workspace"
                            ? show
                            : "all"
                        }
                        onChange={({ target }) => go({ show: target.value })}
                      >
                        <option value="all">Tutti gli impegni</option>
                        <option value="personal">Solo i miei personali</option>
                        <option value="workspace">
                          Solo quelli di tutto il workspace
                        </option>
                        <optgroup label="Un progetto">
                          {overview.projects.map(({ id, name }) => (
                            <option key={id} value={id}>
                              {name}
                            </option>
                          ))}
                        </optgroup>
                      </select>
                    </label>
                  </div>
                  {view === "week" && (
                    <div className="phone-day" role="group" aria-label="Giorno">
                      {days.map((entry) => (
                        <button
                          key={entry}
                          type="button"
                          aria-pressed={entry === day}
                          data-today={entry === today || undefined}
                          onClick={() => go({ day: entry }, true)}
                        >
                          <span>{weekdayLabel(entry)} </span>
                          {dayNumber(entry)}
                        </button>
                      ))}
                    </div>
                  )}
                  {stale && <Stale retry={refresh} />}
                  {calendar.error !== undefined && (
                    <p className="problem" role="alert">
                      Gli appuntamenti non sono disponibili ora.{" "}
                      <button
                        type="button"
                        className="link"
                        onClick={calendar.retry}
                      >
                        Riprova
                      </button>
                    </p>
                  )}
                  {view === "month" ? (
                    <MonthGrid
                      month={day.slice(0, 7)}
                      {...{ days, items, sheets, showDay }}
                    />
                  ) : view === "list" ? (
                    ready ? (
                      <DayList {...{ days, items, sheets }} />
                    ) : (
                      <p className="agenda-empty" role="status">
                        Carico gli impegni…
                      </p>
                    )
                  ) : (
                    <HourGrid
                      selected={day}
                      {...{ days, items, sheets, ready }}
                    />
                  )}
                </>
              )}
            </section>
            <SheetStack {...{ sheets, context, open, keep, content }} />
          </main>
        )}
        {(areas || sheets.length === 0) && (
          <PhoneNav
            workspace={workspace}
            count={attention.data?.total ?? 0}
            current={areas ? "areas" : null}
            areas={() => setAreas(!areas)}
          />
        )}
      </div>
    </WorkspaceProvider>
  );
}
