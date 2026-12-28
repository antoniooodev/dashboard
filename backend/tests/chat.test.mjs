import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";
import pg from "pg";
import { startLocalDatabase } from "../scripts/local-database.mjs";

test("P1 §16 · workspace chat scopes conversations, notifications and streams to live participants", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "forma-chat-"));
  const origin = "http://127.0.0.1:25890";
  const chatOrigin = "http://127.0.0.1:25891";
  const processes = [];
  let cluster, admin, chatLogin;
  t.after(async () => {
    for (const child of processes) {
      if (child.exitCode === null && child.signalCode === null) {
        const stopped = once(child, "exit");
        child.kill();
        await stopped;
      }
    }
    await Promise.all([admin?.end(), chatLogin?.end()]);
    await cluster?.stop();
    await rm(directory, { recursive: true, force: true });
  });
  cluster = await startLocalDatabase(directory, 25889, { enableChat: true });
  const credentials = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const adminUrl = new URL(cluster.url);
  adminUrl.username = "local_owner";
  adminUrl.password = credentials.admin;
  admin = new pg.Client({ connectionString: adminUrl.href });
  chatLogin = new pg.Client({ connectionString: cluster.chatUrl });
  await Promise.all([admin.connect(), chatLogin.connect()]);
  await assert.rejects(chatLogin.query("SELECT * FROM chat_messages"), {
    code: "42501",
  });
  await assert.rejects(chatLogin.query("SELECT * FROM chat_message_files"), {
    code: "42501",
  });
  await assert.rejects(chatLogin.query("SELECT * FROM sessions"), {
    code: "42501",
  });
  function launch(file, env) {
    const child = spawn(process.execPath, [file], {
      env: { ...process.env, PUBLIC_ORIGIN: origin, NODE_ENV: "test", ...env },
      stdio: ["ignore", "ignore", "inherit"],
    });
    processes.push(child);
    return child;
  }
  const core = launch("dist/main.js", {
    API_PORT: "25890",
    DATABASE_URL: cluster.url,
    DASHBOARD_LOCAL: "1",
    CHAT_SERVICE_ENABLED: "1",
    LOCAL_CHAT_FIXTURES: "1",
  });
  let service = launch("services/chat/server.mjs", {
    CHAT_PORT: "25891",
    CHAT_DATABASE_URL: cluster.chatUrl,
    CHAT_PRESENCE_ENABLED: "1",
  });
  async function ready(child, base) {
    for (let attempt = 0; attempt < 75; attempt++) {
      assert.equal(child.exitCode, null);
      if (
        await fetch(base + "/internal/health/ready").then(
          (r) => r.ok,
          () => false,
        )
      )
        return;
      await wait(60);
    }
    assert.fail("Service readiness timed out");
  }
  await Promise.all([ready(core, origin), ready(service, chatOrigin)]);
  const call = (base, path, cookie, method = "GET", body, site = origin) =>
    fetch(base + path, {
      method,
      headers: {
        origin: site,
        cookie: cookie ?? "",
        "content-type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const api = (path, actor, method, body) =>
    call(origin, "/api/v1/" + path, actor?.cookie, method, body);
  async function signIn() {
    const response = await api("auth/local", null, "POST");
    assert.equal(response.status, 201);
    const cookie = response.headers.get("set-cookie").split(";")[0];
    const profile = await (await api("me", { cookie })).json();
    return {
      cookie,
      id: profile.account_id,
      workspace: profile.workspaces[0].id,
    };
  }
  const owner = await signIn();
  const peer = await signIn();
  const uninvited = await signIn();
  const otherTenant = await signIn();
  const w = owner.workspace;
  const search = (actor, q, workspace = w, after) => {
    const query = new URLSearchParams({ q, type: "messages" });
    if (after) query.set("after", after);
    return api("workspaces/" + workspace + "/search?" + query, actor);
  };
  await admin.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2),($1,$3)",
    [w, peer.id, uninvited.id],
  );
  const chat = (path, actor, method, body, site) =>
    call(
      chatOrigin,
      "/api/chat/v1/workspaces/" + w + path,
      actor?.cookie,
      method,
      body,
      site,
    );
  const overview = await (
    await api("workspaces/" + w + "/overview", owner)
  ).json();
  assert.equal(overview.modules.chat, true);
  assert.equal((await chat("/threads", null)).status, 401);
  assert.equal((await chat("/threads", otherTenant)).status, 403);
  const request = { id: randomUUID(), members: [peer.id] };
  assert.equal(
    (await chat("/threads", owner, "POST", request, "https://other.invalid"))
      .status,
    403,
  );
  assert.equal(
    (
      await chat("/threads", owner, "POST", {
        id: randomUUID(),
        members: [otherTenant.id],
      })
    ).status,
    404,
  );
  const [created, retried] = await Promise.all([
    chat("/threads", owner, "POST", request),
    chat("/threads", peer, "POST", { id: randomUUID(), members: [owner.id] }),
  ]);
  assert.equal(created.status, 201);
  assert.equal(retried.status, 201);
  const { id } = await created.json();
  assert.deepEqual(await retried.json(), { id });
  const thread = "/threads/" + id;
  assert.equal((await chat(thread, uninvited)).status, 404);
  assert.equal((await chat(thread, otherTenant)).status, 403);
  assert.deepEqual(
    (await (await chat("/threads", uninvited)).json()).items,
    [],
  );

  const streamAbort = new AbortController();
  t.after(() => streamAbort.abort());
  const incoming = await fetch(
    chatOrigin + "/api/chat/v1/workspaces/" + w + "/events",
    {
      headers: { cookie: peer.cookie },
      signal: AbortSignal.any([streamAbort.signal, AbortSignal.timeout(15000)]),
    },
  );
  assert.match(incoming.headers.get("content-type"), /text\/event-stream/);
  assert.match(incoming.headers.get("cache-control"), /no-transform/);
  const reader = incoming.body.pipeThrough(new TextDecoderStream()).getReader();
  assert.match((await reader.read()).value, /event: update/);
  const message = {
    id: randomUUID(),
    body: "<strong>Synthetic message</strong>",
  };
  const replies = await Promise.all([
    chat(thread + "/messages", owner, "POST", message),
    chat(thread + "/messages", owner, "POST", message),
  ]);
  for (const response of replies) {
    assert.equal(response.status, 201);
    assert.deepEqual(await response.json(), { seq: 1 });
  }
  assert.equal(
    (
      await chat(thread + "/messages", owner, "POST", {
        ...message,
        body: "Different",
      })
    ).status,
    409,
  );
  let update;
  do {
    update = await reader.read();
    assert.equal(update.done, false);
  } while (!update.value.includes("event: update"));
  const { messages } = await (await chat(thread, peer)).json();
  assert.equal(messages.length, 1);
  assert.equal(messages[0].body, message.body);
  assert.equal(messages[0].own, false);
  const found = await (await search(peer, "synthetic message")).json();
  assert.equal(found.items.length, 1);
  assert.equal(found.items[0].kind, "message");
  assert.equal(found.items[0].thread_id, id);
  assert.equal(found.items[0].title, message.body);
  assert.equal(found.items[0].sequence, 1);
  assert.deepEqual(
    (
      await (
        await search(peer, "synthetic message", w, "6:" + found.items[0].id)
      ).json()
    ).items,
    [],
  );
  assert.deepEqual(
    (await (await search(uninvited, "synthetic message")).json()).items,
    [],
  );
  assert.equal((await search(otherTenant, "synthetic message")).status, 403);
  assert.deepEqual(
    (
      await (
        await search(otherTenant, "synthetic message", otherTenant.workspace)
      ).json()
    ).items,
    [],
  );
  assert.deepEqual((await (await search(owner, " ")).json()).items, []);

  const react = (actor, patch = {}) =>
    chat(thread + "/reactions", actor, "PUT", {
      seq: 1,
      code: "like",
      enabled: true,
      ...patch,
    });
  assert.equal((await react(uninvited)).status, 404);
  assert.equal((await react(otherTenant)).status, 403);
  assert.equal((await react(owner, { code: "unknown" })).status, 400);
  assert.equal((await react(owner, { seq: 999 })).status, 404);
  const repeated = await Promise.all([react(owner), react(owner)]);
  for (const response of repeated) {
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      reactions: [{ code: "like", count: 1, mine: true, people: [] }],
    });
  }
  do {
    update = await reader.read();
    assert.equal(update.done, false);
  } while (!update.value.includes("event: update"));
  assert.doesNotMatch(update.value, /Synthetic message|like/);
  assert.deepEqual(
    (await (await chat(thread, peer)).json()).messages[0].reactions,
    [{ code: "like", count: 1, mine: false, people: ["Studio"] }],
  );
  assert.deepEqual(await (await react(peer)).json(), {
    reactions: [{ code: "like", count: 2, mine: true, people: ["Studio"] }],
  });
  assert.deepEqual(await (await react(owner, { enabled: false })).json(), {
    reactions: [{ code: "like", count: 1, mine: false, people: ["Studio"] }],
  });
  const inbox = "me/notifications?source=chat&workspace=" + w;
  const {
    items: [notification],
  } = await (await api(inbox, peer)).json();
  assert.equal(notification.resource_id, id);
  assert.equal(notification.is_read, false);
  assert.equal(JSON.stringify(notification).includes(message.body), false);
  assert.deepEqual((await (await api(inbox, uninvited)).json()).items, []);
  const acknowledgement =
    "me/notifications/chat/" + notification.id + "/read?workspace=" + w;
  assert.equal((await api(acknowledgement, uninvited, "PUT")).status, 404);
  assert.equal((await api(acknowledgement, peer, "PUT")).status, 204);
  assert.equal((await (await api(inbox, peer)).json()).items[0].is_read, true);

  await t.test(
    "PROJ-02 and P1 Chat · project conversations follow the live roster",
    async () => {
      const project = overview.projects[0];
      assert.ok(project?.can_manage);
      async function projectConversation(actor) {
        const response = await chat("/threads", actor);
        assert.equal(response.status, 200);
        return (await response.json()).items.find(
          (item) => item.project_id === project.id,
        );
      }

      const [first, duplicate] = await Promise.all([
        projectConversation(owner),
        projectConversation(owner),
      ]);
      assert.ok(first);
      assert.equal(first.id, duplicate.id);
      assert.equal(first.title, project.name);
      const room = "/threads/" + first.id;
      const projectPath = "workspaces/" + w + "/projects/" + project.id;
      assert.equal((await api(projectPath + "/details", peer)).status, 200);
      assert.equal(await projectConversation(peer), undefined);
      assert.equal((await chat(room, peer)).status, 404);
      assert.equal((await chat(room, otherTenant)).status, 403);

      const team = await (await api(projectPath + "/team", owner)).json();
      assert.ok(Number.isInteger(team.version));
      const changeMember = (role, version) =>
        api(projectPath + "/members/" + peer.id, owner, "PUT", {
          role,
          version,
        });
      const added = await changeMember("member", team.version);
      assert.equal(added.status, 200);
      const { version } = await added.json();
      assert.equal((await projectConversation(peer)).id, first.id);
      assert.equal(
        (await chat(room + "/membership", peer, "DELETE")).status,
        404,
      );
      const sent = await chat(room + "/messages", owner, "POST", {
        id: randomUUID(),
        body: "Synthetic project discussion",
      });
      assert.equal(sent.status, 201);
      const { seq } = await sent.json();
      const projectPage = await (await chat(room, peer)).json();
      assert.equal(projectPage.thread.project_id, project.id);
      assert.equal(
        projectPage.messages[0].body,
        "Synthetic project discussion",
      );
      assert.equal(
        (await (await search(peer, "synthetic project discussion")).json())
          .items[0].thread_id,
        first.id,
      );
      const projectNotice = (await (await api(inbox, peer)).json()).items.find(
        (item) => item.resource_id === first.id,
      );
      assert.ok(projectNotice);
      assert.equal(projectNotice.is_read, false);
      assert.equal(
        (await chat(room + "/read", peer, "PUT", { seq })).status,
        204,
      );
      const readNotice = (await (await api(inbox, peer)).json()).items.find(
        (item) => item.resource_id === first.id,
      );
      assert.equal(readNotice.is_read, true);
      assert.equal((await chat(room, uninvited)).status, 404);

      const stream = await fetch(
        chatOrigin + "/api/chat/v1/workspaces/" + w + "/events",
        {
          headers: { cookie: peer.cookie },
          signal: AbortSignal.timeout(8000),
        },
      );
      assert.equal(stream.status, 200);
      const events = stream.body
        .pipeThrough(new TextDecoderStream())
        .getReader();
      try {
        assert.match((await events.read()).value, /event: update/);
        const removed = await changeMember("removed", version);
        assert.equal(removed.status, 200);
        let next;
        do {
          next = await events.read();
          assert.equal(next.done, false);
        } while (!next.value.includes("event: update"));
      } finally {
        await events.cancel();
      }
      assert.equal(await projectConversation(peer), undefined);
      assert.deepEqual(
        (await (await search(peer, "synthetic project discussion")).json())
          .items,
        [],
      );
      assert.equal((await chat(room, peer)).status, 404);
      assert.equal(
        (await chat(room + "/read", peer, "PUT", { seq })).status,
        404,
      );
      assert.equal(
        (
          await chat(room + "/messages", peer, "POST", {
            id: randomUUID(),
            body: "Denied",
          })
        ).status,
        404,
      );
      assert.ok(
        !(await (await api(inbox, peer)).json()).items.some(
          (item) => item.resource_id === first.id,
        ),
      );
      assert.equal(
        (
          await api(
            "me/notifications/chat/" +
              projectNotice.id +
              "/read?workspace=" +
              w,
            peer,
            "PUT",
          )
        ).status,
        404,
      );
      assert.equal((await chat(thread, peer)).status, 200);
      assert.equal((await chat(room, owner)).status, 200);
    },
  );

  await t.test(
    "§5.9 · private channels audit live roster changes and protect conversation history",
    async () => {
      const channelOwner = await signIn();
      await admin.query(
        "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
        [w, channelOwner.id],
      );
      await admin.query(
        "UPDATE sessions SET membership_mfa=false WHERE user_id=$1",
        [channelOwner.id],
      );
      const id = randomUUID();
      const initial = {
        id,
        title: "Synthetic private channel",
        members: [peer.id],
        is_channel: true,
      };
      const create = () => chat("/threads", channelOwner, "POST", initial);
      assert.equal((await create()).status, 428);
      const confirmed = await api("auth/local/confirm", channelOwner, "POST");
      assert.equal(confirmed.status, 204);
      channelOwner.cookie = confirmed.headers.get("set-cookie").split(";")[0];
      const creation = await Promise.all([create(), create()]);
      assert.deepEqual(
        creation.map(({ status }) => status),
        [201, 201],
      );
      const channel = "/threads/" + id;
      const members = channel + "/channel-members";
      const update = (member, present, revision, actor = channelOwner) =>
        chat(members + "/" + member, actor, "PUT", { present, revision });
      const overview = await (await chat(channel, channelOwner)).json();
      assert.equal(overview.thread.is_channel, true);
      assert.equal(overview.thread.can_manage_channel, true);
      assert.equal(
        (await (await chat(channel, peer)).json()).thread.can_manage_channel,
        false,
      );
      assert.equal((await chat(channel, uninvited)).status, 404);
      assert.equal((await chat(channel, otherTenant)).status, 403);
      assert.equal((await chat(members, peer)).status, 404);
      assert.equal((await update(uninvited.id, true, 0, peer)).status, 404);
      assert.equal((await update(otherTenant.id, true, 0)).status, 404);
      const message = {
        id: randomUUID(),
        body: "Synthetic private channel history",
      };
      assert.equal(
        (await chat(channel + "/messages", channelOwner, "POST", message))
          .status,
        201,
      );
      const additions = await Promise.all([
        update(uninvited.id, true, 0),
        update(uninvited.id, true, 0),
      ]);
      assert.deepEqual(
        additions.map(({ status }) => status),
        [200, 200],
      );
      assert.equal(
        (await (await chat(channel, uninvited)).json()).messages[0].body,
        message.body,
      );
      const flagged = {
        id: randomUUID(),
        body: "Synthetic channel moderation fixture",
        mentions: [peer.id],
      };
      const sendFlagged = () =>
        chat(channel + "/messages", channelOwner, "POST", flagged);
      assert.deepEqual(await (await sendFlagged()).json(), { seq: 2 });
      const reaction = { seq: 2, code: "like", enabled: true };
      assert.equal(
        (await chat(channel + "/reactions", peer, "PUT", reaction)).status,
        200,
      );
      const { items: beforeModeration } = await (await api(inbox, peer)).json();
      const notice = beforeModeration.find(
        ({ resource_id, message_sequence }) =>
          resource_id === id && message_sequence === 2,
      );
      assert.ok(notice);
      assert.equal(
        (await (await search(peer, flagged.body)).json()).items.length,
        1,
      );
      const moderate = (actor = channelOwner, sequence = 2) =>
        chat(channel + "/messages/" + sequence + "/moderation", actor, "PUT");
      assert.equal((await moderate(peer)).status, 404);
      assert.equal((await moderate(otherTenant)).status, 403);
      assert.equal((await moderate(channelOwner, 31)).status, 404);
      assert.equal((await moderate(channelOwner, 0)).status, 400);
      await admin.query(
        "UPDATE sessions SET membership_mfa=false WHERE user_id=$1",
        [channelOwner.id],
      );
      assert.equal((await moderate()).status, 428);
      const refreshed = await api("auth/local/confirm", channelOwner, "POST");
      assert.equal(refreshed.status, 204);
      channelOwner.cookie = refreshed.headers.get("set-cookie").split(";")[0];
      assert.deepEqual(
        (await Promise.all([moderate(), moderate()])).map(
          ({ status }) => status,
        ),
        [204, 204],
      );
      assert.deepEqual(await (await sendFlagged()).json(), { seq: 2 });
      for (const actor of [channelOwner, peer, uninvited]) {
        const moderated = await (await chat(channel, actor)).json();
        assert.equal(moderated.thread.moderation_revision, 1);
        assert.equal(moderated.messages[0].seq, 2);
        assert.equal(moderated.messages[0].removed, true);
        assert.equal(moderated.messages[0].body, "");
        assert.equal(moderated.messages[0].reactions, undefined);
        assert.deepEqual(
          (await (await search(actor, flagged.body)).json()).items,
          [],
        );
      }
      const { items: afterModeration } = await (await api(inbox, peer)).json();
      assert.ok(
        !afterModeration.some(({ id: noticeId }) => noticeId === notice.id),
      );
      assert.equal(
        (
          await api(
            "me/notifications/chat/" + notice.id + "/read?workspace=" + w,
            peer,
            "PUT",
          )
        ).status,
        404,
      );
      assert.equal(
        (await chat(channel + "/reactions", peer, "PUT", reaction)).status,
        404,
      );
      assert.deepEqual(
        (
          await admin.query(
            "SELECT moderated_by,moderated_at IS NOT NULL AS audited FROM chat_messages WHERE workspace_id=$1 AND thread_id=$2 AND seq=2",
            [w, id],
          )
        ).rows,
        [{ moderated_by: channelOwner.id, audited: true }],
      );
      assert.equal((await update(peer.id, false, 0)).status, 409);
      assert.equal((await update(peer.id, false, 1)).status, 200);
      assert.equal((await chat(channel, peer)).status, 404);
      assert.deepEqual(
        (await (await search(peer, message.body)).json()).items,
        [],
      );
      assert.equal(
        (await chat(channel + "/membership", channelOwner, "DELETE")).status,
        409,
      );
      assert.equal(
        (await chat(channel + "/membership", uninvited, "DELETE")).status,
        204,
      );
      assert.equal((await chat(channel, uninvited)).status, 404);
      const roster = await (await chat(members, channelOwner)).json();
      assert.deepEqual(roster, { revision: 3, items: [] });
      await assert.rejects(
        chatLogin.query("SELECT * FROM chat_channel_membership_events"),
        { code: "42501" },
      );
    },
  );
  await t.test(
    "§5.9 · Chat throttles concurrent sends across threads without consuming retry receipts",
    async () => {
      const sender = await signIn();
      await admin.query(
        "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
        [w, sender.id],
      );
      const chats = await Promise.all(
        [peer, uninvited].map(async (participant) => {
          const response = await chat("/threads", sender, "POST", {
            id: randomUUID(),
            members: [participant.id],
          });
          assert.equal(response.status, 201);
          return "/threads/" + (await response.json()).id + "/messages";
        }),
      );
      const first = { id: randomUUID(), body: "Synthetic rate-limit retry" };
      assert.deepEqual(
        await (await chat(chats[0], sender, "POST", first)).json(),
        { seq: 1 },
      );
      const outcomes = await Promise.all(
        Array.from({ length: 30 }, (_, offset) => {
          const command = {
            id: randomUUID(),
            body: "Synthetic rate-limit message " + offset,
          };
          return chat(chats[offset % 2], sender, "POST", command);
        }),
      );
      assert.equal(outcomes.filter(({ status }) => status === 201).length, 29);
      const throttled = outcomes.filter(({ status }) => status === 429);
      assert.equal(throttled.length, 1);
      assert.equal(throttled[0].headers.get("retry-after"), "30");
      const retry = await chat(chats[0], sender, "POST", first);
      assert.equal(retry.status, 201);
      assert.deepEqual(await retry.json(), { seq: 1 });
      const reply = await chat(chats[0], peer, "POST", {
        id: randomUUID(),
        body: "Independent sender",
      });
      assert.equal(reply.status, 201);
      await admin.query(
        "UPDATE chat_messages SET sent_at=clock_timestamp()-interval '31 seconds' WHERE workspace_id=$1 AND author_id=$2",
        [w, sender.id],
      );
      assert.equal(
        (
          await chat(chats[0], sender, "POST", {
            id: randomUUID(),
            body: "Allowed after window",
          })
        ).status,
        201,
      );
    },
  );
  if (process.env.TEST_ATTACHMENTS === "1") {
    await t.test(
      "§5.9 · Chat file references require current conversation and Storage access",
      async () => {
        const tenant = "workspaces/" + w;
        const channelId = randomUUID();
        const channel = "/threads/" + channelId;
        const created = await chat("/threads", owner, "POST", {
          id: channelId,
          title: "Synthetic attachment channel",
          members: [peer.id],
          is_channel: true,
        });
        assert.equal(created.status, 201);
        async function file(scope, filename) {
          const folder = tenant + "/storage/folders/" + randomUUID();
          const access = {
            name: "Synthetic files " + scope,
            scope,
            access_mode: "read",
            revision: 0,
          };
          assert.equal((await api(folder, owner, "PUT", access)).status, 200);
          const id = randomUUID();
          const bytes = Buffer.from("Synthetic attachment for scoped Chat");
          const uri = folder + "/files/" + id;
          assert.equal(
            (
              await api(uri, owner, "PUT", {
                filename,
                data: bytes.toString("base64"),
              })
            ).status,
            200,
          );
          return { id, filename, folder, access, uri, bytes };
        }
        const shared = await file("workspace", "synthetic-chat-shared.txt");
        const personal = await file("personal", "synthetic-chat-personal.txt");
        const options = (actor) =>
          chat(channel + "/file-options?q=synthetic-chat", actor);
        assert.deepEqual(
          (await (await options(owner)).json()).items
            .map(({ id }) => id)
            .sort(),
          [shared.id, personal.id].sort(),
        );
        assert.deepEqual(
          (await (await options(peer)).json()).items.map(({ id }) => id),
          [shared.id],
        );
        assert.equal((await options(uninvited)).status, 404);
        assert.equal((await options(otherTenant)).status, 403);
        const send = (payload) =>
          chat(channel + "/messages", owner, "POST", payload);
        const message = {
          id: randomUUID(),
          body: "Synthetic files in Chat",
          files: [personal.id, shared.id],
        };
        assert.equal(
          (await send({ ...message, files: [shared.id, shared.id] })).status,
          400,
        );
        assert.equal(
          (await send({ ...message, files: [randomUUID()] })).status,
          404,
        );
        const sent = await Promise.all([
          send(message),
          send({ ...message, files: [...message.files].reverse() }),
        ]);
        assert.deepEqual(
          await Promise.all(sent.map((response) => response.json())),
          [{ seq: 1 }, { seq: 1 }],
        );
        assert.equal((await send({ ...message, files: [] })).status, 409);
        const history = async (actor) =>
          (await (await chat(channel, actor)).json()).messages[0];
        assert.equal((await history(owner)).files.length, 2);
        assert.deepEqual((await history(peer)).files, [
          { id: shared.id, name: shared.filename },
        ]);
        const download = (fileId, actor, threadId = channelId, sequence = 1) =>
          api(
            tenant +
              "/chat/threads/" +
              threadId +
              "/messages/" +
              sequence +
              "/files/" +
              fileId,
            actor,
          );
        const received = await download(shared.id, peer);
        assert.equal(received.status, 200);
        assert.deepEqual(
          Buffer.from(await received.arrayBuffer()),
          shared.bytes,
        );
        assert.equal((await download(personal.id, peer)).status, 404);
        assert.equal((await download(shared.id, uninvited)).status, 404);
        assert.equal((await api(shared.uri, uninvited)).status, 200);
        assert.equal((await download(shared.id, otherTenant)).status, 403);
        assert.equal(
          (await download(shared.id, peer, randomUUID())).status,
          404,
        );

        assert.equal(
          (
            await api(shared.folder, owner, "PUT", {
              ...shared.access,
              scope: "personal",
              revision: 1,
            })
          ).status,
          200,
        );
        assert.equal((await history(peer)).files, undefined);
        assert.equal((await download(shared.id, peer)).status, 404);
        assert.deepEqual(await (await send(message)).json(), { seq: 1 });
        assert.equal(
          (
            await api(shared.folder, owner, "PUT", {
              ...shared.access,
              revision: 2,
            })
          ).status,
          200,
        );
        assert.equal((await download(shared.id, peer)).status, 200);
        assert.equal(
          (await chat(channel + "/messages/1/moderation", owner, "PUT")).status,
          204,
        );
        assert.equal((await history(owner)).files, undefined);
        assert.equal((await history(peer)).files, undefined);
        assert.equal((await download(shared.id, peer)).status, 404);
        const afterModeration = await send({
          ...message,
          id: randomUUID(),
          files: [shared.id],
        });
        assert.deepEqual(await afterModeration.json(), { seq: 2 });
        assert.equal(
          (await download(shared.id, peer, channelId, 2)).status,
          200,
        );
        assert.equal(
          (
            await api(shared.uri + "/content", owner, "PATCH", {
              filename: shared.filename,
              data: Buffer.from("Synthetic replacement bytes").toString(
                "base64",
              ),
              revision: 1,
              upload_id: randomUUID(),
            })
          ).status,
          200,
        );
        assert.equal((await history(peer)).files, undefined);
        assert.equal(
          (await download(shared.id, peer, channelId, 2)).status,
          404,
        );
        assert.equal(
          await (await api(shared.uri, peer)).text(),
          "Synthetic replacement bytes",
        );
      },
    );
  }
  const group = await chat("/threads", owner, "POST", {
    id: randomUUID(),
    title: "Gruppo di prova",
    members: [peer.id, uninvited.id],
  });
  assert.equal(group.status, 201);
  const groupPath = "/threads/" + (await group.json()).id;
  await t.test(
    "§5.9 · Chat mentions stay receipt-bound and visible only to current recipients",
    async () => {
      const {
        rows: [{ name }],
      } = await admin.query("SELECT name FROM identities WHERE id=$1", [
        peer.id,
      ]);
      const options =
        groupPath + "/mention-options?q=" + encodeURIComponent(name);
      const visible = await chat(options, owner);
      assert.equal(visible.status, 200);
      const { items } = await visible.json();
      assert.ok(items.some(({ id }) => id === peer.id));
      assert.ok(
        !items.some(({ id }) => id === owner.id || id === otherTenant.id),
      );
      assert.equal((await chat(options, otherTenant)).status, 403);
      const send = (payload) =>
        chat(groupPath + "/messages", owner, "POST", payload);
      const id = randomUUID();
      assert.equal(
        (
          await send({
            id,
            body: "Synthetic mention",
            mentions: [otherTenant.id],
          })
        ).status,
        400,
      );
      const recipients = [peer.id, uninvited.id];
      const command = { id, body: "Synthetic mention", mentions: recipients };
      const results = await Promise.all([
        send(command),
        send({ ...command, mentions: [...recipients].reverse() }),
      ]);
      assert.deepEqual(
        results.map(({ status }) => status),
        [201, 201],
      );
      assert.deepEqual(
        await Promise.all(results.map((response) => response.json())),
        [{ seq: 1 }, { seq: 1 }],
      );
      assert.equal(
        (await send({ ...command, mentions: [peer.id] })).status,
        409,
      );
      assert.equal(
        (await send({ id: randomUUID(), body: "Later message" })).status,
        201,
      );
      const mentions = async (actor) =>
        (await (await api(inbox, actor)).json()).items.filter(
          ({ kind }) => kind === "chat_mention",
        );
      const [mention] = await mentions(peer);
      assert.equal(mention.resource_id, groupPath.split("/").at(-1));
      assert.equal(mention.message_sequence, 1);
      assert.equal(mention.is_read, false);
      assert.deepEqual(await mentions(owner), []);
      assert.equal(
        (
          await api(
            "me/notifications/chat/" + mention.id + "/read?workspace=" + w,
            peer,
            "PUT",
          )
        ).status,
        204,
      );
      assert.equal((await mentions(peer))[0].is_read, true);
      assert.equal((await mentions(uninvited)).length, 1);
      await assert.rejects(
        chatLogin.query("SELECT * FROM chat_message_mentions"),
        { code: "42501" },
      );
    },
  );
  await t.test(
    "§5.9 · Personal Chat blocks stop direct exchange and targeted contact in the selected workspace",
    async () => {
      const state = async (actor) =>
        (await (await chat(thread, actor)).json()).thread.contact;
      const change = (actor, blocked, revision, path = thread) =>
        chat(path + "/contact-block", actor, "PUT", { blocked, revision });
      const send = (actor, path = thread, payload = {}) =>
        chat(path + "/messages", actor, "POST", {
          id: randomUUID(),
          body: "Synthetic contact test",
          ...payload,
        });
      const expected = { blocked: false, revision: 0, can_exchange: true };
      assert.deepEqual(await state(owner), expected);
      assert.equal((await change(null, true, 0)).status, 401);
      assert.equal((await change(otherTenant, true, 0)).status, 403);
      assert.equal((await change(uninvited, true, 0)).status, 404);
      assert.equal((await change(owner, true, 0, groupPath)).status, 404);
      await assert.rejects(
        chatLogin.query("SELECT * FROM chat_contact_blocks"),
        { code: "42501" },
      );

      await admin.query(
        "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2),($1,$3)",
        [otherTenant.workspace, owner.id, peer.id],
      );
      const elsewhere = (path, actor, method, body) =>
        call(
          chatOrigin,
          "/api/chat/v1/workspaces/" + otherTenant.workspace + path,
          actor.cookie,
          method,
          body,
        );
      const elsewhereCreated = await elsewhere("/threads", owner, "POST", {
        id: randomUUID(),
        members: [peer.id],
      });
      assert.equal(elsewhereCreated.status, 201);
      const otherPath = "/threads/" + (await elsewhereCreated.json()).id;

      const block = await change(owner, true, 0);
      assert.equal(block.status, 200);
      const blocked = { blocked: true, revision: 1, can_exchange: false };
      assert.deepEqual(await block.json(), blocked);
      assert.deepEqual(await (await change(owner, true, 0)).json(), blocked);
      assert.deepEqual(await state(peer), { ...expected, can_exchange: false });
      assert.equal((await change(owner, false, 0)).status, 409);
      assert.equal((await send(owner)).status, 423);
      assert.equal((await send(peer)).status, 423);
      assert.equal(
        (await chat(thread + "/messages", owner, "POST", message)).status,
        201,
      );
      const history = await (await chat(thread, peer)).json();
      assert.equal(history.messages[0].body, message.body);
      assert.equal((await react(peer, { code: "heart" })).status, 423);
      assert.equal(
        (await send(owner, groupPath, { mentions: [peer.id] })).status,
        400,
      );
      assert.equal((await send(peer, groupPath)).status, 201);
      assert.equal(
        (
          await chat("/threads", peer, "POST", {
            id: randomUUID(),
            title: "Synthetic blocked invitation",
            members: [owner.id],
          })
        ).status,
        404,
      );
      assert.deepEqual(
        (await (await elsewhere(otherPath, peer)).json()).thread.contact,
        expected,
      );
      assert.equal(
        (
          await elsewhere(otherPath + "/messages", peer, "POST", {
            id: randomUUID(),
            body: "Synthetic message in another workspace",
          })
        ).status,
        201,
      );

      assert.equal((await change(peer, true, 0)).status, 200);
      assert.deepEqual(await (await change(owner, false, 1)).json(), {
        blocked: false,
        revision: 2,
        can_exchange: false,
      });
      assert.equal((await change(peer, false, 1)).status, 200);
      assert.deepEqual(await state(owner), { ...expected, revision: 2 });
    },
  );
  await t.test(
    "§5.9 · direct presence is opt-in, expires and follows current contact permissions",
    async () => {
      const presence = thread + "/presence";
      const lease = presence + "/" + randomUUID();
      const status = async (viewer) =>
        (await (await chat(presence, viewer)).json()).peer_visible;
      assert.equal((await chat(presence, null)).status, 401);
      assert.equal((await chat(presence, uninvited)).status, 404);
      assert.equal((await chat(presence, otherTenant)).status, 403);
      assert.equal((await chat(groupPath + "/presence", peer)).status, 404);
      assert.equal(await status(owner), false);
      assert.equal(await status(peer), false);
      await assert.rejects(
        chatLogin.query("SELECT * FROM chat_direct_presence"),
        { code: "42501" },
      );
      assert.equal((await chat(lease, peer, "POST")).status, 204);
      assert.equal(await status(owner), true);
      assert.equal(await status(peer), false);
      assert.deepEqual(await (await chat(presence, owner)).json(), {
        peer_visible: true,
      });
      assert.equal((await chat(lease, owner, "DELETE")).status, 204);
      assert.equal(await status(owner), true);
      const otherScope = "/api/chat/v1/workspaces/" + otherTenant.workspace;
      const otherThreads = await call(
        chatOrigin,
        otherScope + "/threads",
        peer.cookie,
      );
      assert.equal(otherThreads.status, 200);
      const { items } = await otherThreads.json();
      const direct = items.find(
        (item) => item.project_id === null && !item.is_group,
      );
      const otherPresence = await call(
        chatOrigin,
        otherScope + "/threads/" + direct.id + "/presence",
        owner.cookie,
      );
      assert.deepEqual(await otherPresence.json(), { peer_visible: false });
      const otherPath = otherScope + "/threads/" + direct.id + "/presence";
      const scopedPulse = otherPath + "/" + randomUUID();
      const scopedSetting =
        "workspaces/" + otherTenant.workspace + "/admin/modules/chat";
      assert.equal(
        (await call(chatOrigin, scopedPulse, peer.cookie, "POST")).status,
        204,
      );
      assert.equal(
        (
          await api(scopedSetting, otherTenant, "PUT", {
            enabled: false,
            revision: 0,
          })
        ).status,
        200,
      );
      assert.equal(
        (await call(chatOrigin, otherPath, owner.cookie)).status,
        403,
      );
      assert.equal(
        (
          await api(scopedSetting, otherTenant, "PUT", {
            enabled: true,
            revision: 1,
          })
        ).status,
        200,
      );
      assert.deepEqual(
        await (await call(chatOrigin, otherPath, owner.cookie)).json(),
        { peer_visible: false },
      );
      assert.equal(
        (await call(chatOrigin, scopedPulse, peer.cookie, "PUT")).status,
        409,
      );
      assert.equal((await chat(lease, peer, "DELETE")).status, 204);
      assert.equal((await chat(lease, peer, "PUT")).status, 409);
      assert.equal(await status(owner), false);

      assert.equal((await chat(lease, peer, "POST")).status, 204);
      assert.equal((await chat(lease, peer, "PUT")).status, 204);
      await admin.query(
        "UPDATE chat_direct_presence SET expires_at=now()-interval '1 second' WHERE workspace_id=$1",
        [w],
      );
      assert.equal(await status(owner), false);
      assert.equal((await chat(lease, peer, "PUT")).status, 409);
      await chatLogin.query("SELECT prune_chat_direct_presence()");
      assert.equal(
        (
          await admin.query(
            "SELECT 1 FROM chat_direct_presence WHERE workspace_id=$1",
            [w],
          )
        ).rowCount,
        0,
      );

      assert.equal((await chat(lease, peer, "POST")).status, 204);
      const block = (blocked, revision) =>
        chat(thread + "/contact-block", owner, "PUT", { blocked, revision });
      assert.equal((await block(true, 2)).status, 200);
      assert.equal(await status(owner), false);
      assert.equal((await chat(lease, peer, "POST")).status, 409);
      assert.equal((await block(false, 3)).status, 200);
      assert.equal(await status(owner), false);
      assert.equal((await chat(lease, peer, "PUT")).status, 409);

      assert.equal((await chat(lease, peer, "POST")).status, 204);
      await admin.query(
        "UPDATE memberships SET active=false WHERE workspace_id=$1 AND user_id=$2",
        [w, peer.id],
      );
      assert.equal(await status(owner), false);
      await admin.query(
        "UPDATE memberships SET active=true WHERE workspace_id=$1 AND user_id=$2",
        [w, peer.id],
      );
      assert.equal(await status(owner), false);
      assert.equal((await chat(lease, peer, "PUT")).status, 409);
    },
  );
  assert.equal(
    (await chat(groupPath + "/membership", uninvited, "DELETE")).status,
    204,
  );
  assert.equal(
    (await chat(groupPath + "/membership", uninvited, "DELETE")).status,
    204,
  );
  assert.equal((await chat(groupPath, uninvited)).status, 404);
  assert.ok(
    !(await (await api(inbox, uninvited)).json()).items.some(
      ({ kind }) => kind === "chat_mention",
    ),
  );

  await t.test(
    "P1 Chat · message links resolve with each reader's own permissions",
    async () => {
      const tenant = "workspaces/" + w;
      const project = overview.projects[0];
      const made = async (response, status = 201) => {
        assert.equal(response.status, status);
        return response.status === 204 ? null : response.json();
      };
      const task = async (title, fields = {}, actor = owner, scope = null) =>
        (
          await made(
            await api((scope?.path ?? tenant) + "/tasks", actor, "POST", {
              title,
              project_id: scope?.project ?? project.id,
              due: "2027-02-03",
              priority: "Media",
              ...fields,
            }),
          )
        ).id;
      const note = async (title) =>
        (
          await made(
            await api(tenant + "/notes", owner, "POST", {
              title,
              content: "Synthetic private body",
            }),
          )
        ).id;
      await admin.query(
        "INSERT INTO project_members(workspace_id,project_id,user_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
        [w, project.id, peer.id],
      );
      const hidden = await task("Synthetic linked private task");
      const assigned = await task("Synthetic linked shared task", {
        share_with_project: true,
      });
      const assign = async (assignee, reader) => {
        const { version } = (
          await (await api(tenant + "/overview", reader)).json()
        ).tasks.find(({ id }) => id === assigned);
        await made(
          await api(
            `${tenant}/projects/${project.id}/assignments/${assigned}`,
            owner,
            "PUT",
            { assignee_id: assignee.id, version },
          ),
          200,
        );
      };
      await assign(peer, owner);
      const privateNote = await note("Synthetic linked private note");
      const sharedNote = await note("Synthetic linked open note");
      await admin.query(
        `INSERT INTO note_sharing(workspace_id,page_id,owner_id,scope,revision) VALUES($1,$2,$3,'workspace',1)
         ON CONFLICT(workspace_id,page_id) DO UPDATE SET scope='workspace'`,
        [w, sharedNote, owner.id],
      );
      const meeting = randomUUID();
      await admin.query("BEGIN");
      await admin.query(
        "INSERT INTO workspace_modules VALUES($1,'meetings') ON CONFLICT DO NOTHING",
        [w],
      );
      await admin.query(
        "SELECT set_config('app.user_id',$1,true),set_config('app.workspace_id',$2,true)",
        [owner.id, w],
      );
      await admin.query(
        `SELECT save_meeting($1,$2,0,'Synthetic linked meeting','',$3,
           now()+interval '1 day',now()+interval '1 day 1 hour','UTC',$4)`,
        [w, meeting, project.id, [peer.id]],
      );
      await admin.query("COMMIT");

      const { id: room } = await made(
        await chat("/threads", owner, "POST", {
          id: randomUUID(),
          title: "Synthetic linked work",
          members: [peer.id, uninvited.id],
        }),
      );
      const path = "/threads/" + room;
      const options = (actor) =>
        chat(path + "/link-options?q=synthetic+linked", actor);
      const ids = async (response) =>
        (await response.json()).items.map(({ id }) => id).sort();
      assert.deepEqual(
        await ids(await options(owner)),
        [hidden, assigned, privateNote, sharedNote, meeting].sort(),
      );
      assert.deepEqual(
        await ids(await options(peer)),
        [assigned, sharedNote, meeting].sort(),
      );
      assert.deepEqual(await ids(await options(uninvited)), [sharedNote]);
      assert.equal((await options(otherTenant)).status, 403);
      assert.equal((await chat(path + "/link-options?q=", owner)).status, 400);

      const link = (kind, id) => ({ kind, id });
      const everything = [
        link("task", hidden),
        link("task", assigned),
        link("note", privateNote),
        link("note", sharedNote),
        link("meeting", meeting),
      ];
      const send = (actor, payload) =>
        chat(path + "/messages", actor, "POST", {
          id: randomUUID(),
          body: "Synthetic links",
          ...payload,
        });
      const foreign = (
        await (
          await api(
            "workspaces/" + otherTenant.workspace + "/overview",
            otherTenant,
          )
        ).json()
      ).tasks[0].id;
      for (const [links, status] of [
        [[...everything, link("task", randomUUID())], 400],
        [[link("project", project.id)], 400],
        [[link("task", assigned), link("task", assigned)], 400],
        [[link("note", assigned)], 404],
        [[link("task", foreign)], 404],
        [[null], 400],
      ])
        assert.equal((await send(owner, { links })).status, status);
      assert.equal(
        (await send(uninvited, { links: [link("task", hidden)] })).status,
        404,
      );
      const payload = { id: randomUUID(), links: everything };
      const sent = await Promise.all([
        send(owner, payload),
        send(owner, { ...payload, links: [...everything].reverse() }),
      ]);
      for (const response of sent)
        assert.deepEqual(await made(response), { seq: 1 });
      assert.equal(
        (await send(owner, { ...payload, links: everything.slice(1) })).status,
        409,
      );
      const links = async (actor, seq = 1) =>
        (await (await chat(path, actor)).json()).messages.find(
          (item) => item.seq === seq,
        ).links;
      const linkedIds = async (actor) =>
        ((await links(actor)) ?? []).map(({ id }) => id).sort();
      assert.deepEqual(
        await linkedIds(owner),
        everything.map(({ id }) => id).sort(),
      );
      assert.deepEqual(
        await linkedIds(peer),
        [assigned, sharedNote, meeting].sort(),
      );
      assert.deepEqual(await linkedIds(uninvited), [sharedNote]);
      const summary = async (actor) =>
        (await (await chat("/threads", actor)).json()).items.find(
          ({ id }) => id === room,
        );
      const { last } = await summary(peer);
      assert.equal(last.body, "Synthetic links");
      assert.equal(last.own, false);
      assert.equal((await summary(owner)).last.own, true);
      const seen = await links(owner);
      const entry = (id) => seen.find((item) => item.id === id);
      assert.deepEqual(entry(hidden), {
        kind: "task",
        id: hidden,
        title: "Synthetic linked private task",
        project_id: project.id,
        private: true,
        due: "2027-02-03",
        status: "todo",
        removable: false,
      });
      assert.equal(entry(assigned).private, false);
      assert.equal(entry(privateNote).private, true);
      assert.equal(entry(sharedNote).private, false);
      assert.equal(entry(meeting).state, "scheduled");
      assert.doesNotMatch(JSON.stringify(seen), /Synthetic private body/);

      // Anyone in the conversation can turn a message into their own work.
      const mine = await task("Synthetic follow-up", {}, peer);
      const target = (id, kind = "task", seq = 1) =>
        `${path}/messages/${seq}/links/${kind}/${id}`;
      assert.equal((await chat(target(mine), owner, "PUT")).status, 404);
      assert.equal((await chat(target(mine), otherTenant, "PUT")).status, 403);
      assert.equal(
        (await chat(target(mine, "task", 9), peer, "PUT")).status,
        404,
      );
      assert.equal((await chat(target(mine, "file"), peer, "PUT")).status, 400);
      for (const response of await Promise.all([
        chat(target(mine), peer, "PUT"),
        chat(target(mine), peer, "PUT"),
      ]))
        assert.equal(response.status, 204);
      const added = (await links(peer)).filter(({ id }) => id === mine);
      assert.equal(added.length, 1);
      assert.equal(added[0].removable, true);
      assert.ok(!(await linkedIds(owner)).includes(mine));
      const resources = async (actor) =>
        (await (await chat(path + "/resources", actor)).json()).links
          .map(({ id }) => id)
          .sort();
      assert.deepEqual(
        await resources(peer),
        [assigned, sharedNote, meeting, mine].sort(),
      );
      assert.deepEqual(await resources(uninvited), [sharedNote]);
      assert.equal((await chat(path + "/resources", otherTenant)).status, 403);
      assert.equal((await chat(target(mine), owner, "DELETE")).status, 204);
      assert.ok((await linkedIds(peer)).includes(mine));
      assert.equal((await chat(target(mine), peer, "DELETE")).status, 204);
      assert.ok(!(await linkedIds(peer)).includes(mine));
      assert.equal((await chat(target(assigned), owner, "DELETE")).status, 204);
      assert.ok((await linkedIds(owner)).includes(assigned));
      // The original request stays replayable after later changes.
      assert.deepEqual(await made(await send(owner, payload)), { seq: 1 });

      // Losing access to an item hides it from messages already sent.
      await admin.query(
        "UPDATE note_sharing SET scope='private' WHERE workspace_id=$1 AND page_id=$2",
        [w, sharedNote],
      );
      assert.deepEqual(await linkedIds(uninvited), []);
      await assign(owner, peer);
      assert.deepEqual(await linkedIds(peer), [meeting]);
      await admin.query(
        "DELETE FROM workspace_modules WHERE workspace_id=$1 AND module='meetings'",
        [w],
      );
      assert.deepEqual(await linkedIds(peer), []);
      await admin.query(
        "UPDATE chat_messages SET moderated_at=now(),moderated_by=$3 WHERE (workspace_id,thread_id,seq)=($1,$2,1)",
        [w, room, owner.id],
      );
      assert.equal(await links(owner), undefined);
      assert.deepEqual((await summary(peer)).last, { removed: true });
      assert.deepEqual(await resources(owner), []);
      assert.equal((await chat(target(hidden), owner, "PUT")).status, 404);
      await assert.rejects(
        chatLogin.query("SELECT * FROM chat_message_links"),
        { code: "42501" },
      );
      await admin.query(
        "DELETE FROM project_members WHERE (workspace_id,project_id,user_id)=($1,$2,$3)",
        [w, project.id, peer.id],
      );
    },
  );

  await t.test(
    "Chat · replies, edits, withdrawals, pins, mentions and search",
    async () => {
      const group = "/threads/" + randomUUID();
      const groupId = group.slice(9);
      assert.equal(
        (
          await chat("/threads", owner, "POST", {
            id: groupId,
            title: "Synthetic replies",
            members: [peer.id],
          })
        ).status,
        201,
      );
      const say = async (actor, body, extra = {}) => {
        const response = await chat(group + "/messages", actor, "POST", {
          id: randomUUID(),
          body,
          ...extra,
        });
        assert.equal(response.status, 201);
        return (await response.json()).seq;
      };
      const read = async (actor) => (await chat(group, actor)).json();
      const at = (page, seq) =>
        page.messages.find((entry) => entry.seq === seq);
      const names = new Map(
        (await read(owner)).thread.people.map((person) => [
          person.id,
          person.name,
        ]),
      );
      const first = await say(owner, "Synthetic question");
      const second = await say(peer, "Synthetic answer", {
        reply: first,
        mentions: [owner.id],
      });
      const answer = at(await read(owner), second);
      assert.equal(answer.reply.seq, first);
      assert.equal(answer.reply.own, true);
      assert.equal(answer.reply.body, "Synthetic question");
      assert.deepEqual(answer.mentions, [
        { id: owner.id, name: names.get(owner.id) },
      ]);
      const listed = async (actor) =>
        (await (await chat("/threads", actor)).json()).items.find(
          (item) => item.id === groupId,
        );
      assert.equal((await listed(owner)).mentions, 1);
      assert.equal((await listed(peer)).mentions, undefined);

      // The same retry key cannot answer a different message.
      const retry = { id: randomUUID(), body: "Synthetic retry", reply: first };
      const send = (body, actor = owner) =>
        chat(group + "/messages", actor, "POST", body);
      assert.equal((await send(retry)).status, 201);
      assert.equal((await send(retry)).status, 201);
      assert.equal((await send({ ...retry, reply: second })).status, 409);
      for (const [reply, status] of [
        [999, 404],
        [0, 400],
        ["1", 400],
      ])
        assert.equal(
          (await send({ ...retry, id: randomUUID(), reply })).status,
          status,
        );

      const one = group + "/messages/" + first;
      const text = (body) => ({ body });
      for (const [actor, status] of [
        [null, 401],
        [otherTenant, 403],
        [uninvited, 404],
        [peer, 404],
      ]) {
        assert.equal(
          (await chat(one, actor, "PUT", text("Taken over"))).status,
          status,
        );
        assert.equal((await chat(one, actor, "DELETE")).status, status);
      }
      assert.equal((await chat(one, owner, "PUT", text(" "))).status, 400);
      const revision = (await read(peer)).thread.content_revision;
      assert.equal(
        (await chat(one, owner, "PUT", text("Synthetic question, clearer")))
          .status,
        204,
      );
      const edited = await read(peer);
      assert.equal(at(edited, first).body, "Synthetic question, clearer");
      assert.equal(at(edited, first).edited, true);
      assert.equal(at(edited, second).edited, undefined);
      assert.equal(edited.thread.content_revision, revision + 1);

      const pin = one + "/pin";
      const loose = one.replace(/\d+$/, "1e0");
      assert.equal((await chat(loose, owner, "DELETE")).status, 400);
      assert.equal((await chat(loose + "/pin", owner, "PUT")).status, 400);
      assert.equal((await chat(pin, uninvited, "PUT")).status, 404);
      assert.equal((await chat(pin, otherTenant, "PUT")).status, 403);
      assert.equal((await chat(pin, peer, "PUT")).status, 204);
      assert.equal((await chat(pin, owner, "PUT")).status, 204);
      assert.deepEqual(
        (await read(owner)).thread.pins.map(({ seq }) => seq),
        [first],
      );

      const find = (actor, q) =>
        chat(group + "/search?q=" + encodeURIComponent(q), actor);
      assert.deepEqual(
        (await (await find(peer, "CLEARER")).json()).items.map(
          ({ seq, own }) => [seq, own],
        ),
        [[first, false]],
      );
      assert.equal((await find(uninvited, "clearer")).status, 404);
      assert.equal((await find(otherTenant, "clearer")).status, 403);
      assert.equal((await find(peer, " ")).status, 400);

      const thanks = await chat(group + "/reactions", owner, "PUT", {
        seq: second,
        code: "thanks",
        enabled: true,
      });
      assert.equal(thanks.status, 200);
      assert.deepEqual(at(await read(peer), second).reactions, [
        {
          code: "thanks",
          count: 1,
          mine: false,
          people: [names.get(owner.id)],
        },
      ]);

      // A message taken back leaves every place that showed its words.
      assert.equal((await chat(one, owner, "DELETE")).status, 204);
      assert.equal((await chat(one, owner, "DELETE")).status, 204);
      const after = await read(peer);
      assert.equal(at(after, first).removed, true);
      assert.equal(at(after, first).body, "");
      assert.equal(at(after, second).reply.removed, true);
      assert.equal(at(after, second).reply.body, undefined);
      assert.deepEqual(after.thread.pins, []);
      assert.deepEqual((await (await find(peer, "clearer")).json()).items, []);
      assert.equal((await chat(one, owner, "PUT", text("Back"))).status, 404);
      assert.equal((await chat(pin, owner, "PUT")).status, 404);
      await assert.rejects(chatLogin.query("SELECT * FROM chat_pins"), {
        code: "42501",
      });
    },
  );

  await admin.query(
    "UPDATE memberships SET active=false,revoked_at=now() WHERE workspace_id=$1 AND user_id=$2",
    [w, peer.id],
  );
  assert.equal((await chat(thread, peer)).status, 403);
  let event;
  do {
    event = await reader.read();
    assert.equal(event.done, false);
  } while (!event.value.includes("event: revoked"));
  await reader.cancel();
  assert.equal(
    (
      await chat(thread + "/messages", owner, "POST", {
        id: randomUUID(),
        body: "No recipient",
      })
    ).status,
    409,
  );

  const setting = "workspaces/" + w + "/admin/modules/chat";
  assert.equal(
    (await api(setting, owner, "PUT", { enabled: false, revision: 0 })).status,
    200,
  );
  assert.equal((await chat(thread, owner)).status, 403);
  assert.deepEqual(
    (await (await search(owner, "synthetic message")).json()).items,
    [],
  );
  assert.equal(
    (await api(setting, owner, "PUT", { enabled: true, revision: 1 })).status,
    200,
  );
  const coreStopped = once(core, "exit");
  core.kill();
  await coreStopped;
  assert.equal((await chat(thread, owner)).status, 200);
  const stopped = once(service, "exit");
  service.kill();
  await stopped;
  service = launch("services/chat/server.mjs", {
    CHAT_PORT: "25891",
    CHAT_DATABASE_URL: cluster.chatUrl,
    CHAT_PRESENCE_ENABLED: "0",
  });
  await ready(service, chatOrigin);
  assert.equal((await chat(thread + "/presence", owner)).status, 404);
  assert.equal(
    (await (await chat(thread, owner)).json()).thread.presence_available,
    undefined,
  );
  assert.equal(
    (await (await chat(thread, owner)).json()).messages[0].body,
    message.body,
  );
});
