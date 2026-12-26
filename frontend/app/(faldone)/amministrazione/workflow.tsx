import { useState } from "react";
import {
  request,
  statusLabels,
  type TaskStatus,
  type TaskWorkflow,
} from "../../model";
import { t } from "../../text";
import { Outdated, useDraft } from "../draft";
import { Icon } from "../icons";
import { AreaSection } from "../places";
import { FreshSignIn, Problem } from "../sheet";
import { useAction, useWorkspace } from "../workspace";
import { freshReason } from "./parts";

const states = Object.keys(statusLabels) as TaskStatus[];

/** Which status changes the workspace allows. Everything else stays open. */
export function Workflow() {
  const { overview } = useWorkspace();
  return (
    <AreaSection
      object="tasks"
      title={t("Task steps")}
      summary={t(
        "Highlighted steps are allowed. Tap to block or reopen them, for everyone.",
      )}
    >
      {overview.taskWorkflow && (
        <WorkflowForm workflow={overview.taskWorkflow} />
      )}
    </AreaSection>
  );
}

function WorkflowForm({ workflow }: { workflow: TaskWorkflow }) {
  const { id, refresh } = useWorkspace();
  const { draft, setDraft, dirty, outdated, adopt } = useDraft({
    revision: workflow.revision,
    // The same order on both sides shows whether something changed.
    blocked: workflow.blocked_transitions.toSorted(),
  });
  const [done, setDone] = useState(false);
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  async function save() {
    setDone(false);
    const saved = await run(() =>
      request<Omit<TaskWorkflow, "can_manage">>(
        `workspaces/${id}/tasks/workflow`,
        {
          method: "PUT",
          body: JSON.stringify({
            revision: draft.revision,
            blocked_transitions: draft.blocked,
          }),
        },
      ),
    );
    if (!saved) return;
    adopt({
      revision: saved.value.revision,
      blocked: saved.value.blocked_transitions.toSorted(),
    });
    setDone(true);
  }
  return (
    <form
      className="step-rules"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {states.map((from) => (
        <fieldset key={from}>
          <legend>
            <span className="visually-hidden">
              {t("From “{state}” it can move to", {
                state: t(statusLabels[from]),
              })}
            </span>
            <span aria-hidden="true">{t(statusLabels[from])}</span>
          </legend>
          <Icon name="forward" size={18} />
          <div className="choices">
            {states
              .filter((to) => to !== from)
              .map((to) => {
                const step = from + ":" + to;
                const blocked = draft.blocked.includes(step);
                return (
                  <button
                    key={to}
                    type="button"
                    aria-pressed={!blocked}
                    onClick={() => {
                      setDone(false);
                      setDraft({
                        ...draft,
                        blocked: blocked
                          ? draft.blocked.filter((entry) => entry !== step)
                          : [...draft.blocked, step].toSorted(),
                      });
                    }}
                  >
                    {t(statusLabels[to])}
                  </button>
                );
              })}
          </div>
        </fieldset>
      ))}
      <div role="status">{done && <p>{t("Steps saved.")}</p>}</div>
      <Problem>{problem}</Problem>
      {outdated && <Outdated adopt={() => adopt()} />}
      {fresh && <FreshSignIn reason={t(freshReason)} confirmed={clear} />}
      <div className="actions">
        <button className="button primary" disabled={busy || !dirty}>
          {t("Save")}
        </button>
      </div>
    </form>
  );
}
