import { useState } from "react";
import {
  priorities,
  request,
  type ChecklistItem,
  type TaskDetails,
} from "../../model";
import {
  FreshSignIn,
  Problem,
  Sheet,
  SheetStatus,
  useSheetFrame,
} from "../sheet";
import { DurationField } from "../task/duration";
import { TemplateChoice } from "../templates";
import { addDays, isDay, shortDayLabel } from "../week";
import { useAction, useReceipt, useResource, useWorkspace } from "../workspace";
import {
  noRepeat,
  RepeatFields,
  repeatRule,
  validRepeat,
} from "./repeat-fields";

const closed = ["completed", "cancelled", "archived"];
const stepLimit = 24;

interface Fields {
  title: string;
  project: string;
  due: string;
  starts: string;
  priority: string;
  description: string;
  /** Typed labels, separated by commas. */
  tags: string;
  steps: ChecklistItem[];
  milestone: boolean;
  estimate: number | null;
}
interface TemplateFields {
  title: string;
  priority: string;
  description: string;
  tags: string[];
  checklist: string[];
  milestone: boolean;
  estimated_minutes: number | null;
}

const step = (text = ""): ChecklistItem => ({
  id: crypto.randomUUID(),
  text,
  checked: false,
});
const labels = (text: string) =>
  text
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean);

/** Says what the service would refuse, or returns nothing. */
function fieldProblem({ tags, starts, due }: Fields) {
  const names = labels(tags);
  if (names.length > 12 || names.some((name) => name.length > 32))
    return "Usa al massimo 12 etichette di 32 caratteri.";
  if (new Set(names.map((name) => name.toLowerCase())).size !== names.length)
    return "Un’etichetta è scritta due volte.";
  if (starts && isDay(due) && starts > due)
    return "L’inizio non può venire dopo la scadenza.";
  return "";
}
const details = (fields: Fields) => ({
  description: fields.description,
  starts_on: fields.starts || null,
  tags: labels(fields.tags),
  checklist: fields.steps
    .map((item) => ({ ...item, text: item.text.trim() }))
    .filter(({ text }) => text),
  milestone: fields.milestone,
  estimated_minutes: fields.estimate,
});

function StepFields({
  steps,
  change,
}: {
  steps: ChecklistItem[];
  change: (steps: ChecklistItem[]) => void;
}) {
  return (
    <fieldset className="plain">
      <legend>Passi</legend>
      <ul className="step-fields">
        {steps.map((item, index) => (
          <li key={item.id}>
            <input
              className="input"
              aria-label={`Passo ${index + 1}`}
              maxLength={180}
              // A new step is ready for its text.
              autoFocus={!item.text}
              value={item.text}
              onChange={({ target }) =>
                change(
                  steps.map((entry) =>
                    entry.id === item.id
                      ? { ...entry, text: target.value }
                      : entry,
                  ),
                )
              }
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing)
                  return;
                // Enter continues the list instead of sending the form.
                event.preventDefault();
                if (item.text.trim() && steps.length < stepLimit)
                  change(steps.toSpliced(index + 1, 0, step()));
              }}
            />
            <button
              type="button"
              className="button quiet-button"
              onClick={() =>
                change(steps.filter((entry) => entry.id !== item.id))
              }
            >
              Togli
              <span className="visually-hidden"> passo {index + 1}</span>
            </button>
          </li>
        ))}
      </ul>
      {steps.length < stepLimit && (
        <button
          type="button"
          className="link"
          onClick={() => change([...steps, step()])}
        >
          Aggiungi un passo
        </button>
      )}
    </fieldset>
  );
}

function DetailFields({
  value,
  set,
}: {
  value: Fields;
  set: (change: Partial<Fields>) => void;
}) {
  return (
    <>
      <label className="field">
        Descrizione
        <textarea
          className="input"
          rows={4}
          maxLength={4000}
          value={value.description}
          onChange={({ target }) => set({ description: target.value })}
        />
      </label>
      <StepFields steps={value.steps} change={(steps) => set({ steps })} />
      <div className="when-fields" data-whole>
        <label className="field">
          Priorità
          <select
            className="input"
            value={value.priority}
            onChange={({ target }) => set({ priority: target.value })}
          >
            {priorities.map((priority) => (
              <option key={priority}>{priority}</option>
            ))}
          </select>
        </label>
        <label className="field">
          Inizio
          <input
            className="input"
            type="date"
            value={value.starts}
            onChange={({ target }) => set({ starts: target.value })}
          />
        </label>
      </div>
      <DurationField
        legend="Tempo previsto"
        value={value.estimate}
        change={(estimate) => set({ estimate })}
      />
      <label className="field">
        Etichette, separate da virgole
        <input
          className="input"
          maxLength={420}
          value={value.tags}
          onChange={({ target }) => set({ tags: target.value })}
        />
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={value.milestone}
          onChange={({ target }) => set({ milestone: target.checked })}
        />
        <span>È un traguardo del progetto</span>
      </label>
    </>
  );
}

/** A task for the reader. The details stay closed until they are needed. */
export function NewTaskSheet({
  title = "",
  project: picked,
  day,
  priority = "Media",
  detailed = false,
  created,
}: {
  title?: string;
  project?: string;
  day?: string;
  priority?: string;
  detailed?: boolean;
  created: (sheet: string) => void;
}) {
  const { id, overview, projects, today, refresh } = useWorkspace();
  const choices = overview.projects.filter(
    (project) =>
      project.id === picked ||
      (project.joined && !closed.includes(project.status)),
  );
  const [value, setValue] = useState<Fields>(() => ({
    title,
    project: picked && projects.has(picked) ? picked : (choices[0]?.id ?? ""),
    due: day ?? addDays(today, 1),
    starts: "",
    priority,
    description: "",
    tags: "",
    steps: [],
    milestone: false,
    estimate: null,
  }));
  const set = (change: Partial<Fields>) =>
    setValue((current) => ({ ...current, ...change }));
  const [open, setOpen] = useState(detailed);
  const [repeat, setRepeat] = useState(noRepeat);
  const [share, setShare] = useState(false);
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const receipt = useReceipt();
  const project = projects.get(value.project);
  const invalid = fieldProblem(value);
  const recurrence = repeatRule(repeat);
  async function submit() {
    const body = JSON.stringify({
      title: value.title.trim(),
      project_id: value.project,
      due: value.due,
      priority: value.priority,
      ...details(value),
      ...(recurrence && { recurrence }),
      ...(share && project?.joined && { share_with_project: true }),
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
      project={project}
      object="tasks"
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
          <TemplateChoice<TemplateFields>
            kind="task"
            apply={(template) => {
              set({
                title: value.title.trim() ? value.title : template.title,
                priority: template.priority,
                description: template.description,
                tags: template.tags.join(", "),
                steps: template.checklist.map(step),
                milestone: template.milestone,
                estimate: template.estimated_minutes,
              });
              setOpen(true);
            }}
          />
          <label className="field">
            Titolo
            <input
              className="input"
              value={value.title}
              maxLength={160}
              required
              onChange={({ target }) => set({ title: target.value })}
            />
          </label>
          <label className="field">
            Progetto
            <select
              className="input"
              value={value.project}
              onChange={({ target }) => set({ project: target.value })}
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
                const quick = addDays(today, count);
                return (
                  <button
                    key={quick}
                    type="button"
                    aria-pressed={value.due === quick}
                    onClick={() => set({ due: quick })}
                  >
                    {["Oggi", "Domani"][index] ?? shortDayLabel(quick)}
                  </button>
                );
              })}
              <input
                className="input"
                type="date"
                aria-label="Altra data"
                value={value.due}
                required
                onChange={({ target }) => set({ due: target.value })}
              />
            </div>
          </fieldset>
          {open ? (
            <>
              <DetailFields value={value} set={set} />
              <RepeatFields value={repeat} change={setRepeat} />
              {project?.joined && (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={share}
                    onChange={({ target }) => setShare(target.checked)}
                  />
                  <span>
                    Condividi con chi gestisce il progetto
                    <span className="quiet">
                      Potrà vederla e assegnarla ad altri
                    </span>
                  </span>
                </label>
              )}
            </>
          ) : (
            <p>
              <button
                type="button"
                className="link"
                onClick={() => setOpen(true)}
              >
                Descrizione, passi, ripetizione e altri dettagli
              </button>
            </p>
          )}
          <p className="quiet">
            {recurrence && validRepeat(repeat)
              ? `Creo ${repeat.count} attività, tutte assegnate a te.`
              : "L’attività è assegnata a te."}
          </p>
          {fresh && (
            <FreshSignIn
              reason="Per condividere l’attività serve un accesso recente con doppia verifica. Conferma, poi aggiungila di nuovo."
              confirmed={clear}
            />
          )}
          <Problem>{invalid || problem}</Problem>
          <div className="actions">
            <button
              className="button primary"
              disabled={
                busy ||
                !value.title.trim() ||
                !isDay(value.due) ||
                !validRepeat(repeat) ||
                Boolean(invalid)
              }
            >
              Aggiungi
            </button>
          </div>
        </form>
      )}
    </Sheet>
  );
}

/** Loads the task once: a refresh must not replace what the reader types. */
export function TaskEditSheet({ id }: { id: string }) {
  const { id: workspace, overview } = useWorkspace();
  const path = `workspaces/${workspace}/tasks/${id}/details`;
  const { data, error, retry } = useResource<TaskDetails>(path, 0);
  const [edition, setEdition] = useState<TaskDetails | null>(null);
  // The overview lists only the reader's own tasks, which are the editable ones.
  const own = overview.tasks.some((task) => task.id === id);
  const task = edition ?? data;
  if (!task || !own)
    return (
      <Sheet title="Modifica attività" kind="Attività" object="tasks">
        <SheetStatus error={error ?? (own ? undefined : 403)} retry={retry} />
      </Sheet>
    );
  return (
    <TaskForm key={task.version} task={task} path={path} restart={setEdition} />
  );
}

function TaskForm({
  task,
  path,
  restart,
}: {
  task: TaskDetails;
  path: string;
  restart: (latest: TaskDetails) => void;
}) {
  const { overview, projects, refresh } = useWorkspace();
  const { close } = useSheetFrame();
  const [value, setValue] = useState<Fields>({
    title: task.title,
    project: task.project_id,
    due: task.due,
    starts: task.starts_on ?? "",
    priority: task.priority,
    description: task.description,
    tags: task.tags.join(", "),
    steps: task.checklist,
    milestone: task.milestone ?? false,
    estimate: task.estimated_minutes ?? null,
  });
  const set = (change: Partial<Fields>) =>
    setValue((current) => ({ ...current, ...change }));
  const [conflict, setConflict] = useState(false);
  const { run, busy, problem } = useAction(refresh);
  const project = projects.get(value.project);
  const invalid = fieldProblem(value);
  async function save(version: number) {
    let stale = false;
    const saved = await run(() =>
      request(path, {
        method: "PUT",
        body: JSON.stringify({
          title: value.title.trim(),
          project_id: value.project,
          due: value.due,
          priority: value.priority,
          ...details(value),
          version,
        }),
      }).catch((reason: unknown) => {
        stale =
          reason instanceof Error &&
          "status" in reason &&
          reason.status === 409;
        throw reason;
      }),
    );
    setConflict(stale);
    if (saved) close();
  }
  return (
    <Sheet
      title={"Modifica " + task.title}
      kind={(project?.name ?? "Attività") + ", modifica"}
      project={project}
      object="tasks"
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save(task.version);
        }}
      >
        <label className="field">
          Titolo
          <input
            className="input"
            value={value.title}
            maxLength={160}
            required
            onChange={({ target }) => set({ title: target.value })}
          />
        </label>
        <label className="field">
          Progetto
          <select
            className="input"
            value={value.project}
            disabled={task.shared}
            onChange={({ target }) => set({ project: target.value })}
          >
            {overview.projects
              .filter(
                ({ id, status }) =>
                  id === task.project_id || !closed.includes(status),
              )
              .map((choice) => (
                <option key={choice.id} value={choice.id}>
                  {choice.name}
                </option>
              ))}
          </select>
        </label>
        {task.shared && (
          <p className="quiet">
            È condivisa con chi gestisce il progetto, quindi resta qui.
          </p>
        )}
        <label className="field">
          Entro
          <input
            className="input"
            type="date"
            value={value.due}
            required
            onChange={({ target }) => set({ due: target.value })}
          />
        </label>
        <DetailFields value={value} set={set} />
        {task.series_ordinal && (
          <p className="quiet">
            Cambia solo questa: le altre ripetizioni restano come sono.
          </p>
        )}
        {conflict ? (
          <div className="problem" role="alert">
            <p>
              L’attività è cambiata altrove mentre scrivevi. Il tuo testo è
              ancora qui: scegli quale tenere.
            </p>
            <div className="actions">
              <button
                type="button"
                className="button"
                disabled={busy || Boolean(invalid)}
                onClick={() =>
                  void run(() => request<TaskDetails>(path)).then(
                    (latest) => latest && save(latest.value.version),
                  )
                }
              >
                Tieni il mio
              </button>
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() =>
                  void run(() => request<TaskDetails>(path)).then(
                    (latest) => latest && restart(latest.value),
                  )
                }
              >
                Usa l’altro e perdi il mio
              </button>
            </div>
          </div>
        ) : (
          <Problem>{invalid || problem}</Problem>
        )}
        <div className="actions">
          <button
            className="button primary"
            disabled={
              busy ||
              conflict ||
              !value.title.trim() ||
              !isDay(value.due) ||
              Boolean(invalid)
            }
          >
            Salva
          </button>
          <button type="button" className="button quiet-button" onClick={close}>
            Annulla
          </button>
        </div>
      </form>
    </Sheet>
  );
}
