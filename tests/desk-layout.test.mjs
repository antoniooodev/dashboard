import assert from "node:assert/strict";
import { test } from "node:test";
import {
  dropIcons,
  neighbour,
  placeIcons,
} from "../frontend/app/(faldone)/documenti/desk-layout.ts";

test("saved icons keep their cell and the others fill the free ones", () => {
  const cells = placeIcons(["a", "b", "c", "d"], { c: [0, 0], d: [2, 4] }, 3);
  assert.deepEqual(Object.fromEntries(cells), {
    a: [1, 0],
    b: [2, 0],
    c: [0, 0],
    d: [2, 4],
  });
});

test("a narrow desk places again what no longer fits, without overlaps", () => {
  const cells = placeIcons(["a", "b", "c"], { a: [5, 0], b: [0, 0] }, 2);
  assert.deepEqual([...cells.values()].map(String).sort(), [
    "0,0",
    "0,1",
    "1,0",
  ]);
  // Two icons saved in one cell stand apart.
  assert.equal(
    new Set(
      [...placeIcons(["a", "b"], { a: [1, 1], b: [1, 1] }, 3).values()].map(
        String,
      ),
    ).size,
    2,
  );
});

test("a dropped icon takes the closest free cell and moves no other", () => {
  const cells = new Map([
    ["a", [0, 0]],
    ["b", [1, 0]],
    ["c", [2, 0]],
  ]);
  assert.deepEqual(dropIcons(cells, new Map([["a", [1, 0]]]), 3), {
    b: [1, 0],
    c: [2, 0],
    a: [0, 0],
  });
  assert.deepEqual(dropIcons(cells, new Map([["a", [9, 2]]]), 3).a, [2, 2]);
  assert.deepEqual(dropIcons(cells, new Map([["a", [-1, -1]]]), 3).a, [0, 0]);
});

test("arrow keys reach the closest icon in their direction", () => {
  const cells = new Map([
    ["a", [0, 0]],
    ["b", [2, 0]],
    ["c", [1, 1]],
    ["d", [0, 3]],
  ]);
  assert.equal(neighbour(cells, "a", [1, 0]), "b");
  assert.equal(neighbour(cells, "a", [0, 1]), "d");
  assert.equal(neighbour(cells, "a", [-1, 0]), null);
});
