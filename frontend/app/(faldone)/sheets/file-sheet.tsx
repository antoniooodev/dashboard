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
import { IconButton } from "../form-parts";
import { Icon } from "../icons";
import { Problem, Sheet, SheetStatus } from "../sheet";
import { fullDayLabel } from "../week";
import { useAction, useResource, useWorkspace } from "../workspace";
import { FileLinks, useFileLinks } from "./file-links";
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
  if (!data)
    return (
      <p className="quiet" role="status">
        {error === undefined
          ? "Carico le versioni…"
          : "Le versioni precedenti non sono disponibili ora."}
      </p>
    );
  if (!data.items.length)
    return (
      <p className="quiet">
        Questa è l’unica versione. Se sostituisci il file, la precedente resta
        qui.
      </p>
    );
  return (
    <>
      <ul className="trail">
        <li>
          <strong>Versione {file.file_revision}, adesso</strong>
          <span>{sizeLabel(file.size_bytes)}</span>
        </li>
        {data.items.map(({ id, version_number, superseded_at }) => (
          <li key={id}>
            <strong>Versione {version_number}</strong>
            <span>
              Sostituita {fullDayLabel(localEventDay(superseded_at, zone))}
            </span>
            <div className="actions">
              <a
                className="button"
                href={`/api/v1/${path}/versions/${id}`}
                download={file.filename}
                aria-label={`Scarica la versione ${version_number}`}
              >
                Scarica
              </a>
              <button
                type="button"
                className="button"
                disabled={busy}
                aria-label={`Ripristina la versione ${version_number}`}
                onClick={() => void recover(id)}
              >
                Ripristina
              </button>
            </div>
          </li>
        ))}
      </ul>
      {data.next && (
        <p className="quiet">Qui vedi le ultime 20 versioni conservate.</p>
      )}
      <Problem>
        {failed ? "Non riesco a leggere questa versione. Riprova." : ""}
      </Problem>
    </>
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
  const [tab, setTab] = useState("facts");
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
  const links = useFileLinks(
    folder?.owned && folder.scope !== "personal" && file?.ready
      ? path + "/external-links"
      : null,
    file?.file_revision ?? 0,
  );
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
  const frame = {
    title: file.filename,
    kind: folder.name + ", file",
    project,
    object: "documents",
  } as const;
  if (file.trashed_at)
    return (
      <Sheet {...frame}>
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
      </Sheet>
    );
  if (!file.ready)
    return (
      <Sheet {...frame}>
        <p>Il caricamento non è terminato.</p>
      </Sheet>
    );
  const tabs = [
    ["facts", "Dettagli"],
    ...(folder.writable ? ([["versions", "Versioni"]] as const) : []),
    ...(links.data ? ([["links", "Link"]] as const) : []),
  ] as const;
  const shown = tabs.some(([name]) => name === tab) ? tab : "facts";
  return (
    <Sheet
      {...frame}
      wide
      foot={
        <>
          {folder.writable && (
            <>
              <span className="apart">
                <IconButton
                  icon="remove"
                  label="Sposta nel cestino"
                  bare={false}
                  disabled={busy}
                  onClick={() =>
                    void run(() => request(path, { method: "DELETE" }))
                  }
                />
              </span>
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() => picker.current?.click()}
              >
                <Icon name="swap" size={18} />
                Sostituisci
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
          <a className="button primary" href={href} download={file.filename}>
            <Icon name="download" size={18} />
            Scarica
          </a>
        </>
      }
    >
      <FilePreview
        key={file.file_revision}
        href={href}
        filename={file.filename}
      />
      <div>
        {tabs.length > 1 && (
          <div className="choices track" role="group" aria-label="Sul file">
            {tabs.map(([name, label]) => (
              <button
                key={name}
                type="button"
                aria-pressed={shown === name}
                onClick={() => setTab(name)}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {shown === "facts" && (
          <>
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
            {folder.writable &&
              folder.classification !== "restricted" &&
              file.indexed === false &&
              !indexing &&
              /\.(txt|md|pdf)$/i.test(file.filename) && (
                <div className="part">
                  <p>La ricerca trova questo file solo dal nome.</p>
                  <div className="actions">
                    <button
                      type="button"
                      className="button"
                      disabled={busy}
                      onClick={() => void index()}
                    >
                      Cerca anche nel testo
                    </button>
                  </div>
                </div>
              )}
          </>
        )}
        {shown === "versions" && (
          <Versions
            path={path}
            file={file}
            busy={busy}
            restore={(next) => void replace(next)}
          />
        )}
        {shown === "links" && (
          <FileLinks path={path + "/external-links"} links={links} />
        )}
        {(busy || indexing) && (
          <p role="status">{busy ? "Un momento…" : indexing}</p>
        )}
        <Problem>{refused || problem}</Problem>
      </div>
    </Sheet>
  );
}
