import { useId, useRef, useState } from "react";
import { ApiError } from "../../model";
import { type Message, msg, t } from "../../text";
import { AreaObject, ProjectSolid } from "../art";
import { FileMark } from "../form-parts";
import { Sheet, SheetStatus } from "../sheet";
import { signIn } from "../../sign-in";
import { useWorkspace } from "../workspace";
import { uploadFile } from "./desk";
import { acceptedFiles, fileProblem, type Directory } from "./files";

interface Upload {
  id: string;
  file: File;
  folder: string | null;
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
  503: msg(
    "The antivirus check or the storage isn’t answering. Try again shortly.",
  ),
};

export function UploadSheet({
  folder: proposed,
  directory,
}: {
  folder: string;
  directory?: Directory;
}) {
  const { id: workspace, projects, refresh, open } = useWorkspace();
  const writable =
    directory?.folders.filter((item) => item.writable && !item.desk) ?? [];
  const [chosen, setChosen] = useState(proposed);
  /** Without a folder, files lie on the desk itself. */
  const folder = writable.find(({ id }) => id === chosen);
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
        const kept = await uploadFile(workspace, target, id, file);
        setUploads((list) =>
          list.map((item) =>
            item.id === id
              ? { ...item, folder: kept, state: "done", message: "" }
              : item,
          ),
        );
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
    if (busy) return;
    const batch = files.map((file): Upload => {
      const message = fileProblem(file);
      return {
        id: crypto.randomUUID(),
        file,
        folder: folder?.id ?? null,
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
      kind={folder?.name ?? t("Desk")}
      project={project}
      object="documents"
    >
      {!directory ? (
        <SheetStatus error={undefined} retry={() => undefined} />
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
                <option value="">{t("Desk")}</option>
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
            <p className="quiet">
              {t(
                "PDF, Word, Excel, PowerPoint, text and pictures up to 10 MB, ZIP up to 25 MB",
              )}
            </p>
            <button
              type="button"
              className="button"
              disabled={busy}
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
