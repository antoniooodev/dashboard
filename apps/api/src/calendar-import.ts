import { BadRequestException } from "@nestjs/common";
import { Temporal } from "@js-temporal/polyfill";
import ICAL from "ical.js";

type ImportInstance = {
  title: string;
  description: string;
  originalDay?: string;
  position?: string;
  schedule:
    | { kind: "all_day"; event_day: string; last_day: string }
    | { kind: "timed"; starts_at: string; ends_at: string; time_zone: string };
};
type ImportGroup = { uid: string; instances: ImportInstance[] };
type ImportSchedule = ImportInstance["schedule"];
export type OpenSeriesWindow = { from: string; through: string };

function importedZone(property: ICAL.Property, utc: boolean, fallback: string) {
  const zone = property.getParameter("tzid");
  if (utc && zone !== undefined) throw new RangeError();
  if (utc) return "UTC";
  if (zone === undefined) return fallback;
  if (typeof zone !== "string" || !/^[A-Za-z][A-Za-z0-9_+/-]{0,79}$/.test(zone))
    throw new RangeError();
  return zone;
}

function zoned(time: string, zone: string) {
  const local = Temporal.PlainDateTime.from(time.replace(/Z$/, ""));
  const value = local.toZonedDateTime(zone, { disambiguation: "earlier" });
  if (!value.toPlainDateTime().equals(local)) throw new RangeError();
  return value;
}

function dateValue(property: ICAL.Property, position = 3) {
  // Validate the jCal value before ICAL.Time normalizes out-of-range fields.
  const value: unknown = property.toJSON()[position];
  const format =
    property.type === "date"
      ? /^(?!0000)\d{4}-\d{2}-\d{2}$/
      : /^(?!0000)\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\dZ?$/;
  if (typeof value !== "string" || !format.test(value)) throw new RangeError();
  return value;
}

function importedSchedule(
  event: ICAL.Component,
  fallback: string,
): ImportSchedule {
  const startProperty = event.getFirstProperty("dtstart");
  const endProperty = event.getFirstProperty("dtend");
  const duration = event.getFirstPropertyValue("duration");
  if (
    !startProperty ||
    (startProperty.type !== "date" && startProperty.type !== "date-time") ||
    (endProperty && endProperty.type !== startProperty.type) ||
    (duration !== null &&
      (!(duration instanceof ICAL.Duration) ||
        duration.toSeconds() <= 0 ||
        endProperty))
  )
    throw new RangeError();
  const days =
    duration instanceof ICAL.Duration ? duration.weeks * 7 + duration.days : 0;
  const start = dateValue(startProperty);
  const end = endProperty ? dateValue(endProperty) : null;
  if (startProperty.type === "date") {
    const first = Temporal.PlainDate.from(start);
    if (
      duration instanceof ICAL.Duration &&
      duration.toSeconds() !== days * 86400
    )
      throw new RangeError();
    const exclusive = end
      ? Temporal.PlainDate.from(end)
      : first.add({ days: days || 1 });
    const last = exclusive.subtract({ days: 1 });
    return {
      kind: "all_day",
      event_day: first.toString(),
      last_day: last.toString(),
    };
  }
  const zone = importedZone(startProperty, start.endsWith("Z"), fallback);
  const first = zoned(start, zone);
  const last =
    end && endProperty
      ? zoned(end, importedZone(endProperty, end.endsWith("Z"), fallback))
      : first.add({
          days,
          hours: duration instanceof ICAL.Duration ? duration.hours : 0,
          minutes: duration instanceof ICAL.Duration ? duration.minutes : 0,
          seconds: duration instanceof ICAL.Duration ? duration.seconds : 0,
        });
  return {
    kind: "timed",
    starts_at: first.toInstant().toString({ smallestUnit: "second" }),
    ends_at: last.toInstant().toString({ smallestUnit: "second" }),
    time_zone: zone,
  };
}

function cancelled(event: ICAL.Component) {
  return event.getFirstPropertyValue("status") === "CANCELLED";
}

function importContent(
  event: ICAL.Component,
  fallback?: Pick<ImportInstance, "title" | "description">,
) {
  const title = event.getFirstPropertyValue("summary") ?? fallback?.title;
  const description =
    event.getFirstPropertyValue("description") ?? fallback?.description ?? "";
  if (typeof title !== "string" || typeof description !== "string")
    throw new RangeError();
  return { title, description };
}

function importLocation(value: string, zone: string | null) {
  if (zone === null) return Temporal.PlainDate.from(value).toString();
  return zoned(value, zone).toInstant().toString({ smallestUnit: "second" });
}

function dateLocations(
  property: ICAL.Property,
  timed: boolean,
  fallback: string,
) {
  if (property.type !== (timed ? "date-time" : "date")) throw new RangeError();
  const size = property.toJSON().length;
  return Array.from({ length: size - 3 }, (_, index) => {
    const value = dateValue(property, index + 3);
    return importLocation(
      value,
      timed ? importedZone(property, value.endsWith("Z"), fallback) : null,
    );
  });
}

function recurrenceLocations(
  event: ICAL.Component,
  schedule: ImportSchedule,
  fallback: string,
  window: OpenSeriesWindow | undefined,
  earlierExceptions: Set<string>,
) {
  const timed = schedule.kind === "timed";
  const points = new Set([timed ? schedule.starts_at : schedule.event_day]);
  const rule = event.getFirstPropertyValue("rrule");
  if (event.getAllProperties("rrule").length > 1 || event.hasProperty("exrule"))
    throw new RangeError();
  if (rule !== null) {
    if (
      !(rule instanceof ICAL.Recur) ||
      !["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(rule.freq || "") ||
      !Number.isInteger(rule.interval) ||
      rule.interval < 1 ||
      rule.interval > 30 ||
      (!rule.count && !rule.until && !window) ||
      (rule.count != null &&
        (!Number.isInteger(rule.count) ||
          rule.count < 1 ||
          rule.count > 100 ||
          rule.until))
    )
      throw new BadRequestException(
        "ICS recurrence needs a finite end or an explicit import window",
      );
    if (
      Object.values(rule.parts).reduce(
        (size, values) => size + values.length,
        0,
      ) > 400 ||
      ["BYHOUR", "BYMINUTE", "BYSECOND"].reduce(
        (combinations, part) =>
          combinations * Math.max(1, rule.getComponent(part).length),
        1,
      ) > 100
    )
      throw new BadRequestException("ICS recurrence is too complex to import");
    const anchor = event.getFirstPropertyValue("dtstart");
    if (!(anchor instanceof ICAL.Time)) throw new RangeError();
    const until = rule.until;
    if (until && until.isDate === timed) throw new RangeError();
    const rawLimit = until?.toString();
    const limit = rawLimit
      ? importLocation(
          rawLimit,
          timed ? (rawLimit.endsWith("Z") ? "UTC" : schedule.time_zone) : null,
        )
      : null;
    const count = rule.count;
    const localRule = rule.clone();
    localRule.count = null;
    localRule.until = null;
    const localAnchor = anchor.clone();
    localAnchor.zone = ICAL.Timezone.localTimezone;
    const iterator = localRule.iterator(localAnchor);
    let accepted = 0;
    let complete = false;
    for (let attempt = 0; attempt < (window ? 20000 : 512); attempt++) {
      const current = iterator.next();
      if (!current) break;
      if (current.year > 9999 && window) {
        complete = true;
        break;
      }
      if (current.year < 1 || current.year > 9999) throw new RangeError();
      const local = current.toString();
      if (window) {
        const day = local.slice(0, 10);
        if (day > window.through) {
          complete = true;
          break;
        }
        if (day < window.from && !earlierExceptions.has(day)) continue;
      }
      let point: string;
      if (timed) {
        const time = Temporal.PlainDateTime.from(local);
        const resolved = time.toZonedDateTime(schedule.time_zone, {
          disambiguation: "earlier",
        });
        if (!resolved.toPlainDateTime().equals(time)) continue;
        point = resolved.toInstant().toString({ smallestUnit: "second" });
      } else {
        point = Temporal.PlainDate.from(local).toString();
      }
      if (limit && point > limit) {
        complete = true;
        break;
      }
      points.add(point);
      if (!window && points.size > 100) break;
      if (window && points.size > 512)
        throw new BadRequestException(
          "ICS import window contains too many occurrences",
        );
      if (++accepted === count) {
        complete = true;
        break;
      }
    }
    if (!complete)
      throw new BadRequestException(
        "ICS recurrence expands beyond 100 supported occurrences",
      );
  }
  for (const property of event.getAllProperties("rdate"))
    for (const point of dateLocations(property, timed, fallback))
      points.add(point);
  const excluded = new Set(
    event
      .getAllProperties("exdate")
      .flatMap((property) => dateLocations(property, timed, fallback)),
  );
  return { points: [...points].sort(), excluded };
}

function originalCivilDay(schedule: ImportSchedule, position: string) {
  return schedule.kind === "timed"
    ? Temporal.Instant.from(position)
        .toZonedDateTimeISO(schedule.time_zone)
        .toPlainDate()
        .toString()
    : position;
}

function occurrenceSchedule(
  schedule: ImportSchedule,
  position: string,
  duration: unknown,
): ImportSchedule {
  if (schedule.kind === "all_day") {
    const days = Temporal.PlainDate.from(schedule.event_day).until(
      schedule.last_day,
    ).days;
    return {
      ...schedule,
      event_day: position,
      last_day: Temporal.PlainDate.from(position).add({ days }).toString(),
    };
  }
  const start = Temporal.Instant.from(position);
  const end =
    duration instanceof ICAL.Duration
      ? start
          .toZonedDateTimeISO(schedule.time_zone)
          .add({
            days: duration.weeks * 7 + duration.days,
            hours: duration.hours,
            minutes: duration.minutes,
            seconds: duration.seconds,
          })
          .toInstant()
      : start.add({
          milliseconds:
            Temporal.Instant.from(schedule.ends_at).epochMilliseconds -
            Temporal.Instant.from(schedule.starts_at).epochMilliseconds,
        });
  return {
    ...schedule,
    starts_at: position,
    ends_at: end.toString({ smallestUnit: "second" }),
  };
}

function rangeSchedule(
  original: ImportSchedule,
  position: string,
  anchor: string,
  exception: ImportSchedule,
  duration: unknown,
): ImportSchedule {
  if (original.kind === "all_day" && exception.kind === "all_day") {
    const shift = Temporal.PlainDate.from(anchor).until(exception.event_day);
    const start = Temporal.PlainDate.from(position).add(shift);
    return occurrenceSchedule(exception, start.toString(), duration);
  }
  if (original.kind !== "timed" || exception.kind !== "timed")
    throw new RangeError();
  const localStart = (value: string) =>
    Temporal.Instant.from(value)
      .toZonedDateTimeISO(original.time_zone)
      .toPlainDateTime();
  const shift = localStart(anchor).until(localStart(exception.starts_at));
  const start = localStart(position)
    .add(shift)
    .toZonedDateTime(original.time_zone)
    .toInstant()
    .toString({ smallestUnit: "second" });
  return occurrenceSchedule(exception, start, duration);
}

function importGroup(
  uid: string,
  events: ICAL.Component[],
  fallback: string,
  openSeries: OpenSeriesWindow | undefined,
): ImportGroup {
  const masters = events.filter((event) => !event.hasProperty("recurrence-id"));
  if (masters.length !== 1) throw new RangeError();
  const master = masters[0];
  if (cancelled(master)) return { uid, instances: [] };
  const content = importContent(master);
  const schedule = importedSchedule(master, fallback);
  if (
    !["rrule", "rdate", "exrule", "exdate"].some((key) =>
      master.hasProperty(key),
    )
  ) {
    if (events.length !== 1) throw new RangeError();
    return { uid, instances: [{ ...content, schedule }] };
  }
  const timed = schedule.kind === "timed";
  const rule = master.getFirstPropertyValue("rrule");
  const window =
    rule instanceof ICAL.Recur && !rule.count && !rule.until
      ? openSeries
      : undefined;
  const overrides = new Map<
    string,
    { event: ICAL.Component; affectsFuture: boolean }
  >();
  for (const event of events) {
    if (event === master) continue;
    const property = event.getFirstProperty("recurrence-id");
    if (!property || event.getAllProperties("recurrence-id").length !== 1)
      throw new RangeError();
    const range = property.getParameter("range");
    const affectsFuture =
      typeof range === "string" && range.toUpperCase() === "THISANDFUTURE";
    if (range !== undefined && !affectsFuture) throw new RangeError();
    const [key] = dateLocations(property, timed, fallback);
    if (!key || overrides.has(key)) throw new RangeError();
    overrides.set(key, { event, affectsFuture });
  }
  const earlierExceptions = new Set(
    window
      ? [...overrides.keys()]
          .map((key) => originalCivilDay(schedule, key))
          .filter((day) => day < window.from)
      : [],
  );
  const { points, excluded } = recurrenceLocations(
    master,
    schedule,
    fallback,
    window,
    earlierExceptions,
  );
  const instances: ImportInstance[] = [];
  let activeRange: {
    anchor: string;
    schedule: ImportSchedule | null;
    content: ReturnType<typeof importContent>;
    duration: unknown;
  } | null = null;
  for (const position of points) {
    const override = overrides.get(position);
    if (override?.affectsFuture) {
      const event = override.event;
      const adjusted = cancelled(event)
        ? null
        : importedSchedule(event, fallback);
      if (adjusted && adjusted.kind !== schedule.kind) throw new RangeError();
      activeRange = {
        anchor: position,
        schedule: adjusted,
        content: adjusted ? importContent(event, content) : content,
        duration: event.getFirstPropertyValue("duration"),
      };
    }
    if (excluded.has(position)) {
      if (override?.affectsFuture) overrides.delete(position);
      continue;
    }
    overrides.delete(position);
    if (
      override
        ? cancelled(override.event)
        : activeRange && activeRange.schedule === null
    )
      continue;
    const originalDay = originalCivilDay(schedule, position);
    if (window && (originalDay < window.from || originalDay > window.through))
      continue;
    let occurrence: ImportSchedule;
    let occurrenceContent = content;
    if (override) {
      occurrence =
        override.affectsFuture && activeRange?.schedule
          ? activeRange.schedule
          : importedSchedule(override.event, fallback);
      occurrenceContent = importContent(override.event, content);
    } else if (activeRange?.schedule) {
      occurrence = rangeSchedule(
        schedule,
        position,
        activeRange.anchor,
        activeRange.schedule,
        activeRange.duration,
      );
      occurrenceContent = activeRange.content;
    } else {
      occurrence = occurrenceSchedule(
        schedule,
        position,
        master.getFirstPropertyValue("duration"),
      );
    }
    if (occurrence.kind !== schedule.kind) throw new RangeError();
    instances.push({
      ...occurrenceContent,
      schedule: occurrence,
      originalDay,
      ...(window && { position }),
    });
  }
  if (
    [...overrides].some(
      ([position, { event, affectsFuture }]) =>
        (!window || originalCivilDay(schedule, position) <= window.through) &&
        (affectsFuture || !cancelled(event)),
    )
  )
    throw new RangeError();
  return { uid, instances };
}

export function importCalendar(
  value: unknown,
  fallback: string,
  openSeries?: OpenSeriesWindow,
): ImportGroup[] {
  if (
    typeof value !== "string" ||
    Buffer.byteLength(value) > 65536 ||
    value.includes("\0")
  )
    throw new BadRequestException("Invalid ICS file");
  try {
    const calendar = new ICAL.Component(
      ICAL.parse(value.replace(/^\uFEFF/, "")),
    );
    if (
      calendar.name !== "vcalendar" ||
      calendar.getFirstPropertyValue("version") !== "2.0"
    )
      throw new RangeError();
    const events = calendar.getAllSubcomponents("vevent");
    if (!events.length || events.length > 100)
      throw new BadRequestException(
        "The ICS file must contain 1 to 100 events",
      );
    const groups = new Map<string, ICAL.Component[]>();
    for (const event of events) {
      const uid = event.getFirstPropertyValue("uid");
      if (typeof uid !== "string" || !uid.trim() || uid.length > 1024)
        throw new RangeError();
      const series = groups.get(uid);
      if (series) series.push(event);
      else groups.set(uid, [event]);
    }
    const imported = [];
    let count = 0;
    for (const uid of [...groups.keys()].sort()) {
      const group = importGroup(uid, groups.get(uid)!, fallback, openSeries);
      count += group.instances.length;
      if (count > 100)
        throw new BadRequestException(
          "The ICS file must expand to at most 100 events",
        );
      if (group.instances.length) imported.push(group);
    }
    return imported;
  } catch (error) {
    if (error instanceof BadRequestException) throw error;
    throw new BadRequestException("Invalid or unsupported ICS file");
  }
}
