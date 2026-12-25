import assert from "node:assert/strict";
import { accountItem } from "./account-menu.mjs";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";

export async function verifyMemberOffboardingBrowser(
  browser,
  origin,
  checkAccessibility,
) {
  const context = await browser.newContext({
    viewport: { width: 1366, height: 900 },
    colorScheme: "dark",
  });
  const governance = await browser.newContext({
    viewport: { width: 390, height: 844 },
    colorScheme: "dark",
  });
  const page = await context.newPage();
  const keys = JSON.parse(await readFile(".local/database.json", "utf8"));
  const owner = new pg.Client({
    host: "127.0.0.1",
    port: Number(process.env.PGPORT || 55431),
    user: "local_owner",
    password: keys.admin,
    database: "postgres",
  });

  try {
    await page.goto(origin + "/precedente");
    await page
      .getByRole("heading", { name: "Panoramica", exact: true })
      .waitFor();
    const profile = await (
      await context.request.get(origin + "/api/v1/me")
    ).json();
    const workspace = profile.workspaces.find(
      ({ name }) => name === "Studio Atlas",
    ).id;
    const independent = profile.workspaces.find(
      ({ name }) => name === "Laboratorio",
    ).id;
    const actor = profile.account_id;
    const base = `${origin}/api/v1/workspaces/${workspace}/admin/members`;
    const directory = page.getByRole("dialog", {
      name: "Amministrazione workspace",
    });
    const row = directory.getByRole("row").filter({
      has: page.getByRole("cell", {
        name: "Collaboratore demo",
        exact: true,
      }),
    });
    const trigger = row.getByRole("button", {
      name: "Passaggio di consegne per Collaboratore demo",
      exact: true,
    });
    const openDirectory = async () =>
      (await accountItem(page, "Amministrazione workspace")).click();
    await openDirectory();
    await row
      .getByRole("button", { name: "Revoca Collaboratore demo", exact: true })
      .waitFor();
    assert.equal(await trigger.count(), 0);
    const { members } = await (await context.request.get(base)).json();
    const departing = members.find(
      ({ name }) => name === "Collaboratore demo",
    ).id;

    await owner.connect();
    const successor = randomUUID();
    const unsuitable = randomUUID();
    const project = randomUUID();
    const task = randomUUID();
    const privateTask = randomUUID();
    const session = (await context.cookies()).find(
      ({ name }) => name === "forma_session",
    );
    assert.ok(session);
    const digest = createHash("sha256").update(session.value).digest("hex");
    await owner.query(
      `INSERT INTO identities(id,issuer,subject,name) VALUES
        ($1,'local-development',$1::uuid::text,'Destinatario sintetico'),
        ($2,'local-development',$2::uuid::text,'Membro senza accesso al progetto')`,
      [successor, unsuitable],
    );
    await owner.query(
      "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2),($1,$3),($4,$5)",
      [workspace, successor, unsuitable, independent, departing],
    );
    await owner.query(
      "INSERT INTO projects(workspace_id,id,lead_id,name,category,color) VALUES($1,$2,$3,'Progetto di passaggio sintetico','Operativo','blue')",
      [workspace, project, departing],
    );
    await owner.query(
      "INSERT INTO project_members(workspace_id,project_id,user_id) VALUES($1,$2,$3),($1,$2,$4) ON CONFLICT DO NOTHING",
      [workspace, project, departing, successor],
    );
    await owner.query(
      `INSERT INTO tasks(workspace_id,id,owner_id,project_id,title,due,priority,shared,assignee_id) VALUES
        ($1,$2,$3,$4,'Attività aziendale sintetica',current_date+1,'Media',true,$3),
        ($1,$5,$3,$4,'Attività personale sintetica',current_date+1,'Media',false,NULL)`,
      [workspace, task, departing, project, privateTask],
    );
    const ownerPage = await governance.newPage();
    await ownerPage.goto(origin + "/precedente");
    await ownerPage
      .getByRole("heading", { name: "Panoramica", exact: true })
      .waitFor();
    const ownerProfile = await (
      await governance.request.get(origin + "/api/v1/me")
    ).json();
    await owner.query("SELECT bootstrap_platform_owner($1)", [
      ownerProfile.account_id,
    ]);
    const holding = randomUUID();
    await owner.query(
      "INSERT INTO holdings(id,name,lifecycle) VALUES($1,'Holding report sintetico','active')",
      [holding],
    );
    await owner.query(
      "INSERT INTO platform_holding_operators(holding_id,operator_id,expires_at) VALUES($1,$2,now()+interval '10 minutes')",
      [holding, ownerProfile.account_id],
    );
    await ownerPage.goto(origin + "/gestione-holding");
    const reportName = "Allocazioni di Holding report sintetico";
    await ownerPage.getByRole("button", { name: reportName }).click();
    const allocationReport = ownerPage.getByRole("region", {
      name: reportName,
    });
    await allocationReport
      .getByRole("button", { name: "Carica report" })
      .click();
    await allocationReport
      .getByText("Minuti pianificati sulle allocazioni nel periodo")
      .waitFor();
    await checkAccessibility(ownerPage, "Mobile holding resource report");
    assert.equal(
      await ownerPage.evaluate(() => document.documentElement.scrollWidth),
      390,
    );
    const allocationDownload = ownerPage.waitForEvent("download");
    await allocationReport
      .getByRole("button", { name: "Scarica JSON" })
      .click();
    const exported = JSON.parse(
      await readFile(await (await allocationDownload).path(), "utf8"),
    );
    assert.equal(exported.holding_id, holding);
    assert.equal(exported.planned_minutes, "0");
    await owner.query(
      "INSERT INTO platform_workspace_operators(workspace_id,operator_id,expires_at) VALUES($1,$2,now()+interval '10 minutes')",
      [workspace, ownerProfile.account_id],
    );
    await ownerPage.goto(origin + "/gestione-workspace");
    const configure = ownerPage.getByRole("button", {
      name: "Configura Studio Atlas",
    });
    await configure.click();
    const seats = ownerPage.getByRole("form", { name: "Limite utenti" });
    const capacity = seats.getByLabel("Numero massimo di utenti");
    await capacity.fill("99");
    await seats.getByRole("button", { name: "Salva limite" }).click();
    await seats.getByText("Limite utenti aggiornato.").waitFor();
    await checkAccessibility(ownerPage, "Mobile workspace member capacity");
    const appearance = ownerPage
      .locator("details")
      .filter({ hasText: "Aspetto del workspace" });
    await appearance
      .getByText("Aspetto del workspace", { exact: true })
      .press("Enter");
    await appearance.getByLabel("Monogramma").fill("ATX");
    await appearance.getByLabel("Colore", { exact: true }).selectOption("teal");
    await appearance.getByRole("button", { name: "Salva aspetto" }).click();
    await appearance.getByText("Aspetto del workspace aggiornato.").waitFor();
    await checkAccessibility(ownerPage, "Mobile workspace appearance editor");
    const branded = await context.newPage();
    try {
      await branded.emulateMedia({ colorScheme: "light" });
      await branded.goto(origin + "/precedente?w=" + workspace);
      const shell = branded.locator('.shell[data-workspace-accent="teal"]');
      await shell.waitFor();
      assert.equal(await shell.locator(".workspace-avatar").innerText(), "ATX");
      assert.equal(
        await branded.locator("html").getAttribute("data-theme"),
        "light",
      );
      await checkAccessibility(branded, "Workspace palette in light theme");
      const previousTheme = await branded.evaluate(() =>
        localStorage.getItem("theme"),
      );
      await branded.evaluate(() => localStorage.setItem("theme", "dark"));
      await branded.reload();
      await shell.waitFor();
      assert.equal(
        await branded.locator("html").getAttribute("data-theme"),
        "dark",
      );
      await checkAccessibility(branded, "Workspace palette in dark theme");
      if (process.env.TEST_ATTACHMENTS === "1") {
        const logoEditor = appearance.getByRole("form", {
          name: "Logo del workspace",
        });
        await logoEditor.getByLabel("File PNG").setInputFiles({
          name: "logo-sintetico.png",
          mimeType: "image/png",
          buffer: Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC",
            "base64",
          ),
        });
        await logoEditor.getByRole("button", { name: "Carica logo" }).click();
        await logoEditor
          .getByText("Logo del workspace aggiornato.", { exact: true })
          .waitFor();
        await branded.reload();
        const image = shell.locator(".workspace-avatar img");
        await image.waitFor();
        assert.equal(
          await image.evaluate((img) =>
            img.decode().then(() => img.naturalWidth),
          ),
          1,
        );
        await logoEditor.getByRole("button", { name: "Rimuovi logo" }).click();
        await logoEditor.getByText("Logo rimosso.", { exact: true }).waitFor();
        await branded.reload();
        await shell
          .locator(".workspace-avatar")
          .getByText("ATX", { exact: true })
          .waitFor();
      }
      await branded.evaluate((theme) => {
        if (theme === null) localStorage.removeItem("theme");
        else localStorage.setItem("theme", theme);
      }, previousTheme);
    } finally {
      await branded.close();
    }
    const credentialsPanel = ownerPage
      .locator("details")
      .filter({ hasText: "Credenziali di servizio" });
    await credentialsPanel
      .getByText("Credenziali di servizio", { exact: true })
      .press("Enter");
    await credentialsPanel
      .getByLabel("Nome", { exact: true })
      .fill("Processo sintetico");
    await credentialsPanel
      .getByRole("button", { name: "Crea credenziale" })
      .click();
    await credentialsPanel
      .getByText("Credenziale creata.", { exact: true })
      .waitFor();
    const serviceToken = await credentialsPanel
      .getByLabel("Token", { exact: true })
      .inputValue();
    const serviceRoute = `${origin}/api/v1/service/workspaces/${workspace}/status`;
    const serviceHeaders = { Authorization: "Bearer " + serviceToken };
    assert.equal(
      (
        await governance.request.get(serviceRoute, { headers: serviceHeaders })
      ).status(),
      200,
    );
    await checkAccessibility(ownerPage, "Mobile service credentials");
    await credentialsPanel
      .getByRole("button", { name: "Revoca", exact: true })
      .click();
    await credentialsPanel
      .getByText("Credenziale revocata.", { exact: true })
      .waitFor();
    assert.equal(
      (
        await governance.request.get(serviceRoute, { headers: serviceHeaders })
      ).status(),
      401,
    );
    await ownerPage.reload();
    await configure.click();
    await seats.getByText(/^Posti occupati/).waitFor();
    assert.equal(await capacity.inputValue(), "99");
    await capacity.clear();
    await seats.getByRole("button", { name: "Salva limite" }).click();
    await seats.getByText("Limite utenti aggiornato.").waitFor();
    await owner.query(
      "INSERT INTO platform_workspace_provisioners(operator_id,expires_at) VALUES($1,now()+interval '10 minutes')",
      [ownerProfile.account_id],
    );
    await ownerPage.reload();
    const clone = ownerPage.getByRole("button", {
      name: "Duplica configurazione di Studio Atlas",
    });
    await clone.click();
    const configuration = ownerPage.getByRole("group", {
      name: "Duplica configurazione di Studio Atlas",
    });
    await configuration
      .getByRole("checkbox", { name: "Moduli", exact: true })
      .uncheck();
    await configuration
      .getByRole("checkbox", { name: "Quota e conservazione file" })
      .uncheck();
    await configuration
      .getByText("Salva come modello", { exact: true })
      .click();
    await configuration
      .getByLabel("Nome del modello")
      .fill("Modello struttura sintetica");
    await configuration
      .getByRole("button", { name: "Salva modello", exact: true })
      .click();
    await configuration.getByText("Modello salvato.").waitFor();
    const selected = configuration.getByRole("combobox", {
      name: "Modello di workspace",
    });
    const saved = selected.getByRole("option", {
      name: "Modello struttura sintetica",
    });
    const templateId = await saved.getAttribute("value");
    assert.equal(await selected.inputValue(), templateId);
    await checkAccessibility(
      ownerPage,
      "Mobile workspace configuration template",
    );
    await configuration
      .getByLabel("Nome del nuovo workspace")
      .fill("Bozza da modello sintetico");
    await configuration
      .getByRole("button", { name: "Crea copia in bozza" })
      .click();
    await ownerPage
      .getByText("Configurazione duplicata in un nuovo workspace in bozza.")
      .waitFor();
    await clone.click();
    await selected.selectOption(templateId);
    await configuration
      .getByRole("button", { name: "Archivia modello" })
      .click();
    await configuration.getByText("Modello archiviato.").waitFor();
    await ownerPage.goto(origin + "/ruoli-piattaforma");
    const delegation = ownerPage.getByRole("region", {
      name: "Delega di offboarding",
    });
    await delegation
      .getByLabel("ID workspace", { exact: true })
      .fill(workspace);
    await delegation.getByLabel("ID account delegato").fill(actor);
    await delegation.getByLabel("ID membro in uscita").fill(departing);
    await delegation.getByRole("button", { name: "Verifica delega" }).click();
    const expiry = new Date(Date.now() + 3600000).toISOString().slice(0, 16);
    await delegation.getByLabel("Scadenza (UTC)").fill(expiry);
    await checkAccessibility(ownerPage, "Mobile owner offboarding delegation");
    assert.ok(
      await delegation.evaluate(
        (region) => region.scrollWidth <= region.clientWidth,
      ),
    );
    await delegation
      .getByRole("button", { name: "Salva delega di offboarding" })
      .click();
    await delegation.getByText("Delega di offboarding salvata.").waitFor();
    await owner.query(
      "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE digest=$1",
      [digest],
    );

    await page.reload();
    await openDirectory();
    await page.setViewportSize({ width: 390, height: 844 });
    await trigger.press("Enter");
    const handoff = directory.getByRole("group", {
      name: "Passaggio di consegne per Collaboratore demo",
    });
    await handoff.locator("legend:focus").waitFor();
    await handoff
      .getByRole("button", { name: "Conferma accesso", exact: true })
      .click();
    const counts = handoff.locator(
      'dl[aria-label="Risorse aziendali da trasferire"]',
    );
    await counts.getByText("Attività condivise", { exact: true }).waitFor();
    assert.deepEqual(await counts.locator("dd").allTextContents(), [
      "1",
      "1",
      "0",
      "0",
    ]);
    const cancel = handoff.getByRole("button", {
      name: "Annulla passaggio di consegne",
    });
    await cancel.press("Enter");
    await trigger.and(directory.locator(":focus")).waitFor();
    await trigger.press("Enter");

    const selector = handoff.getByRole("combobox", {
      name: "Destinatario delle risorse",
    });
    await selector.selectOption(unsuitable);
    await handoff
      .getByText(
        "Il destinatario deve appartenere a tutti i progetti coinvolti.",
      )
      .waitFor();
    const confirm = handoff.getByRole("button", {
      name: "Conferma revoca e trasferimento",
    });
    assert.equal(await confirm.isDisabled(), true);
    await handoff
      .getByRole("searchbox", { name: "Cerca destinatario" })
      .fill("Destinatario sintetico");
    await handoff
      .getByRole("button", { name: "Cerca", exact: true })
      .press("Enter");
    await selector
      .getByRole("option", { name: /^Destinatario sintetico/ })
      .waitFor({ state: "attached" });
    await selector.selectOption(successor);
    await handoff.getByText(successor, { exact: true }).waitFor();
    assert.equal(await confirm.isEnabled(), true);
    await checkAccessibility(page, "Mobile company handover confirmation");
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth),
      390,
    );
    await confirm.press("Enter");
    await directory
      .getByRole("status")
      .filter({
        hasText: "Passaggio di consegne completato. Accesso revocato.",
      })
      .waitFor();
    await row.getByRole("cell", { name: "Revocata", exact: true }).waitFor();
    assert.equal(await trigger.count(), 0);

    await directory
      .getByRole("button", { name: "Registro modifiche", exact: true })
      .click();
    await directory
      .getByText("Passaggio di consegne · Progetti 1 · Attività 1", {
        exact: true,
      })
      .waitFor();

    const {
      rows: [result],
    } = await owner.query(
      `SELECT
        (SELECT lead_id FROM projects WHERE workspace_id=$1 AND id=$2) AS lead,
        (SELECT assignee_id FROM tasks WHERE workspace_id=$1 AND id=$3) AS assignee,
        (SELECT owner_id FROM tasks WHERE workspace_id=$1 AND id=$3) AS author,
        (SELECT owner_id FROM tasks WHERE workspace_id=$1 AND id=$4) AS private_owner,
        (SELECT active FROM memberships WHERE workspace_id=$5 AND user_id=$6) AS independent`,
      [workspace, project, task, privateTask, independent, departing],
    );
    assert.deepEqual(result, {
      lead: successor,
      assignee: successor,
      author: departing,
      private_owner: departing,
      independent: true,
    });
    const revoke = delegation.getByRole("button", {
      name: "Revoca delega",
      exact: true,
    });
    await revoke.press("Enter");
    const confirmation = delegation.getByRole("group", {
      name: "Revocare la delega di offboarding per questo membro?",
    });
    await confirmation
      .getByRole("button", { name: "Annulla" })
      .and(confirmation.locator(":focus"))
      .waitFor();
    await confirmation
      .getByRole("button", { name: "Conferma revoca delega" })
      .click();
    await delegation.getByText("Delega di offboarding revocata.").waitFor();
    const governanceAudit = ownerPage.getByRole("region", {
      name: "Registro di governance",
    });
    await governanceAudit
      .getByRole("button", { name: "Apri registro" })
      .click();
    const delegationEvent = governanceAudit.getByRole("listitem").filter({
      hasText: "Delega di offboarding revocata",
    });
    await delegationEvent
      .getByText("Membro in uscita · " + departing)
      .waitFor();
  } finally {
    await owner.end();
    await Promise.all([context.close(), governance.close()]);
  }
}
