"use client";
import { Search } from "lucide-react";
import type React from "react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

/**
 * Building blocks of the Composer and settings screens. A property chip shows
 * an icon and a readable value ("ven 11 dic", "15:00", "Alta"); the native
 * control sits on top of it, transparent, so the label, keyboard, picker and
 * assistive technology all keep working.
 */
const dayFormat = new Intl.DateTimeFormat("it-IT", {
  weekday: "short",
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

function describe(control: HTMLInputElement | HTMLSelectElement | null) {
  if (!control) return "";
  // An empty option value means "not set": the chip shows its placeholder.
  if (control instanceof HTMLSelectElement)
    return control.value
      ? (control.selectedOptions[0]?.textContent?.trim() ?? "")
      : "";
  const value = control.value;
  if (!value) return "";
  if (control.type === "date")
    return dayFormat.format(new Date(value + "T12:00:00Z")).replace(".", "");
  if (control.type === "datetime-local") {
    const [day, time] = value.split("T");
    return (
      dayFormat.format(new Date(day + "T12:00:00Z")).replace(".", "") +
      " · " +
      time.slice(0, 5)
    );
  }
  if (control.type === "time") return value.slice(0, 5);
  return value;
}

export function PropertyChip({
  icon,
  label,
  placeholder,
  suffix = "",
  children,
}: {
  icon?: ReactNode;
  /** Accessible name of the control; shown on hover. */
  label: string;
  /** Text when the control is empty. */
  placeholder?: string;
  /** Unit after the value, e.g. " min". */
  suffix?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLLabelElement>(null);
  const [shown, setShown] = useState("");
  // Re-read after every render: templates and resets remount the control.
  useLayoutEffect(() => {
    const next = describe(
      ref.current?.querySelector<HTMLInputElement | HTMLSelectElement>(
        "input, select",
      ) ?? null,
    );
    if (next !== shown) setShown(next);
  });
  return (
    <label
      ref={ref}
      className={"pchip" + (shown ? "" : " empty")}
      title={label}
      onChange={(event) =>
        setShown(describe(event.target as unknown as HTMLInputElement))
      }
      onInput={(event) =>
        setShown(describe(event.target as unknown as HTMLInputElement))
      }
      onClick={(event) => {
        const control = ref.current?.querySelector<
          HTMLInputElement | HTMLSelectElement
        >("input, select");
        if (!control || event.target !== control) return;
        try {
          (control as HTMLInputElement).showPicker?.();
        } catch {
          // Browsers without showPicker() keep their own behaviour.
        }
      }}
    >
      {icon && (
        <span className="pchip-icon" aria-hidden="true">
          {icon}
        </span>
      )}
      <span className="visually-hidden">{label}</span>
      {/* Drawn with CSS so the label text stays the accessible name alone. */}
      <span
        className="pchip-value"
        aria-hidden="true"
        data-value={shown ? shown + suffix : (placeholder ?? label)}
      />
      {children}
    </label>
  );
}

/** A checkbox presented as a switch, with a title and an optional hint. */
export function Switch({
  label,
  hint,
  checked,
  defaultChecked,
  name,
  onChange,
  compact = false,
}: {
  label: string;
  hint?: string;
  /** Inline variant for Composer option rows. */
  compact?: boolean;
  checked?: boolean;
  defaultChecked?: boolean;
  name?: string;
  onChange?: (checked: boolean) => void;
}) {
  return (
    <label className={compact ? "switch-chip" : "switch-row"} title={hint}>
      {compact ? (
        <span>{label}</span>
      ) : (
        <span className="switch-text">
          <span>{label}</span>
          {hint && <small>{hint}</small>}
        </span>
      )}
      <input
        type="checkbox"
        role="switch"
        name={name}
        checked={checked}
        defaultChecked={defaultChecked}
        onChange={(event) => onChange?.(event.target.checked)}
      />
    </label>
  );
}

/** A small radio group drawn as a segmented control. */
export function Segmented<T extends string>({
  label,
  name,
  value,
  options,
  onChange,
}: {
  label: string;
  name: string;
  value: T;
  options: { value: T; label: string; lang?: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="segmented">
      <legend className="visually-hidden">{label}</legend>
      {options.map((option) => (
        <label key={option.value} lang={option.lang}>
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={value === option.value}
            onChange={() => onChange(option.value)}
          />
          <span>{option.label}</span>
        </label>
      ))}
    </fieldset>
  );
}

/**
 * A search field with a leading icon. The label is the input's aria-label;
 * the placeholder says what can be searched.
 */
export function SearchField({
  label,
  className = "",
  ref,
  ...input
}: {
  label: string;
  className?: string;
  ref?: React.Ref<HTMLInputElement>;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, "type" | "className">) {
  return (
    <label className={("filter-search " + className).trim()}>
      <Search size={16} aria-hidden="true" />
      <input ref={ref} type="search" aria-label={label} {...input} />
    </label>
  );
}
