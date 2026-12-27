import type { CalendarEvent, Overview, Project, Task } from "../../model";
import { compareText, dateFormat, type Message, msg, t } from "../../text";
import { placeLanes } from "./time-grid";
import {
  addDays,
  dayMonthLabel,
  eventDays,
  fullDayLabel,
  isLate,
  mondayOf,
  sentence,
  weekLabel,
} from "../week";

export type View = "day" | "week" | "month" | "list";
export const views: [View, Message][] = [
  ["day", msg("Day")],
  ["week", msg("Week")],
  ["month", msg("Month")],
  ["list", msg("List")],
];
const listDays = 28;

const monthName = (first: string) =>
  dateFormat({ month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(first + "T00:00:00Z"),
  );

function shiftMonth(day: string, count: number) {
  const first = new Date(day.slice(0, 7) + "-01T00:00:00Z");
  first.setUTCMonth(first.getUTCMonth() + count);
  return first.toISOString().slice(0, 10);
}

/** Days on screen, the title, and where the arrows lead. */
export function period(view: View, day: string) {
  const range = (from: string, count: number) =>
    Array.from({ length: count }, (_, index) => addDays(from, index));
  if (view === "day")
    return {
      days: [day],
      title: sentence(fullDayLabel(day)),
      previous: addDays(day, -1),
      next: addDays(day, 1),
    };
  if (view === "month") {
    const first = day.slice(0, 7) + "-01";
    const start = mondayOf(first);
    const last = addDays(shiftMonth(day, 1), -1);
    const weeks = (Date.parse(mondayOf(last)) - Date.parse(start)) / 604800000;
    return {
      days: range(start, (weeks + 1) * 7),
      title: sentence(monthName(first)),
      previous: shiftMonth(day, -1),
      next: shiftMonth(day, 1),
    };
  }
  if (view === "list")
    return {
      days: range(day, listDays),
      title: `${dayMonthLabel(day)} – ${dayMonthLabel(addDays(day, listDays - 1))}`,
      previous: addDays(day, -listDays),
      next: addDays(day, listDays),
    };
  const monday = mondayOf(day);
  return {
    days: range(monday, 7),
    title: weekLabel(monday),
    previous: addDays(day, -7),
    next: addDays(day, 7),
  };
}

export interface Item {
  sheet: string;
  title: string;
  color: string;
  /** Tasks have an outline. Yellow entries wait for the reader's answer. */
  kind: "task" | "event" | "waiting" | "declined";
  done: boolean;
  late: boolean;
  /** Project, audience or source, in words. */
  place: string;
  from: string;
  through: string;
  timed: { starts_at: string; ends_at: string } | null;
}

export const sources = {
  google: msg("Google Calendar"),
  apple: msg("Apple Calendar"),
  microsoft: msg("Outlook"),
  other: msg("Another calendar"),
};

function eventPlace(
  event: CalendarEvent,
  projects: Map<string, Project>,
): string {
  if (event.external_provider)
    return event.feed_name ?? t(sources[event.external_provider]);
  if (event.visibility === "personal") return t("Only you");
  if (!event.project_id) return t("The whole workspace");
  return projects.get(event.project_id)?.name ?? t("Project");
}

/** Hidden calendars are "personal", "workspace", projects or connections. */
export function agendaItems(
  overview: Pick<Overview, "tasks">,
  events: CalendarEvent[],
  projects: Map<string, Project>,
  hidden: ReadonlySet<string>,
  today: string,
  zone: string,
): Item[] {
  const color = (id: string | null) => projects.get(id ?? "")?.color ?? "none";
  const tasks = overview.tasks
    .filter(
      (task: Task) =>
        task.status !== "cancelled" && !hidden.has(task.project_id),
    )
    .map((task): Item => ({
      sheet: "task:" + task.id,
      title: task.title,
      color: color(task.project_id),
      kind: "task",
      done: task.done,
      late: isLate(task, today),
      place: projects.get(task.project_id)?.name ?? t("Tasks"),
      from: task.due,
      through: task.due,
      timed: null,
    }));
  const appointments = events
    .filter(
      (event) =>
        !event.cancelled &&
        !hidden.has(event.feed_id ?? event.project_id ?? event.visibility),
    )
    .map((event): Item => {
      const [from, through] = eventDays(event, zone);
      return {
        sheet: "event:" + event.id,
        title: event.title,
        color: color(event.project_id),
        kind:
          event.response === "pending"
            ? "waiting"
            : event.response === "declined"
              ? "declined"
              : "event",
        done: false,
        late: false,
        place: eventPlace(event, projects),
        from,
        through,
        timed:
          event.starts_at && event.ends_at
            ? { starts_at: event.starts_at, ends_at: event.ends_at }
            : null,
      };
    });
  return [...appointments, ...tasks];
}

export interface Span {
  item: Item;
  /** First and last column among the days on screen. */
  from: number;
  to: number;
  lane: number;
  /** The entry goes on outside these days. */
  before: boolean;
  after: boolean;
}
/** Entries as bars over consecutive days. Longer ones take the upper lanes. */
export function placeSpans(items: Item[], days: string[]): Span[] {
  const first = days[0],
    last = days.at(-1)!;
  const rank = (item: Item) =>
    item.from < item.through
      ? 0
      : item.kind === "task"
        ? 3
        : item.timed
          ? 2
          : 1;
  const spans = items
    .filter((item) => item.from <= last && item.through >= first)
    .map((item) => ({
      item,
      from: Math.max(0, days.indexOf(item.from)),
      to: item.through > last ? days.length - 1 : days.indexOf(item.through),
      before: item.from < first,
      after: item.through > last,
    }))
    .sort(
      (a, b) =>
        a.from - b.from ||
        rank(a.item) - rank(b.item) ||
        b.to - a.to ||
        (a.item.timed?.starts_at ?? "").localeCompare(
          b.item.timed?.starts_at ?? "",
        ) ||
        compareText(a.item.title, b.item.title),
    );
  const lanes = placeLanes(spans);
  return spans.map((span, index) => ({ ...span, lane: lanes[index] }));
}

/** Entries of one day: whole days first, then by time, then the tasks. */
export function itemsOn(items: Item[], day: string) {
  const rank = (item: Item) =>
    item.kind === "task" ? 2 : item.timed && item.from === day ? 1 : 0;
  return items
    .filter((item) => day >= item.from && day <= item.through)
    .sort(
      (a, b) =>
        rank(a) - rank(b) ||
        (rank(a) === 1
          ? a.timed!.starts_at.localeCompare(b.timed!.starts_at)
          : 0) ||
        compareText(a.title, b.title),
    );
}

export function itemState(item: Item) {
  switch (item.kind) {
    case "task":
      return item.done
        ? t("completed task")
        : item.late
          ? t("overdue task")
          : t("task");
    case "waiting":
      return t("to confirm");
    case "declined":
      return t("you’re not going");
    case "event":
      return "";
  }
}

/** What the position in a view tells the eye, for assistive technology. */
export const itemContext = (item: Item, day: string) =>
  [itemState(item), item.place, fullDayLabel(day)].filter(Boolean).join(", ");
