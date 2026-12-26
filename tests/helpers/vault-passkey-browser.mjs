import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import pg from "pg";

const port = Number(process.env.VAULT_PREVIEW_PORT || 55336);
const origin = "http://localhost:" + port;
const dashboard = origin + "/en/dashboard";
const credentialsPath = ".local/vault-preview/identities.json";
const statePath = ".local/vault-preview/passkey-test-state.json";
const { users, postgres } = JSON.parse(await readFile(credentialsPath, "utf8"));
const peer = users.find(({ username }) => username === "vault-peer");
const demo = users.find(({ username }) => username === "vault-demo");
const { passphrase } = await readFile(statePath, "utf8").then(
  JSON.parse,
  (error) => {
    if (error.code !== "ENOENT") throw error;
    const state = {
      passphrase: "Synthetic-only!" + randomBytes(24).toString("hex"),
    };
    return writeFile(statePath, JSON.stringify(state), {
      flag: "wx",
      mode: 0o600,
    }).then(() => state);
  },
);
const marker = "forma-vault-qa-" + randomBytes(16).toString("hex");
const folderName = `${marker}-folder`;
const childName = `${marker}-child`;
const tagName = `${marker}-t`;
const browser = await chromium.launch();
const context = await browser.newContext({
  locale: "en-US",
  reducedMotion: "reduce",
});
const page = await context.newPage();
page.setDefaultTimeout(35_000);

async function unlockWithPassphrase(target = page) {
  const input = target.locator("#unlock-passphrase");
  await input.fill(passphrase);
  await target.getByRole("button", { name: "Unlock", exact: true }).click();
  await input.waitFor({ state: "hidden" });
}

async function signIn(target, user = peer) {
  await target.goto(origin, { waitUntil: "domcontentloaded" });
  await target.getByRole("button", { name: "Sign in with Forma" }).click();
  const username = target.locator("#username");
  await username
    .or(target.locator("#unlock-passphrase, #passphrase"))
    .first()
    .waitFor();
  if (await username.isVisible()) {
    await username.fill(user.username);
    await target.locator("#password").fill(user.password);
    await target.locator("#kc-login").click();
  }
  await target.waitForURL(dashboard);
}

async function credentials() {
  const response = await context.request.get(
    origin + "/api/webauthn/credentials",
  );
  assert.equal(response.status(), 200);
  return response.json();
}

async function vaultRequest(path, { method = "GET", body } = {}) {
  return page.evaluate(
    async ({ path, method, body }) => {
      const response = await fetch(path, {
        method,
        ...(body && {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
      });
      return { status: response.status, data: await response.json() };
    },
    { path, method, body },
  );
}

function mutation(target, path, method) {
  return target.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === path &&
      response.request().method() === method,
  );
}

function assertSealedCategory(response, status) {
  assert.equal(response.status(), status);
  const data = response.request().postDataJSON();
  assert.ok(!JSON.stringify(data).includes(marker));
  assert.match(data.encryptedMetadata.authTag, /^[a-f0-9]{32}$/);
  return data;
}

async function newFolder(name, parent) {
  await page.getByRole("button", { name: "New Folder", exact: true }).click();
  const editor = page.getByRole("dialog");
  await editor.getByLabel("Folder Name").fill(name);
  if (parent) {
    await editor.getByRole("combobox").click();
    await page.getByRole("option", { name: parent, exact: true }).click();
  }
  const creation = mutation(page, "/api/folders", "POST");
  await editor.getByRole("button", { name: "Create", exact: true }).click();
  const data = assertSealedCategory(await creation, 201);
  await editor.waitFor({ state: "hidden" });
  return data.id;
}

async function newFolderTree() {
  const root = await newFolder(folderName);
  const folderSection = page.getByRole("button", {
    name: "Folders",
    exact: true,
  });
  if ((await folderSection.getAttribute("aria-expanded")) === "false")
    await folderSection.click();
  await page.getByRole("link", { name: folderName, exact: true }).waitFor();
  await page
    .getByRole("button", { name: `${folderName} menu`, exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const editor = page.getByRole("dialog");
  const renamed = `${folderName}-renamed`;
  await editor.getByLabel("Folder Name").fill(renamed);
  const update = mutation(page, `/api/folders/${root}`, "PUT");
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  const edited = assertSealedCategory(await update, 200);
  assert.match(edited.baseRevision, /^[a-f0-9]{32}$/);
  await page.getByRole("link", { name: renamed, exact: true }).waitFor();
  const child = await newFolder(childName, renamed);
  return { root, child, renamed };
}

async function verifyCategoryOwnership(folderId, tagId) {
  const otherCtx = await browser.newContext({ locale: "en-US" });
  try {
    const other = await otherCtx.newPage();
    await signIn(other, demo);
    for (const [path, id] of [
      ["/api/folders", folderId],
      ["/api/tags", tagId],
    ]) {
      const response = await otherCtx.request.get(origin + path);
      assert.equal(response.status(), 200);
      assert.ok(!(await response.json()).some((row) => row.id === id));
    }
  } finally {
    await otherCtx.close();
  }
}

async function verifyCategoryStorage({ root, child, tag }) {
  const db = new pg.Client({
    host: "127.0.0.1",
    port: port + 1,
    database: "postgres",
    user: "vault_owner",
    password: postgres,
  });
  await db.connect();
  try {
    const { rows } = await db.query(
      `SELECT id, name, NULL::text AS color, private_metadata FROM folders WHERE id IN ($1, $2)
       UNION ALL SELECT id, name, color, private_metadata FROM tags WHERE id = $3`,
      [root, child, tag],
    );
    assert.equal(rows.length, 3);
    for (const row of rows) {
      assert.equal(row.name, row.id);
      assert.equal(row.color, null);
      assert.match(row.private_metadata.authTag, /^[a-f0-9]{32}$/);
    }
    assert.ok(!JSON.stringify(rows).includes(marker));
  } finally {
    await db.end();
  }
}

async function verifyConflictingEdits(entryId) {
  const entryPath = `/api/passwords/${entryId}`;
  const firstTitle = `${marker}-first`;
  const secondTitle = `${marker}-second`;
  const pane = page.getByTestId("master-detail-detail");
  const editor = page.getByRole("dialog");
  const row = (title) =>
    page.getByRole("option").filter({
      has: page.getByText(title, { exact: true }),
    });
  const update = (request) =>
    request.method() === "PUT" && new URL(request.url()).pathname === entryPath;

  async function editTitle(title, nextTitle) {
    if (!(await pane.getByText(title, { exact: true }).count()))
      await row(title).click();
    await pane.getByRole("button", { name: "Edit", exact: true }).click();
    await editor.locator("#title").fill(nextTitle);
    await editor.getByRole("button", { name: "Update", exact: true }).click();
  }

  // Capture a genuine encrypted draft from the same initial revision as the
  // edit that will commit first. Only the draft transport is intercepted.
  const draftRequest = page.waitForRequest(update);
  // The dialog loads its original revision with GET before the update.
  await page.route(origin + entryPath, (route) =>
    update(route.request()) ? route.abort() : route.continue(),
  );
  await editTitle(marker, secondTitle);
  const draft = (await draftRequest).postDataJSON();
  await page.unroute(origin + entryPath);
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await editor.waitFor({ state: "hidden" });

  const firstWrite = page.waitForResponse((response) =>
    update(response.request()),
  );
  await editTitle(marker, firstTitle);
  const committed = await firstWrite;
  assert.equal(committed.status(), 200);
  const committedDraft = committed.request().postDataJSON();
  assert.equal(draft.baseRevision, committedDraft.baseRevision);
  assert.match(draft.baseRevision, /^[a-f0-9]{32}$/);
  await row(firstTitle).waitFor();

  const committedRetry = await vaultRequest(entryPath, {
    method: "PUT",
    body: committedDraft,
  });
  assert.equal(committedRetry.status, 200);

  for (let attempt = 0; attempt < 2; attempt++) {
    const conflict = await vaultRequest(entryPath, {
      method: "PUT",
      body: draft,
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.data.conflictSaved, true);
  }
  const historyPath = `${entryPath}/history`;
  const history = await vaultRequest(historyPath);
  assert.equal(history.status, 200);
  const conflicts = history.data.filter(({ isConflict }) => isConflict);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].encryptedBlob.authTag, draft.encryptedBlob.authTag);
  assert.equal(await row(secondTitle).count(), 0);

  await page.goto(dashboard + "/settings/vault/key-rotation");
  await unlockWithPassphrase();
  await page.getByRole("button", { name: "Rotate Key", exact: true }).click();
  await page.locator("#rk-passphrase").fill(passphrase);
  const rotation = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/vault/rotate-key" &&
      response.request().method() === "POST",
  );
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Rotate Key", exact: true })
    .click();
  assert.equal((await rotation).status(), 200);

  await signIn(page);
  await unlockWithPassphrase();
  await row(firstTitle).click();
  await pane.getByRole("button", { name: /Entry History/ }).click();
  await pane.getByText("Conflicting edit", { exact: true }).waitFor();
  const conflictRow = pane.locator("div.rounded-lg").filter({
    has: page.getByText("Conflicting edit", { exact: true }),
  });
  await conflictRow
    .getByRole("button", { name: "Restore", exact: true })
    .click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Restore", exact: true })
    .click();
  await row(secondTitle).waitFor();
  assert.ok(
    !(await vaultRequest(historyPath)).data.some(
      ({ isConflict }) => isConflict,
    ),
  );
  console.log(
    "Concurrent encrypted edits were preserved once on retry and restored from history after a key rotation.",
  );
}

async function verifyEncryptedBackup(categories) {
  const title = `${marker}-second`;
  const exportPassword = `Backup-${randomBytes(24).toString("hex")}!`;
  await page.goto(dashboard + "/export");
  await unlockWithPassphrase();
  await page.locator("#export-password").fill(exportPassword);
  await page.locator("#confirm-password").fill(exportPassword);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export JSON", exact: true }).click();
  const file = await download;
  const buffer = await readFile(await file.path());
  assert.ok(
    !buffer.includes(marker),
    "the exported file must conceal the canary",
  );
  const { keyVersion } = (await vaultRequest("/api/folders")).data.find(
    ({ id }) => id === categories.root,
  );
  for (const path of [
    `/api/folders/${categories.child}`,
    `/api/folders/${categories.root}`,
    `/api/tags/${categories.tag}`,
  ]) {
    assert.equal(
      (await vaultRequest(path, { method: "DELETE", body: { keyVersion } }))
        .status,
      200,
    );
  }

  const cleanContext = await browser.newContext({ locale: "en-US" });
  try {
    const clean = await cleanContext.newPage();
    await signIn(clean);
    await clean.goto(dashboard + "/import");
    await unlockWithPassphrase(clean);
    const input = clean.locator('input[type="file"]');
    await input.setInputFiles({
      name: "plain.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify([{ title }])),
    });
    await clean
      .getByRole("alert")
      .filter({ hasText: "Choose a password-protected JSON backup." })
      .waitFor();
    await input.setInputFiles({
      name: file.suggestedFilename(),
      mimeType: "application/json",
      buffer,
    });
    await clean
      .locator("#decrypt-password")
      .fill("incorrect synthetic export password");
    await clean.getByRole("button", { name: "Decrypt", exact: true }).click();
    await clean.getByText(/Decryption failed/).waitFor();
    await clean.locator("#decrypt-password").fill(exportPassword);
    await clean.getByRole("button", { name: "Decrypt", exact: true }).click();
    const bulk = clean.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/passwords/bulk-import" &&
        response.request().method() === "POST",
    );
    const restoredFolder = mutation(clean, "/api/folders", "POST");
    const restoredTag = mutation(clean, "/api/tags", "POST");
    await clean.getByRole("button", { name: /^Import \d+ entries$/ }).click();
    const imported = await bulk;
    assert.equal(imported.status(), 201);
    assert.ok(!imported.request().postData().includes(marker));
    const newIds = imported
      .request()
      .postDataJSON()
      .entries.map(({ id }) => id);
    const folder = assertSealedCategory(await restoredFolder, 201);
    const tag = assertSealedCategory(await restoredTag, 201);
    assert.notEqual(folder.id, categories.root);
    assert.notEqual(tag.id, categories.tag);
    assert.ok(
      imported
        .request()
        .postDataJSON()
        .entries.some(
          ({ folderId, tagIds }) =>
            folderId === folder.id && tagIds.includes(tag.id),
        ),
    );
    assert.ok(
      !imported.request().postData().includes(file.suggestedFilename()),
    );
    await clean.getByRole("button", { name: "Import another file" }).waitFor();
    await clean.goto(dashboard);
    await unlockWithPassphrase(clean);
    const matchingRows = clean
      .getByRole("option")
      .filter({ has: clean.getByText(title, { exact: true }) });
    await matchingRows.nth(1).waitFor();
    const section = clean.getByRole("button", { name: "Folders", exact: true });
    if ((await section.getAttribute("aria-expanded")) === "false")
      await section.click();
    await clean
      .getByRole("button", {
        name: `Expand ${categories.renamed}`,
        exact: true,
      })
      .click();
    await clean.getByRole("link", { name: childName, exact: true }).waitFor();
    const folders = await (
      await cleanContext.request.get(origin + "/api/folders")
    ).json();
    const children = folders.filter(({ parentId }) => parentId === folder.id);
    assert.equal(children.length, 1);
    for (const id of newIds) {
      const deleted = await cleanContext.request.delete(
        `${origin}/api/passwords/${id}`,
        {
          headers: { Origin: origin },
        },
      );
      assert.equal(deleted.status(), 200);
    }
    for (const path of [
      `/api/folders/${children[0].id}`,
      `/api/folders/${folder.id}`,
      `/api/tags/${tag.id}`,
    ]) {
      const deleted = await cleanContext.request.delete(origin + path, {
        headers: { Origin: origin },
        data: { keyVersion },
      });
      assert.equal(deleted.status(), 200);
    }
    console.log(
      "A credentials backup with a folder, a tag and an empty child folder was restored. The import requests contained no plaintext marker.",
    );
  } finally {
    await cleanContext.close();
  }
}

try {
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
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
  });

  const anonymous = await context.request.get(
    origin + "/api/webauthn/credentials",
  );
  assert.equal(anonymous.status(), 401);
  await signIn(page);

  const setup = page.locator("#passphrase");
  await setup.or(page.locator("#unlock-passphrase")).first().waitFor();
  if (await setup.isVisible()) {
    await setup.fill(passphrase);
    await page.locator("#confirm").fill(passphrase);
    await page
      .getByRole("button", { name: "Set Up Vault", exact: true })
      .click();
  } else {
    await unlockWithPassphrase();
  }
  const categories = await newFolderTree();
  await page
    .getByRole("link")
    .filter({ has: page.getByText(categories.renamed, { exact: true }) })
    .click();
  await page.waitForURL(`${dashboard}/folders/${categories.root}`);
  await page
    .getByRole("heading", { name: categories.renamed, exact: true })
    .waitFor();
  await page.getByRole("button", { name: "New Item", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "New Password", exact: true })
    .click();
  const editor = page.getByRole("dialog");
  await editor.locator("#title").fill(marker);
  let generatorRequests = 0;
  const observeGenerator = (request) => {
    if (new URL(request.url()).pathname === "/api/passwords/generate")
      generatorRequests++;
  };
  page.on("request", observeGenerator);
  await editor.getByRole("button", { name: "Generate", exact: true }).click();
  await editor.getByRole("button", { name: "Use", exact: true }).click();
  assert.ok((await editor.locator("#password").inputValue()).length >= 8);
  assert.equal(generatorRequests, 0);
  page.off("request", observeGenerator);
  await editor.locator("#password").fill(marker);
  await editor.getByRole("button", { name: "Add tag", exact: true }).click();
  const tagCreation = mutation(page, "/api/tags", "POST");
  await editor.getByPlaceholder("Search or create tag...").fill(tagName);
  await editor
    .getByRole("button", { name: `Create "${tagName}"`, exact: true })
    .click();
  categories.tag = assertSealedCategory(await tagCreation, 201).id;
  await editor.getByText(tagName, { exact: true }).waitFor();
  const creation = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/passwords" &&
      response.request().method() === "POST",
  );
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  const created = await creation;
  assert.equal(created.status(), 201);
  const { id: entryId, folderId, tagIds } = created.request().postDataJSON();
  assert.match(entryId, /^[a-f0-9-]{36}$/);
  assert.equal(folderId, categories.root);
  assert.deepEqual(tagIds, [categories.tag]);
  await page.getByText(marker, { exact: true }).first().waitFor();
  for (const path of ["/api/folders", "/api/tags"]) {
    const list = await vaultRequest(path);
    assert.equal(list.status, 200);
    assert.ok(!JSON.stringify(list.data).includes(marker));
  }
  await verifyCategoryOwnership(categories.root, categories.tag);
  await verifyCategoryStorage(categories);
  const storage = await page.evaluate(() =>
    JSON.stringify([localStorage, sessionStorage]),
  );
  assert.ok(!storage.includes(marker));
  console.log(
    "The browser generated a password locally and saved encrypted categories hidden from a second identity.",
  );

  const previous = new Set((await credentials()).map(({ id }) => id));
  await page.goto(dashboard + "/settings/auth/passkey");
  await page.locator("#unlock-passphrase").waitFor();
  await unlockWithPassphrase();
  const options = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/webauthn/register/options",
  );
  const registration = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/webauthn/register/verify",
  );
  const verification = Promise.all([options, registration]);
  await page.getByRole("button", { name: "Register new passkey" }).click();
  const [challenge, verified] = await verification;
  assert.equal(challenge.status(), 200);
  assert.equal(verified.status(), 201);
  const enrolled = (await credentials()).find(({ id }) => !previous.has(id));
  assert.ok(
    enrolled?.prfWrappingPresent,
    "the device must hold a PRF wrapping",
  );

  await page.goto(dashboard);
  await page.locator("#unlock-passphrase").waitFor();
  assert.equal(
    await page.getByText(categories.renamed, { exact: true }).count(),
    0,
  );
  await page.getByRole("button", { name: "Unlock with passkey" }).click();
  await page.getByText(marker, { exact: true }).first().waitFor();
  console.log(
    "Keycloak sign-in, PRF passkey registration and decryption after relock passed.",
  );

  const revoked = await page.evaluate(async (id) => {
    const response = await fetch("/api/webauthn/credentials/" + id, {
      method: "DELETE",
    });
    return response.status;
  }, enrolled.id);
  assert.ok([200, 204].includes(revoked));
  assert.ok(!(await credentials()).some(({ id }) => id === enrolled.id));
  console.log(
    "Anonymous credential listing was denied and the registered credential was revoked.",
  );
  await verifyConflictingEdits(entryId);
  await verifyEncryptedBackup(categories);
  assert.equal(
    (await vaultRequest(`/api/passwords/${entryId}`, { method: "DELETE" }))
      .status,
    200,
  );
} finally {
  await browser.close();
}
