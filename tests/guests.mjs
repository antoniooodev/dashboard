// Checks the pages for people outside a workspace: shared projects, invitations,
// shared files and the door of a meeting. No media server has to answer:
// tests/meeting-media.mjs holds the call itself.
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

const secret = "a".repeat(64);
const phone = { width: 390, height: 844 };

try {
  const host = await signIn();
  const guest = await signIn();
  const { workspaces } = await host.call("GET", "me");
  const workspace = workspaces.find(({ name }) => name === "Studio Atlas").id;
  const base = "workspaces/" + workspace;
  const { projects } = await host.call("GET", base + "/overview");
  const { id: portal } = projects.find(
    ({ name }) => name === "Portale clienti",
  );
  // A guest belongs to no workspace.
  await owner.query("UPDATE memberships SET active=false WHERE user_id=$1", [
    guest.id,
  ]);
  const mark = guest.id.slice(0, 4);
  const today = new Date().toISOString().slice(0, 10);
  const shared = `Bozza per gli ospiti ${mark}`;
  await host.create(base + "/tasks", {
    title: shared,
    project_id: portal,
    due: addDays(today, 4),
    priority: "Media",
    share_with_project: true,
  });
  const hidden = `Appunto interno ${mark}`;
  await host.create(base + "/tasks", {
    title: hidden,
    project_id: portal,
    due: addDays(today, 4),
    priority: "Media",
  });
  let revision = 0;
  const grant = (sections, expires_at) =>
    host.call("PUT", `${base}/projects/${portal}/guests/${guest.id}`, {
      revision: revision++,
      sections,
      expires_at,
    });

  // Shared projects: signing in comes back here, and access ends at once.
  const page = await watch(guest.context);
  await page.goto(origin + "/accessi-ospite");
  await page
    .getByRole("heading", { name: "Nessun progetto condiviso" })
    .waitFor();
  await check(page, "guests-empty");
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
  await grant(["tasks"], tomorrow);
  await page.reload();
  await page
    .getByRole("heading", { name: "Portale clienti", level: 1 })
    .waitFor();
  await page.getByText(shared).waitFor();
  assert.equal(await page.getByText(hidden).count(), 0);
  for (const name of ["Appuntamenti", "Note"])
    assert.equal(await page.getByRole("heading", { name }).count(), 0);
  await grant(["tasks", "calendar", "notes"], tomorrow);
  await page.reload();
  await page.getByRole("heading", { name: "Note", exact: true }).waitFor();
  await page.getByRole("heading", { name: "Appuntamenti" }).waitFor();
  await check(page, "guests-project");
  await page.emulateMedia({ colorScheme: "dark" });
  await check(page, "guests-dark");
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize(phone);
  await check(page, "guests-phone");
  await grant(["tasks"], null);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page
    .getByRole("heading", { name: "Nessun progetto condiviso" })
    .waitFor();
  assert.equal(await page.getByText(shared).count(), 0);

  // The other pages need no account. Refused links are expected errors.
  const outside = await newVisitor({
    viewport: { width: 1440, height: 900 },
  });
  const door = await outside.newPage();
  const visit = async (path) => {
    // The same address with another hash would not load again.
    await door.goto("about:blank");
    await door.goto(origin + path);
  };
  const newcomer = await newVisitor();
  const entry = await newcomer.newPage();
  await entry.goto(origin + "/accessi-ospite");
  // The local service signs in by itself on the entry page.
  await entry.waitForURL(origin + "/accessi-ospite");
  await entry
    .getByRole("heading", { name: "Nessun progetto condiviso" })
    .waitFor();
  assert.equal(await entry.evaluate(() => sessionStorage.length), 0);
  await newcomer.close();

  // An invitation says at once that it is over.
  await visit("/invito");
  await door.getByRole("heading", { name: "Apri il tuo invito" }).waitFor();
  await door.getByLabel("Link o codice d’invito").waitFor();
  await visit("/invito#" + secret);
  await door.getByRole("alert").getByText("Un invito dura 24 ore").waitFor();
  await check(door, "guests-invito");

  for (const [path, button, refused] of [
    [
      "/condivisione-file",
      "Scarica file",
      "00000000-0000-4000-8000-000000000000." + secret,
    ],
  ]) {
    await visit(path);
    await door.getByText("Il link non è completo.").waitFor();
    await visit(path + "#not-a-link");
    await door.getByText("Il link non è completo.").waitFor();
    await visit(`${path}#${refused}`);
    await door.getByRole("button", { name: button }).waitFor();
    assert.equal(new URL(door.url()).hash, "");
    await check(door, "guests" + path.replace("/", "-"));
    await door.getByRole("button", { name: button }).click();
    await door.getByRole("alert").first().waitFor();
  }
  await door.getByText(/Questo link è scaduto/).waitFor();

  // The door of a meeting, up to the moment when the host opens it.
  await visit("/riunione-invitato");
  await door.getByText(/Apri il link completo/).waitFor();
  await owner.query(
    "INSERT INTO workspace_meeting_guest_access VALUES($1) ON CONFLICT DO NOTHING",
    [workspace],
  );
  const meeting = await host.create(base + "/meetings", {
    title: "Incontro con ospiti " + mark,
    agenda: "",
    project_id: portal,
    starts_at: new Date(Date.now() + 60_000).toISOString(),
    ends_at: new Date(Date.now() + 1_800_000).toISOString(),
    time_zone: "Europe/Rome",
    participant_ids: [],
    e2ee: false,
  });
  const room = `${base}/meetings/${meeting.id}`;
  // Starting it through the service would need a media server.
  await owner.query(
    "UPDATE meetings SET state='live',started_at=now() WHERE id=$1",
    [meeting.id],
  );
  const invited = await host.call("POST", room + "/guests", {
    label: "Giorgia Neri",
    minutes: 60,
  });
  await visit(invited.path);
  await door.getByText(/Entri appena ti apre/).waitFor();
  assert.equal(new URL(door.url()).hash, "");
  await check(door, "guests-door");
  // The link works once, and the same person can load the page again.
  await door.reload();
  await door.getByText(/Entri appena ti apre/).waitFor();
  const { items } = await host.call("GET", room + "/guests");
  const change = (action) =>
    host.call("PUT", `${room}/guests/${items[0].id}`, { action });
  await change("admit");
  await door.getByRole("button", { name: "Entra nella sala" }).waitFor();
  await door.setViewportSize(phone);
  await check(door, "guests-ready");
  await door.getByRole("button", { name: "Entra nella sala" }).click();
  const stage = door.getByRole("region", { name: "Sala", exact: true });
  await stage.getByRole("heading", { name: "Riunione" }).waitFor();
  await check(door, "guests-room-phone");
  await stage.getByRole("button", { name: "Esci dalla sala" }).click();
  await door.getByRole("heading", { name: "Hai lasciato la sala" }).waitFor();
  await door.getByRole("button", { name: "Torna alla porta" }).click();
  await door.getByRole("button", { name: "Entra nella sala" }).waitFor();
  await door.setViewportSize({ width: 1440, height: 900 });
  await change("revoke");
  await door.getByRole("button", { name: "Entra nella sala" }).click();
  await door.getByText(/L’invito è scaduto/).waitFor();
  const stranger = await (await newVisitor()).newPage();
  await stranger.goto(origin + invited.path);
  await stranger.getByText(/L’invito è scaduto/).waitFor();

  // The project that is no longer shared answers 404.
  assert.deepEqual(
    problems.filter(
      (problem) => !/status of 404 .*\/me\/guest-projects\//.test(problem),
    ),
    [],
  );
  console.log(
    "PASS shared projects, chosen parts, the end of access, incomplete and expired links, the door of a meeting, dark theme, phone layout and accessibility.",
  );
} finally {
  await finish();
}
