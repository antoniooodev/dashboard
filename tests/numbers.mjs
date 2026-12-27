// Checks the indicators and the activity report: what each role sees, the
// filters, the chart, the table, the file and a second workspace.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  addDays,
  check,
  finish,
  origin,
  owner,
  problems,
  signIn,
  watch,
} from "./helpers/faldone.mjs";

try {
  const lia = await signIn();
  const ada = await signIn();
  const { workspaces, timezone } = await lia.call("GET", "me");
  const workspace = workspaces.find(({ name }) => name === "Studio Atlas").id;
  const other = workspaces.find(({ id }) => id !== workspace);
  const base = "workspaces/" + workspace;
  const { projects } = await lia.call("GET", base + "/overview");
  const { id: portal } = projects.find(
    ({ name }) => name === "Portale clienti",
  );
  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [workspace, ada.id],
  );
  const team = crypto.randomUUID();
  await owner.query(
    "INSERT INTO workspace_teams(workspace_id,id,name) VALUES($1,$2,'Squadra sintetica')",
    [workspace, team],
  );
  await owner.query(
    "UPDATE projects SET workspace_team_id=$3 WHERE workspace_id=$1 AND id=$2",
    [workspace, portal, team],
  );
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(
    new Date(),
  );
  const add = (person, title, due) =>
    person.create(base + "/tasks", {
      title,
      project_id: portal,
      due,
      priority: "Media",
    });
  await add(lia, "In ritardo sintetica", addDays(today, -2));
  const done = await add(lia, "Finita sintetica", today);
  await lia.call("PATCH", `${base}/tasks/${done.id}`, {
    status: "done",
    version: done.version ?? 1,
  });

  const read = (person, parameters) =>
    person.call(
      "GET",
      `${base}/overview/reports?` + new URLSearchParams(parameters),
    );
  const month = { from: addDays(today, -29), through: today };
  const expected = await read(lia, month);
  const scoped = await read(lia, { ...month, project: portal });
  assert.ok(scoped.created >= 2 && scoped.completed >= 1);
  assert.notDeepEqual(expected, scoped);

  const page = await watch(lia.context);
  const report = page.getByRole("region", { name: "Come procede il lavoro" });
  const figure = (name) =>
    report.locator(".figures > div").filter({ hasText: name }).locator("dd");
  const shows = async ({ created, completed, scheduled }) => {
    for (const [name, value] of [
      ["Aggiunte nel periodo", created],
      ["Finite nel periodo", completed],
      ["Con la scadenza nel periodo", scheduled],
    ])
      await figure(name).getByText(String(value), { exact: true }).waitFor();
  };

  // The menu leads here, and each figure leads to what it counts.
  await page.goto(`${origin}/settimana?w=${workspace}`);
  await page
    .getByRole("navigation", { name: "Aree" })
    .getByRole("link", { name: "Numeri" })
    .click();
  await page.getByRole("heading", { name: "Numeri", level: 1 }).waitFor();
  const { metrics } = await lia.call("GET", base + "/overview");
  const card = (name, on = page) =>
    on.getByRole("region", { name, exact: true });
  const leads = (name) =>
    card(name).getByRole("link", { name: "Apri: " + name, exact: true });
  await card("Da fare")
    .getByText(String(metrics.tasks.open), { exact: true })
    .first()
    .waitFor();
  await shows(expected);
  await check(page, "numbers");
  await leads("Progetti").click();
  await page.waitForURL(/\/progetti\?/);
  await page.goBack();
  if (metrics.members) {
    await leads("Persone").click();
    await page.waitForURL(/\/amministrazione\?.*section=people/);
    await page.goBack();
  }

  // The reader chooses the cards and their order, only for themselves.
  const cards = () =>
    page
      .locator(".cards > li")
      .evaluateAll((all) => all.map(({ dataset }) => dataset.card));
  const usual = await cards();
  await page.getByRole("button", { name: "Disponi" }).click();
  await page.getByRole("button", { name: "Nascondi “Magazzino”" }).click();
  await page.getByRole("button", { name: "Sposta “Da fare” dopo" }).click();
  await check(page, "numbers-arrange");
  await page.getByRole("button", { name: "Fatto", exact: true }).click();
  await page.getByRole("button", { name: "Disponi" }).waitFor();
  await page.reload();
  await card("Da fare").waitFor();
  const [first, next, ...others] = usual;
  assert.deepEqual(await cards(), [
    next,
    first,
    ...others.filter((name) => name !== "stock"),
  ]);

  // Filters stay in the address.
  await report.getByLabel("Progetto").selectOption(portal);
  await shows(scoped);
  await page.waitForURL(new RegExp("project=" + portal));
  await report.getByLabel("Progetto").selectOption("");
  await report.getByLabel("Team").selectOption(team);
  await shows(await read(lia, { ...month, team }));
  await page.reload();
  await shows(await read(lia, { ...month, team }));
  assert.equal(await report.getByLabel("Team").inputValue(), team);

  // The chart reads with the pointer and with the keyboard.
  const plot = report.getByRole("group", { name: /Attività create/ });
  await plot.locator("li").last().hover();
  const reading = report.getByRole("status");
  await reading.getByText(/create, .* completate/).waitFor();
  await page.mouse.move(0, 0);
  await reading.getByText("Indica una colonna").waitFor();
  await plot.focus();
  await page.keyboard.press("ArrowRight");
  await reading.getByText(/: \d+ create/).waitFor();
  await report.getByRole("button", { name: "90 giorni" }).click();
  await shows(
    await read(lia, { from: addDays(today, -89), through: today, team }),
  );
  await check(page, "numbers-weeks");

  // Chosen days: a wrong period explains itself and changes nothing.
  await report.getByRole("button", { name: "Scegli le date" }).click();
  await report.getByLabel("Dal").fill(addDays(today, -500));
  await report.getByRole("button", { name: "Mostra", exact: true }).click();
  await report.getByText(/un anno al massimo/).waitFor();
  await report.getByLabel("Dal").fill(addDays(today, -300));
  await report.getByRole("button", { name: "Mostra", exact: true }).click();
  const long = { from: addDays(today, -300), through: today, team };
  await page.waitForURL(new RegExp("from=" + long.from));
  await shows(await read(lia, long));
  await report.getByRole("button", { name: "Mostra la tabella" }).click();
  await report.getByRole("columnheader", { name: "Tempo stimato" }).waitFor();
  await check(page, "numbers-table");
  const saved = page.waitForEvent("download");
  await report.getByRole("button", { name: "Scarica i giorni" }).click();
  const lines = (await readFile(await (await saved).path(), "utf8"))
    .trim()
    .split("\r\n");
  assert.equal(lines.length, 302);
  const total = lines
    .slice(1)
    .reduce((sum, line) => sum + Number(line.split(",")[1]), 0);
  assert.equal(total, (await read(lia, long)).created);

  // A project leads to its own numbers.
  await page.goto(`${origin}/progetti?w=${workspace}&project=${portal}`);
  await page.getByRole("main").getByRole("link", { name: "Numeri" }).click();
  await shows(scoped);
  assert.equal(await report.getByLabel("Progetto").inputValue(), portal);

  // A colleague without delegations sees neither people nor private tasks.
  const colleague = await watch(ada.context);
  await colleague.goto(`${origin}/numeri?w=${workspace}`);
  await card("Da fare", colleague).waitFor();
  assert.equal(await card("Persone", colleague).count(), 0);
  const limited = await read(ada, month);
  assert.ok(limited.created < expected.created);
  await colleague
    .locator(".figures > div")
    .filter({ hasText: "Aggiunte nel periodo" })
    .getByText(String(limited.created), { exact: true })
    .waitFor();
  // A team that no longer exists says so, and the filter still works.
  await colleague.goto(
    `${origin}/numeri?w=${workspace}&team=${crypto.randomUUID()}`,
  );
  await colleague.getByText(/non è più disponibile. Scegline/).waitFor();
  await colleague.getByLabel("Team").selectOption("");
  await colleague.getByText("Aggiunte nel periodo").waitFor();

  // The second workspace has its own numbers and forgets the filters.
  await page.goto(`${origin}/numeri?w=${other.id}&project=${portal}`);
  await page.getByText(/non è più disponibile. Scegline/).waitFor();
  await page.goto(`${origin}/numeri?w=${other.id}`);
  await page.getByText("Nessuna attività creata o completata").waitFor();
  await check(page, "numbers-empty");

  // A failure keeps the indicators and can be tried again.
  await page.route("**/overview/reports?*", (route) =>
    route.fulfill({ status: 503 }),
  );
  await page.goto(`${origin}/numeri?w=${workspace}`);
  await report.getByText("Non riesco a caricare il report.").waitFor();
  await page.unroute("**/overview/reports?*");
  await report.getByRole("button", { name: "Riprova" }).click();
  await shows(expected);

  await page.emulateMedia({ colorScheme: "dark" });
  await check(page, "numbers-dark");
  await page.setViewportSize({ width: 390, height: 844 });
  await check(page, "numbers-phone");
  await report.scrollIntoViewIfNeeded();
  await page.emulateMedia({ colorScheme: "light" });
  await plot.scrollIntoViewIfNeeded();
  await check(page, "numbers-phone-chart");

  assert.deepEqual(
    problems.filter((problem) => !/status of (404|503)/.test(problem)),
    [],
  );
  console.log(
    "PASS indicators and their links, limits by role, periods, project and team, chart with pointer and keyboard, table, file, second workspace, failure, dark theme, phone layout and accessibility.",
  );
} finally {
  await finish();
}
