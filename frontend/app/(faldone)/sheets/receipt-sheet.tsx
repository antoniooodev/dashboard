import { t } from "../../text";
import { sizeLabel } from "../documenti/files";
import { Reader, ReaderNotice } from "../reader/reader";
import { SheetStatus, useSheetFrame } from "../sheet";
import { useReceipts } from "../spese/receipts";
import { useWorkspace } from "../workspace";

/** A document kept with an expense. The key holds the expense and the file. */
export function ReceiptSheet({ id: key }: { id: string }) {
  const { id: workspace } = useWorkspace();
  const { replace } = useSheetFrame();
  const [expense, id = ""] = key.split("/");
  const path = `workspaces/${workspace}/finance/expenses/${expense}`;
  const { data, error, retry } = useReceipts(path);
  const file = data?.items?.find((entry) => entry.id === id && entry.ready);
  if (!file)
    return (
      <ReaderNotice title={t("File")} place={t("Expense")}>
        <SheetStatus error={error ?? (data ? 404 : undefined)} retry={retry} />
      </ReaderNotice>
    );
  return (
    <Reader
      file={{
        name: file.filename,
        href: `/api/v1/${path}/receipts/${id}`,
        version: 1,
      }}
      place={t("Expense")}
      details={
        <>
          <dl className="facts">
            <dt>{t("Size")}</dt>
            <dd>{sizeLabel(Number(file.size_bytes))}</dd>
          </dl>
          <button
            type="button"
            className="button"
            onClick={() => replace("expense:" + expense)}
          >
            {t("Open the expense")}
          </button>
        </>
      }
    />
  );
}
