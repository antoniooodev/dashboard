import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { chromium, firefox, webkit } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { syntheticPdf } from "../backend/tests/helpers/synthetic-pdf.mjs";
import { accountItem } from "./helpers/account-menu.mjs";
import { verifyPlatformWorkspaceBrowser } from "./helpers/platform-workspaces-browser.mjs";
import { verifyExpenseClaimsBrowser } from "./helpers/expense-claims-browser.mjs";
import { verifyMemberOffboardingBrowser } from "./helpers/member-offboarding-browser.mjs";
import { verifyNoteCollaboration } from "./helpers/note-collaboration-browser.mjs";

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
assert.equal((await fetch(origin + "/internal/health/ready")).status, 404);
{
  // Each page carries a fresh script nonce and a deny-by-default policy.
  const policies = await Promise.all(
    [0, 1].map(async () => {
      const response = await fetch(origin + "/");
      const policy = response.headers.get("content-security-policy") ?? "";
      assert.match(
        policy,
        /script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'/,
      );
      assert.match(policy, /object-src 'none'/);
      assert.match(policy, /frame-ancestors 'none'/);
      assert.equal(
        response.headers.get("cross-origin-opener-policy"),
        "same-origin",
      );
      assert.match(
        response.headers.get("permissions-policy") ?? "",
        /geolocation=\(\)/,
      );
      const html = await response.text();
      const nonce = /'nonce-([^']+)'/.exec(policy)[1];
      assert.ok(
        [...html.matchAll(/<script\b[^>]*>/g)].every(([tag]) =>
          tag.includes('nonce="' + nonce + '"'),
        ),
      );
      return nonce;
    }),
  );
  assert.notEqual(policies[0], policies[1]);
}
const browserName = process.env.TEST_BROWSER || "chromium";
const engines = new Map([
  ["chromium", chromium],
  ["firefox", firefox],
  ["webkit", webkit],
  ["edge", chromium],
]);
const engine = engines.get(browserName);
if (!engine) throw new Error("Unsupported test browser: " + browserName);
// Use separate application data for the pinned macOS Firefox build.
const firefoxData =
  browserName === "firefox" && process.platform === "darwin"
    ? await mkdtemp(join(tmpdir(), "forma-firefox-"))
    : null;
let browser;
try {
  if (firefoxData) {
    // Firefox otherwise creates these with macOS home-folder ACLs.
    await Promise.all(
      ["Documents", "Downloads", "Library/Application Support"].map((name) =>
        mkdir(join(firefoxData, name), { mode: 0o700, recursive: true }),
      ),
    );
  }
  browser = await engine.launch({
    ...(browserName === "edge" && { channel: "msedge" }),
    ...(firefoxData && {
      env: { ...process.env, CFFIXED_USER_HOME: firefoxData },
    }),
  });
  const context = await browser.newContext({
    colorScheme: "light",
    viewport: { width: 1366, height: 900 },
  });
  const page = await context.newPage();
  await page.goto(origin + "/precedente");
  await page.getByRole("heading", { name: "Panoramica" }).waitFor();
  await page.getByRole("heading", { name: "Andamento attività" }).waitFor();
  await checkAccessibility(page, "Light overview");
  const layoutControl = page.getByText("Personalizza panoramica", {
    exact: true,
  });
  await layoutControl.click();
  await page.getByRole("button", { name: "Sposta Progetti in alto" }).click();
  await page.getByRole("checkbox", { name: "Prossimi eventi" }).uncheck();
  await page.getByRole("button", { name: "Salva panoramica" }).click();
  await page.getByText("Panoramica aggiornata.").waitFor();
  await page.reload();
  await layoutControl.click();
  assert.equal(
    await page.getByRole("checkbox", { name: "Prossimi eventi" }).isChecked(),
    false,
  );
  assert.ok(
    (await page.locator(".dashboard-widget-options li").allTextContents())
      .at(-1)
      ?.includes("Prossimi eventi"),
  );
  const profileForLayout = await (
    await context.request.get(origin + "/api/v1/me")
  ).json();
  const selectedWorkspace = profileForLayout.workspaces.find(
    ({ name }) => name === "Studio Atlas",
  );
  assert.ok(selectedWorkspace);
  const projectModel = page.getByLabel("Progetto del modello");
  await projectModel.selectOption({ label: "Design system" });
  await page
    .getByRole("button", { name: "Pubblica modello del progetto" })
    .click();
  await page.getByText("Modello del progetto pubblicato.").waitFor();
  await page.getByRole("checkbox", { name: "Prossimi eventi" }).check();
  await page
    .getByRole("button", { name: "Carica modello", exact: true })
    .click();
  assert.equal(
    await page.getByRole("checkbox", { name: "Prossimi eventi" }).isChecked(),
    false,
  );
  await checkAccessibility(page, "Project dashboard template");
  await page
    .getByRole("button", { name: "Ritira modello del progetto" })
    .click();
  await page.getByText("Modello del progetto ritirato.").waitFor();
  assert.equal(
    (
      await context.request.put(
        `${origin}/api/v1/workspaces/${selectedWorkspace.id}/overview/layout`,
        {
          headers: { Origin: origin },
          data: {
            revision: 1,
            widgets: ["activity", "events", "tasks", "deadlines", "projects"],
          },
        },
      )
    ).status(),
    200,
  );
  await page.reload();
  await page.getByText("Report attività", { exact: true }).click();
  await page.getByRole("button", { name: "Genera report" }).click();
  await page
    .getByText("Minuti stimati sulle scadenze", { exact: true })
    .waitFor();
  await page.getByText("Andamento giornaliero", { exact: true }).click();
  const dailyReport = page.getByRole("table", {
    name: "Andamento giornaliero delle attività",
  });
  await dailyReport.getByRole("rowheader").first().waitFor();
  const dailyDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "Esporta andamento CSV" }).click();
  const dailyFile = await dailyDownload;
  assert.match(dailyFile.suggestedFilename(), /^forma-attivita-.*\.csv$/);
  assert.match(
    await readFile(await dailyFile.path(), "utf8"),
    /^date,created,completed,scheduled,estimated_minutes\r\n\d{4}-\d{2}-\d{2},/,
  );
  await checkAccessibility(page, "Filtered activity report");
  for (const theme of ["light", "dark"]) {
    await page.setViewportSize({ width: 1440, height: 900 });
    if (theme === "dark") await (await accountItem(page, "Tema scuro")).click();
    for (const width of [1440, 1024, 768, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.getByRole("button", { name: "Genera report" }).waitFor();
      assert.equal(
        await page.locator("html").getAttribute("data-theme"),
        theme,
      );
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth),
        width,
      );
    }
  }
  await checkAccessibility(page, "Mobile dark activity report");
  await page.setViewportSize({ width: 1366, height: 900 });
  await (await accountItem(page, "Tema chiaro")).click();
  await page.getByText("Report attività", { exact: true }).click();
  const nav = page.getByRole("navigation", { name: "Navigazione principale" });
  const chat = nav.getByRole("button", { name: "Chat", exact: true });
  if (await chat.count()) {
    const keys = JSON.parse(await readFile(".local/database.json", "utf8"));
    const chatFixture = new pg.Client({
      host: "127.0.0.1",
      port: Number(process.env.PGPORT || 55431),
      user: "local_owner",
      password: keys.admin,
      database: "postgres",
    });
    await chatFixture.connect();
    try {
      const { rowCount } = await chatFixture.query(
        `INSERT INTO project_members(workspace_id,project_id,user_id)
         SELECT p.workspace_id,p.id,m.user_id FROM projects p
         JOIN memberships m ON m.workspace_id=p.workspace_id
         JOIN identities i ON i.id=m.user_id AND i.name='Collaboratore demo'
         WHERE p.workspace_id=$1 AND p.name='Operations hub' ON CONFLICT DO NOTHING`,
        [selectedWorkspace.id],
      );
      assert.equal(rowCount, 1);
    } finally {
      await chatFixture.end();
    }
    await chat.click();
    const opened = page.waitForResponse((response) =>
      /\/api\/chat\/v1\/workspaces\/[^/]+\/threads\/[0-9a-f-]{36}$/.test(
        response.url(),
      ),
    );
    await page
      .getByRole("complementary", { name: "Conversazioni" })
      .getByRole("button", { name: /Operations hub/ })
      .click();
    assert.equal((await opened).status(), 200);
    const composer = page.getByRole("textbox", { name: "Scrivi un messaggio" });
    await composer.fill("Reazione sintetica di verifica");
    const mentionSection = page
      .locator("form.chat-compose details")
      .filter({ hasText: "Menziona persone" });
    await mentionSection
      .getByText("Menziona persone", { exact: true })
      .press("Enter");
    await mentionSection
      .getByRole("searchbox", { name: "Cerca tra i partecipanti" })
      .fill("Collaboratore");
    await mentionSection
      .getByRole("button", { name: "Menziona Collaboratore demo" })
      .click();
    await checkAccessibility(page, "Chat mention composer");
    await page.getByRole("button", { name: "Invia", exact: true }).click();
    const entry = page
      .getByRole("log", { name: "Cronologia della conversazione" })
      .getByRole("listitem")
      .filter({ hasText: "Reazione sintetica di verifica" });
    await entry.getByRole("button", { name: /^Reazioni al messaggio/ }).click();
    await entry.getByRole("button", { name: "Mi piace", exact: true }).click();
    await entry
      .getByRole("button", { name: "Mi piace (1)", pressed: true })
      .waitFor();
    await checkAccessibility(page, "Chat reactions");
    await entry
      .getByRole("button", { name: "Mi piace (1)", pressed: true })
      .click();
    await entry
      .getByRole("button", { name: "Mi piace", exact: true, pressed: false })
      .waitFor();
    await composer.fill("Messaggio più recente della verifica");
    await page.getByRole("button", { name: "Invia", exact: true }).click();
    await page
      .getByText("Messaggio più recente della verifica", { exact: true })
      .waitFor();
    await page.getByRole("button", { name: /Cerca nel workspace/ }).click();
    const search = page.getByRole("dialog", { name: "Cerca nel workspace" });
    await search.getByLabel("Tipo di risultato").selectOption("messages");
    await search
      .getByLabel("Cerca nel workspace")
      .fill("Reazione sintetica di verifica");
    await search
      .getByRole("button", { name: /Reazione sintetica di verifica/ })
      .click();
    await entry.waitFor();
    assert.equal(await entry.getAttribute("data-search-target"), "true");
    assert.equal(
      await page
        .getByText("Messaggio più recente della verifica", { exact: true })
        .count(),
      0,
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await checkAccessibility(page, "Mobile message search result");
    await page
      .getByRole("button", { name: "Mostra i messaggi recenti" })
      .click();
    await page
      .getByText("Messaggio più recente della verifica", { exact: true })
      .waitFor();
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.getByRole("button", { name: "Nuova conversazione" }).click();
    const directForm = page.locator("form").filter({
      has: page.getByRole("checkbox", { name: "Canale privato" }),
    });
    await directForm.getByLabel("Cerca partecipanti").fill("Collaboratore");
    await directForm
      .getByRole("checkbox", { name: "Collaboratore demo" })
      .check();
    await directForm
      .getByRole("button", { name: "Avvia conversazione" })
      .click();
    const presence = page.getByRole("button", {
      name: "Mostra la mia presenza",
    });
    if (process.env.CHAT_PRESENCE_ENABLED !== "0") {
      await page
        .getByRole("button", { name: "Mostra la mia presenza", pressed: false })
        .press("Enter");
      await page
        .getByRole("button", { name: "Mostra la mia presenza", pressed: true })
        .waitFor();
      await checkAccessibility(page, "Optional direct Chat presence");
      await presence.press("Enter");
      await page
        .getByRole("button", { name: "Mostra la mia presenza", pressed: false })
        .waitFor();
    }
    await page.getByRole("button", { name: "Blocca contatto" }).press("Enter");
    await page.getByText(/Contatto bloccato/).waitFor();
    await composer.waitFor({ state: "hidden" });
    await presence.waitFor({ state: "hidden" });
    await checkAccessibility(page, "Blocked direct conversation");
    await page.getByRole("button", { name: "Sblocca contatto" }).press("Enter");
    await composer.waitFor();
    // Fresh sign-in returns through the dashboard after replacing the session.
    await page.goto("about:blank");
    assert.equal(
      (
        await context.request.post(origin + "/api/v1/auth/local/confirm", {
          headers: { Origin: origin },
        })
      ).status(),
      204,
    );
    await page.goto(origin + "/precedente");
    await nav.getByRole("button", { name: "Chat", exact: true }).click();
    await page.getByRole("button", { name: "Nuova conversazione" }).click();
    const channelForm = page.locator("form").filter({
      has: page.getByRole("checkbox", { name: "Canale privato" }),
    });
    await channelForm.getByRole("checkbox", { name: "Canale privato" }).check();
    await channelForm.getByLabel("Nome del canale").fill("Canale sintetico");
    await channelForm.getByLabel("Cerca partecipanti").fill("Collaboratore");
    await channelForm
      .getByRole("checkbox", { name: "Collaboratore demo" })
      .check();
    await channelForm.getByRole("button", { name: "Crea canale" }).click();
    await page.getByRole("heading", { name: "Canale sintetico" }).waitFor();
    const channelMessage = "Testo da moderare nel canale";
    await composer.fill(channelMessage);
    await page.getByRole("button", { name: "Invia", exact: true }).click();
    const message = page
      .getByRole("listitem")
      .filter({ hasText: channelMessage });
    await message.getByRole("button", { name: "Modera messaggio 1" }).click();
    const moderation = page.getByRole("dialog", {
      name: "Rimuovi messaggio dal canale",
    });
    await checkAccessibility(page, "Private channel message moderation");
    await moderation
      .getByRole("button", { name: "Rimuovi dal canale" })
      .click();
    await page.getByText("Messaggio rimosso", { exact: true }).waitFor();
    assert.equal(
      await page.getByText(channelMessage, { exact: true }).count(),
      0,
    );
    await page
      .getByRole("button", { name: "Partecipanti", exact: true })
      .click();
    const channelRoster = page.getByRole("dialog", {
      name: "Gestisci partecipanti del canale",
    });
    await checkAccessibility(page, "Private channel roster");
    await channelRoster
      .getByRole("button", { name: "Revoca accesso a Collaboratore demo" })
      .click();
    await channelRoster
      .getByText("Accesso al canale revocato.", { exact: true })
      .waitFor();
    await page.keyboard.press("Escape");
    await nav.getByRole("button", { name: "Panoramica", exact: true }).click();
  }
  if (
    await nav.getByRole("button", { name: "Riunioni", exact: true }).count()
  ) {
    const now = Date.now();
    const fixture = await context.request.post(
      origin + "/api/v1/workspaces/" + selectedWorkspace.id + "/meetings",
      {
        headers: { Origin: origin, "Idempotency-Key": randomUUID() },
        data: {
          title: "Riunione sintetica di ricerca",
          agenda: "Ordine del giorno per la ricerca",
          starts_at: new Date(now + 600000).toISOString(),
          ends_at: new Date(now + 1800000).toISOString(),
          time_zone: "UTC",
          project_id: null,
          participant_ids: [],
        },
      },
    );
    assert.equal(fixture.status(), 201, await fixture.text());
    await page.getByRole("button", { name: /Cerca nel workspace/ }).click();
    const search = page.getByRole("dialog", { name: "Cerca nel workspace" });
    await search.getByLabel("Tipo di risultato").selectOption("meetings");
    await search
      .getByLabel("Cerca nel workspace")
      .fill("Ordine del giorno per la ricerca");
    await search
      .getByRole("button", { name: /Riunione sintetica di ricerca/ })
      .click();
    await page
      .getByRole("heading", { name: "Riunione sintetica di ricerca" })
      .waitFor();
    await nav.getByRole("button", { name: "Panoramica", exact: true }).click();
  }
  await (await accountItem(page, "Amministrazione workspace")).click();
  const directory = page.getByRole("dialog", {
    name: "Amministrazione workspace",
  });
  await directory
    .getByRole("heading", { name: "Membri di Studio Atlas" })
    .waitFor();
  await directory
    .getByRole("table", { name: "Elenco membri del workspace" })
    .waitFor();
  await directory
    .getByRole("combobox", { name: "Stato membership" })
    .selectOption("suspended");
  await directory.getByText("Nessun membro corrispondente.").waitFor();
  await directory
    .getByRole("combobox", { name: "Stato membership" })
    .selectOption("active");
  await directory
    .getByRole("cell", { name: "Attiva", exact: true })
    .first()
    .waitFor();
  const directoryRole = directory.getByRole("combobox", {
    name: "Ruolo",
    exact: true,
  });
  await directoryRole.selectOption("admin");
  await directory.getByRole("cell", { name: "Admin", exact: true }).waitFor();
  await directory
    .getByRole("cell", { name: "Collaboratore demo", exact: true })
    .waitFor({ state: "hidden" });
  await directoryRole.selectOption("user");
  await directory
    .getByRole("cell", { name: "Collaboratore demo", exact: true })
    .waitFor();
  await directory
    .getByRole("cell", { name: "Admin", exact: true })
    .waitFor({ state: "hidden" });
  await directoryRole.selectOption("all");
  await page.setViewportSize({ width: 390, height: 844 });
  await directory
    .getByRole("button", { name: "Sospendi Collaboratore demo" })
    .click();
  await checkAccessibility(page, "Mobile membership status confirmation");
  await directory.getByRole("button", { name: "Conferma sospensione" }).click();
  await directory.getByText("Accesso sospeso.", { exact: true }).waitFor();
  await directory
    .getByRole("combobox", { name: "Stato membership" })
    .selectOption("suspended");
  await directory
    .getByRole("button", { name: "Riattiva Collaboratore demo" })
    .click();
  await directory
    .getByRole("button", { name: "Conferma riattivazione" })
    .click();
  await directory.getByText("Accesso riattivato.", { exact: true }).waitFor();
  await directory
    .getByRole("combobox", { name: "Stato membership" })
    .selectOption("active");
  await directory
    .getByRole("searchbox", { name: "Cerca per nome" })
    .fill("Membro fittizio assente");
  await directory.getByText("Nessun membro corrispondente.").waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await checkAccessibility(page, "Mobile workspace members");
  await directory
    .getByRole("button", { name: "Registro modifiche", exact: true })
    .click();
  const membershipAudit = directory.getByRole("region", {
    name: "Registro delle modifiche",
  });
  const auditTable = membershipAudit.getByRole("table", {
    name: "Registro delle modifiche di accesso",
  });
  await auditTable
    .getByRole("row", { name: /Collaboratore demo Riattivazione Da Studio/ })
    .waitFor();
  await auditTable
    .getByRole("row", { name: /Collaboratore demo Sospensione Da Studio/ })
    .waitFor();
  assert.match(
    await auditTable.getByRole("row").nth(1).innerText(),
    /Riattivazione/,
  );
  await membershipAudit
    .getByRole("combobox", { name: "Tipo di modifica" })
    .selectOption("suspended");
  await auditTable
    .getByRole("row", { name: /Collaboratore demo Sospensione Da Studio/ })
    .waitFor();
  assert.equal(
    await auditTable.getByText("Riattivazione", { exact: true }).count(),
    0,
  );
  await checkAccessibility(page, "Mobile membership audit");
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await directory
    .getByRole("button", { name: "Pubblicazione eventi", exact: true })
    .click();
  const publishingAdmin = directory.getByRole("region", {
    name: "Gestione pubblicazione eventi",
  });
  const enablePublishing = publishingAdmin.getByRole("button", {
    name: "Abilita pubblicazione per Collaboratore demo",
  });
  await enablePublishing.click();
  await checkAccessibility(page, "Mobile calendar publishing permission");
  await publishingAdmin
    .getByRole("button", { name: "Conferma abilitazione" })
    .click();
  await publishingAdmin
    .getByText("Pubblicazione abilitata.", { exact: true })
    .waitFor();
  await publishingAdmin
    .getByRole("button", { name: "Revoca pubblicazione a Collaboratore demo" })
    .click();
  await publishingAdmin
    .getByRole("button", { name: "Conferma revoca", exact: true })
    .click();
  await publishingAdmin
    .getByText("Pubblicazione revocata.", { exact: true })
    .waitFor();
  await enablePublishing.waitFor();
  await directory.getByRole("button", { name: "Moduli", exact: true }).click();
  const modules = directory.getByRole("region", { name: "Gestione moduli" });
  await modules
    .getByRole("button", { name: "Disattiva Note", exact: true })
    .click();
  await checkAccessibility(page, "Mobile module configuration");
  await modules
    .getByRole("button", { name: "Conferma disattivazione" })
    .click();
  await modules.getByText("Modulo disattivato.", { exact: true }).waitFor();
  await modules
    .getByRole("button", { name: "Attiva Note", exact: true })
    .click();
  await modules.getByRole("button", { name: "Conferma attivazione" }).click();
  await modules.getByText("Modulo attivato.", { exact: true }).waitFor();
  await modules
    .getByRole("button", { name: "Disattiva Progetti", exact: true })
    .click();
  await modules
    .getByRole("button", { name: "Conferma disattivazione" })
    .click();
  const dependentModules = modules
    .getByRole("listitem")
    .filter({ hasText: "Richiede Progetti" });
  await dependentModules
    .filter({ hasText: "Calendario" })
    .getByText("Sospeso")
    .waitFor();
  await dependentModules
    .filter({ hasText: "Attività" })
    .getByText("Sospeso")
    .waitFor();
  await checkAccessibility(page, "Mobile module dependencies");
  await modules
    .getByRole("button", { name: "Attiva Progetti", exact: true })
    .click();
  await modules.getByRole("button", { name: "Conferma attivazione" }).click();
  await dependentModules.first().waitFor({ state: "hidden" });
  await directory
    .getByRole("button", { name: "Fuso orario", exact: true })
    .click();
  const workspaceZone = directory.getByLabel("Fuso orario del workspace");
  await workspaceZone.fill("America/Toronto");
  assert.equal(
    await directory
      .locator('#workspace-timezone-options option[value="UTC"]')
      .count(),
    1,
  );
  await directory.getByRole("button", { name: "Salva fuso orario" }).click();
  await directory
    .getByText("Fuso orario aggiornato.", { exact: true })
    .waitFor();
  await checkAccessibility(page, "Mobile workspace timezone");
  await directory.getByRole("button", { name: "Team", exact: true }).click();
  const auditTeams = directory.getByRole("region", {
    name: "Team del workspace",
  });
  await auditTeams.getByRole("button", { name: "Nuovo team" }).click();
  await auditTeams.getByLabel("Nome team").fill("Controllo operativo");
  await auditTeams.getByRole("button", { name: "Salva team" }).click();
  await auditTeams.getByRole("button", { name: "Controllo operativo" }).click();
  await auditTeams.getByLabel("Nome team").fill("Controllo servizi");
  await auditTeams
    .getByLabel("Membri del team")
    .selectOption({ label: "Collaboratore demo" });
  await auditTeams.getByRole("button", { name: "Salva team" }).click();
  await auditTeams.getByRole("button", { name: "Controllo servizi" }).waitFor();
  await directory
    .getByRole("button", { name: "Configurazione e sicurezza" })
    .click();
  const configurationAudit = directory.getByRole("table", {
    name: "Eventi di configurazione e sicurezza",
  });
  const configurationSource = directory.getByRole("combobox", {
    name: "Tipo di evento",
  });
  await configurationAudit.getByText(/Da UTC a America\/Toronto/).waitFor();
  await configurationSource.selectOption("calendar_publisher");
  await configurationAudit
    .getByText(/Collaboratore demo/)
    .first()
    .waitFor();
  assert.equal(
    await configurationAudit.getByText(/America\/Toronto/).count(),
    0,
  );
  await configurationSource.selectOption("team");
  await configurationAudit
    .getByText("Controllo operativo · Creato · 0 membri")
    .waitFor();
  await configurationAudit
    .getByText(
      "Controllo operativo → Controllo servizi · Membri 0 → 1 · 1 aggiunto",
    )
    .waitFor();
  assert.equal(
    await configurationAudit.getByText(/Collaboratore demo/).count(),
    0,
  );
  await checkAccessibility(page, "Mobile team audit");
  await configurationSource.selectOption("timezone");
  await configurationAudit.getByText(/Da UTC a America\/Toronto/).waitFor();
  await checkAccessibility(page, "Mobile workspace configuration audit");
  await configurationSource.selectOption("invitation_security");
  await directory.getByText("Nessun evento corrispondente.").waitFor();
  const auditProfile = await page.request.get(origin + "/api/v1/me");
  const auditWorkspace = (await auditProfile.json()).workspaces[0].id;
  const auditInvitationsPath =
    origin + "/api/v1/workspaces/" + auditWorkspace + "/admin/invitations";
  const auditInvite = await page.request.post(auditInvitationsPath, {
    headers: { Origin: origin },
    data: { email: "audit-candidate@example.invalid" },
  });
  assert.equal(auditInvite.status(), 201);
  const { id: auditInviteId, url: auditInvitationUrl } =
    await auditInvite.json();
  const invitationToken = new URL(auditInvitationUrl).hash.slice(1);
  const auditKeys = JSON.parse(await readFile(".local/database.json", "utf8"));
  const auditRuntime = new pg.Client({
    host: "127.0.0.1",
    port: Number(process.env.PGPORT || 55431),
    user: "dashboard_runtime",
    password: auditKeys.runtime,
    database: "postgres",
  });
  await auditRuntime.connect();
  try {
    const {
      rows: [attempt],
    } = await auditRuntime.query(
      "SELECT accept_workspace_invitation($1,$2,$3,$4,$5) AS id",
      [
        createHash("sha256").update(invitationToken).digest("hex"),
        "https://identity.example.invalid",
        randomUUID(),
        "audit-other@example.invalid",
        "Synthetic applicant",
      ],
    );
    assert.equal(attempt.id, null);
  } finally {
    await auditRuntime.end();
  }
  await configurationSource.selectOption("timezone");
  await configurationSource.focus();
  assert.ok(
    await configurationSource.evaluate(
      (control) => control === document.activeElement,
    ),
  );
  await configurationSource.selectOption("invitation_security");
  await configurationAudit
    .getByText(/Invito rifiutato perché l’indirizzo verificato/)
    .waitFor();
  assert.equal(await configurationAudit.getByRole("row").count(), 2);
  assert.doesNotMatch(
    await configurationAudit.innerText(),
    /example\.invalid|Synthetic applicant/,
  );
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await checkAccessibility(page, "Mobile workspace invitation security audit");
  assert.equal(
    (
      await page.request.delete(auditInvitationsPath + "/" + auditInviteId, {
        headers: { Origin: origin },
      })
    ).status(),
    204,
  );
  await directory
    .getByRole("button", { name: "Dipartimenti", exact: true })
    .click();
  const departments = directory.getByRole("region", { name: /Dipartimenti/ });
  const departmentEntry = (name) =>
    departments.getByRole("button", { name, exact: true });
  const parentDepartment = departments.getByLabel("Dipartimento superiore");
  const saveDepartment = departments.getByRole("button", {
    name: "Salva dipartimento",
  });
  await departmentEntry("Nuovo dipartimento").click();
  await departments.getByLabel("Nome dipartimento").fill("Operazioni");
  await saveDepartment.click();
  await departmentEntry("Operazioni").waitFor();
  await departmentEntry("Nuovo dipartimento").click();
  await departments.getByLabel("Nome dipartimento").fill("Pianificazione");
  await parentDepartment.selectOption({ label: "Operazioni" });
  await checkAccessibility(page, "Mobile department editor");
  await saveDepartment.click();
  await departmentEntry("Pianificazione").click();
  assert.equal(
    await parentDepartment.evaluate(
      (select) => select.selectedOptions[0]?.label,
    ),
    "Operazioni",
  );
  await parentDepartment.selectOption("");
  await saveDepartment.click();
  await departments
    .getByRole("listitem")
    .filter({ hasText: "Pianificazione" })
    .getByText("Livello principale", { exact: true })
    .waitFor();
  await departmentEntry("Pianificazione").click();
  assert.equal(await parentDepartment.inputValue(), "");
  await directory.getByRole("button", { name: "Team", exact: true }).click();
  const managedTeam = auditTeams.getByRole("button", {
    name: "Controllo servizi",
    exact: true,
  });
  const teamDepartment = auditTeams.getByLabel("Dipartimento del team");
  await managedTeam.click();
  await teamDepartment.selectOption({ label: "Operazioni" });
  await checkAccessibility(page, "Mobile team department selector");
  await auditTeams.getByRole("button", { name: "Salva team" }).click();
  await auditTeams.getByText("Team salvato.", { exact: true }).waitFor();
  await directory
    .getByRole("button", { name: "Configurazione e sicurezza" })
    .click();
  await configurationSource.selectOption("team");
  await configurationAudit
    .getByText(/Dipartimento.*Nessun dipartimento → Operazioni/)
    .waitFor();
  await directory.getByRole("button", { name: "Team", exact: true }).click();
  await managedTeam.click();
  assert.equal(
    await teamDepartment.evaluate((select) => select.selectedOptions[0]?.label),
    "Operazioni",
  );
  assert.deepEqual(
    await auditTeams
      .getByLabel("Membri del team")
      .evaluate((select) =>
        Array.from(select.selectedOptions, ({ label }) => label),
      ),
    ["Collaboratore demo"],
  );
  await directory.getByRole("button", { name: "Chiudi" }).click();
  await page.getByRole("button", { name: "Nuova spesa", exact: true }).click();
  const drafts = page.getByRole("region", { name: "Le mie bozze" });
  const addDraft = async (
    description,
    amount,
    currency,
    project,
    category = "Materiali",
  ) => {
    const form = page.getByRole("dialog", { name: "Nuova spesa" });
    await form.getByLabel("Data della spesa").fill("2026-11-19");
    await form.getByLabel("Importo").fill(amount);
    await form.getByLabel("Valuta").fill(currency);
    await form.getByLabel("Categoria").fill(category);
    await form.getByLabel("Descrizione").fill(description);
    if (project)
      await form
        .getByRole("combobox", { name: "Progetto", exact: true })
        .selectOption({ label: project });
    await form.getByRole("button", { name: "Salva bozza" }).click();
    await form.waitFor({ state: "hidden" });
    await drafts
      .getByRole("button", { name: new RegExp(description) })
      .waitFor();
  };
  await addDraft(
    "Materiali per il laboratorio",
    "10,20",
    "EUR",
    "Design system",
  );
  await drafts.getByRole("button", { name: "Nuova spesa" }).click();
  await addDraft("Materiale didattico", "25.50", "USD", null, "Formazione");
  await drafts
    .getByRole("button", { name: /Materiali per il laboratorio/ })
    .click();
  const editDraft = page.getByRole("dialog", { name: "Modifica bozza" });
  await editDraft.getByLabel("Importo").fill("11,30");
  const draftProject = editDraft.getByRole("combobox", {
    name: "Progetto",
    exact: true,
  });
  assert.equal(
    await draftProject.evaluate((select) => select.selectedOptions[0]?.label),
    "Design system",
  );
  await draftProject.selectOption({ label: "Operations hub" });
  await checkAccessibility(page, "Mobile expense draft editor");
  await editDraft.getByRole("button", { name: "Salva bozza" }).click();
  await editDraft.waitFor({ state: "hidden" });
  await drafts.getByRole("button", { name: /11,30 EUR/ }).waitFor();
  await drafts.getByText("25,50 USD", { exact: true }).waitFor();
  const totals = drafts.locator('dl[aria-label="Totali per valuta"]');
  await totals.getByText("11,30", { exact: true }).waitFor();
  await totals.getByText("25,50", { exact: true }).waitFor();
  const linkedDraft = drafts.getByRole("button", {
    name: /Materiali per il laboratorio/,
  });
  await linkedDraft.getByText("Operations hub", { exact: false }).waitFor();
  const expenseProjectFilter = drafts.getByLabel("Progetto del filtro");
  await expenseProjectFilter.selectOption({ label: "Operations hub" });
  await drafts.getByRole("button", { name: "Applica filtri" }).click();
  await drafts
    .getByRole("button", { name: /Materiale didattico/ })
    .waitFor({ state: "hidden" });
  await linkedDraft.waitFor();
  assert.equal(await totals.getByText("USD", { exact: true }).count(), 0);
  await expenseProjectFilter.selectOption("");
  await drafts.getByRole("button", { name: "Applica filtri" }).click();
  await drafts.getByRole("button", { name: /Materiale didattico/ }).waitFor();
  const expenseSearch = drafts.getByRole("searchbox", {
    name: "Categoria o descrizione",
  });
  await expenseSearch.fill("  FORMAZIONE  ");
  await drafts.getByRole("button", { name: "Applica filtri" }).click();
  await linkedDraft.waitFor({ state: "hidden" });
  await totals.getByText("USD", { exact: true }).waitFor();
  assert.equal(await totals.getByText("EUR", { exact: true }).count(), 0);
  await expenseSearch.fill("LABORATORIO");
  await drafts.getByLabel("Valuta del filtro").fill("EUR");
  await drafts.getByRole("button", { name: "Applica filtri" }).click();
  await drafts
    .getByRole("button", { name: /Materiale didattico/ })
    .waitFor({ state: "hidden" });
  assert.equal(await totals.getByText("USD", { exact: true }).count(), 0);
  await drafts.getByRole("button", { name: /11,30 EUR/ }).waitFor();
  await checkAccessibility(page, "Mobile personal expense drafts");
  await page.setViewportSize({ width: 1366, height: 900 });
  await nav.getByRole("button", { name: "Progetti", exact: true }).click();
  await page.getByRole("button", { name: "Scheda di Operations hub" }).click();
  const projectExpenses = page.getByRole("dialog", { name: "Scheda progetto" });
  const projectTotals = projectExpenses.locator(
    'dl[aria-label="Totali delle mie bozze per valuta"]',
  );
  await projectTotals.getByText("11,30", { exact: true }).waitFor();
  assert.equal(
    await projectTotals.getByText("USD", { exact: true }).count(),
    0,
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await checkAccessibility(
    page,
    "Mobile personal expense totals in the project sheet",
  );
  await projectExpenses
    .getByRole("button", { name: "Apri le spese del progetto" })
    .click();
  await linkedDraft.waitFor();
  await drafts
    .getByRole("option", { name: "Operations hub" })
    .waitFor({ state: "attached" });
  assert.equal(
    await expenseProjectFilter.evaluate(
      (select) => select.selectedOptions[0]?.label,
    ),
    "Operations hub",
  );
  assert.equal(await totals.getByText("USD", { exact: true }).count(), 0);
  await page.setViewportSize({ width: 1366, height: 900 });
  await nav.getByRole("button", { name: "Agenda" }).click();
  await page.getByRole("button", { name: "Serie senza fine" }).click();
  const seriesWindow = page.getByRole("form", {
    name: "Intervallo della serie ICS",
  });
  await seriesWindow.getByLabel("Dal").fill("2038-05-01");
  await seriesWindow.getByLabel("Al", { exact: true }).fill("2038-05-03");
  await checkAccessibility(page, "Calendar open series import");
  const chooser = page.waitForEvent("filechooser");
  await seriesWindow.getByRole("button", { name: "Scegli file ICS" }).click();
  await (
    await chooser
  ).setFiles({
    name: "series.ics",
    mimeType: "text/calendar",
    buffer: Buffer.from(
      [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Forma//Browser fixture//EN",
        "BEGIN:VEVENT",
        "UID:open-series-browser@synthetic.invalid",
        "DTSTAMP:20380415T100000Z",
        "DTSTART:20380430T090000Z",
        "DTEND:20380430T100000Z",
        "RRULE:FREQ=DAILY",
        "SUMMARY:Serie ICS sintetica",
        "END:VEVENT",
        "END:VCALENDAR",
        "",
      ].join("\r\n"),
    ),
  });
  await page
    .getByText("Calendario personale. Eventi importati: 3. Già presenti: 0.", {
      exact: true,
    })
    .waitFor();
  await page.getByRole("button", { name: "Nuovo evento", exact: true }).click();
  const zonedEvent = page.getByRole("dialog", { name: "Nuovo evento" });
  const visibility = zonedEvent.getByLabel("Visibilità evento");
  await zonedEvent.getByLabel("Durata evento").selectOption("timed");
  const sourceZone = zonedEvent.getByLabel("Fuso di origine");
  const originalZone = await sourceZone.inputValue();
  assert.notEqual(originalZone, "America/Toronto");
  await visibility.selectOption("workspace");
  assert.equal(await sourceZone.inputValue(), "America/Toronto");
  await visibility.selectOption("project");
  assert.equal(await sourceZone.inputValue(), originalZone);
  await zonedEvent
    .getByRole("button", { name: "Annulla", exact: true })
    .click();
  await nav.getByRole("button", { name: "Panoramica" }).click();
  const indicators = page.getByRole("region", {
    name: "Indicatori del workspace",
  });
  await indicators.locator("time[datetime]").waitFor();
  await indicators.getByRole("button", { name: /^Membri attivi/ }).click();
  assert.equal(
    await directory
      .getByRole("combobox", { name: "Stato membership" })
      .inputValue(),
    "active",
  );
  await directory.getByRole("button", { name: "Chiudi" }).click();
  await indicators.getByRole("button", { name: /^Membri sospesi/ }).click();
  await directory.getByText("Nessun membro corrispondente.").waitFor();
  await directory.getByRole("button", { name: "Chiudi" }).click();
  await indicators.getByRole("button", { name: /^Inviti in attesa/ }).click();
  await directory
    .getByRole("region", { name: "Inviti del workspace" })
    .waitFor();
  const pendingInvitations = directory.getByRole("combobox", {
    name: "Stato invito",
  });
  await pendingInvitations.waitFor();
  assert.equal(await pendingInvitations.inputValue(), "pending");
  await directory.getByRole("button", { name: "Chiudi" }).click();
  await indicators.getByRole("button", { name: /^Progetti/ }).click();
  await page.getByRole("heading", { name: "Progetti", exact: true }).waitFor();
  await nav.getByRole("button", { name: "Panoramica" }).click();
  await indicators.getByRole("button", { name: /^In scadenza/ }).click();
  const deadlineTasks = page.getByRole("region", { name: "Viste attività" });
  await deadlineTasks
    .getByRole("button", { name: "In scadenza", exact: true, pressed: true })
    .waitFor();
  await deadlineTasks
    .getByRole("combobox", { name: "Stato", exact: true })
    .selectOption("backlog");
  await deadlineTasks
    .getByRole("button", { name: "In scadenza", exact: true, pressed: true })
    .waitFor();
  const deadlineInRange = deadlineTasks.getByRole("button", {
    name: "Note di Confermare le milestone",
    exact: true,
  });
  const deadlineOutOfRange = deadlineTasks.getByRole("button", {
    name: "Note di Finalizzare i dettagli",
    exact: true,
  });
  for (const mode of ["Elenco", "Tabella", "Kanban"]) {
    await deadlineTasks
      .getByRole("button", { name: mode, exact: true })
      .click();
    await deadlineInRange.waitFor();
    assert.equal(await deadlineOutOfRange.count(), 0, mode);
  }
  await deadlineTasks
    .getByRole("button", { name: "Rimuovi filtro scadenze", exact: true })
    .click();
  await deadlineOutOfRange.waitFor();
  await deadlineTasks
    .getByRole("button", { name: "Elenco", exact: true })
    .click();
  await deadlineTasks
    .getByRole("button", { name: "Aperte", exact: true })
    .click();
  await nav.getByRole("button", { name: "Panoramica" }).click();
  if (process.env.TEST_ATTACHMENTS === "1") {
    await indicators
      .getByRole("button", { name: /^Spazio utilizzato/ })
      .click();
    const usage = page.getByRole("region", { name: "Consumo del workspace" });
    await usage.getByText(/byte utilizzati/).waitFor();
    await nav.getByRole("button", { name: "Panoramica" }).click();
    await nav.getByRole("button", { name: "File", exact: true }).click();
    const library = page.getByRole("region", { name: "Libreria file" });
    const quotaToggle = library.getByRole("button", { name: "Gestisci quota" });
    await quotaToggle.click();
    const quotaEditor = library.getByRole("region", {
      name: "Quota di archiviazione",
    });
    await page.setViewportSize({ width: 390, height: 844 });
    const quotaInput = quotaEditor.getByLabel("Quota in byte");
    await quotaInput.fill("16");
    await checkAccessibility(page, "Mobile storage quota editor");
    await quotaEditor.getByRole("button", { name: "Salva quota" }).click();
    await quotaEditor.getByText("Quota aggiornata.", { exact: true }).waitFor();
    await quotaToggle.click();
    await quotaToggle.click();
    await quotaInput.waitFor();
    assert.equal(await quotaInput.inputValue(), "16");
    await quotaToggle.click();
    await page.setViewportSize({ width: 1366, height: 900 });
    await library.getByRole("button", { name: "Aggiungi" }).click();
    await library.getByRole("menuitem", { name: /^Nuova cartella/ }).click();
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
    const storageIndicator = indicators.getByRole("button", {
      name: /^Spazio utilizzato/,
    });
    await nav.getByRole("button", { name: "Panoramica" }).click();
    await storageIndicator
      .getByText("Quota di archiviazione raggiunta.")
      .waitFor();
    await storageIndicator.click();
    await usage.getByText(/Quota di archiviazione raggiunta/).waitFor();
    const adjustQuota = async (bytes) => {
      await quotaToggle.click();
      await quotaInput.fill(bytes);
      await quotaEditor.getByRole("button", { name: "Salva quota" }).click();
      await quotaEditor
        .getByText("Quota aggiornata.", { exact: true })
        .waitFor();
    };
    await adjustQuota("20");
    await nav.getByRole("button", { name: "Panoramica" }).click();
    await storageIndicator
      .getByText("Soglia dell’80% della quota raggiunta.")
      .waitFor();
    await checkAccessibility(page, "Overview storage threshold");
    await storageIndicator.click();
    await usage.getByText(/Soglia dell’80% della quota raggiunta/).waitFor();
    await adjustQuota("134217728");
    await quotaToggle.click();
    await library
      .getByRole("button", { name: "Manuali condivisi", exact: true })
      .click();
    await library
      .getByLabel("Sostituisci manuale.txt")
      .setInputFiles({ ...fixture, buffer: Buffer.from("Manuale aggiornato") });
    await library.getByText(/versione 2/).waitFor();
    const href = new URL(await link.getAttribute("href"), origin);
    assert.equal(
      await (await context.request.get(href.href)).text(),
      "Manuale aggiornato",
    );
    const historyTrigger = library.getByRole("button", {
      name: "Versioni di manuale.txt",
    });
    await historyTrigger.click();
    const history = library.getByRole("dialog", {
      name: "Versioni di manuale.txt",
    });
    const previous = history.getByRole("link", { name: "Scarica versione 1" });
    await previous.waitFor();
    assert.equal(
      await (
        await context.request.get(
          new URL(await previous.getAttribute("href"), origin).href,
        )
      ).text(),
      "Manuale iniziale",
    );
    await checkAccessibility(page, "File version history");
    await history
      .getByRole("button", { name: "Ripristina versione 1" })
      .click();
    await library.getByText(/versione 3/).waitFor();
    assert.equal(
      await (await context.request.get(href.href)).text(),
      "Manuale iniziale",
    );
    await library
      .getByRole("button", { name: "Impostazioni cartella" })
      .click();
    await library.getByLabel("Visibilità cartella").selectOption("personal");
    await library.getByRole("button", { name: "Salva cartella" }).click();
    await link.waitFor();
    const documentFixture = {
      name: "Guida PDF di verifica.pdf",
      mimeType: "application/pdf",
      buffer: syntheticPdf("Initial guide", "Second page"),
    };
    const uploadDocument = library.getByLabel(/Carica un allegato/);
    assert.match(
      await uploadDocument.getAttribute("accept"),
      /application\/pdf/,
    );
    await uploadDocument.setInputFiles(documentFixture);
    const documentLink = library.getByRole("link", {
      name: documentFixture.name,
    });
    const documentUrl = new URL(
      await documentLink.getAttribute("href"),
      origin,
    );
    const initialDocument = await context.request.get(documentUrl.href);
    assert.equal(initialDocument.status(), 200);
    assert.equal(initialDocument.headers()["content-type"], "application/pdf");
    assert.match(
      initialDocument.headers()["content-disposition"],
      /^attachment/,
    );
    assert.deepEqual(await initialDocument.body(), documentFixture.buffer);
    const previewLabel = "Anteprima di " + documentFixture.name;
    const previewButton = library.getByRole("button", { name: previewLabel });
    const preview = page.getByRole("dialog", { name: previewLabel });
    await previewButton.press("Enter");
    const firstPage = preview.getByRole("img", { name: "Pagina 1 di 2" });
    await firstPage.waitFor();
    const firstPixels = await firstPage.evaluate((canvas) =>
      canvas.toDataURL(),
    );
    await preview.getByRole("button", { name: "Pagina successiva" }).click();
    const secondPage = preview.getByRole("img", { name: "Pagina 2 di 2" });
    await secondPage.waitFor();
    assert.notEqual(
      await secondPage.evaluate((canvas) => canvas.toDataURL()),
      firstPixels,
    );
    assert.equal(
      await preview
        .getByRole("link", { name: "Scarica PDF" })
        .getAttribute("href"),
      await documentLink.getAttribute("href"),
    );
    await page.keyboard.press("Escape");
    await preview.waitFor({ state: "hidden" });
    assert.equal(
      await previewButton.evaluate(
        (element) => element === document.activeElement,
      ),
      true,
    );
    await (await accountItem(page, "Tema scuro")).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await previewButton.click();
    await firstPage.waitFor();
    await checkAccessibility(page, "Mobile dark PDF preview");
    const bounds = await preview.boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390);
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 1366, height: 900 });
    await (await accountItem(page, "Tema chiaro")).click();
    const replacementPdf = syntheticPdf("Updated guide");
    const replacePdf = library.getByLabel(
      "Sostituisci " + documentFixture.name,
    );
    assert.match(await replacePdf.getAttribute("accept"), /\.pdf/);
    const replaceCompleted = page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        response.url() === documentUrl.href + "/content",
    );
    await replacePdf.setInputFiles({
      ...documentFixture,
      buffer: replacementPdf,
    });
    assert.equal((await replaceCompleted).status(), 200);
    assert.deepEqual(
      await (await context.request.get(documentUrl.href)).body(),
      replacementPdf,
    );
    const librarySearch = library.getByRole("searchbox", {
      name: "Cerca nella libreria",
    });
    const libraryScope = library.getByRole("combobox", {
      name: "Ambito cartelle e file",
    });
    const fileMatches = library.getByRole("region", { name: "Risultati file" });
    await libraryScope.selectOption("personal");
    await librarySearch.fill("iniziale");
    const searchLink = fileMatches.getByRole("link", { name: fixture.name });
    await searchLink.waitFor();
    assert.equal(await searchLink.getAttribute("href"), href.pathname);
    await libraryScope.selectOption("workspace");
    await fileMatches.getByText("Nessun file corrispondente.").waitFor();
    await librarySearch.clear();
    await library.getByText("Nessuna cartella corrispondente.").waitFor();
    await libraryScope.selectOption("personal");
    await link.waitFor();
    await library.getByRole("table", { name: /Consumo nei giorni/ }).waitFor();
    await library
      .getByRole("table", { name: "Consumo per categoria (byte)" })
      .getByRole("rowheader", { name: "File in cartella" })
      .waitFor();
    await checkAccessibility(page, "Workspace file library");
    await page.setViewportSize({ width: 390, height: 844 });
    await checkAccessibility(page, "Mobile workspace file library");
    await library.getByRole("button", { name: "Rimuovi manuale.txt" }).click();
    await link.waitFor({ state: "hidden" });
    assert.equal((await context.request.get(href.href)).status(), 404);
    const libraryViews = library.getByRole("group", { name: "Vista libreria" });
    await libraryViews
      .getByRole("button", { name: "Cestino", exact: true })
      .click();
    const trash = library.getByRole("region", { name: "Risultati cestino" });
    const restoredFileRow = trash
      .getByRole("listitem")
      .filter({ hasText: /Versione 3/ });
    const historicalFileRows = trash
      .getByRole("listitem")
      .filter({ hasText: /Versione 1/ })
      .filter({ hasText: "manuale.txt" });
    const historicalFileRow = historicalFileRows.first();
    const restoreFile = restoredFileRow.getByRole("button", {
      name: "Ripristina manuale.txt",
    });
    await library
      .getByRole("searchbox", { name: "Cerca nel cestino" })
      .fill("MANUALI CONDIVISI");
    await restoreFile.waitFor();
    await libraryScope.selectOption("workspace");
    await restoreFile.waitFor({ state: "hidden" });
    await libraryScope.selectOption("personal");
    await restoreFile.waitFor();
    await historicalFileRow.getByText("manuale.txt", { exact: true }).waitFor();
    await checkAccessibility(page, "Mobile file library trash");
    await restoreFile.press("Enter");
    await trash
      .getByRole("status")
      .filter({ hasText: "File ripristinato." })
      .waitFor();
    assert.ok(
      await trash
        .getByRole("heading", { name: "File nel cestino" })
        .evaluate((element) => element === document.activeElement),
    );
    await restoreFile.waitFor({ state: "hidden" });
    await historicalFileRow.getByText("manuale.txt", { exact: true }).waitFor();
    const purgeFile = historicalFileRow.getByRole("button", {
      name: "Elimina definitivamente manuale.txt",
    });
    assert.equal(await purgeFile.count(), 0);
    const fixtureKeys = JSON.parse(
      await readFile(".local/database.json", "utf8"),
    );
    const retentionAdmin = new pg.Client({
      host: "127.0.0.1",
      port: Number(process.env.PGPORT || 55431),
      user: "local_owner",
      password: fixtureKeys.admin,
      database: "postgres",
    });
    const trashWorkspace = href.pathname.split("/")[4];
    await retentionAdmin.connect();
    try {
      await retentionAdmin.query(
        "INSERT INTO workspace_external_storage(workspace_id) VALUES($1)",
        [trashWorkspace],
      );
      const configureRetention = (days) =>
        retentionAdmin.query(
          "UPDATE workspace_storage_policies SET retention_days=$2 WHERE workspace_id=$1",
          [trashWorkspace, days],
        );
      assert.equal((await configureRetention(0)).rowCount, 1);
      try {
        await libraryScope.selectOption("workspace");
        await historicalFileRow.waitFor({ state: "hidden" });
        await libraryScope.selectOption("personal");
        const confirmation = trash.getByRole("group", {
          name: "Eliminare definitivamente manuale.txt?",
        });
        await purgeFile.press("Enter");
        await confirmation
          .getByRole("button", { name: "Annulla" })
          .press("Enter");
        await confirmation.waitFor({ state: "hidden" });
        assert.ok(
          await purgeFile.evaluate(
            (element) => element === document.activeElement,
          ),
        );
        await purgeFile.press("Enter");
        await checkAccessibility(
          page,
          "Mobile permanent file deletion confirmation",
        );
        await confirmation
          .getByRole("button", { name: "Elimina definitivamente" })
          .click();
        await trash
          .getByRole("status")
          .filter({ hasText: "File eliminato definitivamente." })
          .waitFor();
        assert.equal(await historicalFileRows.count(), 1);
      } finally {
        await configureRetention(30);
      }
    } finally {
      await retentionAdmin.end();
    }
    await libraryViews
      .getByRole("button", { name: "Cartelle", exact: true })
      .click();
    assert.equal(await libraryScope.inputValue(), "personal");
    await link.waitFor();
    assert.equal(
      await (await context.request.get(href.href)).text(),
      "Manuale iniziale",
    );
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
    await library.getByLabel(/Carica un allegato/).setInputFiles({
      name: "guida.md",
      mimeType: "text/markdown",
      buffer: Buffer.from("# Verbena sintetica"),
    });
    await library
      .getByRole("link", { name: "guida.md", exact: true })
      .waitFor();
    await page.getByRole("button", { name: /Cerca nel workspace/ }).click();
    await searchFiles.getByLabel("Tipo di risultato").selectOption("files");
    await searchFiles.getByLabel("Cerca nel workspace").fill("verbena");
    await searchFiles.getByRole("link", { name: /guida\.md/ }).waitFor();
    await page.keyboard.press("Escape");
    await library
      .getByRole("button", { name: "Impostazioni cartella" })
      .click();
    await library.getByLabel("Visibilità cartella").selectOption("workspace");
    await library.getByRole("button", { name: "Salva cartella" }).click();
    await libraryScope.selectOption("workspace");
    await library
      .getByRole("button", { name: "Manuali condivisi", exact: true })
      .click();
    const externalLinkButton = library.getByRole("button", {
      name: "Link esterni di guida.md",
      exact: true,
    });
    await externalLinkButton.click();
    const share = page.getByRole("region", { name: "Condivisione esterna" });
    const linkResponse = page.waitForResponse(
      (response) =>
        response.url().includes("/external-links/") &&
        response.request().method() === "PUT",
    );
    await share
      .getByRole("button", { name: "Crea link valido per un’ora" })
      .click();
    if ((await linkResponse).status() === 428)
      await share
        .getByRole("button", { name: "Conferma accesso", exact: true })
        .click();
    await share.getByRole("textbox", { name: "Link temporaneo" }).waitFor();
    await checkAccessibility(page, "File external link");
    const sharedUrl = await share
      .getByRole("textbox", { name: "Link temporaneo" })
      .inputValue();
    const recipient = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    try {
      const publicPage = await recipient.newPage();
      await publicPage.goto(sharedUrl);
      const downloaded = publicPage.waitForEvent("download");
      await publicPage.getByRole("button", { name: "Scarica file" }).click();
      assert.equal(
        await readFile(await (await downloaded).path(), "utf8"),
        "# Verbena sintetica",
      );
      await page.bringToFront();
      if (!(await share.isVisible())) {
        await page.goto(origin + "/precedente?w=" + selectedWorkspace.id);
        await nav.getByRole("button", { name: "File", exact: true }).click();
        await libraryScope.selectOption("workspace");
        await library
          .getByRole("button", { name: "Manuali condivisi", exact: true })
          .click();
        await externalLinkButton.click();
      }
      await share
        .getByRole("button", { name: "Revoca link", exact: true })
        .click();
      await share.getByText("Link revocato.", { exact: true }).waitFor();
      await publicPage.getByRole("button", { name: "Scarica file" }).click();
      await publicPage
        .getByRole("alert")
        .filter({ hasText: "Questo link è scaduto" })
        .waitFor();
    } finally {
      await recipient.close();
    }
    await page.keyboard.press("Escape");
    await library
      .getByRole("button", { name: "Impostazioni cartella" })
      .click();
    await library
      .getByLabel("Classificazione della cartella")
      .selectOption("restricted");
    await library.getByRole("button", { name: "Salva cartella" }).click();
    await library
      .getByText("Classificazione Ristretto", { exact: true })
      .waitFor();
    await externalLinkButton.waitFor({ state: "hidden" });
    await library
      .getByRole("button", { name: /Indicizza testo/ })
      .waitFor({ state: "hidden" });
    await checkAccessibility(page, "Restricted Library folder");
    if (await chat.count()) {
      await chat.click();
      await page
        .getByRole("complementary", { name: "Conversazioni" })
        .getByRole("button", { name: /Operations hub/ })
        .click();
      await page
        .getByText("Allega dalla libreria", { exact: true })
        .press("Enter");
      await page
        .getByRole("searchbox", { name: "Cerca file da allegare" })
        .fill("guida.md");
      await page
        .getByRole("button", { name: "Allega guida.md", exact: true })
        .click();
      await checkAccessibility(page, "Chat Library file picker");
      const caption = "Allegato dalla libreria sintetica";
      await page
        .getByRole("textbox", { name: "Scrivi un messaggio" })
        .fill(caption);
      await page.getByRole("button", { name: "Invia", exact: true }).click();
      const item = page
        .getByRole("log", { name: "Cronologia della conversazione" })
        .getByRole("listitem")
        .filter({ hasText: caption });
      const downloaded = page.waitForEvent("download");
      await item.getByRole("link", { name: "guida.md", exact: true }).click();
      assert.equal(
        await readFile(await (await downloaded).path(), "utf8"),
        "# Verbena sintetica",
      );
    }
  }
  await nav.getByRole("button", { name: "Panoramica", exact: true }).click();
  await page.getByRole("button", { name: "Nuova nota", exact: true }).click();
  // The Composer asks for a title and a template before creating the page.
  await page
    .getByRole("dialog", { name: "Nuova nota" })
    .getByRole("button", { name: "Apri la pagina" })
    .click();
  const noteEditor = page.getByRole("dialog", { name: "Pagina personale" });
  await noteEditor.getByLabel("Titolo pagina").fill("Note di prova");
  await noteEditor.getByLabel("Contenuto pagina").fill("Prima versione");
  await noteEditor.getByText(/Salvata · versione 2/).waitFor();
  await noteEditor.getByLabel("Contenuto pagina").fill("Seconda versione");
  await noteEditor.getByText(/Salvata · versione 3/).waitFor();
  await noteEditor.getByRole("button", { name: "Cronologia versioni" }).click();
  await noteEditor
    .getByRole("button", { name: "Confronta versione 2" })
    .click();
  const comparison = noteEditor.getByRole("region", {
    name: "Confronto versioni",
  });
  await comparison.getByText("Blocco precedente", { exact: true }).waitFor();
  await comparison.getByText("Seconda versione", { exact: true }).waitFor();
  await checkAccessibility(page, "Notes revision comparison");
  await noteEditor.getByRole("button", { name: "Stampa o salva PDF" }).click();
  const printDocument = noteEditor.frameLocator(
    'iframe[title="Copia stampabile della pagina"]',
  );
  await printDocument.locator("main h1").waitFor({ state: "attached" });
  assert.match(
    await printDocument.locator("main").textContent(),
    /Note di prova\s*Seconda versione/,
  );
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
  await noteEditor.getByRole("button", { name: "Link alla pagina" }).click();
  const noteLink = await noteEditor
    .getByRole("dialog", { name: "Link alla pagina" })
    .getByLabel("Indirizzo della pagina")
    .inputValue();
  assert.equal(new URL(noteLink).origin, origin);
  await page.keyboard.press("Escape");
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
    await verifyNoteCollaboration(
      context,
      peerContext,
      origin,
      sharedWorkspace,
      checkAccessibility,
    );
  }
  for (const scope of ["workspace", "private"]) {
    await noteEditor.getByLabel("Visibilità pagina").selectOption(scope);
    await noteEditor.getByRole("button", { name: "Salva permessi" }).click();
    await noteEditor.getByText("Permessi salvati.").waitFor();
    if (peerPage && scope === "workspace") {
      await peerPage.goto(origin + "/precedente?w=" + sharedWorkspace);
      await peerPage
        .getByRole("navigation", { name: "Navigazione principale" })
        .getByRole("button", { name: "Note", exact: true })
        .click();
      assert.equal(
        await (
          await accountItem(peerPage, "Amministrazione workspace")
        ).count(),
        0,
      );
      await peerPage.keyboard.press("Escape");
      const peerNoteLocation = peerPage.getByRole("combobox", {
        name: "Posizione della pagina",
      });
      const sharedNoteRow = peerPage.getByRole("button", {
        name: /Note di prova/,
      });
      await sharedNoteRow.waitFor();
      await peerNoteLocation.selectOption("root");
      await sharedNoteRow.waitFor({ state: "hidden" });
      await peerNoteLocation.selectOption("");
      await peerPage.goto(noteLink);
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
      await sharedEditor
        .getByRole("button", { name: "Commenti", exact: true })
        .click();
      const peerComments = sharedEditor.getByRole("region", {
        name: "Commenti",
      });
      await peerComments
        .getByLabel("Nuovo commento")
        .fill("Commento sulla pagina condivisa");
      const { name: ownerName } = await (
        await context.request.get(origin + "/api/v1/me")
      ).json();
      await peerComments.getByText("Menziona persone", { exact: true }).click();
      await peerComments
        .getByLabel("Cerca tra i lettori della pagina")
        .fill(ownerName);
      const mentionOwner = peerComments.getByRole("button", {
        name: "Menziona " + ownerName,
      });
      await mentionOwner.click();
      await peerComments.locator('input[type="search"]:focus').waitFor();
      await peerComments
        .getByRole("button", { name: "Rimuovi menzione di " + ownerName })
        .waitFor();
      await checkAccessibility(peerPage, "Note comment mention recipients");
      await peerComments
        .getByRole("button", { name: "Pubblica commento" })
        .click();
      await peerComments
        .getByText("Commento sulla pagina condivisa", { exact: true })
        .waitFor();
      const mentionPage = await context.newPage();
      try {
        await mentionPage.goto(origin + "/precedente?w=" + sharedWorkspace);
        await mentionPage
          .getByRole("button", { name: "Notifiche", exact: true })
          .click();
        const noteInbox = mentionPage.getByRole("dialog", {
          name: "Notifiche",
        });
        await noteInbox.getByRole("combobox").selectOption("notes");
        await noteInbox
          .getByRole("button", { name: "Segna come letta", exact: true })
          .click();
        const notification = noteInbox.getByRole("button", {
          name: /Note di prova Menzione in una nota · Letta/,
        });
        await notification.click();
        await mentionPage
          .getByRole("dialog", { name: "Pagina personale" })
          .waitFor();
      } finally {
        await mentionPage.close();
      }
    } else if (peerPage) {
      await peerPage.evaluate(() => window.dispatchEvent(new Event("focus")));
      await sharedEditor.waitFor({ state: "hidden" });
      await peerPage.goto(noteLink);
      await peerPage
        .getByRole("alert")
        .filter({ hasText: "La pagina non è disponibile." })
        .waitFor();
      assert.equal(await sharedEditor.count(), 0);
      await peerContext.close();
    }
  }
  await sharing.click();
  await noteEditor
    .getByRole("button", { name: "Commenti", exact: true })
    .click();
  const noteComments = noteEditor.getByRole("region", { name: "Commenti" });
  if (peerPage)
    await noteComments
      .getByText("Commento sulla pagina condivisa", { exact: true })
      .waitFor();
  await noteComments
    .getByLabel("Nuovo commento")
    .fill("Commento del proprietario");
  await noteComments.getByRole("button", { name: "Pubblica commento" }).click();
  await noteComments
    .getByText("Commento del proprietario", { exact: true })
    .waitFor();
  await checkAccessibility(page, "Note comments");
  await noteEditor
    .getByRole("button", { name: "Commenti", exact: true })
    .click();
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
  await noteEditor.waitFor({ state: "hidden" });
  const noteSearch = page.getByRole("searchbox", {
    name: "Cerca nelle pagine",
  });
  await page.getByLabel("Stato delle pagine").selectOption("archived");
  await noteSearch.fill("prima versione");
  assert.equal(await noteSearch.inputValue(), "prima versione");
  await page.getByRole("button", { name: "Copia di Note di prova" }).click();
  const restorePage = page.waitForResponse(
    (response) =>
      /\/notes\/[a-f0-9-]+$/.test(response.url()) &&
      response.request().method() === "PUT" &&
      response.request().postDataJSON()?.archived === false,
  );
  await noteEditor.getByRole("button", { name: "Ripristina pagina" }).click();
  assert.equal((await restorePage).status(), 200);
  await noteEditor.waitFor({ state: "hidden" });
  await page.waitForFunction(
    () =>
      document.activeElement?.getAttribute("aria-label") ===
      "Cerca nelle pagine",
  );
  await page.getByLabel("Stato delle pagine").selectOption("active");
  await page.getByRole("button", { name: "Copia di Note di prova" }).waitFor();
  await noteSearch.clear();
  const movableNote = page.getByRole("button", {
    name: /^Copia di Note di prova/,
  });
  const copyDetail = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      /\/notes\/[a-f0-9-]+$/.test(response.url()),
  );
  await movableNote.click();
  await noteEditor.getByRole("button", { name: "Sposta pagina" }).click();
  const moveDestination = noteEditor.getByLabel("Pagina di destinazione");
  await moveDestination.selectOption({ label: "Note di prova" });
  await checkAccessibility(page, "Move personal note");
  await noteEditor
    .getByRole("button", { name: "Conferma spostamento" })
    .click();
  await noteEditor.getByText("Pagina spostata.").waitFor();
  await noteEditor.getByRole("button", { name: "Chiudi", exact: true }).click();
  await movableNote.getByText("Note di prova", { exact: true }).waitFor();
  const copyPath = (await copyDetail).url();
  const currentCopy = await context.request.get(copyPath);
  assert.equal(currentCopy.status(), 200);
  let copy = await currentCopy.json();
  const previousCopy = copy;
  for (let index = 1; index <= 20; index++) {
    const revision = await context.request.put(copyPath, {
      headers: { Origin: origin },
      data: {
        title: copy.title,
        content: "Revisione sintetica " + index,
        archived: false,
        version: copy.version,
      },
    });
    assert.equal(revision.status(), 200);
    copy = await revision.json();
  }
  await movableNote.click();
  await noteEditor.getByRole("button", { name: "Cronologia versioni" }).click();
  const olderRevisions = noteEditor.getByRole("button", {
    name: "Versioni precedenti",
  });
  const newerRevisions = noteEditor.getByRole("button", {
    name: "Versioni più recenti",
  });
  const recoverPreviousCopy = noteEditor.getByRole("button", {
    name: "Recupera versione " + previousCopy.version,
    exact: true,
  });
  await olderRevisions.click();
  await recoverPreviousCopy.waitFor();
  await newerRevisions.click();
  await recoverPreviousCopy.waitFor({ state: "hidden" });
  await olderRevisions.click();
  await page.setViewportSize({ width: 390, height: 844 });
  await recoverPreviousCopy.waitFor();
  await checkAccessibility(page, "Mobile note revision history");
  await recoverPreviousCopy.click();
  await noteEditor
    .getByText("Salvata · versione " + (copy.version + 1))
    .waitFor();
  assert.equal(
    await noteEditor.getByLabel("Contenuto pagina").inputValue(),
    previousCopy.content,
  );
  await noteEditor.getByRole("button", { name: "Chiudi", exact: true }).click();
  await page.setViewportSize({ width: 1366, height: 900 });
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
  await noteSearch.fill("cOnSeGnA");
  const subpageMatch = page.getByRole("button", { name: /Appendice/ });
  await subpageMatch.waitFor();
  const favoritesOnly = page.getByRole("button", { name: "Solo preferite" });
  await favoritesOnly.click();
  await page.getByText("Nessuna pagina corrispondente.").waitFor();
  await favoritesOnly.click();
  await subpageMatch.waitFor();

  const noteLocation = page.getByRole("combobox", {
    name: "Posizione della pagina",
  });
  await noteLocation.selectOption("root");
  await page.getByText("Nessuna pagina corrispondente.").waitFor();
  await noteLocation.selectOption({ label: "Note di prova" });
  await subpageMatch.waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await checkAccessibility(page, "Mobile Notes hierarchy filter");
  await page.getByRole("button", { name: "Apri pagina padre" }).click();
  await noteEditor.getByText("Salvata · versione 6").waitFor();
  assert.equal(
    await noteEditor.getByLabel("Titolo pagina").inputValue(),
    "Note di prova",
  );
  await noteEditor.getByRole("button", { name: "Chiudi", exact: true }).click();
  await subpageMatch.waitFor();
  await noteLocation.selectOption("");
  await page.setViewportSize({ width: 1366, height: 900 });

  const noteCollection = copyPath.slice(0, copyPath.lastIndexOf("/"));
  const createNoteFixture = async (data) => {
    const response = await context.request.post(noteCollection, {
      headers: { Origin: origin },
      data,
    });
    assert.equal(response.status(), 201);
    return response.json();
  };
  const parentFixture = await createNoteFixture({
    title: "Padre della nota da duplicare",
    content: "",
  });
  const titlePrefix = "Titolo al limite ".padEnd(150, "x");
  const sourceFixture = await createNoteFixture({
    title: titlePrefix + "😀🙂🚀🎨ok",
    parent_id: parentFixture.id,
    tags: ["duplicazione"],
    blocks: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Contenuto strutturato della copia" },
          ],
        },
      ],
    },
  });
  await nav.getByRole("button", { name: "Panoramica" }).click();
  await nav.getByRole("button", { name: "Note", exact: true }).click();
  const sourceNote = page.getByRole("button", { name: /^Titolo al limite / });
  const duplicateButton = noteEditor.getByRole("button", {
    name: "Duplica pagina",
  });
  const isDuplicateResponse = (response, status) =>
    response.url() === noteCollection &&
    response.request().method() === "POST" &&
    response.status() === status;
  await sourceNote.click();
  const childDuplicate = page.waitForResponse((response) =>
    isDuplicateResponse(response, 201),
  );
  await duplicateButton.click();
  const childCopy = await (await childDuplicate).json();
  assert.equal(childCopy.parent_id, parentFixture.id);
  assert.equal(childCopy.title, "Copia di " + titlePrefix);
  await noteEditor.getByRole("button", { name: "Chiudi", exact: true }).click();

  await sourceNote.click();
  await duplicateButton.waitFor();
  const archivedParent = await context.request.put(
    noteCollection + "/" + parentFixture.id,
    {
      headers: { Origin: origin },
      data: {
        title: parentFixture.title,
        content: parentFixture.content,
        archived: true,
        version: parentFixture.version,
      },
    },
  );
  assert.equal(archivedParent.status(), 200);
  const rejectedParent = page.waitForResponse((response) =>
    isDuplicateResponse(response, 404),
  );
  const rootDuplicate = page.waitForResponse((response) =>
    isDuplicateResponse(response, 201),
  );
  await duplicateButton.click();
  const rootResponse = await rootDuplicate;
  const rootRequest = rootResponse.request();
  const key = rootRequest.headers()["idempotency-key"];
  assert.ok(key);
  assert.equal(
    (await rejectedParent).request().headers()["idempotency-key"],
    key,
  );
  const rootCopy = await rootResponse.json();
  assert.equal(rootCopy.parent_id, null);
  assert.equal(rootCopy.title, childCopy.title);
  assert.equal(rootCopy.version, 1);
  assert.deepEqual(rootCopy.blocks, sourceFixture.blocks);
  assert.deepEqual(rootCopy.tags, sourceFixture.tags);
  const replayedCopy = await context.request.post(noteCollection, {
    headers: { Origin: origin, "Idempotency-Key": key },
    data: rootRequest.postDataJSON(),
  });
  assert.equal(replayedCopy.status(), 201);
  assert.equal((await replayedCopy.json()).id, rootCopy.id);
  await noteEditor.getByRole("button", { name: "Modelli personali" }).click();
  const savedNoteTemplates = noteEditor.getByRole("dialog", {
    name: "Modelli personali",
  });
  await savedNoteTemplates
    .getByRole("button", { name: "Salva campi come modello" })
    .click();
  await savedNoteTemplates
    .getByText("Modello salvato.", { exact: true })
    .waitFor();
  await page.keyboard.press("Escape");
  await noteEditor.getByRole("button", { name: "Chiudi", exact: true }).click();

  await nav.getByRole("button", { name: "Panoramica" }).click();
  await page.getByRole("button", { name: "Nuova nota", exact: true }).click();
  const noteComposer = page.getByRole("dialog", { name: "Nuova nota" });
  await noteComposer.getByRole("button", { name: "Modelli personali" }).click();
  const composerTemplates = noteComposer.getByRole("dialog", {
    name: "Modelli personali",
  });
  await composerTemplates
    .getByLabel("Modello di pagina")
    .selectOption({ label: rootCopy.title });
  await composerTemplates.getByRole("button", { name: "Usa modello" }).click();
  await page.keyboard.press("Escape");
  await noteComposer
    .getByLabel("Titolo della nota")
    .fill("Pagina da modello personale");
  const fromTemplate = page.waitForResponse((response) =>
    isDuplicateResponse(response, 201),
  );
  await noteComposer.getByRole("button", { name: "Apri la pagina" }).click();
  const newNote = await (await fromTemplate).json();
  assert.equal(newNote.title, "Pagina da modello personale");
  assert.deepEqual(newNote.blocks, sourceFixture.blocks);
  assert.deepEqual(newNote.tags, sourceFixture.tags);
  assert.equal(newNote.parent_id, null);
  await noteEditor.getByRole("button", { name: "Chiudi", exact: true }).click();
  await nav.getByRole("button", { name: "Panoramica" }).click();
  await page.getByRole("button", { name: /Cerca nel workspace/ }).click();
  await typeFilter.selectOption("projects");
  await searchDialog.getByText("Design system", { exact: true }).waitFor();
  assert.equal(await searchDialog.locator(".task-row").count(), 0);
  await typeFilter.selectOption("tasks");
  const moreTasks = searchDialog.getByRole("button", {
    name: "Mostra altre attività",
  });
  await moreTasks.click();
  await moreTasks.waitFor({ state: "hidden" });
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
    .getByLabel("Descrizione attività")
    .fill("Verificare la scheda attività.");
  await page.getByLabel("Data d’inizio").fill("2020-06-11");
  await page.getByLabel("Tag, separati da virgola").fill("QA, Interfaccia");
  const addChecklistItem = page.getByRole("button", { name: "Aggiungi voce" });
  await addChecklistItem.click();
  await page
    .getByRole("textbox", { name: "Voce 1", exact: true })
    .fill("Aprire la scheda");
  await addChecklistItem.click();
  await page
    .getByRole("textbox", { name: "Voce 2", exact: true })
    .fill("Verificare la checklist");
  await page.getByRole("checkbox", { name: "Completa voce 1" }).check();
  await page.getByText("Modelli personali", { exact: true }).click();
  await page.getByRole("button", { name: "Salva campi come modello" }).click();
  await page.getByText("Modello salvato.", { exact: true }).waitFor();
  await page.getByLabel("Titolo attività").fill("Titolo temporaneo");
  await page.getByRole("button", { name: "Usa modello", exact: true }).click();
  assert.equal(
    await page.getByLabel("Titolo attività").inputValue(),
    "Verifica interfaccia",
  );
  assert.equal(
    await page.getByRole("checkbox", { name: "Completa voce 1" }).isChecked(),
    false,
  );
  await page.keyboard.press("Escape");
  const templateProfile = await (
    await context.request.get(origin + "/api/v1/me")
  ).json();
  const templateWorkspace =
    new URL(page.url()).searchParams.get("w") ??
    templateProfile.workspaces.find(({ name }) => name === "Studio Atlas").id;
  const templateConfig = JSON.parse(
    await readFile(".local/database.json", "utf8"),
  );
  const templateOwner = new pg.Client({
    host: "127.0.0.1",
    port: Number(process.env.PGPORT || 55431),
    user: "local_owner",
    password: templateConfig.admin,
    database: "postgres",
  });
  await templateOwner.connect();
  try {
    await templateOwner.query(
      `INSERT INTO workspace_module_delegations(workspace_id,user_id,module)
       VALUES($1,$2,'tasks') ON CONFLICT(workspace_id,user_id,module)
       DO UPDATE SET expires_at=NULL`,
      [templateWorkspace, templateProfile.account_id],
    );
  } finally {
    await templateOwner.end();
  }
  assert.equal(
    (
      await context.request.post(origin + "/api/v1/auth/local/confirm", {
        headers: { Origin: origin },
      })
    ).status(),
    204,
  );
  await page.getByRole("button", { name: "Modelli del workspace" }).click();
  const sharedTemplates = page.getByRole("dialog", {
    name: "Modelli del workspace",
  });
  await sharedTemplates
    .getByRole("button", { name: "Pubblica modello nel workspace" })
    .click();
  await sharedTemplates
    .getByText("Modello pubblicato.", { exact: true })
    .waitFor();
  await page.keyboard.press("Escape");
  await page.getByLabel("Titolo attività").fill("Titolo temporaneo");
  await page.getByRole("button", { name: "Modelli del workspace" }).click();
  await sharedTemplates.getByRole("button", { name: "Usa modello" }).click();
  await sharedTemplates
    .getByText("Modello applicato ai campi.", { exact: true })
    .waitFor();
  assert.equal(
    await page.getByLabel("Titolo attività").inputValue(),
    "Verifica interfaccia",
  );
  await sharedTemplates
    .getByRole("button", { name: "Rimuovi modello" })
    .click();
  await sharedTemplates
    .getByText("Modello rimosso.", { exact: true })
    .waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("checkbox", { name: "Completa voce 1" }).check();
  await page
    .getByRole("button", { name: "Crea attività", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "Nuova attività", exact: true })
    .waitFor({ state: "hidden" });
  const taskLinks = page.getByRole("dialog", { name: "Modifica attività" });
  const openTaskLinks = async () => {
    await nav.getByRole("button", { name: "Le mie attività" }).click();
    await page.getByRole("button", { name: /^Verifica interfaccia/ }).click();
    await taskLinks.getByText("Collegamenti", { exact: true }).press("Enter");
  };
  await openTaskLinks();
  await taskLinks.getByRole("tab", { name: /^Commenti/ }).click();
  const conversation = taskLinks.getByRole("region", {
    name: "Commenti",
    exact: true,
  });
  await conversation
    .getByLabel("Nuovo commento")
    .fill("Controllare la scheda prima della consegna.");
  await conversation.getByRole("button", { name: "Pubblica commento" }).click();
  await conversation
    .getByText("Controllare la scheda prima della consegna.")
    .waitFor();
  if (process.env.TEST_ATTACHMENTS === "1") {
    const taskAttachments = taskLinks.getByRole("group", {
      name: "Allegati dell’attività",
    });
    await taskAttachments.getByLabel(/Carica un allegato/).setInputFiles({
      name: "verifica-attivita.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Allegato di verifica"),
    });
    const uploaded = taskAttachments.getByRole("link", {
      name: "verifica-attivita.txt",
    });
    await uploaded.waitFor();
    const url = new URL(await uploaded.getAttribute("href"), origin);
    assert.equal(
      await (await context.request.get(url.href)).text(),
      "Allegato di verifica",
    );
    const shareFile = taskAttachments.getByRole("checkbox", {
      name: /Condividi verifica-attivita.txt/,
    });
    assert.equal(await shareFile.isChecked(), false);
    await shareFile.check();
    await taskAttachments.getByText("Accesso al file aggiornato.").waitFor();
  }
  await checkAccessibility(page, "Task conversation");
  await taskLinks.getByText("Ore lavorate", { exact: true }).click();
  await taskLinks.getByLabel("Minuti lavorati").fill("35");
  await taskLinks.getByRole("button", { name: "Registra tempo" }).click();
  await taskLinks.getByText("Tempo registrato.", { exact: true }).waitFor();
  await taskLinks.getByText(/^35 min/).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await checkAccessibility(page, "Mobile task conversation");
  await page.setViewportSize({ width: 1366, height: 900 });
  assert.equal(
    await taskLinks.getByLabel("Descrizione attività").inputValue(),
    "Verificare la scheda attività.",
  );
  assert.equal(
    await taskLinks.getByLabel("Data d’inizio").inputValue(),
    "2020-06-11",
  );
  assert.equal(
    await taskLinks.getByLabel("Tag, separati da virgola").inputValue(),
    "QA, Interfaccia",
  );
  assert.equal(
    await taskLinks
      .getByRole("checkbox", { name: "Completa voce 1" })
      .isChecked(),
    true,
  );
  await taskLinks.getByRole("checkbox", { name: "Completa voce 2" }).check();
  await taskLinks.getByRole("button", { name: "Rimuovi voce 1" }).click();
  await taskLinks.getByRole("button", { name: "Salva modifiche" }).click();
  await taskLinks.waitFor({ state: "hidden" });
  await openTaskLinks();
  assert.equal(
    await taskLinks
      .getByRole("textbox", { name: "Voce 1", exact: true })
      .inputValue(),
    "Verificare la checklist",
  );
  assert.equal(
    await taskLinks
      .getByRole("checkbox", { name: "Completa voce 1" })
      .isChecked(),
    true,
  );
  assert.equal(
    await taskLinks
      .getByRole("textbox", { name: "Voce 2", exact: true })
      .count(),
    0,
  );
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
      "Manuale iniziale",
    );
  }
  await checkAccessibility(page, "Task links dialog");
  await page.setViewportSize({ width: 390, height: 844 });
  await checkAccessibility(page, "Mobile task links dialog");
  await taskLinks.getByRole("button", { name: "Chiudi" }).click();
  await page.setViewportSize({ width: 1366, height: 900 });
  await nav.getByRole("button", { name: "Progetti", exact: true }).click();
  const portfolio = page.getByRole("region", { name: "Portafoglio progetti" });
  const projectSearch = portfolio.getByRole("searchbox", {
    name: "Cerca per nome o codice progetto",
  });
  await projectSearch.fill("design SYSTEM");
  const projectEntry = portfolio.getByRole("button", {
    name: "Scheda di Design system",
  });
  await projectEntry.waitFor();
  const projectStatus = portfolio.getByRole("combobox", {
    name: "Stato progetto",
  });
  await projectStatus.selectOption("archived");
  await projectEntry.waitFor({ state: "hidden" });
  await projectStatus.selectOption("");
  await projectSearch.clear();
  await page.getByRole("button", { name: "Scheda di Design system" }).click();
  const rollup = page.getByRole("dialog", { name: "Scheda progetto" });
  await rollup
    .getByRole("region", { name: "Avanzamento" })
    .getByText(/di .* attività completate/)
    .waitFor();
  await rollup.getByRole("heading", { name: "Attività recenti" }).waitFor();
  const projectResources = rollup.getByRole("region", {
    name: "Risorse del progetto",
  });
  if (process.env.TEST_ATTACHMENTS === "1")
    await projectResources.getByRole("link", { name: "manuale.txt" }).waitFor();
  const projectDownload = page.waitForEvent("download");
  await projectResources
    .getByRole("button", { name: "Esporta report progetto JSON" })
    .click();
  const reportFile = await projectDownload;
  assert.equal(reportFile.suggestedFilename(), "forma-report-progetto.json");
  const projectReport = JSON.parse(
    await readFile(await reportFile.path(), "utf8"),
  );
  assert.equal(projectReport.project.name, "Design system");
  assert.ok(
    projectReport.resources.notes.some(
      ({ title }) => title === "Note di prova",
    ),
  );
  if (process.env.TEST_ATTACHMENTS === "1") {
    const linkedFile = projectReport.resources.files.find(
      ({ title }) => title === "manuale.txt",
    );
    assert.match(linkedFile.downloadPath, /^\/api\/v1\/workspaces\//);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await checkAccessibility(page, "Mobile project rollup");
  await projectResources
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
  await otherTab.goto(origin + "/precedente");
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
  // The agenda opens on the week view; month navigation needs the month grid.
  await page
    .getByRole("group", { name: "Vista calendario" })
    .getByRole("button", { name: "Mese", exact: true })
    .click();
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
  // The Strati rail has no project shortcuts: projects open from Progetti.
  await nav.getByRole("button", { name: "Progetti", exact: true }).click();
  await page
    .getByRole("main")
    .getByRole("button", { name: /^Operations hub/ })
    .first()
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
  await taskPage.getByRole("button", { name: "Elenco", exact: true }).click();
  const workflow = page
    .locator("details")
    .filter({ hasText: "Flusso di lavoro delle attività" });
  await workflow
    .getByText("Flusso di lavoro delle attività", { exact: true })
    .press("Enter");
  await workflow
    .getByRole("checkbox", { name: "Completata", exact: true })
    .uncheck();
  const saveWorkflow = workflow.getByRole("button", {
    name: "Salva flusso di lavoro",
  });
  const workflowResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith("/tasks/workflow") &&
      response.request().method() === "PUT",
  );
  await saveWorkflow.click();
  if ((await workflowResponse).status() === 428) {
    await workflow
      .getByRole("button", { name: "Conferma accesso", exact: true })
      .click();
  }
  await workflow
    .getByRole("status")
    .filter({ hasText: "Flusso di lavoro salvato." })
    .waitFor();
  const completeTask = page.getByRole("button", {
    name: "Completa Verifica interfaccia",
    exact: true,
  });
  await completeTask.and(page.locator("button:disabled")).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await checkAccessibility(page, "Mobile task workflow rules");
  await workflow
    .getByRole("checkbox", { name: "Completata", exact: true })
    .check();
  await saveWorkflow.click();
  await workflow
    .getByRole("status")
    .filter({ hasText: "Flusso di lavoro salvato." })
    .waitFor();
  await completeTask.and(page.locator("button:enabled")).waitFor();
  await workflow
    .getByText("Flusso di lavoro delle attività", { exact: true })
    .press("Enter");
  await page.setViewportSize({ width: 1366, height: 900 });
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
  await team
    .getByRole("button", { name: "Commenti di Titolo aggiornato" })
    .click();
  const teamDiscussion = page.getByRole("dialog", {
    name: "Titolo aggiornato",
  });
  await teamDiscussion
    .getByText("Controllare la scheda prima della consegna.")
    .waitFor();
  await teamDiscussion
    .getByLabel("Nuovo commento")
    .fill("Confermato dal team.");
  await teamDiscussion
    .getByRole("button", { name: "Pubblica commento" })
    .click();
  await teamDiscussion.getByText("Confermato dal team.").waitFor();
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
  const assigneeFilter = team.getByRole("combobox", {
    name: "Filtra per assegnatario",
  });
  await assigneeFilter.selectOption("unassigned");
  await assignee.waitFor({ state: "hidden" });
  await assigneeFilter.selectOption({ label: "Collaboratore demo" });
  await assignee.waitFor();
  const sharedFilters = team.getByRole("group", {
    name: "Filtri attività condivise",
  });
  const sharedStatus = sharedFilters.getByRole("combobox", { name: "Stato" });
  const sharedPriority = sharedFilters.getByRole("combobox", {
    name: "Priorità",
  });
  await sharedStatus.selectOption("todo");
  await team.getByText("Nessuna attività corrisponde ai filtri.").waitFor();
  await sharedPriority.selectOption("Urgente");
  await sharedStatus.selectOption("done");
  await assignee.waitFor();
  await sharedPriority.selectOption("Alta");
  await assignee.waitFor({ state: "hidden" });
  await sharedPriority.selectOption("Urgente");
  await assignee.waitFor();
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
  assert.equal(await assigneeFilter.inputValue(), "");
  assert.equal(await sharedStatus.inputValue(), "done");
  assert.equal(await sharedPriority.inputValue(), "Urgente");
  await page.keyboard.press("Escape");
  await (await accountItem(page, "Amministrazione workspace")).click();
  await directory.getByRole("button", { name: "Team", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  const workspaceTeams = directory.getByRole("region", {
    name: "Team del workspace",
  });
  await workspaceTeams.getByRole("button", { name: "Nuovo team" }).click();
  await workspaceTeams.getByLabel("Nome team").fill("Redazione");
  await workspaceTeams
    .getByLabel("Membri del team")
    .selectOption({ label: "Studio" });
  await checkAccessibility(page, "Mobile workspace team administration");
  await workspaceTeams.getByRole("button", { name: "Salva team" }).click();
  await workspaceTeams.getByRole("button", { name: "Redazione" }).waitFor();
  await directory.getByRole("button", { name: "Chiudi" }).click();
  await page.setViewportSize({ width: 1366, height: 900 });
  await nav
    .getByRole("button", { name: "Le mie attività", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Nuova attività", exact: true })
    .click();
  const sharedTaskForm = page.getByRole("dialog", { name: "Nuova attività" });
  const newSharedTask = "Attività di progetto condivisa alla creazione";
  await sharedTaskForm.getByLabel("Titolo attività").fill(newSharedTask);
  await sharedTaskForm
    .getByRole("combobox", { name: "Progetto", exact: true })
    .selectOption({ label: "Design system" });
  const shareOnCreate = sharedTaskForm.getByRole("switch", {
    name: "Condividi con i gestori del progetto",
  });
  await shareOnCreate.waitFor();
  assert.equal(await shareOnCreate.isChecked(), false);
  await shareOnCreate.check();
  const sharedDescription = "Conservare la bozza durante la verifica.";
  await sharedTaskForm
    .getByLabel("Descrizione attività")
    .fill(sharedDescription);
  await sharedTaskForm.getByRole("button", { name: "Aggiungi voce" }).click();
  await sharedTaskForm.getByLabel("Voce 1", { exact: true }).fill("Verificare");
  await sharedTaskForm.getByLabel("Completa voce 1").check();
  const databaseConfig = JSON.parse(
    await readFile(".local/database.json", "utf8"),
  );
  const taskSession = (await context.cookies()).find(
    ({ name }) => name === "forma_session",
  ).value;
  const taskSessionDb = new pg.Client({
    host: "127.0.0.1",
    port: Number(process.env.PGPORT || 55431),
    user: "local_owner",
    password: databaseConfig.admin,
    database: "postgres",
  });
  await taskSessionDb.connect();
  try {
    const aged = await taskSessionDb.query(
      "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE digest=$1",
      [createHash("sha256").update(taskSession).digest("hex")],
    );
    assert.equal(aged.rowCount, 1);
  } finally {
    await taskSessionDb.end();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await checkAccessibility(page, "Mobile project task creation");
  const sharedCreation = () =>
    page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname.endsWith("/tasks") &&
        response.request().postDataJSON()?.title === newSharedTask,
    );
  const submitShared = sharedTaskForm.getByRole("button", {
    name: "Crea attività",
    exact: true,
  });
  const staleShared = sharedCreation();
  await submitShared.click();
  const staleResponse = await staleShared;
  assert.equal(staleResponse.status(), 428);
  const confirmSharing = sharedTaskForm.getByRole("button", {
    name: "Conferma accesso",
    exact: true,
  });
  await confirmSharing.waitFor();
  await checkAccessibility(page, "AUTH-08 · mobile task step-up");
  await confirmSharing.click();
  await confirmSharing.waitFor({ state: "hidden" });
  assert.equal(
    await sharedTaskForm.getByLabel("Descrizione attività").inputValue(),
    sharedDescription,
  );
  assert.ok(await shareOnCreate.isChecked());
  assert.ok(await sharedTaskForm.getByLabel("Completa voce 1").isChecked());
  const retriedShared = sharedCreation();
  await submitShared.click();
  const sharedCreated = await retriedShared;
  assert.equal(sharedCreated.status(), 201);
  assert.equal(
    sharedCreated.request().headers()["idempotency-key"],
    staleResponse.request().headers()["idempotency-key"],
  );
  assert.deepEqual(
    sharedCreated.request().postDataJSON(),
    staleResponse.request().postDataJSON(),
  );
  const { id: sharedTaskId } = await sharedCreated.json();
  await sharedTaskForm.waitFor({ state: "hidden" });
  const sharedDetails = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      new URL(response.url()).pathname.endsWith(
        "/tasks/" + sharedTaskId + "/details",
      ),
  );
  await page
    .getByRole("button", { name: new RegExp("^" + newSharedTask) })
    .click();
  const sharedResult = await sharedDetails;
  assert.equal(sharedResult.status(), 200);
  assert.equal((await sharedResult.json()).shared, true);
  await page
    .getByRole("dialog", { name: "Modifica attività" })
    .getByRole("button", {
      name: "Chiudi",
      exact: true,
    })
    .click();
  await page.setViewportSize({ width: 1366, height: 900 });
  await (await accountItem(page, /Profilo personale/)).click();
  await page.getByText("Team di Studio Atlas", { exact: true }).click();
  await page.getByRole("button", { name: "Redazione" }).waitFor();
  await page.getByLabel("Nome visualizzato").fill("Studio QA");
  await page.getByLabel("Fuso orario").fill("Europe/Rome");
  assert.equal(
    await page.locator('#profile-zones option[value="UTC"]').count(),
    1,
  );
  await page.getByRole("button", { name: "Salva profilo" }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.reload();
  await (
    await accountItem(page, /Profilo personale/)
  )
    .getByText("Studio QA")
    .waitFor();
  await page.keyboard.press("Escape");
  await (await accountItem(page, "Amministrazione workspace")).click();
  const directoryTeam = directory.getByRole("combobox", {
    name: "Team",
    exact: true,
  });
  await directoryTeam.getByRole("option", { name: "Redazione" }).waitFor({
    state: "attached",
  });
  await directoryTeam.selectOption({ label: "Redazione" });
  const directoryTable = directory.getByRole("table", {
    name: "Elenco membri del workspace",
  });
  await directoryTable
    .getByRole("cell", { name: "Studio", exact: true })
    .waitFor();
  await directoryTable
    .getByRole("cell", { name: "Collaboratore demo", exact: true })
    .waitFor({ state: "hidden" });
  await directory.getByRole("button", { name: "Chiudi" }).click();
  await (await accountItem(page, "Centro sicurezza")).click();
  await page
    .getByRole("dialog")
    .getByText(/Sessione corrente/)
    .waitFor();
  await page
    .getByRole("dialog")
    .getByText("Accesso effettuato")
    .first()
    .waitFor();
  const activity = page.getByRole("region", {
    name: "Attività di sicurezza negli ultimi 30 giorni",
  });
  await activity.getByText("Accessi effettuati", { exact: true }).waitFor();
  assert.ok(Number(await activity.locator("dd").first().innerText()) >= 1);
  await page.keyboard.press("Escape");
  const currentSession = (await context.cookies()).find(
    ({ name }) => name === "forma_session",
  ).value;
  const otherSession = randomBytes(32).toString("hex");
  const hashSession = (value) =>
    createHash("sha256").update(value).digest("hex");
  const sessionFixture = new pg.Client({
    host: "127.0.0.1",
    port: Number(process.env.PGPORT || 55431),
    user: "local_owner",
    password: databaseConfig.admin,
    database: "postgres",
  });
  await sessionFixture.connect();
  try {
    const seeded = await sessionFixture.query(
      `WITH aged AS (
        UPDATE sessions SET authenticated_at=now()-interval '11 minutes'
        WHERE digest=$1 RETURNING user_id
      ) INSERT INTO sessions(user_id,digest,expires_at)
        SELECT user_id,$2,now()+interval '1 hour' FROM aged`,
      [hashSession(currentSession), hashSession(otherSession)],
    );
    assert.equal(seeded.rowCount, 1);
  } finally {
    await sessionFixture.end();
  }
  const otherProfile = () =>
    fetch(origin + "/api/v1/me", {
      headers: { Cookie: "forma_session=" + otherSession },
    });
  assert.equal((await otherProfile()).status, 200);
  await (await accountItem(page, "Centro sicurezza")).click();
  await page.setViewportSize({ width: 390, height: 844 });
  const securityCenter = page.getByRole("dialog", { name: "Centro sicurezza" });
  assert.equal(
    await securityCenter
      .getByRole("button", { name: "Registra passkey" })
      .count(),
    0,
  );
  const requestRevocation = () =>
    securityCenter
      .getByRole("button", { name: "Revoca tutte le altre sessioni" })
      .click();
  const confirmRevocation = () =>
    securityCenter
      .getByRole("button", { name: "Conferma revoca delle altre sessioni" })
      .click();
  await requestRevocation();
  await checkAccessibility(page, "Mobile session revocation confirmation");
  await securityCenter
    .getByRole("button", { name: "Annulla", exact: true })
    .click();
  assert.equal((await otherProfile()).status, 200);
  await requestRevocation();
  await confirmRevocation();
  await securityCenter
    .getByRole("button", { name: "Conferma accesso" })
    .click();
  await requestRevocation();
  await confirmRevocation();
  await securityCenter
    .getByRole("status")
    .filter({ hasText: "Revocata 1 sessione." })
    .waitFor();
  assert.equal((await otherProfile()).status, 401);
  assert.equal(
    (await context.request.get(origin + "/api/v1/me")).status(),
    200,
  );
  await securityCenter.getByRole("button", { name: "Chiudi" }).click();
  await page.setViewportSize({ width: 1366, height: 900 });
  const securityInbox = page.getByRole("dialog", { name: "Notifiche" });
  const openSecurityInbox = async () => {
    await page.getByRole("button", { name: "Notifiche", exact: true }).click();
    await securityInbox
      .getByRole("button", { name: "Sicurezza account" })
      .click();
  };
  const signInNotices = securityInbox
    .locator(".event-notice")
    .filter({ hasText: "Accesso effettuato" });
  const signInNotice = signInNotices.first();
  await openSecurityInbox();
  const securityFilter = securityInbox.getByRole("group", {
    name: "Filtro notifiche",
  });
  await securityFilter.getByRole("button", { name: "Da leggere" }).click();
  await signInNotice.getByText(/^Da leggere/).waitFor();
  await checkAccessibility(page, "Account notifications");
  const unreadSignIns = await signInNotices.count();
  await signInNotice
    .getByRole("button", { name: "Segna come letta" })
    .press("Enter");
  await securityInbox.getByText("Notifica segnata come letta.").waitFor();
  await page.waitForFunction(
    (count) =>
      [...document.querySelectorAll("dialog[open] .event-notice")].filter(
        (notice) => notice.textContent.includes("Accesso effettuato"),
      ).length === count,
    unreadSignIns - 1,
  );
  assert.ok(
    await securityFilter
      .getByRole("button", { name: "Da leggere" })
      .evaluate((control) => control === document.activeElement),
  );
  await securityFilter.getByRole("button", { name: "Tutte" }).click();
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
  await (await accountItem(page, "Tema scuro")).click();
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
  await checkAccessibility(page, "Dark overview");
  await page
    .getByLabel("Cambia workspace")
    .selectOption({ label: "Laboratorio" });
  await page.getByText("Crea il primo progetto del workspace.").waitFor();
  assert.equal(
    await nav.getByRole("button", { name: "Spese", exact: true }).count(),
    0,
  );
  await openSecurityInbox();
  await signInNotice.getByText(/^Letta/).waitFor();
  await securityInbox.getByRole("button", { name: "Chiudi" }).click();
  await (await accountItem(page, "Amministrazione workspace")).click();
  await directory.getByRole("button", { name: "Team", exact: true }).click();
  const projectTeams = directory.getByRole("region", {
    name: "Team del workspace",
  });
  const namedProjectTeam = "Team QA di Laboratorio";
  await projectTeams.getByRole("button", { name: "Nuovo team" }).click();
  await projectTeams.getByLabel("Nome team").fill(namedProjectTeam);
  await projectTeams.getByRole("button", { name: "Salva team" }).click();
  await projectTeams.getByRole("button", { name: namedProjectTeam }).waitFor();
  await directory.getByRole("button", { name: "Chiudi" }).click();
  await page
    .getByRole("button", { name: "Nuovo progetto", exact: true })
    .click();
  await page.getByLabel("Nome progetto").fill("Progetto di verifica");
  await page.getByLabel("Area", { exact: true }).fill("QA");
  await page.getByLabel("Codice progetto").fill("qa-2027");
  await page
    .getByLabel("Team del workspace")
    .selectOption({ label: namedProjectTeam });
  await page
    .getByLabel("Descrizione progetto")
    .fill("Verifica del piano di progetto.");
  await page.getByLabel("Stato progetto").selectOption("planned");
  await page.getByLabel("Data d’inizio").fill("2027-05-11");
  await page.getByLabel("Data di fine").fill("2027-05-10");
  await page
    .getByRole("button", { name: "Crea progetto", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("alert")
    .getByText(/data d’inizio/)
    .waitFor();
  await page.getByLabel("Data di fine").fill("2027-06-11");
  await page
    .getByRole("button", { name: "Crea progetto", exact: true })
    .click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  // The overview activity report lists projects in a select as well.
  await page
    .getByRole("main")
    .getByRole("button", { name: /^Progetto di verifica/ })
    .first()
    .waitFor();
  await mainNav.getByRole("button", { name: "Progetti", exact: true }).click();
  await page
    .getByRole("button", { name: "Scheda di Progetto di verifica" })
    .click();
  const projectDetails = page.getByRole("dialog", { name: "Scheda progetto" });
  await projectDetails.getByText("QA-2027", { exact: true }).waitFor();
  await projectDetails.getByText("Pianificato", { exact: true }).waitFor();
  await projectDetails.getByText("Verifica del piano di progetto.").waitFor();
  await projectDetails.getByText(namedProjectTeam, { exact: true }).waitFor();
  await checkAccessibility(page, "Project details");
  await page.setViewportSize({ width: 390, height: 844 });
  const projectWorkspace = new URL(page.url()).searchParams.get("w");
  assert.ok(projectWorkspace);
  const prerequisite = await context.request.post(
    origin + "/api/v1/workspaces/" + projectWorkspace + "/projects",
    {
      headers: { Origin: origin, "Idempotency-Key": randomUUID() },
      data: {
        name: "Prerequisito di verifica",
        category: "Operativo",
        color: "teal",
      },
    },
  );
  assert.equal(prerequisite.status(), 201, await prerequisite.text());
  await projectDetails.getByText("Dipendenze", { exact: true }).click();
  const prerequisites = projectDetails.getByRole("region", {
    name: "Dipendenze del progetto",
  });
  await prerequisites
    .getByLabel("Cerca un progetto prerequisito")
    .fill("Prerequisito di verifica");
  await prerequisites
    .getByLabel("Progetto prerequisito", { exact: true })
    .selectOption({ label: "Prerequisito di verifica" });
  await prerequisites
    .getByRole("button", { name: "Aggiungi dipendenza" })
    .click();
  await prerequisites
    .getByText("Dipendenza aggiunta.", { exact: true })
    .waitFor();
  const removePrerequisite = prerequisites.getByRole("button", {
    name: "Rimuovi dipendenza da Prerequisito di verifica",
  });
  await removePrerequisite.waitFor();
  await checkAccessibility(page, "Mobile project dependencies");
  await removePrerequisite.click();
  await prerequisites
    .getByText("Nessun progetto prerequisito.", { exact: true })
    .waitFor();
  await projectDetails.getByText("Dipendenze", { exact: true }).click();
  const projectPlanningStepUp = await context.request.post(
    origin + "/api/v1/auth/local/confirm",
    { headers: { Origin: origin } },
  );
  assert.equal(projectPlanningStepUp.status(), 204);
  await projectDetails.getByText("Budget e risorse", { exact: true }).click();
  const projectBudget = projectDetails.getByRole("form", {
    name: "Budget del progetto",
  });
  const budgetAmount = projectBudget.getByLabel("Budget pianificato");
  await budgetAmount.fill("2750,50");
  await projectBudget.getByLabel("Valuta ISO").fill("EUR");
  await projectBudget.getByRole("button", { name: "Salva budget" }).click();
  await projectDetails
    .getByText("Pianificazione salvata.", { exact: true })
    .waitFor();
  assert.equal(await budgetAmount.inputValue(), "2750.5");
  const resources = projectDetails.getByRole("region", {
    name: "Allocazioni del progetto",
  });
  const resourceMember = resources.getByLabel("Persona da assegnare");
  await resourceMember.selectOption({ index: 1 });
  await resources.getByLabel("Minuti assegnati").fill("240");
  await resources.getByLabel("Inizio allocazione").fill("2027-04-01");
  await resources.getByLabel("Fine allocazione").fill("2027-04-04");
  await resources.getByRole("button", { name: "Salva allocazione" }).click();
  await resources.getByText(/240 min/).waitFor();
  await checkAccessibility(page, "Mobile project plan");
  await projectDetails.getByText("Budget e risorse", { exact: true }).click();
  await projectDetails
    .getByRole("button", { name: "Modifica progetto" })
    .click();
  assert.equal(
    await projectDetails.getByLabel("Data d’inizio").inputValue(),
    "2027-05-11",
  );
  assert.equal(
    await projectDetails.getByLabel("Data di fine").inputValue(),
    "2027-06-11",
  );
  const projectWorkspaceTeam = projectDetails.getByLabel("Team del workspace");
  assert.equal(
    await projectWorkspaceTeam.evaluate(
      (select) => select.selectedOptions[0]?.label,
    ),
    namedProjectTeam,
  );
  await projectWorkspaceTeam.selectOption("");
  await projectDetails.getByLabel("Stato progetto").selectOption("on_hold");
  await projectDetails
    .getByLabel("Descrizione progetto")
    .fill("Piano aggiornato.");
  await checkAccessibility(page, "Mobile project editor");
  await projectDetails.getByRole("button", { name: "Salva progetto" }).click();
  await projectDetails.getByText("Progetto aggiornato.").waitFor();
  await projectDetails.getByText("In pausa", { exact: true }).waitFor();
  await projectDetails.getByText("Piano aggiornato.").waitFor();
  await projectDetails
    .getByText(namedProjectTeam, { exact: true })
    .waitFor({ state: "hidden" });
  await projectDetails.getByRole("button", { name: "Chiudi" }).click();
  await page.setViewportSize({ width: 1366, height: 900 });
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
    name: "Nuovo evento",
  });
  assert.equal(
    await eventForm.getByLabel("Data evento").inputValue(),
    "2027-03-28",
  );
  await eventForm.getByLabel("Visibilità evento").selectOption("project");
  await eventForm.getByLabel("Titolo evento").fill("Revisione di progetto");
  await eventForm
    .getByRole("switch", { name: "Scegli i partecipanti" })
    .check();
  const eventOrganizer = eventForm.getByRole("checkbox", {
    name: /organizzatore/,
  });
  await eventOrganizer.waitFor();
  assert.equal(await eventOrganizer.isChecked(), true);
  assert.equal(await eventOrganizer.isDisabled(), true);
  await checkAccessibility(
    page,
    "Create project event with selected participants",
  );
  await eventForm
    .getByRole("button", { name: "Crea evento", exact: true })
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
  await eventForm.getByLabel("Visibilità evento").selectOption("project");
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
  await eventForm.getByLabel("Visibilità evento").selectOption("project");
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
  await (await accountItem(page, /Profilo personale/)).click();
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
  await notifications
    .getByText("Preferenze di consegna", { exact: true })
    .click();
  await notifications.getByLabel("Orario di silenzio").check();
  await notifications.getByLabel("Inizio", { exact: true }).fill("22:30");
  await notifications.getByLabel("Fine", { exact: true }).fill("07:15");
  await notifications.getByRole("button", { name: "Salva preferenze" }).click();
  await notifications.getByText("Preferenze salvate.").waitFor();
  await checkAccessibility(page, "Notification center");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Notifiche", exact: true }).click();
  await notifications
    .getByText("Preferenze di consegna", { exact: true })
    .click();
  assert.equal(
    await notifications.getByLabel("Inizio", { exact: true }).inputValue(),
    "22:30",
  );
  assert.equal(
    await notifications.getByLabel("Fine", { exact: true }).inputValue(),
    "07:15",
  );
  await notifications.getByLabel("Orario di silenzio").uncheck();
  await notifications.getByRole("button", { name: "Salva preferenze" }).click();
  await notifications.getByText("Preferenze salvate.").waitFor();
  await page.keyboard.press("Escape");
  const reminderPreference = page.getByLabel(
    "Promemoria degli eventi confermati",
  );
  const visitProfile = () =>
    accountItem(page, /Profilo personale/).then((item) => item.click());
  await visitProfile();
  await reminderPreference.setChecked(false);
  await page.getByRole("button", { name: "Salva profilo" }).click();
  await reminderCard.waitFor({ state: "hidden" });
  await page.reload();
  await visitProfile();
  assert.equal(await reminderPreference.isChecked(), false);
  await reminderPreference.setChecked(true);
  await page.getByLabel("Minuti di anticipo").fill("30");
  await page.getByRole("button", { name: "Salva profilo" }).click();
  await reminderCard.waitFor();
  await reminderCard
    .getByRole("heading", { name: "Eventi nei prossimi 30 minuti" })
    .waitFor();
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
      await received.goto(origin + "/precedente?w=" + workspace);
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
      const unreadFilter = inbox.getByRole("group", {
        name: "Filtro notifiche",
      });
      await unreadFilter.getByRole("button", { name: "Da leggere" }).click();
      await entry.getByText(/Da leggere/).waitFor();
      await invitation.getByText(/Invito · Da leggere/).waitFor();
      await deadline.getByText(/Scadenza superata · Da leggere/).waitFor();
      const noticeSource = unreadFilter.getByRole("combobox", {
        name: "Tipo di notifica",
      });
      await noticeSource.selectOption("calendar");
      await invitation.getByText(/Invito · Da leggere/).waitFor();
      assert.equal(await entry.count(), 0);
      assert.equal(await deadline.count(), 0);
      await noticeSource.selectOption("assignment");
      await entry.getByText(/Attività assegnata · Da leggere/).waitFor();
      assert.equal(await invitation.count(), 0);
      assert.equal(await deadline.count(), 0);
      await inbox.getByRole("button", { name: "Sicurezza account" }).click();
      await noticeSource.waitFor({ state: "hidden" });
      await inbox.getByText("Accesso effettuato", { exact: true }).waitFor();
      await inbox
        .getByRole("button", { name: "Workspace", exact: true })
        .click();
      assert.equal(await noticeSource.inputValue(), "assignment");
      await entry.getByText(/Attività assegnata · Da leggere/).waitFor();
      await noticeSource.selectOption("deadline");
      await deadline.getByText(/Scadenza superata · Da leggere/).waitFor();
      assert.equal(await invitation.count(), 0);
      assert.equal(await entry.count(), 0);
      await noticeSource.selectOption("all");
      await invitation.getByText(/Invito · Da leggere/).waitFor();
      await checkAccessibility(
        received,
        "Mobile calendar, assignment and deadline notifications",
      );
      await invitation
        .getByRole("button", { name: "Segna come letto fino a qui" })
        .click();
      await invitation.waitFor({ state: "hidden" });
      await entry.getByText(/Da leggere/).waitFor();
      await entry.getByRole("button", { name: "Segna come letta" }).click();
      await entry.waitFor({ state: "hidden" });
      await deadline.getByRole("button", { name: "Segna come letta" }).click();
      await deadline.waitFor({ state: "hidden" });
      await unreadFilter.getByRole("button", { name: "Tutte" }).click();
      await invitation.getByText(/Invito · Letta/).waitFor();
      await entry.getByText(/Attività assegnata · Letta/).waitFor();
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
        await (await accountItem(received, /Profilo personale/)).click();
        const preferences = received.getByRole("dialog", {
          name: "Profilo personale",
        });
        await preferences
          .getByLabel("Avvisi sulle scadenze delle attività")
          .setChecked(value === "on");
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

      const organizer = await context.newPage();
      await organizer.goto(origin + "/precedente?w=" + workspace);
      const organizerNavigation = organizer.getByRole("navigation", {
        name: "Navigazione principale",
      });
      const invitationEditor = organizer.getByRole("dialog", {
        name: "Dettagli evento",
      });
      const openInvitationEditor = async () => {
        await organizerNavigation
          .getByRole("button", { name: "Panoramica", exact: true })
          .click();
        await organizer
          .getByRole("region", { name: "Inviti da confermare" })
          .getByRole("button", { name: new RegExp(calendarTitle) })
          .click();
        await organizer
          .getByRole("region", { name: "Impegni del giorno" })
          .getByRole("button", { name: new RegExp(calendarTitle) })
          .click();
        await invitationEditor
          .getByRole("button", { name: "Modifica invitati" })
          .click();
      };
      const invitedPerson = invitationEditor.getByRole("checkbox", {
        name: "Studio",
        exact: true,
      });
      await openInvitationEditor();
      await invitedPerson.waitFor();
      assert.equal(await invitedPerson.isChecked(), true);
      await invitedPerson.uncheck();
      await invitationEditor
        .getByRole("button", { name: "Salva modifiche" })
        .click();
      await invitationEditor.waitFor({ state: "hidden" });
      await received.reload();
      await openInbox();
      await entry.waitFor();
      assert.equal(await invitation.count(), 0);

      await openInvitationEditor();
      await invitedPerson.waitFor();
      assert.equal(await invitedPerson.isChecked(), false);
      await organizer.setViewportSize({ width: 390, height: 844 });
      await checkAccessibility(
        organizer,
        "Mobile project event invitation editor",
      );
      await invitedPerson.check();
      await invitationEditor
        .getByRole("button", { name: "Salva modifiche" })
        .click();
      await invitationEditor.waitFor({ state: "hidden" });
      await organizer.close();
      await received.reload();
      await openInbox();
      await invitation.getByText(/Invito · Da leggere/).waitFor();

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
  await openAgenda();
  await page.getByRole("button", { name: "Nuovo evento", exact: true }).click();
  const companyForm = page.getByRole("dialog", { name: "Nuovo evento" });
  await companyForm.getByLabel("Visibilità evento").selectOption("workspace");
  const companyTitle = "Aggiornamento aziendale di verifica";
  const matchingDay = await companyForm.getByLabel("Data evento").inputValue();
  const scopeBase = creation.url().replace(/\/calendar\/events$/, "");
  const companyWorkspace = new URL(scopeBase).pathname.split("/")[4];
  const companyMemberName = "Partecipante aziendale sintetico";
  const companyKeys = JSON.parse(
    await readFile(".local/database.json", "utf8"),
  );
  const companyAdmin = new pg.Client({
    host: "127.0.0.1",
    port: Number(process.env.PGPORT || 55431),
    user: "local_owner",
    password: companyKeys.admin,
    database: "postgres",
  });
  await companyAdmin.connect();
  try {
    await companyAdmin.query(
      `WITH created AS (
         INSERT INTO identities(issuer,subject,name) VALUES('local-development',gen_random_uuid()::text,$2) RETURNING id
       ) INSERT INTO memberships(workspace_id,user_id) SELECT $1,id FROM created`,
      [companyWorkspace, companyMemberName],
    );
  } finally {
    await companyAdmin.end();
  }
  const projectTitles = [
    "Prima riunione per ambito",
    "Seconda riunione per ambito",
  ];
  const sharedDeadlineTitles = [
    "Prima scadenza condivisa per ambito",
    "Seconda scadenza condivisa per ambito",
  ];
  const personalTitle = "Scadenza per ambito Agenda";
  const scopedProjects = [];
  for (const [index, title] of projectTitles.entries()) {
    const project = await context.request.post(scopeBase + "/projects", {
      headers: { Origin: origin },
      data: {
        name: "Progetto per ambito " + (index + 1),
        category: "QA",
        color: "blue",
      },
    });
    assert.equal(project.status(), 201);
    const { id } = await project.json();
    scopedProjects.push(id);
    const scopedEvent = await context.request.post(creation.url(), {
      headers: { Origin: origin },
      data: {
        project_id: id,
        event_day: matchingDay,
        title,
      },
    });
    assert.equal(scopedEvent.status(), 201);
    const deadline = await context.request.post(scopeBase + "/tasks", {
      headers: { Origin: origin },
      data: {
        project_id: id,
        due: matchingDay,
        title: sharedDeadlineTitles[index],
        priority: "Media",
        share_with_project: true,
      },
    });
    assert.equal(deadline.status(), 201);
  }
  const scopedTask = await context.request.post(scopeBase + "/tasks", {
    headers: { Origin: origin },
    data: {
      project_id: scopedProjects[0],
      due: matchingDay,
      title: personalTitle,
      priority: "Media",
    },
  });
  assert.equal(scopedTask.status(), 201);
  await companyForm.getByLabel("Titolo evento").fill(companyTitle);
  await checkAccessibility(page, "Create workspace event");
  const publish = page.waitForResponse(
    (response) =>
      response.url().endsWith("/calendar/events") &&
      response.request().method() === "POST",
  );
  await companyForm
    .getByRole("button", { name: "Pubblica evento aziendale" })
    .click();
  const publication = await publish;
  assert.equal(publication.status(), 201);
  assert.equal(publication.url(), creation.url());
  await companyForm.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Nuovo evento", exact: true }).click();
  const privateTitle = "Promemoria personale di verifica";
  assert.equal(
    await companyForm.getByLabel("Visibilità evento").inputValue(),
    "personal",
  );
  assert.equal(
    await companyForm.getByLabel("Data evento").inputValue(),
    matchingDay,
  );
  await companyForm.getByText("Solo tu puoi vedere questo evento.").waitFor();
  await companyForm.getByLabel("Titolo evento").fill(privateTitle);
  const lastEventDay = new Date(matchingDay + "T00:00:00Z");
  lastEventDay.setUTCDate(lastEventDay.getUTCDate() + 1);
  const endDay = lastEventDay.toISOString().slice(0, 10);
  await companyForm.getByLabel("Data fine evento").fill(endDay);
  await checkAccessibility(page, "Personal calendar event editor");
  await companyForm
    .getByRole("button", { name: "Crea evento", exact: true })
    .click();
  await companyForm.waitFor({ state: "hidden" });
  await page
    .getByRole("group", { name: "Vista calendario" })
    .getByRole("button", { name: "Giorno", exact: true })
    .click();
  const calendarScope = page.getByRole("combobox", {
    name: "Calendario",
    exact: true,
  });
  const dayItems = page.getByRole("region", { name: "Impegni del giorno" });
  const entry = (title) =>
    dayItems.getByRole("button", { name: new RegExp("^" + title) });
  const companyEntry = dayItems.getByRole("button", {
    name: new RegExp(companyTitle + ".*Aziendale"),
  });
  await entry(personalTitle).waitFor();
  await entry(sharedDeadlineTitles[0]).waitFor();
  await entry(sharedDeadlineTitles[1]).waitFor();
  await entry(privateTitle).waitFor();
  await companyEntry.waitFor();
  await calendarScope.selectOption("personal");
  await entry(personalTitle).waitFor();
  await entry(privateTitle).waitFor();
  await entry(sharedDeadlineTitles[0]).waitFor({ state: "hidden" });
  await entry(sharedDeadlineTitles[1]).waitFor({ state: "hidden" });
  await entry(projectTitles[0]).waitFor({ state: "hidden" });
  await companyEntry.waitFor({ state: "hidden" });
  assert.equal(
    await dayItems
      .getByRole("combobox", { name: "Partecipazione a " + privateTitle })
      .count(),
    0,
  );
  await entry(privateTitle).click();
  const privateDetails = page.getByRole("dialog", { name: "Dettagli evento" });
  await privateDetails.getByText(/^Personale ·/).waitFor();
  assert.equal(
    await privateDetails.getByLabel("Data fine evento").inputValue(),
    endDay,
  );
  await privateDetails
    .getByRole("button", { name: "Chiudi", exact: true })
    .click();
  const nextAgendaDay = calendar.getByRole("button", {
    name: "Giorno successivo",
  });
  const previousAgendaDay = calendar.getByRole("button", {
    name: "Giorno precedente",
  });
  await nextAgendaDay.click();
  await entry(privateTitle).waitFor();
  await entry(personalTitle).waitFor({ state: "hidden" });
  await entry(privateTitle).click();
  await privateDetails
    .getByLabel("Descrizione")
    .fill("Testo riservato all’organizzatore");
  await privateDetails.getByLabel("Data fine evento").fill(matchingDay);
  await privateDetails.getByRole("button", { name: "Salva modifiche" }).click();
  await privateDetails.waitFor({ state: "hidden" });
  await entry(privateTitle).waitFor();
  const endAgendaLoad = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      response.request().method() === "GET" &&
      url.pathname.endsWith("/calendar/events") &&
      url.searchParams.get("from") === endDay &&
      url.searchParams.get("to") === endDay
    );
  });
  await nextAgendaDay.click();
  const shortenedDay = await endAgendaLoad;
  assert.equal(shortenedDay.status(), 200);
  assert.ok(
    !(await shortenedDay.json()).some(({ title }) => title === privateTitle),
  );
  await entry(privateTitle).waitFor({ state: "hidden" });
  await previousAgendaDay.click();
  await entry(privateTitle).click();
  assert.equal(
    await privateDetails.getByLabel("Descrizione").inputValue(),
    "Testo riservato all’organizzatore",
  );
  await privateDetails
    .getByRole("button", { name: "Annulla evento", exact: true })
    .click();
  await privateDetails
    .getByText("Vuoi annullare questo evento personale?")
    .waitFor();
  await privateDetails
    .getByRole("button", { name: "Conferma annullamento" })
    .click();
  await privateDetails.waitFor({ state: "hidden" });
  await dayItems.getByText("Personale · Evento annullato").waitFor();
  await calendarScope.selectOption("project");
  await entry(projectTitles[0]).waitFor();
  await entry(projectTitles[1]).waitFor();
  await entry(sharedDeadlineTitles[0]).waitFor();
  await entry(sharedDeadlineTitles[1]).waitFor();
  await entry(personalTitle).waitFor({ state: "hidden" });
  await entry(privateTitle).waitFor({ state: "hidden" });
  await companyEntry.waitFor({ state: "hidden" });
  await calendarScope.selectOption(scopedProjects[0]);
  await entry(sharedDeadlineTitles[0]).waitFor();
  await entry(projectTitles[0]).waitFor();
  await entry(sharedDeadlineTitles[1]).waitFor({ state: "hidden" });
  await entry(personalTitle).waitFor({ state: "hidden" });
  await entry(projectTitles[1]).waitFor({ state: "hidden" });
  await calendarScope.selectOption("workspace");
  await entry(sharedDeadlineTitles[0]).waitFor({ state: "hidden" });
  await entry(sharedDeadlineTitles[1]).waitFor({ state: "hidden" });
  await entry(personalTitle).waitFor({ state: "hidden" });
  await entry(privateTitle).waitFor({ state: "hidden" });
  await entry(projectTitles[0]).waitFor({ state: "hidden" });
  await companyEntry.click();
  const companyDetails = page.getByRole("dialog", { name: "Dettagli evento" });
  await companyDetails.getByText(/Aziendale/).waitFor();
  await companyDetails
    .getByRole("button", { name: "Modifica invitati" })
    .click();
  const companyInvitations = companyDetails.getByRole("group", {
    name: "Invitati",
  });
  await companyInvitations
    .getByRole("checkbox", { name: /organizzatore/ })
    .waitFor();
  assert.ok(
    await companyInvitations
      .getByRole("checkbox", { name: /organizzatore/ })
      .isDisabled(),
  );
  const invitedColleague = companyInvitations.getByRole("checkbox", {
    name: companyMemberName,
    exact: true,
  });
  await companyDetails
    .getByRole("button", { name: "Verifica conflitti" })
    .click();
  await companyDetails
    .getByText(companyMemberName + " · Non condivisa", { exact: true })
    .waitFor();
  await invitedColleague.uncheck();
  const updatedAvailability = page.waitForResponse(
    (response) =>
      response.url().endsWith("/calendar/workspace/availability") &&
      response.request().method() === "POST",
  );
  await companyDetails
    .getByRole("button", { name: "Verifica conflitti" })
    .click();
  const availability = await updatedAvailability;
  assert.equal(availability.status(), 200);
  const remaining = await availability.json();
  await companyDetails
    .getByText(
      remaining.length
        ? "Disponibilità degli invitati"
        : "Nessun altro invitato da verificare.",
      { exact: true },
    )
    .waitFor();
  assert.equal(
    await companyDetails
      .getByText(companyMemberName + " · Non condivisa", { exact: true })
      .count(),
    0,
  );
  await checkAccessibility(page, "Company event invitation editing");
  await companyDetails.getByRole("button", { name: "Salva modifiche" }).click();
  await companyDetails.waitFor({ state: "hidden" });
  await companyEntry.click();
  await companyDetails
    .getByRole("button", { name: "Modifica invitati" })
    .click();
  await invitedColleague.waitFor();
  assert.equal(await invitedColleague.isChecked(), false);
  await companyDetails.getByRole("button", { name: "Chiudi" }).click();
  await page
    .getByRole("button", { name: "Disponibilità", exact: true })
    .click();
  const consent = page.getByRole("region", {
    name: "Condivisione della disponibilità",
  });
  const companyConsent = consent.getByRole("checkbox", {
    name: "Eventi aziendali",
    exact: true,
  });
  await companyConsent.waitFor();
  assert.equal(await companyConsent.isChecked(), false);
  await companyConsent.click();
  await consent
    .getByText("Disponibilità condivisa.", { exact: true })
    .waitFor();
  assert.equal(await companyConsent.isChecked(), true);
  await checkAccessibility(page, "Company availability preference");
  await companyConsent.click();
  await consent.getByText("Condivisione revocata.", { exact: true }).waitFor();
  assert.equal(await companyConsent.isChecked(), false);
  await consent.getByRole("button", { name: "Chiudi preferenze" }).click();
  await page
    .getByLabel("Cambia workspace")
    .selectOption({ label: "Studio Atlas" });
  await (await accountItem(page, "Amministrazione workspace")).click();
  await page.setViewportSize({ width: 390, height: 844 });
  const revoke = directory.getByRole("button", {
    name: "Revoca Collaboratore demo",
    exact: true,
  });
  await revoke.click();
  await directory
    .getByText(
      "Revocare definitivamente l’accesso al workspace per Collaboratore demo?",
    )
    .waitFor();
  await checkAccessibility(page, "Mobile membership revocation confirmation");
  await directory.getByRole("button", { name: "Annulla", exact: true }).click();
  const demoMemberRow = directory.getByRole("row").filter({
    has: page.getByRole("cell", { name: "Collaboratore demo", exact: true }),
  });
  await demoMemberRow
    .getByRole("cell", { name: "Attiva", exact: true })
    .waitFor();
  await revoke.click();
  await directory
    .getByRole("button", { name: "Conferma revoca", exact: true })
    .click();
  await directory.getByText("Accesso revocato.", { exact: true }).waitFor();
  await directory
    .getByRole("combobox", { name: "Stato membership" })
    .selectOption("revoked");
  await demoMemberRow
    .getByRole("cell", { name: "Revocata", exact: true })
    .waitFor();
  assert.equal(
    await directory
      .getByRole("button", { name: "Riattiva Collaboratore demo" })
      .count(),
    0,
  );
  await directory
    .getByRole("button", { name: "Registro modifiche", exact: true })
    .click();
  await membershipAudit
    .getByRole("combobox", { name: "Tipo di modifica" })
    .selectOption("revoked");
  await auditTable
    .getByRole("row", { name: /Collaboratore demo Revoca Da Studio/ })
    .waitFor();
  await directory.getByRole("button", { name: "Inviti", exact: true }).click();
  const invitations = directory.getByRole("region", {
    name: "Inviti del workspace",
  });
  const inviteEmail = "browser-invite@example.invalid";
  await invitations.getByLabel("Indirizzo email").fill(inviteEmail);
  await invitations
    .getByRole("button", { name: "Crea link di invito" })
    .click();
  const shareLink = await invitations
    .getByLabel("Link da condividere")
    .inputValue();
  assert.match(new URL(shareLink).hash, /^#[0-9a-f]{64}$/);
  const invitationStatus = invitations.getByRole("combobox", {
    name: "Stato invito",
  });
  await invitationStatus.selectOption("expired");
  await invitations.getByText("Nessun invito corrispondente.").waitFor();
  await invitations.getByText("In attesa · 1", { exact: true }).waitFor();
  await invitationStatus.selectOption("pending");
  await checkAccessibility(page, "Mobile workspace invitations");
  await invitations
    .getByRole("button", { name: "Annulla invito per " + inviteEmail })
    .click();
  await invitations.getByText("Nessun invito corrispondente.").waitFor();
  await invitationStatus.selectOption("cancelled");
  await invitations
    .getByRole("row", { name: /browser-invite@example\.invalid Annullato/ })
    .waitFor();
  await directory.getByRole("button", { name: "Chiudi" }).click();
  await page.setViewportSize({ width: 1366, height: 900 });
  {
    const activeWorkspace = page.getByLabel("Cambia workspace");
    const atlas = await activeWorkspace.inputValue();
    const lab = await activeWorkspace
      .locator("option")
      .filter({ hasText: "Laboratorio" })
      .getAttribute("value");
    assert.ok(lab && lab !== atlas);
    const labApi = origin + "/api/v1/workspaces/" + lab;
    const labOverview = await context.request.get(labApi + "/overview");
    assert.equal(labOverview.status(), 200);
    const labProject = (await labOverview.json()).projects.find(
      (entry) => entry.name === "Progetto di verifica",
    );
    assert.ok(labProject);
    const labNoteTitle = "Pagina di verifica ricerca Laboratorio";
    const labTaskTitle = "Attività di verifica ricerca Laboratorio";
    assert.equal(
      (
        await context.request.post(labApi + "/notes", {
          headers: { Origin: origin },
          data: { title: labNoteTitle, content: "" },
        })
      ).status(),
      201,
    );
    assert.equal(
      (
        await context.request.post(labApi + "/tasks", {
          headers: { Origin: origin },
          data: {
            title: labTaskTitle,
            project_id: labProject.id,
            due: "2027-06-11",
            priority: "Media",
          },
        })
      ).status(),
      201,
    );
    const workspaceSearch = page.getByRole("dialog", {
      name: "Cerca nel workspace",
    });
    const searchScope = workspaceSearch.getByLabel("Workspace di ricerca");
    const searchType = workspaceSearch.getByLabel("Tipo di risultato");
    const workspaceQuery = workspaceSearch.getByLabel("Cerca nel workspace");
    const findInLab = async (query, type) => {
      await page.getByRole("button", { name: /^Cerca nel workspace/ }).click();
      assert.equal(await searchScope.inputValue(), atlas);
      await searchType.selectOption(type);
      await workspaceQuery.fill(query);
      await workspaceSearch.getByText("Nessun risultato.").waitFor();
      await searchScope.selectOption(lab);
      const result = workspaceSearch.getByRole("button", {
        name: new RegExp("^" + query),
      });
      await result.waitFor();
      assert.equal(await workspaceQuery.inputValue(), query);
      assert.equal(await searchType.inputValue(), type);
      assert.equal(new URL(page.url()).searchParams.get("w"), atlas);
      return result;
    };
    const labProjectResult = await findInLab(
      "Progetto di verifica",
      "projects",
    );
    await searchScope.selectOption(atlas);
    await labProjectResult.waitFor({ state: "hidden" });
    await workspaceSearch.getByText("Nessun risultato.").waitFor();
    await searchScope.selectOption(lab);
    await labProjectResult.waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await checkAccessibility(page, "Mobile workspace search scope");
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await labProjectResult.press("Enter");
    await projectDetails.getByText("QA-2027", { exact: true }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("w"), lab);
    await projectDetails.getByRole("button", { name: "Chiudi" }).click();
    await page.setViewportSize({ width: 1366, height: 900 });
    await activeWorkspace.selectOption(atlas);
    await (await findInLab(labTaskTitle, "tasks")).click();
    const scopedTaskEditor = page.getByRole("dialog", {
      name: "Modifica attività",
    });
    const scopedTaskTitle = scopedTaskEditor.getByLabel("Titolo attività");
    await scopedTaskTitle.waitFor();
    assert.equal(await scopedTaskTitle.inputValue(), labTaskTitle);
    assert.equal(new URL(page.url()).searchParams.get("w"), lab);
    await scopedTaskEditor.getByRole("button", { name: "Chiudi" }).click();
    await activeWorkspace.selectOption(atlas);
    await (await findInLab(labNoteTitle, "notes")).click();
    const scopedNoteTitle = noteEditor.getByLabel("Titolo pagina");
    await scopedNoteTitle.waitFor();
    assert.equal(await scopedNoteTitle.inputValue(), labNoteTitle);
    assert.equal(new URL(page.url()).searchParams.get("w"), lab);
    await noteEditor.getByRole("button", { name: "Chiudi" }).click();
    await activeWorkspace.selectOption(atlas);
  }
  await (await accountItem(page, /Profilo personale/)).click();
  const preferences = page.getByRole("dialog", { name: "Profilo personale" });
  await preferences
    .getByLabel("Inviti e aggiornamenti del calendario")
    .setChecked(false);
  await preferences
    .getByLabel("Avvisi sulle assegnazioni delle attività")
    .setChecked(false);
  await preferences
    .getByRole("group", { name: "Lingua del profilo" })
    .getByRole("radio", { name: "English" })
    .check();
  await preferences
    .getByRole("radiogroup", { name: "Colore dell’avatar" })
    .getByRole("radio", { name: "Verde acqua" })
    .check();
  await preferences.getByRole("button", { name: "Salva profilo" }).click();
  await preferences.waitFor({ state: "hidden" });
  await page.reload();
  const personalProfile = await accountItem(page, /Personal profile/);
  await personalProfile.click();
  const english = page.getByRole("dialog", { name: "Personal profile" });
  assert.equal(
    await english.getByLabel("Calendar invitations and updates").isChecked(),
    false,
  );
  assert.equal(
    await english.getByLabel("Task assignment notices").isChecked(),
    false,
  );
  assert.equal(
    await english
      .getByRole("radiogroup", { name: "Avatar colour" })
      .getByRole("radio", { name: "Teal" })
      .isChecked(),
    true,
  );
  assert.equal(
    await english
      .getByRole("group", { name: "Profile language" })
      .getByRole("radio", { name: "English" })
      .isChecked(),
    true,
  );
  const inviteEntry = await browser.newPage();
  try {
    await inviteEntry.goto(shareLink);
    await inviteEntry
      .getByRole("button", { name: "Accedi per accettare" })
      .waitFor();
    await inviteEntry
      .getByText(/segui prima le istruzioni ricevute dal servizio di accesso/)
      .waitFor();
    assert.equal(new URL(inviteEntry.url()).hash, "");
  } finally {
    await inviteEntry.close();
  }
  await page.keyboard.press("Escape");
  await (await accountItem(page, "Esci", { exact: true })).click();
  await page.getByRole("heading", { name: "Accedi a Forma" }).waitFor();
  assert.equal(
    (await context.request.get(origin + "/api/v1/me")).status(),
    401,
  );
  await page.reload();
  await page.getByRole("heading", { name: "Accedi a Forma" }).waitFor();
  await verifyPlatformWorkspaceBrowser(browser, origin, checkAccessibility);
  await verifyExpenseClaimsBrowser(browser, origin, checkAccessibility);
  await verifyMemberOffboardingBrowser(browser, origin, checkAccessibility);
} finally {
  try {
    await browser?.close();
  } finally {
    if (firefoxData) await rm(firefoxData, { recursive: true, force: true });
  }
}
console.log(
  "PASS dashboard, task workflow and links, note and file workflows, calendar and RSVP, unified notifications, workspace switching, offboarding, responsive layout and accessibility.",
);
