import type { CalendarEvent, Overview, Project, TaskStatus } from "../../model";
import { priorities } from "../../priorities.ts";

interface BoardFile {
  id: string;
  title: string;
}
interface BoardLink extends BoardFile {
  kind: "note" | "event" | "file";
  folder_id: string | null;
  page_id: string | null;
}
export interface BoardTask {
  id: string;
  project_id: string;
  title: string;
  due: string;
  starts_on: string | null;
  priority: string;
  milestone: boolean;
  version: number;
  shared: boolean;
  /** The reader can change it. */
  own: boolean;
  assignee: string | null;
  tags: string[];
  estimated_minutes: number | null;
  status: TaskStatus;
  checklist: { total: number; checked: number };
  materials: number;
  files: BoardFile[];
  links: BoardLink[];
  comments: number;
}
export interface Board {
  tasks: BoardTask[];
  relations: {
    id: string;
    kind: "parent" | "dependency";
    /** It is a part of the target, or waits for it. */
    task_id: string;
    target_id: string;
  }[];
  complete: boolean;
}

interface Place {
  /** The key of the sheet that the card opens, or of its project. */
  key: string;
  /** Color and group. Empty for what has no project. */
  project: string;
  color: string;
  parent: string | null;
  children: string[];
}
export interface ProjectCard extends Place {
  kind: "project";
  value: Project | null;
}
export interface TaskCard extends Place {
  kind: "task";
  value: BoardTask;
  /** The relationship with the parent, which a change must name. */
  relation: string | null;
  /** Its parts at every level, whatever the filter hides. */
  parts: { total: number; done: number };
  /** Unfinished tasks that must come first. */
  waitsFor: string[];
}
export interface EventCard extends Place {
  kind: "event";
  value: CalendarEvent;
  day: string;
}
export type Card = ProjectCard | TaskCard | EventCard;
export interface Trees {
  cards: Map<string, Card>;
  roots: string[];
  /** Arrows from what comes first to what waits for it. */
  arrows: { from: string; to: string; ready: boolean }[];
}
export interface BoardFilter {
  project: string;
  mine: boolean;
  open: boolean;
}

const taskKey = (id: string) => "task:" + id;
const projectKey = (id: string) => "project:" + id;
const last = "9999-12-31";
const finished = new Set(["completed", "cancelled", "archived"]);

/**
 * One tree for each project, built and ordered from what is already known:
 * tasks under the task they belong to, the most urgent first, always after
 * those they wait for. What is finished comes last.
 */
export function buildTrees(
  { tasks, relations }: Board,
  { projects }: Pick<Overview, "projects">,
  events: { event: CalendarEvent; day: string }[],
  filter: BoardFilter,
): Trees {
  const known = new Map(
    tasks
      .filter(({ status }) => status !== "cancelled")
      .map((task) => [task.id, task]),
  );
  const parents = new Map<string, { id: string; relation: string }>();
  const before = new Map<string, string[]>();
  for (const { id, kind, task_id, target_id } of relations) {
    const [task, target] = [known.get(task_id), known.get(target_id)];
    if (!task || !target) continue;
    if (kind === "dependency")
      before.set(task_id, [...(before.get(task_id) ?? []), target_id]);
    // A tree never leaves its project.
    else if (task.project_id === target.project_id)
      parents.set(task_id, { id: target_id, relation: id });
  }

  // A card stays when it passes the filter or holds one that does.
  const kept = new Set<string>();
  for (const task of known.values()) {
    if (filter.open && task.status === "done") continue;
    if (filter.mine && !task.own) continue;
    for (
      let id: string | undefined = task.id;
      id && !kept.has(id);
      id = parents.get(id)?.id
    )
      kept.add(id);
  }

  const parts = new Map<string, { total: number; done: number }>();
  for (const { id, status } of known.values()) {
    const above = new Set([id]);
    for (
      let parent = parents.get(id)?.id;
      parent && !above.has(parent);
      parent = parents.get(parent)?.id
    ) {
      above.add(parent);
      const count = parts.get(parent) ?? { total: 0, done: 0 };
      parts.set(parent, {
        total: count.total + 1,
        done: count.done + (status === "done" ? 1 : 0),
      });
    }
  }

  const cards = new Map<string, Card>();
  const add = (card: Card) => cards.set(card.key, card);
  for (const project of projects)
    if (!filter.project || filter.project === project.id)
      add({
        kind: "project",
        key: projectKey(project.id),
        project: project.id,
        color: project.color,
        parent: null,
        children: [],
        value: project,
      });
  const loose = projectKey("");
  const home = (project: string) => {
    if (cards.has(projectKey(project))) return projectKey(project);
    if (filter.project) return null;
    if (!cards.has(loose))
      add({
        kind: "project",
        key: loose,
        project: "",
        color: "none",
        parent: null,
        children: [],
        value: null,
      });
    return loose;
  };
  for (const id of kept) {
    const task = known.get(id)!;
    const root = home(task.project_id);
    if (!root) continue;
    const parent = parents.get(id);
    add({
      kind: "task",
      key: taskKey(id),
      project: task.project_id,
      color: cards.get(root)!.color,
      parent: parent ? taskKey(parent.id) : root,
      children: [],
      value: task,
      relation: parent?.relation ?? null,
      parts: parts.get(id) ?? { total: 0, done: 0 },
      waitsFor:
        task.status === "done"
          ? []
          : (before.get(id) ?? []).filter(
              (other) => known.get(other)?.status !== "done",
            ),
    });
  }
  for (const { event, day } of events) {
    const root = home(event.project_id ?? "");
    if (root)
      add({
        kind: "event",
        key: "event:" + event.id,
        project: event.project_id ?? "",
        color: cards.get(root)!.color,
        parent: root,
        children: [],
        value: event,
        day,
      });
  }
  for (const card of cards.values())
    if (card.parent) cards.get(card.parent)?.children.push(card.key);

  // The nearest day in a branch, because a late part makes its whole urgent.
  const days = new Map<string, string>();
  const urgency = (key: string): string => {
    const saved = days.get(key);
    if (saved) return saved;
    const card = cards.get(key)!;
    const own =
      card.kind === "task" && card.value.status !== "done"
        ? card.value.due
        : card.kind === "event"
          ? card.day
          : last;
    const day = card.children
      .map(urgency)
      .reduce((a, b) => (a < b ? a : b), own);
    days.set(key, day);
    return day;
  };
  const rank = (key: string) => {
    const card = cards.get(key)!;
    if (card.kind !== "task") return -1;
    return priorities.findIndex((name) => name === card.value.priority);
  };
  const name = (key: string) => {
    const { value } = cards.get(key)!;
    return value ? ("name" in value ? value.name : value.title) : "";
  };
  const order = (a: string, b: string) =>
    urgency(a).localeCompare(urgency(b)) ||
    rank(a) - rank(b) ||
    name(a).localeCompare(name(b)) ||
    a.localeCompare(b);
  for (const card of cards.values())
    card.children = afterWhatTheyWaitFor(card.children.toSorted(order), (key) =>
      (before.get(key.slice(5)) ?? []).map(taskKey),
    );
  const roots = [...cards.values()]
    .filter(
      (card) =>
        card.kind === "project" &&
        (card.children.length > 0 ||
          filter.project === card.project ||
          (!filter.mine &&
            card.value?.joined &&
            !finished.has(card.value.status))),
    )
    .map(({ key }) => key)
    .toSorted(order);
  return {
    cards,
    roots,
    arrows: [...cards.values()].flatMap((card) =>
      card.kind !== "task" || card.value.status === "done"
        ? []
        : (before.get(card.value.id) ?? [])
            .filter((id) => cards.has(taskKey(id)))
            .map((id) => ({
              from: taskKey(id),
              to: card.key,
              ready: known.get(id)?.status === "done",
            })),
    ),
  };
}

/** Keeps the order, except that a card never comes before one it waits for. */
function afterWhatTheyWaitFor(
  keys: string[],
  waitsFor: (key: string) => string[],
) {
  const here = new Set(keys);
  const placed = new Set<string>();
  // The service refuses circles, and `visiting` keeps one from looping here.
  const visiting = new Set<string>();
  const place = (key: string) => {
    if (placed.has(key) || visiting.has(key)) return;
    visiting.add(key);
    waitsFor(key)
      .filter((other) => here.has(other))
      .forEach(place);
    placed.add(key);
  };
  keys.forEach(place);
  return [...placed];
}

/** The cards on the board from the top down, without those in a closed branch. */
export function shownCards({ cards, roots }: Trees, closed: Set<string>) {
  const shown: { card: Card; depth: number }[] = [];
  const visit = (key: string, depth: number) => {
    const card = cards.get(key);
    if (!card) return;
    shown.push({ card, depth });
    if (!closed.has(key))
      card.children.forEach((child) => visit(child, depth + 1));
  };
  roots.forEach((root) => visit(root, 0));
  return shown;
}

/** How many cards a closed branch holds. */
export function countBelow(
  { cards }: Pick<Trees, "cards">,
  key: string,
): number {
  const children = cards.get(key)?.children ?? [];
  return children.reduce(
    (total, child) => total + 1 + countBelow({ cards }, child),
    0,
  );
}

/** A task can move under another card of its project with the same audience. */
export function canHold(trees: Trees, target: Card, moved: TaskCard) {
  if (target.project !== moved.project || target.key === moved.parent)
    return false;
  if (target.kind === "project") return true;
  if (target.kind !== "task" || target.value.shared !== moved.value.shared)
    return false;
  for (
    let key: string | null = target.key;
    key;
    key = trees.cards.get(key)?.parent ?? null
  )
    if (key === moved.key) return false;
  return true;
}
