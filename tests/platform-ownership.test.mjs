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

test("OWN-02 and AC-04 · platform Owner succession preserves one Owner and independent workspace access", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "forma-platform-owner-"));
  const origin = "http://127.0.0.1:25961";
  const ownership = "platform/ownership";
  const connections = [];
  let cluster, service;
  t.after(async () => {
    if (service?.exitCode === null && service.signalCode === null) {
      const stopped = once(service, "exit");
      service.kill();
      await stopped;
    }
    await Promise.all(connections.map((connection) => connection.end()));
    await cluster?.stop();
    await rm(directory, { recursive: true, force: true });
  });
  cluster = await startLocalDatabase(directory, 25960);
  const keys = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const db = await connect("local_owner", keys.admin);
  const runtime = await connect("dashboard_runtime", keys.runtime);
  service = spawn(process.execPath, ["apps/api/dist/main.js"], {
    env: {
      ...process.env,
      DATABASE_URL: cluster.url,
      API_PORT: "25961",
      PUBLIC_ORIGIN: origin,
      DASHBOARD_LOCAL: "1",
      NODE_ENV: "test",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });

  function api(path, actor, method = "GET", body, key) {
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

  async function expect(request, status = 200) {
    const response = await request;
    const body = await response.json();
    assert.equal(response.status, status, JSON.stringify(body));
    return body;
  }

  async function connect(user, password) {
    const url = new URL(cluster.url);
    url.username = user;
    url.password = password;
    const connection = new pg.Client({ connectionString: url.href });
    await connection.connect();
    connections.push(connection);
    return connection;
  }

  async function signIn() {
    const response = await api("auth/local", null, "POST");
    assert.equal(response.status, 201);
    const cookie = response.headers.get("set-cookie").split(";")[0];
    const digest = createHash("sha256")
      .update(cookie.split("=")[1])
      .digest("hex");
    const {
      rows: [identity],
    } = await db.query(
      "SELECT i.id,i.name FROM identities i JOIN sessions s ON s.user_id=i.id WHERE s.digest=$1",
      [digest],
    );
    const { workspaces } = await expect(api("me", { cookie }));
    return { ...identity, cookie, digest, workspaces };
  }

  async function setAuthentication(actor, mfa, recent) {
    await db.query(
      `UPDATE sessions SET membership_mfa=$2,
        authenticated_at=now()-CASE WHEN $3::boolean THEN interval '0' ELSE interval '11 minutes' END
        WHERE digest=$1`,
      [actor.digest, mfa, recent],
    );
  }

  const get = (actor) => api(ownership, actor);
  const command = (actor, body, key = randomUUID()) =>
    api(ownership, actor, "PUT", body, key);
  const offer = (actor, revision, nominee, key) =>
    command(actor, { action: "offer", revision, nominee_id: nominee }, key);
  const decide = (actor, action, revision, key) =>
    command(actor, { action, revision }, key);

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

  const first = await signIn();
  const successor = await signIn();
  const outsider = await signIn();
  const recoveryNominee = await signIn();
  await expect(get(null), 401);
  await expect(get(first), 403);
  await assert.rejects(
    runtime.query("SELECT bootstrap_platform_owner($1)", [first.id]),
    { code: "42501" },
  );
  await assert.rejects(
    db.query("SELECT bootstrap_platform_owner($1)", [randomUUID()]),
    { code: "PT422" },
  );
  assert.deepEqual(
    (
      await db.query("SELECT bootstrap_platform_owner($1) AS revision", [
        first.id,
      ])
    ).rows,
    [{ revision: 1 }],
  );
  await assert.rejects(
    db.query("SELECT bootstrap_platform_owner($1)", [successor.id]),
    { code: "PT409" },
  );
  await assert.rejects(
    db.query("UPDATE identities SET enabled=false WHERE id=$1", [first.id]),
    { code: "PT409" },
  );
  await assert.rejects(
    db.query("DELETE FROM identities WHERE id=$1", [first.id]),
    { code: "23503" },
  );

  await expect(get(outsider), 403);
  await expect(
    api(`workspaces/${outsider.workspaces[0].id}/overview`, first),
    403,
  );
  await expect(offer(outsider, 1, successor.id), 403);
  await expect(offer(first, 1, first.id), 422);
  await expect(offer(first, 1, randomUUID()), 422);
  await expect(offer(first, 1, "invalid"), 400);
  await expect(
    command(first, { action: "cancel", revision: 1, nominee_id: null }),
    400,
  );
  await expect(
    command(first, { action: "cancel", revision: 1, extra: true }),
    400,
  );
  await expect(command(first, { action: "cancel", revision: 1 }, null), 400);
  await setAuthentication(first, true, false);
  await expect(get(first), 428);
  await expect(offer(first, 1, successor.id), 428);
  await setAuthentication(first, false, true);
  await expect(get(first), 428);
  await setAuthentication(first, true, true);
  assert.deepEqual(await expect(get(first)), {
    revision: 1,
    owner: { id: first.id, name: first.name },
    offer: null,
    can_offer: true,
    can_accept: false,
  });
  await t.test(
    "OWN-07 · holding resource reports aggregate only currently scoped allocations",
    async () => {
      const tenant = first.workspaces[0].id;
      const otherTenant = outsider.workspaces[0].id;
      const holding = randomUUID();
      const otherHolding = randomUUID();
      await db.query(
        "INSERT INTO holdings(id,name,lifecycle) VALUES($1,'Synthetic reporting holding','active'),($2,'Other reporting holding','active')",
        [holding, otherHolding],
      );
      await db.query(
        "INSERT INTO workspace_holding_links(workspace_id,holding_id,revision) VALUES($1,$2,1),($3,$4,1)",
        [tenant, holding, otherTenant, otherHolding],
      );
      await db.query(
        "INSERT INTO platform_holding_operators(holding_id,operator_id,expires_at) VALUES($1,$2,now()+interval '1 hour'),($1,$3,now()+interval '1 hour')",
        [holding, first.id, successor.id],
      );
      for (const [workspace, actor, minutes] of [
        [tenant, first.id, 65],
        [otherTenant, outsider.id, 550],
      ]) {
        const {
          rows: [project],
        } = await db.query(
          "SELECT id FROM projects WHERE workspace_id=$1 ORDER BY id LIMIT 1",
          [workspace],
        );
        await db.query(
          "INSERT INTO project_members(workspace_id,project_id,user_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
          [workspace, project.id, actor],
        );
        await db.query(
          "INSERT INTO project_plans(workspace_id,project_id,revision) VALUES($1,$2,1)",
          [workspace, project.id],
        );
        await db.query(
          "INSERT INTO project_resource_allocations(workspace_id,project_id,user_id,minutes,starts_on,ends_on) VALUES($1,$2,$3,$4,'2030-01-03','2030-01-07')",
          [workspace, project.id, actor, minutes],
        );
      }
      const report = (
        target,
        actor,
        period = "from=2030-01-07&through=2030-01-07",
      ) =>
        api(
          "platform/holdings/" + target + "/resource-report?" + period,
          actor,
        );
      await expect(report(holding, null), 401);
      await expect(report(holding, successor), 403);
      await expect(report(otherHolding, first), 403);
      await expect(
        report(holding, first, "from=2030-01-08&through=2030-01-07"),
        400,
      );
      await expect(
        report(holding, first, "from=2030-01-01&through=2031-02-01"),
        400,
      );
      const { as_of, ...body } = await expect(report(holding, first));
      assert.ok(Number.isFinite(Date.parse(as_of)));
      assert.deepEqual(body, {
        holding_id: holding,
        from: "2030-01-07",
        through: "2030-01-07",
        workspace_count: "1",
        allocation_count: "1",
        planned_minutes: "65",
      });
      const outside = await expect(
        report(holding, first, "from=2030-01-08&through=2030-01-08"),
      );
      assert.equal(outside.planned_minutes, "0");
      await setAuthentication(first, true, false);
      await expect(report(holding, first), 428);
      await setAuthentication(first, true, true);
      await db.query("UPDATE holdings SET lifecycle='suspended' WHERE id=$1", [
        holding,
      ]);
      await expect(report(holding, first), 404);
      await db.query("UPDATE holdings SET lifecycle='active' WHERE id=$1", [
        holding,
      ]);
      await db.query(
        "DELETE FROM platform_holding_operators WHERE holding_id=$1 AND operator_id=$2",
        [holding, first.id],
      );
      await expect(report(holding, first), 403);
    },
  );

  await t.test(
    "AUTH-10 · service credentials expire, rotate atomically and carry one workspace scope",
    async () => {
      const workspace = first.workspaces[0].id;
      const other = outsider.workspaces[0].id;
      const base = `platform/workspaces/${workspace}/service-credentials`;
      const issue = (id, actor = first, replaces) =>
        api(base + "/" + id, actor, "PUT", {
          label: "Synthetic workspace status client",
          minutes: 45,
          replaces,
        });
      const check = (space, token) =>
        fetch(origin + "/api/v1/service/workspaces/" + space + "/status", {
          headers: token ? { Authorization: "Bearer " + token } : {},
        });
      const initial = randomUUID();
      await expect(issue(initial), 403);
      await db.query(
        "INSERT INTO platform_workspace_operators(workspace_id,operator_id,expires_at) VALUES($1,$2,now()+interval '1 hour'),($1,$3,now()+interval '1 hour')",
        [workspace, first.id, successor.id],
      );
      await expect(issue(initial, successor), 403);
      await setAuthentication(first, true, false);
      await expect(issue(initial), 428);
      await setAuthentication(first, true, true);
      const issued = await Promise.all([
        expect(issue(initial)),
        expect(issue(initial)),
      ]);
      assert.equal(issued.filter(({ token }) => token).length, 1);
      const { token } = issued.find((item) => item.token);
      const result = await expect(check(workspace, token));
      assert.equal(result.workspace_id, workspace);
      assert.equal(result.status, "active");
      assert.ok(result.enabled_modules.includes("projects"));
      assert.equal((await check(other, token)).status, 401);
      assert.equal(
        (
          await fetch(origin + "/api/v1/me", {
            headers: { Authorization: "Bearer " + token },
          })
        ).status,
        401,
      );
      await assert.rejects(
        runtime.query("SELECT token_digest FROM workspace_service_credentials"),
        { code: "42501" },
      );
      const next = await expect(issue(randomUUID(), first, initial));
      assert.equal((await check(workspace, token)).status, 401);
      assert.equal((await check(workspace, next.token)).status, 200);
      const inventory = await expect(api(base, first));
      assert.deepEqual(
        inventory.items.map(({ id }) => id),
        [next.id],
      );
      assert.equal(inventory.items[0].token, undefined);
      assert.equal(
        (await api(base + "/" + next.id, first, "DELETE")).status,
        204,
      );
      assert.equal((await check(workspace, next.token)).status, 401);
      const expiring = await expect(issue(randomUUID()));
      await db.query(
        "UPDATE workspace_service_credentials SET issued_at=now()-interval '2 hours',expires_at=now()-interval '1 hour' WHERE workspace_id=$1 AND id=$2",
        [workspace, expiring.id],
      );
      assert.equal((await check(workspace, expiring.token)).status, 401);
    },
  );
  const offerKey = randomUUID();
  const repeatedOffers = await Promise.all([
    expect(offer(first, 1, successor.id, offerKey)),
    expect(offer(first, 1, successor.id, offerKey)),
  ]);
  assert.deepEqual(repeatedOffers, [
    { action: "offer", revision: 2 },
    { action: "offer", revision: 2 },
  ]);
  await expect(offer(first, 1, outsider.id, offerKey), 409);
  await setAuthentication(successor, false, true);
  await expect(get(successor), 428);
  await expect(decide(successor, "accept", 2), 428);
  await setAuthentication(successor, true, true);
  const pending = await expect(get(successor));
  assert.equal(pending.owner.id, first.id);
  assert.equal(pending.offer.nominee.id, successor.id);
  assert.ok(Date.parse(pending.offer.expires_at) > Date.now());
  assert.equal(pending.can_accept, true);
  assert.equal(pending.can_offer, false);
  await expect(decide(outsider, "accept", 2), 403);
  await expect(decide(first, "accept", 2), 403);
  await expect(decide(successor, "cancel", 2), 403);
  await expect(decide(first, "cancel", 2));
  await expect(get(successor), 403);
  assert.equal((await expect(get(first))).revision, 3);

  await expect(offer(first, 3, successor.id));
  await db.query(
    "UPDATE platform_owner_seat SET offer_expires_at=now()-interval '1 second'",
  );
  await expect(get(successor), 403);
  await expect(decide(successor, "accept", 4), 409);
  assert.equal((await expect(get(first))).offer, null);

  const competingKeys = [randomUUID(), randomUUID()];
  const competing = await Promise.all(
    competingKeys.map((key) => offer(first, 4, successor.id, key)),
  );
  assert.deepEqual(
    competing.map((response) => response.status).sort(),
    [200, 409],
  );
  const winningKey =
    competingKeys[competing.findIndex((response) => response.ok)];
  const acceptKey = randomUUID();
  const accepted = await Promise.all([
    expect(decide(successor, "accept", 5, acceptKey)),
    expect(decide(successor, "accept", 5, acceptKey)),
  ]);
  assert.deepEqual(accepted, [
    { action: "accept", revision: 6 },
    { action: "accept", revision: 6 },
  ]);
  await expect(get(first), 403);
  await expect(offer(first, 6, outsider.id), 403);
  assert.deepEqual(await expect(offer(first, 4, successor.id, winningKey)), {
    action: "offer",
    revision: 5,
  });
  await expect(
    api(`workspaces/${first.workspaces[0].id}/overview`, successor),
    403,
  );
  await expect(api(`workspaces/${first.workspaces[0].id}/overview`, first));
  assert.equal((await expect(get(successor))).owner.id, successor.id);
  await assert.rejects(
    db.query("UPDATE identities SET enabled=false WHERE id=$1", [successor.id]),
    { code: "PT409" },
  );
  await db.query("UPDATE identities SET enabled=false WHERE id=$1", [first.id]);
  await expect(get(first), 401);

  const recoveryKey = randomUUID();
  await assert.rejects(
    runtime.query("SELECT request_platform_owner_recovery($1,6,$2)", [
      recoveryKey,
      recoveryNominee.id,
    ]),
    { code: "42501" },
  );
  const recoveryRoles = [
    "synthetic_platform_recovery_one",
    "synthetic_platform_recovery_two",
  ];
  const officerIds = [];
  const recoveryConnections = [];
  for (const role of recoveryRoles) {
    const password = randomBytes(32).toString("hex");
    await db.query(`CREATE ROLE ${role} LOGIN PASSWORD '${password}'`);
    await db.query(`GRANT dashboard_platform_owner_recovery TO ${role}`);
    const {
      rows: [{ id }],
    } = await db.query(
      "INSERT INTO identities(issuer,subject,name) VALUES('local-development',$1,'Synthetic recovery officer') RETURNING id",
      [randomUUID()],
    );
    officerIds.push(id);
    recoveryConnections.push(await connect(role, password));
  }
  const [proposer, reviewer] = recoveryConnections;
  const startRecovery = (nominee = recoveryNominee.id) =>
    proposer.query(
      "SELECT request_platform_owner_recovery($1,6,$2) AS revision",
      [recoveryKey, nominee],
    );
  const approveRecovery = (connection) =>
    connection.query("SELECT approve_platform_owner_recovery($1) AS revision", [
      recoveryKey,
    ]);
  await assert.rejects(startRecovery(), { code: "42501" });
  await db.query(
    `INSERT INTO platform_owner_recovery_officers(database_role,identity_id,expires_at)
     VALUES($1,$2,now()+interval '2 hours'),($3,$4,now()+interval '2 hours')`,
    [recoveryRoles[0], officerIds[0], recoveryRoles[1], officerIds[1]],
  );
  await assert.rejects(startRecovery(officerIds[0]), { code: "42501" });
  assert.deepEqual((await startRecovery()).rows, [{ revision: 7 }]);
  assert.deepEqual((await startRecovery()).rows, [{ revision: 7 }]);
  await assert.rejects(approveRecovery(proposer), { code: "42501" });
  await expect(get(recoveryNominee), 403);
  assert.equal((await expect(get(successor))).owner.id, successor.id);
  await db.query(
    "UPDATE platform_owner_recovery_officers SET expires_at=now()-interval '1 second' WHERE identity_id=$1",
    [officerIds[0]],
  );
  await assert.rejects(approveRecovery(reviewer), { code: "42501" });
  await db.query(
    "UPDATE platform_owner_recovery_officers SET expires_at=now()+interval '2 hours' WHERE identity_id=$1",
    [officerIds[0]],
  );
  const seatLock = await connect("local_owner", keys.admin);
  const {
    rows: [{ pid: reviewerPid }],
  } = await reviewer.query("SELECT pg_backend_pid() AS pid");
  for (const officerId of officerIds) {
    await seatLock.query("BEGIN");
    let rejected;
    try {
      await seatLock.query("SELECT 1 FROM platform_owner_seat FOR UPDATE");
      await db.query(
        "UPDATE platform_owner_recovery_officers SET expires_at=now()+interval '1 second' WHERE identity_id=$1",
        [officerId],
      );
      rejected = assert.rejects(approveRecovery(reviewer), { code: "42501" });
      for (let attempt = 0; attempt < 50; attempt++) {
        const { rowCount } = await db.query(
          "SELECT FROM pg_stat_activity WHERE pid=$1 AND wait_event_type='Lock'",
          [reviewerPid],
        );
        if (rowCount) break;
        if (attempt === 49)
          assert.fail("Recovery approval did not wait for the seat lock");
        await wait(10);
      }
      await wait(1050);
    } finally {
      await seatLock.query("ROLLBACK");
    }
    await rejected;
    await db.query(
      "UPDATE platform_owner_recovery_officers SET expires_at=now()+interval '2 hours' WHERE identity_id=$1",
      [officerId],
    );
  }
  assert.deepEqual((await approveRecovery(reviewer)).rows, [{ revision: 8 }]);
  assert.deepEqual((await approveRecovery(reviewer)).rows, [{ revision: 8 }]);
  await expect(get(successor), 403);
  assert.equal(
    (await expect(get(recoveryNominee))).owner.id,
    recoveryNominee.id,
  );
  const { rows: events } = await db.query(
    "SELECT revision,kind FROM platform_owner_events ORDER BY revision",
  );
  assert.deepEqual(
    events.map(({ kind }) => kind),
    [
      "bootstrap",
      "offer",
      "cancel",
      "offer",
      "offer",
      "accept",
      "recovery_requested",
      "recovered",
    ],
  );
  await assert.rejects(runtime.query("SELECT * FROM platform_owner_events"), {
    code: "42501",
  });
  await assert.rejects(
    runtime.query("UPDATE platform_owner_seat SET owner_id=NULL"),
    { code: "42501" },
  );

  await expect(offer(recoveryNominee, 8, outsider.id));
  const [accepting, disabling] = await Promise.allSettled([
    decide(outsider, "accept", 9),
    db.query("UPDATE identities SET enabled=false WHERE id=$1", [outsider.id]),
  ]);
  assert.equal(accepting.status, "fulfilled");
  if (accepting.value.ok) {
    assert.equal(disabling.status, "rejected");
    assert.equal(disabling.reason.code, "PT409");
  } else {
    assert.equal(accepting.value.status, 401);
    assert.equal(disabling.status, "fulfilled");
  }
  assert.deepEqual(
    (
      await db.query(
        `SELECT i.enabled FROM platform_owner_seat s JOIN identities i ON i.id=s.owner_id`,
      )
    ).rows,
    [{ enabled: true }],
  );
});
