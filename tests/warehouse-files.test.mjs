import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bars,
  validEan13,
} from "../frontend/app/(faldone)/magazzino/barcode.ts";
import {
  decode,
  guessColumns,
  parseCsv,
  parseNumber,
  readRows,
} from "../frontend/app/(faldone)/magazzino/csv.ts";

test("a sheet from a spreadsheet keeps quotes, separators and line breaks", () => {
  assert.deepEqual(
    parseCsv(
      '\uFEFFNome;Q.tà;Nota\r\n"Vite; M6";12,5;"Testa ""torx""\nzincata"\r\n;;\r\nDado;3;',
    ),
    {
      heads: ["Nome", "Q.tà", "Nota"],
      rows: [
        ["Vite; M6", "12,5", 'Testa "torx"\nzincata'],
        ["Dado", "3", ""],
      ],
    },
  );
  assert.deepEqual(parseCsv("name,sku\nBox,A-1").rows, [["Box", "A-1"]]);
  assert.deepEqual(parseCsv(""), { heads: [], rows: [] });
});

test("a file that Windows saved without UTF-8 keeps its accents", () => {
  assert.equal(decode(Uint8Array.from([81, 116, 224]).buffer), "Qtà");
  assert.equal(decode(new TextEncoder().encode("Qtà").buffer), "Qtà");
});

test("numbers are read the Italian and the English way", () => {
  for (const [typed, expected] of [
    ["12,5", 12.5],
    ["1.234", 1234],
    ["1.234,5", 1234.5],
    ["1,234.5", 1234.5],
    ["1.234.567", 1234567],
    ["0.125", 0.125],
    ["3,50 €", 3.5],
    ["0", 0],
    ["", null],
    ["dodici", NaN],
    ["-3", NaN],
    ["1,2,3", NaN],
  ])
    assert.equal(parseNumber(typed), expected, typed);
  for (const [typed, expected] of [
    ["12,345", 12345],
    ["12.345", 12.345],
    ["1,234.5", 1234.5],
    ["3.5", 3.5],
  ])
    assert.equal(parseNumber(typed, "."), expected, typed);
});

test("usual heads find their column, and wrong numbers their row", () => {
  const table = parseCsv(
    "Codice a barre;Cod.;Descrizione;Giacenza;Scorta minima;Ubicazione\n;A1;Vite;dodici;5;A-01-1\n;A2;Dado;4;;",
  );
  const chosen = guessColumns(table.heads);
  assert.deepEqual(chosen, {
    barcode: 0,
    minimum: 4,
    name: 2,
    code: 1,
    quantity: 3,
    place: 5,
  });
  assert.deepEqual(readRows(table, chosen), {
    rows: [
      { name: "Vite", code: "A1", minimum: 5, place: "A-01-1" },
      { name: "Dado", code: "A2", quantity: 4 },
    ],
    problems: [{ row: 0, field: "quantity" }],
  });
});

test("retail codes become EAN-13 bars and other codes become Code 39", () => {
  assert.ok(validEan13("4006381333931"));
  assert.ok(!validEan13("4006381333932"));
  // The published pattern of this number: guards, six digits, center, six digits.
  assert.equal(
    bars("4006381333931"),
    "10100011010100111010111101111010001001011001101010100001010000101000010111010010000101100110101",
  );
  assert.equal(bars("036000291452"), bars("0036000291452"));
  assert.equal(bars("036000291452").length, 95);
  const place = bars("A-01-1");
  assert.match(place, /^1000101110111010/);
  assert.equal(bars("è"), null);
});
