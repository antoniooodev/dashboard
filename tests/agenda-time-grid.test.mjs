import assert from "node:assert/strict";
import { test } from "node:test";
import {
  pickedTime,
  placeLanes,
  placeSegments,
  segmentOn,
} from "../frontend/app/(faldone)/agenda/time-grid.ts";

const zone = "Europe/Rome";

test("an appointment takes its hours on each day it touches", () => {
  const night = ["2027-01-18T22:30:00Z", "2027-01-19T00:15:00Z", zone];
  assert.deepEqual(segmentOn("2027-01-18", ...night), {
    start: 23 * 60 + 30,
    end: 24 * 60,
  });
  assert.deepEqual(segmentOn("2027-01-19", ...night), { start: 0, end: 75 });
  assert.equal(segmentOn("2027-01-20", ...night), null);
  assert.equal(segmentOn("2027-01-17", ...night), null);
});

test("an appointment that ends at midnight stays on its day", () => {
  const late = ["2027-01-18T21:00:00Z", "2027-01-18T23:00:00Z", zone];
  assert.deepEqual(segmentOn("2027-01-18", ...late), {
    start: 22 * 60,
    end: 24 * 60,
  });
  assert.equal(segmentOn("2027-01-19", ...late), null);
});

test("a clock change never gives an appointment a negative length", () => {
  // 02:45 before and 02:15 after the clocks go back.
  const { start, end } = segmentOn(
    "2027-10-31",
    "2027-10-31T00:45:00Z",
    "2027-10-31T01:15:00Z",
    zone,
  );
  assert.ok(end > start);
});

test("overlapping appointments stand side by side and others keep the width", () => {
  assert.deepEqual(
    placeSegments([
      { start: 540, end: 600 },
      { start: 570, end: 660 },
      { start: 600, end: 630 },
      { start: 660, end: 720 },
    ]),
    [
      { column: 0, columns: 2 },
      { column: 1, columns: 2 },
      { column: 0, columns: 2 },
      { column: 0, columns: 1 },
    ],
  );
  assert.deepEqual(placeSegments([]), []);
});

test("a click picks the half hour and leaves room for one hour", () => {
  assert.equal(pickedTime(0), "00:00");
  assert.equal(pickedTime(10.7 / 24), "10:30");
  assert.equal(pickedTime(1), "23:00");
});

test("entries of several days take the first free lane", () => {
  assert.deepEqual(
    placeLanes([
      { from: 0, to: 6 },
      { from: 0, to: 1 },
      { from: 1, to: 2 },
      { from: 2, to: 4 },
    ]),
    [0, 1, 2, 1],
  );
});
