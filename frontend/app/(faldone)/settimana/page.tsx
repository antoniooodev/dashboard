"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useMemo, useState } from "react";
import { isOpenTask, localEventDay, type CalendarEvent } from "../../model";
import { useAttention } from "../attention";
import { Icon } from "../icons";
import { PhoneNav } from "../phone-nav";
import { Areas, Rail } from "../rail";
import { WorkspaceSession, type Session } from "../session";
import { SheetFrameProvider } from "../sheet";
import { ResourceSheet } from "../sheets";
import {
  maximumSheets,
  splitSheet,
  useFocusReturn,
  useShelf,
  useShelfKeys,
  useWide,
} from "../shelf";
import {
  addDays,
  dayNumber,
  fullDayLabel,
  isDay,
  isLate,
  mondayOf,
  openPanels,
  sentence,
  weekLabel,
  weekRows,
  weekdayLabel,
} from "../week";
import {
  useResource,
  WorkspaceProvider,
  type WorkspaceContext,
} from "../workspace";
import { CreateSheet } from "./create-sheet";
import { Queue } from "./queue";
import { WeekGrid } from "./week-grid";

/** The address holds the week and the open sheets, so Back closes a sheet. */
function useWeekAddress() {
  const parameters = useSearchParams();
  const go = useCallback(
    (
      change: {
        workspace?: string;
        day?: string;
        sheets?: string[];
        queue?: boolean;
      },
      replace = false,
    ) => {
      const next = new URLSearchParams(location.search);
      if (change.workspace) next.set("w", change.workspace);
      if (change.day) next.set("day", change.day);
      if (change.sheets) {
        next.delete("sheet");
        for (const sheet of change.sheets) next.append("sheet", sheet);
      }
      if (change.queue === true) next.set("queue", "1");
      if (change.queue === false) next.delete("queue");
      const url = "?" + next;
      if (replace) history.replaceState(null, "", url);
      else history.pushState(null, "", url);
    },
    [],
  );
  return {
    workspace: parameters.get("w"),
    day: parameters.get("day"),
    sheets: parameters.getAll("sheet").slice(0, maximumSheets),
    asked: parameters.get("queue") === "1",
    go,
  };
}

export default function WeekPage() {
  const { workspace: wanted, ...address } = useWeekAddress();
  const { go } = address;
  const choose = useCallback(
    (workspace: string) => go({ workspace, sheets: [], queue: false }, true),
    [go],
  );
  return (
    <WorkspaceSession wanted={wanted} choose={choose} subject="la settimana">
      {(session) => (
        <Week key={session.workspace} {...session} address={address} />
      )}
    </WorkspaceSession>
  );
}

function Week({
  workspace,
  profile,
  overview,
  stale,
  revision,
  refresh,
  address,
}: Session & {
  address: Omit<ReturnType<typeof useWeekAddress>, "workspace">;
}) {
  const { sheets, asked, go } = address;
  const wide = useWide();
  const [areas, setAreas] = useState(false);
  const zone = profile.timezone;
  const today = localEventDay(new Date().toISOString(), zone);
  const selected = isDay(address.day) ? address.day : today;
  const monday = mondayOf(selected);
  const days = useMemo(
    () => Array.from({ length: 7 }, (_, index) => addDays(monday, index)),
    [monday],
  );
  const base = "workspaces/" + workspace;
  // One extra day on each side covers events stored in another time zone.
  const calendar = useResource<CalendarEvent[]>(
    overview.modules.calendar
      ? `${base}/calendar/events?from=${addDays(monday, -1)}&to=${addDays(monday, 7)}`
      : null,
    revision,
  );
  const attention = useAttention(workspace, revision);
  const events = useMemo(() => calendar.data ?? [], [calendar.data]);
  const rows = useMemo(
    () => weekRows(overview, events, days, today, zone),
    [overview, events, days, today, zone],
  );
  const projects = useMemo(
    () => new Map(overview.projects.map((project) => [project.id, project])),
    [overview.projects],
  );

  const shelf = useShelf(sheets);
  // Narrow screens give the week all the room until the reader asks.
  const queueOpen = asked || (wide && sheets.length === 0);
  const panels = openPanels(sheets.length, queueOpen, wide);
  // Sheets opened from the grid replace the shelf; links inside a sheet stack.
  const open = (sheet: string, after = -1) =>
    go({
      sheets: [...sheets.slice(0, after + 1), sheet].slice(-maximumSheets),
      queue: false,
    });
  const close = (index: number) => go({ sheets: sheets.slice(0, index) });

  useFocusReturn(sheets);
  useShelfKeys(workspace, sheets, close);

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
  const openTasks = overview.tasks.filter(isOpenTask);
  const late = openTasks.filter((task) => isLate(task, today)).length;
  const inWeek = openTasks.filter(
    (task) => task.due >= monday && task.due <= days[6],
  ).length;
  const appointments = new Set(
    rows
      .flatMap((row) => [...row.days.values()].flat())
      .filter((entry) => entry.kind === "event")
      .map((entry) => entry.sheet),
  ).size;
  const summary = [
    inWeek === 1 ? "1 attività da fare" : inWeek + " attività da fare",
    appointments === 1 ? "1 appuntamento" : appointments + " appuntamenti",
    ...(late ? [late + " in ritardo"] : []),
  ].join(", ");
  const parentColor = (index: number) => {
    const [kind, id] = splitSheet(sheets[index - 1] ?? "");
    const project =
      kind === "task"
        ? overview.tasks.find((task) => task.id === id)?.project_id
        : events.find((event) => event.id === id)?.project_id;
    return projects.get(project ?? "")?.color ?? "none";
  };

  function content(sheet: string, index: number) {
    const [kind, id] = splitSheet(sheet);
    const [project, day] = id.split("/");
    if (kind === "new" && isDay(day ?? null))
      return (
        <CreateSheet
          project={project}
          day={day}
          // The finished form must not come back with the Back button.
          created={(next) =>
            go({ sheets: [...sheets.slice(0, index), next] }, true)
          }
        />
      );
    return <ResourceSheet kind={kind} id={id} color={parentColor(index)} />;
  }

  return (
    <WorkspaceProvider value={context}>
      <div className="shell">
        <Rail {...{ profile, workspace, overview }} current="Settimana" />
        {areas ? (
          <Areas {...{ profile, workspace, overview }} current="Settimana" />
        ) : (
          <main className={"shelf" + (sheets.length ? " with-sheet" : "")}>
            <section
              className="panel week"
              aria-label="Settimana"
              data-spine={!panels.week || undefined}
            >
              {panels.week ? (
                <>
                  <div className="week-head">
                    <h1>
                      <span className="desktop-only">{weekLabel(monday)}</span>
                      <span className="phone-only">
                        {sentence(
                          fullDayLabel(selected).replace(/ \p{L}+$/u, ""),
                        )}
                      </span>
                    </h1>
                    <div className="actions">
                      <button
                        type="button"
                        className="square"
                        aria-label="Settimana precedente"
                        onClick={() => go({ day: addDays(selected, -7) })}
                      >
                        <Icon name="back" size={16} />
                      </button>
                      <button
                        type="button"
                        className="square"
                        aria-label="Settimana successiva"
                        onClick={() => go({ day: addDays(selected, 7) })}
                      >
                        <Icon name="forward" size={16} />
                      </button>
                      {!days.includes(today) && (
                        <button
                          type="button"
                          className="button"
                          onClick={() => go({ day: today })}
                        >
                          Oggi
                        </button>
                      )}
                    </div>
                    <p className="quiet desktop-only">{summary}</p>
                  </div>
                  <div className="phone-day" role="group" aria-label="Giorno">
                    {days.map((day) => (
                      <button
                        key={day}
                        type="button"
                        aria-pressed={day === selected}
                        data-today={day === today || undefined}
                        onClick={() => go({ day }, true)}
                      >
                        <span>{weekdayLabel(day)} </span>
                        {dayNumber(day)}
                      </button>
                    ))}
                  </div>
                  {(stale || calendar.error !== undefined) && (
                    <p className="problem" role="alert">
                      {stale
                        ? "I dati potrebbero non essere aggiornati. "
                        : "Gli appuntamenti non sono disponibili ora. "}
                      <button type="button" className="link" onClick={refresh}>
                        Riprova
                      </button>
                    </p>
                  )}
                  <div className="week-scroll">
                    <WeekGrid
                      rows={rows}
                      days={days}
                      selected={selected}
                      sheets={sheets}
                    />
                  </div>
                </>
              ) : (
                <button
                  type="button"
                  className="spine"
                  onClick={() => go({ sheets: [], queue: false })}
                >
                  <span className="visually-hidden">Torna a </span>
                  <span className="spine-title">
                    <span className="desktop-only">
                      Settimana {weekLabel(monday)}
                    </span>
                    <span className="phone-only">
                      {sentence(fullDayLabel(selected))}
                    </span>
                  </span>
                </button>
              )}
            </section>
            {shelf.map((sheet, index) => {
              const leaving = index >= sheets.length;
              return (
                <WorkspaceProvider
                  key={index + sheet}
                  value={{ ...context, open: (next) => open(next, index) }}
                >
                  <SheetFrameProvider
                    value={{
                      leaving,
                      spine: !leaving && index < panels.firstSheet,
                      reopen: () => go({ sheets: sheets.slice(0, index + 1) }),
                      close: () => close(index),
                    }}
                  >
                    {content(sheet, index)}
                  </SheetFrameProvider>
                </WorkspaceProvider>
              );
            })}
            <Queue
              attention={attention.data}
              unavailable={attention.error !== undefined}
              spine={!queueOpen}
              asked={asked}
              // The queue stays beside the sheet when both fit.
              openSheet={(sheet) => go({ sheets: [sheet], queue: wide })}
              expand={() => go({ queue: true })}
            />
          </main>
        )}
        {(sheets.length === 0 || asked || areas) && (
          <PhoneNav
            workspace={workspace}
            count={attention.data?.total ?? 0}
            current={areas ? "areas" : asked ? "queue" : "today"}
            today={() => {
              setAreas(false);
              go({ day: today, sheets: [], queue: false });
            }}
            areas={() => setAreas(true)}
            queue={() => {
              setAreas(false);
              go({ sheets: [], queue: true });
            }}
          />
        )}
      </div>
    </WorkspaceProvider>
  );
}
