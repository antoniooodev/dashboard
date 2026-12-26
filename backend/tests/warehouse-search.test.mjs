import assert from "node:assert/strict";
import { test } from "node:test";
import { indexArticles, searchArticles } from "../dist/warehouse-search.js";
import { catalogue, searches } from "./helpers/warehouse-catalogue.mjs";

const index = indexArticles(catalogue.map(({ text }) => text));
const stock = catalogue.map((article) => article.stock);
const search = (query) => searchArticles(index, stock, query);

test("WH-06 · every search puts the right article first", () => {
  const missed = searches.filter(([query, expected]) => {
    const [first] = search(query).hits;
    if (expected === null) return !first;
    return expected.length ? !expected.includes(first?.id) : Boolean(first);
  });
  assert.deepEqual(missed, []);
});

test("WH-06 · the answer says what was read, corrected or left out", () => {
  assert.deepEqual(search("cavi esauriti").filters, ["Esauriti"]);
  assert.deepEqual(search("scaffale c").filters, ["Scaffale C"]);
  assert.deepEqual(search("quadreno").corrected, [
    { typed: "quadreno", read: "quaderno" },
  ]);
  const rescued = search("nastro lunare");
  assert.deepEqual(rescued.dropped, ["lunare"]);
  assert.ok(rescued.hits.length);
  const [marked] = search("nastro nero").hits;
  assert.deepEqual(marked.name, ["", "Nastro", " telato ", "nero", " 50 mm"]);
  assert.deepEqual(search("").hits, []);
  assert.deepEqual(search("???").hits, []);
});

test("WH-06 · ten thousand articles answer without a noticeable wait", () => {
  const many = Array.from({ length: 10000 }, (_, i) => {
    const { text, stock: entry } = catalogue[i % catalogue.length];
    const serial = ((i * 7919) % 9973).toString(36);
    return {
      text: { ...text, id: String(i), name: `${text.name} serie ${serial}` },
      stock: entry,
    };
  });
  const large = indexArticles(many.map(({ text }) => text));
  const entries = many.map((article) => article.stock);
  const times = searches
    .map(([query]) => {
      const start = performance.now();
      searchArticles(large, entries, query);
      return performance.now() - start;
    })
    .sort((a, b) => a - b);
  // Generous, so that a busy computer does not fail the check.
  assert.ok(times[Math.floor(times.length / 2)] < 100, String(times.at(-1)));
});
