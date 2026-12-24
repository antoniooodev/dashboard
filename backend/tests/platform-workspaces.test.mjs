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

test("WS-01, OWN-01 and AUTH-08 · scoped workspace lifecycle preserves independent memberships", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "forma-workspace-lifecycle-"));
  const origin = "http://127.0.0.1:25941";
  const platform = "platform/workspaces";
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
  cluster = await startLocalDatabase(directory, 25940);
  const keys = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const owners = new URL(cluster.url);
  owners.username = "local_owner";
  owners.password = keys.admin;
  owner = new pg.Client({ connectionString: owners.href });
  runtime = new pg.Client({ connectionString: cluster.url });
  await Promise.all([owner.connect(), runtime.connect()]);
  child = spawn(process.execPath, ["dist/main.js"], {
    env: {
      ...process.env,
      DATABASE_URL: cluster.url,
      API_PORT: "25941",
      PUBLIC_ORIGIN: origin,
      DASHBOARD_LOCAL: "1",
      NODE_ENV: "test",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  async function api(path, actor, method = "GET", body, key) {
    return fetch(origin + "/api/v1/" + path, {
      method,
      headers: {
        Origin: origin,
        Cookie: actor?.cookie ?? "",
        "Content-Type": "application/json",
        ...(key && { "Idempotency-Key": key }),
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
  for (let i = 0; i < 100; i++) {
    if (
      await api("auth/mode").then(
        (res) => res.ok,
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
    } = await owner.query("SELECT user_id FROM sessions WHERE digest=$1", [
      digest,
    ]);
    const { workspaces } = await result(api("me", { cookie }));
    return { id, cookie, digest, workspaces };
  }

  const operator = await signIn();
  const member = await signIn();
  const reader = await signIn();
  const [target, alternate] = member.workspaces;
  const entry = "workspaces/" + target.id;
  const note = await result(
    api(entry + "/notes", member, "POST", {
      title: "Private workspace lifecycle note",
      content: "Synthetic content",
    }),
    201,
  );
  const privatePath = entry + "/notes/" + note.id;
  const list = (actor, after) =>
    api(platform + (after ? "?after=" + after : ""), actor);
  const change = (actor, workspace, state, revision, name = target.name) =>
    api(platform + "/" + workspace, actor, "PUT", { name, state, revision });
  const create = (actor, key, name = "Synthetic draft") =>
    api(platform, actor, "POST", { name }, key);
  assert.equal((await list()).status, 401);
  assert.equal((await list(member)).status, 403);
  assert.equal((await create(member, randomUUID())).status, 403);
  assert.equal((await change(member, target.id, "suspended", 1)).status, 403);
  await owner.query(
    "INSERT INTO platform_workspace_operators(workspace_id,operator_id,expires_at) VALUES($1,$2,now()+interval '1 hour'),($3,$4,now()-interval '1 hour')",
    [target.id, operator.id, alternate.id, operator.id],
  );
  await owner.query(
    "INSERT INTO platform_workspace_operators(workspace_id,operator_id,expires_at) VALUES($1,$2,now()+interval '1 hour')",
    [alternate.id, reader.id],
  );
  const page = await result(list(operator));
  assert.equal(
    (await result(api("me", operator))).can_manage_platform_workspaces,
    true,
  );
  assert.equal(
    (await result(api("me", member))).can_manage_platform_workspaces,
    undefined,
  );
  assert.deepEqual(page, {
    items: [
      {
        id: target.id,
        name: target.name,
        state: "active",
        revision: 1,
        holding: null,
      },
    ],
    next: null,
    can_create: false,
  });
  assert.deepEqual(
    (await result(list(reader))).items.map(({ id }) => id),
    [alternate.id],
  );
  assert.deepEqual((await result(list(operator, target.id))).items, []);
  assert.equal((await create(operator, randomUUID())).status, 403);
  assert.equal(
    (await change(operator, alternate.id, "archived", 1)).status,
    403,
  );
  assert.equal((await api(privatePath, operator)).status, 403);

  await owner.query(
    "UPDATE sessions SET membership_mfa=false WHERE digest=$1",
    [operator.digest],
  );
  assert.equal((await list(operator)).status, 428);
  assert.equal((await change(operator, target.id, "suspended", 1)).status, 428);
  await owner.query(
    "UPDATE sessions SET membership_mfa=true,authenticated_at=now()-interval '11 minutes' WHERE digest=$1",
    [operator.digest],
  );
  assert.equal((await list(operator)).status, 428);
  await owner.query(
    "UPDATE sessions SET authenticated_at=now() WHERE digest=$1",
    [operator.digest],
  );

  const name = "Renamed lifecycle workspace";
  const rename = await result(change(operator, target.id, "active", 1, name));
  assert.deepEqual(rename, {
    id: target.id,
    name,
    state: "active",
    revision: 2,
  });
  const suspended = await result(
    change(operator, target.id, "suspended", 2, name),
  );
  assert.deepEqual(
    await result(change(operator, target.id, "suspended", 2, name)),
    suspended,
  );
  assert.equal(suspended.revision, 3);
  assert.equal((await api(privatePath, member)).status, 403);
  assert.equal((await api(entry + "/search?q=Synthetic", member)).status, 403);
  assert.equal(
    (await api("workspaces/" + alternate.id + "/overview", member)).status,
    200,
  );
  assert.deepEqual(
    (await result(api("me", member))).workspaces.map(({ id }) => id),
    [alternate.id],
  );
  assert.equal(
    (await change(operator, target.id, "active", 2, name)).status,
    409,
  );
  assert.equal(
    (await change(operator, target.id, "draft", 3, name)).status,
    422,
  );
  const archive = await result(
    change(operator, target.id, "archived", 3, name),
  );
  assert.equal(archive.revision, 4);
  const concurrent = await Promise.all([
    change(operator, target.id, "active", 4, name),
    change(operator, target.id, "archived", 4, "Concurrent rename"),
  ]);
  assert.deepEqual(concurrent.map(({ status }) => status).sort(), [200, 409]);
  const [current] = (await result(list(operator))).items;
  if (current.state === "archived")
    await result(change(operator, target.id, "active", current.revision, name));
  assert.equal(
    (await result(api(privatePath, member))).content,
    "Synthetic content",
  );
  assert.equal((await api(privatePath, operator)).status, 403);
  assert.equal((await result(api("me", member))).workspaces.length, 2);

  await owner.query(
    "INSERT INTO platform_workspace_provisioners(operator_id,expires_at) VALUES($1,now()+interval '20 minutes')",
    [operator.id],
  );
  assert.equal((await result(list(operator))).can_create, true);
  assert.equal((await create(operator)).status, 400);
  const key = randomUUID();
  const drafts = await Promise.all([
    result(create(operator, key), 201),
    result(create(operator, key), 201),
  ]);
  assert.deepEqual(drafts[0], drafts[1]);
  const created = drafts[0];
  assert.equal(created.state, "draft");
  assert.equal(created.revision, 1);
  assert.equal((await create(operator, key, "Key conflict")).status, 409);
  assert.equal(
    (await change(operator, created.id, "suspended", 1, created.name)).status,
    422,
  );
  const initial = await owner.query(
    `SELECT w.active,g.expires_at=p.expires_at AS bound,
       (SELECT count(*)::int FROM memberships m WHERE m.workspace_id=w.id) AS members,
       (SELECT count(*)::int FROM workspace_modules m WHERE m.workspace_id=w.id) AS modules
     FROM workspaces w JOIN platform_workspace_operators g ON g.workspace_id=w.id
       JOIN platform_workspace_provisioners p ON p.operator_id=g.operator_id WHERE w.id=$1`,
    [created.id],
  );
  assert.deepEqual(initial.rows, [
    { active: false, bound: true, members: 0, modules: 0 },
  ]);
  assert.equal(
    (await result(change(operator, created.id, "active", 1, created.name)))
      .state,
    "active",
  );
  assert.equal(
    (await api("workspaces/" + created.id + "/overview", operator)).status,
    403,
  );
  await owner.query(
    "DELETE FROM platform_workspace_operators WHERE workspace_id=$1 AND operator_id=$2",
    [created.id, operator.id],
  );
  assert.equal((await create(operator, key)).status, 403);
  assert.equal(
    (await change(operator, created.id, "archived", 2, created.name)).status,
    403,
  );
  const audit = await owner.query(
    "SELECT state,previous_state,revision FROM workspace_lifecycle_events WHERE workspace_id=$1 ORDER BY revision",
    [created.id],
  );
  assert.deepEqual(audit.rows, [
    { state: "draft", previous_state: null, revision: 1 },
    { state: "active", previous_state: "draft", revision: 2 },
  ]);
  await assert.rejects(
    runtime.query("SELECT * FROM platform_workspace_operators"),
    { code: "42501" },
  );
  await assert.rejects(
    runtime.query("DELETE FROM workspace_lifecycle_events"),
    { code: "42501" },
  );
  await assert.rejects(
    runtime.query("UPDATE workspaces SET lifecycle='active' WHERE id=$1", [
      target.id,
    ]),
    { code: "42501" },
  );

  await t.test(
    "WS-02 and OWN-01 · holding links need independently delegated workspace, source and destination",
    async (holdingTest) => {
      const holdings = "platform/holdings";
      const association = platform + "/" + target.id + "/holding";
      const listHoldings = (actor) => api(holdings, actor);
      const make = (name, key = randomUUID()) =>
        api(holdings, operator, "POST", { name }, key);
      const status = (holding, state, revision, name = holding.name) =>
        api(holdings + "/" + holding.id, operator, "PUT", {
          name,
          state,
          revision,
        });
      const link = (actor, holding_id, revision) =>
        api(association, actor, "PUT", { holding_id, revision });
      assert.equal((await listHoldings(operator)).status, 403);
      await owner.query(
        "INSERT INTO platform_holding_provisioners(operator_id,expires_at) VALUES($1,now()+interval '1 hour')",
        [operator.id],
      );
      assert.deepEqual(await result(listHoldings(operator)), {
        items: [],
        next: null,
        can_create: true,
      });
      assert.equal(
        (await result(api("me", operator))).can_manage_platform_holdings,
        true,
      );
      const receipt = randomUUID();
      const [left, replay] = await Promise.all([
        result(make("Holding Nord", receipt), 201),
        result(make("Holding Nord", receipt), 201),
      ]);
      assert.deepEqual(left, replay);
      const right = await result(make("Holding Sud"), 201);
      assert.deepEqual(await result(api(association, operator)), {
        holding: null,
        linked: false,
        revision: 0,
        can_change: true,
      });
      await result(link(operator, left.id, 0), 422);
      await result(link(operator, randomUUID(), 0), 403);
      await result(status(left, "active", 1));
      const [attached, retry] = await Promise.all([
        result(link(operator, left.id, 0)),
        result(link(operator, left.id, 0)),
      ]);
      assert.deepEqual(attached, retry);
      assert.deepEqual(attached, {
        holding: { id: left.id, name: left.name, state: "active" },
        linked: true,
        revision: 1,
        can_change: true,
      });
      await result(status(left, "suspended", 2));
      assert.equal(
        (await result(api(association, operator))).holding.state,
        "suspended",
      );
      await result(status(left, "archived", 3));
      assert.equal(
        (await result(api(privatePath, member))).content,
        "Synthetic content",
      );
      await result(api(privatePath, operator), 403);
      await result(status(left, "active", 4, "Holding Nord rinnovata"));
      await result(status(right, "active", 1));

      await owner.query(
        "INSERT INTO platform_workspace_operators(workspace_id,operator_id,expires_at) VALUES($1,$2,now()+interval '1 hour')",
        [target.id, member.id],
      );
      await owner.query(
        "INSERT INTO platform_holding_operators(holding_id,operator_id,expires_at) VALUES($1,$2,now()+interval '1 hour')",
        [left.id, reader.id],
      );
      assert.deepEqual(await result(api(association, member)), {
        holding: null,
        linked: true,
        revision: 1,
        can_change: false,
      });
      await result(link(member, right.id, 1), 403);
      await result(link(member, null, 1), 403);
      await result(link(reader, left.id, 1), 403);
      await owner.query(
        "UPDATE platform_holding_operators SET expires_at=now()-interval '1 minute' WHERE holding_id=$1 AND operator_id=$2",
        [right.id, operator.id],
      );
      await result(link(operator, right.id, 1), 403);
      await owner.query(
        "UPDATE platform_holding_operators SET expires_at=now()+interval '1 hour' WHERE holding_id=$1 AND operator_id=$2",
        [right.id, operator.id],
      );
      await result(link(operator, right.id, 0), 409);
      const moved = await result(link(operator, right.id, 1));
      assert.equal(moved.holding.id, right.id);
      assert.equal(moved.revision, 2);
      await owner.query(
        "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE digest=$1",
        [operator.digest],
      );
      await result(api(association, operator), 428);
      await result(link(operator, null, 2), 428);
      await owner.query(
        "UPDATE sessions SET authenticated_at=now() WHERE digest=$1",
        [operator.digest],
      );
      assert.deepEqual(await result(link(operator, null, 2)), {
        holding: null,
        linked: false,
        revision: 3,
        can_change: true,
      });
      const trail = await owner.query(
        "SELECT previous_holding_id,holding_id,revision FROM workspace_holding_events WHERE workspace_id=$1 ORDER BY revision",
        [target.id],
      );
      assert.deepEqual(trail.rows, [
        { previous_holding_id: null, holding_id: left.id, revision: 1 },
        { previous_holding_id: left.id, holding_id: right.id, revision: 2 },
        { previous_holding_id: right.id, holding_id: null, revision: 3 },
      ]);
      await assert.rejects(runtime.query("SELECT * FROM holdings"), {
        code: "42501",
      });
      await assert.rejects(
        runtime.query("DELETE FROM workspace_holding_events"),
        { code: "42501" },
      );

      await holdingTest.test(
        "OWN-05 and SEC-07 · platform audit requires scoped read authority and checks each holding independently",
        async () => {
          const auditReader = await signIn();
          const scopeList = "platform/audit";
          const selectedAudit = platform + "/" + target.id + "/audit";
          const alternateAudit = platform + "/" + alternate.id + "/audit";
          const leftAudit = holdings + "/" + left.id + "/audit";
          const rightAudit = holdings + "/" + right.id + "/audit";
          const after = (path, cursor) =>
            path + "?after=" + encodeURIComponent(cursor);
          await result(api(scopeList), 401);
          await result(api(scopeList, operator), 403);
          await result(api(selectedAudit, operator), 403);
          await result(api(leftAudit, operator), 403);
          assert.equal(
            (await result(api("me", auditReader))).can_read_platform_audit,
            undefined,
          );
          await owner.query(
            `INSERT INTO platform_workspace_audit_readers(workspace_id,reader_id,expires_at)
             VALUES ($1,$3,now()+interval '1 hour'),($2,$3,now()-interval '1 hour')`,
            [target.id, alternate.id, auditReader.id],
          );
          await owner.query(
            `INSERT INTO platform_holding_operators(holding_id,operator_id,expires_at)
             VALUES ($1,$2,now()+interval '1 hour')`,
            [left.id, auditReader.id],
          );
          const who = await result(api("me", auditReader));
          assert.equal(who.can_read_platform_audit, true);
          assert.equal(who.can_manage_platform_workspaces, undefined);
          await result(list(auditReader), 403);
          await result(change(auditReader, target.id, "suspended", 1), 403);
          await result(api(privatePath, auditReader), 403);
          await result(api(alternateAudit, auditReader), 403);
          await result(api(leftAudit, auditReader), 403);
          assert.deepEqual(
            (await result(api(scopeList, auditReader))).items.map(
              ({ kind, id }) => [kind, id],
            ),
            [["workspace", target.id]],
          );

          const linkFields = (page) =>
            page.items
              .filter(({ kind }) => kind === "association")
              .map(({ action, previous_holding_id, holding_id }) => [
                action,
                previous_holding_id,
                holding_id,
              ]);
          const workspaceAudit = await result(api(selectedAudit, auditReader));
          assert.deepEqual(linkFields(workspaceAudit), [
            ["detached", null, null],
            ["moved", null, null],
            ["attached", null, null],
          ]);
          assert.ok(
            workspaceAudit.items.some(
              ({ kind, previous_state, state }) =>
                kind === "lifecycle" &&
                previous_state === "active" &&
                state === "suspended",
            ),
          );
          assert.ok(
            workspaceAudit.items.every(
              ({ actor_id, occurred_at }) =>
                actor_id === operator.id &&
                new Date(occurred_at).toISOString() === occurred_at,
            ),
          );
          await owner.query(
            `INSERT INTO platform_holding_audit_readers(holding_id,reader_id,expires_at)
             VALUES ($1,$3,now()+interval '1 hour'),($2,$3,now()-interval '1 hour')`,
            [left.id, right.id, auditReader.id],
          );
          assert.deepEqual(
            (await result(api(scopeList, auditReader))).items.map(
              ({ kind, id }) => [kind, id],
            ),
            [
              ["holding", left.id],
              ["workspace", target.id],
            ],
          );
          assert.deepEqual(
            linkFields(await result(api(selectedAudit, auditReader))),
            [
              ["detached", null, null],
              ["moved", left.id, null],
              ["attached", null, left.id],
            ],
          );
          const holdingAudit = await result(api(leftAudit, auditReader));
          assert.equal(holdingAudit.items.length, 5);
          assert.ok(
            holdingAudit.items.every((item) => item.kind === "lifecycle"),
          );
          assert.equal(holdingAudit.items[0].name, "Holding Nord rinnovata");
          assert.equal(holdingAudit.items.at(-1).previous_state, null);
          await result(api(rightAudit, auditReader), 403);

          await owner.query(
            `UPDATE sessions SET authenticated_at=now()-interval '11 minutes'
             WHERE digest=$1`,
            [auditReader.digest],
          );
          await result(api(scopeList, auditReader), 428);
          await result(api(selectedAudit, auditReader), 428);
          await result(api(leftAudit, auditReader), 428);
          await owner.query(
            "UPDATE sessions SET authenticated_at=now() WHERE digest=$1",
            [auditReader.digest],
          );

          // All synthetic events share a timestamp, exercising the secondary cursor keys.
          await owner.query(
            `INSERT INTO workspace_lifecycle_events(workspace_id,revision,actor_id,name,state,occurred_at)
             SELECT $1,revision,$2,'Synthetic audit fixture','active',now()-interval '1 day'
             FROM generate_series(100,154) revision`,
            [target.id, operator.id],
          );
          const first = await result(api(selectedAudit, auditReader));
          assert.equal(first.items.length, 50);
          assert.ok(first.next);
          const second = await result(
            api(after(selectedAudit, first.next), auditReader),
          );
          assert.equal(second.next, null);
          const all = [...first.items, ...second.items];
          assert.equal(all.length, workspaceAudit.items.length + 55);
          assert.deepEqual(
            all.slice(-55).map(({ revision }) => revision),
            Array.from({ length: 55 }, (_, index) => 154 - index),
          );
          await result(api(after(leftAudit, first.next), auditReader), 400);
          await result(api(after(selectedAudit, "invalid"), auditReader), 400);

          await owner.query(
            "DELETE FROM platform_holding_audit_readers WHERE holding_id=$1 AND reader_id=$2",
            [left.id, auditReader.id],
          );
          await result(api(leftAudit, auditReader), 403);
          assert.deepEqual(
            linkFields(await result(api(selectedAudit, auditReader))),
            linkFields(workspaceAudit),
          );
          await owner.query(
            "DELETE FROM platform_workspace_audit_readers WHERE workspace_id=$1 AND reader_id=$2",
            [target.id, auditReader.id],
          );
          await result(api(after(selectedAudit, first.next), auditReader), 403);
          await result(api(scopeList, auditReader), 403);
          assert.equal(
            (await result(api("me", auditReader))).can_read_platform_audit,
            undefined,
          );
          await assert.rejects(
            runtime.query("SELECT * FROM platform_workspace_audit_readers"),
            { code: "42501" },
          );
          await assert.rejects(
            runtime.query(
              "INSERT INTO platform_holding_audit_readers DEFAULT VALUES",
            ),
            { code: "42501" },
          );
        },
      );
    },
  );

  await t.test(
    "OWN-05, SEC-09 and NFR-05 · recovery status separates scope, read authority and reporting",
    async (recoveryTest) => {
      const path = "platform/recovery";
      const recoveryReader = await signIn();
      const reporterPassword = randomBytes(32).toString("hex");
      await owner.query(
        "CREATE ROLE recovery_reporter_fixture LOGIN PASSWORD '" +
          reporterPassword +
          "' IN ROLE dashboard_recovery_reporter",
      );
      const reporterUrl = new URL(cluster.url);
      reporterUrl.username = "recovery_reporter_fixture";
      reporterUrl.password = reporterPassword;
      const reporter = new pg.Client({ connectionString: reporterUrl.href });
      const peerClient = new pg.Client({ connectionString: reporterUrl.href });
      recoveryTest.after(() => Promise.all([reporter.end(), peerClient.end()]));
      await Promise.all([reporter.connect(), peerClient.connect()]);
      const record =
        "SELECT record_platform_recovery_event($1,$2,$3,$4,$5,$6,$7) AS id";
      const backupPoint = "2026-01-01T10:00:00.000Z";
      const passedBackup = [
        target.id,
        randomUUID(),
        "backup_finished",
        "passed",
        "2026-01-01T10:15:00.000Z",
        backupPoint,
        null,
      ];

      await result(api(path), 401);
      await result(api(path, operator), 403);
      await result(api(path, member), 403);
      assert.equal(
        (await result(api("me", recoveryReader))).can_read_platform_recovery,
        undefined,
      );
      await assert.rejects(reporter.query(record, passedBackup), {
        code: "42501",
      });
      await assert.rejects(runtime.query(record, passedBackup), {
        code: "42501",
      });
      await owner.query(
        `INSERT INTO platform_recovery_readers(workspace_id,reader_id,expires_at)
         VALUES ($1,$3,now()+interval '1 hour'),($2,$3,now()-interval '1 hour')`,
        [target.id, alternate.id, recoveryReader.id],
      );
      const profile = await result(api("me", recoveryReader));
      assert.equal(profile.can_read_platform_recovery, true);
      assert.equal(profile.can_read_platform_audit, undefined);
      assert.equal(profile.can_manage_platform_workspaces, undefined);
      await result(api(privatePath, recoveryReader), 403);
      await result(api(path, recoveryReader, "POST", {}), 404);
      await result(api(path + "?after=invalid", recoveryReader), 400);
      const listing = await result(api(path, recoveryReader));
      assert.deepEqual(listing, {
        items: [
          {
            id: target.id,
            name: "Renamed lifecycle workspace",
            backup: null,
            restore_preflight: null,
            last_successful_backup_point_at: null,
          },
        ],
        next: null,
      });

      await owner.query(
        `INSERT INTO platform_recovery_reporters(workspace_id,reporter_role,expires_at)
         VALUES ($1,'recovery_reporter_fixture',now()+interval '1 hour'),
                ($2,'recovery_reporter_fixture',now()-interval '1 hour')`,
        [target.id, alternate.id],
      );
      await assert.rejects(
        reporter.query(record, [alternate.id, ...passedBackup.slice(1)]),
        { code: "42501" },
      );
      const [firstWrite, repeatedWrite] = await Promise.all([
        reporter.query(record, passedBackup),
        peerClient.query(record, passedBackup),
      ]);
      assert.deepEqual(firstWrite.rows, [{ id: passedBackup[1] }]);
      assert.deepEqual(repeatedWrite.rows, firstWrite.rows);
      await assert.rejects(
        reporter.query(record, [
          ...passedBackup.slice(0, 3),
          "failed",
          ...passedBackup.slice(4),
        ]),
        { code: "PT409" },
      );
      await assert.rejects(
        reporter.query(record, [...passedBackup.slice(0, 5), null, null]),
        { code: "PT400" },
      );
      await assert.rejects(
        reporter.query(record, [
          ...passedBackup.slice(0, 4),
          "infinity",
          backupPoint,
          null,
        ]),
        { code: "PT400" },
      );
      await assert.rejects(
        reporter.query(record, [
          ...passedBackup.slice(0, 4),
          new Date(Date.now() + 86_400_000),
          backupPoint,
          null,
        ]),
        { code: "PT400" },
      );
      await assert.rejects(
        reporter.query(record, [
          ...passedBackup.slice(0, 5),
          "2026-01-01T10:16:00Z",
          null,
        ]),
        { code: "PT400" },
      );
      await assert.rejects(
        reporter.query(record, [
          target.id,
          randomUUID(),
          "restore_preflight",
          "failed",
          passedBackup[4],
          null,
          null,
        ]),
        { code: "PT400" },
      );
      await assert.rejects(
        reporter.query(record, [...passedBackup.slice(0, 6), true]),
        { code: "PT400" },
      );
      const complete = await result(api(path, recoveryReader));
      assert.deepEqual(complete.items[0].backup, {
        outcome: "passed",
        occurred_at: passedBackup[4],
        backup_point_at: backupPoint,
      });
      assert.equal(
        complete.items[0].last_successful_backup_point_at,
        backupPoint,
      );
      await reporter.query(record, [
        target.id,
        randomUUID(),
        "restore_preflight",
        "passed",
        "2026-01-01T10:30:00.000Z",
        backupPoint,
        true,
      ]);
      await reporter.query(record, [
        target.id,
        randomUUID(),
        "backup_finished",
        "failed",
        "2026-01-01T10:45:00.000Z",
        null,
        null,
      ]);
      const delayed = await reporter.query(record, [
        target.id,
        randomUUID(),
        "backup_finished",
        "passed",
        "2026-01-01T10:05:00.000Z",
        "2026-01-01T10:01:00.000Z",
        null,
      ]);
      assert.equal(delayed.rowCount, 1);
      await reporter.query(record, [
        target.id,
        randomUUID(),
        "restore_preflight",
        "failed",
        "2026-01-01T11:00:00.000Z",
        null,
        false,
      ]);
      const failures = await result(api(path, recoveryReader));
      assert.deepEqual(failures.items[0], {
        id: target.id,
        name: "Renamed lifecycle workspace",
        backup: {
          outcome: "failed",
          occurred_at: "2026-01-01T10:45:00.000Z",
          backup_point_at: null,
        },
        restore_preflight: {
          outcome: "failed",
          occurred_at: "2026-01-01T11:00:00.000Z",
          backup_point_at: null,
          objects_checked: false,
        },
        last_successful_backup_point_at: backupPoint,
      });
      assert.equal(
        (
          await owner.query(
            "SELECT count(*)::int AS total FROM platform_recovery_events",
          )
        ).rows[0].total,
        5,
      );
      for (const connection of [reporter, runtime]) {
        await assert.rejects(
          connection.query("SELECT * FROM platform_recovery_events"),
          {
            code: "42501",
          },
        );
        await assert.rejects(
          connection.query("DELETE FROM platform_recovery_events"),
          {
            code: "42501",
          },
        );
      }
      await assert.rejects(
        reporter.query("SELECT * FROM list_platform_recovery($1,NULL)", [
          recoveryReader.digest,
        ]),
        { code: "42501" },
      );

      await owner.query(
        "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE digest=$1",
        [recoveryReader.digest],
      );
      await result(api(path, recoveryReader), 428);
      await owner.query(
        "UPDATE sessions SET authenticated_at=now() WHERE digest=$1",
        [recoveryReader.digest],
      );
      assert.deepEqual(
        await result(api(path + "?after=" + target.id, recoveryReader)),
        {
          items: [],
          next: null,
        },
      );
      await owner.query(
        "DELETE FROM platform_recovery_readers WHERE workspace_id=$1 AND reader_id=$2",
        [target.id, recoveryReader.id],
      );
      await result(api(path, recoveryReader), 403);
      assert.equal(
        (await result(api("me", recoveryReader))).can_read_platform_recovery,
        undefined,
      );
      await owner.query(
        "UPDATE platform_recovery_reporters SET expires_at=now()-interval '1 second' WHERE workspace_id=$1",
        [target.id],
      );
      await assert.rejects(reporter.query(record, passedBackup), {
        code: "42501",
      });
    },
  );
  const admin = await signIn();
  await owner.query("SELECT bootstrap_platform_owner($1)", [admin.id]);
  await t.test(
    "WS-06 / OWN-06 / AC-11 · clone only reviewed workspace configuration",
    async () => {
      const source = target.id;
      const path = `${platform}/${source}/clone`;
      const otherPath = `${platform}/${alternate.id}/clone`;
      const root = randomUUID(),
        childDept = randomUUID(),
        team = randomUUID();
      await owner.query(
        "INSERT INTO platform_workspace_provisioners(operator_id,expires_at) VALUES($1,now()+interval '30 minutes')",
        [admin.id],
      );
      await result(api(path, admin), 403);
      await owner.query(
        "INSERT INTO platform_workspace_operators(workspace_id,operator_id,expires_at) VALUES($1,$2,now()+interval '30 minutes')",
        [source, admin.id],
      );
      await result(api(otherPath, admin), 403);
      await result(api(path, member), 403);
      await result(api(path, operator), 403);
      assert.equal((await result(list(admin))).can_clone, true);
      await owner.query(
        "INSERT INTO workspace_departments VALUES($1,$2,'Synthetic parent',NULL,2),($1,$3,'Synthetic child',$2,3)",
        [source, root, childDept],
      );
      await owner.query(
        "INSERT INTO workspace_teams(workspace_id,id,name,revision) VALUES($1,$2,'Synthetic team',2)",
        [source, team],
      );
      await owner.query(
        "INSERT INTO workspace_team_departments VALUES($1,$2,$3)",
        [source, team, childDept],
      );
      await owner.query("INSERT INTO workspace_team_members VALUES($1,$2,$3)", [
        source,
        team,
        member.id,
      ]);
      await owner.query(
        "INSERT INTO workspace_timezone_settings VALUES($1,'Europe/Rome',1) ON CONFLICT(workspace_id) DO UPDATE SET timezone=excluded.timezone",
        [source],
      );
      await owner.query(
        "INSERT INTO workspace_storage_policies(workspace_id,quota_bytes,retention_days) VALUES($1,1048576,21) ON CONFLICT(workspace_id) DO UPDATE SET quota_bytes=excluded.quota_bytes,retention_days=excluded.retention_days",
        [source],
      );
      const preview = await result(api(path, admin));
      assert.equal(preview.timezone, "Europe/Rome");
      assert.equal(preview.quota_bytes, "1048576");
      assert.equal(preview.retention_days, 21);
      assert.ok(preview.modules.includes("notes"));
      assert.equal(preview.department_count, 2);
      assert.equal(preview.team_count, 1);
      assert.doesNotMatch(
        JSON.stringify(preview),
        /Synthetic team|Private workspace lifecycle note/,
      );
      const key = randomUUID();
      const draft = {
        name: "Configuration clone fixture",
        snapshot: preview.snapshot,
      };
      await owner.query(
        "UPDATE workspace_timezone_settings SET timezone='Europe/Paris' WHERE workspace_id=$1",
        [source],
      );
      await result(api(path, admin, "POST", draft, key), 409);
      draft.snapshot = (await result(api(path, admin))).snapshot;
      await owner.query(
        "UPDATE sessions SET membership_mfa=false WHERE digest=$1",
        [admin.digest],
      );
      await result(api(path, admin, "POST", draft, key), 428);
      await owner.query(
        "UPDATE sessions SET membership_mfa=true,authenticated_at=now() WHERE digest=$1",
        [admin.digest],
      );
      const [copy, replay] = await Promise.all([
        result(api(path, admin, "POST", draft, key), 201),
        result(api(path, admin, "POST", draft, key), 201),
      ]);
      assert.deepEqual(copy, replay);
      assert.equal(copy.state, "draft");
      assert.notEqual(copy.id, source);
      await result(create(admin, key, draft.name), 409);
      const {
        rows: [structure],
      } = await owner.query(
        `SELECT t.id AS team,d.id AS child,p.id AS root, t.revision,
      (SELECT count(*)::int FROM memberships WHERE workspace_id=$1) AS members,
      (SELECT count(*)::int FROM workspace_team_members WHERE workspace_id=$1) AS assigned,
      (SELECT count(*)::int FROM note_pages WHERE workspace_id=$1) AS notes
      FROM workspace_teams t JOIN workspace_team_departments td ON (td.workspace_id,td.team_id)=(t.workspace_id,t.id)
      JOIN workspace_departments d ON (d.workspace_id,d.id)=(t.workspace_id,td.department_id)
      JOIN workspace_departments p ON (p.workspace_id,p.id)=(d.workspace_id,d.parent_id)
      WHERE t.workspace_id=$1 AND t.name='Synthetic team' AND d.name='Synthetic child' AND p.name='Synthetic parent'`,
        [copy.id],
      );
      assert.ok(structure);
      assert.notEqual(structure.team, team);
      assert.notEqual(structure.child, childDept);
      assert.notEqual(structure.root, root);
      assert.deepEqual(
        [
          structure.revision,
          structure.members,
          structure.assigned,
          structure.notes,
        ],
        [1, 0, 0, 0],
      );
      const cloned = await result(api(`${platform}/${copy.id}/clone`, admin));
      assert.equal(cloned.timezone, "Europe/Paris");
      assert.deepEqual(cloned.modules, preview.modules);
      assert.equal(cloned.quota_bytes, preview.quota_bytes);
      assert.equal(cloned.retention_days, preview.retention_days);
      const {
        rows: [event],
      } = await owner.query(
        "SELECT clone_source_id,clone_snapshot FROM workspace_lifecycle_events WHERE workspace_id=$1",
        [copy.id],
      );
      assert.deepEqual(event, {
        clone_source_id: source,
        clone_snapshot: draft.snapshot,
      });
      await result(api(`workspaces/${copy.id}/overview`, member), 403);

      const templates = `${platform}/${source}/templates`;
      const templateKey = randomUUID();
      const templateInput = {
        name: "Project office configuration",
        snapshot: draft.snapshot,
        sections: ["structure", "timezone"],
      };
      await result(api(templates, member), 403);
      await result(api(`${platform}/${alternate.id}/templates`, admin), 403);
      await result(
        api(templates, admin, "POST", templateInput, templateKey),
        201,
      );
      assert.deepEqual(
        await result(
          api(
            templates,
            admin,
            "POST",
            {
              ...templateInput,
              sections: [...templateInput.sections].reverse(),
            },
            templateKey,
          ),
          201,
        ),
        { id: templateKey },
      );
      await result(
        api(
          templates,
          admin,
          "POST",
          {
            ...templateInput,
            sections: ["timezone", "timezone"],
          },
          randomUUID(),
        ),
        400,
      );
      await result(
        api(
          templates,
          admin,
          "POST",
          {
            ...templateInput,
            name: "Conflicting retry",
          },
          templateKey,
        ),
        409,
      );
      const [template] = await result(api(templates, admin));
      assert.equal(template.id, templateKey);
      assert.deepEqual(template.sections, ["timezone", "structure"]);
      assert.equal(template.preview.timezone, "Europe/Paris");
      assert.deepEqual(template.preview.modules, []);
      assert.equal(template.preview.quota_bytes, null);
      assert.equal(template.preview.team_count, 1);
      assert.doesNotMatch(JSON.stringify(template), /Synthetic team/);
      await assert.rejects(
        runtime.query("SELECT * FROM workspace_configuration_templates"),
        { code: "42501" },
      );

      const selective = await result(
        api(
          path,
          admin,
          "POST",
          {
            ...draft,
            name: "Direct structure copy",
            sections: ["structure"],
          },
          randomUUID(),
        ),
        201,
      );
      const selectedPreview = await result(
        api(`${platform}/${selective.id}/clone`, admin),
      );
      assert.equal(selectedPreview.timezone, "UTC");
      assert.equal(selectedPreview.team_count, 1);
      assert.deepEqual(selectedPreview.modules, []);
      assert.equal(selectedPreview.quota_bytes, null);
      await owner.query(
        "UPDATE workspace_timezone_settings SET timezone='Europe/Rome' WHERE workspace_id=$1",
        [source],
      );
      await result(
        api(templates, admin, "POST", templateInput, randomUUID()),
        409,
      );
      const application = {
        name: "Draft from saved template",
        snapshot: template.preview.snapshot,
        sections: template.sections,
        template_id: template.id,
      };
      const applyKey = randomUUID();
      const applied = await result(
        api(path, admin, "POST", application, applyKey),
        201,
      );
      assert.deepEqual(
        await result(api(path, admin, "POST", application, applyKey), 201),
        applied,
      );
      await result(
        api(
          path,
          admin,
          "POST",
          { ...application, sections: ["timezone"] },
          applyKey,
        ),
        409,
      );
      const appliedPreview = await result(
        api(`${platform}/${applied.id}/clone`, admin),
      );
      assert.equal(appliedPreview.timezone, "Europe/Paris");
      assert.equal(appliedPreview.team_count, 1);
      assert.equal(appliedPreview.department_count, 2);
      assert.deepEqual(appliedPreview.modules, []);
      assert.equal(appliedPreview.quota_bytes, null);
      const retired = await api(`${templates}/${template.id}`, admin, "DELETE");
      assert.equal(retired.status, 204);
      assert.deepEqual(await result(api(templates, admin)), []);
      await result(api(path, admin, "POST", application, randomUUID()), 404);

      await owner.query(
        "DELETE FROM platform_workspace_operators WHERE workspace_id=$1 AND operator_id=$2",
        [source, admin.id],
      );
      await result(api(path, admin, "POST", draft, key), 403);
      await result(api(templates, admin), 403);
      await result(api(path, admin, "POST", application, applyKey), 403);
    },
  );
  await t.test(
    "WS-08 · member capacity serializes invitations, preserves existing seats and follows live authority",
    async () => {
      const policy = platform + "/" + target.id + "/member-limit";
      const set = (member_limit, revision) =>
        api(policy, admin, "PUT", { member_limit, revision });
      await result(api(policy, admin), 403);
      await result(api(policy, operator), 403);
      await owner.query(
        "INSERT INTO platform_workspace_operators(workspace_id,operator_id,expires_at) VALUES($1,$2,now()+interval '30 minutes')",
        [target.id, admin.id],
      );
      assert.equal((await result(list(admin))).can_manage_member_limits, true);
      await result(
        api(platform + "/" + alternate.id + "/member-limit", admin),
        403,
      );
      const initial = await result(api(policy, admin));
      assert.equal(initial.member_limit, null);
      assert.equal(initial.revision, 0);
      assert.ok(initial.used >= 2);
      await result(set(initial.used - 1, 0), 422);
      await result(set(0, 0), 400);
      await owner.query(
        "UPDATE sessions SET membership_mfa=false WHERE digest=$1",
        [admin.digest],
      );
      await result(set(initial.used + 1, 0), 428);
      await owner.query(
        "UPDATE sessions SET membership_mfa=true,authenticated_at=now() WHERE digest=$1",
        [admin.digest],
      );
      const configured = await result(set(initial.used + 1, 0));
      assert.deepEqual(configured, {
        ...initial,
        member_limit: initial.used + 1,
        revision: 1,
      });
      assert.deepEqual(await result(set(initial.used + 1, 0)), configured);
      await result(set(initial.used + 2, 0), 409);

      const invites = await Promise.all(
        [0, 1].map(async (index) => {
          const email = `seat-${index}@example.invalid`;
          const created = await result(
            api(entry + "/admin/invitations", member, "POST", { email }),
            201,
          );
          return {
            email,
            digest: createHash("sha256")
              .update(new URL(created.url).hash.slice(1))
              .digest("hex"),
          };
        }),
      );
      const concurrentRuntime = new pg.Client({
        connectionString: cluster.url,
      });
      await concurrentRuntime.connect();
      const accept = (db, invite) =>
        db.query(
          "SELECT accept_workspace_invitation($1,'https://identity.example.invalid',$2,$2,'Synthetic new member') AS id",
          [invite.digest, invite.email],
        );
      try {
        const accepted = await Promise.allSettled([
          accept(runtime, invites[0]),
          accept(concurrentRuntime, invites[1]),
        ]);
        const winner = accepted.find(
          (attempt) => attempt.status === "fulfilled",
        );
        const rejected = accepted.findIndex(
          (attempt) => attempt.status === "rejected",
        );
        assert.ok(winner?.value.rows[0].id);
        assert.notEqual(rejected, -1);
        assert.equal(accepted[rejected].reason.code, "PT429");
        assert.equal(
          (await result(api(policy, admin))).used,
          configured.member_limit,
        );
        await owner.query(
          "UPDATE memberships SET active=false WHERE workspace_id=$1 AND user_id=$2",
          [target.id, winner.value.rows[0].id],
        );
        await assert.rejects(accept(runtime, invites[rejected]), {
          code: "PT429",
        });
        await owner.query(
          "UPDATE memberships SET revoked_at=now() WHERE workspace_id=$1 AND user_id=$2",
          [target.id, winner.value.rows[0].id],
        );
        assert.ok((await accept(runtime, invites[rejected])).rows[0].id);
      } finally {
        await concurrentRuntime.end();
      }
      assert.deepEqual(await result(set(null, 1)), {
        member_limit: null,
        used: configured.member_limit,
        revision: 2,
      });
      await assert.rejects(
        runtime.query("SELECT * FROM workspace_member_limit_events"),
        { code: "42501" },
      );
      await owner.query(
        "UPDATE platform_workspace_operators SET expires_at=now()-interval '1 second' WHERE workspace_id=$1 AND operator_id=$2",
        [target.id, admin.id],
      );
      await result(api(policy, admin), 403);
    },
  );
  await t.test(
    "WS-07 · branding is revisioned and scoped to current workspace members",
    async () => {
      const path = platform + "/" + target.id + "/branding";
      const set = (revision, palette, monogram, actor = admin) =>
        api(path, actor, "PUT", { revision, palette, monogram });
      await result(api(path), 401);
      await result(api(path, member), 403);
      await result(api(path, operator), 403);
      await result(api(path, admin), 403);
      await owner.query(
        "UPDATE platform_workspace_operators SET expires_at=now()+interval '10 minutes' WHERE workspace_id=$1 AND operator_id=$2",
        [target.id, admin.id],
      );
      await result(
        api(platform + "/" + alternate.id + "/branding", admin),
        403,
      );
      assert.deepEqual(await result(api(path, admin)), {
        revision: 0,
        palette: null,
        monogram: null,
      });
      await result(set(0, "arbitrary", "A"), 400);
      await result(set(0, "blue", "<>"), 400);
      await owner.query(
        "UPDATE sessions SET membership_mfa=false WHERE digest=$1",
        [admin.digest],
      );
      await result(set(0, "teal", "ATX"), 428);
      await owner.query(
        "UPDATE sessions SET membership_mfa=true,authenticated_at=now() WHERE digest=$1",
        [admin.digest],
      );
      const expected = { revision: 1, palette: "teal", monogram: "ATX" };
      const outcomes = await Promise.all([
        result(set(0, "teal", "ATX")),
        result(set(0, "teal", "ATX")),
      ]);
      assert.deepEqual(outcomes, [expected, expected]);
      await result(set(0, "blue", "ATX"), 409);
      assert.deepEqual(
        (await result(api(entry + "/overview", member))).branding,
        { palette: "teal", monogram: "ATX" },
      );
      assert.equal(
        (await result(api("workspaces/" + alternate.id + "/overview", member)))
          .branding,
        undefined,
      );
      await result(api(entry + "/overview", reader), 403);
      assert.deepEqual(await result(set(1, null, null)), {
        revision: 2,
        palette: null,
        monogram: null,
      });
      await assert.rejects(
        runtime.query("SELECT * FROM workspace_branding_revisions"),
        { code: "42501" },
      );
      const upload = (revision, png, actor = admin) =>
        api(path + "/logo", actor, "PUT", { revision, png });
      const asset = entry + "/branding/logo";
      const png =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC";
      assert.deepEqual(await result(api(path + "/logo", admin)), {
        revision: 0,
        has_logo: false,
      });
      await result(api(asset, member), 404);
      await result(upload(0, png, operator), 403);
      await result(upload(0, "aW52YWxpZA=="), 400);
      await result(
        api(platform + "/" + alternate.id + "/branding/logo", admin),
        403,
      );
      if (process.env.TEST_ATTACHMENTS === "1") {
        const published = { revision: 1, has_logo: true };
        assert.deepEqual(
          await Promise.all([result(upload(0, png)), result(upload(0, png))]),
          [published, published],
        );
        assert.equal(
          (await result(api(entry + "/overview", member))).branding
            .logo_revision,
          1,
        );
        const delivered = await api(asset, member);
        assert.equal(delivered.status, 200);
        assert.equal(delivered.headers.get("content-type"), "image/png");
        assert.equal(
          delivered.headers.get("cache-control"),
          "private, no-store",
        );
        assert.equal(
          Buffer.from(await delivered.arrayBuffer()).toString("base64"),
          png,
        );
        await result(api(asset, reader), 403);
        await result(
          api("workspaces/" + alternate.id + "/branding/logo", member),
          404,
        );
        await result(upload(0, null), 409);
        assert.deepEqual(await result(upload(1, null)), {
          revision: 2,
          has_logo: false,
        });
        await result(api(asset, member), 404);
        assert.deepEqual(
          (
            await owner.query(
              "SELECT has_logo FROM workspace_logo_events WHERE workspace_id=$1 ORDER BY revision",
              [target.id],
            )
          ).rows,
          [{ has_logo: true }, { has_logo: false }],
        );
      } else {
        await result(upload(0, png), 503);
      }
      await assert.rejects(
        runtime.query("SELECT * FROM workspace_logo_assets"),
        { code: "42501" },
      );
    },
  );
});
