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
  const sheet = (name) => page.getByRole("dialog", { name, exact: true });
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
  await request.getByRole("button", { name: /^Altro/ }).click();
  await page.getByRole("menuitem", { name: "Crea attività" }).click();
  const form = page
    .getByRole("dialog")
    .filter({ has: page.getByRole("button", { name: /Crea e collega/ }) });
  assert.equal(
    await form.getByLabel("Titolo").inputValue(),
    "Il modulo di accesso si blocca su Safari",
  );
  await form.getByLabel("Titolo").fill("Correggere l’accesso su Safari");
  await form.getByRole("button", { name: peerName, exact: true }).click();
  await form.getByRole("button", { name: "Domani" }).click();
  await check(page, "messages-create");
  await owner.query(
    "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE user_id=$1",
    [reader.id],
  );
  await form.getByRole("button", { name: /Crea e collega/ }).click();
  await form.getByRole("button", { name: "Conferma accesso" }).click();
  await form
    .getByRole("button", { name: "Conferma accesso" })
    .waitFor({ state: "detached" });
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
  // The actions sit beside the bubble, on its line and without covering it.
  const beside = async (message, own) => {
    await message.hover();
    const [text, bar] = await Promise.all([
      message.locator(".bubble").boundingBox(),
      message.getByRole("group").boundingBox(),
    ]);
    const gap = own
      ? text.x - (bar.x + bar.width)
      : bar.x - (text.x + text.width);
    assert.ok(gap >= 0 && gap < 16, "Gap beside the bubble: " + gap);
    assert.ok(bar.y < text.y + text.height && text.y < bar.y + bar.height);
  };
  await beside(request, false);
  await beside(mine, true);
  await request.hover();
  await check(page, "messages-actions");
  await request
    .getByRole("group")
    .getByRole("button", { name: "D’accordo" })
    .click();
  await request
    .getByRole("button", { name: "D’accordo 1", pressed: true })
    .getByText("👍")
    .waitFor();
  // Confirming the sign-in above replaced the session: messages still arrive.
  await say(peer, room, "Grazie, ti scrivo quando ho finito.");
  await bubble("ti scrivo quando ho finito").waitFor();
  await field.pressSequentially("Perfetto @" + peerName.slice(0, 4));
  await talk.getByRole("option", { name: peerName }).waitFor();
  await check(page, "messages-mention");
  await field.press("Enter");
  assert.equal(await field.inputValue(), `Perfetto @${peerName} `);
  await field.press("Enter");
  await bubble("Perfetto @" + peerName).waitFor();

  // An answer quotes its message, a mention stands out in the list, and only
  // the author corrects a message.
  const act = async (text, name) => {
    await bubble(text).last().hover();
    await bubble(text)
      .last()
      .getByRole("button", { name: /^Altro/ })
      .click();
    await page.getByRole("menuitem", { name, exact: true }).click();
  };
  const asked = bubble("ti scrivo quando ho finito");
  await asked.hover();
  await asked.getByRole("button", { name: "Rispondi" }).click();
  await talk.getByText("Rispondi a " + peerName).waitFor();
  await field.fill("Va benne, aspetto");
  await field.press("Enter");
  const answer = bubble("Va benne, aspetto");
  await answer.getByRole("button", { name: /ti scrivo quando/ }).waitFor();
  await act("Va benne, aspetto", "Modifica");
  await field.fill("Va bene, aspetto");
  await check(page, "messages-edit");
  await field.press("Enter");
  await bubble("Va bene, aspetto").getByText("modificato").waitFor();
  assert.equal(await answer.count(), 0);
  await act("Perfetto @" + peerName, "Fissa per tutti");
  const pins = talk.getByRole("region", { name: "Messaggi fissati" });
  await pins.getByText("Perfetto @" + peerName).waitFor();
  await talk
    .getByRole("button", { name: "Cerca in questa conversazione" })
    .click();
  const chatSearch = talk.getByRole("search");
  await chatSearch.getByRole("searchbox").fill("aspetto");
  await chatSearch.getByRole("button", { name: /Va bene, aspetto/ }).click();
  await check(page, "messages-find");
  await page.keyboard.press("Escape");
  await act("Perfetto @" + peerName, "Togli dai fissati");
  await pins.waitFor({ state: "detached" });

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

  // The name of the author opens the card of the person.
  const saved = await peer.call("PUT", "me/card", {
    title: "Designer",
    about: "Interfacce e prototipi.",
    version: 0,
  });
  assert.equal(saved.title, "Designer");
  await talk.getByRole("button", { name: peerName }).first().click();
  const card = sheet(peerName);
  await card.getByText("Interfacce e prototipi.").waitFor();
  await card.getByRole("link", { name: "Portale clienti" }).waitFor();
  await check(page, "messages-person");
  await card.getByRole("button", { name: "Scrivi un messaggio" }).click();
  await page.waitForURL(({ searchParams }) => {
    const thread = searchParams.get("thread");
    return Boolean(thread) && thread !== room && !searchParams.has("sheet");
  });
  await talk.getByRole("heading", { name: peerName }).waitFor();
  await talk.getByText("Designer").waitFor();
  await check(page, "messages-direct");
  await list.getByRole("button", { name: /Portale clienti/ }).click();
  await bubble("Perfetto @" + peerName).waitFor();

  // A new conversation starts from the list.
  await list.getByRole("button", { name: "Nuova conversazione" }).click();
  const start = sheet("Nuova conversazione");
  await start.getByLabel("Con chi").fill(peerName);
  await start.getByLabel(peerName + " Designer").check();
  await check(page, "messages-start");
  await start.getByRole("button", { name: "Apri la conversazione" }).click();
  await start.waitFor({ state: "detached" });
  await field.fill("Ciao, un messaggio diretto");
  await field.press("Enter");
  await bubble("un messaggio diretto").waitFor();

  // Blocking stops the exchange, and leaving a group removes it.
  await talk.getByRole("button", { name: "Dettagli" }).click();
  const about = page.getByRole("dialog").filter({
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

  // The creator of a private channel decides who takes part and what stays.
  const third = await signIn();
  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [workspace, third.id],
  );
  await owner.query("UPDATE identities SET name='Ugo Sintetico' WHERE id=$1", [
    third.id,
  ]);
  const { id: channel } = await reader.chat("POST", base + "/threads", {
    id: crypto.randomUUID(),
    title: "Canale riservato",
    members: [peer.id],
    is_channel: true,
  });
  await say(peer, channel, "Password del cantiere: finta-123");
  await say(reader, channel, "Meglio non scriverla qui");
  await page.goto(`${origin}/messaggi?w=${workspace}&thread=${channel}`);
  await bubble("finta-123").waitFor();
  await owner.query(
    "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE user_id=$1",
    [reader.id],
  );
  const confirmAccess = async (area) => {
    const button = area.getByRole("button", { name: "Conferma accesso" });
    await button.click();
    await button.waitFor({ state: "detached" });
  };
  await bubble("finta-123").hover();
  await bubble("finta-123")
    .getByRole("button", { name: /^Altro/ })
    .click();
  await page.getByRole("menuitem", { name: "Rimuovi", exact: true }).click();
  const removal = talk.getByRole("group", {
    name: "Rimuovere il messaggio di Elena Riva?",
  });
  await check(page, "messages-remove");
  await removal.getByRole("button", { name: "Rimuovi per tutti" }).click();
  await confirmAccess(talk);
  await removal.getByRole("button", { name: "Rimuovi per tutti" }).click();
  await bubble("Messaggio rimosso").waitFor();
  assert.equal(await talk.getByText("finta-123").count(), 0);
  await bubble("Meglio non scriverla").waitFor();

  await talk.getByRole("button", { name: "Dettagli" }).click();
  const closed = sheet("Canale riservato");
  await closed.getByLabel("Aggiungi una persona").fill("Ugo");
  await closed.getByRole("button", { name: "Aggiungi Ugo Sintetico" }).click();
  await closed.getByText("Ugo Sintetico fa parte del canale.").waitFor();
  const { thread: joined } = await third.chat(
    "GET",
    `${base}/threads/${channel}`,
  );
  assert.equal(joined.can_manage_channel, false);
  await closed.getByRole("button", { name: "Togli Elena Riva" }).click();
  await check(page, "messages-channel");
  await closed.getByRole("button", { name: "Togli dal canale" }).click();
  await closed.getByText("Elena Riva non fa più parte").waitFor();
  const status = async (person, method, path, data) =>
    (
      await person.context.request.fetch(
        `${origin}/api/chat/v1/${base}/threads/${channel}${path}`,
        { method, data, headers: { Origin: origin } },
      )
    ).status();
  assert.equal(await status(peer, "GET", ""), 404);
  // Taking part does not allow managing, and another workspace sees nothing.
  const stranger = await signIn();
  for (const person of [third, stranger]) {
    const refused = [
      await status(person, "GET", "/channel-members"),
      await status(person, "PUT", "/messages/2/moderation"),
    ];
    assert.ok(
      refused.every((code) => code === 403 || code === 404),
      String(refused),
    );
  }
  const member = await watch(third.context);
  await member.goto(
    `${origin}/messaggi?w=${workspace}&thread=${channel}&sheet=about`,
  );
  await member.getByRole("button", { name: "Esci dal canale" }).waitFor();
  assert.equal(await member.getByLabel("Aggiungi una persona").count(), 0);
  assert.equal(await member.getByText("finta-123").count(), 0);
  assert.equal(
    await member.getByRole("button", { name: "Rimuovi", exact: true }).count(),
    0,
  );
  await member.close();

  // A link can point to one message, and the dark theme stays readable.
  await page.goto(`${origin}/messaggi?w=${workspace}&thread=${room}&message=1`);
  await talk.getByText("Stai leggendo un punto della cronologia").waitFor();
  assert.equal(await bubble("Ci penso io").count(), 0);
  await talk.getByRole("button", { name: "Vai agli ultimi messaggi" }).click();
  await bubble("Ci penso io").waitFor();
  await page.getByRole("button", { name: "Passa al tema scuro" }).click();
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
  // The page is published apart from the service, which may still be older.
  const dated = await watch(reader.context);
  await dated.route("**/api/chat/v1/**/threads/*", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    delete body.thread.people;
    for (const message of body.messages) delete message.author_id;
    await route.fulfill({ response, json: body });
  });
  await dated.goto(`${origin}/messaggi?w=${workspace}&thread=${room}`);
  await dated.getByRole("log").getByText("si blocca su Safari").waitFor();
  await dated.getByRole("button", { name: "Dettagli" }).click();
  await dated.locator(".names").getByText(peerName).waitFor();
  await dated.close();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${origin}/messaggi?w=${workspace}`);
  await list.getByRole("button", { name: /Portale clienti/ }).waitFor();
  await check(page, "messages-phone-list");
  await list.getByRole("button", { name: /Portale clienti/ }).click();
  await field.waitFor();
  await check(page, "messages-phone-talk");
  // A reaction under the latest message must not push it out of view.
  const { messages } = await peer.chat("GET", `${base}/threads/${room}`);
  await peer.chat("PUT", `${base}/threads/${room}/reactions`, {
    seq: messages[0].seq,
    code: "celebrate",
    enabled: true,
  });
  await page
    .getByRole("log")
    .getByRole("button", { name: /^Festeggia/ })
    .last()
    .waitFor();
  await page.waitForFunction(() => {
    const log = document.querySelector(".timeline");
    return log.scrollHeight - log.clientHeight - log.scrollTop < 2;
  });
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

  // One old sign-in asks for a confirmation on purpose.
  assert.deepEqual(
    problems.filter((problem) => !/status of 428/.test(problem)),
    [],
  );
  console.log(
    "PASS conversations, linked work, tasks from messages, reactions, live updates, mentions, blocking, leaving, channel people, removed messages, message links, phone layout and accessibility.",
  );
} finally {
  await finish();
}
