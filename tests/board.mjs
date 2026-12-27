// Exercises the Lavagna screen against a running local development service.
import assert from "node:assert/strict";
import {
  addDays,
  check,
  finish,
  newVisitor,
  origin,
  owner,
  problems,
  signIn,
  watch,
} from "./helpers/faldone.mjs";

async function until(ready, tries = 60) {
  for (let left = tries; left > 0; left--) {
    if (await ready()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail("The expected state never came.");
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
    due: addDays(today, -3),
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

  // A tree of its own: a part, and a task that waits for it.
  const part = await reader.create(base + "/tasks", {
    title: "Scrivere le regole",
    project_id: portal,
    due: addDays(today, 2),
    priority: "Alta",
    parent_id: task.id,
  });
  const after = await reader.create(base + "/tasks", {
    title: "Pubblicare le regole",
    project_id: portal,
    due: addDays(today, 1),
    priority: "Media",
  });
  await reader.create(`${base}/tasks/${after.id}/relationships/dependencies`, {
    task_id: part.id,
  });

  // The peer submits hours on a project that the reader leads.
  await owner.query(
    "INSERT INTO project_members(workspace_id,project_id,user_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
    [workspace, portal, peer.id],
  );
  const tested = await peer.create(base + "/tasks", {
    title: "Provare i componenti",
    project_id: portal,
    due: today,
    priority: "Media",
    share_with_project: true,
  });
  await peer.create(`${base}/tasks/${tested.id}/work-logs`, {
    worked_on: today,
    minutes: 150,
    submit: true,
  });

  const page = await watch(reader.context);
  const board = page.getByRole("region", { name: "Lavagna" });
  const queue = page.getByRole("complementary", { name: "Tocca a te" });
  const sheet = (name) => page.getByRole("region", { name, exact: true });
  const card = (id) => board.locator(`[data-card="${id}"]`);
  const entry = (name) =>
    board.getByRole("button", { name, exact: true }).first();

  await page.goto(origin + "/settimana");
  await queue.getByText("4 in attesa").waitFor();
  const late = card("project:" + portal)
    .locator("xpath=..")
    .locator(".board-card", { hasText: "Raccogliere i pareri" });
  await late.getByText(/^in ritardo da/).waitFor();
  await card("task:" + after.id)
    .getByText("aspetta 1 attività")
    .waitFor();
  await card("task:" + task.id)
    .getByText("0 su 1 fatte")
    .waitFor();
  await card("task:" + task.id)
    .getByText("Decisioni sul login")
    .waitFor();
  await entry("Impegno personale").waitFor();
  await entry("Prova dei componenti").waitFor();
  assert.equal(await board.locator(".board-lines .arrow.wait").count(), 1);
  await check(page, "board");

  // No card covers another one.
  const boxes = await board
    .locator(".board-card")
    .evaluateAll((cards) =>
      cards.map((element) => element.getBoundingClientRect().toJSON()),
    );
  boxes.forEach((one, index) => {
    for (const other of boxes.slice(index + 1))
      assert.ok(
        one.right <= other.left ||
          other.right <= one.left ||
          one.bottom <= other.top ||
          other.bottom <= one.top,
        "Two cards overlap.",
      );
  });

  // A task opens beside the board, and its note opens beside the task.
  await entry("Preparare la revisione accessi").click();
  const taskSheet = sheet("Preparare la revisione accessi");
  await taskSheet.getByLabel(steps[0]).check();
  await taskSheet.getByRole("button", { name: "In corso" }).click();
  await taskSheet
    .getByRole("button", { name: "In corso", pressed: true })
    .waitFor();
  await check(page, "task");
  await taskSheet.getByRole("button", { name: /^Decisioni sul login/ }).click();
  await sheet("Decisioni sul login").getByText("Una sola pagina").waitFor();
  await page.getByRole("button", { name: "Torna a Lavagna" }).waitFor();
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
  await page.waitForFunction(
    (opens) => document.activeElement?.dataset.opens === opens,
    "task:" + task.id,
  );

  // A finished task leaves the board, and can come back.
  const finish = page.getByRole("button", {
    name: "Scrivere le regole: completata",
  });
  await finish.click();
  await card("task:" + part.id).waitFor({ state: "detached" });
  await card("task:" + task.id)
    .getByText("1 su 1 fatte")
    .waitFor();
  await board.getByText("“Scrivere le regole” è completata.").waitFor();
  await board.getByRole("button", { name: "Annulla" }).click();
  await card("task:" + part.id).waitFor();
  await board.getByRole("button", { name: "Anche completate" }).click();
  await finish.click();
  await board
    .getByRole("button", {
      name: "Scrivere le regole: completata",
      pressed: true,
    })
    .waitFor();
  assert.equal(await board.locator(".board-lines .arrow.ready").count(), 1);
  await finish.click();
  await board
    .getByRole("button", {
      name: "Scrivere le regole: completata",
      pressed: false,
    })
    .waitFor();
  await board.getByRole("button", { name: "Anche completate" }).click();

  // A card dropped on another one becomes a part of it, with its branch.
  const parentOf = async (id) =>
    (await reader.call("GET", `${base}/tasks/${id}/relationships`)).parent
      ?.task_id ?? null;
  const settle = () =>
    page.waitForFunction(() => !document.querySelector(".board[data-gliding]"));
  async function drag(from, to) {
    await settle();
    const [start, end] = [
      await card(from).locator(".board-facts").boundingBox(),
      await card(to).boundingBox(),
    ];
    await page.mouse.move(start.x + start.width - 4, start.y + 4);
    await page.mouse.down();
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, {
      steps: 8,
    });
    await card(to).and(page.locator("[data-target]")).waitFor();
    await page.mouse.up();
  }
  await board
    .getByRole("combobox", { name: "Progetto" })
    .selectOption({ label: "Portale clienti" });
  await card("project:" + design).waitFor({ state: "detached" });
  await drag("task:" + after.id, "task:" + task.id);
  await board
    .getByText(
      "“Pubblicare le regole” ora fa parte di “Preparare la revisione accessi”.",
    )
    .waitFor();
  assert.equal(await parentOf(after.id), task.id);
  await board.getByRole("button", { name: "Annulla" }).click();
  await until(async () => (await parentOf(after.id)) === null);

  // A folded branch says how many cards it holds, also after a new visit.
  await card("task:" + task.id).hover();
  await board
    .getByRole("button", {
      name: "Chiudi il ramo di Preparare la revisione accessi",
    })
    .click();
  await card("task:" + part.id).waitFor({ state: "detached" });
  await page.reload();
  const unfold = board.getByRole("button", {
    name: "Apri il ramo di Preparare la revisione accessi",
  });
  assert.equal(await unfold.textContent(), "1");
  await unfold.click();
  await card("task:" + part.id).waitFor();

  // What is added elsewhere shows without a reload.
  const arrived = await reader.create(base + "/tasks", {
    title: "Rivedere le icone",
    project_id: portal,
    due: today,
    priority: "Media",
  });
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await card("task:" + arrived.id).waitFor();

  // The view moves, changes size and comes back.
  const size = board.locator(".board-tools [role=status]");
  await board.getByRole("button", { name: "Più grande" }).click();
  const larger = await size.textContent();
  const place = await card("project:" + portal).boundingBox();
  const surface = await board.locator(".board").boundingBox();
  await page.mouse.move(surface.x + 30, surface.y + surface.height - 60);
  await page.mouse.wheel(0, 120);
  await until(
    async () =>
      Math.abs((await card("project:" + portal).boundingBox()).y - place.y) >
      60,
  );
  await board.getByRole("button", { name: "Vedi tutto" }).click();
  await until(async () => (await size.textContent()) !== larger);

  // A new task already knows its project, or the task it belongs to.
  const form = sheet("Nuova voce");
  await settle();
  await card("task:" + task.id).hover();
  await board
    .getByRole("button", {
      name: "Aggiungi un’attività a Preparare la revisione accessi",
    })
    .click();
  await form.getByText(/^Diventa una parte di/).waitFor();
  await form.getByLabel("Titolo").fill("Scrivere le risposte");
  await check(page, "create");
  await form.getByRole("button", { name: "Aggiungi", exact: true }).click();
  await sheet("Scrivere le risposte").waitFor();
  const { tasks } = await reader.call("GET", base + "/overview");
  const added = tasks.find(({ title }) => title === "Scrivere le risposte");
  assert.equal(added.project_id, portal);
  assert.equal(await parentOf(added.id), task.id);
  await page.keyboard.press("Escape");
  await board
    .getByRole("combobox", { name: "Progetto" })
    .selectOption({ label: "Tutti i progetti" });

  // Decisions leave the queue as soon as they are saved.
  await queue
    .getByRole("button", { name: "Partecipo a Prova dei componenti" })
    .click();
  await queue.getByText("Parteciperai a Prova dei componenti.").waitFor();
  await queue.getByText("3 in attesa").waitFor();
  const approveHours = queue.getByRole("button", {
    name: "Approva 2 ore 30 minuti su Provare i componenti",
  });
  const confirm = queue.getByRole("button", { name: "Conferma accesso" });
  const approved = queue.getByText(
    "Ore approvate: 2 ore 30 minuti su Provare i componenti.",
  );
  await approveHours.click();
  await confirm.or(approved).first().waitFor();
  if (await confirm.isVisible()) {
    await confirm.click();
    await confirm.waitFor({ state: "detached" });
    await approveHours.click();
  }
  await approved.waitFor();
  await queue.getByText("2 in attesa").waitFor();
  await queue.getByRole("button", { name: "Guarda e decidi" }).click();
  const claim = sheet("Treno Milano–Roma");
  await claim.getByText("148,50").waitFor();
  assert.equal(
    await claim.getByRole("button", { name: "Approva" }).isDisabled(),
    true,
  );
  await claim.getByLabel("Motivazione").fill("Trasferta prevista");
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

  // The dark theme keeps the same cards.
  await page.getByRole("button", { name: "Passa al tema scuro" }).click();
  await check(page, "board-dark");
  await entry("Preparare la revisione accessi").click();
  await taskSheet.getByRole("button", { name: "Commenti" }).waitFor();
  await page.keyboard.press("Escape");
  await queue.getByText("1 in attesa").waitFor();

  // Phones show the trees as a list, one sheet or the queue at a time.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin + "/settimana?w=" + workspace);
  await entry("Impegno personale").waitFor();
  await check(page, "phone-board");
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
  const visitor = await (await newVisitor()).newPage();
  await visitor.goto(origin + "/settimana");
  await visitor.waitForURL(/\/settimana\?.*w=/);
  await visitor.getByText("Tocca a te").first().waitFor();

  assert.deepEqual(problems, []);
  console.log(
    "PASS trees, dependencies, moved and finished cards, folded branches, view, stacked sheets, invitations, hours and expense approval, sign-in return, phone layout and accessibility.",
  );
} finally {
  await finish();
}
