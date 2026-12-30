// Checks the Magazzino screens from a new article to a count, with two people.
import assert from "node:assert/strict";
import {
  check,
  finish,
  loaded,
  origin,
  owner,
  problems,
  signIn,
  watch,
} from "./helpers/faldone.mjs";

try {
  const manager = await signIn({ locale: "it-IT" });
  const helper = await signIn({ locale: "it-IT" });
  const workspace = (await manager.call("GET", "me")).workspaces.find(
    ({ name }) => name === "Studio Atlas",
  ).id;
  const base = `workspaces/${workspace}/warehouse`;
  await owner.query("UPDATE identities SET name=$2 WHERE id=$1", [
    helper.id,
    "Ada Sintetica",
  ]);
  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [workspace, helper.id],
  );
  const detail = async (code) => {
    const { items } = await manager.call(
      "GET",
      `${base}/articles?q=${encodeURIComponent(code)}`,
    );
    return manager.call("GET", `${base}/articles/${items[0].id}`);
  };
  const address = (search = "") =>
    `${origin}/magazzino?w=${workspace}${search}`;

  const page = await watch(manager.context);
  const area = page.getByRole("region", { name: "Magazzino", exact: true });
  const sheet = (name) => page.getByRole("dialog", { name, exact: true });
  const section = (name) =>
    page
      .getByRole("navigation", { name: "Sezioni del magazzino" })
      .getByRole("button", { name });
  const settled = () =>
    page.waitForFunction(() => !document.querySelector("[data-leaving]"));
  const gone = (name) => sheet(name).waitFor({ state: "detached" });

  // A new article: its name suggests the solid, and the sheet becomes its own.
  await page.goto(address());
  await area.getByText("8 articoli, 6 posti occupati").waitFor();
  await check(page, "warehouse");
  await area.getByRole("button", { name: "Nuovo articolo" }).click();
  const fresh = sheet("Nuovo articolo");
  await fresh.getByLabel("Nome").fill("Lampada da tavolo");
  await fresh.getByRole("button", { name: "Forma: Lampada. Cambia" }).click();
  await fresh.getByRole("button", { name: "Tutte" }).click();
  await check(page, "warehouse new article");
  await fresh.getByRole("button", { name: "Forma: Lampada. Cambia" }).click();
  await fresh.getByLabel("Categoria").fill("Arredo");
  await fresh.getByLabel("Posto").selectOption({ label: "A-02-1, libero" });
  await fresh.getByRole("textbox", { name: "Ne hai" }).fill("5");
  await fresh.getByRole("button", { name: "Avvisami sotto" }).click();
  await fresh.getByRole("textbox", { name: "Avvisami sotto" }).fill("4");
  await fresh.getByRole("button", { name: "Fornitore" }).click();
  await fresh
    .getByRole("combobox", { name: "Fornitore" })
    .fill("Luce Sintetica");
  await check(page, "warehouse new article, details");
  await fresh.getByRole("button", { name: "Crea articolo" }).click();
  const lamp = sheet("Lampada da tavolo");
  await lamp.getByText("A-02-1").first().waitFor();
  await check(page, "warehouse article");
  assert.equal(
    (await detail("Lampada")).shape,
    "lamp",
    "The suggested solid must be stored.",
  );

  // One movement out for a project, one loan, and its return.
  await lamp.getByRole("button", { name: "Uscita" }).click();
  await page
    .getByRole("dialog", { name: "Lampada da tavolo" })
    .last()
    .getByRole("textbox", { name: "Quantità" })
    .fill("2");
  await page.getByText("Dopo ne restano 3. La scorta minima è 4.").waitFor();
  await check(page, "warehouse movement out");
  await page.getByRole("button", { name: "Registra l’uscita" }).click();
  await lamp.locator(".figures dd").first().getByText("3").waitFor();
  await lamp.getByRole("button", { name: "Persone" }).click();
  await lamp.getByRole("button", { name: "Consegna a qualcuno" }).click();
  await page.getByLabel("A chi").selectOption({ label: "Ada Sintetica" });
  await check(page, "warehouse loan");
  await page.getByRole("button", { name: "Consegna", exact: true }).click();
  await lamp.getByText("1 pezzo, rientra").waitFor();
  await lamp
    .getByRole("button", { name: "Registra il rientro da Ada Sintetica" })
    .click();
  await page.getByRole("button", { name: "Registra il rientro" }).click();
  await lamp.getByText("Nessuno ne ha uno in prestito.").waitFor();
  // A sheet that is closing still has its fields for a moment.
  await settled();

  // More than there is cannot leave, and the sheet says why.
  await lamp.getByRole("button", { name: "Uscita" }).click();
  await page.getByRole("textbox", { name: "Quantità" }).fill("9");
  await page.getByRole("button", { name: "Registra l’uscita" }).click();
  await page.getByText("Qui ce ne sono 3.").waitFor();
  await page.keyboard.press("Escape");

  // Edit, then the rule that computes the minimum.
  await lamp.getByRole("button", { name: "Modifica" }).click();
  const edit = sheet("Modifica Lampada da tavolo");
  await edit.getByRole("button", { name: "Altri nomi" }).click();
  await edit
    .getByRole("textbox", { name: "Altri nomi" })
    .fill("abat-jour, lume");
  await check(page, "warehouse edit article");
  await edit.getByRole("button", { name: "Salva" }).click();
  await gone("Modifica Lampada da tavolo");
  await lamp.getByRole("button", { name: "Fornitori" }).click();
  await lamp.getByRole("button", { name: "Quando riordinare" }).click();
  await sheet("Quando riordinare")
    .getByRole("button", { name: "Calcolata" })
    .click();
  await sheet("Quando riordinare").getByText("Ti avviso quando").waitFor();
  await check(page, "warehouse reorder rule");
  await sheet("Quando riordinare")
    .getByRole("button", { name: "Salva" })
    .click();
  await gone("Quando riordinare");
  assert.equal((await detail("Lampada")).minimum, null);

  // The search forgives a typo and reads another name, here and in Cerca.
  await page.goto(address());
  await area.getByRole("searchbox").fill("lampda da tavlo");
  await area.getByRole("button", { name: "Lampada da tavolo" }).waitFor();
  await area.getByRole("searchbox").fill("abat-jour");
  await area.getByText("Si chiama anche così").waitFor();
  await page.goto(`${origin}/cerca?w=${workspace}&q=scotch`);
  await page
    .locator(".result", { hasText: "Nastro adesivo trasparente" })
    .click();
  await sheet("Nastro adesivo trasparente 50 mm").getByText("B-01-2").waitFor();
  await check(page, "warehouse article from the search");

  // Places: a new shelf, a search that lights the shelves, and what one holds.
  await page.goto(address("&section=posti"));
  await area.getByRole("button", { name: "Nuovo posto" }).click();
  const place = sheet("Nuovo posto");
  await place.getByLabel("Nome").fill("c");
  await place.getByRole("textbox", { name: "Colonne" }).fill("2");
  await place.getByRole("textbox", { name: "Ripiani" }).fill("2");
  await place.getByText("Nascono 4 posti, da C-01-1 a C-02-2").waitFor();
  await check(page, "warehouse new places");
  await place.getByRole("button", { name: "Crea i posti" }).click();
  await area.getByRole("region", { name: "Scaffale C" }).waitFor();
  await area.getByRole("searchbox").fill("nastro");
  await area.locator('.cell[data-found="true"]').waitFor();
  await check(page, "warehouse shelves");
  await area.locator('.cell[data-found="true"]').click();
  await sheet("B-01-2")
    .getByRole("button", { name: "Sposta Nastro adesivo" })
    .click();
  const moving = sheet("Nastro adesivo trasparente 50 mm");
  await moving
    .getByLabel("A", { exact: true })
    .selectOption({ label: "C-01-1, libero" });
  await moving.getByRole("button", { name: "Sposta" }).click();
  await sheet("Nastro adesivo trasparente 50 mm").waitFor({
    state: "detached",
  });
  assert.equal((await detail("IMB-0002")).places[0].code, "C-01-1");

  // The register: a mistake is reversed, never erased.
  await section("Movimenti").click();
  const first = area.locator(".movements li").first();
  await first.getByText("Nastro adesivo").waitFor();
  await check(page, "warehouse register");
  await first.getByRole("button", { name: /^Annulla/ }).click();
  await area.getByRole("button", { name: "Registra il contrario" }).click();
  await area.getByText("annullato").first().waitFor();
  assert.equal((await detail("IMB-0002")).places[0].code, "B-01-2");
  const csv = await manager.context.request.get(
    origin +
      (await area
        .getByRole("link", { name: "Scarica CSV" })
        .getAttribute("href")),
  );
  assert.ok((await csv.text()).includes("Lampada da tavolo"));

  // Orders: proposals become one order for each supplier, and arrive in parts.
  await section("Ordini").click();
  await check(page, "warehouse orders");
  const tape = area.locator(".proposals li", { hasText: "Nastro adesivo" });
  await tape.getByRole("textbox").fill("30");
  await area.getByRole("button", { name: "Crea gli ordini" }).click();
  await area.getByRole("button", { name: "Imballi Emilia" }).click();
  const order = sheet("Che cosa è arrivato?");
  await order
    .getByRole("textbox", { name: "Arrivati di Nastro adesivo" })
    .fill("12");
  await check(page, "warehouse arrival");
  await order.getByRole("button", { name: "Registra l’arrivo" }).click();
  await order.getByText("L’ordine resta aperto").waitFor();
  await order.getByText("Ordinati 30, arrivati 12").waitFor();
  await order.getByRole("button", { name: "Registra l’arrivo" }).click();
  await sheet("Ordine chiuso").getByText("L’ordine è chiuso.").waitFor();
  assert.equal((await detail("IMB-0002")).stock.hand, 48);

  // Pieces kept for a project cannot go to somebody else.
  const headphones = await detail("ATT-0002");
  await page.goto(address("&sheet=stock-reserve:" + headphones.id));
  const reserve = sheet("Tieni da parte per un progetto");
  await reserve.getByRole("textbox", { name: "Quantità di Cuffie" }).fill("10");
  await check(page, "warehouse reservation");
  await reserve.getByRole("button", { name: "Impegna" }).click();
  await gone("Tieni da parte per un progetto");
  assert.equal((await detail("ATT-0002")).stock.free, 2);

  // The helper only looks until the manager lets them move goods.
  const other = await watch(helper.context);
  await other.goto(address());
  await other.getByText("9 articoli").waitFor();
  for (const name of ["Nuovo articolo", "Importa", "Permessi", "Conte"])
    assert.equal(await other.getByRole("button", { name }).count(), 0, name);
  await page.goto(address("&sheet=stock-roles:"));
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      response.url().includes("/roles/"),
  );
  await sheet("Chi può fare che cosa")
    .getByLabel("Permesso di Ada Sintetica")
    .selectOption({ label: "Muove la merce" });
  const role = await saved;
  if (role.status() === 403) {
    await page.getByRole("button", { name: "Conferma accesso" }).click();
    await page
      .getByLabel("Permesso di Ada Sintetica")
      .selectOption({ label: "Muove la merce" });
    problems.length = 0;
  }
  await check(page, "warehouse roles");

  // The helper counts without seeing what is expected. The manager decides.
  await other.goto(address("&section=conte"));
  await other
    .getByRole("listitem")
    .filter({ hasText: "Scaffale C" })
    .getByRole("button", { name: /^Conta/ })
    .waitFor();
  await other
    .getByRole("listitem")
    .filter({ hasText: "Scaffale A" })
    .getByRole("button", { name: /^Conta/ })
    .click();
  const count = other.getByRole("dialog", { name: "Scaffale A", exact: true });
  await count.getByText("0 di 4 contati").waitFor();
  await check(other, "warehouse count");
  for (const [name, seen] of [
    ["Fotocamera mirrorless", "3"],
    ["Cuffie con microfono", "11"],
    ["Cavo USB-C 2 m", ""],
    ["Lampada da tavolo", "3"],
  ]) {
    if (!seen) {
      await count.getByText(name).waitFor();
      await count.getByRole("button", { name: "Non ce n’è" }).click();
      continue;
    }
    await count
      .getByRole("textbox", { name: "Quanti ne vedi di " + name })
      .fill(seen);
    await other.keyboard.press("Enter");
  }
  await count.getByText("Hai contato tutto").waitFor();
  await count.getByRole("button", { name: "Chiudi la conta" }).click();
  await count.getByText("aspettano la decisione").waitFor();
  await page.goto(`${origin}/settimana?w=${workspace}`);
  await page.getByRole("button", { name: /^Notifiche/ }).click();
  await page.getByText("Conta dello scaffale A").waitFor();
  await page.getByRole("button", { name: "Guarda e decidi" }).click();
  const review = page.getByRole("dialog", { name: "Scaffale A", exact: true });
  await review.getByText("attesi 12, contati 11").waitFor();
  await check(page, "warehouse decision from the bell");
  await review.getByRole("button", { name: "Approva" }).click();
  await review.getByText("Conta chiusa").waitFor();
  assert.equal((await detail("ATT-0002")).stock.hand, 11);

  // A list from another program: bad rows stay out, the others come in.
  await page.goto(address("&sheet=stock-import:"));
  await page.locator('input[type="file"]').setInputFiles({
    name: "elenco.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      "Descrizione;Cod.;Giacenza;Ubicazione\nVite M6;VIT-6;1.200;C-02-1\nDado M6;DAD-6;tanti;C-02-1\nRondella;RON-6;80;C-02-2\n",
    ),
  });
  await page.getByText("3 righe lette, 1 da sistemare").waitFor();
  await page.getByText("Riga 3, Dado M6").waitFor();
  await check(page, "warehouse import");
  await page.getByRole("button", { name: "Importa 2 articoli" }).click();
  await sheet("2 articoli importati").waitFor();
  assert.equal((await detail("VIT-6")).stock.hand, 1200);

  // Labels, and a code from a reader that types it and presses Enter.
  const camera = await detail("ATT-0001");
  await page.goto(address("&sheet=stock-labels:article/" + camera.id));
  await page.getByText("1 etichetta su 1 foglio.").waitFor();
  await page.getByRole("textbox", { name: "Copie" }).fill("30");
  await page.getByText("30 etichette su 2 fogli.").waitFor();
  await check(page, "warehouse labels");
  assert.equal(await page.locator(".print-page").count(), 2);
  await page.emulateMedia({ media: "print" });
  assert.ok(await page.locator(".print-page").first().isVisible());
  assert.ok(!(await page.locator(".shell").isVisible()));
  await page.emulateMedia({ media: "screen" });
  await page.goto(address("&sheet=stock-scan:"));
  await page.getByLabel("Codice", { exact: true }).fill(camera.barcode);
  await page.keyboard.press("Enter");
  const scan = sheet("Scansiona un codice");
  await scan.getByRole("button", { name: "Registra l’uscita" }).waitFor();
  await check(page, "warehouse scan");
  await scan.getByRole("button", { name: "Registra l’uscita" }).click();
  await scan.getByText("Puoi passare al prossimo.").waitFor();
  assert.equal((await detail("ATT-0001")).stock.hand, 2);

  // The same screens on a phone, and in the dark.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  for (const [name, search] of [
    ["articles", ""],
    ["places", "&section=posti"],
    ["register", "&section=movimenti"],
    ["orders", "&section=ordini"],
    ["counts", "&section=conte"],
    ["article", "&sheet=article:" + camera.id],
    ["new article", "&sheet=article-new:"],
    ["new order", "&sheet=stock-order-new:"],
    ["movement", "&sheet=stock:out//"],
  ]) {
    await page.goto(address(search));
    await page.locator(".shell").waitFor();
    await loaded(page);
    await check(page, "warehouse on a phone, " + name);
  }
  assert.deepEqual(problems, []);
  console.log("The warehouse works from a new article to a count.");
} finally {
  await finish();
}
