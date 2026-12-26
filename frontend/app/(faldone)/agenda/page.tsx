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
import { AreaPanel, ScreenHead } from "../screen-head";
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
  ScreenProvider,
  type WorkspaceContext,
} from "../workspace";
import { CalendarsSheet } from "./calendars-sheet";
import { AgendaSide } from "./side";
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
        hidden?: string[];
        sheets?: string[];
      },
      replace = false,
    ) => {
      const next = new URLSearchParams(location.search);
      next.delete("calendar_sync");
      if (change.workspace) next.set("w", change.workspace);
      if (change.view) next.set("view", change.view);
      if (change.day) next.set("day", change.day);
      if (change.hidden?.length) next.set("hide", change.hidden.join(","));
      else if (change.hidden) next.delete("hide");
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
    hide: parameters.get("hide") ?? "",
    sync: parameters.get("calendar_sync"),
    sheets: parameters.getAll("sheet").slice(0, maximumSheets),
    go,
  };
}

export default function AgendaPage() {
  const { workspace: wanted, ...address } = useAgendaAddress();
  const { go } = address;
  const choose = useCallback(
    (workspace: string) => go({ workspace, hidden: [], sheets: [] }, true),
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
  const { view, hide, sheets, sync, go } = address;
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
  const hidden = useMemo(
    () => new Set(hide.split(",").filter(Boolean)),
    [hide],
  );
  const items = useMemo(
    () => agendaItems(overview, events, projects, hidden, today, zone),
    [overview, events, projects, hidden, today, zone],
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
        project={projects.get(project ?? "")}
      />
    );
  }
  const spine = sheets.length > (wide ? 1 : 0);
  const create = `appointment:${days.includes(today) && view !== "day" ? today : day}`;
  const appointments = items.filter(
    (item) =>
      item.kind !== "task" &&
      item.through >= days[0] &&
      item.from <= days.at(-1)!,
  );
  const waiting = appointments.filter(({ kind }) => kind === "waiting").length;
  const side = (
    <AgendaSide
      {...{ day, days, hidden }}
      go={(next) => go({ day: next })}
      change={(next) => go({ hidden: next }, true)}
    />
  );
  return (
    <ScreenProvider value={context}>
      <div className="shell">
        <Rail {...{ profile, workspace, overview }} current="Agenda" />
        {areas ? (
          <Areas {...{ profile, workspace, overview }} current="Agenda" />
        ) : (
          <main className={"shelf" + (sheets.length ? " with-sheet" : "")}>
            <AreaPanel
              label="Agenda"
              title={<>Agenda, {title}</>}
              object="calendar"
              className="agenda"
              data-view={view}
              spine={spine}
              reopen={() => keep(0)}
            >
              {!overview.modules.calendar && !overview.modules.tasks ? (
                <ScreenHead
                  object="calendar"
                  title="Agenda"
                  summary="L’agenda non è attiva in questo workspace."
                />
              ) : (
                <>
                  <ScreenHead
                    object="calendar"
                    title={<span aria-live="polite">{title}</span>}
                    summary={
                      ready &&
                      (appointments.length === 1
                        ? "Un appuntamento"
                        : `${appointments.length || "Nessun"} ${appointments.length ? "appuntamenti" : "appuntamento"}`) +
                        (waiting ? `, ${waiting} da confermare` : "")
                    }
                  >
                    <button
                      type="button"
                      className="square"
                      aria-label={unit + " precedente"}
                      onClick={() => go({ day: previous })}
                    >
                      <Icon name="back" />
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
                      <Icon name="forward" />
                    </button>
                  </ScreenHead>
                  <div className="agenda-tools">
                    <div
                      className="choices track"
                      role="group"
                      aria-label="Vista"
                    >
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
                    <button
                      type="button"
                      className="button agenda-more"
                      popoverTarget="agenda-side"
                    >
                      <Icon name="filter" size={18} />
                      Mostra
                    </button>
                    <div id="agenda-side" popover="auto" className="agenda-pop">
                      {side}
                    </div>
                    {overview.modules.calendar && (
                      <>
                        <button
                          type="button"
                          className="button push"
                          data-opens="calendars:"
                          onClick={() => open("calendars:")}
                        >
                          Calendari
                        </button>
                        <button
                          type="button"
                          className="button primary"
                          data-opens={create}
                          onClick={() => open(create)}
                        >
                          <Icon name="plus" size={18} />
                          <span className="phone-hidden">
                            Nuovo appuntamento
                          </span>
                        </button>
                      </>
                    )}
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
            </AreaPanel>
            {!sheets.length && (
              <aside className="agenda-side" aria-label="Mese e calendari">
                {side}
              </aside>
            )}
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
    </ScreenProvider>
  );
}
