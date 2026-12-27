// The board turns tasks into trees of ToDoTree and reads back what changed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  growTrees,
  joinArrangements,
  Names,
  noArrangement,
  onlyOwnWork,
  readArrangement,
  readChanges,
  sameBoard,
} from "../frontend/app/(faldone)/settimana/forest.ts";
import { boardPage } from "../frontend/app/todotree/page-source.ts";

const projects = [
  { id: "p1", name: "Portal", color: "blue" },
  { id: "p2", name: "Design", color: "rose" },
];
const task = (id, extra = {}) => ({
  id,
  project_id: "p1",
  title: id,
  due: "2031-03-10",
  starts_on: null,
  priority: "Media",
  milestone: false,
  version: 1,
  shared: false,
  own: true,
  assignee: null,
  tags: [],
  description: "",
  status: "todo",
  steps: [],
  materials: 0,
  comments: 0,
  ...extra,
});
const relation = (kind, task_id, target_id) => ({
  id: `${kind}-${task_id}-${target_id}`,
  kind,
  task_id,
  target_id,
});
const grow = (tasks, relations = [], arrangement = {}, mine = false) =>
  growTrees(
    { tasks, relations, complete: true },
    projects,
    { ...noArrangement, ...arrangement },
    new Names(),
    mine,
  );
const ids = (node) => node.children.map(({ id }) => id);
const find = (trees, id) => {
  const look = (node) =>
    node.id === id ? node : node.children.map(look).find(Boolean);
  return trees.map(({ root }) => look(root)).find(Boolean);
};
/** Edits a copy of the trees and reads what the board would send. */
function edited(tasks, relations, change, names = new Names()) {
  const before = grow(tasks, relations);
  const after = structuredClone(before);
  change(after);
  return readChanges(
    before,
    after,
    names,
    new Map(tasks.map((entry) => [entry.id, entry])),
    new Set(["p1", "p2"]),
    new Set(),
  );
}
const node = (id, extra = {}) => ({
  id,
  text: id,
  done: false,
  collapsed: false,
  children: [],
  ...extra,
});

test("each project is a tree, with the nearest work first and the finished last", () => {
  const trees = grow(
    [
      task("done", { status: "done", due: "2031-01-01" }),
      task("later", { due: "2031-04-01" }),
      task("soon", { due: "2031-02-01" }),
      task("gone", { status: "cancelled" }),
      task("part"),
      task("elsewhere", { project_id: "p2" }),
    ],
    [
      relation("parent", "part", "soon"),
      relation("dependency", "later", "soon"),
      // A part never leaves the project it belongs to.
      relation("parent", "elsewhere", "soon"),
    ],
  );
  assert.deepEqual(
    trees.map(({ root }) => root.text),
    ["Portal", "Design"],
  );
  assert.deepEqual(ids(trees[0].root), ["soon", "later", "done"]);
  assert.deepEqual(ids(find(trees, "soon")), ["part"]);
  assert.deepEqual(find(trees, "later").deps, ["soon"]);
  assert.deepEqual(ids(trees[1].root), ["elsewhere"]);
});

test("a node carries what the task holds", () => {
  const [{ root }] = grow([
    task("full", {
      priority: "Urgente",
      starts_on: "2031-03-01",
      tags: ["#web site", "web site"],
      description: "Words",
      steps: [{ id: "s", text: "First", checked: true }],
    }),
  ]);
  assert.deepEqual(root.children[0], {
    id: "full",
    text: "full",
    done: false,
    due: "2031-03-10",
    prio: 3,
    start: "2031-03-01",
    items: [{ t: "First", d: true }],
    tags: ["web-site"],
    note: "Words",
    collapsed: false,
    children: [],
  });
});

test("only my work keeps what stands around it", () => {
  const trees = grow(
    [
      task("above", { own: false }),
      task("mine"),
      task("other", { own: false }),
    ],
    [relation("parent", "mine", "above")],
    {},
    true,
  );
  assert.deepEqual(ids(trees[0].root), ["above"]);
  assert.deepEqual(ids(find(trees, "above")), ["mine"]);
});

test("the chosen order and looks come back, and cost no change", () => {
  const tasks = [task("a"), task("b")];
  const before = grow(tasks);
  const after = structuredClone(before);
  after[0].root.children.reverse();
  Object.assign(after[0].root.children[0], { color: "#123456", dx: 4 });
  const kept = readArrangement(
    before,
    after,
    noArrangement,
    new Names(),
    new Set(["p1", "p2"]),
  );
  assert.deepEqual(kept.order, { p1: ["b", "a"] });
  assert.deepEqual(kept.looks, { b: { color: "#123456", dx: 4 } });
  assert.ok(sameBoard(after, grow(tasks, [], kept)));
  assert.ok(!sameBoard(before, after));
  assert.deepEqual(
    edited(tasks, [], ([{ root }]) => root.children.reverse()),
    { changes: [], refused: new Set() },
  );
});

test("work on the board becomes changes of the tasks", () => {
  const tasks = [task("a"), task("b"), task("c")];
  const { changes, refused } = edited(tasks, [], (trees) => {
    const [a, b] = trees[0].root.children;
    a.text = "New words";
    a.prio = 3;
    // b goes under a, waits for c, and a new part starts there.
    trees[0].root.children.splice(1, 1);
    a.children = [b, node("made", { due: "2031-05-01" })];
    b.deps = ["c"];
    find(trees, "c").done = true;
  });
  assert.deepEqual([...refused], []);
  assert.deepEqual(
    changes.map(({ kind, node: id }) => `${kind} ${id}`),
    ["edit a", "parent b", "create made", "state c", "wait b"],
  );
  assert.deepEqual(changes[0].fields, { title: "New words", priority: "Alta" });
  assert.equal(changes[1].parent, "a");
  assert.equal(changes[2].parent, "a");
  assert.equal(changes[2].fields.due, "2031-05-01");
});

test("a deleted node cancels its task, and the last ticked part ends the branch", () => {
  const tasks = [task("a"), task("part"), task("b")];
  const parts = [relation("parent", "part", "a")];
  const gone = edited(tasks, parts, ([{ root }]) => root.children.pop());
  assert.deepEqual(gone.changes, [{ kind: "cancel", node: "b" }]);
  const ended = edited(tasks, parts, (trees) => {
    find(trees, "part").done = true;
  });
  assert.deepEqual(
    ended.changes.map(({ node: id, done }) => [id, done]),
    [
      ["a", true],
      ["part", true],
    ],
  );
});

test("what the reader cannot change returns, with its reason", () => {
  const refusals = (tasks, change) => {
    const { changes, refused } = edited(tasks, [], change);
    assert.deepEqual(changes, []);
    return [...refused];
  };
  assert.deepEqual(
    refusals([task("a", { own: false })], (trees) => {
      find(trees, "a").text = "Changed";
    }),
    ["others"],
  );
  assert.deepEqual(
    refusals([task("a", { own: false })], ([{ root }]) => root.children.pop()),
    ["others"],
  );
  assert.deepEqual(
    refusals([task("a")], (trees) => delete find(trees, "a").due),
    ["date"],
  );
  assert.deepEqual(
    refusals([task("a")], (trees) => {
      find(trees, "a").start = "2031-06-01";
    }),
    ["start"],
  );
  assert.deepEqual(
    refusals([task("a", { description: "x".repeat(3000) })], (trees) => {
      find(trees, "a").note = "Short";
    }),
    ["note"],
  );
  assert.deepEqual(
    refusals([], (trees) => trees.shift()),
    ["project"],
  );
});

test("a tree of the reader alone stays out of the tasks", () => {
  const before = grow([task("a")]);
  const own = { id: "t", root: node("mine", { children: [node("idea")] }) };
  const after = [...structuredClone(before), own];
  const known = new Set(["p1", "p2"]);
  assert.deepEqual(
    readChanges(before, after, new Names(), new Map(), known, new Set())
      .changes,
    [
      // The task itself is unknown here, so only its own tree speaks.
      ...readChanges(
        before,
        structuredClone(before),
        new Names(),
        new Map(),
        known,
        new Set(),
      ).changes,
    ],
  );
  assert.deepEqual(
    readArrangement(before, after, noArrangement, new Names(), known).own,
    [own],
  );
});

test("a task made on the board keeps the name of its node", () => {
  const names = new Names();
  names.add("node-1", "task-1");
  const trees = growTrees(
    {
      tasks: [task("task-1", { due: "2031-03-17" })],
      relations: [],
      complete: true,
    },
    projects,
    noArrangement,
    names,
  );
  assert.deepEqual(ids(trees[0].root), ["node-1"]);
  // The service chose its date, which is no work of someone else.
  const drawn = grow([]);
  drawn[0].root.children = [node("node-1", { text: "task-1" })];
  assert.ok(onlyOwnWork(drawn, trees, new Set(["node-1"])));
  assert.ok(!onlyOwnWork(drawn, trees, new Set()));
});

test("the page of the board is the published ToDoTree with the parts added", () => {
  const read = (name) =>
    readFileSync(
      new URL("../frontend/todotree/" + name, import.meta.url),
      "utf8",
    );
  const page = read("index.html");
  const parts = {
    page,
    before: read("before.js"),
    bridge: read("bridge.js"),
    style: read("forma.css"),
    font: "Zm9udA==",
  };
  const html = boardPage(parts, "synthetic");
  assert.ok(html.includes(parts.bridge) && html.includes(parts.style));
  assert.ok(!html.includes("<script>"), "Every script needs the nonce.");
  assert.match(
    read("LICENSE"),
    /Copyright \(c\) 2026 Jacopo Garau and Antonio Tangaro/,
  );
  // A version that moved the known places must not build a broken page.
  assert.throws(
    () => boardPage({ ...parts, page: page.replace("'use strict';", "") }, "x"),
    /ToDoTree changed/,
  );
});

test("two windows that arrange the board lose no tree", () => {
  const tree = (id, text) => ({ id, root: { id, text, children: [] } });
  const mine = {
    ...noArrangement,
    order: { p1: ["b", "a"] },
    own: [tree("x", "Mine")],
  };
  const joined = joinArrangements(mine, {
    order: { p1: ["a", "b"] },
    own: [tree("x", "Older"), tree("y", "Theirs")],
  });
  assert.deepEqual(joined.order, mine.order);
  assert.deepEqual(
    joined.own.map(({ root }) => root.text),
    ["Mine", "Theirs"],
  );
  assert.deepEqual(joinArrangements(mine, {}), mine);
});
