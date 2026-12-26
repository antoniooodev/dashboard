"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useMemo, useState } from "react";
import { isOpenTask, localEventDay, priorities, type Task } from "../../model";
import { parseQuickTask, type QuickTask } from "../../quick-parse";
import { useAttention } from "../attention";
import { Icon } from "../icons";
import { PhoneNav } from "../phone-nav";
import type { ProjectTask } from "../progetti/project-view";
import { Schedule } from "../progetti/schedule";
import { Stale } from "../progetti/stale";
import { States } from "../progetti/states";
import { Areas, Rail } from "../rail";
import { WorkspaceSession, type Session } from "../session";
import { AreaPanel, ScreenHead } from "../screen-head";
import { SheetStack } from "../sheet-stack";
import { ResourceSheet } from "../sheets";
import { NewTaskSheet } from "../sheets/task-form";
import {
  maximumSheets,
  splitSheet,
  useFocusReturn,
  useShelfKeys,
  useWide,
} from "../shelf";
import { useTypedQuery } from "../typed-query";
import { fullDayLabel, isLate } from "../week";
import {
  ScreenProvider,
  useWorkspace,
  type WorkspaceContext,
} from "../workspace";
import { TaskList } from "./task-list";

const views = { list: "Elenco", states: "Per stato", time: "Nel tempo" };
type View = keyof typeof views;
const states = { open: "Aperte", closed: "Chiuse", all: "Tutte" };
type State = keyof typeof states;

interface Filters {
  view: View;
  state: State;
  project: string;
  priority: string;
  query: string;
}
const initial: Filters = {
  view: "list",
  state: "open",
  project: "",
  priority: "",
  query: "",
};

/** The address holds the view, the filters and the open sheets. */
function useTaskAddress() {
  const parameters = useSearchParams();
  const go = useCallback(
    (
      change: Partial<Filters> & { workspace?: string; sheets?: string[] },
      replace = false,
    ) => {
      const { workspace, sheets, ...filters } = change;
      const next = new URLSearchParams(location.search);
      if (workspace) next.set("w", workspace);
      for (const [key, value] of Object.entries(filters)) {
        if (value && value !== initial[key as keyof Filters])
          next.set(key, value);
        else next.delete(key);
      }
      if (sheets) {
        next.delete("sheet");
        for (const sheet of sheets) next.append("sheet", sheet);
      }
      const url = "?" + next;
      if (replace) history.replaceState(null, "", url);
      else history.pushState(null, "", url);
    },
    [],
  );
  const view = parameters.get("view") ?? "";
  const state = parameters.get("state") ?? "";
  const priority = parameters.get("priority") ?? "";
  return {
    workspace: parameters.get("w"),
    filters: {
      view: view in views ? (view as View) : initial.view,
      state: state in states ? (state as State) : initial.state,
      project: parameters.get("project") ?? "",
      priority: priorities.some((name) => name === priority) ? priority : "",
      query: (parameters.get("query") ?? "").slice(0, 160),
    },
    sheets: parameters.getAll("sheet").slice(0, maximumSheets),
    go,
  };
}
type Address = Omit<ReturnType<typeof useTaskAddress>, "workspace">;

export default function TasksPage() {
  const { workspace: wanted, ...address } = useTaskAddress();
  const { go } = address;
  const choose = useCallback(
    (workspace: string) => go({ ...initial, workspace, sheets: [] }, true),
    [go],
  );
  return (
    <WorkspaceSession wanted={wanted} choose={choose} subject="le attività">
      {(session) => (
        <Tasks key={session.workspace} {...session} address={address} />
      )}
    </WorkspaceSession>
  );
}

function Tasks({
  workspace,
  profile,
  overview,
  stale,
  revision,
  refresh,
  address,
}: Session & { address: Address }) {
  const { filters, sheets, go } = address;
  const wide = useWide();
  const [areas, setAreas] = useState(false);
  const attention = useAttention(workspace, revision);
  // What the quick line says goes into the form, not into the address.
  const [quick, setQuick] = useState<QuickTask>();
  const zone = profile.timezone;
  const today = localEventDay(new Date().toISOString(), zone);
  const projects = useMemo(
    () => new Map(overview.projects.map((project) => [project.id, project])),
    [overview.projects],
  );
  const open = (sheet: string, after = -1) =>
    go({
      sheets: [...sheets.slice(0, after + 1), sheet].slice(-maximumSheets),
    });
  const keep = (count: number) => go({ sheets: sheets.slice(0, count) });
  useFocusReturn(sheets);
  useShelfKeys(workspace, sheets, keep);

  const context: WorkspaceContext = {
    id: workspace,
    profile,
    overview,
    projects,
    events: [],
    zone,
    today,
    revision,
    refresh,
    open,
  };
  function content(sheet: string, index: number) {
    const [kind, id] = splitSheet(sheet);
    // A finished form must not come back with the Back button.
    const created = (next: string) =>
      go({ sheets: [...sheets.slice(0, index), next] }, true);
    if (kind === "task-new")
      return (
        <NewTaskSheet
          title={quick?.title}
          project={quick?.projectId ?? (filters.project || undefined)}
          day={quick?.due}
          priority={quick?.priority}
          created={created}
        />
      );
    const task = overview.tasks.find((item) => "task:" + item.id === sheets[0]);
    return (
      <ResourceSheet
        kind={kind}
        id={id}
        project={projects.get(task?.project_id ?? "")}
      />
    );
  }
  const create = (fields?: QuickTask) => {
    setQuick(fields);
    open("task-new:");
  };

  const spine = sheets.length > (wide ? 1 : 0);
  const rail = { profile, workspace, overview, current: "Attività" as const };
  return (
    <ScreenProvider value={context}>
      <div className="shell">
        <Rail {...rail} />
        {areas ? (
          <Areas {...rail} />
        ) : (
          <main className={"shelf" + (sheets.length ? " with-sheet" : "")}>
            <AreaPanel
              label="Attività"
              object="tasks"
              className="library"
              spine={spine}
              reopen={() => keep(0)}
            >
              {!overview.modules.tasks ? (
                <ScreenHead
                  object="tasks"
                  title="Attività"
                  summary="Le attività non sono attive in questo workspace."
                />
              ) : (
                <Workbench {...{ filters, go, create, stale }} />
              )}
            </AreaPanel>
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

/** The quick line, the filters and one of the three views. */
function Workbench({
  filters,
  go,
  create,
  stale,
}: {
  filters: Filters;
  go: Address["go"];
  create: (fields?: QuickTask) => void;
  stale: boolean;
}) {
  const { overview, projects, today, refresh } = useWorkspace();
  const { view, state, project, priority, query } = filters;
  const search = useCallback((next: string) => go({ query: next }, true), [go]);
  const [text, setText] = useTypedQuery(query, search);
  const [line, setLine] = useState("");
  const parsed = parseQuickTask(line, overview.projects, today);

  const wanted = query.toLocaleLowerCase("it");
  const matching = overview.tasks.filter(
    (task) =>
      (!project || task.project_id === project) &&
      (!priority || task.priority === priority) &&
      task.title.toLocaleLowerCase("it").includes(wanted),
  );
  const listed = matching.filter(
    (task) => state === "all" || isOpenTask(task) === (state === "open"),
  );
  const filtered = Boolean(project || priority || query);
  const pending = overview.tasks.filter(isOpenTask);
  const openTasks = pending.length;
  const late = pending.filter((task) => isLate(task, today)).length;
  // Projects appear once they have a task to show.
  const used = new Set(overview.tasks.map((task) => task.project_id));

  const card = (task: Task): ProjectTask => ({
    id: task.id,
    title: task.title,
    starts_on: task.starts_on ?? null,
    due: task.due,
    milestone: task.milestone ?? false,
    assignee: null,
    own: true,
    status: task.status,
    color: projects.get(task.project_id)?.color ?? "none",
    place: projects.get(task.project_id)?.name,
  });
  return (
    <>
      <ScreenHead
        object="tasks"
        title="Attività"
        summary={
          (openTasks === 1 ? "1 aperta" : openTasks + " aperte") +
          (late ? `, ${late} in ritardo` : "")
        }
      >
        <div className="choices track" role="group" aria-label="Vista">
          {(Object.keys(views) as View[]).map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={view === name}
              onClick={() => go({ view: name }, true)}
            >
              {views[name]}
            </button>
          ))}
        </div>
      </ScreenHead>
      <div className="screen-body work-main">
        {stale && <Stale retry={refresh} />}
        <form
          className="quick-line"
          onSubmit={(event) => {
            event.preventDefault();
            create(line.trim() ? parsed : undefined);
            setLine("");
          }}
        >
          <input
            aria-label="Scrivi una nuova attività"
            maxLength={160}
            placeholder="Nuova attività, per esempio: chiamare Ada domani !alta"
            value={line}
            onChange={({ target }) => setLine(target.value)}
          />
          <button
            className="square"
            data-opens="task-new:"
            aria-label={line.trim() ? "Continua" : "Nuova attività"}
          >
            <Icon name="plus" />
          </button>
          <p role="status">
            {[
              projects.get(parsed.projectId ?? "")?.name,
              parsed.priority && "priorità " + parsed.priority.toLowerCase(),
              parsed.due && "entro " + fullDayLabel(parsed.due),
            ]
              .filter(Boolean)
              .join(", ")}
          </p>
        </form>
        <div className="filters">
          <label className="find">
            <Icon name="search" size={18} />
            <input
              type="search"
              aria-label="Cerca nei titoli"
              placeholder="Cerca nei titoli"
              maxLength={160}
              value={text}
              onChange={({ target }) => setText(target.value)}
            />
          </label>
          <select
            className="filter"
            aria-label="Progetto"
            value={project}
            onChange={({ target }) => go({ project: target.value }, true)}
          >
            <option value="">Tutti i progetti</option>
            {overview.projects
              .filter(({ id }) => used.has(id) || id === project)
              .map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
          </select>
          <select
            className="filter"
            aria-label="Priorità"
            value={priority}
            onChange={({ target }) => go({ priority: target.value }, true)}
          >
            <option value="">Ogni priorità</option>
            {priorities.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
          {view === "list" && (
            <div
              className="choices track"
              role="group"
              aria-label="Quali attività"
            >
              {(Object.keys(states) as State[]).map((name) => (
                <button
                  key={name}
                  type="button"
                  aria-pressed={state === name}
                  onClick={() => go({ state: name }, true)}
                >
                  {states[name]}
                </button>
              ))}
            </div>
          )}
        </div>
        {view === "states" ? (
          <States tasks={matching.map(card)} />
        ) : view === "time" ? (
          <Schedule tasks={matching.map(card)} />
        ) : (
          <TaskList
            tasks={listed}
            empty={
              filtered
                ? "Nessuna attività corrisponde ai filtri."
                : state === "open"
                  ? "Non hai attività aperte."
                  : "Non ci sono ancora attività qui."
            }
          />
        )}
        <p className="quiet">
          Qui trovi le attività assegnate a te e quelle che vedi solo tu.
        </p>
      </div>
    </>
  );
}
