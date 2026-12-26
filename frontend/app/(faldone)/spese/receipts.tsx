import { useRef, useState } from "react";
import { ApiError, request } from "../../model";
import { photoToPng } from "../../photo-receipt";
import { type Message, msg, t } from "../../text";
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
const failures: Record<number, Message> = {
  400: msg(
    "File refused: the content doesn’t match the type, or the antivirus blocked it.",
  ),
  409: msg("The file changed during the upload. Try again."),
  413: msg("The workspace has no space left."),
  503: msg("The antivirus check isn’t answering. Try again shortly."),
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
      setProblem(t(failures[status] ?? msg("It didn’t work. Try again.")));
    } finally {
      setBusy(false);
      refresh();
    }
  }
  async function add(chosen: File) {
    const file = await prepare(chosen);
    if (!file || !file.size)
      return setProblem(t("Choose a PDF, a photo or a TXT file up to 2 MB."));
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
      t("{name} is attached.", { name: file.name }),
    );
  }

  if (error !== undefined && !data)
    return (
      <p className="problem" role="alert">
        {t("Couldn’t load the receipts.")}{" "}
        <button type="button" className="link" onClick={retry}>
          {t("Try again")}
        </button>
      </p>
    );
  if (!data?.enabled || (locked && !items.length)) return null;
  return (
    <section className="receipts">
      <h3>{t("Receipts")}</h3>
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
                    : t(
                        "Upload not finished: choose the file again or remove it",
                      )}
                </span>
              </div>
              {data.removable && !locked && (
                <IconButton
                  icon="close"
                  label={t("Remove {filename}", { filename: receipt.filename })}
                  disabled={busy}
                  onClick={() =>
                    void change(
                      () => request(base + receipt.id, { method: "DELETE" }),
                      t("{filename} is no longer attached.", {
                        filename: receipt.filename,
                      }),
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
            {busy
              ? t("Checking and uploading…")
              : t("Attach a receipt or photo")}
          </button>
          <input
            ref={picker}
            type="file"
            hidden
            aria-label={t("Receipt to attach")}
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
