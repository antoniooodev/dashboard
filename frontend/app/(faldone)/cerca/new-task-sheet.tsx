import { useState } from "react";
import { request } from "../../model";
import { Problem, Sheet } from "../sheet";
import { addDays, isDay, shortDayLabel } from "../week";
import { useAction, useReceipt, useWorkspace } from "../workspace";

const closed = ["completed", "cancelled", "archived"];

/** A task for the reader. Unlike the week, the search picks no project. */
export function NewTaskSheet({
  title: suggested,
  created,
}: {
  title: string;
  created: (sheet: string) => void;
}) {
  const { id, overview, projects, today, refresh } = useWorkspace();
  const choices = overview.projects.filter(
    ({ joined, status }) => joined && !closed.includes(status),
  );
  const [title, setTitle] = useState(suggested);
  const [projectId, setProjectId] = useState(choices[0]?.id ?? "");
  const [due, setDue] = useState(addDays(today, 1));
  const { run, busy, problem } = useAction(refresh);
  const receipt = useReceipt();
  const project = projects.get(projectId);
  async function submit() {
    const body = JSON.stringify({
      title: title.trim(),
      project_id: projectId,
      due,
      priority: "Media",
    });
    const saved = await run(() =>
      request<{ id: string }>(`workspaces/${id}/tasks`, {
        method: "POST",
        headers: receipt(body),
        body,
      }),
    );
    if (saved) created("task:" + saved.value.id);
  }
  return (
    <Sheet
      title="Nuova attività"
      kind={project?.name ?? "Attività"}
      color={project?.color ?? "none"}
    >
      {!choices.length ? (
        <p>
          Per aggiungere un’attività serve un progetto in corso a cui partecipi.
        </p>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <label className="field">
            Titolo
            <input
              className="input"
              value={title}
              maxLength={160}
              required
              onChange={({ target }) => setTitle(target.value)}
            />
          </label>
          <label className="field">
            Progetto
            <select
              className="input"
              value={projectId}
              onChange={({ target }) => setProjectId(target.value)}
            >
              {choices.map((choice) => (
                <option key={choice.id} value={choice.id}>
                  {choice.name}
                </option>
              ))}
            </select>
          </label>
          <fieldset className="field">
            <legend>Entro</legend>
            <div className="choices">
              {[0, 1, 2, 7].map((count, index) => {
                const day = addDays(today, count);
                return (
                  <button
                    key={day}
                    type="button"
                    aria-pressed={due === day}
                    onClick={() => setDue(day)}
                  >
                    {["Oggi", "Domani"][index] ?? shortDayLabel(day)}
                  </button>
                );
              })}
              <input
                className="input"
                type="date"
                aria-label="Altra data"
                value={due}
                required
                onChange={({ target }) => setDue(target.value)}
              />
            </div>
          </fieldset>
          <p className="quiet">L’attività è assegnata a te.</p>
          <Problem>{problem}</Problem>
          <div className="actions">
            <button
              className="button primary"
              disabled={busy || !title.trim() || !isDay(due)}
            >
              Aggiungi
            </button>
          </div>
        </form>
      )}
    </Sheet>
  );
}
