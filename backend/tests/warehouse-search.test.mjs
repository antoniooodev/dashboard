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
  assert.deepEqual(search("cavi esauriti").filters, ["out"]);
  assert.deepEqual(search("scaffale c").filters, [{ shelf: "C" }]);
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

test("WH-06 · names and searches may be in different languages", () => {
  const names = [
    ["en", "Wood screws 5 x 40 mm"],
    ["en", "Storage boxes, large"],
    ["en", "AA batteries, pack of 12"],
    ["it", "Lampadina LED E27"],
    ["it", "Sedia da ufficio"],
    ["es", "Tornillos para metal 4 x 20 mm"],
    ["es", "Guantes de trabajo"],
    ["fr", "Tableaux blancs"],
    ["fr", "Bouteille d’eau 1,5 l"],
    ["de", "Schraubendreher Kreuz"],
    ["de", "Große Müllsäcke"],
    ["de", "Verlängerungskabel 3 Meter"],
  ].map(([language, name], id) => ({
    text: {
      id: language + id,
      name,
      code: "",
      barcode: null,
      brand: "",
      category: "",
      supplier: "",
      aliases: "",
      note: "",
    },
    stock: {
      free: id % 4 ? 5 : 0,
      minimum: 2,
      coming: id === 4 ? 3 : 0,
      lent: id === 6 ? 1 : 0,
      moves: 0,
      places: [id % 2 ? "A-01-1" : "B-02-1"],
    },
  }));
  const mixed = indexArticles(names.map(({ text }) => text));
  const ask = (query) =>
    searchArticles(
      mixed,
      names.map((entry) => entry.stock),
      query,
    );
  for (const [query, expected] of [
    // One or many, whatever the language does to the word.
    ["wood screw", "en0"],
    ["storage box", "en1"],
    ["battery", "en2"],
    ["tornillo", "es5"],
    ["tableau blanc", "fr7"],
    ["grosse mullsack", "de10"],
    // A word of one language finds a name written in another.
    ["light bulb", "it3"],
    ["chaise", "it4"],
    ["handschuhe", "es6"],
    ["screwdriver", "de9"],
    // Articles, measures and typing errors.
    ["l’eau", "fr8"],
    ["bottle of 1.5 litres", "fr8"],
    ["verlangerungskabel 300 cm", "de11"],
    ["battreies", "en2"],
  ])
    assert.equal(ask(query).hits[0]?.id, expected, query);

  for (const [state, queries] of [
    ["out", ["out of stock", "agotados", "épuisés", "ausverkauft", "esauriti"]],
    [
      "reorder",
      [
        "to reorder",
        "por reponer",
        "à recommander",
        "nachzubestellen",
        "da riordinare",
      ],
    ],
    [
      "coming",
      ["arriving", "en camino", "en arrivage", "unterwegs", "in arrivo"],
    ],
    ["lent", ["on loan", "en préstamo", "en prêt", "verliehen", "in prestito"]],
    ["free", ["in stock", "disponibles", "en stock", "auf Lager"]],
  ])
    for (const query of queries)
      assert.deepEqual(ask(query).filters, [state], query);
  assert.deepEqual(ask("shelf b").filters, [{ shelf: "B" }]);
  assert.deepEqual(ask("Regal A-1").filters, [{ place: "A-01" }]);
  // A word after "shelf" that names no shelf is part of the description.
  assert.deepEqual(ask("shelf metal").filters, []);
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
