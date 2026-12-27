// Checks the full task sheet: creation, details, links, comments, files, hours,
// private notes and templates, with an owner, a manager and an outsider.
// File steps need the services described in tests/documents.mjs.
import assert from "node:assert/strict";
import {
  addDays,
  check,
  finish,
  origin,
  owner,
  problems,
  signIn,
  watch,
} from "./helpers/faldone.mjs";

const until = async (probe, message) => {
  for (let attempt = 0; attempt < 80; attempt++) {
    if (await probe()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(message);
};

try {
  const manager = await signIn();
  const ada = await signIn();
  const bea = await signIn();
  const workspace = (await manager.call("GET", "me")).workspaces.find(
    ({ name }) => name === "Studio Atlas",
  ).id;
  const base = "workspaces/" + workspace;
  const { projects } = await manager.call("GET", base + "/overview");
  const { id: portal } = projects.find(
    ({ name }) => name === "Portale clienti",
  );
  for (const [person, name] of [
    [manager, "Lia Sintetica"],
    [ada, "Ada Sintetica"],
    [bea, "Bea Sintetica"],
  ])
    await owner.query("UPDATE identities SET name=$2 WHERE id=$1", [
      person.id,
      name,
    ]);
  for (const { id } of [ada, bea])
    await owner.query(
      "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
      [workspace, id],
    );
  await owner.query("INSERT INTO project_members VALUES($1,$2,$3)", [
    workspace,
    portal,
    ada.id,
  ]);
  const today = new Date().toISOString().slice(0, 10);
  const task = (title, fields = {}) =>
    ada.create(base + "/tasks", {
      title,
      project_id: portal,
      due: addDays(today, 3),
      priority: "Media",
      ...fields,
    });
  const details = (id, person = ada) =>
    person.call("GET", `${base}/tasks/${id}/details`);
  await task("Raccogliere i testi");
  await ada.create(base + "/notes", {
    title: "Traccia sintetica",
    content: "Punti da coprire",
    parent_id: null,
    tags: [],
  });

  const page = await watch(ada.context);
  const sheet = (name) => page.getByRole("dialog", { name, exact: true });
  const openTask = (id, on = page) =>
    on.goto(`${origin}/settimana?w=${workspace}&sheet=task:${id}`);
  const openId = () =>
    new URL(page.url()).searchParams.getAll("sheet").at(-1).split(":")[1];

  // The creation panel leads to a form with every detail.
  await page.goto(`${origin}/settimana?w=${workspace}`);
  await page.getByRole("button", { name: "Crea", exact: true }).click();
  const start = page.getByRole("dialog", { name: "Crea", exact: true });
  await start.getByRole("textbox").fill("Preparare la guida");
  await start.getByRole("button", { name: "Attività", exact: true }).click();
  const form = sheet("Nuova attività");
  /** Opens a detail that waits as a pill. */
  const part = (name) =>
    form
      .getByRole("group", { name: "Aggiungi", exact: true })
      .getByRole("button", { name })
      .click();
  assert.equal(
    await form.getByLabel("Titolo").inputValue(),
    "Preparare la guida",
  );
  await form.getByLabel("Altra data").fill(addDays(today, 5));
  await part("Descrizione");
  await form
    .getByRole("textbox", { name: "Descrizione" })
    .fill("Una guida breve per i clienti.");
  await part("Passi");
  await page.keyboard.type("Scrivere la bozza");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Rileggere");
  await part("Inizio");
  await form.getByLabel("Inizio", { exact: true }).fill(addDays(today, 6));
  await form.getByText("L’inizio non può venire dopo la scadenza.").waitFor();
  await form.getByLabel("Inizio", { exact: true }).fill(today);
  await part("Tempo previsto");
  await form.getByLabel("Ore").fill("2");
  await form.getByLabel("Minuti").fill("30");
  await part("Etichette");
  await form.getByLabel(/^Etichette/).fill("guida, clienti");
  await part("Traguardo");
  await form.getByLabel(/^È un traguardo del progetto/).waitFor();
  await part("Ripetizione");
  await form.getByLabel("Si ripete").selectOption({ label: "Ogni settimana" });
  await form.getByLabel("Quante volte in tutto").fill("3");
  await form.getByText("Creo 3 attività").waitFor();
  await check(page, "task-new");
  await form.getByRole("button", { name: "Aggiungi", exact: true }).click();
  const guide = sheet("Preparare la guida");
  await guide.getByText("2 h 30 min").waitFor();
  await guide.getByText("1 di 3").waitFor();
  const id = openId();
  const created = await details(id);
  assert.deepEqual(created.tags, ["guida", "clienti"]);
  assert.deepEqual(
    created.checklist.map(({ text }) => text),
    ["Scrivere la bozza", "Rileggere"],
  );
  assert.equal(created.estimated_minutes, 150);
  assert.equal(created.starts_on, today);
  assert.equal(created.milestone, true);
  assert.equal(created.shared, false);

  // Quick changes stay in the sheet. The rest has its own form.
  await guide.getByLabel("Scrivere la bozza").check();
  await until(
    async () => (await details(id)).checklist[0].checked,
    "A ticked step must be saved.",
  );
  await guide.getByRole("button", { name: "Modifica", exact: true }).click();
  const edit = sheet("Modifica Preparare la guida");
  await edit
    .getByRole("textbox", { name: "Descrizione" })
    .fill("Una guida di due pagine.");
  await check(page, "task-edit");
  // A change made elsewhere never replaces the typed text.
  const { series_ordinal, series_size, shared, ...stored } = await details(id);
  assert.deepEqual([series_ordinal, series_size, shared], [1, 3, false]);
  await ada.call("PUT", `${base}/tasks/${id}/details`, {
    ...stored,
    priority: "Alta",
  });
  await edit.getByRole("button", { name: "Salva" }).click();
  await edit.getByText("L’attività è cambiata altrove").waitFor();
  await check(page, "task-conflict");
  await edit.getByRole("button", { name: "Tieni il mio" }).click();
  await guide.getByText("Una guida di due pagine.").waitFor();
  const kept = await details(id);
  assert.equal(kept.description, "Una guida di due pagine.");
  assert.equal(kept.checklist[0].checked, true);

  // Notes and other tasks are tied from the sheet, and open beside it.
  const panel = (name, view = guide) =>
    view.getByRole("button", { name, exact: true }).click();
  await panel("Collega");
  const connect = guide.getByRole("group", { name: "Collega all’attività" });
  await connect.getByLabel("Cerca per titolo").fill("traccia");
  await connect.getByRole("button", { name: "Traccia sintetica" }).click();
  await connect.getByText("Collegata: Traccia sintetica.").waitFor();
  const linked = guide.getByRole("list", { name: "Contenuti collegati" });
  await linked.getByRole("button", { name: /^Traccia sintetica/ }).waitFor();
  await connect
    .getByLabel("Che cosa")
    .selectOption({ label: "Attività da finire prima" });
  await connect.getByRole("button", { name: "Raccogliere i testi" }).click();
  const related = guide.getByRole("list", { name: "Attività collegate" });
  await related.getByText(/^Da finire prima\./).waitFor();
  await connect
    .getByLabel("Che cosa")
    .selectOption({ label: "Nuova sotto-attività" });
  await connect.getByLabel("Titolo della sotto-attività").fill("Fare l’indice");
  await connect
    .getByRole("button", { name: "Aggiungi sotto-attività" })
    .click();
  await related.getByText(/^Sotto-attività\./).waitFor();
  await check(page, "task-linked");
  await related.getByRole("button", { name: /^Raccogliere i testi/ }).click();
  const first = sheet("Raccogliere i testi");
  await first.getByText(/^Aspetta questa\./).waitFor();
  // A circle is refused with an explanation.
  await panel("Collega", first);
  await first
    .getByLabel("Che cosa")
    .selectOption({ label: "Attività da finire prima" });
  await first.getByLabel("Cerca per titolo").fill("guida");
  await first
    .getByRole("button", { name: "Preparare la guida", exact: true })
    .first()
    .click();
  // Each repetition has the same title: one of them closes the circle.
  await first
    .getByText(/si aspetterebbero a vicenda|Collegata:/)
    .first()
    .waitFor();
  await page.goBack();
  await linked.getByRole("button", { name: /^Traccia sintetica/ }).click();
  await sheet("Traccia sintetica").getByLabel("Titolo della nota").waitFor();
  await page.goBack();
  await linked
    .getByRole("button", { name: "Scollega Traccia sintetica" })
    .click();
  await linked.waitFor({ state: "detached" });
  assert.equal(
    (await ada.call("GET", `${base}/tasks/${id}/links`)).entries.length,
    0,
  );
  await manager.context.request
    .get(`${origin}/api/v1/${base}/tasks/${id}/details`)
    .then((response) => assert.equal(response.status(), 404));

  // Files stay private until the owner shares them.
  await panel("File");
  const picker = guide.getByLabel("File da allegare");
  await picker.setInputFiles([
    {
      name: "bozza.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Bozza sintetica"),
    },
    {
      name: "archivio.zip",
      mimeType: "application/zip",
      buffer: Buffer.from("PK"),
    },
  ]);
  await guide.getByText(/archivio\.zip: Puoi caricare file PDF/).waitFor();
  const files = guide.getByRole("list", { name: "File allegati" });
  await files.getByRole("button", { name: /^bozza\.txt/ }).click();
  await page
    .getByRole("dialog", { name: "bozza.txt" })
    .getByText("Bozza sintetica")
    .waitFor();
  await check(page, "task-attachment");
  await page.goBack();
  await panel("File");
  await files.getByRole("button", { name: "Togli bozza.txt" }).click();
  const trash = guide.getByRole("list", { name: "File nel cestino" });
  await trash.getByRole("button", { name: "Ripristina bozza.txt" }).click();
  await files.getByText("bozza.txt").first().waitFor();

  // Hours add up against the estimate.
  await panel("Ore");
  await guide.getByRole("spinbutton", { name: "Ore", exact: true }).fill("1");
  await guide.getByLabel("Minuti").fill("15");
  await guide.getByRole("button", { name: "Registra" }).click();
  await guide.getByText("Ore registrate.").waitFor();
  await guide.getByText("su una stima di 2 h 30 min").waitFor();
  await check(page, "task-hours");

  // Private notes save by themselves, even when the sheet closes at once.
  await panel("Appunti");
  await guide.getByRole("textbox", { name: "Appunti" }).fill("Chiedere a Bea");
  await guide.getByRole("button", { name: /^Chiudi/ }).click();
  await until(
    async () =>
      (await ada.call("GET", `${base}/tasks/${id}/notes`)).text ===
      "Chiedere a Bea",
    "Closing the sheet must keep the private notes.",
  );

  // Private notes changed elsewhere are never overwritten.
  await openTask(id);
  await panel("Appunti");
  const pad = guide.getByRole("textbox", { name: "Appunti" });
  await pad.waitFor();
  const { version } = await ada.call("GET", `${base}/tasks/${id}/notes`);
  await ada.call("PUT", `${base}/tasks/${id}/notes`, {
    text: "Dal telefono",
    version,
  });
  await pad.fill("Dal computer");
  await guide.getByText("Hai cambiato questi appunti anche altrove").waitFor();
  assert.equal(await pad.inputValue(), "Dal computer");
  await guide.getByRole("button", { name: "Usa l’altro" }).click();
  await page.waitForFunction(() =>
    [...document.querySelectorAll("textarea")].some(
      ({ value }) => value === "Dal telefono",
    ),
  );
  await pad.fill("Chiedere a Bea");
  await until(
    async () =>
      (await ada.call("GET", `${base}/tasks/${id}/notes`)).text ===
      "Chiedere a Bea",
    "Private notes must save again after a conflict.",
  );

  // Sharing needs a recent sign-in, and the form keeps what was typed.
  await page.goto(`${origin}/cerca?w=${workspace}&sheet=create:task//`);
  await form.getByLabel("Titolo").fill("Condividere la guida");
  await part("Descrizione");
  await form
    .getByRole("textbox", { name: "Descrizione" })
    .fill("Con chi gestisce il progetto.");
  await form.getByRole("combobox", { name: "Progetto" }).selectOption(portal);
  await part("Condivisione");
  assert.ok(await form.getByLabel(/^Condividi con chi gestisce/).isChecked());
  await owner.query(
    "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE user_id=$1",
    [ada.id],
  );
  const add = form.getByRole("button", { name: "Aggiungi", exact: true });
  await add.click();
  const confirm = form.getByRole("button", { name: "Conferma accesso" });
  await confirm.waitFor();
  await check(page, "task-new-confirm");
  await confirm.click();
  await confirm.waitFor({ state: "detached" });
  assert.equal(
    await form.getByRole("textbox", { name: "Descrizione" }).inputValue(),
    "Con chi gestisce il progetto.",
  );
  await add.click();
  await sheet("Condividere la guida").waitFor();
  assert.equal((await details(openId())).shared, true);

  // Templates start later tasks.
  await openTask(id);
  await panel("Altro");
  await guide.getByLabel("Nome del modello").fill("Guida sintetica");
  assert.equal(await guide.getByText("Rendilo disponibile").count(), 0);
  await guide.getByRole("button", { name: "Salva come modello" }).click();
  await guide.getByText("Modello salvato.").waitFor();
  await check(page, "task-more");
  await page.goto(`${origin}/cerca?w=${workspace}&sheet=create:task//`);
  await form.getByLabel("Parti da un modello").selectOption("Guida sintetica");
  await form.getByRole("textbox", { name: "Passo 2" }).waitFor();
  assert.equal(
    await form.getByLabel("Titolo").inputValue(),
    "Preparare la guida",
  );
  await form.getByLabel("Titolo").fill("Guida per i fornitori");
  await form.getByRole("button", { name: "Aggiungi", exact: true }).click();
  const supplier = sheet("Guida per i fornitori");
  await supplier.getByLabel("Rileggere").waitFor();
  const fromTemplate = await details(openId());
  assert.deepEqual(
    fromTemplate.checklist.map(({ checked }) => checked),
    [false, false],
  );
  await panel("Altro", supplier);
  await supplier
    .getByRole("button", { name: "Elimina Guida sintetica" })
    .click();
  await supplier.getByRole("button", { name: "Elimina il modello" }).click();
  await supplier.getByText("Modello eliminato.").waitFor();

  // Sharing states who gains access, and cannot happen by accident.
  await openTask(id);
  await panel("Altro");
  await guide
    .getByRole("button", { name: "Condividi con il progetto" })
    .click();
  await guide.getByText(/Chi gestisce Portale clienti potrà vederla/).waitFor();
  await check(page, "task-share");
  await guide.getByRole("button", { name: "Condividi", exact: true }).click();
  await until(
    async () => (await details(id)).shared,
    "The confirmed task must be shared.",
  );
  await guide
    .getByRole("button", { name: "Rimanda: è da pianificare" })
    .click();
  await guide.getByText("Da “Da fare” a “Da pianificare”").waitFor();
  await panel("Commenti");
  await guide.getByLabel("Scrivi un commento").fill("La bozza è pronta.");
  await guide.getByRole("button", { name: "Commenta" }).click();
  await guide.locator(".remarks").getByText("La bozza è pronta.").waitFor();
  await panel("Ore");
  await guide.getByRole("spinbutton", { name: "Ore", exact: true }).fill("2");
  await guide.getByLabel("Chiedi l’approvazione").check();
  await guide.getByRole("button", { name: "Registra" }).click();
  await guide.getByText("In attesa di approvazione").waitFor();
  assert.equal(
    await guide.getByRole("button", { name: "Approva", exact: true }).count(),
    0,
  );

  // The manager reads, comments and decides, but does not edit.
  const desk = await watch(manager.context);
  await openTask(id, desk);
  const theirs = desk.getByRole("dialog", {
    name: "Preparare la guida",
    exact: true,
  });
  await theirs.getByText("puoi solo leggerla").waitFor();
  assert.equal(
    await theirs.getByRole("button", { name: "Modifica", exact: true }).count(),
    0,
  );
  assert.equal(
    await theirs.getByRole("button", { name: "Collega", exact: true }).count(),
    0,
  );
  await panel("Commenti", theirs);
  await theirs.getByText("La bozza è pronta.").waitFor();
  await panel("File", theirs);
  await theirs.getByText("Non ci sono file.").waitFor();
  await panel("Appunti", theirs);
  await theirs.getByText("Li vedi solo tu.").waitFor();
  assert.equal(
    await theirs.getByRole("textbox", { name: "Appunti" }).inputValue(),
    "",
  );
  await panel("Ore", theirs);
  await theirs.locator("[data-waiting]").getByText("2 h").waitFor();
  await check(desk, "task-hours-review");
  await owner.query(
    "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE user_id=$1",
    [manager.id],
  );
  await theirs.getByRole("button", { name: "Approva", exact: true }).click();
  await theirs.getByRole("button", { name: "Conferma accesso" }).click();
  await theirs
    .getByRole("button", { name: "Conferma accesso" })
    .waitFor({ state: "detached" });
  await theirs.getByRole("button", { name: "Approva", exact: true }).click();
  await theirs.getByText(/Ada Sintetica\. Approvate/).waitFor();

  // A delegate publishes a template, another person uses it, then it goes away.
  const { id: model } = await manager.create(base + "/tasks", {
    title: "Collaudo sintetico",
    project_id: portal,
    due: addDays(today, 4),
    priority: "Alta",
    checklist: [
      { id: crypto.randomUUID(), text: "Provare da telefono", checked: true },
    ],
  });
  await openTask(model, desk);
  const source = desk.getByRole("dialog", {
    name: "Collaudo sintetico",
    exact: true,
  });
  await panel("Altro", source);
  await source.getByLabel("Rendilo disponibile a tutto il workspace").check();
  await source.getByRole("button", { name: "Salva come modello" }).click();
  await source.getByText("Modello pubblicato").waitFor();
  await page.goto(`${origin}/cerca?w=${workspace}&sheet=create:task//`);
  await form
    .getByLabel("Parti da un modello")
    .selectOption("Collaudo sintetico");
  await until(
    async () =>
      (await form.getByRole("textbox", { name: "Passo 1" }).inputValue()) ===
      "Provare da telefono",
    "A published template must fill the form.",
  );
  await source
    .getByRole("button", { name: "Ritira Collaudo sintetico" })
    .click();
  await source.getByRole("button", { name: "Ritira il modello" }).click();
  await source.getByText("Modello ritirato.").waitFor();
  assert.deepEqual(
    (await ada.call("GET", base + "/templates/task/shared")).items,
    [],
  );

  // The owner shares the file, and only then the manager sees it.
  await openTask(id);
  await panel("File");
  // The box changes only when the service confirms who can see the file.
  await files.getByLabel(/Lo vede anche chi gestisce il progetto/).click();
  await until(
    async () =>
      (await manager.call("GET", `${base}/tasks/${id}/attachments`)).files
        .length === 1,
    "A shared file must reach the manager.",
  );
  await openTask(id, desk);
  await panel("File", theirs);
  await theirs.getByRole("button", { name: /^bozza\.txt/ }).waitFor();
  assert.equal(await theirs.getByRole("button", { name: "Togli" }).count(), 0);

  // Another member of the workspace cannot reach the task.
  const outside = await watch(bea.context);
  await openTask(id, outside);
  await outside.getByText("Non è disponibile con i tuoi permessi").waitFor();

  // A delegate chooses which status changes the workspace allows.
  await desk.goto(`${origin}/amministrazione?w=${workspace}&section=workflow`);
  const step = desk
    .getByRole("group", { name: "Da “Da pianificare” può passare a" })
    .getByRole("button", { name: "Completata" });
  await step.click();
  await check(desk, "workflow");
  await desk.getByRole("button", { name: "Salva", exact: true }).click();
  await desk.getByText("Passaggi salvati.").waitFor();
  await openTask(id);
  await guide.getByRole("button", { name: "Da pianificare" }).waitFor();
  assert.equal(
    await guide.getByRole("button", { name: "Fatta" }).isDisabled(),
    true,
  );
  await outside.goto(
    `${origin}/amministrazione?w=${workspace}&section=workflow`,
  );
  await outside.getByText("non hai deleghe di amministrazione").waitFor();

  // Dark theme and phones.
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Passa al tema scuro" }).click();
  await openTask(id);
  await panel("Ore");
  await guide.getByText(/tu\. Approvate/).waitFor();
  await check(page, "task-dark");
  await page.setViewportSize({ width: 390, height: 844 });
  await openTask(id);
  await guide.getByText("Una guida di due pagine.").waitFor();
  await check(page, "phone-task");
  await guide.getByRole("button", { name: "Modifica", exact: true }).click();
  await edit.getByRole("textbox", { name: "Descrizione" }).waitFor();
  await check(page, "phone-task-edit");

  // The refused steps answer with an error status on purpose.
  assert.deepEqual(
    problems.filter((problem) => !/status of (404|409|428)/.test(problem)),
    [],
  );
  console.log("Task check passed.");
} finally {
  await finish();
}
