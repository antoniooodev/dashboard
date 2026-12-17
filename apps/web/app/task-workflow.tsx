import { useState } from "react";
import {
  ApiError,
  request,
  statusLabels,
  type TaskStatus,
  type TaskWorkflow,
} from "./model";
import { FreshLogin } from "./project-team";

const states = Object.keys(statusLabels) as TaskStatus[];

export function TaskWorkflowSettings({
  workspace,
  workflow,
  changed,
  expire,
}: {
  workspace: string;
  workflow: TaskWorkflow;
  changed: () => void;
  expire: () => void;
}) {
  const [from, setFrom] = useState<TaskStatus>("todo");
  const [draft, setDraft] = useState<Set<string> | null>(null);
  const [revision, setRevision] = useState(workflow.revision);
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const blocked = draft ?? new Set(workflow.blocked_transitions);

  async function save(next: Set<string>) {
    setBusy(true);
    setFresh(false);
    setError("");
    setFeedback("");
    try {
      const updated = await request<Omit<TaskWorkflow, "can_manage">>(
        "workspaces/" + workspace + "/tasks/workflow",
        {
          method: "PUT",
          body: JSON.stringify({ revision, blocked_transitions: [...next] }),
        },
      );
      setRevision(updated.revision);
      setDraft(new Set(updated.blocked_transitions));
      setFeedback("Flusso di lavoro salvato.");
      changed();
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 401) expire();
      else if (reason instanceof ApiError && reason.status === 428)
        setFresh(true);
      else if (reason instanceof ApiError && reason.status === 409) {
        setError(
          "Il flusso di lavoro è cambiato. Ricarica le impostazioni prima di riprovare.",
        );
        changed();
      } else if (reason instanceof ApiError && reason.status === 403) {
        setError("La delega per modificare il flusso di lavoro è scaduta.");
        changed();
      } else setError("Impossibile salvare il flusso di lavoro.");
    } finally {
      setBusy(false);
    }
  }

  const dirty =
    blocked.size !== workflow.blocked_transitions.length ||
    workflow.blocked_transitions.some((edge) => !blocked.has(edge));
  const stale = workflow.revision > revision;
  return (
    <details className="settings-group">
      <summary>Flusso di lavoro delle attività</summary>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save(blocked);
        }}
      >
        <fieldset disabled={busy || stale}>
          <legend>Passaggi consentiti</legend>
          <label>
            Stato di partenza
            <select
              value={from}
              onChange={(event) => setFrom(event.target.value as TaskStatus)}
            >
              {states.map((state) => (
                <option key={state} value={state}>
                  {statusLabels[state]}
                </option>
              ))}
            </select>
          </label>
          {states
            .filter((state) => state !== from)
            .map((state) => {
              const edge = from + ":" + state;
              return (
                <label className="settings-row" key={state}>
                  <span>{statusLabels[state]}</span>
                  <input
                    type="checkbox"
                    checked={!blocked.has(edge)}
                    onChange={(event) => {
                      const next = new Set(blocked);
                      if (event.target.checked) next.delete(edge);
                      else next.add(edge);
                      setDraft(next);
                      setFeedback("");
                    }}
                  />
                </label>
              );
            })}
          <button type="submit" disabled={!dirty}>
            Salva flusso di lavoro
          </button>
        </fieldset>
        {stale && (
          <button
            className="secondary"
            type="button"
            onClick={() => {
              setDraft(null);
              setRevision(workflow.revision);
              setError("");
            }}
          >
            Ricarica impostazioni
          </button>
        )}
        {fresh && (
          <FreshLogin
            membership
            newTab
            description="Conferma l’accesso e salva di nuovo il flusso di lavoro."
            confirmed={() => void save(blocked)}
          />
        )}
        {error && <p role="alert">{error}</p>}
        {feedback && <p role="status">{feedback}</p>}
      </form>
    </details>
  );
}
