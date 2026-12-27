import { useId, useState } from "react";
import {
  projectStatusLabels,
  request,
  type Project,
  type ProjectDetails,
} from "../../model";
import { msg, t } from "../../text";
import { Parts, TitleField, type Part } from "../form-parts";
import { LookField } from "../shape-picker";
import { projectColors, type ProjectColor } from "../shapes";
import { Problem, Sheet, SheetStatus } from "../sheet";
import { TemplateChoice, TemplateManager } from "../templates";
import { useAction, useReceipt, useResource, useWorkspace } from "../workspace";
import { projectCode } from "./project-list";

interface Fields {
  name: string;
  category: string;
  color: string;
  shape: string | null;
  code: string;
  description: string;
  status: Project["status"];
  starts_on: string;
  ends_on: string;
  team: string;
}
const fieldsOf = (details: ProjectDetails): Fields => ({
  name: details.name,
  category: details.category,
  color: details.color,
  shape: details.shape ?? null,
  code: projectCode(details),
  description: details.description,
  status: details.status,
  starts_on: details.starts_on ?? "",
  ends_on: details.ends_on ?? "",
  team: details.workspace_team?.id ?? "",
});
const tidy = (fields: Fields): Fields => ({
  ...fields,
  name: fields.name.trim(),
  category: fields.category.trim(),
  code: fields.code.trim().toUpperCase(),
});
/** Every field but the team, which each form sends on its own terms. */
const bodyOf = (fields: Fields) => ({
  name: fields.name,
  category: fields.category,
  color: fields.color,
  shape: fields.shape,
  ...(fields.code && { code: fields.code }),
  description: fields.description,
  status: fields.status,
  starts_on: fields.starts_on || null,
  ends_on: fields.ends_on || null,
});
const messages = {
  400: msg("Check name, area, code and dates."),
  404: msg("The chosen project or team is no longer available."),
};

/** The color that the fewest open projects use tells the new one apart. */
function freeColor(projects: Project[]) {
  const uses = (color: string) =>
    projects.filter(
      (project) => project.color === color && project.status === "active",
    ).length;
  return (Object.keys(projectColors) as ProjectColor[]).reduce((best, color) =>
    uses(color) < uses(best) ? color : best,
  );
}

export function NewProjectSheet({
  title = "",
  created,
}: {
  title?: string;
  created: (project: string) => void;
}) {
  const { id, overview, refresh } = useWorkspace();
  const form = useId();
  const [text, setText] = useState<Fields>(() => ({
    name: title.slice(0, 100),
    category: "",
    color: freeColor(overview.projects),
    shape: null,
    code: "",
    description: "",
    status: "active",
    starts_on: "",
    ends_on: "",
    team: "",
  }));
  const { run, busy, problem } = useAction(refresh);
  const receipt = useReceipt();
  async function save() {
    const fields = tidy(text);
    const body = JSON.stringify({
      ...bodyOf(fields),
      ...(fields.team && { workspace_team_id: fields.team }),
    });
    const saved = await run(
      () =>
        request<{ id: string }>(`workspaces/${id}/projects`, {
          method: "POST",
          headers: receipt(body),
          body,
        }),
      {
        ...messages,
        403: msg("You no longer have permission to create projects here."),
        409: msg("Another project already has this code."),
      },
    );
    if (saved) created(saved.value.id);
  }
  return (
    <Sheet
      place="center"
      title={t("New project")}
      kind={t("New project")}
      project={text}
      field={
        overview.canCreateProject && (
          <TitleField
            form={form}
            label={t("Name")}
            placeholder={t("What is it called?")}
            maxLength={100}
            value={text.name}
            change={(name) => setText((now) => ({ ...now, name }))}
          />
        )
      }
      foot={
        overview.canCreateProject && (
          <button form={form} className="button primary" disabled={busy}>
            {t("Create the project")}
          </button>
        )
      }
    >
      {overview.canCreateProject ? (
        <form
          id={form}
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <TemplateChoice<TemplateFields>
            kind="project"
            apply={({ name, category, color, shape = null, description }) =>
              // A shared template arrives later, and the reader goes on typing.
              setText((now) => ({
                ...now,
                // The name already typed says more than the one of the template.
                name: now.name || name,
                category,
                color,
                shape,
                description,
              }))
            }
          />
          <ProjectFields value={text} change={setText} />
          <p className="quiet">
            {t("You’ll be the project lead. You can add people later.")}
          </p>
          <Problem>{problem}</Problem>
        </form>
      ) : (
        <p>{t("You don’t have permission to create projects here.")}</p>
      )}
    </Sheet>
  );
}

export function EditProjectSheet({ id }: { id: string }) {
  const { id: workspace, projects, revision } = useWorkspace();
  const path = `workspaces/${workspace}/projects/${id}/details`;
  const { data, error, retry } = useResource<ProjectDetails>(path, revision);
  if (data?.can_edit) return <EditForm path={path} latest={data} />;
  const project = projects.get(id);
  return (
    <Sheet
      place="center"
      title={t("Project details")}
      kind={project?.name ?? t("Project")}
      project={project}
      object="projects"
    >
      {data ? (
        <p>{t("Only the project lead can edit it.")}</p>
      ) : (
        <SheetStatus error={error} retry={retry} />
      )}
    </Sheet>
  );
}

function EditForm({ path, latest }: { path: string; latest: ProjectDetails }) {
  const { overview, refresh } = useWorkspace();
  const [base, setBase] = useState(() => ({
    version: latest.version,
    fields: fieldsOf(latest),
  }));
  const [text, setText] = useState(base.fields);
  const [done, setDone] = useState(false);
  const { run, busy, problem } = useAction(refresh);
  const dirty = JSON.stringify(text) !== JSON.stringify(base.fields);
  const outdated = latest.version > base.version;
  function adopt() {
    const fields = fieldsOf(latest);
    setBase({ version: latest.version, fields });
    setText(fields);
  }
  // Typed text is never replaced without asking.
  if (outdated && !dirty) adopt();

  const form = useId();
  function update(next: Fields) {
    setText(next);
    setDone(false);
  }
  async function save() {
    setDone(false);
    const fields = tidy(text);
    const saved = await run(
      () =>
        request<{ version: number }>(path, {
          method: "PUT",
          body: JSON.stringify({
            // The service requires a code, also when it generated the current one.
            code: latest.code,
            ...bodyOf(fields),
            // A team that the reader cannot see stays unless they choose one.
            ...(fields.team !== base.fields.team && {
              workspace_team_id: fields.team || null,
            }),
            version: base.version,
          }),
        }),
      {
        ...messages,
        403: msg("Only the project lead can edit it."),
        409: msg(
          "Another project already has this code, or the details have changed elsewhere.",
        ),
      },
    );
    if (!saved) return;
    setBase({ version: saved.value.version, fields });
    setText(fields);
    setDone(true);
  }
  return (
    <Sheet
      place="center"
      title={t("Project details")}
      kind={t("Project details")}
      project={text}
      field={
        <TitleField
          form={form}
          label={t("Name")}
          maxLength={100}
          value={text.name}
          change={(name) => update({ ...text, name })}
        />
      }
      foot={
        <button
          form={form}
          className="button primary"
          disabled={busy || !dirty}
        >
          {t("Save the changes")}
        </button>
      }
    >
      <form
        id={form}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <ProjectFields
          value={text}
          change={update}
          team={latest.workspace_team}
          generated={!projectCode(latest)}
          edit
        />
        <Problem>{problem}</Problem>
        {outdated && (
          <p>
            <button type="button" className="link" onClick={adopt}>
              {t("Load the updated version and drop my changes")}
            </button>
          </p>
        )}
        {done && !dirty && <p role="status">{t("Saved.")}</p>}
      </form>
      {overview.canCreateProject && (
        <TemplateManager
          kind="project"
          name={latest.name}
          fields={(): TemplateFields => {
            const { name, category, color, shape, description } = tidy(text);
            return {
              name,
              category,
              color,
              ...(shape && { shape }),
              description,
            };
          }}
        />
      )}
    </Sheet>
  );
}

function ProjectFields({
  value,
  change,
  team,
  generated = true,
  edit = false,
}: {
  value: Fields;
  change: (value: Fields) => void;
  team?: ProjectDetails["workspace_team"];
  /** The service chooses the code when nobody typed one. */
  generated?: boolean;
  edit?: boolean;
}) {
  const { id, overview } = useWorkspace();
  const areas = useId();
  const category = useId();
  const status = useId();
  const group = useId();
  // An existing project shows every detail, because most changes touch them.
  const [opened, setOpened] = useState<ReadonlySet<Detail>>(
    () => new Set(edit ? ["description", "dates", "code"] : []),
  );
  const teams = useResource<{ id: string; name: string }[]>(
    `workspaces/${id}/projects/team-options`,
    0,
  );
  const set = (next: Partial<Fields>) => change({ ...value, ...next });
  const options = [
    ...(team && !teams.data?.some((option) => option.id === team.id)
      ? [team]
      : []),
    ...(teams.data ?? []),
  ];
  const parts: Part<Detail>[] = [
    {
      id: "description",
      label: t("What it’s for::project"),
      content: (
        <label className="field">
          {t("What it’s for::project")}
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
      id: "dates",
      label: t("Dates"),
      content: (
        <div className="when-fields">
          <label className="field">
            {t("From::day")}
            <input
              className="input"
              type="date"
              value={value.starts_on}
              onChange={({ target }) => set({ starts_on: target.value })}
            />
          </label>
          <label className="field">
            {t("To::day")}
            <input
              className="input"
              type="date"
              min={value.starts_on || undefined}
              value={value.ends_on}
              onChange={({ target }) => set({ ends_on: target.value })}
            />
          </label>
        </div>
      ),
    },
    {
      id: "code",
      label: t("Code"),
      content: (
        <label className="field">
          {t("Code")}
          <input
            className="input"
            required={!generated}
            maxLength={36}
            pattern="[A-Za-z0-9][A-Za-z0-9_\-]*"
            title={t("Letters, numbers and hyphens, without spaces")}
            placeholder={t("For example BEACON-1")}
            autoComplete="off"
            value={value.code}
            onChange={({ target }) => set({ code: target.value })}
          />
        </label>
      ),
    },
  ];
  const filled = new Set(opened);
  if (value.description) filled.add("description");
  if (value.starts_on || value.ends_on) filled.add("dates");
  if (value.code) filled.add("code");
  return (
    <>
      <LookField value={value} change={set} />
      <div className="line-field">
        <label htmlFor={category}>{t("Area::project")}</label>
        <input
          id={category}
          className="input"
          required
          maxLength={60}
          list={areas}
          placeholder={t("For example Marketing")}
          value={value.category}
          onChange={({ target }) => set({ category: target.value })}
        />
        <datalist id={areas}>
          {[
            ...new Set(overview.projects.map((project) => project.category)),
          ].map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
      </div>
      {edit && (
        <div className="line-field">
          <label htmlFor={status}>{t("Status")}</label>
          <select
            id={status}
            className="filter"
            value={value.status}
            onChange={({ target }) =>
              set({ status: target.value as Fields["status"] })
            }
          >
            {Object.entries(projectStatusLabels).map(([name, label]) => (
              <option key={name} value={name}>
                {t(label)}
              </option>
            ))}
          </select>
        </div>
      )}
      {teams.error !== undefined && !teams.data ? (
        <p>
          {t("Couldn’t load the teams.")}{" "}
          <button type="button" className="link" onClick={teams.retry}>
            {t("Try again")}
          </button>
        </p>
      ) : (
        options.length > 0 && (
          <div className="line-field">
            <label htmlFor={group}>{t("Team")}</label>
            <select
              id={group}
              className="filter"
              value={value.team}
              onChange={({ target }) => set({ team: target.value })}
            >
              <option value="">{t("None::team")}</option>
              {options.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </select>
          </div>
        )
      )}
      <Parts
        parts={parts}
        open={filled}
        toggle={(part) => {
          const next = new Set(opened);
          if (filled.has(part)) {
            next.delete(part);
            set(emptyDetails[part]);
          } else next.add(part);
          setOpened(next);
        }}
      />
    </>
  );
}

type Detail = "description" | "dates" | "code";
/** What each part goes back to when the reader removes it. */
const emptyDetails: Record<Detail, Partial<Fields>> = {
  description: { description: "" },
  dates: { starts_on: "", ends_on: "" },
  code: { code: "" },
};

type TemplateFields = Pick<
  Fields,
  "name" | "category" | "color" | "description"
> & { shape?: string };
