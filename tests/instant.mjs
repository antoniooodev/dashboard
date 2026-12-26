// Checks that opening the application also gets every area ready, so that a
// click shows its content at once, and that creation starts over any screen.
import assert from "node:assert/strict";
import {
  addDays,
  check,
  finish,
  origin,
  problems,
  signIn,
  watch,
} from "./helpers/faldone.mjs";

const today = new Date().toISOString().slice(0, 10);

/** Clicks a control and counts the frames that show a wait until it settles. */
const waitsAfter = (page, control, path) =>
  control.evaluate(async (element, path) => {
    const visible = (node) =>
      node.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    const waits = new Set();
    let there = 0;
    element.click();
    const start = performance.now();
    while (performance.now() - start < 5_000) {
      await new Promise(requestAnimationFrame);
      for (const node of document.querySelectorAll(".notice-page, .loading"))
        if (visible(node)) waits.add(node.textContent);
      const arrived = path
        ? location.pathname === path &&
          document.querySelector(".panel h1, iframe.vault-frame:not([hidden])")
        : document.querySelector(".sheet h2");
      if (!arrived) continue;
      there ||= performance.now();
      if (performance.now() - there > 400) break;
    }
    if (!there) waits.add("nothing opened");
    return [...waits];
  }, path);

try {
  const reader = await signIn();
  const { workspaces, personal_vault_preview_url: vault } = await reader.call(
    "GET",
    "me",
  );
  const workspace = workspaces.find(({ name }) => name === "Studio Atlas").id;
  const base = "workspaces/" + workspace;
  const { projects, modules } = await reader.call("GET", base + "/overview");
  const portal = projects.find(({ name }) => name === "Portale clienti").id;
  await reader.create(base + "/tasks", {
    title: "Contare le lampade",
    project_id: portal,
    due: addDays(today, 1),
    priority: "Media",
  });
  await reader.create(base + "/notes", {
    parent_id: null,
    title: "Diario delle lampade",
    content: "Tre lampade in magazzino.",
    tags: [],
  });

  const page = await watch(reader.context);
  const requests = [];
  let last = Date.now();
  page.on("request", (request) => {
    // The vault loads its own pages in a frame.
    if (new URL(request.url()).origin !== origin) return;
    last = Date.now();
    requests.push(request);
  });
  /** The event stream stays open, so the network is never idle for good. */
  async function quiet(pause = 400) {
    while (Date.now() - last < pause) await page.waitForTimeout(50);
  }
  const reads = () =>
    requests
      .filter(
        (request) =>
          request.method() === "GET" &&
          request.url().includes("/api/") &&
          // The live channel of the messages opens with their screen.
          !/^\/api\/chat\/.*\/events$/.test(new URL(request.url()).pathname),
      )
      .map((request) => request.url().slice(origin.length));

  // The first screen is on view while everything else gets ready behind it.
  await page.goto(`${origin}/settimana?w=${workspace}`);
  await page.locator(".panel h1").first().waitFor();
  await page.waitForTimeout(400);
  await quiet();
  const ready = new Set(reads());
  if (vault)
    await page.frameLocator("iframe.vault-frame").locator(".gate h2").waitFor({
      state: "attached",
      timeout: 60_000,
    });

  // Each area opens with its content, without new code and without a wait.
  const areas = [
    "attivita",
    "progetti",
    modules.calendar && "agenda",
    (modules.notes || modules.storage) && "documenti",
    modules.finance && "spese",
    modules.warehouse && "magazzino",
    "numeri",
    modules.chat && "messaggi",
    modules.meetings && "riunioni",
    vault && "cassaforte",
    "settimana",
  ].filter(Boolean);
  for (const area of areas) {
    requests.length = 0;
    assert.deepEqual(
      await waitsAfter(
        page,
        page.locator(`a.rail-area[href^="/${area}"]`),
        "/" + area,
      ),
      [],
      area + " must open without a wait.",
    );
    await quiet(200);
    assert.deepEqual(
      requests
        .map((request) => new URL(request.url()).pathname)
        .filter((path) => path.endsWith(".js")),
      [],
      area + " must have its code already.",
    );
    assert.deepEqual(
      reads().filter((address) => !ready.has(address)),
      [],
      area + " must read only what the opening prepared.",
    );
  }

  // A sheet starts reading when the pointer reaches its control.
  for (const [area, name] of [
    ["attivita", "Contare le lampade"],
    ...(modules.notes ? [["documenti", "Diario delle lampade"]] : []),
  ]) {
    await page.locator(`a.rail-area[href^="/${area}"]`).click();
    const control = page
      .locator("[data-opens]:visible", { hasText: name })
      .first();
    await control.hover();
    await quiet(150);
    assert.deepEqual(
      await waitsAfter(page, control),
      [],
      name + " must open without a wait.",
    );
    await page.keyboard.press("Escape");
    await page.locator(".sheet").waitFor({ state: "detached" });
  }

  // Creation grows out of its button over the screen that is open.
  const create = page.getByRole("dialog", { name: "Crea", exact: true });
  const title = create.getByRole("textbox", { name: "Che cosa aggiungi?" });
  const kinds = create.locator(".create-kind");
  const focused = () =>
    page.evaluate(() => document.activeElement.textContent.trim());
  const address = page.url();
  await page.getByRole("button", { name: "Crea", exact: true }).click();
  await page.waitForFunction(() =>
    document.activeElement.matches(".create-title"),
  );
  await check(page, "create");
  const room = await create.boundingBox();
  const boxes = await kinds.evaluateAll((tiles) =>
    tiles.map((tile) => tile.getBoundingClientRect().toJSON()),
  );
  assert.ok(
    boxes.every(
      ({ left, right, top, bottom }) =>
        left >= room.x &&
        right <= room.x + room.width &&
        top >= room.y &&
        bottom <= room.y + room.height,
    ),
    "Every kind must be inside the panel.",
  );
  assert.equal(new Set(boxes.map(({ left }) => left)).size, 3);

  // Arrows follow the grid from the field and back to it.
  await page.keyboard.press("ArrowDown");
  assert.equal(await focused(), "Attività");
  await page.keyboard.press("ArrowRight");
  assert.equal(await focused(), "Appuntamento");
  await page.keyboard.press("ArrowUp");
  assert.ok(await title.evaluate((input) => input === document.activeElement));
  await page.keyboard.press("Escape");
  await create.waitFor({ state: "hidden" });
  assert.equal(page.url(), address, "Closing must leave the screen as it was.");

  // Enter starts a task with the title, and any kind takes it along.
  const sheet = (name) => page.getByRole("region", { name, exact: true });
  for (const [kind, name, label] of [
    [null, "Nuova attività", "Titolo"],
    ["Appuntamento", "Nuovo appuntamento", "Titolo"],
    ...(modules.finance ? [["Spesa", "Nuova spesa", "Per cosa"]] : []),
    ["Progetto", "Nuovo progetto", "Nome"],
  ]) {
    await page.getByRole("button", { name: "Crea", exact: true }).click();
    await title.fill("Lampade nuove");
    if (kind) await create.getByRole("button", { name: kind }).click();
    else await page.keyboard.press("Enter");
    assert.equal(
      await sheet(name).getByLabel(label, { exact: true }).inputValue(),
      "Lampade nuove",
    );
    assert.equal(new URL(page.url()).pathname, new URL(address).pathname);
    await page.keyboard.press("Escape");
    await sheet(name).waitFor({ state: "detached" });
  }

  // Dark theme and phones, where the panel rises from the bar.
  await page.evaluate(() => localStorage.setItem("theme", "dark"));
  await page.reload();
  await page.getByRole("button", { name: "Crea", exact: true }).click();
  await check(page, "create-dark");
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Crea", exact: true }).click();
  await check(page, "phone-create");
  await create.getByRole("button", { name: "Attività" }).click();
  await sheet("Nuova attività").getByLabel("Titolo").waitFor();

  assert.deepEqual(problems, []);
  console.log(
    "PASS areas and sheets without a wait, code and data ready at the opening, creation panel, keyboard, titles, dark theme, phone layout and accessibility.",
  );
} finally {
  await finish();
}
