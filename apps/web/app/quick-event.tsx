"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Temporal } from "@js-temporal/polyfill";

const durations = [15, 30, 45, 60, 90];

function clock(minutes: number) {
  return (
    String(Math.floor(minutes / 60)).padStart(2, "0") +
    ":" +
    String(minutes % 60).padStart(2, "0")
  );
}

/** Wall-clock time in a zone to an ISO instant; gaps resolve forward. */
function instant(day: string, minutes: number, zone: string) {
  return Temporal.PlainDate.from(day)
    .toPlainDateTime({ hour: 0, minute: 0 })
    .add({ minutes })
    .toZonedDateTime(zone, { disambiguation: "compatible" })
    .toInstant()
    .toString({ smallestUnit: "second" });
}

/**
 * Quick event composer anchored to the slot the person picked in the week
 * grid (layer 2). It creates a personal timed event; "Altre opzioni" opens
 * the full form for invitees, rooms, recurrence and visibility.
 */
export function QuickEvent({
  day,
  start,
  at,
  zone,
  busy,
  create,
  more,
  close,
}: {
  day: string;
  start: number;
  at: { x: number; y: number };
  zone: string;
  busy: boolean;
  create: (fields: object) => void;
  more: () => void;
  close: () => void;
}) {
  const panel = useRef<HTMLFormElement>(null);
  const [title, setTitle] = useState("");
  const [from, setFrom] = useState(start);
  const [length, setLength] = useState(60);
  const end = Math.min(from + length, 24 * 60);
  const label = new Intl.DateTimeFormat("it-IT", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(day + "T12:00:00Z"));
  useLayoutEffect(() => {
    const element = panel.current;
    if (!element) return;
    element.showPopover();
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    const viewW = document.documentElement.clientWidth;
    const viewH = document.documentElement.clientHeight;
    const left =
      at.x + 12 + width <= viewW - 8
        ? at.x + 12
        : Math.max(8, at.x - 12 - width);
    const top = Math.min(Math.max(8, at.y - 24), viewH - height - 8);
    element.style.left = left + "px";
    element.style.top = top + "px";
    element.querySelector<HTMLInputElement>("input")?.focus();
  }, [at]);
  useEffect(() => {
    function outside(event: PointerEvent) {
      if (!panel.current?.contains(event.target as Node)) close();
    }
    function keys(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      close();
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", keys, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", keys, true);
    };
  }, [close]);
  return (
    <form
      ref={panel}
      popover="manual"
      role="dialog"
      aria-label="Nuovo evento rapido"
      className="float-panel quick-event"
      onSubmit={(event) => {
        event.preventDefault();
        if (!title.trim() || busy) return;
        create({
          title: title.trim(),
          visibility: "personal",
          kind: "timed",
          time_zone: zone,
          starts_at: instant(day, from, zone),
          ends_at: instant(day, end, zone),
        });
      }}
    >
      <label className="quick-event-title">
        <span className="visually-hidden">Titolo del nuovo evento</span>
        <input
          value={title}
          maxLength={160}
          required
          placeholder="Aggiungi un titolo"
          onChange={(event) => setTitle(event.target.value)}
        />
      </label>
      <p className="quick-event-when">
        <span>{label}</span>
        <span className="mono">
          {clock(from)}–{clock(end)}
        </span>
      </p>
      <div className="quick-event-row">
        <label>
          Inizio
          <select
            value={from}
            onChange={(event) => setFrom(Number(event.target.value))}
          >
            {Array.from({ length: 96 }, (_, index) => index * 15).map(
              (minutes) => (
                <option key={minutes} value={minutes}>
                  {clock(minutes)}
                </option>
              ),
            )}
          </select>
        </label>
        <div role="group" aria-label="Durata" className="quick-event-durations">
          {durations.map((minutes) => (
            <button
              key={minutes}
              type="button"
              aria-pressed={length === minutes}
              onClick={() => setLength(minutes)}
            >
              {minutes < 60
                ? minutes + " min"
                : minutes === 60
                  ? "1 h"
                  : "1 h 30"}
            </button>
          ))}
        </div>
      </div>
      <p className="quick-event-note">
        Evento personale nel fuso {zone}. Invitati, sale e ripetizioni sono in
        Altre opzioni.
      </p>
      <footer>
        <button type="button" className="secondary" onClick={more}>
          Altre opzioni
        </button>
        <button className="primary" disabled={busy || !title.trim()}>
          Crea
        </button>
      </footer>
    </form>
  );
}
