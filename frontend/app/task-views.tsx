import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  CircleDot,
  Columns3,
  Flag,
  FolderKanban,
  GanttChart,
  List,
  NotebookPen,
  Table2,
} from "./icons";
import { TaskTimeline } from "./task-timeline";
import {
  displayDay,
  isOpenTask,
  priorities,
  statusLabels,
  taskTransitionAllowed,
  type Project,
  type Task,
  type TaskFilter,
  type TaskStatus,
  type TaskWorkflow,
} from "./model";
import { PropertyChip } from "./composer-ui";

const modes = [
  ["Elenco", List],
  ["Tabella", Table2],
  ["Kanban", Columns3],
  ["Timeline", GanttChart],
] as const;
const statuses = Object.keys(statusLabels) as TaskStatus[];

export function TaskViews({
  tasks,
  projects,
  project,
  selectProject,
  busy,
  filter,
  setFilter,
  deadlineRange,
  renderTask,
  openTask,
  changeStatus,
  workflow,
  today,
}: {
  tasks: Task[];
  projects: Map<string, Project>;
  project: string;
  selectProject: (id: string) => void;
  busy: boolean;
  filter: TaskFilter;
  setFilter: (filter: TaskFilter) => void;
  deadlineRange: { dueFrom: string; dueThrough: string } | null;
  renderTask: (task: Task) => ReactNode;
  openTask: (task: Task, section: "edit" | "notes") => void;
  changeStatus: (task: Task, status: TaskStatus) => Promise<void>;
  workflow: TaskWorkflow | undefined;
  today: string;
}) {
  const [mode, setMode] = useState<(typeof modes)[number][0]>("Elenco");
  const [statusFilter, setStatusFilter] = useState("");
  const [priority, setPriority] = useState("");
  const [dragged, setDragged] = useState<Task | null>(null);
  const [target, setTarget] = useState<TaskStatus | null>(null);
  const [message, setMessage] = useState("");
  const pending = useRef<{ id: string; status: TaskStatus } | null>(null);
  const panel = useRef<HTMLElement>(null);
  const dueOnly = filter === "In scadenza" && deadlineRange;
  const visible = tasks.filter(
    (task) =>
      (!priority || priority === task.priority) &&
      (!statusFilter || task.status === statusFilter) &&
      (!dueOnly ||
        (isOpenTask(task) &&
          task.due >= dueOnly.dueFrom &&
          task.due <= dueOnly.dueThrough)),
  );
  const filtered = visible.filter(
    (task) =>
      filter === "Tutte" ||
      (filter === "Completate" ? task.done : isOpenTask(task)),
  );

  useEffect(() => {
    const moved = tasks.find(
      (task) =>
        task.id === pending.current?.id &&
        task.status === pending.current.status,
    );
    if (!moved) return;
    pending.current = null;
    setMessage(moved.title + " · " + statusLabels[moved.status]);
    if (document.activeElement === document.body) {
      panel.current
        ?.querySelector<HTMLSelectElement>('[data-task-id="' + moved.id + '"]')
        ?.focus();
    }
  }, [tasks]);

  function move(task: Task, status: TaskStatus) {
    if (
      busy ||
      task.status === status ||
      !taskTransitionAllowed(workflow, task.status, status)
    )
      return;
    setMessage("");
    pending.current = { id: task.id, status };
    void changeStatus(task, status);
  }
  function statusControl(task: Task) {
    return (
      <select
        className="task-status-control"
        data-task-id={task.id}
        aria-label={"Stato di " + task.title}
        value={task.status}
        disabled={busy}
        onChange={(event) => move(task, event.target.value as TaskStatus)}
      >
        {statuses
          .filter((status) =>
            taskTransitionAllowed(workflow, task.status, status),
          )
          .map((status) => (
            <option value={status} key={status}>
              {statusLabels[status]}
            </option>
          ))}
      </select>
    );
  }
  function noteButton(task: Task) {
    return (
      <button
        className="task-note-button"
        disabled={busy}
        onClick={() => openTask(task, "notes")}
        aria-label={"Note di " + task.title}
      >
        <NotebookPen size={16} />
        <span>Note</span>
      </button>
    );
  }
  function titleButton(task: Task) {
    return (
      <button
        className="board-task-title"
        disabled={busy}
        onClick={() => openTask(task, "edit")}
      >
        {task.title}
      </button>
    );
  }

  return (
    <section ref={panel} aria-label="Viste attività" className="task-views">
      <div className="task-toolbar">
        <div role="group" aria-label="Vista attività" className="task-modes">
          {modes.map(([label, Icon]) => (
            <button
              key={label}
              aria-pressed={mode === label}
              onClick={() => setMode(label)}
            >
              <Icon size={16} />
              {label}
            </button>
          ))}
        </div>
        <div className="task-filters filter-bar">
          <PropertyChip
            icon={<FolderKanban />}
            label="Progetto"
            placeholder="Tutti i progetti"
          >
            <select
              value={project}
              onChange={(e) => selectProject(e.target.value)}
            >
              <option value="">Tutti</option>
              {Array.from(projects.values(), (p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </PropertyChip>
          {mode === "Kanban" && dueOnly && (
            <button className="secondary" onClick={() => setFilter("Tutte")}>
              Rimuovi filtro scadenze
            </button>
          )}
          <PropertyChip
            icon={<CircleDot />}
            label="Stato"
            placeholder="Tutti gli stati"
          >
            <select
              value={statusFilter}
              onChange={(e) => {
                const status = e.target.value;
                setStatusFilter(status);
                if (status && !dueOnly)
                  setFilter(
                    status === "done"
                      ? "Completate"
                      : status === "cancelled"
                        ? "Tutte"
                        : "Aperte",
                  );
              }}
            >
              <option value="">Tutti</option>
              {statuses.map((status) => (
                <option key={status} value={status}>
                  {statusLabels[status]}
                </option>
              ))}
            </select>
          </PropertyChip>
          <PropertyChip
            icon={<Flag />}
            label="Priorità"
            placeholder="Tutte le priorità"
          >
            <select
              value={priority}
              onChange={(event) => setPriority(event.target.value)}
            >
              <option value="">Tutte</option>
              {priorities.map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </PropertyChip>
        </div>
      </div>
      <span role="status" className="visually-hidden">
        {message}
      </span>
      {mode === "Kanban" ? (
        <div
          className="board-columns"
          role="region"
          aria-label="Bacheca Kanban"
          tabIndex={0}
        >
          {statuses.map((status) => {
            const cards = visible.filter((task) => task.status === status);
            return (
              <section
                key={status}
                className={
                  "board-column " + (target === status ? "drop-target" : "")
                }
                data-status={status}
                aria-label={statusLabels[status]}
                onDragOver={(event) => {
                  if (
                    !dragged ||
                    busy ||
                    dragged.status === status ||
                    !taskTransitionAllowed(workflow, dragged.status, status)
                  )
                    return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                  setTarget(status);
                }}
                onDragLeave={(event) => {
                  if (
                    !event.currentTarget.contains(
                      event.relatedTarget as Node | null,
                    )
                  )
                    setTarget(null);
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  if (dragged && visible.some((task) => task.id === dragged.id))
                    move(dragged, status);
                  setDragged(null);
                  setTarget(null);
                }}
              >
                <header>
                  <h2>{statusLabels[status]}</h2>
                  <span>{cards.length}</span>
                </header>
                {cards.map((task) => (
                  <article
                    key={task.id}
                    className="board-task"
                    draggable={!busy}
                    onDragStart={(event) => {
                      event.dataTransfer.effectAllowed = "move";
                      event.dataTransfer.setData(
                        "application/x-forma-task",
                        "move",
                      );
                      setDragged(task);
                    }}
                    onDragEnd={() => {
                      setDragged(null);
                      setTarget(null);
                    }}
                  >
                    <div className="board-project">
                      <i
                        className={
                          "dot " + projects.get(task.project_id)?.color
                        }
                      />
                      {projects.get(task.project_id)?.name}
                    </div>
                    {titleButton(task)}
                    <div className="board-meta">
                      <time dateTime={task.due}>{displayDay(task.due)}</time>
                      <span className={"priority " + task.priority}>
                        {task.priority}
                      </span>
                    </div>
                    <footer>
                      {statusControl(task)}
                      {noteButton(task)}
                    </footer>
                  </article>
                ))}
                {!cards.length && (
                  <p className="board-empty">Nessuna attività</p>
                )}
              </section>
            );
          })}
        </div>
      ) : (
        <div className="card">
          <div className="tabs">
            {(["Aperte", "Completate", "In scadenza", "Tutte"] as const).map(
              (value) => (
                <button
                  aria-pressed={filter === value}
                  onClick={() => {
                    setStatusFilter("");
                    setFilter(value);
                  }}
                  key={value}
                >
                  {value}
                </button>
              ),
            )}
          </div>
          {mode === "Elenco" ? (
            <div className="list">{filtered.map(renderTask)}</div>
          ) : mode === "Timeline" ? (
            <TaskTimeline
              tasks={filtered}
              projects={projects}
              today={today}
              busy={busy}
              open={(task) => openTask(task, "edit")}
            />
          ) : (
            filtered.length > 0 && (
              <div
                className="task-table-scroll"
                role="region"
                aria-label="Tabella attività"
                tabIndex={0}
              >
                <table className="task-table">
                  <thead>
                    <tr>
                      {[
                        "Attività",
                        "Progetto",
                        "Scadenza",
                        "Priorità",
                        "Stato",
                        "Note",
                      ].map((name) => (
                        <th key={name} scope="col">
                          {name}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((task) => (
                      <tr key={task.id}>
                        <td>{titleButton(task)}</td>
                        <td>{projects.get(task.project_id)?.name}</td>
                        <td>
                          <time dateTime={task.due}>
                            {displayDay(task.due)}
                          </time>
                        </td>
                        <td>
                          <span className={"priority " + task.priority}>
                            {task.priority}
                          </span>
                        </td>
                        <td>{statusControl(task)}</td>
                        <td>{noteButton(task)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          )}
          {!filtered.length && mode !== "Timeline" && (
            <p className="empty">Nessuna attività in questa vista.</p>
          )}
        </div>
      )}
    </section>
  );
}
