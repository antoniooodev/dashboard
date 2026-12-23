// Shared setup for the checks of the new interface against a local service.
// Set TEST_SCREENSHOTS to a folder to keep an image of each state.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import pg from "pg";
import { chromium, firefox, webkit } from "playwright";

export const origin = process.env.TEST_ORIGIN || "http://127.0.0.1:3100";
const images = process.env.TEST_SCREENSHOTS;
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

export async function signIn(options = {}) {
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
  const create = (path, data) =>
    call("POST", path, data, { "Idempotency-Key": crypto.randomUUID() });
  const chat = (method, path, data) =>
    call(method, path, data, {}, "/api/chat/v1/");
  return { context, id: session.user_id, call, create, chat };
}

export async function check(page, name) {
  // Slides and color changes must finish first.
  await page.waitForTimeout(400);
  if (images) await page.screenshot({ path: join(images, name + ".png") });
  assert.equal(
    await page.locator(".phone-nav").filter({ visible: true }).count(),
    page.viewportSize().width > 820
      ? 0
      : await page.locator(".phone-nav").count(),
    name + " must show the phone menu on phones only.",
  );
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  assert.deepEqual(
    violations.map(({ id, nodes }) => ({
      id,
      targets: nodes.map(({ target }) => target),
    })),
    [],
    name,
  );
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
    name + " must not scroll sideways.",
  );
}

/** Opens a page whose errors fail the check at the end. */
export async function watch(context) {
  const page = await context.newPage();
  page.on("pageerror", (error) => problems.push(String(error)));
  page.on("console", (message) => {
    // WebKit reports same-origin requests cut by a page change in this way.
    if (message.text().endsWith("due to access control checks.")) return;
    if (message.type() === "error")
      problems.push(message.text() + " " + message.location().url);
  });
  return page;
}

export async function finish() {
  await browser.close();
  await owner.end();
}
