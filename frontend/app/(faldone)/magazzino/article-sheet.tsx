import { useState } from "react";
import { localEventDay, request } from "../../model";
import { lowered, msg, t } from "../../text";
import { IconButton } from "../form-parts";
import { Icon } from "../icons";
import { usePages } from "../pages";
import { Face } from "../person";
import { Problem, Sheet, SheetStatus } from "../sheet";
import { dayInSentence, dayMonthLabel, timeLabel } from "../week";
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
  dove: msg("Where"),
  persone: msg("People"),
  storia: msg("History"),
  fornitori: msg("Suppliers"),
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
      <Sheet
        place="center"
        title={t("Item")}
        kind={t("Item")}
        object="warehouse"
      >
        <SheetStatus error={error} retry={retry} />
      </Sheet>
    );
  const { stock } = data;
  const kind = [data.category, data.code].filter(Boolean).join(", ");
  return (
    <Sheet
      place="center"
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
              {t("Goods out")}
            </button>
            <button
              type="button"
              className="button primary"
              data-opens={stockSheet("in", id)}
              onClick={() => open(stockSheet("in", id))}
            >
              <Icon name="plus" size={18} />
              {t("Goods in")}
            </button>
          </>
        )
      }
    >
      <div>
        {stock ? (
          <dl className="figures small">
            {[
              [
                stock.free,
                stock.free === 1 ? t("available::one") : t("available::many"),
              ],
              [
                stock.held,
                stock.held === 1 ? t("reserved::one") : t("reserved::many"),
              ],
              stock.lent
                ? [stock.lent, t("on loan")]
                : [stock.coming, t("arriving")],
            ].map(([value, label]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{amount(value as number)}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p>
            {t(
              "This item is archived. Its history stays, but it no longer moves.",
            )}
          </p>
        )}
        <div
          className="choices track"
          role="group"
          aria-label={t("What you see")}
        >
          {(Object.keys(tabs) as Tab[]).map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={current === name}
              onClick={() => setCurrent(name)}
            >
              {t(tabs[name])}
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
                    aria-label={t("Correct the quantity in {code}", {
                      code: place.code,
                    })}
                    onClick={() => open(stockSheet("correct", id, place.id))}
                  >
                    {t("Correct")}
                  </button>
                )}
                <button
                  type="button"
                  className="button"
                  aria-label={t("Move from {code}", { code: place.code })}
                  onClick={() => open(stockSheet("move", id, place.id))}
                >
                  {t("Move")}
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
                {t("{items} until {day}", {
                  items: plural(
                    reservation.quantity,
                    t("reserved::one"),
                    t("reserved::many"),
                  ),
                  day: dayMonthLabel(reservation.until_on),
                })}
              </span>
            </div>
            {moves && (
              <button
                type="button"
                className="button"
                disabled={busy}
                aria-label={t("Release the ones for {project}", {
                  project: reservation.project,
                })}
                onClick={() => void release(reservation.id)}
              >
                {t("Release")}
              </button>
            )}
          </li>
        ))}
        {orders.map((order) => (
          <li key={order.id}>
            <div>
              <strong>{order.supplier}</strong>
              <span>
                {t("{amount} arriving", { amount: amount(order.quantity) })}
                {order.expected_on &&
                  ", " + dayInSentence(order.expected_on, today)}
              </span>
            </div>
            {moves && (
              <button
                type="button"
                className="button"
                aria-label={t("Open order {number}", { number: order.number })}
                onClick={() => open(orderSheet(order.id))}
              >
                {t("Order {number}", { number: order.number })}
              </button>
            )}
          </li>
        ))}
      </ul>
      {!places.length && <p className="quiet">{t("There are none now.")}</p>}
      <Problem>{problem}</Problem>
      <dl className="facts">
        {stock && (
          <>
            <dt>{t("Status")}</dt>
            <dd>{stateOf(stock)}</dd>
            <dt>{t("Minimum stock")}</dt>
            <dd>
              {measure(stock.minimum, unit)}
              {article.minimum === null && ", " + t("calculated")}
            </dd>
          </>
        )}
        {article.brand && (
          <>
            <dt>{t("Brand")}</dt>
            <dd>{article.brand}</dd>
          </>
        )}
        {article.aliases && (
          <>
            <dt>{t("Other names")}</dt>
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
            {t("Reserve for a project")}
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
        <span className="visually-hidden">{t("Barcode")} </span>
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
            const name = loan.person?.name ?? t("Former member");
            const late = loan.due_on && loan.due_on < today;
            return (
              <li key={loan.id}>
                <Face person={loan.person ?? { name }} workspace={workspace} />
                <div>
                  <strong>{name}</strong>
                  <span>
                    {measure(loan.quantity, unit)},{" "}
                    {loan.due_on
                      ? late
                        ? t("was due back {day}", {
                            day: dayInSentence(loan.due_on, today),
                          })
                        : t("due back {day}", {
                            day: dayInSentence(loan.due_on, today),
                          })
                      : t("since {day}", {
                          day: dayMonthLabel(localEventDay(loan.since, zone)),
                        })}
                  </span>
                  {loan.note && <span>{loan.note}</span>}
                </div>
                {moves && (
                  <button
                    type="button"
                    className="button"
                    aria-label={t("Record the return from {name}", { name })}
                    onClick={() => open(stockSheet("return", id, loan.id))}
                  >
                    {t("Return")}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="quiet">{t("No one has one on loan.")}</p>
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
            {t("Hand it to someone")}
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
    t("Show earlier ones"),
  );
  const reversible = useReversible();
  const reversal = useReversal();
  if (!data) return <SheetStatus error={error} retry={retry} />;
  if (!items.length)
    return <p className="quiet">{t("Nothing has moved yet.")}</p>;
  return (
    <>
      <ol className="trail stock-trail">
        {items.map((movement) => (
          <li key={movement.id} data-reversed={movement.reversed || undefined}>
            <strong>
              {t(kindLabels[movement.kind])} {change(movement)}
              {motive(movement) && ", " + motive(movement)}
            </strong>
            <span>
              {movement.own
                ? t("You")
                : (movement.actor?.name ?? t("Former member"))}
              ,{" "}
              {t("{day} at {time}", {
                day: dayInSentence(
                  localEventDay(movement.occurred_at, zone),
                  today,
                ),
                time: timeLabel(movement.occurred_at, zone),
              })}
              , {movementPlace(movement)}
              {movement.reversed && ". " + t("Undone::movement")}
            </span>
            {movement.note && <p>{movement.note}</p>}
            {reversible(movement) && (
              <IconButton
                icon="undo"
                label={t("Undo {movement}", {
                  movement:
                    lowered(t(kindLabels[movement.kind])) +
                    " " +
                    change(movement),
                })}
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
                {[
                  offer.unit_cost === null
                    ? t("No cost")
                    : offer.unit_cost !== undefined && euro(offer.unit_cost),
                  t("arrives in {days}", {
                    days: plural(offer.lead_days, t("day"), t("days")),
                  }),
                  offer.lot &&
                    t("in batches of {amount}", { amount: amount(offer.lot) }),
                ]
                  .filter(Boolean)
                  .join(", ")}
              </span>
            </div>
            <span className="actions">
              {offer.preferred ? (
                <span className="pill">{t("Preferred")}</span>
              ) : (
                manages && (
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    aria-label={t("Use {supplier}", {
                      supplier: offer.supplier,
                    })}
                    onClick={() => void act(offer.id, "PUT")}
                  >
                    {t("Use")}
                  </button>
                )
              )}
              {manages && (
                <IconButton
                  icon="remove"
                  label={t("Remove {supplier}", { supplier: offer.supplier })}
                  disabled={busy}
                  onClick={() => void act(offer.id, "DELETE")}
                />
              )}
            </span>
          </li>
        ))}
      </ul>
      {!article.offers.length && (
        <p className="quiet">{t("No suppliers yet.")}</p>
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
              {t("Supplier")}
            </button>
            <button
              type="button"
              className="button"
              data-opens={"article-rule:" + article.id}
              onClick={() => open("article-rule:" + article.id)}
            >
              {t("When to reorder")}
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
    ["cost", t("Cost each"), "€", "decimal"],
    ["lead", t("Arrives in::field"), t("days"), "numeric"],
    ["lot", t("Ordered in"), t("pieces"), "decimal"],
  ] as const;
  return (
    <>
      <LineField label={t("Supplier")}>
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
          {invalid ? t("Cost, days and batch need a number.") : problem}
        </Problem>
        <div className="actions">
          <button className="button primary" disabled={busy}>
            {t("Add")}
          </button>
          <button type="button" className="button" onClick={done}>
            {t("Cancel")}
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
        422: msg(
          "It must be empty first: there are still some on the shelves or on loan.",
        ),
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
            {t("Edit")}
          </button>
          <button
            type="button"
            className="link"
            data-opens={"stock-labels:article/" + id}
            onClick={() => open("stock-labels:article/" + id)}
          >
            {t("Print the label")}
          </button>
        </>
      )}
      <button
        type="button"
        className="link"
        disabled={busy}
        onClick={() => void archive()}
      >
        {archived ? t("Put it back in the warehouse") : t("Archive")}
      </button>
      <Problem>{problem}</Problem>
    </div>
  );
}
