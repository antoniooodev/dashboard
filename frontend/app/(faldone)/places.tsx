import { createContext, useContext } from "react";
import type { Emblem } from "./art";
import { ScreenHead } from "./screen-head";

/** Sections by group, each with its name. Areas may add their own details. */
type Groups<Id extends string> = readonly (readonly [
  string,
  readonly (readonly [Id, string, ...unknown[]])[],
])[];
interface Choice<Id extends string> {
  groups: Groups<Id>;
  current: Id | undefined;
  choose: (id: Id) => void;
}

/** The sections of an area. They stay on the ground, beside its panel. */
export function Places<Id extends string>({
  label = "Sezioni",
  groups,
  current,
  choose,
}: Choice<Id> & { label?: string }) {
  return (
    <nav className="places" aria-label={label}>
      {groups.map(([title, list]) => (
        <section key={title}>
          <h2>{title}</h2>
          <ul>
            {list.map(([id, name]) => (
              <li key={id}>
                <button
                  type="button"
                  aria-current={id === current ? "true" : undefined}
                  onClick={() => choose(id)}
                >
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
  label = "Sezione",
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
            Scegli
          </option>
        )}
        {groups.map(([title, list]) => (
          <optgroup key={title} label={title}>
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
  children,
}: {
  object: Emblem;
  title: string;
  summary?: React.ReactNode;
  actions?: React.ReactNode;
  /** Plain text without controls takes the focus, so that the keys scroll it. */
  reading?: boolean;
  children: React.ReactNode;
}) {
  return (
    <>
      <ScreenHead object={object} title={title} summary={summary}>
        {actions}
      </ScreenHead>
      {useContext(Tabs)}
      <div className="screen-body place" tabIndex={reading ? 0 : undefined}>
        {children}
      </div>
    </>
  );
}
