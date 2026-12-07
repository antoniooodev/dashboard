import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { CalendarDays, Clock, Globe, Sun } from "lucide-react";
import { PropertyChip } from "./composer-ui";
import { Temporal } from "@js-temporal/polyfill";
import type { CalendarEvent } from "./model";

type Occurrence = "" | "earlier" | "later";
interface WallTime {
  local: string;
  occurrence: Occurrence;
  occurrenceZone?: string;
}

function resolveTime(value: WallTime, zone: string) {
  const plain = Temporal.PlainDateTime.from(value.local);
  const first = plain.toZonedDateTime(zone, { disambiguation: "earlier" });
  const last = plain.toZonedDateTime(zone, { disambiguation: "later" });
  if (!first.toPlainDateTime().equals(plain))
    return {
      error: "Questo orario non esiste nel fuso scelto.",
      choices: [],
      instant: "",
    };
  const choices =
    first.epochMilliseconds !== last.epochMilliseconds
      ? [first.offset, last.offset]
      : [];
  const occurrence = value.occurrenceZone === zone ? value.occurrence : "";
  if (choices.length && !occurrence)
    return {
      error: "Scegli quale occorrenza dell’orario usare.",
      choices,
      instant: "",
    };
  return {
    error: "",
    choices,
    instant: (occurrence === "later" ? last : first)
      .toInstant()
      .toString({ smallestUnit: "second" }),
  };
}
function originalTime(
  instant: string | null | undefined,
  zone: string,
  fallback: string,
): WallTime {
  if (!instant) return { local: fallback, occurrence: "" };
  const z = Temporal.Instant.from(instant).toZonedDateTimeISO(zone);
  const plain = z.toPlainDateTime();
  return {
    local: plain.toString({ smallestUnit: "second" }),
    occurrenceZone: zone,
    occurrence:
      plain.toZonedDateTime(zone, { disambiguation: "earlier" })
        .epochMilliseconds === z.epochMilliseconds
        ? "earlier"
        : "later",
  };
}
function timeField(value: WallTime, zone: string) {
  try {
    return resolveTime(value, zone);
  } catch {
    return {
      error: "Verifica data, orario e fuso IANA.",
      choices: [],
      instant: "",
    };
  }
}

export function EventScheduleFields({
  day,
  zone,
  event,
  onDirty,
  timedOnly = false,
  booking = false,
  initialStart,
  initialEnd,
  composer = false,
}: {
  /** Composer layout: chips with readable values instead of labelled fields. */
  composer?: boolean;
  day: string;
  zone: string;
  event?: Pick<
    CalendarEvent,
    "last_day" | "starts_at" | "ends_at" | "time_zone"
  >;
  timedOnly?: boolean;
  booking?: boolean;
  initialStart?: string;
  initialEnd?: string;
  onDirty?: (dirty: boolean) => void;
}) {
  const [timed, setTimed] = useState(timedOnly || Boolean(event?.starts_at));
  const [date, setDate] = useState(day);
  const originalLastDay = event && !event.starts_at ? event.last_day : day;
  const [lastDay, setLastDay] = useState(originalLastDay);
  const rangeErrorId = useId();
  const field = (label: string, control: ReactNode, icon?: ReactNode) =>
    composer ? (
      <PropertyChip label={label} icon={icon}>
        {control}
      </PropertyChip>
    ) : (
      <label>
        {label}
        {control}
      </label>
    );
  const [editedSource, setSource] = useState<string | null>(null);
  const source = editedSource ?? event?.time_zone ?? zone;
  const [start, setStart] = useState(() =>
    originalTime(event?.starts_at ?? initialStart, source, day + "T09:00"),
  );
  const [end, setEnd] = useState(() =>
    originalTime(event?.ends_at ?? initialEnd, source, day + "T10:00"),
  );
  const zones = new Set(["UTC", zone, ...Intl.supportedValuesOf("timeZone")]);
  const a = timeField(start, source),
    b = timeField(end, source);
  const invalidZone = !/^[A-Za-z][A-Za-z0-9_+/-]*$/.test(source);
  const invalidRange = Boolean(date && lastDay && lastDay < date);
  const error = timed
    ? invalidZone
      ? "Inserisci un fuso IANA, ad esempio Europe/Rome."
      : a.error ||
        b.error ||
        (b.instant <= a.instant ? "La fine deve seguire l’inizio." : "")
    : "";
  const validity = useRef<HTMLInputElement>(null);
  const dirty =
    timed !== Boolean(event?.starts_at) ||
    (timed
      ? source !== event?.time_zone ||
        !a.instant ||
        !b.instant ||
        Date.parse(a.instant) !== Date.parse(event?.starts_at ?? "") ||
        Date.parse(b.instant) !== Date.parse(event?.ends_at ?? "")
      : date !== day || lastDay !== originalLastDay);
  useEffect(() => {
    validity.current?.setCustomValidity(error);
    onDirty?.(Boolean(dirty));
  }, [error, dirty, onDirty, timed]);
  function endpoint(
    label: string,
    value: WallTime,
    setValue: (v: WallTime) => void,
    choices: string[],
  ) {
    const when = field(
      label,
      <input
        type="datetime-local"
        required
        step="1"
        min="0001-01-01T00:00"
        max="9999-12-31T23:59:59"
        value={value.local}
        onChange={(e) => setValue({ local: e.target.value, occurrence: "" })}
      />,
      <Clock />,
    );
    const occurrence =
      choices.length > 0 &&
      field(
        "Occorrenza · " + label,
        <select
          required
          value={value.occurrenceZone === source ? value.occurrence : ""}
          onChange={(e) =>
            setValue({
              ...value,
              occurrence: e.target.value as Occurrence,
              occurrenceZone: source,
            })
          }
        >
          <option value="">Scegli l’orario</option>
          <option value="earlier">Prima · UTC{choices[0]}</option>
          <option value="later">Seconda · UTC{choices[1]}</option>
        </select>,
      );
    return composer ? (
      <>
        {when}
        {occurrence}
      </>
    ) : (
      <div className="event-endpoint">
        {when}
        {occurrence}
      </div>
    );
  }
  return (
    <>
      {!timedOnly &&
        field(
          "Durata evento",
          <select
            name="kind"
            value={timed ? "timed" : "all_day"}
            onChange={(e) => setTimed(e.target.value === "timed")}
          >
            <option value="all_day">Tutto il giorno</option>
            <option value="timed">Con orario</option>
          </select>,
          <Sun />,
        )}
      {timed ? (
        <>
          <label className={composer ? "pchip pchip-text" : undefined}>
            {composer ? (
              <>
                <span className="pchip-icon" aria-hidden="true">
                  <Globe />
                </span>
                <span className="visually-hidden">Fuso di origine</span>
              </>
            ) : (
              "Fuso di origine"
            )}
            <input
              ref={validity}
              list="event-zones"
              name="time_zone"
              required
              maxLength={80}
              value={source}
              onChange={(e) => {
                setSource(e.target.value);
                setStart({ ...start, occurrence: "" });
                setEnd({ ...end, occurrence: "" });
              }}
            />
          </label>
          <datalist id="event-zones">
            {Array.from(zones, (z) => (
              <option value={z} key={z} />
            ))}
          </datalist>
          {endpoint(
            booking
              ? "Inizio prenotazione"
              : timedOnly
                ? "Inizio riunione"
                : "Inizio evento",
            start,
            setStart,
            a.choices,
          )}
          {endpoint(
            booking
              ? "Fine prenotazione"
              : timedOnly
                ? "Fine riunione"
                : "Fine evento",
            end,
            setEnd,
            b.choices,
          )}
          {error && (
            <p
              role="status"
              className={composer ? "error composer-note" : "error"}
            >
              {error}
            </p>
          )}
          <input type="hidden" name="starts_at" value={a.instant} />
          <input type="hidden" name="ends_at" value={b.instant} />
        </>
      ) : (
        <>
          {(() => {
            const first = field(
              "Data evento",
              <input
                name="event_day"
                type="date"
                required
                min="0001-01-01"
                max="9999-12-31"
                value={date}
                onChange={(e) => {
                  const nextDay = e.target.value;
                  if (nextDay) {
                    if (lastDay === date) setLastDay(nextDay);
                    setStart({ local: nextDay + "T09:00", occurrence: "" });
                    setEnd({ local: nextDay + "T10:00", occurrence: "" });
                  }
                  setDate(nextDay);
                }}
              />,
              <CalendarDays />,
            );
            const last = field(
              "Data fine evento",
              <input
                name="last_day"
                type="date"
                required
                min={date || "0001-01-01"}
                max="9999-12-31"
                value={lastDay}
                onChange={(e) => setLastDay(e.target.value)}
                aria-invalid={invalidRange || undefined}
                aria-describedby={invalidRange ? rangeErrorId : undefined}
              />,
              <CalendarDays />,
            );
            return composer ? (
              <>
                {first}
                {last}
              </>
            ) : (
              <div className="form-pair">
                {first}
                {last}
              </div>
            );
          })()}
          {invalidRange && (
            <p role="alert" id={rangeErrorId} className="error">
              La data di fine deve coincidere con la data di inizio o seguirla.
            </p>
          )}
        </>
      )}
    </>
  );
}
