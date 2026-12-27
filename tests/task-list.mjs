// Checks the list of tasks of every project: filters, views, the quick line and
// changes to several tasks, with a colleague, a workflow and a second workspace.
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

try {
  const lia = await signIn();
  const ada = await signIn();
  const { workspaces } = await lia.call("GET", "me");
  const workspace = workspaces.find(({ name }) => name === "Studio Atlas").id;
  const other = workspaces.find(({ id }) => id !== workspace);
  const base = "workspaces/" + workspace;
  const { projects } = await lia.call("GET", base + "/overview");
  const { id: portal } = projects.find(
    ({ name }) => name === "Portale clienti",
  );
  const second = projects.find(({ id, joined }) => joined && id !== portal);
  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [workspace, ada.id],
  );
  await owner.query("INSERT INTO project_members VALUES($1,$2,$3)", [
    workspace,
    portal,
    ada.id,
  ]);
  const today = new Date().toISOString().slice(0, 10);
  const mark = ada.id.slice(0, 4);
  const add = (person, title, fields = {}) =>
    person.create(base + "/tasks", {
      title: `${title} ${mark}`,
      project_id: portal,
      due: addDays(today, 20),
      priority: "Media",
      ...fields,
    });
  const status = (person, id, state, version) =>
    person.context.request.patch(`${origin}/api/v1/${base}/tasks/${id}`, {
      headers: { Origin: origin },
      data: { status: state, version },
    });
  await add(lia, "Rivedere il contratto", {
    due: addDays(today, -3),
    priority: "Urgente",
  });
  await add(lia, "Chiamare il fornitore", { due: today });
  const plan = await add(lia, "Preparare il piano", {
    starts_on: addDays(today, 2),
  });
  await add(lia, "Ordinare le schede", { project_id: second.id });
  // Nobody else may see these.
  await add(ada, "Lavoro di Ada");

  const page = await watch(lia.context);
  const list = page.getByRole("region", { name: "Attività", exact: true });
  const group = (name) => list.getByRole("region", { name, exact: true });
  const row = (title) =>
    list.getByRole("listitem").filter({ hasText: `${title} ${mark}` });
  const state = (title) => row(title).getByRole("combobox");
  const pick = (title) => row(title).getByRole("checkbox").check();
  /** Typed text and address changes reach the list after a moment. */
  const counts = async (expected) => {
    const items = list.getByRole("listitem");
    for (let turn = 0; turn < 50 && (await items.count()) !== expected; turn++)
      await page.waitForTimeout(50);
    assert.equal(await items.count(), expected);
  };
  const choice = list.getByRole("group", { name: "Attività scelte" });

  await page.goto(`${origin}/settimana?w=${workspace}`);
  await page
    .getByRole("navigation")
    .first()
    .getByRole("link", { name: "Attività" })
    .click();
  await page.waitForURL(/\/attivita/);
  await group("In ritardo").getByText("Rivedere il contratto").waitFor();
  await group("Oggi").getByText("Chiamare il fornitore").waitFor();
  // Beyond the next week the days gather in their month.
  await list.getByText(`Preparare il piano ${mark}`).waitFor();
  assert.equal(await list.getByText("Lavoro di Ada").count(), 0);
  await check(page, "work-list");

  // Filters live in the address and survive a new load.
  await list.getByLabel("Cerca nei titoli").fill(mark);
  await page.waitForURL(/query=/);
  await counts(4);
  await list.getByLabel("Priorità", { exact: true }).selectOption("Urgente");
  await counts(1);
  await page.reload();
  await row("Rivedere il contratto").waitFor();
  await counts(1);
  await list.getByLabel("Priorità", { exact: true }).selectOption("");
  await list
    .getByLabel("Progetto", { exact: true })
    .selectOption({ label: second.name });
  await counts(1);
  await row("Ordinare le schede").waitFor();
  await list.getByLabel("Progetto", { exact: true }).selectOption("");

  // One task changes in its row, and opens beside the list.
  await state("Chiamare il fornitore").selectOption("in_progress");
  await list.getByText("Un’attività spostata in “In corso”.").waitFor();
  await row("Preparare il piano").getByRole("button").click();
  await page
    .getByRole("dialog", { name: `Preparare il piano ${mark}` })
    .waitFor();
  await check(page, "work-sheet");
  await page.keyboard.press("Escape");

  // A task changed elsewhere stops alone and stays chosen.
  await list.getByRole("button", { name: "Seleziona", exact: true }).click();
  await pick("Preparare il piano");
  await pick("Rivedere il contratto");
  await choice.getByText("2 selezionate").waitFor();
  await check(page, "work-choice");
  assert.ok((await status(lia, plan.id, "in_review", 1)).ok());
  await choice.getByRole("combobox").selectOption("done");
  await list.getByText("Un’attività spostata in “Completata”.").waitFor();
  await list
    .getByRole("alert")
    .filter({ hasText: "Preparare il piano" })
    .getByText(/nel frattempo è cambiata/)
    .waitFor();
  await choice.getByText("Una selezionata").waitFor();
  await row("Preparare il piano")
    .locator("option:checked", { hasText: "In revisione" })
    .waitFor({ state: "attached" });
  await check(page, "work-conflict");
  await choice.getByRole("combobox").selectOption("done");
  await choice.waitFor({ state: "detached" });
  await list.getByLabel("Quali attività").selectOption({ label: "Chiuse" });
  await row("Preparare il piano").waitFor();
  await counts(2);
  await list.getByLabel("Quali attività").selectOption({ label: "Aperte" });

  // The workflow of the workspace limits single and joint changes.
  const { taskWorkflow } = await lia.call("GET", base + "/overview");
  const workflow = (revision, blocked_transitions) =>
    lia.call("PUT", base + "/tasks/workflow", {
      revision,
      blocked_transitions,
    });
  await workflow(taskWorkflow.revision, ["todo:done"]);
  try {
    await page.reload();
    const blocked = (select) =>
      select.locator("option[value=done]").evaluate(({ disabled }) => disabled);
    await row("Ordinare le schede").waitFor();
    assert.equal(await blocked(state("Ordinare le schede")), true);
    assert.equal(await blocked(state("Chiamare il fornitore")), false);
    await list.getByRole("button", { name: "Seleziona", exact: true }).click();
    await pick("Ordinare le schede");
    await pick("Chiamare il fornitore");
    assert.equal(await blocked(choice.getByRole("combobox")), true);
    await choice.getByRole("button", { name: "Lascia stare" }).click();
  } finally {
    const now = await lia.call("GET", base + "/overview");
    await workflow(now.taskWorkflow.revision, taskWorkflow.blocked_transitions);
  }

  // The quick line fills the form. The address does not repeat the text.
  await list
    .getByLabel("Scrivi una nuova attività")
    .fill("Stampare le locandine #portale !alta domani");
  await list.getByText(/^Portale clienti, priorità alta, entro/).waitFor();
  await list.getByRole("button", { name: "Continua" }).click();
  const form = page.getByRole("dialog", { name: "Nuova attività" });
  assert.equal(
    await form.getByLabel("Titolo").inputValue(),
    "Stampare le locandine",
  );
  assert.ok(!page.url().includes("locandine"));
  await form.getByRole("button", { name: "Aggiungi", exact: true }).click();
  await page.getByRole("dialog", { name: "Stampare le locandine" }).waitFor();
  const { tasks } = await lia.call("GET", base + "/overview");
  const printed = tasks.find(({ title }) => title === "Stampare le locandine");
  assert.equal(printed.priority, "Alta");
  assert.equal(printed.project_id, portal);
  await page.keyboard.press("Escape");

  // The same tasks by state and over time.
  await list.getByRole("button", { name: "Per stato" }).click();
  await group("In corso").getByText("Chiamare il fornitore").waitFor();
  await check(page, "work-states");
  await list.getByRole("button", { name: "Nel tempo" }).click();
  await list.getByText("Ordinare le schede").first().waitFor();
  await check(page, "work-time");

  // A colleague sees only the own tasks and cannot change these.
  const colleague = await watch(ada.context);
  await colleague.goto(`${origin}/attivita?w=${workspace}`);
  await colleague.getByText(`Lavoro di Ada ${mark}`).waitFor();
  assert.equal(await colleague.getByText("Chiamare il fornitore").count(), 0);
  assert.equal((await status(ada, printed.id, "done", 1)).status(), 404);
  // Another workspace shows none of them.
  assert.ok(other, "The check needs a second workspace.");
  await page.goto(`${origin}/attivita?w=${other.id}`);
  await page.getByRole("heading", { name: "Attività", level: 1 }).waitFor();
  assert.equal(await page.getByText(mark).count(), 0);

  await page.goto(`${origin}/attivita?w=${workspace}&query=${mark}`);
  await row("Ordinare le schede").waitFor();
  await page.emulateMedia({ colorScheme: "dark" });
  await check(page, "work-dark");
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 390, height: 844 });
  await pick("Ordinare le schede");
  // At the end of the list the bar covers no row.
  await list
    .locator(".work-main")
    .evaluate((panel) => panel.scrollTo(0, panel.scrollHeight));
  await check(page, "work-phone");

  // The refused change of the busy task is part of the check.
  assert.deepEqual(
    problems.filter((problem) => !/status of 409 .*\/tasks\//.test(problem)),
    [],
  );
  console.log(
    "PASS filters, groups, single and joint changes, a concurrent change, the workflow, the quick line, states, time, a colleague, a second workspace, dark theme, phone layout and accessibility.",
  );
} finally {
  await finish();
}
