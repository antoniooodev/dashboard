import { priorityLabel } from "../../model";
import { t } from "../../text";
import { ProjectSolid, Solid } from "../art";
import { Icon } from "../icons";
import { projectScreen, ScreenLink } from "../screen-link";
import { dayMonthLabel, nearDayLabel, sinceLabel, timeLabel } from "../week";
import { useWorkspace } from "../workspace";
import type { BoardTask, Card, EventCard, ProjectCard, TaskCard } from "./tree";

interface Actions {
  open: (sheet: string) => void;
  openSheets: string[];
  finish: (task: BoardTask) => void;
  busy: boolean;
}

/** What a task gathers, each with the key of the sheet that opens it. */
const materials = ({ id, files, links }: BoardTask) => [
  ...files.map((file) => ({
    sheet: `attachment:task/${id}/${file.id}`,
    title: file.title,
    icon: "clip" as const,
  })),
  ...links.map((link) => ({
    sheet:
      link.kind !== "file"
        ? `${link.kind}:${link.id}`
        : link.folder_id
          ? `file:${link.folder_id}/${link.id}`
          : `attachment:note/${link.page_id}/${link.id}`,
    title: link.title,
    icon:
      link.kind === "event"
        ? ("clock" as const)
        : link.kind === "note"
          ? ("text" as const)
          : ("clip" as const),
  })),
];
const shownMaterials = 2;

export function CardBody({ card, ...actions }: { card: Card } & Actions) {
  if (card.kind === "project") return <ProjectBody card={card} {...actions} />;
  if (card.kind === "event") return <EventBody card={card} {...actions} />;
  return <TaskBody card={card} {...actions} />;
}

function ProjectBody({ card }: { card: ProjectCard } & Actions) {
  const { id, today } = useWorkspace();
  const project = card.value;
  if (!project)
    return (
      <div className="board-project">
        <Solid shape="hourglass" />
        <span>
          <h2>{t("No project")}</h2>
          <span className="quiet">{t("Only in the calendar")}</span>
        </span>
      </div>
    );
  const { total, completed } = project.visible_progress ?? project;
  const ends = project.ends_on;
  return (
    <>
      <ScreenLink
        className="board-project"
        href={projectScreen(id, project.id)}
        draggable={false}
      >
        <ProjectSolid project={project} />
        <span>
          <h2>{project.name}</h2>
          <span className="quiet">
            {total
              ? t("{completed} of {total} done", { completed, total })
              : t("No tasks")}
            {ends && (
              <>
                {" · "}
                <span data-late={ends < today || undefined}>
                  {t("ends {day}", { day: dayMonthLabel(ends) })}
                </span>
              </>
            )}
          </span>
        </span>
      </ScreenLink>
      {total > 0 && (
        <span className="board-progress" aria-hidden="true">
          <span style={{ width: `${(completed / total) * 100}%` }} />
        </span>
      )}
    </>
  );
}

function EventBody({ card, open, openSheets }: { card: EventCard } & Actions) {
  const { today, zone } = useWorkspace();
  const { title, starts_at } = card.value;
  const day = nearDayLabel(card.day, today);
  return (
    <div className="board-task">
      <Icon name="clock" size={18} />
      <div>
        <button
          type="button"
          className="board-title"
          data-opens={card.key}
          aria-expanded={openSheets.includes(card.key)}
          onClick={() => open(card.key)}
        >
          {title}
        </button>
        <span className="board-facts">
          <span>
            {day}
            {starts_at && ", " + timeLabel(starts_at, zone)}
          </span>
        </span>
      </div>
    </div>
  );
}

function TaskBody({
  card,
  open,
  openSheets,
  finish,
  busy,
}: { card: TaskCard } & Actions) {
  const { today } = useWorkspace();
  const task = card.value;
  const done = task.status === "done";
  const late = !done && task.due < today;
  const gathered = materials(task);
  const more = task.materials - Math.min(shownMaterials, gathered.length);
  const urgent = task.priority === "Urgente" || task.priority === "Alta";
  const waits = card.waitsFor.length;
  return (
    <>
      <div className="board-task">
        <button
          type="button"
          className="board-state"
          data-status={task.status}
          aria-pressed={done}
          aria-label={t("{task}: done", { task: task.title })}
          disabled={!task.own || busy}
          onClick={() => finish(task)}
        >
          <Icon name="check" size={14} />
        </button>
        <div>
          <button
            type="button"
            className="board-title"
            data-opens={card.key}
            aria-expanded={openSheets.includes(card.key)}
            onClick={() => open(card.key)}
          >
            {task.milestone && <i className="board-milestone" aria-hidden />}
            {task.title}
          </button>
          <span className="board-facts">
            {!done && (
              <span data-late={late || undefined}>
                {late
                  ? t("overdue since {since}", {
                      since: sinceLabel(task.due, today),
                    })
                  : nearDayLabel(task.due, today)}
              </span>
            )}
            {!done && urgent && (
              <span data-strong>{priorityLabel(task.priority)}</span>
            )}
            {task.status === "in_progress" && <span>{t("In progress")}</span>}
            {task.status === "in_review" && <span>{t("In review")}</span>}
            {waits > 0 && (
              <span>
                {waits === 1
                  ? t("waits for 1 task")
                  : t("waits for {count} tasks", { count: waits })}
              </span>
            )}
            {card.parts.total > 0 && (
              <span>
                {t("{completed} of {total} done", {
                  completed: card.parts.done,
                  total: card.parts.total,
                })}
              </span>
            )}
            {task.checklist.total > 0 && (
              <span>
                <Icon name="task" size={14} />
                <span className="visually-hidden">{t("Steps")} </span>
                {task.checklist.checked}/{task.checklist.total}
              </span>
            )}
            {task.comments > 0 && (
              <span>
                {task.comments === 1
                  ? t("1 comment")
                  : t("{count} comments", { count: task.comments })}
              </span>
            )}
            {task.shared && !task.own && task.assignee && (
              <span>{task.assignee}</span>
            )}
          </span>
        </div>
      </div>
      {gathered.length > 0 && (
        <ul className="board-materials">
          {gathered.slice(0, shownMaterials).map(({ sheet, title, icon }) => (
            <li key={sheet}>
              <button
                type="button"
                data-opens={sheet}
                aria-expanded={openSheets.includes(sheet)}
                onClick={() => open(sheet)}
              >
                <Icon name={icon} size={15} />
                <span>{title}</span>
              </button>
            </li>
          ))}
          {more > 0 && (
            <li>
              <button type="button" onClick={() => open(card.key)}>
                <span>
                  +{more}
                  <span className="visually-hidden">
                    {" "}
                    {t("more in {task}", { task: task.title })}
                  </span>
                </span>
              </button>
            </li>
          )}
        </ul>
      )}
    </>
  );
}
