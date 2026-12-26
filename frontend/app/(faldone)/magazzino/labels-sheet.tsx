import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { msg, t } from "../../text";
import { IconButton } from "../form-parts";
import { Icon } from "../icons";
import { Sheet } from "../sheet";
import { Barcode } from "./article-sheet";
import {
  plural,
  readNumber,
  useStock,
  type Article,
  type ArticleDetail,
} from "./model";
import { ArticleFinder, LineField, QuantityLine, usePlaces } from "./parts";

/** Labels that shops sell in sheets, and the roll of a label printer. */
const formats = {
  a4: [msg("A4, 24 labels"), 24],
  large: [msg("A4, 8 large labels"), 8],
  roll: [msg("Roll, 62 x 29 mm"), 1],
} as const;
type Format = keyof typeof formats;
const previewed = 4;

interface Label {
  key: string;
  /** Read from afar: the place, or the name of the article. */
  head: string;
  detail: string;
  code: string;
}

/** Labels of articles or places, on a real sheet and ready to print. */
export function LabelsSheet({ id }: { id: string }) {
  const [wanted, first = ""] = id.split("/");
  const [kind, setKind] = useState<"articles" | "places">(
    wanted === "place" ? "places" : "articles",
  );
  const places = usePlaces().data?.places ?? [];
  const known = useStock<ArticleDetail>(
    wanted === "article" ? "/articles/" + first : null,
  ).data?.stock;
  const [items, setItems] = useState<Article[]>([]);
  useEffect(() => {
    if (known) setItems((previous) => (previous.length ? previous : [known]));
  }, [known]);
  const [shelf, setShelf] = useState("");
  const [format, setFormat] = useState<Format>("a4");
  const [copies, setCopies] = useState("1");
  const [skip, setSkip] = useState("0");
  const shelves = [...new Set(places.map((place) => place.shelf))];
  // One place keeps its own label until the reader picks a whole shelf.
  const chosen = shelf || (wanted === "place" ? first : (shelves[0] ?? ""));
  const labels: Label[] =
    kind === "articles"
      ? items.map((item) => ({
          key: item.id,
          head: item.name,
          detail: item.place ?? "",
          code: item.barcode ?? item.code,
        }))
      : places
          .filter((place) => place.shelf === chosen || place.id === chosen)
          .map(({ id: key, code }) => ({ key, head: code, detail: "", code }));
  const times = Math.min(Math.max(readNumber(copies) ?? 1, 1), 50);
  const all = labels.flatMap((label) =>
    Array.from({ length: Math.round(times) }, (_, copy) => ({
      ...label,
      key: label.key + copy,
    })),
  );
  const [, perPage] = formats[format];
  const used = perPage > 1 ? Math.round(readNumber(skip) ?? 0) % perPage : 0;
  const cells: (Label | null)[] = [
    ...Array.from({ length: used }, () => null),
    ...all,
  ];
  const pages = Array.from(
    { length: Math.ceil(cells.length / perPage) },
    (_, page) => cells.slice(page * perPage, (page + 1) * perPage),
  );
  return (
    <Sheet
      title={t("A sheet ready to print")}
      kind={t("Labels")}
      object="label"
      foot={
        <button
          type="button"
          className="button primary"
          disabled={!all.length}
          onClick={() => print()}
        >
          <Icon name="print" size={18} />
          {t("Print")}
        </button>
      }
    >
      <div>
        <div
          className="choices track"
          role="group"
          aria-label={t("Labels for")}
        >
          {(
            [
              ["articles", t("Items")],
              ["places", t("Locations")],
            ] as const
          ).map(([choice, label]) => (
            <button
              key={choice}
              type="button"
              aria-pressed={kind === choice}
              onClick={() => setKind(choice)}
            >
              {label}
            </button>
          ))}
        </div>
        {all.length > 0 && (
          <div className="label-preview">
            {all.slice(0, previewed).map(({ key, ...label }) => (
              <LabelCard key={key} label={label} />
            ))}
          </div>
        )}
        <p role="status" className="quiet">
          {all.length
            ? t("{labels} on {sheets}.", {
                labels: plural(all.length, t("label"), t("labels")),
                sheets: plural(
                  pages.length,
                  perPage > 1 ? t("sheet") : t("piece"),
                  perPage > 1 ? t("sheets") : t("pieces"),
                ),
              })
            : kind === "articles"
              ? t("Choose the items to label.")
              : t("Create at least one location first.")}
        </p>
        {kind === "articles" ? (
          <>
            {items.length > 0 && (
              <ul className="stock-lines">
                {items.map((item) => (
                  <li key={item.id}>
                    <div>
                      <strong>{item.name}</strong>
                      <span>{item.barcode ?? item.code}</span>
                    </div>
                    <IconButton
                      icon="close"
                      label={t("Remove {name}", { name: item.name })}
                      onClick={() =>
                        setItems(items.filter((one) => one.id !== item.id))
                      }
                    />
                  </li>
                ))}
              </ul>
            )}
            <ArticleFinder
              label={t("Add an item")}
              without={items.map((item) => item.id)}
              choose={(item) => setItems([...items, item])}
            />
          </>
        ) : (
          <LineField label={t("Shelf")}>
            {(field) => (
              <select
                id={field}
                className="filter"
                value={chosen}
                onChange={({ target }) => setShelf(target.value)}
              >
                {wanted === "place" && (
                  <option value={first}>
                    {t("Only {code}", {
                      code: places.find((place) => place.id === first)!.code,
                    })}
                  </option>
                )}
                {shelves.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            )}
          </LineField>
        )}
        <LineField label={t("Format")}>
          {(field) => (
            <select
              id={field}
              className="filter"
              value={format}
              onChange={({ target }) => setFormat(target.value as Format)}
            >
              {(Object.keys(formats) as Format[]).map((name) => (
                <option key={name} value={name}>
                  {t(formats[name][0])}
                </option>
              ))}
            </select>
          )}
        </LineField>
        <QuantityLine
          label={t("Copies")}
          value={copies}
          minimum={1}
          maximum={50}
          change={setCopies}
        />
        {perPage > 1 && (
          <QuantityLine
            label={t("Already used")}
            value={skip}
            maximum={perPage - 1}
            change={setSkip}
          />
        )}
        <p className="quiet">
          {perPage > 1 &&
            t(
              "If the sheet is already started, say how many labels are gone.",
            ) + " "}
          {t(
            "In the print window, keep the size at 100% and remove the margins.",
          )}
        </p>
      </div>
      {createPortal(
        <div className="print-sheet" data-format={format} aria-hidden="true">
          {pages.map((page, at) => (
            <div key={at} className="print-page">
              {page.map((label, position) =>
                label ? (
                  <LabelCard key={label.key} label={label} />
                ) : (
                  <div key={position} />
                ),
              )}
            </div>
          ))}
        </div>,
        document.body,
      )}
    </Sheet>
  );
}

function LabelCard({ label }: { label: Omit<Label, "key"> }) {
  return (
    <div className="label-card" data-place={!label.detail || undefined}>
      <strong>{label.head}</strong>
      {label.detail && <span>{label.detail}</span>}
      <Barcode code={label.code} />
    </div>
  );
}
