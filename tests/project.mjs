// Checks the Progetti screen from the list to phones, with two people.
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
  const peer = await signIn();
  const workspace = (await reader.call("GET", "me")).workspaces.find(
    ({ name }) => name === "Studio Atlas",
  ).id;
  const base = "workspaces/" + workspace;
  const { projects } = await reader.call("GET", base + "/overview");
  const { id: portal } = projects.find(
    ({ name }) => name === "Portale clienti",
  );
  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [workspace, peer.id],
  );
  await owner.query("UPDATE identities SET name='Ada Sintetica' WHERE id=$1", [
    peer.id,
  ]);
  await owner.query(
    "INSERT INTO project_members(workspace_id,project_id,user_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
    [workspace, portal, peer.id],
  );

  // Work by both people, spread over the modules.
  const shared = await peer.create(base + "/tasks", {
    title: "Provare i componenti",
    project_id: portal,
    due: addDays(today, -2),
    priority: "Media",
    share_with_project: true,
  });
  await peer.create(`${base}/tasks/${shared.id}/comments`, {
    body: "Manca ancora il caso con la sessione scaduta.",
  });
  await reader.create(base + "/calendar/events", {
    title: "Punto sul portale",
    kind: "timed",
    starts_at: addDays(today, 1) + "T09:00:00Z",
    ends_at: addDays(today, 1) + "T09:30:00Z",
    time_zone: "UTC",
    visibility: "project",
    project_id: portal,
  });
  const expense = await reader.create(base + "/finance/expenses", {
    spent_on: today,
    description: "Treno Milano–Roma",
    category: "Viaggi",
    amount: "148.50",
    currency: "EUR",
    project_id: portal,
  });
  assert.ok(expense.id);
  const { items: threads } = await peer.chat("GET", base + "/threads");
  const { id: thread } = threads.find(
    ({ project_id }) => project_id === portal,
  );
  await peer.chat("POST", `${base}/threads/${thread}/messages`, {
    id: crypto.randomUUID(),
    body: "Messaggio di prova 1",
  });
  // The service limits how fast one person writes, so the rest is stored directly.
  await owner.query(
    `WITH thread AS (
       UPDATE chat_threads SET last_seq=last_seq+44 WHERE workspace_id=$1 AND id=$2 RETURNING last_seq
     ) INSERT INTO chat_messages(workspace_id,thread_id,seq,author_id,client_id,body,sent_at)
     SELECT $1,$2,last_seq-45+n,$3,gen_random_uuid(),'Messaggio di prova ' || n,clock_timestamp()
     FROM thread,generate_series(2,45) n`,
    [workspace, thread, peer.id],
  );

  const page = await watch(reader.context);
  const project = page.getByRole("region", {
    name: "Portale clienti",
    exact: true,
  });
  const sheet = (name) => page.getByRole("region", { name, exact: true });
  const view = (name) => project.getByRole("button", { name, exact: true });

  // The week leads to the project, and the menu leads to the list.
  await page.goto(origin + "/settimana");
  await page
    .getByRole("region", { name: "Settimana" })
    .getByRole("link", { name: /Portale clienti/ })
    .click();
  await project.getByRole("heading", { name: "Portale clienti" }).waitFor();
  await project.getByRole("button", { name: "Tutti i progetti" }).click();
  await page.getByRole("heading", { name: "Progetti", exact: true }).waitFor();
  await check(page, "project-list");
  await page.getByRole("link", { name: /Portale clienti/ }).click();

  // A long chat takes one line and cannot hide the other work.
  const chat = project.getByRole("link", { name: /messaggi di Ada Sintetica/ });
  await chat.waitFor();
  assert.equal(await chat.count(), 1);
  await project.getByText(/^\d+ o più messaggi di Ada Sintetica$/).waitFor();
  const comment = project.getByRole("button", { name: /sessione scaduta/ });
  assert.equal(await comment.count(), 0);
  await project.getByRole("button", { name: "Mostra prima" }).click();
  await project.getByText("45 messaggi di Ada Sintetica").waitFor();
  await comment.waitFor();
  await project
    .getByRole("button", { name: /Punto sul portale.*ha aggiunto/ })
    .waitFor();
  const contents = project.getByRole("complementary", { name: "Nel faldone" });
  await contents.getByRole("button", { name: /Punto sul portale/ }).waitFor();
  await contents.getByText("148,50").waitFor();
  await check(page, "project-story");

  // A sheet opens beside the project and Back closes it.
  await comment.click();
  await sheet("Provare i componenti").getByText("sessione scaduta").waitFor();
  await sheet("Provare i componenti").getByText("Scadenza").waitFor();
  await check(page, "project-sheet");
  await page.goBack();
  await sheet("Provare i componenti").waitFor({ state: "detached" });

  // Both task views include shared work assigned to another person.
  await view("Nel tempo").click();
  const planned = project.getByRole("button", {
    name: /Provare i componenti.*In ritardo/,
  });
  await planned.waitFor();
  const boxes = await Promise.all(
    [".plan-weeks", ".plan-track"].map((selector) =>
      project.locator(selector).first().boundingBox(),
    ),
  );
  // Bars mean nothing when their track and the weeks differ.
  assert.ok(Math.abs(boxes[0].x - boxes[1].x) < 1);
  assert.ok(Math.abs(boxes[0].width - boxes[1].width) < 1);
  await check(page, "project-time");
  await project.getByRole("button", { name: "Quattro settimane dopo" }).click();
  await planned.waitFor({ state: "detached" });
  await project.getByRole("button", { name: "Oggi", exact: true }).click();
  await planned.waitFor();

  await view("Per stato").click();
  await project
    .getByRole("button", { name: /Provare i componenti.*Ada Sintetica/ })
    .waitFor();
  await check(page, "project-state");

  // A new task belongs to the project, and its state moves it.
  await project.getByRole("button", { name: "Aggiungi", exact: true }).click();
  const form = sheet("Nuova voce");
  await form.getByLabel("Titolo").fill("Scrivere le risposte");
  await form.getByRole("button", { name: /^Aggiungi/ }).click();
  const added = sheet("Scrivere le risposte");
  await added.getByRole("button", { name: "In corso" }).click();
  await added
    .getByRole("button", { name: "In corso", pressed: true })
    .waitFor();
  await page.keyboard.press("Escape");
  await added.waitFor({ state: "detached" });
  await project
    .locator(".states section")
    .filter({ has: page.getByRole("heading", { name: /^In corso/ }) })
    .getByRole("button", { name: /Scrivere le risposte/ })
    .waitFor();
  await view("Tutto in ordine").click();
  await project
    .getByRole("button", { name: /Scrivere le risposte.*“In corso”/ })
    .waitFor();

  // The address keeps the view, and messages open in their conversation.
  await view("Nel tempo").click();
  await page.reload();
  await project
    .getByRole("button", { name: "Nel tempo", pressed: true })
    .waitFor();
  await view("Tutto in ordine").click();
  await chat.click();
  await page.waitForURL(/\/messaggi\?.*thread=/);
  const first = new URL(page.url()).searchParams.get("message");
  await page
    .getByText("Messaggio di prova " + first, { exact: true })
    .waitFor();

  // An unknown project explains itself.
  await page.goto(
    `${origin}/progetti?w=${workspace}&project=${crypto.randomUUID()}`,
  );
  await page.getByText("Questo progetto non è disponibile").waitFor();
  await page.getByRole("button", { name: "Vedi tutti i progetti" }).click();
  await page.getByRole("heading", { name: "Progetti", exact: true }).waitFor();

  // Dark theme.
  await page.getByRole("button", { name: "Profilo di" }).click();
  await page.getByRole("button", { name: "Passa al tema scuro" }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: /Portale clienti/ }).click();
  await chat.waitFor();
  await check(page, "project-dark");
  await view("Per stato").click();
  await project.locator(".state-card").first().waitFor();
  await check(page, "project-state-dark");

  // Phones.
  await page.setViewportSize({ width: 390, height: 844 });
  await check(page, "phone-project-state");
  await view("Nel tempo").click();
  await planned.waitFor();
  await check(page, "phone-project-time");
  await planned.click();
  await sheet("Provare i componenti").waitFor();
  await check(page, "phone-project-sheet");
  await page.goBack();
  await view("Tutto in ordine").click();
  await chat.waitFor();
  await check(page, "phone-project-story");
  await project.getByRole("button", { name: "Tutti i progetti" }).click();
  await page.getByRole("heading", { name: "Progetti", exact: true }).waitFor();
  await check(page, "phone-project-list");

  // A person removed from the project loses its messages at once.
  await reader.call("PUT", `${base}/projects/${portal}/members/${peer.id}`, {
    version: 0,
    role: "removed",
  });
  const outsider = await peer.context.request.get(
    `${origin}/api/v1/${base}/projects/${portal}/timeline`,
  );
  if (outsider.ok())
    assert.ok(
      !(await outsider.json()).items.some(({ kind }) => kind === "message"),
    );
  else assert.equal(outsider.status(), 404);

  assert.deepEqual(problems, []);
  console.log(
    "PASS project list, story across modules, contents, schedule, states, new task, links from the week and to messages, unknown project, dark theme, phone layout and accessibility.",
  );
} finally {
  await finish();
}
