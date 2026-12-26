"use client";

import { useRef, useState } from "react";
import { ApiError, localEventDay, request } from "../../model";
import {
  acceptedFiles,
  fileProblem,
  readFile,
  sizeLabel,
  uploadMessages,
  type Folder,
  type StoredFile,
} from "../documenti/files";
import { Problem, Sheet, SheetStatus } from "../sheet";
import { fullDayLabel } from "../week";
import { useAction, useResource, useWorkspace } from "../workspace";
import { FileLinks } from "./file-links";
import { FilePreview } from "./file-preview";

function Versions({
  path,
  file,
  restore,
  busy,
}: {
  path: string;
  file: StoredFile;
  restore: (file: File) => void;
  busy: boolean;
}) {
  const { zone } = useWorkspace();
  const [failed, setFailed] = useState(false);
  const { data, error } = useResource<{
    items: { id: string; version_number: number; superseded_at: string }[];
    next: number | null;
  }>(path + "/versions", file.file_revision);
  async function recover(id: string) {
    setFailed(false);
    try {
      const response = await fetch(`/api/v1/${path}/versions/${id}`, {
        cache: "no-store",
      });
      if (!response.ok) throw new ApiError(response.status);
      const bytes = await response.blob();
      restore(new File([bytes], file.filename, { type: bytes.type }));
    } catch {
      setFailed(true);
    }
  }
  if (!data?.items.length)
    return error === undefined ? null : (
      <p className="quiet">Le versioni precedenti non sono disponibili ora.</p>
    );
  return (
    <section>
      <h3>Versioni precedenti</h3>
      <ul className="file-versions">
        {data.items.map(({ id, version_number, superseded_at }) => (
          <li key={id}>
            <span>
              <strong>Versione {version_number}</strong>
              <span className="quiet">
                Sostituita {fullDayLabel(localEventDay(superseded_at, zone))}
              </span>
            </span>
            <a
              className="link"
              href={`/api/v1/${path}/versions/${id}`}
              download={file.filename}
              aria-label={`Scarica la versione ${version_number}`}
            >
              Scarica
            </a>
            <button
              type="button"
              className="link"
              disabled={busy}
              aria-label={`Ripristina la versione ${version_number}`}
              onClick={() => void recover(id)}
            >
              Ripristina
            </button>
          </li>
        ))}
      </ul>
      {data.next && (
        <p className="quiet">Qui vedi le ultime 20 versioni conservate.</p>
      )}
      <Problem>
        {failed ? "Non riesco a leggere questa versione. Riprova." : ""}
      </Problem>
    </section>
  );
}

export function FileSheet({
  folder: folderId,
  id,
}: {
  folder: string;
  id: string;
}) {
  const { id: workspace, projects, revision, refresh } = useWorkspace();
  const base = `workspaces/${workspace}/storage/folders`;
  const directory = useResource<{ folders: Folder[] }>(base, revision);
  const listing = useResource<{ files: StoredFile[] }>(
    `${base}/${folderId}/files`,
    revision,
  );
  const picker = useRef<HTMLInputElement>(null);
  const { run, busy, problem } = useAction(refresh);
  const [refused, setRefused] = useState("");
  const [indexing, setIndexing] = useState("");
  // A repeated upload of the same bytes must not make a second copy.
  const attempt = useRef({ key: "", id: "" });
  const folder = directory.data?.folders.find((item) => item.id === folderId);
  const file = listing.data?.files.find((item) => item.id === id);
  const path = `${base}/${folderId}/files/${id}`;
  const href = "/api/v1/" + path;
  const project = projects.get(folder?.project_id ?? "");
  const missing = listing.data && !file ? 404 : undefined;

  async function replace(next: File) {
    setRefused("");
    if (!file) return;
    const reason = fileProblem(next);
    if (reason) return setRefused(reason);
    const data = await readFile(next);
    const key = file.file_revision + data;
    if (attempt.current.key !== key)
      attempt.current = { key, id: crypto.randomUUID() };
    await run(
      () =>
        request(path + "/content", {
          method: "PATCH",
          body: JSON.stringify({
            filename: file.filename,
            data,
            revision: file.file_revision,
            upload_id: attempt.current.id,
          }),
        }),
      uploadMessages,
    );
  }
  async function index() {
    setIndexing("");
    const done = await run(() =>
      request<{ indexed: boolean }>(path + "/search-index", { method: "PUT" }),
    );
    if (done)
      setIndexing(
        done.value.indexed
          ? "La ricerca ora trova anche il testo di questo file."
          : "Questo file non contiene testo da cercare.",
      );
  }
  if (!file || !folder)
    return (
      <Sheet title="File" kind="File" project={project} object="documents">
        <SheetStatus
          error={listing.error ?? directory.error ?? missing}
          retry={() => {
            listing.retry();
            directory.retry();
          }}
        />
      </Sheet>
    );
  return (
    <Sheet
      title={file.filename}
      kind={folder.name + ", file"}
      project={project}
      object="documents"
    >
      {file.trashed_at ? (
        <div>
          <p>Questo file è nel cestino.</p>
          {folder.writable && (
            <div className="actions">
              <button
                type="button"
                className="button primary"
                disabled={busy}
                onClick={() =>
                  void run(() => request(path + "/restore", { method: "POST" }))
                }
              >
                Ripristina
              </button>
            </div>
          )}
          <Problem>{problem}</Problem>
        </div>
      ) : !file.ready ? (
        <p>Il caricamento non è terminato.</p>
      ) : (
        <>
          <FilePreview
            key={file.file_revision}
            href={href}
            filename={file.filename}
          />
          <div>
            <dl className="facts">
              <dt>Cartella</dt>
              <dd>{folder.name}</dd>
              <dt>Dimensione</dt>
              <dd>{sizeLabel(file.size_bytes)}</dd>
              <dt>Versione</dt>
              <dd>{file.file_revision}</dd>
              {folder.classification !== "internal" && (
                <>
                  <dt>Livello</dt>
                  <dd>
                    {folder.classification === "restricted"
                      ? "Ristretto"
                      : "Riservato"}
                  </dd>
                </>
              )}
            </dl>
            <div className="actions">
              <a
                className="button primary"
                href={href}
                download={file.filename}
              >
                Scarica
              </a>
              {folder.writable && (
                <>
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    onClick={() => picker.current?.click()}
                  >
                    Sostituisci
                  </button>
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    onClick={() =>
                      void run(() => request(path, { method: "DELETE" }))
                    }
                  >
                    Sposta nel cestino
                  </button>
                  <input
                    ref={picker}
                    type="file"
                    hidden
                    aria-label="Nuova versione del file"
                    accept={acceptedFiles}
                    onChange={(event) => {
                      const next = event.target.files?.[0];
                      event.target.value = "";
                      if (next) void replace(next);
                    }}
                  />
                </>
              )}
            </div>
            {folder.writable &&
              folder.classification !== "restricted" &&
              file.indexed === false &&
              !indexing &&
              /\.(txt|md|pdf)$/i.test(file.filename) && (
                <p className="quiet">
                  La ricerca trova questo file solo dal nome.{" "}
                  <button
                    type="button"
                    className="link"
                    disabled={busy}
                    onClick={() => void index()}
                  >
                    Cerca anche nel testo
                  </button>
                </p>
              )}
            {(busy || indexing) && (
              <p role="status">{busy ? "Un momento…" : indexing}</p>
            )}
            <Problem>{refused || problem}</Problem>
            {folder.writable && (
              <Versions
                path={path}
                file={file}
                busy={busy}
                restore={(next) => void replace(next)}
              />
            )}
            {folder.owned && folder.scope !== "personal" && (
              <FileLinks
                path={path + "/external-links"}
                revision={file.file_revision}
              />
            )}
          </div>
        </>
      )}
    </Sheet>
  );
}
