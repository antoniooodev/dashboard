import { t } from "../../text";
import { localEventDay } from "../../model";
import { AreaObject } from "../art";
import { nearDayLabel, timeLabel } from "../week";
import { useWorkspace } from "../workspace";
import {
  articleSheet,
  change,
  kindLabels,
  plural,
  shelfName,
  useRights,
  useStock,
  type Movement,
  type Orders,
  type Place,
  type WarehouseOverview,
  type WarehouseSection,
} from "./model";
import { OrderList } from "./orders";
import { ArticleSolid, usePlaces } from "./parts";

const shown = 3;

/** The state of the warehouse in four pictures, each leading to its section. */
export function Glance({
  overview: { reorder, places, occupied },
  show,
}: {
  overview: WarehouseOverview;
  show: (section: WarehouseSection) => void;
}) {
  const { moves } = useRights();
  const more = (section: WarehouseSection, label: string) => (
    <button type="button" className="link" onClick={() => show(section)}>
      {label}
    </button>
  );
  return (
    <div className="glance">
      <section aria-label={t("The room")}>
        <header>
          <h2>{t("The room")}</h2>
          {more("posti", t("See the locations"))}
        </header>
        <Room show={show} />
        <p className="quiet">
          {t("{count} of {total} locations in use", {
            count: occupied,
            total: places,
          })}
        </p>
      </section>
      {reorder &&
        (reorder.articles > 0 ? (
          <section className="decision" aria-label={t("Your decision")}>
            <h2>
              <strong>{reorder.articles}</strong>
              {reorder.articles === 1
                ? t("item to reorder")
                : t("items to reorder")}
            </h2>
            <p>
              {reorder.suppliers
                ? t("The proposals for {items} are ready.", {
                    items: plural(
                      reorder.suppliers,
                      t("supplier"),
                      t("suppliers"),
                    ),
                  })
                : t("The supplier is missing: choose it to prepare the order.")}
            </p>
            <button
              type="button"
              className="button primary"
              onClick={() => show("ordini")}
            >
              {t("Check the orders")}
            </button>
          </section>
        ) : (
          <section className="glance-calm" aria-label={t("Stock")}>
            <AreaObject name="warehouse" tone="green" />
            <h2>{t("Nothing is missing")}</h2>
          </section>
        ))}
      {moves && <Arriving more={more("ordini", t("See the orders"))} />}
      <Latest more={more("movimenti", t("See the register"))} />
    </div>
  );
}

/** Every shelf in small: a full square holds something. */
function Room({ show }: { show: (section: WarehouseSection) => void }) {
  const { data } = usePlaces();
  const shelves = new Map<string, Place[]>();
  for (const place of data?.places ?? [])
    shelves.set(place.shelf, [...(shelves.get(place.shelf) ?? []), place]);
  if (!data) return <span className="room" />;
  if (!shelves.size) return <p className="quiet">{t("No locations yet")}</p>;
  return (
    <ul className="room">
      {[...shelves].map(([shelf, places]) => {
        const rack = places.some(({ code }) => code.includes("-"));
        const levels = Math.max(
          ...places.map(({ code }) => Number(code.split("-")[2] ?? 1)),
        );
        const used = places.filter(({ items }) => items.length).length;
        return (
          <li key={shelf}>
            <button
              type="button"
              aria-label={`${shelfName(shelf, rack)}, ${t(
                "{count} of {total} locations in use",
                { count: used, total: places.length },
              )}`}
              onClick={() => show("posti")}
            >
              <span
                className="room-shelf"
                style={{ gridTemplateRows: `repeat(${levels}, 1fr)` }}
              >
                {places.map(({ id, code, items }) => {
                  const [, column, level] = code.split("-");
                  return (
                    <i
                      key={id}
                      data-used={items.length > 0 || undefined}
                      style={{
                        gridColumn: Number(column ?? 1),
                        gridRow: levels + 1 - Number(level ?? 1),
                      }}
                    />
                  );
                })}
              </span>
              <span aria-hidden="true">{shelf}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function Arriving({ more }: { more: React.ReactNode }) {
  const { data } = useStock<Orders>("/orders", true);
  const orders = data?.orders.filter(({ closed_at }) => !closed_at) ?? [];
  return (
    <section aria-label={t("Arriving")}>
      <header>
        <h2>{t("Arriving")}</h2>
        {more}
      </header>
      {data && (
        <OrderList
          orders={orders
            .toSorted((first, second) =>
              (first.expected_on ?? "9999").localeCompare(
                second.expected_on ?? "9999",
              ),
            )
            .slice(0, shown)}
          none={t("No orders on their way.")}
        />
      )}
    </section>
  );
}

function Latest({ more }: { more: React.ReactNode }) {
  const { open, zone, today } = useWorkspace();
  const { data } = useStock<{ items: Movement[] }>("/movements", true);
  return (
    <section aria-label={t("Latest movements")}>
      <header>
        <h2>{t("Latest movements")}</h2>
        {more}
      </header>
      {data?.items.length === 0 && (
        <p className="quiet">{t("Nothing has moved yet.")}</p>
      )}
      <ul className="latest">
        {data?.items.slice(0, shown + 1).map((movement) => (
          <li key={movement.id}>
            <button
              type="button"
              data-opens={articleSheet(movement.item.id, "storia")}
              onClick={() => open(articleSheet(movement.item.id, "storia"))}
            >
              <ArticleSolid item={movement.item} />
              <span>
                <strong>{movement.item.name}</strong>
                <span>
                  {t(kindLabels[movement.kind])},{" "}
                  {nearDayLabel(
                    localEventDay(movement.occurred_at, zone),
                    today,
                  )}{" "}
                  {timeLabel(movement.occurred_at, zone)}
                </span>
              </span>
              <strong className="stock-number">{change(movement)}</strong>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
