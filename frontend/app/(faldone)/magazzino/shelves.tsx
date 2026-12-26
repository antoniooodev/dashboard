import { Solid } from "../art";
import { useWorkspace } from "../workspace";
import { SearchField, Understood } from "./articles";
import {
  plural,
  shelfName,
  useRights,
  useStock,
  type ArticlePage,
  type Place,
} from "./model";
import { ArticleSolid, usePlaces } from "./parts";

/** Solids that a place shows before it only counts them. */
const visible = 3;

interface Rack {
  shelf: string;
  /** Places by level, from the top. A place without a position stands alone. */
  levels: Map<number, Place[]>;
  columns: number;
  alone: Place[];
}
function racks(places: Place[]) {
  const all = new Map<string, Rack>();
  for (const place of places) {
    const rack: Rack = all.get(place.shelf) ?? {
      shelf: place.shelf,
      levels: new Map(),
      columns: 0,
      alone: [],
    };
    all.set(place.shelf, rack);
    const [, column, level] = place.code.split("-");
    if (!column) {
      rack.alone.push(place);
      continue;
    }
    const height = Number(level ?? 1);
    rack.levels.set(height, [...(rack.levels.get(height) ?? []), place]);
    rack.columns = Math.max(rack.columns, Number(column));
  }
  return [...all.values()];
}

function Cell({
  place,
  found,
  current,
}: {
  place: Place;
  /** Articles that match the search. Null while nobody searches. */
  found: Set<string> | null;
  current: boolean;
}) {
  const { open } = useWorkspace();
  const hit = found && place.items.some(({ id }) => found.has(id));
  const [, column, level] = place.code.split("-");
  const kinds = place.items.length
    ? plural(place.items.length, "articolo", "articoli")
    : "libero";
  return (
    <button
      type="button"
      className="cell"
      style={{ gridColumn: column ? Number(column) : undefined }}
      data-opens={"stock-place:" + place.id}
      data-found={found ? String(Boolean(hit)) : undefined}
      aria-current={current ? "true" : undefined}
      aria-label={`Posto ${place.code}, ${kinds}${hit ? ", trovato" : ""}`}
      onClick={() => open("stock-place:" + place.id)}
    >
      <span className="cell-name">
        {column ? [column, level].filter(Boolean).join("-") : place.code}
        {place.items.length > visible && (
          <span aria-hidden="true"> +{place.items.length - visible}</span>
        )}
      </span>
      <span className="cell-items">
        {place.items.slice(0, visible).map((item) => (
          <ArticleSolid key={item.id} item={item} />
        ))}
      </span>
    </button>
  );
}

/** The shelves as they stand in the room, from the top level to the floor. */
export function Shelves({
  query,
  text,
  setText,
  current,
}: {
  query: string;
  text: string;
  setText: (text: string) => void;
  current: string | undefined;
}) {
  const { open } = useWorkspace();
  const { manages } = useRights();
  const { data, error, retry } = usePlaces();
  const search = useStock<ArticlePage>(
    query ? "/articles?q=" + encodeURIComponent(query) : null,
  );
  if (!data)
    return error === undefined ? (
      <p role="status">Carico i posti…</p>
    ) : (
      <p className="problem" role="alert">
        Non riesco a leggere i posti.{" "}
        <button type="button" className="link" onClick={retry}>
          Riprova
        </button>
      </p>
    );
  if (!data.places.length)
    return (
      <div className="empty">
        <Solid shape="shelf" className="object" large />
        <h2>Ancora nessun posto</h2>
        <p>
          Un posto è uno scaffale, un armadio, una stanza o un furgone. Serve a
          sapere dove cercare.
        </p>
        {manages && (
          <button
            type="button"
            className="button primary"
            onClick={() => open("stock-place-new:")}
          >
            Crea il primo posto
          </button>
        )}
      </div>
    );
  const found =
    query && search.data
      ? new Set(search.data.items.map(({ id }) => id))
      : null;
  return (
    <>
      <SearchField
        label="Cerca sugli scaffali"
        placeholder="Che cosa cerchi sugli scaffali?"
        text={text}
        setText={setText}
      />
      {query && search.data && <Understood page={search.data} />}
      {query && search.data?.next && (
        <p className="quiet">
          Sugli scaffali vedi i primi {search.data.items.length}. Aggiungi una
          parola per restringere.
        </p>
      )}
      <div className="racks">
        {racks(data.places).map(({ shelf, levels, columns, alone }) => {
          const places = [...levels.values()].flat().concat(alone);
          const free = places.filter(({ items }) => !items.length).length;
          return (
            <section
              key={shelf}
              aria-label={shelfName(shelf, columns > 0)}
              style={{ "--columns": columns } as React.CSSProperties}
            >
              <h2>{shelfName(shelf, columns > 0)}</h2>
              <p className="quiet">
                {plural(places.length, "posto", "posti")}
                {free > 0 && ", " + plural(free, "libero", "liberi")}
              </p>
              {columns > 0 && (
                <div className="rack">
                  {[...levels.keys()]
                    .sort((a, b) => b - a)
                    .map((level) => (
                      <div key={level} className="rack-level">
                        {levels.get(level)!.map((place) => (
                          <Cell
                            key={place.id}
                            place={place}
                            found={found}
                            current={current === "stock-place:" + place.id}
                          />
                        ))}
                      </div>
                    ))}
                </div>
              )}
              {alone.map((place) => (
                <div key={place.id} className="rack alone">
                  <Cell
                    place={place}
                    found={found}
                    current={current === "stock-place:" + place.id}
                  />
                </div>
              ))}
            </section>
          );
        })}
      </div>
    </>
  );
}
