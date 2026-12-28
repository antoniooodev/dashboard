import { useId, useState } from "react";
import { lowered, msg, t } from "../../text";
import { Solid } from "../art";
import { IconButton } from "../form-parts";
import { Icon } from "../icons";
import { useTypedQuery } from "../typed-query";
import { useWorkspace } from "../workspace";
import {
  amount,
  articleShape,
  readNumber,
  unitLabel,
  stateOf,
  toneOf,
  typed,
  useStock,
  type Article,
  type ArticleName,
  type ArticlePage,
  type FoundArticle,
  type Place,
} from "./model";

/** The solid of an article, in the color of its project. */
export function ArticleSolid({
  item,
}: {
  item: Pick<ArticleName, "shape" | "project_id">;
}) {
  const { projects } = useWorkspace();
  return (
    <Solid
      shape={articleShape(item)}
      color={projects.get(item.project_id ?? "")?.color}
    />
  );
}

/** How much there is, with a mark where it becomes too little. */
export function LevelBar({ item }: { item: Article }) {
  const top = Math.max(item.free, item.minimum * 1.8, 1);
  return (
    <span className="level" data-tone={toneOf(item)} aria-hidden="true">
      <i style={{ width: `${(Math.max(item.free, 0) / top) * 100}%` }} />
      {item.minimum > 0 && (
        <b style={{ left: `${(item.minimum / top) * 100}%` }} />
      )}
    </span>
  );
}

/** The name with the words that the search found. */
export const Marked = ({ item }: { item: FoundArticle }) =>
  item.marks
    ? item.marks.map((piece, index) =>
        index % 2 ? <mark key={index}>{piece}</mark> : piece,
      )
    : item.name;

const reasons = {
  barcode: msg("Same barcode"),
  code: msg("Same code"),
  synonym: msg("Also called this"),
  similar: msg("Similar spelling"),
} as const;

/** One article in a list. The whole row opens it. */
export function ArticleRow({
  item,
  current,
  choose,
  opens,
}: {
  item: FoundArticle;
  current?: boolean;
  choose: () => void;
  opens?: string;
}) {
  const place = [item.place, item.code].filter(Boolean).join(", ");
  return (
    <button
      type="button"
      className="stock-row"
      data-opens={opens}
      aria-current={current ? "true" : undefined}
      onClick={choose}
    >
      <ArticleSolid item={item} />
      <span className="stock-text">
        <strong>
          <Marked item={item} />
        </strong>
        <span>{place}</span>
        {item.reason && <span>{t(reasons[item.reason])}</span>}
      </span>
      <span className="stock-level">
        <LevelBar item={item} />
        <span>{stateOf(item)}</span>
      </span>
      <span className="stock-number">
        {amount(item.free)}
        <span className="visually-hidden"> {t("available::many")}</span>
      </span>
    </button>
  );
}

/** One article as a card: what it is, how much is left and where it stands. */
export function ArticleCard({
  item,
  current,
  choose,
  opens,
}: {
  item: FoundArticle;
  current?: boolean;
  choose: () => void;
  opens: string;
}) {
  return (
    <button
      type="button"
      className="stock-card"
      data-tone={toneOf(item)}
      data-opens={opens}
      aria-current={current ? "true" : undefined}
      onClick={choose}
    >
      <span className="stock-card-top">
        <ArticleSolid item={item} />
        <span className="stock-state">{stateOf(item)}</span>
      </span>
      <span className="stock-text">
        <strong>
          <Marked item={item} />
        </strong>
        <span>{[item.place, item.code].filter(Boolean).join(" · ")}</span>
        {item.reason && <span>{t(reasons[item.reason])}</span>}
      </span>
      <span className="stock-left">
        <span>
          <strong>{amount(item.free)}</strong> {unitLabel(item.unit, item.free)}
        </span>
        {item.minimum > 0 && (
          <span>{t("minimum {amount}", { amount: amount(item.minimum) })}</span>
        )}
      </span>
      <LevelBar item={item} />
    </button>
  );
}

/** A quantity with large steps for fingers. Typing works too. */
export function QuantityField({
  label,
  value,
  change,
  step = 1,
  minimum = 0,
  maximum,
  large = false,
  first = false,
}: {
  label: string;
  value: string;
  change: (value: string) => void;
  step?: number;
  minimum?: number;
  maximum?: number;
  large?: boolean;
  /** Takes the focus when its sheet opens. */
  first?: boolean;
}) {
  const number = readNumber(value);
  const move = (by: number) => {
    const next = Math.max(minimum, (number ?? 0) + by);
    change(
      typed(Math.round(Math.min(maximum ?? Infinity, next) * 1000) / 1000),
    );
  };
  return (
    <div
      className={"quantity" + (large ? " large" : "")}
      role="group"
      aria-label={label}
    >
      <IconButton
        icon="minus"
        label={t("Remove, {label}", { label: lowered(label) })}
        disabled={number !== null && number <= minimum}
        onClick={() => move(-step)}
      />
      <input
        type="text"
        inputMode="decimal"
        autoComplete="off"
        aria-label={label}
        data-first-field={first ? "" : undefined}
        maxLength={12}
        value={value}
        onFocus={({ target }) => target.select()}
        onChange={({ target }) => change(target.value)}
      />
      <IconButton
        icon="plus"
        label={t("Add, {label}", { label: lowered(label) })}
        disabled={maximum !== undefined && (number ?? 0) >= maximum}
        onClick={() => move(step)}
      />
    </div>
  );
}

/** A label on the left and one control beside it. */
export function LineField({
  label,
  children,
}: {
  label: string;
  children: (id: string) => React.ReactNode;
}) {
  const id = useId();
  return (
    <div className="line-field">
      <label htmlFor={id}>{label}</label>
      {children(id)}
    </div>
  );
}
/** The same line for a quantity, which names its own parts. */
export const QuantityLine = (
  props: React.ComponentProps<typeof QuantityField>,
) => (
  <div className="line-field">
    <span aria-hidden="true">{props.label}</span>
    <QuantityField {...props} />
  </div>
);

export const usePlaces = () => useStock<{ places: Place[] }>("/places", true);

export function PlaceField({
  label = t("Location"),
  value,
  places,
  none,
  change,
}: {
  label?: string;
  value: string;
  places: { id: string; code: string; note?: string }[];
  /** What an empty choice means. Without it, a place is required. */
  none?: string;
  change: (place: string) => void;
}) {
  return (
    <LineField label={label}>
      {(id) => (
        <select
          id={id}
          className="filter"
          value={value}
          required={none === undefined}
          onChange={({ target }) => change(target.value)}
        >
          {(none !== undefined || !value) && (
            <option value="" disabled={none === undefined}>
              {none ?? t("Choose")}
            </option>
          )}
          {places.map(({ id: place, code, note }) => (
            <option key={place} value={place}>
              {code}
              {note && ", " + note}
            </option>
          ))}
        </select>
      )}
    </LineField>
  );
}

const shown = 6;
/** Finds an article by name, code or a barcode reader, and hands it over. */
export function ArticleFinder({
  label = t("Search for an item"),
  without = [],
  choose,
}: {
  label?: string;
  /** Articles that are already there. */
  without?: string[];
  choose: (item: FoundArticle) => void;
}) {
  const [query, setQuery] = useState("");
  const [text, setText] = useTypedQuery(query, setQuery);
  const { data } = useStock<ArticlePage>(
    query ? "/articles?q=" + encodeURIComponent(query) : null,
  );
  const items = query
    ? (data?.items ?? []).filter(({ id }) => !without.includes(id))
    : [];
  const take = (item: FoundArticle) => {
    setText("");
    setQuery("");
    choose(item);
  };
  return (
    <div className="finder">
      <label className="find">
        <Icon name="search" size={18} />
        <input
          type="search"
          aria-label={label}
          placeholder={t("Name or code")}
          autoComplete="off"
          maxLength={160}
          value={text}
          onChange={({ target }) => setText(target.value)}
          onKeyDown={(event) => {
            // A barcode reader types the code and then presses Enter.
            if (event.key !== "Enter") return;
            event.preventDefault();
            if (query === text.trim() && items.length) take(items[0]);
            else setQuery(text.trim());
          }}
        />
      </label>
      <ul>
        {items.slice(0, shown).map((item) => (
          <li key={item.id}>
            <ArticleRow item={item} choose={() => take(item)} />
          </li>
        ))}
      </ul>
      <p role="status" className="quiet">
        {query && data && !items.length && t("No items with this name.")}
      </p>
    </div>
  );
}
