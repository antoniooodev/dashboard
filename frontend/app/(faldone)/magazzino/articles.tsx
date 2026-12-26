import { AreaObject } from "../art";
import { IconButton } from "../form-parts";
import { Icon } from "../icons";
import { usePages } from "../pages";
import { useWorkspace } from "../workspace";
import {
  articleSheet,
  plural,
  useRights,
  useWarehousePath,
  type ArticlePage,
  type WarehouseOverview,
} from "./model";
import { ArticleRow } from "./parts";

/** States that the search understands, one press away. */
const shortcuts = [
  "da riordinare",
  "esauriti",
  "in arrivo",
  "in prestito",
] as const;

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
      <strong>{plural(page.total, "articolo", "articoli")}</strong>
      {page.filters.map((filter) => (
        <span key={filter} className="understood-filter">
          {filter}
        </span>
      ))}
      {page.corrected.map(({ typed, read }) => (
        <span key={typed}>
          Ho letto “{typed}” come <strong>{read}</strong>.
        </span>
      ))}
      {page.dropped.length > 0 && (
        <span>
          Nessuno contiene <strong>{page.dropped.join(", ")}</strong>: ecco i
          più vicini.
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
    "Mostra altri articoli",
  );
  const reorder = overview?.reorder;
  if (overview?.articles === 0)
    return (
      <div className="empty">
        <AreaObject name="warehouse" />
        <h2>Il magazzino è vuoto</h2>
        <p>
          {manages
            ? "Aggiungi il primo articolo, oppure porta qui il foglio che usi adesso."
            : "Chi lo gestisce non ha ancora aggiunto articoli."}
        </p>
        {manages && (
          <div className="actions">
            <button
              type="button"
              className="button primary"
              data-opens="article-new:"
              onClick={() => open("article-new:")}
            >
              Aggiungi un articolo
            </button>
            <button
              type="button"
              className="button"
              data-opens="stock-import:"
              onClick={() => open("stock-import:")}
            >
              Importa da un file
            </button>
          </div>
        )}
      </div>
    );
  return (
    <>
      <SearchField
        label="Cerca nel magazzino"
        placeholder="Nome, codice, misura, posto"
        text={text}
        setText={setText}
      >
        {moves && (
          <IconButton
            icon="scan"
            label="Scansiona un codice a barre"
            bare={false}
            data-opens="stock-scan:"
            onClick={() => open("stock-scan:")}
          />
        )}
      </SearchField>
      <div className="filters">
        <div className="choices" role="group" aria-label="Mostra solo">
          {shortcuts.map((state) => (
            <button
              key={state}
              type="button"
              aria-pressed={query.toLowerCase() === state}
              onClick={() =>
                setText(query.toLowerCase() === state ? "" : state)
              }
            >
              {state[0].toUpperCase() + state.slice(1)}
            </button>
          ))}
        </div>
        <span className="actions push">
          {(
            [
              ["Importa", "stock-import:", manages],
              ["Etichette", "stock-labels:", moves],
              ["Permessi", "stock-roles:", overview?.role_admin],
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
              {plural(reorder.articles, "articolo", "articoli")} da riordinare
            </h2>
            <p>
              {reorder.suppliers
                ? `Le proposte per ${plural(reorder.suppliers, "fornitore", "fornitori")} sono pronte.`
                : "Manca il fornitore: sceglilo per preparare l’ordine."}
            </p>
          </div>
          <button
            type="button"
            className="button primary"
            onClick={() => show("orders")}
          >
            Controlla gli ordini
          </button>
        </section>
      )}
      {!data ? (
        error === undefined ? (
          <p role="status">Cerco…</p>
        ) : (
          <p className="problem" role="alert">
            Non riesco a leggere il magazzino.{" "}
            <button type="button" className="link" onClick={retry}>
              Riprova
            </button>
          </p>
        )
      ) : (
        <section aria-label={query ? "Risultati" : "Articoli"}>
          {query ? (
            <Understood page={data} />
          ) : (
            <h2 className="stock-title">I più usati</h2>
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
              <h2>Nessun articolo per “{query}”</h2>
              <p>Prova con una parola sola, un codice o il posto.</p>
              {manages && (
                <button
                  type="button"
                  className="button primary"
                  onClick={() => open("article-new:" + query)}
                >
                  <Icon name="plus" size={18} />
                  Aggiungi come nuovo articolo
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
