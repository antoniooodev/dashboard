import { useId, useState } from "react";
import {
  projectStatusLabels,
  request,
  type Project,
  type ProjectDetails,
} from "../../model";
import { Problem, Sheet, SheetStatus } from "../sheet";
import { useAction, useReceipt, useResource, useWorkspace } from "../workspace";
import { projectCode } from "./project-list";

const colors = {
  blue: "Blu",
  violet: "Viola",
  teal: "Verde",
  amber: "Arancione",
} as const;
type Color = keyof typeof colors;

interface Fields {
  name: string;
  category: string;
  color: string;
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
  return (Object.keys(colors) as Color[]).reduce((best, color) =>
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
  const { id, profile, overview, refresh } = useWorkspace();
  const [text, setText] = useState<Fields>(() => ({
    name: title.slice(0, 100),
    category: "",
    color: freeColor(overview.projects),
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
      kind={profile.workspaces.find((entry) => entry.id === id)?.name ?? ""}
      color={text.color}
    >
      {overview.canCreateProject ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <Templates
            apply={({ name, category, color, description }) =>
              setText({
                ...text,
                // The name already typed says more than the one of the template.
                name: text.name || name,
                category,
                color,
                description,
              })
            }
          />
          <ProjectFields value={text} change={setText} />
          <p className="quiet">
            Sarai responsabile del progetto. Dopo puoi aggiungere le persone.
          </p>
          <Problem>{problem}</Problem>
          <div className="actions">
            <button className="button primary" disabled={busy}>
              Crea il progetto
            </button>
          </div>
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
      color={project?.color ?? "none"}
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
  const { refresh } = useWorkspace();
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
    <Sheet title="Dettagli del progetto" kind={latest.name} color={text.color}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <ProjectFields
          value={text}
          change={(next) => {
            setText(next);
            setDone(false);
          }}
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
        <div className="actions">
          <button className="button primary" disabled={busy || !dirty}>
            Salva le modifiche
          </button>
        </div>
      </form>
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
  return (
    <>
      <label className="field">
        Nome
        <input
          className="input"
          required
          maxLength={100}
          value={value.name}
          onChange={({ target }) => set({ name: target.value })}
        />
      </label>
      <div className="when-fields">
        <label className="field">
          Area
          <input
            className="input"
            required
            maxLength={60}
            list={areas}
            placeholder="Per esempio Marketing"
            value={value.category}
            onChange={({ target }) => set({ category: target.value })}
          />
        </label>
        <datalist id={areas}>
          {[...new Set(overview.projects.map(({ category }) => category))].map(
            (category) => (
              <option key={category} value={category} />
            ),
          )}
        </datalist>
        <label className="field">
          Codice
          <input
            className="input"
            required={!generated}
            maxLength={36}
            pattern="[A-Za-z0-9][A-Za-z0-9_\-]*"
            title="Lettere, numeri e trattini, senza spazi"
            placeholder="Facoltativo"
            autoComplete="off"
            value={value.code}
            onChange={({ target }) => set({ code: target.value })}
          />
        </label>
      </div>
      <fieldset className="plain">
        <legend>Colore</legend>
        <div className="swatches">
          {(Object.keys(colors) as Color[]).map((color) => (
            <button
              key={color}
              type="button"
              data-color={color}
              aria-pressed={value.color === color}
              onClick={() => set({ color })}
            >
              {colors[color]}
            </button>
          ))}
        </div>
      </fieldset>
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
      <div className="when-fields" data-whole>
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
      {edit && (
        <label className="field">
          Stato
          <select
            className="input"
            value={value.status}
            onChange={({ target }) =>
              set({ status: target.value as Fields["status"] })
            }
          >
            {Object.entries(projectStatusLabels).map(([status, label]) => (
              <option key={status} value={status}>
                {label}
              </option>
            ))}
          </select>
        </label>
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
          <label className="field">
            Team del workspace
            <select
              className="input"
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
          </label>
        )
      )}
    </>
  );
}

type TemplateFields = Pick<
  Fields,
  "name" | "category" | "color" | "description"
>;
interface Template {
  id: string;
  name: string;
  /** Shared templates list only their name. */
  fields?: TemplateFields;
}

/** Offers saved templates. Without any, a new project does not mention them. */
function Templates({ apply }: { apply: (fields: TemplateFields) => void }) {
  const { id } = useWorkspace();
  const path = `workspaces/${id}/templates/project`;
  const own = useResource<Template[]>(path, 0).data ?? [];
  const shared =
    useResource<{ items: Template[] }>(path + "/shared", 0).data?.items ?? [];
  const [chosen, setChosen] = useState("");
  const { run, busy, problem } = useAction(() => undefined);
  if (!own.length && !shared.length) return null;
  async function choose(value: string) {
    setChosen(value);
    const template = [...own, ...shared].find((entry) => entry.id === value);
    if (!template) return;
    const loaded = await run(async () =>
      template.fields
        ? template
        : request<Template>(`${path}/shared/${template.id}`),
    );
    if (loaded?.value.fields) apply(loaded.value.fields);
  }
  return (
    <>
      <label className="field">
        Parti da un modello
        <select
          className="input"
          value={chosen}
          disabled={busy}
          onChange={({ target }) => void choose(target.value)}
        >
          <option value="">Nessuno</option>
          {own.length > 0 && (
            <optgroup label="Tuoi">
              {own.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
            </optgroup>
          )}
          {shared.length > 0 && (
            <optgroup label="Del workspace">
              {shared.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </label>
      <Problem>{problem}</Problem>
    </>
  );
}
