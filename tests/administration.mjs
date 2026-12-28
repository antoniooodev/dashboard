// Checks workspace administration with three people and a second workspace.
import assert from "node:assert/strict";
import {
  check,
  finish,
  loaded,
  newVisitor,
  openSection,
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
  const base = "workspaces/" + workspace;
  for (const [person, name] of [
    [lead, "Lia Sintetica"],
    [ada, "Ada Sintetica"],
    [bea, "Bea Sintetica"],
  ])
    await owner.query("UPDATE identities SET name=$2 WHERE id=$1", [
      person.id,
      name,
    ]);
  for (const { id } of [ada, bea]) {
    await owner.query(
      "INSERT INTO memberships(workspace_id,user_id,may_create_projects) VALUES($1,$2,true)",
      [workspace, id],
    );
    await owner.query(
      "INSERT INTO workspace_membership_lifecycle_grants(workspace_id,operator_id,member_id) VALUES($1,$2,$3)",
      [workspace, lead.id, id],
    );
  }
  await owner.query(
    "INSERT INTO workspace_offboarding_delegations(workspace_id,operator_id,member_id,expires_at) VALUES($1,$2,$3,now()+interval '1 day')",
    [workspace, lead.id, bea.id],
  );
  await owner.query(
    "INSERT INTO workspace_calendar_publisher_delegations(workspace_id,operator_id,member_id) VALUES($1,$2,$3)",
    [workspace, lead.id, ada.id],
  );
  const age = () =>
    owner.query(
      "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE user_id=$1",
      [lead.id],
    );
  const project = await bea.create(base + "/projects", {
    name: "Consegna sintetica",
    category: "Prova",
    color: "teal",
  });

  const page = await watch(lead.context);
  const region = (name) =>
    page
      .getByRole("region", { name, exact: true })
      .or(page.getByRole("dialog", { name, exact: true }));
  const admin = region("Amministrazione");
  const button = (scope, name) =>
    scope.getByRole("button", { name, exact: true });
  const section = async (label, title = label) => {
    await openSection(page, "Amministrazione", label);
    await admin.getByRole("heading", { name: title, level: 1 }).waitFor();
  };
  const said = (scope, text) =>
    scope.getByRole("status").getByText(text).first().waitFor();
  const close = async () => {
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !location.search.includes("sheet="));
  };

  // The menu leads here from any screen.
  await page.goto(`${origin}/settimana?w=${workspace}`);
  await button(page, "Studio Atlas").click();
  await page.getByRole("link", { name: "Amministrazione" }).click();
  await admin
    .getByRole("heading", { name: "Amministrazione", level: 1 })
    .waitFor();
  await admin.getByText("con accesso attivo").waitFor();
  await check(page, "administration-overview");
  await section("Tutte le persone", "Persone");

  // Directory: counts, search and filters that survive a reload.
  await button(admin, "Tutti 4").waitFor();
  await admin.getByText("Ada Sintetica").waitFor();
  await check(page, "administration-people");
  await admin.getByLabel("Cerca una persona").fill("ada");
  await admin.getByText("Bea Sintetica").waitFor({ state: "detached" });
  await page.waitForFunction(() => location.search.includes("q=ada"));
  await page.reload();
  await admin.getByText("Ada Sintetica").waitFor();
  assert.equal(await admin.getByText("Bea Sintetica").count(), 0);
  await admin.getByLabel("Cerca una persona").fill("");
  await admin.getByText("Bea Sintetica").waitFor();
  await admin.getByLabel("Ruolo").selectOption("Admin");
  await admin.getByText("Bea Sintetica").waitFor({ state: "detached" });
  await admin.getByText("Lia Sintetica").waitFor();
  await admin.getByLabel("Ruolo").selectOption("Tutti i ruoli");

  // The reader cannot change their own access.
  await admin.getByRole("button", { name: /Lia Sintetica/ }).click();
  await region("Lia Sintetica").getByText("Non hai una delega").waitFor();
  await close();

  // An old sign-in asks for a confirmation and keeps the choice.
  await admin.getByRole("button", { name: /Ada Sintetica/ }).click();
  const person = region("Ada Sintetica");
  await button(person, "Sospendi l’accesso").click();
  await person.getByText("Non potrà più entrare").waitFor();
  await check(page, "administration-suspend");
  await age();
  await button(person, "Sospendi l’accesso").click();
  // A confirmed sign-in replaces the session, which cuts earlier reads.
  await loaded(page);
  await button(person, "Conferma accesso").click();
  await button(person, "Conferma accesso").waitFor({ state: "detached" });
  await button(person, "Sospendi l’accesso").click();
  await said(person, "Accesso sospeso.");
  await button(admin, "Sospesi 1").waitFor();
  const refused = await ada.context.request.get(
    `${origin}/api/v1/${base}/overview`,
  );
  assert.equal(refused.status(), 403);
  await button(person, "Riattiva l’accesso").click();
  await button(person, "Riattiva l’accesso").click();
  await said(person, "Accesso riattivato.");
  await ada.call("GET", base + "/overview");
  await close();

  // Teams and departments.
  await section("Team e reparti");
  await button(admin, "Nuovo reparto").click();
  await region("Nuovo reparto").getByLabel("Nome").fill("Produzione");
  await button(region("Nuovo reparto"), "Crea il reparto").click();
  await region("Produzione").waitFor();
  await close();
  await button(admin, "Nuovo reparto").click();
  await region("Nuovo reparto").getByLabel("Nome").fill("Produzione");
  await region("Nuovo reparto").getByText("si chiama già così").waitFor();
  await region("Nuovo reparto").getByLabel("Nome").fill("Stampa");
  await region("Nuovo reparto")
    .getByLabel("Fa parte di")
    .selectOption("Produzione");
  await button(region("Nuovo reparto"), "Crea il reparto").click();
  await region("Stampa").waitFor();
  await close();
  // A department cannot move below its own branch.
  await button(admin, "Produzione").click();
  await region("Produzione").getByLabel("Fa parte di").waitFor();
  assert.deepEqual(
    await region("Produzione")
      .getByLabel("Fa parte di")
      .locator("option")
      .allTextContents(),
    ["Nessun reparto superiore"],
  );
  await close();
  await button(admin, "Nuovo team").click();
  const creation = region("Nuovo team");
  await creation.getByLabel("Nome").fill("Redazione");
  await creation.getByLabel("Reparto").selectOption("Stampa");
  await creation.getByLabel("Ada Sintetica").check();
  await creation.getByLabel("Bea Sintetica").check();
  await button(creation, "Crea il team").click();
  const team = region("Redazione");
  await team.waitFor();
  assert.ok(await team.getByLabel(/Lia Sintetica/).isDisabled());
  await admin.getByText("2 persone, Stampa").waitFor();
  await check(page, "administration-teams");

  // Somebody else changes the team while this form has unsaved text.
  await team.getByLabel("Nome").fill("Redazione mia");
  const { teams } = await lead.call(
    "GET",
    base + "/teams?includeDepartments=true",
  );
  const saved = teams.find(({ name }) => name === "Redazione");
  await lead.call("PUT", `${base}/teams/${saved.id}`, {
    name: "Redazione web",
    members: saved.members,
    revision: saved.revision,
  });
  await button(team, "Salva le modifiche").click();
  const changed = region("Redazione web");
  await changed.getByRole("alert").getByText("nel frattempo").waitFor();
  assert.equal(await changed.getByLabel("Nome").inputValue(), "Redazione mia");
  await button(
    changed,
    "Carica la versione aggiornata e lascia le mie modifiche",
  ).click();
  assert.equal(await changed.getByLabel("Nome").inputValue(), "Redazione web");
  await close();

  // Invitations.
  await section("Inviti");
  await admin.getByLabel("Indirizzo email").fill("nuova@example.test");
  await button(admin, "Crea l’invito").click();
  await said(admin, "Invito pronto.");
  const link = await admin.getByLabel("Link da mandare").inputValue();
  assert.match(link, /[0-9a-f]{64}/);
  assert.ok(!page.url().includes(link.match(/[0-9a-f]{64}/)[0]));
  await admin.getByText(/In attesa, scade/).waitFor();
  const shownCode = () => admin.locator(".invite-code strong").innerText();
  const code = await shownCode();
  assert.match(code, /^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
  await check(page, "administration-invitations");
  // Whoever receives the link reads where it leads before the sign-in.
  const outside = await newVisitor({ viewport: { width: 1440, height: 900 } });
  const invited = await outside.newPage();
  await invited.goto(link);
  await invited
    .getByRole("heading", { name: "Entra in Studio Atlas" })
    .waitFor();
  await invited.getByText("Accedi con n•••@example.test.").waitFor();
  assert.ok(!(await invited.content()).includes("nuova@example.test"));
  assert.equal(new URL(invited.url()).hash, "");
  await check(invited, "administration-invited");
  await invited.setViewportSize({ width: 390, height: 844 });
  await check(invited, "administration-invited-phone");
  // The same invitation opens with its code, however it is typed.
  const typeCode = async (value) => {
    await invited.goto(origin + "/invito");
    await invited.getByLabel("Link o codice d’invito").fill(value);
    await invited.getByRole("button", { name: "Apri", exact: true }).click();
  };
  const join = invited.getByRole("heading", { name: "Entra in Studio Atlas" });
  await typeCode(code.toLowerCase().replace("-", " "));
  await join.waitFor();
  assert.ok(!invited.url().includes(code.slice(0, 4)));
  await admin.getByLabel("Indirizzo email").fill("nuova@example.test");
  await button(admin, "Crea l’invito").click();
  await admin.getByRole("alert").getByText("già un invito").waitFor();
  await admin
    .getByRole("button", { name: /^Annulla\s+l’invito per nuova/ })
    .click();
  await button(admin, "Annulla l’invito").click();
  await said(admin, "non vale più");
  await admin.getByLabel("Link da mandare").waitFor({ state: "detached" });
  await invited.goto("about:blank");
  await invited.goto(link);
  await invited
    .getByRole("heading", { name: "Questo invito non vale più" })
    .waitFor();
  await typeCode(code);
  await invited
    .getByRole("heading", { name: "Questo codice non apre nessun invito" })
    .waitFor();
  await check(invited, "administration-wrong-code");
  // The local copy has no sign-in service: accepting opens the workspace.
  await admin.getByLabel("Indirizzo email").fill("altra@example.test");
  await button(admin, "Crea l’invito").click();
  await said(admin, "Invito pronto.");
  await invited.getByLabel("Link o codice d’invito").fill(await shownCode());
  await invited.getByRole("button", { name: "Apri", exact: true }).click();
  await join.waitFor();
  await invited.getByRole("button", { name: "Accedi per accettare" }).click();
  await invited.waitForURL(/\/settimana\?.*w=/);
  const account = await outside.request.get(origin + "/api/v1/me");
  assert.deepEqual(
    (await account.json()).workspaces.map(({ name }) => name),
    ["Studio Atlas"],
  );
  await outside.close();
  await admin
    .getByLabel("Stato dell’invito")
    .selectOption({ label: "Annullato" });
  await admin
    .locator("li")
    .getByText(/^Annullato/)
    .waitFor();

  // Modules change the menu at once.
  await section("Moduli");
  const rail = page.getByRole("navigation", { name: "Aree" });
  await rail.getByRole("link", { name: "Agenda" }).waitFor();
  const module = (name) => admin.getByRole("switch", { name, exact: true });
  await module("Calendario").click();
  await admin.getByText("si fermano anche le Riunioni").waitFor();
  await check(page, "administration-modules");
  await button(admin, "Disattiva Calendario").click();
  await said(admin, "Calendario: ora disattivato.");
  assert.equal(
    (await lead.call("GET", base + "/overview")).modules.calendar,
    false,
  );
  await module("Calendario").click();
  await button(admin, "Attiva Calendario").click();
  await said(admin, "Calendario: ora attivo.");
  await module("Ospiti nei progetti").waitFor();

  // Events for everyone.
  await section("Eventi per tutti");
  await module("Ada Sintetica").click();
  await button(admin, "Abilita Ada Sintetica").click();
  await said(admin, "Ada Sintetica può pubblicare");
  assert.equal(
    (await ada.call("GET", base + "/overview")).canPublishWorkspaceEvent,
    true,
  );

  // Time zone.
  await section("Fuso orario");
  const zone = admin.getByLabel("Fuso orario del workspace");
  await zone.fill("Atlantide/Centro");
  await button(admin, "Salva il fuso orario").click();
  await admin.getByRole("alert").getByText("fuso orario dell’elenco").waitFor();
  await zone.fill("Europe/Rome");
  await button(admin, "Salva il fuso orario").click();
  await said(admin, "Salvato.");
  await check(page, "administration-timezone");

  // Handover: a blocker first, then the transfer and the revocation.
  await section("Tutte le persone", "Persone");
  await admin.getByRole("button", { name: /Bea Sintetica/ }).click();
  await button(region("Bea Sintetica"), "Passa le consegne e revoca").click();
  const handover = region("Passaggio di consegne");
  await handover.getByText("1 progetto").waitFor();
  await handover.getByLabel("Chi riceve", { exact: true }).fill("ada");
  await button(handover, "Ada Sintetica").click();
  await handover.getByText("tutti i progetti coinvolti").waitFor();
  assert.equal(
    await button(handover, "Passa tutto e revoca l’accesso").count(),
    0,
  );
  await check(page, "administration-handover");
  const { version } = await bea.call(
    "GET",
    `${base}/projects/${project.id}/team`,
  );
  await bea.call("PUT", `${base}/projects/${project.id}/members/${ada.id}`, {
    role: "member",
    version,
  });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await button(handover, "Passa tutto e revoca l’accesso").click();
  await said(handover, "Ada Sintetica ha ricevuto 1 progetto.");
  assert.equal(
    (
      await bea.context.request.get(`${origin}/api/v1/${base}/overview`)
    ).status(),
    403,
  );
  await page.goto(
    `${origin}/amministrazione?w=${workspace}&section=people&state=revoked`,
  );
  await admin.getByRole("button", { name: /Bea Sintetica/ }).click();
  await region("Bea Sintetica").getByText("Revocato").waitFor();
  assert.equal(
    await region("Bea Sintetica")
      .getByRole("button", { name: /Riattiva/ })
      .count(),
    0,
  );
  await close();

  // Logs tell what happened, and an old sign-in hides them.
  await section("Registro degli accessi");
  await admin
    .getByText("Lia Sintetica ha revocato l’accesso di Bea Sintetica")
    .waitFor();
  await admin.getByText("Consegne passate: 1 progetto").waitFor();
  await check(page, "administration-access-log");
  await admin.getByLabel("Tipo di voce").selectOption("Sospensioni");
  await admin.getByText("ha revocato").waitFor({ state: "detached" });
  await admin.getByText("ha sospeso Ada Sintetica").waitFor();
  await section("Registro delle impostazioni");
  await admin.getByText("ha disattivato Calendario").waitFor();
  await admin.getByText("Da UTC a Europe/Rome").waitFor();
  await admin.getByText("Prima si chiamava Redazione").waitFor();
  await check(page, "administration-settings-log");
  await age();
  await page.reload();
  await loaded(page);
  await button(admin, "Conferma accesso").click();
  await admin.getByText("ha disattivato Calendario").waitFor();

  // Password link. The identity provider is replaced in this browser only.
  const members = `**/api/v1/${base}/admin/members`;
  await page.route(members + "?*", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    for (const member of body.members)
      if (member.id === ada.id) member.canResetCredentials = true;
    await route.fulfill({ response, json: body });
  });
  const keys = [];
  await page.route(`${members}/${ada.id}/credential-reset`, (route) => {
    keys.push(route.request().headers()["idempotency-key"]);
    return route.fulfill({
      status: 201,
      json: { status: keys.length === 1 ? "sending" : "accepted" },
    });
  });
  await section("Tutte le persone", "Persone");
  await admin.getByRole("button", { name: /Ada Sintetica/ }).click();
  await person.getByText("Redazione web").waitFor();
  await button(person, "Invia un link per la password").click();
  await button(person, "Invia il link").click();
  await said(person, "L’invio è in corso.");
  await button(person, "Controlla l’esito").click();
  await said(person, "Il link è partito");
  assert.equal(new Set(keys).size, 1);
  await page.unroute(members + "?*");
  await close();

  // The second workspace shares nothing with the first.
  await page.goto(`${origin}/amministrazione?w=${second}&section=teams`);
  await admin.getByText("Nessun team.").waitFor();
  assert.equal(await admin.getByText("Produzione").count(), 0);
  await page.goto(
    `${origin}/amministrazione?w=${second}&sheet=member:${ada.id}`,
  );
  await region("Persona").getByRole("alert").waitFor();

  // Long lists load page by page and start again with a new filter.
  await owner.query(
    `WITH people AS (
       INSERT INTO identities(issuer,subject,name)
       SELECT 'local-development',gen_random_uuid(),'Persona '||n
       FROM generate_series(1,60) n RETURNING id
     ) INSERT INTO memberships(workspace_id,user_id) SELECT $1,id FROM people`,
    [second],
  );
  await page.goto(`${origin}/amministrazione?w=${second}&section=people`);
  const rows = admin
    .getByRole("list", { name: "Persone del workspace" })
    .getByRole("listitem");
  await rows.nth(49).waitFor();
  assert.equal(await rows.count(), 50);
  await button(admin, "Mostra altre persone").click();
  await rows.nth(60).waitFor();
  assert.equal(await rows.count(), 61);
  assert.equal(await button(admin, "Mostra altre persone").count(), 0);
  await admin.getByLabel("Cerca una persona").fill("persona 6");
  await rows.nth(2).waitFor({ state: "detached" });
  // The list is empty for a moment while the filtered page loads.
  await rows.nth(1).waitFor();
  assert.equal(await rows.count(), 2);

  // One delegation opens one section. No delegation opens none.
  const other = await watch(ada.context);
  const otherAdmin = other.getByRole("region", { name: "Amministrazione" });
  await other.goto(`${origin}/amministrazione?w=${workspace}`);
  await otherAdmin.getByText("non hai deleghe").waitFor();
  await other
    .getByRole("button", { name: /Studio Atlas/ })
    .first()
    .click();
  assert.equal(
    await other.getByRole("link", { name: "Amministrazione" }).count(),
    0,
  );
  await owner.query(
    "INSERT INTO workspace_invitation_managers(workspace_id,user_id) VALUES($1,$2)",
    [workspace, ada.id],
  );
  await other.goto(`${origin}/amministrazione?w=${workspace}&section=people`);
  await otherAdmin.getByRole("heading", { name: "Inviti", level: 1 }).waitFor();
  // One section alone has no others beside it and no page before it.
  assert.equal(
    await other.getByRole("navigation", { name: "Sezioni" }).count(),
    0,
  );
  assert.equal(
    (
      await ada.context.request.get(`${origin}/api/v1/${base}/admin/members`)
    ).status(),
    403,
  );
  // A delegation that ends takes the section away.
  await owner.query(
    "DELETE FROM workspace_invitation_managers WHERE workspace_id=$1 AND user_id=$2",
    [workspace, ada.id],
  );
  await other.evaluate(() => window.dispatchEvent(new Event("focus")));
  await otherAdmin.getByText("non hai deleghe").waitFor();

  // Dark theme and phone.
  await page.goto(`${origin}/amministrazione?w=${workspace}`);
  await admin.getByText("con accesso attivo").waitFor();
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  await check(page, "administration-dark");
  await page.setViewportSize({ width: 390, height: 844 });
  await check(page, "administration-phone");
  await section("Moduli");
  await module("Note").click();
  await check(page, "administration-phone-modules");
  await section("Team e reparti");
  await button(admin, "Produzione").waitFor();
  await check(page, "administration-phone-teams");
  await section("Tutte le persone", "Persone");
  await admin.getByRole("button", { name: /Ada Sintetica/ }).click();
  await person.waitFor();
  await check(page, "administration-phone-person");
  await close();
  await page.getByRole("button", { name: "Aree" }).click();
  await page.getByRole("link", { name: "Amministrazione" }).waitFor();

  assert.deepEqual(
    problems.filter((problem) => !/status of (400|403|409|428)/.test(problem)),
    [],
  );
  console.log(
    "PASS people, access, handover, password link, teams, departments, invitations, modules, publishers, time zone, logs, limits by delegation, second workspace, dark theme, phone layout and accessibility.",
  );
} finally {
  await finish();
}
