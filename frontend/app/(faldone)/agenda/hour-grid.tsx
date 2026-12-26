import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "../../text";
import { Icon } from "../icons";
import { dayNumber, fullDayLabel, timeLabel, weekdayLabel } from "../week";
import { useWorkspace } from "../workspace";
import { itemContext, itemState, itemsOn, type Item } from "./period";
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

/** The current instant, renewed every half minute. */
function useNow() {
  const [now, setNow] = useState(() => new Date().toISOString());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date().toISOString()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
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
  const now = wallTime(useNow(), zone);
  const columns = days.map((day) => {
    const all = itemsOn(items, day);
    const timed = all.flatMap((item) => {
      const segment =
        item.timed &&
        segmentOn(day, item.timed.starts_at, item.timed.ends_at, zone);
      return segment ? [{ item, segment }] : [];
    });
    return {
      day,
      whole: all.filter((item) => !item.timed),
      timed,
      places: placeSegments(timed.map(({ segment }) => segment)),
    };
  });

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
    const body = scroll.current.querySelector<HTMLElement>(".hour-body")!;
    scroll.current.scrollTop =
      Math.max(0, first - 30) * (body.offsetHeight / dayMinutes);
  }, [ready, range, first]);

  const entry = (
    item: Item,
    day: string,
    style?: React.CSSProperties,
    short = false,
  ) => (
    <button
      key={item.sheet}
      type="button"
      className="appointment"
      data-color={item.color}
      data-kind={item.kind}
      data-done={item.done || undefined}
      data-late={item.late || undefined}
      data-opens={item.sheet}
      aria-expanded={sheets.includes(item.sheet)}
      data-short={short || undefined}
      data-brief={
        (item.timed &&
          Date.parse(item.timed.ends_at) - Date.parse(item.timed.starts_at) <
            5_400_000) ||
        undefined
      }
      style={style}
      onClick={() => open(item.sheet)}
    >
      <strong>{item.title}</strong>{" "}
      {item.timed ? (
        <>
          <span>
            {timeLabel(item.timed.starts_at, zone)}
            {itemState(item) && ", " + itemState(item)}
          </span>{" "}
          <span>{item.place}</span>
          <span className="visually-hidden">
            {" "}
            {t("until {time}, {day}", {
              time: timeLabel(item.timed.ends_at, zone),
              day: fullDayLabel(day),
            })}
          </span>
        </>
      ) : (
        <span className="visually-hidden">{itemContext(item, day)}</span>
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
          <span className="hour-zone">{t("All day")}</span>
          {columns.map(({ day, whole }) => (
            <section
              key={day}
              aria-label={fullDayLabel(day)}
              data-today={day === today || undefined}
              data-selected={day === selected || undefined}
            >
              <header>
                <h2>
                  <span>{weekdayLabel(day)} </span>
                  {dayNumber(day)}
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
              {whole.map((item) => entry(item, day))}
            </section>
          ))}
        </div>
        <div className="hour-body">
          <div className="hour-names" aria-hidden="true">
            {hours.map((hour) => (
              <span key={hour} style={{ top: percent(hour * 60) }}>
                {hour > 0 && clock(hour * 60)}
              </span>
            ))}
          </div>
          {columns.map(({ day, timed, places }) => (
            <div
              key={day}
              className="hour-day"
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
                  length < 45,
                );
              })}
              {day === now.day && (
                <span className="hour-now" style={{ top: percent(now.minute) }}>
                  <span>
                    <span className="visually-hidden">{t("Now,")} </span>
                    {clock(now.minute)}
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
    </div>
  );
}
