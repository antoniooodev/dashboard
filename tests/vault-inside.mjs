// Exercises the vault inside the workspace against `pnpm dev`, which starts the
// open Vault preview beside it. A simulated sensor stands for the fingerprint.
// The synthetic master password stays in the preview folder, so a preview whose
// vault already has another one is left alone.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import pg from "pg";
import {
  browser,
  check,
  finish,
  origin,
  problems,
  signIn,
  watch,
} from "./helpers/faldone.mjs";

const port = Number(process.env.VAULT_PREVIEW_PORT || 55336);
const vaultOrigin = "http://localhost:" + port;
const folder = ".local/vault-preview/";
const identities = JSON.parse(
  await readFile(folder + "identities.json", "utf8"),
);
const statePath = folder + "workspace-test-state.json";
const passphrase = await readFile(statePath, "utf8").then(
  (text) => JSON.parse(text).passphrase,
  async (error) => {
    if (error.code !== "ENOENT") throw error;
    const created = "Synthetic-only!" + randomBytes(24).toString("hex");
    await writeFile(statePath, JSON.stringify({ passphrase: created }), {
      flag: "wx",
      mode: 0o600,
    });
    return created;
  },
);
// The vault has this one between the change and the recovery.
const changed = passphrase + "-changed";
const marker = "vaultinside" + randomBytes(6).toString("hex");
const chromium = browser.browserType().name() === "chromium";
const database = new pg.Client({
  host: "127.0.0.1",
  port: port + 1,
  database: "postgres",
  user: "vault_owner",
  password: identities.postgres,
});
await database.connect();

const { context } = await signIn();
const page = await watch(context);
page.setDefaultTimeout(20_000);
const heard = [];
await page.exposeFunction("heardByWorkspace", (text) => heard.push(text));
await page.addInitScript(() => {
  if (window === top)
    addEventListener("message", ({ data, origin }) => {
      // The board has no origin of its own, and it is not the vault.
      if (origin !== location.origin && origin !== "null")
        void window.heardByWorkspace(JSON.stringify(data));
    });
});
// A password manager of the browser takes over new passkeys and refuses them in
// a frame. The vault asks the browser itself, so its own requests still work.
await page.addInitScript(() => {
  if (window === top || !navigator.credentials) return;
  const refuse = () =>
    Promise.reject(new DOMException("Refused in a frame", "NotAllowedError"));
  navigator.credentials.create = refuse;
  navigator.credentials.get = refuse;
});
page.on("request", (request) => {
  const sent = request.url() + (request.postData() ?? "");
  if ([marker, passphrase].some((secret) => sent.includes(secret)))
    problems.push("Readable content in " + new URL(request.url()).pathname);
});

const vault = page.frameLocator("iframe.vault-frame");
const button = (name) => vault.getByRole("button", { name, exact: true });
// These buttons also say what they are for.
const more = (name) => vault.getByRole("button", { name });
const closed = vault.getByRole("heading", { name: "Cassaforte chiusa" });
const opened = button("Chiudi adesso");
const recognise = vault.getByRole("button", { name: /^Apri con / });
const area = (path) => page.locator(`a.rail-area[href^="${path}"]`);

let sensor, devtools;
async function attachSensor() {
  devtools = await context.newCDPSession(page);
  await devtools.send("WebAuthn.enable");
  ({ authenticatorId: sensor } = await devtools.send(
    "WebAuthn.addVirtualAuthenticator",
    {
      options: {
        protocol: "ctap2",
        ctap2Version: "ctap2_1",
        transport: "internal",
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        hasPrf: true,
        automaticPresenceSimulation: true,
      },
    },
  ));
}

async function write(password) {
  await vault.locator("#master-password").fill(password);
  await button("Apri").click();
}
async function openVault() {
  const create = vault.getByLabel("Scrivila di nuovo");
  await create.or(closed).waitFor();
  if (await create.isVisible()) {
    await vault
      .getByLabel("Password principale", { exact: true })
      .fill(passphrase);
    await create.fill(passphrase);
    await button("Crea la cassaforte").click();
  } else {
    await write(passphrase);
    const refused = vault.getByText("Password sbagliata.");
    await opened.or(refused).first().waitFor();
    // An earlier check may have stopped halfway.
    if (await refused.isVisible()) {
      await write(changed);
      await opened.or(refused).first().waitFor();
      assert.ok(
        await opened.isVisible(),
        "This preview has a vault with another master password.",
      );
      await changePassword(changed, passphrase);
    }
  }
  await opened.waitFor();
}
async function changePassword(from, to) {
  await button("Recupero e altro").click();
  await button("Cambia la password principale").click();
  await vault.getByLabel("Password principale attuale").fill(from);
  await vault.getByLabel("Nuova password principale").fill(to);
  await vault.getByLabel("Scrivila di nuovo").fill(to);
  await button("Cambia la password principale").click();
}
async function removeDevices() {
  await button("Impronta e volto").click();
  const remove = vault.getByRole("button", { name: /^Rimuovi / });
  await vault.getByRole("heading", { name: "Impronta e volto" }).waitFor();
  await page.waitForTimeout(300);
  for (let left = await remove.count(); left > 0; left--) {
    await remove.first().click();
    await vault.getByText("Rimosso.").waitFor();
    await assert.doesNotReject(
      remove.nth(left - 1).waitFor({ state: "detached" }),
    );
  }
}

try {
  if (chromium) await attachSensor();

  // The vault is an area of the workspace, loaded behind the first one.
  await page.goto(origin + "/settimana");
  await page.waitForSelector("iframe.vault-frame", { state: "attached" });
  assert.equal(await page.locator("iframe.vault-frame").isVisible(), false);
  await area("/cassaforte").click();
  await page.waitForURL(/\/cassaforte/);
  assert.equal(context.pages().length, 1);
  assert.equal(await area("/cassaforte").getAttribute("aria-current"), "page");
  await openVault();
  await check(page, "vault-inside");

  // It writes an entry that the workspace never reads.
  await button("Nuova voce").click();
  await button("Una nota, o dei codici di recupero").click();
  await vault.getByLabel("Titolo", { exact: true }).fill(marker);
  await vault.getByLabel("Testo", { exact: true }).fill("4417 " + marker);
  await button("Salva").click();
  await vault.getByText("Salvata e cifrata.").waitFor();
  assert.ok(!(await page.content()).includes(marker));

  // It follows the theme, and stays open while the person works elsewhere.
  const screen = vault.locator(".personal-vault");
  assert.equal(await screen.getAttribute("data-theme"), "light");
  await page.getByRole("button", { name: /tema scuro/ }).click();
  await vault.locator('.personal-vault[data-theme="dark"]').waitFor();
  await page.getByRole("button", { name: /tema chiaro/ }).click();
  await area("/settimana").click();
  await page.waitForURL(/\/settimana/);
  await page
    .locator("iframe.vault-frame")
    .waitFor({ state: "hidden", timeout: 2_000 });
  await area("/cassaforte").click();
  await opened.waitFor({ timeout: 2_000 });
  await vault.locator("h1").click();
  await page.keyboard.press("ControlOrMeta+k");
  await page.locator("dialog[open]").waitFor();
  await page.keyboard.press("Escape");

  if (chromium) {
    await removeDevices();
    // The engine asks for a recent session; the open preview renews its own.
    await database.query(
      "UPDATE sessions SET created_at = now() - interval '20 minutes'",
    );
    await vault.getByRole("button", { name: /^Attiva / }).click();
    await vault.getByText("La prossima volta puoi aprirla").waitFor();
    await opened.click();
    await recognise.waitFor();
    await check(page, "vault-inside-closed");
    await recognise.click();
    await opened.waitFor();
  } else {
    await button("Impronta e volto").click();
    await vault.getByRole("heading", { name: "Impronta e volto" }).waitFor();
  }

  // A key on paper opens a vault whose password was lost.
  await button("Recupero e altro").click();
  await vault
    .getByLabel("Password principale", { exact: true })
    .fill(passphrase);
  await button("Crea la chiave di recupero").click();
  const key = await vault.locator(".recovery-key").innerText();
  await vault.getByLabel("L’ho messa al sicuro").check();
  await button("Fatto").click();
  await changePassword("sbagliata-di-proposito", changed);
  await vault.getByText("Password sbagliata.").waitFor();
  await check(page, "vault-inside-change");
  await vault.getByLabel("Password principale attuale").fill(passphrase);
  await button("Cambia la password principale").click();
  await vault.getByText("Da ora vale la nuova password").waitFor();
  await opened.click();
  await write(passphrase);
  await vault.getByText("Password sbagliata.").waitFor();
  if (chromium) {
    // The device keeps the key of the vault, not the password.
    await recognise.click();
    await opened.click();
    // After this refusal the simulated sensor stays blocked, as a real one does.
    await devtools.send("WebAuthn.setUserVerified", {
      authenticatorId: sensor,
      isUserVerified: false,
    });
    await recognise.click();
    await vault.getByText("Non ti ha riconosciuto").waitFor();
  }
  await button("Uso la chiave di recupero").click();
  await vault.getByLabel("Chiave di recupero").fill("AAAA-BBBB");
  await button("Continua").click();
  await vault.getByText("Non è la chiave giusta.").waitFor();
  await check(page, "vault-inside-recovery");
  await vault.getByLabel("Chiave di recupero").fill(key);
  await button("Continua").click();
  await vault.getByLabel("Nuova password principale").fill(passphrase);
  await vault.getByLabel("Scrivila di nuovo").fill(passphrase);
  await button("Cambia la password principale").click();
  await closed.waitFor();
  await write(passphrase);
  await opened.waitFor();

  // A generated password lands in the form, and the draw before it comes back.
  await button("Nuova voce").click();
  await button("Un accesso, con utente e password").click();
  await vault.getByLabel("Titolo", { exact: true }).fill(marker + " accesso");
  await button("Genera").click();
  const drawn = vault.locator(".drawn .visually-hidden").first();
  const before = await drawn.textContent();
  await button("Un’altra").first().click();
  assert.notEqual(await drawn.textContent(), before);
  await button("Quella di prima").click();
  assert.equal(await drawn.textContent(), before);
  await vault.getByRole("slider").fill("32");
  const chosen = await drawn.textContent();
  assert.equal(chosen.length, 32);
  await check(page, "vault-inside-generator");
  await button("Usa questa").click();
  assert.equal(
    await vault.locator("#entry-password").inputValue(),
    chosen,
    "The form holds another password.",
  );
  // The key of the temporary codes can be pasted as the site shows it.
  await vault.getByLabel("Codice temporaneo").fill("JBSW Y3DP EHPK 3PXP");
  await vault.locator(".one-time").waitFor();
  await button("Salva").click();
  await vault.getByText("Salvata e cifrata.").waitFor();
  await button("Modifica").waitFor();
  assert.match(
    await vault.locator(".one-time strong").innerText(),
    /^\d{3}\s?\d{3}$/,
  );
  await check(page, "vault-inside-code");

  // Cards, identities, accounts, licenses and passkeys have their own fields.
  for (const [choice, group, fields, listed] of [
    [
      "Una carta di pagamento",
      "Carte",
      {
        "Numero della carta": "4242424242424241",
        "Mese di scadenza": "09",
        "Anno di scadenza": String(new Date().getFullYear() + 2),
      },
      "Visa •••• 4242",
    ],
    [
      "Un’identità, con documento e indirizzo",
      "Identità",
      { Nome: "Elena", Cognome: "Riva", "Valido fino al": "2020-01-10" },
      "Elena Riva",
    ],
    [
      "Un conto bancario",
      "Conti bancari",
      { Banca: "Esempio", IBAN: "IT60X0542811101000000123456" },
      "Esempio •••• 3456",
    ],
    [
      "La licenza di un programma",
      "Licenze",
      { Programma: "Disegno", "Codice di licenza": "AAAA-0000" },
      "Disegno",
    ],
    [
      "Dove si trova una passkey",
      "Passkey",
      { Sito: "example.test", "Dove si trova": "Portatile" },
      "example.test",
    ],
  ]) {
    const title = `${marker} ${group}`;
    await button("Nuova voce").click();
    await button(choice).click();
    await vault.getByLabel("Titolo", { exact: true }).fill(title);
    for (const [label, value] of Object.entries(fields)) {
      const field = vault.getByLabel(label, { exact: true });
      if (await field.evaluate((element) => element.matches("select")))
        await field.selectOption(value);
      else await field.fill(value);
    }
    if (group === "Carte") {
      await button("Salva").click();
      await vault.getByText("Questo numero di carta non è valido").waitFor();
      await vault
        .getByLabel("Numero della carta", { exact: true })
        .fill("4242424242424242");
    }
    await button("Salva").click();
    await vault.getByText("Salvata e cifrata.").waitFor();
    await button(group).click();
    await vault
      .getByRole("button", { name: `${title} ${listed}`, exact: true })
      .click();
    await button("Modifica").waitFor();
    assert.equal(
      await vault.getByText("È scaduta.").count(),
      group === "Identità" ? 1 : 0,
    );
    await check(page, "vault-inside-" + group.split(" ")[0].toLowerCase());
  }
  assert.equal(await vault.locator('a[href$="/dashboard"]').count(), 0);
  await button("Tutto").click();

  // Copies and imports stay on this screen. The copy can't be read without its
  // password.
  const items = vault.getByRole("button", { name: marker + " accesso" });
  await button("Recupero e altro").click();
  await more("Esporta una copia cifrata").click();
  await vault.getByLabel("Password della copia").fill(changed);
  await vault.getByLabel("Scrivila di nuovo").fill(changed);
  const download = page.waitForEvent("download");
  await button("Scarica la copia").click();
  const copy = await readFile(await (await download).path());
  assert.ok(!copy.includes(marker), "The copy is readable.");
  await vault.getByText("La copia è fra i tuoi download.").waitFor();
  await check(page, "vault-inside-export");
  await button("Indietro").click();
  await more("Importa le tue password").click();
  await vault.locator('input[type="file"]').setInputFiles({
    name: "copy.json",
    mimeType: "application/json",
    buffer: copy,
  });
  await vault.getByLabel("Password della copia").fill(changed);
  await button("Apri la copia").click();
  await vault
    .locator(".found")
    .getByText(marker + " accesso")
    .waitFor();
  await check(page, "vault-inside-import");
  // Importing it would double what else is in this preview.
  await button("Scegli un altro file").click();
  await vault.locator('input[type="file"]').setInputFiles({
    name: "Chrome.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      `name,url,username,password,note\n${marker} accesso,https://example.test,elena,${chosen},\n`,
    ),
  });
  await vault.getByText("Il file viene da Chrome.").waitFor();
  await button("Importa").click();
  await vault.getByText("1 voce è ora nella cassaforte.").waitFor();
  await items.nth(1).waitFor();

  // A new encryption key ends every session and keeps the content readable.
  await button("Indietro").click();
  await more("Rinnova la chiave di cifratura").click();
  await vault
    .getByLabel("Password principale", { exact: true })
    .fill(passphrase);
  await button("Rinnova la chiave").click();
  // The engine allows few renewals in a quarter of an hour.
  const renewed = vault.getByText("La chiave di cifratura è nuova.");
  const refused = vault.getByText("Troppi tentativi.");
  await renewed.or(refused).waitFor();
  assert.ok(
    await renewed.isVisible(),
    "Too many renewals: wait 15 minutes or restart the preview.",
  );
  await check(page, "vault-inside-renewed");
  await vault.getByRole("link", { name: "Accedi di nuovo" }).click();
  await closed.waitFor();
  await write(passphrase);
  await opened.waitFor();
  await items.first().click();
  await vault.getByRole("button", { name: "Mostra: Password" }).click();

  // The preview keeps nothing of this check.
  const mine = vault.getByRole("button", { name: marker });
  await button("Tutto").click();
  for (let left = await mine.count(); left > 0; left--) {
    await mine.first().click();
    await button("Sposta nel cestino").click();
    await mine.nth(left - 1).waitFor({ state: "detached" });
  }
  if (chromium) await removeDevices();

  // Leaving the page closes it. An expired session comes back by itself.
  await page.reload();
  await closed.waitFor();
  await database.query("DELETE FROM sessions");
  await write(passphrase);
  await vault.getByRole("link", { name: "Accedi di nuovo" }).click();
  await closed.waitFor();
  await write(passphrase);
  await opened.waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  await check(page, "vault-inside-phone");
  await opened.click();
  await closed.waitFor();
  await check(page, "vault-inside-phone-closed");

  assert.ok(heard.length > 0);
  assert.deepEqual(
    heard.filter((text) => !/^\{"vault":"(ready|search)"\}$/.test(text)),
    [],
  );
  // Behind each wrong password there is a refused request, and an area that
  // this preview leaves out answers 404.
  assert.deepEqual(
    problems.filter(
      (text) =>
        !(
          text.includes(vaultOrigin) && /status of (400|401|403|404)/.test(text)
        ),
    ),
    [],
  );
  console.log("The vault inside the workspace passed.");
} finally {
  await database.end();
  await finish();
}
