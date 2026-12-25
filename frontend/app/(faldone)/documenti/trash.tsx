import { useState } from "react";
import { localEventDay, request } from "../../model";
import { Confirm } from "../amministrazione/parts";
import { FreshSignIn, Problem } from "../sheet";
import { fullDayLabel } from "../week";
import { useAction, useResource, useWorkspace } from "../workspace";
import { sizeLabel } from "./files";

interface TrashedFile {
  id: string;
  filename: string;
  folder_id: string;
  folder: string;
  size_bytes: number;
  trashed_at: string;
  file_revision: number;
  /** The workspace keeps deleted files for a minimum time. */
  can_purge: boolean;
  /** Set when a newer content replaced this one. */
  version_number: number | null;
}

const trashedName = ({ filename, version_number }: TrashedFile) =>
  version_number ? `la versione ${version_number} di ${filename}` : filename;

export function Trash({ query }: { query: string }) {
  const { id: workspace, zone, revision, refresh } = useWorkspace();
  const base = `workspaces/${workspace}/storage`;
  const { data, error, retry } = useResource<{
    files: TrashedFile[];
    next: string | null;
  }>(base + "/trash?" + new URLSearchParams({ q: query }), revision);
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const [purging, setPurging] = useState("");
  if (!data)
    return error === undefined ? (
      <p role="status">Carico il cestino…</p>
    ) : (
      <p className="problem" role="alert">
        Non riesco a caricare il cestino.{" "}
        <button type="button" className="link" onClick={retry}>
          Riprova
        </button>
      </p>
    );
  return (
    <>
      <Problem>{problem}</Problem>
      {fresh && (
        <FreshSignIn
          multifactor={false}
          reason="Per eliminare un file serve un accesso recente. Conferma, poi ripeti."
          confirmed={clear}
        />
      )}
      {data.files.length ? (
        <ul className="documents">
          {data.files.map((file) => (
            <li key={file.id} data-color="none">
              <div className="document-row">
                <span className="document-kind">
                  {file.filename.split(".").at(-1)!.toUpperCase()}
                </span>
                <span className="document-text">
                  <strong>{file.filename}</strong>
                  <span className="quiet">
                    {file.folder}, {sizeLabel(file.size_bytes)}.{" "}
                    {file.version_number
                      ? `Versione ${file.version_number}, sostituita`
                      : "Nel cestino da"}{" "}
                    {fullDayLabel(localEventDay(file.trashed_at, zone))}
                  </span>
                </span>
                {purging !== file.id && (
                  <div className="actions">
                    <button
                      type="button"
                      className="button"
                      disabled={busy}
                      aria-label={
                        file.version_number
                          ? `Recupera come copia la versione ${file.version_number} di ${file.filename}`
                          : "Ripristina " + file.filename
                      }
                      onClick={() =>
                        void run(() =>
                          request(
                            `${base}/folders/${file.folder_id}/files/${file.id}/restore`,
                            { method: "POST" },
                          ),
                        )
                      }
                    >
                      {file.version_number
                        ? "Recupera come copia"
                        : "Ripristina"}
                    </button>
                    {file.can_purge && (
                      <button
                        type="button"
                        className="button quiet-button"
                        disabled={busy}
                        onClick={() => {
                          clear();
                          setPurging(file.id);
                        }}
                      >
                        Elimina
                        <span className="visually-hidden">
                          {" "}
                          per sempre {trashedName(file)}
                        </span>
                      </button>
                    )}
                  </div>
                )}
              </div>
              {purging === file.id && (
                <Confirm
                  label={`Eliminare per sempre ${trashedName(file)}?`}
                  effect={
                    file.version_number
                      ? "Questa versione non si potrà più recuperare. Le altre restano."
                      : "Il file non si potrà più recuperare."
                  }
                  action="Elimina per sempre"
                  busy={busy}
                  confirm={() =>
                    void run(
                      () =>
                        request(
                          `${base}/folders/${file.folder_id}/files/${file.id}/purge?revision=${file.file_revision}`,
                          { method: "DELETE" },
                        ),
                      {
                        409: "Il file è cambiato, oppure va conservato ancora. Controlla e riprova.",
                      },
                    )
                  }
                  cancel={() => {
                    clear();
                    setPurging("");
                  }}
                />
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="quiet">
          {query
            ? "Nessun file nel cestino corrisponde alla ricerca."
            : "Il cestino è vuoto."}
        </p>
      )}
      {data.next && (
        <p className="quiet">
          Qui vedi 50 file. Cerca per nome per trovare gli altri.
        </p>
      )}
      {data.files.some((file) => !file.can_purge) && (
        <p className="quiet">
          Il workspace conserva i file nel cestino per un periodo minimo. Dopo,
          qui compare anche “Elimina”.
        </p>
      )}
    </>
  );
}
