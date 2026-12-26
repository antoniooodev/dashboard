import { useId, useState } from "react";
import { request } from "../../model";
import { msg, t } from "../../text";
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
      <Sheet title={t("Location")} kind={t("Location")} object="shelf">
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
        422: msg(
          "It can’t be removed: something passed through here and the history remembers it.",
        ),
      },
    );
    if (saved) close();
  }
  return (
    <Sheet
      title={place.code}
      kind={t("Location")}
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
              {running ? t("Open the count") : t("Count the shelf")}
            </button>
            <button
              type="button"
              className="button primary"
              onClick={() => open(stockSheet("in", "", id))}
            >
              <Icon name="plus" size={18} />
              {t("Put here")}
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
                    aria-label={t("Move {name}", { name: item.name })}
                    onClick={() => open(stockSheet("move", item.id, id))}
                  >
                    {t("Move")}
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p>{t("This location is free.")}</p>
        )}
        <Problem>{problem}</Problem>
        {moves && (
          <div className="actions stock-upkeep">
            <button
              type="button"
              className="link"
              onClick={() => open("stock-labels:place/" + id)}
            >
              {t("Print the label")}
            </button>
            {manages && !place.items.length && (
              <button
                type="button"
                className="link"
                disabled={busy}
                onClick={() => void remove()}
              >
                {t("Remove the location")}
              </button>
            )}
          </div>
        )}
      </div>
    </Sheet>
  );
}

const types = [
  ["rack", msg("Shelf")],
  ["single", msg("Cabinet, room or van")],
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
      { 409: msg("These locations already exist. Choose another name.") },
    );
    if (saved) close();
  }
  return (
    <Sheet
      title={t("New location")}
      kind={t("New location")}
      object="shelf"
      field={
        <TitleField
          form={form}
          label={t("Name")}
          placeholder={t("A, B, VAN1")}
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
          {type === "rack"
            ? t("Create the locations")
            : t("Create the location")}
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
          label={t("Type")}
          value={type}
          choices={types.map(([id, name]) => [id, t(name)] as const)}
          change={setType}
        />
        {type === "rack" && (
          <>
            <QuantityLine
              label={t("Columns")}
              value={columns}
              minimum={1}
              maximum={40}
              change={setColumns}
            />
            <QuantityLine
              label={t("Levels")}
              value={levels}
              minimum={1}
              maximum={20}
              change={setLevels}
            />
          </>
        )}
        <p id="place-name" className="stock-hint">
          {!named
            ? t(
                "The name is short, letters and numbers only: it goes on the labels.",
              )
            : type === "single"
              ? t("One location is created, {shelf}.", { shelf })
              : right
                ? t(
                    "{count} locations are created, from {shelf}-01-1 to {last}. The labels are ready to print.",
                    { count: across * up, shelf, last },
                  )
                : t("Up to 40 columns and 20 levels.")}
        </p>
        <Problem>{problem}</Problem>
      </form>
    </Sheet>
  );
}
