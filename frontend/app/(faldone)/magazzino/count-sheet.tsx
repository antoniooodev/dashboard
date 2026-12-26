import { useEffect, useState } from "react";
import { request } from "../../model";
import { t } from "../../text";
import { Confirm } from "../amministrazione/parts";
import { Problem, Sheet, SheetStatus } from "../sheet";
import { useAction, useWorkspace } from "../workspace";
import { ReviewCard } from "./counts";
import {
  measure,
  plural,
  readNumber,
  shelfName,
  typed,
  useRights,
  useStock,
  useWarehousePath,
  type ArticleName,
  type Counts,
} from "./model";
import { ArticleFinder, ArticleSolid, QuantityField, usePlaces } from "./parts";

interface CountLine {
  item: ArticleName;
  place_id: string;
  place: string;
  counted: number | null;
}
interface Count {
  id: string;
  shelf: string;
  rack: boolean;
  status: "open" | "review" | "applied" | "cancelled";
  own: boolean;
  lines: CountLine[];
}
const keyOf = ({ item, place_id }: CountLine) => place_id + item.id;

/** Counts a shelf line by line. What the register says stays hidden. */
export function CountSheet({ id }: { id: string }) {
  const { manages } = useRights();
  const { data, error, retry } = useStock<Count>("/counts/" + id);
  const review = useStock<Counts>(
    data?.status === "review" && manages ? "/counts" : null,
  ).data?.reviews.find((one) => one.id === id);
  if (!data)
    return (
      <Sheet title={t("Count")} kind={t("Count")} object="shelf">
        <SheetStatus error={error} retry={retry} />
      </Sheet>
    );
  const title = shelfName(data.shelf, data.rack);
  if (data.status === "open") return <Counting count={data} title={title} />;
  return (
    <Sheet title={title} kind={t("Count")} object="shelf">
      <div>
        {data.status === "review" ? (
          review ? (
            <ReviewCard review={review} />
          ) : (
            <p>
              {t(
                "The count is finished. The differences wait for a decision by the warehouse managers.",
              )}
            </p>
          )
        ) : (
          <p>
            {data.status === "applied"
              ? t("Count closed: the warehouse matches the shelves.")
              : t("This count was cancelled.")}
          </p>
        )}
      </div>
    </Sheet>
  );
}

function Counting({ count, title }: { count: Count; title: string }) {
  const { refresh } = useWorkspace();
  const path = `${useWarehousePath()}/counts/${count.id}`;
  const places = (usePlaces().data?.places ?? []).filter(
    ({ shelf }) => shelf === count.shelf,
  );
  const { lines } = count;
  const missing = lines.filter(({ counted }) => counted === null);
  const [chosen, setChosen] = useState("");
  /** Something that the register does not expect here. */
  const [extra, setExtra] = useState<CountLine | null>(null);
  const [value, setValue] = useState("");
  const [asked, setAsked] = useState(false);
  const { run, busy, problem } = useAction(refresh);
  const line =
    extra ?? lines.find((one) => keyOf(one) === chosen) ?? missing[0];
  const key = line ? keyOf(line) : "";
  const before = line?.counted;
  useEffect(() => setValue(typed(before)), [key, before]);
  const number = readNumber(value);
  async function save(counted: number) {
    const saved = await run(() =>
      request(path + "/lines", {
        method: "PUT",
        body: JSON.stringify({
          item_id: line.item.id,
          place_id: line.place_id,
          counted,
        }),
      }),
    );
    if (!saved) return;
    setChosen("");
    setExtra(null);
  }
  const submit = () => run(() => request(path + "/submit", { method: "POST" }));
  const cancel = () => run(() => request(path + "/cancel", { method: "POST" }));
  const done = lines.length - missing.length;
  return (
    <Sheet
      title={title}
      kind={t("Count")}
      object="shelf"
      foot={
        line ? (
          <button
            form="count-line"
            className="button primary"
            disabled={busy || number === null}
          >
            {missing.length > 1 ? t("Save and continue") : t("Save")}
          </button>
        ) : (
          <button
            type="button"
            className="button primary"
            disabled={busy}
            onClick={() => void submit()}
          >
            {t("Close the count")}
          </button>
        )
      }
    >
      <div>
        <div className="count-progress">
          <span className="bar" aria-hidden="true">
            <span
              style={{
                width: `${lines.length ? (done / lines.length) * 100 : 100}%`,
              }}
            />
          </span>
          <p role="status">
            {missing.length
              ? t("{done} of {count} counted", { done, count: lines.length })
              : lines.length
                ? t("You’ve counted everything")
                : t("There should be nothing here")}
          </p>
        </div>
        {line ? (
          <form
            id="count-line"
            className="count-line"
            onSubmit={(event) => {
              event.preventDefault();
              if (number !== null) void save(number);
            }}
          >
            <p className="count-place">{line.place}</p>
            <div>
              <ArticleSolid item={line.item} />
              <span>
                <strong>{line.item.name}</strong>
                <span className="quiet">{t("How many do you see?")}</span>
              </span>
            </div>
            <QuantityField
              key={key}
              large
              label={t("How many of {name} do you see", {
                name: line.item.name,
              })}
              value={value}
              change={setValue}
            />
            <div className="actions">
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() => void save(0)}
              >
                {t("There are none")}
              </button>
            </div>
          </form>
        ) : (
          <p>
            {t(
              "Close the count to compare it with the register. If there is a difference, the warehouse managers decide.",
            )}
          </p>
        )}
        <Problem>{problem}</Problem>
        {done > 0 && (
          <section>
            <h3>{plural(done, t("line counted"), t("lines counted"))}</h3>
            <ul className="settings-list">
              {lines
                .filter(({ counted }) => counted !== null)
                .map((one) => (
                  <li key={keyOf(one)}>
                    <ArticleSolid item={one.item} />
                    <div>
                      <strong>{one.item.name}</strong>
                      <span>
                        {one.place}, {measure(one.counted!, one.item.unit)}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="button"
                      aria-label={t("Recount {name} in {place}", {
                        name: one.item.name,
                        place: one.place,
                      })}
                      onClick={() => {
                        setExtra(null);
                        setChosen(keyOf(one));
                      }}
                    >
                      {t("Recount")}
                    </button>
                  </li>
                ))}
            </ul>
          </section>
        )}
        {places.length > 0 && (
          <Unexpected
            places={places}
            add={(found) => {
              setExtra(found);
              setChosen("");
            }}
          />
        )}
        {asked ? (
          <Confirm
            label={t("Cancel the count")}
            effect={t(
              "What you counted is lost. The warehouse stays as it is.",
            )}
            action={t("Cancel the count")}
            cancelLabel={t("Keep counting")}
            busy={busy}
            confirm={() => void cancel()}
            cancel={() => setAsked(false)}
          />
        ) : (
          <button type="button" className="link" onClick={() => setAsked(true)}>
            {t("Cancel the count")}
          </button>
        )}
      </div>
    </Sheet>
  );
}

function Unexpected({
  places,
  add,
}: {
  places: { id: string; code: string }[];
  add: (line: CountLine) => void;
}) {
  const [place, setPlace] = useState(places[0].id);
  return (
    <details className="order-text">
      <summary>{t("I found something else")}</summary>
      <label className="line-field">
        <span>{t("Where")}</span>
        <select
          className="filter"
          value={place}
          onChange={({ target }) => setPlace(target.value)}
        >
          {places.map(({ id, code }) => (
            <option key={id} value={id}>
              {code}
            </option>
          ))}
        </select>
      </label>
      <ArticleFinder
        label={t("What you found")}
        choose={(item) =>
          add({
            item,
            place_id: place,
            place: places.find(({ id }) => id === place)!.code,
            counted: null,
          })
        }
      />
    </details>
  );
}
