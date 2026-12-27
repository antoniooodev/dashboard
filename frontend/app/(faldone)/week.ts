import { Temporal } from "@js-temporal/polyfill";
import { localEventDay, type CalendarEvent, type Task } from "../model";
import { dateFormat, t } from "../text";

const utc = (day: string) => new Date(day + "T00:00:00Z");

export function addDays(day: string, count: number) {
  const date = utc(day);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

/** Weeks start on Monday. */
export function mondayOf(day: string) {
  return addDays(day, -((utc(day).getUTCDay() + 6) % 7));
}

export function isDay(value: string | null): value is string {
  return (
    !!value &&
    /^20\d\d-\d\d-\d\d$/.test(value) &&
    !Number.isNaN(utc(value).getTime()) &&
    addDays(value, 0) === value
  );
}

const civil = (day: string, options: Intl.DateTimeFormatOptions) =>
  dateFormat({ ...options, timeZone: "UTC" }).format(utc(day));
const monthDay = (day: string) => civil(day, { day: "numeric", month: "long" });

export function weekLabel(monday: string) {
  const sunday = addDays(monday, 6);
  // formatRange adds the year and pads the day when a week crosses years.
  return monday.slice(0, 7) === sunday.slice(0, 7)
    ? dateFormat({
        day: "numeric",
        month: "long",
        timeZone: "UTC",
      }).formatRange(utc(monday), utc(sunday))
    : monthDay(monday) + " – " + monthDay(sunday);
}
export const dayMonthLabel = (day: string) =>
  civil(day, { day: "numeric", month: "short" });
export const shortDayLabel = (day: string) =>
  civil(day, { weekday: "short", day: "numeric" });
/** For a phone, where the days beside it already tell the month. */
export const weekdayNumberLabel = (day: string) =>
  civil(day, { weekday: "long", day: "numeric" });
export const fullDayLabel = (day: string) =>
  civil(day, { weekday: "long", day: "numeric", month: "long" });
/** Names today and tomorrow, and starts a sentence with a capital letter. */
export const nearDayLabel = (day: string, today: string) =>
  sentence(dayInSentence(day, today));
/** The same name after other words, with the capitals of the language. */
export function dayInSentence(day: string, today: string) {
  if (day === today) return t("today");
  if (day === addDays(today, 1)) return t("tomorrow");
  return fullDayLabel(day);
}
export const sentence = (text: string) =>
  text.slice(0, 1).toUpperCase() + text.slice(1);
export const weekdayLabel = (day: string) => civil(day, { weekday: "short" });
export const dayNumber = (day: string) => utc(day).getUTCDate();

export function timeLabel(instant: string, zone: string) {
  return dateFormat({
    hour: "2-digit",
    minute: "2-digit",
    timeZone: zone,
  }).format(new Date(instant));
}

/** Names a past day in a sentence: "mercoledì" within a week, a date before. */
export const sinceLabel = (day: string, today: string) =>
  day > addDays(today, -7)
    ? civil(day, { weekday: "long" })
    : dayMonthLabel(day);

/** First and last civil day an event covers in the reader's time zone. */
export function eventDays(
  event: Pick<
    CalendarEvent,
    "event_day" | "last_day" | "starts_at" | "ends_at"
  >,
  zone: string,
): [string, string] {
  if (!event.starts_at || !event.ends_at)
    return [event.event_day, event.last_day];
  // An event that ends at midnight does not cover the following day.
  const end = new Date(new Date(event.ends_at).getTime() - 1).toISOString();
  return [localEventDay(event.starts_at, zone), localEventDay(end, zone)];
}

/** Rejects local times that the clock change skips or repeats. */
export function instant(day: string, time: string, zone: string) {
  try {
    return Temporal.PlainDateTime.from(day + "T" + time)
      .toZonedDateTime(zone, { disambiguation: "reject" })
      .toInstant()
      .toString({ smallestUnit: "millisecond" });
  } catch {
    return null;
  }
}

export function isLate(task: Task, today: string) {
  return !task.done && task.status !== "cancelled" && task.due < today;
}

/** Sheets stay open from the right; earlier panels collapse into spines. */
export function openPanels(sheets: number, queue: boolean, wide: boolean) {
  const capacity = wide ? 2 : 1;
  const beside = queue ? 1 : 0;
  return {
    screen: sheets === 0 || sheets + beside < capacity,
    firstSheet: Math.max(0, sheets - Math.max(1, capacity - beside)),
  };
}
