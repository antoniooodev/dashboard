// Two people call each other from the messages, with synthetic devices.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import {
  check,
  finish,
  loaded,
  origin,
  owner,
  problems,
  signIn,
  watch,
} from "./helpers/faldone.mjs";

const devices = await chromium.launch({
  channel: "chromium",
  args: [
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
  ],
});
// Most people have not allowed the microphone yet when they call.
const cautious = await chromium.launch({
  channel: "chromium",
  args: ["--use-fake-device-for-media-stream"],
});
async function person(session, browser = devices) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    storageState: await session.context.storageState(),
    permissions: browser === devices ? ["microphone", "camera"] : [],
  });
  context.setDefaultTimeout(12_000);
  return watch(context);
}
try {
  const [caller, peer] = [await signIn(), await signIn()];
  const { workspaces } = await caller.call("GET", "me");
  const w = workspaces.find(({ name }) => name === "Studio Atlas").id;
  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [w, peer.id],
  );
  await owner.query("UPDATE identities SET name=$2 WHERE id=$1", [
    caller.id,
    "Ada Rossi",
  ]);
  await owner.query("UPDATE identities SET name=$2 WHERE id=$1", [
    peer.id,
    "Bruno Conti",
  ]);
  const { id: thread } = await caller.chat("POST", `workspaces/${w}/threads`, {
    id: crypto.randomUUID(),
    members: [peer.id],
  });
  await caller.chat("POST", `workspaces/${w}/threads/${thread}/messages`, {
    id: crypto.randomUUID(),
    body: "Ti chiamo tra poco.",
  });
  const [first, second] = await Promise.all([person(caller), person(peer)]);
  await Promise.all([
    first.goto(`${origin}/messaggi?w=${w}&thread=${thread}`),
    second.goto(`${origin}/attivita?w=${w}`),
  ]);
  await loaded(second);
  const shots = process.env.SHOTS;
  const shot = (page, name) =>
    shots && page.screenshot({ path: `${shots}/call-${name}.png` });

  // The other person hears it on any screen, and answers there.
  await first.getByRole("button", { name: "Videochiamata" }).click();
  const mine = first.getByRole("region", { name: "Chiamata con Bruno Conti" });
  await mine.getByText("Chiamata in corso…").waitFor();
  const ring = second.getByRole("region", { name: "Chiamata in arrivo" });
  await ring.getByText("Ada Rossi").waitFor();
  await shot(first, "calling");
  await shot(second, "ringing");
  await check(second, "ringing");
  await ring.getByRole("button", { name: "Rispondi", exact: true }).click();
  const theirs = second.getByRole("region", { name: "Chiamata con Ada Rossi" });
  for (const window of [mine, theirs])
    await window.locator("video").nth(1).waitFor();
  await mine.locator(".elapsed").waitFor();
  await second.waitForTimeout(800);
  await shot(first, "window");
  await shot(second, "answered");

  // It follows the reader to another area, small, large and dragged.
  await second.locator('.rail-area[href^="/spese"]').click();
  await second.getByRole("heading", { level: 1, name: "Spese" }).waitFor();
  await theirs.locator("video").nth(1).waitFor();
  const before = await theirs.boundingBox();
  await second.mouse.move(before.x + 60, before.y + 24);
  await second.mouse.down();
  await second.mouse.move(before.x - 300, before.y + 200, { steps: 4 });
  await second.mouse.up();
  const after = await theirs.boundingBox();
  assert.ok(after.x < before.x - 300 && after.y > before.y + 100, "It moves.");
  // A page that becomes smaller keeps it in sight.
  const size = second.viewportSize();
  await second.setViewportSize({ width: 390, height: 844 });
  await second.waitForTimeout(400);
  const narrow = await theirs.boundingBox();
  assert.ok(narrow.x >= 0 && narrow.x + narrow.width <= 390, "It stays.");
  await second.setViewportSize(size);
  await theirs.getByRole("button", { name: "Riempi la pagina" }).click();
  await second.waitForTimeout(300);
  await shot(second, "full");
  await theirs.getByRole("button", { name: "Torna alla finestra" }).click();
  await theirs.getByRole("button", { name: "Riduci" }).click();
  await theirs.getByRole("button", { name: "Spegni il microfono" }).click();
  await theirs.getByRole("button", { name: "Accendi il microfono" }).waitFor();
  await shot(second, "small");
  await theirs.getByRole("button", { name: "Riaggancia" }).click();
  await theirs.waitFor({ state: "detached" });

  // The other side learns that it is over, and the conversation keeps it.
  await mine.waitFor({ state: "detached" });
  await first.getByText("La chiamata è finita.").waitFor();
  await first.getByRole("button", { name: "Ho capito" }).click();
  await first.locator(".past-call", { hasText: "Videochiamata" }).waitFor();

  // Nobody answers: the caller gives up, and the other person finds a notice.
  await first.getByRole("button", { name: "Chiamata", exact: true }).click();
  await ring.waitFor();
  await mine.getByRole("button", { name: "Riaggancia" }).click();
  await ring.waitFor({ state: "detached" });
  await first
    .locator(".past-call", { hasText: "Nessuno ha risposto" })
    .waitFor();
  await second
    .getByRole("button", { name: /^Notifiche, \d+ da guardare/ })
    .click();
  const notices = second.getByRole("dialog", { name: "Notifiche" });
  await notices.getByText("Chiamata persa").waitFor();
  await second.waitForTimeout(400);
  await shot(second, "missed");
  await notices.getByRole("link", { name: /Chiamata persa/ }).click();
  await second.locator(".past-call[data-missed]").waitFor();

  // Declined, the caller reads it at once.
  await first.getByRole("button", { name: "Chiamata", exact: true }).click();
  await ring.getByRole("button", { name: "Rifiuta" }).click();
  await mine.waitFor({ state: "detached" });
  await first
    .locator(".past-call", { hasText: "Chiamata rifiutata" })
    .waitFor();
  await shot(first, "history");
  await check(first, "past calls");

  // Without the permission the call still connects, and says what is missing.
  await first.close();
  const careful = await person(caller, cautious);
  await careful.goto(`${origin}/messaggi?w=${w}&thread=${thread}`);
  await careful.getByRole("button", { name: "Chiamata", exact: true }).click();
  const silent = careful.getByRole("region", {
    name: "Chiamata con Bruno Conti",
  });
  await silent.getByText("Chiamata in corso…").waitFor();
  await silent
    .getByText("Verifica i permessi del dispositivo nel browser.")
    .waitFor();
  await ring.getByRole("button", { name: "Rispondi", exact: true }).click();
  await silent.locator(".elapsed").waitFor();
  await shot(careful, "without-permission");
  await silent.getByRole("button", { name: "Riaggancia" }).click();
  await silent.waitFor({ state: "detached" });
  await theirs.waitFor({ state: "detached" });
  await careful.waitForTimeout(1000);
  // Development shows every one of these to the reader, so none may appear.
  assert.deepEqual(problems, []);
  console.log("The calls passed.");
} finally {
  await Promise.all([devices.close(), cautious.close()]);
  await finish();
}
