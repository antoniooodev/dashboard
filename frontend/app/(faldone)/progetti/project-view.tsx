import { useRef } from "react";
import {
  projectStatusLabels,
  type Project,
  type ProjectDetails,
  type TaskStatus,
} from "../../model";
import { lowered, msg, t } from "../../text";
import { TurningSolid } from "../art";
import { Icon } from "../icons";
import { ScreenLink } from "../screen-link";
import { fullDayLabel } from "../week";
import { useKept, useWorkspace } from "../workspace";
import { Contents, type ProjectOverview } from "./contents";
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

  return (
    <div className="project-scroll">
      <header ref={stage} className="project-head">
        <button type="button" className="button project-back" onClick={back}>
          <Icon name="back" size={16} />
          {t("All projects")}
        </button>
        <h1>{project.name}</h1>
        <p>
          {[
            projectCode(project),
            lowered(t(projectStatusLabels[project.status])),
            facts && period(facts),
          ]
            .filter(Boolean)
            .join(", ")
            .replace(/^\p{L}/u, (letter) => letter.toUpperCase())}
        </p>
        {facts && (
          <p>
            {facts.lead_name
              ? t("Led by {name}.", { name: facts.lead_name })
              : t("No lead.")}
            {facts.workspace_team &&
              " " + t("Team {name}.", { name: facts.workspace_team.name })}
          </p>
        )}
        <TurningSolid project={project} stage={stage} />
      </header>
      <div className="project-summary">
        {hasTasks && progress.total > 0 && (
          <div className="total">
            <p>
              <strong>{progress.completed}</strong>{" "}
              <span>
                {t("of {total} tasks done", { total: progress.total })}
              </span>
            </p>
            <span className="bar" aria-hidden="true">
              <span
                style={{
                  width: (progress.completed / progress.total) * 100 + "%",
                }}
              />
            </span>
          </div>
        )}
        <div className="actions">
          {facts?.can_edit && (
            <SheetButton sheet="project-edit:">{t("Edit")}</SheetButton>
          )}
          {project.can_manage && (
            <SheetButton sheet="project-people:">{t("People")}</SheetButton>
          )}
          <SheetButton sheet="project-plan:">{t("Plan")}</SheetButton>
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
      {facts?.description && (
        <p className="project-description">{facts.description}</p>
      )}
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
