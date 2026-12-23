"use client";

import type { PDFDocumentProxy } from "pdfjs-dist";
import { useEffect, useRef, useState } from "react";
import { ApiError, localEventDay, request } from "../../model";
import { usePdfDocument, usePdfPages } from "../../use-pdf-preview";
import {
  acceptedFiles,
  fileProblem,
  readFile,
  sizeLabel,
  type Folder,
  type StoredFile,
} from "../documenti/files";
import { Problem, Sheet, SheetStatus } from "../sheet";
import { fullDayLabel } from "../week";
import {
  previousScreen,
  useAction,
  useResource,
  useWorkspace,
} from "../workspace";

function PdfPages({ document }: { document: PDFDocumentProxy }) {
  const { canvas, page, pages, ready, failed, setPage } = usePdfPages(document);
  const label = `Pagina ${page} di ${pages}`;
  return (
    <>
      <canvas ref={canvas} role="img" aria-label={label} hidden={!ready} />
      {!ready && (
        <p role="status">
          {failed ? "Questa pagina non si può mostrare." : "Carico la pagina…"}
        </p>
      )}
      {pages > 1 && (
        <div className="actions">
          <button
            type="button"
            className="button"
            disabled={page === 1}
            onClick={() => setPage(page - 1)}
          >
            Indietro
          </button>
          <button
            type="button"
            className="button"
            disabled={page === pages}
            onClick={() => setPage(page + 1)}
          >
            Avanti
          </button>
          <p role="status">{label}</p>
        </div>
      )}
    </>
  );
}

function PdfPreview({ href }: { href: string }) {
  const { document, failed } = usePdfDocument(href);
  if (document) return <PdfPages document={document} />;
  return (
    <p role="status">
      {failed ? "L’anteprima non è disponibile." : "Carico l’anteprima…"}
    </p>
  );
}

/** The service sends files as downloads, so the page reads them itself. */
function DirectPreview({ href, image }: { href: string; image: boolean }) {
  const [content, setContent] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    let url = "";
    fetch(href, { cache: "no-store", signal: abort.signal })
      .then(async (response) => {
        if (!response.ok) throw new ApiError(response.status);
        if (!image) return setContent((await response.text()).slice(0, 20000));
        url = URL.createObjectURL(await response.blob());
        if (abort.signal.aborted) URL.revokeObjectURL(url);
        else setContent(url);
      })
      .catch(() => {
        if (!abort.signal.aborted) setFailed(true);
      });
    return () => {
      abort.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [href, image]);
  if (content === null)
    return (
      <p role="status">
        {failed ? "L’anteprima non è disponibile." : "Carico l’anteprima…"}
      </p>
    );
  return image ? (
    // The address is a local copy, which the image optimizer cannot read.
    <img src={content} alt="Anteprima" />
  ) : (
    <pre>{content}</pre>
  );
}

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
  // A repeated upload of the same bytes must not make a second copy.
  const attempt = useRef({ key: "", id: "" });
  const folder = directory.data?.folders.find((item) => item.id === folderId);
  const file = listing.data?.files.find((item) => item.id === id);
  const path = `${base}/${folderId}/files/${id}`;
  const href = "/api/v1/" + path;
  const color = projects.get(folder?.project_id ?? "")?.color ?? "none";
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
      {
        400: "File rifiutato: il contenuto non corrisponde al tipo, oppure l’antivirus l’ha bloccato.",
        413: "Lo spazio del workspace è finito.",
        503: "Il controllo antivirus non risponde. Riprova tra poco.",
      },
    );
  }
  if (!file || !folder)
    return (
      <Sheet title="File" kind="File" color={color}>
        <SheetStatus
          error={listing.error ?? directory.error ?? missing}
          retry={() => {
            listing.retry();
            directory.retry();
          }}
        />
      </Sheet>
    );
  const extension = file.filename.split(".").at(-1)!.toLowerCase();
  return (
    <Sheet title={file.filename} kind={folder.name + ", file"} color={color}>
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
          <div className="file-preview">
            {extension === "pdf" ? (
              <PdfPreview key={file.file_revision} href={href} />
            ) : (
              <DirectPreview
                key={file.file_revision}
                href={href}
                image={extension === "png"}
              />
            )}
          </div>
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
            {busy && <p role="status">Un momento…</p>}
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
              <p>
                <a
                  className="link"
                  href={previousScreen(workspace, { area: "file" })}
                >
                  Link per persone esterne
                </a>
              </p>
            )}
          </div>
        </>
      )}
    </Sheet>
  );
}
