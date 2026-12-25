import { projectStatusLabels, type Project } from "../../model";
import { projectScreen, ScreenLink } from "../screen-link";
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

/** Every project as the spine of a folder, with closed ones at the end. */
export function ProjectList({ stale }: { stale: boolean }) {
  const { id, overview, refresh, open } = useWorkspace();
  const groups = [
    ["In corso", overview.projects.filter(({ status }) => !closed.has(status))],
    ["Chiusi", overview.projects.filter(({ status }) => closed.has(status))],
  ] as const;
  return (
    <div className="project-scroll">
      <header className="project-list-head">
        <h1>Progetti</h1>
        {overview.canCreateProject && (
          <button
            type="button"
            className="button primary"
            data-opens="project-new:"
            onClick={() => open("project-new:")}
          >
            Nuovo progetto
          </button>
        )}
      </header>
      {stale && <Stale retry={refresh} />}
      {!overview.projects.length && (
        <p className="project-wait">Non ci sono ancora progetti.</p>
      )}
      {groups.map(
        ([name, projects]) =>
          projects.length > 0 && (
            <section key={name} aria-label={name}>
              {name === "Chiusi" && <h2 className="project-group">{name}</h2>}
              <ul>
                {projects.map((project) => {
                  const progress = project.visible_progress ?? project;
                  return (
                    <li key={project.id} data-color={project.color}>
                      <ScreenLink
                        className="project-band"
                        href={projectScreen(id, project.id)}
                      >
                        <strong>{project.name}</strong>
                        <span>
                          {[projectCode(project), project.category]
                            .filter(Boolean)
                            .join(", ")}
                        </span>
                        <span>
                          {project.status !== "active"
                            ? projectStatusLabels[project.status]
                            : progress.total
                              ? `${progress.completed} attività fatte su ${progress.total}`
                              : "Nessuna attività"}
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
  );
}
