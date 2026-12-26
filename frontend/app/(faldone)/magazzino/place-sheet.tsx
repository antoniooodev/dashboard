import { useId, useState } from "react";
import { request } from "../../model";
import { ChoiceField, TitleField } from "../form-parts";
import { Icon } from "../icons";
import { Problem, Sheet, SheetStatus, useSheetFrame } from "../sheet";
import { useAction, useReceipt, useWorkspace } from "../workspace";
import { countSheet } from "./counts";
import {
  articleSheet,
  measure,
  readNumber,
  stockSheet,
  useRights,
  useStock,
  useWarehousePath,
  type Counts,
} from "./model";
import { ArticleSolid, QuantityLine, usePlaces } from "./parts";

export function PlaceSheet({ id }: { id: string }) {
  const { open, refresh } = useWorkspace();
  const { close } = useSheetFrame();
  const { moves, manages } = useRights();
  const path = useWarehousePath();
  const { data, error, retry } = usePlaces();
  const place = data?.places.find((one) => one.id === id);
  const running = useStock<Counts>(moves ? "/counts" : null).data?.shelves.find(
    ({ shelf }) => shelf === place?.shelf,
  )?.running;
  const { run, busy, problem } = useAction(refresh);
  const receipt = useReceipt();
  if (!place)
    return (
      <Sheet title="Posto" kind="Posto" object="shelf">
        <SheetStatus error={data ? 404 : error} retry={retry} />
      </Sheet>
    );
  async function count() {
    if (running) return open(countSheet(running.id));
    const body = JSON.stringify({ shelf: place!.shelf });
    const saved = await run(() =>
      request<{ id: string }>(path + "/counts", {
        method: "POST",
        headers: receipt(body),
        body,
      }),
    );
    if (!saved) return;
    receipt("");
    open(countSheet(saved.value.id));
  }
  async function remove() {
    const saved = await run(
      () => request(`${path}/places/${id}`, { method: "DELETE" }),
      {
        422: "Non si può togliere: qualcosa è passato di qui e la storia lo ricorda.",
      },
    );
    if (saved) close();
  }
  return (
    <Sheet
      title={place.code}
      kind="Posto"
      object="shelf"
      foot={
        moves && (
          <>
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => void count()}
            >
              {running ? "Apri la conta" : "Conta lo scaffale"}
            </button>
            <button
              type="button"
              className="button primary"
              onClick={() => open(stockSheet("in", "", id))}
            >
              <Icon name="plus" size={18} />
              Metti qui
            </button>
          </>
        )
      }
    >
      <div>
        {place.items.length ? (
          <ul className="settings-list">
            {place.items.map((item) => (
              <li key={item.id}>
                <ArticleSolid item={item} />
                <button
                  type="button"
                  className="settings-open"
                  data-opens={articleSheet(item.id)}
                  onClick={() => open(articleSheet(item.id))}
                >
                  <strong>{item.name}</strong>
                  <span>{measure(item.quantity, item.unit)}</span>
                </button>
                {moves && (
                  <button
                    type="button"
                    className="button"
                    aria-label={"Sposta " + item.name}
                    onClick={() => open(stockSheet("move", item.id, id))}
                  >
                    Sposta
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p>Questo posto è libero.</p>
        )}
        <Problem>{problem}</Problem>
        {moves && (
          <div className="actions stock-upkeep">
            <button
              type="button"
              className="link"
              onClick={() => open("stock-labels:place/" + id)}
            >
              Stampa l’etichetta
            </button>
            {manages && !place.items.length && (
              <button
                type="button"
                className="link"
                disabled={busy}
                onClick={() => void remove()}
              >
                Togli il posto
              </button>
            )}
          </div>
        )}
      </div>
    </Sheet>
  );
}

const types = [
  ["rack", "Scaffale"],
  ["single", "Armadio, stanza o furgone"],
] as const;

/** A whole shelf at once, or one place without positions. */
export function NewPlacesSheet() {
  const { refresh } = useWorkspace();
  const { close } = useSheetFrame();
  const path = useWarehousePath() + "/places";
  const form = useId();
  const [name, setName] = useState("");
  const [type, setType] = useState<"rack" | "single">("rack");
  const [columns, setColumns] = useState("3");
  const [levels, setLevels] = useState("3");
  const { run, busy, problem } = useAction(refresh);
  const receipt = useReceipt();
  const shelf = name.trim().toUpperCase();
  const across = readNumber(columns) ?? 0;
  const up = readNumber(levels) ?? 0;
  const right =
    type === "single" ||
    (Number.isInteger(across) &&
      Number.isInteger(up) &&
      across >= 1 &&
      across <= 40 &&
      up >= 1 &&
      up <= 20);
  const named = /^[A-Z0-9]{1,12}$/.test(shelf);
  const last = `${shelf}-${String(across).padStart(2, "0")}-${up}`;
  async function save() {
    const body = JSON.stringify({
      shelf,
      ...(type === "rack" && { columns: across, levels: up }),
    });
    const saved = await run(
      () => request(path, { method: "POST", headers: receipt(body), body }),
      { 409: "Questi posti ci sono già. Scegli un altro nome." },
    );
    if (saved) close();
  }
  return (
    <Sheet
      title="Nuovo posto"
      kind="Nuovo posto"
      object="shelf"
      field={
        <TitleField
          form={form}
          label="Nome"
          placeholder="A, B, FURGONE1"
          value={name}
          maxLength={12}
          problem={name && !named ? "place-name" : undefined}
          change={setName}
        />
      }
      foot={
        <button
          form={form}
          className="button primary"
          disabled={busy || !named || !right}
        >
          {type === "rack" ? "Crea i posti" : "Crea il posto"}
        </button>
      }
    >
      <form
        id={form}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <ChoiceField
          label="Tipo"
          value={type}
          choices={types}
          change={setType}
        />
        {type === "rack" && (
          <>
            <QuantityLine
              label="Colonne"
              value={columns}
              minimum={1}
              maximum={40}
              change={setColumns}
            />
            <QuantityLine
              label="Ripiani"
              value={levels}
              minimum={1}
              maximum={20}
              change={setLevels}
            />
          </>
        )}
        <p id="place-name" className="stock-hint">
          {!named
            ? "Il nome è breve, solo lettere e numeri: finisce sulle etichette."
            : type === "single"
              ? `Nasce un posto solo, ${shelf}.`
              : right
                ? `Nascono ${across * up} posti, da ${shelf}-01-1 a ${last}. Le etichette sono già pronte da stampare.`
                : "Fino a 40 colonne e 20 ripiani."}
        </p>
        <Problem>{problem}</Problem>
      </form>
    </Sheet>
  );
}
