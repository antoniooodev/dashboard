import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import pg from "pg";
import { startLocalDatabase } from "../scripts/local-database.mjs";

test("OWN-02, AUTH-08, and AC-04 · platform role changes preserve local capability boundaries", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "forma-workspace-roles-"));
  const origin = "http://127.0.0.1:25963";
  let cluster, service, db, blocker, runtime;
  t.after(async () => {
    if (service?.exitCode === null && service.signalCode === null) {
      const stopped = once(service, "exit");
      service.kill();
      await stopped;
    }
    await Promise.all([db?.end(), blocker?.end(), runtime?.end()]);
    await cluster?.stop();
    await rm(directory, { recursive: true, force: true });
  });
  cluster = await startLocalDatabase(directory, 25962);
  const keys = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const connectionString = new URL(cluster.url);
  connectionString.username = "local_owner";
  connectionString.password = keys.admin;
  db = new pg.Client({ connectionString: connectionString.href });
  blocker = new pg.Client({ connectionString: connectionString.href });
  runtime = new pg.Client({ connectionString: cluster.url });
  await Promise.all([db.connect(), blocker.connect(), runtime.connect()]);
  service = spawn(process.execPath, ["apps/api/dist/main.js"], {
    env: {
      ...process.env,
      DATABASE_URL: cluster.url,
      API_PORT: "25963",
      PUBLIC_ORIGIN: origin,
      DASHBOARD_LOCAL: "1",
      NODE_ENV: "test",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });

  const api = (path, actor, method = "GET", body, key) =>
    fetch(origin + "/api/v1/" + path, {
      method,
      headers: {
        Origin: origin,
        Cookie: actor?.cookie ?? "",
        "Content-Type": "application/json",
        ...(key && { "Idempotency-Key": key }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  async function expect(request, status = 200) {
    const response = await request;
    const body = await response.json();
    assert.equal(response.status, status, JSON.stringify(body));
    return body;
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
    } = await db.query("SELECT user_id FROM sessions WHERE digest=$1", [
      digest,
    ]);
    const { workspaces } = await expect(api("me", { cookie }));
    return { id, cookie, digest, workspaces };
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

  const owner = await signIn();
  const localAdmin = await signIn();
  const subject = await signIn();
  const workspace = localAdmin.workspaces.find(
    ({ name }) => name === "Studio Atlas",
  ).id;
  const alternate = localAdmin.workspaces.find(
    ({ name }) => name === "Laboratorio",
  ).id;
  const rolePath = (scope = workspace, id = subject.id) =>
    `platform/workspace-roles/${scope}/${id}`;
  const read = (actor = owner, scope, id) => api(rolePath(scope, id), actor);
  const change = (
    role,
    revision,
    key = randomUUID(),
    scope = workspace,
    target = subject.id,
    actor = owner,
  ) => api(rolePath(scope, target), actor, "PUT", { role, revision }, key);
  const directoryPath = `workspaces/${workspace}/admin/members`;
  const statusPath = `${directoryPath}/${subject.id}/status`;
  await db.query("SELECT bootstrap_platform_owner($1)", [owner.id]);
  await db.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$3),($2,$3)",
    [workspace, alternate, subject.id],
  );
  await db.query(
    "INSERT INTO workspace_admin_roles(workspace_id,user_id) VALUES($1,$2)",
    [alternate, subject.id],
  );
  await db.query(
    `INSERT INTO workspace_membership_lifecycle_grants(workspace_id,operator_id,member_id)
     VALUES($1,$2,$3)`,
    [workspace, localAdmin.id, subject.id],
  );

  await expect(read(null), 401);
  await expect(read(localAdmin), 403);
  await expect(
    change("admin", 0, randomUUID(), workspace, subject.id, localAdmin),
    403,
  );
  const ownerWorkspace = owner.workspaces.find(
    ({ name }) => name === "Studio Atlas",
  ).id;
  await expect(read(owner, ownerWorkspace, owner.id), 403);
  await expect(change("admin", 0, randomUUID(), ownerWorkspace, owner.id), 403);
  await expect(read(owner, workspace, randomUUID()), 404);
  await expect(read(owner, ownerWorkspace), 404);
  await expect(read(owner, "not-an-id"), 400);
  await expect(change("owner", 0), 400);
  await expect(change("admin", -1), 400);
  await expect(change("admin", 0, null), 400);
  assert.deepEqual(await expect(read()), { role: "user", revision: 0 });
  assert.deepEqual(await expect(read(owner, alternate)), {
    role: "admin",
    revision: 0,
  });
  await expect(change("user", 0), 409);

  await db.query("UPDATE sessions SET membership_mfa=false WHERE digest=$1", [
    owner.digest,
  ]);
  await expect(read(), 428);
  await expect(change("admin", 0), 428);
  await db.query(
    `UPDATE sessions SET membership_mfa=true,authenticated_at=now()-interval '10 minutes'+interval '1 second'
     WHERE digest=$1`,
    [owner.digest],
  );
  await blocker.query("BEGIN");
  let expiredChange;
  try {
    await blocker.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text,5321))",
      [workspace],
    );
    expiredChange = change("admin", 0);
    for (let attempt = 0; attempt < 50; attempt++) {
      const { rowCount } = await db.query(
        `SELECT FROM pg_stat_activity WHERE wait_event='advisory' AND query LIKE 'SELECT * FROM change_workspace_admin_role%'`,
      );
      if (rowCount) break;
      if (attempt === 49)
        assert.fail("The role change did not wait for the workspace lock");
      await wait(10);
    }
    await wait(1050);
  } finally {
    await blocker.query("ROLLBACK");
  }
  await expect(expiredChange, 428);
  await db.query("UPDATE sessions SET authenticated_at=now() WHERE digest=$1", [
    owner.digest,
  ]);

  const request = randomUUID();
  const promoted = await Promise.all([
    expect(change("admin", 0, request)),
    expect(change("admin", 0, request)),
  ]);
  assert.deepEqual(promoted, [
    { role: "admin", revision: 1 },
    { role: "admin", revision: 1 },
  ]);
  await expect(change("admin", 0, request, alternate), 409);
  await expect(change("user", 0), 409);
  assert.deepEqual(await expect(read()), { role: "admin", revision: 1 });
  await expect(api(directoryPath, owner), 403);
  await expect(api(directoryPath, subject), 403);
  await expect(
    api(statusPath, localAdmin, "PUT", { status: "suspended", revision: 1 }),
    403,
  );
  const memberRow = async () =>
    (await expect(api(directoryPath, localAdmin))).members.find(
      ({ id }) => id === subject.id,
    );
  assert.equal((await memberRow()).role, "admin");

  assert.deepEqual(await expect(change("user", 1)), {
    role: "user",
    revision: 2,
  });
  assert.equal((await memberRow()).role, "user");
  assert.deepEqual(await expect(read(owner, alternate)), {
    role: "admin",
    revision: 0,
  });
  assert.deepEqual(await expect(change("admin", 0, request)), {
    role: "admin",
    revision: 1,
  });
  assert.deepEqual(await expect(read()), { role: "user", revision: 2 });
  await expect(
    api(statusPath, localAdmin, "PUT", { status: "suspended", revision: 1 }),
  );
  await expect(read(), 404);
  await expect(change("admin", 0, request), 404);
  await db.query("UPDATE workspaces SET active=false WHERE id=$1", [alternate]);
  await expect(read(owner, alternate), 404);
  await expect(change("user", 0, randomUUID(), alternate), 404);

  const { rows } = await db.query(
    `SELECT workspace_id,account_id,actor_id,revision,previous_role,role
     FROM workspace_admin_role_events ORDER BY revision`,
  );
  assert.deepEqual(rows, [
    {
      workspace_id: workspace,
      account_id: subject.id,
      actor_id: owner.id,
      revision: 1,
      previous_role: "user",
      role: "admin",
    },
    {
      workspace_id: workspace,
      account_id: subject.id,
      actor_id: owner.id,
      revision: 2,
      previous_role: "admin",
      role: "user",
    },
  ]);
  await assert.rejects(
    runtime.query("SELECT * FROM workspace_admin_role_events"),
    { code: "42501" },
  );
  await assert.rejects(
    runtime.query("DELETE FROM workspace_admin_role_events"),
    { code: "42501" },
  );
});
