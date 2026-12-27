import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { test } from "node:test";
import {
  readDay,
  readWorkbook,
} from "../frontend/app/(faldone)/spese/workbook.ts";

const read = (rows, options) =>
  readWorkbook([{ name: "Foglio1", rows }], options);
const sums = ({ order }) =>
  order.lines.map(({ kind, category, amount }) => [kind, category, amount]);

test("an order gives products, shipping, discount and tax that add up", () => {
  const found = read([
    ["Ordine n. 2031", null, null, null, null],
    ["Fornitore:", "Officina Verdi", null, null, null],
    ["Data", new Date(Date.UTC(2026, 11, 3)), null, null, null],
    [null],
    ["Codice", "Descrizione", "Q.tà", "Prezzo unitario (€)", "Importo"],
    ["M27", "Monitor 27 pollici", 3, 249.9, 749.7],
    ["S10", "Sedia ergonomica", 2, 180, 360],
    ["C05", "Carta A4", 10, 4.35, 43.5],
    [null, "Spedizione", null, null, 25],
    [null, "Sconto fedeltà", null, null, 50],
    [null, "Imponibile", null, null, 1128.2],
    [null, "IVA 22%", null, null, 248.2],
    [null, "Totale", null, null, 1376.4],
  ]);
  assert.equal(found.kind, "order");
  assert.deepEqual(sums(found), [
    ["item", "Hardware", "749.7"],
    ["item", "Furniture", "360"],
    ["item", "Office supplies", "43.5"],
    ["charge", "Shipping and fees", "25"],
    ["discount", "Discounts", "-50"],
    ["tax", "Taxes", "248.2"],
  ]);
  const { order } = found;
  assert.equal(order.amount, "1376.4");
  assert.equal(order.supplier, "Officina Verdi");
  assert.equal(order.title, "Ordine n. 2031");
  assert.equal(order.day, "2026-12-03");
  assert.equal(order.currency, "EUR");
  assert.deepEqual(order.mismatches, []);
  assert.deepEqual(order.lines[0], {
    kind: "item",
    description: "Monitor 27 pollici",
    category: "Hardware",
    code: "M27",
    quantity: "3",
    unit_price: "249.9",
    tax_rate: null,
    amount: "749.7",
  });
});

test("wrong sums are reported with their row", () => {
  const { order } = read([
    ["Item", "Qty", "Unit price", "Total"],
    ["USB cable", 4, 5, 25],
    ["Desk lamp", 1, 30, 30],
    ["Total", null, null, 50],
  ]);
  assert.deepEqual(order.mismatches, [
    { row: 2, about: "line", found: "25", expected: "20" },
    { row: 4, about: "total", found: "50", expected: "55" },
  ]);
  assert.equal(order.amount, "55");
});

test("the rate of each row makes one tax for each rate", () => {
  const { order } = read([
    ["Bezeichnung", "Menge", "Einzelpreis", "MwSt %", "Betrag"],
    ["Stuhl", 2, 100, 0.19, 200],
    ["Buch", 1, 20, 0.07, 20],
    ["Gesamt", null, null, null, 259.4],
  ]);
  assert.deepEqual(
    order.lines.slice(2).map(({ tax_rate, amount }) => [tax_rate, amount]),
    [
      ["19", "38"],
      ["7", "1.4"],
    ],
  );
  assert.equal(order.amount, "259.4");
  assert.deepEqual(order.mismatches, []);
});

test("prices that hold the tax get none on top", () => {
  const { order } = read([
    ["Produit", "Quantité", "Prix", "TVA %", "Montant"],
    ["Clavier", 1, 60, 20, 60],
    ["Total TTC", null, null, null, 60],
  ]);
  assert.equal(order.amount, "60");
  assert.equal(order.lines.length, 1);
  assert.deepEqual(order.mismatches, []);
});

test("text amounts follow the decimal mark of the reader", () => {
  const rows = (one, two) => [
    ["Descrizione", "Qtà", "Prezzo", "Totale"],
    ["Consulenza", "1", one, one],
    ["Totale", "", "", two],
  ];
  assert.equal(read(rows("€ 1.250,50", "1.250,50 €")).order.amount, "1250.5");
  assert.equal(
    read(rows("$1,250.50", "1,250.50"), { decimalMark: "." }).order.amount,
    "1250.5",
  );
});

test("titles inside the table name the rows below them", () => {
  const { order } = read([
    ["Descrizione", "Quantità", "Prezzo", "Importo"],
    ["Allestimento", null, null, null],
    ["Pannelli", 2, 50, 100],
    ["Subtotale", null, null, 100],
    ["Serata", null, null, null],
    ["Catering", 1, 80, 80],
    ["Subtotale", null, null, 80],
    ["Totale", null, null, 180],
  ]);
  assert.deepEqual(
    order.lines.map(({ category }) => category),
    ["Allestimento", "Serata"],
  );
  assert.deepEqual(order.mismatches, []);
});

test("dated rows are a list of expenses", () => {
  const found = read([
    ["Data", "Descrizione", "Categoria", "Importo"],
    ["02/12/2026", "Treno Roma–Milano", "", "68,00"],
    ["2026-12-04", "Cena con il cliente", "Pasti", 41.2],
    ["05/12/2026", "Da verificare", "", "?"],
  ]);
  assert.equal(found.kind, "list");
  assert.deepEqual(
    found.list.map(({ day, amount, category }) => [day, amount, category]),
    [
      ["2026-12-02", "68", "Travel"],
      ["2026-12-04", "41.2", "Pasti"],
    ],
  );
  assert.deepEqual(found.order.skipped, [4]);
});

test("the sheet with the table is found among the others", () => {
  const found = readWorkbook([
    { name: "Note", rows: [["Promemoria"], ["Chiamare Luca"]] },
    {
      name: "Ordine",
      rows: [
        ["Prodotto", "Pezzi", "Costo unitario"],
        ["Viti", 200, 0.015],
      ],
    },
  ]);
  assert.equal(found.sheet, "Ordine");
  assert.deepEqual(sums(found), [["item", "Materials", "3"]]);
  assert.equal(readWorkbook([{ name: "Vuoto", rows: [] }]), null);
  assert.equal(read([["Ciao"], ["Solo parole"]]), null);
});

test("impossible days are refused", () => {
  assert.equal(readDay("31/02/2026"), null);
  assert.equal(readDay("7.1.27"), "2027-01-07");
  assert.equal(readDay(45000), null);
});

test("the example order of every language is read in full", async () => {
  const { default: readXlsxFile } = createRequire(
    new URL("../frontend/package.json", import.meta.url),
  )("read-excel-file/universal-single-thread");
  for (const language of ["en", "it", "es", "fr", "de"]) {
    const file = await readFile(
      new URL(
        `../frontend/public/examples/order-${language}.xlsx`,
        import.meta.url,
      ),
    );
    const sheets = await readXlsxFile(new Uint8Array(file).buffer);
    const found = readWorkbook(
      sheets.map(({ sheet, data }) => ({ name: sheet, rows: data })),
    );
    assert.equal(found.kind, "order", language);
    assert.equal(found.order.amount, "1520.36", language);
    assert.equal(found.order.supplier, "Officina Verdi", language);
    assert.equal(found.order.day, "2026-12-14", language);
    assert.deepEqual(found.order.mismatches, [], language);
    assert.deepEqual(
      found.order.lines.map(({ category }) => category),
      [
        "Hardware",
        "Furniture",
        "Office supplies",
        "Software",
        "Shipping and fees",
        "Discounts",
        "Taxes",
      ],
      language,
    );
  }
});

test("the complex order of the demonstration holds together", async () => {
  const { default: readBook } =
    await import("../frontend/node_modules/read-excel-file/universal-single-thread/index.js");
  const bytes = await readFile("scripts/demo/complex-order.xlsx");
  const sheets = await readBook(new Uint8Array(bytes).buffer);
  const { sheet, kind, order } = readWorkbook(
    sheets.map(({ sheet: name, data }) => ({ name, rows: data })),
  );
  assert.deepEqual([sheet, kind], ["Ordine 2026-118", "order"]);
  assert.equal(order.supplier, "Officina Meccanica Verdi S.r.l.");
  assert.equal(order.amount, "31543.27");
  assert.deepEqual(order.mismatches, []);
  assert.deepEqual(
    order.lines
      .filter(({ kind }) => kind !== "item")
      .map(({ kind, amount }) => [kind, amount]),
    [
      ["discount", "-538.33"],
      ["charge", "380"],
      ["tax", "3867.05"],
      ["tax", "918.06"],
    ],
  );
});

test("several tables with the same heads make one order", () => {
  const heads = ["Bezeichnung", "Menge", "Einzelpreis", "Rabatt %", "Gesamt"];
  const { order } = read([
    ["Bestellung Nr. 88"],
    ["Materialien"],
    heads,
    ["Eichenplatte", 3, 210.5, 5, 599.93],
    ["Zwischensumme", null, null, null, 599.93],
    ["Dienstleistungen"],
    heads,
    ["Zuschnitt", 5, 38, null, 190],
    ["Zwischensumme", null, null, null, 190],
    ["Nettobetrag", null, null, null, 789.93],
    ["MwSt. 19 %", null, null, null, 150.09],
    ["Gesamtbetrag", null, null, null, 940.02],
  ]);
  assert.deepEqual(sums({ order }), [
    ["item", "Materialien", "599.93"],
    ["item", "Dienstleistungen", "190"],
    ["tax", "Taxes", "150.09"],
  ]);
  assert.deepEqual(order.mismatches, []);
});

test("quantities with a unit and prices with the tax inside are read", () => {
  const { order } = read([
    ["Ditta", "Termoidraulica Rossi"],
    ["del", "18/12/2026"],
    [
      "Articolo",
      "Quantità",
      "Prezzo IVA incl.",
      "Aliquota IVA",
      "Importo IVA incl.",
    ],
    ["Caldaia", "1 pz", "1.952,00 €", "22%", "1.952,00 €"],
    ["   compresa di staffa"],
    ["Reso valvola", "-1 pz", "24,40 €", "22%", "-24,40 €"],
    ["Manodopera", "16 h", "35,20 €/h", "10%", "563,20 €"],
    [null, null, null, "Totale IVA incl.", "2.490,80 €"],
  ]);
  assert.deepEqual(
    [order.supplier, order.day],
    ["Termoidraulica Rossi", "2026-12-18"],
  );
  assert.deepEqual(
    order.lines.map(({ description, quantity, unit_price, amount }) => [
      description,
      quantity,
      unit_price,
      amount,
    ]),
    [
      ["Caldaia compresa di staffa", "1", "1600", "1600"],
      ["Reso valvola", null, "20", "-20"],
      ["Manodopera", "16", "32", "512"],
      ["", null, null, "347.6"],
      ["", null, null, "51.2"],
    ],
  );
  assert.equal(order.amount, "2490.8");
  assert.deepEqual(order.mismatches, []);
});

test("a statement lists what goes out, and leaves out what comes in", () => {
  const at = (day) => new Date(Date.UTC(2026, 11, day));
  const { kind, list } = read([
    [
      "Data operazione",
      "Data valuta",
      "Descrizione",
      "Entrate",
      "Uscite",
      "Saldo",
    ],
    [at(1), at(1), "Saldo iniziale", null, null, 5000],
    [at(2), at(2), "Bolletta energia", null, 182.4, 4817.6],
    [at(5), at(6), "Bonifico da cliente", 1200, null, 6017.6],
    [at(9), at(9), "Carburante", null, 65, 5952.6],
    [null, null, "Totale", 1200, 247.4, null],
  ]);
  assert.equal(kind, "list");
  assert.deepEqual(
    list.map(({ description, day, amount }) => [description, day, amount]),
    [
      ["Bolletta energia", "2026-12-02", "182.4"],
      ["Carburante", "2026-12-09", "65"],
    ],
  );
});

test("an invoice in English keeps its columns apart", () => {
  const { order } = read(
    [
      ["INVOICE INV-7781", "Date:", new Date(Date.UTC(2026, 10, 20))],
      [
        "Item #",
        "Item description",
        "Qty",
        "Unit price",
        "Disc.",
        "Line total",
      ],
      ["A-1", "Standing desk", 2, "$499.00", "10%", "$898.20"],
      [null, "TOTAL", null, null, null, "$898.20"],
    ],
    { decimalMark: "." },
  );
  assert.equal(order.title, "INVOICE INV-7781");
  assert.deepEqual(
    [order.lines[0].code, order.lines[0].description, order.currency],
    ["A-1", "Standing desk", "USD"],
  );
  assert.deepEqual(order.mismatches, []);
});
