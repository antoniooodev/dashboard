// Checks the search from every screen: results of each module, keys and creation.
import assert from "node:assert/strict";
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

const today = new Date().toISOString().slice(0, 10);

try {
  const reader = await signIn();
  const colleague = await signIn();
  const workspaces = (await reader.call("GET", "me")).workspaces;
  const workspace = workspaces.find(({ name }) => name === "Studio Atlas").id;
  const base = "workspaces/" + workspace;
  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [workspace, colleague.id],
  );
  const { projects, modules } = await reader.call("GET", base + "/overview");
  const { id: portal } = projects.find(
    ({ name }) => name === "Portale clienti",
  );
  const task = await reader.create(base + "/tasks", {
    title: "Verificare il quarzo",
    project_id: portal,
    due: addDays(today, 3),
    priority: "Media",
  });
  await reader.create(base + "/tasks", {
    title: "Quarzo da ordinare",
    project_id: portal,
    due: addDays(today, 5),
    priority: "Media",
  });
  await reader.create(base + "/notes", {
    parent_id: null,
    title: "Appunti di laboratorio",
    content: "Il campione di quarzo resta in magazzino.",
    tags: [],
  });
  await reader.create(base + "/calendar/events", {
    title: "Fiera del quarzo",
    kind: "all_day",
    event_day: addDays(today, 1),
    visibility: "personal",
  });
  const starts = Date.parse(addDays(today, 1) + "T09:00:00Z");
  const meeting =
    modules.meetings &&
    (await reader.create(base + "/meetings", {
      title: "Riunione sul quarzo",
      agenda: "",
      project_id: portal,
      starts_at: new Date(starts).toISOString(),
      ends_at: new Date(starts + 3_600_000).toISOString(),
      time_zone: "Europe/Rome",
      participant_ids: [],
      e2ee: false,
    }));
  const folder = `${base}/storage/folders/${crypto.randomUUID()}`;
  if (modules.storage) {
    await reader.call("PUT", folder, {
      name: "Laboratorio",
      scope: "personal",
      access_mode: "read",
      revision: 0,
    });
    await reader.call("PUT", `${folder}/files/${crypto.randomUUID()}`, {
      filename: "quarzo.txt",
      data: Buffer.from("Scheda sintetica").toString("base64"),
    });
  }
  const { items: threads } = await reader.chat("GET", base + "/threads");
  const thread = threads.find(({ project_id }) => project_id === portal);
  const { seq } = await reader.chat(
    "POST",
    `${base}/threads/${thread.id}/messages`,
    { id: crypto.randomUUID(), body: "Domani arriva il quarzo rosa" },
  );

  const page = await watch(reader.context);
  const field = page.getByRole("searchbox", { name: "Cerca o crea" });
  const results = page.getByRole("region", { name: "Risultati" });
  const group = (name) => results.getByRole("region", { name, exact: true });
  const filters = page.getByRole("group", { name: "Che cosa" });
  const sheet = (name) => page.getByRole("region", { name, exact: true });
  const focused = () => page.evaluate(() => document.activeElement.textContent);

  // The shortcut opens the search over any screen, ready for typing.
  await page.goto(`${origin}/agenda?w=${workspace}&view=month`);
  await page.getByRole("link", { name: "Agenda", exact: true }).waitFor();
  await page.getByRole("heading", { level: 1 }).waitFor();
  const finder = page.getByRole("dialog", { name: "Cerca", exact: true });
  const calendar = page.url();
  await page.keyboard.press("ControlOrMeta+k");
  await field.waitFor();
  assert.ok(await field.evaluate((input) => input === document.activeElement));
  await finder
    .getByRole("region", { name: "Vai a un progetto" })
    .getByRole("link", { name: /^Portale clienti/ })
    .waitFor();
  await check(page, "finder-empty");

  // It answers while the reader types and opens a result beside the screen.
  await page.keyboard.type("quarzo");
  const found = finder.getByRole("region", { name: "Attività", exact: true });
  await found.getByRole("button", { name: /^Verificare il quarzo/ }).waitFor();
  await finder
    .getByRole("region", { name: "Note", exact: true })
    .getByRole("button", { name: /^Appunti di laboratorio/ })
    .waitFor();
  assert.equal(page.url(), calendar, "Typing must leave the screen as it is.");
  await check(page, "finder");
  await page.keyboard.press("Escape");
  await finder.waitFor({ state: "hidden" });
  await page.getByRole("link", { name: "Cerca", exact: true }).click();
  assert.equal(await field.inputValue(), "", "Each search must start empty.");
  await field.fill("quarzo");
  await found.getByRole("button", { name: /^Verificare il quarzo/ }).waitFor();
  await page.keyboard.press("Enter");
  await finder.waitFor({ state: "hidden" });
  await sheet("Quarzo da ordinare").getByLabel("Scadenza").waitFor();
  assert.match(page.url(), /\/agenda\?.*view=month/);
  await page.keyboard.press("Escape");
  await sheet("Quarzo da ordinare").waitFor({ state: "detached" });

  // Its text becomes a title, or stays on a page of its own.
  await page.keyboard.press("ControlOrMeta+k");
  await field.fill("Ordinare il feldspato");
  await finder
    .getByRole("region", { name: "Crea" })
    .getByRole("button", { name: "Attività" })
    .click();
  assert.equal(
    await sheet("Nuova attività").getByLabel("Titolo").inputValue(),
    "Ordinare il feldspato",
  );
  await page.keyboard.press("Escape");
  await sheet("Nuova attività").waitFor({ state: "detached" });
  await page.keyboard.press("ControlOrMeta+k");
  await field.fill("quarzo");
  await finder
    .getByRole("link", { name: "Tieni questi risultati su una pagina" })
    .click();
  await page.waitForURL(/\/cerca\?.*q=quarzo/);
  await group("Attività").waitFor();
  await field.fill("");
  await group("Vai a un progetto").waitFor();
  await check(page, "search-empty");
  await field.focus();

  // One text finds every module, and each kind has its own group.
  await page.keyboard.type("QUARZO");
  for (const [name, title] of [
    ["Attività", /^Quarzo da ordinare.*Portale clienti/],
    ["Attività", /^Verificare il quarzo/],
    ["Note", /^Appunti di laboratorio.*campione di quarzo resta/],
    ["Appuntamenti", /^Fiera del quarzo.*tutto il giorno/],
    ["Messaggi", /^Domani arriva il quarzo rosa.*Portale clienti/],
    ...(meeting ? [["Riunioni", /^Riunione sul quarzo.*Portale clienti/]] : []),
    ...(modules.storage ? [["File", /^quarzo\.txt.*Laboratorio/]] : []),
  ])
    await group(name)
      .getByRole(["Messaggi", "Riunioni"].includes(name) ? "link" : "button", {
        name: title,
      })
      .waitFor();
  assert.equal(
    await group("Appuntamenti").getByText("Riunione sul quarzo").count(),
    0,
  );
  assert.equal(
    await group("Attività").locator("mark").first().textContent(),
    "Quarzo",
  );
  await results
    .getByText(
      5 + Number(Boolean(meeting)) + Number(modules.storage) + " risultati.",
      { exact: true },
    )
    .waitFor();
  assert.equal(new URL(page.url()).searchParams.get("q"), "QUARZO");
  await check(page, "search");

  // Arrows reach the results, and Enter opens one beside the list.
  await page.keyboard.press("ArrowDown");
  assert.match(await focused(), /^Quarzo da ordinare/);
  await page.keyboard.press("ArrowDown");
  assert.match(await focused(), /^Verificare il quarzo/);
  await page.keyboard.press("Enter");
  await sheet("Verificare il quarzo").getByLabel("Scadenza").waitFor();
  assert.equal(
    new URL(page.url()).searchParams.get("sheet"),
    "task:" + task.id,
  );
  await check(page, "search-sheet");
  await page.keyboard.press("Escape");
  await sheet("Verificare il quarzo").waitFor({ state: "detached" });
  assert.match(await focused(), /^Verificare il quarzo/);
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  assert.ok(await field.evaluate((input) => input === document.activeElement));

  // A kind can show alone. Text without results offers to create it.
  await filters.getByRole("button", { name: /^Note 1/ }).click();
  await group("Attività").waitFor({ state: "detached" });
  assert.equal(
    await filters.getByRole("button", { name: /^Progetti/ }).count(),
    0,
    "A kind without results must not take up room.",
  );
  await filters.getByRole("button", { name: "Tutto" }).click();
  await group("Messaggi").getByRole("link").click();
  await page.waitForURL(
    (url) => url.searchParams.get("message") === String(seq),
  );
  await page.getByText("Domani arriva il quarzo rosa").first().waitFor();
  await page.goBack();
  await group("Messaggi").waitFor();
  assert.equal(await field.inputValue(), "QUARZO");

  // Long lists show a few results, then every page.
  await owner.query(
    `INSERT INTO tasks(workspace_id,id,owner_id,project_id,title,due,priority)
     SELECT $1,gen_random_uuid(),$2,$3,'Turno marmo ' || n,$4,'Media' FROM generate_series(1,34) n`,
    [workspace, reader.id, portal, today],
  );
  await field.fill("marmo");
  await filters.getByRole("button", { name: "Attività 30 o più" }).waitFor();
  assert.equal(await group("Attività").getByRole("listitem").count(), 5);
  await group("Attività")
    .getByRole("button", { name: "Tutte le attività" })
    .click();
  await group("Attività").getByRole("listitem").nth(29).waitFor();
  assert.equal(await group("Attività").getByRole("listitem").count(), 30);
  await group("Attività")
    .getByRole("button", { name: "Mostra altri risultati" })
    .click();
  await group("Attività").getByRole("listitem").nth(33).waitFor();
  assert.equal(await group("Attività").getByRole("listitem").count(), 34);
  await filters.getByRole("button", { name: "Tutto" }).click();

  // The typed text becomes the title of what the reader creates.
  const create = results.getByRole("region", { name: "Crea" });
  await field.fill("Lucidare <il> basalto 50%");
  await results.getByText("Nessun risultato.", { exact: true }).waitFor();
  await create.getByRole("button", { name: "Attività" }).click();
  const form = sheet("Nuova attività");
  assert.equal(
    await form.getByLabel("Titolo").inputValue(),
    "Lucidare <il> basalto 50%",
  );
  await form.getByLabel("Progetto").selectOption({ label: "Portale clienti" });
  await form.getByRole("button", { name: "Domani" }).click();
  await check(page, "search-create");
  await form.getByRole("button", { name: "Aggiungi" }).click();
  await sheet("Lucidare <il> basalto 50%").getByLabel("Scadenza").waitFor();
  await group("Attività")
    .getByRole("button", { name: /^Lucidare <il> basalto 50%/ })
    .waitFor();
  await page.keyboard.press("Escape");
  await sheet("Lucidare <il> basalto 50%").waitFor({ state: "detached" });
  await field.fill("Diario del basalto");
  for (const [button, name, label] of [
    ["Appuntamento", "Nuovo appuntamento", "Titolo"],
    ["Nota", "Nuovo documento", "Titolo"],
    ["Spesa", "Nuova spesa", "Per cosa"],
    ...(meeting ? [["Riunione", "Nuova riunione", "Titolo"]] : []),
  ]) {
    await create.getByRole("button", { name: button }).click();
    assert.equal(
      await sheet(name).getByLabel(label).inputValue(),
      "Diario del basalto",
    );
    await page.keyboard.press("Escape");
    await sheet(name).waitFor({ state: "detached" });
  }

  // Closing returns to the screen that the search covered.
  await page.keyboard.press("Escape");
  await page.waitForURL(/\/agenda\?.*view=month/);

  // Another workspace answers with its own content only.
  const other = workspaces.find(({ id }) => id !== workspace);
  await page.goto(`${origin}/cerca?w=${workspace}&q=quarzo`);
  await group("Attività").waitFor();
  await page
    .getByLabel("Workspace in cui cercare")
    .selectOption({ label: other.name });
  await results.getByText("Nessun risultato.", { exact: true }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("w"), other.id);

  // A colleague of the same workspace finds none of the private items.
  const desk = await watch(colleague.context);
  await desk.goto(`${origin}/cerca?w=${workspace}&q=quarzo`);
  await desk.getByText("Nessun risultato.", { exact: true }).waitFor();

  // A failure is explained and can be repeated.
  await page.route("**/search/groups?*", (route) => route.abort());
  await page.goto(`${origin}/cerca?w=${workspace}&q=quarzo`);
  await results.getByText("La ricerca non risponde.").waitFor();
  await page.unroute("**/search/groups?*");
  await results.getByRole("button", { name: "Riprova" }).click();
  await group("Attività").waitFor();
  problems.splice(
    0,
    problems.length,
    ...problems.filter((problem) => !problem.includes("/search/groups?")),
  );

  // Dark theme and phones.
  await page.evaluate(() => localStorage.setItem("theme", "dark"));
  await page.reload();
  await group("Attività").getByRole("button").first().click();
  await sheet("Quarzo da ordinare").getByLabel("Scadenza").waitFor();
  await check(page, "search-dark");
  await page.setViewportSize({ width: 390, height: 844 });
  await check(page, "phone-search-sheet");
  await page.goBack();
  await group("Attività").waitFor();
  await check(page, "phone-search");
  await page.getByRole("button", { name: "Aree" }).click();
  await page.getByRole("heading", { name: "Aree" }).waitFor();
  await page.getByRole("button", { name: "Cerca" }).click();
  await group("Attività").waitFor();

  assert.deepEqual(problems, []);
  console.log(
    "PASS shortcut and return, results of every module, keyboard, filters, paging, creation, workspaces, private items, failure, dark theme, phone layout and accessibility.",
  );
} finally {
  await finish();
}
