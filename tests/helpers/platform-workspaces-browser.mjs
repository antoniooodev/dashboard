import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { accountItem } from "./account-menu.mjs";

export async function verifyPlatformWorkspaceBrowser(
  browser,
  origin,
  checkAccessibility,
) {
  const context = await browser.newContext({
    viewport: { width: 1366, height: 900 },
    colorScheme: "light",
  });
  const page = await context.newPage();
  async function sessionDigest() {
    const cookie = (await context.cookies()).find(
      ({ name }) => name === "forma_session",
    );
    assert.ok(cookie);
    return createHash("sha256").update(cookie.value).digest("hex");
  }
  try {
    await page.goto(origin + "/precedente");
    await page.getByRole("heading", { name: "Panoramica" }).waitFor();
    const openPlatformEntry = (name) =>
      accountItem(page, name, { role: "link", exact: true });
    await openPlatformEntry("Gestione workspace");
    const entry = page.getByRole("link", {
      name: "Gestione workspace",
      exact: true,
    });
    assert.equal(await entry.count(), 0);
    const holdingEntry = page.getByRole("link", {
      name: "Gestione holding",
      exact: true,
    });
    assert.equal(await holdingEntry.count(), 0);
    const auditEntry = page.getByRole("link", {
      name: "Audit piattaforma",
      exact: true,
    });
    assert.equal(await auditEntry.count(), 0);
    const recoveryEntry = page.getByRole("link", {
      name: "Backup e ripristino",
      exact: true,
    });
    assert.equal(await recoveryEntry.count(), 0);
    await page.keyboard.press("Escape");
    const digest = await sessionDigest();
    const keys = JSON.parse(await readFile(".local/database.json", "utf8"));
    const owner = new pg.Client({
      host: "127.0.0.1",
      port: Number(process.env.PGPORT || 55431),
      user: "local_owner",
      password: keys.admin,
      database: "postgres",
    });
    await owner.connect();
    try {
      const granted = await owner.query(
        "INSERT INTO platform_workspace_provisioners(operator_id,expires_at) SELECT user_id,now()+interval '10 minutes' FROM sessions WHERE digest=$1",
        [digest],
      );
      assert.equal(granted.rowCount, 1);
      const holdingGrant = await owner.query(
        "INSERT INTO platform_holding_provisioners(operator_id,expires_at) SELECT user_id,now()+interval '10 minutes' FROM sessions WHERE digest=$1",
        [digest],
      );
      assert.equal(holdingGrant.rowCount, 1);
      await owner.query(
        "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE digest=$1",
        [digest],
      );
    } finally {
      await owner.end();
    }
    await page.reload();
    await openPlatformEntry("Gestione workspace");
    await entry.press("Enter");
    await page.getByRole("heading", { name: "Gestione workspace" }).waitFor();
    await page
      .getByRole("button", { name: "Conferma accesso", exact: true })
      .click();
    const create = page.getByRole("region", { name: "Nuovo workspace" });
    await create
      .getByLabel("Nome del nuovo workspace")
      .fill("Workspace operativo sintetico");
    await create.getByRole("button", { name: "Crea bozza" }).click();
    await page
      .getByRole("status")
      .filter({ hasText: "Workspace creato in bozza." })
      .waitFor();
    const row = page
      .getByRole("listitem")
      .filter({ hasText: "Workspace operativo sintetico" });
    await row.getByText("Bozza", { exact: true }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    const configure = row.getByRole("button", {
      name: "Configura Workspace operativo sintetico",
    });
    await configure.press("Enter");
    const editor = page.getByRole("group", {
      name: "Configura Workspace operativo sintetico",
    });
    assert.equal(
      await editor
        .getByLabel("Nome del workspace")
        .evaluate((element) => document.activeElement === element),
      true,
    );
    await editor.getByLabel("Stato").selectOption("active");
    await checkAccessibility(page, "Mobile platform workspace lifecycle");
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth),
      390,
    );
    await editor.getByRole("button", { name: "Salva modifica" }).click();
    await row.getByText("Attivo", { exact: true }).waitFor();
    await configure.press("Enter");
    await editor.getByLabel("Stato").selectOption("suspended");
    await editor.getByText(/I dati saranno conservati/).waitFor();
    await editor.getByRole("button", { name: "Salva modifica" }).click();
    await row.getByText("Sospeso", { exact: true }).waitFor();
    await page.evaluate(() => {
      localStorage.setItem("theme", "dark");
    });
    await page.reload();
    await row.getByText("Sospeso", { exact: true }).waitFor();
    await checkAccessibility(page, "Dark platform workspace lifecycle");
    await page.getByRole("link", { name: "Torna a Forma" }).click();
    await page.setViewportSize({ width: 1366, height: 900 });
    await (await openPlatformEntry("Gestione holding")).click();
    const newHolding = page.getByRole("region", { name: "Nuova holding" });
    await newHolding
      .getByLabel("Nome della nuova holding")
      .fill("Holding operativa sintetica");
    await newHolding.getByRole("button", { name: "Crea bozza" }).click();
    const holdingRow = page
      .getByRole("listitem")
      .filter({ hasText: "Holding operativa sintetica" });
    await holdingRow.getByText("Bozza", { exact: true }).waitFor();
    await holdingRow
      .getByRole("button", { name: "Configura Holding operativa sintetica" })
      .click();
    const holdingEditor = page.getByRole("group", {
      name: "Configura Holding operativa sintetica",
    });
    await holdingEditor.getByLabel("Stato").selectOption("active");
    await checkAccessibility(page, "Dark holding lifecycle");
    await holdingEditor.getByRole("button", { name: "Salva modifica" }).click();
    await holdingRow.getByText("Attiva", { exact: true }).waitFor();
    await page.goto(origin + "/gestione-workspace");
    await page.setViewportSize({ width: 390, height: 844 });
    const assignment = row.getByRole("button", {
      name: "Holding di Workspace operativo sintetico",
    });
    await assignment.press("Enter");
    const holdingLink = page.getByRole("group", {
      name: "Holding di Workspace operativo sintetico",
    });
    const choices = holdingLink.getByLabel("Holding associata");
    await choices.selectOption({ label: "Holding operativa sintetica" });
    await checkAccessibility(page, "Mobile workspace holding selection");
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth),
      390,
    );
    await holdingLink
      .getByRole("button", { name: "Salva collegamento" })
      .click();
    await holdingLink.getByText("Collegamento aggiornato.").waitFor();
    await row.getByText("Sospeso", { exact: true }).waitFor();
    await holdingLink.getByRole("button", { name: "Chiudi" }).press("Enter");
    await holdingLink.waitFor({ state: "hidden" });
    await assignment.press("Enter");
    assert.equal(
      await choices.evaluate((element) => element.selectedOptions[0]?.label),
      "Holding operativa sintetica",
    );
    await choices.selectOption("");
    await holdingLink
      .getByRole("button", { name: "Salva collegamento" })
      .click();
    await holdingLink.getByText("Collegamento aggiornato.").waitFor();
    const sessionInfo = await context.request.get(origin + "/api/v1/me");
    const profile = await sessionInfo.json();
    assert.ok(
      profile.workspaces.every(
        ({ name }) => name !== "Workspace operativo sintetico",
      ),
    );
    assert.equal(profile.can_read_platform_audit, undefined);
    const readerProvisioner = new pg.Client({
      host: "127.0.0.1",
      port: Number(process.env.PGPORT || 55431),
      user: "local_owner",
      password: keys.admin,
      database: "postgres",
    });
    await readerProvisioner.connect();
    try {
      const currentDigest = await sessionDigest();
      const workspaceGrant = await readerProvisioner.query(
        `INSERT INTO platform_workspace_audit_readers(workspace_id,reader_id,expires_at)
         SELECT w.id,s.user_id,now()+interval '10 minutes'
         FROM sessions s JOIN platform_workspace_operators p ON p.operator_id=s.user_id
         JOIN workspaces w ON w.id=p.workspace_id
         WHERE s.digest=$1 AND w.name=$2 RETURNING workspace_id,reader_id`,
        [currentDigest, "Workspace operativo sintetico"],
      );
      assert.equal(workspaceGrant.rowCount, 1);
      await readerProvisioner.query(
        "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE digest=$1",
        [currentDigest],
      );
      await page.setViewportSize({ width: 1366, height: 900 });
      await page.getByRole("link", { name: "Torna a Forma" }).click();
      await (await openPlatformEntry("Audit piattaforma")).click();
      await page
        .getByRole("button", { name: "Conferma accesso", exact: true })
        .click();
      const openAudit = page.getByRole("button", {
        name: "Apri registro di Workspace operativo sintetico",
      });
      await openAudit.press("Enter");
      const auditHeading = page.getByRole("heading", {
        name: "Workspace · Workspace operativo sintetico",
      });
      await auditHeading.waitFor();
      assert.equal(
        await auditHeading.evaluate(
          (element) => element === document.activeElement,
        ),
        true,
      );
      await page.getByText("Sospensione", { exact: true }).waitFor();
      await page
        .getByText("Rimozione del collegamento", { exact: true })
        .waitFor();
      assert.equal(await page.getByText(/Identità riservata/).count(), 2);
      for (const width of [1440, 1024, 768, 390]) {
        await page.setViewportSize({ width, height: 844 });
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth),
          width,
        );
      }
      await checkAccessibility(page, "Dark mobile platform audit");
      await page.evaluate(() => localStorage.setItem("theme", "light"));
      await page.reload();
      await openAudit.click();
      await auditHeading.waitFor();
      await page.setViewportSize({ width: 1440, height: 900 });
      await checkAccessibility(page, "Light desktop platform audit");
      const holdingGrant = await readerProvisioner.query(
        `INSERT INTO platform_holding_audit_readers(holding_id,reader_id,expires_at)
         SELECT h.id,s.user_id,now()+interval '10 minutes'
         FROM sessions s JOIN platform_holding_operators p ON p.operator_id=s.user_id
         JOIN holdings h ON h.id=p.holding_id
         WHERE s.digest=$1 AND h.name=$2 RETURNING holding_id`,
        [await sessionDigest(), "Holding operativa sintetica"],
      );
      assert.equal(holdingGrant.rowCount, 1);
      await page
        .getByRole("button", { name: "Tutti gli ambiti" })
        .press("Enter");
      const scopes = page.getByRole("heading", { name: "Ambiti assegnati" });
      await scopes.waitFor();
      assert.equal(
        await scopes.evaluate((element) => element === document.activeElement),
        true,
      );
      await page
        .getByRole("button", {
          name: "Apri registro di Holding operativa sintetica",
        })
        .click();
      await page.getByText("Attivazione", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Tutti gli ambiti" }).click();
      await openAudit.click();
      await page
        .getByText(
          "Holding di destinazione · " + holdingGrant.rows[0].holding_id,
        )
        .waitFor();
      await page.getByRole("link", { name: "Torna a Forma" }).click();
      await page.getByRole("heading", { name: "Panoramica" }).waitFor();
      await openPlatformEntry("Backup e ripristino");
      assert.equal(await recoveryEntry.count(), 0);
      await page.keyboard.press("Escape");
      const { workspace_id, reader_id } = workspaceGrant.rows[0];
      await readerProvisioner.query(
        "INSERT INTO platform_recovery_readers(workspace_id,reader_id,expires_at) VALUES($1,$2,now()+interval '10 minutes')",
        [workspace_id, reader_id],
      );
      await readerProvisioner.query(
        `INSERT INTO platform_recovery_events(workspace_id,id,reporter_role,kind,outcome,occurred_at,backup_point_at,objects_checked)
         VALUES ($1,gen_random_uuid(),'local_recovery_fixture','backup_finished','passed',now()-interval '2 minutes',now()-interval '3 minutes',NULL),
                ($1,gen_random_uuid(),'local_recovery_fixture','backup_finished','failed',now()-interval '1 minute',NULL,NULL),
                ($1,gen_random_uuid(),'local_recovery_fixture','restore_preflight','passed',now(),now()-interval '3 minutes',true)`,
        [workspace_id],
      );
      await page.reload();
      await (await openPlatformEntry("Backup e ripristino")).click();
      await page
        .getByRole("heading", { name: "Backup e ripristino" })
        .waitFor();
      const status = page.getByRole("listitem").filter({
        has: page.getByRole("heading", {
          name: "Workspace operativo sintetico",
        }),
      });
      await status.getByText("Fallito", { exact: true }).waitFor();
      await status.getByText("Superata", { exact: true }).waitFor();
      await status.getByText("Database e allegati", { exact: true }).waitFor();
      assert.equal(
        await status.getByText(/Ultimo punto di recupero/).count(),
        1,
      );
      await checkAccessibility(page, "Light desktop platform recovery");
      await page.evaluate(() => localStorage.setItem("theme", "dark"));
      await page.reload();
      await status.getByText("Fallito", { exact: true }).waitFor();
      for (const width of [1440, 1024, 768, 390]) {
        await page.setViewportSize({ width, height: 844 });
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth),
          width,
        );
      }
      await checkAccessibility(page, "Dark mobile platform recovery");
    } finally {
      await readerProvisioner.end();
    }
    const visitor = await browser.newContext();
    try {
      await visitor.request.post(origin + "/api/v1/auth/local", {
        headers: { Origin: origin },
      });
      const denied = await visitor.newPage();
      await denied.goto(origin + "/gestione-workspace");
      await denied
        .getByRole("alert")
        .filter({
          hasText: "La gestione dei workspace richiede una delega attiva.",
        })
        .waitFor();
      assert.equal(
        await denied
          .getByText("Workspace operativo sintetico", { exact: true })
          .count(),
        0,
      );
      await denied.goto(origin + "/gestione-holding");
      await denied
        .getByRole("alert")
        .filter({
          hasText: "La gestione delle holding richiede una delega attiva.",
        })
        .waitFor();
      await denied.goto(origin + "/audit-piattaforma");
      await denied
        .getByRole("alert")
        .filter({
          hasText: "La lettura del registro richiede una delega attiva.",
        })
        .waitFor();
      await denied.goto(origin + "/backup-e-ripristino");
      await denied
        .getByRole("alert")
        .filter({ hasText: "La consultazione richiede una delega attiva." })
        .waitFor();
    } finally {
      await visitor.close();
    }
  } finally {
    await context.close();
  }
}
