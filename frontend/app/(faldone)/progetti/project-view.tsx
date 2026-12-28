import { useRef } from "react";
import {
  projectStatusLabels,
  type Project,
  type ProjectDetails,
  type TaskStatus,
} from "../../model";
import { msg, t } from "../../text";
import { TurningSolid } from "../art";
import { Icon } from "../icons";
import { ScreenLink } from "../screen-link";
import { fullDayLabel, sentence } from "../week";
import { useKept, useWorkspace } from "../workspace";
import { Face } from "../person";
import { Ring } from "../ring";
import { Contents, type ProjectOverview } from "./contents";
import { daysBetween, dueLabel, openTasks, timeLeft } from "./portfolio";
import { projectCode } from "./project-list";
import { Schedule } from "./schedule";
import { Stale } from "./stale";
import { States } from "./states";
import { Story } from "./story";

const views = {
  story: msg("All in order"),
  time: msg("Over time"),
  state: msg("By state"),
} as const;
export type View = keyof typeof views;
export const isView = (value: string | null): value is View =>
  value !== null && Object.hasOwn(views, value);

export interface ProjectTask {
  id: string;
  title: string;
  starts_on: string | null;
  due: string;
  milestone: boolean;
  assignee: string | null;
  own: boolean;
  status: TaskStatus;
  /** Set where tasks of several projects share one view. */
  color?: string;
  place?: string;
}

function period({ starts_on: from, ends_on: to }: ProjectDetails) {
  if (from && to)
    return t("from {from} to {to}", {
      from: fullDayLabel(from),
      to: fullDayLabel(to),
    });
  if (from) return t("from {day} on", { day: fullDayLabel(from) });
  return to ? t("until {day}", { day: fullDayLabel(to) }) : "";
}

function SheetButton({
  sheet,
  children,
}: {
  sheet: string;
  children: React.ReactNode;
}) {
  const { open } = useWorkspace();
  return (
    <button
      type="button"
      className="button"
      data-opens={sheet}
      onClick={() => open(sheet)}
    >
      {children}
    </button>
  );
}

export function ProjectView({
  project,
  view: wanted,
  choose,
  back,
  stale,
}: {
  project: Project;
  view: View;
  choose: (view: View) => void;
  back: () => void;
  stale: boolean;
}) {
  const {
    id: workspace,
    overview,
    revision,
    refresh,
    today,
    open,
  } = useWorkspace();
  const stage = useRef<HTMLElement>(null);
  const base = `workspaces/${workspace}/projects/${project.id}`;
  const details = useKept<ProjectDetails>(base + "/details", revision);
  const contents = useKept<ProjectOverview>(base + "/overview", revision);
  const hasTasks = overview.modules.tasks;
  // Only the story makes sense without the tasks module.
  const view = hasTasks ? wanted : "story";
  const tasks = useKept<{ total: number; items: ProjectTask[] }>(
    view === "story" ? null : base + "/tasks",
    revision,
  );
  const progress = contents.data?.progress ??
    project.visible_progress ?? { completed: 0, total: 0 };
  const facts = details.data;
  const sheet = `new:${project.id}/${today}`;

  const next = openTasks(overview, project.id);
  const time = timeLeft({ ...project, ...facts }, today);
  const share = progress.total ? progress.completed / progress.total : 0;
  const from = facts?.starts_on;
  const elapsed =
    from && facts.ends_on && facts.ends_on > from
      ? daysBetween(from, today) / daysBetween(from, facts.ends_on)
      : null;

  return (
    <div className="project-scroll" data-color={project.color}>
      <header ref={stage} className="project-head">
        <div className="project-bar">
          <button type="button" className="button project-back" onClick={back}>
            <Icon name="back" size={16} />
            {t("All projects")}
          </button>
          <div className="actions">
            {hasTasks && (
              <ScreenLink
                className="button"
                href={
                  "/numeri?" +
                  new URLSearchParams({ w: workspace, project: project.id })
                }
              >
                {t("Numbers")}
              </ScreenLink>
            )}
            {facts?.can_edit && (
              <SheetButton sheet="project-edit:">{t("Edit")}</SheetButton>
            )}
            {hasTasks && (
              <button
                type="button"
                className="button primary"
                data-opens={sheet}
                onClick={() => open(sheet)}
              >
                <Icon name="plus" size={18} />
                {t("Add")}
              </button>
            )}
          </div>
        </div>
        <div className="project-title">
          <p>
            <span className="project-state" data-state={project.status}>
              {t(projectStatusLabels[project.status])}
            </span>
            {[projectCode(project), project.category]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <h1>{project.name}</h1>
          {facts?.description && (
            <p className="project-description">{facts.description}</p>
          )}
        </div>
        <TurningSolid project={project} stage={stage} />
      </header>
      <div className="project-tiles">
        {hasTasks && (
          <section className="tile-box" aria-label={t("Progress")}>
            <h2>{t("Progress")}</h2>
            <div className="tile-ring">
              <Ring share={share}>
                {t("{share}%", { share: Math.round(share * 100) })}
              </Ring>
              <p>
                {progress.total
                  ? t("{completed} of {total} tasks done", progress)
                  : t("No tasks")}
              </p>
            </div>
          </section>
        )}
        <section className="tile-box" aria-label={t("Time")}>
          <h2>{t("Time")}</h2>
          <p className="tile-figure" data-late={time?.late || undefined}>
            {time ? (
              <>
                <strong>{time.figure}</strong> {time.words}
              </>
            ) : (
              t("No end date.")
            )}
          </p>
          {elapsed !== null && (
            <span className="bar" aria-hidden="true">
              <span
                style={{ width: Math.min(1, Math.max(0, elapsed)) * 100 + "%" }}
              />
            </span>
          )}
          <p className="quiet">{facts && sentence(period(facts))}</p>
          <SheetButton sheet="project-plan:">{t("Plan")}</SheetButton>
        </section>
        {hasTasks && (
          <section className="tile-box" aria-label={t("Next steps")}>
            <h2>{t("Next steps")}</h2>
            {next.length ? (
              <ul className="tile-steps">
                {next.slice(0, 3).map((task) => (
                  <li key={task.id}>
                    <button
                      type="button"
                      data-opens={"task:" + task.id}
                      onClick={() => open("task:" + task.id)}
                    >
                      <strong>{task.title}</strong>
                      <span
                        className="due"
                        data-late={task.due < today || undefined}
                      >
                        {dueLabel(task, today)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="quiet">{t("Nothing is open here for you.")}</p>
            )}
          </section>
        )}
        <section className="tile-box" aria-label={t("Who works on it")}>
          <h2>{t("Who works on it")}</h2>
          {facts?.lead_name ? (
            <p className="tile-person">
              <Face person={{ name: facts.lead_name }} workspace={workspace} />
              <span>
                <strong>{facts.lead_name}</strong>
                <span>{t("Lead")}</span>
              </span>
            </p>
          ) : (
            facts && <p>{t("No lead.")}</p>
          )}
          {facts?.workspace_team && (
            <p className="quiet">
              {t("Team {name}.", { name: facts.workspace_team.name })}
            </p>
          )}
          {project.can_manage && (
            <SheetButton sheet="project-people:">{t("People")}</SheetButton>
          )}
        </section>
      </div>
      <div className="project-body">
        <section aria-label={t(views[view])}>
          {hasTasks && (
            <div
              className="choices track"
              role="group"
              aria-label={t("View::noun")}
            >
              {Object.entries(views).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={view === key}
                  onClick={() => choose(key as View)}
                >
                  {t(label)}
                </button>
              ))}
            </div>
          )}
          {stale && <Stale retry={refresh} />}
          {view === "story" ? (
            <Story base={base} />
          ) : tasks.data ? (
            <>
              {tasks.error !== undefined && <Stale retry={tasks.retry} />}
              {tasks.data.total > tasks.data.items.length && (
                <p className="quiet">
                  {t(
                    "You see {count} of {total} tasks: the oldest done ones are missing.",
                    { count: tasks.data.items.length, total: tasks.data.total },
                  )}
                </p>
              )}
              {view === "time" ? (
                <Schedule tasks={tasks.data.items} />
              ) : (
                <States tasks={tasks.data.items} />
              )}
            </>
          ) : tasks.error === undefined ? (
            <p role="status" className="loading">
              {t("Loading tasks…")}
            </p>
          ) : (
            <p className="problem" role="alert">
              {t("Couldn’t load the tasks.")}{" "}
              <button type="button" className="link" onClick={tasks.retry}>
                {t("Try again")}
              </button>
            </p>
          )}
        </section>
        <Contents project={project.id} contents={contents} />
      </div>
    </div>
  );
}
