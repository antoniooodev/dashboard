import { localEventDay, request } from "../../model";
import { Problem } from "../sheet";
import { fullDayLabel } from "../week";
import {
  previousScreen,
  useAction,
  useResource,
  useWorkspace,
} from "../workspace";
import { sizeLabel } from "./files";

interface TrashedFile {
  id: string;
  filename: string;
  folder_id: string;
  folder: string;
  size_bytes: number;
  trashed_at: string;
  /** Set when a newer content replaced this one. */
  version_number: number | null;
}

export function Trash({ query }: { query: string }) {
  const { id: workspace, zone, revision, refresh } = useWorkspace();
  const base = `workspaces/${workspace}/storage`;
  const { data, error, retry } = useResource<{
    files: TrashedFile[];
    next: string | null;
  }>(base + "/trash?" + new URLSearchParams({ q: query }), revision);
  const { run, busy, problem } = useAction(refresh);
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
                  {file.version_number ? "Recupera come copia" : "Ripristina"}
                </button>
              </div>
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
      <p>
        <a className="link" href={previousScreen(workspace, { area: "file" })}>
          Elimina per sempre dalla schermata precedente
        </a>
      </p>
    </>
  );
}
