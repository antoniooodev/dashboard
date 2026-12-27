import { useMemo, useState } from "react";
import { request } from "../../model";
import { decimalMark, type Message, msg, t } from "../../text";
import { AreaObject } from "../art";
import { FileMark } from "../form-parts";
import { Problem, Sheet, useSheetFrame } from "../sheet";
import { useAction, useReceipt, useWorkspace } from "../workspace";
import {
  decode,
  guessColumns,
  parseCsv,
  readRows,
  type Column,
  type RowProblem,
  type Table,
} from "./csv";
import { plural, useWarehousePath } from "./model";
import { LineField } from "./parts";

const columnLabels: Record<Column, Message> = {
  name: msg("Item"),
  code: msg("Code"),
  barcode: msg("Barcode"),
  quantity: msg("Quantity"),
  unit: msg("Unit"),
  place: msg("Location"),
  category: msg("Category"),
  brand: msg("Brand"),
  minimum: msg("Minimum stock"),
  supplier: msg("Supplier"),
  unit_cost: msg("Cost"),
  note: msg("Note"),
};

const rowLimit = 1000;
const sizeLimit = 1024 * 1024;
const shown = 8;
/** The ones that most sheets have. The others follow when somebody asks. */
const usual: Column[] = ["name", "code", "quantity", "place"];

const explanations: Record<string, Message> = {
  name: msg("The name is missing"),
  code: msg("Code repeated, already in use or with signs that aren’t allowed"),
  barcode: msg("Barcode repeated, already in use or not valid"),
  quantity: msg("The quantity isn’t a number"),
  minimum: msg("The minimum stock isn’t a number"),
  unit_cost: msg("The cost isn’t a number"),
  place: msg("It needs a location such as A-01-1"),
};

/** Brings in the sheet that people used before. Nothing is written until the end. */
export function ImportSheet() {
  const { refresh } = useWorkspace();
  const { close } = useSheetFrame();
  const path = useWarehousePath() + "/import";
  const [file, setFile] = useState<{ name: string; table: Table } | null>(null);
  const [chosen, setChosen] = useState<Partial<Record<Column, number>>>({});
  const [all, setAll] = useState(false);
  const [over, setOver] = useState(false);
  const [refused, setRefused] = useState("");
  /** Rows that the server refused, for the columns that were chosen then. */
  const [checked, setChecked] = useState<RowProblem[] | null>(null);
  const [done, setDone] = useState(0);
  const { run, busy, problem } = useAction(refresh);
  const receipt = useReceipt();
  const read = useMemo(
    () => (file ? readRows(file.table, chosen, decimalMark()) : null),
    [file, chosen],
  );
  const problems = [...(read?.problems ?? []), ...(checked ?? [])];
  const wrong = new Set(problems.map(({ row }) => row));
  const good = read?.rows.filter((_, row) => !wrong.has(row)) ?? [];

  async function check(table: Table, mapping: Partial<Record<Column, number>>) {
    setChosen(mapping);
    setChecked(null);
    if (mapping.name === undefined) return;
    const { rows, problems: unreadable } = readRows(
      table,
      mapping,
      decimalMark(),
    );
    const bad = new Set(unreadable.map(({ row }) => row));
    const sent = rows.flatMap((row, at) => (bad.has(at) ? [] : [{ row, at }]));
    if (!sent.length) return setChecked([]);
    const answer = await run(() =>
      request<{ problems: RowProblem[] }>(path, {
        method: "POST",
        body: JSON.stringify({ rows: sent.map(({ row }) => row) }),
      }),
    );
    if (answer)
      setChecked(
        answer.value.problems.map(({ row, field }) => ({
          row: sent[row].at,
          field,
        })),
      );
  }
  async function take(next: File | undefined) {
    setRefused("");
    if (!next) return;
    if (next.size > sizeLimit)
      return setRefused(
        t("The file is larger than 1 MB. Split it into parts."),
      );
    const table = parseCsv(decode(await next.arrayBuffer()));
    if (!table.rows.length || table.heads.length < 2)
      return setRefused(
        t(
          "No table found. From your spreadsheet, save as CSV with the titles in the first row.",
        ),
      );
    if (table.rows.length > rowLimit)
      return setRefused(
        t("There are {count} rows: {limit} can be imported at a time.", {
          count: table.rows.length,
          limit: rowLimit,
        }),
      );
    setFile({ name: next.name, table });
    await check(table, guessColumns(table.heads));
  }
  async function save() {
    const body = JSON.stringify({ rows: good, apply: true });
    const saved = await run(
      () => request(path, { method: "POST", headers: receipt(body), body }),
      {
        422: msg("Some codes have been used meanwhile. Check the file again."),
      },
    );
    if (saved) setDone(good.length);
    else if (file) void check(file.table, chosen);
  }
  if (done)
    return (
      <Sheet
        place="center"
        title={plural(done, t("item imported"), t("items imported"))}
        kind={t("Import")}
        object="pallet"
        foot={
          <button type="button" className="button primary" onClick={close}>
            {t("Go to the warehouse")}
          </button>
        }
      >
        <p>
          {t(
            "The quantities came in as movements, so the history starts today. The labels are ready to print.",
          )}
        </p>
      </Sheet>
    );
  const title = !file
    ? t("Bring your list here")
    : wrong.size
      ? plural(file.table.rows.length, t("row read"), t("rows read")) +
        ", " +
        t("{count} to fix", { count: wrong.size })
      : plural(file.table.rows.length, t("row read"), t("rows read"));
  return (
    <Sheet
      place="center"
      title={title}
      kind={t("Import")}
      object="pallet"
      foot={
        file && (
          <button
            type="button"
            className="button primary"
            disabled={busy || !checked || !good.length}
            onClick={() => void save()}
          >
            {good.length === 1
              ? t("Import 1 item")
              : t("Import {count} items", { count: good.length })}
          </button>
        )
      }
    >
      <div>
        <label
          className={file ? "import-file" : "drop"}
          data-over={over || undefined}
          onDragOver={(event) => {
            event.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(event) => {
            event.preventDefault();
            setOver(false);
            void take(event.dataTransfer.files[0]);
          }}
        >
          {file ? (
            <FileMark name={file.name} />
          ) : (
            <AreaObject name="documents" />
          )}
          <span>
            <strong>{file ? file.name : t("Choose a CSV file")}</strong>
            <span className="quiet">
              {file
                ? t("Change file")
                : t("Or drag it here. Up to 1,000 rows.")}
            </span>
          </span>
          <input
            type="file"
            className="visually-hidden"
            accept=".csv,.txt,.tsv,text/csv"
            onChange={({ target }) => {
              void take(target.files?.[0]);
              // The same file can be chosen again after a correction.
              target.value = "";
            }}
          />
        </label>
        <Problem>{refused || problem}</Problem>
        {file && (
          <>
            <section className="import-columns" aria-label={t("Columns")}>
              {(Object.keys(columnLabels) as Column[])
                .filter(
                  (column) =>
                    all ||
                    usual.includes(column) ||
                    chosen[column] !== undefined,
                )
                .map((column) => (
                  <LineField key={column} label={t(columnLabels[column])}>
                    {(id) => (
                      <select
                        id={id}
                        className="filter"
                        value={chosen[column] ?? ""}
                        onChange={({ target }) => {
                          const next = { ...chosen };
                          if (target.value) next[column] = Number(target.value);
                          else delete next[column];
                          void check(file.table, next);
                        }}
                      >
                        <option value="">{t("No column")}</option>
                        {file.table.heads.map((head, at) => (
                          <option key={at} value={at}>
                            {t("Column “{head}”", { head: head || at + 1 })}
                          </option>
                        ))}
                      </select>
                    )}
                  </LineField>
                ))}
              {!all && (
                <button
                  type="button"
                  className="link"
                  onClick={() => setAll(true)}
                >
                  {t("Other columns")}
                </button>
              )}
            </section>
            {chosen.name === undefined ? (
              <p className="problem" role="alert">
                {t("Choose at least the column with the item name.")}
              </p>
            ) : (
              problems.length > 0 && (
                <section>
                  <h3>{t("To fix")}</h3>
                  <ul className="settings-list import-problems">
                    {problems.slice(0, shown).map(({ row, field }) => (
                      <li key={row + field}>
                        <div>
                          <strong>
                            {t("Row {row}", { row: row + 2 })}
                            {/* The first row of the file holds the heads. */}
                            {file.table.rows[row]?.[chosen.name ?? 0] &&
                              ", " + file.table.rows[row][chosen.name ?? 0]}
                          </strong>
                          <span>
                            {t(explanations[field] ?? msg("Value not valid"))}
                          </span>
                        </div>
                      </li>
                    ))}
                  </ul>
                  <p className="quiet">
                    {problems.length > shown &&
                      t("And {count} more.", {
                        count: problems.length - shown,
                      }) + " "}
                    {t(
                      "These rows stay out. Fix them in the file and upload it again, or import the others.",
                    )}
                  </p>
                </section>
              )
            )}
            {checked && !problems.length && (
              <p role="status">{t("All rows are fine.")}</p>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
