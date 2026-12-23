import { useEffect, useRef, useState } from "react";
import { FreshLogin } from "./project-team";
import { ApiError, request } from "./model";
import { storageCapacityNotice } from "./storage-capacity";
import { FilePurgeConfirmation } from "./file-purge-confirmation";
import { FileDrop } from "./file-drop";
import { useIsland } from "./island";
import { PopoverButton } from "./menu";
import { FileVersions } from "./file-versions";
import { FileExternalLinks } from "./file-external-links";
import { PdfPreview } from "./pdf-preview";

const maxBytes = 2097152;

/** Human-readable size: byte counts stay exact below 1 KB. */
export function formatBytes(bytes: number) {
  if (bytes < 1024) return bytes.toLocaleString("it") + " byte";
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return (
    value.toLocaleString("it", { maximumFractionDigits: value < 10 ? 1 : 0 }) +
    " " +
    units[unit]
  );
}

function extension(filename: string) {
  const dot = filename.lastIndexOf(".");
  return dot > 0
    ? filename
        .slice(dot + 1)
        .toUpperCase()
        .slice(0, 4)
    : "FILE";
}
interface Attachment {
  id: string;
  filename: string;
  size_bytes: number;
  ready: boolean;
  file_revision: number;
  replacement_for: string | null;
  expected_revision: number | null;
  shared_with_page: boolean;
  shared_with_task?: boolean;
  can_manage?: boolean;
  sharing_revision: number;
  purging: boolean;
  trashed_at: string | null;
  indexed?: boolean;
}
interface Usage {
  used_bytes: string;
  quota_bytes: string;
}
export function NoteAttachments({
  path,
  owned,
  expire,
  folder = false,
  indexAllowed = true,
  task = false,
  refresh = 0,
  changed,
}: {
  path: string;
  owned: boolean;
  expire: () => void;
  folder?: boolean;
  indexAllowed?: boolean;
  task?: boolean;
  refresh?: number;
  changed?: () => void;
}) {
  const [files, setFiles] = useState<Attachment[]>([]),
    [usage, setUsage] = useState<Usage | null>(null),
    [fresh, setFresh] = useState(false),
    [enabled, setEnabled] = useState(false),
    [externalLinks, setExternalLinks] = useState(false),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [reload, setReload] = useState(0);
  const [pendingPurge, setPendingPurge] = useState<Attachment | null>(null);
  const [trashOpen, setTrashOpen] = useState(false);
  const purgeTrigger = useRef<HTMLButtonElement>(null);
  const trashSummary = useRef<HTMLButtonElement>(null);
  const island = useIsland();
  const base = path + (folder ? "/files" : "/attachments");
  const shareField = task ? "shared_with_task" : "shared_with_page";
  const canManage = (file: Attachment) =>
    task ? file.can_manage === true : owned;
  const trash = files.filter((file) => file.trashed_at && canManage(file));
  useEffect(() => {
    const abort = new AbortController();
    request<{
      enabled: boolean;
      files: Attachment[];
      usage?: Usage;
      external_links?: true;
    }>(base, {
      signal: abort.signal,
    }).then(
      (result) => {
        if (!abort.signal.aborted) {
          setUsage(result.usage ?? null);
          setEnabled(result.enabled);
          setExternalLinks(Boolean(result.external_links));
          setFiles(result.files);
        }
      },
      () => {
        if (!abort.signal.aborted) {
          setFiles([]);
          setUsage(null);
          setEnabled(false);
          setExternalLinks(false);
          setMessage("File non disponibili.");
        }
      },
    );
    return () => abort.abort();
  }, [base, reload, refresh]);
  /** Uploads files one at a time and reports each one in the island. */
  async function uploadMany(list: File[], target?: Attachment) {
    const where = folder
      ? "nella cartella"
      : task
        ? "nell’attività"
        : "nella pagina";
    for (const file of list) {
      const activity = island?.start(file.name, "Caricamento " + where + "…");
      const run = async () => {
        const result = await upload(file, target);
        if (activity)
          island?.update(activity, {
            state: result === "ok" ? "done" : "error",
            detail:
              result === "ok"
                ? "Verificato e salvato · " + formatBytes(file.size)
                : result === "size"
                  ? "Supera il limite di 2 MiB o è vuoto"
                  : "Caricamento non riuscito",
            retry: result === "failed" ? () => void run() : undefined,
          });
      };
      await run();
    }
  }
  async function upload(
    file: File,
    target?: Attachment,
  ): Promise<"ok" | "size" | "failed"> {
    if (file.size === 0 || file.size > maxBytes) {
      setMessage("Scegli un file tra 1 byte e 2 MiB.");
      return "size";
    }
    setBusy(true);
    setMessage("");
    try {
      const reader = new FileReader();
      const data = await new Promise<string>((resolve, reject) => {
        reader.onload = () => resolve(String(reader.result).split(",")[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      const pending = files.find(
        (f) =>
          !f.ready &&
          f.replacement_for === (target?.id ?? null) &&
          (!target || f.expected_revision === target.file_revision) &&
          f.filename === (target?.filename ?? file.name) &&
          f.size_bytes === file.size,
      );
      await request(
        base +
          "/" +
          (target
            ? target.id + "/content"
            : (pending?.id ?? crypto.randomUUID())),
        {
          method: target ? "PATCH" : "PUT",
          body: JSON.stringify({
            filename: target?.filename ?? file.name,
            data,
            ...(target
              ? {
                  revision: target.file_revision,
                  upload_id: pending?.id ?? crypto.randomUUID(),
                }
              : {}),
          }),
        },
      );
      setMessage("File verificato e salvato.");
      return "ok";
    } catch {
      setMessage(
        "Caricamento non riuscito. Puoi riprovare o rimuovere il file in sospeso.",
      );
      return "failed";
    } finally {
      setBusy(false);
      setReload((v) => v + 1);
      changed?.();
    }
  }
  async function change(
    file: Attachment,
    action: "remove" | "restore" | "purge",
  ) {
    setBusy(true);
    if (action === "purge") setFresh(false);
    try {
      await request(
        base +
          "/" +
          file.id +
          (action === "purge"
            ? "/purge?revision=" + file.file_revision
            : action === "restore"
              ? "/restore"
              : ""),
        { method: action === "restore" ? "POST" : "DELETE" },
      );
      if (action === "purge") {
        setPendingPurge(null);
        trashSummary.current?.focus();
      }
      setMessage(
        action === "restore"
          ? "Allegato ripristinato."
          : action === "remove" && file.ready
            ? "Allegato nel cestino."
            : action === "purge"
              ? "File eliminato definitivamente."
              : "Allegato rimosso.",
      );
    } catch (e) {
      if (e instanceof ApiError && e.status === 428) setFresh(true);
      else if (
        action === "purge" &&
        e instanceof ApiError &&
        [403, 404, 409].includes(e.status)
      ) {
        setPendingPurge(null);
        trashSummary.current?.focus();
      }
      setMessage(
        action === "purge"
          ? "Eliminazione non consentita. Verifica il periodo di conservazione e lo stato della sessione."
          : "Operazione non riuscita.",
      );
    } finally {
      setBusy(false);
      setReload((v) => v + 1);
      changed?.();
    }
  }

  async function indexText(id: string) {
    setBusy(true);
    setMessage("");
    try {
      const result = await request<{ indexed: boolean }>(
        `${base}/${id}/search-index`,
        { method: "PUT" },
      );
      setMessage(
        result.indexed
          ? "Testo disponibile nella ricerca."
          : "Nessun testo indicizzabile nel file.",
      );
      setReload((value) => value + 1);
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 401) expire();
      else setMessage("Impossibile indicizzare il testo.");
    } finally {
      setBusy(false);
    }
  }
  if (!folder && !owned && !files.length) return null;
  if (!enabled) return message ? <p role="status">{message}</p> : null;
  const used = BigInt(usage?.used_bytes ?? 0);
  const quota = BigInt(usage?.quota_bytes ?? 0);
  return (
    <fieldset disabled={busy} className="attachments">
      <legend>
        {folder
          ? "File nella cartella"
          : task
            ? "Allegati dell’attività"
            : "Allegati della pagina"}
      </legend>
      {folder && !files.length && <p className="empty">Cartella vuota.</p>}
      {!folder && usage && (
        <p role="status" className="attachments-usage">
          Spazio del workspace: {used.toLocaleString("it")} di{" "}
          {quota.toLocaleString("it")} byte.{" "}
          {storageCapacityNotice(used, quota)}
        </p>
      )}
      {owned && (
        <FileDrop
          label={
            folder
              ? "Carica un allegato (.txt, .md, .png o .pdf, massimo 2 MiB)"
              : "Carica un allegato (.txt, .png o .pdf, massimo 2 MiB)"
          }
          accept={
            ".txt,.png,.pdf,text/plain,image/png,application/pdf" +
            (folder ? ",.md,text/markdown" : "")
          }
          constraints={
            (folder ? "TXT, MD, PNG o PDF" : "TXT, PNG o PDF") +
            " · fino a 2 MiB ciascuno"
          }
          compact={!folder}
          disabled={busy}
          onFiles={(list) => void uploadMany(list)}
        />
      )}
      <ul className="file-rows">
        {files
          .filter((file) => !file.trashed_at)
          .map((file) => (
            <li key={file.id} className="file-row">
              <span
                className="file-type"
                data-type={extension(file.filename)}
                aria-hidden="true"
              >
                {extension(file.filename)}
              </span>
              <span className="file-main">
                {file.ready ? (
                  <a
                    href={"/api/v1/" + base + "/" + file.id}
                    download={file.filename}
                  >
                    {file.filename}
                  </a>
                ) : (
                  <span>{file.filename + " (in sospeso)"}</span>
                )}
                <small>
                  {formatBytes(file.size_bytes)}
                  {folder && " · versione " + file.file_revision}
                </small>
              </span>
              <span className="file-actions">
                {file.ready && /\.(png|txt|pdf)$/i.test(file.filename) && (
                  <FilePreview
                    key={file.file_revision}
                    filename={file.filename}
                    href={"/api/v1/" + base + "/" + file.id}
                  />
                )}
                {folder && owned && file.ready && externalLinks && (
                  <FileExternalLinks
                    name={file.filename}
                    path={base + "/" + file.id}
                    disabled={busy}
                    expire={expire}
                  />
                )}
                {folder && owned && file.ready && (
                  <ReplaceFile
                    filename={file.filename}
                    onFile={(next) => void uploadMany([next], file)}
                  />
                )}
                {folder && owned && file.ready && file.file_revision > 1 && (
                  <FileVersions
                    path={`${base}/${file.id}`}
                    name={file.filename}
                    disabled={busy}
                    expire={expire}
                    restore={async (prior) =>
                      (await upload(prior, file)) === "ok"
                    }
                  />
                )}
                {folder &&
                  indexAllowed &&
                  owned &&
                  file.ready &&
                  file.indexed === false &&
                  /\.(txt|md|pdf)$/i.test(file.filename) && (
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => void indexText(file.id)}
                    >
                      Indicizza testo
                      <span className="visually-hidden">{` di ${file.filename}`}</span>
                    </button>
                  )}
                {!folder && canManage(file) && file.ready && (
                  <label>
                    <input
                      type="checkbox"
                      checked={file[shareField] ?? false}
                      onChange={async (e) => {
                        const shared = e.target.checked;
                        setBusy(true);
                        setFiles((rows) =>
                          rows.map((row) =>
                            row.id === file.id
                              ? { ...row, [shareField]: shared }
                              : row,
                          ),
                        );
                        try {
                          await request(base + "/" + file.id + "/sharing", {
                            method: "PUT",
                            body: JSON.stringify({
                              shared,
                              revision: file.sharing_revision,
                            }),
                          });
                          setMessage("Accesso al file aggiornato.");
                        } catch (e) {
                          setFiles((rows) =>
                            rows.map((row) =>
                              row.id === file.id ? file : row,
                            ),
                          );
                          if (e instanceof ApiError && e.status === 428)
                            setFresh(true);
                          setMessage(
                            "Impossibile aggiornare l’accesso. Verifica la sessione.",
                          );
                        } finally {
                          setBusy(false);
                          setReload((v) => v + 1);
                        }
                      }}
                    />
                    Condividi {file.filename} con{" "}
                    {task ? "chi vede l’attività" : "i lettori della pagina"}
                  </label>
                )}
                {canManage(file) && (
                  <button
                    type="button"
                    className="secondary"
                    aria-label={"Rimuovi " + file.filename}
                    onClick={() => void change(file, "remove")}
                  >
                    Rimuovi
                  </button>
                )}
              </span>
            </li>
          ))}
      </ul>
      {trash.length > 0 && (
        <div className="attachments-trash">
          <button
            type="button"
            ref={trashSummary}
            className="text-btn"
            aria-expanded={trashOpen}
            onClick={() => setTrashOpen(!trashOpen)}
          >
            <span>Cestino allegati</span>
            <span className="count">{trash.length}</span>
          </button>
          {trashOpen && (
            <>
              {pendingPurge && (
                <FilePurgeConfirmation
                  filename={pendingPurge.filename}
                  busy={busy}
                  cancel={() => {
                    setPendingPurge(null);
                    setFresh(false);
                    purgeTrigger.current?.focus();
                  }}
                  purge={() => void change(pendingPurge, "purge")}
                />
              )}
              <ul>
                {trash.map((file) => (
                  <li key={file.id}>
                    {file.filename}{" "}
                    <button
                      className="secondary"
                      disabled={file.purging || Boolean(pendingPurge)}
                      onClick={() => void change(file, "restore")}
                    >
                      Ripristina {file.filename}
                    </button>{" "}
                    <button
                      className="secondary"
                      type="button"
                      aria-disabled={Boolean(pendingPurge) || busy}
                      onClick={(event) => {
                        if (pendingPurge || busy) return;
                        purgeTrigger.current = event.currentTarget;
                        setPendingPurge(file);
                      }}
                    >
                      Elimina definitivamente {file.filename}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
      {fresh && (
        <FreshLogin
          newTab={Boolean(pendingPurge)}
          description={
            pendingPurge
              ? "Conferma l’accesso e torna al cestino per confermare l’eliminazione."
              : undefined
          }
          confirmed={() => setFresh(false)}
        />
      )}
      <p role="status">{busy ? "Operazione in corso…" : message}</p>
    </fieldset>
  );
}

/** "Nuova versione" action backed by a labelled, visually hidden input. */
function ReplaceFile({
  filename,
  onFile,
}: {
  filename: string;
  onFile: (file: File) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        className="secondary"
        onClick={() => input.current?.click()}
      >
        Nuova versione
      </button>
      <input
        ref={input}
        type="file"
        className="visually-hidden"
        tabIndex={-1}
        aria-label={"Sostituisci " + filename}
        accept={filename.slice(filename.lastIndexOf(".")).toLowerCase()}
        onChange={(event) => {
          const next = event.target.files?.[0];
          event.target.value = "";
          if (next) onFile(next);
        }}
      />
    </>
  );
}

function FilePreview({ filename, href }: { filename: string; href: string }) {
  const type = extension(filename);
  return (
    <PopoverButton
      label={"Anteprima di " + filename}
      className="secondary"
      placement="bottom-end"
      panelClassName="file-preview"
      content={() => {
        if (type === "PNG")
          return <img src={href} alt={"Anteprima di " + filename} />;
        if (type === "PDF")
          return <PdfPreview filename={filename} href={href} />;
        return <TextPreview href={href} />;
      }}
    >
      Anteprima
      <span className="visually-hidden">{" di " + filename}</span>
    </PopoverButton>
  );
}

function TextPreview({ href }: { href: string }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    fetch(href, { signal: abort.signal, credentials: "same-origin" })
      .then((response) => (response.ok ? response.text() : Promise.reject()))
      .then(
        (body) => setText(body.slice(0, 4000)),
        () => !abort.signal.aborted && setText(""),
      );
    return () => abort.abort();
  }, [href]);
  if (text === null) return <p role="status">Caricamento anteprima…</p>;
  if (!text) return <p>Anteprima non disponibile.</p>;
  return <pre>{text}</pre>;
}
