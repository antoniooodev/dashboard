import { useState } from "react";
import { request } from "../../model";
import { FreshSignIn, Problem, Sheet, SheetStatus } from "../sheet";
import { useAction, useWorkspace } from "../workspace";
import type { Directory, Folder } from "./files";

const scopes: [Folder["scope"], string][] = [
  ["personal", "Solo tu"],
  ["project", "Un progetto"],
  ["workspace", "Tutto il workspace"],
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
  const { projects } = useWorkspace();
  const folder = directory?.folders.find((item) => item.id === id);
  const place = projects.get(folder?.project_id ?? project);
  const title = id === "new" ? "Nuova cartella" : (folder?.name ?? "Cartella");
  return (
    <Sheet title={title} kind="Cartella" project={place} object="documents">
      {!directory ? (
        <SheetStatus error={undefined} retry={() => undefined} />
      ) : id !== "new" && !folder?.owned ? (
        <SheetStatus error={404} retry={() => undefined} />
      ) : (
        <FolderForm
          key={folder?.revision ?? 0}
          folder={folder}
          project={project}
          options={directory.projects}
          created={created}
        />
      )}
    </Sheet>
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
  const { id: workspace, refresh } = useWorkspace();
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
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <label className="field">
        Nome
        <input
          className="input"
          value={draft.name}
          maxLength={100}
          required
          onChange={(event) => change({ name: event.target.value })}
        />
      </label>
      <div className="choices" role="group" aria-label="Chi la vede">
        {scopes.map(([scope, label]) => (
          <button
            key={scope}
            type="button"
            aria-pressed={draft.scope === scope}
            disabled={scope === "project" && !options.length}
            onClick={() =>
              change({
                scope,
                project_id: scope === "project" ? proposed || null : null,
                ...(scope === "personal" && { access_mode: "read" }),
              })
            }
          >
            {label}
          </button>
        ))}
      </div>
      {draft.scope === "project" && (
        <label className="field">
          Progetto
          <select
            className="input"
            required
            value={draft.project_id ?? ""}
            onChange={(event) =>
              change({ project_id: event.target.value || null })
            }
          >
            <option value="">Scegli</option>
            {options.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
      )}
      {draft.scope !== "personal" && (
        <label className="field">
          Gli altri possono
          <select
            className="input"
            value={draft.access_mode}
            onChange={(event) =>
              change({
                access_mode: event.target.value === "edit" ? "edit" : "read",
              })
            }
          >
            <option value="read">Leggere i file</option>
            <option value="edit">Leggere, caricare e sostituire i file</option>
          </select>
        </label>
      )}
      <label className="field">
        Livello di riservatezza
        <select
          className="input"
          value={draft.classification}
          onChange={(event) =>
            change({
              classification: event.target.value as Folder["classification"],
            })
          }
        >
          <option value="internal">Interno</option>
          <option value="confidential">
            Riservato, senza link per esterni
          </option>
          <option value="restricted">
            Ristretto, anche escluso dalla ricerca nel testo
          </option>
        </select>
      </label>
      <Problem>{problem}</Problem>
      {fresh && <FreshSignIn confirmed={clear} />}
      <div className="actions">
        <button
          className="button primary"
          disabled={
            busy ||
            !draft.name.trim() ||
            (draft.scope === "project" && !draft.project_id)
          }
        >
          {folder ? "Salva" : "Crea cartella"}
        </button>
      </div>
      {done && <p role="status">Salvata.</p>}
    </form>
  );
}
