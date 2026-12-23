import { BadRequestException } from "@nestjs/common";
import { Temporal } from "@js-temporal/polyfill";

type Frequency = "daily" | "weekly" | "monthly" | "yearly";
type Rule = { frequency: Frequency; interval: number; count: number };
type Schedule =
  | { day: string; lastDay: string | null; start: null; end: null; zone: null }
  | { day: null; lastDay: null; start: string; end: string; zone: string };

export function recurrenceRule(value: unknown): Rule | null {
  if (value === undefined) return null;
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new BadRequestException("Invalid calendar recurrence");
  const { frequency, interval = 1, count } = value as Record<string, unknown>;
  if (
    typeof frequency !== "string" ||
    !["daily", "weekly", "monthly", "yearly"].includes(frequency) ||
    typeof interval !== "number" ||
    !Number.isInteger(interval) ||
    interval < 1 ||
    interval > 30 ||
    typeof count !== "number" ||
    !Number.isInteger(count) ||
    count < 2 ||
    count > 100 ||
    Object.keys(value).some(
      (key) => key !== "frequency" && key !== "interval" && key !== "count",
    )
  )
    throw new BadRequestException("Invalid calendar recurrence");
  return { frequency: frequency as Frequency, interval, count };
}

function recurrenceDate(
  anchor: Temporal.PlainDate,
  frequency: Frequency,
  offset: number,
) {
  const units = {
    daily: "days",
    weekly: "weeks",
    monthly: "months",
    yearly: "years",
  } as const;
  try {
    return anchor.add({ [units[frequency]]: offset }, { overflow: "reject" });
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

function checkYear(day: Temporal.PlainDate) {
  if (day.year < 1 || day.year > 9999)
    throw new BadRequestException(
      "Calendar recurrence exceeds supported dates",
    );
  return day.toString();
}

export function expandCalendarSeries(schedule: Schedule, rule: Rule) {
  const initialTime = schedule.zone
    ? Temporal.Instant.from(schedule.start).toZonedDateTimeISO(schedule.zone)
    : null;
  const anchor =
    schedule.zone === null
      ? Temporal.PlainDate.from(schedule.day)
      : initialTime!.toPlainDate();
  const duration = schedule.zone
    ? Temporal.Instant.from(schedule.end).epochMilliseconds -
      initialTime!.epochMilliseconds
    : 0;
  const allDayOffset = schedule.lastDay
    ? anchor.until(Temporal.PlainDate.from(schedule.lastDay)).days
    : 0;
  const instances = [{ schedule, originalDay: checkYear(anchor) }];

  for (let step = 1; instances.length < rule.count && step <= 1200; step++) {
    const day = recurrenceDate(anchor, rule.frequency, step * rule.interval);
    if (!day) continue;
    const originalDay = checkYear(day);
    if (initialTime && schedule.zone) {
      const local = day.toPlainDateTime(initialTime.toPlainTime());
      const next = local.toZonedDateTime(schedule.zone, {
        disambiguation: "earlier",
      });
      if (!next.toPlainDateTime().equals(local)) continue;
      const end = next.toInstant().add({ milliseconds: duration });
      checkYear(end.toZonedDateTimeISO(schedule.zone).toPlainDate());
      instances.push({
        originalDay,
        schedule: {
          day: null,
          lastDay: null,
          start: next.toInstant().toString(),
          end: end.toString(),
          zone: schedule.zone,
        },
      });
    } else {
      instances.push({
        originalDay,
        schedule: {
          day: originalDay,
          lastDay: allDayOffset
            ? checkYear(day.add({ days: allDayOffset }))
            : null,
          start: null,
          end: null,
          zone: null,
        },
      });
    }
  }
  if (instances.length !== rule.count)
    throw new BadRequestException(
      "Calendar recurrence has insufficient valid occurrences",
    );
  return instances;
}
