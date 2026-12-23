// Exercises the Settimana screen against a running local development service.
// Set TEST_SCREENSHOTS to a folder to keep an image of each state.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import pg from "pg";
import { chromium, firefox, webkit } from "playwright";

const origin = process.env.TEST_ORIGIN || "http://127.0.0.1:3100";
const images = process.env.TEST_SCREENSHOTS;
if (!(await fetch(origin + "/api/v1/auth/mode").then((r) => r.json())).local)
  throw new Error("The week check requires the isolated development service.");

const keys = JSON.parse(await readFile(".local/database.json", "utf8"));
const owner = new pg.Client({
  host: "127.0.0.1",
  port: Number(process.env.PGPORT || 55431),
  user: "local_owner",
  password: keys.admin,
  database: "postgres",
});
await owner.connect();
const engines = { chromium, firefox, webkit };
const browser = await engines[process.env.TEST_BROWSER || "chromium"].launch();
const problems = [];

const addDays = (day, count) =>
  new Date(Date.parse(day) + count * 86400000).toISOString().slice(0, 10);

async function signIn(options = {}) {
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
  const call = async (method, path, data, headers = {}) => {
    const response = await context.request.fetch(origin + "/api/v1/" + path, {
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
  return { context, id: session.user_id, call, create };
}

async function check(page, name) {
  if (images) await page.screenshot({ path: join(images, name + ".png") });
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

try {
  const reader = await signIn();
  const peer = await signIn();
  const workspace = (await reader.call("GET", "me")).workspaces.find(
    ({ name }) => name === "Studio Atlas",
  ).id;
  const base = `workspaces/${workspace}`;
  const { projects } = await reader.call("GET", base + "/overview");
  const project = (name) => projects.find((entry) => entry.name === name).id;
  const portal = project("Portale clienti");
  const design = project("Design system");
  const today = new Date().toISOString().slice(0, 10);
  const monday = addDays(today, -((new Date(today).getUTCDay() + 6) % 7));

  // The peer leads one project and can submit expenses to the reader.
  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [workspace, peer.id],
  );
  await owner.query(
    "INSERT INTO project_members(workspace_id,project_id,user_id) VALUES($1,$2,$3)",
    [workspace, design, peer.id],
  );
  await owner.query(
    "UPDATE projects SET lead_id=$3 WHERE workspace_id=$1 AND id=$2",
    [workspace, design, peer.id],
  );
  await owner.query(
    `INSERT INTO finance_workflow_policies(workspace_id,receipt_policy,cost_center_required,allow_cancel,allow_reimbursement)
     VALUES($1,'none',false,true,true)`,
    [workspace],
  );
  await owner.query(
    "INSERT INTO finance_allowed_currencies(workspace_id,currency,max_amount) VALUES($1,'EUR',1000)",
    [workspace],
  );
  await owner.query(
    `INSERT INTO finance_approver_delegations(workspace_id,user_id,expires_at,can_reimburse)
     VALUES($1,$2,now()+interval '1 day',true)`,
    [workspace, reader.id],
  );
  const event = (person, title, day, hour, projectId) =>
    person.create(base + "/calendar/events", {
      title,
      kind: "timed",
      starts_at: `${day}T${hour}:00:00Z`,
      ends_at: `${day}T${hour}:45:00Z`,
      time_zone: "UTC",
      visibility: projectId ? "project" : "personal",
      ...(projectId && {
        project_id: projectId,
        description: "Punti aperti e decisioni da prendere",
      }),
    });
  await event(peer, "Prova dei componenti", addDays(today, 1), "15", design);
  await event(peer, "Revisione dei colori", addDays(today, 2), "11", design);
  await event(reader, "Impegno personale", today, "13");
  const expense = await peer.create(base + "/finance/expenses", {
    spent_on: today,
    description: "Treno Milano–Roma",
    category: "Viaggi",
    amount: "148.50",
    currency: "EUR",
  });
  await peer.create(`${base}/finance/expenses/${expense.id}/claim`, {
    revision: 1,
    approver_id: reader.id,
    cost_center_code: null,
  });
  await reader.create(base + "/tasks", {
    title: "Raccogliere i pareri",
    project_id: portal,
    due: addDays(monday, -3),
    priority: "Alta",
  });
  const steps = ["Rileggere i requisiti", "Annotare i punti aperti"];
  const task = await reader.create(base + "/tasks", {
    title: "Preparare la revisione accessi",
    project_id: portal,
    due: today,
    priority: "Media",
    description: "Raccogliere le domande arrivate dai clienti.",
    checklist: steps.map((text) => ({
      id: crypto.randomUUID(),
      text,
      checked: false,
    })),
  });
  const note = await reader.create(base + "/notes", {
    title: "Decisioni sul login",
    content:
      "Una sola pagina di accesso per tutti i clienti.\n\nIl workspace si sceglie dopo.",
    parent_id: null,
    tags: [],
  });
  await reader.create(`${base}/tasks/${task.id}/links`, {
    kind: "note",
    resource_id: note.id,
  });

  const page = await reader.context.newPage();
  page.on("pageerror", (error) => problems.push(String(error)));
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text());
  });
  const week = page.getByRole("region", { name: "Settimana" });
  const queue = page.getByRole("complementary", { name: "Tocca a te" });
  const sheet = (name) => page.getByRole("region", { name, exact: true });
  const entry = (name) => week.getByRole("button", { name }).first();

  await page.goto(origin + "/settimana");
  await queue.getByText("3 in attesa").waitFor();
  await entry("Raccogliere i pareri, in ritardo").waitFor();
  await check(page, "week");

  // A task opens beside the week, and its note opens beside the task.
  await entry("Preparare la revisione accessi").click();
  const taskSheet = sheet("Preparare la revisione accessi");
  await taskSheet.getByLabel(steps[0]).check();
  await taskSheet.getByRole("button", { name: "In corso" }).click();
  await taskSheet
    .getByRole("button", { name: "In corso", pressed: true })
    .waitFor();
  await page.waitForTimeout(400);
  await check(page, "task");
  await taskSheet.getByRole("button", { name: "Decisioni sul login" }).click();
  await sheet("Decisioni sul login").getByText("Una sola pagina").waitFor();
  await page.getByRole("button", { name: "Torna a Settimana" }).waitFor();
  await page.waitForTimeout(400);
  await check(page, "note");
  await page.goBack();
  await sheet("Decisioni sul login").waitFor({ state: "detached" });
  const saved = await reader.call("GET", `${base}/tasks/${task.id}/details`);
  assert.deepEqual(
    saved.checklist.map(({ checked }) => checked),
    [true, false],
  );
  await page.keyboard.press("Escape");
  await taskSheet.waitFor({ state: "detached" });
  await page.waitForFunction(() =>
    document.activeElement
      ?.getAttribute("aria-label")
      ?.startsWith("Preparare la revisione accessi"),
  );

  // Moving the due date moves the entry to another day.
  await entry("Preparare la revisione accessi").click();
  const due = taskSheet.getByLabel("Scadenza");
  await due.fill(addDays(monday, 5));
  await due.blur();
  await page.waitForFunction(
    async ([path, day]) =>
      (await (await fetch(path)).json()).tasks.some(
        (item) => item.id === day.id && item.due === day.due,
      ),
    [`/api/v1/${base}/overview`, { id: task.id, due: addDays(monday, 5) }],
  );
  await page.keyboard.press("Escape");

  // A cell already knows the project and the day of a new entry.
  await week
    .getByRole("button", { name: /^Aggiungi in Portale clienti/ })
    .nth(2)
    .click();
  const form = sheet("Nuova voce");
  await form.getByLabel("Titolo").fill("Scrivere le risposte");
  await page.waitForTimeout(400);
  await check(page, "create");
  await form.getByRole("button", { name: "Aggiungi alla settimana" }).click();
  await sheet("Scrivere le risposte").waitFor();
  const { tasks } = await reader.call("GET", base + "/overview");
  const added = tasks.find(({ title }) => title === "Scrivere le risposte");
  assert.equal(added.project_id, portal);
  assert.equal(added.due, addDays(monday, 2));
  await page.keyboard.press("Escape");
  await week
    .getByRole("button", { name: /^Aggiungi in Senza progetto/ })
    .nth(3)
    .click();
  await form.getByLabel("Titolo").fill("Colloquio fornitori");
  await form.getByRole("button", { name: "Aggiungi alla settimana" }).click();
  await sheet("Colloquio fornitori").getByText("Solo tu").waitFor();
  await page.keyboard.press("Escape");

  // Decisions leave the queue as soon as they are saved.
  await queue
    .getByRole("button", { name: "Partecipo a Prova dei componenti" })
    .click();
  await queue.getByText("Parteciperai a Prova dei componenti.").waitFor();
  await queue.getByText("2 in attesa").waitFor();
  await queue.getByRole("button", { name: "Guarda e decidi" }).click();
  const claim = sheet("Treno Milano–Roma");
  await claim.getByText("148,50").waitFor();
  assert.equal(
    await claim.getByRole("button", { name: "Approva" }).isDisabled(),
    true,
  );
  await claim.getByLabel("Motivazione").fill("Trasferta prevista");
  await page.waitForTimeout(400);
  await check(page, "claim");
  await claim.getByRole("button", { name: "Approva" }).click();
  await claim
    .getByRole("button", { name: "Conferma accesso" })
    .or(claim.getByText("Ora passa al rimborso"))
    .first()
    .waitFor();
  if (
    await claim.getByRole("button", { name: "Conferma accesso" }).isVisible()
  ) {
    await claim.getByRole("button", { name: "Conferma accesso" }).click();
    await claim
      .getByRole("button", { name: "Conferma accesso" })
      .waitFor({ state: "detached" });
    await claim.getByRole("button", { name: "Approva" }).click();
  }
  await claim.getByText("Ora passa al rimborso").waitFor();
  await queue.getByText("1 in attesa").waitFor();
  await page.goto(origin + "/settimana?w=" + workspace);

  // The other weeks, the dark theme and links to the previous screens work.
  await page.getByRole("button", { name: "Settimana successiva" }).click();
  await page.getByRole("button", { name: "Oggi", exact: true }).click();
  await page.getByRole("button", { name: "Profilo di" }).click();
  await page.getByRole("button", { name: "Passa al tema scuro" }).click();
  await page.keyboard.press("Escape");
  await check(page, "week-dark");
  await entry("Preparare la revisione accessi").click();
  await taskSheet.getByRole("link", { name: "Scheda completa" }).click();
  await page
    .getByRole("dialog")
    .getByText("Preparare la revisione accessi")
    .or(
      page.locator(
        'dialog[open] input[value="Preparare la revisione accessi"]',
      ),
    )
    .first()
    .waitFor();
  await page.goto(origin + "/?w=" + workspace + "&area=agenda");
  await page.getByRole("heading", { name: "Agenda" }).first().waitFor();
  await page
    .getByRole("navigation", { name: "Navigazione principale" })
    .getByRole("link", { name: "Settimana" })
    .click();
  await queue.getByText("1 in attesa").waitFor();

  // Phones show one day, one sheet or the queue at a time.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin + "/settimana?w=" + workspace);
  await entry("Impegno personale").waitFor();
  await check(page, "phone-day");
  await entry("Impegno personale").click();
  await sheet("Impegno personale").getByText("Solo tu").waitFor();
  await check(page, "phone-sheet");
  await page.goBack();
  await page.getByRole("button", { name: "Tocca a te" }).click();
  await queue.getByRole("heading", { name: "Tocca a te" }).waitFor();
  await check(page, "phone-queue");
  await page.getByRole("button", { name: "Aree" }).click();
  await page.getByRole("button", { name: "Passa al tema chiaro" }).waitFor();
  await check(page, "phone-areas");

  // A reader without a session comes back after signing in.
  const visitor = await browser.newPage();
  await visitor.goto(origin + "/settimana?day=" + today);
  await visitor.waitForURL(/\/settimana\?.*w=/);
  await visitor.getByText("Tocca a te").first().waitFor();

  assert.deepEqual(problems, []);
  console.log(
    "PASS week grid, stacked sheets, task and calendar changes, invitations, expense approval, previous screens, sign-in return, phone layout and accessibility.",
  );
} finally {
  await browser.close();
  await owner.end();
}
