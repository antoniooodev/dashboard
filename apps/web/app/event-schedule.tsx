import { useEffect, useRef, useState } from "react";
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
}: {
  day: string;
  zone: string;
  event?: CalendarEvent;
  onDirty?: (dirty: boolean) => void;
}) {
  const [timed, setTimed] = useState(Boolean(event?.starts_at));
  const [date, setDate] = useState(day);
  const [editedSource, setSource] = useState<string | null>(null);
  const source = editedSource ?? event?.time_zone ?? zone;
  const [start, setStart] = useState(() =>
    originalTime(event?.starts_at, source, day + "T09:00"),
  );
  const [end, setEnd] = useState(() =>
    originalTime(event?.ends_at, source, day + "T10:00"),
  );
  const zones = new Set(["UTC", zone, ...Intl.supportedValuesOf("timeZone")]);
  const a = timeField(start, source),
    b = timeField(end, source);
  const invalidZone = !/^[A-Za-z][A-Za-z0-9_+/-]*$/.test(source);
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
      : date !== day);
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
    return (
      <div>
        <label>
          {label}
          <input
            type="datetime-local"
            required
            step="1"
            min="0001-01-01T00:00"
            max="9999-12-31T23:59:59"
            value={value.local}
            onChange={(e) =>
              setValue({ local: e.target.value, occurrence: "" })
            }
          />
        </label>
        {choices.length > 0 && (
          <label>
            Occorrenza · {label}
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
            </select>
          </label>
        )}
      </div>
    );
  }
  return (
    <>
      <label>
        Durata evento
        <select
          name="kind"
          value={timed ? "timed" : "all_day"}
          onChange={(e) => setTimed(e.target.value === "timed")}
        >
          <option value="all_day">Tutto il giorno</option>
          <option value="timed">Con orario</option>
        </select>
      </label>
      {timed ? (
        <>
          <label>
            Fuso di origine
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
          {endpoint("Inizio evento", start, setStart, a.choices)}
          {endpoint("Fine evento", end, setEnd, b.choices)}
          {error && (
            <p role="status" className="error">
              {error}
            </p>
          )}
          <input type="hidden" name="starts_at" value={a.instant} />
          <input type="hidden" name="ends_at" value={b.instant} />
        </>
      ) : (
        <label>
          Data evento
          <input
            name="event_day"
            type="date"
            required
            min="0001-01-01"
            max="9999-12-31"
            value={date}
            onChange={(e) => {
              setDate(e.target.value);
              if (!timed && e.target.value) {
                setStart({ local: e.target.value + "T09:00", occurrence: "" });
                setEnd({ local: e.target.value + "T10:00", occurrence: "" });
              }
            }}
          />
        </label>
      )}
    </>
  );
}
