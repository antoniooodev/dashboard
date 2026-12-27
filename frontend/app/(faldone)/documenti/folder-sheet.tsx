import { useId, useState } from "react";
import { request } from "../../model";
import { type Message, msg, t } from "../../text";
import { ChoiceField, ProjectField, TitleField } from "../form-parts";
import { FreshSignIn, Problem, Sheet, SheetStatus } from "../sheet";
import { useAction, useWorkspace } from "../workspace";
import { folderFacts, type Directory, type Folder } from "./files";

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

/** The name of a folder and who sees it. The desk creates new ones in place. */
export function FolderSheet({
  id,
  directory,
}: {
  id: string;
  directory?: Directory;
}) {
  const folder = directory?.folders.find((item) => item.id === id);
  const around = directory?.folders.find(
    (item) => item.id === folder?.parent_id,
  );
  const project = useWorkspace().projects.get(folder?.project_id ?? "");
  if (directory && folder && (!folder.owned || around))
    return (
      <Sheet
        title={folder.name}
        kind={t("Folder")}
        project={project}
        object="documents"
      >
        <div>
          <p>{folderFacts(folder, project?.name)}.</p>
          {around && (
            <p className="quiet">
              {t(
                "It’s inside “{folder}”, so the same people see it. To change that, move it to the desk.",
                { folder: around.name },
              )}
            </p>
          )}
        </div>
      </Sheet>
    );
  if (!directory || !folder)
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
      key={folder.revision}
      folder={folder}
      options={directory.projects}
    />
  );
}

function FolderForm({
  folder,
  options,
}: {
  folder: Folder;
  options: Directory["projects"];
}) {
  const { id: workspace, projects, refresh } = useWorkspace();
  const form = useId();
  const [draft, setDraft] = useState({
    name: folder.name,
    scope: folder.scope,
    project_id: folder.project_id,
    access_mode: folder.access_mode,
    classification: folder.classification,
  });
  const [done, setDone] = useState(false);
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const change = (next: Partial<typeof draft>) =>
    setDraft({ ...draft, ...next });
  async function save() {
    const saved = await run(() =>
      request(`workspaces/${workspace}/storage/folders/${folder.id}`, {
        method: "PUT",
        body: JSON.stringify({ ...draft, revision: folder.revision }),
      }),
    );
    if (saved) setDone(true);
  }
  const chosen =
    draft.scope === "project"
      ? projects.get(draft.project_id ?? "")
      : undefined;
  return (
    <Sheet
      title={folder.name}
      kind={t("Folder")}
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
          {t("Save")}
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
              project_id: scope === "project" ? options[0].id : null,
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
