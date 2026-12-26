import { useEffect, useState } from "react";
import { request } from "../../model";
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
      <Sheet title="Conta" kind="Conta" object="shelf">
        <SheetStatus error={error} retry={retry} />
      </Sheet>
    );
  const title = shelfName(data.shelf, data.rack);
  if (data.status === "open") return <Counting count={data} title={title} />;
  return (
    <Sheet title={title} kind="Conta" object="shelf">
      <div>
        {data.status === "review" ? (
          review ? (
            <ReviewCard review={review} />
          ) : (
            <p>
              La conta è finita. Le differenze aspettano la decisione di chi
              gestisce il magazzino.
            </p>
          )
        ) : (
          <p>
            {data.status === "applied"
              ? "Conta chiusa: il magazzino corrisponde agli scaffali."
              : "Questa conta è stata annullata."}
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
      kind="Conta"
      object="shelf"
      foot={
        line ? (
          <button
            form="count-line"
            className="button primary"
            disabled={busy || number === null}
          >
            {missing.length > 1 ? "Salva e vai avanti" : "Salva"}
          </button>
        ) : (
          <button
            type="button"
            className="button primary"
            disabled={busy}
            onClick={() => void submit()}
          >
            Chiudi la conta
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
              ? `${done} di ${lines.length} contati`
              : lines.length
                ? "Hai contato tutto"
                : "Qui non dovrebbe esserci niente"}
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
                <span className="quiet">Quanti ne vedi?</span>
              </span>
            </div>
            <QuantityField
              key={key}
              large
              label={"Quanti ne vedi di " + line.item.name}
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
                Non ce n’è
              </button>
            </div>
          </form>
        ) : (
          <p>
            Chiudi la conta per confrontarla con il registro. Se c’è una
            differenza, decide chi gestisce il magazzino.
          </p>
        )}
        <Problem>{problem}</Problem>
        {done > 0 && (
          <section>
            <h3>{plural(done, "riga contata", "righe contate")}</h3>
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
                      aria-label={`Riconta ${one.item.name} in ${one.place}`}
                      onClick={() => {
                        setExtra(null);
                        setChosen(keyOf(one));
                      }}
                    >
                      Riconta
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
            label="Annulla la conta"
            effect="Quello che hai contato si perde. Il magazzino resta com’è."
            action="Annulla la conta"
            cancelLabel="Continua a contare"
            busy={busy}
            confirm={() => void cancel()}
            cancel={() => setAsked(false)}
          />
        ) : (
          <button type="button" className="link" onClick={() => setAsked(true)}>
            Annulla la conta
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
      <summary>Ho trovato altro</summary>
      <label className="line-field">
        <span>Dove</span>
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
        label="Che cosa hai trovato"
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
