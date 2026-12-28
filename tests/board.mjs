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
  const queue = page.getByRole("complementary", { name: "Tocca a te" });
  const sheet = (name) => page.getByRole("dialog", { name, exact: true });
  // ToDoTree runs in its own frame, without the session of the reader.
  const frame = page.locator(".board-frame iframe");
  const tree = frame.contentFrame();
  const node = (text) => tree.locator(".node", { hasText: text }).first();
  const state = () => reader.call("GET", base + "/board");
  const named = async (title) =>
    (await state()).tasks.find((entry) => entry.title === title);
  /** The board waits a moment before it sends, and then reads again. */
  const settle = () => page.waitForTimeout(900);
  const press = async (text) => {
    // New branches can stand outside the view.
    await tree
      .getByRole("button", { name: /^Adatta l/ })
      .last()
      .click();
    await page.waitForTimeout(600);
    await node(text).click();
    await page.waitForTimeout(80);
  };

  await page.goto(origin + "/settimana");
  await queue.getByText("4 in attesa").waitFor();
  for (const title of [
    "Portale clienti",
    "Design system",
    "Raccogliere i pareri",
    "Preparare la revisione accessi",
    "Scrivere le regole",
    "Pubblicare le regole",
  ])
    await node(title).waitFor();
  assert.doesNotMatch(await frame.getAttribute("sandbox"), /same-origin/);
  await check(page, "board");

  // The queue goes away to leave its room to the board, also after a visit.
  const width = async () => (await frame.boundingBox()).width;
  const narrow = await width();
  await queue.getByRole("button", { name: "Riduci “Tocca a te”" }).click();
  await queue.waitFor({ state: "detached" });
  await until(async () => (await width()) > narrow + 200);
  await check(page, "board-alone");
  await page.reload();
  await node("Portale clienti").waitFor();
  assert.equal(await queue.count(), 0);
  await page.getByRole("button", { name: /^Tocca a te/ }).click();
  await queue.getByText("4 in attesa").waitFor();

  // The board opens large enough to read, and Fit shows every tree.
  const size = () =>
    node("Design system").evaluate(
      (element) =>
        element.getBoundingClientRect().height / element.offsetHeight,
    );
  assert.ok((await size()) >= 0.7, "The first tree must be readable.");
  await tree
    .getByRole("button", { name: /^Adatta l/ })
    .last()
    .click();
  await page.waitForTimeout(600);
  assert.ok((await size()) < 0.7, "Fit must show all the trees.");

  // A branch drawn on the board is a task, and its own branch a part of it.
  await press("Portale clienti");
  await page.keyboard.press("Tab");
  await page.keyboard.type("Rivedere le icone");
  await page.keyboard.press("Enter");
  await until(() => named("Rivedere le icone"));
  const drawn = await named("Rivedere le icone");
  assert.equal(drawn.project_id, portal);
  await settle();
  await press("Rivedere le icone");
  await page.keyboard.press("Tab");
  await page.keyboard.type("Icone del menu");
  await page.keyboard.press("Enter");
  const parentOf = async (id) =>
    (await reader.call("GET", `${base}/tasks/${id}/relationships`)).parent
      ?.task_id ?? null;
  await until(async () => {
    const part = await named("Icone del menu");
    return part && (await parentOf(part.id)) === drawn.id;
  });
  const menu = await named("Icone del menu");
  await settle();

  // The card of ToDoTree changes the same task.
  await node("Icone del menu").dblclick();
  await tree.locator("#c-title").fill("Icone della barra");
  await tree.locator("#c-prio [data-p='3']").click();
  await tree.locator("#c-add").fill("Raccogliere gli esempi");
  await page.keyboard.press("Enter");
  await tree.locator("#c-ok").click();
  await until(async () => {
    const saved = (await state()).tasks.find(({ id }) => id === menu.id);
    return (
      saved.title === "Icone della barra" &&
      saved.priority === "Alta" &&
      saved.steps[0]?.text === "Raccogliere gli esempi"
    );
  });
  await settle();

  // Done, undone, deleted and brought back.
  const statusOf = async (id) =>
    (await state()).tasks.find((entry) => entry.id === id)?.status;
  await node("Icone della barra").locator(".chk").click();
  await until(async () => (await statusOf(drawn.id)) === "done");
  await settle();
  await tree.locator("#undo").click();
  await until(async () => (await statusOf(menu.id)) !== "done");
  await settle();
  await press("Rivedere le icone");
  await page.keyboard.press("Delete");
  await until(async () => (await statusOf(menu.id)) === "cancelled");
  await settle();
  await page.keyboard.press("Control+z");
  await until(async () => ["todo", "active"].includes(await statusOf(menu.id)));
  await settle();

  // A project is not deleted from here, and the board says so.
  await press("Design system");
  await page.keyboard.press("Delete");
  await tree
    .locator("#toast")
    .getByText(/progett/i)
    .waitFor();
  await node("Design system").waitFor();

  // A tree that is no project belongs to the reader alone.
  await tree.locator("#newTree").click();
  await page.keyboard.type("Idee mie");
  await page.keyboard.press("Enter");
  await until(async () =>
    (await reader.call("GET", base + "/board/layout")).content.own?.some(
      ({ root }) => root.text === "Idee mie",
    ),
  );
  assert.ok(!(await named("Idee mie")));
  assert.ok(
    !JSON.stringify(await peer.call("GET", base + "/board/layout")).includes(
      "Idee mie",
    ),
  );

  // Another window saved meanwhile. No tree of either is lost, and the board
  // is the same after a visit to another area.
  const arrangement = () => reader.call("GET", base + "/board/layout");
  const other = await arrangement();
  await reader.call("PUT", base + "/board/layout", {
    revision: other.revision,
    content: {
      ...other.content,
      own: [
        ...other.content.own,
        {
          ...other.content.own[0],
          id: "elsewhere",
          root: {
            ...other.content.own[0].root,
            id: "elsewhere",
            text: "Da un’altra finestra",
            children: [],
          },
        },
      ],
    },
  });
  await tree.locator("#newTree").click();
  await page.keyboard.type("Terzo albero");
  await page.keyboard.press("Enter");
  const all = ["Idee mie", "Da un’altra finestra", "Terzo albero"];
  await until(async () => {
    const own = (await arrangement()).content.own.map(({ root }) => root.text);
    return all.every((name) => own.includes(name));
  });
  await page.getByRole("link", { name: "Attività" }).first().click();
  await page.waitForURL(/\/attivita/);
  await page.getByRole("link", { name: "Lavagna" }).first().click();
  for (const name of all) await node(name).waitFor();

  // What changes elsewhere shows without a reload.
  await reader.create(base + "/tasks", {
    title: "Arrivata da fuori",
    project_id: portal,
    due: today,
    priority: "Media",
  });
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await node("Arrivata da fuori").waitFor();

  // A task opens in a window over the board, and its note over the task.
  await press("Preparare la revisione accessi");
  await tree.locator(".forma-open").click();
  const taskSheet = sheet("Preparare la revisione accessi");
  await taskSheet.getByLabel(steps[0]).check();
  await taskSheet.getByRole("button", { name: "In corso" }).click();
  await taskSheet
    .getByRole("button", { name: "In corso", pressed: true })
    .waitFor();
  await check(page, "task");
  await taskSheet.getByRole("button", { name: /^Decisioni sul login/ }).click();
  await sheet("Decisioni sul login").getByText("Una sola pagina").waitFor();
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

  // The bar of the board has one shape in every style of ToDoTree.
  await node("Portale clienti").waitFor();
  const shapes = await tree.locator("#rail").evaluate((rail) => {
    const root = document.documentElement;
    const first = root.dataset.style;
    const found = [
      "forma",
      "studio",
      "glass",
      "minimal",
      "bold",
      "blueprint",
      "brutal",
    ].map((style) => {
      root.dataset.style = style;
      const { width, height } = rail.getBoundingClientRect();
      const { borderRadius, borderWidth } = getComputedStyle(rail);
      const button = rail.querySelector(".ri").getBoundingClientRect();
      return [
        width,
        height,
        borderRadius,
        borderWidth,
        button.width,
        button.height,
      ].join();
    });
    root.dataset.style = first;
    return found;
  });
  assert.equal(new Set(shapes).size, 1, shapes.join(" | "));

  // The dark theme keeps the same cards.
  await page.getByRole("button", { name: "Passa al tema scuro" }).click();
  await node("Portale clienti").waitFor();
  await check(page, "board-dark");
  await queue.getByText("1 in attesa").waitFor();

  // Phones show the board or the queue.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin + "/settimana?w=" + workspace);
  await node("Portale clienti").waitFor();
  await check(page, "phone-board");
  await page.getByRole("button", { name: /Tocca a te$/ }).click();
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

  // The refused save of the older window answers with 409 on purpose.
  assert.deepEqual(
    problems.filter((problem) => !/status of 409.*board\/layout/.test(problem)),
    [],
  );
  console.log(
    "PASS trees of the projects, tasks drawn, changed, finished and deleted on ToDoTree, trees of the reader alone, a queue that goes away, stacked windows, invitations, hours and expense approval, sign-in return, phone layout and accessibility.",
  );
} finally {
  await finish();
}
