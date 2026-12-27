// A message that arrives shows itself in every area, and its conversation opens
// in a window that stays while the person moves around and can be minimized.
import assert from "node:assert/strict";
import {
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
  const { workspaces } = await reader.call("GET", "me");
  const workspace = workspaces.find(({ name }) => name === "Studio Atlas").id;
  const base = "workspaces/" + workspace;
  const { projects } = await reader.call("GET", base + "/overview");
  const portal = projects.find(({ name }) => name === "Portale clienti").id;
  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [workspace, peer.id],
  );
  await owner.query(
    "INSERT INTO project_members(workspace_id,project_id,user_id) VALUES($1,$2,$3)",
    [workspace, portal, peer.id],
  );
  const threads = await reader.chat("GET", base + "/threads");
  const room = threads.items.find(({ project_id }) => project_id === portal).id;
  const say = (body) =>
    peer.chat("POST", `${base}/threads/${room}/messages`, {
      id: crypto.randomUUID(),
      body,
    });

  const page = await watch(reader.context);
  const bubble = page.locator(".chat-bubble");
  const news = page.locator(".news-card");
  const chat = page.locator(".chat-window");
  const field = chat.locator("textarea");
  const area = (path) => page.locator(`a.rail-area[href^="${path}"]`);
  const button = (name) => page.getByRole("button", { name, exact: true });

  await page.goto(`${origin}/settimana?w=${workspace}`);
  await page.locator(".rail").first().waitFor();
  assert.equal(await news.count(), 0);
  assert.equal(await bubble.count(), 0);
  // The signals must be on before the first message.
  await page.waitForTimeout(1_500);

  await say("La lampada del corridoio è pronta.");
  await news.getByText("La lampada del corridoio").waitFor();
  // The button stands in the lower right corner and counts conversations.
  await bubble.locator(".unread", { hasText: "1" }).waitFor();
  const place = await bubble.boundingBox();
  assert.ok(place.x > 1200 && place.y > 700, JSON.stringify(place));
  await check(page, "chat-window-news");
  await news.getByRole("button").first().click();
  await chat.getByText("La lampada del corridoio").first().waitFor();
  await news.waitFor({ state: "detached" });
  await field.fill("La monto io.");
  await page.keyboard.press("Enter");
  await chat.locator(".message[data-own]").waitFor();
  await field.fill("bozza");
  await check(page, "chat-window");

  // It follows the person, with what they were writing.
  await area("/attivita").click();
  await page.waitForURL(/\/attivita/);
  assert.equal(await field.inputValue(), "bozza");
  await chat.locator(".chat-back").click();
  await chat.locator(".thread").first().waitFor();
  await check(page, "chat-window-list");
  await chat.locator(".thread").first().click();
  assert.equal(await field.inputValue(), "bozza");

  // While it is minimized a message stays unread and announces itself again.
  await button("Riduci").first().click();
  await chat.waitFor({ state: "hidden" });
  await say("Serve anche una scala.");
  await news.getByText("Serve anche una scala.").waitFor();
  await bubble.locator(".unread", { hasText: "1" }).waitFor();
  await button("Nascondi").click();
  await news.waitFor({ state: "detached" });
  await bubble.click();
  await chat.getByText("Serve anche una scala.").first().waitFor();
  await bubble.locator(".unread").waitFor({ state: "detached" });
  await page.keyboard.press("Escape");
  await chat.waitFor({ state: "hidden" });

  // Two messages of one conversation count once. Put away, the count moves to
  // the menu, whose picture turns red, until another message arrives.
  await say("Porto anche la lampadina.");
  await say("Arrivo alle quattro.");
  await bubble.locator(".unread", { hasText: "1" }).waitFor();
  await button("Nascondi fino al prossimo messaggio").click();
  await bubble.waitFor({ state: "detached" });
  const messages = area("/messaggi");
  await messages.locator(".area-note", { hasText: "1" }).waitFor();
  await messages.locator('.object[style*="messages-red"]').waitFor();
  await check(page, "chat-window-away");
  await say("Sono qui sotto.");
  await bubble.waitFor();

  // The whole conversation is one step away, and there the window steps aside.
  await bubble.click();
  await chat.getByRole("link", { name: "Apri in Messaggi" }).click();
  await page.waitForURL(/\/messaggi.*thread=/);
  await bubble.waitFor({ state: "detached" });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${origin}/settimana?w=${workspace}`);
  await page.waitForTimeout(1_500);
  await say("La scala è arrivata.");
  await news.waitFor();
  await check(page, "chat-window-phone-news");
  await news.getByRole("button").first().click();
  await chat.getByText("La scala è arrivata.").first().waitFor();
  await check(page, "chat-window-phone");
  await button("Riduci").first().click();
  await chat.waitFor({ state: "hidden" });

  assert.deepEqual(problems, []);
  console.log("The chat window passed.");
} finally {
  await finish();
}
