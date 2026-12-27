import { useId, useState } from "react";
import {
  type ChecklistItem,
  priorities,
  priorityLabel,
  request,
  type TaskDetails,
} from "../../model";
import { t } from "../../text";
import {
  ChoiceField,
  DayField,
  likelyDays,
  IconButton,
  Parts,
  ProjectField,
  TitleField,
  type Part,
} from "../form-parts";
import { Icon } from "../icons";
import {
  FreshSignIn,
  Problem,
  Sheet,
  SheetStatus,
  useSheetFrame,
} from "../sheet";
import { DurationField } from "../task/duration";
import { TemplateChoice } from "../templates";
import { addDays, isDay } from "../week";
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
    return t("Use at most 12 tags of 32 characters.");
  if (new Set(names.map((name) => name.toLowerCase())).size !== names.length)
    return t("A tag is written twice.");
  if (starts && isDay(due) && starts > due)
    return t("The start can’t come after the due date.");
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
      <legend>{t("Steps")}</legend>
      <ul className="step-fields">
        {steps.map((item, index) => (
          <li key={item.id}>
            <input
              className="input"
              aria-label={t("Step {index}", { index: index + 1 })}
              placeholder={t("Type, then press Enter for the next one")}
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
            <IconButton
              icon="close"
              label={t("Remove step {index}", { index: index + 1 })}
              onClick={() =>
                change(steps.filter((entry) => entry.id !== item.id))
              }
            />
          </li>
        ))}
      </ul>
      {steps.length < stepLimit && (
        <button
          type="button"
          className="button"
          onClick={() => change([...steps, step()])}
        >
          <Icon name="plus" size={16} />
          {t("Add a step")}
        </button>
      )}
    </fieldset>
  );
}

type Detail =
  "steps" | "description" | "starts" | "estimate" | "tags" | "milestone";
/** What each part goes back to when the reader removes it. */
const emptyDetails: Record<Detail, Partial<Fields>> = {
  steps: { steps: [] },
  description: { description: "" },
  starts: { starts: "" },
  estimate: { estimate: null },
  tags: { tags: "" },
  milestone: { milestone: false },
};
const filledDetails = (value: Fields) =>
  new Set<string>(
    (Object.keys(emptyDetails) as Detail[]).filter((name) =>
      name === "steps" ? value.steps.length : value[name],
    ),
  );

/** The parts that a task can have, shared by a new one and an old one. */
function detailParts(
  value: Fields,
  set: (change: Partial<Fields>) => void,
): Part<string>[] {
  return [
    {
      id: "steps",
      label: t("Steps"),
      content: (
        <StepFields steps={value.steps} change={(steps) => set({ steps })} />
      ),
    },
    {
      id: "description",
      label: t("Description"),
      content: (
        <label className="field">
          {t("Description")}
          <textarea
            className="input"
            rows={4}
            maxLength={4000}
            value={value.description}
            onChange={({ target }) => set({ description: target.value })}
          />
        </label>
      ),
    },
    {
      id: "starts",
      label: t("Start"),
      content: (
        <label className="field">
          {t("Start")}
          <input
            className="input"
            type="date"
            value={value.starts}
            onChange={({ target }) => set({ starts: target.value })}
          />
        </label>
      ),
    },
    {
      id: "estimate",
      label: t("Expected time"),
      content: (
        <DurationField
          legend={t("Expected time")}
          value={value.estimate}
          change={(estimate) => set({ estimate })}
        />
      ),
    },
    {
      id: "tags",
      label: t("Tags"),
      content: (
        <label className="field">
          {t("Tags, separated by commas")}
          <input
            className="input"
            maxLength={420}
            value={value.tags}
            onChange={({ target }) => set({ tags: target.value })}
          />
        </label>
      ),
    },
    {
      id: "milestone",
      label: t("Milestone"),
      content: (
        <label className="check">
          <input
            type="checkbox"
            role="switch"
            checked={value.milestone}
            onChange={({ target }) => set({ milestone: target.checked })}
          />
          <span>
            {t("It’s a project milestone")}
            <span className="quiet">{t("It shows in the project plan")}</span>
          </span>
        </label>
      ),
    },
  ];
}

const PriorityField = ({
  value,
  set,
}: {
  value: Fields;
  set: (change: Partial<Fields>) => void;
}) => (
  <ChoiceField
    label={t("Priority")}
    value={value.priority}
    choices={priorities.map((name) => [name, priorityLabel(name)] as const)}
    change={(priority) => set({ priority })}
  />
);
/** A task for the reader. The details wait as pills until they are needed. */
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
  const form = useId();
  const [open, setOpen] = useState<ReadonlySet<string>>(
    () => new Set(detailed ? ["steps", "description"] : []),
  );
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
      place="center"
      title={t("New task")}
      kind={t("New task")}
      project={project}
      object="tasks"
      foot={
        choices.length > 0 && (
          <button
            form={form}
            className="button primary"
            disabled={
              busy ||
              !value.title.trim() ||
              !isDay(value.due) ||
              !validRepeat(repeat) ||
              Boolean(invalid)
            }
          >
            {t("Add")}
          </button>
        )
      }
      field={
        choices.length > 0 && (
          <TitleField
            form={form}
            placeholder={t("What needs doing?")}
            value={value.title}
            change={(next) => set({ title: next })}
          />
        )
      }
    >
      {!choices.length ? (
        <p>
          {t(
            "To add a task, you need a project in progress that you take part in.",
          )}
        </p>
      ) : (
        <form
          id={form}
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <ProjectField
            value={value.project}
            choices={choices}
            change={(next) => set({ project: next })}
          />
          <DayField
            label={t("By::due")}
            value={value.due}
            days={likelyDays(today)}
            change={(due) => set({ due })}
          />
          <PriorityField value={value} set={set} />
          <TemplateChoice<TemplateFields>
            kind="task"
            apply={(template) => {
              const change = {
                priority: template.priority,
                description: template.description,
                tags: template.tags.join(", "),
                steps: template.checklist.map(step),
                milestone: template.milestone,
                estimate: template.estimated_minutes,
              };
              // A shared template arrives later, and the reader goes on typing.
              setValue((now) => ({
                ...now,
                ...change,
                title: now.title.trim() ? now.title : template.title,
              }));
              setOpen(filledDetails({ ...value, ...change }));
            }}
          />
          <Parts
            parts={[
              ...detailParts(value, set),
              {
                id: "repeat",
                label: t("Repetition"),
                content: <RepeatFields value={repeat} change={setRepeat} />,
              },
              ...(project?.joined
                ? [
                    {
                      id: "share",
                      label: t("Sharing"),
                      content: (
                        <label className="check">
                          <input
                            type="checkbox"
                            role="switch"
                            checked={share}
                            onChange={({ target }) => setShare(target.checked)}
                          />
                          <span>
                            {t("Share with the project managers")}
                            <span className="quiet">
                              {t("They can see it and assign it to others")}
                            </span>
                          </span>
                        </label>
                      ),
                    },
                  ]
                : []),
            ]}
            open={open}
            toggle={(part) => {
              const closing = open.has(part);
              const next = new Set(open);
              if (closing) next.delete(part);
              else next.add(part);
              setOpen(next);
              if (part === "repeat") setRepeat(noRepeat);
              else if (part === "share") setShare(!closing);
              else if (part === "milestone") set({ milestone: !closing });
              else if (closing) set(emptyDetails[part as Detail]);
              else if (part === "steps") set({ steps: [step()] });
            }}
          />
          <p className="quiet">
            {recurrence && validRepeat(repeat)
              ? t("{count} tasks will be created, all assigned to you.", {
                  count: repeat.count,
                })
              : t("The task is assigned to you.")}
          </p>
          {fresh && (
            <FreshSignIn
              reason={t(
                "To share the task, you need a recent sign-in with two-step verification. Confirm, then add it again.",
              )}
              confirmed={clear}
            />
          )}
          <Problem>{invalid || problem}</Problem>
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
      <Sheet
        place="center"
        title={t("Edit task")}
        kind={t("Task")}
        object="tasks"
      >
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
  const { overview, projects, today, refresh } = useWorkspace();
  const { close } = useSheetFrame();
  const form = useId();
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
  // The description is always at hand, because most changes touch it.
  const [open, setOpen] = useState<ReadonlySet<string>>(
    () => new Set([...filledDetails(value), "description"]),
  );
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
      place="center"
      title={t("Edit {title}", { title: task.title })}
      kind={t("{project}, editing", { project: project?.name ?? t("Tasks") })}
      project={project}
      object="tasks"
      foot={
        <>
          {" "}
          <button type="button" className="button" onClick={close}>
            {t("Cancel")}
          </button>
          <button
            form={form}
            className="button primary"
            disabled={
              busy ||
              conflict ||
              !value.title.trim() ||
              !isDay(value.due) ||
              Boolean(invalid)
            }
          >
            {t("Save")}
          </button>
        </>
      }
      field={
        <TitleField
          form={form}
          value={value.title}
          change={(title) => set({ title })}
        />
      }
    >
      <form
        id={form}
        onSubmit={(event) => {
          event.preventDefault();
          void save(task.version);
        }}
      >
        <ProjectField
          value={value.project}
          disabled={task.shared}
          choices={overview.projects.filter(
            ({ id, status }) =>
              id === task.project_id || !closed.includes(status),
          )}
          change={(next) => set({ project: next })}
        />
        {task.shared && (
          <p className="quiet">
            {t("It’s shared with the project managers, so it stays here.")}
          </p>
        )}
        <DayField
          label={t("By::due")}
          value={value.due}
          days={likelyDays(today)}
          change={(due) => set({ due })}
        />
        <PriorityField value={value} set={set} />
        <Parts
          parts={detailParts(value, set)}
          open={open}
          toggle={(part) => {
            const closing = open.has(part);
            const next = new Set(open);
            if (closing) next.delete(part);
            else next.add(part);
            setOpen(next);
            if (closing) set(emptyDetails[part as Detail]);
            else if (part === "steps") set({ steps: [step()] });
            else if (part === "milestone") set({ milestone: true });
          }}
        />
        {task.series_ordinal && (
          <p className="quiet">
            {t(
              "Only this one changes: the other repetitions stay as they are.",
            )}
          </p>
        )}
        {conflict ? (
          <div className="problem" role="alert">
            <p>
              {t(
                "The task changed elsewhere while you were writing. Your text is still here: choose which one to keep.",
              )}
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
                {t("Keep mine")}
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
                {t("Use the other one and lose mine")}
              </button>
            </div>
          </div>
        ) : (
          <Problem>{invalid || problem}</Problem>
        )}
      </form>
    </Sheet>
  );
}
