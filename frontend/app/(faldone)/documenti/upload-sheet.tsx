import { useId, useRef, useState } from "react";
import { ApiError, request } from "../../model";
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
const failures: Record<number, string> = {
  400: "File rifiutato: il contenuto non corrisponde al tipo, oppure l’antivirus l’ha bloccato.",
  403: "Non puoi più caricare in questa cartella.",
  404: "Non puoi più caricare in questa cartella.",
  413: "Lo spazio del workspace è finito.",
  503: "Il controllo antivirus non risponde. Riprova tra poco.",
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
        mark(id, "failed", failures[status] ?? "Caricamento non riuscito.");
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
      title="Carica file"
      kind={folder?.name ?? "File"}
      project={project}
      object="documents"
    >
      {!directory ? (
        <SheetStatus error={undefined} retry={() => undefined} />
      ) : !writable.length ? (
        <div>
          <p>I file stanno nelle cartelle. Creane una per iniziare.</p>
          <div className="actions">
            <button
              type="button"
              className="button primary"
              onClick={() => open("folder:new")}
            >
              Nuova cartella
            </button>
          </div>
        </div>
      ) : (
        <div>
          <div className="line-field">
            <label htmlFor={field}>Cartella</label>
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
                {!folder && <option value="">Scegli</option>}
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
            <strong>Trascina qui i file</strong>
            <p className="quiet">TXT, MD, PNG o PDF, fino a 2 MB ciascuno</p>
            <button
              type="button"
              className="button"
              disabled={!folder || busy}
              onClick={() => picker.current?.click()}
            >
              Scegli i file
            </button>
            <input
              ref={picker}
              type="file"
              hidden
              multiple
              aria-label="File da caricare"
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
                      ? "Caricato"
                      : upload.state === "waiting"
                        ? "Controllo e carico…"
                        : upload.message}
                  </span>
                </div>
                {upload.state === "done" ? (
                  <button
                    type="button"
                    className="button"
                    aria-label={"Apri " + upload.file.name}
                    onClick={() => open(`file:${upload.folder}/${upload.id}`)}
                  >
                    Apri
                  </button>
                ) : (
                  upload.state === "failed" &&
                  !fileProblem(upload.file) && (
                    <button
                      type="button"
                      className="button"
                      disabled={busy}
                      aria-label={"Riprova con " + upload.file.name}
                      onClick={() => void send([upload])}
                    >
                      Riprova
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
