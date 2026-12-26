"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useMemo, useState } from "react";
import { isOpenTask, localEventDay, type CalendarEvent } from "../../model";
import { t } from "../../text";
import { AreaObject } from "../art";
import { useAttention } from "../attention";
import { Icon } from "../icons";
import { PhoneNav } from "../phone-nav";
import { Areas, Rail } from "../rail";
import { ScreenHead } from "../screen-head";
import { WorkspaceSession, type Session } from "../session";
import { SheetStack } from "../sheet-stack";
import { ResourceSheet } from "../sheets";
import {
  maximumSheets,
  splitSheet,
  useFocusReturn,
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
  weekdayNumberLabel,
} from "../week";
import {
  useResource,
  ScreenProvider,
  type WorkspaceContext,
} from "../workspace";
import { CreateSheet } from "../sheets/create-sheet";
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
    <WorkspaceSession wanted={wanted} choose={choose} subject={t("the week")}>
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

  // Narrow screens give the week all the room until the reader asks.
  const queueOpen = asked || (wide && sheets.length === 0);
  const panels = openPanels(sheets.length, queueOpen, wide);
  // Sheets opened from the grid replace the shelf; links inside a sheet stack.
  const open = (sheet: string, after = -1) =>
    go({
      sheets: [...sheets.slice(0, after + 1), sheet].slice(-maximumSheets),
      queue: false,
    });
  const keep = (count: number) => go({ sheets: sheets.slice(0, count) });

  useFocusReturn(sheets);
  useShelfKeys(workspace, sheets, keep);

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
    inWeek === 1
      ? t("1 task to do")
      : t("{count} tasks to do", { count: inWeek }),
    appointments === 1
      ? t("1 event")
      : t("{count} events", { count: appointments }),
    ...(late ? [t("{count} overdue", { count: late })] : []),
  ].join(", ");
  const parentProject = (index: number) => {
    const [kind, id] = splitSheet(sheets[index - 1] ?? "");
    const project =
      kind === "task"
        ? overview.tasks.find((task) => task.id === id)?.project_id
        : events.find((event) => event.id === id)?.project_id;
    return projects.get(project ?? "");
  };

  const weekStep = (count: -7 | 7, className: string) => (
    <button
      type="button"
      className={className}
      aria-label={count < 0 ? t("Previous week") : t("Next week")}
      onClick={() => go({ day: addDays(selected, count) })}
    >
      <Icon name={count < 0 ? "back" : "forward"} />
    </button>
  );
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
    return <ResourceSheet kind={kind} id={id} project={parentProject(index)} />;
  }

  return (
    <ScreenProvider value={context}>
      <div className="shell">
        <Rail {...{ profile, workspace, overview }} current="week" />
        {areas ? (
          <Areas {...{ profile, workspace, overview }} current="week" />
        ) : (
          <main className={"shelf" + (sheets.length ? " with-sheet" : "")}>
            <section
              className="panel week"
              aria-label={t("Week")}
              data-spine={!panels.week || undefined}
            >
              {panels.week ? (
                <>
                  <ScreenHead
                    object="week"
                    title={
                      <>
                        <span className="desktop-only">
                          {weekLabel(monday)}
                        </span>
                        <span className="phone-only">
                          {sentence(weekdayNumberLabel(selected))}
                        </span>
                      </>
                    }
                    summary={summary}
                  >
                    {!days.includes(today) && (
                      <button
                        type="button"
                        className="button"
                        onClick={() => go({ day: today })}
                      >
                        {t("Today")}
                      </button>
                    )}
                    {weekStep(-7, "square desktop-only")}
                    {weekStep(7, "square desktop-only")}
                  </ScreenHead>
                  <div className="phone-day" role="group" aria-label={t("Day")}>
                    {weekStep(-7, "")}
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
                    {weekStep(7, "")}
                  </div>
                  {(stale || calendar.error !== undefined) && (
                    <p className="problem" role="alert">
                      {stale
                        ? t("The data may not be up to date.")
                        : t("Events aren’t available now.")}{" "}
                      <button type="button" className="link" onClick={refresh}>
                        {t("Try again")}
                      </button>
                    </p>
                  )}
                  <div className="screen-body">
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
                  <AreaObject name="week" />
                  <span className="visually-hidden">{t("Back to")} </span>
                  <span className="spine-title">
                    <span className="desktop-only">
                      {t("Week {week}", { week: weekLabel(monday) })}
                    </span>
                    <span className="phone-only">
                      {sentence(fullDayLabel(selected))}
                    </span>
                  </span>
                </button>
              )}
            </section>
            <SheetStack
              {...{ sheets, context, open, keep, content }}
              firstOpen={panels.firstSheet}
            />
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
    </ScreenProvider>
  );
}
