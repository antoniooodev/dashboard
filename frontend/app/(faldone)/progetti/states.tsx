import { statusLabels } from "../../model";
import { sentence, shortDayLabel } from "../week";
import { useWorkspace } from "../workspace";
import type { ProjectTask } from "./project-view";
import { late } from "./schedule";

const doneShown = 10;

/** Tasks by state. A task changes state in its sheet. */
export function States({ tasks }: { tasks: ProjectTask[] }) {
  const { today, open } = useWorkspace();
  const pending = tasks.filter((task) => !late(task, today));
  const by = (...statuses: ProjectTask["status"][]) =>
    pending.filter(({ status }) => statuses.includes(status));
  const done = by("done").toReversed();
  const columns = [
    ["In ritardo", tasks.filter((task) => late(task, today)), "late"],
    ["Da fare", by("backlog", "todo"), "todo"],
    ["In corso", by("in_progress"), "active"],
    ["In revisione", by("in_review"), "active"],
    ["Fatte", done.slice(0, doneShown), "done"],
  ] as const;
  return (
    <div className="states">
      {columns.map(
        ([name, items, look]) =>
          // An empty column of late tasks is good news and needs no room.
          (look !== "late" || items.length > 0) && (
            <section key={name} aria-label={name}>
              <header className="list-head">
                <h2>
                  {name}{" "}
                  <span>{look === "done" ? done.length : items.length}</span>
                </h2>
              </header>
              <ul>
                {items.map((task) => (
                  <li key={task.id} data-color={task.color}>
                    <button
                      type="button"
                      className="state-card"
                      data-look={look}
                      data-opens={"task:" + task.id}
                      onClick={() => open("task:" + task.id)}
                    >
                      <strong>{task.title}</strong>
                      <span>
                        {sentence(shortDayLabel(task.due))}
                        {look === "late" && `, ${statusLabels[task.status]}`}
                        {task.assignee && `, ${task.assignee}`}
                        {task.place && `, ${task.place}`}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              {look === "done" && done.length > doneShown && (
                <p className="quiet">
                  E altre {done.length - doneShown} fatte prima.
                </p>
              )}
            </section>
          ),
      )}
    </div>
  );
}
