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

test("OWN-02 and AC-04 · the current Owner manages only explicit expiring platform grants", async (t) => {
  const directory = await mkdtemp(
    join(tmpdir(), "forma-platform-delegations-"),
  );
  const origin = "http://127.0.0.1:25949";
  const path = "/platform/delegations/";
  let cluster, child, migrationOwner, runtime;
  t.after(async () => {
    if (child?.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    await Promise.all([migrationOwner?.end(), runtime?.end()]);
    await cluster?.stop();
    await rm(directory, { recursive: true, force: true });
  });
  cluster = await startLocalDatabase(directory, 25948);
  const keys = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const ownerUrl = new URL(cluster.url);
  ownerUrl.username = "local_owner";
  ownerUrl.password = keys.admin;
  migrationOwner = new pg.Client({ connectionString: ownerUrl.href });
  runtime = new pg.Client({ connectionString: cluster.url });
  await Promise.all([migrationOwner.connect(), runtime.connect()]);
  child = spawn(process.execPath, ["dist/main.js"], {
    env: {
      ...process.env,
      DATABASE_URL: cluster.url,
      API_PORT: "25949",
      PUBLIC_ORIGIN: origin,
      DASHBOARD_LOCAL: "1",
      NODE_ENV: "test",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });

  async function api(resource, actor, { method = "GET", body, key } = {}) {
    return fetch(origin + "/api/v1" + resource, {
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
  for (let attempt = 0; attempt < 100; attempt++) {
    if (
      await api("/auth/mode").then(
        (response) => response.ok,
        () => false,
      )
    )
      break;
    await wait(50);
  }
  async function signIn() {
    const response = await api("/auth/local", null, { method: "POST" });
    assert.equal(response.status, 201);
    const cookie = response.headers.get("set-cookie").split(";")[0];
    const digest = createHash("sha256")
      .update(cookie.split("=")[1])
      .digest("hex");
    const {
      rows: [{ user_id: id }],
    } = await migrationOwner.query(
      "SELECT user_id FROM sessions WHERE digest=$1",
      [digest],
    );
    const { workspaces } = await result(api("/me", { cookie }));
    return { id, digest, cookie, workspaces };
  }
  function list(kind, scope, actor, after) {
    const search = new URLSearchParams();
    if (scope) search.set("scope_id", scope);
    if (after) search.set("after", after);
    return api(path + kind + (search.size ? "?" + search : ""), actor);
  }
  function change(kind, target, actor, body, key = randomUUID()) {
    return api(path + kind + "/" + target, actor, { method: "PUT", body, key });
  }

  const owner = await signIn();
  const delegate = await signIn();
  const peer = await signIn();
  const [workspace, secondWorkspace] = peer.workspaces;
  const {
    rows: [{ id: holding }],
  } = await migrationOwner.query(
    "INSERT INTO holdings(name,lifecycle) VALUES('Synthetic governance holding','active') RETURNING id",
  );
  const previousMinute = new Date(Date.now() - 60_000).toISOString();
  const expiry = new Date(Date.now() + 3_600_000).toISOString();
  const expiryWithMicros = expiry.slice(0, -1) + "123Z";
  const laterExpiry = new Date(Date.now() + 7_200_000).toISOString();
  const issue = {
    scope_id: workspace.id,
    revision: 0,
    expected_expires_at: null,
    expires_at: expiryWithMicros,
  };
  const issueKey = randomUUID();

  assert.equal((await list("workspace_operator", workspace.id)).status, 401);
  assert.equal(
    (await list("workspace_operator", workspace.id, owner)).status,
    403,
  );
  assert.equal(
    (await change("workspace_operator", delegate.id, owner, issue)).status,
    403,
  );
  await migrationOwner.query("SELECT bootstrap_platform_owner($1::uuid)", [
    owner.id,
  ]);
  assert.equal(
    (await list("workspace_operator", workspace.id, delegate)).status,
    403,
  );
  assert.equal(
    (await change("workspace_operator", delegate.id, peer, issue)).status,
    403,
  );
  assert.deepEqual(
    await result(list("workspace_operator", workspace.id, owner)),
    {
      items: [],
      next: null,
    },
  );
  assert.equal((await api("/platform/workspaces", owner)).status, 403);
  assert.equal((await list("workspace_operator", null, owner)).status, 400);
  assert.equal(
    (await list("workspace_provisioner", workspace.id, owner)).status,
    400,
  );
  assert.equal(
    (await list("workspace_operator", randomUUID(), owner)).status,
    404,
  );
  assert.equal((await list("hidden_role", workspace.id, owner)).status, 400);
  assert.equal(
    (await change("workspace_operator", owner.id, owner, issue)).status,
    403,
  );
  assert.equal(
    (await change("workspace_operator", randomUUID(), owner, issue)).status,
    404,
  );
  assert.equal(
    (
      await change("workspace_operator", delegate.id, owner, {
        ...issue,
        expires_at: previousMinute,
      })
    ).status,
    422,
  );
  assert.equal(
    (
      await change(
        "workspace_operator",
        delegate.id,
        owner,
        issue,
        "invalid-key",
      )
    ).status,
    400,
  );

  await migrationOwner.query(
    "UPDATE sessions SET membership_mfa=false WHERE digest=$1",
    [owner.digest],
  );
  assert.equal(
    (await list("workspace_operator", workspace.id, owner)).status,
    428,
  );
  assert.equal(
    (await change("workspace_operator", delegate.id, owner, issue)).status,
    428,
  );
  await migrationOwner.query(
    "UPDATE sessions SET membership_mfa=true,authenticated_at=now()-interval '11 minutes' WHERE digest=$1",
    [owner.digest],
  );
  assert.equal(
    (await list("workspace_operator", workspace.id, owner)).status,
    428,
  );
  const {
    rows: [{ authentication_expires_at: authenticationExpiresAt }],
  } = await migrationOwner.query(
    `UPDATE sessions SET authenticated_at=clock_timestamp()-interval '9 minutes 56 seconds'
     WHERE digest=$1 RETURNING authenticated_at+interval '10 minutes' AS authentication_expires_at`,
    [owner.digest],
  );
  await migrationOwner.query("BEGIN");
  let blockedIssue;
  try {
    await migrationOwner.query(
      "SELECT id FROM identities WHERE id=$1 FOR UPDATE",
      [delegate.id],
    );
    blockedIssue = change("workspace_operator", delegate.id, owner, issue);
    let waiting = false;
    for (let attempt = 0; attempt < 40 && !waiting; attempt++) {
      await migrationOwner.query("SELECT pg_stat_clear_snapshot()");
      ({
        rows: [{ waiting }],
      } = await migrationOwner.query(
        `SELECT EXISTS(SELECT FROM pg_stat_activity
          WHERE query LIKE 'SELECT * FROM change_platform_delegation(%' AND wait_event_type='Lock') AS waiting`,
      ));
      if (!waiting) await wait(25);
    }
    assert.ok(
      waiting,
      "Delegation issuance waited on the recipient identity row",
    );
    await wait(
      Math.max(0, authenticationExpiresAt.getTime() - Date.now()) + 50,
    );
  } finally {
    await migrationOwner.query("ROLLBACK");
  }
  assert.equal((await blockedIssue).status, 428);
  await migrationOwner.query(
    "UPDATE sessions SET authenticated_at=now() WHERE digest=$1",
    [owner.digest],
  );
  assert.deepEqual(
    (await result(list("workspace_operator", workspace.id, owner))).items,
    [],
  );

  const [first, replay] = await Promise.all([
    result(change("workspace_operator", delegate.id, owner, issue, issueKey)),
    result(change("workspace_operator", delegate.id, owner, issue, issueKey)),
  ]);
  assert.deepEqual(first, {
    account_id: delegate.id,
    expires_at: expiryWithMicros,
    revision: 1,
  });
  assert.deepEqual(replay, first);
  assert.equal(
    (
      await change(
        "workspace_operator",
        delegate.id,
        owner,
        { ...issue, expires_at: laterExpiry },
        issueKey,
      )
    ).status,
    409,
  );
  assert.equal(
    (await change("workspace_operator", delegate.id, owner, issue)).status,
    409,
  );
  assert.deepEqual(
    await result(list("workspace_operator", workspace.id, owner)),
    {
      items: [{ ...first, account_name: "Studio" }],
      next: null,
    },
  );
  assert.deepEqual(
    await result(list("workspace_operator", secondWorkspace.id, owner)),
    {
      items: [],
      next: null,
    },
  );

  const workspacePath = "/workspaces/" + workspace.id;
  const note = await result(
    api(workspacePath + "/notes", peer, {
      method: "POST",
      body: {
        title: "Synthetic private governance test",
        content: "Private fixture",
      },
    }),
    201,
  );
  assert.equal(
    (await api(workspacePath + "/notes/" + note.id, owner)).status,
    403,
  );
  assert.equal(
    (await api(workspacePath + "/notes/" + note.id, delegate)).status,
    403,
  );
  const workspaceList = await result(api("/platform/workspaces", delegate));
  assert.deepEqual(
    workspaceList.items.map(({ id }) => id),
    [workspace.id],
  );
  assert.equal(
    (
      await api("/platform/workspaces/" + secondWorkspace.id, delegate, {
        method: "PUT",
        body: {
          revision: 1,
          name: "Synthetic invalid change",
          state: "active",
        },
      })
    ).status,
    403,
  );
  const revoke = {
    ...issue,
    revision: 1,
    expected_expires_at: expiryWithMicros,
    expires_at: null,
  };
  const [revokeResult, competing] = await Promise.all([
    change("workspace_operator", delegate.id, owner, revoke),
    change("workspace_operator", delegate.id, owner, revoke),
  ]);
  assert.deepEqual([revokeResult.status, competing.status].sort(), [200, 409]);
  assert.equal((await api("/platform/workspaces", delegate)).status, 403);
  const revoked = { account_id: delegate.id, expires_at: null, revision: 2 };
  assert.deepEqual(
    (await result(list("workspace_operator", workspace.id, owner))).items,
    [{ ...revoked, account_name: "Studio" }],
  );
  assert.deepEqual(
    await result(
      change("workspace_operator", delegate.id, owner, issue, issueKey),
    ),
    first,
  );
  assert.equal((await api("/platform/workspaces", delegate)).status, 403);

  for (const [kind, scope, route] of [
    [
      "workspace_audit_reader",
      workspace.id,
      "/platform/workspaces/" + workspace.id + "/audit",
    ],
    ["workspace_recovery_reader", workspace.id, "/platform/recovery"],
    ["holding_operator", holding, "/platform/holdings"],
    [
      "holding_audit_reader",
      holding,
      "/platform/holdings/" + holding + "/audit",
    ],
    ["workspace_provisioner", null, "/platform/workspaces"],
    ["holding_provisioner", null, "/platform/holdings"],
  ]) {
    assert.equal((await api(route, delegate)).status, 403, kind);
    const current = await result(
      change(kind, delegate.id, owner, {
        ...issue,
        scope_id: scope,
        expires_at: expiry,
      }),
    );
    assert.equal((await api(route, delegate)).status, 200, kind);
    assert.deepEqual((await result(list(kind, scope, owner))).items, [
      { ...current, account_name: "Studio" },
    ]);
    await result(
      change(kind, delegate.id, owner, {
        scope_id: scope,
        revision: current.revision,
        expected_expires_at: current.expires_at,
        expires_at: null,
      }),
    );
    assert.equal((await api(route, delegate)).status, 403, kind);
  }
  await migrationOwner.query(
    "INSERT INTO platform_workspace_operators(workspace_id,operator_id,expires_at) VALUES($1,$2,$3)",
    [workspace.id, delegate.id, expiryWithMicros],
  );
  assert.equal(
    (
      await change("workspace_operator", delegate.id, owner, {
        ...issue,
        revision: revoked.revision,
        expires_at: laterExpiry,
      })
    ).status,
    409,
  );
  await migrationOwner.query(
    "UPDATE identities SET enabled=false WHERE id=$1",
    [delegate.id],
  );
  assert.equal(
    (
      await change("workspace_operator", delegate.id, owner, {
        ...issue,
        revision: revoked.revision,
        expected_expires_at: expiryWithMicros,
        expires_at: laterExpiry,
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await result(
        change("workspace_operator", delegate.id, owner, {
          ...issue,
          revision: revoked.revision,
          expected_expires_at: expiryWithMicros,
          expires_at: null,
        }),
      )
    ).revision,
    3,
  );

  await assert.rejects(
    runtime.query("SELECT * FROM platform_delegation_events"),
    { code: "42501" },
  );
  await assert.rejects(
    runtime.query("DELETE FROM platform_workspace_operators"),
    { code: "42501" },
  );
  await assert.rejects(
    runtime.query(
      "SELECT platform_delegation_location('workspace_provisioner',NULL)",
    ),
    { code: "42501" },
  );
  const { rows: events } = await migrationOwner.query(
    `SELECT actor_id,workspace_id,holding_id,account_id,revision
     FROM platform_delegation_events
     WHERE kind='workspace_operator' ORDER BY revision`,
  );
  assert.deepEqual(
    events,
    [1, 2, 3].map((revision) => ({
      actor_id: owner.id,
      workspace_id: workspace.id,
      holding_id: null,
      account_id: delegate.id,
      revision,
    })),
  );

  await migrationOwner.query(
    `WITH accounts AS (
       INSERT INTO identities(issuer,subject,name)
       SELECT 'synthetic-delegation-test',gen_random_uuid()::text,'Synthetic grant recipient'
       FROM generate_series(1,51) RETURNING id
     )
     INSERT INTO platform_workspace_audit_readers(workspace_id,reader_id,expires_at)
     SELECT $1,id,$2 FROM accounts`,
    [secondWorkspace.id, previousMinute],
  );
  const firstPage = await result(
    list("workspace_audit_reader", secondWorkspace.id, owner),
  );
  assert.equal(firstPage.items.length, 50);
  assert.equal(firstPage.next, firstPage.items.at(-1)?.account_id);
  const lastPage = await result(
    list("workspace_audit_reader", secondWorkspace.id, owner, firstPage.next),
  );
  assert.equal(lastPage.items.length, 1);
  assert.equal(lastPage.next, null);
  assert.ok(lastPage.items[0].account_id > firstPage.next);
  assert.equal(lastPage.items[0].revision, 0);

  await result(
    api("/platform/ownership", owner, {
      method: "PUT",
      key: randomUUID(),
      body: { action: "offer", revision: 1, nominee_id: peer.id },
    }),
  );
  assert.equal(
    (await list("workspace_operator", workspace.id, peer)).status,
    403,
  );
  await result(
    api("/platform/ownership", peer, {
      method: "PUT",
      key: randomUUID(),
      body: { action: "accept", revision: 2 },
    }),
  );
  assert.equal(
    (await list("workspace_operator", workspace.id, owner)).status,
    403,
  );
  assert.equal(
    (await change("workspace_operator", delegate.id, owner, issue, issueKey))
      .status,
    403,
  );
  assert.deepEqual(
    (await result(list("workspace_operator", workspace.id, peer))).items,
    [{ ...revoked, revision: 3, account_name: "Studio" }],
  );
});
