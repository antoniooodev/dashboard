import { useId, useState } from "react";
import { request } from "../../model";
import { type Message, msg, t } from "../../text";
import { ChoiceField, ProjectField, TitleField } from "../form-parts";
import { FreshSignIn, Problem, Sheet, SheetStatus } from "../sheet";
import { useAction, useWorkspace } from "../workspace";
import type { Directory, Folder } from "./files";

const scopes: [Folder["scope"], Message][] = [
  ["personal", msg("Only you")],
  ["project", msg("A project")],
  ["workspace", msg("The whole workspace")],
];

const levels: [Folder["classification"], Message, Message][] = [
  [
    "internal",
    msg("Internal"),
    msg("Search also reads the text of the files."),
  ],
  [
    "confidential",
    msg("Confidential"),
    msg("No links for people outside the workspace."),
  ],
  [
    "restricted",
    msg("Restricted"),
    msg(
      "No links for outsiders, and search doesn’t read the text of the files.",
    ),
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
      <Sheet title={t("Folder")} kind={t("Folder")} object="documents">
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
      title={folder?.name ?? t("New folder")}
      kind={folder ? t("Folder") : t("New folder")}
      project={chosen}
      object="documents"
      field={
        <TitleField
          form={form}
          label={t("Name")}
          placeholder={t("What is it called?")}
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
          {folder ? t("Save") : t("Create folder")}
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
          label={t("Who sees it")}
          value={draft.scope}
          choices={scopes
            .filter(([scope]) => scope !== "project" || options.length > 0)
            .map(([scope, name]) => [scope, t(name)] as const)}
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
            label={t("Others")}
            value={draft.access_mode}
            choices={[
              ["read", t("Can read")],
              ["edit", t("Can read and upload")],
            ]}
            change={(access_mode) => change({ access_mode })}
          />
        )}
        <ChoiceField
          label={t("Level")}
          value={draft.classification}
          choices={levels.map(([level, label]) => [level, t(label)] as const)}
          change={(classification) => change({ classification })}
        />
        <p className="quiet">
          {t(levels.find(([level]) => level === draft.classification)![2])}
        </p>
        <Problem>{problem}</Problem>
        {fresh && <FreshSignIn confirmed={clear} />}
        {done && <p role="status">{t("Saved.::folder")}</p>}
      </form>
    </Sheet>
  );
}
