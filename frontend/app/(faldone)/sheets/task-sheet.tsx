"use client";

import { Fragment, useState } from "react";
import {
  priorities,
  priorityLabel,
  request,
  statusLabels,
  type TaskDetails,
  type TaskStatus,
  taskTransitionAllowed,
} from "../../model";
import { msg, t } from "../../text";
import { Icon } from "../icons";
import { Problem, Sheet, SheetStatus } from "../sheet";
import { fullDayLabel, isDay, sentence } from "../week";
import { durationLabel } from "../task/duration";
import { TaskPanels } from "../task/panels";
import { useAction, useResource, useWorkspace } from "../workspace";

type Editable = Pick<
  TaskDetails,
  "due" | "priority" | "checklist" | "shared"
> & {
  status?: TaskStatus;
};
/** Finishing has its own button, at the end of the sheet. */
const mainStatuses: TaskStatus[] = ["todo", "in_progress", "in_review"];

export function TaskSheet({
  id,
  panel,
}: {
  id: string;
  /** Panel to show first, such as "comments". */
  panel?: string;
}) {
  const workspace = useWorkspace();
  const { overview, projects, revision, refresh, today, open } = workspace;
  const base = `workspaces/${workspace.id}/tasks/${id}`;
  const {
    data: details,
    error,
    retry,
  } = useResource<TaskDetails>(base + "/details", revision);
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
        400: msg("The due date can’t come before the start date."),
        422: msg("The workspace’s workflow doesn’t allow this step."),
      },
    );
    setPending(null);
    if (result)
      setSaved({ ...recent, ...change, version: result.value.version });
  }

  const facts: [string, string][] = current
    ? [
        ...(current.starts_on
          ? [[t("Start"), sentence(fullDayLabel(current.starts_on))] as const]
          : []),
        ...(current.estimated_minutes
          ? [
              [
                t("Planned::time"),
                durationLabel(current.estimated_minutes),
              ] as const,
            ]
          : []),
        ...(current.tags.length
          ? [[t("Tags"), current.tags.join(", ")] as const]
          : []),
        ...(current.milestone
          ? [[t("Milestone"), t("Yes, of the project")] as const]
          : []),
        ...(current.series_ordinal
          ? [
              [
                t("Repeats"),
                t("{index} of {count}", {
                  index: current.series_ordinal,
                  count: current.series_size!,
                }),
              ] as const,
            ]
          : []),
      ].map(([name, text]) => [name, text])
    : [];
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
  const allowed = (status: TaskStatus) =>
    Boolean(current?.status) &&
    taskTransitionAllowed(overview.taskWorkflow, current!.status!, status);
  return (
    <Sheet
      place="center"
      title={current?.title ?? own?.title ?? t("Tasks")}
      kind={[
        project ? t("{project}, task", { project: project.name }) : t("Tasks"),
        late && own && t("overdue"),
      ]
        .filter(Boolean)
        .join(", ")}
      project={project}
      object="tasks"
      foot={
        own &&
        current?.status && (
          <>
            <button
              type="button"
              className="button"
              data-opens={"task-edit:" + id}
              onClick={() => open("task-edit:" + id)}
            >
              {t("Edit")}
            </button>
            {current.status === "done" ? (
              <button
                type="button"
                className="button"
                disabled={busy || !allowed("todo")}
                onClick={() => void save({ status: "todo" })}
              >
                {t("Reopen")}
              </button>
            ) : (
              <button
                type="button"
                className="button primary"
                disabled={busy || !allowed("done")}
                onClick={() => void save({ status: "done" })}
              >
                <Icon name="check" size={18} />
                {t("Mark as done")}
              </button>
            )}
          </>
        )
      }
    >
      {!current ? (
        <SheetStatus error={error} retry={retry} />
      ) : (
        <>
          <div>
            {current.status && (
              <div className="choices" role="group" aria-label={t("Status")}>
                {statuses.map((status) => (
                  <button
                    key={status}
                    type="button"
                    aria-pressed={current.status === status}
                    disabled={
                      busy || (current.status !== status && !allowed(status))
                    }
                    onClick={() => {
                      if (current.status !== status) void save({ status });
                    }}
                  >
                    {t(statusLabels[status])}
                  </button>
                ))}
              </div>
            )}
            <Problem>{problem}</Problem>
            {own ? (
              <div className="facts">
                <label className="quiet" htmlFor={"due-" + id}>
                  {t("Due date")}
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
                  {t("Priority")}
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
                    <option key={priority} value={priority}>
                      {priorityLabel(priority)}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <>
                <p className="quiet">
                  {t("It’s assigned to someone else: you can only read it.")}
                </p>
                <dl className="facts">
                  <dt>{t("Due date")}</dt>
                  <dd>{sentence(fullDayLabel(current.due))}</dd>
                  <dt>{t("Priority")}</dt>
                  <dd>{priorityLabel(current.priority)}</dd>
                </dl>
              </>
            )}
            {facts.length > 0 && (
              <dl className="facts">
                {facts.map(([name, text]) => (
                  <Fragment key={name}>
                    <dt>{name}</dt>
                    <dd>{text}</dd>
                  </Fragment>
                ))}
              </dl>
            )}
            {current.description && (
              <p className="prose">{current.description}</p>
            )}
            {current.checklist.length > 0 && (
              <ul className="steps" aria-label={t("Steps")}>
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
          <TaskPanels
            task={current}
            path={base}
            first={panel}
            status={own?.status}
            busy={busy}
            move={(status) => void save({ status })}
            onShared={(version) =>
              setSaved({ ...recent, shared: true, version })
            }
          />
        </>
      )}
    </Sheet>
  );
}
