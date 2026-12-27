import type { CalendarEvent, TaskStatus } from "../../model";
import type { BoardTask } from "../settimana/forest";
import { addDays } from "../add-days";

type Counted = Pick<BoardTask, "status" | "due" | "project_id">;
const isOpen = ({ status }: Counted) =>
  status !== "done" && status !== "cancelled";

export const openStates = [
  "backlog",
  "todo",
  "in_progress",
  "in_review",
] as const satisfies TaskStatus[];

/** Open tasks by state, in the order that work moves. */
export const byState = (tasks: Counted[]) =>
  openStates.map((status) => ({
    status,
    count: tasks.filter((task) => task.status === status).length,
  }));

/** Open tasks due on each of the next days, and those already late. */
export function dueLoad(tasks: Counted[], today: string, count = 14) {
  const open = tasks.filter(isOpen);
  return {
    late: open.filter(({ due }) => due < today).length,
    days: Array.from({ length: count }, (_, index) => {
      const day = addDays(today, index);
      return { day, count: open.filter(({ due }) => due === day).length };
    }),
  };
}

/** How far each project is. Projects with more open work come first. */
export function projectProgress(tasks: Counted[], today: string) {
  const known = tasks.filter(({ status }) => status !== "cancelled");
  return [...Map.groupBy(known, ({ project_id }) => project_id)]
    .map(([project, items]) => {
      const open = items.filter(isOpen);
      return {
        project,
        total: items.length,
        done: items.length - open.length,
        late: open.filter(({ due }) => due < today).length,
      };
    })
    .toSorted(
      (a, b) =>
        b.total - b.done - (a.total - a.done) ||
        b.total - a.total ||
        a.project.localeCompare(b.project),
    );
}

type Timed = Pick<CalendarEvent, "starts_at" | "ends_at">;
/**
 * Minutes taken by events on each day, in the time zone of the reader. Events
 * at the same time count once, because the day has only one.
 */
export function busyMinutes(
  events: Timed[],
  days: string[],
  startOf: (day: string) => number,
) {
  const spans = events
    .flatMap(({ starts_at, ends_at }) =>
      starts_at && ends_at
        ? [[Date.parse(starts_at), Date.parse(ends_at)] as const]
        : [],
    )
    .toSorted((a, b) => a[0] - b[0]);
  return days.map((day) => {
    const [from, to] = [startOf(day), startOf(addDays(day, 1))];
    let until = from;
    let total = 0;
    for (const [start, end] of spans) {
      const [first, last] = [Math.max(start, until), Math.min(end, to)];
      if (last <= first) continue;
      total += last - first;
      until = last;
    }
    return { day, minutes: Math.round(total / 60_000) };
  });
}

export const cards = [
  "states",
  "load",
  "progress",
  "spending",
  "rhythm",
  "time",
  "space",
  "stock",
  "people",
] as const;
export type Card = (typeof cards)[number];

/** Layouts from before the cards name none of them, so they say nothing here. */
export function readCards(widgets: string[], revision: number): Card[] {
  const known = widgets.filter((name): name is Card =>
    (cards as readonly string[]).includes(name),
  );
  return !revision || (widgets.length > 0 && !known.length)
    ? [...cards]
    : known;
}

/** Moves a card to the place of another one. */
export function placeCard(list: Card[], card: Card, at: number) {
  const rest = list.filter((name) => name !== card);
  rest.splice(Math.max(0, Math.min(at, rest.length)), 0, card);
  return rest;
}
