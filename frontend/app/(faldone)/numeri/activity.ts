import { Temporal } from "@js-temporal/polyfill";

export interface Activity {
  created: number;
  completed: number;
  scheduled: number;
  estimated_minutes: string;
}
export type Day = Activity & { day: string };
export interface Column extends Activity {
  size: "day" | "week" | "month";
  /** The first and the last column can be shorter than a week or a month. */
  first: string;
  last: string;
}
const longestPeriod = 366;

export function validPeriod(from: string, through: string) {
  const days =
    Temporal.PlainDate.from(from).until(Temporal.PlainDate.from(through)).days +
    1;
  return days >= 1 && days <= longestPeriod;
}

/** Days for a month, weeks for half a year, then months. */
export function columns(daily: Day[]): Column[] {
  const size =
    daily.length <= 31 ? "day" : daily.length <= 184 ? "week" : "month";
  const start = (day: string) => {
    if (size === "month") return day.slice(0, 7);
    if (size === "day") return day;
    const date = Temporal.PlainDate.from(day);
    return date.subtract({ days: date.dayOfWeek - 1 }).toString();
  };
  return [...Map.groupBy(daily, ({ day }) => start(day)).values()].map(
    (days) => {
      const sum = (key: "created" | "completed" | "scheduled") =>
        days.reduce((total, entry) => total + entry[key], 0);
      return {
        size,
        first: days[0].day,
        last: days[days.length - 1].day,
        created: sum("created"),
        completed: sum("completed"),
        scheduled: sum("scheduled"),
        estimated_minutes: String(
          days.reduce(
            (total, entry) => total + BigInt(entry.estimated_minutes),
            0n,
          ),
        ),
      };
    },
  );
}

/** The first round number that holds the highest column and halves well. */
export function scaleTop(highest: number) {
  for (let unit = 1; ; unit *= 10)
    for (const step of [2, 4, 6, 10])
      if (step * unit >= highest) return step * unit;
}

export function hoursLabel(minutes: string) {
  const total = BigInt(minutes);
  const hours = (total / 60n).toLocaleString("it-IT");
  const rest = total % 60n;
  if (total < 60n) return `${total} min`;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

export const activityCsv = (daily: Day[]) =>
  [
    "giorno,create,completate,in scadenza,minuti stimati",
    ...daily.map((entry) =>
      [
        entry.day,
        entry.created,
        entry.completed,
        entry.scheduled,
        entry.estimated_minutes,
      ].join(","),
    ),
    "",
  ].join("\r\n");
