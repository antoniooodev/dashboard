import { t } from "../../text";
import type { ProjectLook } from "../art";
import type { Attachments } from "../attachments";
import { sizeLabel } from "../documenti/files";
import { Reader, ReaderNotice } from "../reader/reader";
import { SheetStatus, useSheetFrame } from "../sheet";
import { useResource, useWorkspace } from "../workspace";

/**
 * A file of a note or a task. The key holds the kind, the item and the file.
 * These files have no versions, so changes go to a copy on the desk.
 */
export function AttachmentSheet({
  id: key,
  project,
}: {
  id: string;
  project?: ProjectLook;
}) {
  const { id: workspace, revision } = useWorkspace();
  const { replace } = useSheetFrame();
  const [kind, parent, id] = key.split("/");
  const known = (kind === "note" || kind === "task") && parent && id;
  const path = `workspaces/${workspace}/${kind}s/${parent}/attachments`;
  const { data, error, retry } = useResource<Attachments>(
    known ? path : null,
    revision,
  );
  const file = data?.files.find(
    (entry) => entry.id === id && entry.ready && !entry.trashed_at,
  );
  if (!file)
    return (
      <ReaderNotice title={t("File")} place={t("Attachment")}>
        <SheetStatus
          error={error ?? (!known || data ? 404 : undefined)}
          retry={retry}
        />
      </ReaderNotice>
    );
  return (
    <Reader
      file={{
        name: file.filename,
        href: `/api/v1/${path}/${id}`,
        version: file.file_revision,
      }}
      place={t("Attachment")}
      project={project}
      details={
        <>
          <dl className="facts">
            <dt>{t("Size")}</dt>
            <dd>{sizeLabel(file.size_bytes)}</dd>
          </dl>
          <button
            type="button"
            className="button"
            onClick={() => replace(kind + ":" + parent)}
          >
            {kind === "note" ? t("Open the note") : t("Open the task")}
          </button>
        </>
      }
    />
  );
}
