import { useState } from "react";
import {
  ApiError,
  isOpenTask,
  priorities,
  request,
  statusLabels,
  taskTransitionAllowed,
  type Task,
  type TaskStatus,
} from "../../model";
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
    ["In ritardo", open.filter((task) => isLate(task, today))],
    ["Oggi", open.filter(({ due }) => due === today)],
    [
      "Questa settimana",
      open.filter(({ due }) => due > today && due <= sunday),
    ],
    ["Più avanti", open.filter(({ due }) => due > today && due > sunday)],
    ["Chiuse", closed],
  ] as [string, Task[]][];
}

const reasons: Record<number, string> = {
  409: "nel frattempo è cambiata",
  422: "il passaggio non è permesso",
  403: "non è più disponibile",
  404: "non è più disponibile",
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
    ([name, items]) =>
      [
        name,
        name === "Chiuse" && !allClosed ? items.slice(0, closedShown) : items,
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
          ? `Un’attività spostata in “${statusLabels[status]}”.`
          : `${moved} attività spostate in “${statusLabels[status]}”.`,
      failed: failed.map(
        ({ task, code }) =>
          `“${task.title}” non è stata spostata: ${reasons[code] ?? "la richiesta non è riuscita"}.`,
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
                    Scegli tutte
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
                          aria-label={"Scegli " + task.title}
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
                          {project?.name ?? "Progetto non disponibile"}
                          {task.milestone && ", traguardo"}
                        </span>
                      </button>
                      <span
                        className="work-priority"
                        data-priority={task.priority}
                      >
                        <span className="visually-hidden">Priorità </span>
                        {task.priority}
                      </span>
                      <time
                        dateTime={task.due}
                        title={fullDayLabel(task.due)}
                        data-late={isLate(task, today) || undefined}
                      >
                        {task.due === today ? "Oggi" : dayMonthLabel(task.due)}
                      </time>
                      <select
                        className="filter"
                        aria-label={"Stato di " + task.title}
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
                            {statusLabels[status]}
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
                  Mostra tutte le {total} chiuse
                </button>
              )}
            </section>
          ),
      )}
      {chosen.length > 0 && (
        <div
          className="work-choice night"
          role="group"
          aria-label="Attività scelte"
        >
          <p role="status">
            {chosen.length === 1 ? "Una scelta" : `${chosen.length} scelte`}
          </p>
          <label>
            <span className="visually-hidden">
              Sposta le attività scelte in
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
                Sposta in…
              </option>
              {statuses.map((status) => (
                <option
                  key={status}
                  value={status}
                  disabled={!chosen.every((task) => allowed(task, status))}
                >
                  {statusLabels[status]}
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
            Lascia stare
          </button>
        </div>
      )}
    </>
  );
}
