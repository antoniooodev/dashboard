import { useState } from "react";
import { localEventDay, request } from "../../model";
import { IconButton } from "../form-parts";
import { Icon } from "../icons";
import { usePages } from "../pages";
import { Face } from "../person";
import { Problem, Sheet, SheetStatus } from "../sheet";
import { dayMonthLabel, nearDayLabel, timeLabel } from "../week";
import { useAction, useWorkspace } from "../workspace";
import { bars } from "./barcode";
import {
  amount,
  articleShape,
  change,
  euro,
  kindLabels,
  measure,
  motive,
  movementPlace,
  plural,
  readNumber,
  stateOf,
  stockSheet,
  useLook,
  useRights,
  useStock,
  useWarehousePath,
  type ArticleDetail,
  type Movement,
  type WarehouseOverview,
} from "./model";
import { ReversalQuestion, useReversal, useReversible } from "./movements";
import { orderSheet } from "./orders";
import { LineField } from "./parts";

const tabs = {
  dove: "Dove",
  persone: "Persone",
  storia: "Storia",
  fornitori: "Fornitori",
} as const;
type Tab = keyof typeof tabs;

/** Everything about one article, one question at a time. */
export function ArticleSheet({ id, tab }: { id: string; tab?: string }) {
  const { open } = useWorkspace();
  const { moves, manages } = useRights();
  const look = useLook();
  const { data, error, retry } = useStock<ArticleDetail>("/articles/" + id);
  const [current, setCurrent] = useState<Tab>(
    tab && tab in tabs ? (tab as Tab) : "dove",
  );
  if (!data)
    return (
      <Sheet title="Articolo" kind="Articolo" object="warehouse">
        <SheetStatus error={error} retry={retry} />
      </Sheet>
    );
  const { stock } = data;
  const kind = [data.category, data.code].filter(Boolean).join(", ");
  return (
    <Sheet
      title={data.name}
      kind={kind}
      project={look(data)}
      object={articleShape(data)}
      foot={
        stock &&
        moves && (
          <>
            <button
              type="button"
              className="button"
              data-opens={stockSheet("out", id)}
              disabled={stock.hand <= 0}
              onClick={() => open(stockSheet("out", id))}
            >
              <Icon name="minus" size={18} />
              Uscita
            </button>
            <button
              type="button"
              className="button primary"
              data-opens={stockSheet("in", id)}
              onClick={() => open(stockSheet("in", id))}
            >
              <Icon name="plus" size={18} />
              Entrata
            </button>
          </>
        )
      }
    >
      <div>
        {stock ? (
          <dl className="figures small">
            {[
              [stock.free, stock.free === 1 ? "disponibile" : "disponibili"],
              [stock.held, stock.held === 1 ? "impegnato" : "impegnati"],
              stock.lent
                ? [stock.lent, "in prestito"]
                : [stock.coming, "in arrivo"],
            ].map(([value, label]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{amount(value as number)}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p>
            Questo articolo è in archivio. La sua storia resta, ma non si muove
            più.
          </p>
        )}
        <div className="choices track" role="group" aria-label="Che cosa vedi">
          {(Object.keys(tabs) as Tab[]).map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={current === name}
              onClick={() => setCurrent(name)}
            >
              {tabs[name]}
            </button>
          ))}
        </div>
        {current === "dove" && <Where article={data} />}
        {current === "persone" && <Loans article={data} />}
        {current === "storia" && <History article={data} />}
        {current === "fornitori" && <Suppliers article={data} />}
        {manages && <Upkeep article={data} />}
      </div>
    </Sheet>
  );
}

function Where({ article }: { article: ArticleDetail }) {
  const { open, today, refresh } = useWorkspace();
  const { moves, manages } = useRights();
  const path = useWarehousePath();
  const { run, busy, problem } = useAction(refresh);
  const { id, unit, places, reservations, orders, stock, barcode } = article;
  const release = (reservation: string) =>
    run(() =>
      request(`${path}/reservations/${reservation}`, { method: "DELETE" }),
    );
  return (
    <>
      <ul className="settings-list">
        {places.map((place) => (
          <li key={place.id}>
            <div>
              <strong>{place.code}</strong>
              <span>{measure(place.quantity, unit)}</span>
            </div>
            {moves && (
              <span className="actions">
                {manages && (
                  <button
                    type="button"
                    className="button"
                    aria-label={"Correggi la quantità in " + place.code}
                    onClick={() => open(stockSheet("correct", id, place.id))}
                  >
                    Correggi
                  </button>
                )}
                <button
                  type="button"
                  className="button"
                  aria-label={"Sposta da " + place.code}
                  onClick={() => open(stockSheet("move", id, place.id))}
                >
                  Sposta
                </button>
              </span>
            )}
          </li>
        ))}
        {reservations.map((reservation) => (
          <li key={reservation.id}>
            <div>
              <strong>{reservation.project}</strong>
              <span>
                {plural(reservation.quantity, "impegnato", "impegnati")} fino al{" "}
                {dayMonthLabel(reservation.until_on)}
              </span>
            </div>
            {moves && (
              <button
                type="button"
                className="button"
                disabled={busy}
                aria-label={"Libera quelli per " + reservation.project}
                onClick={() => void release(reservation.id)}
              >
                Libera
              </button>
            )}
          </li>
        ))}
        {orders.map((order) => (
          <li key={order.id}>
            <div>
              <strong>{order.supplier}</strong>
              <span>
                {amount(order.quantity)} in arrivo
                {order.expected_on &&
                  ", " + nearDayLabel(order.expected_on, today).toLowerCase()}
              </span>
            </div>
            {moves && (
              <button
                type="button"
                className="button"
                aria-label={"Apri l’ordine " + order.number}
                onClick={() => open(orderSheet(order.id))}
              >
                Ordine {order.number}
              </button>
            )}
          </li>
        ))}
      </ul>
      {!places.length && <p className="quiet">Adesso non ce n’è nessuno.</p>}
      <Problem>{problem}</Problem>
      <dl className="facts">
        {stock && (
          <>
            <dt>Stato</dt>
            <dd>{stateOf(stock)}</dd>
            <dt>Scorta minima</dt>
            <dd>
              {measure(stock.minimum, unit)}
              {article.minimum === null && ", calcolata"}
            </dd>
          </>
        )}
        {article.brand && (
          <>
            <dt>Marca</dt>
            <dd>{article.brand}</dd>
          </>
        )}
        {article.aliases && (
          <>
            <dt>Altri nomi</dt>
            <dd>{article.aliases}</dd>
          </>
        )}
      </dl>
      {article.note && <p className="prose">{article.note}</p>}
      {barcode && <Barcode code={barcode} />}
      {moves && stock && stock.free > 0 && (
        <div className="actions">
          <button
            type="button"
            className="button"
            data-opens={"stock-reserve:" + id}
            onClick={() => open("stock-reserve:" + id)}
          >
            Impegna per un progetto
          </button>
        </div>
      )}
    </>
  );
}

/** The bars of a code, sharp at every size, with the digits below them. */
export function Barcode({ code }: { code: string }) {
  const modules = bars(code);
  return (
    <figure className="barcode">
      {modules && (
        <svg
          viewBox={`0 0 ${modules.length} 30`}
          preserveAspectRatio="none"
          shapeRendering="crispEdges"
          aria-hidden="true"
        >
          <path
            d={[...modules.matchAll(/1+/g)]
              .map(
                ({ index, 0: run }) =>
                  `M${index} 0h${run.length}v30h-${run.length}z`,
              )
              .join("")}
          />
        </svg>
      )}
      <figcaption>
        <span className="visually-hidden">Codice a barre </span>
        {code}
      </figcaption>
    </figure>
  );
}

function Loans({ article }: { article: ArticleDetail }) {
  const { id: workspace, open, today, zone } = useWorkspace();
  const { moves } = useRights();
  const { id, loans, stock, unit } = article;
  return (
    <>
      {loans.length ? (
        <ul className="settings-list">
          {loans.map((loan) => {
            const name = loan.person?.name ?? "Ex membro";
            const late = loan.due_on && loan.due_on < today;
            return (
              <li key={loan.id}>
                <Face person={loan.person ?? { name }} workspace={workspace} />
                <div>
                  <strong>{name}</strong>
                  <span>
                    {measure(loan.quantity, unit)},{" "}
                    {loan.due_on
                      ? (late ? "doveva rientrare " : "rientra ") +
                        nearDayLabel(loan.due_on, today).toLowerCase()
                      : "dal " + dayMonthLabel(localEventDay(loan.since, zone))}
                  </span>
                  {loan.note && <span>{loan.note}</span>}
                </div>
                {moves && (
                  <button
                    type="button"
                    className="button"
                    aria-label={"Registra il rientro da " + name}
                    onClick={() => open(stockSheet("return", id, loan.id))}
                  >
                    Rientro
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="quiet">Nessuno ne ha uno in prestito.</p>
      )}
      {moves && stock && stock.free > 0 && (
        <div className="actions">
          <button
            type="button"
            className="button"
            data-opens={stockSheet("loan", id)}
            onClick={() => open(stockSheet("loan", id))}
          >
            <Icon name="hand" size={18} />
            Consegna a qualcuno
          </button>
        </div>
      )}
    </>
  );
}

function History({ article }: { article: ArticleDetail }) {
  const { zone, today } = useWorkspace();
  const path = useWarehousePath();
  const { data, items, error, retry, pager } = usePages(
    `${path}/movements?article=${article.id}`,
    (page: { items: Movement[]; next: string | null }) => page.items,
    "before",
    "Mostra i precedenti",
  );
  const reversible = useReversible();
  const reversal = useReversal();
  if (!data) return <SheetStatus error={error} retry={retry} />;
  if (!items.length)
    return <p className="quiet">Non si è ancora mosso niente.</p>;
  return (
    <>
      <ol className="trail stock-trail">
        {items.map((movement) => (
          <li key={movement.id} data-reversed={movement.reversed || undefined}>
            <strong>
              {kindLabels[movement.kind]} {change(movement)}
              {motive(movement) && ", " + motive(movement)}
            </strong>
            <span>
              {movement.own ? "Tu" : (movement.actor?.name ?? "Ex membro")},{" "}
              {nearDayLabel(
                localEventDay(movement.occurred_at, zone),
                today,
              ).toLowerCase()}{" "}
              alle {timeLabel(movement.occurred_at, zone)},{" "}
              {movementPlace(movement)}
              {movement.reversed && ". Annullato"}
            </span>
            {movement.note && <p>{movement.note}</p>}
            {reversible(movement) && (
              <IconButton
                icon="undo"
                label={`Annulla ${kindLabels[movement.kind].toLowerCase()} ${change(movement)}`}
                onClick={() => reversal.setAsked(movement.id)}
              />
            )}
            {reversal.asked === movement.id && (
              <ReversalQuestion movement={movement} reversal={reversal} />
            )}
          </li>
        ))}
      </ol>
      {pager}
    </>
  );
}

function Suppliers({ article }: { article: ArticleDetail }) {
  const { open, refresh } = useWorkspace();
  const { manages } = useRights();
  const path = `${useWarehousePath()}/articles/${article.id}/offers`;
  const { run, busy, problem } = useAction(refresh);
  const [adding, setAdding] = useState(false);
  const act = (offer: string, method: "PUT" | "DELETE") =>
    run(() =>
      request(`${path}/${offer}${method === "PUT" ? "/preferred" : ""}`, {
        method,
      }),
    );
  return (
    <>
      <ul className="settings-list">
        {article.offers.map((offer) => (
          <li key={offer.id}>
            <div>
              <strong>{offer.supplier}</strong>
              <span>
                {offer.unit_cost !== undefined &&
                  (offer.unit_cost === null
                    ? "Senza costo, "
                    : euro(offer.unit_cost) + ", ")}
                arriva in {plural(offer.lead_days, "giorno", "giorni")}
                {offer.lot ? ", a lotti di " + amount(offer.lot) : ""}
              </span>
            </div>
            <span className="actions">
              {offer.preferred ? (
                <span className="pill">Preferito</span>
              ) : (
                manages && (
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    aria-label={"Usa " + offer.supplier}
                    onClick={() => void act(offer.id, "PUT")}
                  >
                    Usa
                  </button>
                )
              )}
              {manages && (
                <IconButton
                  icon="remove"
                  label={"Togli " + offer.supplier}
                  disabled={busy}
                  onClick={() => void act(offer.id, "DELETE")}
                />
              )}
            </span>
          </li>
        ))}
      </ul>
      {!article.offers.length && (
        <p className="quiet">Ancora nessun fornitore.</p>
      )}
      <Problem>{problem}</Problem>
      {manages &&
        (adding ? (
          <NewOffer path={path} done={() => setAdding(false)} />
        ) : (
          <div className="actions">
            <button
              type="button"
              className="button"
              onClick={() => setAdding(true)}
            >
              <Icon name="plus" size={18} />
              Fornitore
            </button>
            <button
              type="button"
              className="button"
              data-opens={"article-rule:" + article.id}
              onClick={() => open("article-rule:" + article.id)}
            >
              Quando riordinare
            </button>
          </div>
        ))}
    </>
  );
}

export interface OfferText {
  supplier: string;
  cost: string;
  lead: string;
  lot: string;
}
export const noOffer: OfferText = {
  supplier: "",
  cost: "",
  lead: "7",
  lot: "",
};
/** The offer as the server reads it, or null when a number is not one. */
export function offerBody({ supplier, cost, lead, lot }: OfferText) {
  const values = [cost, lead, lot].map((text) => readNumber(text));
  if ([cost, lead, lot].some((text, at) => text.trim() && values[at] === null))
    return null;
  return {
    supplier: supplier.trim(),
    unit_cost: values[0],
    lead_days: values[1] ?? 7,
    lot: values[2] || null,
  };
}
export function OfferFields({
  value,
  change,
}: {
  value: OfferText;
  change: (value: OfferText) => void;
}) {
  const { data } = useStock<WarehouseOverview>("");
  const fields = [
    ["cost", "Costo l’uno", "€", "decimal"],
    ["lead", "Arriva in", "giorni", "numeric"],
    ["lot", "Si ordina a", "pezzi", "decimal"],
  ] as const;
  return (
    <>
      <LineField label="Fornitore">
        {(id) => (
          <>
            <input
              id={id}
              className="input slim"
              list={id + "-list"}
              autoComplete="off"
              maxLength={120}
              required
              value={value.supplier}
              onChange={({ target }) =>
                change({ ...value, supplier: target.value })
              }
            />
            <datalist id={id + "-list"}>
              {data?.suppliers.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </>
        )}
      </LineField>
      {fields.map(([name, label, unit, mode]) => (
        <LineField key={name} label={label}>
          {(id) => (
            <span className="with-unit">
              <input
                id={id}
                className="input slim"
                inputMode={mode}
                autoComplete="off"
                maxLength={12}
                value={value[name]}
                onChange={({ target }) =>
                  change({ ...value, [name]: target.value })
                }
              />
              {unit}
            </span>
          )}
        </LineField>
      ))}
    </>
  );
}

function NewOffer({ path, done }: { path: string; done: () => void }) {
  const { refresh } = useWorkspace();
  const [value, setValue] = useState(noOffer);
  const [invalid, setInvalid] = useState(false);
  const { run, busy, problem } = useAction(refresh);
  async function save() {
    const body = offerBody(value);
    setInvalid(!body);
    if (!body) return;
    if (
      await run(() =>
        request(path, { method: "PUT", body: JSON.stringify(body) }),
      )
    )
      done();
  }
  return (
    <div className="part">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <OfferFields value={value} change={setValue} />
        <Problem>
          {invalid ? "Costo, giorni e lotto vogliono un numero." : problem}
        </Problem>
        <div className="actions">
          <button className="button primary" disabled={busy}>
            Aggiungi
          </button>
          <button type="button" className="button" onClick={done}>
            Annulla
          </button>
        </div>
      </form>
    </div>
  );
}

function Upkeep({ article }: { article: ArticleDetail }) {
  const { open, refresh } = useWorkspace();
  const path = `${useWarehousePath()}/articles/${article.id}/archived`;
  const { run, busy, problem } = useAction(refresh);
  const { archived, version, id } = article;
  const archive = () =>
    run(
      () =>
        request(path, {
          method: "PUT",
          body: JSON.stringify({ version, archived: !archived }),
        }),
      {
        422: "Prima deve essere vuoto: ci sono ancora pezzi sugli scaffali o in prestito.",
      },
    );
  return (
    <div className="actions stock-upkeep">
      {!archived && (
        <>
          <button
            type="button"
            className="link"
            data-opens={"article-edit:" + id}
            onClick={() => open("article-edit:" + id)}
          >
            Modifica
          </button>
          <button
            type="button"
            className="link"
            data-opens={"stock-labels:article/" + id}
            onClick={() => open("stock-labels:article/" + id)}
          >
            Stampa l’etichetta
          </button>
        </>
      )}
      <button
        type="button"
        className="link"
        disabled={busy}
        onClick={() => void archive()}
      >
        {archived ? "Rimetti in magazzino" : "Archivia"}
      </button>
      <Problem>{problem}</Problem>
    </div>
  );
}
