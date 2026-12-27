import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { request } from "../../model";
import { msg, t } from "../../text";
import { Icon } from "../icons";
import {
  addDays,
  dayNumber,
  fullDayLabel,
  instant,
  timeLabel,
  weekdayLabel,
} from "../week";
import { useAction, useWorkspace } from "../workspace";
import { Bar, MoreEntries } from "./bar";
import { itemState, itemsOn, placeSpans, type Item } from "./period";
import { RoomRows } from "./rooms";
import {
  clock,
  dayMinutes,
  pickedTime,
  placeSegments,
  segmentOn,
  wallTime,
} from "./time-grid";

const hours = Array.from({ length: 24 }, (_, hour) => hour);
const percent = (minutes: number) => (minutes / dayMinutes) * 100 + "%";
const step = 15;
/** Lines above the hours before the rest waits behind a button. */
const wholeLines = 4;
const noteTime = 10_000;

/** The current instant, renewed every half minute. */
function useNow() {
  const [now, setNow] = useState(() => new Date().toISOString());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date().toISOString()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

interface Hours {
  starts_at: string;
  ends_at: string;
}
/** Instants of a stretch of one day, unless the clocks change inside it. */
function hoursOf(day: string, start: number, end: number, zone: string) {
  const starts_at = instant(day, clock(start), zone);
  const ends_at =
    end === dayMinutes
      ? instant(addDays(day, 1), "00:00", zone)
      : instant(day, clock(end), zone);
  return starts_at && ends_at ? { starts_at, ends_at } : null;
}

/**
 * Saves new hours at once on screen, then on the service. The last change can
 * be taken back for a moment.
 */
function useMoves(items: Item[]) {
  const { id, events, zone, refresh } = useWorkspace();
  const [moved, setMoved] = useState<{
    items: Item[];
    hours: Map<string, Hours>;
  }>({ items, hours: new Map() });
  const [note, setNote] = useState<{ text: string; undo?: () => void } | null>(
    null,
  );
  const { run, problem } = useAction(refresh);
  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => setNote(null), noteTime);
    return () => clearTimeout(timer);
  }, [note]);
  const eventOf = (sheet: string) => {
    const event = events.find((entry) => "event:" + entry.id === sheet);
    return event?.can_edit && event.starts_at && !event.cancelled
      ? event
      : undefined;
  };
  async function move(sheet: string, hours: Hours, version?: number) {
    const event = eventOf(sheet);
    if (!event) return;
    const before = { starts_at: event.starts_at!, ends_at: event.ends_at! };
    setNote(null);
    setMoved({ items, hours: new Map([[sheet, hours]]) });
    const saved = await run(
      () =>
        request<{ version: number }>(
          `workspaces/${id}/calendar/events/${event.id}`,
          {
            method: "PUT",
            body: JSON.stringify({
              version: version ?? event.event_version,
              title: event.title,
              description: event.description,
              kind: "timed",
              ...hours,
              time_zone: event.time_zone,
            }),
          },
        ),
      { 409: msg("The event changed meanwhile. Look at it, then move it.") },
    );
    if (!saved) return setMoved({ items, hours: new Map() });
    const day = wallTime(hours.starts_at, zone).day;
    setNote({
      text: t("{event}: {day}, {time}", {
        event: event.title,
        day: fullDayLabel(day),
        time:
          timeLabel(hours.starts_at, zone) +
          "–" +
          timeLabel(hours.ends_at, zone),
      }),
      undo:
        version === undefined
          ? () => void move(sheet, before, saved.value.version)
          : undefined,
    });
  }
  // Fresh data from the service takes the place of what was moved here.
  const hours = moved.items === items ? moved.hours : null;
  const shown = hours?.size
    ? items.map((item) => {
        const next = hours.get(item.sheet);
        if (!next) return item;
        const { day } = wallTime(next.starts_at, zone);
        return { ...item, timed: next, from: day, through: day };
      })
    : items;
  return {
    shown,
    movable: (sheet: string) => eventOf(sheet) !== undefined,
    move,
    note,
    problem,
  };
}

interface Drag {
  kind: "new" | "move" | "size";
  item?: Item;
  day: string;
  start: number;
  end: number;
  /** Minutes between the pointer and the start of what moves. */
  grab: number;
  x: number;
  y: number;
  active: boolean;
}

export function HourGrid({
  days,
  items,
  sheets,
  selected,
  ready,
}: {
  days: string[];
  items: Item[];
  sheets: string[];
  /** Day shown on phones, where the week lists one day at a time. */
  selected: string;
  /** The first scroll waits for the appointments. */
  ready: boolean;
}) {
  const { overview, zone, today, open } = useWorkspace();
  const canAdd = overview.modules.calendar;
  const scroll = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const now = wallTime(useNow(), zone);
  const { shown, movable, move, note, problem } = useMoves(items);
  const [allWhole, setAllWhole] = useState(false);
  const columns = days.map((day) => {
    const timed = itemsOn(shown, day).flatMap((item) => {
      const segment =
        item.timed &&
        segmentOn(day, item.timed.starts_at, item.timed.ends_at, zone);
      return segment ? [{ item, segment }] : [];
    });
    return {
      day,
      timed,
      places: placeSegments(timed.map(({ segment }) => segment)),
    };
  });
  const whole = placeSpans(
    shown.filter((item) => !item.timed),
    days,
  );
  const lanes = Math.max(0, ...whole.map(({ lane }) => lane + 1));
  const cut = !allWhole && lanes > wholeLines;
  const lines = cut ? wholeLines - 1 : lanes;

  // Start from the working day, or from an earlier appointment.
  const first = Math.min(
    8 * 60,
    ...columns.flatMap(({ timed }) =>
      timed.map(({ segment }) => segment.start),
    ),
  );
  const range = days.join();
  const placed = useRef("");
  useLayoutEffect(() => {
    if (!ready || placed.current === range || !scroll.current) return;
    placed.current = range;
    scroll.current.scrollTop =
      Math.max(0, first - 30) * (body.current!.offsetHeight / dayMinutes);
  }, [ready, range, first]);

  const drag = useRef<Drag | null>(null);
  const [ghost, setGhost] = useState<Drag | null>(null);
  /** A drag ends with a click on what is under the pointer. */
  const swallow = useRef(false);
  const place = useCallback((x: number, y: number) => {
    const columns = [
      ...body.current!.querySelectorAll<HTMLElement>(".hour-day"),
    ];
    const column =
      columns.find((entry) => x < entry.getBoundingClientRect().right) ??
      columns.at(-1)!;
    const box = column.getBoundingClientRect();
    return {
      day: column.dataset.day!,
      minute: Math.min(
        dayMinutes,
        Math.max(0, ((y - box.top) / box.height) * dayMinutes),
      ),
    };
  }, []);
  function begin(event: React.PointerEvent<HTMLElement>) {
    swallow.current = false;
    // Fingers scroll the hours. A touch opens the form at that hour.
    if (event.button || event.pointerType === "touch") return;
    const target = event.target as HTMLElement;
    const sheet = target.closest<HTMLElement>("[data-opens]")?.dataset.opens;
    const { day, minute } = place(event.clientX, event.clientY);
    const common = { x: event.clientX, y: event.clientY, active: false };
    if (!sheet) {
      if (!canAdd || !target.classList.contains("hour-day")) return;
      const start = Math.floor(minute / step) * step;
      drag.current = {
        kind: "new",
        day,
        start,
        end: start + step,
        grab: start,
        ...common,
      };
    } else {
      const found = columns
        .find((column) => column.day === day)
        ?.timed.find(({ item }) => item.sheet === sheet);
      // What crosses midnight changes in its form.
      if (!found || !movable(sheet) || found.item.from !== found.item.through)
        return;
      drag.current = {
        kind: target.classList.contains("hour-size") ? "size" : "move",
        item: found.item,
        day,
        ...found.segment,
        grab: minute - found.segment.start,
        ...common,
      };
    }
  }
  function follow(event: React.PointerEvent<HTMLElement>) {
    const from = drag.current;
    if (!from) return;
    if (
      !from.active &&
      Math.hypot(event.clientX - from.x, event.clientY - from.y) < 5
    )
      return;
    // Capturing at the press would take the plain click from the entry.
    if (!from.active) event.currentTarget.setPointerCapture(event.pointerId);
    from.active = true;
    const frame = scroll.current!.getBoundingClientRect();
    if (event.clientY > frame.bottom - 30) scroll.current!.scrollTop += 14;
    else if (event.clientY < frame.top + 90) scroll.current!.scrollTop -= 14;
    const { day, minute } = place(event.clientX, event.clientY);
    const near = Math.round(minute / step) * step;
    if (from.kind === "move") {
      const length = from.end - from.start;
      const start = Math.min(
        dayMinutes - length,
        Math.max(0, Math.round((minute - from.grab) / step) * step),
      );
      drag.current = { ...from, day, start, end: start + length };
    } else if (from.kind === "size")
      drag.current = { ...from, end: Math.max(from.start + step, near) };
    else {
      const start = Math.min(from.grab, near);
      drag.current = {
        ...from,
        start,
        end: Math.max(start + step, from.grab, near),
      };
    }
    setGhost(drag.current);
  }
  function finish() {
    const done = drag.current;
    drag.current = null;
    setGhost(null);
    if (!done?.active) return;
    swallow.current = true;
    if (!done.item)
      return open(
        `appointment:${done.day}/${clock(done.start)}-${clock(done.end % dayMinutes)}`,
      );
    const next = hoursOf(done.day, done.start, done.end, zone);
    if (next && next.starts_at + next.ends_at !== hoursKey(done.item))
      void move(done.item.sheet, next);
  }
  const dragging = ghost !== null;
  useEffect(() => {
    if (!dragging) return;
    // Escape leaves everything where it was, and closes nothing else.
    function cancel(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      drag.current = null;
      swallow.current = true;
      setGhost(null);
    }
    window.addEventListener("keydown", cancel, true);
    return () => window.removeEventListener("keydown", cancel, true);
  }, [dragging]);

  const entry = (
    item: Item,
    day: string,
    style: React.CSSProperties,
    length: number,
  ) => (
    <button
      key={item.sheet}
      type="button"
      className="appointment"
      data-color={item.color}
      data-kind={item.kind}
      data-opens={item.sheet}
      data-moving={ghost?.item?.sheet === item.sheet || undefined}
      aria-expanded={sheets.includes(item.sheet)}
      data-short={length < 45 || undefined}
      data-brief={length < 90 || undefined}
      style={style}
      onClick={() => open(item.sheet)}
    >
      <strong>{item.title}</strong>{" "}
      <span>
        {timeLabel(item.timed!.starts_at, zone)}
        {itemState(item) && ", " + itemState(item)}
      </span>{" "}
      <span>{item.place}</span>
      <span className="visually-hidden">
        {" "}
        {t("until {time}, {day}", {
          time: timeLabel(item.timed!.ends_at, zone),
          day: fullDayLabel(day),
        })}
      </span>
      {movable(item.sheet) && item.from === item.through && (
        <span className="hour-size" aria-hidden="true" />
      )}
    </button>
  );
  return (
    <div className="hour-scroll" ref={scroll}>
      <div
        className="hour-grid"
        style={
          {
            "--days": days.length,
            // Phones scroll the whole page, so empty early hours stay away.
            "--early": Math.max(0, Math.min(420, first - (first % 60) - 60)),
          } as React.CSSProperties
        }
      >
        <div className="hour-head">
          <span />
          {days.map((day) => (
            <header
              key={day}
              data-today={day === today || undefined}
              data-selected={day === selected || undefined}
            >
              <h2>
                <span>{weekdayLabel(day)} </span>
                <span className="day-disc">{dayNumber(day)}</span>
                {day === today && (
                  <span className="visually-hidden">{t(", today")}</span>
                )}
              </h2>
              {canAdd && (
                <button
                  type="button"
                  className="add"
                  data-opens={"appointment:" + day}
                  aria-label={t("Add an event, {day}", {
                    day: fullDayLabel(day),
                  })}
                  onClick={() => open("appointment:" + day)}
                >
                  <Icon name="plus" size={16} />
                </button>
              )}
            </header>
          ))}
          {whole.length > 0 && (
            <>
              <span className="hour-zone">
                {t("All day")}
                {lanes > wholeLines && (
                  <button
                    type="button"
                    aria-expanded={allWhole}
                    aria-label={t("Show all")}
                    onClick={() => setAllWhole(!allWhole)}
                  >
                    <Icon name="chevronDown" size={16} />
                  </button>
                )}
              </span>
              <div className="bars">
                {whole
                  .filter(({ lane }) => lane < lines)
                  .map((span) => (
                    <Bar key={span.item.sheet} {...{ span, sheets }} />
                  ))}
                {cut &&
                  days.map((day, column) => {
                    const count = whole.filter(
                      ({ lane, from, to }) =>
                        lane >= lines && from <= column && to >= column,
                    ).length;
                    return (
                      count > 0 && (
                        <MoreEntries
                          key={day}
                          {...{ day, count, column }}
                          row={lines + 1}
                          show={() => setAllWhole(true)}
                        />
                      )
                    );
                  })}
              </div>
              {/* Phones show one day, so its entries stand in a list. */}
              <div className="bars-day">
                {placeSpans(
                  shown.filter((item) => !item.timed),
                  [selected],
                ).map((span) => (
                  <Bar key={span.item.sheet} {...{ span, sheets }} />
                ))}
              </div>
            </>
          )}
        </div>
        <div
          ref={body}
          className="hour-body"
          data-dragging={ghost?.kind}
          onPointerDown={begin}
          onPointerMove={follow}
          onPointerUp={finish}
          onPointerCancel={() => {
            drag.current = null;
            setGhost(null);
          }}
          onClickCapture={(event) => {
            if (!swallow.current) return;
            swallow.current = false;
            event.stopPropagation();
            event.preventDefault();
          }}
        >
          <div className="hour-names" aria-hidden="true">
            {hours.map((hour) => (
              <span
                key={hour}
                data-hidden={
                  (days.includes(now.day) &&
                    Math.abs(hour * 60 - now.minute) < 18) ||
                  undefined
                }
                style={{ top: percent(hour * 60) }}
              >
                {hour > 0 && clock(hour * 60)}
              </span>
            ))}
            {days.includes(now.day) && (
              <b style={{ top: percent(now.minute) }}>{clock(now.minute)}</b>
            )}
          </div>
          {columns.map(({ day, timed, places }) => (
            <div
              key={day}
              className="hour-day"
              data-day={day}
              data-selected={day === selected || undefined}
              // Keyboards use the button beside the day.
              onClick={(event) => {
                if (!canAdd || event.target !== event.currentTarget) return;
                const box = event.currentTarget.getBoundingClientRect();
                const time = pickedTime((event.clientY - box.top) / box.height);
                open(`appointment:${day}/${time}`);
              }}
            >
              {timed.map(({ item, segment }, index) => {
                const { column, columns: count } = places[index];
                const length = segment.end - segment.start;
                return entry(
                  item,
                  day,
                  {
                    top: percent(segment.start),
                    height: percent(length),
                    left: (column / count) * 100 + "%",
                    width: 100 / count + "%",
                  },
                  length,
                );
              })}
              {ghost?.day === day && (
                <div
                  className="hour-ghost"
                  data-color={ghost.item?.color ?? "none"}
                  aria-hidden="true"
                  style={{
                    top: percent(ghost.start),
                    height: percent(ghost.end - ghost.start),
                  }}
                >
                  <strong>{ghost.item?.title ?? t("New event")}</strong>
                  <span>
                    {clock(ghost.start)}–{clock(ghost.end % dayMinutes)}
                  </span>
                </div>
              )}
              {day === now.day && (
                <span className="hour-now" style={{ top: percent(now.minute) }}>
                  <span className="visually-hidden">
                    {t("Now,")} {clock(now.minute)}
                  </span>
                </span>
              )}
            </div>
          ))}
        </div>
        {overview.modules.calendar && (
          <RoomRows days={days} selected={selected} />
        )}
      </div>
      {(note || problem) && (
        <p className="undo-note" role={problem ? "alert" : "status"}>
          <span>{problem || note?.text}</span>
          {!problem && note?.undo && (
            <button type="button" className="link" onClick={note.undo}>
              {t("Undo")}
            </button>
          )}
        </p>
      )}
    </div>
  );
}

const hoursKey = ({ timed }: Item) => {
  const iso = (value: string) => new Date(value).toISOString();
  return timed ? iso(timed.starts_at) + iso(timed.ends_at) : "";
};
