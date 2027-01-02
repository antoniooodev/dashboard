// Checks the settings: personal data, look, notices, security and version.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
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
  const guest = await signIn();
  const { workspaces } = await lead.call("GET", "me");
  const workspace = workspaces.find(({ name }) => name === "Studio Atlas").id;
  const base = "workspaces/" + workspace;
  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id,may_create_projects) VALUES($1,$2,true)",
    [workspace, ada.id],
  );
  await owner.query("UPDATE memberships SET active=false WHERE user_id=$1", [
    guest.id,
  ]);

  const day = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
  const { projects } = await lead.call("GET", base + "/overview");
  const { id: portal } = projects.find(
    ({ name }) => name === "Portale clienti",
  );
  await owner.query(
    "INSERT INTO project_members(workspace_id,project_id,user_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
    [workspace, portal, ada.id],
  );
  await owner.query(
    "UPDATE projects SET lead_id=$3 WHERE workspace_id=$1 AND id=$2",
    [workspace, portal, ada.id],
  );
  const invite = (title) =>
    ada.create(base + "/calendar/events", {
      title,
      kind: "all_day",
      event_day: day,
      last_day: day,
      visibility: "project",
      project_id: portal,
    });
  await invite("Revisione sintetica");
  await invite("Seconda revisione sintetica");

  const page = await watch(lead.context);
  const region = (name) =>
    page
      .getByRole("region", { name, exact: true })
      .or(page.getByRole("dialog", { name, exact: true }));
  const profile = region("Impostazioni");
  const button = (scope, name) =>
    scope.getByRole("button", { name, exact: true });
  const section = async (label, title = label) => {
    const places = page.getByRole("navigation", {
      name: "Impostazioni",
      exact: true,
    });
    await profile.getByRole("heading", { level: 1 }).waitFor();
    if (await places.isVisible()) await button(places, label).click();
    else await profile.getByLabel("Impostazioni").selectOption({ label });
    await profile.getByRole("heading", { name: title, level: 1 }).waitFor();
  };
  const said = (text, scope = profile) =>
    scope.getByRole("status").getByText(text).first().waitFor();
  const me = () => lead.call("GET", "me");

  // The menu of the account leads here from any screen.
  await page.goto(`${origin}/settimana?w=${workspace}`);
  await page.getByRole("button", { name: /^Profilo di/ }).click();
  await page
    .getByLabel("Profilo di")
    .or(page.locator("[popover]:popover-open"))
    .getByRole("link", { name: "Impostazioni" })
    .click();
  await profile.getByRole("heading", { name: "Dati personali" }).waitFor();
  assert.equal(
    await profile.getByLabel("Codice dell’account").inputValue(),
    lead.id,
  );
  await check(page, "profile-personal");

  // Personal data, an invalid zone and a change made elsewhere.
  const save = button(profile, "Salva i dati");
  assert.equal(await save.isDisabled(), true);
  await profile.getByLabel("Nome", { exact: true }).fill("Lia Sintetica");
  await profile.getByLabel("Fuso orario").fill("Atlantide/Centro");
  await save.click();
  await profile.getByRole("alert").getByText("Europe/Rome").waitFor();
  await profile.getByLabel("Fuso orario").fill("Europe/Rome");
  await save.click();
  await said("Salvato.");
  const saved = await me();
  assert.equal(saved.name, "Lia Sintetica");
  assert.equal(saved.timezone, "Europe/Rome");
  await profile.getByLabel("Nome", { exact: true }).fill("Nome in ritardo");
  await lead.call("PUT", "me/profile", {
    name: "Lia da un’altra parte",
    timezone: "Europe/Rome",
    version: saved.version,
  });
  await save.click();
  await profile.getByRole("alert").getByText("Non ho salvato").waitFor();
  await button(
    profile,
    "Carica la versione aggiornata e lascia le mie modifiche",
  ).click();
  assert.equal(
    await profile.getByLabel("Nome", { exact: true }).inputValue(),
    "Lia da un’altra parte",
  );
  await page
    .getByRole("button", { name: "Profilo di Lia da un’altra parte" })
    .waitFor();

  // The theme follows the choice, then the device again. The section stays.
  await section("Aspetto");
  const theme = () =>
    page.evaluate(() => document.documentElement.dataset.theme);
  await button(profile, "Scuro").click();
  assert.equal(await theme(), "dark");
  await profile.getByRole("heading", { name: "Aspetto", level: 1 }).waitFor();
  assert.match(page.url(), /section=look/);
  await check(page, "profile-dark");
  await button(profile, "Come il dispositivo").click();
  assert.equal(await theme(), "light");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction(
    () => document.documentElement.dataset.theme === "dark",
  );
  await page.emulateMedia({ colorScheme: "light" });
  await page.waitForFunction(
    () => document.documentElement.dataset.theme === "light",
  );

  // Forma opens on the chosen screen.
  await profile.getByLabel("Quando Forma si apre, mostra").selectOption({
    label: "Documenti",
  });
  await page.goto(origin + "/");
  await page.waitForURL(/\/documenti/);
  await page.getByRole("link", { name: "Impostazioni" }).first().click();
  await section("Aspetto");
  await profile.getByLabel("Quando Forma si apre, mostra").selectOption({
    label: "Lavagna",
  });
  await page.goto(origin + "/");
  await page.waitForURL(/\/settimana/);

  // A browser tells its version. The desktop application also updates itself.
  await page.getByRole("link", { name: "Impostazioni" }).first().click();
  await section("Scorciatoie da tastiera");
  await check(page, "profile-keys");
  await section("Versione e aggiornamenti");
  await profile.getByText("Stai usando Forma nel browser.").waitFor();
  const { version } = JSON.parse(await readFile("package.json", "utf8"));
  await profile
    .getByRole("region", { name: "Questa versione" })
    .getByText(version)
    .waitFor();
  await check(page, "profile-version");
  const desktop = await watch(lead.context);
  await desktop.addInitScript((version) => {
    let tell;
    let state = { phase: "idle", version, automatic: true };
    const say = (change) => tell((state = { ...state, ...change }));
    window.said = [];
    window.formaUpdates = {
      read: async () => state,
      follow: (listener) => (tell = listener),
      check: async () => {
        say({ phase: "downloading", next: "9.0.0", progress: 0.4 });
        window.arrive = () => say({ phase: "ready" });
      },
      install: async () => window.said.push("install"),
      automatic: async (automatic) => say({ automatic }),
    };
  }, version);
  await desktop.goto(`${origin}/profilo?w=${workspace}&section=version`);
  const now = desktop.getByRole("region", { name: "Questa versione" });
  await now.getByText("Forma cerca gli aggiornamenti").waitFor();
  await button(now, "Cerca aggiornamenti").click();
  await now.getByText("Forma 9.0.0 sta arrivando: 40%.").waitFor();
  assert.equal(await now.getByRole("progressbar").getAttribute("value"), "0.4");
  await check(desktop, "profile-update");
  await desktop.evaluate(() => window.arrive());
  await now.getByText("Forma 9.0.0 è pronta. Si apre la prossima").waitFor();
  await desktop
    .getByRole("link", { name: "Impostazioni, c’è una nuova versione pronta" })
    .waitFor();
  await desktop.getByLabel("Aggiorna da sola").uncheck();
  await now.getByText("Forma 9.0.0 è pronta da installare.").waitFor();
  await button(now, "Riavvia e aggiorna").click();
  assert.deepEqual(await desktop.evaluate(() => window.said), ["install"]);
  await check(desktop, "profile-update-ready");
  await desktop.close();

  // Privacy: a browser tells the connection, the application what it measured.
  await section("Privacy");
  await profile.getByText("Connessione protetta").waitFor();
  await profile.getByText("Nessun tracciamento").waitFor();
  assert.equal(await profile.getByLabel(/^Nascondi Forma/).count(), 0);
  assert.equal(await page.getByRole("button", { name: "Demo" }).count(), 0);
  await check(page, "profile-privacy");
  const app = await watch(lead.context);
  await app.addInitScript(() => {
    let state = {
      local: true,
      refused: 2,
      hidden: false,
      disk: false,
      folder: true,
    };
    window.formaPrivacy = {
      read: async () => state,
      hide: async (hidden) => {
        if (window.refuse) throw new Error("refused");
        return (state = { ...state, hidden });
      },
    };
  });
  await app.goto(`${origin}/profilo?w=${workspace}&section=privacy`);
  const checks = app.getByRole("region", { name: "Controllato adesso" });
  await checks.getByText("quando Forma è aperta: 2.").waitFor();
  const disk = checks
    .getByRole("listitem")
    .filter({ hasText: "Disco cifrato" });
  await disk.getByText("Da sistemare").waitFor();
  const hide = app.getByLabel(/^Nascondi Forma dagli screenshot/);
  await hide.check();
  await app.evaluate(() => (window.refuse = true));
  await hide.click();
  await app
    .getByText("Non è riuscito. Riprova.")
    .or(app.getByRole("alert"))
    .first()
    .waitFor();
  assert.equal(await hide.isChecked(), true);
  await check(app, "profile-privacy-app");
  await button(app, "Aggiornamenti").click();
  await app.waitForURL(/section=version/);
  await app.close();

  // Demo: only the application has a simulated colleague to switch off.
  const local = await watch(lead.context);
  await local.addInitScript(() => {
    let welcome = true;
    window.formaDemo = {
      read: async () => ({ local: true, welcome }),
      welcome: async (on) => {
        if (window.refuse) throw new Error("refused");
        welcome = on;
        return { local: true, welcome };
      },
    };
  });
  await local.goto(`${origin}/profilo?w=${workspace}&section=demo`);
  const colleague = local.getByLabel(/^Giulia, una collega simulata/);
  await colleague.uncheck();
  await check(local, "profile-demo");
  await local.evaluate(() => (window.refuse = true));
  await colleague.click();
  await local.getByText("Non è riuscito. Riprova.").waitFor();
  assert.equal(await colleague.isChecked(), false);
  await local.close();

  // Received notices: open one beside the list, mark it and filter the rest.
  await section("Ricevuti", "Avvisi ricevuti");
  const notices = profile.getByRole("list", { name: "Avvisi" });
  await notices
    .getByRole("button", { name: /^Revisione sintetica/ })
    .first()
    .click();
  await region("Revisione sintetica").waitFor();
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !location.search.includes("sheet="));
  await profile.getByLabel("Argomento").selectOption("calendar");
  await button(profile, "Da leggere").click();
  await button(notices, "Segna come letto Revisione sintetica").click();
  await said("Segnato come letto.");
  await notices
    .getByRole("button", { name: /^Revisione sintetica/ })
    .waitFor({ state: "detached" });
  await notices.getByRole("button", { name: /^Seconda revisione/ }).waitFor();
  await check(page, "profile-inbox");
  await page.reload();
  await notices.getByRole("button", { name: /^Seconda revisione/ }).waitFor();
  assert.equal(await notices.getByRole("listitem").count(), 1);
  await profile.getByLabel("Argomento").selectOption("security");
  await notices.getByText("Accesso", { exact: true }).first().waitFor();
  const unread = await notices.getByRole("listitem").count();
  await notices
    .getByRole("button", { name: /^Segna come letto/ })
    .first()
    .click();
  await said("Segnato come letto.");
  await page.waitForFunction(
    (count) =>
      document.querySelectorAll('ul[aria-label="Avvisi"] > li').length < count,
    unread,
  );
  const others = await ada.call(
    "GET",
    `me/notifications?workspace=${workspace}&source=calendar`,
  );
  assert.equal(others.items.length, 0);

  // What to receive: a reminder, its quiet hours and two equal times.
  await section("Che cosa ricevere");
  await profile.getByLabel("Rimborsi").uncheck();
  await profile.getByLabel(/^Quando/).selectOption("60");
  await profile.getByLabel("Niente promemoria in certe ore").check();
  await profile.getByLabel("Alle", { exact: true }).fill("22:00");
  await said("Scegli due orari diversi");
  assert.equal(await button(profile, "Salva le scelte").isDisabled(), true);
  await profile.getByLabel("Alle", { exact: true }).fill("06:30");
  await check(page, "profile-notices");
  await button(profile, "Salva le scelte").click();
  await said("Salvato.");
  const chosen = await me();
  assert.equal(chosen.finance_notices, false);
  assert.equal(chosen.calendar_notices, true);
  assert.equal(chosen.event_reminder_minutes, 60);
  assert.deepEqual(chosen.event_quiet_hours, { start: "22:00", end: "06:30" });
  assert.equal(chosen.name, "Lia da un’altra parte");

  // Delivery: the local service sends nothing. A configured one is simulated.
  await section("Email e browser");
  await profile.getByText("non invia email né notifiche").waitFor();
  let delivery = {
    email_available: true,
    verified_email: true,
    email_mode: "off",
    push_enabled: true,
    push_key: "synthetic",
    quiet_start: null,
    quiet_end: null,
    digest_at: 480,
  };
  const sent = [];
  await page.route("**/api/v1/me/notifications/delivery**", async (route) => {
    const method = route.request().method();
    if (method === "PUT") {
      const body = route.request().postDataJSON();
      sent.push(body);
      delivery = { ...delivery, ...body };
    }
    if (method === "DELETE") {
      delivery = { ...delivery, push_enabled: false };
      return route.fulfill({ status: 204 });
    }
    await route.fulfill({ json: delivery });
  });
  await section("Ricevuti", "Avvisi ricevuti");
  await section("Email e browser");
  await profile.getByLabel(/^Email/).selectOption("digest");
  await profile.getByLabel("Ora del riepilogo").fill("09:15");
  await profile.getByLabel("Non inviare in certe ore").check();
  await check(page, "profile-delivery");
  await button(profile, "Salva l’invio").click();
  await said("Salvato.");
  assert.deepEqual(sent, [
    { email_mode: "digest", quiet_start: 1320, quiet_end: 420, digest_at: 555 },
  ]);
  await button(profile, "Disattiva le notifiche del browser").click();
  await said("Notifiche disattivate in questo browser.");
  await button(profile, "Attiva le notifiche del browser").waitFor();

  // The card that colleagues read, with a photo cropped in the browser.
  await section("Il tuo profilo");
  await profile.getByLabel("Di che cosa ti occupi").fill("Responsabile");
  const picture = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 900;
    canvas.height = 600;
    const paint = canvas.getContext("2d");
    const fade = paint.createLinearGradient(0, 0, 900, 600);
    fade.addColorStop(0, "#2350f0");
    fade.addColorStop(1, "#ff7a2f");
    paint.fillStyle = fade;
    paint.fillRect(0, 0, 900, 600);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  await profile.getByLabel("Foto del profilo").setInputFiles({
    name: "ritratto.png",
    mimeType: "image/png",
    buffer: Buffer.from(picture, "base64"),
  });
  await said("Foto aggiornata.");
  // The new photo must not discard the text being typed.
  assert.equal(
    await profile.getByLabel("Di che cosa ti occupi").inputValue(),
    "Responsabile",
  );
  await profile.getByLabel("Qualcosa su di te").fill("Scrivimi al mattino.");
  await button(profile, "Salva il profilo").click();
  await said("Salvato.");
  const mine = await lead.call("GET", "me/card");
  assert.deepEqual(
    [mine.title, mine.about, mine.photo],
    ["Responsabile", "Scrivimi al mattino.", 1],
  );
  await check(page, "profile-card");
  // A photo still loading when it is removed would answer 404.
  await page.waitForFunction(() =>
    [...document.querySelectorAll(".face img")].every((img) => img.complete),
  );
  await button(profile, "Togli la foto").click();
  await said("Foto tolta.");

  // A solid can take the place of a photo, and is stored like one.
  await button(profile, "Scegli una figura").click();
  const figure = page.getByRole("dialog", { name: "La tua figura" });
  await figure.getByLabel("Cerca una forma").fill("chiave");
  await figure.getByRole("button", { name: "Chiave", exact: true }).click();
  await check(page, "profile-figure");
  await button(figure, "Usa questa figura").click();
  await figure.getByText("Ora è la tua figura.").waitFor();
  await profile.locator(".badge .face img").waitFor();
  await page.waitForFunction(() =>
    [...document.querySelectorAll(".face img")].every((img) => img.complete),
  );
  await figure.getByRole("button", { name: /^Chiudi/ }).click();
  await button(profile, "Togli la foto").click();
  await said("Foto tolta.");

  // Credentials belong to the provider, which comes back to this section.
  await section("Accesso");
  // Without a provider the screen names every way to sign in and says why.
  await profile.getByText("Questa è una copia di prova").waitFor();
  await profile
    .getByRole("listitem")
    .filter({ hasText: "Passkey" })
    .getByText("Non attiva qui")
    .waitFor();
  await page.route("**/api/v1/me/security", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      json: {
        ...(await response.json()),
        canManageCredentials: true,
        canEnrollPasskey: true,
        canChangeRecoveryEmail: true,
      },
    });
  });
  await page.route("**/api/v1/me/security/actions/password", (route) =>
    route.fulfill({ status: 201, json: { authorizationUrl: origin + "/" } }),
  );
  await section("Dispositivi");
  await section("Accesso");
  await button(profile, "Aggiungi una passkey").waitFor();
  await check(page, "profile-access");
  await button(profile, "Cambia la password").click();
  await page.waitForURL(/\/$/);
  await page.waitForURL(/\/profilo\?.*section=access/);
  await button(profile, "Cambia la password").waitFor();

  // Devices: one leaves at once, all the others need a recent sign-in.
  const connect = async () => {
    const token = randomBytes(32).toString("base64url");
    await owner.query(
      "INSERT INTO sessions(user_id,digest,expires_at) VALUES($1,$2,now()+interval '1 hour')",
      [lead.id, createHash("sha256").update(token).digest("hex")],
    );
    return async () =>
      (
        await fetch(origin + "/api/v1/me", {
          headers: { Cookie: "forma_session=" + token },
        })
      ).status;
  };
  const first = await connect();
  assert.equal(await first(), 200);
  await section("Dispositivi");
  await profile.getByText(/, questo dispositivo$/).waitFor();
  await profile
    .getByRole("button", { name: /^Fai uscire Browser non riconosciuto/ })
    .click();
  await said("è uscito dal tuo account");
  assert.equal(await first(), 401);
  const second = await connect();
  const age = () =>
    owner.query(
      "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE user_id=$1",
      [lead.id],
    );
  await age();
  await section("Accesso");
  await section("Dispositivi");
  await button(profile, "Fai uscire tutti gli altri").click();
  await check(page, "profile-devices");
  await button(profile, "Fai uscire tutti gli altri").click();
  await button(profile, "Conferma accesso").click();
  await button(profile, "Conferma accesso").waitFor({ state: "detached" });
  assert.equal(await second(), 200);
  await button(profile, "Fai uscire tutti gli altri").click();
  await said("Un dispositivo è uscito dal tuo account.");
  assert.equal(await second(), 401);
  assert.equal((await ada.call("GET", "me")).account_id, ada.id);

  // Rules for new sign-ins need the same confirmation and keep the draft.
  await age();
  await profile.getByLabel("Durata massima di un accesso").selectOption("2");
  await profile.getByLabel("Avvisami degli accessi insoliti").check();
  await button(profile, "Salva le regole").click();
  await button(profile, "Conferma accesso").click();
  await button(profile, "Conferma accesso").waitFor({ state: "detached" });
  await button(profile, "Salva le regole").click();
  await said("Salvato.");
  const policy = await lead.call("GET", "me/security/policy");
  assert.equal(policy.session_hours, 2);
  assert.equal(policy.anomaly_notices, true);

  await section("Attività dell’account");
  await profile.getByText("dispositivi fatti uscire").waitFor();
  await profile
    .getByText("Dispositivo fatto uscire", { exact: true })
    .first()
    .waitFor();
  await check(page, "profile-activity");

  // Phones choose the section from one field.
  await page.setViewportSize({ width: 390, height: 844 });
  await section("Dispositivi");
  await check(page, "profile-phone-devices");
  await section("Che cosa ricevere");
  await profile.getByLabel("Rimborsi").waitFor();
  await check(page, "profile-phone-notices");

  // The menu always names the vault, and says when it is off.
  const vault = await watch(lead.context);
  let address;
  await vault.route("**/api/v1/me", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    delete json.personal_vault_preview_url;
    if (address) json.personal_vault_preview_url = address;
    await route.fulfill({ response, json });
  });
  await vault.goto(`${origin}/settimana?w=${workspace}`);
  await vault.getByRole("button", { name: "Cassaforte" }).click();
  await vault.getByText("è spenta in questa installazione").waitFor();
  await check(vault, "vault-off");
  address = "http://localhost:55336";
  await vault.reload();
  assert.equal(
    await vault.getByRole("link", { name: "Cassaforte" }).getAttribute("href"),
    "/cassaforte?w=" + workspace,
  );
  await vault.close();

  // A guest belongs to no workspace, but still has a profile and a code.
  const outside = await watch(guest.context);
  await outside.goto(origin + "/settimana");
  await outside.getByRole("link", { name: "Apri il tuo profilo" }).click();
  await outside.getByRole("heading", { name: "Dati personali" }).waitFor();
  assert.equal(
    await outside.getByRole("button", { name: "Email e browser" }).count(),
    0,
  );
  assert.equal(
    await outside.getByLabel("Codice dell’account").inputValue(),
    guest.id,
  );
  await check(outside, "profile-guest");
  await outside
    .getByRole("navigation", { name: "Impostazioni", exact: true })
    .getByRole("button", { name: "Ricevuti" })
    .click();
  await outside.getByText("Accesso", { exact: true }).first().waitFor();
  assert.equal(await outside.getByText("Revisione sintetica").count(), 0);

  // The wrong zone, the late change and the old sign-ins are part of this check.
  assert.deepEqual(
    problems.filter((problem) => !/status of (400|409|428)/.test(problem)),
    [],
  );
  console.log(
    "PASS personal data, look, first screen, shortcuts, version and updates, received notices, preferences, simulated delivery and credentials, devices, sign-in rules, activity, guest profile, phone layout and accessibility.",
  );
} finally {
  await finish();
}
