import { useEffect, useId, useState } from "react";
import { localEventDay, request } from "../../model";
import { Confirm } from "../amministrazione/parts";
import { IconButton } from "../form-parts";
import { Problem, Sheet, SheetStatus, useSheetFrame } from "../sheet";
import { fullDayLabel, sentence } from "../week";
import { useAction, useReceipt, useWorkspace } from "../workspace";
import {
  amount,
  euro,
  measure,
  plural,
  readNumber,
  typed,
  useRights,
  useStock,
  useWarehousePath,
  type Article,
  type Order,
  type Orders,
  type WarehouseOverview,
} from "./model";
import {
  ArticleFinder,
  ArticleSolid,
  LineField,
  QuantityField,
  usePlaces,
} from "./parts";

/** The words to send to the supplier. Forma does not write to anybody. */
const orderText = ({ number, lines }: Order) =>
  [
    "Buongiorno,",
    `vorremmo ordinare (nostro riferimento ${number}):`,
    ...lines.map(
      ({ item, quantity }) => `- ${measure(quantity, item.unit)}: ${item.name}`,
    ),
    "Grazie.",
  ].join("\n");

/** An order on its way: what arrived, and where it goes. */
export function OrderSheet({ id }: { id: string }) {
  const { data, error, retry } = useStock<Orders>("/orders");
  const order = data?.orders.find((one) => one.id === id);
  if (!order)
    return (
      <Sheet title="Ordine" kind="Ordine" object="truck">
        <SheetStatus error={data ? 404 : error} retry={retry} />
      </Sheet>
    );
  return <Arrival order={order} />;
}

function Arrival({ order }: { order: Order }) {
  const { refresh, zone } = useWorkspace();
  const { manages } = useRights();
  const path = `${useWarehousePath()}/orders/${order.id}`;
  const form = useId();
  const places = usePlaces().data?.places ?? [];
  const missing = order.lines.filter(
    ({ quantity, received }) => received < quantity,
  );
  const [arrived, setArrived] = useState<
    Record<string, { quantity: string; place: string }>
  >({});
  // A partial arrival leaves less to expect.
  const left = JSON.stringify(missing.map(({ received }) => received));
  useEffect(() => setArrived({}), [left]);
  const [invalid, setInvalid] = useState("");
  const [message, setMessage] = useState("");
  const [closing, setClosing] = useState(false);
  const { run, busy, problem } = useAction(refresh);
  const receipt = useReceipt();
  const of = ({ item, quantity, received }: Order["lines"][number]) =>
    arrived[item.id] ?? {
      quantity: typed(quantity - received),
      place: item.place_id ?? places[0]?.id ?? "",
    };
  async function record() {
    const lines = missing.map((line) => ({
      item_id: line.item.id,
      quantity: readNumber(of(line).quantity),
      place_id: of(line).place,
    }));
    const real = lines.filter(({ quantity }) => quantity !== 0);
    const wrong = real.some(({ quantity }) => quantity === null)
      ? "Le quantità vogliono un numero."
      : !real.length
        ? "Scrivi che cosa è arrivato."
        : real.some(({ place_id }) => !place_id)
          ? "Scegli dove metti ogni articolo."
          : "";
    setInvalid(wrong);
    if (wrong) return;
    const body = JSON.stringify({ lines: real });
    const saved = await run(
      () =>
        request<{ closed?: boolean }>(path + "/arrivals", {
          method: "POST",
          headers: receipt(body),
          body,
        }),
      { 409: "Questo ordine è già chiuso." },
    );
    if (!saved) return;
    receipt("");
    setMessage(
      saved.value.closed
        ? "Arrivato tutto. L’ordine è chiuso."
        : "Arrivo registrato. L’ordine resta aperto finché arriva il resto.",
    );
  }
  async function close() {
    if (await run(() => request(path + "/close", { method: "POST" })))
      setClosing(false);
  }
  const total = order.lines.reduce(
    (sum, { quantity, unit_cost }) => sum + quantity * (unit_cost ?? 0),
    0,
  );
  const open = !order.closed_at;
  return (
    <Sheet
      title={open ? "Che cosa è arrivato?" : "Ordine chiuso"}
      kind={`Ordine ${order.number}, ${order.supplier}`}
      object="truck"
      foot={
        open && (
          <>
            {manages && (
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() => setClosing(true)}
              >
                Chiudi l’ordine così
              </button>
            )}
            <button form={form} className="button primary" disabled={busy}>
              Registra l’arrivo
            </button>
          </>
        )
      }
    >
      <form
        id={form}
        onSubmit={(event) => {
          event.preventDefault();
          void record();
        }}
      >
        <ul className="stock-lines">
          {order.lines.map((line) => {
            const { item, quantity, received } = line;
            const value = of(line);
            const set = (next: Partial<typeof value>) =>
              setArrived({ ...arrived, [item.id]: { ...value, ...next } });
            const waits = open && received < quantity;
            return (
              <li key={item.id}>
                <ArticleSolid item={item} />
                <div>
                  <strong>{item.name}</strong>
                  <span>
                    Ordinati {amount(quantity)}
                    {received > 0 && `, arrivati ${amount(received)}`}
                  </span>
                </div>
                {waits && (
                  <>
                    <QuantityField
                      label={"Arrivati di " + item.name}
                      value={value.quantity}
                      change={(next) => set({ quantity: next })}
                    />
                    <select
                      className="filter"
                      aria-label={"Dove metti " + item.name}
                      value={value.place}
                      onChange={({ target }) => set({ place: target.value })}
                    >
                      {!value.place && <option value="">Dove?</option>}
                      {places.map(({ id, code }) => (
                        <option key={id} value={id}>
                          {code}
                        </option>
                      ))}
                    </select>
                  </>
                )}
              </li>
            );
          })}
        </ul>
        <p role="status">{message}</p>
        {closing && (
          <Confirm
            label="Chiudi l’ordine"
            effect="Quello che manca non arriverà più. Se serve ancora, tornerà tra le proposte."
            action="Chiudi l’ordine"
            cancelLabel="Tienilo aperto"
            busy={busy}
            confirm={() => void close()}
            cancel={() => setClosing(false)}
          />
        )}
        <Problem>{invalid || problem}</Problem>
        <dl className="facts">
          <dt>Creato</dt>
          <dd>
            {sentence(fullDayLabel(localEventDay(order.created_at, zone)))}
          </dd>
          {order.expected_on && (
            <>
              <dt>Atteso</dt>
              <dd>{sentence(fullDayLabel(order.expected_on))}</dd>
            </>
          )}
          {total > 0 && (
            <>
              <dt>Valore</dt>
              <dd>{euro(total)}</dd>
            </>
          )}
        </dl>
        {open && <CopyText text={orderText(order)} />}
      </form>
    </Sheet>
  );
}

function CopyText({ text }: { text: string }) {
  const [state, setState] = useState("");
  return (
    <details className="order-text">
      <summary>Testo da mandare al fornitore</summary>
      <pre>{text}</pre>
      <div className="actions">
        <button
          type="button"
          className="button"
          onClick={() =>
            void navigator.clipboard.writeText(text).then(
              () => setState("Copiato."),
              () => setState("Seleziona il testo e copialo."),
            )
          }
        >
          Copia il testo
        </button>
        <span role="status">{state}</span>
      </div>
      <p className="quiet">
        Forma non scrive ai fornitori: lo mandi tu, come preferisci.
      </p>
    </details>
  );
}

/** An order that no proposal asked for. */
export function NewOrderSheet({
  created,
}: {
  created: (sheet: string) => void;
}) {
  const { refresh, today } = useWorkspace();
  const { close } = useSheetFrame();
  const path = useWarehousePath() + "/orders";
  const form = useId();
  const suppliers = useStock<WarehouseOverview>("").data?.suppliers;
  const [supplier, setSupplier] = useState("");
  const [expected, setExpected] = useState("");
  const [lines, setLines] = useState<{ item: Article; quantity: string }[]>([]);
  const [invalid, setInvalid] = useState("");
  const { run, busy, problem } = useAction(refresh);
  const receipt = useReceipt();
  async function save() {
    const wrong = !lines.length
      ? "Aggiungi almeno un articolo."
      : lines.some(({ quantity }) => !readNumber(quantity))
        ? "Le quantità vogliono un numero maggiore di zero."
        : "";
    setInvalid(wrong);
    if (wrong) return;
    const body = JSON.stringify({
      orders: [
        {
          supplier: supplier.trim(),
          expected_on: expected || null,
          lines: lines.map(({ item, quantity }) => ({
            item_id: item.id,
            quantity: readNumber(quantity),
          })),
        },
      ],
    });
    const saved = await run(() =>
      request<{ id: string }>(path, {
        method: "POST",
        headers: receipt(body),
        body,
      }),
    );
    if (saved) created("stock-order:" + saved.value.id);
  }
  return (
    <Sheet
      title="Nuovo ordine"
      kind="Nuovo ordine"
      object="truck"
      foot={
        <>
          <button type="button" className="button" onClick={close}>
            Annulla
          </button>
          <button
            form={form}
            className="button primary"
            disabled={busy || !supplier.trim()}
          >
            Crea l’ordine
          </button>
        </>
      }
    >
      <form
        id={form}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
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
                value={supplier}
                onChange={({ target }) => setSupplier(target.value)}
              />
              <datalist id={id + "-list"}>
                {suppliers?.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
            </>
          )}
        </LineField>
        <LineField label="Atteso il">
          {(id) => (
            <input
              id={id}
              className="day-input"
              type="date"
              min={today}
              value={expected}
              onChange={({ target }) => setExpected(target.value)}
            />
          )}
        </LineField>
        {lines.length > 0 && (
          <ul className="stock-lines">
            {lines.map(({ item, quantity }) => (
              <li key={item.id}>
                <ArticleSolid item={item} />
                <div>
                  <strong>{item.name}</strong>
                  <span>Ne hai {amount(item.free)}</span>
                </div>
                <QuantityField
                  label={"Quantità di " + item.name}
                  value={quantity}
                  minimum={1}
                  change={(next) =>
                    setLines(
                      lines.map((line) =>
                        line.item.id === item.id
                          ? { item, quantity: next }
                          : line,
                      ),
                    )
                  }
                />
                <IconButton
                  icon="close"
                  label={"Togli " + item.name}
                  onClick={() =>
                    setLines(lines.filter((line) => line.item.id !== item.id))
                  }
                />
              </li>
            ))}
          </ul>
        )}
        <ArticleFinder
          label="Aggiungi un articolo"
          without={lines.map(({ item }) => item.id)}
          choose={(item) => setLines([...lines, { item, quantity: "1" }])}
        />
        <p className="quiet">
          {lines.length
            ? plural(lines.length, "articolo", "articoli") +
              ". Senza una data, conto i giorni di consegna del fornitore."
            : "Cerca gli articoli da ordinare."}
        </p>
        <Problem>{invalid || problem}</Problem>
      </form>
    </Sheet>
  );
}
