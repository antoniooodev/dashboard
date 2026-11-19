import assert from "node:assert/strict";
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
    .getByRole("textbox", { name: "Cerca progetti o attività" })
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
    .getByRole("textbox", { name: "Cerca progetti o attività" })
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
  await page.getByRole("button", { name: "Tema scuro" }).click();
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
  await checkAccessibility(page, "Dark overview");
  await page
    .getByLabel("Cambia workspace")
    .selectOption({ label: "Laboratorio" });
  await page.getByText("Crea il primo progetto del workspace.").waitFor();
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
  console.log(
    "PASS dashboard, Kanban, table, priority filtering, status transitions, task editing, notes persistence and conflicts, calendar navigation, project invitations and RSVP, workspace switching, responsive layout and accessibility.",
  );
} finally {
  await browser.close();
}
