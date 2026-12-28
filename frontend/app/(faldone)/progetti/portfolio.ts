import {
  isOpenTask,
  type Overview,
  type Project,
  type Task,
} from "../../model";
import { t } from "../../text";
import { shortDayLabel } from "../week";

const closed = new Set<Project["status"]>([
  "completed",
  "cancelled",
  "archived",
]);
export const isClosed = ({ status }: Project) => closed.has(status);

export const progressOf = (project: Project) =>
  project.visible_progress ?? project;
export const shareOf = (project: Project) => {
  const { total, completed } = progressOf(project);
  return total ? completed / total : 0;
};

/** The open tasks of a project, those due first at the top. */
export const openTasks = ({ tasks }: Overview, project: string) =>
  tasks
    .filter((task) => task.project_id === project && isOpenTask(task))
    .sort((first, second) => first.due.localeCompare(second.due));

/** Running projects, the one that needs attention first at the top. */
export function byUrgency(overview: Overview) {
  const day = (project: Project) =>
    [project.ends_on, openTasks(overview, project.id)[0]?.due]
      .filter((value) => value != null)
      .sort()[0] ?? "9999";
  return overview.projects
    .filter((project) => !isClosed(project))
    .map((project) => [day(project), project] as const)
    .sort(
      ([first, one], [second, two]) =>
        Number(one.status !== "active") - Number(two.status !== "active") ||
        first.localeCompare(second),
    )
    .map(([, project]) => project);
}

export const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/** How long a project still has, in the words of a figure. */
export function timeLeft({ ends_on }: Project, today: string) {
  if (!ends_on) return null;
  const days = daysBetween(today, ends_on);
  if (days < 0)
    return {
      figure: String(-days),
      words: days === -1 ? t("day over its end") : t("days over its end"),
      late: true,
    };
  if (days === 0)
    return { figure: t("Today"), words: t("is its last day"), late: false };
  return {
    figure: String(days),
    words: days === 1 ? t("day to its end") : t("days to its end"),
    late: false,
  };
}

export const dueLabel = ({ due }: Task, today: string) =>
  due === today ? t("Today") : shortDayLabel(due);
