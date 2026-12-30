// Shared setup for the interface checks against a local service.
import assert from "node:assert/strict";
import { basename } from "node:path";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { chromium, firefox, webkit } from "playwright";
import { checkLayout } from "./layout.mjs";

export const origin = process.env.TEST_ORIGIN || "http://127.0.0.1:3100";
if (!(await fetch(origin + "/api/v1/auth/mode").then((r) => r.json())).local)
  throw new Error("This check requires the isolated development service.");

const keys = JSON.parse(await readFile(".local/database.json", "utf8"));
export const owner = new pg.Client({
  host: "127.0.0.1",
  port: Number(process.env.PGPORT || 55431),
  user: "local_owner",
  password: keys.admin,
  database: "postgres",
});
await owner.connect();
const engines = { chromium, firefox, webkit };
const engine = process.env.TEST_BROWSER || "chromium";
export const browser = await engines[engine].launch(
  // By default Firefox refuses a media server on this computer.
  engine === "firefox"
    ? {
        firefoxUserPrefs: {
          "media.peerconnection.ice.loopback": true,
          "media.peerconnection.ice.default_address_only": false,
          "media.peerconnection.ice.obfuscate_host_addresses": false,
          "media.peerconnection.ice.force_interface":
            process.platform === "darwin" ? "lo0" : "lo",
        },
      }
    : {},
);
export const problems = [];

export const addDays = (day, count) =>
  new Date(Date.parse(day) + count * 86400000).toISOString().slice(0, 10);

const speak = (context, language) =>
  context.addCookies([
    { name: "forma-language", value: language, url: origin },
  ]);
/** A browser that has not signed in, after its language choice. */
export async function newVisitor(options = {}, engine = browser) {
  const context = await engine.newContext(options);
  context.setDefaultTimeout(10_000);
  await speak(context, "it");
  await context.addInitScript(() =>
    sessionStorage.setItem("language-chosen", "1"),
  );
  return context;
}

/** The checks read the interface in Italian unless they ask for another language. */
export async function signIn({ language = "it", ...options } = {}) {
  const context = await browser.newContext({
    colorScheme: "light",
    viewport: { width: 1440, height: 900 },
    ...options,
  });
  context.setDefaultTimeout(10_000);
  await context.request.post(origin + "/api/v1/auth/local", {
    headers: { Origin: origin },
  });
  const token = (await context.cookies()).find(
    ({ name }) => name === "forma_session",
  ).value;
  const {
    rows: [session],
  } = await owner.query("SELECT user_id FROM sessions WHERE digest=$1", [
    createHash("sha256").update(token).digest("hex"),
  ]);
  const call = async (
    method,
    path,
    data,
    headers = {},
    prefix = "/api/v1/",
  ) => {
    const response = await context.request.fetch(origin + prefix + path, {
      method,
      data,
      headers: { Origin: origin, ...headers },
    });
    assert.ok(
      response.ok(),
      `${method} ${path}: ${response.status()} ${await response.text()}`,
    );
    return response.status() === 204 ? null : response.json();
  };
  const { name, timezone, version } = await call("GET", "me");
  await call("PUT", "me/profile", { name, timezone, version, language });
  await speak(context, language);
  const create = (path, data) =>
    call("POST", path, data, { "Idempotency-Key": crypto.randomUUID() });
  const chat = (method, path, data) =>
    call(method, path, data, {}, "/api/chat/v1/");
  return { context, id: session.user_id, call, create, chat };
}

export async function check(page, name) {
  await checkLayout(page, name);
  assert.equal(
    await page.locator(".phone-nav").filter({ visible: true }).count(),
    page.viewportSize().width > 820
      ? 0
      : await page.locator(".phone-nav").count(),
    name + " must show the phone menu on phones only.",
  );
}

const lastRead = new WeakMap();

/** Opens a page whose errors fail the check at the end. */
export async function watch(context) {
  const page = await context.newPage();
  // WebKit reports requests cut by a page change in this way. The second one
  // comes from the vault in its frame.
  const cut = (text) =>
    text.endsWith("due to access control checks.") ||
    text.startsWith("ClientFetchError: Load failed.") ||
    (leaving && /(Load failed|\[object Event\])$/.test(text));
  // Between the request of the next page and its arrival, whatever the old one
  // was still loading fails.
  let leaving = false;
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame())
      leaving = true;
  });
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) leaving = false;
  });
  page.on("pageerror", (error) => {
    if (!cut(String(error))) problems.push(String(error));
  });
  page.on("console", (message) => {
    if (message.type() === "error" && !cut(message.text()))
      problems.push(message.text() + " " + message.location().url);
  });
  const note = (request) => {
    // The live channel of the messages never ends.
    if (!/\/api\/chat\/.*\/events$/.test(request.url()))
      lastRead.set(page, Date.now());
  };
  for (const event of ["request", "requestfinished", "requestfailed"])
    page.on(event, note);
  return page;
}

/** Waits until a watched page shows no wait and has read nothing for a while. */
export async function loaded(page) {
  await page.waitForFunction(() => !document.querySelector(".loading"));
  while (Date.now() - lastRead.get(page) < 500) await page.waitForTimeout(50);
}

export async function finish() {
  // What each page showed at the end explains a check that failed.
  const images = process.env.TEST_SCREENSHOTS;
  if (images)
    for (const [index, page] of browser
      .contexts()
      .flatMap((context) => context.pages())
      .entries())
      await page
        .screenshot({
          path: `${images}/${basename(process.argv[1], ".mjs")}-end-${index}.png`,
          timeout: 5000,
        })
        .catch(() => {});
  await browser.close();
  await owner.end();
}

/** Opens a section from the ones beside it or from the first page of its area. */
export async function openSection(page, home, label) {
  const bar = page.getByRole("navigation", { name: "Sezioni" });
  const beside = bar.getByRole("button", { name: label, exact: true });
  if (await beside.count()) return beside.click();
  if (await bar.count())
    await bar.getByRole("button", { name: home, exact: true }).click();
  const card = page.getByRole("region", { name: label, exact: true });
  const row = page
    .locator(".hub-links button")
    .filter({ has: page.getByText(label, { exact: true }) });
  await row
    .or(card.getByRole("button", { name: "Gestisci" }))
    .first()
    .click();
}
