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

test("ADM-07 · workspace configuration audit scopes reads and paginates committed changes", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "forma-settings-audit-"));
  const origin = "http://127.0.0.1:55627";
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
  cluster = await startLocalDatabase(directory, 55626);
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
      API_PORT: "55627",
      PUBLIC_ORIGIN: origin,
      // Quota metadata changes require storage configuration and do not access storage.
      S3_ENDPOINT: "http://127.0.0.1:1",
      S3_BUCKET: "settings-audit-test",
      S3_ACCESS_KEY_ID: "synthetic",
      S3_SECRET_ACCESS_KEY: "synthetic",
      CLAMAV_HOST: "127.0.0.1",
      CLAMAV_PORT: "1",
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
        (response) => response.ok,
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
    return { cookie, digest, id, profile, workspace: profile.workspaces[0].id };
  }

  const operator = await signIn();
  const reader = await signIn();
  const other = await signIn();
  const workspace = operator.workspace;
  const root = "workspaces/" + workspace;
  const path = root + "/admin/settings-audit";
  const audit = (actor, query = "") => api(path + query, actor);
  const overview = async (actor) => {
    const response = await api(root + "/overview", actor);
    assert.equal(response.status, 200);
    return response.json();
  };
  const update = (suffix, body, actor = operator, target = workspace) =>
    api("workspaces/" + target + suffix, {
      ...actor,
      method: "PUT",
      body,
    });
  async function getPage(actor, query) {
    const response = await audit(actor, query);
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  }

  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [workspace, reader.id],
  );
  assert.equal((await audit()).status, 401);
  assert.equal((await audit(reader)).status, 403);
  assert.equal((await audit(other)).status, 403);
  assert.equal((await overview(reader)).canReadWorkspaceSettingsAudit, false);
  assert.equal((await overview(operator)).canReadWorkspaceSettingsAudit, true);
  assert.deepEqual(await getPage(operator), { events: [], next: null });

  await owner.query(
    "INSERT INTO workspace_settings_audit_readers(workspace_id,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour')",
    [workspace, reader.id],
  );
  const readerOverview = await overview(reader);
  assert.equal(readerOverview.canReadWorkspaceSettingsAudit, true);
  assert.equal(readerOverview.canReadMembershipAudit, false);
  assert.equal((await api(root + "/admin/audit", reader)).status, 403);
  assert.equal(
    (
      await update(
        "/admin/timezone",
        { timezone: "Europe/Rome", revision: 0 },
        reader,
      )
    ).status,
    403,
  );

  for (const table of [
    "workspace_settings_audit_readers",
    "workspace_settings_audit_entries",
    "workspace_module_changes",
    "workspace_calendar_publisher_events",
    "workspace_storage_quota_events",
    "workspace_timezone_changes",
  ]) {
    await assert.rejects(runtime.query("SELECT * FROM " + table), {
      code: "42501",
    });
  }
  await assert.rejects(
    runtime.query(
      "SELECT * FROM read_workspace_settings_audit($1,$2,null,null,null,null)",
      [workspace, reader.digest],
    ),
    { code: "42501" },
  );

  const {
    rows: [{ member_id: publisher }],
  } = await owner.query(
    "SELECT member_id FROM workspace_calendar_publisher_delegations WHERE workspace_id=$1 AND operator_id=$2",
    [workspace, operator.id],
  );
  for (const [suffix, body] of [
    ["/admin/modules/notes", { enabled: false, revision: 0 }],
    ["/admin/calendar-publishers/" + publisher, { enabled: true, revision: 0 }],
    ["/storage/quota", { quota_bytes: "209715200", revision: 0 }],
    ["/admin/timezone", { timezone: "Europe/Rome", revision: 0 }],
    ["/admin/modules/calendar", { enabled: false, revision: 0 }],
  ]) {
    const response = await update(suffix, body);
    assert.equal(response.status, 200, await response.text());
  }
  assert.equal(
    (
      await update(
        "/admin/timezone",
        { timezone: "Asia/Tokyo", revision: 0 },
        other,
        other.workspace,
      )
    ).status,
    200,
  );

  assert.deepEqual(
    (await getPage(reader)).events.map(({ source }) => source),
    ["module", "timezone", "storage_quota", "calendar_publisher", "module"],
  );
  for (const [source, changes, target] of [
    [
      "module",
      [
        { module: "calendar", enabled: false },
        { module: "notes", enabled: false },
      ],
      null,
    ],
    ["calendar_publisher", [{ enabled: true }], "Collaboratore demo"],
    [
      "storage_quota",
      [{ previousQuotaBytes: "104857600", quotaBytes: "209715200" }],
      null,
    ],
    ["timezone", [{ previousTimezone: "UTC", timezone: "Europe/Rome" }], null],
  ]) {
    const { events, next } = await getPage(reader, "?source=" + source);
    assert.equal(next, null);
    assert.deepEqual(
      events.map(({ change }) => change),
      changes,
    );
    for (const event of events) {
      assert.deepEqual(Object.keys(event).sort(), [
        "actor_name",
        "change",
        "occurred_at",
        "source",
        "target_name",
      ]);
      assert.equal(event.source, source);
      assert.equal(event.actor_name, operator.profile.name);
      assert.equal(event.target_name, target);
      assert.ok(Number.isFinite(Date.parse(event.occurred_at)));
    }
  }
  for (const query of [
    "?source=membership",
    "?source=module&source=timezone",
    "?before=%2B",
    "?before=YQ",
  ])
    assert.equal((await audit(reader, query)).status, 400);

  // Historical entries share a sub-millisecond timestamp across two sources.
  await owner.query(
    `INSERT INTO workspace_storage_quota_events(workspace_id,revision,actor_id,previous_quota_bytes,quota_bytes,occurred_at)
     SELECT $1, revision, $2, revision, revision+1, '2000-01-01T00:00:00.000001Z'
     FROM generate_series(2,51) AS revision`,
    [workspace, operator.id],
  );
  await owner.query(
    `INSERT INTO workspace_calendar_publisher_events(workspace_id,member_id,revision,actor_id,enabled,occurred_at)
     VALUES ($1,$2,2,$3,false,'2000-01-01T00:00:00.000001Z')`,
    [workspace, publisher, operator.id],
  );
  const first = await getPage(reader);
  assert.equal(first.events.length, 50);
  assert.ok(first.next);
  assert.equal(first.events.at(-1).change.quotaBytes, "8");
  const before = "?before=" + first.next;
  const older = await getPage(reader, before);
  assert.equal(older.next, null);
  assert.deepEqual(
    older.events.map(({ source, change }) => change.quotaBytes ?? source),
    ["7", "6", "5", "4", "3", "calendar_publisher"],
  );
  assert.equal(
    (await audit(reader, "?source=storage_quota&before=" + first.next)).status,
    400,
  );
  assert.equal(
    (
      await api(
        "workspaces/" + other.workspace + "/admin/settings-audit" + before,
        other,
      )
    ).status,
    400,
  );

  await owner.query(
    "UPDATE sessions SET membership_mfa=false WHERE digest=$1",
    [reader.digest],
  );
  assert.equal((await audit(reader, before)).status, 428);
  await owner.query(
    "UPDATE sessions SET membership_mfa=true,authenticated_at=now()-interval '11 minutes' WHERE digest=$1",
    [reader.digest],
  );
  assert.equal((await audit(reader, before)).status, 428);
  const confirmed = await api("auth/local/confirm", {
    ...reader,
    method: "POST",
  });
  assert.equal(confirmed.status, 204);
  reader.cookie = confirmed.headers.get("set-cookie").split(";")[0];
  assert.deepEqual(await getPage(reader, before), older);
  await owner.query(
    "UPDATE workspace_settings_audit_readers SET expires_at=now()-interval '1 second' WHERE workspace_id=$1 AND user_id=$2",
    [workspace, reader.id],
  );
  assert.equal((await overview(reader)).canReadWorkspaceSettingsAudit, false);
  assert.equal((await audit(reader, before)).status, 403);
  await owner.query("UPDATE workspaces SET active=false WHERE id=$1", [
    workspace,
  ]);
  assert.equal((await audit(operator, before)).status, 403);
});
