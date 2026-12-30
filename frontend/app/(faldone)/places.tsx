import { createContext, useContext } from "react";
import { type Message, t } from "../text";
import { EmblemObject, type Emblem } from "./art";
import { Icon } from "./icons";
import { ScreenHead } from "./screen-head";

/** Sections by group, each with its name. Areas may add their own details. */
type Groups<Id extends string> = readonly (readonly [
  string,
  readonly (readonly [Id, string, ...unknown[]])[],
])[];
/** Sections kept in a constant, in the language of the reader. */
export const readGroups = <Id extends string>(
  groups: readonly (readonly [
    Message,
    readonly (readonly [Id, Message, ...unknown[]])[],
  ])[],
): Groups<Id> =>
  groups.map(
    ([title, list]) =>
      [t(title), list.map(([id, name]) => [id, t(name)] as const)] as const,
  );

interface Choice<Id extends string> {
  groups: Groups<Id>;
  current: Id | undefined;
  choose: (id: Id) => void;
}

/** The sections of an area. They stay on the ground, beside its panel. */
export function Places<Id extends string>({
  label = t("Sections"),
  groups,
  current,
  choose,
  objects,
}: Choice<Id> & {
  label?: string;
  /** An object beside each name. */
  objects?: Readonly<Record<Id, Emblem>>;
}) {
  return (
    <nav className="places" aria-label={label}>
      {groups.map(([title, list]) => (
        <section key={list[0]?.[0]}>
          <h2>{title}</h2>
          <ul>
            {list.map(([id, name]) => (
              <li key={id}>
                <button
                  type="button"
                  aria-current={id === current ? "true" : undefined}
                  onClick={() => choose(id)}
                >
                  {objects && <EmblemObject name={objects[id]} />}
                  {name}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </nav>
  );
}

/** The same sections in one field, where the list has no room. */
export function PlaceChoice<Id extends string>({
  label = t("Section"),
  groups,
  current,
  choose,
}: Choice<Id> & { label?: string }) {
  return (
    <label className="places-choice">
      <span className="visually-hidden">{label}</span>
      <select
        className="filter"
        value={current ?? ""}
        onChange={({ target }) => choose(target.value as Id)}
      >
        {current === undefined && (
          <option value="" disabled>
            {t("Choose")}
          </option>
        )}
        {groups.map(([title, list]) => (
          <optgroup key={list[0]?.[0]} label={title}>
            {list.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </label>
  );
}

/** Leads back to the first page of an area, and to the sections beside. */
export function SectionBar<Id extends string>({
  home,
  groups,
  current,
  choose,
  back,
}: Choice<Id> & { home: string; back: () => void }) {
  const beside =
    groups.find(([, list]) => list.some(([id]) => id === current))?.[1] ?? [];
  return (
    <nav className="section-bar" aria-label={t("Sections")}>
      <button type="button" className="button" onClick={back}>
        <Icon name="back" size={16} />
        {home}
      </button>
      {beside.length > 1 && (
        <div className="choices track">
          {beside.map(([id, name]) => (
            <button
              key={id}
              type="button"
              aria-current={id === current ? "page" : undefined}
              onClick={() => choose(id)}
            >
              {name}
            </button>
          ))}
        </div>
      )}
    </nav>
  );
}

const Tabs = createContext<React.ReactNode>(null);
/** Choices that every section of a group shows below its head. */
export const SectionTabs = Tabs.Provider;

/** One section: its head, then what the reader can see or change. */
export function AreaSection({
  object,
  title,
  summary,
  actions,
  reading,
  cards,
  children,
}: {
  object: Emblem;
  title: string;
  summary?: React.ReactNode;
  actions?: React.ReactNode;
  /** Plain text without controls takes the focus, so that the keys scroll it. */
  reading?: boolean;
  /** Each form and list stands on its own card. */
  cards?: boolean;
  children: React.ReactNode;
}) {
  return (
    <>
      <ScreenHead object={object} title={title} summary={summary}>
        {actions}
      </ScreenHead>
      {useContext(Tabs)}
      <div
        className={"screen-body place" + (cards ? " cards" : "")}
        tabIndex={reading ? 0 : undefined}
      >
        {children}
      </div>
    </>
  );
}
