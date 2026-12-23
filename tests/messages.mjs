// Exercises the Messaggi screen against a running local development service.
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
  const reader = await signIn();
  const peer = await signIn();
  const workspace = (await reader.call("GET", "me")).workspaces.find(
    ({ name }) => name === "Studio Atlas",
  ).id;
  const base = `workspaces/${workspace}`;
  const { projects } = await reader.call("GET", base + "/overview");
  const portal = projects.find(({ name }) => name === "Portale clienti").id;
  const today = new Date().toISOString().slice(0, 10);

  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [workspace, peer.id],
  );
  await owner.query(
    "INSERT INTO project_members(workspace_id,project_id,user_id) VALUES($1,$2,$3)",
    [workspace, portal, peer.id],
  );
  const peerName = "Elena Riva";
  await owner.query("UPDATE identities SET name=$2 WHERE id=$1", [
    peer.id,
    peerName,
  ]);
  const task = (person, title, fields = {}) =>
    person.create(base + "/tasks", {
      title,
      project_id: portal,
      due: addDays(today, 2),
      priority: "Media",
      ...fields,
    });
  await task(reader, "Sistemare il modulo di accesso", {
    share_with_project: true,
  });
  await task(reader, "Appunti personali sul modulo");

  await reader.create(base + "/notes", {
    title: "Decisioni sul modulo",
    content: "Una sola pagina di accesso.",
    parent_id: null,
    tags: [],
  });

  // One project conversation and one group.
  const { items } = await reader.chat("GET", base + "/threads");
  const { id: room } = items.find(({ project_id }) => project_id === portal);
  const say = (person, thread, body) =>
    person.chat("POST", `${base}/threads/${thread}/messages`, {
      id: crypto.randomUUID(),
      body,
    });
  await say(
    peer,
    room,
    "Il modulo di accesso si blocca su Safari. Lo guardi tu?",
  );
  const { id: group } = await peer.chat("POST", base + "/threads", {
    id: crypto.randomUUID(),
    title: "Lancio di primavera",
    members: [reader.id],
  });
  await say(peer, group, "Primo messaggio del gruppo");

  const page = await watch(reader.context);
  const list = page.getByRole("region", { name: "Conversazioni" });
  const talk = page.getByRole("region", { name: "Conversazione", exact: true });
  const field = talk.getByRole("textbox", { name: "Scrivi un messaggio" });
  const sheet = (name) => page.getByRole("region", { name, exact: true });
  const bubble = (text) => talk.getByRole("listitem").filter({ hasText: text });

  await page.goto(`${origin}/messaggi?w=${workspace}`);
  await list.getByRole("button", { name: /Lancio di primavera/ }).waitFor();
  await list
    .getByRole("button", { name: /Portale clienti.*1 da leggere/ })
    .click();
  await bubble("si blocca su Safari").waitFor();
  await list
    .getByRole("button", { name: /Portale clienti.*da leggere/ })
    .waitFor({ state: "detached" });
  await check(page, "messages");

  // A message carries a shared task and warns about a private one.
  await talk.getByRole("button", { name: "Collega" }).click();
  const find = talk.getByRole("searchbox");
  await find.fill("modulo");
  await talk
    .getByRole("button", { name: "Attività Sistemare il modulo di accesso" })
    .waitFor();
  await check(page, "messages-link");
  await talk
    .getByRole("button", { name: "Attività Sistemare il modulo di accesso" })
    .click();
  await talk.getByRole("button", { name: "Collega" }).click();
  await find.fill("personali");
  await talk
    .getByRole("button", { name: "Attività Appunti personali sul modulo" })
    .click();
  await talk.getByText("gli altri non vedranno il collegamento").waitFor();
  await field.fill("Ci penso io, parto da queste.");
  await field.press("Enter");
  const mine = bubble("Ci penso io");
  await mine
    .getByRole("button", { name: /Sistemare il modulo di accesso/ })
    .waitFor();
  await mine
    .getByRole("button", { name: /Appunti personali.*solo tua/i })
    .waitFor();
  assert.equal(await field.inputValue(), "");
  const seen = await peer.chat("GET", `${base}/threads/${room}`);
  assert.deepEqual(
    seen.messages[0].links ?? [],
    [],
    "The peer neither owns nor manages the linked tasks.",
  );

  // A linked task opens beside the conversation.
  await mine
    .getByRole("button", { name: /Sistemare il modulo di accesso/ })
    .click();
  await sheet("Sistemare il modulo di accesso")
    .getByRole("button", { name: "In corso" })
    .waitFor();
  await check(page, "messages-task");
  await page.keyboard.press("Escape");
  await sheet("Sistemare il modulo di accesso").waitFor({ state: "detached" });

  // A message becomes a task assigned to its author.
  const request = bubble("si blocca su Safari");
  await request.hover();
  await request.getByRole("button", { name: "Crea attività" }).click();
  const form = page
    .getByRole("region")
    .filter({ has: page.getByRole("button", { name: /Crea e collega/ }) });
  assert.equal(
    await form.getByLabel("Titolo").inputValue(),
    "Il modulo di accesso si blocca su Safari",
  );
  await form.getByLabel("Titolo").fill("Correggere l’accesso su Safari");
  await form.getByRole("button", { name: peerName, exact: true }).click();
  await form.getByRole("button", { name: "Domani" }).click();
  await check(page, "messages-create");
  await form.getByRole("button", { name: /Crea e collega/ }).click();
  await sheet("Correggere l’accesso su Safari").waitFor();
  await request
    .getByRole("button", { name: /Correggere l’accesso su Safari/ })
    .waitFor();
  const linked = (
    await peer.chat("GET", `${base}/threads/${room}`)
  ).messages.find(({ links }) => links?.length);
  assert.equal(linked.links[0].title, "Correggere l’accesso su Safari");
  assert.equal(linked.links[0].due, addDays(today, 1));
  await page.keyboard.press("Escape");
  await page
    .getByRole("complementary", { name: "In questa conversazione" })
    .getByRole("button", { name: /Correggere l’accesso su Safari/ })
    .waitFor();

  // Reactions, live messages and mentions.
  await request.hover();
  await request
    .getByRole("group")
    .getByRole("button", { name: "D’accordo" })
    .click();
  await request
    .getByRole("button", { name: "D’accordo 1", pressed: true })
    .waitFor();
  await say(peer, room, "Grazie, ti scrivo quando ho finito.");
  await bubble("ti scrivo quando ho finito").waitFor();
  await field.pressSequentially("Perfetto @" + peerName.slice(0, 4));
  await talk.getByRole("option", { name: peerName }).waitFor();
  await check(page, "messages-mention");
  await field.press("Enter");
  assert.equal(await field.inputValue(), `Perfetto @${peerName} `);
  await field.press("Enter");
  await bubble("Perfetto @" + peerName).waitFor();

  // The bubble text stays plain text, and a linked note opens as a sheet.
  await talk.getByRole("button", { name: "Collega" }).click();
  await find.fill("decisioni");
  await talk.getByRole("button", { name: "Nota Decisioni sul modulo" }).click();
  await field.fill("<b>non formattato</b>");
  await field.press("Enter");
  await bubble("<b>non formattato</b>")
    .getByRole("button", { name: /Decisioni sul modulo/ })
    .click();
  await sheet("Decisioni sul modulo").getByText("Una sola pagina").waitFor();
  await page.keyboard.press("Escape");

  // A new conversation starts from the list.
  await list.getByRole("button", { name: "Nuova conversazione" }).click();
  const start = sheet("Nuova conversazione");
  await start.getByLabel("Con chi").fill(peerName);
  await start.getByLabel(peerName, { exact: true }).check();
  await check(page, "messages-start");
  await start.getByRole("button", { name: "Apri la conversazione" }).click();
  await start.waitFor({ state: "detached" });
  await field.fill("Ciao, un messaggio diretto");
  await field.press("Enter");
  await bubble("un messaggio diretto").waitFor();

  // Blocking stops the exchange, and leaving a group removes it.
  await talk.getByRole("button", { name: "Dettagli" }).click();
  const about = page.getByRole("region").filter({
    has: page.getByRole("button", { name: /contatto$/ }),
  });
  await about.getByRole("button", { name: "Blocca contatto" }).click();
  await talk.getByText("Hai bloccato questo contatto").waitFor();
  assert.equal(await field.count(), 0);
  await about.getByRole("button", { name: "Sblocca contatto" }).click();
  await field.waitFor();
  await list.getByRole("button", { name: /Lancio di primavera/ }).click();
  await bubble("Primo messaggio del gruppo").waitFor();
  await talk.getByRole("button", { name: "Dettagli" }).click();
  await sheet("Lancio di primavera")
    .getByRole("button", { name: "Esci dal gruppo" })
    .click();
  await check(page, "messages-about");
  await sheet("Lancio di primavera")
    .getByRole("button", { name: "Conferma, esci" })
    .click();
  await list
    .getByRole("button", { name: /Lancio di primavera/ })
    .waitFor({ state: "detached" });

  // A link can point to one message, and the dark theme stays readable.
  await page.goto(`${origin}/messaggi?w=${workspace}&thread=${room}&message=1`);
  await talk.getByText("Stai leggendo un punto della cronologia").waitFor();
  assert.equal(await bubble("Ci penso io").count(), 0);
  await talk.getByRole("button", { name: "Vai agli ultimi messaggi" }).click();
  await bubble("Ci penso io").waitFor();
  await page.getByRole("button", { name: "Profilo di" }).click();
  await page.getByRole("button", { name: "Passa al tema scuro" }).click();
  await page.keyboard.press("Escape");
  await check(page, "messages-dark");
  await page.setViewportSize({ width: 900, height: 800 });
  await check(page, "messages-mid");
  assert.ok(
    await page
      .getByRole("log")
      .evaluate(
        (node) => node.scrollHeight - node.clientHeight - node.scrollTop < 2,
      ),
    "A smaller window must keep the latest message in view.",
  );

  // Phones show the list, then one conversation, then one sheet.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${origin}/messaggi?w=${workspace}`);
  await list.getByRole("button", { name: /Portale clienti/ }).waitFor();
  await check(page, "messages-phone-list");
  await list.getByRole("button", { name: /Portale clienti/ }).click();
  await field.waitFor();
  await check(page, "messages-phone-talk");
  await request
    .getByRole("button", { name: /Correggere l’accesso su Safari/ })
    .click();
  await sheet("Correggere l’accesso su Safari").waitFor();
  await check(page, "messages-phone-sheet");
  await page.goBack();
  await talk.getByRole("button", { name: "Torna alle conversazioni" }).click();
  await list.getByRole("button", { name: /Portale clienti/ }).waitFor();

  // A person without access to the conversation sees no trace of it.
  const visitor = await signIn();
  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [workspace, visitor.id],
  );
  const outside = await visitor.context.newPage();
  await outside.goto(`${origin}/messaggi?w=${workspace}&thread=${room}`);
  await outside
    .getByRole("region", { name: "Conversazione", exact: true })
    .getByRole("alert")
    .waitFor();
  assert.equal(await outside.getByText("Safari").count(), 0);

  assert.deepEqual(problems, []);
  console.log(
    "PASS conversations, linked work, tasks from messages, reactions, live updates, mentions, blocking, leaving, message links, phone layout and accessibility.",
  );
} finally {
  await finish();
}
