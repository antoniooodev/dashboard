import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activityCsv,
  columns,
  hoursLabel,
  scaleTop,
  validPeriod,
} from "../frontend/app/(faldone)/numeri/activity.ts";

const days = (from, count) =>
  Array.from({ length: count }, (_, index) => ({
    day: new Date(Date.parse(from) + index * 86_400_000)
      .toISOString()
      .slice(0, 10),
    created: 1,
    completed: index % 2,
    scheduled: 2,
    estimated_minutes: "30",
  }));

test("longer periods gather days without losing any", () => {
  for (const [count, size] of [
    [31, "day"],
    [90, "week"],
    [366, "month"],
  ]) {
    const items = columns(days("2026-01-14", count));
    assert.equal(items[0].size, size);
    assert.equal(items[0].first, "2026-01-14");
    assert.equal(
      items.reduce((total, { created }) => total + created, 0),
      count,
    );
    assert.equal(
      items.reduce((total, item) => total + Number(item.estimated_minutes), 0),
      count * 30,
    );
  }
  // 14 January 2026 is a Wednesday, so the first week ends on the 18th.
  const [first, second] = columns(days("2026-01-14", 90));
  assert.deepEqual(
    [first.last, second.first, second.last],
    ["2026-01-18", "2026-01-19", "2026-01-25"],
  );
});

test("a period lasts from one day to a year", () => {
  assert.ok(validPeriod("2026-03-28", "2026-03-28"));
  assert.ok(validPeriod("2024-01-01", "2024-12-31"));
  assert.ok(!validPeriod("2024-01-01", "2025-01-01"));
  assert.ok(!validPeriod("2026-03-28", "2026-03-27"));
});

test("the scale has a whole middle and holds the highest value", () => {
  assert.deepEqual(
    [0, 1, 3, 5, 7, 11, 99, 100, 101].map(scaleTop),
    [2, 2, 4, 6, 10, 20, 100, 100, 200],
  );
});

test("minutes read as hours and the file keeps every day", () => {
  assert.deepEqual(
    ["0", "45", "60", "150"].map((minutes) => hoursLabel(minutes)),
    ["0 min", "45 min", "1 h", "2 h 30 min"],
  );
  assert.equal(hoursLabel("7500000", "en-GB"), "125,000 h");
  assert.equal(hoursLabel("7500000", "de-DE"), "125.000 h");
  const heads = ["day", "created", "completed", "due", "estimated minutes"];
  const lines = activityCsv(days("2026-01-14", 2), heads).split("\r\n");
  assert.equal(lines[0], heads.join(","));
  assert.equal(lines[1], "2026-01-14,1,0,2,30");
  assert.equal(lines.length, 4);
});
