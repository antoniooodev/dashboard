// Checks the Documenti screen, note writing and files, with two people.
// File steps need object storage and an antivirus service, or the double in
// tests/helpers/storage-double.mjs.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  check,
  finish,
  newVisitor,
  origin,
  owner,
  problems,
  signIn,
  watch,
} from "./helpers/faldone.mjs";
import { rejectedText } from "./helpers/rejected-text.mjs";

const text = (value) => ({ type: "text", text: value });
const paragraph = (value) => ({ type: "paragraph", content: [text(value)] });
/** A PDF with two empty pages and a valid cross-reference table. */
function twoPagePdf() {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return String(offset).padStart(10, "0") + " 00000 n \n";
  });
  return Buffer.from(
    `${body}xref\n0 5\n0000000000 65535 f \n${offsets.join("")}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${body.length}\n%%EOF\n`,
  );
}
const until = async (probe, message) => {
  for (let attempt = 0; attempt < 80; attempt++) {
    if (await probe()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(message);
};

try {
  const reader = await signIn();
  const peer = await signIn();
  const workspace = (await reader.call("GET", "me")).workspaces.find(
    ({ name }) => name === "Studio Atlas",
  ).id;
  const base = "workspaces/" + workspace;
  const { projects } = await reader.call("GET", base + "/overview");
  const { id: portal } = projects.find(
    ({ name }) => name === "Portale clienti",
  );
  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [workspace, peer.id],
  );
  await owner.query("UPDATE identities SET name='Ada Sintetica' WHERE id=$1", [
    peer.id,
  ]);
  const note = (id) => reader.call("GET", `${base}/notes/${id}`);
  const address = (query = "") =>
    `${origin}/documenti?w=${workspace}${query && "&" + query}`;

  const page = await watch(reader.context);
  const library = page.getByRole("region", { name: "Documenti", exact: true });
  const sheet = (name) => page.getByRole("dialog", { name, exact: true });
  const editor = page.locator(".ProseMirror");
  const row = (name) => library.getByRole("button", { name });
  /** On the desk a click selects, and two open. In a list one click opens. */
  const show = async (name) => {
    const found = row(name);
    if ((await found.getAttribute("class")) === "desk-icon")
      await found.dblclick();
    else await found.click();
  };
  const openId = () =>
    new URL(page.url()).searchParams.getAll("sheet").at(-1).split(":")[1];

  // The menu leads here. A new note asks its title first, then the cursor waits
  // in its text.
  await page.goto(origin + "/settimana");
  await page.getByRole("link", { name: "Documenti", exact: true }).click();
  await library
    .getByRole("button", { name: "Nuovo documento", exact: true })
    .click();
  const draft = sheet("Nuovo documento");
  await draft.getByLabel("Titolo", { exact: true }).fill("Decisioni sul login");
  await check(page, "documents-new");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() =>
    document.activeElement?.matches(".ProseMirror"),
  );
  await page.keyboard.type("Una sola pagina per tutti.");
  await page.keyboard.press("Enter");
  // Escape closes the list of formats first, and the sheet stays open.
  await page.keyboard.type("/tit");
  await page.locator(".note-slash").waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".note-slash").waitFor({ state: "detached" });
  for (const _ of "/tit") await page.keyboard.press("Backspace");
  await page.keyboard.type("/check");
  await page.getByRole("option", { name: "Checklist" }).waitFor();
  await page.keyboard.press("Enter");
  await page.keyboard.type("Scrivere i testi");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Provare gli errori");
  const login = openId();
  await until(
    async () => (await note(login)).content.includes("Provare gli errori"),
    "The note must save by itself.",
  );
  const items = editor.locator("[data-check]");
  assert.equal(await items.count(), 2);
  await items.first().click({ position: { x: 8, y: 12 } });
  await editor.locator('[data-check="true"]').waitFor();
  await sheet("Decisioni sul login")
    .getByText("Salvata", { exact: true })
    .waitFor();
  await row(/^Nota Decisioni sul login/).waitFor();
  await check(page, "documents-note");

  // Signs of Markdown become formats, and the toolbar and the keys do too.
  const { id: format } = await reader.create(base + "/notes", {
    title: "Prove di forma",
    content: "Prima riga.",
    parent_id: null,
    tags: [],
  });
  await page.goto(address("sheet=note:" + format));
  await editor.getByText("Prima riga.").click();
  await page.waitForTimeout(80);
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("## Accordi");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Una **forte** e ==utile== parola.");
  await editor.locator("h2", { hasText: "Accordi" }).waitFor();
  await editor.locator("strong", { hasText: /^forte$/ }).waitFor();
  await editor.locator("mark", { hasText: /^utile$/ }).waitFor();
  await page.keyboard.press("Enter");
  await page.keyboard.type("- Primo punto");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Secondo punto");
  assert.equal(await editor.locator("ul li").count(), 2);
  const tools = sheet("Prove di forma").getByRole("toolbar", {
    name: "Formato",
  });
  await editor.getByText("Prima riga.").dblclick({ position: { x: 12, y: 8 } });
  await page.waitForTimeout(80);
  await tools.getByRole("button", { name: "Grassetto" }).click();
  await editor.locator("strong", { hasText: "Prima" }).waitFor();
  // A link needs a safe address.
  await page.keyboard.press("ControlOrMeta+k");
  const linked = page.getByLabel("Indirizzo del link");
  await linked.fill("javascript:alert(1)");
  await page.keyboard.press("Enter");
  assert.equal(await editor.locator("a").count(), 0);
  await linked.fill("https://example.org/accordi");
  await page.keyboard.press("Enter");
  await editor.locator('a[href="https://example.org/accordi"]').waitFor();
  // The block with the cursor moves with the keys.
  await page.keyboard.press("Alt+ArrowDown");
  await page.waitForFunction(
    () => document.querySelector(".ProseMirror > *").tagName === "H2",
  );
  await until(async () => {
    const { content } = await note(format);
    return ["Accordi", "forte", "utile", "Secondo punto"].every((word) =>
      content.includes(word),
    );
  }, "The formats must be saved.");
  await check(page, "documents-format");
  await page.reload();
  await editor.locator("mark", { hasText: "utile" }).waitFor();
  assert.equal(await editor.locator("ul li").count(), 2);
  assert.equal(
    await editor.locator("a").getAttribute("href"),
    "https://example.org/accordi",
  );
  await page.goto(address("sheet=note:" + login));
  await editor.getByText("Provare gli errori").waitFor();

  // Closing at once keeps the last words.
  await editor.locator("p").first().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Subito.");
  await page
    .locator(".sheet")
    .getByRole("button", { name: /^Chiudi/ })
    .click();
  await until(
    async () => (await note(login)).content.includes("Subito."),
    "Closing the sheet must save the last words.",
  );

  // A copy saved elsewhere asks which text to keep.
  await show(/^Nota Decisioni sul login/);
  await editor.getByText("Subito.").waitFor();
  const before = await note(login);
  await reader.call("PUT", `${base}/notes/${login}`, {
    title: before.title,
    blocks: { type: "doc", content: [paragraph("Testo dell’altra scheda")] },
    tags: before.tags,
    favorite: before.favorite,
    archived: false,
    version: before.version,
  });
  await editor.locator("p").first().click();
  await page.keyboard.type("Mio. ");
  await page.getByText("La nota è stata salvata altrove").waitFor();
  await check(page, "documents-conflict");
  await page.getByRole("button", { name: "Tieni il mio" }).click();
  await until(
    async () => (await note(login)).content.includes("Mio."),
    "The chosen text must be saved.",
  );
  const view = sheet("Decisioni sul login");
  const panel = (name) => view.getByRole("button", { name, exact: true });
  await panel("Versioni").click();
  const revisions = view.locator(".revisions > li");
  await revisions.first().getByRole("button").click();
  await view
    .locator(".revision")
    .getByText("Testo dell’altra scheda")
    .waitFor();
  await check(page, "documents-versions");
  await view.getByRole("button", { name: "Differenze da ora" }).click();
  await view.locator('[data-change="removed"]').first().waitFor();
  await view
    .locator('[data-change="added"]')
    .filter({ hasText: "Mio." })
    .waitFor();
  await view.locator('[data-change="added"]').first().scrollIntoViewIfNeeded();
  await check(page, "documents-changes");
  await view
    .getByRole("button", { name: "Ripristina questa versione" })
    .click();
  await editor.getByText("Testo dell’altra scheda").waitFor();
  await until(
    async () => (await note(login)).content === "Testo dell’altra scheda",
    "A restored version must be saved.",
  );

  // Favorites, labels and comments.
  await panel("Preferita").click();
  await panel("Altro").click();
  await view.getByLabel(/Etichette/).fill("accesso, web");
  await view.getByLabel(/Etichette/).blur();
  await until(async () => {
    const saved = await note(login);
    return saved.favorite && saved.tags.join() === "accesso,web";
  }, "Favorite and labels must be saved.");
  await panel("Commenti").click();
  await view.getByLabel("Scrivi un commento").fill("Da rivedere insieme.");
  await view.getByRole("button", { name: "Commenta" }).click();
  await view.locator(".remarks").getByText("Da rivedere insieme.").waitFor();

  // Attached files open in the reader, and lead back to the note.
  await panel("File").click();
  await view.getByLabel("File da allegare").setInputFiles({
    name: "schizzo.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Schizzo sintetico"),
  });
  await view.getByRole("button", { name: /^schizzo\.txt/ }).click();
  const attached = page.getByRole("dialog", { name: "schizzo.txt" });
  await attached.getByText("Schizzo sintetico").waitFor();
  await check(page, "documents-attachment");
  await attached.getByRole("button", { name: "Dettagli" }).click();
  await attached.getByRole("button", { name: "Apri la nota" }).waitFor();
  await page.goBack();
  await view.getByRole("button", { name: "Togli schizzo.txt" }).click();
  await view
    .getByRole("button", { name: "Elimina per sempre schizzo.txt" })
    .click();
  await view.getByText("Il file non si potrà più recuperare.").waitFor();
  await view
    .locator(".note-panels")
    .getByRole("button", { name: "Annulla" })
    .click();
  await view.getByRole("button", { name: "Ripristina schizzo.txt" }).click();
  // The box changes only when the service confirms who can see the file.
  const visible = view.getByLabel(/Lo vede anche chi legge la nota/);
  await visible.click();
  await until(() => visible.isChecked(), "The file must be shared.");

  // An invited person writes in the same note.
  assert.equal(
    (
      await peer.context.request.get(`${origin}/api/v1/${base}/notes/${login}`)
    ).status(),
    404,
  );
  await panel("Chi la vede").click();
  await view.getByRole("button", { name: "Persone scelte" }).click();
  await view.getByLabel("Ada Sintetica").selectOption("edit");
  await view.getByRole("button", { name: "Salva", exact: true }).click();
  const together = page.getByText("Nota scritta insieme");
  await together.waitFor();
  const other = await watch(peer.context);
  await other.goto(address("sheet=note:" + login));
  const theirs = other.locator(".ProseMirror");
  await theirs.getByText("Testo dell’altra scheda").click();
  await other.keyboard.press("End");
  await other.keyboard.type(" Scrive Ada.");
  await editor.getByText("Scrive Ada.").waitFor();
  await editor.locator("p").first().click();
  await page.keyboard.type(" Risponde.");
  await theirs.getByText(/Scrive Ada\..*Risponde\./).waitFor();
  assert.equal(await other.getByLabel("Titolo della nota").count(), 0);
  await check(page, "documents-together");
  const live = `${origin}/api/v1/${base}/notes/${login}/collaboration`;
  /** Lets two people save at the same moment, each from an older text. */
  async function saveAtOnce(write) {
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    let writing = 0;
    const hold = async (route) => {
      if (route.request().method() === "PUT" && ++writing <= 2) {
        if (writing === 2) release();
        await gate;
      }
      await route.continue();
    };
    for (const tab of [page, other]) await tab.route(live, hold);
    const answers = Promise.all(
      [page, other].map((tab) =>
        tab.waitForResponse(
          (response) =>
            response.url() === live && response.request().method() === "PUT",
        ),
      ),
    );
    await write();
    assert.deepEqual(
      (await answers).map((response) => response.status()).sort(),
      [200, 409],
    );
    for (const tab of [page, other]) await tab.unroute(live, hold);
  }
  const append = async (tab, paragraph, words) => {
    await paragraph.click();
    await paragraph.evaluate((element) =>
      getSelection().collapse(element, element.childNodes.length),
    );
    if (words) await tab.keyboard.insertText(words);
  };
  // Different paragraphs merge, even when both people save at once.
  await append(page, editor.locator("p").last(), "");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("Seconda riga.");
  await theirs.getByText("Seconda riga.").waitFor();
  await saveAtOnce(async () => {
    await append(page, editor.locator("p").first(), " Alto.");
    await append(other, theirs.locator("p").last(), " Basso.");
  });
  for (const where of [editor, theirs]) {
    await where.getByText(/Alto\./).waitFor();
    await where.getByText(/Basso\./).waitFor();
  }
  // Two people change the same words at once: one text waits for its author.
  await saveAtOnce(async () => {
    await append(page, editor.locator("p").first(), " Uno.");
    await append(other, theirs.locator("p").first(), " Due.");
  });
  const overlap = "Qualcuno ha cambiato lo stesso punto mentre scrivevi";
  const refused = await Promise.any(
    [page, other].map(async (tab) => {
      await tab.getByText(overlap).waitFor();
      return tab;
    }),
  );
  await refused
    .getByRole("button", { name: "Carica il testo attuale" })
    .click();
  await refused.getByText(overlap).waitFor({ state: "detached" });
  await until(
    async () => (await editor.innerText()) === (await theirs.innerText()),
    "Both people must read the same text again.",
  );
  // A name after @ notifies a person who can read the note.
  await panel("Commenti").click();
  await view.getByLabel("Scrivi un commento").fill("Che ne pensi ");
  await view.getByLabel("Scrivi un commento").press("End");
  await page.keyboard.type("@Ada");
  await view.getByRole("option", { name: "Ada Sintetica" }).waitFor();
  await page.keyboard.press("Enter");
  await view.getByRole("button", { name: "Commenta" }).click();
  await view
    .locator(".remarks")
    .getByText("Che ne pensi @Ada Sintetica")
    .waitFor();
  const { items: notices } = await peer.call(
    "GET",
    "me/notifications?workspace=" + workspace,
  );
  assert.equal(notices.filter(({ kind }) => kind === "note_mention").length, 1);
  await check(other, "documents-invited");

  // A subpage opens beside its parent, which becomes a spine.
  await panel("Altro").click();
  await view.getByRole("button", { name: "Nuova sottopagina" }).click();
  await sheet("Senza titolo").waitFor();
  await sheet("Senza titolo")
    .getByLabel("Titolo della nota")
    .fill("Testi della pagina");
  await until(
    async () =>
      openId() !== login && (await note(openId())).parent_id === login,
    "The new note must belong to its parent.",
  );
  // The subpage moves out of its parent, and templates start other notes.
  const child = sheet("Testi della pagina");
  await child.getByRole("button", { name: "Altro", exact: true }).click();
  await child.getByText("Contiene questa nota").waitFor();
  await child.getByLabel("Sta dentro").selectOption("");
  await child.getByRole("button", { name: "Sposta la nota" }).click();
  await until(
    async () => (await note(openId())).parent_id === null,
    "The note must leave its parent.",
  );
  await child.getByLabel("Nome del modello").fill("Pagina sintetica");
  await child.getByRole("button", { name: "Salva come modello" }).click();
  await child.getByText("Modello salvato.").waitFor();
  await check(page, "documents-more");
  const saving = page.waitForEvent("download");
  await child.getByRole("button", { name: "Scarica in HTML" }).click();
  assert.equal((await saving).suggestedFilename(), "Testi della pagina.html");
  await page.evaluate(() => {
    // The print window would stop the check.
    new MutationObserver(() => {
      const copy = document.querySelector("iframe[srcdoc]");
      if (!copy?.contentWindow || copy.dataset.seen) return;
      copy.dataset.seen = "yes";
      window.printed = copy.srcdoc;
      copy.remove();
    }).observe(document.body, { childList: true, subtree: true });
  });
  await child.getByRole("button", { name: "Stampa o salva in PDF" }).click();
  await page.waitForFunction(() =>
    window.printed?.includes("Testi della pagina"),
  );
  await page.goBack();
  await together.waitFor();
  await page.goBack();

  // Archived notes leave the list and come back.
  await page.goto(address("sheet=note:" + login));
  await together.waitFor();
  await panel("Altro").click();
  await view.getByRole("button", { name: "Archivia" }).click();
  await page.getByText("Nota archiviata").waitFor();
  await page.goto(address("place=archive"));
  await show(/^Nota Decisioni sul login/);
  await page.getByRole("button", { name: "Rimetti tra le note" }).click();
  await together.waitFor();

  // Places, kinds and search narrow the list, and the address keeps them.
  await page.goto(address());
  const place = library.getByRole("combobox", { name: "Dove cercare" });
  await place.selectOption({ label: "Preferite" });
  await row(/^Nota Testi della pagina/).waitFor({ state: "detached" });
  await row(/^Nota Decisioni sul login/).waitFor();
  await place.selectOption({ label: "Tutti i documenti" });
  await library.getByLabel("Cerca nei documenti").fill("Scrive Ada");
  await page.waitForURL(/q=Scrive/);
  await row(/^Nota Testi della pagina/).waitFor({ state: "detached" });
  await row(/^Nota Decisioni sul login/).waitFor();
  await page.reload();
  await row(/^Nota Decisioni sul login/).waitFor();
  await library.getByLabel("Cerca nei documenti").fill("nessun risultato");
  await library.getByText("Nessun documento corrisponde").waitFor();
  await library.getByLabel("Cerca nei documenti").fill("");
  await row(/^Nota Testi della pagina/).waitFor();

  // A note can start from Markdown or from a template, already shared.
  await library.getByRole("button", { name: "Nuovo documento" }).click();
  await draft.getByRole("button", { name: "Da Markdown" }).click();
  await draft.getByLabel("File Markdown da importare").setInputFiles({
    name: "Verbale.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("# Verbale\n\nPrimo punto"),
  });
  await draft
    .getByRole("region", { name: "Anteprima" })
    .getByText("Primo punto")
    .waitFor();
  await draft.getByRole("button", { name: "Inizia a scrivere" }).click();
  await sheet("Verbale").waitFor();
  await editor.getByText("Primo punto").waitFor();
  await page.goto(address("place=project:" + portal));
  await library.getByRole("button", { name: "Nuovo documento" }).click();
  await draft.getByRole("button", { name: "Pagina sintetica" }).click();
  await draft.getByLabel("Titolo", { exact: true }).fill("Nota del gruppo");
  assert.equal(await draft.getByLabel("Progetto").inputValue(), portal);
  await draft.getByRole("button", { name: "Etichette" }).click();
  await draft.getByLabel(/Etichette, separate/).fill("gruppo");
  await draft.getByRole("button", { name: "Inizia a scrivere" }).click();
  await sheet("Nota del gruppo").waitFor();
  const grouped = await note(openId());
  assert.deepEqual(grouped.tags, ["gruppo"]);
  const { access: groupAccess } = await reader.call(
    "GET",
    `${base}/notes/${grouped.id}/sharing`,
  );
  assert.equal(groupAccess.scope, "project");
  assert.equal(groupAccess.project_id, portal);

  // Folders and files.
  const image = await page.screenshot({
    clip: { x: 0, y: 0, width: 40, height: 40 },
  });
  const materials = crypto.randomUUID();
  await reader.call("PUT", `${base}/storage/folders/${materials}`, {
    name: "Materiali del portale",
    scope: "project",
    project_id: portal,
    access_mode: "read",
    revision: 0,
  });
  await page.goto(address("place=folder:" + materials));
  await page.getByRole("heading", { name: "Materiali del portale" }).waitFor();
  await library.getByRole("button", { name: "Carica file" }).click();
  const files = page.getByLabel("File da caricare");
  await files.setInputFiles([
    {
      name: "requisiti.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Prima stesura"),
    },
    {
      name: "programma.exe",
      mimeType: "application/octet-stream",
      buffer: Buffer.from("x"),
    },
  ]);
  await page.getByText(/^Puoi caricare file PDF/).waitFor();
  await page.getByRole("button", { name: "Apri requisiti.txt" }).waitFor();
  await files.setInputFiles({
    name: "bloccato.txt",
    mimeType: "text/plain",
    buffer: Buffer.from(rejectedText),
  });
  await page.getByText("File rifiutato").waitFor();
  await check(page, "documents-upload");
  await page.getByRole("button", { name: "Apri requisiti.txt" }).click();
  const file = page.getByRole("dialog", { name: "requisiti.txt" });
  const details = () => file.getByRole("button", { name: "Dettagli" }).click();
  await file.getByText("Prima stesura").waitFor();
  await details();
  await file.getByLabel("Nuova versione del file").setInputFiles({
    name: "altro.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Seconda stesura"),
  });
  await file.getByText("Seconda stesura").waitFor();
  const tab = (name) => file.getByRole("button", { name, exact: true });
  await tab("Versioni").click();
  await file
    .getByRole("button", { name: "Ripristina la versione 1" })
    .waitFor();
  await check(page, "documents-file");
  await file.getByRole("button", { name: "Ripristina la versione 1" }).click();
  await file.getByText("Prima stesura").waitFor();
  await tab("File").click();
  await file.getByRole("button", { name: "Sposta nel cestino" }).click();
  await file.getByText("Questo file è nel cestino.").waitFor();
  await page.goto(address("place=trash"));
  await library
    .getByRole("button", { name: "Ripristina requisiti.txt" })
    .waitFor();
  await check(page, "documents-trash");
  await library
    .getByRole("button", { name: "Ripristina requisiti.txt" })
    .click();
  await library
    .getByRole("button", { name: "Ripristina requisiti.txt" })
    .waitFor({ state: "detached" });
  // Replaced contents stay recoverable and say which version they are.
  assert.equal(
    await library
      .getByRole("button", { name: /^Recupera come copia la versione \d/ })
      .count(),
    2,
  );
  await place.selectOption({ label: "Materiali del portale" });
  await row(/^TXT requisiti\.txt/).waitFor();

  // PDF pages and images show in the reader.
  await library.getByRole("button", { name: "Carica file" }).click();
  await files.setInputFiles([
    {
      name: "pagine.pdf",
      mimeType: "application/pdf",
      buffer: twoPagePdf(),
    },
    { name: "schermata.png", mimeType: "image/png", buffer: image },
  ]);
  await page.getByRole("button", { name: "Apri schermata.png" }).waitFor();
  await page.getByRole("button", { name: "Apri pagine.pdf" }).click();
  await page
    .getByRole("dialog", { name: "pagine.pdf" })
    .locator("embedpdf-viewer")
    .waitFor();
  await page.goBack();
  await page.getByRole("button", { name: "Apri schermata.png" }).click();
  const picture = page
    .getByRole("dialog", { name: "schermata.png" })
    .getByRole("img");
  await picture.waitFor();
  assert.ok(await picture.evaluate((element) => element.naturalWidth > 0));

  // The project opens the same file beside its story.
  await page.goto(`${origin}/progetti?w=${workspace}&project=${portal}`);
  await page
    .getByRole("complementary", { name: "Nel faldone" })
    .getByRole("button", { name: "requisiti.txt" })
    .click();
  await file.getByText("Prima stesura").waitFor();

  // A temporary link opens one file without an account, where it is allowed.
  await page.goto(address("place=folder:" + materials));
  await show(/^TXT requisiti\.txt/);
  await details();
  await file.getByRole("button", { name: "Sostituisci" }).waitFor();
  const links = tab("Link");
  assert.equal(await links.count(), 0);
  const shares =
    "INSERT INTO workspace_external_storage(workspace_id) VALUES($1)";
  await owner.query(shares, [workspace]);
  await page.reload();
  await details();
  await links.click();
  await owner.query(
    "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE user_id=$1",
    [reader.id],
  );
  await file.getByRole("button", { name: "30 minuti" }).click();
  await file.getByRole("button", { name: "Crea un link" }).click();
  await file.getByRole("button", { name: "Conferma accesso" }).click();
  await file
    .getByRole("button", { name: "Conferma accesso" })
    .waitFor({ state: "detached" });
  await file.getByRole("button", { name: "Crea un link" }).click();
  const link = await file.getByLabel("Link da mandare").inputValue();
  await file.getByText("Appena creato").waitFor();
  await check(page, "documents-links");
  assert.ok(!page.url().includes(link.split("#")[1]));
  const [linkWorkspace, linkToken] = link.split("#")[1].split(".");
  const outside = await newVisitor();
  const fetchShared = () =>
    outside.request.post(origin + "/api/v1/storage/shared-download", {
      headers: { Origin: origin },
      data: { workspace: linkWorkspace, token: linkToken },
    });
  assert.equal(await (await fetchShared()).text(), "Prima stesura");
  const visitorPage = await outside.newPage();
  await visitorPage.goto(link);
  const download = visitorPage.waitForEvent("download");
  await visitorPage.getByRole("button", { name: "Scarica file" }).click();
  assert.equal((await download).suggestedFilename(), "requisiti.txt");
  // A message carries the same file to the people of the conversation.
  const talks = await watch(reader.context);
  await talks.goto(`${origin}/messaggi?w=${workspace}`);
  await talks
    .getByRole("region", { name: "Conversazioni" })
    .getByRole("button", { name: /Portale clienti/ })
    .first()
    .click();
  await talks.getByRole("button", { name: "Collega", exact: true }).click();
  await talks
    .getByLabel("Cerca attività, note, riunioni e file")
    .fill("requisiti");
  await talks.getByRole("button", { name: /^File\s*requisiti\.txt/ }).click();
  await talks.getByLabel("Scrivi un messaggio").fill("Ecco i requisiti");
  await talks.getByRole("button", { name: "Invia" }).click();
  await talks
    .getByRole("listitem")
    .filter({ hasText: "Ecco i requisiti" })
    .getByRole("button", { name: /requisiti\.txt/ })
    .click();
  const carriedFile = talks.getByRole("dialog", { name: "requisiti.txt" });
  await carriedFile.getByText("Prima stesura").waitFor();
  const [carried] = await Promise.all([
    talks.waitForEvent("download"),
    carriedFile.getByRole("link", { name: "Scarica" }).click(),
  ]);
  await check(talks, "messages-file");
  await talks.keyboard.press("Escape");
  await carriedFile.waitFor({ state: "detached" });
  assert.equal(await readFile(await carried.path(), "utf8"), "Prima stesura");
  await talks.close();
  // Neither a colleague outside the project nor another workspace has links.
  const filePath = new URL(page.url()).searchParams
    .getAll("sheet")
    .at(-1)
    .slice("file:".length)
    .replace("/", "/files/");
  const stranger = await signIn();
  for (const person of [peer, stranger])
    for (const method of ["GET", "PUT"]) {
      const suffix = method === "PUT" ? "/" + crypto.randomUUID() : "";
      const refused = await person.context.request.fetch(
        `${origin}/api/v1/${base}/storage/folders/${filePath}/external-links${suffix}`,
        {
          method,
          headers: { Origin: origin },
          ...(method === "PUT" && { data: { minutes: 30 } }),
        },
      );
      assert.ok([403, 404].includes(refused.status()), method);
    }
  await links.click();
  await file.getByRole("button", { name: /^Revoca il link che scade/ }).click();
  await file.getByLabel("Link da mandare").waitFor({ state: "detached" });
  assert.equal((await fetchShared()).status(), 404);
  await outside.close();
  // A confidential folder offers no links, even where they are allowed.
  const [folder] = filePath.split("/files/");
  await owner.query(
    "UPDATE storage_folders SET classification='confidential' WHERE id=$1",
    [folder],
  );
  await page.reload();
  await details();
  await file.getByRole("button", { name: "Sostituisci" }).waitFor();
  await links.waitFor({ state: "detached" });
  await owner.query(
    "UPDATE storage_folders SET classification='internal' WHERE id=$1",
    [folder],
  );
  // A file left out of the text search can join it.
  await owner.query(
    "UPDATE note_attachments SET search_document=NULL WHERE folder_id=$1",
    [folder],
  );
  const found = async () =>
    (await reader.call("GET", base + "/search?q=stesura")).items.length;
  assert.equal(await found(), 0);
  await page.reload();
  await details();
  await file.getByRole("button", { name: "Cerca anche nel testo" }).click();
  await file.getByText("La ricerca ora trova anche il testo").waitFor();
  assert.equal(await found(), 1);

  // Deleted contents leave for good only after the workspace retention.
  await page.goto(address("place=trash"));
  const purge = library.getByRole("button", {
    name: "Elimina per sempre la versione 1 di requisiti.txt",
  });
  await library.getByText("per un periodo minimo").waitFor();
  assert.equal(await purge.count(), 0);
  await owner.query(
    "UPDATE workspace_storage_policies SET retention_days=0 WHERE workspace_id=$1",
    [workspace],
  );
  await page.reload();
  await purge.click();
  await library.getByRole("button", { name: "Annulla" }).click();
  await purge.click();
  await check(page, "documents-purge");
  await library
    .getByRole("button", { name: "Elimina per sempre", exact: true })
    .click();
  await purge.waitFor({ state: "detached" });
  await library
    .getByRole("button", { name: /^Elimina per sempre la versione 2/ })
    .waitFor();

  // The people who look after the space see what fills it and change the limit.
  await place.selectOption({ label: "Spazio per i file" });
  await library.getByText("File nelle cartelle").waitFor();
  const limit = library.getByLabel("Limite in GB");
  await limit.fill("5000000");
  await library.getByRole("button", { name: "Salva il limite" }).click();
  await library.getByRole("alert").getByText("Il limite deve stare").waitFor();
  await limit.fill("0.05");
  await library.getByRole("button", { name: "Salva il limite" }).click();
  await library.getByRole("status").getByText("Limite salvato.").waitFor();
  await library.getByText("51,2 MB").first().waitFor();
  await check(page, "documents-space");

  // Another member without the project sees neither the folder nor the file.
  await other.goto(address("place=all"));
  await other
    .getByRole("button", { name: /^Nota Decisioni sul login/ })
    .waitFor();
  assert.equal(await other.getByText("requisiti.txt").count(), 0);
  assert.equal(await other.getByText("Spazio per i file").count(), 0);
  assert.equal(await other.getByText("Materiali del portale").count(), 0);

  // Dark theme and phones.
  await page.goto(address("place=all"));
  await page.getByRole("button", { name: "Passa al tema scuro" }).click();
  await row(/^TXT requisiti\.txt/).waitFor();
  await check(page, "documents-dark");
  await show(/Verbale/);
  await editor.getByText("Primo punto").waitFor();
  await check(page, "documents-note-dark");
  await page.goBack();
  await page.setViewportSize({ width: 390, height: 844 });
  await row(/^TXT requisiti\.txt/).waitFor();
  await check(page, "phone-documents");
  await show(/Verbale/);
  await editor.getByText("Primo punto").waitFor();
  await check(page, "phone-documents-note");
  await page.goBack();
  await place.selectOption({ label: "Materiali del portale" });
  await page.getByRole("heading", { name: "Materiali del portale" }).waitFor();
  await show(/^TXT requisiti\.txt/);
  await file.getByText("Prima stesura").waitFor();
  await check(page, "phone-documents-file");
  await page.goto(address("place=space"));
  await library.getByText("File nelle cartelle").waitFor();
  await check(page, "phone-documents-space");
  await page.goto(address("place=trash"));
  await library
    .getByRole("button", { name: /^Elimina per sempre la versione 2/ })
    .click();
  await check(page, "phone-documents-purge");

  // Withdrawn access closes the open note, and unsaved words stay readable.
  await other.goto(address("sheet=note:" + login));
  await theirs.getByText("Testo dell’altra scheda").waitFor();
  const sharing = `${base}/notes/${login}/sharing`;
  const { access } = await reader.call("GET", sharing);
  const share = async (changes) => {
    const { access: now } = await reader.call("GET", sharing);
    await reader.call("PUT", sharing, { ...now, ...changes });
  };
  const alone = { scope: "private", readers: [], editors: [] };
  await share(alone);
  await other.getByText("Non è disponibile con i tuoi permessi").waitFor();
  assert.equal(await theirs.count(), 0);
  await share({
    scope: access.scope,
    readers: access.readers,
    editors: access.editors,
  });
  await other.reload();
  await theirs.getByText("Testo dell’altra scheda").waitFor();
  const offline = (route) => route.abort();
  await other.route(live, offline);
  await append(other, theirs.locator("p").first(), " Ultime parole.");
  await other.getByText("Connessione interrotta").waitFor();
  await share(alone);
  await other.unroute(live, offline);
  await other.getByText("Non puoi più modificare questa nota.").waitFor();
  await theirs.getByText("Ultime parole.").waitFor();
  assert.equal(await theirs.getAttribute("contenteditable"), "false");
  await check(other, "documents-withdrawn");

  // The deliberate conflict and the rejected file answer with an error status,
  // and live editing may ask once more while its note goes to the archive.
  // External links answer 404 until the workspace allows them.
  // The note withdrawn at the end answers 404 to the person who lost it.
  assert.deepEqual(
    problems.filter(
      (problem) =>
        !(problem.includes("status of 404") && problem.includes(login)) &&
        !/ERR_FAILED|status of (400|409|422|428)|status of 404 .*\/(collaboration|external-links)/.test(
          problem,
        ),
    ),
    [],
  );
  console.log("Documenti check passed.");
} finally {
  await finish();
}
