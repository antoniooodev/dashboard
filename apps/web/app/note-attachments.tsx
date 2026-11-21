import { useEffect, useState } from "react";
import { FreshLogin } from "./project-team";
import { ApiError, request } from "./model";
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
}
interface Usage {
  used_bytes: string;
  quota_bytes: string;
}
export function NoteAttachments({
  path,
  owned,
  folder = false,
  task = false,
  refresh = 0,
  changed,
}: {
  path: string;
  owned: boolean;
  folder?: boolean;
  task?: boolean;
  refresh?: number;
  changed?: () => void;
}) {
  const [files, setFiles] = useState<Attachment[]>([]),
    [usage, setUsage] = useState<Usage | null>(null),
    [fresh, setFresh] = useState(false),
    [enabled, setEnabled] = useState(false),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [reload, setReload] = useState(0);
  const base = path + (folder ? "/files" : "/attachments");
  const shareField = task ? "shared_with_task" : "shared_with_page";
  const canManage = (file: Attachment) =>
    task ? file.can_manage === true : owned;
  const trash = files.filter((file) => file.trashed_at && canManage(file));
  useEffect(() => {
    const abort = new AbortController();
    request<{ enabled: boolean; files: Attachment[]; usage?: Usage }>(base, {
      signal: abort.signal,
    }).then(
      (result) => {
        if (!abort.signal.aborted) {
          setUsage(result.usage ?? null);
          setEnabled(result.enabled);
          setFiles(result.files);
        }
      },
      () => {
        if (!abort.signal.aborted) {
          setFiles([]);
          setEnabled(false);
          setMessage("File non disponibili.");
        }
      },
    );
    return () => abort.abort();
  }, [base, reload, refresh]);
  async function upload(file: File, target?: Attachment) {
    if (file.size === 0 || file.size > 2097152) {
      setMessage("Scegli un file tra 1 byte e 2 MiB.");
      return;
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
    } catch {
      setMessage(
        "Caricamento non riuscito. Puoi riprovare o rimuovere il file in sospeso.",
      );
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
    try {
      await request(
        base + "/" + file.id + (action === "remove" ? "" : "/" + action),
        { method: action === "restore" ? "POST" : "DELETE" },
      );
      setMessage(
        action === "restore"
          ? "Allegato ripristinato."
          : action === "remove" && file.ready
            ? "Allegato nel cestino."
            : "Allegato rimosso.",
      );
    } catch (e) {
      if (e instanceof ApiError && e.status === 428) setFresh(true);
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
  if (!folder && !owned && !files.length) return null;
  if (!enabled) return message ? <p role="status">{message}</p> : null;
  return (
    <fieldset disabled={busy}>
      <legend>
        {folder
          ? "File nella cartella"
          : task
            ? "Allegati dell’attività"
            : "Allegati della pagina"}
      </legend>
      {folder && !files.length && <p>Cartella vuota.</p>}
      {!folder && usage && (
        <p role="status">
          Spazio del workspace: {Number(usage.used_bytes).toLocaleString("it")}{" "}
          di {Number(usage.quota_bytes).toLocaleString("it")} byte.
          {Number(usage.used_bytes) >= Number(usage.quota_bytes)
            ? " Quota raggiunta."
            : Number(usage.used_bytes) >= Number(usage.quota_bytes) * 0.8
              ? " Superata la soglia dell’80%."
              : ""}
        </p>
      )}
      {owned && (
        <label>
          Carica un allegato (.txt o .png, massimo 2 MiB)
          <input
            type="file"
            accept=".txt,.png,text/plain,image/png"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void upload(file);
            }}
          />
        </label>
      )}
      <ul>
        {files
          .filter((file) => !file.trashed_at)
          .map((file) => (
            <li key={file.id}>
              {file.ready ? (
                <a
                  href={"/api/v1/" + base + "/" + file.id}
                  download={file.filename}
                >
                  {file.filename}
                </a>
              ) : (
                file.filename + " (in sospeso)"
              )}{" "}
              {folder && (
                <small>
                  {" "}
                  {file.size_bytes.toLocaleString("it")} byte · versione{" "}
                  {file.file_revision}
                </small>
              )}
              {folder && owned && file.ready && (
                <label>
                  Sostituisci {file.filename}
                  <input
                    type="file"
                    accept={
                      file.filename.toLowerCase().endsWith(".png")
                        ? ".png"
                        : ".txt"
                    }
                    onChange={(e) => {
                      const next = e.target.files?.[0];
                      e.target.value = "";
                      if (next) void upload(next, file);
                    }}
                  />
                </label>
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
                          rows.map((row) => (row.id === file.id ? file : row)),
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
            </li>
          ))}
      </ul>
      {trash.length > 0 && (
        <details>
          <summary>Cestino allegati</summary>
          <ul>
            {trash.map((file) => (
              <li key={file.id}>
                {file.filename}{" "}
                <button
                  className="secondary"
                  disabled={file.purging}
                  onClick={() => void change(file, "restore")}
                >
                  Ripristina {file.filename}
                </button>{" "}
                <button
                  className="secondary"
                  onClick={() => void change(file, "purge")}
                >
                  Elimina definitivamente {file.filename}
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {fresh && <FreshLogin confirmed={() => setFresh(false)} />}
      <p role="status">{busy ? "Operazione in corso…" : message}</p>
    </fieldset>
  );
}
