import { t } from "../../text";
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
    ? plural(place.items.length, t("item"), t("items"))
    : t("free");
  return (
    <button
      type="button"
      className="cell"
      style={{ gridColumn: column ? Number(column) : undefined }}
      data-opens={"stock-place:" + place.id}
      data-found={found ? String(Boolean(hit)) : undefined}
      aria-current={current ? "true" : undefined}
      aria-label={[
        t("Location {code}", { code: place.code }),
        kinds,
        hit && t("found"),
      ]
        .filter(Boolean)
        .join(", ")}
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
      <p role="status" className="loading">
        {t("Loading locations…")}
      </p>
    ) : (
      <p className="problem" role="alert">
        {t("Couldn’t read the locations.")}{" "}
        <button type="button" className="link" onClick={retry}>
          {t("Try again")}
        </button>
      </p>
    );
  if (!data.places.length)
    return (
      <div className="empty">
        <Solid shape="shelf" className="object" large />
        <h2>{t("No locations yet")}</h2>
        <p>
          {t(
            "A location is a shelf, a cabinet, a room or a van. It tells you where to look.",
          )}
        </p>
        {manages && (
          <button
            type="button"
            className="button primary"
            onClick={() => open("stock-place-new:")}
          >
            {t("Create the first location")}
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
        label={t("Search the shelves")}
        placeholder={t("What are you looking for on the shelves?")}
        text={text}
        setText={setText}
      />
      {query && search.data && <Understood page={search.data} />}
      {query && search.data?.next && (
        <p className="quiet">
          {t(
            "The shelves show the first {count}. Add a word to narrow it down.",
            { count: search.data.items.length },
          )}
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
                {plural(places.length, t("location"), t("locations"))}
                {free > 0 &&
                  ", " + plural(free, t("free"), t("free::locations"))}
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
