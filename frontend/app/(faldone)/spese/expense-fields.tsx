import { useState } from "react";
import { useResource, useWorkspace } from "../workspace";
import { parseAmount } from "./amount";
import {
  currencies,
  fractionDigits,
  typedAmount,
  useCategories,
  useExpensePath,
  type Expense,
} from "./model";

/** Suggestions for workspaces that accept any category. */
const suggested = [
  "Viaggi",
  "Alloggio",
  "Vitto",
  "Materiali",
  "Software",
  "Formazione",
];

export interface Money {
  amount: string;
  currency: string;
  category: string;
}
export const invalidAmount =
  "Scrivi un importo maggiore di zero, per esempio 148,50.";

/** The typed amount as the service expects it, or null. */
export const readAmount = ({ amount, currency }: Money) =>
  parseAmount(amount, fractionDigits(currency));

export function MoneyFields({
  value,
  change,
}: {
  value: Money;
  change: (next: Partial<Money>) => void;
}) {
  const { data, error } = useCategories();
  const policy = data?.categories ?? [];
  // Until the policy arrives the field takes no text, which a list would hide.
  const waiting = !data && error === undefined;
  // A saved category stays visible even when the policy no longer lists it.
  const [first] = useState(value.category);
  const listed = [
    ...policy,
    ...(first && !policy.includes(first) ? [first] : []),
  ];
  return (
    <>
      <div className="when-fields">
        <label className="field">
          Importo
          <input
            className="input"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0,00"
            maxLength={26}
            required
            value={value.amount}
            onChange={({ target }) => change({ amount: target.value })}
          />
        </label>
        <label className="field">
          Valuta
          <select
            className="input"
            value={value.currency}
            onChange={({ target }) => change({ currency: target.value })}
          >
            {currencies.map((code) => (
              <option key={code}>{code}</option>
            ))}
          </select>
        </label>
      </div>
      <label className="field">
        Categoria
        {waiting || policy.length ? (
          <select
            className="input"
            required
            value={value.category}
            onChange={({ target }) => change({ category: target.value })}
          >
            {!value.category && (
              <option value="">{waiting ? "Carico…" : "Scegli"}</option>
            )}
            {listed.map((name) => (
              <option key={name} value={name}>
                {name}
                {!waiting && !policy.includes(name) && ", non più ammessa"}
              </option>
            ))}
          </select>
        ) : (
          <>
            <input
              className="input"
              list="expense-categories"
              maxLength={120}
              required
              value={value.category}
              onChange={({ target }) => change({ category: target.value })}
            />
            <datalist id="expense-categories">
              {suggested.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </>
        )}
      </label>
    </>
  );
}

export interface ExpenseText extends Money {
  description: string;
  spent_on: string;
  project: string;
}
export const expenseText = (expense: Expense): ExpenseText => ({
  description: expense.description,
  spent_on: expense.spent_on,
  amount: typedAmount(expense.amount, expense.currency),
  currency: expense.currency,
  category: expense.category,
  project: expense.project?.id ?? "",
});

/** Request fields, or null when the amount cannot be read. */
export function expenseBody(text: ExpenseText, saved?: ExpenseText) {
  const amount = readAmount(text);
  if (!amount) return null;
  return {
    description: text.description.trim(),
    spent_on: text.spent_on,
    amount,
    currency: text.currency,
    category: text.category.trim(),
    // An untouched project stays out, so that a hidden one is preserved.
    ...((!saved || text.project !== saved.project) && {
      project_id: text.project || null,
    }),
  };
}

export function ExpenseFields({
  value,
  change,
}: {
  value: ExpenseText;
  change: (next: ExpenseText) => void;
}) {
  const { revision } = useWorkspace();
  const projects = useResource<{ id: string; name: string }[]>(
    useExpensePath() + "/project-options",
    revision,
  );
  const update = (next: Partial<ExpenseText>) => change({ ...value, ...next });
  return (
    <>
      <label className="field">
        Per cosa
        <input
          className="input"
          maxLength={2000}
          required
          value={value.description}
          placeholder="Per esempio, treno Milano–Roma"
          onChange={({ target }) => update({ description: target.value })}
        />
      </label>
      <MoneyFields value={value} change={update} />
      <label className="field">
        Data della spesa
        <input
          className="input"
          type="date"
          required
          value={value.spent_on}
          onChange={({ target }) => update({ spent_on: target.value })}
        />
      </label>
      {(projects.data?.length ?? 0) > 0 && (
        <label className="field">
          Progetto
          <select
            className="input"
            value={value.project}
            onChange={({ target }) => update({ project: target.value })}
          >
            <option value="">Nessun progetto</option>
            {projects.data!.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
      )}
    </>
  );
}
