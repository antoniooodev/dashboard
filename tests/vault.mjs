// Exercises the Cassaforte screen against a running local Vault preview.
// Start it with VAULT_PREVIEW_REQUIRE_LOGIN=1 pnpm dev:vault. The check uses
// the disposable identities of that preview and removes the entries it adds.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { chromium, firefox } from "playwright";
import { checkLayout } from "./helpers/layout.mjs";

const origin = "http://localhost:55336";
const screen = origin + "/en/dashboard/cassaforte";
// The workspace opens the vault with this address.
const italian = screen + "?language=it";
const { users } = JSON.parse(
  await readFile(".local/vault-preview/identities.json", "utf8"),
);
const identity = (name) => users.find(({ username }) => username === name);
// The passkey check shares this identity and its synthetic passphrase.
const statePath = ".local/vault-preview/passkey-test-state.json";
const { passphrase } = await readFile(statePath, "utf8").then(
  JSON.parse,
  async (error) => {
    if (error.code !== "ENOENT") throw error;
    const state = {
      passphrase: "Synthetic-only!" + randomBytes(24).toString("hex"),
    };
    await writeFile(statePath, JSON.stringify(state), {
      flag: "wx",
      mode: 0o600,
    });
    return state;
  },
);
const marker = "vaultqa" + randomBytes(6).toString("hex");
const title = (name) => `${name} ${marker}`;

// WebKit is left out: the engine's policy upgrades requests to HTTPS, WebKit
// applies that to localhost too, and this preview has no certificate.
const browser = await { chromium, firefox }[
  process.env.TEST_BROWSER || "chromium"
].launch();
const problems = [];
const created = new Set();

async function newContext(options = {}) {
  const context = await browser.newContext({
    locale: "it-IT",
    viewport: { width: 1440, height: 900 },
    ...options,
  });
  context.setDefaultTimeout(20_000);
  return context;
}

/** Every write must leave the browser without a readable value in it. */
async function watch(context) {
  const page = await context.newPage();
  page.on("pageerror", (error) => problems.push(String(error)));
  page.on("request", (request) => {
    const sent = request.url() + (request.postData() ?? "");
    if (sent.includes(marker) || sent.includes(passphrase))
      problems.push("Readable content in " + new URL(request.url()).pathname);
  });
  page.on("response", async (response) => {
    if (
      response.request().method() === "POST" &&
      response.url() === origin + "/api/passwords" &&
      response.status() === 201
    )
      created.add((await response.json()).id);
  });
  return page;
}

async function signIn(page, user) {
  // A session check still on its way would replace the address to return to.
  await page.goto(italian, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Entra con il tuo account" }).click();
  await page.locator("#username").fill(user.username);
  await page.locator("#password").fill(user.password);
  await page.locator("#kc-login").click();
  await page.waitForURL(screen);
}

const master = (page) =>
  page.getByLabel("Password principale", { exact: true });
const button = (page, name) => page.getByRole("button", { name, exact: true });
const row = (page, name) =>
  page.getByRole("region", { name: "Elenco" }).getByRole("button", {
    name: title(name),
  });
const detail = (page) => page.getByRole("region", { name: "Dettaglio" });

async function unlock(page) {
  await master(page).fill(passphrase);
  await button(page, "Apri").click();
  await page.getByText("Aperta. Si chiude dopo").waitFor();
}

async function openOrCreate(page) {
  const setup = page.getByLabel("Scrivila di nuovo");
  await setup.or(button(page, "Apri")).waitFor();
  if (!(await setup.count())) {
    await checkLayout(page, "vault-closed");
    await master(page).fill("sbagliata-di-proposito");
    await button(page, "Apri").click();
    await page.getByText("Password sbagliata.").waitFor();
    return unlock(page);
  }
  await checkLayout(page, "vault-setup");
  await master(page).fill(passphrase);
  await setup.fill(passphrase);
  await button(page, "Crea la cassaforte").click();
  await page.getByText("Aperta. Si chiude dopo").waitFor();
}

async function add(page, choice, fields, confirm = false) {
  await button(page, "Nuova voce").click();
  await button(page, choice).click();
  for (const [label, value] of Object.entries(fields))
    await page.getByLabel(label, { exact: true }).fill(value);
  if (confirm) await page.getByRole("checkbox").check();
  await button(page, "Salva").click();
  await page.getByText("Salvata e cifrata.").waitFor();
}

async function group(page, name) {
  await page
    .getByRole("navigation", { name: "Raccolte" })
    .getByRole("button", { name })
    .click();
}

async function checkEntries(page) {
  const login = "Un accesso, con utente e password";
  const shared = "lago" + marker;
  await add(page, login, {
    Titolo: title("Fornitori"),
    "Utente o email": "elena.sala",
    Password: shared,
    Sito: "fornitori.example.test",
  });
  await add(page, login, {
    Titolo: title("Treni"),
    "Utente o email": "elena@example.test",
    Password: shared,
  });
  await add(page, "Una nota, o dei codici di recupero", {
    Titolo: title("Codici"),
    Testo: "4417 " + marker,
  });
  await add(
    page,
    "Una chiave API o SSH",
    {
      Titolo: title("Server"),
      "Chiave API o chiave privata SSH": "sk-" + marker,
    },
    true,
  );
  await checkLayout(page, "vault-list");

  // Search stays on the device.
  const sent = [];
  const record = (request) => sent.push(request.url());
  page.on("request", record);
  await page.getByLabel("Cerca nella cassaforte").fill("fornitori " + marker);
  await row(page, "Treni").waitFor({ state: "detached" });
  assert.equal(await row(page, "Fornitori").count(), 1);
  await page.getByLabel("Cerca nella cassaforte").fill("");
  page.off("request", record);
  assert.deepEqual(sent, []);

  // Masked until asked, and the note never shows its text in the list.
  await row(page, "Codici").click();
  await button(page, "Mostra: Testo").waitFor();
  assert.equal(await page.getByText("4417 " + marker).count(), 0);
  await button(page, "Mostra: Testo").click();
  await page.getByText("4417 " + marker).waitFor();

  // A repeated password names its twin, and a generated one clears the flag.
  await group(page, "Da sistemare");
  await row(page, "Fornitori").click();
  await detail(page)
    .getByText("È la stessa di " + title("Treni"))
    .waitFor();
  await checkLayout(page, "vault-entry");
  await button(page, "Creane una nuova").click();
  await checkLayout(page, "vault-generator");
  await button(page, "Usa questa").click();
  await button(page, "Salva").click();
  await page.getByText("Salvata e cifrata.").waitFor();
  await row(page, "Treni").waitFor({ state: "detached" });
}

async function checkConfirmation(page) {
  await group(page, "Tutto");
  await row(page, "Server").click();
  assert.equal(await button(page, "Mostra: Chiave").count(), 0);
  await detail(page).getByLabel("Password principale").fill("sbagliata");
  await button(page, "Conferma").click();
  await page.getByText("Password sbagliata.").waitFor();
  await checkLayout(page, "vault-confirmation");
  await detail(page).getByLabel("Password principale").fill(passphrase);
  await button(page, "Conferma").click();
  await button(page, "Mostra: Chiave").click();
  await page.getByText("sk-" + marker).waitFor();
}

async function checkConflict(page, other) {
  const username = (target) => target.getByLabel("Utente o email");
  for (const target of [page, other]) {
    await row(target, "Treni").click();
    await button(target, "Modifica").click();
  }
  await username(page).fill("prima@example.test");
  await button(page, "Salva").click();
  await page.getByText("Salvata e cifrata.").waitFor();

  // Unsaved changes are never dropped without a choice.
  await username(other).fill("seconda@example.test");
  await row(other, "Codici").click();
  await other.getByText("Hai modifiche non salvate.").waitFor();
  await checkLayout(other, "vault-unsaved");
  await button(other, "Continua a scrivere").click();
  assert.equal(await username(other).inputValue(), "seconda@example.test");

  await button(other, "Salva").click();
  await other.getByText("questa voce è cambiata altrove").waitFor();
  await detail(other).getByText("prima@example.test").waitFor();
  const kept = other
    .getByRole("listitem")
    .filter({ hasText: "Modifica rimasta fuori" });
  await kept.getByRole("button", { name: "Guarda" }).click();
  await kept.getByText("seconda@example.test").waitFor();
  await checkLayout(other, "vault-conflict");
  await kept.getByRole("button", { name: "Ripristina" }).click();
  await detail(other)
    .locator("article > dl")
    .getByText("seconda@example.test")
    .waitFor();
}

async function checkBin(page) {
  await group(page, "Tutto");
  await row(page, "Codici").click();
  await button(page, "Archivia").click();
  await page.getByText(title("Codici") + " è in archivio.").waitFor();
  await group(page, "Archivio");
  await row(page, "Codici").click();
  await button(page, "Sposta nel cestino").click();
  await group(page, "Cestino");
  await row(page, "Codici").click();
  await button(page, "Elimina per sempre").click();
  await checkLayout(page, "vault-delete");
  await button(page, "Tienila").click();
  await button(page, "Ripristina").click();
  await page
    .getByText(title("Codici") + " è di nuovo fra le tue voci.")
    .waitFor();
  await group(page, "Archivio");
  await row(page, "Codici").click();
  await button(page, "Sposta nel cestino").click();
  await group(page, "Cestino");
  await row(page, "Codici").click();
  await button(page, "Elimina per sempre").click();
  await page
    .getByRole("group", { name: "Conferma eliminazione" })
    .getByRole("button", { name: "Elimina per sempre" })
    .click();
  await page
    .getByText(title("Codici") + " è stata eliminata per sempre.")
    .waitFor();
  await row(page, "Codici").waitFor({ state: "detached" });
}

async function checkRecoveryKey(page) {
  await button(page, "Recupero e altro").click();
  await checkLayout(page, "vault-settings");
  await detail(page).getByLabel("Password principale").fill(passphrase);
  await button(page, "Crea la chiave di recupero").click();
  const key = await page.locator(".recovery-key").innerText();
  assert.ok(key.replace(/\W/g, "").length >= 52);
  assert.equal(await button(page, "Fatto").isEnabled(), false);
  await page.getByLabel("L’ho messa al sicuro").check();
  await button(page, "Fatto").click();
  await page.getByText("Ne hai già una.").waitFor();
  assert.ok(!(await page.content()).includes(key));
}

const words = {
  en: [
    "Vault closed",
    "Master password",
    "Open",
    "Generate a password",
    "Recovery and more",
    "New item",
  ],
  es: [
    "Caja fuerte cerrada",
    "Contraseña maestra",
    "Abrir",
    "Generar una contraseña",
    "Recuperación y más",
    "Nuevo elemento",
  ],
  fr: [
    "Coffre-fort fermé",
    "Mot de passe principal",
    "Ouvrir",
    "Générer un mot de passe",
    "Récupération et plus",
    "Nouvel élément",
  ],
  de: [
    "Tresor geschlossen",
    "Hauptpasswort",
    "Öffnen",
    "Passwort erzeugen",
    "Wiederherstellung und mehr",
    "Neuer Eintrag",
  ],
};

/** The link of the workspace decides the language, which stays afterwards. */
async function checkLanguages(page) {
  const screens = page.locator(".personal-vault");
  for (const [language, names] of Object.entries(words)) {
    const [closed, password, open, generator, settings, add] = names;
    const check = async (name) => {
      assert.equal(await screens.getAttribute("lang"), language);
      assert.doesNotMatch(
        await screens.innerText(),
        /\{\w+\}|Cassaforte|Password principale|Nuova voce/,
      );
      const cut = await page.evaluate(() => {
        const problems = [];
        for (const field of document.querySelectorAll("[placeholder]")) {
          const { value } = field;
          field.value = field.placeholder;
          if (field.scrollWidth > field.clientWidth)
            problems.push(field.placeholder);
          field.value = value;
        }
        const home = document.querySelector(".home");
        const actions = document.querySelector(".vault-head .actions .button");
        if (
          home &&
          actions &&
          home.getBoundingClientRect().right >
            actions.getBoundingClientRect().left
        )
          problems.push("The buttons of the header overlap");
        return problems;
      });
      assert.deepEqual(cut, [], `${name} ${language}`);
      await checkLayout(page, `vault-${name}-${language}`);
    };
    await page.goto(`${screen}?language=${language}`);
    assert.equal(page.url(), screen);
    await page.getByRole("heading", { name: closed }).waitFor();
    await check("closed");
    await page.getByLabel(password, { exact: true }).fill(passphrase);
    await button(page, open).click();
    await button(page, add).click();
    await check("choose");
    await page.locator(".choose button").first().click();
    await check("new");
    for (const [name, label] of [
      ["generator", generator],
      ["settings", settings],
    ]) {
      await page.locator(".button.back").click();
      await button(page, label).click();
      await check(name);
    }
    await page.reload();
    await page.getByRole("heading", { name: closed }).waitFor();
  }
}

/** After locking, nothing readable may remain on the page or in storage. */
async function checkLocked(page) {
  await page.getByRole("heading", { name: "Cassaforte chiusa" }).waitFor();
  const left = await page.evaluate(async () =>
    JSON.stringify([
      document.documentElement.outerHTML,
      { ...localStorage },
      { ...sessionStorage },
      (await indexedDB.databases()).map(({ name }) => name),
      await caches.keys(),
    ]),
  );
  assert.ok(!left.includes(marker) && !left.includes(passphrase));
}

const context = await newContext();
const page = await watch(context);
try {
  await page.goto(italian);
  await button(page, "Entra con il tuo account").waitFor();
  await checkLayout(page, "vault-sign-in");
  await signIn(page, identity("vault-peer"));
  await openOrCreate(page);
  await checkEntries(page);
  await checkConfirmation(page);

  const second = await newContext();
  const other = await watch(second);
  await signIn(other, identity("vault-peer"));
  await unlock(other);
  await checkConflict(page, other);
  await second.close();

  await checkBin(page);
  await checkRecoveryKey(page);

  await page.setViewportSize({ width: 390, height: 844 });
  await button(page, "Torna all’elenco").click();
  await group(page, "Tutto");
  await checkLayout(page, "vault-phone-list");
  await row(page, "Fornitori").click();
  await button(page, "Mostra: Password").waitFor();
  await checkLayout(page, "vault-phone-entry");
  await button(page, "Chiudi adesso").click();
  await checkLocked(page);
  await checkLayout(page, "vault-phone-closed");

  // Fifteen idle minutes lock the vault by themselves.
  await page.clock.install();
  await unlock(page);
  await row(page, "Fornitori").waitFor();
  await page.clock.runFor("16:00");
  await checkLocked(page);

  await page.setViewportSize({ width: 360, height: 780 });
  await checkLanguages(page);

  // Another account cannot list or open these entries.
  const stranger = await newContext();
  await signIn(await stranger.newPage(), identity("vault-demo"));
  const listed = await stranger.request.get(origin + "/api/passwords");
  assert.equal(listed.status(), 200);
  const visible = (await listed.json()).map(({ id }) => id);
  for (const id of created) {
    assert.ok(!visible.includes(id));
    const opened = await stranger.request.get(`${origin}/api/passwords/${id}`);
    assert.equal(opened.status(), 404);
  }
  await stranger.close();

  const anonymous = await newContext();
  assert.equal(
    (await anonymous.request.get(origin + "/api/passwords")).status(),
    401,
  );
  await anonymous.close();
  assert.equal(created.size, 4);
  assert.deepEqual(problems, []);
  console.log("Cassaforte checks passed.");
} finally {
  for (const id of created)
    await context.request
      .delete(`${origin}/api/passwords/${id}?permanent=true`, {
        headers: { Origin: origin },
      })
      .catch(() => {});
  await browser.close();
}
