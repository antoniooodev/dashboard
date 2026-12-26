import { useId, useRef, useState } from "react";
import { ApiError, request } from "../../model";
import { type Message, msg, t } from "../../text";
import { AreaObject, ProjectSolid } from "../art";
import { FileMark } from "../form-parts";
import { Sheet, SheetStatus } from "../sheet";
import { signIn } from "../../sign-in";
import { useWorkspace } from "../workspace";
import { acceptedFiles, fileProblem, readFile, type Directory } from "./files";

interface Upload {
  id: string;
  file: File;
  folder: string;
  state: "waiting" | "done" | "failed";
  message: string;
}
const failures: Record<number, Message> = {
  400: msg(
    "File refused: the content doesn’t match the type, or the antivirus blocked it.",
  ),
  403: msg("You can no longer upload to this folder."),
  404: msg("You can no longer upload to this folder."),
  413: msg("The workspace has no space left."),
  503: msg("The antivirus check isn’t answering. Try again shortly."),
};

export function UploadSheet({
  folder: proposed,
  directory,
}: {
  folder: string;
  directory?: Directory;
}) {
  const { id: workspace, projects, refresh, open } = useWorkspace();
  const writable = directory?.folders.filter((item) => item.writable) ?? [];
  const [chosen, setChosen] = useState(proposed);
  const folder =
    writable.find(({ id }) => id === chosen) ??
    (writable.length === 1 ? writable[0] : undefined);
  const project = projects.get(folder?.project_id ?? "");
  const field = useId();
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  /** Sends files one at a time. A retry keeps the file's identifier. */
  async function send(batch: Upload[]) {
    setBusy(true);
    const mark = (id: string, state: Upload["state"], message: string) =>
      setUploads((list) =>
        list.map((item) =>
          item.id === id ? { ...item, state, message } : item,
        ),
      );
    for (const { id, file, folder: target } of batch) {
      mark(id, "waiting", "");
      try {
        await request(
          `workspaces/${workspace}/storage/folders/${target}/files/${id}`,
          {
            method: "PUT",
            body: JSON.stringify({
              filename: file.name,
              data: await readFile(file),
            }),
          },
        );
        mark(id, "done", "");
      } catch (reason) {
        const status = reason instanceof ApiError ? reason.status : 0;
        if (status === 401) return signIn();
        mark(id, "failed", t(failures[status] ?? msg("Upload failed.")));
      }
    }
    setBusy(false);
    refresh();
  }
  function add(files: File[]) {
    if (!folder || busy) return;
    const batch = files.map((file): Upload => {
      const message = fileProblem(file);
      return {
        id: crypto.randomUUID(),
        file,
        folder: folder.id,
        state: message ? "failed" : "waiting",
        message,
      };
    });
    setUploads((list) => [...list, ...batch]);
    void send(batch.filter(({ state }) => state === "waiting"));
  }
  return (
    <Sheet
      title={t("Upload files")}
      kind={folder?.name ?? t("Files")}
      project={project}
      object="documents"
    >
      {!directory ? (
        <SheetStatus error={undefined} retry={() => undefined} />
      ) : !writable.length ? (
        <div>
          <p>{t("Files live in folders. Create one to start.")}</p>
          <div className="actions">
            <button
              type="button"
              className="button primary"
              onClick={() => open("folder:new")}
            >
              {t("New folder")}
            </button>
          </div>
        </div>
      ) : (
        <div>
          <div className="line-field">
            <label htmlFor={field}>{t("Folder")}</label>
            <span className="solid-select">
              {project ? (
                <ProjectSolid project={project} />
              ) : (
                <AreaObject name="documents" />
              )}
              <select
                id={field}
                className="filter"
                value={folder?.id ?? ""}
                disabled={busy}
                onChange={(event) => setChosen(event.target.value)}
              >
                {!folder && <option value="">{t("Choose")}</option>}
                {writable.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </span>
          </div>
          <div
            className="drop tall"
            data-over={over || undefined}
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes("Files")) return;
              event.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(event) => {
              event.preventDefault();
              setOver(false);
              add([...event.dataTransfer.files]);
            }}
          >
            <AreaObject name="documents" />
            <strong>{t("Drag files here")}</strong>
            <p className="quiet">{t("TXT, MD, PNG or PDF, up to 2 MB each")}</p>
            <button
              type="button"
              className="button"
              disabled={!folder || busy}
              onClick={() => picker.current?.click()}
            >
              {t("Choose files")}
            </button>
            <input
              ref={picker}
              type="file"
              hidden
              multiple
              aria-label={t("Files to upload")}
              accept={acceptedFiles}
              onChange={(event) => {
                const files = [...(event.target.files ?? [])];
                event.target.value = "";
                add(files);
              }}
            />
          </div>
          <ul className="settings-list" aria-live="polite">
            {uploads.map((upload) => (
              <li key={upload.id} data-state={upload.state}>
                <FileMark name={upload.file.name} />
                <div>
                  <strong>{upload.file.name}</strong>
                  <span>
                    {upload.state === "done"
                      ? t("Uploaded")
                      : upload.state === "waiting"
                        ? t("Checking and uploading…")
                        : upload.message}
                  </span>
                </div>
                {upload.state === "done" ? (
                  <button
                    type="button"
                    className="button"
                    aria-label={t("Open {name}", { name: upload.file.name })}
                    onClick={() => open(`file:${upload.folder}/${upload.id}`)}
                  >
                    {t("Open")}
                  </button>
                ) : (
                  upload.state === "failed" &&
                  !fileProblem(upload.file) && (
                    <button
                      type="button"
                      className="button"
                      disabled={busy}
                      aria-label={t("Try again with {name}", {
                        name: upload.file.name,
                      })}
                      onClick={() => void send([upload])}
                    >
                      {t("Try again")}
                    </button>
                  )
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Sheet>
  );
}
