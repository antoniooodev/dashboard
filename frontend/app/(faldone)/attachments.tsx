import { useRef, useState } from "react";
import { request } from "../model";
import { Confirm } from "./amministrazione/parts";
import {
  acceptedAttachments,
  fileProblem,
  readFile,
  sizeLabel,
  uploadMessages,
} from "./documenti/files";
import { AreaObject } from "./art";
import { FileMark, IconButton } from "./form-parts";
import { FreshSignIn, Problem, SheetStatus } from "./sheet";
import { useAction, useResource, useWorkspace } from "./workspace";

export interface Attachment {
  id: string;
  filename: string;
  size_bytes: number;
  file_revision: number;
  /** False while the upload has not passed every check. */
  ready: boolean;
  trashed_at: string | null;
  purging: boolean;
  shared_with_page: boolean;
  shared_with_task?: boolean;
  /** Tasks only: whether the reader uploaded the file. */
  can_manage?: boolean;
  sharing_revision: number;
}
export interface Attachments {
  enabled: boolean;
  files: Attachment[];
}

/** Files of a note or a task. New files stay private until they are shared. */
export function AttachedFiles({
  kind,
  parent,
  canUpload,
  audience,
}: {
  kind: "note" | "task";
  parent: string;
  canUpload: boolean;
  /** Who can receive a file. Without it, only its owner sees the item. */
  audience?: string;
}) {
  const { id: workspace, revision, open } = useWorkspace();
  const path = `workspaces/${workspace}/${kind}s/${parent}/attachments`;
  const [changes, setChanges] = useState(0);
  const { data, error, retry } = useResource<Attachments>(
    path,
    revision + changes,
  );
  const { run, busy, problem, fresh, clear } = useAction(() =>
    setChanges((count) => count + 1),
  );
  const [refused, setRefused] = useState<string[]>([]);
  const [purging, setPurging] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  // A repeated upload of the same bytes must not make a second copy.
  const attempts = useRef(new Map<string, string>());
  if (!data) return <SheetStatus error={error} retry={retry} />;
  if (!data.enabled)
    return <p className="quiet">I file non sono disponibili ora.</p>;
  const manages = (file: Attachment) =>
    kind === "task" ? file.can_manage === true : canUpload;
  const files = data.files.filter((file) => !file.trashed_at);
  const trashed = data.files.filter((file) => file.trashed_at && manages(file));

  async function upload(chosen: File[]) {
    const problems: string[] = [];
    setRefused([]);
    for (const file of chosen) {
      const reason = fileProblem(file, true);
      if (reason) {
        problems.push(`${file.name}: ${reason}`);
        continue;
      }
      const content = await readFile(file);
      const key = file.name + "\n" + content;
      const unfinished = files.find(
        (entry) =>
          !entry.ready &&
          manages(entry) &&
          entry.filename === file.name &&
          entry.size_bytes === file.size,
      );
      const id =
        attempts.current.get(key) ?? unfinished?.id ?? crypto.randomUUID();
      attempts.current.set(key, id);
      const saved = await run(
        () =>
          request(`${path}/${id}`, {
            method: "PUT",
            body: JSON.stringify({ filename: file.name, data: content }),
          }),
        uploadMessages,
      );
      if (!saved) break;
      attempts.current.delete(key);
    }
    setRefused(problems);
  }
  const share = (file: Attachment, shared: boolean) =>
    run(() =>
      request(`${path}/${file.id}/sharing`, {
        method: "PUT",
        body: JSON.stringify({ shared, revision: file.sharing_revision }),
      }),
    );
  return (
    <>
      {canUpload && (
        <div className="drop">
          <AreaObject name="documents" />
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => picker.current?.click()}
          >
            Aggiungi file
          </button>
          <input
            ref={picker}
            type="file"
            hidden
            multiple
            aria-label="File da allegare"
            accept={acceptedAttachments}
            onChange={(event) => {
              const chosen = [...(event.target.files ?? [])];
              event.target.value = "";
              if (chosen.length) void upload(chosen);
            }}
          />
        </div>
      )}
      <div role="status">{busy && <p>Un momento…</p>}</div>
      {refused.length > 0 && (
        <div className="problem" role="alert">
          {refused.map((reason) => (
            <p key={reason}>{reason}</p>
          ))}
        </div>
      )}
      <Problem>{problem}</Problem>
      {fresh && (
        <FreshSignIn
          multifactor={false}
          reason="Per cambiare chi vede un file, o per eliminarlo, serve un accesso recente. Conferma, poi ripeti."
          confirmed={clear}
        />
      )}
      {files.length > 0 ? (
        <ul className="settings-list" aria-label="File allegati">
          {files.map((file) => {
            const shared =
              kind === "task" ? file.shared_with_task : file.shared_with_page;
            const sheet = `attachment:${kind}/${parent}/${file.id}`;
            const mine = manages(file);
            return (
              <li key={file.id}>
                <FileMark name={file.filename} />
                {file.ready ? (
                  <button
                    type="button"
                    className="settings-open"
                    data-opens={sheet}
                    onClick={() => open(sheet)}
                  >
                    <strong>{file.filename}</strong>
                    <span>{sizeLabel(file.size_bytes)}</span>
                  </button>
                ) : (
                  <div>
                    <strong>{file.filename}</strong>
                    <span>
                      Caricamento non terminato. Aggiungilo di nuovo o toglilo.
                    </span>
                  </div>
                )}
                {mine && (
                  <IconButton
                    icon="remove"
                    label={"Togli " + file.filename}
                    disabled={busy}
                    onClick={() =>
                      void run(() =>
                        request(`${path}/${file.id}`, { method: "DELETE" }),
                      )
                    }
                  />
                )}
                {mine && file.ready && audience && (
                  <label className="check">
                    <input
                      type="checkbox"
                      role="switch"
                      checked={shared ?? false}
                      disabled={busy}
                      onChange={({ target }) =>
                        void share(file, target.checked)
                      }
                    />
                    <span>
                      Lo vede anche {audience}
                      <span className="visually-hidden">: {file.filename}</span>
                    </span>
                  </label>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="quiet">Non ci sono file.</p>
      )}
      {trashed.length > 0 && (
        <section>
          <h3>Nel cestino</h3>
          <ul className="settings-list" aria-label="File nel cestino">
            {trashed.map((file) => (
              <li key={file.id}>
                <FileMark name={file.filename} />
                <div>
                  <strong>{file.filename}</strong>
                  <span>{sizeLabel(file.size_bytes)}</span>
                </div>
                {purging === file.id ? (
                  <Confirm
                    label={`Eliminare per sempre ${file.filename}?`}
                    effect="Il file non si potrà più recuperare."
                    action="Elimina per sempre"
                    busy={busy}
                    confirm={() =>
                      void run(
                        () =>
                          request(
                            `${path}/${file.id}/purge?revision=${file.file_revision}`,
                            { method: "DELETE" },
                          ),
                        {
                          409: "Non si può ancora eliminare: il workspace conserva i file nel cestino per un periodo minimo.",
                        },
                      )
                    }
                    cancel={() => {
                      clear();
                      setPurging("");
                    }}
                  />
                ) : (
                  <div className="actions">
                    <button
                      type="button"
                      className="button"
                      disabled={busy || file.purging}
                      onClick={() =>
                        void run(() =>
                          request(`${path}/${file.id}/restore`, {
                            method: "POST",
                          }),
                        )
                      }
                    >
                      Ripristina
                      <span className="visually-hidden"> {file.filename}</span>
                    </button>
                    <button
                      type="button"
                      className="button quiet-button"
                      disabled={busy}
                      onClick={() => setPurging(file.id)}
                    >
                      Elimina
                      <span className="visually-hidden">
                        {" "}
                        per sempre {file.filename}
                      </span>
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
