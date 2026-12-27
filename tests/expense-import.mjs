// Checks that Spese reads orders and lists of expenses from spreadsheets.
import assert from "node:assert/strict";
import {
  check,
  finish,
  origin,
  owner,
  problems,
  signIn,
  watch,
} from "./helpers/faldone.mjs";
import { workbook } from "../scripts/demo/workbook.mjs";
import { complexOrder } from "./helpers/documents.mjs";

const sheetType =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const order = workbook({
  Note: [["Ordine per il nuovo ufficio"]],
  Ordine: [
    ["Ordine n. 2031"],
    ["Fornitore:", "Officina Verdi"],
    ["Data", new Date(Date.UTC(2026, 11, 3))],
    [],
    ["Codice", "Descrizione", "Q.tà", "Prezzo unitario (€)", "Importo"],
    ["M27", "Monitor 27 pollici", 3, 249.9, { formula: "C6*D6", value: 749.7 }],
    ["S10", "Sedia ergonomica", 2, 180, { formula: "C7*D7", value: 360 }],
    ["C05", "Carta A4", 10, 4.35, { formula: "C8*D8", value: 43.5 }],
    [null, "Spedizione", null, null, 25],
    [null, "Sconto fedeltà", null, null, -50],
    [null, "Imponibile", null, null, { formula: "SUM(E6:E10)", value: 1128.2 }],
    [null, "IVA 22%", null, null, { formula: "E11*0.22", value: 248.2 }],
    [null, "Totale", null, null, { formula: "E11+E12", value: 1376.4 }],
  ],
});
const wrong = workbook({
  Foglio1: [
    ["Prodotto", "Quantità", "Prezzo", "Totale"],
    ["Cavo USB", 4, 5, 25],
    ["Totale", null, null, 25],
  ],
});
const list =
  "Data;Descrizione;Categoria;Importo\n02/12/2026;Treno Roma-Milano;;68,00\n04/12/2026;Cena con il cliente;Pasti;41,20\n;Senza data;;5,00\n";
const plain = (text) => text.replace(/\s/g, " ");

try {
  const writer = await signIn();
  const peer = await signIn();
  const workspace = (await writer.call("GET", "me")).workspaces.find(
    ({ name }) => name === "Studio Atlas",
  ).id;
  const base = `workspaces/${workspace}/finance/expenses`;
  const page = await watch(writer.context);
  await page.goto(`${origin}/spese?w=${workspace}&month=2026-12`);
  /** The sheet that closes has a picker of its own, so this one comes first. */
  const openImport = async () => {
    // An open window covers the button of the page.
    const open = page.locator(".sheet:not([data-leaving])");
    for (let left = await open.count(); left > 0; left--) {
      await page.keyboard.press("Escape");
      await page.waitForTimeout(400);
    }
    await page.getByRole("button", { name: "Da Excel" }).click();
    await page
      .getByRole("heading", { name: "Spese da un foglio di calcolo" })
      .waitFor();
  };
  await openImport();
  const sheet = page.locator(".sheet").last();
  const choose = (name, mimeType, buffer) =>
    sheet.locator('input[type="file"]').setInputFiles({
      name,
      mimeType,
      buffer: Buffer.from(buffer),
    });

  const download = page.waitForEvent("download");
  await sheet
    .getByRole("link", { name: "Scarica un ordine di esempio" })
    .click();
  assert.equal((await download).suggestedFilename(), "Ordine di esempio.xlsx");
  await choose("foto.png", "image/png", "no");
  await sheet.getByText("Scegli un file Excel o CSV.").waitFor();
  await choose("rotto.xlsx", sheetType, "non è un file di Excel");
  await sheet.getByText("Impossibile leggere questo file").waitFor();

  // A sum that does not hold is pointed out before anything is saved.
  await choose("cavi.xlsx", sheetType, wrong);
  await sheet.getByText("Conti da controllare").waitFor();
  assert.match(
    plain(await sheet.locator(".workbook-check").innerText()),
    /Riga 2: Quantità per prezzo fa 20,00 €, il file dice 25,00 €\./,
  );
  await check(page, "expense-import-check");

  await choose("ordine-2031.xlsx", sheetType, order);
  await sheet.getByRole("heading", { name: /1376,40|1\.376,40/ }).waitFor();
  assert.equal(await sheet.locator(".workbook-check").count(), 0);
  assert.equal(
    await sheet.getByLabel("Per cosa").inputValue(),
    "Ordine n. 2031, Officina Verdi",
  );
  const groups = () => sheet.locator(".expense-lines tbody th").allInnerTexts();
  assert.deepEqual(await groups(), [
    "Hardware",
    "Arredo",
    "Cancelleria",
    "Spedizione e commissioni",
    "Sconti",
    "Imposte",
  ]);
  await sheet.getByLabel("Categoria di Carta A4").selectOption("Materials");
  assert.ok((await groups()).includes("Materiali"));
  await check(page, "expense-import");
  await sheet.getByRole("button", { name: "Salva la spesa" }).click();
  await sheet.getByRole("heading", { name: "Che cosa contiene" }).waitFor();
  await check(page, "expense-lines");
  const id = new URL(page.url()).searchParams
    .getAll("sheet")
    .find((one) => one.startsWith("expense:"))
    .slice(8);
  const saved = await writer.call("GET", `${base}/${id}/lines`);
  assert.equal(saved.length, 6);
  assert.equal(saved.find(({ code }) => code === "C05").category, "Materiali");
  const { rows } = await owner.query(
    "SELECT amount::text,spent_on::text FROM expense_drafts WHERE id=$1",
    [id],
  );
  assert.equal(Number(rows[0].amount), 1376.4);
  assert.equal(rows[0].spent_on, "2026-12-03");
  // The lines of a draft belong to who wrote it.
  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [workspace, peer.id],
  );
  assert.deepEqual(await peer.call("GET", `${base}/${id}/lines`), []);

  // A long order with sections, discounts, two rates of VAT and formulas. Its
  // file stays with the expense and opens in the reader.
  await openImport();
  await choose("Ordine 2026-118.xlsx", sheetType, await complexOrder());
  await sheet.getByRole("heading", { name: /31\.543,27/ }).waitFor();
  assert.equal(await sheet.locator(".workbook-check").count(), 0);
  await sheet.getByRole("button", { name: "Guarda il file" }).click();
  const reader = page.getByRole("dialog", { name: "Ordine 2026-118.xlsx" });
  await reader
    .getByRole("button", { name: "Ordine 2026-118", exact: true })
    .waitFor();
  await page.keyboard.press("Escape");
  await reader.waitFor({ state: "detached" });
  await sheet.getByRole("button", { name: "Salva la spesa" }).click();
  await sheet.getByRole("heading", { name: "Che cosa contiene" }).waitFor();
  await sheet.getByRole("button", { name: /^Ordine 2026-118\.xlsx/ }).click();
  await reader
    .getByRole("button", { name: "Ordine 2026-118", exact: true })
    .click();
  await check(page, "expense-file");
  await reader
    .getByRole("button", { name: "Chiudi Ordine 2026-118.xlsx" })
    .click();
  await reader.waitFor({ state: "detached" });
  const large = new URL(page.url()).searchParams
    .getAll("sheet")
    .find((one) => one.startsWith("expense:"))
    .slice(8);
  const parts = await writer.call("GET", `${base}/${large}/lines`);
  assert.equal(
    Math.round(
      parts.reduce((all, { amount }) => all + Number(amount), 0) * 100,
    ),
    3154327,
  );

  await openImport();
  await choose("spese.csv", "text/csv", list);
  await sheet.getByRole("button", { name: "Aggiungi 2 spese" }).waitFor();
  await sheet
    .getByText("Righe lasciate fuori, senza data o senza importo: 4.")
    .waitFor();
  await check(page, "expense-import-list");
  await sheet.getByRole("button", { name: "Aggiungi 2 spese" }).click();
  await sheet.getByRole("heading", { name: "2 spese aggiunte" }).waitFor();
  await page.getByText("Treno Roma-Milano").first().waitFor();
  assert.deepEqual(problems, []);
} finally {
  await finish();
}
