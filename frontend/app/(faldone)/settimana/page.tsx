"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useMemo, useState } from "react";
import { isOpenTask, localEventDay, type CalendarEvent } from "../../model";
import { t } from "../../text";
import { useAttention } from "../attention";
import { useWhileSeen } from "../day-signals";
import { PhoneNav } from "../phone-nav";
import { Areas, Rail, useAreas } from "../rail";
import { AreaPanel, ScreenHead } from "../screen-head";
import { WorkspaceSession, type Session } from "../session";
import { SheetStatus } from "../sheet";
import { SheetStack } from "../sheet-stack";
import { ResourceSheet } from "../sheets";
import { CreateSheet } from "../sheets/create-sheet";
import {
  beside,
  maximumSheets,
  splitSheet,
  useFocusReturn,
  usePhone,
  useShelfKeys,
  useWide,
} from "../shelf";
import { eventDays, isDay, isLate, openPanels } from "../week";
import { ScreenProvider, useKept, type WorkspaceContext } from "../workspace";
import { Board as BoardSurface } from "./board";
import { Queue } from "./queue";
import { buildTrees, type Board } from "./tree";
import { boardEvents } from "./window";

/** The address holds the project and the open sheets, so Back closes a sheet. */
function useBoardAddress() {
  const parameters = useSearchParams();
  const go = useCallback(
    (
      change: {
        workspace?: string;
        project?: string;
        sheets?: string[];
        queue?: boolean;
      },
      replace = false,
    ) => {
      const next = new URLSearchParams(location.search);
      if (change.workspace) next.set("w", change.workspace);
      if (change.project) next.set("project", change.project);
      if (change.project === "") next.delete("project");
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
    project: parameters.get("project") ?? "",
    sheets: parameters.getAll("sheet").slice(0, maximumSheets),
    asked: parameters.get("queue") === "1",
    go,
  };
}

interface Choices {
  closed: string[];
  mine: boolean;
  done: boolean;
}
const usual: Choices = { closed: [], mine: false, done: false };

/** What the reader folds and filters stays on this device. */
function useChoices(workspace: string) {
  const store = "forma-board:" + workspace;
  const [choices, setChoices] = useState<Choices>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(store) ?? "{}");
      return { ...usual, ...(saved as Partial<Choices>) };
    } catch {
      return usual;
    }
  });
  const change = (next: Partial<Choices>) => {
    const all = { ...choices, ...next };
    setChoices(all);
    try {
      localStorage.setItem(store, JSON.stringify(all));
    } catch {
      // Without storage the choice lasts until the page closes.
    }
  };
  return [choices, change] as const;
}

export default function BoardPage() {
  const { workspace: wanted, ...address } = useBoardAddress();
  const { go } = address;
  const choose = useCallback(
    (workspace: string) =>
      go({ workspace, project: "", sheets: [], queue: false }, true),
    [go],
  );
  return (
    <WorkspaceSession wanted={wanted} choose={choose} subject={t("the board")}>
      {(session) => (
        <Screen key={session.workspace} {...session} address={address} />
      )}
    </WorkspaceSession>
  );
}

function Screen({
  workspace,
  profile,
  overview,
  stale,
  revision,
  refresh,
  address,
}: Session & {
  address: Omit<ReturnType<typeof useBoardAddress>, "workspace">;
}) {
  const { sheets, asked, go } = address;
  const wide = useWide();
  const phone = usePhone();
  const [areas, setAreas] = useAreas();
  const [choices, choose] = useChoices(workspace);
  const zone = profile.timezone;
  const today = localEventDay(new Date().toISOString(), zone);
  const { tasks: hasTasks, calendar: hasCalendar } = overview.modules;
  const board = useKept<Board>(
    hasTasks ? `workspaces/${workspace}/board` : null,
    revision,
  );
  const calendar = useKept<CalendarEvent[]>(
    hasCalendar ? boardEvents(workspace, today) : null,
    revision,
  );
  const attention = useAttention(workspace, revision);
  // What colleagues add takes its place on the board without a reload.
  useWhileSeen(refresh);
  const events = useMemo(() => calendar.data ?? [], [calendar.data]);
  const coming = useMemo(
    () =>
      events.flatMap((event) => {
        const [from, through] = eventDays(event, zone);
        return event.cancelled ||
          event.response === "declined" ||
          through < today
          ? []
          : [{ event, day: from < today ? today : from }];
      }),
    [events, today, zone],
  );
  const projects = useMemo(
    () => new Map(overview.projects.map((project) => [project.id, project])),
    [overview.projects],
  );
  const project = projects.has(address.project) ? address.project : "";
  const { mine, done } = choices;
  const trees = useMemo(
    () =>
      buildTrees(
        board.data ?? { tasks: [], relations: [], complete: true },
        overview,
        coming,
        { project, mine, open: !done },
      ),
    [board.data, coming, done, mine, overview, project],
  );
  const closed = useMemo(() => new Set(choices.closed), [choices.closed]);

  // Narrow screens give the board all the room until the reader asks.
  const queueOpen = asked || (wide && beside(sheets) === 0);
  const panels = openPanels(beside(sheets), queueOpen, wide);
  // Sheets opened from the board replace the shelf; links inside a sheet stack.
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
  const all = board.data?.tasks ?? [];
  const openTasks = overview.tasks.filter(isOpenTask);
  const late = openTasks.filter((task) => isLate(task, today)).length;
  const summary = [
    openTasks.length === 1
      ? t("1 task to do")
      : t("{count} tasks to do", { count: openTasks.length }),
    ...(late ? [t("{count} overdue", { count: late })] : []),
    ...(coming.length
      ? [
          coming.length === 1
            ? t("1 event in two weeks")
            : t("{count} events in two weeks", { count: coming.length }),
        ]
      : []),
  ].join(", ");
  const parentProject = (index: number) => {
    const [kind, id] = splitSheet(sheets[index - 1] ?? sheets[index] ?? "");
    const task = kind === "attachment" ? id.split("/")[1] : id;
    return projects.get(
      all.find((entry) => entry.id === task)?.project_id ??
        events.find((event) => event.id === id)?.project_id ??
        "",
    );
  };
  function content(sheet: string, index: number) {
    const [kind, id] = splitSheet(sheet);
    const [home, day, parent] = id.split("/");
    if (kind === "new" && isDay(day ?? null))
      return (
        <CreateSheet
          key={sheet}
          project={home}
          day={day}
          parent={parent}
          // The finished form must not come back with the Back button.
          created={(next) =>
            go({ sheets: [...sheets.slice(0, index), next] }, true)
          }
        />
      );
    return <ResourceSheet kind={kind} id={id} project={parentProject(index)} />;
  }
  const waiting = hasTasks && !board.data;

  return (
    <ScreenProvider value={context}>
      <div className="shell">
        <Rail {...{ profile, workspace, overview }} current="week" />
        {areas ? (
          <Areas {...{ profile, workspace, overview }} current="week" />
        ) : (
          <main className={"shelf" + (beside(sheets) ? " with-sheet" : "")}>
            <AreaPanel
              className="board-screen"
              label={t("Board")}
              object="week"
              spine={!panels.screen}
              reopen={() => go({ sheets: [], queue: false })}
            >
              <ScreenHead object="week" title={t("Board")} summary={summary}>
                <select
                  className="input"
                  aria-label={t("Project")}
                  value={project}
                  onChange={(event) =>
                    go({ project: event.target.value }, true)
                  }
                >
                  <option value="">{t("All projects")}</option>
                  {overview.projects.map(({ id, name }) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
                {(mine || all.some(({ own }) => !own)) && (
                  <button
                    type="button"
                    className="button"
                    aria-pressed={mine}
                    onClick={() => choose({ mine: !mine })}
                  >
                    {t("Only mine")}
                  </button>
                )}
                <button
                  type="button"
                  className="button"
                  aria-pressed={done}
                  onClick={() => choose({ done: !done })}
                >
                  {t("Completed too")}
                </button>
              </ScreenHead>
              {(stale ||
                calendar.error !== undefined ||
                (board.data && board.error !== undefined)) && (
                <p className="problem" role="alert">
                  {stale || board.error !== undefined
                    ? t("The data may not be up to date.")
                    : t("Events aren’t available now.")}{" "}
                  <button type="button" className="link" onClick={refresh}>
                    {t("Try again")}
                  </button>
                </p>
              )}
              {board.data && !board.data.complete && (
                <p className="quiet board-limit">
                  {t("The oldest finished tasks aren’t shown here.")}
                </p>
              )}
              {waiting ? (
                <SheetStatus error={board.error} retry={board.retry} />
              ) : (
                <BoardSurface
                  trees={trees}
                  closed={closed}
                  toggle={(key) =>
                    choose({
                      closed: closed.has(key)
                        ? choices.closed.filter((entry) => entry !== key)
                        : [
                            // Cards that are gone leave the list.
                            ...choices.closed.filter((entry) =>
                              trees.cards.has(entry),
                            ),
                            key,
                          ],
                    })
                  }
                  list={phone}
                  sheets={sheets}
                />
              )}
            </AreaPanel>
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
        {(beside(sheets) === 0 || asked || areas) && (
          <PhoneNav
            workspace={workspace}
            count={attention.data?.total ?? 0}
            current={areas ? "areas" : asked ? "queue" : "board"}
            board={() => {
              setAreas(false);
              go({ sheets: [], queue: false });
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
