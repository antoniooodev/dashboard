import { useRef, useState } from "react";
import {
  isOpenTask,
  projectStatusLabels,
  type Project,
  type Task,
} from "../../model";
import { t } from "../../text";
import { AreaObject, ProjectSolid, TurningSolid } from "../art";
import { Icon } from "../icons";
import { Ring } from "../ring";
import { ScreenHead } from "../screen-head";
import { projectScreen, ScreenLink } from "../screen-link";
import { useWorkspace } from "../workspace";
import {
  byUrgency,
  dueLabel,
  isClosed,
  openTasks,
  progressOf,
  shareOf,
  timeLeft,
} from "./portfolio";
import { Stale } from "./stale";
import { Timeline } from "./timeline";

/** Codes that the service generated identify nothing for a reader. */
export const projectCode = ({ code }: Pick<Project, "code">) =>
  /^PRJ-[0-9A-F]{32}$/.test(code) ? "" : code;

/** The project that needs attention first, then the others and the closed ones. */
export function ProjectList({ stale }: { stale: boolean }) {
  const { overview, refresh, open, today } = useWorkspace();
  const [view, setView] = useState<"cards" | "time">("cards");
  const running = byUrgency(overview);
  const over = overview.projects.filter(isClosed);
  const inside = new Set(running.map(({ id }) => id));
  const tasks = overview.tasks.filter(
    (task) => inside.has(task.project_id) && isOpenTask(task),
  );
  const done = running.reduce(
    (sum, project) => sum + progressOf(project).completed,
    0,
  );
  const left = running.reduce((sum, project) => {
    const { total, completed } = progressOf(project);
    return sum + total - completed;
  }, 0);
  const late = tasks.filter(({ due }) => due < today).length;
  const [first, ...others] = running;
  return (
    <>
      <ScreenHead
        object="projects"
        title={t("Projects")}
        summary={t("{count} in progress", { count: running.length })}
      >
        {running.length > 1 && (
          <div
            className="choices track"
            role="group"
            aria-label={t("View::noun")}
          >
            <button
              type="button"
              aria-pressed={view === "cards"}
              onClick={() => setView("cards")}
            >
              {t("Cards")}
            </button>
            <button
              type="button"
              aria-pressed={view === "time"}
              onClick={() => setView("time")}
            >
              {t("Over time")}
            </button>
          </div>
        )}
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
        {view === "time" && running.length > 1 ? (
          <Timeline projects={running} />
        ) : (
          first && (
            <>
              <Focus project={first} />
              {overview.modules.tasks && (
                <dl className="tally" aria-label={t("All projects")}>
                  {[
                    [left, t("tasks still open")],
                    [late, t("of yours are late"), late > 0],
                    [done, t("tasks done")],
                  ].map(([figure, words, alarm]) => (
                    <div key={String(words)} data-alarm={alarm || undefined}>
                      <dt>{words}</dt>
                      <dd>{figure}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {others.length > 0 && (
                <ul className="portfolio" aria-label={t("In progress")}>
                  {others.map((project) => (
                    <li key={project.id} data-color={project.color}>
                      <Card project={project} />
                    </li>
                  ))}
                </ul>
              )}
            </>
          )
        )}
        {over.length > 0 && (
          <section className="closed-projects">
            <h2>{t("Closed::projects")}</h2>
            <ul>
              {over.map((project) => (
                <li key={project.id} data-color={project.color}>
                  <Closed project={project} />
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </>
  );
}

const about = (project: Project) =>
  [
    projectCode(project),
    project.category,
    project.status !== "active" && t(projectStatusLabels[project.status]),
  ]
    .filter(Boolean)
    .join(" · ");

function Due({ task }: { task: Task }) {
  const { today } = useWorkspace();
  return (
    <span className="due" data-late={task.due < today || undefined}>
      {dueLabel(task, today)}
    </span>
  );
}

/** The project to look at first, with its next steps at hand. */
function Focus({ project }: { project: Project }) {
  const { id, overview, open, today } = useWorkspace();
  const stage = useRef<HTMLElement>(null);
  const { total, completed } = progressOf(project);
  const next = openTasks(overview, project.id).slice(0, 3);
  const time = timeLeft(project, today);
  return (
    <section
      className="focus"
      data-color={project.color}
      ref={stage}
      aria-label={t("First in line")}
    >
      <div className="focus-name">
        <p>{about(project)}</p>
        <h2>
          <ScreenLink href={projectScreen(id, project.id)}>
            {project.name}
          </ScreenLink>
        </h2>
        <div className="focus-facts">
          {total > 0 && (
            <p>
              <strong>
                {t("{share}%", { share: Math.round(shareOf(project) * 100) })}
              </strong>
              <span>
                {t("{completed} of {total} tasks done", { completed, total })}
              </span>
            </p>
          )}
          {time && (
            <p>
              <strong>{time.figure}</strong>
              <span>{time.words}</span>
            </p>
          )}
        </div>
      </div>
      <TurningSolid project={project} stage={stage} />
      {next.length > 0 && (
        <div className="focus-next">
          <h3>{t("Next steps")}</h3>
          <ul>
            {next.map((task) => (
              <li key={task.id}>
                <button
                  type="button"
                  data-opens={"task:" + task.id}
                  onClick={() => open("task:" + task.id)}
                >
                  <strong>{task.title}</strong>
                  <Due task={task} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function Card({ project }: { project: Project }) {
  const { id, overview, today } = useWorkspace();
  const { total, completed } = progressOf(project);
  const [task] = openTasks(overview, project.id);
  const time = timeLeft(project, today);
  const share = shareOf(project);
  return (
    <ScreenLink className="folio" href={projectScreen(id, project.id)}>
      <span className="folio-cover">
        <ProjectSolid project={project} large />
      </span>
      <span className="folio-text">
        <span className="folio-name">
          <strong>{project.name}</strong>
          <span>{about(project)}</span>
        </span>
        {total > 0 && (
          <Ring share={share}>
            {Math.round(share * 100)}
            <span className="visually-hidden">
              {t("{completed} of {total} tasks done", { completed, total })}
            </span>
          </Ring>
        )}
        <span className="folio-next">
          {task ? (
            <>
              <Due task={task} />
              <span>{task.title}</span>
            </>
          ) : (
            <span>
              {time
                ? `${time.figure} ${time.words}`
                : total
                  ? t("All done")
                  : t("No tasks")}
            </span>
          )}
        </span>
      </span>
    </ScreenLink>
  );
}

function Closed({ project }: { project: Project }) {
  const { id } = useWorkspace();
  return (
    <ScreenLink className="closed" href={projectScreen(id, project.id)}>
      <ProjectSolid project={project} />
      <span>
        <strong>{project.name}</strong>
        <span>{t(projectStatusLabels[project.status])}</span>
      </span>
    </ScreenLink>
  );
}
