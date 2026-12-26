import { useRef } from "react";
import {
  projectStatusLabels,
  type Project,
  type ProjectDetails,
  type TaskStatus,
} from "../../model";
import { TurningSolid } from "../art";
import { Icon } from "../icons";
import { ScreenLink } from "../screen-link";
import { fullDayLabel } from "../week";
import { useResource, useWorkspace } from "../workspace";
import { Contents, type ProjectOverview } from "./contents";
import { projectCode } from "./project-list";
import { Schedule } from "./schedule";
import { Stale } from "./stale";
import { States } from "./states";
import { Story } from "./story";

const views = {
  story: "Tutto in ordine",
  time: "Nel tempo",
  state: "Per stato",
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
  if (from && to) return `dal ${fullDayLabel(from)} al ${fullDayLabel(to)}`;
  if (from) return "dal " + fullDayLabel(from);
  return to ? "fino al " + fullDayLabel(to) : "";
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
  const details = useResource<ProjectDetails>(base + "/details", revision);
  const contents = useResource<ProjectOverview>(base + "/overview", revision);
  const hasTasks = overview.modules.tasks;
  // Only the story makes sense without the tasks module.
  const view = hasTasks ? wanted : "story";
  const tasks = useResource<{ total: number; items: ProjectTask[] }>(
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
          Tutti i progetti
        </button>
        <h1>{project.name}</h1>
        <p>
          {[
            projectCode(project),
            projectStatusLabels[project.status].toLowerCase(),
            facts && period(facts),
          ]
            .filter(Boolean)
            .join(", ")
            .replace(/^\p{L}/u, (letter) => letter.toUpperCase())}
        </p>
        {facts && (
          <p>
            {facts.lead_name
              ? `Responsabile ${facts.lead_name}.`
              : "Senza responsabile."}
            {facts.workspace_team && ` Team ${facts.workspace_team.name}.`}
          </p>
        )}
        <TurningSolid project={project} stage={stage} />
      </header>
      <div className="project-summary">
        {hasTasks && progress.total > 0 && (
          <div className="total">
            <p>
              <strong>{progress.completed}</strong>{" "}
              <span>attività fatte su {progress.total}</span>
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
            <SheetButton sheet="project-edit:">Modifica</SheetButton>
          )}
          {project.can_manage && (
            <SheetButton sheet="project-people:">Persone</SheetButton>
          )}
          <SheetButton sheet="project-plan:">Piano</SheetButton>
          {hasTasks && (
            <ScreenLink
              className="button"
              href={
                "/numeri?" +
                new URLSearchParams({ w: workspace, project: project.id })
              }
            >
              Numeri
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
              Aggiungi
            </button>
          )}
        </div>
      </div>
      {facts?.description && (
        <p className="project-description">{facts.description}</p>
      )}
      <div className="project-body">
        <section aria-label={views[view]}>
          {hasTasks && (
            <div className="choices track" role="group" aria-label="Vista">
              {Object.entries(views).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={view === key}
                  onClick={() => choose(key as View)}
                >
                  {label}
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
                  Vedi {tasks.data.items.length} attività su {tasks.data.total}:
                  mancano le più vecchie fra quelle fatte.
                </p>
              )}
              {view === "time" ? (
                <Schedule tasks={tasks.data.items} />
              ) : (
                <States tasks={tasks.data.items} />
              )}
            </>
          ) : tasks.error === undefined ? (
            <p role="status">Carico le attività…</p>
          ) : (
            <p className="problem" role="alert">
              Non riesco a caricare le attività.{" "}
              <button type="button" className="link" onClick={tasks.retry}>
                Riprova
              </button>
            </p>
          )}
        </section>
        <Contents project={project.id} contents={contents} />
      </div>
    </div>
  );
}
