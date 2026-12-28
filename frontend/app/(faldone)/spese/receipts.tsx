import { useRef, useState } from "react";
import { ApiError, request } from "../../model";
import { photoToPng } from "../../photo-receipt";
import { type Message, msg, t } from "../../text";
import { acceptedAttachments, readFile, sizeLabel } from "../documenti/files";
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
const accepted = new RegExp(
  `(${acceptedAttachments.replaceAll(".", "\\.").replaceAll(",", "|")})$`,
  "i",
);
const failures: Record<number, Message> = {
  400: msg(
    "File refused: the content doesn’t match the type, or the antivirus blocked it.",
  ),
  409: msg("The file changed during the upload. Try again."),
  413: msg("The workspace has no space left."),
  503: msg(
    "The antivirus check or the storage isn’t answering. Try again shortly.",
  ),
};

export const useReceipts = (path: string) =>
  useResource<ReceiptList>(path + "/receipts", useWorkspace().revision);

/** Photos that are too large, or in a format of the camera, are drawn again. */
async function prepare(file: File) {
  if (accepted.test(file.name) && file.size <= largest) return file;
  return file.type.startsWith("image/") ? photoToPng(file) : null;
}

/**
 * Keeps the file that an expense was read from. Returns why it could not, and
 * leaves the expense as it is.
 */
export async function keepWithExpense(path: string, original: File) {
  if (!accepted.test(original.name))
    return t("This kind of file can’t be kept with an expense.");
  if (original.size > largest)
    return t("Files with an expense can be up to {size} MB.", { size: 2 });
  // The name may hold signs that the service does not keep.
  const at = original.name.lastIndexOf(".");
  const name =
    original.name
      .slice(0, at)
      .replace(/[^\p{L}\p{N} _().-]+/gu, "-")
      .slice(0, 110) + original.name.slice(at);
  try {
    await request(`${path}/receipts/${crypto.randomUUID()}`, {
      method: "PUT",
      body: JSON.stringify({ filename: name, data: await readFile(original) }),
    });
    return "";
  } catch (reason) {
    const status = reason instanceof ApiError ? reason.status : 0;
    return t(
      failures[status] ??
        msg("This workspace doesn’t keep documents with its expenses."),
    );
  }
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
  const { refresh, open } = useWorkspace();
  const expense = path.split("/").at(-1);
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
      return setProblem(
        t(
          "Choose a PDF, an Office document, a photo or a text file up to 2 MB.",
        ),
      );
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
      <h3>{t("Receipts and documents")}</h3>
      {items.length > 0 && (
        <ul className="settings-list">
          {items.map((receipt) => (
            <li key={receipt.id}>
              <FileMark name={receipt.filename} />
              <div>
                {receipt.ready ? (
                  <button
                    type="button"
                    className="link"
                    data-opens={`receipt:${expense}/${receipt.id}`}
                    onClick={() => open(`receipt:${expense}/${receipt.id}`)}
                  >
                    {receipt.filename}
                  </button>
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
              : t("Attach a receipt or document")}
          </button>
          <input
            ref={picker}
            type="file"
            hidden
            aria-label={t("Receipt to attach")}
            accept={acceptedAttachments + ",image/*"}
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
