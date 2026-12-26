import { statusLabels } from "../../model";
import { t } from "../../text";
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
    [t("Overdue"), tasks.filter((task) => late(task, today)), "late"],
    [t("To do"), by("backlog", "todo"), "todo"],
    [t("In progress"), by("in_progress"), "active"],
    [t("In review"), by("in_review"), "active"],
    [t("Done::tasks"), done.slice(0, doneShown), "done"],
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
                        {look === "late" && `, ${t(statusLabels[task.status])}`}
                        {task.assignee && `, ${task.assignee}`}
                        {task.place && `, ${task.place}`}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              {look === "done" && done.length > doneShown && (
                <p className="quiet">
                  {t("And {count} more done earlier.", {
                    count: done.length - doneShown,
                  })}
                </p>
              )}
            </section>
          ),
      )}
    </div>
  );
}
