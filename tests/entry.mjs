// Checks the first page: sign-in, sign-out, saved links, the way back to a
// screen and people without a workspace. Responses of an identity provider are
// replaced in the browser. tests/keycloak.mjs uses a real one.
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

const back = "faldone-return";

try {
  const lia = await signIn();
  const { workspaces } = await lia.call("GET", "me");
  const workspace = workspaces.find(({ name }) => name === "Studio Atlas").id;
  const note = await lia.create(`workspaces/${workspace}/notes`, {
    title: "Appunti sintetici",
    content: "Testo",
    parent_id: null,
    tags: [],
  });

  // The app opens on the week, and links keep their meaning.
  const page = await watch(lia.context);
  const lands = async (address, screen) => {
    await page.goto(origin + address);
    await page.waitForURL(screen);
  };
  await lands("/", /\/settimana\?.*w=/);
  await page.getByRole("heading", { name: "Lavagna" }).waitFor();
  await lands(`/?w=${workspace}`, `${origin}/settimana?w=${workspace}`);
  await lands(`/?w=${workspace}&note=${note.id}`, /\/documenti\?.*sheet=note/);
  await page.getByRole("dialog", { name: "Appunti sintetici" }).waitFor();
  await lands("/?notifications=1", /\/profilo\?.*section=inbox/);
  await page.getByRole("heading", { name: "Ricevuti" }).waitFor();
  // Only screens of this app are places to come back to.
  for (const address of [
    "https://example.test/",
    "//example.test/",
    "/api/v1/me",
  ]) {
    await page.evaluate(
      ([key, value]) => sessionStorage.setItem(key, value),
      [back, address],
    );
    await lands("/", /\/settimana/);
  }
  await page.evaluate(
    ([key, value]) => sessionStorage.setItem(key, value),
    [back, `/progetti?w=${workspace}`],
  );
  await lands("/", `${origin}/progetti?w=${workspace}`);
  assert.equal(
    await page.evaluate((key) => sessionStorage.getItem(key), back),
    null,
  );

  // Whoever leaves stays out until the next sign-in.
  const leaving = await (await newVisitor()).newPage();
  await leaving.setViewportSize({ width: 1440, height: 900 });
  await leaving.goto(origin + "/progetti");
  await leaving.waitForURL(/\/progetti\?.*w=/);
  await leaving.getByRole("button", { name: "Profilo di" }).click();
  await leaving.getByRole("button", { name: "Esci", exact: true }).click();
  const door = leaving.getByRole("heading", { name: "Accedi a Forma" });
  await door.waitFor();
  assert.equal(
    (await leaving.context().request.get(origin + "/api/v1/me")).status(),
    401,
  );
  await check(leaving, "entry");
  // An invitation also opens from here, with the link that the person received.
  await leaving.getByRole("button", { name: "Ho un invito" }).click();
  const pasted = leaving.getByLabel("Link o codice d’invito");
  await pasted.fill("https://example.test/invito");
  await leaving.getByRole("button", { name: "Apri", exact: true }).click();
  await leaving.getByText("Il link o il codice non è completo.").waitFor();
  await check(leaving, "entry-invitation");
  await pasted.fill(`${origin}/invito#${"0".repeat(64)}`);
  await leaving.getByRole("button", { name: "Apri", exact: true }).click();
  await leaving
    .getByRole("heading", { name: "Questo invito non vale più" })
    .waitFor();
  await leaving.getByRole("link", { name: "Vai all’accesso" }).click();
  await door.waitFor();
  await leaving.emulateMedia({ colorScheme: "dark" });
  await leaving.reload();
  await door.waitFor();
  await check(leaving, "entry-dark");
  await leaving.setViewportSize({ width: 390, height: 844 });
  await leaving.goto(origin + "/?logout=provider-unavailable");
  await leaving.getByText(/potrebbe tenere aperta la tua sessione/).waitFor();
  await check(leaving, "entry-phone");
  await leaving.setViewportSize({ width: 1440, height: 900 });
  // The link of a notice waits for the sign-in.
  await leaving.goto(origin + "/?notifications=1");
  await leaving.getByRole("button", { name: "Accedi" }).click();
  await leaving.waitForURL(/\/profilo\?.*section=inbox/);

  // With an identity provider the browser leaves for its page.
  const remote = await (await newVisitor()).newPage();
  await remote.route("**/api/v1/auth/mode", (route) =>
    route.fulfill({ json: { local: false, canRecoverAccount: true } }),
  );
  await remote.route("**/api/v1/auth/login", (route) =>
    route.fulfill({ contentType: "text/html", body: "<h1>Servizio</h1>" }),
  );
  await remote.goto(`${origin}/agenda?w=${workspace}`);
  await remote.getByRole("heading", { name: "Accedi a Forma" }).waitFor();
  assert.equal(
    await remote
      .getByRole("link", { name: "Hai dimenticato la password?" })
      .getAttribute("href"),
    "/api/v1/auth/recovery",
  );
  await remote.getByRole("button", { name: "Accedi" }).click();
  await remote.getByRole("heading", { name: "Servizio" }).waitFor();
  assert.equal(
    await remote.evaluate((key) => sessionStorage.getItem(key), back),
    `/agenda?w=${workspace}`,
  );
  await remote.route("**/api/v1/me", (route) => route.fulfill({ status: 503 }));
  await remote.goto(origin);
  await remote.getByText("Il servizio non risponde.").waitFor();
  await check(remote, "entry-failed");

  // Without a workspace there is a way on and a way out.
  const guest = await signIn();
  await owner.query("UPDATE memberships SET active=false WHERE user_id=$1", [
    guest.id,
  ]);
  const outside = await watch(guest.context);
  await outside.goto(origin);
  await outside.getByRole("heading", { name: "Nessun workspace" }).waitFor();
  await outside.getByRole("button", { name: "Esci" }).waitFor();
  const { projects } = await lia.call(
    "GET",
    `workspaces/${workspace}/overview`,
  );
  const { id: portal } = projects.find(
    ({ name }) => name === "Portale clienti",
  );
  await lia.call(
    "PUT",
    `workspaces/${workspace}/projects/${portal}/guests/${guest.id}`,
    {
      revision: 0,
      sections: ["tasks"],
      expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    },
  );
  await outside.goto(origin);
  await outside.waitForURL(origin + "/accessi-ospite");
  await outside.getByRole("link", { name: "Il tuo profilo" }).click();
  await outside.getByRole("link", { name: "Condivisi con te" }).waitFor();
  await check(outside, "entry-guest-profile");

  assert.deepEqual(problems, []);
  console.log(
    "PASS first screen, saved links, the way back, sign-out, a replaced identity provider, an unavailable service, a guest, dark theme, phone layout and accessibility.",
  );
} finally {
  await finish();
}
