import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { startService } from "./helpers/local-service.mjs";

test("CHAT-05, MEET-02 and AC-03 · people call each other from their conversations", async (t) => {
  // The media service only needs to say that the rooms exist.
  const rooms = [];
  let available = true;
  const media = createServer((request, response) => {
    rooms.push(request.url.split("/").at(-1));
    request.resume();
    response
      .writeHead(available ? 200 : 503, { "Content-Type": "application/json" })
      .end("{}");
  });
  media.listen(0, "127.0.0.1");
  await once(media, "listening");
  t.after(() => media.close());
  const { owner, api, person, workspace } = await startService(
    t,
    "calls",
    25960,
    {
      CHAT_SERVICE_ENABLED: "1",
      MEETINGS_SFU_URL: "http://127.0.0.1:" + media.address().port,
      MEETINGS_API_KEY: "synthetic",
      MEETINGS_API_SECRET: "synthetic-secret-synthetic-secret-1234",
    },
  );
  const w = await workspace(["chat"]);
  const [anna, bruno, carla] = await Promise.all(
    ["Anna", "Bruno", "Carla"].map((name) => person(w, name)),
  );
  const stranger = await person(await workspace(["chat"]), "Dario");
  const thread = async (people, title) => {
    const id = randomUUID();
    await owner.query(
      "INSERT INTO chat_threads(workspace_id,id,creator_id,title,direct_key) VALUES($1,$2,$3,$4,$5)",
      [w, id, people[0].id, title ?? null, title ? null : id],
    );
    for (const { id: user } of people)
      await owner.query(
        "INSERT INTO chat_participants(workspace_id,thread_id,user_id) VALUES($1,$2,$3)",
        [w, id, user],
      );
    return id;
  };
  const direct = await thread([anna, bruno]);
  const group = await thread([anna, bruno, carla], "Synthetic");
  const base = `workspaces/${w}/calls`;
  const call = (actor, method, path = "", body) =>
    api(actor, method, base + path, body);
  const going = async (actor) => (await call(actor, "GET")).body.items;
  const past = async (actor, id) =>
    (await call(actor, "GET", "?thread=" + id)).body.items;
  const states = ({ people }) =>
    Object.fromEntries(people.map(({ name, state }) => [name, state]));
  const start = (actor, thread_id, video = false, id = randomUUID()) =>
    call(actor, "POST", "", { id, thread_id, video });

  assert.equal((await call(stranger, "GET")).status, 403);
  assert.equal((await start(stranger, direct)).status, 403);
  assert.equal((await start(carla, direct)).status, 404);
  assert.equal((await start(anna, "no")).status, 400);

  // It rings, and the answer brings both into the same room.
  const first = await start(anna, direct, true);
  assert.equal(first.status, 201);
  assert.equal(first.body.status, "admitted");
  assert.ok(first.body.token);
  let [ringing] = await going(bruno);
  assert.deepEqual(
    [
      ringing.id,
      ringing.video,
      ringing.own,
      ringing.caller.name,
      ringing.state,
    ],
    [first.body.id, true, false, "Anna", "ringing"],
  );
  assert.deepEqual(await going(carla), []);
  assert.equal(
    (await call(carla, "POST", `/${first.body.id}/join`)).status,
    404,
  );
  const answer = await call(bruno, "POST", `/${first.body.id}/join`);
  assert.equal(answer.status, 200);
  [ringing] = await going(anna);
  assert.deepEqual(states(ringing), { Anna: "joined", Bruno: "joined" });
  assert.ok(ringing.answered_at);
  // Only the browser that answered may use the room.
  const {
    rows: [seat],
  } = await owner.query(
    "SELECT media_id,session_digest FROM call_people WHERE call_id=$1 AND user_id=$2",
    [first.body.id, bruno.id],
  );
  const allowed = async (digest) =>
    (
      await owner.query("SELECT call_media_allowed($1,$2,$3) AS allowed", [
        first.body.id,
        seat.media_id,
        digest,
      ])
    ).rows[0].allowed;
  assert.equal(await allowed(seat.session_digest), true);
  assert.equal(await allowed("0".repeat(64)), false);
  assert.equal(
    (await call(bruno, "POST", `/${first.body.id}/leave`)).status,
    204,
  );
  assert.equal(await allowed(seat.session_digest), false);
  assert.deepEqual(await going(anna), []);
  assert.equal((await past(anna, direct))[0].state, "left");
  assert.equal((await past(anna, direct)).length, 1);
  assert.equal((await call(carla, "GET", "?thread=" + direct)).status, 404);

  // Declined, and missed, which leaves a notice until it is read.
  const second = await start(anna, direct);
  await call(bruno, "POST", `/${second.body.id}/leave`);
  assert.deepEqual(states((await past(anna, direct))[0]), {
    Anna: "left",
    Bruno: "declined",
  });
  const third = await start(anna, direct);
  await owner.query(
    "UPDATE call_people SET rings_until=now() WHERE call_id=$1 AND state='ringing'",
    [third.body.id],
  );
  assert.deepEqual(await going(anna), []);
  const bell = async (actor) =>
    (await api(actor, "GET", "me/notifications/bell?workspace=" + w)).body;
  const missed = await bell(bruno);
  assert.deepEqual(
    [missed.unread, missed.items[0].kind, missed.items[0].title],
    [1, "call_missed", "Anna"],
  );
  assert.equal((await bell(anna)).unread, 0);
  const read = `me/notifications/calls/${missed.items[0].id}/read?workspace=${w}`;
  assert.equal((await api(carla, "PUT", read)).status, 404);
  assert.equal((await api(bruno, "PUT", read)).status, 204);
  assert.equal((await bell(bruno)).unread, 0);

  // A second start joins the call of the group. One left alone, it ends.
  const [one, two] = [await start(anna, group), await start(bruno, group)];
  assert.equal(two.body.id, one.body.id);
  assert.deepEqual(states((await going(carla))[0]), {
    Anna: "joined",
    Bruno: "joined",
    Carla: "ringing",
  });
  await call(carla, "POST", `/${one.body.id}/leave`);
  assert.equal((await going(anna)).length, 1);
  assert.equal(
    (await call(carla, "POST", `/${one.body.id}/join`)).status,
    200,
    "Whoever declined can still come in.",
  );
  await call(carla, "POST", `/${one.body.id}/leave`);
  // A browser that disappears frees its place.
  await owner.query(
    "UPDATE call_people SET seen_at=now()-interval '1 minute' WHERE call_id=$1 AND user_id=$2",
    [one.body.id, bruno.id],
  );
  assert.deepEqual(await going(anna), []);
  assert.equal((await call(anna, "POST", `/${one.body.id}/join`)).status, 404);

  // A paused contact cannot call, and a missing room rings nobody.
  await owner.query("INSERT INTO chat_contact_blocks VALUES($1,$2,$3,1,true)", [
    w,
    bruno.id,
    anna.id,
  ]);
  assert.equal((await start(anna, direct)).status, 423);
  available = false;
  assert.equal((await start(anna, group)).status, 503);
  assert.deepEqual(await going(carla), []);
  assert.ok(rooms.includes("CreateRoom"));
  // The room closes a moment after the call, once everyone had time to leave.
  for (let wait = 0; wait < 40 && !rooms.includes("DeleteRoom"); wait++)
    await new Promise((resolve) => setTimeout(resolve, 100));
  assert.ok(rooms.includes("DeleteRoom"));
});
