import { useRef, useState } from "react";
import { ApiError, request } from "../../model";
import { photoToPng } from "../../photo-receipt";
import { readFile, sizeLabel } from "../documenti/files";
import { AreaObject } from "../art";
import { FileMark, IconButton } from "../form-parts";
import { Problem } from "../sheet";
import { signIn } from "../../sign-in";
import { useResource, useWorkspace } from "../workspace";

interface Receipt {
  id: string;
  filename: string;
  size_bytes: number;
  ready: boolean;
}
interface ReceiptList {
  enabled: boolean;
  writable?: boolean;
  removable?: boolean;
  items?: Receipt[];
}
const largest = 2097152;
const accepted = /\.(pdf|png|txt)$/i;
const failures: Record<number, string> = {
  400: "File rifiutato: il contenuto non corrisponde al tipo, oppure l’antivirus l’ha bloccato.",
  409: "Il file è cambiato durante il caricamento. Riprova.",
  413: "Lo spazio del workspace è finito.",
  503: "Il controllo antivirus non risponde. Riprova tra poco.",
};

export const useReceipts = (path: string) =>
  useResource<ReceiptList>(path + "/receipts", useWorkspace().revision);

/** Photos become PNG on this device, because the service accepts no JPEG. */
async function prepare(file: File) {
  if (accepted.test(file.name) && file.size <= largest) return file;
  return file.type.startsWith("image/") ? photoToPng(file) : null;
}

export function Receipts({
  path,
  receipts: { data, error, retry },
  locked,
}: {
  path: string;
  receipts: ReturnType<typeof useReceipts>;
  locked: boolean;
}) {
  const { refresh } = useWorkspace();
  const picker = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [done, setDone] = useState("");
  const items = data?.items ?? [];
  const base = path + "/receipts/";

  async function change(operation: () => Promise<unknown>, message: string) {
    setBusy(true);
    setProblem("");
    setDone("");
    try {
      await operation();
      setDone(message);
    } catch (reason) {
      const status = reason instanceof ApiError ? reason.status : 0;
      if (status === 401) return signIn();
      setProblem(failures[status] ?? "Operazione non riuscita. Riprova.");
    } finally {
      setBusy(false);
      refresh();
    }
  }
  async function add(chosen: File) {
    const file = await prepare(chosen);
    if (!file || !file.size)
      return setProblem("Scegli un PDF, una foto o un file TXT fino a 2 MB.");
    // A retry of the same file completes the upload that was left waiting.
    const waiting = items.find(
      (item) =>
        !item.ready &&
        item.filename === file.name &&
        Number(item.size_bytes) === file.size,
    );
    await change(
      async () =>
        request(base + (waiting?.id ?? crypto.randomUUID()), {
          method: "PUT",
          body: JSON.stringify({
            filename: file.name,
            data: await readFile(file),
          }),
        }),
      file.name + " è allegato.",
    );
  }

  if (error !== undefined && !data)
    return (
      <p className="problem" role="alert">
        Non riesco a caricare i giustificativi.{" "}
        <button type="button" className="link" onClick={retry}>
          Riprova
        </button>
      </p>
    );
  if (!data?.enabled || (locked && !items.length)) return null;
  return (
    <section className="receipts">
      <h3>Giustificativi</h3>
      {items.length > 0 && (
        <ul className="settings-list">
          {items.map((receipt) => (
            <li key={receipt.id}>
              <FileMark name={receipt.filename} />
              <div>
                {receipt.ready ? (
                  <a
                    className="link"
                    href={"/api/v1/" + base + receipt.id}
                    download={receipt.filename}
                  >
                    {receipt.filename}
                  </a>
                ) : (
                  <strong>{receipt.filename}</strong>
                )}
                <span className="quiet">
                  {receipt.ready
                    ? sizeLabel(Number(receipt.size_bytes))
                    : "Caricamento non finito: scegli di nuovo il file oppure toglilo"}
                </span>
              </div>
              {data.removable && !locked && (
                <IconButton
                  icon="close"
                  label={"Togli " + receipt.filename}
                  disabled={busy}
                  onClick={() =>
                    void change(
                      () => request(base + receipt.id, { method: "DELETE" }),
                      receipt.filename + " non è più allegato.",
                    )
                  }
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {data.writable && !locked && (
        <div className="drop">
          <AreaObject name="expenses" />
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => picker.current?.click()}
          >
            {busy ? "Controllo e carico…" : "Allega ricevuta o foto"}
          </button>
          <input
            ref={picker}
            type="file"
            hidden
            aria-label="Giustificativo da allegare"
            accept=".pdf,.png,.txt,image/*"
            onChange={({ target }) => {
              const file = target.files?.[0];
              target.value = "";
              if (file) void add(file);
            }}
          />
        </div>
      )}
      <Problem>{problem}</Problem>
      {done && <p role="status">{done}</p>}
    </section>
  );
}
