import { type Message, msg, numberFormat, t } from "../../text";
import { useKept, useWorkspace } from "../workspace";
import { formatAmount } from "./model";
import type { Line } from "./workbook";

/** Categories that the reading of a spreadsheet gives by itself. */
export const usualCategories: Record<string, Message> = {
  Hardware: msg("Hardware"),
  Software: msg("Software"),
  Furniture: msg("Furniture"),
  "Office supplies": msg("Office supplies"),
  Materials: msg("Materials"),
  Services: msg("Services"),
  Travel: msg("Travel"),
  Lodging: msg("Lodging"),
  Meals: msg("Meals"),
  Training: msg("Training"),
  Other: msg("Other::expense"),
  "Shipping and fees": msg("Shipping and fees"),
  Discounts: msg("Discounts"),
  Taxes: msg("Taxes"),
};
export const categoryName = (category: string) =>
  Object.hasOwn(usualCategories, category)
    ? t(usualCategories[category])
    : category;

/** Adds decimal texts without losing digits. */
export function addAmounts(amounts: string[]) {
  const places = Math.max(
    0,
    ...amounts.map((amount) => (amount.split(".")[1] ?? "").length),
  );
  const total = amounts.reduce((sum, amount) => {
    const [whole, fraction = ""] = amount.replace("-", "").split(".");
    const value = BigInt(whole + fraction.padEnd(places, "0"));
    return sum + (amount.startsWith("-") ? -value : value);
  }, 0n);
  const text = String(total < 0n ? -total : total).padStart(places + 1, "0");
  const whole = text.slice(0, text.length - places);
  return (
    (total < 0n ? "-" : "") +
    (places ? `${whole}.${text.slice(-places)}` : whole)
  );
}

/** Products by category, then what is added and taken off, then the total. */
const order = (category: string) =>
  ["Shipping and fees", "Discounts", "Taxes"].indexOf(category);

export function ExpenseLines({
  lines,
  currency,
  change,
}: {
  lines: Line[];
  currency: string;
  /** Moves a line to another category, before it is saved. */
  change?: (index: number, category: string) => void;
}) {
  const groups = new Map<string, number[]>();
  lines.forEach(({ category }, index) =>
    groups.set(category, [...(groups.get(category) ?? []), index]),
  );
  const names = [...groups.keys()].sort(
    (one, other) => order(one) - order(other),
  );
  const money = (amount: string) => formatAmount(amount, currency);
  const choices = [
    ...new Set([
      ...Object.keys(usualCategories).filter((name) => order(name) < 0),
      ...names.filter((name) => order(name) < 0),
    ]),
  ];
  return (
    <table className="expense-lines">
      <thead>
        <tr>
          <th scope="col">{t("Description")}</th>
          <th scope="col">{t("Quantity")}</th>
          <th scope="col">{t("Price")}</th>
          <th scope="col">{t("Amount")}</th>
        </tr>
      </thead>
      {names.map((name) => {
        const own = groups.get(name)!;
        return (
          <tbody key={name}>
            <tr>
              <th scope="colgroup" colSpan={3}>
                {categoryName(name)}
              </th>
              <td>{money(addAmounts(own.map((at) => lines[at].amount)))}</td>
            </tr>
            {own.map((at) => {
              const line = lines[at];
              return (
                <tr key={at}>
                  <td>
                    {line.description ||
                      (line.tax_rate
                        ? t("VAT {rate}%", { rate: line.tax_rate })
                        : t("VAT"))}
                    {line.code && <small>{line.code}</small>}
                    {change && line.kind === "item" && (
                      <select
                        aria-label={t("Category of {name}", {
                          name: line.description,
                        })}
                        value={line.category}
                        onChange={({ target }) => change(at, target.value)}
                      >
                        {choices.map((choice) => (
                          <option key={choice} value={choice}>
                            {categoryName(choice)}
                          </option>
                        ))}
                      </select>
                    )}
                  </td>
                  <td>
                    {line.quantity &&
                      numberFormat({ maximumFractionDigits: 4 }).format(
                        Number(line.quantity),
                      )}
                  </td>
                  <td>{line.unit_price && money(line.unit_price)}</td>
                  <td>{money(line.amount)}</td>
                </tr>
              );
            })}
          </tbody>
        );
      })}
      <tfoot>
        <tr>
          <th scope="row" colSpan={3}>
            {t("Total")}
          </th>
          <td>{money(addAmounts(lines.map(({ amount }) => amount)))}</td>
        </tr>
      </tfoot>
    </table>
  );
}

/** The lines that came with an expense, when it has any. */
export function SavedLines({
  path,
  amount,
  currency,
}: {
  path: string;
  amount: string;
  currency: string;
}) {
  const { revision } = useWorkspace();
  const { data } = useKept<Line[]>(path + "/lines", revision);
  if (!data?.length) return null;
  const total = addAmounts(data.map((line) => line.amount));
  return (
    <section>
      <h3>{t("What it contains")}</h3>
      <ExpenseLines lines={data} currency={currency} />
      {Number(addAmounts([total, "-" + amount])) !== 0 && (
        <p className="quiet">
          {t("The amount was changed after the import, so the lines differ.")}
        </p>
      )}
    </section>
  );
}
