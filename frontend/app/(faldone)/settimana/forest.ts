import type { Project, TaskStatus } from "../../model";

/** A task of the board, as the service sends it. */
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
  description: string;
  status: TaskStatus;
  steps: { id: string; text: string; checked: boolean }[];
  materials: number;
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

/** A node as ToDoTree keeps it. */
export interface TreeNode {
  id: string;
  text: string;
  done: boolean;
  collapsed: boolean;
  children: TreeNode[];
  color?: string;
  dx?: number;
  dy?: number;
  prio?: number;
  due?: string;
  start?: string;
  items?: { t: string; d: boolean }[];
  tags?: string[];
  note?: string;
  deps?: string[];
}
export interface Tree {
  id: string;
  root: TreeNode;
}
type Look = Pick<TreeNode, "color" | "dx" | "dy"> & { collapsed?: boolean };
/** How the reader arranges the board. It holds the trees that are only theirs. */
export interface Arrangement {
  looks: Record<string, Look>;
  /** Parts in the order that the reader chose. The others follow their dates. */
  order: Record<string, string[]>;
  own: Tree[];
  templates: unknown[];
  screen: Record<string, unknown>;
}
export const noArrangement: Arrangement = {
  looks: {},
  order: {},
  own: [],
  templates: [],
  screen: {},
};

/**
 * Two windows arranged the board: the last change decides how it looks, and no
 * tree of the reader is lost.
 */
export const joinArrangements = (
  mine: Arrangement,
  theirs: Partial<Arrangement>,
): Arrangement => ({
  ...mine,
  own: [
    ...mine.own,
    ...(theirs.own ?? []).filter(
      ({ root }) => !mine.own.some((tree) => tree.root.id === root.id),
    ),
  ],
});

// Strong enough for white words on them.
const colors: Record<string, string> = {
  blue: "#2c55ee",
  violet: "#7147c4",
  teal: "#0c8176",
  amber: "#cf5420",
  rose: "#cf3478",
  sky: "#1d7fb0",
  green: "#457d1f",
  earth: "#96573a",
};
const noteLimit = 2000;
const marks: Record<string, number> = { Bassa: 1, Alta: 3, Urgente: 3 };
const priorities = ["Media", "Bassa", "Media", "Alta"];

/** The names that nodes have on the open board, for tasks made there. */
export class Names {
  readonly #tasks = new Map<string, string>();
  readonly #nodes = new Map<string, string>();
  add(node: string, task: string) {
    this.#tasks.set(node, task);
    this.#nodes.set(task, node);
  }
  task = (node: string) => this.#tasks.get(node) ?? node;
  node = (task: string) => this.#nodes.get(task) ?? task;
}

/** Tags of the board have no spaces and 24 letters at most. */
export const treeTag = (tag: string) =>
  tag
    .replace(/^#+/, "")
    .replace(/\s+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);

/** One tree for each project, with its tasks as branches, then the own trees. */
export function growTrees(
  board: Board,
  projects: Pick<Project, "id" | "name" | "color">[],
  { looks, order, own }: Arrangement,
  names: Names,
  mine = false,
): Tree[] {
  const known = new Map(
    board.tasks
      .filter(({ status }) => status !== "cancelled")
      .map((task) => [task.id, task]),
  );
  const parents = new Map<string, string>();
  const before = new Map<string, string[]>();
  for (const { kind, task_id, target_id } of board.relations) {
    const [task, target] = [known.get(task_id), known.get(target_id)];
    if (!task || !target) continue;
    if (kind === "dependency")
      before.set(task_id, [...(before.get(task_id) ?? []), target_id]);
    else if (task.project_id === target.project_id)
      parents.set(task_id, target_id);
  }
  // With "only mine", what holds one of my tasks stays around it.
  const kept = new Set<string>();
  for (const task of known.values())
    if (!mine || task.own)
      for (
        let id: string | undefined = task.id;
        id && !kept.has(id);
        id = parents.get(id)
      )
        kept.add(id);
  const parts = new Map<string, BoardTask[]>();
  for (const id of kept) {
    const task = known.get(id)!;
    const above = parents.get(id) ?? task.project_id;
    parts.set(above, [...(parts.get(above) ?? []), task]);
  }
  const branches = (above: string): TreeNode[] => {
    const chosen = order[above] ?? [];
    const place = (id: string) => {
      const index = chosen.indexOf(id);
      return index < 0 ? chosen.length : index;
    };
    return (parts.get(above) ?? [])
      .sort(
        (a, b) =>
          place(a.id) - place(b.id) ||
          Number(a.status === "done") - Number(b.status === "done") ||
          a.due.localeCompare(b.due) ||
          a.title.localeCompare(b.title) ||
          a.id.localeCompare(b.id),
      )
      .map((task) => {
        const tags = [...new Set(task.tags.map(treeTag).filter(Boolean))];
        const waits = (before.get(task.id) ?? []).filter((id) => kept.has(id));
        return {
          id: names.node(task.id),
          text: task.title,
          done: task.status === "done",
          due: task.due,
          ...(marks[task.priority] && { prio: marks[task.priority] }),
          ...(task.starts_on && { start: task.starts_on }),
          ...(task.steps.length && {
            items: task.steps.map(({ text, checked }) => ({
              t: text,
              d: checked,
            })),
          }),
          ...(tags.length && { tags }),
          ...(task.description.trim() && {
            note: task.description.slice(0, noteLimit),
          }),
          ...(waits.length && { deps: waits.map(names.node) }),
          collapsed: false,
          ...looks[task.id],
          children: branches(task.id),
        };
      });
  };
  return [
    ...projects.map(({ id, name, color }) => ({
      id,
      root: {
        id,
        text: name,
        done: false,
        collapsed: false,
        color: colors[color] ?? "#5c5f66",
        ...looks[id],
        children: branches(id),
      },
    })),
    ...own,
  ];
}

export type Change =
  | {
      kind: "create";
      node: string;
      project: string;
      parent: string | null;
      done: boolean;
      fields: Fields;
    }
  | { kind: "edit"; node: string; fields: Partial<Fields> }
  | { kind: "parent"; node: string; parent: string | null }
  | { kind: "wait"; node: string; other: string; waits: boolean }
  | { kind: "state"; node: string; done: boolean }
  | { kind: "cancel"; node: string };
export interface Fields {
  title: string;
  project_id: string;
  due: string | undefined;
  priority: string;
  description: string;
  starts_on: string | null;
  tags: string[];
  items: { t: string; d: boolean }[];
}
/** Why a change on the board returns to how it was. */
export type Refusal = "project" | "date" | "start" | "others" | "own" | "note";

interface Place {
  node: TreeNode;
  parent: string | null;
  /** The root of its tree. */
  root: string;
}
function places(trees: Tree[]) {
  const all = new Map<string, Place>();
  for (const { root } of trees)
    (function walk(node: TreeNode, parent: string | null) {
      all.set(node.id, { node, parent, root: root.id });
      for (const child of node.children) walk(child, node.id);
    })(root, null);
  return all;
}
/** A branch is done when all its ends are. */
const finished = (node: TreeNode): boolean =>
  node.children.length ? node.children.every(finished) : node.done;
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const fieldsOf = (node: TreeNode, project: string): Fields => ({
  title: node.text.slice(0, 160),
  project_id: project,
  due: node.due,
  priority: priorities[node.prio ?? 0],
  description: node.note ?? "",
  starts_on: node.start ?? null,
  tags: node.tags ?? [],
  items: node.items ?? [],
});

/** What the reader did between two states of the board, as changes of tasks. */
export function readChanges(
  before: Tree[],
  after: Tree[],
  names: Names,
  tasks: Map<string, BoardTask>,
  projects: Set<string>,
  /** Tasks that the reader deleted here, which going back brings again. */
  deleted: Set<string>,
): { changes: Change[]; refused: Set<Refusal> } {
  const [old, now] = [places(before), places(after)];
  const refused = new Set<Refusal>();
  const taskOf = (id: string) => tasks.get(names.task(id));
  const changes: Change[] = [];
  const late: Change[] = [];

  for (const { root } of before) {
    const next = now.get(root.id);
    if (!projects.has(root.id)) continue;
    if (!next || next.parent !== null || next.node.text !== root.text)
      refused.add("project");
  }
  for (const [id, { node, parent, root }] of now) {
    const task = taskOf(id);
    if (!projects.has(root)) {
      if (task) refused.add("own");
      continue;
    }
    if (id === root) {
      if (node.deps?.length) refused.add("project");
      continue;
    }
    const above = parent === root ? null : parent;
    if (!task) {
      changes.push({
        kind: "create",
        node: id,
        project: root,
        parent: above,
        done: finished(node),
        fields: fieldsOf(node, root),
      });
      for (const other of node.deps ?? [])
        if (now.has(other) && projects.has(now.get(other)!.root))
          late.push({ kind: "wait", node: id, other, waits: true });
      continue;
    }
    const was = old.get(id);
    if (!was) {
      // Otherwise it arrived while the reader was working.
      if (deleted.has(id))
        changes.push({ kind: "state", node: id, done: finished(node) });
      continue;
    }
    const mine: Change[] = [];
    const [from, to] = [fieldsOf(was.node, was.root), fieldsOf(node, root)];
    const edit: Partial<Fields> = {};
    for (const key of Object.keys(to) as (keyof Fields)[])
      if (!same(from[key], to[key]))
        (edit as Record<string, unknown>)[key] = to[key];
    if ("due" in edit && !edit.due) {
      refused.add("date");
      delete edit.due;
    }
    if (to.starts_on && to.starts_on > (to.due ?? task.due)) {
      refused.add("start");
      delete edit.starts_on;
      delete edit.due;
    }
    // The board shows the beginning of a long description.
    if ("description" in edit && task.description.length > noteLimit) {
      refused.add("note");
      delete edit.description;
    }
    if (Object.keys(edit).length)
      mine.push({ kind: "edit", node: id, fields: edit });
    const aboveBefore = was.parent === was.root ? null : was.parent;
    if (above !== aboveBefore)
      mine.push({ kind: "parent", node: id, parent: above });
    const [had, has] = [was.node.deps ?? [], node.deps ?? []];
    const waits: Change[] = [
      ...has
        .filter((other) => !had.includes(other))
        .map((other): Change => ({
          kind: "wait",
          node: id,
          other,
          waits: true,
        })),
      ...had
        .filter((other) => !has.includes(other) && now.has(other))
        .map((other): Change => ({
          kind: "wait",
          node: id,
          other,
          waits: false,
        })),
    ];
    if (
      node.children.length
        ? finished(node) !== finished(was.node) && toggled(node, old)
        : node.done !== was.node.done
    )
      mine.push({ kind: "state", node: id, done: finished(node) });
    if (!task.own && (mine.length || waits.length)) refused.add("others");
    else {
      changes.push(...mine);
      late.push(...waits);
    }
  }
  for (const [id, { root }] of old) {
    const task = taskOf(id);
    if (!task || now.has(id) || !now.has(root)) continue;
    if (task.own) late.push({ kind: "cancel", node: id });
    else refused.add("others");
  }
  return { changes: [...changes, ...late], refused };
}

/** An end of the branch was ticked or opened again. */
const toggled = (node: TreeNode, old: Map<string, Place>): boolean =>
  node.children.length
    ? node.children.some((child) => toggled(child, old))
    : old.has(node.id) && old.get(node.id)!.node.done !== node.done;

/** Keeps what is only a matter of looks, and the trees of the reader alone. */
export function readArrangement(
  before: Tree[],
  after: Tree[],
  arrangement: Arrangement,
  names: Names,
  projects: Set<string>,
): Pick<Arrangement, "looks" | "order" | "own"> {
  const looks = { ...arrangement.looks };
  const order = { ...arrangement.order };
  const old = places(before);
  for (const { root } of after)
    if (projects.has(root.id))
      (function walk(node: TreeNode, base: string | undefined) {
        const name = names.task(node.id);
        const look: Look = {
          ...(node.color && node.color !== base && { color: node.color }),
          ...(node.dx !== undefined && { dx: node.dx }),
          ...(node.dy !== undefined && { dy: node.dy }),
          ...(node.collapsed && { collapsed: true }),
        };
        if (Object.keys(look).length) looks[name] = look;
        else delete looks[name];
        const was = old.get(node.id)?.node.children.map(({ id }) => id);
        const now = node.children.map(({ id }) => id);
        if (was) {
          const both = (ids: string[], others: string[]) =>
            ids.filter((id) => others.includes(id));
          if (!same(both(was, now), both(now, was)))
            order[name] = now.map(names.task);
        }
        for (const child of node.children) walk(child, undefined);
      })(root, projectColor(before, root.id, arrangement));
  return {
    looks,
    order,
    own: after.filter(
      ({ root }) =>
        !projects.has(root.id) && !projects.has(old.get(root.id)?.root ?? ""),
    ),
  };
}
/** The color that a project has by itself never counts as a choice. */
function projectColor(before: Tree[], id: string, { looks }: Arrangement) {
  return looks[id]?.color
    ? undefined
    : before.find(({ root }) => root.id === id)?.root.color;
}

/** Each node as text, without what differs only in how it is written. */
const plainNodes = (trees: Tree[], made?: Set<string>) =>
  [...places(trees)].map(([id, { node, parent }]) => {
    const { children, done, due, prio, ...rest } = node;
    const values = {
      ...rest,
      // A branch is done through its ends, whatever its own mark says.
      ...(!children.length && { done }),
      ...(!made && { order: children.map((child) => child.id) }),
      // The services complete what was just made.
      ...(!made?.has(id) && { due, prio }),
    };
    const entries = Object.entries(values).filter(
      ([, value]) => value !== undefined,
    );
    return JSON.stringify([id, parent, entries.sort()]);
  });

export const sameBoard = (held: Tree[], next: Tree[]) =>
  same(plainNodes(held), plainNodes(next));

/** True when a board brings only what the reader did there. */
export const onlyOwnWork = (held: Tree[], next: Tree[], made: Set<string>) =>
  same(plainNodes(held, made).sort(), plainNodes(next, made).sort());
