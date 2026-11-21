import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";
import pg from "pg";
import { startLocalDatabase } from "../scripts/local-database.mjs";

test("FIN-01 and FIN-04 · personal expense drafts honor ownership, workspace scope, revisions and exact totals", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "forma-expenses-"));
  const origin = "http://127.0.0.1:55822";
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
  cluster = await startLocalDatabase(directory, 55821);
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
      DASHBOARD_LOCAL: "1",
      NODE_ENV: "test",
      API_PORT: "55822",
      PUBLIC_ORIGIN: origin,
    },
    stdio: ["ignore", "ignore", "inherit"],
  });

  function api(path, { cookie, method = "GET", body, key } = {}) {
    return fetch(origin + "/api/v1/" + path, {
      method,
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        ...(cookie && { Cookie: cookie }),
        ...(key && { "Idempotency-Key": key }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  async function json(response, status = 200) {
    const result = await response;
    assert.equal(result.status, status);
    return result.json();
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
    const { workspaces } = await json(api("me", { cookie }));
    return { id, cookie, workspaces };
  }

  const alice = await signIn();
  const bob = await signIn();
  const workspace = alice.workspaces.find(
    ({ name }) => name === "Studio Atlas",
  ).id;
  const disabled = alice.workspaces.find(
    ({ name }) => name === "Laboratorio",
  ).id;
  const secondTenant = bob.workspaces.find(
    ({ name }) => name === "Studio Atlas",
  ).id;
  const path = (id = workspace) => "workspaces/" + id + "/finance/expenses";
  assert.equal((await api(path())).status, 401);
  assert.equal((await api(path(disabled), alice)).status, 403);
  assert.equal((await api(path(secondTenant), alice)).status, 403);
  const overview = await json(
    api("workspaces/" + workspace + "/overview", alice),
  );
  assert.equal(overview.modules.finance, true);
  const deniedOverview = await json(
    api("workspaces/" + disabled + "/overview", alice),
  );
  assert.equal(deniedOverview.modules.finance, false);

  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2),($3,$4)",
    [workspace, bob.id, secondTenant, alice.id],
  );
  const fields = {
    spent_on: "2028-02-29",
    amount: "0.10",
    currency: "EUR",
    category: "Trasporti",
    description: "Biglietto sintetico",
  };
  const create = (
    body = fields,
    { actor = alice, tenant = workspace, key = randomUUID() } = {},
  ) => api(path(tenant), { ...actor, method: "POST", body, key });
  const list = (query = "", actor = alice, tenant = workspace) =>
    json(api(path(tenant) + query, actor));
  const update = (id, body, actor = alice) =>
    api(path() + "/" + id, { ...actor, method: "PUT", body });
  const key = randomUUID();
  assert.equal(
    (await api(path(), { ...alice, method: "POST", body: fields })).status,
    400,
  );
  for (const invalid of [
    { spent_on: "2027-02-29" },
    { spent_on: "0000-01-01" },
    { amount: "0.00" },
    { amount: 0.1 },
    { amount: "1e3" },
    { amount: "1.123" },
    { currency: "EUR", amount: "1000000000000000000" },
    { currency: "JPY", amount: "1.2" },
    { currency: "ZZZ" },
    { category: "  " },
    { description: "Invalid\0text" },
  ])
    assert.equal(
      (await create({ ...fields, ...invalid }, { key })).status,
      400,
    );
  for (const query of [
    "?from=2028-02-30",
    "?from=2028-03-01&to=2028-02-29",
    "?currency=ZZZ",
    "?currency=EUR&currency=USD",
  ])
    assert.equal((await api(path() + query, alice)).status, 400);

  const [first, replay] = await Promise.all([
    json(create(fields, { key }), 201),
    json(create({ ...fields, amount: "0.1" }, { key }), 201),
  ]);
  assert.deepEqual(replay, first);
  assert.equal(
    (await create({ ...fields, amount: "0.11" }, { key })).status,
    409,
  );
  assert.deepEqual(await json(api(path() + "/" + first.id, alice)), {
    ...fields,
    id: first.id,
    amount: "0.1",
    revision: 1,
    status: "draft",
  });
  const competing = await Promise.all(
    ["A", "B"].map((suffix) =>
      update(first.id, {
        ...fields,
        description: fields.description + " " + suffix,
        revision: 1,
      }),
    ),
  );
  assert.deepEqual(competing.map(({ status }) => status).sort(), [200, 409]);
  const saved = await json(competing.find(({ ok }) => ok));
  assert.equal(saved.revision, 2);
  assert.equal(saved.amount, "0.1");
  assert.deepEqual(await json(create(fields, { key }), 201), first);
  assert.equal(
    (await update(first.id, { ...fields, revision: 1 })).status,
    409,
  );

  const bobsDraft = await json(
    create({ ...fields, amount: "99" }, { actor: bob, key }),
    201,
  );
  const otherDraft = await json(
    create({ ...fields, amount: "88" }, { tenant: secondTenant, key }),
    201,
  );
  assert.notEqual(bobsDraft.id, first.id);
  assert.notEqual(otherDraft.id, first.id);
  assert.deepEqual(
    (await list("", bob)).items.map(({ id }) => id),
    [bobsDraft.id],
  );
  assert.deepEqual(
    (await list("", alice, secondTenant)).items.map(({ id }) => id),
    [otherDraft.id],
  );
  assert.equal((await api(path() + "/" + first.id, bob)).status, 404);
  assert.equal(
    (await update(first.id, { ...fields, revision: 2 }, bob)).status,
    404,
  );
  assert.equal((await api(path() + "/" + bobsDraft.id, alice)).status, 404);
  assert.equal(
    (await api(path(secondTenant) + "/" + first.id, alice)).status,
    404,
  );
  assert.equal((await list("?before=" + bobsDraft.id)).items.length, 0);

  const otherFields = [
    { ...fields, amount: "999999999999999999.89" },
    { ...fields, amount: "0.01" },
    { ...fields, amount: "11", currency: "JPY" },
    { ...fields, amount: "2.345", currency: "KWD", spent_on: "2028-03-01" },
  ];
  for (const expenses of otherFields) await json(create(expenses), 201);
  assert.deepEqual((await list()).totals, [
    { currency: "EUR", amount: "1000000000000000000" },
    { currency: "JPY", amount: "11" },
    { currency: "KWD", amount: "2.345" },
  ]);
  const filtered = await list("?from=2028-02-29&to=2028-02-29&currency=EUR");
  assert.equal(filtered.items.length, 3);
  assert.deepEqual(filtered.totals, [
    { currency: "EUR", amount: "1000000000000000000" },
  ]);

  for (let n = 0; n < 18; n++)
    await json(
      create({
        ...fields,
        description: "Pagination " + n,
        currency: "USD",
        amount: "0.01",
      }),
      201,
    );
  const firstPage = await list();
  assert.equal(firstPage.items.length, 20);
  assert.ok(firstPage.next);
  const secondPage = await list("?before=" + firstPage.next);
  assert.equal(secondPage.items.length, 3);
  assert.equal(secondPage.next, null);
  assert.equal(
    new Set([...firstPage.items, ...secondPage.items].map(({ id }) => id)).size,
    23,
  );
  assert.deepEqual(firstPage.totals, secondPage.totals);
  assert.deepEqual(firstPage.totals.at(-1), {
    currency: "USD",
    amount: "0.18",
  });

  assert.equal(
    (await runtime.query("SELECT id FROM expense_drafts")).rowCount,
    0,
  );
  async function scopedAs(actor, run) {
    await runtime.query("BEGIN");
    try {
      await runtime.query(
        "SELECT set_config('app.workspace_id',$1,true),set_config('app.user_id',$2,true)",
        [workspace, actor.id],
      );
      await run();
    } finally {
      await runtime.query("ROLLBACK");
    }
  }
  await scopedAs(bob, async () => {
    assert.deepEqual(
      (await runtime.query("SELECT id FROM expense_drafts")).rows,
      [{ id: bobsDraft.id }],
    );
    assert.equal(
      (
        await runtime.query(
          "UPDATE expense_drafts SET category='Attempt' WHERE id=$1",
          [first.id],
        )
      ).rowCount,
      0,
    );
    await assert.rejects(
      runtime.query(
        "INSERT INTO expense_drafts(workspace_id,id,owner_id,spent_on,amount,currency,category,description) VALUES($1,$2,$3,'2028-02-29',1,'EUR','Test','Test')",
        [workspace, randomUUID(), alice.id],
      ),
      { code: "42501" },
    );
  });
  await scopedAs(alice, async () => {
    assert.equal(
      (await runtime.query("SELECT id FROM expense_drafts")).rowCount,
      23,
    );
    await assert.rejects(
      runtime.query("UPDATE expense_drafts SET owner_id=$1 WHERE id=$2", [
        bob.id,
        first.id,
      ]),
      { code: "42501" },
    );
  });
  await owner.query(
    "UPDATE memberships SET active=false WHERE workspace_id=$1 AND user_id=$2",
    [workspace, bob.id],
  );
  assert.equal((await api(path(), bob)).status, 403);
  assert.deepEqual((await list("", bob, secondTenant)).items, []);
  await scopedAs(bob, async () => {
    assert.equal(
      (await runtime.query("SELECT id FROM expense_drafts")).rowCount,
      0,
    );
  });
  await owner.query(
    "DELETE FROM workspace_modules WHERE workspace_id=$1 AND module='finance'",
    [workspace],
  );
  assert.equal((await api(path(), alice)).status, 403);
  assert.equal((await create()).status, 403);
  await scopedAs(alice, async () => {
    assert.equal(
      (await runtime.query("SELECT id FROM expense_drafts")).rowCount,
      0,
    );
    assert.equal(
      (
        await runtime.query(
          "SELECT resource_id FROM create_requests WHERE operation='expense'",
        )
      ).rowCount,
      0,
    );
  });
  await owner.query("INSERT INTO workspace_modules VALUES($1,'finance')", [
    workspace,
  ]);
  assert.equal((await json(api(path() + "/" + first.id, alice))).revision, 2);
});
