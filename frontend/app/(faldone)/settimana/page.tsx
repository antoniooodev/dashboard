"use client";

import { useSearchParams } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  isOpenTask,
  localEventDay,
  type CalendarEvent,
  type Overview,
  type Profile,
} from "../../model";
import { Icon } from "../icons";
import { Areas, Rail } from "../rail";
import { SheetFrameProvider } from "../sheet";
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
  previousScreen,
  useResource,
  WorkspaceProvider,
  type WorkspaceContext,
} from "../workspace";
import { ClaimSheet, type Claim } from "./claim-sheet";
import { CreateSheet } from "./create-sheet";
import { EventSheet } from "./event-sheet";
import { NoteSheet } from "./note-sheet";
import { Queue } from "./queue";
import { TaskSheet } from "./task-sheet";
import { WeekGrid } from "./week-grid";

const maximumSheets = 8;
const wideScreen = "(min-width: 1100px)";

function useWide() {
  return useSyncExternalStore(
    (changed) => {
      const query = matchMedia(wideScreen);
      query.addEventListener("change", changed);
      return () => query.removeEventListener("change", changed);
    },
    () => matchMedia(wideScreen).matches,
    () => true,
  );
}

/** Keeps a closed sheet on the shelf while it slides out. */
function useShelf(sheets: string[]) {
  const [shown, setShown] = useState(sheets);
  const joined = sheets.join("\n");
  useEffect(() => {
    const target = joined ? joined.split("\n") : [];
    setShown((previous) =>
      previous.length > target.length &&
      target.every((sheet, index) => sheet === previous[index])
        ? previous
        : target,
    );
    const timer = setTimeout(() => setShown(target), 320);
    return () => clearTimeout(timer);
  }, [joined]);
  return shown;
}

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
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((count) => count + 1), []);
  useEffect(() => {
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);

  const profile = useResource<Profile>("me", 0);
  const workspaces = profile.data?.workspaces;
  const workspace =
    workspaces?.find(({ id }) => id === wanted)?.id ?? workspaces?.[0]?.id;
  useEffect(() => {
    if (workspace && workspace !== wanted)
      go({ workspace, sheets: [], queue: false }, true);
  }, [workspace, wanted, go]);
  const overview = useResource<Overview>(
    workspace ? `workspaces/${workspace}/overview` : null,
    revision,
  );

  if (profile.data && !workspace)
    return (
      <main className="notice-page">
        <h1>Nessun workspace</h1>
        <p>Non fai ancora parte di un workspace attivo.</p>
        <a className="button" href="/">
          Torna all’ingresso
        </a>
      </main>
    );
  if (profile.data && workspace && overview.data)
    return (
      <Week
        key={workspace}
        workspace={workspace}
        profile={profile.data}
        overview={overview.data}
        stale={overview.error !== undefined}
        revision={revision}
        refresh={refresh}
        address={address}
      />
    );
  const failed = profile.error !== undefined ? profile : overview;
  return (
    <main className="notice-page">
      {failed.error === undefined ? (
        <p role="status">Carico la settimana…</p>
      ) : (
        <>
          <p role="alert">
            {failed.error === 403 || failed.error === 404
              ? "Questo workspace non è disponibile con i tuoi permessi."
              : "Non riesco a caricare la settimana."}
          </p>
          <button type="button" className="button" onClick={failed.retry}>
            Riprova
          </button>
        </>
      )}
    </main>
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
}: {
  workspace: string;
  profile: Profile;
  overview: Overview;
  stale: boolean;
  revision: number;
  refresh: () => void;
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
  const options = useResource<{ enabled: boolean; can_review: boolean }>(
    overview.modules.finance ? base + "/finance/expenses/claim-options" : null,
    revision,
  );
  const queue = useResource<{ items: Claim[] }>(
    options.data?.enabled && options.data.can_review
      ? base + "/finance/expenses/claims"
      : null,
    revision,
  );
  const claims =
    queue.data?.items.filter(({ status }) => status === "submitted") ?? [];
  const claimsUnavailable = [options, queue].some(
    ({ data, error }) => error !== undefined && data === undefined,
  );
  const events = useMemo(() => calendar.data ?? [], [calendar.data]);
  const rows = useMemo(
    () => weekRows(overview, events, days, today, zone),
    [overview, events, days, today, zone],
  );
  const projects = useMemo(
    () => new Map(overview.projects.map((project) => [project.id, project])),
    [overview.projects],
  );

  const shown = useShelf(sheets);
  const shelf = shown.length > sheets.length ? shown : sheets;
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

  // Return focus to the control that opened the sheet that just closed.
  const previous = useRef(sheets);
  useEffect(() => {
    const closed = previous.current[sheets.length];
    const shrunk = previous.current.length > sheets.length;
    previous.current = sheets;
    if (!shrunk || !closed) return;
    [...document.querySelectorAll<HTMLElement>("[data-opens]")]
      .find((control) => control.dataset.opens === closed)
      ?.focus();
  });
  useEffect(() => {
    function keys(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      if ((event.metaKey || event.ctrlKey) && event.key === "k") {
        event.preventDefault();
        location.assign(previousScreen(workspace, { area: "cerca" }));
      } else if (
        event.key === "Escape" &&
        sheets.length &&
        !document.querySelector(":popover-open")
      )
        go({ sheets: sheets.slice(0, -1) });
    }
    document.addEventListener("keydown", keys);
    return () => document.removeEventListener("keydown", keys);
  }, [workspace, sheets, go]);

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
  const count = overview.invitations.length + claims.length;
  const parentColor = (index: number) => {
    const [kind, id] = split(sheets[index - 1] ?? "");
    const project =
      kind === "task"
        ? overview.tasks.find((task) => task.id === id)?.project_id
        : events.find((event) => event.id === id)?.project_id;
    return projects.get(project ?? "")?.color ?? "none";
  };

  function content(sheet: string, index: number) {
    const [kind, id] = split(sheet);
    if (kind === "task") return <TaskSheet id={id} />;
    if (kind === "event") return <EventSheet id={id} />;
    if (kind === "note")
      return <NoteSheet id={id} color={parentColor(index)} />;
    if (kind === "claim") return <ClaimSheet id={id} />;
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
    return null;
  }

  return (
    <WorkspaceProvider value={context}>
      <div className="shell">
        <Rail profile={profile} workspace={workspace} overview={overview} />
        {areas ? (
          <Areas profile={profile} workspace={workspace} overview={overview} />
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
              claims={claims}
              unavailable={claimsUnavailable}
              spine={!queueOpen}
              asked={asked}
              // The queue stays beside the sheet when both fit.
              openSheet={(sheet) => go({ sheets: [sheet], queue: wide })}
              expand={() => go({ queue: true })}
            />
          </main>
        )}
        {(sheets.length === 0 || asked || areas) && (
          <nav className="phone-nav" aria-label="Principale">
            <button
              type="button"
              aria-current={!asked && !areas ? "page" : undefined}
              onClick={() => {
                setAreas(false);
                go({ day: today, sheets: [], queue: false });
              }}
            >
              Oggi
            </button>
            <button
              type="button"
              aria-current={areas ? "page" : undefined}
              onClick={() => setAreas(true)}
            >
              Aree
            </button>
            <a href={previousScreen(workspace, { area: "cerca" })}>Cerca</a>
            <button
              type="button"
              className="phone-queue"
              aria-pressed={asked && !areas}
              onClick={() => {
                setAreas(false);
                go({ sheets: [], queue: true });
              }}
            >
              <span className="queue-count">{count}</span>
              Tocca a te
            </button>
          </nav>
        )}
      </div>
    </WorkspaceProvider>
  );
}

/** Splits a sheet key such as "task:<id>" at its first colon. */
function split(sheet: string): [string, string] {
  const at = sheet.indexOf(":");
  return at < 0 ? ["", ""] : [sheet.slice(0, at), sheet.slice(at + 1)];
}
