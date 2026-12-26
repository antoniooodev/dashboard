import { useId, useState } from "react";
import { request } from "../../model";
import { ChoiceField, ProjectField, TitleField } from "../form-parts";
import { FreshSignIn, Problem, Sheet, SheetStatus } from "../sheet";
import { useAction, useWorkspace } from "../workspace";
import type { Directory, Folder } from "./files";

const scopes: [Folder["scope"], string][] = [
  ["personal", "Solo tu"],
  ["project", "Un progetto"],
  ["workspace", "Tutto il workspace"],
];

const levels: [Folder["classification"], string, string][] = [
  ["internal", "Interno", "I file si possono cercare anche nel testo."],
  [
    "confidential",
    "Riservato",
    "Nessun link per persone esterne al workspace.",
  ],
  [
    "restricted",
    "Ristretto",
    "Nessun link per esterni, e la ricerca non legge il testo dei file.",
  ],
];

/** Creates a folder, or changes one that the reader owns. */
export function FolderSheet({
  id,
  project,
  directory,
  created,
}: {
  id: string;
  /** The project on screen, proposed for a new folder. */
  project: string;
  directory?: Directory;
  created: (folder: string) => void;
}) {
  const folder = directory?.folders.find((item) => item.id === id);
  if (!directory || (id !== "new" && !folder?.owned))
    return (
      <Sheet title="Cartella" kind="Cartella" object="documents">
        <SheetStatus
          error={directory ? 404 : undefined}
          retry={() => undefined}
        />
      </Sheet>
    );
  return (
    <FolderForm
      key={folder?.revision ?? 0}
      folder={folder}
      project={project}
      options={directory.projects}
      created={created}
    />
  );
}

function FolderForm({
  folder,
  project,
  options,
  created,
}: {
  folder?: Folder;
  project: string;
  options: Directory["projects"];
  created: (folder: string) => void;
}) {
  const { id: workspace, projects, refresh } = useWorkspace();
  const form = useId();
  const proposed = options.some(({ id }) => id === project) ? project : "";
  // A repeated request must not create a second folder.
  const [newId] = useState(() => crypto.randomUUID());
  const [draft, setDraft] = useState({
    name: folder?.name ?? "",
    scope: folder?.scope ?? (proposed ? "project" : "personal"),
    project_id: folder?.project_id ?? (proposed || null),
    access_mode: folder?.access_mode ?? "read",
    classification: folder?.classification ?? "internal",
  });
  const [done, setDone] = useState(false);
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const change = (next: Partial<typeof draft>) =>
    setDraft({ ...draft, ...next });
  async function save() {
    const target = folder?.id ?? newId;
    const saved = await run(() =>
      request(`workspaces/${workspace}/storage/folders/${target}`, {
        method: "PUT",
        body: JSON.stringify({ ...draft, revision: folder?.revision ?? 0 }),
      }),
    );
    if (!saved) return;
    if (folder) setDone(true);
    else created(target);
  }
  const chosen =
    draft.scope === "project"
      ? projects.get(draft.project_id ?? "")
      : undefined;
  return (
    <Sheet
      title={folder?.name ?? "Nuova cartella"}
      kind={folder ? "Cartella" : "Nuova cartella"}
      project={chosen}
      object="documents"
      field={
        <TitleField
          form={form}
          label="Nome"
          placeholder="Come si chiama?"
          value={draft.name}
          maxLength={100}
          change={(name) => change({ name })}
        />
      }
      foot={
        <button
          form={form}
          className="button primary"
          disabled={
            busy ||
            !draft.name.trim() ||
            (draft.scope === "project" && !draft.project_id)
          }
        >
          {folder ? "Salva" : "Crea cartella"}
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
        <ChoiceField
          label="La vede"
          value={draft.scope}
          choices={scopes.filter(
            ([scope]) => scope !== "project" || options.length > 0,
          )}
          change={(scope) =>
            change({
              scope,
              project_id:
                scope === "project" ? proposed || options[0].id : null,
              ...(scope === "personal" && { access_mode: "read" }),
            })
          }
        />
        {draft.scope === "project" && (
          <ProjectField
            value={draft.project_id ?? ""}
            choices={options.map((option) => ({
              color: "none",
              shape: null,
              ...projects.get(option.id),
              ...option,
            }))}
            change={(project_id) => change({ project_id })}
          />
        )}
        {draft.scope !== "personal" && (
          <ChoiceField
            label="Gli altri"
            value={draft.access_mode}
            choices={[
              ["read", "Leggono"],
              ["edit", "Leggono e caricano"],
            ]}
            change={(access_mode) => change({ access_mode })}
          />
        )}
        <ChoiceField
          label="Livello"
          value={draft.classification}
          choices={levels.map(([level, label]) => [level, label] as const)}
          change={(classification) => change({ classification })}
        />
        <p className="quiet">
          {levels.find(([level]) => level === draft.classification)![2]}
        </p>
        <Problem>{problem}</Problem>
        {fresh && <FreshSignIn confirmed={clear} />}
        {done && <p role="status">Salvata.</p>}
      </form>
    </Sheet>
  );
}
