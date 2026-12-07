import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";
import pg from "pg";
import { startLocalDatabase } from "../scripts/local-database.mjs";

test("CAL-02 and ADM-04 calendar publishing administration is scoped, transactional and revocable", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "forma-calendar-publishers-"));
  const origin = "http://127.0.0.1:25579";
  let cluster, child, owner, runtime;
  t.after(async () => {
    if (child?.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    await Promise.all([owner?.end(), runtime?.end()]);
    await cluster?.stop();
    await rm(directory, { recursive: true, force: true });
  });
  cluster = await startLocalDatabase(directory, 25578);
  const credentials = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const database = new URL(cluster.url);
  database.username = "local_owner";
  database.password = credentials.admin;
  owner = new pg.Client({ connectionString: database.href });
  runtime = new pg.Client({ connectionString: cluster.url });
  await Promise.all([owner.connect(), runtime.connect()]);
  child = spawn(process.execPath, ["apps/api/dist/main.js"], {
    env: {
      ...process.env,
      DATABASE_URL: cluster.url,
      NODE_ENV: "test",
      DASHBOARD_LOCAL: "1",
      API_PORT: "25579",
      PUBLIC_ORIGIN: origin,
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  function api(path, { cookie = "", method = "GET", body } = {}) {
    return fetch(origin + "/api/v1/" + path, {
      method,
      headers: {
        Origin: origin,
        Cookie: cookie,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  for (let attempt = 0; attempt < 100; attempt++) {
    if (
      await api("auth/mode").then(
        (res) => res.ok,
        () => false,
      )
    )
      break;
    await wait(100);
  }
  async function signIn() {
    const response = await api("auth/local", { method: "POST" });
    assert.equal(response.status, 201);
    const cookie = response.headers.get("set-cookie").split(";")[0];
    const digest = createHash("sha256")
      .update(cookie.split("=")[1])
      .digest("hex");
    const {
      rows: [{ user_id: id }],
    } = await owner.query("SELECT user_id FROM sessions WHERE digest=$1", [
      digest,
    ]);
    const { workspaces } = await (await api("me", { cookie })).json();
    return { cookie, digest, id, workspace: workspaces[0].id };
  }
  const admin = await signIn();
  const member = await signIn();
  const foreign = await signIn();
  const workspace = admin.workspace;
  const root = "workspaces/" + workspace;
  const route = root + "/admin/calendar-publishers";
  const change = (target, enabled, revision, actor = admin) =>
    api(route + "/" + target, {
      cookie: actor.cookie,
      method: "PUT",
      body: { enabled, revision },
    });
  const list = () => api(route, { cookie: admin.cookie });
  const events = root + "/calendar/events";
  const publish = () =>
    api(events, {
      cookie: member.cookie,
      method: "POST",
      body: {
        visibility: "workspace",
        title: "Synthetic company event",
        event_day: "2030-01-01",
      },
    });

  const setup = await owner.query(
    "SELECT member_id FROM workspace_calendar_publisher_delegations WHERE workspace_id=$1 AND operator_id=$2",
    [workspace, admin.id],
  );
  assert.equal(setup.rowCount, 1);
  const demo = setup.rows[0].member_id;
  assert.equal((await api(route)).status, 401);
  assert.equal((await api(route, { cookie: foreign.cookie })).status, 403);
  assert.equal(
    (await api(route + "?after=bad", { cookie: admin.cookie })).status,
    400,
  );
  assert.equal(
    (
      await api(
        "workspaces/" + foreign.workspace + "/admin/calendar-publishers",
        { cookie: admin.cookie },
      )
    ).status,
    403,
  );
  assert.deepEqual(await (await list()).json(), {
    members: [
      {
        id: demo,
        name: "Collaboratore demo",
        eligible: true,
        enabled: false,
        revision: 0,
      },
    ],
    next: null,
  });
  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2),($1,$3)",
    [workspace, member.id, foreign.id],
  );
  await owner.query(
    "INSERT INTO workspace_admin_roles(workspace_id,user_id) VALUES($1,$2)",
    [workspace, foreign.id],
  );
  await owner.query(
    "INSERT INTO workspace_calendar_publisher_delegations(workspace_id,operator_id,member_id) VALUES($1,$2,$3),($1,$2,$4)",
    [workspace, admin.id, member.id, foreign.id],
  );
  assert.equal((await api(route, { cookie: member.cookie })).status, 403);
  assert.equal((await change(member.id, true, 0, member)).status, 403);
  assert.equal((await change(admin.id, true, 0)).status, 403);
  assert.equal((await change(foreign.id, true, 0)).status, 403);
  assert.ok(
    (await (await list()).json()).members.every(({ id }) => id !== foreign.id),
  );
  assert.equal((await change(member.id, true, "0")).status, 400);
  await owner.query(
    "UPDATE sessions SET membership_mfa=false WHERE digest=$1",
    [admin.digest],
  );
  assert.equal((await list()).status, 428);
  assert.equal((await change(member.id, true, 0)).status, 428);
  await owner.query("UPDATE sessions SET membership_mfa=true WHERE digest=$1", [
    admin.digest,
  ]);

  assert.equal((await publish()).status, 403);
  const granted = await Promise.all([
    change(member.id, true, 0),
    change(member.id, true, 0),
  ]);
  for (const result of granted) {
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { enabled: true, revision: 1 });
  }
  const eventResponse = await publish();
  assert.equal(eventResponse.status, 201);
  const { id: event } = await eventResponse.json();
  const eventPath = events + "/" + event;
  assert.equal(
    (await (await api(eventPath, { cookie: member.cookie })).json()).can_edit,
    true,
  );

  await owner.query(
    "UPDATE memberships SET active=false WHERE workspace_id=$1 AND user_id=$2",
    [workspace, member.id],
  );
  const suspended = (await (await list()).json()).members.find(
    ({ id }) => id === member.id,
  );
  assert.deepEqual(suspended, {
    id: member.id,
    name: "Studio",
    eligible: false,
    enabled: true,
    revision: 1,
  });
  assert.equal((await change(member.id, true, 1)).status, 403);
  const revoked = await change(member.id, false, 1);
  assert.equal(revoked.status, 200);
  assert.deepEqual(await revoked.json(), { enabled: false, revision: 2 });
  await owner.query(
    "UPDATE memberships SET active=true WHERE workspace_id=$1 AND user_id=$2",
    [workspace, member.id],
  );
  assert.equal((await publish()).status, 403);
  assert.equal(
    (await (await api(eventPath, { cookie: member.cookie })).json()).can_edit,
    false,
  );
  assert.equal(
    (
      await api(eventPath, {
        cookie: member.cookie,
        method: "PUT",
        body: { cancelled: true, version: 1 },
      })
    ).status,
    403,
  );
  assert.equal((await change(member.id, true, 2)).status, 200);
  assert.equal((await change(member.id, false, 1)).status, 409);

  await owner.query(
    "DELETE FROM workspace_modules WHERE workspace_id=$1 AND module='calendar'",
    [workspace],
  );
  assert.equal((await list()).status, 403);
  assert.equal((await change(member.id, false, 3)).status, 403);
  await owner.query("INSERT INTO workspace_modules VALUES($1,'calendar')", [
    workspace,
  ]);
  await owner.query(
    "UPDATE workspace_calendar_publisher_delegations SET expires_at=now()-interval '1 second' WHERE workspace_id=$1",
    [workspace],
  );
  assert.equal((await list()).status, 403);
  assert.equal((await change(member.id, false, 3)).status, 403);
  const { rows } = await owner.query(
    "SELECT revision,enabled,actor_id FROM workspace_calendar_publisher_events WHERE workspace_id=$1 AND member_id=$2 ORDER BY revision",
    [workspace, member.id],
  );
  assert.deepEqual(
    rows,
    [true, false, true].map((enabled, index) => ({
      revision: index + 1,
      enabled,
      actor_id: admin.id,
    })),
  );
  await assert.rejects(
    runtime.query("SELECT * FROM workspace_calendar_publisher_events"),
    { code: "42501" },
  );
  await assert.rejects(
    runtime.query("SELECT * FROM workspace_calendar_publisher_delegations"),
    { code: "42501" },
  );
  await assert.rejects(
    runtime.query("SELECT * FROM list_calendar_publishers($1,$2,NULL)", [
      workspace,
      admin.digest,
    ]),
    { code: "42501" },
  );
});
