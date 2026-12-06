import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import pg from "pg";
import { startLocalDatabase } from "../scripts/local-database.mjs";

test("OWN-04/05 · only the current Owner with MFA sees minimized platform indicators", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "forma-platform-overview-"));
  const origin = "http://127.0.0.1:55959";
  let cluster, child, migration, runtime;
  t.after(async () => {
    if (child?.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    await Promise.all([migration?.end(), runtime?.end()]);
    await cluster?.stop();
    await rm(directory, { recursive: true, force: true });
  });
  cluster = await startLocalDatabase(directory, 55958);
  const keys = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const migrationUrl = new URL(cluster.url);
  migrationUrl.username = "local_owner";
  migrationUrl.password = keys.admin;
  migration = new pg.Client({ connectionString: migrationUrl.href });
  runtime = new pg.Client({ connectionString: cluster.url });
  await Promise.all([migration.connect(), runtime.connect()]);
  child = spawn(process.execPath, ["apps/api/dist/main.js"], {
    env: {
      ...process.env,
      DATABASE_URL: cluster.url,
      API_PORT: "55959",
      PUBLIC_ORIGIN: origin,
      DASHBOARD_LOCAL: "1",
      NODE_ENV: "test",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });

  function api(path, actor, method = "GET", body) {
    return fetch(origin + "/api/v1/" + path, {
      method,
      headers: {
        Origin: origin,
        Cookie: actor?.cookie ?? "",
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  async function result(request, status = 200) {
    const response = await request;
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  }

  for (let attempt = 0; attempt < 100; attempt++) {
    if (
      await api("auth/mode").then(
        (response) => response.ok,
        () => false,
      )
    )
      break;
    await wait(50);
  }

  async function signIn() {
    const response = await api("auth/local", null, "POST");
    assert.equal(response.status, 201);
    const cookie = response.headers.get("set-cookie").split(";")[0];
    const digest = createHash("sha256")
      .update(cookie.split("=")[1])
      .digest("hex");
    const {
      rows: [{ user_id: id }],
    } = await migration.query("SELECT user_id FROM sessions WHERE digest=$1", [
      digest,
    ]);
    return { id, cookie, digest };
  }

  const owner = await signIn();
  const member = await signIn();
  const endpoint = "platform/overview";
  assert.equal((await api(endpoint)).status, 401);
  assert.equal((await api(endpoint, owner)).status, 403);
  await migration.query("SELECT bootstrap_platform_owner($1)", [owner.id]);
  assert.equal((await api(endpoint, member)).status, 403);
  const {
    workspaces: [foreignWorkspace],
  } = await result(api("me", member));
  await migration.query(
    "INSERT INTO platform_workspace_operators(workspace_id,operator_id,expires_at) VALUES ($1,$2,now()+interval '1 hour')",
    [foreignWorkspace.id, member.id],
  );
  assert.equal((await api("platform/workspaces", member)).status, 200);
  assert.equal((await api(endpoint, member)).status, 403);
  await migration.query(
    "UPDATE sessions SET membership_mfa=false WHERE digest=$1",
    [owner.digest],
  );
  assert.equal((await api(endpoint, owner)).status, 428);
  await migration.query(
    "UPDATE sessions SET membership_mfa=true,authenticated_at=now()-interval '11 minutes' WHERE digest=$1",
    [owner.digest],
  );
  assert.equal((await api(endpoint, owner)).status, 428);
  await migration.query(
    "UPDATE sessions SET authenticated_at=now() WHERE digest=$1",
    [owner.digest],
  );

  await assert.rejects(
    runtime.query("SELECT read_platform_overview($1)", [owner.digest]),
    { code: "42501" },
  );
  await assert.rejects(
    runtime.query("SELECT * FROM platform_recovery_events"),
    { code: "42501" },
  );
  await assert.rejects(
    runtime.query("SELECT * FROM workspace_invitation_security_events"),
    { code: "42501" },
  );

  const baseline = await result(api(endpoint, owner));
  const storageWorkspace = randomUUID();
  const disabledStorage = randomUUID();
  const suspended = randomUUID();
  const archived = randomUUID();
  const privateName = "Synthetic workspace excluded from tenant disclosure";
  await migration.query(
    `INSERT INTO workspaces(id,name,lifecycle,active) VALUES
      ($1,$5,'active',true),($2,'Storage disabled fixture','active',true),
      ($3,'Suspended fixture','suspended',false),($4,'Archived fixture','archived',false)`,
    [storageWorkspace, disabledStorage, suspended, archived, privateName],
  );
  await migration.query(
    "INSERT INTO holdings(name,lifecycle) VALUES ('Holding draft fixture','draft'),('Holding active fixture','active')",
  );
  await migration.query(
    "INSERT INTO identities(issuer,subject,name,enabled) VALUES ('synthetic',$1,'Disabled account fixture',false)",
    [randomUUID()],
  );
  await migration.query(
    "INSERT INTO workspace_modules(workspace_id,module) VALUES ($1,'storage'),($2,'storage')",
    [storageWorkspace, suspended],
  );
  await migration.query(
    "INSERT INTO workspace_storage_policies(workspace_id,quota_bytes) VALUES ($1,9007199254740993),($2,999),($3,999)",
    [storageWorkspace, disabledStorage, suspended],
  );
  await migration.query(
    "INSERT INTO storage_usage_days(workspace_id,day,delta_bytes) VALUES ($1,current_date,9007199254740987),($1,current_date-1,2),($2,current_date,99),($3,current_date,99)",
    [storageWorkspace, disabledStorage, suspended],
  );
  await migration.query(
    `INSERT INTO platform_recovery_events(workspace_id,id,reporter_role,kind,outcome,occurred_at,backup_point_at,objects_checked)
     VALUES ($1,gen_random_uuid(),current_user,'backup_finished','passed',now()-interval '2 days',now()-interval '3 days',NULL),
       ($1,gen_random_uuid(),current_user,'backup_finished','failed',now()-interval '1 day',NULL,NULL),
       ($1,gen_random_uuid(),current_user,'restore_preflight','passed',now()-interval '1 day',NULL,true),
       ($2,gen_random_uuid(),current_user,'backup_finished','failed',now()-interval '1 day',NULL,NULL)`,
    [storageWorkspace, suspended],
  );
  for (const age of ["1 day", "31 days"]) {
    const {
      rows: [{ id }],
    } = await migration.query(
      "INSERT INTO workspace_invitations(workspace_id,issuer_id,recipient_email,token_digest) VALUES ($1,$2,'private-recipient@example.invalid',$3) RETURNING id",
      [foreignWorkspace.id, member.id, randomBytes(32).toString("hex")],
    );
    await migration.query(
      "INSERT INTO workspace_invitation_security_events(workspace_id,invitation_id,occurred_at) VALUES ($1,$2,now()-$3::interval)",
      [foreignWorkspace.id, id, age],
    );
  }

  const response = await api(endpoint, owner);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /no-store/);
  const data = await response.json();
  const add = (count, delta) => String(BigInt(count) + BigInt(delta));
  assert.deepEqual(data.workspaces, {
    ...baseline.workspaces,
    active: add(baseline.workspaces.active, 2),
    suspended: add(baseline.workspaces.suspended, 1),
    archived: add(baseline.workspaces.archived, 1),
  });
  assert.deepEqual(data.holdings, {
    ...baseline.holdings,
    draft: add(baseline.holdings.draft, 1),
    active: add(baseline.holdings.active, 1),
  });
  assert.deepEqual(data.accounts, {
    ...baseline.accounts,
    disabled: add(baseline.accounts.disabled, 1),
  });
  assert.deepEqual(data.storage, {
    workspace_count: add(baseline.storage.workspace_count, 1),
    quota_bytes: add(baseline.storage.quota_bytes, 9007199254740993n),
    charged_bytes: add(baseline.storage.charged_bytes, 9007199254740989n),
  });
  assert.deepEqual(data.services, {
    core_api: "reachable",
    database: "reachable",
  });
  assert.deepEqual(data.security, {
    invitation_mismatches_30d: add(
      baseline.security.invitation_mismatches_30d,
      1,
    ),
  });
  assert.deepEqual(data.recovery, {
    backup: {
      ...baseline.recovery.backup,
      failed: add(baseline.recovery.backup.failed, 1),
      unreported: add(baseline.recovery.backup.unreported, 1),
    },
    restore_preflight: {
      ...baseline.recovery.restore_preflight,
      passed: add(baseline.recovery.restore_preflight.passed, 1),
      unreported: add(baseline.recovery.restore_preflight.unreported, 1),
    },
  });
  assert.ok(Date.now() - Date.parse(data.as_of) < 30_000);
  const projection = JSON.stringify(data);
  for (const hidden of [
    storageWorkspace,
    foreignWorkspace.id,
    privateName,
    member.id,
    "private-recipient@example.invalid",
  ])
    assert.ok(!projection.includes(hidden));
  assert.equal(
    (await api(`workspaces/${foreignWorkspace.id}/overview`, owner)).status,
    403,
  );
  assert.equal((await api("platform/recovery", owner)).status, 403);
  await migration.query("DELETE FROM sessions WHERE digest=$1", [owner.digest]);
  assert.equal((await api(endpoint, owner)).status, 401);
});
