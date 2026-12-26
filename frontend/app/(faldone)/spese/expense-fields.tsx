import { useState } from "react";
import { decimalMark, msg, t } from "../../text";
import { ChoiceField, DayField, ProjectField } from "../form-parts";
import { addDays } from "../week";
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
  msg("Travel"),
  msg("Lodging"),
  msg("Meals"),
  msg("Materials"),
  msg("Software"),
  msg("Training"),
];

export interface Money {
  amount: string;
  currency: string;
  category: string;
}
export const invalidAmount = msg(
  "Type an amount greater than zero, for example 148.50.",
);

/** The typed amount as the service expects it, or null. */
export const readAmount = ({ amount, currency }: Money) =>
  parseAmount(amount, fractionDigits(currency), decimalMark());

/** The amount, large enough to read twice, with its currency. */
export function AmountField({
  form,
  value,
  change,
}: {
  /** The form that sends it, when the field stands in the head of a sheet. */
  form?: string;
  value: Pick<Money, "amount" | "currency">;
  change: (next: Partial<Money>) => void;
}) {
  return (
    <div className="amount-field">
      <label>
        <span className="visually-hidden">{t("Amount")}</span>
        <input
          className="amount-input"
          data-first-field={form && ""}
          form={form}
          inputMode="decimal"
          autoComplete="off"
          placeholder="0,00"
          maxLength={26}
          required
          value={value.amount}
          onChange={({ target }) => change({ amount: target.value })}
        />
      </label>
      <select
        className="filter"
        aria-label={t("Currency")}
        form={form}
        value={value.currency}
        onChange={({ target }) => change({ currency: target.value })}
      >
        {currencies.map((code) => (
          <option key={code}>{code}</option>
        ))}
      </select>
    </div>
  );
}

const pillLimit = 8;

/** Pills while the allowed categories are few, then a list or free text. */
export function CategoryField({
  value,
  change,
}: {
  value: string;
  change: (category: string) => void;
}) {
  const { data, error } = useCategories();
  const policy = data?.categories ?? [];
  // Until the policy arrives the field takes no text, which a list would hide.
  const waiting = !data && error === undefined;
  // A saved category stays visible even when the policy no longer lists it.
  const [first] = useState(value);
  const listed = [
    ...policy,
    ...(first && !policy.includes(first) ? [first] : []),
  ];
  const label = (name: string) =>
    name +
    (waiting || policy.includes(name) ? "" : ", " + t("no longer allowed"));
  if (policy.length && listed.length <= pillLimit)
    return (
      <ChoiceField
        label={t("Category")}
        value={value}
        choices={listed.map((name) => [name, label(name)] as const)}
        change={change}
      />
    );
  return (
    <label className="field">
      {t("Category")}
      {waiting || policy.length ? (
        <select
          className="input"
          required
          value={value}
          onChange={({ target }) => change(target.value)}
        >
          {!value && (
            <option value="">{waiting ? t("Loading…") : t("Choose")}</option>
          )}
          {listed.map((name) => (
            <option key={name} value={name}>
              {label(name)}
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
            value={value}
            onChange={({ target }) => change(target.value)}
          />
          <datalist id="expense-categories">
            {suggested.map((name) => (
              <option key={t(name)} value={t(name)} />
            ))}
          </datalist>
        </>
      )}
    </label>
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

/** Says what keeps an expense from being saved, or nothing. */
export const expenseProblem = (text: Money) =>
  !readAmount(text)
    ? t(invalidAmount)
    : text.category.trim()
      ? ""
      : t("Choose a category.");

/** Request fields, or null when the amount or the category is missing. */
export function expenseBody(text: ExpenseText, saved?: ExpenseText) {
  const amount = readAmount(text);
  if (!amount || !text.category.trim()) return null;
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
  const { projects: known, today, revision } = useWorkspace();
  const projects = useResource<{ id: string; name: string }[]>(
    useExpensePath() + "/project-options",
    revision,
  );
  const update = (next: Partial<ExpenseText>) => change({ ...value, ...next });
  return (
    <>
      <label className="field">
        {t("What it’s for::expense")}
        <input
          className="input"
          maxLength={2000}
          required
          value={value.description}
          placeholder={t("For example, London–Paris train")}
          onChange={({ target }) => update({ description: target.value })}
        />
      </label>
      <CategoryField
        value={value.category}
        change={(category) => update({ category })}
      />
      <DayField
        label={t("Date")}
        input={t("Date of the expense")}
        value={value.spent_on}
        days={[
          [today, t("Today")],
          [addDays(today, -1), t("Yesterday")],
        ]}
        change={(spent_on) => update({ spent_on })}
      />
      {(projects.data?.length ?? 0) > 0 && (
        <ProjectField
          value={value.project}
          others={[["", t("No projects")]]}
          choices={projects.data!.map((option) => ({
            color: "none",
            shape: null,
            ...known.get(option.id),
            ...option,
          }))}
          change={(project) => update({ project })}
        />
      )}
    </>
  );
}
