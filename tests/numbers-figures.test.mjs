// What the cards of the numbers count, without a browser.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

// The front end names its own files without their extension.
registerHooks({
  resolve: (name, context, next) =>
    next(/^\.\.?\/[^.]*$/.test(name) ? name + ".ts" : name, context),
});
const {
  busyMinutes,
  byState,
  cards,
  dueLoad,
  placeCard,
  projectProgress,
  readCards,
} = await import("../frontend/app/(faldone)/numeri/figures.ts");

const task = (status, due, project_id = "a") => ({ status, due, project_id });
const today = "2031-03-10";

test("open work counts by state and by day, and late work apart", () => {
  const tasks = [
    task("todo", "2031-03-09"),
    task("todo", today),
    task("in_progress", "2031-03-11"),
    task("done", today),
    task("cancelled", today),
    task("backlog", "2031-05-01"),
  ];
  assert.deepEqual(
    byState(tasks).map(({ status, count }) => [status, count]),
    [
      ["backlog", 1],
      ["todo", 2],
      ["in_progress", 1],
      ["in_review", 0],
    ],
  );
  const { late, days } = dueLoad(tasks, today, 3);
  assert.equal(late, 1);
  assert.deepEqual(days, [
    { day: today, count: 1 },
    { day: "2031-03-11", count: 1 },
    { day: "2031-03-12", count: 0 },
  ]);
});

test("projects with more open work come first, and cancelled tasks do not count", () => {
  const rows = projectProgress(
    [
      task("done", today, "calm"),
      task("todo", "2031-03-01", "busy"),
      task("todo", today, "busy"),
      task("done", today, "busy"),
      task("cancelled", today, "busy"),
    ],
    today,
  );
  assert.deepEqual(rows, [
    { project: "busy", total: 3, done: 1, late: 1 },
    { project: "calm", total: 1, done: 1, late: 0 },
  ]);
});

test("meetings at the same time take their time once, and midnight divides them", () => {
  const at = (text) => ({
    starts_at: text.split(" ")[0],
    ends_at: text.split(" ")[1],
  });
  const days = busyMinutes(
    [
      at("2031-03-10T09:00:00Z 2031-03-10T10:00:00Z"),
      at("2031-03-10T09:30:00Z 2031-03-10T10:30:00Z"),
      at("2031-03-10T23:30:00Z 2031-03-11T01:00:00Z"),
      { starts_at: null, ends_at: null },
    ],
    [today, "2031-03-11"],
    (day) => Date.parse(day + "T00:00:00Z"),
  );
  assert.deepEqual(
    days.map(({ minutes }) => minutes),
    [120, 60],
  );
});

test("the reader's cards keep their order, and older layouts show them all", () => {
  assert.deepEqual(readCards([], 0), [...cards]);
  assert.deepEqual(readCards(["deadlines", "activity"], 3), [...cards]);
  assert.deepEqual(readCards(["stock", "gone", "states"], 3), [
    "stock",
    "states",
  ]);
  assert.deepEqual(readCards([], 3), []);
  assert.deepEqual(placeCard(["states", "load", "stock"], "stock", 0), [
    "stock",
    "states",
    "load",
  ]);
  assert.deepEqual(placeCard(["states"], "load", 9), ["states", "load"]);
});
