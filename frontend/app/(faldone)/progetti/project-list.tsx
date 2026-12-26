import { isOpenTask, projectStatusLabels, type Project } from "../../model";
import { t } from "../../text";
import { AreaObject, ProjectSolid } from "../art";
import { Icon } from "../icons";
import { ScreenHead } from "../screen-head";
import { projectScreen, ScreenLink } from "../screen-link";
import { dayInSentence } from "../week";
import { useWorkspace } from "../workspace";
import { Stale } from "./stale";

/** Codes that the service generated identify nothing for a reader. */
export const projectCode = ({ code }: Pick<Project, "code">) =>
  /^PRJ-[0-9A-F]{32}$/.test(code) ? "" : code;

const closed = new Set<Project["status"]>([
  "completed",
  "cancelled",
  "archived",
]);

/** Every project as a card with its solid, and closed ones at the end. */
export function ProjectList({ stale }: { stale: boolean }) {
  const { id, overview, refresh, open, today } = useWorkspace();
  const running = overview.projects.filter(({ status }) => !closed.has(status));
  const groups = [
    ["running", t("In progress"), running],
    [
      "closed",
      t("Closed::projects"),
      overview.projects.filter(({ status }) => closed.has(status)),
    ],
  ] as const;
  const left = running.reduce((sum, project) => {
    const { total, completed } = project.visible_progress ?? project;
    return sum + total - completed;
  }, 0);
  const next = (project: string) =>
    overview.tasks
      .filter((task) => task.project_id === project && isOpenTask(task))
      .toSorted((a, b) => a.due.localeCompare(b.due))
      .at(0);
  return (
    <>
      <ScreenHead
        object="projects"
        title={t("Projects")}
        summary={[
          t("{count} in progress", { count: running.length }),
          overview.modules.tasks &&
            (left === 1
              ? t("one task still open")
              : t("{count} tasks still open", { count: left })),
        ]
          .filter(Boolean)
          .join(", ")}
      >
        {overview.canCreateProject && (
          <button
            type="button"
            className="button primary"
            data-opens="project-new:"
            onClick={() => open("project-new:")}
          >
            <Icon name="plus" size={18} />
            {t("New project")}
          </button>
        )}
      </ScreenHead>
      <div className="screen-body">
        {stale && <Stale retry={refresh} />}
        {!overview.projects.length && (
          <div className="empty">
            <AreaObject name="projects" />
            <p>{t("There are no projects yet.")}</p>
          </div>
        )}
        {groups.map(
          ([group, name, projects]) =>
            projects.length > 0 && (
              <section key={name} aria-label={name}>
                {group === "closed" && (
                  <header className="list-head">
                    <h2>{name}</h2>
                  </header>
                )}
                <ul
                  className="gallery"
                  data-quiet={group === "closed" || undefined}
                >
                  {projects.map((project) => {
                    const progress = project.visible_progress ?? project;
                    const task =
                      project.status === "active"
                        ? next(project.id)
                        : undefined;
                    return (
                      <li key={project.id} data-color={project.color}>
                        <ScreenLink
                          className="project-card"
                          href={projectScreen(id, project.id)}
                        >
                          <span>
                            <strong>{project.name}</strong>
                            <span>
                              {[projectCode(project), project.category]
                                .filter(Boolean)
                                .join(", ")}
                            </span>
                          </span>
                          <ProjectSolid project={project} large />
                          <span>
                            {task && (
                              <span className="project-next">
                                {task.due < today
                                  ? t("Overdue since")
                                  : t("By::due")}{" "}
                                {dayInSentence(task.due, today)}: {task.title}
                              </span>
                            )}
                            {progress.total > 0 && (
                              <span className="bar" aria-hidden="true">
                                <span
                                  style={{
                                    width:
                                      (progress.completed / progress.total) *
                                        100 +
                                      "%",
                                  }}
                                />
                              </span>
                            )}
                            <span>
                              {project.status !== "active"
                                ? t(projectStatusLabels[project.status])
                                : progress.total
                                  ? t("{completed} of {total} tasks done", {
                                      completed: progress.completed,
                                      total: progress.total,
                                    })
                                  : t("No tasks")}
                            </span>
                          </span>
                        </ScreenLink>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ),
        )}
      </div>
    </>
  );
}
