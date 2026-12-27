"use client";

import { useId, useRef, useState } from "react";
import { request } from "../../model";
import { decimalMark, language, type Message, msg, t } from "../../text";
import { AreaObject } from "../art";
import { uploadFile } from "../documenti/desk";
import { FileMark } from "../form-parts";
import { Icon } from "../icons";
import { decode, parseCsv } from "../magazzino/csv";
import { PassingReader } from "../reader/reader";
import { Problem, Sheet } from "../sheet";
import { dayMonthLabel } from "../week";
import { useAction, useReceipt, useWorkspace } from "../workspace";
import {
  CategoryField,
  ExpenseFields,
  type ExpenseText,
} from "./expense-fields";
import { categoryName, ExpenseLines } from "./expense-lines";
import {
  formatAmount,
  typedAmount,
  useCategories,
  useExpensePath,
} from "./model";
import { keepWithExpense } from "./receipts";
import {
  readWorkbook,
  type Grid,
  type Mismatch,
  type Reading,
} from "./workbook";

const sizeLimit = 5 * 1024 * 1024;
const lineLimit = 500;
const listLimit = 200;
const shown = 8;

const abouts: Record<Mismatch["about"], Message> = {
  line: msg("Quantity by price gives {expected}, the file says {found}."),
  subtotal: msg("The rows above give {expected}, the file says {found}."),
  tax: msg("The rates give {expected} of VAT, the file says {found}."),
  total: msg("The rows give {expected}, the file says {found}."),
};

/** Reads the file in this browser. Nothing leaves it before "Save". */
async function gridsOf(file: File): Promise<Grid[]> {
  if (/\.(csv|tsv|txt)$/i.test(file.name)) {
    const { heads, rows } = parseCsv(decode(await file.arrayBuffer()));
    return [{ name: file.name, rows: [heads, ...rows] }];
  }
  const { default: read } =
    await import("read-excel-file/universal-single-thread");
  const sheets = await read(await file.arrayBuffer());
  return sheets.map(({ sheet, data }) => ({ name: sheet, rows: data }));
}

/** Turns an order or a list of expenses in a spreadsheet into expenses. */
export function WorkbookSheet({
  project,
  created,
}: {
  project: string;
  created: (sheet: string) => void;
}) {
  const {
    id: workspace,
    overview,
    projects,
    today,
    open,
    refresh,
  } = useWorkspace();
  const path = useExpensePath();
  const form = useId();
  const allowed = useCategories().data?.categories ?? [];
  const [file, setFile] = useState<{ original: File; grids: Grid[] }>();
  const [reading, setReading] = useState<Reading>();
  const [kind, setKind] = useState<Reading["kind"]>("order");
  const [text, setText] = useState<ExpenseText>({
    description: "",
    spent_on: today,
    amount: "",
    currency: "EUR",
    category: "",
    project: projects.has(project) ? project : "",
  });
  const [over, setOver] = useState(false);
  const [refused, setRefused] = useState("");
  const [sent, setSent] = useState(0);
  /** The file, open in the window of documents before anything is saved. */
  const [viewing, setViewing] = useState(false);
  /** What was saved, and where its file went. */
  const [outcome, setOutcome] = useState<{ sheet?: string; problem?: string }>(
    {},
  );
  const { run, busy, problem } = useAction(refresh);
  const receipt = useReceipt();
  /** One key for each row, so that a repeated import makes no doubles. */
  const keys = useRef(new Map<string, string>());

  function show(original: File, grids: Grid[], sheet?: string) {
    const found = readWorkbook(
      sheet ? grids.filter((grid) => grid.name === sheet) : grids,
      { decimalMark: decimalMark() },
    );
    if (!found)
      return setRefused(
        t(
          "No table with descriptions and amounts was found. The first row of the table needs its titles.",
        ),
      );
    if (found.order.lines.length > lineLimit)
      return setRefused(
        t("There are {count} rows: {limit} can be imported at a time.", {
          count: found.order.lines.length,
          limit: lineLimit,
        }),
      );
    const { order } = found;
    const currency = order.currency ?? text.currency;
    setFile({ original, grids });
    setReading(found);
    setKind(found.kind);
    setSent(0);
    // The category of an order is the one that weighs the most.
    const weights = new Map<string, number>();
    for (const line of order.lines)
      if (line.kind === "item")
        weights.set(
          line.category,
          (weights.get(line.category) ?? 0) + Number(line.amount),
        );
    const heaviest = [...weights].sort(([, a], [, b]) => b - a)[0]?.[0] ?? "";
    const category = categoryName(heaviest);
    setText({
      ...text,
      description:
        [order.title, order.supplier].filter(Boolean).join(", ") ||
        original.name.replace(/\.[^.]+$/, ""),
      spent_on: order.day ?? today,
      amount: typedAmount(order.amount, currency),
      currency,
      category:
        !allowed.length || allowed.includes(category)
          ? category.slice(0, 120)
          : "",
    });
  }
  async function take(next: File | undefined) {
    setRefused("");
    if (!next) return;
    if (/\.xls$/i.test(next.name))
      return setRefused(
        t(
          "This is the old Excel format. Save the file as .xlsx and try again.",
        ),
      );
    if (!/\.(xlsx|xlsm|csv|tsv|txt)$/i.test(next.name))
      return setRefused(t("Choose an Excel or CSV file."));
    if (next.size > sizeLimit)
      return setRefused(t("The file is larger than {size} MB.", { size: 5 }));
    try {
      show(next, await gridsOf(next));
    } catch {
      setRefused(t("This file can’t be read. It may be damaged or protected."));
    }
  }
  async function saveOrder() {
    if (!reading || !file) return;
    const { lines, amount } = reading.order;
    if (!text.category.trim()) return setRefused(t("Choose a category."));
    const body = JSON.stringify({
      description: text.description.trim(),
      spent_on: text.spent_on,
      amount,
      currency: text.currency,
      category: text.category.trim(),
      project_id: text.project || null,
      lines: lines.map((line) => ({
        ...line,
        category: categoryName(line.category),
        description:
          line.description ||
          (line.tax_rate
            ? t("VAT {rate}%", { rate: line.tax_rate })
            : t("VAT")),
      })),
    });
    const saved = await run(
      () =>
        request<{ id: string }>(path, {
          method: "POST",
          headers: receipt(body),
          body,
        }),
      { 400: msg("Check date, amount, currency and project.") },
    );
    if (!saved) return;
    const sheet = "expense:" + saved.value.id;
    const lost = await keepWithExpense(
      `${path}/${saved.value.id}`,
      file.original,
    );
    refresh();
    if (!lost) return created(sheet);
    setOutcome({ sheet, problem: lost });
    setSent(1);
    setFile(undefined);
  }
  const rows = reading?.list ?? [];
  const ready = rows.filter(({ day, amount }) => day && amount);
  const categoryOf = (category: string) => {
    const name = categoryName(category);
    return !allowed.length || allowed.includes(name) ? name : text.category;
  };
  async function saveList() {
    if (ready.some(({ category }) => !categoryOf(category).trim()))
      return setRefused(t("Choose a category."));
    const saved = await run(
      async () => {
        for (const [at, entry] of ready.entries()) {
          const body = JSON.stringify({
            description: entry.description,
            spent_on: entry.day,
            amount: entry.amount,
            currency: entry.currency ?? text.currency,
            category: categoryOf(entry.category),
            project_id: text.project || null,
          });
          const name = entry.row + body;
          if (!keys.current.has(name))
            keys.current.set(name, crypto.randomUUID());
          await request(path, {
            method: "POST",
            headers: { "Idempotency-Key": keys.current.get(name)! },
            body,
          });
          setSent(at + 1);
        }
      },
      { 400: msg("Check date, amount, currency and project.") },
    );
    if (!saved || !file) return;
    // Many expenses share one file, so it goes on the desk once.
    if (overview.modules.storage === true) {
      const id = crypto.randomUUID();
      await uploadFile(workspace, null, id, file.original).then(
        (folder) => setOutcome({ sheet: `file:${folder}/${id}` }),
        () =>
          setOutcome({ problem: t("The file couldn’t be kept on the desk.") }),
      );
    }
    setFile(undefined);
  }

  if (!file && sent > 0)
    return (
      <Sheet
        place="wide"
        title={
          sent === 1
            ? t("1 expense added")
            : t("{count} expenses added", { count: sent })
        }
        kind={t("From Excel")}
        object="expenses"
      >
        <p>
          {t(
            "They are drafts: only you see them until you ask for reimbursement.",
          )}
        </p>
        <Problem>{outcome.problem ?? ""}</Problem>
        {outcome.sheet && (
          <div className="actions">
            <button
              type="button"
              className="button primary"
              onClick={() => open(outcome.sheet!)}
            >
              {outcome.sheet.startsWith("file:")
                ? t("Open the file")
                : t("Open the expense")}
            </button>
          </div>
        )}
      </Sheet>
    );
  const { order } = reading ?? {};
  const money = (amount: string) => formatAmount(amount, text.currency);
  const missing = rows
    .filter((entry) => !ready.includes(entry))
    .map(({ row }) => row);
  return (
    <Sheet
      place="wide"
      title={
        !file || !order
          ? t("Expenses from a spreadsheet")
          : kind === "order"
            ? money(order.amount)
            : t("{count} expenses", { count: ready.length })
      }
      kind={t("From Excel")}
      project={projects.get(text.project)}
      object="expenses"
      foot={
        file && (
          <button
            form={form}
            className="button primary"
            disabled={
              busy ||
              (kind === "list" &&
                (!ready.length || ready.length > listLimit)) ||
              (kind === "order" && !(Number(order?.amount) > 0))
            }
          >
            {busy && kind === "list"
              ? t("{done} of {count}", { done: sent, count: ready.length })
              : kind === "order"
                ? t("Save the expense")
                : t("Add {count} expenses", { count: ready.length })}
          </button>
        )
      }
    >
      <form
        id={form}
        onSubmit={(event) => {
          event.preventDefault();
          setRefused("");
          void (kind === "order" ? saveOrder() : saveList());
        }}
      >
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
            <FileMark name={file.original.name} />
          ) : (
            <AreaObject name="expenses" />
          )}
          <span>
            <strong>
              {file ? file.original.name : t("Choose an Excel or CSV file")}
            </strong>
            <span className="quiet">
              {file
                ? t("Change file")
                : t(
                    "Or drag it here. Products, shipping, discounts and VAT are recognized and added up.",
                  )}
            </span>
          </span>
          <input
            type="file"
            className="visually-hidden"
            accept=".xlsx,.xlsm,.csv,.tsv,.txt"
            onChange={({ target }) => {
              void take(target.files?.[0]);
              // The same file can be chosen again after a correction.
              target.value = "";
            }}
          />
        </label>
        {file && (
          <button
            type="button"
            className="button"
            onClick={() => setViewing(true)}
          >
            <Icon name="expand" size={18} />
            {t("See the file")}
          </button>
        )}
        {file && viewing && (
          <PassingReader
            name={file.original.name}
            place={t("On this device")}
            load={() => file.original.arrayBuffer()}
            close={() => setViewing(false)}
          />
        )}
        {!file && (
          <p className="quiet">
            {t("Do you want to see how it works?")}{" "}
            <a
              className="link"
              href={`/examples/order-${language()}.xlsx`}
              download={t("Example order") + ".xlsx"}
            >
              {t("Download an example order")}
            </a>
          </p>
        )}
        {file && reading && order && (
          <>
            <div className="filters">
              <div
                className="choices track"
                role="group"
                aria-label={t("What the file holds")}
              >
                {(
                  [
                    ["order", t("One order")],
                    ["list", t("Many expenses")],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={kind === value}
                    onClick={() => setKind(value)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {file.grids.length > 1 && (
                <select
                  className="filter"
                  aria-label={t("Sheet of the file")}
                  value={reading.sheet}
                  onChange={({ target }) => {
                    setRefused("");
                    show(file.original, file.grids, target.value);
                  }}
                >
                  {file.grids.map(({ name }) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
              )}
            </div>
            {kind === "order" ? (
              <>
                {order.mismatches.length > 0 && (
                  <section className="workbook-check">
                    <h3>{t("Sums to check")}</h3>
                    <ul>
                      {order.mismatches
                        .slice(0, shown)
                        .map(({ row, about, found, expected }) => (
                          <li key={row + about}>
                            {row > 0 && (
                              <strong>{t("Row {row}", { row })}: </strong>
                            )}
                            {t(abouts[about])
                              .replace("{expected}", money(expected))
                              .replace("{found}", money(found))}
                          </li>
                        ))}
                    </ul>
                    {order.mismatches.length > shown && (
                      <p>
                        {t("And {count} more.", {
                          count: order.mismatches.length - shown,
                        })}
                      </p>
                    )}
                  </section>
                )}
                <ExpenseLines
                  lines={order.lines}
                  currency={text.currency}
                  change={(index, category) =>
                    setReading({
                      ...reading,
                      order: {
                        ...order,
                        lines: order.lines.map((line, at) =>
                          at === index ? { ...line, category } : line,
                        ),
                      },
                    })
                  }
                />
                {order.skipped.length > 0 && (
                  <p className="quiet">
                    {t("Rows left out, without an amount: {rows}.", {
                      rows: order.skipped.slice(0, 20).join(", "),
                    })}
                  </p>
                )}
                <ExpenseFields value={text} change={setText} />
              </>
            ) : (
              <>
                <table className="expense-lines">
                  <thead>
                    <tr>
                      <th scope="col">{t("Description")}</th>
                      <th scope="col">{t("Date")}</th>
                      <th scope="col">{t("Category")}</th>
                      <th scope="col">{t("Amount")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ready.map((entry) => (
                      <tr key={entry.row}>
                        <td>{entry.description}</td>
                        <td>{dayMonthLabel(entry.day!)}</td>
                        <td>{categoryOf(entry.category) || "—"}</td>
                        <td>
                          {formatAmount(
                            entry.amount!,
                            entry.currency ?? text.currency,
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {missing.length > 0 && (
                  <p className="quiet">
                    {t("Rows left out, without a date or an amount: {rows}.", {
                      rows: missing.slice(0, 20).join(", "),
                    })}
                  </p>
                )}
                {ready.length > listLimit && (
                  <p className="problem" role="alert">
                    {t(
                      "There are {count} rows: {limit} can be imported at a time.",
                      { count: ready.length, limit: listLimit },
                    )}
                  </p>
                )}
                {ready.some(
                  ({ category }) =>
                    allowed.length > 0 &&
                    !allowed.includes(categoryName(category)),
                ) && (
                  <CategoryField
                    value={text.category}
                    change={(category) => setText({ ...text, category })}
                  />
                )}
              </>
            )}
          </>
        )}
        <Problem>{refused || problem}</Problem>
      </form>
    </Sheet>
  );
}
