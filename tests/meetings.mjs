// Exercises the Riunioni screen against a running local development service.
// The service needs the Meetings settings. No media server has to answer: the
// check then covers everything around audio and video.
import assert from "node:assert/strict";
import {
  check,
  finish,
  newVisitor,
  origin,
  owner,
  problems,
  signIn,
  watch,
} from "./helpers/faldone.mjs";

try {
  const host = await signIn();
  const peer = await signIn();
  const workspace = (await host.call("GET", "me")).workspaces.find(
    ({ name }) => name === "Studio Atlas",
  ).id;
  const base = `workspaces/${workspace}`;
  const { projects, modules } = await host.call("GET", base + "/overview");
  assert.ok(modules.meetings, "Start the service with the Meetings settings.");
  const portal = projects.find(({ name }) => name === "Portale clienti").id;
  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [workspace, peer.id],
  );
  await owner.query(
    "INSERT INTO project_members(workspace_id,project_id,user_id) VALUES($1,$2,$3)",
    [workspace, portal, peer.id],
  );
  await owner.query(
    "INSERT INTO workspace_meeting_guest_access VALUES($1) ON CONFLICT DO NOTHING",
    [workspace],
  );
  const suffix = peer.id.slice(0, 4);
  const peerName = "Elena Riva " + suffix;
  await owner.query("UPDATE identities SET name=$2 WHERE id=$1", [
    peer.id,
    peerName,
  ]);
  const title = "Revisione accessi " + suffix;
  const screen = (parameters = "") =>
    `${origin}/riunioni?w=${workspace}${parameters}`;

  // The host schedules a meeting for now, starting from the week.
  const page = await watch(host.context);
  await page.goto(`${origin}/settimana?w=${workspace}`);
  await page
    .getByRole("navigation")
    .first()
    .getByRole("link", { name: "Riunioni" })
    .click();
  await page.getByRole("button", { name: "Nuova riunione" }).click();
  const form = page.getByRole("dialog", { name: "Nuova riunione" });
  await form.getByLabel("Titolo").fill(title);
  await form.getByLabel("Progetto").selectOption({ label: "Portale clienti" });
  await form
    .getByLabel("Ordine del giorno")
    .fill("1. Nuovo ordine dei passaggi\n- Invito scaduto");
  await form.getByLabel("Invita", { exact: true }).fill(peerName);
  await form.getByRole("checkbox", { name: peerName }).check();
  await check(page, "meetings-new");
  await form.getByRole("button", { name: "Programma la riunione" }).click();
  const room = page.getByRole("region", { name: "Riunione", exact: true });
  await room.getByRole("heading", { name: title }).waitFor();
  const meeting = new URL(page.url()).searchParams.get("meeting");
  assert.ok(meeting);
  const path = `${base}/meetings/${meeting}`;
  // Room for the start on slow clocks and for the whole check.
  await owner.query(
    "UPDATE calendar_events SET starts_at=now()-interval '5 minutes',ends_at=now()+interval '50 minutes' WHERE id=$1",
    [meeting],
  );
  await check(page, "meetings-scheduled");

  // Editing keeps the same meeting.
  await room.getByRole("button", { name: "Modifica" }).click();
  const edit = page.getByRole("dialog", { name: "Modifica riunione" });
  assert.equal(
    await edit.getByRole("checkbox", { name: peerName }).isChecked(),
    true,
  );
  await page.keyboard.press("Escape");
  await edit.waitFor({ state: "detached" });

  // The invited person answers, then asks to enter.
  const guest = await watch(peer.context);
  await guest.goto(screen("&meeting=" + meeting));
  const door = guest.getByRole("region", { name: "Riunione", exact: true });
  await door.getByRole("button", { name: "Partecipo", exact: true }).click();
  await door
    .locator('[aria-pressed="true"]', { hasText: "Partecipo" })
    .waitFor();
  assert.equal((await peer.call("GET", path)).response, "accepted");
  assert.equal(
    await door.getByRole("button", { name: "Avvia ed entra" }).count(),
    0,
    "Only the organizer opens the room.",
  );

  // Without a media server the room must not look open.
  await room.getByRole("button", { name: "Avvia ed entra" }).click();
  await page.waitForTimeout(1500);
  if ((await host.call("GET", path)).state === "scheduled") {
    await room
      .getByText("Il server delle chiamate è spento o non risponde")
      .waitFor();
    await owner.query(
      "UPDATE meetings SET state='live',started_at=now() WHERE id=$1",
      [meeting],
    );
    await room.getByRole("button", { name: "Entra", exact: true }).click();
  }
  const stage = page.getByRole("region", { name: "Sala", exact: true });
  await stage.getByRole("heading", { name: title }).waitFor();

  await door.getByRole("button", { name: "Chiedi di entrare" }).click();
  await door.getByText("Aspetti fuori").waitFor();
  await check(guest, "meetings-waiting");
  await stage.getByText(`${peerName} aspetta fuori`).waitFor();
  await check(page, "meetings-room");
  await stage.getByRole("button", { name: "Fai entrare " + peerName }).click();
  // The person who waited enters without another click.
  await guest
    .getByRole("region", { name: "Sala", exact: true })
    .getByRole("heading", { name: title })
    .waitFor();

  // Minutes: a decision, an action and the task it becomes.
  const panel = page.getByRole("complementary", {
    name: "Verbale, chat e persone",
  });
  await panel.getByText("Nuovo ordine dei passaggi").waitFor();
  const entry = panel.getByLabel("Scrivi nel verbale");
  await entry.fill("Provare il percorso da telefono");
  await panel.getByRole("button", { name: "Aggiungi" }).click();
  await panel
    .getByRole("button", { name: "Crea attività: Provare il percorso" })
    .waitFor();
  await panel.getByRole("button", { name: "Decisione", exact: true }).click();
  await entry.fill("Il workspace si sceglie dopo l’accesso");
  await panel.getByRole("button", { name: "Aggiungi" }).click();
  await panel
    .getByRole("listitem")
    .filter({ hasText: "Il workspace si sceglie" })
    .waitFor();
  await panel
    .getByRole("button", { name: "Crea attività: Provare il percorso" })
    .click();
  await panel.getByRole("button", { name: "Crea", exact: true }).click();
  await panel.getByRole("button", { name: "Apri l’attività" }).waitFor();
  await check(page, "meetings-minutes");

  // The room chat reaches the other person and the minutes.
  const guestPanel = guest.getByRole("complementary", {
    name: "Verbale, chat e persone",
  });
  assert.equal(
    await guestPanel.getByLabel("Scrivi nel verbale").count(),
    0,
    "Only the organizer writes the minutes.",
  );
  await guestPanel.getByRole("button", { name: /^Chat/ }).click();
  await guestPanel
    .getByLabel("Messaggio alla sala")
    .fill("Il codice non si incolla in automatico");
  await guestPanel.getByRole("button", { name: "Invia" }).click();
  await panel.getByRole("button", { name: "Chat (1)" }).click();
  await panel.getByText("Il codice non si incolla").waitFor();
  await panel.getByRole("button", { name: "Mi piace" }).click();
  await panel.getByRole("button", { name: "Porta nel verbale" }).click();
  await panel.getByRole("button", { name: "Nel verbale" }).waitFor();
  await check(page, "meetings-chat");
  await panel.getByRole("button", { name: "Persone" }).click();
  await panel.locator(".roster .person").first().waitFor();
  await check(page, "meetings-people");

  // Someone without an account asks to enter from a personal link.
  await panel.getByLabel("Nome dell’ospite").fill("Giorgia Neri");
  await panel.getByRole("button", { name: "1 ora" }).click();
  await panel.getByRole("button", { name: "Crea il link" }).click();
  const link = await panel.getByLabel("Link da mandare").inputValue();
  const visitor = await newVisitor();
  const visit = await visitor.newPage();
  await visit.goto(link);
  await stage.getByText("Giorgia Neri, ospite, aspetta fuori").waitFor();
  await check(page, "meetings-guest");
  await stage.getByRole("button", { name: "Fai entrare Giorgia Neri" }).click();
  await visit.getByRole("button", { name: "Entra nella sala" }).click();
  await visit.getByRole("button", { name: "Esci dalla sala" }).waitFor();
  await panel.getByRole("button", { name: /Revoca l’invito/ }).click();
  await panel.getByText("Invito revocato").waitFor();
  await visitor.close();

  // The room follows the reader to other screens.
  await panel.getByRole("button", { name: "Verbale", exact: true }).click();
  await panel.getByRole("button", { name: "Apri l’attività" }).click();
  await page.waitForURL(/\/settimana\?.*sheet=task/);
  const strip = page.getByRole("complementary", {
    name: "Riunione in corso",
  });
  await strip.waitFor();
  await page.getByRole("dialog", { name: "Provare il percorso" }).waitFor();
  await page.keyboard.press("Escape");
  await check(page, "meetings-strip");
  await page.evaluate(() => (window.sameDocument = true));
  await page
    .getByRole("navigation")
    .first()
    .getByRole("link", { name: "Messaggi" })
    .click();
  await page.waitForURL(/\/messaggi/);
  await page.getByRole("heading", { name: "Messaggi" }).waitFor();
  // The search opens over the screen and closes without cutting the call.
  await page.keyboard.press("ControlOrMeta+k");
  const search = page.getByRole("searchbox", { name: "Cerca o crea" });
  await search.waitFor();
  await strip.waitFor();
  await page.keyboard.press("Escape");
  await search.waitFor({ state: "hidden" });
  assert.match(page.url(), /\/messaggi/);
  assert.equal(await page.evaluate(() => window.sameDocument), true);
  await strip.getByRole("button", { name: "Torna nella sala" }).click();
  await stage.getByRole("heading", { name: title }).waitFor();

  // A phone shows the room or its panel, and the strip as a bar.
  await guest.setViewportSize({ width: 390, height: 844 });
  await check(guest, "meetings-phone-room");
  await guest.getByRole("button", { name: "Verbale e chat" }).click();
  await check(guest, "meetings-phone-chat");
  await guestPanel.getByRole("button", { name: "Torna al video" }).click();
  await guest.getByRole("button", { name: "Riduci e continua" }).click();
  await guest.waitForURL(/\/settimana/);
  await guest
    .getByRole("complementary", { name: "Riunione in corso" })
    .waitFor();
  await check(guest, "meetings-phone-strip");

  // Removal ends the call of that person only.
  await panel.getByRole("button", { name: "Persone" }).click();
  await panel.getByRole("button", { name: "Allontana " + peerName }).click();
  await guest.getByText("Chi organizza ti ha allontanato").waitFor();
  assert.equal(
    await guest
      .getByRole("complementary", { name: "Riunione in corso" })
      .count(),
    0,
  );

  // Ending closes the room and leaves the minutes on the meeting.
  await stage.getByRole("button", { name: "Esci", exact: true }).click();
  await stage.getByRole("button", { name: "Termina per tutti" }).click();
  await page.getByText("La riunione è finita.").waitFor();
  await page.getByRole("button", { name: "Ho capito" }).click();
  await room.getByText("Il workspace si sceglie dopo l’accesso").waitFor();
  await check(page, "meetings-ended");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.reload();
  await room.getByRole("heading", { name: title }).waitFor();
  await room.getByText("Il workspace si sceglie dopo l’accesso").waitFor();
  await check(page, "meetings-dark");

  // A permanent room keeps its address.
  await room.getByRole("button", { name: "Crea la sala permanente" }).click();
  await page.goto(await room.getByLabel("Indirizzo della sala").inputValue());
  await page.getByRole("button", { name: "Apri la sala" }).waitFor();
  await check(page, "meetings-permanent");

  // Someone outside the meeting learns nothing about it.
  const outsider = await signIn();
  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [workspace, outsider.id],
  );
  const closed = await outsider.context.newPage();
  await closed.goto(screen("&meeting=" + meeting));
  await closed.getByRole("heading", { name: "Riunioni" }).waitFor();
  await closed.waitForTimeout(500);
  assert.equal(await closed.getByText(title).count(), 0);

  // Cancelling asks once more.
  const start = new Date(Date.now() + 2 * 86400000).toISOString();
  const later = await host.create(base + "/meetings", {
    title: "Da annullare " + suffix,
    agenda: "",
    project_id: portal,
    starts_at: start,
    ends_at: new Date(Date.parse(start) + 1800000).toISOString(),
    time_zone: "Europe/Rome",
    participant_ids: [],
    e2ee: false,
  });
  await page.goto(screen("&meeting=" + later.id));
  assert.equal(
    await page.getByRole("button", { name: "Avvia ed entra" }).isDisabled(),
    true,
  );
  await page.getByRole("button", { name: "Annulla la riunione" }).click();
  await page.getByRole("button", { name: "Conferma, annulla" }).click();
  await room.getByText("Annullata.").waitFor();

  // An encrypted meeting asks for its key and has no room chat.
  const secret = await host.create(base + "/meetings", {
    title: "Riservata " + suffix,
    agenda: "",
    project_id: portal,
    starts_at: new Date(Date.now() - 60000).toISOString(),
    ends_at: new Date(Date.now() + 1800000).toISOString(),
    time_zone: "Europe/Rome",
    participant_ids: [],
    e2ee: true,
  });
  await owner.query(
    "UPDATE meetings SET state='live',started_at=now() WHERE id=$1",
    [secret.id],
  );
  await page.goto(screen("&meeting=" + secret.id));
  await room.getByRole("button", { name: "Entra", exact: true }).click();
  await page.getByRole("heading", { name: "Serve la chiave" }).waitFor();
  const enter = page.getByRole("button", { name: "Entra", exact: true });
  assert.equal(await enter.isDisabled(), true);
  await page.getByRole("button", { name: "Genera una chiave" }).click();
  await check(page, "meetings-key");
  await enter.click();
  await stage.getByRole("heading", { name: "Riservata " + suffix }).waitFor();
  assert.equal(await panel.getByRole("button", { name: /^Chat/ }).count(), 0);

  // Entering another room leaves the first one.
  const second = await host.create(base + "/meetings", {
    title: "Seconda sala " + suffix,
    agenda: "",
    project_id: portal,
    starts_at: new Date(Date.now() - 60000).toISOString(),
    ends_at: new Date(Date.now() + 1800000).toISOString(),
    time_zone: "Europe/Rome",
    participant_ids: [],
    e2ee: false,
  });
  await owner.query(
    "UPDATE meetings SET state='live',started_at=now() WHERE id=$1",
    [second.id],
  );
  await stage.getByRole("button", { name: "Riduci e continua" }).click();
  await page
    .getByRole("navigation")
    .first()
    .getByRole("link", { name: "Riunioni" })
    .click();
  await page.getByRole("button", { name: "Seconda sala " + suffix }).click();
  await room.getByRole("button", { name: "Entra", exact: true }).click();
  await stage
    .getByRole("heading", { name: "Seconda sala " + suffix })
    .waitFor();
  await page.waitForTimeout(500);
  const { rows: open } = await owner.query(
    "SELECT meeting_id FROM meeting_room_sessions WHERE user_id=$1 AND left_at IS NULL",
    [host.id],
  );
  assert.deepEqual(open, [{ meeting_id: second.id }]);
  await stage.getByRole("button", { name: "Esci", exact: true }).click();
  await stage.getByRole("button", { name: "Esci solo tu" }).click();
  await room.getByRole("button", { name: "Entra", exact: true }).waitFor();

  assert.deepEqual(
    problems.filter(
      (problem) =>
        // Expected without a media server, without recording storage and for
        // the chat of a room that has just closed. LiveKit logs the end of a
        // connection with the name of its room.
        !/\/media\/rtc\b|signal request|\/(?:recording|messages)$|\{room: forma-|^(?:Forbidden|DataChannel error|publisher data channel) |status of 503|WebSocket|signal connection|room connection/i.test(
          problem,
        ),
    ),
    [],
  );
  console.log("Riunioni screen checks passed.");
} finally {
  await finish();
}
