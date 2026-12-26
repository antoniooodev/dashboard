import { isOpenTask, projectStatusLabels, type Project } from "../../model";
import { AreaObject, ProjectSolid } from "../art";
import { Icon } from "../icons";
import { ScreenHead } from "../screen-head";
import { projectScreen, ScreenLink } from "../screen-link";
import { nearDayLabel } from "../week";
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
    ["In corso", running],
    ["Chiusi", overview.projects.filter(({ status }) => closed.has(status))],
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
        title="Progetti"
        summary={
          `${running.length} in corso` +
          (overview.modules.tasks
            ? left === 1
              ? ", un’attività ancora aperta"
              : `, ${left} attività ancora aperte`
            : "")
        }
      >
        {overview.canCreateProject && (
          <button
            type="button"
            className="button primary"
            data-opens="project-new:"
            onClick={() => open("project-new:")}
          >
            <Icon name="plus" size={18} />
            Nuovo progetto
          </button>
        )}
      </ScreenHead>
      <div className="screen-body">
        {stale && <Stale retry={refresh} />}
        {!overview.projects.length && (
          <div className="empty">
            <AreaObject name="projects" />
            <p>Non ci sono ancora progetti.</p>
          </div>
        )}
        {groups.map(
          ([name, projects]) =>
            projects.length > 0 && (
              <section key={name} aria-label={name}>
                {name === "Chiusi" && (
                  <header className="list-head">
                    <h2>{name}</h2>
                  </header>
                )}
                <ul
                  className="gallery"
                  data-quiet={name === "Chiusi" || undefined}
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
                                {task.due < today ? "In ritardo da" : "Entro"}{" "}
                                {nearDayLabel(task.due, today).toLowerCase()}:{" "}
                                {task.title}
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
                                ? projectStatusLabels[project.status]
                                : progress.total
                                  ? `${progress.completed} attività fatte su ${progress.total}`
                                  : "Nessuna attività"}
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
