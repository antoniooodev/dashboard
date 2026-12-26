import { useId, useState } from "react";
import {
  projectStatusLabels,
  request,
  type Project,
  type ProjectDetails,
} from "../../model";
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
  400: "Controlla nome, area, codice e date.",
  404: "Il progetto o il team scelto non è più disponibile.",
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
        403: "Non hai più il permesso di creare progetti qui.",
        409: "Questo codice è già di un altro progetto.",
      },
    );
    if (saved) created(saved.value.id);
  }
  return (
    <Sheet
      title="Nuovo progetto"
      kind="Nuovo progetto"
      project={text}
      field={
        overview.canCreateProject && (
          <TitleField
            form={form}
            label="Nome"
            placeholder="Come si chiama?"
            maxLength={100}
            value={text.name}
            change={(name) => setText({ ...text, name })}
          />
        )
      }
      foot={
        overview.canCreateProject && (
          <button form={form} className="button primary" disabled={busy}>
            Crea il progetto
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
              setText({
                ...text,
                // The name already typed says more than the one of the template.
                name: text.name || name,
                category,
                color,
                shape,
                description,
              })
            }
          />
          <ProjectFields value={text} change={setText} />
          <p className="quiet">
            Sarai responsabile del progetto. Dopo puoi aggiungere le persone.
          </p>
          <Problem>{problem}</Problem>
        </form>
      ) : (
        <p>Qui non hai il permesso di creare progetti.</p>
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
      title="Dettagli del progetto"
      kind={project?.name ?? "Progetto"}
      project={project}
      object="projects"
    >
      {data ? (
        <p>Solo chi è responsabile del progetto può modificarlo.</p>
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
        403: "Solo chi è responsabile del progetto può modificarlo.",
        409: "Il codice è già di un altro progetto, oppure la scheda è cambiata altrove.",
      },
    );
    if (!saved) return;
    setBase({ version: saved.value.version, fields });
    setText(fields);
    setDone(true);
  }
  return (
    <Sheet
      title="Dettagli del progetto"
      kind="Dettagli del progetto"
      project={text}
      field={
        <TitleField
          form={form}
          label="Nome"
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
          Salva le modifiche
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
              Carica la versione aggiornata e lascia le mie modifiche
            </button>
          </p>
        )}
        {done && !dirty && <p role="status">Salvato.</p>}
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
      label: "A che cosa serve",
      content: (
        <label className="field">
          A che cosa serve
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
      label: "Date",
      content: (
        <div className="when-fields">
          <label className="field">
            Dal
            <input
              className="input"
              type="date"
              value={value.starts_on}
              onChange={({ target }) => set({ starts_on: target.value })}
            />
          </label>
          <label className="field">
            Al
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
      label: "Codice",
      content: (
        <label className="field">
          Codice
          <input
            className="input"
            required={!generated}
            maxLength={36}
            pattern="[A-Za-z0-9][A-Za-z0-9_\-]*"
            title="Lettere, numeri e trattini, senza spazi"
            placeholder="Per esempio FARO-1"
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
        <label htmlFor={category}>Area</label>
        <input
          id={category}
          className="input"
          required
          maxLength={60}
          list={areas}
          placeholder="Per esempio Marketing"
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
          <label htmlFor={status}>Stato</label>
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
                {label}
              </option>
            ))}
          </select>
        </div>
      )}
      {teams.error !== undefined && !teams.data ? (
        <p>
          Non riesco a caricare i team.{" "}
          <button type="button" className="link" onClick={teams.retry}>
            Riprova
          </button>
        </p>
      ) : (
        options.length > 0 && (
          <div className="line-field">
            <label htmlFor={group}>Team</label>
            <select
              id={group}
              className="filter"
              value={value.team}
              onChange={({ target }) => set({ team: target.value })}
            >
              <option value="">Nessuno</option>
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
