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

test("OWN-02/05 · current Owner discovers delegation scopes and reads minimized governance audit", async (t) => {
  const directory = await mkdtemp(
    join(tmpdir(), "forma-governance-directory-"),
  );
  const origin = "http://127.0.0.1:25965";
  let cluster, database, server;
  t.after(async () => {
    if (server?.exitCode === null && server.signalCode === null) {
      const exiting = once(server, "exit");
      server.kill();
      await exiting;
    }
    await database?.end();
    await cluster?.stop();
    await rm(directory, { recursive: true, force: true });
  });
  cluster = await startLocalDatabase(directory, 25964);
  const keys = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const ownerUrl = new URL(cluster.url);
  ownerUrl.username = "local_owner";
  ownerUrl.password = keys.admin;
  database = new pg.Client({ connectionString: ownerUrl.href });
  await database.connect();
  server = spawn(process.execPath, ["dist/main.js"], {
    env: {
      ...process.env,
      API_PORT: "25965",
      DATABASE_URL: cluster.url,
      PUBLIC_ORIGIN: origin,
      DASHBOARD_LOCAL: "1",
      NODE_ENV: "test",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  async function request(
    path,
    cookie,
    method = "GET",
    body,
    key = randomUUID(),
  ) {
    return fetch(origin + "/api/v1/" + path, {
      method,
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        "Idempotency-Key": key,
        ...(cookie && { Cookie: cookie }),
      },
      ...(body && { body: JSON.stringify(body) }),
    });
  }
  async function result(response, expected = 200) {
    const resolved = await response;
    const data = await resolved.json();
    assert.equal(resolved.status, expected, JSON.stringify(data));
    return data;
  }
  for (let attempt = 0; attempt < 100; attempt++) {
    if (
      await request("auth/mode").then(
        (response) => response.ok,
        () => false,
      )
    )
      break;
    await wait(75);
  }
  async function login() {
    const response = await request("auth/local", null, "POST");
    assert.equal(response.status, 201);
    const cookie = response.headers.get("set-cookie").split(";")[0];
    const digest = createHash("sha256")
      .update(cookie.split("=")[1])
      .digest("hex");
    return { cookie, digest, profile: await result(request("me", cookie)) };
  }
  const current = await login();
  const successor = await login();
  const operator = await login();
  const workspace = successor.profile.workspaces[0];
  const scopePath = "platform/governance/scopes/";
  const auditPath = "platform/governance/audit";
  assert.equal((await request(auditPath)).status, 401);
  assert.equal((await request(auditPath, current.cookie)).status, 403);
  assert.equal(current.profile.platform_ownership_role, undefined);
  assert.notEqual(current.profile.account_id, successor.profile.account_id);
  await database.query("SELECT bootstrap_platform_owner($1)", [
    current.profile.account_id,
  ]);
  const ownProfile = await result(request("me", current.cookie));
  assert.equal(ownProfile.platform_ownership_role, "owner");
  assert.equal(ownProfile.can_manage_platform_workspaces, undefined);
  assert.equal(
    (await request(scopePath + "workspace", operator.cookie)).status,
    403,
  );
  assert.equal(
    (await request("workspaces/" + workspace.id + "/overview", current.cookie))
      .status,
    403,
  );
  assert.equal(
    (await request(scopePath + "workspace?q=a&q=b", current.cookie)).status,
    400,
  );
  const found = await result(
    request(scopePath + "workspace?q=studio", current.cookie),
  );
  assert.ok(found.items.some(({ id }) => id === workspace.id));
  assert.ok(
    found.items.every(
      (row) =>
        Object.keys(row).join(",") === "id,name,state" &&
        row.name.toLowerCase().includes("studio"),
    ),
  );
  assert.deepEqual(
    await result(request(scopePath + "workspace?q=%25", current.cookie)),
    { items: [], next: null },
  );
  await database.query(
    "INSERT INTO holdings(name,lifecycle) VALUES('Synthetic selection','draft')",
  );
  assert.deepEqual(
    (
      await result(request(scopePath + "holding?q=selection", current.cookie))
    ).items.map((item) => item.name),
    ["Synthetic selection"],
  );

  const delegate = (expires_at, revision, expected_expires_at) =>
    request(
      "platform/delegations/workspace_operator/" + operator.profile.account_id,
      current.cookie,
      "PUT",
      { scope_id: workspace.id, revision, expected_expires_at, expires_at },
    );
  const grant = await result(
    delegate(new Date(Date.now() + 3_600_000).toISOString(), 0, null),
  );
  const listed = await result(
    request(
      "platform/delegations/workspace_operator?scope_id=" + workspace.id,
      current.cookie,
    ),
  );
  assert.equal(listed.items[0].account_name, operator.profile.name);
  // An operator who is not the Owner sees neither the modules nor the seats.
  const [operated] = (
    await result(request("platform/workspaces", operator.cookie))
  ).items;
  assert.deepEqual(
    [
      operated.id,
      operated.holding,
      "modules" in operated,
      "members" in operated,
    ],
    [workspace.id, null, false, false],
  );
  await result(
    request("platform/workspaces/" + workspace.id, operator.cookie, "PUT", {
      name: "Synthetic renamed studio",
      state: "active",
      revision: 1,
    }),
  );
  await result(delegate(null, grant.revision, grant.expires_at));
  await database.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [workspace.id, operator.profile.account_id],
  );
  const rolePath =
    "platform/workspace-roles/" +
    workspace.id +
    "/" +
    operator.profile.account_id;
  await result(
    request(rolePath, current.cookie, "PUT", { role: "admin", revision: 0 }),
  );
  const proposed = await result(
    request("platform/ownership", current.cookie, "PUT", {
      action: "offer",
      revision: 1,
      nominee_id: successor.profile.account_id,
    }),
  );
  assert.equal(
    (await result(request("me", successor.cookie))).platform_ownership_role,
    "nominee",
  );
  assert.equal((await request(auditPath, successor.cookie)).status, 403);
  await result(
    request("platform/ownership", successor.cookie, "PUT", {
      action: "accept",
      revision: proposed.revision,
    }),
  );
  assert.equal((await request(auditPath, current.cookie)).status, 403);
  assert.equal(
    (await request(scopePath + "workspace", current.cookie)).status,
    403,
  );
  const audited = await result(request(auditPath, successor.cookie));
  assert.deepEqual(
    audited.items.map(({ kind }) => kind),
    [
      "accept",
      "offer",
      "workspace_role_changed",
      "delegation_revoked",
      "workspace_lifecycle",
      "delegation_granted",
      "bootstrap",
    ],
  );
  assert.equal(audited.items[2].scope_id, workspace.id);
  assert.equal(audited.items[2].account_id, operator.profile.account_id);
  assert.equal(audited.items[2].next_role, "admin");
  assert.equal(audited.items[2].actor_name, current.profile.name);
  assert.equal(audited.items[2].account_name, operator.profile.name);
  assert.equal(audited.items[2].scope_name, "Synthetic renamed studio");
  assert.equal(audited.items[4].next_state, "active");
  assert.equal(audited.items[4].account_id, null);
  assert.equal(
    audited.items.some(
      (item) => "operator_role" in item || "request_id" in item,
    ),
    false,
  );
  const after = encodeURIComponent(audited.items[4].event_key);
  assert.deepEqual(
    (await result(request(auditPath + "?after=" + after, successor.cookie)))
      .items,
    audited.items.slice(5),
  );
  assert.equal(
    (await request(auditPath + "?after=owner%3A0000000000", successor.cookie))
      .status,
    400,
  );
  await database.query(
    "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE digest=$1",
    [successor.digest],
  );
  assert.equal((await request(auditPath, successor.cookie)).status, 428);
  assert.equal(
    (await request(scopePath + "workspace", successor.cookie)).status,
    428,
  );

  await t.test(
    "OWN-03 · revisioned defaults only apply during new workspace creation",
    async () => {
      const defaults = "platform/workspace-defaults";
      const currentDefaults = () => request(defaults, successor.cookie);
      const configure = (body, key) =>
        request(defaults, successor.cookie, "PUT", body, key);
      assert.equal((await currentDefaults()).status, 428);
      const stepUp = await request(
        "auth/local/confirm",
        successor.cookie,
        "POST",
      );
      assert.equal(stepUp.status, 204);
      successor.cookie = stepUp.headers.get("set-cookie").split(";")[0];
      const empty = { revision: 0, modules: [], storage: null };
      assert.deepEqual(await result(currentDefaults()), empty);
      assert.equal((await request(defaults, current.cookie)).status, 403);
      assert.equal((await request(defaults, operator.cookie)).status, 403);
      await result(
        request(
          "platform/delegations/workspace_provisioner/" +
            operator.profile.account_id,
          successor.cookie,
          "PUT",
          {
            revision: 0,
            expected_expires_at: null,
            expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          },
        ),
      );

      const create = (name, key = randomUUID()) =>
        result(
          request(
            "platform/workspaces",
            operator.cookie,
            "POST",
            { name },
            key,
          ),
          201,
        );
      const workspaceConfiguration = async (id) =>
        (
          await database.query(
            `SELECT
        ARRAY(SELECT module FROM workspace_modules WHERE workspace_id=$1 ORDER BY module) AS modules,
        (SELECT quota_bytes::text FROM workspace_storage_policies WHERE workspace_id=$1) AS quota,
        (SELECT retention_days FROM workspace_storage_policies WHERE workspace_id=$1) AS retention,
        (SELECT workspace_defaults_revision FROM workspace_lifecycle_events WHERE workspace_id=$1 AND revision=1) AS applied`,
            [id],
          )
        ).rows[0];
      const old = await create("Draft before setting defaults");
      const original = await workspaceConfiguration(workspace.id);
      const blank = {
        modules: [],
        quota: null,
        retention: null,
        applied: null,
      };
      assert.deepEqual(await workspaceConfiguration(old.id), blank);
      assert.equal(
        (await configure({ ...empty, modules: ["calendar"] })).status,
        422,
      );
      assert.equal(
        (await configure({ ...empty, modules: ["storage"] })).status,
        422,
      );
      assert.equal(
        (await configure({ ...empty, modules: ["vault"] })).status,
        400,
      );
      assert.equal(
        (await configure({ ...empty, modules: ["notes", "notes"] })).status,
        400,
      );
      assert.equal(
        (
          await configure({
            ...empty,
            storage: { quota_bytes: "9223372036854775808", retention_days: 9 },
          })
        ).status,
        400,
      );
      assert.equal(
        (
          await configure({
            ...empty,
            storage: { quota_bytes: "12", retention_days: -1 },
          })
        ).status,
        400,
      );

      const explicit = {
        revision: 0,
        modules: ["tasks", "storage", "projects", "notes"],
        storage: { quota_bytes: "9007199254740993", retention_days: 37 },
      };
      const setupKey = randomUUID();
      const [set, replay] = await Promise.all([
        result(configure(explicit, setupKey)),
        result(configure(explicit, setupKey)),
      ]);
      assert.deepEqual(set, replay);
      assert.deepEqual(set, {
        ...explicit,
        revision: 1,
        modules: ["notes", "projects", "storage", "tasks"],
      });
      assert.equal((await configure(explicit)).status, 409);
      assert.equal(
        (await configure({ ...explicit, modules: ["projects"] }, setupKey))
          .status,
        409,
      );
      assert.deepEqual(await workspaceConfiguration(old.id), blank);
      assert.deepEqual(await workspaceConfiguration(workspace.id), original);

      const requestKey = randomUUID();
      const next = await create("Draft with settings", requestKey);
      assert.equal(next.state, "draft");
      assert.deepEqual(await workspaceConfiguration(next.id), {
        modules: set.modules,
        quota: explicit.storage.quota_bytes,
        retention: explicit.storage.retention_days,
        applied: 1,
      });
      assert.equal(
        (await request(`workspaces/${next.id}/overview`, operator.cookie))
          .status,
        403,
      );
      const cleared = await result(configure({ ...empty, revision: 1 }));
      assert.deepEqual(cleared, { ...empty, revision: 2 });
      assert.deepEqual(await create("Draft with settings", requestKey), next);
      assert.equal((await workspaceConfiguration(next.id)).applied, 1);
      assert.deepEqual(
        await workspaceConfiguration(
          (await create("Draft after clearing defaults")).id,
        ),
        { ...blank, applied: 2 },
      );
      const journal = await result(request(auditPath, successor.cookie));
      assert.deepEqual(
        journal.items
          .filter(({ kind }) => kind === "workspace_defaults_changed")
          .map(({ event_key }) => event_key),
        ["defaults:0000000002", "defaults:0000000001"],
      );
      assert.ok(
        (
          await result(
            request(
              auditPath + "?after=defaults%3A0000000002",
              successor.cookie,
            ),
          )
        ).items.some(({ event_key }) => event_key === "defaults:0000000001"),
      );
    },
  );
});
