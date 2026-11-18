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
  await page
    .getByRole("button", { name: "Crea attività", exact: true })
    .click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  const navigation = page.getByRole("navigation", {
    name: "Navigazione principale",
  });
  const openAgenda = () =>
    navigation.getByRole("button", { name: "Agenda" }).click();
  await openAgenda();
  const calendar = page.getByRole("region", { name: "Calendario scadenze" });
  const deadlines = page.getByRole("region", { name: "Scadenze del giorno" });
  const openNotes = () =>
    deadlines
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
  const loading = page.waitForResponse(
    (response) =>
      response.url().endsWith("/notes") &&
      response.request().method() === "GET",
  );
  await openNotes();
  const noteResponse = await loading;
  const persisted = await noteResponse.json();
  await draft.waitFor();
  assert.equal(await draft.inputValue(), "Primo appunto\nSeconda riga");
  const concurrent = await context.request.put(noteResponse.url(), {
    headers: { Origin: origin },
    data: {
      text: "Versione condivisa tra sessioni",
      version: persisted.version,
    },
  });
  assert.equal(concurrent.status(), 200);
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
  await deadlines
    .getByText("Nessuna scadenza aperta per questo giorno.")
    .waitFor();
  await checkAccessibility(page, "Mobile agenda");
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
  console.log(
    "PASS dashboard, task editing, notes persistence and conflicts, calendar navigation, workspace switching, responsive layout and accessibility.",
  );
} finally {
  await browser.close();
}
