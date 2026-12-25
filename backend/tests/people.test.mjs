import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { crc32, deflateSync } from "node:zlib";
import pg from "pg";
import { startLocalDatabase } from "../scripts/local-database.mjs";

function png(side) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const size = Buffer.alloc(4),
      check = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    check.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, check]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header.set([8, 0, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.alloc((side + 1) * side))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

test("AUTH-06, §16 and MEET-03 · person cards stay inside shared workspaces", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "forma-people-"));
  const origin = "http://127.0.0.1:25842";
  const chatOrigin = "http://127.0.0.1:25843";
  const processes = [];
  let cluster, admin;
  let verdict = "stream: OK\0";
  const scanner = createServer((socket) => {
    socket.on("error", () => {});
    let received = Buffer.alloc(0);
    socket.on("data", (part) => {
      received = Buffer.concat([received, part]);
      if (received.subarray(-4).equals(Buffer.alloc(4))) socket.end(verdict);
    });
  });
  scanner.listen(0, "127.0.0.1");
  await once(scanner, "listening");
  t.after(async () => {
    for (const child of processes)
      if (child.exitCode === null && child.signalCode === null) {
        const stopped = once(child, "exit");
        child.kill();
        await stopped;
      }
    scanner.close();
    await admin?.end();
    await cluster?.stop();
    await rm(directory, { recursive: true, force: true });
  });
  cluster = await startLocalDatabase(directory, 25841, {
    enableChat: true,
    enableMeetingFixtures: true,
  });
  const adminUrl = new URL(cluster.url);
  adminUrl.username = "local_owner";
  adminUrl.password = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  ).admin;
  admin = new pg.Client({ connectionString: adminUrl.href });
  await admin.connect();
  for (const [file, env] of [
    [
      "dist/main.js",
      {
        API_PORT: "25842",
        DATABASE_URL: cluster.url,
        DASHBOARD_LOCAL: "1",
        CHAT_SERVICE_ENABLED: "1",
        LOCAL_CHAT_FIXTURES: "1",
        CLAMAV_HOST: "127.0.0.1",
        CLAMAV_PORT: String(scanner.address().port),
        MEETINGS_SFU_URL: "http://127.0.0.1:1",
        MEETINGS_API_KEY: "isolated-people-test",
        MEETINGS_API_SECRET: randomUUID() + randomUUID(),
      },
    ],
    [
      "services/chat/server.mjs",
      { CHAT_PORT: "25843", CHAT_DATABASE_URL: cluster.chatUrl },
    ],
  ])
    processes.push(
      spawn(process.execPath, [file], {
        env: {
          ...process.env,
          PUBLIC_ORIGIN: origin,
          NODE_ENV: "test",
          ...env,
        },
        stdio: ["ignore", "ignore", "inherit"],
      }),
    );
  for (const base of [origin, chatOrigin]) {
    let up = false;
    for (let attempt = 0; attempt < 100 && !up; attempt++) {
      up = await fetch(base + "/internal/health/ready").then(
        ({ ok }) => ok,
        () => false,
      );
      if (!up) await wait(75);
    }
    assert.ok(up, base);
  }
  const send = (path, actor, method = "GET", body, base = origin) =>
    fetch(base + (base === origin ? "/api/v1/" : "/api/chat/v1/") + path, {
      method,
      headers: {
        origin,
        cookie: actor?.cookie ?? "",
        "content-type": "application/json",
        "idempotency-key": randomUUID(),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  async function result(pending, expected = 200) {
    const response = await pending;
    const content = await response.text();
    assert.equal(response.status, expected, content);
    return content && JSON.parse(content);
  }
  async function person(name) {
    const response = await send("auth/local", null, "POST");
    const cookie = response.headers.get("set-cookie").split(";")[0];
    const me = await result(send("me", { cookie }));
    await admin.query("UPDATE identities SET name=$2 WHERE id=$1", [
      me.account_id,
      name,
    ]);
    return { cookie, id: me.account_id, name, workspaces: me.workspaces };
  }
  const [host, peer, colleague, outsider] = [
    await person("Ada Host"),
    await person("Bruno Peer"),
    await person("Carla Colleague"),
    await person("Dario Outsider"),
  ];
  const w = host.workspaces.find(({ name }) => name === "Studio Atlas").id;
  const other = outsider.workspaces[0].id;
  await admin.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2),($1,$3)",
    [w, peer.id, colleague.id],
  );
  const card = (who, workspace = w) =>
    `workspaces/${workspace}/people/${who.id}`;

  // The account edits its own card, one revision at a time.
  await result(send("me/card", null), 401);
  assert.deepEqual(await result(send("me/card", peer)), {
    title: "",
    about: "",
    version: 0,
    photo: null,
  });
  const content = { title: " Designer ", about: "Interfacce e prototipi." };
  const saved = await result(
    send("me/card", peer, "PUT", { ...content, version: 0 }),
  );
  assert.deepEqual(saved, {
    title: "Designer",
    about: "Interfacce e prototipi.",
    version: 1,
    photo: null,
  });
  await result(send("me/card", peer, "PUT", { ...content, version: 0 }), 409);
  for (const invalid of [
    { ...content, title: "x".repeat(81), version: 1 },
    { ...content, about: "x".repeat(281), version: 1 },
    { ...content, about: null, version: 1 },
    { ...content, version: -1 },
  ])
    await result(send("me/card", peer, "PUT", invalid), 400);

  // Photos are small PNG files that pass the scanner.
  const data = png(64).toString("base64");
  await result(send("me/photo", null, "PUT", { png: data, version: 1 }), 401);
  await result(send("me/photo", peer, "PUT", { png: "AAAA", version: 1 }), 400);
  await result(
    send("me/photo", peer, "PUT", {
      png: png(513).toString("base64"),
      version: 1,
    }),
    400,
  );
  verdict = "stream: Synthetic FOUND\0";
  await result(send("me/photo", peer, "PUT", { png: data, version: 1 }), 400);
  verdict = "stream: OK\0";
  await result(send("me/photo", peer, "PUT", { png: data, version: 0 }), 409);
  const pictured = await result(
    send("me/photo", peer, "PUT", { png: data, version: 1 }),
  );
  assert.equal(pictured.photo, 1);
  assert.equal(pictured.title, "Designer");

  // Colleagues read the card and only what they have in common.
  const seen = await result(send(card(peer), host));
  assert.deepEqual(seen, {
    id: peer.id,
    name: "Bruno Peer",
    title: "Designer",
    photo: 1,
    about: "Interfacce e prototipi.",
    own: false,
    projects: [],
    teams: [],
  });
  assert.equal((await result(send(card(peer), peer))).own, true);
  const image = await send(card(peer) + "/photo", host);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("content-type"), "image/png");
  assert.match(image.headers.get("cache-control"), /^private/);
  assert.equal(Buffer.from(await image.arrayBuffer()).toString("base64"), data);
  await result(send(card(host) + "/photo", peer), 404);

  const {
    rows: [project],
  } = await admin.query(
    "SELECT id,name FROM projects WHERE workspace_id=$1 AND lead_id=$2 ORDER BY name LIMIT 1",
    [w, host.id],
  );
  await admin.query(
    "INSERT INTO project_members(workspace_id,project_id,user_id) VALUES($1,$2,$3)",
    [w, project.id, peer.id],
  );
  const {
    rows: [team],
  } = await admin.query(
    "INSERT INTO workspace_teams(workspace_id,name) VALUES($1,'Prodotto') RETURNING id",
    [w],
  );
  await admin.query(
    "INSERT INTO workspace_team_members(workspace_id,team_id,user_id) VALUES($1,$2,$3),($1,$2,$4)",
    [w, team.id, host.id, peer.id],
  );
  const common = await result(send(card(peer), host));
  assert.deepEqual(
    common.projects.map(({ id }) => id),
    [project.id],
  );
  assert.deepEqual(common.teams, ["Prodotto"]);
  const unrelated = await result(send(card(peer), colleague));
  assert.deepEqual([unrelated.projects, unrelated.teams], [[], []]);

  // A second tenant sees nothing, in its own workspace or in this one.
  for (const [path, status] of [
    [card(peer), 403],
    [card(peer, other), 404],
    [card(peer) + "/photo", 403],
    [card(peer, other) + "/photo", 404],
  ])
    await result(send(path, outsider), status);
  // The runtime role reads only the caller's row.
  const runtime = new pg.Client({ connectionString: cluster.url });
  await runtime.connect();
  try {
    await runtime.query("SELECT set_config('app.user_id',$1,false)", [host.id]);
    assert.equal(
      (await runtime.query("SELECT 1 FROM person_cards")).rowCount,
      0,
    );
    await assert.rejects(
      runtime.query("SELECT person_summary($1)", [peer.id]),
      { code: "42501" },
    );
    await runtime.query("SELECT set_config('app.user_id',$1,false)", [
      outsider.id,
    ]);
    assert.equal(
      (
        await runtime.query("SELECT read_person_card($1,$2) AS card", [
          w,
          peer.id,
        ])
      ).rows[0].card,
      null,
    );
  } finally {
    await runtime.end();
  }

  // Conversations carry their people and the author of each message.
  const chat = (path, actor, method, body) =>
    send(`workspaces/${w}/${path}`, actor, method, body, chatOrigin);
  const { id: thread } = await result(
    chat("threads", host, "POST", { id: randomUUID(), members: [peer.id] }),
    201,
  );
  const message = { id: randomUUID(), body: "Ciao" };
  assert.ok(
    (await chat(`threads/${thread}/messages`, peer, "POST", message)).ok,
  );
  const page = await result(chat("threads/" + thread, host));
  assert.deepEqual(page.thread.people, [
    { id: host.id, name: "Ada Host" },
    { id: peer.id, name: "Bruno Peer", title: "Designer", photo: 1 },
  ]);
  assert.deepEqual(
    page.messages.map(({ author_id, body }) => [author_id, body]),
    [[peer.id, "Ciao"]],
  );
  const inbox = (await result(chat("threads", host))).items;
  assert.equal(inbox.find(({ id }) => id === thread).person.id, peer.id);
  assert.ok(
    inbox.filter(({ project_id }) => project_id).every((t) => !t.person),
  );
  const found = (await result(chat("members?q=bruno", host))).items;
  assert.deepEqual(found, [
    { id: peer.id, name: "Bruno Peer", title: "Designer", photo: 1 },
  ]);

  // The room names who is connected. Invited people wait for admission.
  await admin.query(
    "INSERT INTO workspace_module_delegations(workspace_id,user_id,module) VALUES($1,$2,'meetings') ON CONFLICT DO NOTHING",
    [w, host.id],
  );
  await result(
    send(`workspaces/${w}/admin/modules/meetings`, host, "PUT", {
      enabled: true,
      revision: 0,
    }),
  );
  const now = Date.now();
  const { id: meeting } = await result(
    send(`workspaces/${w}/meetings`, host, "POST", {
      title: "Riunione di prova",
      agenda: "",
      project_id: null,
      starts_at: new Date(now).toISOString(),
      ends_at: new Date(now + 45 * 60_000).toISOString(),
      time_zone: "UTC",
      participant_ids: [peer.id, colleague.id],
    }),
    201,
  );
  const people = `workspaces/${w}/meetings/${meeting}/people`;
  await result(send(people, peer), 404);
  await result(send(people, outsider), 403);
  await admin.query(
    "UPDATE meeting_participants SET access='admitted' WHERE meeting_id=$1 AND user_id=$2",
    [meeting, peer.id],
  );
  const {
    rows: [connected],
  } = await admin.query(
    "INSERT INTO meeting_room_sessions(workspace_id,meeting_id,user_id,session_digest) VALUES($1,$2,$3,$4) RETURNING id",
    [
      w,
      meeting,
      peer.id,
      createHash("sha256").update(peer.cookie).digest("hex"),
    ],
  );
  const names = ({ items }) => items.map(({ name }) => name);
  const roster = await result(send(people, peer));
  assert.deepEqual(names(roster), ["Ada Host", "Bruno Peer"]);
  assert.deepEqual(
    [roster.items[0].host, roster.items[1].media],
    [true, connected.id],
  );
  assert.deepEqual(names(await result(send(people, host))), [
    "Ada Host",
    "Bruno Peer",
    "Carla Colleague",
  ]);

  // Leaving the workspace closes the card at once.
  await admin.query(
    "UPDATE memberships SET active=false WHERE workspace_id=$1 AND user_id=$2",
    [w, peer.id],
  );
  await result(send(card(peer), host), 404);
  await result(send(card(peer) + "/photo", host), 404);
  await result(send(card(host), peer), 403);
  assert.deepEqual(
    (await result(chat("threads/" + thread, host))).thread.people.map(
      ({ id }) => id,
    ),
    [host.id],
  );
  const removed = await result(
    send("me/photo", peer, "PUT", { png: null, version: 2 }),
  );
  assert.equal(removed.photo, null);
});
