import { msg, rich, t } from "../../text";
import { AreaObject } from "../art";
import { IconButton } from "../form-parts";
import { Icon } from "../icons";
import { usePages } from "../pages";
import { sentence } from "../week";
import { useWorkspace } from "../workspace";
import {
  articleSheet,
  plural,
  useRights,
  useWarehousePath,
  type ArticlePage,
  type SearchFilter,
  type WarehouseOverview,
} from "./model";
import { ArticleRow } from "./parts";

const stateNames = {
  reorder: msg("to reorder"),
  low: msg("low stock"),
  out: msg("out of stock"),
  coming: msg("arriving"),
  lent: msg("on loan"),
  free: msg("available::many"),
};
const filterName = (filter: SearchFilter) =>
  typeof filter === "string"
    ? t(stateNames[filter])
    : "place" in filter
      ? t("Location {code}", { code: filter.place })
      : t("Shelf {shelf}", { shelf: filter.shelf });
/** One press away. The search understands these words in every language. */
const shortcuts = [
  stateNames.reorder,
  stateNames.out,
  stateNames.coming,
  stateNames.lent,
];

const plainWord = (text: string) => text.trim().toLowerCase();

export function SearchField({
  label,
  placeholder,
  text,
  setText,
  children,
}: {
  label: string;
  placeholder: string;
  text: string;
  setText: (text: string) => void;
  children?: React.ReactNode;
}) {
  return (
    <div className="stock-find">
      <label className="find">
        <Icon name="search" />
        <input
          type="search"
          aria-label={label}
          placeholder={placeholder}
          autoComplete="off"
          enterKeyHint="search"
          maxLength={160}
          value={text}
          onChange={({ target }) => setText(target.value)}
        />
      </label>
      {children}
    </div>
  );
}

/** What the search understood, corrected or left out. */
export function Understood({ page }: { page: ArticlePage }) {
  return (
    <p className="understood" role="status">
      <strong>{plural(page.total, t("item"), t("items"))}</strong>
      {page.filters.map(filterName).map((name) => (
        <span key={name} className="understood-filter">
          {name}
        </span>
      ))}
      {page.corrected.map(({ typed, read }) => (
        <span key={typed}>
          {rich("“{typed}” was read as {read}.", {
            typed,
            read: <strong>{read}</strong>,
          })}
        </span>
      ))}
      {page.dropped.length > 0 && (
        <span>
          {rich("Nothing contains {words}: here are the closest.", {
            words: <strong>{page.dropped.join(", ")}</strong>,
          })}
        </span>
      )}
    </p>
  );
}

export function Articles({
  overview,
  query,
  text,
  setText,
  current,
  show,
}: {
  overview: WarehouseOverview | undefined;
  /** The text that the search answers. The field may be ahead of it. */
  query: string;
  text: string;
  setText: (text: string) => void;
  current: string | undefined;
  show: (section: "orders") => void;
}) {
  const { open } = useWorkspace();
  const { moves, manages } = useRights();
  const path = useWarehousePath() + "/articles";
  const { data, items, error, retry, pager } = usePages(
    query ? path + "?q=" + encodeURIComponent(query) : path,
    (page: ArticlePage) => page.items,
    "after",
    t("Show more items"),
  );
  const reorder = overview?.reorder;
  if (overview?.articles === 0)
    return (
      <div className="empty">
        <AreaObject name="warehouse" />
        <h2>{t("The warehouse is empty")}</h2>
        <p>
          {manages
            ? t("Add the first item, or bring in the sheet you use now.")
            : t("The people who manage it haven’t added items yet.")}
        </p>
        {manages && (
          <div className="actions">
            <button
              type="button"
              className="button primary"
              data-opens="article-new:"
              onClick={() => open("article-new:")}
            >
              {t("Add an item")}
            </button>
            <button
              type="button"
              className="button"
              data-opens="stock-import:"
              onClick={() => open("stock-import:")}
            >
              {t("Import from a file")}
            </button>
          </div>
        )}
      </div>
    );
  return (
    <>
      <SearchField
        label={t("Search the warehouse")}
        placeholder={t("Name, code, size, location")}
        text={text}
        setText={setText}
      >
        {moves && (
          <IconButton
            icon="scan"
            label={t("Scan a barcode")}
            bare={false}
            data-opens="stock-scan:"
            onClick={() => open("stock-scan:")}
          />
        )}
      </SearchField>
      <div className="filters">
        <div className="choices" role="group" aria-label={t("Show only")}>
          {shortcuts.map((state) => {
            const word = t(state);
            const pressed = plainWord(query) === plainWord(word);
            return (
              <button
                key={word}
                type="button"
                aria-pressed={pressed}
                onClick={() => setText(pressed ? "" : word)}
              >
                {sentence(word)}
              </button>
            );
          })}
        </div>
        <span className="actions push">
          {(
            [
              [t("Import"), "stock-import:", manages],
              [t("Labels"), "stock-labels:", moves],
              [t("Permissions"), "stock-roles:", overview?.role_admin],
            ] as const
          ).map(
            ([label, sheet, available]) =>
              available && (
                <button
                  key={sheet}
                  type="button"
                  className="button"
                  data-opens={sheet}
                  onClick={() => open(sheet)}
                >
                  {label}
                </button>
              ),
          )}
        </span>
      </div>
      {!query && reorder && reorder.articles > 0 && (
        <section className="decision stock-decision">
          <div>
            <h2>
              {t("{items} to reorder", {
                items: plural(reorder.articles, t("item"), t("items")),
              })}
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
          </div>
          <button
            type="button"
            className="button primary"
            onClick={() => show("orders")}
          >
            {t("Check the orders")}
          </button>
        </section>
      )}
      {!data ? (
        error === undefined ? (
          <p role="status">{t("Searching…")}</p>
        ) : (
          <p className="problem" role="alert">
            {t("Couldn’t read the warehouse.")}{" "}
            <button type="button" className="link" onClick={retry}>
              {t("Try again")}
            </button>
          </p>
        )
      ) : (
        <section aria-label={query ? t("Results") : t("Items")}>
          {query ? (
            <Understood page={data} />
          ) : (
            <h2 className="stock-title">{t("Most used")}</h2>
          )}
          {items.length > 0 ? (
            <ul className="stock-list">
              {items.map((item) => (
                <li key={item.id}>
                  <ArticleRow
                    item={item}
                    current={current?.startsWith(articleSheet(item.id))}
                    opens={articleSheet(item.id)}
                    choose={() => open(articleSheet(item.id))}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <div className="empty">
              <AreaObject name="warehouse" />
              <h2>{t("No items for “{query}”", { query })}</h2>
              <p>{t("Try a single word, a code or the location.")}</p>
              {manages && (
                <button
                  type="button"
                  className="button primary"
                  onClick={() => open("article-new:" + query)}
                >
                  <Icon name="plus" size={18} />
                  {t("Add as a new item")}
                </button>
              )}
            </div>
          )}
          {pager}
        </section>
      )}
    </>
  );
}
