import { useState } from "react";
import {
  request,
  taskTransitionAllowed,
  type TaskDetails,
  type TaskStatus,
} from "../../model";
import { msg, t } from "../../text";
import { Confirm } from "../amministrazione/parts";
import { AttachedFiles } from "../attachments";
import { Comments } from "../comments";
import { FreshSignIn, Problem } from "../sheet";
import { TemplateManager } from "../templates";
import { useAction, useWorkspace } from "../workspace";
import { TaskConnections } from "./connections";
import { TaskHistory } from "./history";
import { TaskHours } from "./hours";
import { Notepad } from "./notepad";

const panels = {
  linked: msg("Linked"),
  comments: msg("Comments"),
  files: msg("Files"),
  hours: msg("Hours"),
  notepad: msg("Scratchpad"),
  more: msg("More"),
} as const;
type Panel = keyof typeof panels;

/** Everything around a task. Only its owner or assignee changes it. */
export function TaskPanels({
  task,
  path,
  first = "",
  status,
  busy,
  move,
  onShared,
}: {
  task: TaskDetails;
  path: string;
  first?: string;
  /** Set when the task belongs to the reader. */
  status?: TaskStatus;
  busy: boolean;
  move: (status: TaskStatus) => void;
  /** Receives the version that sharing gave to the task. */
  onShared: (version: number) => void;
}) {
  const { overview } = useWorkspace();
  const own = status !== undefined;
  const shown = (Object.keys(panels) as Panel[]).filter(
    (name) => name !== "files" || overview.modules.storage,
  );
  const [panel, setPanel] = useState(
    () => shown.find((name) => name === first) ?? "linked",
  );
  return (
    <div className="note-panels">
      <div className="choices" role="group" aria-label={t("About the task")}>
        {shown.map((name) => (
          <button
            key={name}
            type="button"
            aria-pressed={panel === name}
            onClick={() => setPanel(name)}
          >
            {t(panels[name])}
          </button>
        ))}
      </div>
      <section aria-label={t(panels[panel])}>
        {panel === "linked" && (
          <TaskConnections task={task} path={path} editable={own} />
        )}
        {panel === "comments" && <Comments path={path} />}
        {panel === "files" && (
          <AttachedFiles
            kind="task"
            parent={task.id}
            canUpload={own}
            audience={
              task.shared
                ? own
                  ? t("the project managers")
                  : t("the assignee")
                : undefined
            }
          />
        )}
        {panel === "hours" && (
          <TaskHours path={path} estimate={task.estimated_minutes} />
        )}
        {panel === "notepad" && <Notepad path={path} />}
        {panel === "more" && (
          <>
            {own && (
              <Actions
                task={task}
                path={path}
                status={status}
                busy={busy}
                move={move}
                onShared={onShared}
              />
            )}
            <TaskHistory path={path} />
            {own && (
              <TemplateManager
                kind="task"
                name={task.title}
                fields={() => ({
                  title: task.title,
                  priority: task.priority,
                  description: task.description,
                  tags: task.tags,
                  checklist: task.checklist.map(({ id, text }) => ({
                    id,
                    text,
                    checked: false,
                  })),
                  milestone: task.milestone ?? false,
                  estimated_minutes: task.estimated_minutes ?? null,
                })}
              />
            )}
          </>
        )}
      </section>
    </div>
  );
}

function Actions({
  task,
  path,
  status,
  busy,
  move,
  onShared,
}: {
  task: TaskDetails;
  path: string;
  status: TaskStatus;
  busy: boolean;
  move: (status: TaskStatus) => void;
  /** Receives the version that sharing gave to the task. */
  onShared: (version: number) => void;
}) {
  const { overview, projects, refresh } = useWorkspace();
  const sharing = useAction(refresh);
  const [asking, setAsking] = useState(false);
  const project = projects.get(task.project_id);
  const aside = (
    [
      ["backlog", t("Postpone: to be planned")],
      ["cancelled", t("Cancel the task")],
    ] as const
  ).filter(([next]) => next !== status);
  return (
    <>
      <div className="actions">
        {aside.map(([next, label]) => (
          <button
            key={next}
            type="button"
            className="button"
            disabled={
              busy ||
              !taskTransitionAllowed(overview.taskWorkflow, status, next)
            }
            onClick={() => move(next)}
          >
            {label}
          </button>
        ))}
        {!task.shared && project?.joined && !asking && (
          <button
            type="button"
            className="button"
            onClick={() => setAsking(true)}
          >
            {t("Share with the project")}
          </button>
        )}
      </div>
      {asking && !task.shared && (
        <Confirm
          label={t("Share the task?")}
          effect={t(
            "The people who manage {name} can see it, with comments and hours, and assign it to others. After that it can’t become private again.",
            { name: project?.name ?? t("the project") },
          )}
          action={t("Share")}
          busy={sharing.busy}
          confirm={() =>
            void sharing
              .run(() =>
                request<{ version: number }>(path + "/share", {
                  method: "PUT",
                  body: JSON.stringify({ version: task.version }),
                }),
              )
              .then((result) => result && onShared(result.value.version))
          }
          cancel={() => {
            sharing.clear();
            setAsking(false);
          }}
        />
      )}
      <Problem>{sharing.problem}</Problem>
      {sharing.fresh && (
        <FreshSignIn
          multifactor={false}
          reason={t(
            "To share, you need a recent sign-in. Confirm, then try again.",
          )}
          confirmed={sharing.clear}
        />
      )}
    </>
  );
}
