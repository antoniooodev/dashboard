import { t } from "../../text";
import type { ProjectLook } from "../art";
import type { Attachments } from "../attachments";
import { sizeLabel } from "../documenti/files";
import { Icon } from "../icons";
import { Sheet, SheetStatus } from "../sheet";
import { useResource, useWorkspace } from "../workspace";
import { FilePreview } from "./file-preview";

/** A file of a note or a task. The key holds the kind, the item and the file. */
export function AttachmentSheet({
  id: key,
  project,
}: {
  id: string;
  project?: ProjectLook;
}) {
  const { id: workspace, revision, open } = useWorkspace();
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
      <Sheet
        title={t("Files")}
        kind={t("Attachment")}
        project={project}
        object="documents"
      >
        <SheetStatus
          error={error ?? (!known || data ? 404 : undefined)}
          retry={retry}
        />
      </Sheet>
    );
  const href = `/api/v1/${path}/${id}`;
  const place = kind + ":" + parent;
  return (
    <Sheet
      title={file.filename}
      kind={t("Attachment")}
      project={project}
      object="documents"
      wide
      foot={
        <>
          <button
            type="button"
            className="button"
            data-opens={place}
            onClick={() => open(place)}
          >
            {kind === "note" ? t("Open the note") : t("Open the task")}
          </button>
          <a className="button primary" href={href} download={file.filename}>
            <Icon name="download" size={18} />
            {t("Download")}
          </a>
        </>
      }
    >
      <FilePreview href={href} filename={file.filename} />
      <div>
        <dl className="facts">
          <dt>{t("Size")}</dt>
          <dd>{sizeLabel(file.size_bytes)}</dd>
        </dl>
      </div>
    </Sheet>
  );
}
