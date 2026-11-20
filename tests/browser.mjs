import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";

async function checkAccessibility(page, view) {
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  assert.deepEqual(
    result.violations.map((v) => ({
      rule: v.id,
      elements: v.nodes.map((n) => n.target),
    })),
    [],
    view,
  );
}

const origin = process.env.TEST_ORIGIN || "http://127.0.0.1:3100";
if (!(await fetch(origin + "/api/v1/auth/mode").then((r) => r.json())).local) {
  throw new Error("Browser tests require the isolated development service.");
}
const browser = await chromium.launch();
try {
  const context = await browser.newContext({
    colorScheme: "light",
    viewport: { width: 1366, height: 900 },
  });
  const page = await context.newPage();
  await page.goto(origin);
  await page.getByRole("heading", { name: "Panoramica" }).waitFor();
  await page.getByRole("heading", { name: "Andamento attività" }).waitFor();
  await checkAccessibility(page, "Light overview");
  const nav = page.getByRole("navigation", { name: "Navigazione principale" });
  if (process.env.TEST_ATTACHMENTS === "1") {
    await nav.getByRole("button", { name: "File", exact: true }).click();
    const library = page.getByRole("region", { name: "Libreria file" });
    await library.getByRole("button", { name: "Nuova cartella" }).click();
    await library.getByLabel("Nome cartella").fill("Manuali condivisi");
    await library.getByLabel("Visibilità cartella").selectOption("workspace");
    await library.getByLabel("Permessi dei membri").selectOption("edit");
    await library.getByRole("button", { name: "Salva cartella" }).click();
    const fixture = {
      name: "manuale.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Manuale iniziale"),
    };
    await library.getByLabel(/Carica un allegato/).setInputFiles(fixture);
    const link = library.getByRole("link", { name: fixture.name });
    await link.waitFor();
    await library
      .getByLabel("Sostituisci manuale.txt")
      .setInputFiles({ ...fixture, buffer: Buffer.from("Manuale aggiornato") });
    await library.getByText(/versione 2/).waitFor();
    const href = new URL(await link.getAttribute("href"), origin);
    assert.equal(
      await (await context.request.get(href.href)).text(),
      "Manuale aggiornato",
    );
    await library
      .getByRole("button", { name: "Impostazioni cartella" })
      .click();
    await library.getByLabel("Visibilità cartella").selectOption("personal");
    await library.getByRole("button", { name: "Salva cartella" }).click();
    await link.waitFor();
    await library
      .getByRole("button", { name: "Consumo del workspace" })
      .click();
    await library.getByRole("table", { name: /Consumo nei giorni/ }).waitFor();
    await checkAccessibility(page, "Workspace file library");
    await page.setViewportSize({ width: 390, height: 844 });
    await checkAccessibility(page, "Mobile workspace file library");
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.getByRole("button", { name: /Cerca nel workspace/ }).click();
    const searchFiles = page.getByRole("dialog", {
      name: "Cerca nel workspace",
    });
    await searchFiles.getByLabel("Tipo di risultato").selectOption("files");
    await searchFiles.getByLabel("Cerca nel workspace").fill("manuale");
    const matched = searchFiles.getByRole("link", { name: /manuale.txt/ });
    await matched.waitFor();
    assert.equal(await matched.getAttribute("href"), href.pathname);
    await page.keyboard.press("Escape");
  }
  await nav.getByRole("button", { name: "Note", exact: true }).click();
  await page.getByRole("button", { name: "Nuova pagina", exact: true }).click();
  const noteEditor = page.getByRole("dialog", { name: "Pagina personale" });
  await noteEditor.getByLabel("Titolo pagina").fill("Note di prova");
  await noteEditor.getByLabel("Contenuto pagina").fill("Prima versione");
  await noteEditor.getByText(/Salvata · versione 2/).waitFor();
  await noteEditor.getByLabel("Contenuto pagina").fill("Seconda versione");
  await noteEditor.getByText(/Salvata · versione 3/).waitFor();
  await noteEditor.getByRole("button", { name: "Cronologia versioni" }).click();
  await noteEditor.getByRole("button", { name: "Recupera versione 2" }).click();
  await noteEditor.getByText(/Salvata · versione 4/).waitFor();
  assert.equal(
    await noteEditor.getByLabel("Contenuto pagina").inputValue(),
    "Prima versione",
  );
  await noteEditor.getByLabel("Tag separati da virgole").fill("guida, interno");
  await noteEditor
    .getByRole("button", { name: "Preferita", exact: true })
    .click();
  await noteEditor.getByText("Salvata · versione 5").waitFor();
  const sharing = noteEditor.getByRole("button", { name: "Condividi pagina" });
  await sharing.click();
  let peerContext, peerPage, sharedEditor, sharedWorkspace;
  if (process.env.TEST_ATTACHMENTS === "1") {
    peerContext = await browser.newContext();
    await peerContext.request.post(origin + "/api/v1/auth/local", {
      headers: { Origin: origin },
    });
    const cookies = await peerContext.cookies();
    const peerSession = cookies.find((c) => c.name === "forma_session").value;
    sharedWorkspace =
      new URL(page.url()).searchParams.get("w") ??
      (
        await (await context.request.get(origin + "/api/v1/me")).json()
      ).workspaces.find((w) => w.name === "Studio Atlas").id;
    assert.ok(sharedWorkspace);
    const config = JSON.parse(await readFile(".local/database.json", "utf8"));
    const db = new pg.Client({
      host: "127.0.0.1",
      port: Number(process.env.PGPORT || 55431),
      user: "dashboard_runtime",
      password: config.runtime,
      database: "postgres",
    });
    await db.connect();
    try {
      const joined = await db.query(
        "INSERT INTO memberships(workspace_id,user_id) SELECT $1,user_id FROM sessions WHERE digest=$2",
        [
          sharedWorkspace,
          createHash("sha256").update(peerSession).digest("hex"),
        ],
      );
      assert.equal(joined.rowCount, 1);
    } finally {
      await db.end();
    }
    peerPage = await peerContext.newPage();
  }
  for (const scope of ["workspace", "private"]) {
    await noteEditor.getByLabel("Visibilità pagina").selectOption(scope);
    await noteEditor.getByRole("button", { name: "Salva permessi" }).click();
    await noteEditor.getByText("Permessi salvati.").waitFor();
    if (peerPage && scope === "workspace") {
      await peerPage.goto(origin + "/?w=" + sharedWorkspace);
      await peerPage
        .getByRole("navigation", { name: "Navigazione principale" })
        .getByRole("button", { name: "Note", exact: true })
        .click();
      await peerPage.getByRole("button", { name: /Note di prova/ }).click();
      sharedEditor = peerPage.getByRole("dialog", { name: "Pagina condivisa" });
      assert.equal(
        await sharedEditor.getByLabel("Contenuto pagina").inputValue(),
        "Prima versione",
      );
      assert.equal(
        await sharedEditor
          .getByLabel("Contenuto pagina")
          .getAttribute("readonly"),
        "",
      );
      assert.equal(
        await sharedEditor
          .getByRole("button", { name: "Condividi pagina" })
          .count(),
        0,
      );
    } else if (peerPage) {
      await peerPage.evaluate(() => window.dispatchEvent(new Event("focus")));
      await sharedEditor.waitFor({ state: "hidden" });
      await peerContext.close();
    }
  }
  await sharing.click();
  if (process.env.TEST_ATTACHMENTS === "1") {
    const filename = "browser-note.txt";
    await noteEditor.getByLabel(/Carica un allegato/).setInputFiles({
      name: filename,
      mimeType: "text/plain",
      buffer: Buffer.from("Browser fixture"),
    });
    const link = noteEditor.getByRole("link", { name: filename });
    await link.waitFor();
    const downloaded = await context.request.get(
      await link.getAttribute("href").then((p) => new URL(p, origin).href),
    );
    assert.equal(await downloaded.text(), "Browser fixture");
    await noteEditor
      .getByRole("button", { name: "Rimuovi " + filename })
      .click();
    await link.waitFor({ state: "detached" });
    await noteEditor.getByText("Cestino allegati", { exact: true }).click();
    await noteEditor
      .getByRole("button", { name: "Ripristina " + filename })
      .click();
    await link.waitFor();
    await noteEditor
      .getByLabel("Condividi " + filename + " con i lettori della pagina")
      .check();
    await noteEditor.getByText("Accesso al file aggiornato.").waitFor();
  }
  const downloadPromise = page.waitForEvent("download");
  await noteEditor.getByRole("button", { name: "Esporta Markdown" }).click();
  const download = await downloadPromise;
  assert.equal(download.suggestedFilename(), "Note di prova.md");
  const stream = await download.createReadStream();
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  assert.equal(
    Buffer.concat(chunks).toString(),
    "# Note di prova\n\nPrima versione\n",
  );
  await checkAccessibility(page, "Personal note editor");
  await noteEditor.getByRole("button", { name: "Duplica pagina" }).click();
  await page.waitForFunction(
    () =>
      document.querySelector("dialog input")?.value ===
      "Copia di Note di prova",
  );
  await noteEditor.getByRole("button", { name: "Archivia pagina" }).click();
  await page.getByLabel("Stato delle pagine").selectOption("archived");
  await page.getByRole("button", { name: "Copia di Note di prova" }).click();
  await noteEditor.getByRole("button", { name: "Ripristina pagina" }).click();
  await page.getByLabel("Stato delle pagine").selectOption("active");
  await page.getByRole("button", { name: "Copia di Note di prova" }).waitFor();
  await nav.getByRole("button", { name: "Panoramica" }).click();

  await page.getByRole("button", { name: /Cerca nel workspace/ }).click();
  const searchDialog = page.getByRole("dialog", {
    name: "Cerca nel workspace",
  });
  const typeFilter = searchDialog.getByLabel("Tipo di risultato");
  await typeFilter.selectOption("notes");
  await searchDialog.getByLabel("Cerca nel workspace").fill("Prima versione");
  const noteDetailResponse = page.waitForResponse(
    (r) =>
      r.request().method() === "GET" && /\/notes\/[a-f0-9-]+$/.test(r.url()),
  );
  await searchDialog
    .getByRole("button", {
      name: "Note di prova Pagina personale",
      exact: true,
    })
    .click();
  await noteEditor.getByText("Salvata · versione 5").waitFor();
  const fetched = await noteDetailResponse;
  const updatedNote = await context.request.put(fetched.url(), {
    headers: { Origin: origin },
    data: {
      title: "Note di prova",
      content: "Testo aggiornato da un’altra sessione",
      archived: false,
      version: 5,
    },
  });
  assert.equal(updatedNote.status(), 200);
  await noteEditor.getByLabel("Contenuto pagina").fill("Bozza da conservare");
  await noteEditor
    .getByRole("alert")
    .filter({ hasText: /La pagina è cambiata/ })
    .waitFor();
  assert.equal(
    await noteEditor.getByLabel("Contenuto pagina").inputValue(),
    "Bozza da conservare",
  );
  await noteEditor
    .getByRole("button", { name: "Scarta la bozza e ricarica" })
    .click();
  await noteEditor.getByText("Salvata · versione 6").waitFor();
  assert.equal(
    await noteEditor.getByLabel("Contenuto pagina").inputValue(),
    "Testo aggiornato da un’altra sessione",
  );
  await noteEditor.getByRole("button", { name: "Nuova sottopagina" }).click();
  await noteEditor.getByText("Salvata · versione 1").waitFor();
  await noteEditor.getByLabel("Titolo pagina").fill("Appendice");
  await noteEditor.getByText("Salvata · versione 2").waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await noteEditor
    .getByRole("button", { name: "Usa editor a blocchi" })
    .click();
  const rich = noteEditor.getByRole("textbox", { name: "Contenuto a blocchi" });
  await rich.fill("Consegna");
  await noteEditor
    .getByRole("button", { name: "Checklist", exact: true })
    .click();
  await noteEditor.getByRole("button", { name: "Spunta voce" }).click();
  await rich.locator('[data-check="true"]').waitFor();
  await noteEditor.getByRole("button", { name: "Chiudi", exact: true }).click();
  await page.getByRole("button", { name: /Appendice/ }).click();
  await rich
    .locator('[data-check="true"]')
    .filter({ hasText: "Consegna" })
    .waitFor();
  await noteEditor.getByRole("button", { name: "Aggiungi paragrafo" }).click();
  await noteEditor.getByRole("button", { name: "Link", exact: true }).click();
  await noteEditor
    .getByLabel("Indirizzo link")
    .fill("https://example.invalid/guida");
  await noteEditor.getByRole("button", { name: "Applica link" }).click();
  await rich.locator('a[href="https://example.invalid/guida"]').waitFor();
  await noteEditor.getByRole("button", { name: "Aggiungi paragrafo" }).click();
  await noteEditor
    .getByRole("button", { name: "Tabella", exact: true })
    .click();
  await rich.locator("td").first().click();
  await noteEditor.getByRole("button", { name: "Aggiungi riga" }).click();
  await noteEditor.getByRole("button", { name: "Aggiungi colonna" }).click();
  assert.equal(await rich.locator("tr").count(), 3);
  assert.equal(await rich.locator("td, th").count(), 9);
  await checkAccessibility(page, "Mobile subpage editor");
  await page.setViewportSize({ width: 1366, height: 900 });
  await noteEditor.getByRole("button", { name: "Chiudi" }).click();
  await nav.getByRole("button", { name: "Panoramica" }).click();
  await page.getByRole("button", { name: /Cerca nel workspace/ }).click();
  await typeFilter.selectOption("projects");
  await searchDialog.getByText("Design system", { exact: true }).waitFor();
  assert.equal(await searchDialog.locator(".task-row").count(), 0);
  await typeFilter.selectOption("tasks");
  await searchDialog
    .getByRole("button", { name: "Mostra altre attività" })
    .click();
  assert.equal(await searchDialog.locator(".task-row").count(), 40);
  await searchDialog.getByLabel("Cerca nel workspace").fill("Design system");
  await searchDialog.getByText("Nessun risultato.").waitFor();
  await typeFilter.selectOption("all");
  await searchDialog.getByText("Design system", { exact: true }).waitFor();
  await page.keyboard.press("Escape");

  await page
    .getByRole("button", { name: "Nuova attività", exact: true })
    .click();
  await checkAccessibility(page, "New task dialog");
  await page.getByLabel("Titolo attività").fill("Verifica interfaccia");
  await page.getByRole("dialog").getByLabel("Priorità").selectOption("Urgente");
  await page
    .getByRole("button", { name: "Crea attività", exact: true })
    .click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  const taskLinks = page.getByRole("dialog", { name: "Modifica attività" });
  const openTaskLinks = async () => {
    await nav.getByRole("button", { name: "Le mie attività" }).click();
    await page.getByRole("button", { name: /^Verifica interfaccia/ }).click();
    await taskLinks.getByText("Collegamenti", { exact: true }).press("Enter");
  };
  await openTaskLinks();
  const addTaskLink = async (kind, title) => {
    await taskLinks.getByLabel("Tipo di risorsa").selectOption(kind);
    await taskLinks.getByLabel("Cerca risorsa").fill(title);
    await taskLinks
      .getByLabel("Risorsa da collegare")
      .selectOption({ label: title });
    await taskLinks.getByRole("button", { name: "Collega risorsa" }).click();
    await taskLinks.getByText("Collegamento aggiunto.").waitFor();
  };
  await addTaskLink("note", "Note di prova");
  if (process.env.TEST_ATTACHMENTS === "1") {
    await addTaskLink("file", "manuale.txt");
    const download = taskLinks.getByRole("link", { name: "manuale.txt" });
    const url = new URL(await download.getAttribute("href"), origin);
    assert.equal(
      await (await context.request.get(url.href)).text(),
      "Manuale aggiornato",
    );
  }
  await checkAccessibility(page, "Task links dialog");
  await page.setViewportSize({ width: 390, height: 844 });
  await checkAccessibility(page, "Mobile task links dialog");
  await taskLinks
    .getByRole("button", { name: "Note di prova", exact: true })
    .click();
  await noteEditor.getByLabel("Titolo pagina").waitFor();
  assert.equal(
    await noteEditor.getByLabel("Titolo pagina").inputValue(),
    "Note di prova",
  );
  await noteEditor.getByRole("button", { name: "Chiudi" }).click();
  await page.setViewportSize({ width: 1366, height: 900 });
  await openTaskLinks();
  await taskLinks
    .getByRole("button", { name: "Rimuovi collegamento a Note di prova" })
    .click();
  await taskLinks.getByText("Collegamento rimosso.").waitFor();
  await taskLinks
    .getByRole("button", { name: "Note di prova", exact: true })
    .waitFor({ state: "hidden" });
  await taskLinks.getByRole("button", { name: "Chiudi" }).click();
  {
    const profile = await (
      await context.request.get(origin + "/api/v1/me")
    ).json();
    const workspace = profile.workspaces.find(
      (w) => w.name === "Studio Atlas",
    ).id;
    const base = origin + "/api/v1/workspaces/" + workspace;
    const overview = await (
      await context.request.get(base + "/overview")
    ).json();
    const project = overview.projects.find((p) => p.can_manage);
    assert.ok(project);
    const title = "Evento collegato alla verifica";
    const event = await context.request.post(base + "/calendar/events", {
      headers: { Origin: origin },
      data: { title, project_id: project.id, event_day: "2040-04-05" },
    });
    assert.equal(event.status(), 201);
    await openTaskLinks();
    await addTaskLink("event", title);
    await taskLinks.getByRole("button", { name: title, exact: true }).click();
    const detail = page.getByRole("dialog", { name: "Dettagli evento" });
    await detail.getByLabel("Titolo evento").waitFor();
    assert.equal(await detail.getByLabel("Titolo evento").inputValue(), title);
    await detail.getByRole("button", { name: "Chiudi" }).click();
  }
  const openAgenda = (tab = page) =>
    tab
      .getByRole("navigation", { name: "Navigazione principale" })
      .getByRole("button", { name: "Agenda" })
      .click();
  await openAgenda();
  const calendar = page.getByRole("region", { name: "Calendario scadenze" });
  const deadlines = page.getByRole("region", { name: "Impegni del giorno" });
  const openNotes = (tab = page) =>
    tab
      .getByRole("region", { name: "Impegni del giorno" })
      .getByRole("button", { name: "Note di Verifica interfaccia" })
      .click();
  await openNotes();
  const draft = page.getByLabel("Appunti");
  const saveNotes = page.getByRole("button", { name: "Salva note" });
  await draft.fill("Primo appunto\nSeconda riga");
  await saveNotes.click();
  await page.getByText("Note salvate.").waitFor();
  await checkAccessibility(page, "Task notes dialog");
  await page.keyboard.press("Escape");
  await page.reload();
  await openAgenda();
  await openNotes();
  await draft.waitFor();
  assert.equal(await draft.inputValue(), "Primo appunto\nSeconda riga");
  const otherTab = await context.newPage();
  await otherTab.goto(origin);
  await openAgenda(otherTab);
  await openNotes(otherTab);
  await otherTab.getByLabel("Appunti").fill("Versione condivisa tra sessioni");
  await otherTab.getByRole("button", { name: "Salva note" }).click();
  await otherTab.getByText("Note salvate.").waitFor();
  await otherTab.close();
  await draft.fill("Bozza da conservare");
  await saveNotes.click();
  await page.getByRole("alert").filter({ hasText: "altra sessione" }).waitFor();
  assert.equal(await draft.inputValue(), "Bozza da conservare");
  await page
    .getByRole("button", { name: "Scarta la bozza e ricarica" })
    .click();
  await draft.waitFor();
  assert.equal(await draft.inputValue(), "Versione condivisa tra sessioni");
  await page.keyboard.press("Escape");
  await checkAccessibility(page, "Populated calendar");
  await page.setViewportSize({ width: 390, height: 844 });
  await openNotes();
  await draft.waitFor();
  assert.equal(await draft.inputValue(), "Versione condivisa tra sessioni");
  await page.keyboard.press("Escape");
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.setViewportSize({ width: 1366, height: 900 });
  const nextMonth = calendar.getByRole("button", { name: "Mese successivo" });
  for (let step = 0; step < 12; step++) {
    await nextMonth.click();
    if (
      (await calendar.getByRole("heading").innerText())
        .toLowerCase()
        .includes("gennaio")
    )
      break;
  }
  assert.match(await calendar.getByRole("heading").innerText(), /gennaio/i);
  await calendar.getByRole("button", { pressed: true }).focus();
  await page.keyboard.press("ArrowLeft");
  const decemberEnd = calendar.getByRole("button", { pressed: true });
  await calendar
    .getByRole("button", { pressed: true, name: /31 dicembre/ })
    .waitFor();
  assert.ok(await decemberEnd.evaluate((el) => el === document.activeElement));
  await page
    .getByRole("button", { name: "Nuova attività", exact: true })
    .click();
  assert.match(await page.getByLabel("Scadenza").inputValue(), /-12-31$/);
  await page.keyboard.press("Escape");
  await calendar.getByRole("button", { name: "Mese precedente" }).click();
  assert.match(await calendar.getByRole("heading").innerText(), /novembre/i);
  await calendar.getByRole("button", { name: "Oggi", exact: true }).click();
  await deadlines
    .getByRole("button", { name: "Note di Verifica interfaccia" })
    .waitFor();
  await page
    .getByRole("navigation", { name: "Navigazione principale" })
    .getByRole("button", { name: "Le mie attività" })
    .click();
  const taskPage = page.getByRole("region", { name: "Viste attività" });
  const kanban = taskPage.getByRole("button", { name: "Kanban", exact: true });
  const tableView = taskPage.getByRole("button", {
    name: "Tabella",
    exact: true,
  });
  const taskStatus = taskPage.getByRole("combobox", {
    name: "Stato di Verifica interfaccia",
    exact: true,
  });
  const column = (name) => taskPage.getByRole("region", { name, exact: true });
  await kanban.click();
  await taskPage
    .getByRole("combobox", { name: "Priorità", exact: true })
    .selectOption("Urgente");
  assert.equal(await taskPage.getByRole("article").count(), 1);
  const card = column("Da fare")
    .getByRole("article")
    .filter({ hasText: "Verifica interfaccia" });
  const projectFilter = taskPage.getByRole("combobox", {
    name: "Progetto",
    exact: true,
  });
  const statusFilter = taskPage.getByRole("combobox", {
    name: "Stato",
    exact: true,
  });
  await projectFilter.selectOption({ label: "Operations hub" });
  assert.equal(await taskPage.getByRole("article").count(), 0);
  await projectFilter.selectOption({ label: "Design system" });
  await statusFilter.selectOption("in_review");
  assert.equal(await taskPage.getByRole("article").count(), 0);
  await statusFilter.selectOption("todo");
  await card.waitFor();
  await tableView.click();
  assert.equal(await taskPage.locator("tbody tr").count(), 1);
  await taskPage.getByRole("button", { name: "Elenco", exact: true }).click();
  await taskPage
    .getByRole("button", { name: "Note di Verifica interfaccia" })
    .waitFor();
  await projectFilter.selectOption("");
  await statusFilter.selectOption("");
  await kanban.click();
  await card.dragTo(column("In corso"));
  await column("In corso")
    .getByRole("button", { name: "Verifica interfaccia", exact: true })
    .waitFor();
  await checkAccessibility(page, "Filtered Kanban");
  await taskStatus.selectOption("in_review");
  await column("In revisione")
    .getByRole("button", { name: "Verifica interfaccia", exact: true })
    .waitFor();
  await taskPage
    .getByRole("button", { name: "Note di Verifica interfaccia" })
    .click();
  await draft.waitFor();
  assert.equal(await draft.inputValue(), "Versione condivisa tra sessioni");
  await page.keyboard.press("Escape");
  await page
    .getByRole("complementary")
    .getByRole("button", { name: "Operations hub", exact: true })
    .click();
  await page
    .getByRole("heading", { name: "Operations hub", exact: true })
    .waitFor();
  assert.equal(await taskPage.getByRole("article").count(), 0);
  await page.reload();
  const mainNav = page.getByRole("navigation", {
    name: "Navigazione principale",
  });
  const openTasks = () =>
    mainNav.getByRole("button", { name: "Le mie attività" }).click();
  const openOverview = () =>
    mainNav.getByRole("button", { name: "Panoramica" }).click();
  const openCount = page
    .locator(".metric")
    .filter({ hasText: "Attività aperte" })
    .locator("strong");
  await openCount.waitFor();
  const beforeCancel = Number(await openCount.innerText());
  await openTasks();
  await tableView.click();
  assert.equal(await taskStatus.inputValue(), "in_review");
  await taskStatus.selectOption("cancelled");
  await taskStatus.waitFor({ state: "hidden" });
  await taskPage.getByRole("button", { name: "Tutte", exact: true }).click();
  assert.equal(await taskStatus.inputValue(), "cancelled");
  await openOverview();
  assert.equal(Number(await openCount.innerText()), beforeCancel - 1);
  await openAgenda();
  assert.equal(
    await deadlines
      .getByRole("button", { name: "Note di Verifica interfaccia" })
      .count(),
    0,
  );
  await openTasks();
  await kanban.click();
  await taskPage
    .getByRole("combobox", { name: "Priorità", exact: true })
    .selectOption("Urgente");
  await page.setViewportSize({ width: 390, height: 844 });
  await column("Annullata")
    .getByRole("button", { name: "Verifica interfaccia", exact: true })
    .waitFor();
  await taskStatus.selectOption("todo");
  await column("Da fare")
    .getByRole("button", { name: "Verifica interfaccia", exact: true })
    .waitFor();
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await checkAccessibility(page, "Mobile Kanban");
  await page.setViewportSize({ width: 1366, height: 900 });
  await openAgenda();
  await deadlines
    .getByRole("button", { name: "Note di Verifica interfaccia" })
    .waitFor();
  await openTasks();
  await page
    .getByRole("button", { name: "Completa Verifica interfaccia", exact: true })
    .click();
  await page.getByRole("button", { name: "Completate", exact: true }).click();
  await page
    .getByRole("button", { name: "Riapri Verifica interfaccia" })
    .waitFor();
  await page.reload();
  await page.getByRole("button", { name: "Cerca nel workspace" }).click();
  await page
    .getByRole("textbox", { name: "Cerca nel workspace" })
    .fill("Verifica interfaccia");
  await page
    .getByRole("dialog")
    .getByText("Verifica interfaccia", { exact: true })
    .waitFor();
  await page.getByRole("button", { name: /^Verifica interfaccia/ }).click();
  await page.getByText("Cronologia degli stati", { exact: true }).click();
  await page.getByText("In corso → In revisione", { exact: true }).waitFor();
  await page.getByText("Annullata → Da fare", { exact: true }).waitFor();
  await checkAccessibility(page, "Task status history");
  await page.getByLabel("Titolo attività").fill("Titolo aggiornato");
  await page.getByRole("button", { name: "Salva modifiche" }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Cerca nel workspace" }).click();
  await page
    .getByRole("textbox", { name: "Cerca nel workspace" })
    .fill("Titolo aggiornato");
  await page
    .getByRole("dialog")
    .getByText("Titolo aggiornato", { exact: true })
    .waitFor();
  await page.getByRole("button", { name: /^Titolo aggiornato/ }).click();
  await page.getByRole("button", { name: "Condividi attività" }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await mainNav.getByRole("button", { name: "Progetti", exact: true }).click();
  await page
    .getByRole("button", { name: "Gestisci team di Design system" })
    .click();
  const team = page.getByRole("dialog", { name: "Team · Design system" });
  await team.waitFor();
  await page.keyboard.press("Escape");
  await page
    .getByRole("main")
    .getByRole("button", { name: /^Design system/ })
    .click();
  await page
    .getByRole("heading", { level: 1, name: "Design system" })
    .waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByRole("button", { name: "Gestisci team di Design system" })
    .click();
  await team.waitFor();
  await page.setViewportSize({ width: 1366, height: 900 });
  const candidate = team.getByRole("combobox", {
    name: "Membro del workspace",
  });
  await candidate.selectOption({ label: "Collaboratore demo" });
  await team.getByRole("button", { name: "Aggiungi al team" }).click();
  const role = team.getByRole("combobox", {
    name: "Ruolo di Collaboratore demo",
  });
  await role.selectOption("delegate");
  const assignee = team.getByRole("combobox", {
    name: "Assegnatario di Titolo aggiornato",
  });
  await assignee.selectOption({ label: "Collaboratore demo" });
  await page.waitForFunction(
    () =>
      document.querySelector(
        'select[aria-label="Assegnatario di Titolo aggiornato"]',
      )?.selectedOptions[0]?.textContent === "Collaboratore demo" &&
      !document.querySelector(
        'select[aria-label="Assegnatario di Titolo aggiornato"]',
      )?.disabled,
  );
  await checkAccessibility(page, "Project collaboration");
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(
    await team.evaluate(
      (el) =>
        el.scrollWidth <= el.clientWidth &&
        el.getBoundingClientRect().right <= innerWidth,
    ),
  );
  await checkAccessibility(page, "Mobile project collaboration");
  await page.setViewportSize({ width: 1366, height: 900 });
  await role.selectOption("removed");
  await role.waitFor({ state: "hidden" });
  assert.equal(await assignee.inputValue(), "");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /Profilo personale/ }).click();
  await page.getByText("Team di Studio Atlas", { exact: true }).click();
  await page.getByRole("button", { name: "Nuovo team" }).click();
  await page.getByLabel("Nome team").fill("Redazione");
  await page.getByLabel("Membri del team").selectOption({ label: "Studio" });
  await page.getByRole("button", { name: "Salva team" }).click();
  await page.getByRole("button", { name: "Redazione" }).waitFor();
  await page.getByLabel("Nome visualizzato").fill("Studio QA");
  await page.getByLabel("Fuso orario").fill("Europe/Rome");
  await page.getByRole("button", { name: "Salva profilo" }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.reload();
  await page
    .getByRole("button", { name: /Profilo personale/ })
    .getByText("Studio QA")
    .waitFor();
  await page.getByRole("button", { name: "Centro sicurezza" }).click();
  await page
    .getByRole("dialog")
    .getByText(/Sessione corrente/)
    .waitFor();
  await page.getByRole("dialog").getByText("Accesso effettuato").waitFor();
  await page.keyboard.press("Escape");
  const securityInbox = page.getByRole("dialog", { name: "Notifiche" });
  const openSecurityInbox = async () => {
    await page.getByRole("button", { name: "Notifiche", exact: true }).click();
    await securityInbox
      .getByRole("button", { name: "Sicurezza account" })
      .click();
  };
  const signInNotice = securityInbox
    .locator(".event-notice")
    .filter({ hasText: "Accesso effettuato" })
    .first();
  await openSecurityInbox();
  await signInNotice.getByText(/^Da leggere/).waitFor();
  await checkAccessibility(page, "Account notifications");
  await signInNotice.getByRole("button", { name: "Segna come letta" }).click();
  await signInNotice.getByText(/^Letta/).waitFor();
  await signInNotice
    .getByRole("button", { name: /^Accesso effettuato/ })
    .click();
  const linkedSecurity = page.getByRole("dialog", { name: "Centro sicurezza" });
  await linkedSecurity
    .getByRole("heading", { name: "Evento della notifica" })
    .waitFor();
  await linkedSecurity
    .getByText("Accesso effettuato", { exact: true })
    .first()
    .waitFor();
  await linkedSecurity.getByRole("button", { name: "Chiudi" }).click();
  await page.getByRole("button", { name: "Tema scuro" }).click();
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
  await checkAccessibility(page, "Dark overview");
  await page
    .getByLabel("Cambia workspace")
    .selectOption({ label: "Laboratorio" });
  await page.getByText("Crea il primo progetto del workspace.").waitFor();
  await openSecurityInbox();
  await signInNotice.getByText(/^Letta/).waitFor();
  await securityInbox.getByRole("button", { name: "Chiudi" }).click();
  await page
    .getByRole("button", { name: "Nuovo progetto", exact: true })
    .click();
  await page.getByLabel("Nome progetto").fill("Progetto di verifica");
  await page.getByLabel("Area", { exact: true }).fill("QA");
  await page
    .getByRole("button", { name: "Crea progetto", exact: true })
    .click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page
    .getByRole("main")
    .getByText("Progetto di verifica", { exact: true })
    .waitFor();
  await openTasks();
  await kanban.click();
  assert.equal(await taskPage.getByRole("article").count(), 0);
  await checkAccessibility(page, "Dark empty workspace board");
  await page.setViewportSize({ width: 390, height: 844 });
  const trigger = page.getByRole("button", { name: "Apri navigazione" });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const drawer = page.getByRole("dialog", { name: "Menu workspace" });
  await drawer.waitFor();
  await page.keyboard.press("Shift+Tab");
  assert.ok(
    await drawer
      .getByRole("button", { name: "Esci" })
      .evaluate((el) => el === document.activeElement),
  );
  await page.keyboard.press("Escape");
  await drawer.waitFor({ state: "hidden" });
  assert.ok(await trigger.evaluate((el) => el === document.activeElement));
  await page.getByRole("button", { name: "Apri navigazione" }).click();
  await page
    .getByRole("navigation", { name: "Navigazione principale" })
    .getByRole("button", { name: "Agenda" })
    .click();
  await page.getByRole("heading", { name: "Agenda", exact: true }).waitFor();
  await deadlines.getByText("Nessun impegno per questo giorno.").waitFor();
  await checkAccessibility(page, "Mobile agenda");
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
  const calendarViews = page.getByRole("group", { name: "Vista calendario" });
  const showView = (name) =>
    calendarViews.getByRole("button", { name, exact: true }).click();
  await showView("Elenco");
  await calendar.getByText("Nessun impegno in questo mese.").waitFor();
  await page.setViewportSize({ width: 1366, height: 900 });
  await page
    .getByRole("button", { name: "Nuova attività", exact: true })
    .click();
  await page.getByLabel("Titolo attività").fill("Cambio ora legale");
  await page.getByLabel("Scadenza").fill("2027-03-28");
  await page
    .getByRole("button", { name: "Crea attività", exact: true })
    .click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await openOverview();
  await page.getByRole("button", { name: /mar 28 Cambio ora legale/ }).click();
  await showView("Elenco");
  await calendar
    .getByRole("button", { name: /domenica 28 marzo 2027/i })
    .click();
  await calendar
    .getByRole("heading", { name: /domenica 28 marzo 2027/i })
    .waitFor();
  await deadlines
    .getByRole("button", { name: "Note di Cambio ora legale" })
    .waitFor();
  await page.getByRole("button", { name: "Nuovo evento", exact: true }).click();
  const eventForm = page.getByRole("dialog", {
    name: "Nuovo evento di progetto",
  });
  assert.equal(
    await eventForm.getByLabel("Data evento").inputValue(),
    "2027-03-28",
  );
  await eventForm.getByLabel("Titolo evento").fill("Revisione di progetto");
  await checkAccessibility(page, "Create project event");
  await eventForm
    .getByRole("button", { name: "Crea e invita il team" })
    .click();
  await eventForm.waitFor({ state: "hidden" });
  const participation = page.getByRole("combobox", {
    name: "Partecipazione a Revisione di progetto",
  });
  await participation.selectOption("accepted");
  await page.waitForFunction(
    () =>
      document.querySelector(
        'select[aria-label="Partecipazione a Revisione di progetto"]',
      )?.value === "accepted" &&
      !document.querySelector(
        'select[aria-label="Partecipazione a Revisione di progetto"]',
      ).disabled,
  );
  await showView("Elenco");
  assert.equal(
    await calendar
      .getByRole("combobox", { name: "Partecipazione a Revisione di progetto" })
      .inputValue(),
    "accepted",
  );
  await showView("Giorno");
  await calendar.getByRole("button", { name: "Giorno successivo" }).click();
  await calendar
    .getByRole("heading", { name: /lunedì 29 marzo 2027/i })
    .waitFor();
  await deadlines.getByText("Nessun impegno per questo giorno.").waitFor();
  await calendar.getByRole("button", { name: "Giorno precedente" }).click();
  await showView("Settimana");
  assert.equal(await calendar.getByRole("cell").count(), 7);
  const week = calendar.getByRole("table");
  await week.getByRole("button", { name: /lunedì 22 marzo/ }).waitFor();
  await week.getByRole("button", { name: /domenica 28 marzo/ }).waitFor();
  await calendar.getByRole("button", { name: "Settimana successiva" }).click();
  await week
    .getByRole("button", { name: /domenica 4 aprile/, pressed: true })
    .waitFor();
  await calendar.getByRole("button", { name: "Settimana precedente" }).click();
  await week
    .getByRole("button", { name: /domenica 28 marzo/, pressed: true })
    .waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await checkAccessibility(page, "Mobile week calendar");
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.getByRole("button", { name: "Nuovo evento", exact: true }).click();
  await eventForm.getByLabel("Titolo evento").fill("Invito futuro");
  const futureDay = new Date().getUTCFullYear() + 2 + "-10-31";
  await eventForm.getByLabel("Data evento").fill(futureDay);
  await eventForm
    .getByRole("button", { name: "Crea e invita il team" })
    .click();
  await eventForm.waitFor({ state: "hidden" });
  await page.reload();
  const inbox = page.getByRole("region", { name: "Inviti da confermare" });
  await inbox.getByRole("button", { name: /Invito futuro/ }).click();
  const futureResponse = deadlines.getByRole("combobox", {
    name: "Partecipazione a Invito futuro",
  });
  await futureResponse.selectOption("declined");
  await page.waitForFunction(
    () =>
      document.querySelector(
        'select[aria-label="Partecipazione a Invito futuro"]',
      )?.value === "declined",
  );
  await openOverview();
  await inbox
    .getByRole("button", { name: /Invito futuro/ })
    .waitFor({ state: "hidden" });
  await openAgenda();
  await deadlines.getByRole("button", { name: /^Invito futuro/ }).click();
  const details = page.getByRole("dialog", { name: "Dettagli evento" });
  await details.getByLabel("Titolo evento").fill("Riunione aggiornata");
  await details.getByLabel("Descrizione").fill("Ordine del giorno condiviso");
  await details
    .getByLabel("Data evento")
    .fill(futureDay.slice(0, 4) + "-11-02");
  await details.getByRole("button", { name: "Salva modifiche" }).click();
  await details.waitFor({ state: "hidden" });
  const updated = deadlines.getByRole("button", {
    name: /^Riunione aggiornata/,
  });
  const [opened] = await Promise.all([
    page.waitForResponse(
      (r) =>
        r.request().method() === "GET" &&
        /\/calendar\/events\/[0-9a-f-]+$/.test(r.url()),
    ),
    updated.click(),
  ]);
  const stored = await opened.json();

  assert.equal(
    await details.getByLabel("Descrizione").inputValue(),
    "Ordine del giorno condiviso",
  );
  await details.getByLabel("Descrizione").fill("Bozza locale");
  const concurrent = await context.request.put(opened.url(), {
    headers: { Origin: origin },
    data: {
      title: stored.title,
      event_day: stored.event_day,
      description: "Revisione concorrente",
      version: stored.event_version,
    },
  });
  assert.equal(concurrent.status(), 200);
  await details.getByRole("button", { name: "Salva modifiche" }).click();
  await details.getByRole("alert").waitFor();
  assert.equal(
    await details.getByLabel("Descrizione").inputValue(),
    "Bozza locale",
  );
  await details
    .getByRole("button", { name: "Scarta la bozza e ricarica" })
    .click();
  await page.waitForFunction(
    () =>
      document.querySelector("dialog textarea")?.value ===
      "Revisione concorrente",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await details.getByRole("button", { name: "Annulla evento" }).click();
  await checkAccessibility(page, "Confirm cancellation on mobile");
  await details.getByRole("button", { name: "Mantieni evento" }).click();
  await details.getByRole("button", { name: "Annulla evento" }).click();
  await details.getByRole("button", { name: "Conferma annullamento" }).click();
  await details.waitFor({ state: "hidden" });
  await updated.click();
  await details.getByText("Evento annullato", { exact: true }).waitFor();
  assert.equal(
    await details.getByRole("button", { name: "Salva modifiche" }).count(),
    0,
  );
  await page.keyboard.press("Escape");
  assert.equal(
    await page
      .getByRole("combobox", { name: "Partecipazione a Riunione aggiornata" })
      .count(),
    0,
  );
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.getByRole("button", { name: "Nuovo evento", exact: true }).click();
  await eventForm.getByLabel("Titolo evento").fill("Passaggio consegne");
  await eventForm.getByLabel("Durata evento").selectOption("timed");
  assert.equal(
    await eventForm.getByLabel("Fuso di origine").inputValue(),
    "Europe/Rome",
  );
  const start = eventForm.getByLabel("Inizio evento", { exact: true }),
    end = eventForm.getByLabel("Fine evento", { exact: true });
  await start.fill("2027-03-28T02:30");
  await end.fill("2027-03-28T04:00");
  await eventForm
    .getByText("Questo orario non esiste nel fuso scelto.")
    .waitFor();
  assert.equal(
    await eventForm.locator("form").evaluate((form) => form.checkValidity()),
    false,
  );
  await start.fill("2027-10-31T02:45");
  await end.fill("2027-10-31T02:15");
  await eventForm
    .getByLabel("Occorrenza · Inizio evento")
    .selectOption("earlier");
  await eventForm.getByLabel("Occorrenza · Fine evento").selectOption("later");
  await checkAccessibility(page, "Timed event fold selection");
  const [creation] = await Promise.all([
    page.waitForResponse(
      (r) =>
        r.request().method() === "POST" && r.url().endsWith("/calendar/events"),
    ),
    eventForm.getByRole("button", { name: "Crea e invita il team" }).click(),
  ]);
  assert.equal(creation.status(), 201);
  const createdEvent = await creation.json();
  const storedSchedule = await context.request.get(
    creation.url() + "/" + createdEvent.id,
  );
  const { starts_at, ends_at, time_zone } = await storedSchedule.json();
  assert.deepEqual(
    [starts_at, ends_at, time_zone],
    ["2027-10-31T00:45:00.000Z", "2027-10-31T01:15:00.000Z", "Europe/Rome"],
  );
  await eventForm.waitFor({ state: "hidden" });
  await deadlines.getByRole("button", { name: /^Passaggio consegne/ }).click();
  assert.equal(
    await details.getByLabel("Occorrenza · Fine evento").inputValue(),
    "later",
  );
  assert.equal(
    await details.getByLabel("Occorrenza · Inizio evento").inputValue(),
    "earlier",
  );
  assert.ok(
    await details.getByRole("button", { name: "Salva modifiche" }).isDisabled(),
  );
  await details
    .getByLabel("Fine evento", { exact: true })
    .fill("2027-11-01T00:01");
  await page.setViewportSize({ width: 390, height: 844 });
  await checkAccessibility(page, "Mobile timed event edit");
  await details.getByRole("button", { name: "Salva modifiche" }).click();
  await details.waitFor({ state: "hidden" });
  await showView("Giorno");
  await calendar.getByRole("button", { name: "Giorno successivo" }).click();
  await deadlines
    .getByRole("button", { name: /^Passaggio consegne/ })
    .waitFor();
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.getByRole("button", { name: /Profilo personale/ }).click();
  await page.getByLabel("Fuso orario").fill("America/New_York");
  await page.getByRole("button", { name: "Salva profilo" }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await deadlines
    .getByRole("button", { name: /^Passaggio consegne/ })
    .waitFor({ state: "hidden" });
  await calendar.getByRole("button", { name: "Giorno precedente" }).click();
  await calendar.getByRole("button", { name: "Giorno precedente" }).click();
  const shifted = deadlines.getByRole("button", {
    name: /^Passaggio consegne/,
  });
  await shifted.waitFor();
  assert.match(await shifted.innerText(), /20:45/);
  await shifted.click();
  assert.equal(
    await details.getByLabel("Fuso di origine").inputValue(),
    "Europe/Rome",
  );
  assert.equal(
    (
      await details.getByLabel("Inizio evento", { exact: true }).inputValue()
    ).slice(0, 16),
    "2027-10-31T02:45",
  );
  await page.keyboard.press("Escape");
  const upcoming = (minutes) =>
    new Date(
      Math.floor(Date.now() / 1000) * 1000 + minutes * 60_000,
    ).toISOString();
  const reminderTitle = "Verifica promemoria";
  const { project_id } = await (
    await context.request.get(creation.url() + "/" + createdEvent.id)
  ).json();
  const reminder = await context.request.post(creation.url(), {
    headers: { Origin: origin },
    data: {
      project_id,
      title: reminderTitle,
      kind: "timed",
      starts_at: upcoming(10),
      ends_at: upcoming(30),
      time_zone: "Europe/Rome",
    },
  });
  assert.equal(reminder.status(), 201);
  const reminderId = (await reminder.json()).id;
  const rsvp = await context.request.put(
    creation.url() + "/" + reminderId + "/rsvp",
    {
      headers: { Origin: origin },
      data: { version: 1, response: "accepted" },
    },
  );
  assert.equal(rsvp.status(), 200);
  await openOverview();
  const reminderCard = page.getByRole("region", { name: "Promemoria eventi" });
  await reminderCard
    .getByRole("button", { name: new RegExp(reminderTitle) })
    .click();
  await details.getByLabel("Titolo evento").waitFor();
  assert.equal(
    await details.getByLabel("Titolo evento").inputValue(),
    reminderTitle,
  );
  await page.keyboard.press("Escape");
  await openOverview();
  await reminderCard
    .getByRole("button", { name: new RegExp(reminderTitle) })
    .waitFor();
  await page.getByRole("button", { name: "Notifiche", exact: true }).click();
  const notifications = page.getByRole("dialog", {
    name: "Notifiche",
  });
  await notifications
    .getByText("Caricamento notifiche…")
    .waitFor({ state: "hidden" });
  await checkAccessibility(page, "Notification center");
  await page.keyboard.press("Escape");
  const reminderPreference = page.getByLabel(
    "Promemoria degli eventi confermati",
  );
  const visitProfile = () =>
    page.getByRole("button", { name: /Profilo personale/ }).click();
  await visitProfile();
  await reminderPreference.selectOption("off");
  await page.getByRole("button", { name: "Salva profilo" }).click();
  await reminderCard.waitFor({ state: "hidden" });
  await page.reload();
  await visitProfile();
  assert.equal(await reminderPreference.inputValue(), "off");
  await reminderPreference.selectOption("on");
  await page.getByRole("button", { name: "Salva profilo" }).click();
  await reminderCard.waitFor();
  const cancellation = await context.request.put(
    creation.url() + "/" + reminderId,
    {
      headers: { Origin: origin },
      data: { version: 1, cancelled: true },
    },
  );
  assert.equal(cancellation.status(), 200);
  await reminderCard.waitFor({ state: "hidden", timeout: 45_000 });
  {
    const recipient = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    try {
      assert.equal(
        (
          await recipient.request.post(origin + "/api/v1/auth/local", {
            headers: { Origin: origin },
          })
        ).status(),
        201,
      );
      const profile = await (
        await context.request.get(origin + "/api/v1/me")
      ).json();
      const workspace = profile.workspaces.find(
        (candidate) => candidate.name === "Studio Atlas",
      ).id;
      const recipientCookie = (await recipient.cookies()).find(
        (cookie) => cookie.name === "forma_session",
      );
      const config = JSON.parse(await readFile(".local/database.json", "utf8"));
      const db = new pg.Client({
        host: "127.0.0.1",
        port: Number(process.env.PGPORT || 55431),
        user: "dashboard_runtime",
        password: config.runtime,
        database: "postgres",
      });
      await db.connect();
      let recipientId;
      try {
        const {
          rows: [membership],
        } = await db.query(
          "INSERT INTO memberships(workspace_id,user_id) SELECT $1,user_id FROM sessions WHERE digest=$2 RETURNING user_id",
          [
            workspace,
            createHash("sha256").update(recipientCookie.value).digest("hex"),
          ],
        );
        recipientId = membership.user_id;
      } finally {
        await db.end();
      }
      const send = (path, method, data) =>
        context.request.fetch(
          origin + "/api/v1/workspaces/" + workspace + path,
          { method, headers: { Origin: origin }, data },
        );
      const project = await send("/projects", "POST", {
        name: "Verifica notifiche",
        category: "QA",
        color: "blue",
      });
      assert.equal(project.status(), 201);
      const { id: projectId } = await project.json();
      const team = "/projects/" + projectId;
      const member = team + "/members/" + recipientId;
      assert.equal(
        (await send(member, "PUT", { role: "member", version: 0 })).status(),
        200,
      );
      const calendarTitle = "Invito alla revisione delle notifiche";
      assert.equal(
        (
          await send("/calendar/events", "POST", {
            title: calendarTitle,
            project_id: projectId,
            event_day: "2040-04-06",
          })
        ).status(),
        201,
      );
      const title = "Preparare la revisione delle notifiche";
      const task = await send("/tasks", "POST", {
        title,
        project_id: projectId,
        due: "2020-06-14",
        priority: "Alta",
      });
      assert.equal(task.status(), 201);
      const { id: taskId } = await task.json();
      assert.equal(
        (
          await send("/tasks/" + taskId + "/share", "PUT", { version: 1 })
        ).status(),
        200,
      );
      assert.equal(
        (
          await send(team + "/assignments/" + taskId, "PUT", {
            assignee_id: recipientId,
            version: 2,
          })
        ).status(),
        200,
      );

      const received = await recipient.newPage();
      await received.goto(origin + "/?w=" + workspace);
      const openInbox = () =>
        received
          .getByRole("button", { name: "Notifiche", exact: true })
          .click();
      const inbox = received.getByRole("dialog", { name: "Notifiche" });
      const entry = inbox
        .locator(".event-notice")
        .filter({ hasText: "Attività assegnata" });
      const deadline = inbox
        .locator(".event-notice")
        .filter({ hasText: "Scadenza superata" });
      const invitation = inbox
        .locator(".event-notice")
        .filter({ hasText: calendarTitle });
      await openInbox();
      await entry.getByText(/Da leggere/).waitFor();
      await invitation.getByText(/Invito · Da leggere/).waitFor();
      await deadline.getByText(/Scadenza superata · Da leggere/).waitFor();
      await checkAccessibility(
        received,
        "Mobile calendar, assignment and deadline notifications",
      );
      await invitation
        .getByRole("button", { name: "Segna come letto fino a qui" })
        .click();
      await invitation.getByText(/Invito · Letta/).waitFor();
      await entry.getByText(/Da leggere/).waitFor();
      await entry.getByRole("button", { name: "Segna come letta" }).click();
      await entry.getByText(/Attività assegnata · Letta/).waitFor();
      await deadline.getByRole("button", { name: "Segna come letta" }).click();
      await deadline.getByText(/Scadenza superata · Letta/).waitFor();
      await received.reload();
      await openInbox();
      await entry.getByText(/Attività assegnata · Letta/).waitFor();
      await deadline.getByText(/Scadenza superata · Letta/).waitFor();
      await deadline.getByRole("button", { name: new RegExp(title) }).click();
      const editTask = received.getByRole("dialog", {
        name: "Modifica attività",
      });
      assert.equal(
        await editTask.getByLabel("Titolo attività").inputValue(),
        title,
      );
      assert.equal(
        await editTask.getByLabel("Scadenza").inputValue(),
        "2020-06-14",
      );
      await editTask.getByRole("button", { name: "Chiudi" }).click();
      await received.setViewportSize({ width: 1280, height: 720 });
      const setDeadlinePreference = async (value) => {
        await received
          .getByRole("button", { name: /Profilo personale/ })
          .click();
        const preferences = received.getByRole("dialog", {
          name: "Profilo personale",
        });
        await preferences
          .getByLabel("Avvisi sulle scadenze delle attività")
          .selectOption(value);
        await preferences
          .getByRole("button", { name: "Salva profilo" })
          .click();
        await preferences.waitFor({ state: "hidden" });
      };
      await setDeadlinePreference("off");
      await openInbox();
      await entry.waitFor();
      assert.equal(await deadline.count(), 0);
      await inbox.getByRole("button", { name: "Chiudi" }).click();
      await setDeadlinePreference("on");
      await openInbox();
      await deadline.getByText(/Scadenza superata · Letta/).waitFor();
      assert.equal(
        (await send(member, "PUT", { role: "removed", version: 1 })).status(),
        200,
      );
      await received.evaluate(() => window.dispatchEvent(new Event("focus")));
      await inbox.getByText("Nessuna notifica.").waitFor();
      const fixtureAdmin = new pg.Client({
        host: "127.0.0.1",
        port: Number(process.env.PGPORT || 55431),
        user: "local_owner",
        password: config.admin,
        database: "postgres",
      });
      await fixtureAdmin.connect();
      try {
        await fixtureAdmin.query(
          "UPDATE memberships SET active=false WHERE user_id=$1",
          [recipientId],
        );
      } finally {
        await fixtureAdmin.end();
      }
      await received.reload();
      await openInbox();
      await inbox
        .getByRole("button", { name: /^Accesso effettuato/ })
        .waitFor();
      assert.equal(
        await inbox.getByRole("group", { name: "Ambito notifiche" }).count(),
        0,
      );
    } finally {
      await recipient.close();
    }
  }
  console.log(
    "PASS dashboard, task workflow and links, note and file workflows, calendar and RSVP, unified notifications, workspace switching, responsive layout and accessibility.",
  );
} finally {
  await browser.close();
}
