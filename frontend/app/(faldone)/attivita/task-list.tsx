import { useState } from "react";
import {
  ApiError,
  isOpenTask,
  priorities,
  priorityLabel,
  request,
  statusLabels,
  type Task,
  type TaskStatus,
  taskTransitionAllowed,
} from "../../model";
import { locale, type Message, msg, t } from "../../text";
import { AreaObject, ProjectSolid } from "../art";
import { Icon } from "../icons";
import { Problem } from "../sheet";
import {
  addDays,
  dayMonthLabel,
  dayNumber,
  fullDayLabel,
  isLate,
  mondayOf,
  sentence,
  weekdayLabel,
} from "../week";
import { useAction, useWorkspace } from "../workspace";

const statuses = Object.keys(statusLabels) as TaskStatus[];
const closedShown = 50;

export const orders = {
  due: msg("By date"),
  priority: msg("By priority"),
  project: msg("By project"),
};
export type Order = keyof typeof orders;

interface Group {
  key: string;
  name: string;
  /** The day that every task of the group is due. */
  day?: string;
  project?: string;
  items: Task[];
  total: number;
}

const monthLabel = (day: string, long = false) =>
  new Intl.DateTimeFormat(locale(), {
    month: long ? "long" : "short",
    ...(long && { year: "numeric" }),
    timeZone: "UTC",
  }).format(new Date(day + "T00:00:00Z"));

/** Day by day until the end of next week, then month by month. */
function byDate(open: Task[], today: string): Omit<Group, "total">[] {
  const near = addDays(mondayOf(today), 13);
  const late = open.filter((task) => isLate(task, today));
  const groups = new Map<string, Omit<Group, "total">>();
  for (const task of open) {
    if (isLate(task, today)) continue;
    const month = task.due > near;
    const key = month ? task.due.slice(0, 7) : task.due;
    const group = groups.get(key) ?? {
      key,
      ...(month
        ? { name: sentence(monthLabel(task.due, true)) }
        : {
            name:
              task.due === today
                ? t("Today")
                : task.due === addDays(today, 1)
                  ? t("Tomorrow")
                  : sentence(fullDayLabel(task.due)),
            day: task.due,
          }),
      items: [],
    };
    group.items.push(task);
    groups.set(key, group);
  }
  return [{ key: "late", name: t("Overdue"), items: late }, ...groups.values()];
}

/** The open tasks in the order that the reader chose, then the closed ones. */
function groupTasks(
  tasks: Task[],
  order: Order,
  today: string,
  projects: { id: string; name: string }[],
  allClosed: boolean,
): Group[] {
  const rank = (task: Task) =>
    priorities.findIndex((priority) => priority === task.priority);
  const open = tasks
    .filter(isOpenTask)
    .toSorted(
      (a, b) =>
        a.due.localeCompare(b.due) ||
        rank(a) - rank(b) ||
        a.title.localeCompare(b.title),
    );
  const closed = tasks
    .filter((task) => !isOpenTask(task))
    .toSorted((a, b) => b.due.localeCompare(a.due));
  const groups =
    order === "priority"
      ? priorities.map((priority) => ({
          key: priority,
          name: priorityLabel(priority),
          items: open.filter((task) => task.priority === priority),
        }))
      : order === "project"
        ? [
            ...projects.map(({ id, name }) => ({
              key: id,
              name,
              project: id,
              items: open.filter((task) => task.project_id === id),
            })),
            {
              key: "none",
              name: t("Project not available"),
              items: open.filter(
                (task) => !projects.some(({ id }) => id === task.project_id),
              ),
            },
          ]
        : byDate(open, today);
  return [
    ...groups.map((group) => ({ ...group, total: group.items.length })),
    {
      key: "closed",
      name: t("Closed::tasks"),
      items: allClosed ? closed : closed.slice(0, closedShown),
      total: closed.length,
    },
  ].filter(({ total }) => total > 0);
}

const reasons: Record<number, Message> = {
  409: msg("it has changed meanwhile"),
  422: msg("this step isn’t allowed"),
  403: msg("it’s no longer available"),
  404: msg("it’s no longer available"),
};

/** Tasks of every project. Several can change state together. */
export function TaskList({
  tasks,
  order,
  picking,
  empty,
}: {
  tasks: Task[];
  order: Order;
  /** The circles choose tasks instead of completing them. */
  picking: boolean;
  empty: string;
}) {
  const { id, overview, projects, today, refresh } = useWorkspace();
  const { run, busy, problem } = useAction(refresh);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [report, setReport] = useState({
    done: "",
    failed: [] as string[],
    /** How the moved tasks were, to put them back. */
    before: [] as Task[],
  });
  const [moving, setMoving] = useState<Map<string, TaskStatus>>(new Map());
  const [allClosed, setAllClosed] = useState(false);
  const allowed = (task: Task, status: TaskStatus) =>
    taskTransitionAllowed(overview.taskWorkflow, task.status, status);

  const groups = groupTasks(tasks, order, today, overview.projects, allClosed);
  const shown = groups.flatMap(({ items }) => items);
  // A filter hides tasks from the choice as well as from the list.
  const chosen = picking ? shown.filter((task) => picked.has(task.id)) : [];

  /** Every task has its own request, so that one refusal stops no other. */
  async function move(targets: Task[], to: TaskStatus | "before") {
    setReport({ done: "", failed: [], before: [] });
    const target = (task: Task) => (to === "before" ? task.status : to);
    setMoving(new Map(targets.map((task) => [task.id, target(task)])));
    const saved = await run(async () => {
      const failed: { task: Task; code: number }[] = [];
      const before: Task[] = [];
      for (const task of targets) {
        try {
          const { version } = await request<{ version: number }>(
            `workspaces/${id}/tasks/${task.id}`,
            {
              method: "PATCH",
              body: JSON.stringify({
                status: target(task),
                version: task.version,
              }),
            },
          );
          before.push({ ...task, version });
        } catch (reason) {
          const code = reason instanceof ApiError ? reason.status : 0;
          if (code === 401) throw reason;
          failed.push({ task, code });
        }
      }
      return { failed, before };
    });
    setMoving(new Map());
    if (!saved) return;
    const { failed, before } = saved.value;
    const moved = before.length;
    const status = target(targets[0]);
    setReport({
      before: to === "before" ? [] : before,
      done: !moved
        ? ""
        : to === "before"
          ? t("Back as before.")
          : moved === 1
            ? t("One task moved to “{state}”.", {
                state: t(statusLabels[status]),
              })
            : t("{count} tasks moved to “{state}”.", {
                count: moved,
                state: t(statusLabels[status]),
              }),
      failed: failed.map(({ task, code }) =>
        t("“{title}” wasn’t moved: {reason}.", {
          title: task.title,
          reason: t(reasons[code] ?? msg("the request failed")),
        }),
      ),
    });
    // The refused ones stay chosen for another attempt.
    const again = new Set(failed.map(({ task }) => task.id));
    const targeted = new Set(targets.map((task) => task.id));
    setPicked(
      (current) =>
        new Set(
          [...current].filter((key) => again.has(key) || !targeted.has(key)),
        ),
    );
  }
  const pick = (keys: string[], on: boolean) =>
    setPicked((current) => {
      const next = new Set(current);
      for (const key of keys) {
        if (on) next.add(key);
        else next.delete(key);
      }
      return next;
    });

  return (
    <>
      <Problem>{problem}</Problem>
      {report.failed.length > 0 && (
        <div className="problem" role="alert">
          {report.failed.map((text) => (
            <p key={text}>{text}</p>
          ))}
        </div>
      )}
      {!shown.length && (
        <div className="empty">
          <AreaObject name="tasks" />
          <p>{empty}</p>
        </div>
      )}
      <div className="work-days">
        {groups.map(({ key, name, day, project: owner, items, total }) => (
          <section
            key={key}
            id={"tasks-" + key}
            aria-label={name}
            className="work-day"
            data-now={day === today || undefined}
            data-late={key === "late" || undefined}
          >
            <header>
              <h2>
                {day ? (
                  <>
                    <span className="visually-hidden">{name}</span>
                    <span aria-hidden="true" className="work-date">
                      <b>{dayNumber(day)}</b>
                      <span>
                        {day === today || day === addDays(today, 1)
                          ? name
                          : sentence(weekdayLabel(day))}
                        <small>{monthLabel(day)}</small>
                      </span>
                    </span>
                  </>
                ) : (
                  <span className="work-name">
                    {owner && projects.get(owner) && (
                      <ProjectSolid project={projects.get(owner)!} />
                    )}
                    {name} <small>{total}</small>
                  </span>
                )}
              </h2>
              {picking && (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={items.every((task) => picked.has(task.id))}
                    onChange={({ target }) =>
                      pick(
                        items.map((task) => task.id),
                        target.checked,
                      )
                    }
                  />
                  <span>
                    {t("Select all")}
                    <span className="visually-hidden">: {name}</span>
                  </span>
                </label>
              )}
            </header>
            <ul>
              {items.map((task) => (
                <TaskRow
                  key={task.id}
                  {...{ task, busy, picking }}
                  dated={!day}
                  placed={!owner}
                  status={moving.get(task.id) ?? task.status}
                  allowed={(status) => allowed(task, status)}
                  move={(status) => void move([task], status)}
                  picked={picked.has(task.id)}
                  pick={(on) => pick([task.id], on)}
                />
              ))}
              {total > items.length && (
                <li>
                  <button
                    type="button"
                    className="button"
                    onClick={() => setAllClosed(true)}
                  >
                    {t("Show all {total} closed tasks", { total })}
                  </button>
                </li>
              )}
            </ul>
          </section>
        ))}
      </div>
      <div role="status" className="work-report">
        {report.done && !chosen.length && (
          <div className="work-choice night">
            <p>{report.done}</p>
            {report.before.length > 0 && (
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() => void move(report.before, "before")}
              >
                {t("Undo")}
              </button>
            )}
            <button
              type="button"
              className="square"
              aria-label={t("Close")}
              onClick={() => setReport({ done: "", failed: [], before: [] })}
            >
              <Icon name="close" />
            </button>
          </div>
        )}
      </div>
      {chosen.length > 0 && (
        <div
          className="work-choice night"
          role="group"
          aria-label={t("Selected tasks")}
        >
          <p role="status">
            {/* What moved, while the refused ones wait for another attempt. */}
            {report.failed.length > 0 && report.done && (
              <span>{report.done} </span>
            )}
            {chosen.length === 1
              ? t("One selected")
              : t("{count} selected::tasks", { count: chosen.length })}
          </p>
          <label>
            <span className="visually-hidden">
              {t("Move the selected tasks to")}
            </span>
            <select
              className="filter"
              value=""
              disabled={busy}
              onChange={({ target }) =>
                void move(chosen, target.value as TaskStatus)
              }
            >
              <option value="" disabled>
                {t("Move to…")}
              </option>
              {statuses.map((status) => (
                <option
                  key={status}
                  value={status}
                  disabled={!chosen.every((task) => allowed(task, status))}
                >
                  {t(statusLabels[status])}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => setPicked(new Set())}
          >
            {t("Leave them")}
          </button>
        </div>
      )}
    </>
  );
}

/** One line: done or not, what it is, and only what stands out about it. */
function TaskRow({
  task,
  status,
  dated,
  placed,
  busy,
  picking,
  picked,
  pick,
  allowed,
  move,
}: {
  task: Task;
  /** Where it is, or where it is going. */
  status: TaskStatus;
  dated: boolean;
  placed: boolean;
  busy: boolean;
  picking: boolean;
  picked: boolean;
  pick: (on: boolean) => void;
  allowed: (status: TaskStatus) => boolean;
  move: (status: TaskStatus) => void;
}) {
  const { projects, today, open } = useWorkspace();
  const project = projects.get(task.project_id);
  const sheet = "task:" + task.id;
  const next = status === "done" ? "todo" : "done";
  const urgent = task.priority === "Urgente" || task.priority === "Alta";
  return (
    <li
      className="work-row"
      data-color={project?.color ?? "none"}
      data-closed={status === "done" || status === "cancelled" || undefined}
    >
      <label className="work-pick" data-picking={picking || undefined}>
        <input
          type="checkbox"
          aria-label={
            picking
              ? t("Select {title}", { title: task.title })
              : t("Complete {title}", { title: task.title })
          }
          checked={picking ? picked : status === "done"}
          disabled={!picking && (busy || !allowed(next))}
          onChange={({ target }) =>
            picking ? pick(target.checked) : move(next)
          }
        />
      </label>
      <button
        type="button"
        className="work-title"
        data-opens={sheet}
        onClick={() => open(sheet)}
      >
        <strong>{task.title}</strong>
        {(placed || task.milestone) && (
          <span className="with-solid">
            {placed && project && <ProjectSolid project={project} />}
            {[
              placed && (project?.name ?? t("Project not available")),
              task.milestone && t("milestone"),
            ]
              .filter(Boolean)
              .join(", ")}
          </span>
        )}
      </button>
      <span
        className="work-priority"
        data-priority={task.priority}
        data-plain={!urgent || undefined}
      >
        <span className="visually-hidden">{t("Priority")} </span>
        {priorityLabel(task.priority)}
      </span>
      {dated && (
        <time
          dateTime={task.due}
          title={fullDayLabel(task.due)}
          data-late={isLate(task, today) || undefined}
        >
          {task.due === today ? t("Today") : dayMonthLabel(task.due)}
        </time>
      )}
      <span className="work-state" data-status={status}>
        <select
          aria-label={t("Status of {title}", { title: task.title })}
          value={status}
          disabled={busy}
          onChange={({ target }) => move(target.value as TaskStatus)}
        >
          {statuses.map((name) => (
            <option
              key={name}
              value={name}
              disabled={name !== task.status && !allowed(name)}
            >
              {t(statusLabels[name])}
            </option>
          ))}
        </select>
      </span>
    </li>
  );
}
