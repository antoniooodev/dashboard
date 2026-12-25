import assert from "node:assert/strict";
import { test } from "node:test";
import { blockChanges } from "../frontend/app/(faldone)/note/block-changes.ts";

const show = (before, after) =>
  blockChanges([...before], [...after])
    .map(({ kind, index }) =>
      kind === "removed"
        ? "-" + before[index]
        : (kind === "added" ? "+" : "") + after[index],
    )
    .join(" ");

test("a comparison keeps the common order of the blocks", () => {
  assert.equal(show("abc", "abc"), "a b c");
  assert.equal(show("abc", "axc"), "a -b +x c");
  assert.equal(show("abcde", "bcxe"), "-a b c -d +x e");
  assert.equal(show("", "ab"), "+a +b");
  assert.equal(show("aa", "a"), "a -a");
});

test("a long comparison reports one changed part", () => {
  const before = Array.from({ length: 1100 }, (_, index) => "b" + index);
  const after = before.map((_, index) => "a" + index);
  const changes = blockChanges(["x", ...before, "y"], ["x", ...after, "y"]);
  assert.equal(changes.length, 2202);
  assert.deepEqual(changes[0], { kind: "same", index: 0 });
  assert.deepEqual(changes[1], { kind: "removed", index: 1 });
  assert.deepEqual(changes[1101], { kind: "added", index: 1 });
  assert.deepEqual(changes.at(-1), { kind: "same", index: 1101 });
});
