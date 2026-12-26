import { useEffect, useState } from "react";
import { request } from "../../model";
import { AreaObject } from "../art";
import { Problem } from "../sheet";
import { nearDayLabel } from "../week";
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
  const { data, error, retry } = useStock<Orders>("/orders");
  const { manages } = useRights();
  if (!data)
    return error === undefined ? (
      <p role="status">Preparo le proposte…</p>
    ) : (
      <p className="problem" role="alert">
        Non riesco a leggere gli ordini.{" "}
        <button type="button" className="link" onClick={retry}>
          Riprova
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
          Le proposte di riordino le vede chi gestisce il magazzino. Qui trovi
          gli ordini in arrivo.
        </p>
      )}
      <section className="stock-aside" aria-label="In arrivo">
        <h2>In arrivo</h2>
        <OrderList orders={open} none="Nessun ordine in viaggio." />
        {closed.length > 0 && (
          <>
            <h2>Chiusi di recente</h2>
            <OrderList orders={closed} />
          </>
        )}
      </section>
    </div>
  );
}

function OrderList({ orders, none }: { orders: Order[]; none?: string }) {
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
                <strong>{order.supplier || "Senza fornitore"}</strong>
                <span>
                  {order.closed_at
                    ? "Ordine " + order.number
                    : received > 0
                      ? "arrivato in parte"
                      : order.expected_on
                        ? (late ? "atteso " : "") +
                          nearDayLabel(order.expected_on, today).toLowerCase()
                        : "senza data"}
                </span>
              </span>
              <span>
                {amount(first.quantity)} {first.item.name}
                {others.length > 0 &&
                  " e " + plural(others.length, "altro", "altri")}
              </span>
              <span className="bar" aria-hidden="true">
                <span style={{ width: `${share * 100}%` }} />
              </span>
              <span className="visually-hidden">
                Arrivati {amount(received)} su {amount(ordered)}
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
        ? "Ordine creato. Aprilo per copiarne il testo e mandarlo."
        : `${orders.length} ordini creati. Aprili per copiarne il testo e mandarli.`,
    );
  }

  return (
    <>
      <div className="proposals">
        {proposals.length === 0 && (
          <div className="empty">
            <AreaObject name="warehouse" />
            <h2>Non manca niente</h2>
            <p>
              Quando un articolo scende sotto la scorta minima, qui trovi la
              proposta pronta per il suo fornitore.
            </p>
          </div>
        )}
        {named.map(({ supplier, lines }) => (
          <section key={supplier} aria-label={supplier}>
            <h2>{supplier}</h2>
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
                      aria-label={"Ordina " + line.item.name}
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
                      label={"Quantità di " + line.item.name}
                      value={quantity}
                      minimum={1}
                      step={line.item.minimum > 40 ? 10 : 1}
                      change={(value) => set(line, { quantity: value })}
                    />
                    <span className="proposal-cost">
                      {cost || <span className="quiet">senza costo</span>}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        {unnamed && (
          <section aria-label="Senza fornitore">
            <h2>Senza fornitore</h2>
            <p className="quiet">
              Per ordinarli serve sapere a chi. Apri l’articolo e aggiungi un
              fornitore.
            </p>
            <ul className="settings-list">
              {unnamed.lines.map(({ item }) => (
                <li key={item.id}>
                  <ArticleSolid item={item} />
                  <div>
                    <strong>{item.name}</strong>
                    <span>Ne hai {amount(item.free)}</span>
                  </div>
                  <button
                    type="button"
                    className="button"
                    aria-label={"Scegli il fornitore di " + item.name}
                    onClick={() => open(articleSheet(item.id, "fornitori"))}
                  >
                    Scegli
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
      {(named.length > 0 || created) && (
        <section className="stock-aside ask" aria-label="Ordini da creare">
          {named.length > 0 && (
            <div className="decision">
              <h2>Creo questi ordini?</h2>
              <p className="amount">{euro(total)}</p>
              <p>
                {plural(chosen.length, "articolo", "articoli")}, un ordine per
                fornitore.
                {unpriced > 0 && ` ${amount(unpriced)} senza costo.`}
              </p>
              <div className="actions">
                <button
                  type="button"
                  className="button primary"
                  disabled={busy || !chosen.length || invalid}
                  onClick={() => void create()}
                >
                  Crea gli ordini
                </button>
              </div>
              <Problem>
                {invalid ? "Controlla le quantità: serve un numero." : problem}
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
  const left =
    days !== null && item.free > 0
      ? `, bastano per ${plural(days, "giorno", "giorni")}`
      : "";
  const arriving = item.coming ? ` ${amount(item.coming)} in arrivo.` : "";
  return `Ne hai ${amount(item.free)}${left}.${arriving} Arriva in ${plural(lead, "giorno", "giorni")}.`;
}
