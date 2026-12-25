// Holds a real call in the Riunioni room between two synthetic people.
// It needs a local service connected to a LiveKit server, and Chromium for
// its synthetic camera, microphone and screen.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import {
  check,
  finish,
  origin,
  owner,
  problems,
  signIn,
  watch,
} from "./helpers/faldone.mjs";

const call = await chromium.launch({
  channel: "chromium",
  args: [
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
  ],
});

/** Moves a signed-in person to the browser with synthetic devices. */
async function caller(person) {
  const context = await call.newContext({
    viewport: { width: 1440, height: 900 },
    storageState: await person.context.storageState(),
    permissions: ["microphone", "camera"],
  });
  context.setDefaultTimeout(10_000);
  return watch(context);
}
const stageOf = (page) =>
  page.getByRole("region", { name: "Sala", exact: true });
const tile = (page, name) =>
  stageOf(page).getByRole("figure").filter({ hasText: name });

/** Decoded frames must keep arriving. */
async function showsVideo(figure) {
  await figure.locator("video").waitFor();
  await figure.locator("video").evaluate(async (video) => {
    const limit = performance.now() + 10_000;
    const frames = () => video.getVideoPlaybackQuality().totalVideoFrames;
    const first = frames();
    while (!video.videoWidth || frames() < first + 5) {
      if (performance.now() > limit) throw new Error("No video frames.");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  });
}
/** The synthetic microphone beeps once a second. */
const hearsSound = (page) =>
  page
    .locator("audio")
    .first()
    .evaluate(async (audio) => {
      const context = new AudioContext();
      await context.resume();
      const analyser = context.createAnalyser();
      context.createMediaStreamSource(audio.srcObject).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      const limit = performance.now() + 10_000;
      let peak = 0;
      while (peak < 0.01) {
        if (performance.now() > limit) throw new Error("No sound.");
        analyser.getFloatTimeDomainData(samples);
        peak = Math.max(...samples.map(Math.abs));
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await context.close();
    });

try {
  const host = await signIn();
  const peer = await signIn();
  const workspace = (await host.call("GET", "me")).workspaces.find(
    ({ name }) => name === "Studio Atlas",
  ).id;
  const base = `workspaces/${workspace}`;
  const { projects } = await host.call("GET", base + "/overview");
  const portal = projects.find(({ name }) => name === "Portale clienti").id;
  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [workspace, peer.id],
  );
  await owner.query(
    "INSERT INTO project_members(workspace_id,project_id,user_id) VALUES($1,$2,$3)",
    [workspace, portal, peer.id],
  );
  const suffix = peer.id.slice(0, 4);
  const peerName = "Elena Riva " + suffix;
  await owner.query("UPDATE identities SET name=$2 WHERE id=$1", [
    peer.id,
    peerName,
  ]);
  const { name: hostName } = await host.call("GET", "me");
  const schedule = (title, e2ee) =>
    host.create(base + "/meetings", {
      title: title + " " + suffix,
      agenda: "",
      project_id: portal,
      starts_at: new Date(Date.now() + 60_000).toISOString(),
      ends_at: new Date(Date.now() + 1_800_000).toISOString(),
      time_zone: "Europe/Rome",
      participant_ids: [peer.id],
      e2ee,
    });
  const page = await caller(host);
  const guest = await caller(peer);
  const visit = ({ id }) =>
    Promise.all(
      [page, guest].map((view) =>
        view.goto(`${origin}/riunioni?w=${workspace}&meeting=${id}`),
      ),
    );

  // Both enter with their devices on.
  await visit(await schedule("Chiamata vera", false));
  await page.getByRole("button", { name: "Microfono spento" }).click();
  await page.getByRole("button", { name: "Video spento" }).click();
  await page.getByRole("button", { name: "Avvia ed entra" }).click();
  await guest.getByRole("button", { name: "Microfono spento" }).click();
  await guest.getByRole("button", { name: "Video spento" }).click();
  await guest.getByRole("button", { name: "Chiedi di entrare" }).click();
  await page.getByRole("button", { name: "Fai entrare " + peerName }).click();
  await showsVideo(tile(page, "(tu)"));
  await showsVideo(tile(page, peerName));
  await showsVideo(tile(guest, hostName));
  await hearsSound(page);
  await hearsSound(guest);
  await check(page, "call-faces");

  // Muting reaches the other person.
  await guest.getByRole("button", { name: "Spegni il microfono" }).click();
  await tile(page, peerName).getByText("microfono spento").waitFor();
  await guest.getByRole("button", { name: "Accendi il microfono" }).click();
  await tile(page, peerName)
    .getByText("microfono spento")
    .waitFor({ state: "detached" });
  await guest.getByRole("button", { name: "Spegni il video" }).click();
  await tile(page, peerName).locator("video").waitFor({ state: "detached" });
  await guest.getByRole("button", { name: "Accendi il video" }).click();
  await showsVideo(tile(page, peerName));

  // The blurred camera still reaches the other person.
  await page.getByRole("button", { name: "Opzioni audio e video" }).click();
  await page.getByRole("button", { name: "Sfoca lo sfondo" }).click();
  await page
    .getByRole("button", { name: "Sfoca lo sfondo", pressed: true })
    .waitFor({ timeout: 20_000 });
  await showsVideo(tile(guest, hostName));
  await page.getByRole("button", { name: "Opzioni audio e video" }).click();

  await page.getByRole("button", { name: "Condividi lo schermo" }).click();
  await showsVideo(tile(guest, "Schermo di " + hostName));
  await check(guest, "call-screen");
  await page.getByRole("button", { name: "Condividi lo schermo" }).click();
  await tile(guest, "Schermo di").waitFor({ state: "detached" });

  // The call continues without a break while the host works elsewhere.
  await page.evaluate(() => (window.sound = document.querySelector("audio")));
  await page.getByRole("button", { name: "Riduci e continua" }).click();
  await page.waitForURL(/\/settimana/);
  await page
    .getByRole("navigation")
    .first()
    .getByRole("link", { name: "Messaggi" })
    .click();
  await page.waitForURL(/\/messaggi/);
  await hearsSound(page);
  await showsVideo(tile(guest, hostName));
  assert.equal(
    await page.evaluate(() => window.sound === document.querySelector("audio")),
    true,
    "Shrinking the room must not restart its audio.",
  );
  await check(page, "call-strip");
  await page.getByRole("button", { name: "Torna nella sala" }).click();
  await showsVideo(tile(page, peerName));

  // Removal cuts the media of that person, then the host ends the call.
  await page.getByRole("button", { name: "Persone", exact: true }).click();
  await page.getByRole("button", { name: "Allontana " + peerName }).click();
  await guest.getByText("Chi organizza ti ha allontanato").first().waitFor();
  await tile(page, peerName).waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Esci", exact: true }).click();
  await page.getByRole("button", { name: "Termina per tutti" }).click();
  await page.getByText("La riunione è finita.").waitFor();
  assert.equal(await page.locator("audio").count(), 0);

  // Someone without an account enters from a personal link.
  await owner.query(
    "INSERT INTO workspace_meeting_guest_access VALUES($1) ON CONFLICT DO NOTHING",
    [workspace],
  );
  const open = await schedule("Chiamata con ospite", false);
  await page.goto(`${origin}/riunioni?w=${workspace}&meeting=${open.id}`);
  await page.getByRole("button", { name: "Video spento" }).click();
  await page.getByRole("button", { name: "Avvia ed entra" }).click();
  await showsVideo(tile(page, "(tu)"));
  const { path } = await host.call(
    "POST",
    `${base}/meetings/${open.id}/guests`,
    {
      label: "Giorgia Neri",
      minutes: 60,
    },
  );
  const outside = await call.newContext({
    viewport: { width: 1440, height: 900 },
    permissions: ["microphone", "camera"],
  });
  outside.setDefaultTimeout(10_000);
  const visitor = await watch(outside);
  await visitor.goto(origin + path);
  await page.getByRole("button", { name: "Fai entrare Giorgia Neri" }).click();
  await visitor.getByRole("button", { name: "Microfono spento" }).click();
  await visitor.getByRole("button", { name: "Video spento" }).click();
  await visitor.getByRole("button", { name: "Entra nella sala" }).click();
  await showsVideo(tile(visitor, hostName));
  await showsVideo(tile(page, "Giorgia Neri"));
  await hearsSound(page);
  await check(visitor, "call-guest");
  await visitor.setViewportSize({ width: 390, height: 844 });
  await check(visitor, "call-guest-phone");
  // The guest leaves, comes back and stays until the meeting ends.
  await visitor.getByRole("button", { name: "Esci dalla sala" }).click();
  await visitor
    .getByRole("heading", { name: "Hai lasciato la sala" })
    .waitFor();
  await tile(page, "Giorgia Neri").waitFor({ state: "detached" });
  await visitor.getByRole("button", { name: "Torna alla porta" }).click();
  await visitor.getByRole("button", { name: "Entra nella sala" }).click();
  await showsVideo(tile(visitor, hostName));
  await page.getByRole("button", { name: "Esci", exact: true }).click();
  await page.getByRole("button", { name: "Termina per tutti" }).click();
  await stageOf(visitor).getByRole("button", { name: "Riprova" }).click();
  await visitor.getByText(/L’invito è scaduto/).waitFor();
  await outside.close();

  // An encrypted call works only with the same key.
  await visit(await schedule("Chiamata cifrata", true));
  await page.getByRole("button", { name: "Video spento" }).click();
  await page.getByRole("button", { name: "Avvia ed entra" }).click();
  await page.getByRole("button", { name: "Genera una chiave" }).click();
  const key = await page
    .getByRole("textbox", { name: "Chiave della riunione" })
    .inputValue();
  await page.getByRole("button", { name: "Entra", exact: true }).click();
  await showsVideo(tile(page, "(tu)"));
  await guest.getByRole("button", { name: "Chiedi di entrare" }).click();
  await page.getByRole("button", { name: "Fai entrare " + peerName }).click();
  await guest.locator("input[type=password]").fill(key);
  await guest.getByRole("button", { name: "Entra", exact: true }).click();
  await showsVideo(tile(guest, hostName));
  await page.getByRole("button", { name: "Esci", exact: true }).click();
  await page.getByRole("button", { name: "Termina per tutti" }).click();
  await guest.getByText("La riunione è finita.").waitFor();

  assert.deepEqual(
    problems.filter(
      // Recording storage is optional. Removed people and closed rooms lose
      // their chat, minutes and connection. LiveKit first tries a newer
      // signaling address, and logs lost connections with the room name.
      (problem) =>
        !/\/(?:recording|messages|minutes|meeting-guest)$|\/media\/rtc\b|\{room: forma-/.test(
          problem,
        ),
    ),
    [],
  );
  console.log("Riunioni call checks passed.");
} finally {
  await call.close();
  await finish();
}
