import { isOpenTask, type Task } from "../../model";
import { t } from "../../text";
import {
  addDays,
  dayNumber,
  fullDayLabel,
  isLate,
  weekdayLabel,
} from "../week";
import { useWorkspace } from "../workspace";

const days = 14;
const dots = 4;

/**
 * Two weeks at a glance: how much is due each day, with a dot in the color of
 * its project for each task. A day leads to its tasks, or starts the first one.
 */
export function DayStrip({
  tasks,
  create,
}: {
  tasks: Task[];
  create: (day: string) => void;
}) {
  const { projects, today } = useWorkspace();
  const open = tasks.filter(isOpenTask);
  const late = open.filter((task) => isLate(task, today)).length;
  const show = (group: string) => {
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const section = document.getElementById("tasks-" + group);
    section?.scrollIntoView({
      behavior: still ? "auto" : "smooth",
      block: "start",
    });
    section?.querySelector<HTMLElement>(".work-title")?.focus({
      preventScroll: true,
    });
  };
  return (
    <div
      className="day-strip"
      role="group"
      aria-label={t("The next two weeks")}
    >
      {late > 0 && (
        <button
          type="button"
          data-late
          aria-label={t("{count} overdue", { count: late })}
          onClick={() => show("late")}
        >
          <span>{t("Overdue")}</span>
          <b>{late}</b>
        </button>
      )}
      {Array.from({ length: days }, (_, index) => addDays(today, index)).map(
        (day) => {
          const due = open.filter((task) => task.due === day);
          return (
            <button
              key={day}
              type="button"
              data-now={day === today || undefined}
              data-free={!due.length || undefined}
              data-opens={due.length ? undefined : "task-new:"}
              aria-label={
                due.length
                  ? `${fullDayLabel(day)}: ${
                      due.length === 1
                        ? t("1 open")
                        : t("{count} open", { count: due.length })
                    }`
                  : t("New task for {day}", { day: fullDayLabel(day) })
              }
              onClick={() => (due.length ? show(day) : create(day))}
            >
              <span>{weekdayLabel(day)}</span>
              <b>{dayNumber(day)}</b>
              <i aria-hidden="true">
                {due.slice(0, dots).map((task) => (
                  <em
                    key={task.id}
                    data-color={projects.get(task.project_id)?.color ?? "none"}
                  />
                ))}
                {due.length > dots && <small>+{due.length - dots}</small>}
              </i>
            </button>
          );
        },
      )}
    </div>
  );
}
