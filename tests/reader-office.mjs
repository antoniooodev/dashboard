// Checks the window of documents with Word, Excel, PowerPoint and tables, and
// what a colleague who only reads may do. Files need the services that
// documents.mjs names.
import assert from "node:assert/strict";
import { complexOrder, fixture, library, until } from "./helpers/documents.mjs";
import { check, finish, origin, problems, watch } from "./helpers/faldone.mjs";

try {
  const {
    workspace,
    folder,
    peer,
    page,
    put,
    read,
    revision,
    found,
    show,
    save,
  } = await library();

  // A Word document is written in place, and stays a Word document.
  const letter = await put("contratto.docx", await fixture("contract.docx"));
  let window = await show("contratto.docx", letter);
  // The first one is the head of the page. A click at its end puts the caret.
  const title = window.getByText("Contratto di fornitura").nth(1);
  const { width, height } = await title.boundingBox();
  await title.click({ position: { x: width - 2, y: height / 2 } });
  await page.keyboard.type(" quadro");
  await window.getByText("Modificato").waitFor();
  await check(page, "reader-word");
  await save(window, letter, 2);
  assert.deepEqual(await found("fornitura quadro"), [letter]);

  // A workbook: another value in a cell, and the formulas follow.
  const book = await put("ordine.xlsx", await complexOrder());
  window = await show("ordine.xlsx", book);
  await window.getByRole("button", { name: "Ordine 2026-118" }).click();
  await page.waitForTimeout(400);
  const grid = await window.getByRole("grid").boundingBox();
  const cell = window.getByLabel(/^Contenuto della cella/);
  /** Writes in the cell under a point of the grid. */
  const write = async (x, y, before, after) => {
    await page.mouse.click(grid.x + x, grid.y + y);
    await until(
      async () => (await cell.inputValue()) === before,
      `The cell with ${before} must be selected.`,
    );
    await cell.fill(after);
    await cell.press("Enter");
  };
  await write(300, 56, "Officina Meccanica Verdi S.r.l.", "Officina Bianchi");
  await write(620, 255, "12,0", "24");
  await window.getByText("Modificato").waitFor();
  // Twice the beams cost twice as much, without their discount of 10%.
  await page.mouse.click(grid.x + 1060, grid.y + 255);
  await until(
    async () => (await cell.inputValue()).startsWith("="),
    "The cell of the price keeps its formula.",
  );
  await check(page, "reader-sheet");
  await save(window, book, 2);
  assert.deepEqual(await found("Officina Bianchi"), [book]);
  const { default: readBook } = await import(
    new URL(
      "../frontend/node_modules/read-excel-file/universal-single-thread/index.js",
      import.meta.url,
    )
  );
  const stored = await read(book);
  const order = (await readBook(new Uint8Array(stored).buffer)).find(
    ({ sheet }) => sheet === "Ordine 2026-118",
  ).data;
  assert.equal(order[11][3], 24);
  assert.equal(order[11][7], 3985.2, "The formula follows its quantity.");

  // Presentations are for looking at.
  const slides = await put("stato.pptx", await fixture("slides.pptx"));
  window = await show("stato.pptx", slides);
  await window.getByText("1 / 3").waitFor();
  assert.equal(await window.getByRole("button", { name: "Salva" }).count(), 0);
  await check(page, "reader-slides");

  // Text and tables, with earlier versions in the details.
  const table = await put("listino.csv", "Voce;Prezzo\nTrave;184,50\n");
  await page.goto(`${origin}/documenti?w=${workspace}&place=folder:${folder}`);
  await page
    .getByRole("button", { name: /listino\.csv/ })
    .first()
    .dblclick();
  window = page.getByRole("dialog", { name: "listino.csv", exact: true });
  await window.getByRole("cell", { name: "Trave" }).waitFor();
  await window.getByRole("button", { name: "Testo", exact: true }).click();
  await window
    .getByLabel("Testo del file")
    .fill("Voce;Prezzo\nPiastra;27,90\n");
  await page.goBack();
  await window.getByText("Vuoi conservare le modifiche").waitFor();
  await window
    .getByRole("alert")
    .getByRole("button", { name: "Salva", exact: true })
    .click();
  await window.waitFor({ state: "detached" });
  assert.equal(await revision(table), 2);
  window = await show("listino.csv", table);
  await window.getByRole("cell", { name: "Piastra" }).waitFor();
  await window.getByRole("button", { name: "Dettagli" }).click();
  await window.getByRole("button", { name: "Versioni" }).click();
  await window
    .getByRole("button", { name: "Ripristina la versione 1" })
    .click();
  await window.getByRole("cell", { name: "Trave" }).waitFor();
  await check(page, "reader-table");

  // A colleague with read access changes only a copy of their own.
  const other = await watch(peer.context);
  window = await show("listino.csv", table, other);
  assert.equal(
    await window.getByRole("button", { name: "Salva", exact: true }).count(),
    0,
  );
  await window.getByRole("button", { name: "Testo", exact: true }).click();
  await window.getByLabel("Testo del file").fill("Voce\nMia\n");
  await window.getByRole("button", { name: "Salva una copia" }).click();
  await until(
    async () => !other.url().includes(table),
    "The copy opens in place of the file.",
  );
  await other
    .getByRole("dialog", { name: "listino.csv" })
    .getByRole("cell", { name: "Mia" })
    .waitFor();
  assert.equal(await revision(table), 3);

  // Dark theme and phones.
  await page.goto(`${origin}/documenti?w=${workspace}&place=folder:${folder}`);
  await page.getByRole("button", { name: "Passa al tema scuro" }).click();
  window = await show("ordine.xlsx", book);
  await window.getByRole("button", { name: "Ordine 2026-118" }).waitFor();
  await page.waitForTimeout(500);
  await check(page, "reader-sheet-dark");
  await page.setViewportSize({ width: 390, height: 844 });
  await check(page, "phone-reader-sheet");
  window = await show("contratto.docx", letter);
  await window.getByText("quadro").first().waitFor();
  await check(page, "phone-reader-word");

  assert.deepEqual(problems, []);
  console.log("Office reader check passed.");
} finally {
  await finish();
}
