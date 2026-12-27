"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useMemo, useState } from "react";
import {
  isOpenTask,
  localEventDay,
  priorities,
  priorityLabel,
  type Task,
} from "../../model";
import { parseQuickTask, type QuickTask } from "../../quick-parse";
import { locale, lowered, msg, t } from "../../text";
import { useAttention } from "../attention";
import { Icon } from "../icons";
import { PhoneNav } from "../phone-nav";
import type { ProjectTask } from "../progetti/project-view";
import { Schedule } from "../progetti/schedule";
import { Stale } from "../progetti/stale";
import { States } from "../progetti/states";
import { Areas, Rail, useAreas } from "../rail";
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
import { DayStrip } from "./day-strip";
import { type Order, orders, TaskList } from "./task-list";

const views = {
  list: msg("List"),
  states: msg("By state"),
  time: msg("Over time"),
};
type View = keyof typeof views;
const states = {
  open: msg("Open::tasks"),
  closed: msg("Closed::tasks"),
  all: msg("All::tasks"),
};
type State = keyof typeof states;

interface Filters {
  view: View;
  state: State;
  order: Order;
  project: string;
  priority: string;
  query: string;
}
const initial: Filters = {
  view: "list",
  state: "open",
  order: "due",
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
  const order = parameters.get("order") ?? "";
  const priority = parameters.get("priority") ?? "";
  return {
    workspace: parameters.get("w"),
    filters: {
      view: view in views ? (view as View) : initial.view,
      state: state in states ? (state as State) : initial.state,
      order: order in orders ? (order as Order) : initial.order,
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
    <WorkspaceSession wanted={wanted} choose={choose} subject={t("the tasks")}>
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
  const [areas, setAreas] = useAreas();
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

  const rail = { profile, workspace, overview, current: "tasks" as const };
  return (
    <ScreenProvider value={context}>
      <div className="shell">
        <Rail {...rail} />
        {areas ? (
          <Areas {...rail} />
        ) : (
          <main className="shelf">
            <AreaPanel label={t("Tasks")} className="library">
              {!overview.modules.tasks ? (
                <ScreenHead
                  object="tasks"
                  title={t("Tasks")}
                  summary={t("Tasks aren’t active in this workspace.")}
                />
              ) : (
                <Workbench {...{ filters, go, create, stale }} />
              )}
            </AreaPanel>
            <SheetStack {...{ sheets, context, open, keep, content }} />
          </main>
        )}
        {
          <PhoneNav
            workspace={workspace}
            count={attention.data?.total ?? 0}
            current={areas ? "areas" : null}
            areas={() => setAreas(!areas)}
          />
        }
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
  const { view, state, order, project, priority, query } = filters;
  const search = useCallback((next: string) => go({ query: next }, true), [go]);
  const [text, setText] = useTypedQuery(query, search);
  const [line, setLine] = useState("");
  const [picking, setPicking] = useState(false);
  const parsed = parseQuickTask(line, overview.projects, today);

  const wanted = query.toLocaleLowerCase(locale());
  const matching = overview.tasks.filter(
    (task) =>
      (!project || task.project_id === project) &&
      (!priority || task.priority === priority) &&
      task.title.toLocaleLowerCase(locale()).includes(wanted),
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
        title={t("Tasks")}
        summary={[
          openTasks === 1
            ? t("1 open")
            : t("{count} open", { count: openTasks }),
          late > 0 && t("{count} overdue", { count: late }),
        ]
          .filter(Boolean)
          .join(", ")}
      >
        <div
          className="choices track"
          role="group"
          aria-label={t("View::noun")}
        >
          {(Object.keys(views) as View[]).map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={view === name}
              onClick={() => go({ view: name }, true)}
            >
              {t(views[name])}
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
            aria-label={t("Write a new task")}
            maxLength={160}
            placeholder={t("New task: call Ada tomorrow !high")}
            value={line}
            onChange={({ target }) => setLine(target.value)}
          />
          <button
            className="square"
            data-opens="task-new:"
            aria-label={line.trim() ? t("Continue") : t("New task")}
          >
            <Icon name="plus" />
          </button>
          <p role="status">
            {[
              projects.get(parsed.projectId ?? "")?.name,
              parsed.priority &&
                t("{priority} priority", {
                  priority: lowered(priorityLabel(parsed.priority)),
                }),
              parsed.due && t("by {day}", { day: fullDayLabel(parsed.due) }),
            ]
              .filter(Boolean)
              .join(", ")}
          </p>
        </form>
        {view === "list" && state !== "closed" && (
          <DayStrip
            tasks={matching}
            create={(day) =>
              create({
                ...parseQuickTask("", overview.projects, today),
                due: day,
              })
            }
          />
        )}
        <div className="filters">
          <label className="find">
            <Icon name="search" size={18} />
            <input
              type="search"
              aria-label={t("Search titles")}
              placeholder={t("Search titles")}
              maxLength={160}
              value={text}
              onChange={({ target }) => setText(target.value)}
            />
          </label>
          <select
            className="filter"
            aria-label={t("Project")}
            value={project}
            onChange={({ target }) => go({ project: target.value }, true)}
          >
            <option value="">{t("All projects")}</option>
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
            aria-label={t("Priority")}
            value={priority}
            onChange={({ target }) => go({ priority: target.value }, true)}
          >
            <option value="">{t("Any priority")}</option>
            {priorities.map((name) => (
              <option key={name} value={name}>
                {priorityLabel(name)}
              </option>
            ))}
          </select>
          {view === "list" && (
            <>
              <select
                className="filter"
                aria-label={t("Which tasks")}
                value={state}
                onChange={({ target }) =>
                  go({ state: target.value as State }, true)
                }
              >
                {(Object.keys(states) as State[]).map((name) => (
                  <option key={name} value={name}>
                    {t(states[name])}
                  </option>
                ))}
              </select>
              <span className="push" />
              <div
                className="choices track"
                role="group"
                aria-label={t("Order of the tasks")}
              >
                {(Object.keys(orders) as Order[]).map((name) => (
                  <button
                    key={name}
                    type="button"
                    aria-pressed={order === name}
                    onClick={() => go({ order: name }, true)}
                  >
                    {t(orders[name])}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="button"
                aria-pressed={picking}
                onClick={() => setPicking(!picking)}
              >
                {picking ? t("Done::button") : t("Select::tasks")}
              </button>
            </>
          )}
        </div>
        {view === "states" ? (
          <States tasks={matching.map(card)} />
        ) : view === "time" ? (
          <Schedule tasks={matching.map(card)} />
        ) : (
          <TaskList
            tasks={listed}
            order={order}
            picking={picking}
            empty={
              filtered
                ? t("No tasks match the filters.")
                : state === "open"
                  ? t("You have no open tasks.")
                  : t("There are no tasks here yet.")
            }
          />
        )}
        <p className="quiet">
          {t(
            "Here you find the tasks assigned to you and the ones only you can see.",
          )}
        </p>
      </div>
    </>
  );
}
