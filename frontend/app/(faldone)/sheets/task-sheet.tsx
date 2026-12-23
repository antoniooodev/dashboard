"use client";

import { useState } from "react";
import {
  localEventDay,
  priorities,
  request,
  statusLabels,
  taskTransitionAllowed,
  type TaskDetails,
  type TaskStatus,
} from "../../model";
import { Problem, Sheet, SheetStatus } from "../sheet";
import { fullDayLabel, isDay, sentence } from "../week";
import {
  previousScreen,
  useAction,
  useResource,
  useWorkspace,
} from "../workspace";

type Editable = Pick<TaskDetails, "due" | "priority" | "checklist"> & {
  status?: TaskStatus;
};
interface TaskLink {
  id: string;
  resource_id: string;
  kind: "note" | "event" | "file";
  title: string;
  folder_id: string | null;
  meeting_id?: string;
}
interface TaskComment {
  id: string;
  body: string;
  author: string;
  created_at: string;
}
const mainStatuses: TaskStatus[] = ["todo", "in_progress", "in_review", "done"];

export function TaskSheet({ id }: { id: string }) {
  const workspace = useWorkspace();
  const { overview, projects, revision, refresh, today, zone, open } =
    workspace;
  const base = `workspaces/${workspace.id}/tasks/${id}`;
  const {
    data: details,
    error,
    retry,
  } = useResource<TaskDetails>(base + "/details", revision);
  const links = useResource<{ entries: TaskLink[]; next: string | null }>(
    base + "/links",
    revision,
  );
  const comments = useResource<{ items: TaskComment[]; next: string | null }>(
    base + "/comments",
    revision,
  );
  const { run, busy, problem } = useAction(refresh);
  // Holds saved values until the next read catches up with their version.
  const [saved, setSaved] = useState<
    (Partial<Editable> & { version: number }) | null
  >(null);
  // Shows a change at once; a failed save puts the stored value back.
  const [pending, setPending] = useState<Partial<Editable> | null>(null);
  const [draftDue, setDraftDue] = useState<string | null>(null);

  // The overview lists only the reader's own tasks, which are the editable ones.
  const own = overview.tasks.find((task) => task.id === id);
  const version = Math.max(details?.version ?? 0, own?.version ?? 0);
  const recent = saved && saved.version >= version ? saved : null;
  const current = details && {
    ...details,
    status: own?.status,
    ...recent,
    ...pending,
    version: recent?.version ?? version,
  };

  async function save(change: Partial<Editable>) {
    if (!current) return;
    const { status, ...fields } = change;
    setPending(change);
    const result = await run(
      () =>
        status
          ? request<{ version: number }>(base, {
              method: "PATCH",
              body: JSON.stringify({ status, version: current.version }),
            })
          : request<{ version: number }>(base + "/details", {
              method: "PUT",
              body: JSON.stringify({
                title: current.title,
                project_id: current.project_id,
                due: current.due,
                priority: current.priority,
                ...fields,
                version: current.version,
              }),
            }),
      {
        400: "La scadenza non può venire prima della data di inizio.",
        422: "Il flusso di lavoro del workspace non consente questo passaggio.",
      },
    );
    setPending(null);
    if (result)
      setSaved({ ...recent, ...change, version: result.value.version });
  }

  const project = projects.get(current?.project_id ?? own?.project_id ?? "");
  const late =
    current &&
    current.due < today &&
    current.status !== "done" &&
    current.status !== "cancelled";
  const statuses =
    current?.status && !mainStatuses.includes(current.status)
      ? [current.status, ...mainStatuses]
      : mainStatuses;
  return (
    <Sheet
      title={current?.title ?? own?.title ?? "Attività"}
      kind={
        (project ? project.name + ", attività" : "Attività") +
        (late && own ? ", in ritardo" : "")
      }
      color={project?.color ?? "none"}
    >
      {!current ? (
        <SheetStatus error={error} retry={retry} />
      ) : (
        <>
          <div>
            {current.status && (
              <div className="choices" role="group" aria-label="Stato">
                {statuses.map((status) => (
                  <button
                    key={status}
                    type="button"
                    aria-pressed={current.status === status}
                    disabled={
                      busy ||
                      (current.status !== status &&
                        !taskTransitionAllowed(
                          overview.taskWorkflow,
                          current.status!,
                          status,
                        ))
                    }
                    onClick={() => {
                      if (current.status !== status) void save({ status });
                    }}
                  >
                    {status === "done" ? "Fatta" : statusLabels[status]}
                  </button>
                ))}
              </div>
            )}
            <Problem>{problem}</Problem>
            {own ? (
              <div className="facts">
                <label className="quiet" htmlFor={"due-" + id}>
                  Scadenza
                </label>
                <input
                  id={"due-" + id}
                  className="input"
                  type="date"
                  value={draftDue ?? current.due}
                  disabled={busy}
                  onChange={(event) => setDraftDue(event.target.value)}
                  // Saving on blur avoids storing half-typed dates.
                  onBlur={() => {
                    if (isDay(draftDue) && draftDue !== current.due)
                      void save({ due: draftDue }).finally(() =>
                        setDraftDue(null),
                      );
                    else setDraftDue(null);
                  }}
                />
                <label className="quiet" htmlFor={"priority-" + id}>
                  Priorità
                </label>
                <select
                  id={"priority-" + id}
                  className="input"
                  value={current.priority}
                  disabled={busy}
                  onChange={(event) =>
                    void save({ priority: event.target.value })
                  }
                >
                  {priorities.map((priority) => (
                    <option key={priority}>{priority}</option>
                  ))}
                </select>
              </div>
            ) : (
              <>
                <p className="quiet">
                  È assegnata a un’altra persona: puoi solo leggerla.
                </p>
                <dl className="facts">
                  <dt>Scadenza</dt>
                  <dd>{sentence(fullDayLabel(current.due))}</dd>
                  <dt>Priorità</dt>
                  <dd>{current.priority}</dd>
                </dl>
              </>
            )}
            {current.description && (
              <p className="prose">{current.description}</p>
            )}
            {current.checklist.length > 0 && (
              <ul className="steps" aria-label="Passi">
                {current.checklist.map((item) => (
                  <li key={item.id}>
                    <label>
                      <input
                        type="checkbox"
                        checked={item.checked}
                        disabled={busy || !own}
                        onChange={(event) =>
                          void save({
                            checklist: current.checklist.map((entry) =>
                              entry.id === item.id
                                ? { ...entry, checked: event.target.checked }
                                : entry,
                            ),
                          })
                        }
                      />
                      <span>{item.text}</span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <div>
              <h3 className="linked-title">Collegati</h3>
              {links.error !== undefined && !links.data ? (
                <p className="quiet">
                  I collegamenti non sono disponibili ora.
                </p>
              ) : (
                links.data?.entries.length === 0 && (
                  <p className="quiet">
                    Nessuna nota, evento o file collegato.
                  </p>
                )
              )}
              <ul className="linked">
                {links.data?.entries.map((link) => {
                  const label = {
                    note: "Nota",
                    event: link.meeting_id ? "Riunione" : "Evento",
                    file: "File",
                  }[link.kind];
                  const content = (
                    <>
                      <strong>{link.title}</strong>
                      <span className="quiet">{label}</span>
                    </>
                  );
                  const sheet = link.kind + ":" + link.resource_id;
                  return (
                    <li key={link.id}>
                      {link.kind === "file" ? (
                        <a
                          href={previousScreen(workspace.id, { area: "file" })}
                        >
                          {content}
                        </a>
                      ) : (
                        <button
                          type="button"
                          data-opens={sheet}
                          onClick={() => open(sheet)}
                        >
                          {content}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
            {comments.data && comments.data.items.length > 0 && (
              <div className="task-comments">
                <h3 className="linked-title">
                  {comments.data.next ? "Ultimi commenti" : "Commenti"}
                </h3>
                <ul>
                  {comments.data.items.map((comment) => (
                    <li key={comment.id}>
                      <p className="quiet">
                        {comment.author},{" "}
                        {fullDayLabel(localEventDay(comment.created_at, zone))}
                      </p>
                      <p>{comment.body}</p>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {own && (
              <p>
                <a
                  className="link"
                  href={previousScreen(workspace.id, { task: id })}
                >
                  Scheda completa: ore, commenti e collegamenti
                </a>
              </p>
            )}
          </div>
        </>
      )}
    </Sheet>
  );
}
