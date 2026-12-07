import { useEffect, useState } from "react";
import { ApiError, request } from "./model";
import { FileDrop } from "./file-drop";
import { Camera } from "lucide-react";
import { photoToPng } from "./photo-receipt";

interface Receipt {
  id: string;
  filename: string;
  size_bytes: number | string;
  ready: boolean;
}
interface Receipts {
  enabled: boolean;
  writable?: boolean;
  removable?: boolean;
  items?: Receipt[];
}

async function readBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export function ExpenseReceipts({
  path,
  locked,
  disabled,
  expire,
  changed,
}: {
  path: string;
  locked: boolean;
  disabled: boolean;
  expire: () => void;
  changed: (state: { ready: number; pending: number; busy: boolean }) => void;
}) {
  const [data, setData] = useState<Receipts | null>(null);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const base = path + "/receipts";
  const files = data?.items ?? [];
  const ready = files.filter((file) => file.ready).length;
  const pending = files.length - ready;

  useEffect(() => {
    changed({ ready, pending, busy });
  }, [busy, changed, pending, ready]);

  useEffect(() => {
    const controller = new AbortController();
    void request<Receipts>(base, { signal: controller.signal }).then(
      (result) => {
        if (controller.signal.aborted) return;
        setData(result);
        setBusy(false);
      },
      (cause) => {
        if (controller.signal.aborted) return;
        setData(null);
        setBusy(false);
        if (cause instanceof ApiError && cause.status === 401) expire();
        else setError("Impossibile caricare i giustificativi.");
      },
    );
    return () => controller.abort();
  }, [base, expire, locked, revision]);

  async function mutate(file: File | Receipt) {
    const upload = file instanceof File;
    if (busy) return;
    setMessage("");
    setError("");
    if (upload && (file.size < 1 || file.size > 2097152)) {
      setError("Scegli un file tra 1 byte e 2 MiB.");
      return;
    }
    setBusy(true);
    try {
      if (upload) {
        const pending = files.find(
          (item) =>
            !item.ready &&
            item.filename === file.name &&
            Number(item.size_bytes) === file.size,
        );
        const data = await readBase64(file);
        await request(base + "/" + (pending?.id ?? crypto.randomUUID()), {
          method: "PUT",
          body: JSON.stringify({ filename: file.name, data }),
        });
        setMessage("Giustificativo verificato e salvato.");
      } else {
        await request(base + "/" + file.id, { method: "DELETE" });
        setMessage("Giustificativo rimosso.");
      }
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) expire();
      else
        setError(
          upload
            ? "Caricamento non riuscito. Verifica formato, dimensione e quota, oppure riprova."
            : "Impossibile rimuovere il giustificativo.",
        );
    } finally {
      setRevision((value) => value + 1);
    }
  }

  if (!data?.enabled && !error) return null;
  return (
    <section aria-labelledby="expense-receipts-title">
      <h3 id="expense-receipts-title">Giustificativi</h3>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {data?.writable && !locked && (
        <>
          <FileDrop
            label="Carica giustificativo (.pdf, .png o .txt, massimo 2 MiB)"
            accept=".pdf,.png,.txt"
            constraints="Ricevuta o fattura · PDF, PNG o TXT fino a 2 MiB"
            compact
            disabled={busy || disabled}
            onFiles={async (list) => {
              for (const file of list) await mutate(file);
            }}
          />
          <label className="receipt-photo secondary">
            <Camera size={16} aria-hidden="true" />
            Scatta una foto della ricevuta
            <input
              type="file"
              accept="image/*"
              capture="environment"
              className="visually-hidden"
              disabled={busy || disabled}
              onChange={async (event) => {
                const photo = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (!photo) return;
                const png = await photoToPng(photo);
                if (png) await mutate(png);
                else
                  setError(
                    "Non riesco a leggere questa foto. Riprova o carica un PDF.",
                  );
              }}
            />
          </label>
        </>
      )}
      {data?.enabled && !files.length && <p>Nessun giustificativo allegato.</p>}
      {files.length > 0 && (
        <ul className="expense-receipt-list file-rows">
          {files.map((file) => (
            <li key={file.id} className="file-row">
              {file.ready && file.filename.toLowerCase().endsWith(".png") && (
                <img
                  className="expense-receipt-thumb"
                  src={"/api/v1/" + base + "/" + file.id}
                  alt=""
                  loading="lazy"
                />
              )}
              {file.ready ? (
                <a
                  href={"/api/v1/" + base + "/" + file.id}
                  download={file.filename}
                >
                  {file.filename}
                </a>
              ) : (
                <span>{file.filename} (in sospeso)</span>
              )}
              {data?.removable && !locked && (
                <button
                  className="secondary"
                  type="button"
                  disabled={busy || disabled}
                  aria-label={"Rimuovi " + file.filename}
                  onClick={() => void mutate(file)}
                >
                  Rimuovi
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {error && !data && (
        <button
          type="button"
          className="secondary"
          onClick={() => {
            setError("");
            setRevision((value) => value + 1);
          }}
        >
          Ricarica giustificativi
        </button>
      )}
    </section>
  );
}
