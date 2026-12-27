// Checks the Agenda screen from the hour grid to phones, with two people.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  addDays,
  check,
  finish,
  loaded,
  origin,
  owner,
  problems,
  signIn,
  watch,
} from "./helpers/faldone.mjs";

const today = new Date().toISOString().slice(0, 10);
// The following week is entirely in the future, so rooms can be booked.
const monday = addDays(today, 7 - ((new Date(today).getUTCDay() + 6) % 7));
const day = (count) => addDays(monday, count);

try {
  // Days and hours below are written in UTC, the zone of synthetic people.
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
  const timed = (person, title, on, start, end, fields) =>
    person.create(base + "/calendar/events", {
      title,
      kind: "timed",
      starts_at: `${on}T${start}:00Z`,
      ends_at: `${on}T${end}:00Z`,
      time_zone: "UTC",
      visibility: "personal",
      ...fields,
    });
  await timed(reader, "Visita medica", day(0), "10:00", "11:00");
  await timed(peer, "Impegno riservato di Ada", day(1), "14:00", "16:00");
  await peer.call(
    "PUT",
    `${base}/calendar/projects/${portal}/availability-sharing`,
    { enabled: true },
  );
  await reader.create(base + "/calendar/events", {
    title: "Fiera del libro",
    kind: "all_day",
    event_day: day(2),
    last_day: day(4),
    visibility: "personal",
  });

  const page = await watch(reader.context);
  const agenda = page.getByRole("region", { name: "Agenda", exact: true });
  const sheet = (name) => page.getByRole("region", { name, exact: true });
  const view = (name) => agenda.getByRole("button", { name, exact: true });
  const entry = (name) => agenda.getByRole("button", { name });

  // The menu leads here, and the arrows change the week.
  await page.goto(origin + "/settimana");
  await page.getByRole("link", { name: "Agenda", exact: true }).click();
  await page.waitForURL(/\/agenda\?/);
  await agenda.getByRole("button", { name: "Settimana successiva" }).click();
  await entry(/Visita medica/).waitFor();
  assert.equal(await entry(/^Fiera del libro/).count(), 1);
  assert.equal(await page.getByText("Impegno riservato di Ada").count(), 0);
  await check(page, "agenda-week");

  // Dragging an appointment changes its hour, and the change can be undone.
  const until = async (probe) => {
    for (let attempt = 0; !(await probe()); attempt++) {
      assert.ok(attempt < 50, "The new hour must be saved.");
      await page.waitForTimeout(100);
    }
  };
  const visit = () =>
    owner
      .query(
        "SELECT to_char(starts_at AT TIME ZONE 'UTC','HH24:MI') AS at FROM calendar_events WHERE workspace_id=$1 AND title='Visita medica'",
        [workspace],
      )
      .then(({ rows }) => rows[0].at);
  const held = await entry(/Visita medica/).boundingBox();
  await page.mouse.move(held.x + 30, held.y + 12);
  await page.mouse.down();
  await page.mouse.move(held.x + 30, held.y + 40, { steps: 4 });
  await page.mouse.move(held.x + 30, held.y + 72, { steps: 4 });
  await page.mouse.up();
  await entry(/Visita medica 11:00/).waitFor();
  await until(async () => (await visit()) === "11:00");
  await agenda.getByRole("button", { name: "Annulla", exact: true }).click();
  await entry(/Visita medica 10:00/).waitFor();
  await until(async () => (await visit()) === "10:00");

  // An empty place in the grid gives its day and time to a new appointment.
  const column = agenda.locator(".hour-day").first();
  const box = await column.boundingBox();
  await column.click({ position: { x: box.width / 2, y: 9.6 * 60 } });
  const form = sheet("Nuovo appuntamento");
  await form.getByLabel("Titolo").fill("Revisione del portale");
  assert.equal(
    await form.getByLabel("Inizio", { exact: true }).inputValue(),
    day(0),
  );
  assert.equal(
    await form.getByLabel("Dalle", { exact: true }).inputValue(),
    "09:30",
  );
  assert.equal(
    await form.getByLabel("Alle", { exact: true }).inputValue(),
    "10:30",
  );

  // Overlaps show while the form is filled in, without names of private events.
  await form.getByText("In quell’orario hai già:").waitFor();
  await form.getByText("Visita medica").waitFor();
  await form.getByLabel("Per chi").selectOption(portal);
  await form.getByLabel("Inizio", { exact: true }).fill(day(1));
  assert.equal(
    await form.getByLabel("Fine", { exact: true }).inputValue(),
    day(1),
  );
  await form.getByLabel("Dalle", { exact: true }).fill("15:00");
  await form.getByLabel("Alle", { exact: true }).fill("15:30");
  await form.getByLabel("Scegli chi invitare").check();
  await form.getByRole("checkbox", { name: /Ada Sintetica/ }).check();
  await form
    .getByRole("listitem")
    .filter({ hasText: "Ada Sintetica" })
    .getByText("occupata", { exact: true })
    .waitFor();
  assert.equal(await form.getByText("Visita medica").count(), 0);
  await check(page, "agenda-new");

  // A wrong end is explained, then a weekly series is saved.
  await form.getByLabel("Alle", { exact: true }).fill("14:00");
  await form.getByRole("button", { name: "Aggiungi all’agenda" }).click();
  await form.getByText("La fine deve seguire l’inizio.").waitFor();
  await form.getByLabel("Alle", { exact: true }).fill("15:30");
  await form
    .getByRole("group", { name: "Aggiungi", exact: true })
    .getByRole("button", { name: "Ripetizione" })
    .click();
  await form.getByLabel("Si ripete").selectOption("weekly");
  await form.getByLabel("Quante volte in tutto").fill("3");
  await form.getByRole("button", { name: "Aggiungi all’agenda" }).click();
  const event = sheet("Revisione del portale");
  await event.getByText("1 di 3").waitFor();
  await entry(/^Revisione del portale 15:00.*fino alle 15:30/).waitFor();
  await check(page, "agenda-event");

  // The invited person gets one invitation for each date.
  const { rows: invitations } = await owner.query(
    `SELECT e.id FROM calendar_events e JOIN calendar_invitations p
       ON p.workspace_id=e.workspace_id AND p.event_id=e.id
     WHERE e.workspace_id=$1 AND e.title='Revisione del portale' AND p.user_id=$2`,
    [workspace, peer.id],
  );
  assert.equal(invitations.length, 3);

  // A change made elsewhere is never overwritten.
  await event.getByRole("button", { name: "Modifica", exact: true }).click();
  const edit = sheet("Modifica appuntamento");
  await edit.getByLabel("Titolo").fill("Titolo che arriva tardi");
  const id = new URL(page.url()).searchParams
    .getAll("sheet")
    .find((name) => name.startsWith("event:"))
    .slice(6);
  const path = `${base}/calendar/events/${id}`;
  const current = await reader.call("GET", path);
  await reader.call("PUT", path, {
    version: current.event_version,
    title: "Revisione accessi",
    description: "",
    kind: "timed",
    starts_at: current.starts_at,
    ends_at: current.ends_at,
    time_zone: current.time_zone,
  });
  await edit.getByRole("button", { name: "Salva le modifiche" }).click();
  await edit.getByText("è cambiato mentre lo modificavi").waitFor();
  problems.splice(
    0,
    problems.length,
    ...problems.filter((problem) => !problem.includes("status of 409")),
  );
  await page.goBack();
  await edit.waitFor({ state: "detached" });

  // Moving it keeps the invited person and closes the form.
  const revised = sheet("Revisione accessi");
  await revised.getByRole("button", { name: "Modifica", exact: true }).click();
  await edit.getByLabel("Alle", { exact: true }).fill("16:15");
  assert.ok(
    await edit.getByRole("checkbox", { name: /Ada Sintetica/ }).isChecked(),
  );
  await edit.getByRole("button", { name: "Salva le modifiche" }).click();
  await edit.waitFor({ state: "detached" });
  await entry(/^Revisione accessi 15:00.*fino alle 16:15/).waitFor();

  // Cancelling asks first and can include the following dates.
  await revised.getByRole("button", { name: "Annulla appuntamento" }).click();
  await revised
    .getByRole("button", { name: "Annulla questo e i successivi" })
    .click();
  await entry(/Revisione accessi/).waitFor({ state: "detached" });
  const { rows: left } = await owner.query(
    "SELECT id FROM calendar_events WHERE workspace_id=$1 AND id=ANY($2) AND NOT cancelled",
    [workspace, invitations.map((row) => row.id)],
  );
  assert.equal(left.length, 0);
  await page.keyboard.press("Escape");
  await revised.waitFor({ state: "detached" });

  // An invitation waits in yellow words as well as in yellow.
  await owner.query(
    "INSERT INTO project_delegates(workspace_id,project_id,user_id) VALUES($1,$2,$3)",
    [workspace, portal, peer.id],
  );
  await timed(peer, "Invito di Ada", day(3), "09:00", "10:00", {
    visibility: "project",
    project_id: portal,
  });
  await page.reload();
  await entry(/Invito di Ada 09:00, da confermare/).click();
  await sheet("Invito di Ada")
    .getByRole("button", { name: "Partecipo", exact: true })
    .click();
  await entry(/Invito di Ada 09:00 Portale clienti/).waitFor();
  await page.keyboard.press("Escape");

  // Rooms: add one, book it, and see it taken under the hours.
  await agenda.getByRole("button", { name: "Sale e risorse" }).click();
  await sheet("Sale e risorse")
    .getByRole("button", { name: "Aggiungi sala o attrezzatura" })
    .click();
  const room = sheet("Nuova sala o attrezzatura");
  const name = "Sala " + crypto.randomUUID().slice(0, 6);
  await room.getByLabel("Nome").fill(name);
  await room.getByLabel("Dove si trova").fill("Primo piano");
  await room.getByRole("button", { name: "Salva" }).click();
  await room.waitFor({ state: "detached" });
  await page.keyboard.press("Escape");
  await sheet("Sale e risorse").waitFor({ state: "detached" });
  const cell = agenda.locator(`[data-opens$="/${day(3)}"]`).filter({
    has: page.locator(`xpath=self::*[starts-with(@aria-label,"${name}")]`),
  });
  await cell.click();
  const booking = sheet(name);
  await booking.getByLabel("Dalle", { exact: true }).fill("15:00");
  await booking.getByLabel("Alle", { exact: true }).fill("16:30");
  await booking.getByRole("button", { name: "Prenota" }).click();
  await booking.getByText("Prenotata da te").waitFor();
  await cell.filter({ hasText: "Occupata 15:00–16:30" }).waitFor();
  await check(page, "agenda-room");
  await booking.getByRole("button", { name: /^Annulla la prenot/ }).click();
  await booking.getByRole("button", { name: /^Conferma/ }).click();
  await cell.filter({ hasText: "Libera" }).waitFor();
  await page.keyboard.press("Escape");
  await booking.waitFor({ state: "detached" });

  // Calendar files go out and come back once.
  await agenda.getByRole("button", { name: "Calendari", exact: true }).click();
  const calendars = sheet("Calendari collegati");
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    calendars.getByRole("button", { name: "Scarica" }).click(),
  ]);
  // The private address of this calendar shows once and can be turned off.
  await calendars.getByRole("button", { name: "Crea l’indirizzo" }).click();
  await calendars.getByLabel("Link").waitFor();
  const { subscription } = await reader.call("GET", base + "/calendar/feeds");
  assert.ok(subscription.created_at);
  await calendars.getByRole("button", { name: "Disattiva" }).click();
  await calendars.getByLabel("Link").waitFor({ state: "detached" });
  // An address inside the network is refused in words.
  await calendars.getByRole("button", { name: "Google Calendar" }).click();
  await calendars
    .getByLabel("Indirizzo del calendario")
    .fill("https://127.0.0.1/basic.ics");
  await calendars.getByRole("button", { name: "Collega", exact: true }).click();
  await calendars.getByText("L’indirizzo non è valido.").waitFor();
  problems.splice(
    0,
    problems.length,
    ...problems.filter((problem) => !problem.includes("status of 400")),
  );
  const exported = await readFile(await download.path(), "utf8");
  assert.match(exported, /^BEGIN:VCALENDAR/);
  assert.match(exported, /Visita medica/);
  const stamp = day(5).replaceAll("-", "");
  const ics = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Synthetic//Check//EN",
    "BEGIN:VEVENT",
    "UID:" + crypto.randomUUID(),
    `DTSTAMP:${stamp}T080000Z`,
    `DTSTART:${stamp}T080000Z`,
    `DTEND:${stamp}T090000Z`,
    "SUMMARY:Evento importato",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
  const load = () =>
    calendars.getByLabel("File ICS da importare").setInputFiles({
      name: "agenda.ics",
      mimeType: "text/calendar",
      buffer: Buffer.from(ics),
    });
  await load();
  await calendars.getByText("1 evento aggiunto.").waitFor();
  await entry(/^Evento importato 08:00/).waitFor();
  await load();
  await calendars.getByText("0 eventi aggiunti. Già presenti: 1.").waitFor();
  const sharing = calendars.getByRole("switch", { name: "Portale clienti" });
  await owner.query(
    "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE user_id=$1",
    [reader.id],
  );
  await sharing.click();
  const confirm = calendars.getByRole("button", { name: "Conferma accesso" });
  await confirm.click();
  await confirm.waitFor({ state: "detached" });
  assert.equal(await sharing.isChecked(), false);
  await sharing.click();
  await page.waitForFunction(
    (element) => element.checked && !element.disabled,
    await sharing.elementHandle(),
  );
  await check(page, "agenda-calendars");

  // An event for everyone shows who is busy among the people who share it.
  const company = "Eventi di tutto il workspace";
  await calendars.getByRole("switch", { name: company }).waitFor();
  await peer.call("PUT", `${base}/calendar/workspace/availability-sharing`, {
    enabled: true,
  });
  const assembly = await timed(
    reader,
    "Assemblea di tutti",
    day(1),
    "15:00",
    "15:30",
    { visibility: "workspace" },
  );
  await page.goto(
    `${origin}/agenda?w=${workspace}&day=${day(1)}&sheet=event:${assembly.id}`,
  );
  await sheet("Assemblea di tutti")
    .getByRole("button", { name: "Modifica", exact: true })
    .click();
  await edit
    .getByRole("listitem")
    .filter({ hasText: "Ada Sintetica" })
    .getByText("occupata", { exact: true })
    .waitFor();
  assert.equal(await edit.getByText("Impegno riservato di Ada").count(), 0);

  // The next appointment stays in sight on every screen until it is hidden.
  // Appointments start on a whole minute.
  const soon = Math.floor(Date.now() / 60_000 + 11) * 60_000;
  const about = await reader.create(base + "/calendar/events", {
    title: "Prova luci",
    kind: "timed",
    starts_at: new Date(soon).toISOString().replace(".000", ""),
    ends_at: new Date(soon + 1_800_000).toISOString().replace(".000", ""),
    time_zone: "UTC",
    visibility: "personal",
  });
  await timed(peer, "Prova di Ada", today, "00:00", "23:59");
  await page.goto(`${origin}/documenti?w=${workspace}`);
  const reminder = page.getByRole("region", { name: "Promemoria" });
  await reminder.getByText("Prova luci").first().waitFor();
  await reminder.getByText(/^tra (9|10|11) minuti$/).waitFor();
  await check(page, "reminder");
  await page.setViewportSize({ width: 390, height: 844 });
  await check(page, "phone-reminder");
  await page.setViewportSize({ width: 1440, height: 900 });
  await reminder.getByRole("link", { name: "Apri Prova luci" }).click();
  await page.waitForURL(/\/settimana\?/);
  await sheet("Prova luci").waitFor();
  assert.ok(page.url().includes(about.id));
  await reminder.getByRole("button", { name: "Nascondi" }).click();
  await reminder.waitFor({ state: "detached" });
  const preferences = await reader.call("GET", "me");
  await reader.call("PUT", "me/profile", {
    name: preferences.name,
    timezone: preferences.timezone,
    version: preferences.version,
    event_reminders: false,
  });
  await page.reload();
  await sheet("Prova luci").waitFor();
  await loaded(page);
  assert.equal(await reminder.count(), 0);

  // The start page brings the answer of an external calendar back here.
  await page.evaluate(
    (address) => sessionStorage.setItem("faldone-return", address),
    `/agenda?w=${workspace}&sheet=calendars:`,
  );
  await page.goto(`${origin}/?w=${workspace}&calendar_sync=cancelled`);
  await calendars.getByText("Collegamento annullato.").waitFor();
  assert.equal(new URL(page.url()).pathname, "/agenda");
  await page.keyboard.press("Escape");
  await calendars.waitFor({ state: "detached" });

  // Month and list show the same work, and the filter keeps one part of it.
  await page.goto(`${origin}/agenda?w=${workspace}&view=month&day=${day(0)}`);
  await entry(/Visita medica/).waitFor();
  await check(page, "agenda-month");
  await agenda
    .locator('.month-day[aria-label*="impegni"]')
    .first()
    .click({ position: { x: 20, y: 18 } });
  await agenda
    .getByRole("button", { name: "Giorno", exact: true, pressed: true })
    .waitFor();
  await check(page, "agenda-day");
  await page.goBack();
  await view("Elenco").click();
  await entry(/Visita medica/).waitFor();
  await check(page, "agenda-list");
  const shown = page
    .getByRole("complementary", { name: "Mese e calendari" })
    .getByRole("switch");
  const calendarOf = (name) => shown.and(page.getByLabel(name));
  // The address keeps the choice, so a switch moves a moment after the click.
  await calendarOf("Solo tuoi").click();
  await entry(/Visita medica/).waitFor({ state: "detached" });
  await entry(/Invito di Ada/).waitFor();
  await calendarOf("Solo tuoi").click();
  await calendarOf("Portale clienti").click();
  await entry(/Visita medica/).waitFor();
  await entry(/Invito di Ada/).waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Mostra tutti" }).click();
  await entry(/Invito di Ada/).waitFor();
  // The small month leads to any day, and stays at hand on narrow screens.
  await page.setViewportSize({ width: 1100, height: 900 });
  await agenda.getByRole("button", { name: "Mostra", exact: true }).click();
  await agenda.getByRole("switch", { name: "Portale clienti" }).waitFor();
  await check(page, "agenda-calendars");
  await agenda.getByRole("button", { name: "Mese dopo" }).click();
  await agenda.locator(".mini-days button").nth(10).click();
  await page.waitForURL(/day=/);
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1440, height: 900 });

  // The short form in the week leads to the full one.
  await page.goto(
    `${origin}/settimana?w=${workspace}&sheet=${encodeURIComponent(`new:${portal}/${day(1)}`)}`,
  );
  const short = sheet("Nuova voce");
  await short.getByRole("button", { name: "Evento" }).click();
  await short.getByRole("link", { name: /^Ripetizioni, invitati/ }).click();
  await page.waitForURL(/\/agenda\?/);
  assert.equal(await form.getByLabel("Per chi").inputValue(), portal);
  assert.equal(
    await form.getByLabel("Inizio", { exact: true }).inputValue(),
    day(1),
  );
  await page.keyboard.press("Escape");
  await form.waitFor({ state: "detached" });

  // Dark theme.
  await page.getByRole("button", { name: "Passa al tema scuro" }).click();
  await page.goto(`${origin}/agenda?w=${workspace}&day=${day(0)}`);
  await entry(/Visita medica/).waitFor();
  await check(page, "agenda-dark");
  await view("Mese").click();
  await entry(/Visita medica/).waitFor();
  await check(page, "agenda-month-dark");

  // Phones.
  await page.setViewportSize({ width: 390, height: 844 });
  await check(page, "phone-agenda-month");
  await view("Elenco").click();
  await entry(/Visita medica/).waitFor();
  await check(page, "phone-agenda-list");
  await view("Settimana").click();
  await entry(/Visita medica/).waitFor();
  await check(page, "phone-agenda-week");
  await agenda.locator(".phone-day button").nth(3).click();
  await entry(/Invito di Ada/).click();
  await sheet("Invito di Ada").waitFor();
  await check(page, "phone-agenda-event");
  await page.goBack();
  await agenda.getByRole("button", { name: "Nuovo appuntamento" }).click();
  await form.waitFor();
  assert.equal(
    await form.getByLabel("Inizio", { exact: true }).inputValue(),
    day(3),
  );
  await check(page, "phone-agenda-new");

  // The old sign-in is part of this check.
  assert.deepEqual(
    problems.filter((problem) => !/status of 428/.test(problem)),
    [],
  );
  console.log(
    "PASS hour grid, month and list, appointments with series, guests and overlaps, concurrent changes, rooms, calendar files, external calendar return, themes, phone layout and accessibility.",
  );
} finally {
  await finish();
}
