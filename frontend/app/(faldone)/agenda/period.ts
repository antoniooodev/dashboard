import type { CalendarEvent, Overview, Project, Task } from "../../model";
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
export const views: [View, string][] = [
  ["day", "Giorno"],
  ["week", "Settimana"],
  ["month", "Mese"],
  ["list", "Elenco"],
];
const listDays = 28;

const month = new Intl.DateTimeFormat("it-IT", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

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
      unit: "Giorno",
    };
  if (view === "month") {
    const first = day.slice(0, 7) + "-01";
    const start = mondayOf(first);
    const last = addDays(shiftMonth(day, 1), -1);
    const weeks = (Date.parse(mondayOf(last)) - Date.parse(start)) / 604800000;
    return {
      days: range(start, (weeks + 1) * 7),
      title: sentence(month.format(new Date(first + "T00:00:00Z"))),
      previous: shiftMonth(day, -1),
      next: shiftMonth(day, 1),
      unit: "Mese",
    };
  }
  if (view === "list")
    return {
      days: range(day, listDays),
      title: `${dayMonthLabel(day)} – ${dayMonthLabel(addDays(day, listDays - 1))}`,
      previous: addDays(day, -listDays),
      next: addDays(day, listDays),
      unit: "Periodo",
    };
  const monday = mondayOf(day);
  return {
    days: range(monday, 7),
    title: weekLabel(monday),
    previous: addDays(day, -7),
    next: addDays(day, 7),
    unit: "Settimana",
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

const sources = { google: "Google Calendar", microsoft: "Outlook" };

function eventPlace(
  event: CalendarEvent,
  projects: Map<string, Project>,
): string {
  if (event.external_provider) return sources[event.external_provider];
  if (event.visibility === "personal") return "Solo tu";
  if (!event.project_id) return "Tutto il workspace";
  return projects.get(event.project_id)?.name ?? "Progetto";
}

/** "all", "personal", "workspace" or a project ID. */
export function agendaItems(
  overview: Pick<Overview, "tasks">,
  events: CalendarEvent[],
  projects: Map<string, Project>,
  show: string,
  today: string,
  zone: string,
): Item[] {
  const color = (id: string | null) => projects.get(id ?? "")?.color ?? "none";
  const tasks = overview.tasks
    .filter(
      (task: Task) =>
        task.status !== "cancelled" &&
        (show === "all" || show === task.project_id),
    )
    .map((task): Item => ({
      sheet: "task:" + task.id,
      title: task.title,
      color: color(task.project_id),
      kind: "task",
      done: task.done,
      late: isLate(task, today),
      place: projects.get(task.project_id)?.name ?? "Attività",
      from: task.due,
      through: task.due,
      timed: null,
    }));
  const appointments = events
    .filter(
      (event) =>
        !event.cancelled &&
        (show === "all" ||
          (show === "personal" || show === "workspace"
            ? event.visibility === show
            : event.project_id === show)),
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
        a.title.localeCompare(b.title, "it"),
    );
}

const states = {
  waiting: "da confermare",
  declined: "non partecipi",
  event: "",
  task: "",
};
export const itemState = (item: Item) =>
  item.kind === "task"
    ? item.done
      ? "attività fatta"
      : item.late
        ? "attività in ritardo"
        : "attività"
    : states[item.kind];

/** What the position in a view tells the eye, for assistive technology. */
export const itemContext = (item: Item, day: string) =>
  [itemState(item), item.place, fullDayLabel(day)].filter(Boolean).join(", ");
