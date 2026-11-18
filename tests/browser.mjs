import assert from "node:assert/strict";
import { chromium } from "playwright";

const origin = process.env.TEST_ORIGIN || "http://127.0.0.1:3100";
if (!(await fetch(origin + "/api/v1/auth/mode").then((r) => r.json())).local) {
  throw new Error("Browser tests require the isolated development service.");
}
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1366, height: 900 },
  });
  await page.goto(origin);
  await page.getByRole("heading", { name: "Panoramica" }).waitFor();
  await page
    .getByRole("button", { name: "Nuova attività", exact: true })
    .click();
  await page.getByLabel("Titolo attività").fill("Verifica interfaccia");
  await page
    .getByRole("button", { name: "Crea attività", exact: true })
    .click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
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
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Tema scuro" }).click();
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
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
  await page.getByRole("button", { name: "Apri navigazione" }).click();
  await page
    .getByRole("navigation", { name: "Navigazione principale" })
    .getByRole("button", { name: "Agenda" })
    .click();
  await page.getByRole("heading", { name: "Agenda", exact: true }).waitFor();
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
  console.log(
    "PASS dashboard, create, complete, reload, search, theme, workspace switch and mobile navigation.",
  );
} finally {
  await browser.close();
}
