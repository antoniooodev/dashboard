// Checks the Documenti screen, note writing and files, with two people.
// File steps need object storage and an antivirus service, or the double in
// tests/helpers/storage-double.mjs.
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
  const sheet = (name) => page.getByRole("region", { name, exact: true });
  const editor = page.locator(".ProseMirror");
  const row = (name) => library.getByRole("button", { name });
  const openId = () =>
    new URL(page.url()).searchParams.getAll("sheet").at(-1).split(":")[1];

  // The menu leads here, and a new note is ready for its title.
  await page.goto(origin + "/settimana");
  await page.getByRole("link", { name: "Documenti", exact: true }).click();
  await library
    .getByRole("button", { name: "Nuova nota", exact: true })
    .click();
  const title = page.getByLabel("Titolo della nota");
  await title.waitFor();
  await title.fill("Decisioni sul login");
  await editor.click();
  await page.keyboard.type("Una sola pagina per tutti.");
  await page.keyboard.press("Enter");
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
  await row(/^Nota Decisioni sul login/).click();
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

  // Attached files open beside the note.
  await panel("File").click();
  await view.getByLabel("File da allegare").setInputFiles({
    name: "schizzo.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Schizzo sintetico"),
  });
  await view.getByRole("button", { name: /^schizzo\.txt/ }).click();
  await sheet("schizzo.txt").getByText("Schizzo sintetico").waitFor();
  await check(page, "documents-attachment");
  await sheet("schizzo.txt")
    .getByRole("button", { name: "Apri la nota" })
    .waitFor();
  await page.goBack();
  await panel("File").click();
  await view.getByRole("button", { name: "Togli schizzo.txt" }).click();
  await view
    .getByRole("button", { name: "Elimina per sempre schizzo.txt" })
    .click();
  await view.getByText("Il file non si potrà più recuperare.").waitFor();
  await view.getByRole("button", { name: "Annulla" }).click();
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
  await row(/^Nota Decisioni sul login/).click();
  await page.getByRole("button", { name: "Rimetti tra le note" }).click();
  await together.waitFor();

  // Places, kinds and search narrow the list, and the address keeps them.
  await page.goto(address());
  await library.getByRole("button", { name: "Preferite" }).click();
  await row(/^Nota Testi della pagina/).waitFor({ state: "detached" });
  await row(/^Nota Decisioni sul login/).waitFor();
  await library.getByRole("button", { name: "Tutti", exact: true }).click();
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

  // Markdown import.
  await library.getByLabel("File Markdown da importare").setInputFiles({
    name: "Verbale.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("# Verbale\n\nPrimo punto"),
  });
  await sheet("Verbale").waitFor();
  await editor.getByText("Primo punto").waitFor();

  // Folders and files.
  const image = await page.screenshot({
    clip: { x: 0, y: 0, width: 40, height: 40 },
  });
  await page.goto(address("place=project:" + portal));
  await library.getByRole("button", { name: "Nuova cartella" }).click();
  await page.getByLabel("Nome").fill("Materiali del portale");
  await check(page, "documents-folder");
  await page.getByRole("button", { name: "Crea cartella" }).click();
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
  await page.getByText("Si possono caricare solo file").waitFor();
  await page.getByRole("button", { name: "Apri requisiti.txt" }).waitFor();
  await files.setInputFiles({
    name: "bloccato.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("SYNTHETIC-REJECTED-CONTENT"),
  });
  await page.getByText("File rifiutato").waitFor();
  await check(page, "documents-upload");
  await page.getByRole("button", { name: "Apri requisiti.txt" }).click();
  const file = sheet("requisiti.txt");
  await file.getByText("Prima stesura").waitFor();
  await file.getByLabel("Nuova versione del file").setInputFiles({
    name: "altro.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Seconda stesura"),
  });
  await file.getByText("Seconda stesura").waitFor();
  await file
    .getByRole("button", { name: "Ripristina la versione 1" })
    .waitFor();
  await check(page, "documents-file");
  await file.getByRole("button", { name: "Ripristina la versione 1" }).click();
  await file.getByText("Prima stesura").waitFor();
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
  await library.getByRole("button", { name: "Materiali del portale" }).click();
  await row(/^TXT requisiti\.txt/).waitFor();

  // PDF pages and images show in the sheet.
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
  await page.getByRole("img", { name: "Pagina 1 di 2" }).waitFor();
  await page.getByRole("button", { name: "Avanti", exact: true }).click();
  await page.getByRole("img", { name: "Pagina 2 di 2" }).waitFor();
  await page.goBack();
  await page.getByRole("button", { name: "Apri schermata.png" }).click();
  const picture = page.getByRole("img", { name: "Anteprima" });
  await picture.waitFor();
  assert.ok(await picture.evaluate((element) => element.naturalWidth > 0));

  // The project opens the same file beside its story.
  await page.goto(`${origin}/progetti?w=${workspace}&project=${portal}`);
  await page
    .getByRole("complementary", { name: "Nel faldone" })
    .getByRole("button", { name: "requisiti.txt" })
    .click();
  await file.getByText("Prima stesura").waitFor();

  // Another member without the project sees neither the folder nor the file.
  await other.goto(address());
  await other
    .getByRole("button", { name: /^Nota Decisioni sul login/ })
    .waitFor();
  assert.equal(await other.getByText("requisiti.txt").count(), 0);
  assert.equal(await other.getByText("Materiali del portale").count(), 0);

  // Dark theme and phones.
  await page.goto(address());
  await page.getByRole("button", { name: "Profilo di" }).click();
  await page.getByRole("button", { name: "Passa al tema scuro" }).click();
  await page.keyboard.press("Escape");
  await row(/^TXT requisiti\.txt/).waitFor();
  await check(page, "documents-dark");
  await row(/Verbale/).click();
  await editor.getByText("Primo punto").waitFor();
  await check(page, "documents-note-dark");
  await page.goBack();
  await page.setViewportSize({ width: 390, height: 844 });
  await row(/^TXT requisiti\.txt/).waitFor();
  await check(page, "phone-documents");
  await row(/Verbale/).click();
  await editor.getByText("Primo punto").waitFor();
  await check(page, "phone-documents-note");
  await page.goBack();
  await library
    .getByRole("combobox", { name: "Dove cercare" })
    .selectOption({ label: "Materiali del portale" });
  await row(/^TXT requisiti\.txt/).click();
  await file.getByText("Prima stesura").waitFor();
  await check(page, "phone-documents-file");

  // Withdrawn access closes the shared note for the invited person.
  const { access } = await reader.call("GET", `${base}/notes/${login}/sharing`);
  await reader.call("PUT", `${base}/notes/${login}/sharing`, {
    ...access,
    scope: "private",
    readers: [],
    editors: [],
  });
  assert.equal(
    (
      await peer.context.request.get(`${origin}/api/v1/${base}/notes/${login}`)
    ).status(),
    404,
  );

  // The deliberate conflict and the rejected file answer with an error status,
  // and live editing may ask once more while its note goes to the archive.
  assert.deepEqual(
    problems.filter(
      (problem) =>
        !/status of (400|409)|status of 404 .*\/collaboration/.test(problem),
    ),
    [],
  );
  console.log("Documenti check passed.");
} finally {
  await finish();
}
