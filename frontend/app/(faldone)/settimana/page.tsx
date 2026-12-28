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
  maximumSheets,
  splitSheet,
  useFocusReturn,
  useShelfKeys,
  useWide,
} from "../shelf";
import { eventDays, isDay, isLate } from "../week";
import { ScreenProvider, useKept, type WorkspaceContext } from "../workspace";
import { Board as BoardSurface } from "./board";
import { Queue } from "./queue";
import type { Arrangement, Board } from "./forest";
import { boardEvents } from "./window";

/** The address holds the open sheets, so Back closes a sheet. */
function useBoardAddress() {
  const parameters = useSearchParams();
  const go = useCallback(
    (
      change: {
        workspace?: string;
        sheets?: string[];
        queue?: boolean;
      },
      replace = false,
    ) => {
      const next = new URLSearchParams(location.search);
      if (change.workspace) next.set("w", change.workspace);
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
    sheets: parameters.getAll("sheet").slice(0, maximumSheets),
    asked: parameters.get("queue") === "1",
    go,
  };
}

interface Choices {
  mine: boolean;
  /** "Your turn" is put away, and the board takes its room. */
  alone: boolean;
}
const usual: Choices = { mine: false, alone: false };

/** What the reader shows around the board stays on this device. */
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
    (workspace: string) => go({ workspace, sheets: [], queue: false }, true),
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
  const [areas, setAreas] = useAreas();
  const [choices, choose] = useChoices(workspace);
  const zone = profile.timezone;
  const today = localEventDay(new Date().toISOString(), zone);
  const { tasks: hasTasks, calendar: hasCalendar } = overview.modules;
  const board = useKept<Board>(
    hasTasks ? `workspaces/${workspace}/board` : null,
    revision,
  );
  const layout = useKept<{ content: Partial<Arrangement>; revision: number }>(
    hasTasks ? `workspaces/${workspace}/board/layout` : null,
    0,
  );
  const calendar = useKept<CalendarEvent[]>(
    hasCalendar ? boardEvents(workspace, today) : null,
    revision,
  );
  const attention = useAttention(workspace, revision, overview.modules.chat);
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
  const { mine } = choices;
  // Narrow screens give the board all the room until the reader asks.
  const queueOpen = asked || (wide && !choices.alone);
  const waitingCount = attention.data?.total ?? 0;
  // What the board opens starts again; links inside a window follow it.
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

  return (
    <ScreenProvider value={context}>
      <div className="shell">
        <Rail {...{ profile, workspace, overview }} current="week" />
        {areas ? (
          <Areas {...{ profile, workspace, overview }} current="week" />
        ) : (
          <main className="shelf">
            <AreaPanel className="board-screen" label={t("Board")}>
              <ScreenHead object="week" title={t("Board")} summary={summary}>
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
                {!queueOpen && (
                  <button
                    type="button"
                    className="button queue-pill"
                    data-waiting={waitingCount > 0 || undefined}
                    onClick={() => {
                      choose({ alone: false });
                      if (!wide) go({ queue: true });
                    }}
                  >
                    {t("Your turn")}
                    <span className="queue-pill-count">{waitingCount}</span>
                  </button>
                )}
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
              {board.data && layout.data ? (
                <BoardSurface
                  data={board.data}
                  layout={layout.data}
                  {...{ mine, coming, sheets }}
                />
              ) : (
                <SheetStatus
                  error={board.error ?? layout.error}
                  retry={board.error === undefined ? layout.retry : board.retry}
                />
              )}
            </AreaPanel>
            {queueOpen && (
              <Queue
                attention={attention.data}
                unavailable={attention.error !== undefined}
                asked={asked}
                openSheet={(sheet) => go({ sheets: [sheet] })}
                putAway={() => {
                  choose({ alone: true });
                  if (asked) go({ queue: false }, true);
                }}
              />
            )}
            <SheetStack {...{ sheets, context, open, keep, content }} />
          </main>
        )}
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
      </div>
    </ScreenProvider>
  );
}
