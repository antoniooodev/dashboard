// Checks the platform console with an owner, a Super Admin and a reviewer.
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

try {
  const lead = await signIn();
  const ada = await signIn();
  const bea = await signIn();
  const { workspaces } = await lead.call("GET", "me");
  const [workspace, second] = ["Studio Atlas", "Laboratorio"].map(
    (wanted) => workspaces.find(({ name }) => name === wanted).id,
  );
  for (const [person, name] of [
    [lead, "Lia Sintetica"],
    [ada, "Ada Sintetica"],
    [bea, "Bea Sintetica"],
  ])
    await owner.query("UPDATE identities SET name=$2 WHERE id=$1", [
      person.id,
      name,
    ]);
  // Names differ between runs, because the console lists every workspace.
  const run = workspace.slice(0, 8);
  const atlante = "Studio Atlante " + run;
  await owner.query("UPDATE workspaces SET name=$2 WHERE id=$1", [
    second,
    "Laboratorio " + run,
  ]);
  for (const { id } of [ada, bea])
    await owner.query(
      "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
      [workspace, id],
    );
  // The platform has one owner, who may come from an earlier run.
  const { rowCount: seated } = await owner.query(
    "UPDATE platform_owner_seat SET owner_id=$1,nominee_id=NULL,offer_expires_at=NULL WHERE owner_id IS NOT NULL",
    [lead.id],
  );
  if (!seated)
    await owner.query("SELECT bootstrap_platform_owner($1)", [lead.id]);
  const grant = (table, scope) =>
    owner.query(
      `INSERT INTO ${table}(${Object.keys(scope)},expires_at) VALUES(${Object.keys(scope).map((_, index) => "$" + (index + 1))},now()+interval '1 day')`,
      Object.values(scope),
    );
  await grant("platform_workspace_operators", {
    workspace_id: workspace,
    operator_id: lead.id,
  });
  await grant("platform_workspace_provisioners", { operator_id: lead.id });
  await grant("platform_holding_provisioners", { operator_id: lead.id });
  await grant("platform_recovery_readers", {
    workspace_id: workspace,
    reader_id: lead.id,
  });
  await grant("workspace_operation_reviewers", {
    workspace_id: workspace,
    reader_id: bea.id,
  });
  const age = (person) =>
    owner.query(
      "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE user_id=$1",
      [person.id],
    );

  const page = await watch(lead.context);
  const tools = (page) => {
    const region = (name) =>
      page
        .getByRole("region", { name, exact: true })
        .or(page.getByRole("dialog", { name, exact: true }));
    return {
      region,
      main: region("Piattaforma"),
      button: (scope, name) => scope.getByRole("button", { name, exact: true }),
      said: (scope, text) =>
        scope.getByRole("status").getByText(text).first().waitFor(),
      close: async () => {
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => !location.search.includes("sheet="));
      },
    };
  };
  const { region, main, button, said, close } = tools(page);
  const menu = page.getByRole("navigation", { name: "Console" });
  const go = async (group, label, title = label) => {
    await button(menu, group).click();
    const tab = main
      .getByRole("navigation", { name: group })
      .getByRole("button", { name: label, exact: true });
    await tab.click();
    await main.getByRole("heading", { name: title, level: 1 }).waitFor();
  };

  /** Uses the search of the field once the list has more than one page. */
  const pick = async (label, id, name) => {
    const list = main.getByRole("combobox", { name: label, exact: true });
    await list.locator("option").nth(1).waitFor({ state: "attached" });
    if (!(await list.locator(`option[value="${id}"]`).count()))
      await main.getByLabel(label + ": cerca per nome").fill(name);
    await list.selectOption(id);
  };

  // The menu of a workspace leads here, and the console leads back.
  await page.goto(`${origin}/settimana?w=${workspace}`);
  await button(page, "Studio Atlas").click();
  await page.getByRole("link", { name: "Console della piattaforma" }).click();
  await main.getByRole("heading", { name: "Workspace", level: 1 }).waitFor();
  const row = main.getByRole("row", { name: /Studio Atlas/ });
  await row
    .getByRole("cell", { name: "Attivo", exact: true })
    .first()
    .waitFor();
  await main.getByRole("columnheader", { name: "Persone" }).waitFor();
  assert.equal(await main.getByText("Laboratorio").count(), 0);
  await check(page, "platform-workspaces");

  // A new holding starts as a draft and receives a workspace once active.
  await go("Workspace", "Holding");
  await button(main, "Nuova holding").click();
  await region("Nuova holding")
    .getByLabel("Nome della holding")
    .fill("Gruppo Nord");
  await button(region("Nuova holding"), "Crea la bozza").click();
  const holding = region("Gruppo Nord");
  await button(holding, "Attiva").click();
  await button(holding, "Attiva Gruppo Nord").click();
  await said(holding, "Ora è attiva.");
  await button(
    holding,
    "Ore pianificate Somma dei workspace collegati",
  ).click();
  const report = region("Ore pianificate");
  await report.getByText("Workspace con Progetti").first().waitFor();
  await report.getByLabel("Assegnazioni di ore").uncheck();
  await button(report, "Salva la scelta").click();
  await said(report, "Scelta salvata.");
  await check(page, "platform-report");
  await page.keyboard.press("Escape");
  await report.waitFor({ state: "detached" });
  await close();

  await go("Workspace", "Workspace");
  await main.getByRole("button", { name: /Studio Atlas/ }).click();
  const place = region("Studio Atlas");
  await place.getByLabel("Holding").selectOption("Gruppo Nord");
  await button(place, "Collega").click();
  await said(place, "Collegamento cambiato.");
  await main
    .getByRole("button", { name: /Studio Atlas Gruppo Nord/ })
    .waitFor();
  await place.getByLabel("Numero massimo di persone").fill("2");
  await button(place, "Salva il limite").click();
  await place.getByText("più basso delle persone").waitFor();
  await place.getByLabel("Numero massimo di persone").fill("12");
  await button(place, "Salva il limite").click();
  await said(place, "Limite cambiato.");
  await row.getByText("4 di 12").waitFor();
  await check(page, "platform-workspace-sheet");

  // An old sign-in asks for a confirmation and keeps the typed name.
  await place.getByLabel("Nome").fill(atlante);
  await age(lead);
  await button(place, "Rinomina").click();
  await button(place, "Conferma accesso").first().click();
  await button(place, "Conferma accesso")
    .first()
    .waitFor({ state: "detached" });
  assert.equal(await place.getByLabel("Nome").inputValue(), atlante);
  await button(place, "Rinomina").click();
  const renamed = region(atlante);
  await said(renamed, "Nome cambiato.");

  // Roles: Admin, Super Admin with an expiry, and a role made to measure.
  await renamed.getByRole("button", { name: /^Ruoli/ }).click();
  const roles = region("Ruoli");
  await button(roles, "Rendi Admin Ada Sintetica").click();
  await roles
    .getByRole("group", { name: /Rendi Admin/ })
    .getByRole("button", { name: "Rendi Admin" })
    .click();
  await said(roles, "Ada Sintetica ora è Admin.");
  await button(roles, "Togli Admin Ada Sintetica").waitFor();
  await roles
    .getByLabel("Chi diventa Super Admin")
    .selectOption("Ada Sintetica");
  await button(roles, "Assegna").click();
  await said(roles, "Delega assegnata: Ada Sintetica.");
  await button(roles, "Revoca Ada Sintetica").waitFor();
  await check(page, "platform-roles");
  await button(roles, "Nuovo ruolo").click();
  await region("Nuovo ruolo")
    .getByLabel("Nome del ruolo")
    .fill("Cura delle note");
  await region("Nuovo ruolo").getByLabel("Attivare e disattivare Note").check();
  await button(region("Nuovo ruolo"), "Crea il ruolo").click();
  const custom = region("Cura delle note");
  await custom
    .getByLabel("Chi diventa Cura delle note")
    .selectOption("Bea Sintetica");
  await button(custom, "Assegna").click();
  await said(custom, "Delega assegnata: Bea Sintetica.");
  assert.equal(
    (await bea.call("GET", `workspaces/${workspace}/overview`))
      .canManageWorkspaceModules,
    true,
  );
  await button(custom, "Disattiva").click();
  await button(custom, "Disattiva il ruolo").click();
  await said(custom, "Ruolo disattivato.");

  // Subjects of one workspace, reached by their address.
  const sheet = async (key, title) => {
    await page.goto(`${origin}/piattaforma?sheet=${key}:${workspace}`);
    const opened = region(title);
    await opened.getByText(atlante).first().waitFor();
    return opened;
  };
  const look = await sheet("look", "Aspetto");
  await look.getByLabel("Sigla").fill("sa1");
  await button(look, "Salva").click();
  await said(look, "Aspetto salvato.");
  await check(page, "platform-look");
  // A domain belongs to one workspace, so every run takes a new one.
  const host = `lavoro-${run}.esempio.test`;
  const domain = await sheet("domain", "Dominio");
  await domain.getByLabel("Dominio", { exact: true }).fill(host);
  await button(domain, "Salva il dominio").click();
  await domain.getByText("_forma." + host).waitFor();
  await check(page, "platform-domain");
  const keys = await sheet("keys", "Credenziali di servizio");
  await keys.getByLabel("A cosa serve").fill("Controllo sintetico");
  await button(keys, "Crea la credenziale").click();
  const code = await keys.getByLabel("Codice").inputValue();
  const service = async () =>
    (
      await fetch(`${origin}/api/v1/service/workspaces/${workspace}/status`, {
        headers: { Authorization: "Bearer " + code },
      })
    ).status;
  assert.equal(await service(), 200);
  assert.equal(
    await keys.getByLabel("Codice").getAttribute("type"),
    "password",
  );
  await check(page, "platform-keys");
  await page.reload();
  await button(keys, "Revoca Controllo sintetico").waitFor();
  assert.equal(await keys.getByLabel("Codice").count(), 0);
  await button(keys, "Revoca Controllo sintetico").click();
  await button(keys, "Revoca").click();
  await said(keys, "Credenziale revocata.");
  assert.equal(await service(), 401);
  const copy = await sheet("copy", "Duplica la configurazione");
  await copy
    .getByLabel("Salva queste scelte come modello")
    .fill("Base sintetica");
  await button(copy, "Salva il modello").click();
  await said(copy, "Modello salvato.");
  await copy.getByLabel("Parti da").selectOption("Modello: Base sintetica");
  await copy.getByLabel("Nome del nuovo workspace").fill("Studio Copia");
  await check(page, "platform-copy");
  await button(copy, "Crea la copia").click();
  await region("Studio Copia").getByText("Bozza").first().waitFor();
  await sheet("copy", "Duplica la configurazione");
  await copy.getByLabel("Parti da").selectOption("Modello: Base sintetica");
  await button(copy, "Archivia questo modello").click();
  await button(copy, "Archivia il modello").click();
  await said(copy, "Modello archiviato.");
  // The list is read again after the confirmation.
  await copy
    .getByRole("option", { name: "Modello: Base sintetica" })
    .waitFor({ state: "detached" });
  await close();

  // A workspace can also start empty.
  await go("Workspace", "Workspace");
  await button(main, "Nuovo workspace").click();
  await region("Nuovo workspace").getByRole("textbox").fill("Studio Vuoto");
  await button(region("Nuovo workspace"), "Crea la bozza").click();
  await region("Studio Vuoto").getByText("Bozza").first().waitFor();

  // An operation needs the signature of somebody else.
  const operations = await sheet(
    "operations",
    "Esporta, ripristina o dismetti",
  );
  await button(operations, "Dismissione").click();
  await operations.getByText("Prima sospendi il workspace.").waitFor();
  assert.ok(await button(operations, "Chiedi la dismissione").isDisabled());
  await button(operations, "Esportazione").click();
  await button(operations, "Chiedi l’esportazione").click();
  await said(operations, "Richiesta inviata.");
  await operations.getByText("aspetta una firma").waitFor();
  await check(page, "platform-operations");
  await close();

  const signing = await watch(bea.context);
  const other = tools(signing);
  await age(bea);
  await signing.goto(origin + "/piattaforma");
  await other.button(signing, "Conferma accesso").click();
  await signing.getByRole("heading", { name: "Serve la tua firma" }).waitFor();
  await signing.getByText("Richiesta da Lia Sintetica").waitFor();
  await check(signing, "platform-signature");
  await other.button(signing, "Approva Esportare " + atlante).click();
  await other.button(signing, "Firma e approva").click();
  await signing.getByText("hai approvato").waitFor();
  assert.equal(await signing.getByRole("table").count(), 0);

  // A Super Admin changes the Admins of one workspace, and nothing else.
  const limited = await watch(ada.context);
  const less = tools(limited);
  await limited.goto(origin + "/piattaforma");
  await less.main
    .getByRole("heading", { name: "Ruoli nei workspace" })
    .waitFor();
  assert.equal(
    await limited
      .getByRole("navigation", { name: "Console" })
      .getByRole("button")
      .count(),
    1,
  );
  await less.button(less.main, atlante).click();
  await less
    .button(less.region("Ruoli"), "Rendi Admin Bea Sintetica")
    .waitFor();
  assert.equal(await limited.getByText("Ruoli su misura").count(), 0);
  const refused = await ada.context.request.get(
    `${origin}/api/v1/platform/workspaces/${second}/scoped-roles`,
  );
  assert.equal(refused.status(), 403);

  // Delegations: chosen by name, revoked in the row.
  await go("Ruoli e deleghe", "Deleghe");
  await pick("Workspace", second, "Laboratorio " + run);
  await main.getByText("Nessuno, per ora.").waitFor();
  await pick("Workspace in cui lavora", workspace, atlante);
  await main
    .getByRole("combobox", { name: "Persona", exact: true })
    .selectOption("Bea Sintetica");
  await button(main, "Assegna la delega").click();
  await said(main, "Delega assegnata: Bea Sintetica.");
  await check(page, "platform-delegations");
  assert.equal(
    (await bea.call("GET", "platform/workspaces")).items[0].id,
    second,
  );
  await button(main, "Revoca Bea Sintetica").click();
  await button(main, "Revoca la delega").click();
  await main.getByText("Revocata", { exact: true }).waitFor();

  // The offer of a new owner reaches that person only.
  await go("Ruoli e deleghe", "Titolare");
  await pick("Workspace in cui lavora", workspace, atlante);
  await main
    .getByLabel("Chi vorresti al tuo posto")
    .selectOption("Bea Sintetica");
  await button(main, "Prepara la proposta").click();
  await button(main, "Invia la proposta").click();
  await said(main, "Proposta inviata.");
  await signing.reload();
  await other.button(signing, "Diventa titolare").waitFor();
  await check(signing, "platform-offer");
  await button(main, "Ritira la proposta").click();
  await button(main, "Ritira la proposta").click();
  await said(main, "Proposta ritirata.");
  await go("Ruoli e deleghe", "Password");
  await main.getByText("non è configurato").waitFor();
  await go("Ruoli e deleghe", "Passaggio di consegne");
  await pick("Workspace", workspace, atlante);
  await main.getByLabel("Chi se ne occupa").selectOption("Ada Sintetica");
  await main
    .getByLabel("Chi lascia il workspace")
    .selectOption("Bea Sintetica");
  await main.getByText("non ha una delega per Bea").waitFor();
  await check(page, "platform-handover");
  // The receiver must already administer this person.
  await button(main, "Assegna la delega").click();
  await main.getByText("deve già poter amministrare le persone").waitFor();
  await owner.query(
    "INSERT INTO workspace_membership_lifecycle_grants(workspace_id,operator_id,member_id,expires_at) VALUES($1,$2,$3,now()+interval '30 days')",
    [workspace, ada.id, bea.id],
  );
  await owner.query(
    "INSERT INTO workspace_member_directory_readers(workspace_id,user_id,expires_at) VALUES($1,$2,now()+interval '30 days')",
    [workspace, ada.id],
  );
  await button(main, "Assegna la delega").click();
  await said(main, "Delega assegnata.");
  await main.getByText(/può passare le consegne di Bea Sintetica/).waitFor();
  await button(main, "Revoca").click();
  await button(main, "Revoca la delega").click();
  await said(main, "Delega revocata.");

  // The platform keeps these values between runs, so the size changes.
  const size = 1.5 + (Math.floor(Date.now() / 1000) % 5000);
  await go("Workspace", "Valori iniziali");
  await main.getByLabel("Attività").check();
  await main.getByLabel("Assegna uno spazio").check();
  await main.getByLabel("Spazio in GB").fill(String(size));
  if (await main.getByText("hanno bisogno di Progetti").count())
    await main.getByLabel("Progetti").check();
  await button(main, "Salva").click();
  await said(main, "Valori iniziali salvati.");
  assert.equal(
    (await lead.call("GET", "platform/workspace-defaults")).storage.quota_bytes,
    String(size * 1024 ** 3),
  );
  await check(page, "platform-defaults");

  await go("Salute e ripristini", "Salute", "Salute della piattaforma");
  await main
    .getByRole("heading", { name: "Verifiche di ripristino" })
    .waitFor();
  await check(page, "platform-health");
  await go("Salute e ripristini", "Backup e verifiche");
  await main.getByText("Nessun backup registrato").waitFor();
  await owner.query(
    `INSERT INTO platform_recovery_events(workspace_id,id,reporter_role,kind,outcome,occurred_at,backup_point_at,objects_checked)
     VALUES($1,gen_random_uuid(),'local_recovery_fixture','backup_finished','passed',now()-interval '2 minutes',now()-interval '3 minutes',NULL),
       ($1,gen_random_uuid(),'local_recovery_fixture','backup_finished','failed',now()-interval '1 minute',NULL,NULL),
       ($1,gen_random_uuid(),'local_recovery_fixture','restore_preflight','passed',now(),now()-interval '3 minutes',true)`,
    [workspace],
  );
  await page.reload();
  await main.getByText(/^Backup non riuscito il/).waitFor();
  await main.getByText(/^Ultima copia buona:/).waitFor();
  await main.getByText(/^Verifica superata il .*database e file$/).waitFor();
  await check(page, "platform-backups");

  // The log names people and places.
  await button(menu, "Registro").click();
  await main
    .getByText("Lia Sintetica ha revocato una delega a Bea Sintetica")
    .first()
    .waitFor();
  await main
    .getByText("Lia Sintetica ha reso Admin Ada Sintetica")
    .first()
    .waitFor();
  await check(page, "platform-log");

  // The registers of single places open only for their readers.
  const holdings = await lead.call("GET", "platform/holdings");
  const north = holdings.items.find(({ name }) => name === "Gruppo Nord");
  await grant("platform_workspace_audit_readers", {
    workspace_id: workspace,
    reader_id: lead.id,
  });
  await grant("platform_holding_audit_readers", {
    holding_id: north.id,
    reader_id: lead.id,
  });
  await page.reload();
  await go("Registro", "Affidati a te", "Registri affidati a te");
  await main.getByRole("button", { name: /^Gruppo Nord/ }).click();
  const register = region("Registro");
  await register.getByText("Creazione di Gruppo Nord").waitFor();
  await close();
  await main.getByRole("button", { name: new RegExp("^" + atlante) }).click();
  await register.getByText("Nuovo nome: " + atlante).waitFor();
  await register.getByText("Collegato a una holding").waitFor();
  await check(page, "platform-register");
  await close();

  // Dark theme and phone.
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
  });
  await go("Workspace", "Workspace");
  await main.getByRole("button", { name: new RegExp(atlante) }).waitFor();
  await check(page, "platform-dark");
  await page.setViewportSize({ width: 390, height: 844 });
  await check(page, "platform-phone");
  await main.getByRole("button", { name: new RegExp(atlante) }).click();
  await renamed.getByLabel("Numero massimo di persone").waitFor();
  await check(page, "platform-phone-sheet");
  await signing.setViewportSize({ width: 390, height: 844 });
  await check(signing, "platform-phone-signature");
  await close();
  await page.getByRole("link", { name: "Esci dalla console" }).click();
  await page.waitForURL(/\/settimana/);

  // Without grants the console is empty, and the service refuses its data.
  const plain = await signIn();
  const empty = await watch(plain.context);
  await empty.goto(origin + "/piattaforma");
  await empty.getByText("Non hai deleghe sulla piattaforma.").waitFor();
  for (const path of ["workspaces", "holdings", "recovery", "audit"])
    assert.equal(
      (
        await plain.context.request.get(`${origin}/api/v1/platform/${path}`)
      ).status(),
      403,
      path + " must stay closed.",
    );
  // The old sign-ins and the low seat limit are part of this check.
  assert.deepEqual(
    problems.filter(
      (problem) =>
        !/status of 428/.test(problem) &&
        !/status of 422 .*\/(member-limit|offboarding-delegations\/.*)$/.test(
          problem,
        ),
    ),
    [],
  );
  console.log(
    "PASS workspaces, holdings, roles, delegations, succession, signatures, credentials, domain, copies, defaults, health, logs, limits by delegation, dark theme, phone layout and accessibility.",
  );
} finally {
  await finish();
}
