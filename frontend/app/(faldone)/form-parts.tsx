import { useId } from "react";
import { lowered, t } from "../text";
import { ProjectSolid, Solid } from "./art";
import { Icon, type IconName } from "./icons";
import type { Project } from "../model";
import { addDays, sentence, shortDayLabel } from "./week";

/** A round button that shows only an icon. Its name says what it acts on. */
export function IconButton({
  icon,
  label,
  bare = true,
  ...rest
}: {
  icon: IconName;
  label: string;
  /** Without a ground of its own, for rows that hold several. */
  bare?: boolean;
} & Omit<React.ComponentProps<"button">, "children">) {
  return (
    <button
      type="button"
      className={"square" + (bare ? " bare" : "")}
      aria-label={label}
      title={label}
      {...rest}
    >
      <Icon name={icon} />
    </button>
  );
}

/** The title of something new, written in the head of its sheet. */
export function TitleField({
  form,
  label = t("Title"),
  placeholder,
  value,
  maxLength = 160,
  required = true,
  problem,
  change,
}: {
  /** The form in the body of the sheet that sends the title. */
  form: string;
  label?: string;
  placeholder?: string;
  value: string;
  maxLength?: number;
  required?: boolean;
  /** The element that explains why the title is not accepted. */
  problem?: string;
  change: (value: string) => void;
}) {
  return (
    <label className="title-field">
      <span className="visually-hidden">{label}</span>
      <input
        className="title-input"
        data-first-field=""
        form={form}
        value={value}
        placeholder={placeholder}
        maxLength={maxLength}
        required={required}
        aria-invalid={problem ? true : undefined}
        aria-describedby={problem}
        onChange={({ target }) => change(target.value)}
      />
    </label>
  );
}

/** A project, chosen by name and shown with its solid. */
export function ProjectField({
  label = t("Project"),
  value,
  choices,
  others = [],
  disabled,
  change,
}: {
  label?: string;
  value: string;
  choices: Pick<Project, "id" | "name" | "color" | "shape">[];
  /** Choices that are not a project, such as "only me". They come first. */
  others?: readonly (readonly [value: string, name: string])[];
  disabled?: boolean;
  change: (project: string) => void;
}) {
  const id = useId();
  const chosen = choices.find((project) => project.id === value);
  const options = choices.map((project) => (
    <option key={project.id} value={project.id}>
      {project.name}
    </option>
  ));
  return (
    <div className="line-field">
      <label htmlFor={id}>{label}</label>
      <span className="solid-select">
        {chosen ? (
          <ProjectSolid project={chosen} />
        ) : (
          <Solid shape="cube" className="faint" />
        )}
        <select
          id={id}
          className="filter"
          value={value}
          disabled={disabled}
          onChange={({ target }) => change(target.value)}
        >
          {others.map(([other, name]) => (
            <option key={other} value={other}>
              {name}
            </option>
          ))}
          {others.length > 0 && choices.length > 0 ? (
            <optgroup label={t("Projects")}>{options}</optgroup>
          ) : (
            options
          )}
        </select>
      </span>
    </div>
  );
}

/** Pills with one choice, on the line of their name. */
export function ChoiceField<T extends string>({
  label,
  value,
  choices,
  change,
}: {
  label: string;
  value: T;
  choices: readonly (readonly [T, string])[];
  change: (value: T) => void;
}) {
  return (
    <div className="line-field">
      <span aria-hidden="true">{label}</span>
      <div className="choices" role="group" aria-label={label}>
        {choices.map(([choice, name]) => (
          <button
            key={choice}
            type="button"
            aria-pressed={value === choice}
            onClick={() => change(choice)}
          >
            {name}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Today, tomorrow, the day after and the same day of next week. */
export const likelyDays = (today: string) =>
  [0, 1, 2, 7].map((count, index) => {
    const day = addDays(today, count);
    return [
      day,
      [t("Today"), t("Tomorrow")][index] ?? sentence(shortDayLabel(day)),
    ] as const;
  });

/** A day among the likely ones, or any other from the calendar. */
export function DayField({
  label,
  input = t("Another date"),
  value,
  days,
  max,
  min,
  change,
}: {
  label: string;
  /** Names the date field for assistive technology. */
  input?: string;
  value: string;
  days: readonly (readonly [day: string, name: string])[];
  min?: string;
  max?: string;
  change: (day: string) => void;
}) {
  return (
    <fieldset className="line-field">
      <legend>{label}</legend>
      <div className="choices">
        {days.map(([day, name]) => (
          <button
            key={day}
            type="button"
            aria-pressed={value === day}
            onClick={() => change(day)}
          >
            {name}
          </button>
        ))}
        <input
          className="day-input"
          type="date"
          aria-label={input}
          data-other={!days.some(([day]) => day === value) || undefined}
          value={value}
          min={min}
          max={max}
          required
          onChange={({ target }) => change(target.value)}
        />
      </div>
    </fieldset>
  );
}

export interface Part<T extends string> {
  id: T;
  label: string;
  content: React.ReactNode;
}
/** Details that wait as pills and open one by one. */
export function Parts<T extends string>({
  parts,
  open,
  toggle,
}: {
  parts: Part<T>[];
  open: ReadonlySet<T>;
  /** Closing a part also empties it. */
  toggle: (id: T) => void;
}) {
  const waiting = parts.filter(({ id }) => !open.has(id));
  return (
    <>
      {parts
        .filter(({ id }) => open.has(id))
        .map(({ id, label, content }) => (
          <div key={id} className="part">
            {content}
            <IconButton
              icon="close"
              label={t("Remove {label}", { label: lowered(label) })}
              onClick={() => toggle(id)}
            />
          </div>
        ))}
      {waiting.length > 0 && (
        <div className="choices more" role="group" aria-label={t("Add")}>
          {waiting.map(({ id, label }) => (
            <button key={id} type="button" onClick={() => toggle(id)}>
              <Icon name="plus" size={15} />
              {label}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

/** A sheet of paper that names the format of a file. */
export function FileMark({ name }: { name: string }) {
  const at = name.lastIndexOf(".");
  return (
    <span className="file-mark" aria-hidden="true">
      {at > 0 ? name.slice(at + 1, at + 5).toUpperCase() : "FILE"}
    </span>
  );
}
