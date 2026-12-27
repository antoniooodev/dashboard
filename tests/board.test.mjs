// The board builds, orders and places its trees without a browser.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildTrees,
  canHold,
  countBelow,
  shownCards,
} from "../frontend/app/(faldone)/settimana/tree.ts";
import {
  arrows,
  branch,
  placeTrees,
} from "../frontend/app/(faldone)/settimana/tree-layout.ts";

const project = (id, extra = {}) => ({
  id,
  name: id,
  color: "blue",
  joined: true,
  status: "active",
  ...extra,
});
const task = (id, extra = {}) => ({
  id,
  project_id: "p1",
  title: id,
  due: "2031-03-10",
  priority: "Media",
  status: "todo",
  shared: false,
  own: true,
  checklist: { total: 0, checked: 0 },
  ...extra,
});
const relation = (kind, task_id, target_id) => ({
  id: `${kind}-${task_id}-${target_id}`,
  kind,
  task_id,
  target_id,
});
const everything = { project: "", mine: false, open: false };
const build = (tasks, relations = [], extra = {}) =>
  buildTrees(
    { tasks, relations, complete: true },
    { projects: extra.projects ?? [project("p1")] },
    extra.events ?? [],
    { ...everything, ...extra.filter },
  );
const children = (trees, key) => trees.cards.get(key).children;

test("PROJ-05 · the most urgent work comes first, and what is done last", () => {
  const trees = build([
    task("done", { status: "done", due: "2031-01-01" }),
    task("later", { due: "2031-04-01" }),
    task("low", { priority: "Bassa" }),
    task("urgent", { priority: "Urgente" }),
    task("gone", { status: "cancelled" }),
  ]);
  assert.deepEqual(children(trees, "project:p1"), [
    "task:urgent",
    "task:low",
    "task:later",
    "task:done",
  ]);
});

test("TASK-06 · a late part makes its whole urgent, and order follows dependencies", () => {
  const trees = build(
    [
      task("whole", { due: "2031-06-01" }),
      task("part", { due: "2031-02-01" }),
      task("first", { due: "2031-05-01" }),
      task("second", { due: "2031-03-01" }),
    ],
    [
      relation("parent", "part", "whole"),
      relation("dependency", "second", "first"),
    ],
  );
  assert.deepEqual(children(trees, "project:p1"), [
    "task:whole",
    "task:first",
    "task:second",
  ]);
  assert.deepEqual(children(trees, "task:whole"), ["task:part"]);
  assert.deepEqual(trees.cards.get("task:second").waitsFor, ["first"]);
  assert.deepEqual(trees.arrows, [
    { from: "task:first", to: "task:second", ready: false },
  ]);
  assert.equal(countBelow(trees, "project:p1"), 4);
  assert.deepEqual(trees.cards.get("task:whole").parts, { total: 1, done: 0 });
});

test("TASK-06 · filters keep the cards that hold what they show", () => {
  const tasks = [
    task("whole", { status: "done", own: false }),
    task("part"),
    task("other", { own: false }),
    task("old", { status: "done" }),
  ];
  const relations = [relation("parent", "part", "whole")];
  const keys = (filter) =>
    [...build(tasks, relations, { filter }).cards.keys()].toSorted();
  assert.deepEqual(keys({ open: true }), [
    "project:p1",
    "task:other",
    "task:part",
    "task:whole",
  ]);
  assert.deepEqual(keys({ open: true, mine: true }), [
    "project:p1",
    "task:part",
    "task:whole",
  ]);
});

test("PROJ-05 · projects are in order of urgency, and events find their place", () => {
  const event = (id, project_id) => ({ id, title: id, project_id });
  const trees = build(
    [task("a"), task("b", { project_id: "p2", due: "2031-02-01" })],
    [relation("parent", "b", "a")],
    {
      projects: [
        project("p1"),
        project("p2"),
        project("empty"),
        project("closed", { status: "archived" }),
        project("foreign", { joined: false }),
      ],
      events: [
        { event: event("meeting", "p1"), day: "2031-03-01" },
        { event: event("personal", null), day: "2031-03-02" },
      ],
    },
  );
  // A tree never leaves its project, whatever the relationship says.
  assert.deepEqual(trees.roots, [
    "project:p2",
    "project:p1",
    "project:",
    "project:empty",
  ]);
  assert.deepEqual(children(trees, "project:p1"), ["event:meeting", "task:a"]);
  assert.equal(shownCards(trees, new Set(["project:p1"])).length, 6);
  assert.deepEqual(
    build([task("a")], [], { filter: { project: "p1" } }).roots,
    ["project:p1"],
  );
});

test("TASK-06 · a card moves only where the service would accept it", () => {
  const trees = build(
    [
      task("whole"),
      task("part"),
      task("shared", { shared: true }),
      task("other", { project_id: "p2" }),
    ],
    [relation("parent", "part", "whole")],
    { projects: [project("p1"), project("p2")] },
  );
  const card = (key) => trees.cards.get(key);
  const holds = (target, moved) => canHold(trees, card(target), card(moved));
  assert.equal(holds("project:p1", "task:part"), true);
  assert.equal(holds("task:whole", "task:part"), false);
  assert.equal(holds("task:part", "task:whole"), false);
  assert.equal(holds("task:shared", "task:part"), false);
  assert.equal(holds("task:other", "task:part"), false);
  assert.equal(holds("project:p2", "task:part"), false);
});

test("PROJ-05 · cards never overlap, and a crowded tree stays readable", () => {
  const tree = new Map([
    ["root", Array.from({ length: 14 }, (_, index) => "c" + index)],
    ["c0", ["d0", "d1"]],
    ["c9", ["d3", "d4"]],
    ["second", ["e0", "e1"]],
  ]);
  const ids = ["root", "second", ...[...tree.values()].flat()];
  const size = new Map(
    ids.map((id, index) => [id, { w: 236, h: 70 + (index % 4) * 20 }]),
  );
  const width = 1100;
  const placed = placeTrees(
    ["root", "second"],
    (id) => tree.get(id) ?? [],
    size,
    width,
  );
  assert.equal(placed.boxes.size, ids.length);
  assert.ok(placed.w <= width / 0.8, `${placed.w} must stay readable.`);
  const boxes = [...placed.boxes.values()];
  boxes.forEach((a, index) => {
    for (const b of boxes.slice(index + 1))
      assert.ok(
        a.x + a.w <= b.x ||
          b.x + b.w <= a.x ||
          a.y + a.h <= b.y ||
          b.y + b.h <= a.y,
        "Two cards overlap.",
      );
  });
  for (const [parent, own] of tree)
    for (const child of own)
      assert.ok(
        placed.boxes.get(child).y >=
          placed.boxes.get(parent).y + placed.boxes.get(parent).h,
        "A child stands under its parent.",
      );
  assert.ok(placed.trunks.has("c13"));
  const [from, to] = ["root", "c13"].map((id) => placed.boxes.get(id));
  assert.match(branch(from, to, true), /^M[\d.]+ [\d.]+V[\d.]+C/);
  assert.match(
    arrows(placed.boxes)(placed.boxes.get("c0"), placed.boxes.get("c13")),
    /^M[-\d. ]+C/,
  );
});
