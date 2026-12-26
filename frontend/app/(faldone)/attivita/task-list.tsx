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
import { type Message, msg, t } from "../../text";
import { AreaObject, ProjectSolid } from "../art";
import { Problem } from "../sheet";
import {
  addDays,
  dayMonthLabel,
  fullDayLabel,
  isLate,
  mondayOf,
} from "../week";
import { useAction, useWorkspace } from "../workspace";

const statuses = Object.keys(statusLabels) as TaskStatus[];
const closedShown = 50;

/** Open tasks by urgency, then the closed ones from the most recent day. */
function groupTasks(tasks: Task[], today: string) {
  const sunday = addDays(mondayOf(today), 6);
  const rank = (task: Task) =>
    priorities.findIndex((priority) => priority === task.priority);
  const open = tasks
    .filter(isOpenTask)
    .toSorted((a, b) => a.due.localeCompare(b.due) || rank(a) - rank(b));
  const closed = tasks
    .filter((task) => !isOpenTask(task))
    .toSorted((a, b) => b.due.localeCompare(a.due));
  return [
    ["late", t("Overdue"), open.filter((task) => isLate(task, today))],
    ["today", t("Today"), open.filter(({ due }) => due === today)],
    [
      "week",
      t("This week"),
      open.filter(({ due }) => due > today && due <= sunday),
    ],
    [
      "later",
      t("Later"),
      open.filter(({ due }) => due > today && due > sunday),
    ],
    ["closed", t("Closed::tasks"), closed],
  ] as [string, string, Task[]][];
}

const reasons: Record<number, Message> = {
  409: msg("it has changed meanwhile"),
  422: msg("this step isn’t allowed"),
  403: msg("it’s no longer available"),
  404: msg("it’s no longer available"),
};

/** Tasks of every project. Several can change state together. */
export function TaskList({ tasks, empty }: { tasks: Task[]; empty: string }) {
  const { id, overview, projects, today, open, refresh } = useWorkspace();
  const { run, busy, problem } = useAction(refresh);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [report, setReport] = useState({ done: "", failed: [] as string[] });
  const [allClosed, setAllClosed] = useState(false);
  const allowed = (task: Task, status: TaskStatus) =>
    taskTransitionAllowed(overview.taskWorkflow, task.status, status);

  const groups = groupTasks(tasks, today).map(
    ([group, name, items]) =>
      [
        name,
        group === "closed" && !allClosed ? items.slice(0, closedShown) : items,
        items.length,
      ] as const,
  );
  const shown = groups.flatMap(([, items]) => items);
  // A filter hides tasks from the choice as well as from the list.
  const chosen = shown.filter((task) => picked.has(task.id));

  /** Every task has its own request, so that one refusal stops no other. */
  async function move(targets: Task[], status: TaskStatus) {
    setReport({ done: "", failed: [] });
    const saved = await run(async () => {
      const failed: { task: Task; code: number }[] = [];
      for (const task of targets) {
        try {
          await request(`workspaces/${id}/tasks/${task.id}`, {
            method: "PATCH",
            body: JSON.stringify({ status, version: task.version }),
          });
        } catch (reason) {
          const code = reason instanceof ApiError ? reason.status : 0;
          if (code === 401) throw reason;
          failed.push({ task, code });
        }
      }
      return failed;
    });
    if (!saved) return;
    const failed = saved.value;
    const moved = targets.length - failed.length;
    setReport({
      done: !moved
        ? ""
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
      <div role="status">{report.done && <p>{report.done}</p>}</div>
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
      {groups.map(
        ([name, items, total]) =>
          items.length > 0 && (
            <section key={name} aria-label={name}>
              <header className="list-head">
                <h2>
                  {name} <span>{total}</span>
                </h2>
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
              </header>
              <ul>
                {items.map((task) => {
                  const project = projects.get(task.project_id);
                  const sheet = "task:" + task.id;
                  return (
                    <li
                      key={task.id}
                      className="work-row"
                      data-color={project?.color ?? "none"}
                      data-closed={!isOpenTask(task) || undefined}
                    >
                      <label className="work-pick">
                        <input
                          type="checkbox"
                          aria-label={t("Select {title}", {
                            title: task.title,
                          })}
                          checked={picked.has(task.id)}
                          onChange={({ target }) =>
                            pick([task.id], target.checked)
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
                        <span className="with-solid">
                          {project && <ProjectSolid project={project} />}
                          {project?.name ?? t("Project not available")}
                          {task.milestone && ", " + t("milestone")}
                        </span>
                      </button>
                      <span
                        className="work-priority"
                        data-priority={task.priority}
                      >
                        <span className="visually-hidden">
                          {t("Priority")}{" "}
                        </span>
                        {priorityLabel(task.priority)}
                      </span>
                      <time
                        dateTime={task.due}
                        title={fullDayLabel(task.due)}
                        data-late={isLate(task, today) || undefined}
                      >
                        {task.due === today
                          ? t("Today")
                          : dayMonthLabel(task.due)}
                      </time>
                      <select
                        className="filter"
                        aria-label={t("Status of {title}", {
                          title: task.title,
                        })}
                        value={task.status}
                        disabled={busy}
                        onChange={({ target }) =>
                          void move([task], target.value as TaskStatus)
                        }
                      >
                        {statuses.map((status) => (
                          <option
                            key={status}
                            value={status}
                            disabled={
                              status !== task.status && !allowed(task, status)
                            }
                          >
                            {t(statusLabels[status])}
                          </option>
                        ))}
                      </select>
                    </li>
                  );
                })}
              </ul>
              {total > items.length && (
                <button
                  type="button"
                  className="button"
                  onClick={() => setAllClosed(true)}
                >
                  {t("Show all {total} closed tasks", { total })}
                </button>
              )}
            </section>
          ),
      )}
      {chosen.length > 0 && (
        <div
          className="work-choice night"
          role="group"
          aria-label={t("Selected tasks")}
        >
          <p role="status">
            {chosen.length === 1
              ? t("One selected")
              : t("{count} selected", { count: chosen.length })}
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
