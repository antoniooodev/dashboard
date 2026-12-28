import { useEffect, useState } from "react";
import { request } from "../../model";
import { t } from "../../text";
import { AreaObject } from "../art";
import { Problem } from "../sheet";
import { dayInSentence } from "../week";
import { useAction, useReceipt, useWorkspace } from "../workspace";
import {
  amount,
  articleSheet,
  euro,
  plural,
  readNumber,
  typed,
  useRights,
  useStock,
  useWarehousePath,
  type Order,
  type Orders,
  type Proposal,
} from "./model";
import { ArticleSolid, QuantityField } from "./parts";

export const orderSheet = (id: string) => "stock-order:" + id;
/** Pieces received out of the pieces ordered. */
export const progress = ({ lines }: Order) => {
  const ordered = lines.reduce((sum, { quantity }) => sum + quantity, 0);
  const received = lines.reduce(
    (sum, line) => sum + Math.min(line.received, line.quantity),
    0,
  );
  return { ordered, received, share: ordered ? received / ordered : 0 };
};

type Line = Proposal["lines"][number];
interface Choice {
  on: boolean;
  quantity: string;
}

/** What is about to run out, by supplier, and what is already on its way. */
export function OrdersSection() {
  const { data, error, retry } = useStock<Orders>("/orders", true);
  const { manages } = useRights();
  if (!data)
    return error === undefined ? (
      <p role="status">{t("Preparing the proposals…")}</p>
    ) : (
      <p className="problem" role="alert">
        {t("Couldn’t read the orders.")}{" "}
        <button type="button" className="link" onClick={retry}>
          {t("Try again")}
        </button>
      </p>
    );
  const open = data.orders.filter(({ closed_at }) => !closed_at);
  const closed = data.orders.filter(({ closed_at }) => closed_at);
  return (
    <div className="stock-columns">
      {manages ? (
        <Proposals proposals={data.proposals} />
      ) : (
        <p className="quiet">
          {t(
            "Only the warehouse managers see the reorder proposals. Here you find the orders on their way.",
          )}
        </p>
      )}
      <section className="stock-aside" aria-label={t("Arriving")}>
        <h2>{t("Arriving")}</h2>
        <OrderList orders={open} none={t("No orders on their way.")} />
        {closed.length > 0 && (
          <>
            <h2>{t("Closed recently")}</h2>
            <OrderList orders={closed} />
          </>
        )}
      </section>
    </div>
  );
}

export function OrderList({
  orders,
  none,
}: {
  orders: Order[];
  none?: string;
}) {
  const { open, today } = useWorkspace();
  if (!orders.length) return none ? <p className="quiet">{none}</p> : null;
  return (
    <ul className="arrivals">
      {orders.map((order) => {
        const { received, ordered, share } = progress(order);
        const [first, ...others] = order.lines;
        const late =
          !order.closed_at && order.expected_on && order.expected_on < today;
        return (
          <li key={order.id}>
            <button
              type="button"
              data-opens={orderSheet(order.id)}
              onClick={() => open(orderSheet(order.id))}
            >
              <span>
                <strong>{order.supplier || t("No supplier")}</strong>
                <span>
                  {order.closed_at
                    ? t("Order {number}", { number: order.number })
                    : received > 0
                      ? t("partly arrived")
                      : order.expected_on
                        ? late
                          ? t("expected {day}", {
                              day: dayInSentence(order.expected_on, today),
                            })
                          : dayInSentence(order.expected_on, today)
                        : t("no date")}
                </span>
              </span>
              <span>
                {amount(first.quantity)} {first.item.name}
                {others.length > 0 &&
                  " + " + plural(others.length, t("other"), t("others"))}
              </span>
              <span className="bar" aria-hidden="true">
                <span style={{ width: `${share * 100}%` }} />
              </span>
              <span className="visually-hidden">
                {t("{amount} of {total} arrived", {
                  amount: amount(received),
                  total: amount(ordered),
                })}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function Proposals({ proposals }: { proposals: Proposal[] }) {
  const { refresh, open } = useWorkspace();
  const path = useWarehousePath() + "/orders";
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [created, setCreated] = useState("");
  const { run, busy, problem } = useAction(refresh);
  const receipt = useReceipt();
  // Proposals change with every movement. What was typed belongs to the old ones.
  useEffect(() => setChoices({}), [proposals]);
  const of = (line: Line): Choice =>
    choices[line.item.id] ?? { on: true, quantity: typed(line.quantity) };
  const set = (line: Line, next: Partial<Choice>) =>
    setChoices({ ...choices, [line.item.id]: { ...of(line), ...next } });

  const named = proposals.filter(({ supplier }) => supplier);
  const unnamed = proposals.find(({ supplier }) => !supplier);
  const chosen = named.flatMap(({ supplier, lines }) =>
    lines
      .filter((line) => of(line).on)
      .map((line) => ({
        supplier,
        line,
        quantity: readNumber(of(line).quantity) ?? 0,
      })),
  );
  const total = chosen.reduce(
    (sum, { line, quantity }) => sum + quantity * (line.unit_cost ?? 0),
    0,
  );
  const unpriced = chosen.filter(({ line }) => line.unit_cost === null).length;
  const invalid = chosen.some(({ quantity }) => quantity <= 0);

  async function create() {
    const orders = [...new Set(chosen.map(({ supplier }) => supplier))].map(
      (supplier) => ({
        supplier,
        lines: chosen
          .filter((entry) => entry.supplier === supplier)
          .map(({ line, quantity }) => ({ item_id: line.item.id, quantity })),
      }),
    );
    const body = JSON.stringify({ orders });
    const saved = await run(() =>
      request<{ numbers?: number[] }>(path, {
        method: "POST",
        headers: receipt(body),
        body,
      }),
    );
    if (!saved) return;
    // The same quantities may be needed again another day.
    receipt("");
    setCreated(
      orders.length === 1
        ? t("Order created. Open it to copy its text and send it.")
        : t(
            "{count} orders created. Open them to copy their text and send them.",
            { count: orders.length },
          ),
    );
  }

  return (
    <>
      <div className="proposals">
        {proposals.length === 0 && (
          <div className="empty">
            <AreaObject name="warehouse" />
            <h2>{t("Nothing is missing")}</h2>
            <p>
              {t(
                "When an item falls below its minimum stock, the proposal for its supplier appears here, ready.",
              )}
            </p>
          </div>
        )}
        {named.map(({ supplier, lines }) => (
          <section key={supplier} aria-label={supplier}>
            <h2>
              {supplier}
              <span>{plural(lines.length, t("item"), t("items"))}</span>
            </h2>
            <ul>
              {lines.map((line) => {
                const { on, quantity } = of(line);
                const cost =
                  line.unit_cost !== null &&
                  euro((readNumber(quantity) ?? 0) * line.unit_cost);
                return (
                  <li key={line.item.id} data-off={!on || undefined}>
                    <input
                      type="checkbox"
                      aria-label={t("Order {name}", { name: line.item.name })}
                      checked={on}
                      onChange={({ target }) =>
                        set(line, { on: target.checked })
                      }
                    />
                    <ArticleSolid item={line.item} />
                    <div>
                      <button
                        type="button"
                        className="link"
                        data-opens={articleSheet(line.item.id)}
                        onClick={() => open(articleSheet(line.item.id))}
                      >
                        {line.item.name}
                      </button>
                      <p className="quiet">{outlook(line)}</p>
                    </div>
                    <QuantityField
                      label={t("Quantity of {name}", { name: line.item.name })}
                      value={quantity}
                      minimum={1}
                      step={line.item.minimum > 40 ? 10 : 1}
                      change={(value) => set(line, { quantity: value })}
                    />
                    <span className="proposal-cost">
                      {cost || <span className="quiet">{t("no cost")}</span>}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        {unnamed && (
          <section aria-label={t("No supplier")}>
            <h2>{t("No supplier")}</h2>
            <p className="quiet">
              {t(
                "To order them, you need to say from whom. Open the item and add a supplier.",
              )}
            </p>
            <ul className="settings-list">
              {unnamed.lines.map(({ item }) => (
                <li key={item.id}>
                  <ArticleSolid item={item} />
                  <div>
                    <strong>{item.name}</strong>
                    <span>
                      {t("You have {amount}", { amount: amount(item.free) })}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="button"
                    aria-label={t("Choose the supplier of {name}", {
                      name: item.name,
                    })}
                    onClick={() => open(articleSheet(item.id, "fornitori"))}
                  >
                    {t("Choose")}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
      {(named.length > 0 || created) && (
        <section className="stock-aside ask" aria-label={t("Orders to create")}>
          {named.length > 0 && (
            <div className="decision">
              <h2>{t("Create these orders?")}</h2>
              <p className="amount">{euro(total)}</p>
              <p>
                {t("{articles}, one order per supplier.", {
                  articles: plural(chosen.length, t("item"), t("items")),
                })}
                {unpriced > 0 &&
                  " " +
                    t("{count} without a cost.", { count: amount(unpriced) })}
              </p>
              <div className="actions">
                <button
                  type="button"
                  className="button primary"
                  disabled={busy || !chosen.length || invalid}
                  onClick={() => void create()}
                >
                  {t("Create the orders")}
                </button>
              </div>
              <Problem>
                {invalid
                  ? t("Check the quantities: they need a number.")
                  : problem}
              </Problem>
            </div>
          )}
          <p role="status">{created}</p>
        </section>
      )}
    </>
  );
}

function outlook({ item, days, lead }: Line) {
  return [
    days !== null && item.free > 0
      ? t("You have {amount}, enough for {days}.", {
          amount: amount(item.free),
          days: plural(days, t("day"), t("days")),
        })
      : t("You have {amount}.", { amount: amount(item.free) }),
    item.coming > 0 && t("{amount} arriving.", { amount: amount(item.coming) }),
    t("Arrives in {days}.", { days: plural(lead, t("day"), t("days")) }),
  ]
    .filter(Boolean)
    .join(" ");
}
