import { createHash } from "node:crypto";
import ICAL from "ical.js";
import { Temporal } from "@js-temporal/polyfill";

export const feedEventLimit = 2000;
const occurrenceLimit = 5000;

export interface FeedEvent {
  id: string;
  title: string;
  description: string;
  start_day: string | null;
  end_day: string | null;
  starts_at: string | null;
  ends_at: string | null;
  time_zone: string | null;
}

const text = (value: unknown, limit: number) =>
  typeof value === "string"
    ? value
        .replaceAll("\0", "")
        .replace(/\p{Surrogate}/gu, "")
        .trim()
        .slice(0, limit)
    : "";

/** The same occurrence keeps its identifier at every reading. */
function identifier(...parts: string[]) {
  const hash = createHash("sha256").update(parts.join("\n")).digest("hex");
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    "8" + hash.slice(13, 16),
    "8" + hash.slice(17, 20),
    hash.slice(20, 32),
  ].join("-");
}

const zoneName = (id: string | undefined) => {
  try {
    return id && Temporal.Now.zonedDateTimeISO(id).timeZoneId;
  } catch {
    return undefined;
  }
};

/**
 * Events of a calendar file between two days. Unlike an import by hand, one
 * event that cannot be read leaves the others in place.
 */
export function feedEvents(
  source: string,
  feed: string,
  from: string,
  through: string,
  zone: string,
): FeedEvent[] {
  const calendar = new ICAL.Component(ICAL.parse(source));
  if (calendar.name !== "vcalendar")
    throw new RangeError("Expected a calendar");
  for (const component of calendar.getAllSubcomponents("vtimezone"))
    ICAL.TimezoneService.register(component);

  const instant = (time: ICAL.Time) => {
    // Times without a zone are local to the reader. Known names follow the
    // zone database, and the others the rules written in the file.
    const name =
      time.zone === ICAL.Timezone.utcTimezone
        ? "UTC"
        : time.zone === ICAL.Timezone.localTimezone || !time.zone
          ? zone
          : zoneName(time.zone.tzid);
    return name
      ? Temporal.PlainDateTime.from(time.toString().replace(/Z$/, ""))
          .toZonedDateTime(name)
          .toInstant()
          .toString({ smallestUnit: "second" })
      : new Date(time.toUnixTime() * 1000).toISOString().slice(0, 19) + "Z";
  };
  const first = Date.parse(from + "T00:00:00Z") - 86400000;
  const last = Date.parse(through + "T23:59:59Z") + 86400000;
  const found: FeedEvent[] = [];

  function add(
    event: ICAL.Event,
    start: ICAL.Time,
    end: ICAL.Time,
    key: string,
  ) {
    if (
      event.component.getFirstPropertyValue("status") === "CANCELLED" ||
      found.length >= feedEventLimit
    )
      return;
    const common = {
      id: identifier(feed, event.uid ?? "", key),
      title: text(event.summary, 300),
      description: [text(event.location, 300), text(event.description, 1500)]
        .filter(Boolean)
        .join("\n\n"),
    };
    if (start.isDate) {
      const day = start.toString();
      const exclusive = end.compare(start) > 0 ? end.clone() : start.clone();
      if (end.compare(start) > 0) exclusive.adjust(-1, 0, 0, 0);
      const lastDay = exclusive.toString().slice(0, 10);
      if (lastDay < from || day > through) return;
      found.push({
        ...common,
        start_day: day,
        end_day: lastDay,
        starts_at: null,
        ends_at: null,
        time_zone: null,
      });
      return;
    }
    const starts = instant(start);
    let ends = instant(end);
    // Reminders without a length still need room in the hour grid.
    if (ends <= starts)
      ends =
        new Date(Date.parse(starts) + 1800000).toISOString().slice(0, 19) + "Z";
    if (Date.parse(ends) < first || Date.parse(starts) > last) return;
    found.push({
      ...common,
      start_day: null,
      end_day: null,
      starts_at: starts,
      ends_at: ends,
      time_zone: zoneName(start.zone?.tzid) ?? zone,
    });
  }

  const components = calendar.getAllSubcomponents("vevent");
  const exceptions = new Map<string, ICAL.Component[]>();
  for (const component of components)
    if (component.hasProperty("recurrence-id")) {
      const uid = String(component.getFirstPropertyValue("uid"));
      exceptions.set(uid, [...(exceptions.get(uid) ?? []), component]);
    }
  for (const component of components) {
    if (component.hasProperty("recurrence-id")) continue;
    try {
      const event = new ICAL.Event(component, {
        exceptions: exceptions.get(
          String(component.getFirstPropertyValue("uid")),
        ),
        strictExceptions: false,
      });
      exceptions.delete(event.uid);
      if (!event.isRecurring()) {
        add(event, event.startDate, event.endDate, "");
        continue;
      }
      const occurrences = event.iterator();
      for (let count = 0; count < occurrenceLimit; count++) {
        const next = occurrences.next();
        if (!next) break;
        const start = next.toUnixTime() * 1000;
        if (start > last) break;
        if (start < first - 40 * 86400000) continue;
        const { item, startDate, endDate } = event.getOccurrenceDetails(next);
        add(item, startDate, endDate, next.toString());
      }
    } catch {
      // The other events are still worth showing.
    }
  }
  // Single dates of a series whose rule is not in the file.
  for (const list of exceptions.values())
    for (const component of list)
      try {
        const event = new ICAL.Event(component);
        add(event, event.startDate, event.endDate, String(event.recurrenceId));
      } catch {
        // As above.
      }
  return found;
}
