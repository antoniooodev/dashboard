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

test("WS-05 and ADM-06 · workspace timezone writes require a scoped delegation and preserve personal projections", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "forma-workspace-timezone-"));
  const origin = "http://127.0.0.1:55625";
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
  cluster = await startLocalDatabase(directory, 55624);
  const keys = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const ownerUrl = new URL(cluster.url);
  ownerUrl.username = "local_owner";
  ownerUrl.password = keys.admin;
  owner = new pg.Client({ connectionString: ownerUrl.href });
  runtime = new pg.Client({ connectionString: cluster.url });
  await Promise.all([owner.connect(), runtime.connect()]);
  child = spawn(process.execPath, ["apps/api/dist/main.js"], {
    env: {
      ...process.env,
      DATABASE_URL: cluster.url,
      NODE_ENV: "test",
      DASHBOARD_LOCAL: "1",
      API_PORT: "55625",
      PUBLIC_ORIGIN: origin,
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  function api(path, { cookie, method = "GET", body } = {}) {
    return fetch(origin + "/api/v1/" + path, {
      method,
      headers: {
        Origin: origin,
        ...(cookie && { Cookie: cookie }),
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
    const profile = await (await api("me", { cookie })).json();
    return { id, cookie, digest, profile };
  }

  const operator = await signIn();
  const peer = await signIn();
  const [workspace, other] = operator.profile.workspaces.map(({ id }) => id);
  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [workspace, peer.id],
  );
  const root = "workspaces/" + workspace;
  const path = root + "/admin/timezone";
  const overview = async (actor, id = workspace) => {
    const response = await api("workspaces/" + id + "/overview", actor);
    assert.equal(response.status, 200);
    return response.json();
  };
  const change = (timezone, revision, actor = operator) =>
    api(path, { ...actor, method: "PUT", body: { timezone, revision } });
  assert.deepEqual(await (await api(path, operator)).json(), {
    timezone: "UTC",
    revision: 0,
  });
  assert.equal((await api(path)).status, 401);
  assert.equal((await api(path, peer)).status, 403);
  assert.equal((await change("Europe/Rome", 0, peer)).status, 403);
  assert.equal(
    (await api("workspaces/" + other + "/admin/timezone", operator)).status,
    403,
  );
  assert.equal(
    (await api("workspaces/" + other + "/overview", peer)).status,
    403,
  );
  for (const zone of ["Invalid/Zone", "PST", "+01:00", "Etc/GMT+100"])
    assert.equal((await change(zone, 0)).status, 400);
  assert.equal((await change("Europe/Rome", -1)).status, 400);
  await owner.query(
    "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE digest=$1",
    [operator.digest],
  );
  assert.equal((await api(path, operator)).status, 428);
  assert.equal((await change("Europe/Rome", 0)).status, 428);
  await owner.query(
    "UPDATE sessions SET authenticated_at=now(),membership_mfa=false WHERE digest=$1",
    [operator.digest],
  );
  assert.equal((await change("Europe/Rome", 0)).status, 428);
  await owner.query("UPDATE sessions SET membership_mfa=true WHERE digest=$1", [
    operator.digest,
  ]);

  const changes = await Promise.all([
    change("US/Eastern", 0),
    change("America/New_York", 0),
  ]);
  for (const response of changes) {
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      timezone: "America/New_York",
      revision: 1,
    });
  }
  assert.equal((await change("Europe/Rome", 0)).status, 409);
  assert.deepEqual(await (await change("America/New_York", 1)).json(), {
    timezone: "America/New_York",
    revision: 1,
  });
  assert.equal((await overview(operator)).canManageWorkspaceTimezone, true);
  const memberOverview = await overview(peer);
  assert.equal(memberOverview.canManageWorkspaceTimezone, false);
  assert.equal(memberOverview.workspaceTimezone, "America/New_York");
  assert.equal((await overview(operator, other)).workspaceTimezone, "UTC");

  const profile = await api("me/profile", {
    ...operator,
    method: "PUT",
    body: {
      name: operator.profile.name,
      timezone: "Pacific/Honolulu",
      version: 0,
    },
  });
  assert.equal(profile.status, 200);
  const event = await api(root + "/calendar/events", {
    ...operator,
    method: "POST",
    body: {
      title: "Synthetic scheduled company event",
      visibility: "workspace",
      kind: "timed",
      time_zone: memberOverview.workspaceTimezone,
      starts_at: "2030-01-01T01:30:00Z",
      ends_at: "2030-01-01T03:00:00Z",
    },
  });
  assert.equal(event.status, 201);
  const eventId = (await event.json()).id;
  assert.equal((await change("Asia/Tokyo", 1)).status, 200);
  const eventPath = root + "/calendar/events/" + eventId;
  const [operatorEvent, peerEvent] = await Promise.all(
    [operator, peer].map(async (actor) => (await api(eventPath, actor)).json()),
  );
  assert.equal(operatorEvent.time_zone, "America/New_York");
  assert.equal(operatorEvent.event_day, "2029-12-31");
  assert.equal(peerEvent.event_day, "2030-01-01");
  assert.equal(
    (await (await api("me", operator)).json()).timezone,
    "Pacific/Honolulu",
  );
  const audit = (
    await owner.query(
      "SELECT revision,actor_id,previous_timezone,timezone FROM workspace_timezone_changes WHERE workspace_id=$1 ORDER BY revision",
      [workspace],
    )
  ).rows;
  assert.deepEqual(audit, [
    {
      revision: 1,
      actor_id: operator.id,
      previous_timezone: "UTC",
      timezone: "America/New_York",
    },
    {
      revision: 2,
      actor_id: operator.id,
      previous_timezone: "America/New_York",
      timezone: "Asia/Tokyo",
    },
  ]);
  await assert.rejects(
    runtime.query("SELECT * FROM workspace_timezone_changes"),
    { code: "42501" },
  );
  await assert.rejects(
    runtime.query("UPDATE workspace_timezone_settings SET timezone='UTC'"),
    { code: "42501" },
  );
  await owner.query(
    "UPDATE workspace_timezone_delegations SET expires_at=now() WHERE workspace_id=$1 AND user_id=$2",
    [workspace, operator.id],
  );
  assert.equal((await api(path, operator)).status, 403);
  assert.equal((await change("UTC", 2)).status, 403);
});
