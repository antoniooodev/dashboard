import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";
import pg from "pg";
import { startLocalDatabase } from "../scripts/local-database.mjs";

test("ADM-05/06 and WS-05 · delegated quota changes share reservation locks and record a single audit entry per revision", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "forma-storage-quota-"));
  const origin = "http://127.0.0.1:25581";
  let child, worker, cluster, owner, reservation;
  t.after(async () => {
    if (child?.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    if (worker?.exitCode === null && worker.signalCode === null) {
      const exited = once(worker, "exit");
      worker.kill();
      await exited;
    }
    await Promise.all([owner?.end(), reservation?.end()]);
    await cluster?.stop();
    await rm(directory, { recursive: true, force: true });
  });
  cluster = await startLocalDatabase(directory, 25580);
  const credentials = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const database = new URL(cluster.url);
  database.username = "local_owner";
  database.password = credentials.admin;
  owner = new pg.Client({ connectionString: database.href });
  reservation = new pg.Client({ connectionString: cluster.url });
  await Promise.all([owner.connect(), reservation.connect()]);
  child = spawn(process.execPath, ["apps/api/dist/main.js"], {
    env: {
      ...process.env,
      DATABASE_URL: cluster.url,
      NODE_ENV: "test",
      DASHBOARD_LOCAL: "1",
      API_PORT: "25581",
      PUBLIC_ORIGIN: origin,
      // This test covers quota decisions before object-store and scanner I/O.
      S3_ENDPOINT: "http://127.0.0.1:1",
      S3_BUCKET: "quota-test",
      S3_ACCESS_KEY_ID: "synthetic",
      S3_SECRET_ACCESS_KEY: "synthetic",
      CLAMAV_HOST: "127.0.0.1",
      CLAMAV_PORT: "1",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  async function api(path, cookie = "", method = "GET", body) {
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
    const response = await api("auth/local", "", "POST");
    assert.equal(response.status, 201);
    const cookie = response.headers.get("set-cookie").split(";")[0];
    const digest = createHash("sha256")
      .update(cookie.split("=")[1])
      .digest("hex");
    const { workspaces } = await (await api("me", cookie)).json();
    const {
      rows: [session],
    } = await owner.query("SELECT user_id FROM sessions WHERE digest=$1", [
      digest,
    ]);
    return { cookie, digest, id: session.user_id, workspace: workspaces[0].id };
  }

  const admin = await signIn(),
    peer = await signIn();
  const workspace = admin.workspace;
  const prefix = "workspaces/" + workspace + "/storage";
  const path = prefix + "/quota";
  const put = (quota_bytes, revision, actor = admin) =>
    api(path, actor.cookie, "PUT", { quota_bytes, revision });
  const get = () => api(path, admin.cookie);

  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [workspace, peer.id],
  );
  await owner.query("INSERT INTO workspace_storage_managers VALUES($1,$2)", [
    workspace,
    peer.id,
  ]);
  assert.equal((await api(path)).status, 401);
  assert.equal((await api(path, peer.cookie)).status, 403);
  assert.equal((await put("5", 0, peer)).status, 403);
  assert.equal(
    (await api("workspaces/" + peer.workspace + "/storage/quota", admin.cookie))
      .status,
    403,
  );
  assert.equal((await api(prefix + "/usage", peer.cookie)).status, 200);
  assert.equal(
    (await (await api(prefix + "/folders", peer.cookie)).json()).canManageQuota,
    false,
  );
  assert.equal(
    (await (await api(prefix + "/folders", admin.cookie)).json())
      .canManageQuota,
    true,
  );

  assert.deepEqual(await (await get()).json(), {
    quota_bytes: "104857600",
    used_bytes: "0",
    max_quota_bytes: "268435456",
    revision: 0,
  });
  for (const value of [0, "0", "01", "5.5", "-1", "9223372036854775808"]) {
    assert.equal((await put(value, 0)).status, 400);
  }
  assert.equal((await put("268435457", 0)).status, 422);
  assert.equal(
    (
      await api(path, admin.cookie, "PUT", {
        quota_bytes: "15",
        revision: 0,
        deletion_hold: false,
      })
    ).status,
    400,
  );

  await owner.query(
    "UPDATE sessions SET membership_mfa=false WHERE digest=$1",
    [admin.digest],
  );
  assert.equal((await get()).status, 428);
  assert.equal((await put("50", 0)).status, 428);
  await owner.query(
    "UPDATE sessions SET membership_mfa=true,authenticated_at=now()-interval '11 minutes' WHERE digest=$1",
    [admin.digest],
  );
  assert.equal((await get()).status, 428);
  assert.equal((await put("50", 0)).status, 428);
  await owner.query(
    "UPDATE sessions SET authenticated_at=now() WHERE digest=$1",
    [admin.digest],
  );
  await owner.query(
    `UPDATE workspace_storage_policies SET retention_days=87,deletion_hold=true,pending_retention_hours=24
     WHERE workspace_id=$1`,
    [workspace],
  );
  const folder = randomUUID();
  const created = await api(
    prefix + "/folders/" + folder,
    admin.cookie,
    "PUT",
    {
      name: "Synthetic quota fixture",
      scope: "personal",
      access_mode: "read",
      revision: 0,
    },
  );
  assert.equal(created.status, 200);
  await owner.query(
    `INSERT INTO note_attachments(workspace_id,folder_id,owner_id,id,object_id,filename,size_bytes,digest,ready,trashed_at)
     VALUES($1,$2,$3,gen_random_uuid(),gen_random_uuid(),'active.txt',11,'fixture',true,NULL),
           ($1,$2,$3,gen_random_uuid(),gen_random_uuid(),'trash.txt',19,'fixture',true,now())`,
    [workspace, folder, admin.id],
  );
  // Hold the same shared workspace and reservation locks as a normal upload transaction.
  await reservation.query("BEGIN");
  try {
    await reservation.query(
      `SELECT pg_advisory_xact_lock_shared(hashtextextended($1::uuid::text,5321)),
        pg_advisory_xact_lock(hashtextextended($1::uuid::text,6842)),
        set_config('app.workspace_id',$1::text,true),set_config('app.user_id',$2,true)`,
      [workspace, admin.id],
    );
    await reservation.query(
      `INSERT INTO note_attachments(workspace_id,folder_id,owner_id,id,object_id,filename,size_bytes,digest)
       VALUES($1,$2,$3,gen_random_uuid(),gen_random_uuid(),'pending.txt',17,'fixture')`,
      [workspace, folder, admin.id],
    );
    const competing = put("46", 0);
    let waiting = false;
    for (let i = 0; i < 100 && !waiting; i++) {
      const {
        rows: [backend],
      } = await owner.query(
        `SELECT EXISTS(SELECT FROM pg_stat_activity
          WHERE wait_event_type='Lock' AND wait_event='advisory'
            AND $1=ANY(pg_blocking_pids(pid))) AS waiting`,
        [reservation.processID],
      );
      waiting = backend.waiting;
      if (!waiting) await wait(10);
    }
    assert.equal(
      waiting,
      true,
      "quota write should wait for the upload reservation",
    );
    await reservation.query("COMMIT");
    assert.equal((await competing).status, 422);
  } catch (error) {
    await reservation.query("ROLLBACK");
    throw error;
  }

  const writes = await Promise.all([put("47", 0), put("47", 0)]);
  for (const response of writes) {
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      quota_bytes: "47",
      used_bytes: "47",
      max_quota_bytes: "268435456",
      revision: 1,
    });
  }
  assert.equal((await put("60", 0)).status, 409);
  assert.equal(
    (
      await api(
        prefix + "/folders/" + folder + "/files/" + randomUUID(),
        admin.cookie,
        "PUT",
        {
          filename: "at-limit.txt",
          data: Buffer.from("a").toString("base64"),
        },
      )
    ).status,
    413,
  );
  const races = await Promise.all([put("48", 1), put("49", 1)]);
  assert.deepEqual(races.map(({ status }) => status).sort(), [200, 409]);
  const current = await (await get()).json();
  assert.equal(current.revision, 2);
  assert.equal(
    (await (await api(prefix + "/usage", admin.cookie)).json()).quota_bytes,
    current.quota_bytes,
  );
  const {
    rows: [policy],
  } = await owner.query(
    "SELECT deletion_hold,retention_days,pending_retention_hours FROM workspace_storage_policies WHERE workspace_id=$1",
    [workspace],
  );
  assert.deepEqual(policy, {
    deletion_hold: true,
    retention_days: 87,
    pending_retention_hours: 24,
  });
  const { rows: events } = await owner.query(
    `SELECT actor_id,previous_quota_bytes,quota_bytes,revision
     FROM workspace_storage_quota_events WHERE workspace_id=$1 ORDER BY revision`,
    [workspace],
  );
  assert.deepEqual(events, [
    {
      actor_id: admin.id,
      previous_quota_bytes: "104857600",
      quota_bytes: "47",
      revision: 1,
    },
    {
      actor_id: admin.id,
      previous_quota_bytes: "47",
      quota_bytes: current.quota_bytes,
      revision: 2,
    },
  ]);
  await assert.rejects(
    reservation.query("SELECT * FROM workspace_storage_quota_events"),
    { code: "42501" },
  );
  await assert.rejects(
    reservation.query("UPDATE workspace_storage_policies SET quota_bytes=500"),
    { code: "42501" },
  );

  await owner.query(
    "DELETE FROM workspace_modules WHERE workspace_id=$1 AND module='storage'",
    [workspace],
  );
  assert.equal((await get()).status, 403);
  await owner.query("INSERT INTO workspace_modules VALUES($1,'storage')", [
    workspace,
  ]);
  await owner.query(
    "UPDATE workspace_storage_quota_delegations SET expires_at=now() WHERE workspace_id=$1",
    [workspace],
  );
  assert.equal((await get()).status, 403);
  assert.equal((await put("50", 2)).status, 403);

  await owner.query(
    "UPDATE workspace_storage_quota_delegations SET expires_at=NULL WHERE workspace_id=$1",
    [workspace],
  );
  const workerPassword = randomUUID().replaceAll("-", "");
  const workerDatabase = new URL(cluster.url);
  workerDatabase.username = "test_storage_worker";
  workerDatabase.password = workerPassword;
  await owner.query(`CREATE ROLE test_storage_worker LOGIN PASSWORD '${workerPassword}';
    GRANT EXECUTE ON FUNCTION next_storage_maintenance_workspace(uuid),check_storage_quota_level(uuid),
      reserve_retained_file(uuid),lock_retained_object(uuid,uuid),finish_retained_object(uuid,uuid)
    TO test_storage_worker`);
  await owner.query(
    "INSERT INTO storage_retention_delegations VALUES($1,'test_storage_worker')",
    [workspace],
  );
  const deletions = [];
  const objects = createServer((request, response) => {
    request.resume();
    deletions.push([
      request.method,
      new URL(request.url, "http://127.0.0.1").pathname,
    ]);
    response.writeHead(deletions.length === 1 ? 403 : 204);
    response.end();
  });
  objects.listen(0, "127.0.0.1");
  await once(objects, "listening");
  t.after(() => new Promise((resolve) => objects.close(resolve)));
  worker = spawn(process.execPath, ["services/storage/worker.mjs"], {
    env: {
      ...process.env,
      STORAGE_WORKER_DATABASE_URL: workerDatabase.href,
      STORAGE_WORKER_HEALTH_PORT: "25582",
      STORAGE_WORKER_INTERVAL_MS: "1000",
      S3_ENDPOINT: "http://127.0.0.1:" + objects.address().port,
      S3_BUCKET: "quota-test",
      S3_ACCESS_KEY_ID: "synthetic",
      S3_SECRET_ACCESS_KEY: "synthetic",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  const noticesPath = "me/notifications?source=storage&workspace=" + workspace;
  let notices;
  for (let attempt = 0; attempt < 50; attempt++) {
    notices = (await (await api(noticesPath, admin.cookie)).json()).items;
    if (notices?.length) break;
    await wait(100);
  }
  assert.deepEqual(
    notices.map(({ kind, is_read }) => [kind, is_read]),
    [["storage_warning", false]],
  );
  assert.deepEqual(
    (await (await api(noticesPath, peer.cookie)).json()).items,
    [],
  );
  const acknowledge =
    "me/notifications/storage/" +
    notices[0].id +
    "/read?workspace=" +
    workspace;
  assert.equal((await api(acknowledge, peer.cookie, "PUT")).status, 404);
  assert.equal((await api(acknowledge, admin.cookie, "PUT")).status, 204);
  assert.equal((await api(acknowledge, admin.cookie, "PUT")).status, 204);
  assert.equal(
    (await (await api(noticesPath, admin.cookie)).json()).items[0].is_read,
    true,
  );
  assert.equal(
    (await fetch("http://127.0.0.1:25582/internal/health/ready")).status,
    200,
  );
  assert.equal((await put("47", 2)).status, 200);
  for (let attempt = 0; attempt < 40; attempt++) {
    notices = (await (await api(noticesPath, admin.cookie)).json()).items;
    if (notices.length === 2) break;
    await wait(100);
  }
  assert.deepEqual(
    notices.map(({ kind, is_read }) => [kind, is_read]),
    [
      ["storage_full", false],
      ["storage_warning", true],
    ],
  );
  await owner.query(
    "UPDATE workspace_storage_quota_delegations SET expires_at=now() WHERE workspace_id=$1",
    [workspace],
  );
  assert.deepEqual(
    (await (await api(noticesPath, admin.cookie)).json()).items,
    [],
  );
  assert.equal((await api(acknowledge, admin.cookie, "PUT")).status, 404);
  const agedFile = randomUUID();
  const agedObject = randomUUID();
  await owner.query(
    `INSERT INTO note_attachments(workspace_id,folder_id,owner_id,id,object_id,filename,size_bytes,digest,reserved_at)
     VALUES($1,$2,$3,$4,$5,'abandoned.txt',1,'fixture',now()-interval '2 days')`,
    [workspace, folder, admin.id, agedFile, agedObject],
  );
  await wait(1_100);
  assert.deepEqual(
    deletions,
    [],
    "the workspace deletion hold also applies to the scheduled worker",
  );
  await owner.query(
    "UPDATE workspace_storage_policies SET deletion_hold=false WHERE workspace_id=$1",
    [workspace],
  );
  let retained;
  for (let attempt = 0; attempt < 75; attempt++) {
    retained = await owner.query(
      "SELECT worker,bytes_removed FROM storage_retention_events WHERE workspace_id=$1 AND file_id=$2",
      [workspace, agedFile],
    );
    if (retained.rowCount) break;
    await wait(100);
  }
  const expectedRemoval = [
    "DELETE",
    `/quota-test/${workspace}/folders/${folder}/${agedObject}`,
  ];
  assert.deepEqual(deletions, [expectedRemoval, expectedRemoval]);
  assert.deepEqual(retained.rows, [
    { worker: "test_storage_worker", bytes_removed: 1 },
  ]);
});
