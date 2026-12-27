// Checks the window of documents with PDFs and pictures: writing, signing, and
// the recognition of text. Files need the services that documents.mjs names.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { contract, fixture, library, until } from "./helpers/documents.mjs";
import { check, finish, origin, problems } from "./helpers/faldone.mjs";

const { PDFDocument, PDFName } = createRequire(
  new URL("../frontend/package.json", import.meta.url),
)("@cantoo/pdf-lib");
const subtype = PDFName.of("Subtype");

try {
  const { workspace, folder, page, put, read, found, reader, show, save } =
    await library();

  // A PDF: its own words are written again, and a signature goes on it.
  const agreement = await put("accordo.pdf", contract());
  let window = await show("accordo.pdf", agreement);
  /** Where a point of the first page is, counted from its lower left corner. */
  const pointOf = async (within) => {
    const viewer = within.locator("embedpdf-viewer");
    let box;
    await until(async () => {
      box = await viewer.evaluate((host) => {
        for (const node of host.shadowRoot.querySelectorAll("div")) {
          const { x, y, width, height } = node.getBoundingClientRect();
          if (width > 200 && Math.abs(height / width - 842 / 595) < 0.01)
            return { x, y, width };
        }
      });
      return box !== undefined;
    }, "The first page must show.");
    const scale = box.width / 595;
    return (x, y) => [box.x + x * scale, box.y + (842 - y) * scale];
  };
  let point = await pointOf(window);
  await page.waitForTimeout(500);
  await check(page, "reader-pdf");
  await page.mouse.move(...point(58, 704));
  await page.mouse.down();
  await page.mouse.move(...point(120, 704), { steps: 4 });
  await page.mouse.move(...point(190, 704), { steps: 4 });
  await page.mouse.up();
  await window.getByRole("button", { name: "Cambia il testo" }).first().click();
  await window.getByText("Modificato").waitFor();
  await window.locator('[contenteditable="true"]').waitFor();
  await page.waitForTimeout(300);
  await page.keyboard.type("Intesa rivista");
  await check(page, "reader-pdf-text");

  await window.getByRole("button", { name: "Firma", exact: true }).click();
  await window.getByRole("button", { name: /Nuova firma/ }).click();
  const signing = window.getByRole("dialog").filter({ hasText: "Nuova firma" });
  await signing.getByPlaceholder("Il tuo nome").fill("Anna Verdi");
  const pad = await signing.locator("canvas").first().boundingBox();
  await page.mouse.move(pad.x + 40, pad.y + 60);
  await page.mouse.down();
  for (let at = 0; at < 24; at++)
    await page.mouse.move(pad.x + 40 + at * 9, pad.y + 60 + Math.sin(at) * 25);
  await page.mouse.up();
  await check(page, "reader-pdf-sign");
  await signing.getByRole("button", { name: "Salva" }).click();
  await signing.waitFor({ state: "detached" });
  await page.waitForTimeout(500);
  // The signature follows the pointer until it is put on the page.
  await window
    .getByRole("button", { name: "Firma", exact: true })
    .nth(1)
    .click();
  point = await pointOf(window);
  await page.mouse.move(...point(150, 450));
  await page.mouse.move(...point(200, 500), { steps: 4 });
  await page.waitForTimeout(300);
  await page.mouse.down();
  await page.waitForTimeout(60);
  await page.mouse.up();
  await page.waitForTimeout(900);
  await check(page, "reader-pdf-signatures");

  // Leaving with changes asks first, from the button and from Back.
  const question = window.getByText("Vuoi conservare le modifiche");
  await window.getByRole("button", { name: "Chiudi accordo.pdf" }).click();
  await question.waitFor();
  await window.getByRole("button", { name: "Continua a scrivere" }).click();
  await save(window, agreement, 2);
  await pointOf(window);
  await until(
    async () => (await found("Intesa rivista")).includes(agreement),
    "The new words must be found.",
  );
  assert.deepEqual(await found("Accordo sintetico"), []);
  const saved = await PDFDocument.load(await read(agreement));
  assert.deepEqual(
    (saved.getPage(0).node.Annots()?.asArray() ?? [])
      .map((entry) => String(saved.context.lookup(entry).get(subtype)))
      .sort(),
    ["/FreeText", "/Stamp"],
  );

  // The drawn signature stays in the document and not in the browser.
  const keptSignatures = () =>
    page.evaluate(
      () =>
        new Promise((resolve) => {
          const opening = indexedDB.open("embedpdf-stamps");
          opening.onsuccess = () => {
            const store = opening.result
              .transaction("libraries")
              .objectStore("libraries");
            store.count().onsuccess = ({ target }) => {
              opening.result.close();
              resolve(target.result);
            };
          };
        }),
    );
  assert.ok((await keptSignatures()) > 0);
  await window.getByRole("button", { name: "Chiudi accordo.pdf" }).click();
  await window.waitFor({ state: "detached" });
  await until(
    async () => (await keptSignatures()) === 0,
    "The signature must leave the browser.",
  );

  // A scan gets its words, which the search finds after a save.
  const scan = await put("bolla.pdf", await fixture("scan.pdf"));
  assert.deepEqual(await found("Bolla"), [scan]);
  assert.deepEqual(await found("distribuzione"), []);
  window = await show("bolla.pdf", scan);
  await window
    .getByRole("status")
    .getByRole("button", { name: "Riconosci il testo" })
    .click();
  await window.getByRole("button", { name: "Leggi il testo" }).click();
  await window
    .getByText("La merce viaggia a rischio del destinatario")
    .waitFor({ timeout: 40_000 });
  await check(page, "reader-scan");
  await save(window, scan, 2);
  await pointOf(window);
  assert.deepEqual(await found("distribuzione"), [scan]);

  // A picture becomes a PDF to write on and sign.
  const photo = await put("foto.png", await fixture("scan.png"));
  window = await show("foto.png", photo);
  await window.getByRole("button", { name: "Scrivi e firma" }).click();
  await reader("foto.pdf").locator("embedpdf-viewer").waitFor();

  await pointOf(reader("foto.pdf"));

  // Dark theme and phones.
  await page.goto(`${origin}/documenti?w=${workspace}&place=folder:${folder}`);
  await page.getByRole("button", { name: "Passa al tema scuro" }).click();
  await show("accordo.pdf", agreement);
  await pointOf(reader("accordo.pdf"));
  await page.waitForTimeout(500);
  await check(page, "reader-dark");
  await page.setViewportSize({ width: 390, height: 844 });
  await check(page, "phone-reader");

  assert.deepEqual(problems, []);
  console.log("Reader check passed.");
} finally {
  await finish();
}
