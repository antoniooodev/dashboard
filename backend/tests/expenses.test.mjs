import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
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
  const origin = "http://127.0.0.1:25822";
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
  cluster = await startLocalDatabase(directory, 25821);
  const keys = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const ownerUrl = new URL(cluster.url);
  ownerUrl.username = "local_owner";
  ownerUrl.password = keys.admin;
  owner = new pg.Client({ connectionString: ownerUrl.href });
  runtime = new pg.Client({ connectionString: cluster.url });
  await Promise.all([owner.connect(), runtime.connect()]);
  child = spawn(process.execPath, ["dist/main.js"], {
    env: {
      ...process.env,
      DATABASE_URL: cluster.url,
      DASHBOARD_LOCAL: "1",
      NODE_ENV: "test",
      API_PORT: "25822",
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
  await t.test(
    "FIN-01 · the summary adds recent own expenses, currency by currency",
    async () => {
      const summary = (actor = alice, tenant = workspace) =>
        json(api(path(tenant) + "/summary", actor));
      const {
        rows: [{ month, first, before, old }],
      } = await owner.query(
        `SELECT to_char(current_date,'YYYY-MM') AS month,
           to_char(date_trunc('month',current_date),'YYYY-MM-DD') AS first,
           to_char(date_trunc('month',current_date)-interval '1 month','YYYY-MM-DD') AS before,
           to_char(date_trunc('month',current_date)-interval '6 months','YYYY-MM-DD') AS old`,
      );
      assert.deepEqual(await summary(), { month, months: [], categories: [] });
      const made = [];
      for (const [spent_on, amount, currency, category] of [
        [first, "10.10", "EUR", "Viaggi"],
        [first, "0.20", "EUR", "Vitto"],
        [first, "7.00", "CHF", "Viaggi"],
        [before, "5.00", "EUR", "Viaggi"],
        [old, "900.00", "EUR", "Viaggi"],
      ])
        made.push(
          await json(
            create({ ...fields, spent_on, amount, currency, category }),
            201,
          ),
        );
      await json(create({ ...fields, spent_on: first }, { actor: bob }), 201);
      const { months, categories } = await summary();
      assert.deepEqual(months, [
        { month: before.slice(0, 7), currency: "EUR", amount: "5", count: 1 },
        { month, currency: "CHF", amount: "7", count: 1 },
        { month, currency: "EUR", amount: "10.3", count: 2 },
      ]);
      assert.deepEqual(
        categories.map((entry) => Object.values(entry).join(" ")),
        ["Viaggi EUR 15.1", "Viaggi CHF 7", "Vitto EUR 0.2"],
      );
      // A colleague reads only the own one, and another workspace has none.
      assert.deepEqual(
        (await summary(bob)).months.map(({ count }) => count),
        [1],
      );
      assert.deepEqual((await summary(alice, secondTenant)).months, []);
      assert.equal((await api(path() + "/summary")).status, 401);
      assert.equal((await api(path(disabled) + "/summary", alice)).status, 403);
      await owner.query("DELETE FROM expense_drafts WHERE workspace_id=$1", [
        workspace,
      ]);
    },
  );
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
    "?q=one&q=two",
    "?q=%00",
    "?q=" + "a".repeat(161),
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
    {
      ...fields,
      amount: "2.345",
      currency: "KWD",
      category: "Trasferte",
      spent_on: "2028-03-01",
    },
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
  const categoryQuery = "?q=%20tRaSpOrTi%20";
  const categoryPage = await list(categoryQuery);
  assert.equal(categoryPage.items.length, 20);
  assert.ok(categoryPage.next);
  const categoryTail = await list(
    categoryQuery + "&before=" + categoryPage.next,
  );
  const categoryItems = [...categoryPage.items, ...categoryTail.items];
  assert.equal(new Set(categoryItems.map(({ id }) => id)).size, 22);
  assert.ok(categoryItems.every(({ category }) => category === "Trasporti"));
  assert.deepEqual(categoryTail.totals, categoryPage.totals);
  assert.deepEqual(
    categoryPage.totals,
    firstPage.totals.filter(({ currency }) => currency !== "KWD"),
  );
  const descriptionQuery = "?q=PaGiNaTiOn&currency=USD&to=2028-02-29";
  const descriptionMatch = await list(descriptionQuery);
  assert.equal(descriptionMatch.items.length, 18);
  assert.deepEqual(descriptionMatch.totals, [
    { currency: "USD", amount: "0.18" },
  ]);
  assert.deepEqual((await list("?q=%25")).items, []);
  const unrelatedCursor = firstPage.items.find(({ description }) =>
    description.startsWith("Pagination "),
  ).id;
  assert.deepEqual(
    (await list("?q=Biglietto&before=" + unrelatedCursor)).items,
    [],
  );
  assert.deepEqual(
    (await list(categoryQuery, bob)).items.map(({ id }) => id),
    [bobsDraft.id],
  );
  assert.deepEqual(
    (await list(categoryQuery, alice, secondTenant)).items.map(({ id }) => id),
    [otherDraft.id],
  );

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

  await t.test(
    "FIN-02 and FIN-04 · project references preserve private draft scope",
    async () => {
      const projects = (tenant = workspace) =>
        json(api(path(tenant) + "/project-options", alice));
      const draft = (id, actor = alice) => api(path() + "/" + id, actor);
      const filter = (project) => "?project_id=" + project.id;
      const overview = (project, actor = alice) =>
        api(
          "workspaces/" + workspace + "/projects/" + project.id + "/overview",
          actor,
        );
      const [project, replacement] = await projects();
      const [foreign] = await projects(secondTenant);
      assert.notEqual(project.id, foreign.id);
      assert.equal(
        (await api(path(disabled) + "/project-options", alice)).status,
        403,
      );
      assert.equal(
        (await api(path() + "?project_id=invalid", alice)).status,
        400,
      );
      assert.equal(
        (await create({ ...fields, project_id: foreign.id })).status,
        400,
      );
      assert.equal(
        (await create({ ...fields, project_id: ["invalid"] })).status,
        400,
      );

      const linkKey = randomUUID();
      const { id } = await json(
        create({ ...fields, project_id: project.id }, { key: linkKey }),
        201,
      );
      assert.deepEqual(
        await json(
          create(
            { ...fields, project_id: project.id.toUpperCase() },
            { key: linkKey },
          ),
          201,
        ),
        { id },
      );
      assert.equal((await create(fields, { key: linkKey })).status, 409);
      assert.deepEqual((await json(draft(id))).project, project);

      await owner.query(
        "UPDATE memberships SET active=true WHERE workspace_id=$1 AND user_id=$2",
        [workspace, bob.id],
      );
      assert.equal((await draft(id, bob)).status, 404);
      assert.equal(
        (await update(id, { ...fields, project_id: null, revision: 1 }, bob))
          .status,
        404,
      );
      const bobLinked = await json(
        create(
          { ...fields, project_id: project.id, amount: "99" },
          { actor: bob },
        ),
        201,
      );
      assert.deepEqual(
        (await list(filter(project), bob)).items.map(({ id }) => id),
        [bobLinked.id],
      );

      for (let index = 0; index < 21; index++)
        await json(
          create({
            ...fields,
            description: "Project pagination " + index,
            amount: "0.01",
            project_id: project.id,
          }),
          201,
        );
      const page = await list(filter(project) + "&currency=EUR");
      const remainder = await list(
        filter(project) + "&currency=EUR&before=" + page.next,
      );
      assert.equal(page.items.length, 20);
      assert.equal(remainder.items.length, 2);
      assert.equal(remainder.next, null);
      assert.equal(
        new Set([...page.items, ...remainder.items].map(({ id }) => id)).size,
        22,
      );
      assert.deepEqual(page.totals, [{ currency: "EUR", amount: "0.31" }]);
      assert.deepEqual(page.totals, remainder.totals);
      await json(
        create({
          ...fields,
          currency: "USD",
          amount: "0.19",
          project_id: project.id,
        }),
        201,
      );
      assert.deepEqual((await json(overview(project))).expenseTotals, [
        { currency: "EUR", amount: "0.31" },
        { currency: "USD", amount: "0.19" },
      ]);
      assert.deepEqual((await json(overview(project, bob))).expenseTotals, [
        { currency: "EUR", amount: "99" },
      ]);
      assert.equal((await overview(foreign)).status, 404);
      await owner.query(
        "DELETE FROM workspace_modules WHERE workspace_id=$1 AND module='finance'",
        [workspace],
      );
      assert.deepEqual((await json(overview(project))).expenseTotals, []);
      await owner.query("INSERT INTO workspace_modules VALUES($1,'finance')", [
        workspace,
      ]);
      assert.deepEqual((await list(filter(foreign))).items, []);
      assert.equal(
        (await list(filter(replacement) + "&before=" + page.next)).items.length,
        0,
      );

      await scopedAs(alice, async () => {
        await assert.rejects(
          runtime.query("UPDATE expense_drafts SET project_id=$1 WHERE id=$2", [
            foreign.id,
            id,
          ]),
          { code: "PT400" },
        );
      });
      const relink = await json(
        update(id, { ...fields, project_id: replacement.id, revision: 1 }),
      );
      assert.equal(relink.revision, 2);
      assert.deepEqual(relink.project, replacement);
      assert.equal(
        (await update(id, { ...fields, project_id: null, revision: 1 })).status,
        409,
      );

      await owner.query(
        "DELETE FROM workspace_modules WHERE workspace_id=$1 AND module='projects'",
        [workspace],
      );
      assert.deepEqual(await projects(), []);
      assert.deepEqual(await list(filter(replacement)), {
        items: [],
        next: null,
        totals: [],
      });
      assert.equal("project" in (await json(draft(id))), false);
      assert.equal(
        (await create({ ...fields, project_id: project.id }, { key: linkKey }))
          .status,
        400,
      );
      assert.equal(
        (await update(id, { ...fields, project_id: null, revision: 2 })).status,
        400,
      );
      const legacyEdit = await json(update(id, { ...fields, revision: 2 }));
      assert.equal("project" in legacyEdit, false);
      assert.equal(legacyEdit.revision, 3);
      await owner.query("INSERT INTO workspace_modules VALUES($1,'projects')", [
        workspace,
      ]);
      assert.deepEqual((await json(draft(id))).project, replacement);
      const cleared = await json(
        update(id, { ...fields, project_id: null, revision: 3 }),
      );
      assert.equal("project" in cleared, false);
      assert.equal(cleared.revision, 4);
    },
  );

  await t.test(
    "FIN-02/03 · configured claims enforce delegated review, revisions and current access",
    async () => {
      const peer = await signIn();
      await owner.query(
        "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
        [workspace, peer.id],
      );
      const options = (actor = alice, tenant = workspace) =>
        api(path(tenant) + "/claim-options", actor);
      const queue = (actor = bob, cursor = "") =>
        api(path() + "/claims" + cursor, actor);
      const claim = (id, actor = alice, tenant = workspace) =>
        api(path(tenant) + "/" + id + "/claim", actor);
      const submit = ({
        id = first.id,
        actor = alice,
        tenant = workspace,
        key = randomUUID(),
        ...body
      } = {}) =>
        api(path(tenant) + "/" + id + "/claim", {
          ...actor,
          method: "POST",
          key,
          body: {
            revision: 2,
            approver_id: bob.id,
            cost_center_code: "TRAVEL",
            ...body,
          },
        });
      const change = (
        action,
        revision,
        {
          id = first.id,
          actor = bob,
          key = randomUUID(),
          reason = "Synthetic review",
        } = {},
      ) =>
        api(path() + "/" + id + "/claim", {
          ...actor,
          method: "PUT",
          key,
          body: { action, revision, reason },
        });
      assert.deepEqual(await json(options()), {
        enabled: false,
        receipt_policy: null,
        cost_center_required: false,
        allow_cancel: false,
        allow_reimbursement: false,
        can_review: false,
        approvers: [],
        cost_centers: [],
        limits: [],
      });
      assert.equal((await queue()).status, 403);
      assert.equal((await submit()).status, 422);
      assert.equal((await options(peer, secondTenant)).status, 403);

      await owner.query(
        `INSERT INTO finance_workflow_policies
           (workspace_id,receipt_policy,cost_center_required,allow_cancel,allow_reimbursement)
         VALUES($1,'required',true,true,true),($2,'none',true,false,false)`,
        [workspace, secondTenant],
      );
      await owner.query(
        "INSERT INTO finance_allowed_currencies(workspace_id,currency,max_amount) VALUES($1,'EUR',0.10),($1,'USD',NULL),($2,'EUR',100)",
        [workspace, secondTenant],
      );
      await owner.query(
        `INSERT INTO finance_cost_centers(workspace_id,code,name,active)
         VALUES($1,'TRAVEL','Trasferte',true),($1,'INACTIVE','Chiuse',false),
               ($2,'FOREIGN','Centro di altra società',true)`,
        [workspace, secondTenant],
      );
      await owner.query(
        `INSERT INTO finance_approver_delegations(workspace_id,user_id,expires_at,can_reimburse)
         VALUES($1,$2,now()+interval '1 hour',true),($1,$3,now()+interval '1 hour',false),
               ($1,$4,now()-interval '1 hour',true)`,
        [workspace, bob.id, alice.id, peer.id],
      );
      assert.equal((await json(options())).receipt_policy, "required");
      assert.equal((await submit()).status, 422);
      await owner.query(
        "UPDATE finance_workflow_policies SET receipt_policy='none' WHERE workspace_id=$1",
        [workspace],
      );
      const config = await json(options());
      assert.deepEqual(
        await json(options(alice, workspace.toUpperCase())),
        config,
      );
      assert.equal(config.enabled, true);
      assert.equal(config.can_review, true);
      assert.deepEqual(
        config.approvers.map(({ id }) => id),
        [bob.id],
      );
      assert.deepEqual(config.cost_centers, [
        { code: "TRAVEL", name: "Trasferte" },
      ]);
      assert.deepEqual(config.limits, [
        { currency: "EUR", max_amount: "0.1" },
        { currency: "USD", max_amount: null },
      ]);

      assert.equal((await submit({ key: "invalid" })).status, 400);
      assert.equal((await submit({ revision: 1 })).status, 409);
      assert.equal((await submit({ cost_center_code: " " })).status, 400);
      for (const cost_center_code of [null, "INACTIVE", "FOREIGN"])
        assert.equal((await submit({ cost_center_code })).status, 422);
      for (const approver_id of [alice.id, peer.id, randomUUID()])
        assert.equal((await submit({ approver_id })).status, 403);
      assert.equal((await submit({ actor: peer })).status, 404);
      assert.equal((await submit({ tenant: secondTenant })).status, 404);
      assert.equal((await claim(first.id)).status, 404);
      for (const body of [
        { ...fields, amount: "0.11" },
        { ...fields, amount: "1", currency: "JPY" },
      ]) {
        const { id } = await json(create(body), 201);
        assert.equal((await submit({ id, revision: 1 })).status, 422);
      }

      const submissionKey = randomUUID();
      const [submitted, replayed] = await Promise.all([
        json(submit({ key: submissionKey, cost_center_code: "travel" }), 201),
        json(submit({ key: submissionKey }), 201),
      ]);
      assert.deepEqual(replayed, submitted);
      assert.equal(submitted.id, first.id);
      assert.equal(submitted.status, "submitted");
      assert.equal(submitted.revision, 1);
      assert.equal(submitted.amount, "0.1");
      assert.equal(submitted.cost_center_code, "TRAVEL");
      assert.deepEqual(submitted.actions, ["cancel"]);
      assert.deepEqual(
        submitted.history.map(({ status }) => status),
        ["submitted"],
      );
      assert.equal((await submit()).status, 409);
      assert.equal(
        (await submit({ key: submissionKey, cost_center_code: null })).status,
        409,
      );
      assert.equal(
        (await update(first.id, { ...fields, revision: 2 })).status,
        409,
      );
      await scopedAs(alice, async () => {
        await assert.rejects(
          runtime.query("UPDATE expense_drafts SET amount=1 WHERE id=$1", [
            first.id,
          ]),
          { code: "PT409" },
        );
      });
      assert.deepEqual(
        (await json(api(path() + "/" + first.id, alice))).claim,
        { status: "submitted", revision: 1 },
      );
      assert.equal((await api(path() + "/" + first.id, bob)).status, 404);
      assert.equal((await claim(first.id, peer)).status, 404);
      assert.equal((await claim(first.id, alice, secondTenant)).status, 404);
      assert.equal((await queue(peer)).status, 403);
      assert.equal((await queue(bob, "?before=invalid")).status, 400);
      assert.deepEqual(
        (await json(queue())).items.map(({ id }) => id),
        [first.id],
      );
      assert.deepEqual((await json(queue(alice))).items, []);
      const waiting = async (actor = bob) =>
        (await json(api(`workspaces/${workspace}/attention`, actor))).claims;
      assert.deepEqual(
        (await waiting()).items.map(({ id, status }) => ({ id, status })),
        [{ id: first.id, status: "submitted" }],
      );
      for (const actor of [alice, peer])
        assert.deepEqual(await waiting(actor), { total: 0, items: [] });
      assert.deepEqual((await json(claim(first.id, bob))).actions.sort(), [
        "approve",
        "reject",
      ]);
      assert.equal("project_id" in (await json(claim(first.id, bob))), false);
      assert.equal((await change("approve", 1, { actor: alice })).status, 403);
      assert.equal((await change("approve", 1, { reason: " " })).status, 400);

      const bobDigest = createHash("sha256")
        .update(bob.cookie.split("=")[1])
        .digest("hex");
      await owner.query(
        "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE digest=$1",
        [bobDigest],
      );
      assert.equal((await change("approve", 1)).status, 428);
      await owner.query(
        "UPDATE sessions SET authenticated_at=now() WHERE digest=$1",
        [bobDigest],
      );
      const decisionKey = randomUUID();
      const [approved, sameDecision] = await Promise.all([
        json(change("approve", 1, { key: decisionKey }), 200),
        json(change("approve", 1, { key: decisionKey }), 200),
      ]);
      assert.deepEqual(sameDecision, approved);
      assert.equal(approved.status, "approved");
      assert.equal(approved.revision, 2);
      assert.equal((await waiting()).total, 0);
      assert.equal(
        (await change("approve", 1, { key: decisionKey, reason: "Different" }))
          .status,
        409,
      );
      assert.equal((await change("reject", 1)).status, 409);
      await owner.query(
        "UPDATE finance_approver_delegations SET can_reimburse=false WHERE workspace_id=$1 AND user_id=$2",
        [workspace, bob.id],
      );
      assert.equal((await change("reimburse", 2)).status, 403);
      await owner.query(
        "UPDATE finance_approver_delegations SET can_reimburse=true WHERE workspace_id=$1 AND user_id=$2",
        [workspace, bob.id],
      );
      const reimbursed = await json(change("reimburse", 2));
      assert.equal(reimbursed.status, "reimbursed");
      assert.deepEqual(
        reimbursed.history.map(({ status, reason }) => ({ status, reason })),
        [
          { status: "submitted", reason: null },
          { status: "approved", reason: "Synthetic review" },
          { status: "reimbursed", reason: "Synthetic review" },
        ],
      );

      const cancelled = await json(create(fields), 201);
      await json(submit({ id: cancelled.id, revision: 1 }), 201);
      assert.equal(
        (
          await json(
            change("cancel", 1, {
              id: cancelled.id,
              actor: alice,
              reason: null,
            }),
          )
        ).status,
        "cancelled",
      );
      const rejected = await json(create(fields), 201);
      await json(submit({ id: rejected.id, revision: 1 }), 201);
      assert.equal(
        (await json(change("reject", 1, { id: rejected.id }))).status,
        "rejected",
      );
      await owner.query(
        "UPDATE finance_approver_delegations SET expires_at=now()-interval '1 minute' WHERE workspace_id=$1 AND user_id=$2",
        [workspace, bob.id],
      );
      assert.equal((await queue()).status, 403);
      assert.equal((await claim(first.id, bob)).status, 404);
      assert.equal((await json(claim(first.id))).status, "reimbursed");
    },
  );

  await t.test(
    "FIN-04 / ADM-08 · delegated expense reports aggregate only submitted snapshots",
    async () => {
      const reporter = await signIn();
      const access = (actor = reporter, tenant = workspace) =>
        api(path(tenant) + "/report-access", actor);
      const report = (query = "", actor = reporter, tenant = workspace) =>
        api(path(tenant) + "/report" + query, actor);
      assert.equal((await report("", undefined, disabled)).status, 403);
      assert.equal((await api(path() + "/report")).status, 401);
      assert.equal((await report()).status, 403);
      await owner.query(
        "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$3),($2,$3)",
        [workspace, secondTenant, reporter.id],
      );
      assert.deepEqual(await json(access()), { can_read: false });
      assert.equal((await report("", alice)).status, 403);
      await owner.query(
        "INSERT INTO finance_report_readers VALUES($1,$2,now()+interval '1 hour')",
        [workspace, reporter.id],
      );
      assert.deepEqual(await json(access()), { can_read: true });
      assert.deepEqual(await json(access(reporter, secondTenant)), {
        can_read: false,
      });
      assert.equal((await report("", reporter, secondTenant)).status, 403);
      assert.equal(
        (await api(path() + "/" + first.id + "/claim", reporter)).status,
        404,
      );
      assert.equal((await api(path() + "/claims", reporter)).status, 403);

      const reporterDigest = createHash("sha256")
        .update(reporter.cookie.split("=")[1])
        .digest("hex");
      await owner.query(
        "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE digest=$1",
        [reporterDigest],
      );
      assert.deepEqual(await json(access()), { can_read: true });
      assert.equal((await report()).status, 428);
      await owner.query(
        "UPDATE sessions SET authenticated_at=now(),membership_mfa=false WHERE digest=$1",
        [reporterDigest],
      );
      assert.equal((await report()).status, 428);
      await owner.query(
        "UPDATE sessions SET membership_mfa=true WHERE digest=$1",
        [reporterDigest],
      );
      for (const query of [
        "?from=2028-02-30",
        "?from=2028-03-01&to=2028-02-29",
        "?to=2028-02-29&to=2028-03-01",
        "?after=EUR:draft",
        "?after=EUR:approved&after=USD:submitted",
      ])
        assert.equal((await report(query)).status, 400);

      await owner.query(
        "UPDATE finance_approver_delegations SET expires_at=now()+interval '1 hour' WHERE workspace_id=$1 AND user_id=$2",
        [workspace, bob.id],
      );
      await owner.query(
        "INSERT INTO finance_approver_delegations VALUES($1,$2,now()+interval '1 hour',false)",
        [secondTenant, alice.id],
      );
      async function submitSnapshot(
        values,
        {
          actor = alice,
          approver = bob,
          tenant = workspace,
          center = "TRAVEL",
        } = {},
      ) {
        const { id } = await json(
          create({ ...fields, ...values }, { actor, tenant }),
          201,
        );
        return json(
          api(path(tenant) + "/" + id + "/claim", {
            ...actor,
            method: "POST",
            key: randomUUID(),
            body: {
              revision: 1,
              approver_id: approver.id,
              cost_center_code: center,
            },
          }),
          201,
        );
      }
      await submitSnapshot({
        currency: "USD",
        amount: "999999999999999999.89",
      });
      await submitSnapshot({ currency: "USD", amount: "0.11" });
      await submitSnapshot({
        currency: "USD",
        spent_on: "2028-03-01",
        amount: "7",
      });
      await submitSnapshot(
        { amount: "88" },
        {
          actor: bob,
          approver: alice,
          tenant: secondTenant,
          center: "FOREIGN",
        },
      );

      const cut = "?from=2028-02-29&to=2028-02-29";
      assert.deepEqual(await json(report(cut)), {
        from: "2028-02-29",
        to: "2028-02-29",
        items: [
          { currency: "EUR", status: "cancelled", count: "1", amount: "0.1" },
          { currency: "EUR", status: "reimbursed", count: "1", amount: "0.1" },
          { currency: "EUR", status: "rejected", count: "1", amount: "0.1" },
          {
            currency: "USD",
            status: "submitted",
            count: "2",
            amount: "1000000000000000000",
          },
        ],
        next: null,
      });
      assert.deepEqual(await json(report("?from=2028-03-01")), {
        from: "2028-03-01",
        to: null,
        items: [
          { currency: "USD", status: "submitted", count: "1", amount: "7" },
        ],
        next: null,
      });
      assert.deepEqual((await json(report("?to=2028-02-28"))).items, []);
      const month = (query = "", actor = reporter) =>
        api(
          path() + "/monthly-report?from=2028-02-01&to=2028-03-31" + query,
          actor,
        );
      const options = () =>
        api(path() + "/monthly-report/workspaces", reporter);
      assert.deepEqual(
        (await json(options())).map(({ id }) => id),
        [workspace],
      );
      assert.equal((await month(`&include=${secondTenant}`)).status, 403);
      assert.equal((await month("", alice)).status, 403);

      await owner.query(
        "INSERT INTO finance_report_readers VALUES($1,$2,now()+interval '1 hour')",
        [secondTenant, reporter.id],
      );
      assert.deepEqual((await json(report("", reporter, secondTenant))).items, [
        { currency: "EUR", status: "submitted", count: "1", amount: "88" },
      ]);
      const filter = `&include=${secondTenant}`;
      const consolidated = await json(month(filter));
      assert.equal(consolidated.workspace_count, 2);
      assert.deepEqual(
        new Set((await json(options())).map(({ id }) => id)),
        new Set([workspace, secondTenant]),
      );
      assert.equal((await month(filter + `,${disabled}`)).status, 403);
      assert.equal(
        (await json(month(filter + `,${workspace},${secondTenant}`)))
          .workspace_count,
        2,
      );
      assert.deepEqual(
        consolidated.items.filter(({ status }) => status === "submitted"),
        [
          {
            month: "2028-02",
            currency: "EUR",
            status: "submitted",
            count: "1",
            amount: "88",
          },
          {
            month: "2028-02",
            currency: "USD",
            status: "submitted",
            count: "2",
            amount: "1000000000000000000",
          },
          {
            month: "2028-03",
            currency: "USD",
            status: "submitted",
            count: "1",
            amount: "7",
          },
        ],
      );
      const csv = await month(filter + "&format=csv");
      assert.equal(csv.status, 200);
      assert.match(csv.headers.get("content-type"), /^text\/csv/);
      assert.match(csv.headers.get("content-disposition"), /^attachment;/);
      assert.match(csv.headers.get("cache-control"), /no-store/);
      assert.match(
        await csv.text(),
        /2028-02,USD,submitted,2,1000000000000000000/,
      );
      const workbook = await month(filter + "&format=xlsx");
      assert.equal(workbook.status, 200);
      assert.equal(
        workbook.headers.get("content-type"),
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      );
      const bytes = Buffer.from(await workbook.arrayBuffer());
      assert.equal(bytes.readUInt32LE(0), 0x04034b50);
      assert.ok(bytes.includes("xl/worksheets/sheet1.xml"));
      await owner.query(
        "UPDATE finance_report_readers SET expires_at=now()-interval '1 minute' WHERE workspace_id=$1 AND user_id=$2",
        [secondTenant, reporter.id],
      );
      assert.equal((await month(filter + "&format=xlsx")).status, 403);
      await owner.query(
        "UPDATE finance_report_readers SET expires_at=now()+interval '1 hour' WHERE workspace_id=$1 AND user_id=$2",
        [secondTenant, reporter.id],
      );

      const extraCurrencies = Intl.supportedValuesOf("currency")
        .filter((currency) => currency !== "EUR" && currency !== "USD")
        .slice(0, 49);
      await owner.query(
        "INSERT INTO finance_allowed_currencies SELECT $1,currency,NULL FROM unnest($2::text[]) currency",
        [workspace, extraCurrencies],
      );
      for (const currency of extraCurrencies)
        await submitSnapshot({ currency, amount: "1" });
      const page = await json(report(cut));
      assert.equal(page.items.length, 50);
      assert.ok(page.next);
      const tail = await json(report(cut + "&after=" + page.next));
      assert.equal(tail.items.length, 3);
      assert.equal(tail.next, null);
      assert.equal(
        new Set(
          [...page.items, ...tail.items].map(
            ({ currency, status }) => currency + ":" + status,
          ),
        ).size,
        53,
      );

      await scopedAs(reporter, async () => {
        await assert.rejects(
          runtime.query("SELECT * FROM finance_report_readers"),
          { code: "42501" },
        );
      });
      await scopedAs(reporter, async () => {
        await assert.rejects(
          runtime.query("SELECT amount FROM finance_expense_claims"),
          { code: "42501" },
        );
      });
      await scopedAs(reporter, async () => {
        await assert.rejects(
          runtime.query(
            "SELECT * FROM read_finance_report($1,$2,NULL,NULL,NULL,NULL)",
            [secondTenant, reporterDigest],
          ),
          { code: "42501" },
        );
      });
      await owner.query(
        "UPDATE finance_report_readers SET expires_at=now()-interval '1 minute' WHERE workspace_id=$1 AND user_id=$2",
        [workspace, reporter.id],
      );
      assert.equal((await report(cut + "&after=" + page.next)).status, 403);
      assert.deepEqual(await json(access()), { can_read: false });
      await owner.query(
        "DELETE FROM finance_report_readers WHERE workspace_id=$1 AND user_id=$2",
        [workspace, reporter.id],
      );
      assert.equal((await report()).status, 403);
      await owner.query(
        "UPDATE memberships SET active=false WHERE workspace_id=$1 AND user_id=$2",
        [secondTenant, reporter.id],
      );
      assert.equal((await report("", reporter, secondTenant)).status, 403);
      await owner.query(
        "INSERT INTO finance_report_readers VALUES($1,$2,now()+interval '1 hour')",
        [workspace, reporter.id],
      );
      await owner.query(
        "DELETE FROM workspace_modules WHERE workspace_id=$1 AND module='finance'",
        [workspace],
      );
      assert.equal((await access()).status, 403);
      assert.equal((await report()).status, 403);
    },
  );

  await t.test(
    "FIN-02/03 and PROJ-03 · reopening preserves the previous claim and keeps project totals separated",
    async () => {
      await owner.query("INSERT INTO workspace_modules VALUES($1,'finance')", [
        workspace,
      ]);
      await owner.query(
        "UPDATE finance_approver_delegations SET expires_at=now()+interval '1 hour' WHERE workspace_id=$1 AND user_id=$2",
        [workspace, bob.id],
      );
      const project = (await json(api(path() + "/project-options", alice)))[0];
      const overview = (actor = alice, tenant = workspace) =>
        api(
          "workspaces/" + tenant + "/projects/" + project.id + "/overview",
          actor,
        );
      const baseline = (await json(overview())).expenseTotals;
      const original = {
        ...fields,
        amount: "48.19",
        currency: "USD",
        description: "Synthetic reimbursement correction",
        project_id: project.id,
      };
      const endpoint = (id, tenant = workspace) =>
        path(tenant) + "/" + id + "/claim";
      const submit = (id, revision = 1) =>
        api(endpoint(id), {
          ...alice,
          method: "POST",
          key: randomUUID(),
          body: { revision, approver_id: bob.id, cost_center_code: "TRAVEL" },
        });
      const reject = (id) =>
        api(endpoint(id), {
          ...bob,
          method: "PUT",
          key: randomUUID(),
          body: {
            action: "reject",
            revision: 1,
            reason: "Synthetic correction needed",
          },
        });
      const reopen = (
        id,
        {
          actor = alice,
          tenant = workspace,
          revision = 2,
          key = randomUUID(),
        } = {},
      ) =>
        api(endpoint(id, tenant) + "/reopen", {
          ...actor,
          method: "POST",
          key,
          body: { revision },
        });
      const { id } = await json(create(original), 201);
      await json(submit(id), 201);
      assert.equal((await reopen(id, { revision: 1 })).status, 422);
      await json(reject(id));
      const previous = await json(api(endpoint(id), alice));
      assert.deepEqual(previous.reopening, {
        can_reopen: false,
        draft_id: null,
        has_claim: false,
      });
      assert.equal((await reopen(id)).status, 422);
      await owner.query(
        "UPDATE finance_workflow_policies SET allow_reopen=true WHERE workspace_id=$1",
        [workspace],
      );
      assert.equal((await reopen(id, { revision: 1 })).status, 409);
      assert.equal((await reopen(id, { actor: bob })).status, 404);
      assert.equal((await reopen(id, { tenant: secondTenant })).status, 404);
      assert.equal((await reopen(first.id, { revision: 3 })).status, 422);
      assert.equal((await reopen(id, { key: "invalid" })).status, 400);
      const key = randomUUID();
      const [created, duplicate] = await Promise.all([
        json(reopen(id, { key }), 201),
        json(reopen(id, { key }), 201),
      ]);
      assert.deepEqual(duplicate, created);
      const nextId = created.id;
      assert.notEqual(nextId, id);
      assert.equal(created.has_claim, false);
      assert.equal((await reopen(id)).status, 409);
      assert.equal((await reopen(id, { key, revision: 1 })).status, 409);
      assert.equal((await api(path() + "/" + nextId, bob)).status, 404);
      assert.equal((await api(endpoint(nextId), bob)).status, 404);
      const next = await json(api(path() + "/" + nextId, alice));
      for (const field of [
        "spent_on",
        "amount",
        "currency",
        "category",
        "description",
      ])
        assert.equal(next[field], original[field]);
      assert.equal(next.project.id, project.id);
      assert.equal(next.revision, 1);
      assert.equal(next.claim, undefined);
      const draftOverview = await json(overview());
      assert.deepEqual(
        draftOverview.expenseTotals.filter(
          ({ currency }) => currency !== "USD",
        ),
        baseline.filter(({ currency }) => currency !== "USD"),
      );
      assert.deepEqual(
        draftOverview.expenseTotals.find(({ currency }) => currency === "USD"),
        { currency: "USD", amount: "48.38" },
      );
      assert.deepEqual(draftOverview.claimTotals, [
        { currency: "USD", status: "rejected", amount: "48.19" },
      ]);
      const reopened = await json(api(endpoint(id), alice));
      assert.deepEqual(reopened.reopening, {
        can_reopen: false,
        draft_id: nextId,
        has_claim: false,
      });
      assert.deepEqual(reopened.history, previous.history);
      assert.equal(reopened.amount, original.amount);
      assert.equal("reopening" in (await json(api(endpoint(id), bob))), false);
      await scopedAs(alice, async () => {
        await assert.rejects(
          runtime.query("SELECT * FROM finance_claim_reopenings"),
          { code: "42501" },
        );
      });
      await json(update(nextId, { ...original, amount: "47.01", revision: 1 }));
      const successor = await json(submit(nextId, 2), 201);
      assert.equal(successor.amount, "47.01");
      const submittedOverview = await json(overview());
      assert.deepEqual(submittedOverview.expenseTotals, baseline);
      assert.deepEqual(submittedOverview.claimTotals, [
        { currency: "USD", status: "rejected", amount: "48.19" },
        { currency: "USD", status: "submitted", amount: "47.01" },
      ]);
      assert.deepEqual((await json(overview(bob))).claimTotals, []);
      assert.equal((await overview(alice, secondTenant)).status, 404);
      await owner.query(
        "DELETE FROM workspace_modules WHERE workspace_id=$1 AND module='finance'",
        [workspace],
      );
      const disabledOverview = await json(overview());
      assert.deepEqual(disabledOverview.expenseTotals, []);
      assert.deepEqual(disabledOverview.claimTotals, []);
      await owner.query("INSERT INTO workspace_modules VALUES($1,'finance')", [
        workspace,
      ]);
      assert.deepEqual(
        successor.history.map(({ status, reason }) => ({ status, reason })),
        [{ status: "submitted", reason: null }],
      );
      assert.equal((await json(api(endpoint(id), alice))).amount, "48.19");
      for (const [status, expenseId, amount] of [
        ["rejected", id, "48.19"],
        ["submitted", nextId, "47.01"],
      ]) {
        const { items, totals } = await json(
          api(
            path() +
              "?q=Synthetic%20reimbursement%20correction&status=" +
              status,
            alice,
          ),
        );
        assert.deepEqual(
          items.map(({ id }) => id),
          [expenseId],
        );
        assert.deepEqual(totals, [{ currency: "USD", amount }]);
      }
      assert.equal(
        (await api(path() + "?status=undefined", alice)).status,
        400,
      );
      await owner.query(
        "UPDATE finance_workflow_policies SET allow_reopen=false WHERE workspace_id=$1",
        [workspace],
      );
      assert.deepEqual(await json(reopen(id, { key }), 201), {
        id: nextId,
        has_claim: true,
      });
      assert.deepEqual((await json(api(endpoint(id), alice))).reopening, {
        can_reopen: false,
        draft_id: nextId,
        has_claim: true,
      });

      const second = await json(create(original), 201);
      await json(submit(second.id), 201);
      await json(
        api(endpoint(second.id), {
          ...alice,
          method: "PUT",
          key: randomUUID(),
          body: { action: "cancel", revision: 1 },
        }),
      );
      await owner.query(
        "UPDATE finance_workflow_policies SET allow_reopen=true WHERE workspace_id=$1",
        [workspace],
      );
      assert.equal((await reopen(second.id, { key })).status, 409);
      await owner.query(
        "DELETE FROM workspace_modules WHERE workspace_id=$1 AND module='projects'",
        [workspace],
      );
      const cancelledCopy = await json(reopen(second.id), 201);
      assert.equal(
        (await json(api(path() + "/" + cancelledCopy.id, alice))).project,
        undefined,
      );
      await owner.query(
        "DELETE FROM workspace_modules WHERE workspace_id=$1 AND module='finance'",
        [workspace],
      );
      assert.equal((await reopen(id, { key })).status, 403);
    },
  );
  await t.test(
    "FIN-07 · records one manual reconciliation through the live reimbursement delegation",
    async () => {
      const applicant = await signIn();
      const observer = await signIn();
      const tenant = applicant.workspaces.find(
        ({ name }) => name === "Studio Atlas",
      ).id;
      await owner.query(
        "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2),($1,$3)",
        [tenant, bob.id, observer.id],
      );
      await owner.query(
        `INSERT INTO finance_workflow_policies(workspace_id,receipt_policy,cost_center_required,allow_cancel,allow_reimbursement)
       VALUES($1,'none',false,false,true)`,
        [tenant],
      );
      await owner.query(
        "INSERT INTO finance_allowed_currencies(workspace_id,currency) VALUES($1,'EUR')",
        [tenant],
      );
      await owner.query(
        `INSERT INTO finance_approver_delegations(workspace_id,user_id,expires_at,can_reimburse)
       VALUES($1,$2,now()+interval '1 hour',true)`,
        [tenant, bob.id],
      );
      const confirmed = await api("auth/local/confirm", {
        ...bob,
        method: "POST",
      });
      assert.equal(confirmed.status, 204);
      const delegate = {
        ...bob,
        cookie: confirmed.headers.get("set-cookie").split(";")[0],
      };
      const payable = await json(
        api(path(tenant), {
          ...applicant,
          method: "POST",
          key: randomUUID(),
          body: {
            spent_on: "2020-06-15",
            amount: "12.5",
            currency: "EUR",
            category: "Synthetic reconciliation",
            description: "Synthetic payment reference fixture",
          },
        }),
        201,
      );
      const claimPath = path(tenant) + "/" + payable.id + "/claim";
      await json(
        api(claimPath, {
          ...applicant,
          method: "POST",
          key: randomUUID(),
          body: { revision: 1, approver_id: bob.id },
        }),
        201,
      );
      const change = (action, revision) =>
        api(claimPath, {
          ...delegate,
          method: "PUT",
          key: randomUUID(),
          body: { revision, action, reason: "Synthetic reconciliation review" },
        });
      const key = randomUUID();
      const reconciliation = {
        paid_on: "2020-06-16",
        reference: "SYNTHETIC-PAYMENT-1",
      };
      const reconcile = (
        actor = delegate,
        fields = reconciliation,
        revision = 3,
      ) =>
        api(claimPath + "/reconciliation", {
          ...actor,
          method: "PUT",
          key,
          body: { revision, ...fields },
        });
      assert.equal((await reconcile(delegate, reconciliation, 1)).status, 422);
      await json(change("approve", 1));
      const settled = await json(change("reimburse", 2));
      assert.equal(settled.can_reconcile, true);
      assert.equal((await reconcile(applicant)).status, 403);
      assert.equal((await reconcile(observer)).status, 404);
      assert.equal((await reconcile(alice)).status, 403);
      assert.equal(
        (
          await reconcile(delegate, {
            ...reconciliation,
            paid_on: "9999-12-31",
          })
        ).status,
        400,
      );
      const sessionDigest = createHash("sha256")
        .update(delegate.cookie.split("=")[1])
        .digest("hex");
      await owner.query(
        "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE digest=$1",
        [sessionDigest],
      );
      assert.equal((await reconcile()).status, 428);
      await owner.query(
        "UPDATE sessions SET authenticated_at=now() WHERE digest=$1",
        [sessionDigest],
      );
      const [reconciled, replay] = await Promise.all([
        json(reconcile()),
        json(reconcile()),
      ]);
      assert.deepEqual(replay, reconciled);
      assert.deepEqual(reconciled.reconciliation, reconciliation);
      assert.equal(reconciled.can_reconcile, false);
      assert.deepEqual(
        (await json(api(claimPath, applicant))).reconciliation,
        reconciliation,
      );
      assert.equal(
        (
          await reconcile(delegate, {
            ...reconciliation,
            reference: "DIFFERENT",
          })
        ).status,
        409,
      );
      await owner.query(
        "UPDATE finance_approver_delegations SET expires_at=now()-interval '1 minute' WHERE workspace_id=$1 AND user_id=$2",
        [tenant, bob.id],
      );
      assert.equal((await reconcile()).status, 403);
      assert.equal((await api(claimPath, delegate)).status, 404);
    },
  );
  await t.test(
    "FIN-07 and AUTH-10 · schedules create private drafts once through an expiring service scope",
    async (scenario) => {
      const applicant = await signIn();
      const peer = await signIn();
      const tenant = applicant.workspaces.find(
        ({ name }) => name === "Studio Atlas",
      ).id;
      await owner.query(
        "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
        [tenant, peer.id],
      );
      const recurring = path(tenant) + "/recurring";
      const id = randomUUID();
      const original = {
        kind: "subscription",
        frequency: "monthly",
        first_on: new Date().toISOString().slice(0, 10),
        amount: "12.35",
        currency: "EUR",
        category: "Synthetic category",
        description: "Synthetic subscription",
      };
      const schedule = (target, fields, actor = applicant) =>
        api(recurring + "/" + target, {
          ...actor,
          method: "PUT",
          body: fields,
        });
      const stop = (target, actor = applicant) =>
        api(recurring + "/" + target + "/stop", { ...actor, method: "PUT" });
      const [first, repeated] = await Promise.all([
        json(schedule(id, original)),
        json(schedule(id, original)),
      ]);
      assert.deepEqual(first, repeated);
      assert.equal(first.next_on, original.first_on);
      assert.equal(
        (await schedule(id, { ...original, amount: "14" })).status,
        409,
      );
      assert.equal(
        (await schedule(randomUUID(), { ...original, amount: "1.222" })).status,
        400,
      );
      assert.equal((await stop(id, peer)).status, 404);
      assert.deepEqual((await json(api(recurring, peer))).items, []);
      assert.equal(
        (await api(path(secondTenant) + "/recurring", applicant)).status,
        403,
      );
      assert.equal((await stop(id)).status, 204);
      assert.equal((await stop(id)).status, 204);
      const due = randomUUID();
      await json(schedule(due, { ...original, ends_on: original.first_on }));
      await owner.query(
        "UPDATE finance_recurring_expenses SET first_on='2024-01-31',next_on='2024-01-31',ends_on='2024-03-31' WHERE workspace_id=$1 AND id=$2",
        [tenant, due],
      );
      const password = randomBytes(32).toString("hex");
      await owner.query(
        "CREATE ROLE synthetic_finance_processor LOGIN PASSWORD '" +
          password +
          "'",
      );
      await owner.query(
        "GRANT dashboard_finance_processor TO synthetic_finance_processor",
      );
      const processorUrl = new URL(cluster.url);
      processorUrl.username = "synthetic_finance_processor";
      processorUrl.password = password;
      const processor = new pg.Pool({ connectionString: processorUrl.href });
      scenario.after(() => processor.end());
      await assert.rejects(processor.query("SELECT * FROM expense_drafts"), {
        code: "42501",
      });
      await assert.rejects(
        runtime.query("SELECT process_finance_recurring_expenses($1)", [
          tenant,
        ]),
        { code: "42501" },
      );
      await assert.rejects(
        processor.query("SELECT process_finance_recurring_expenses($1)", [
          tenant,
        ]),
        { code: "42501" },
      );
      await owner.query(
        "INSERT INTO workspace_finance_processors(workspace_id,processor,expires_at) VALUES($1,'synthetic_finance_processor',now()+interval '1 hour')",
        [tenant],
      );
      await assert.rejects(
        processor.query("SELECT process_finance_recurring_expenses($1)", [
          secondTenant,
        ]),
        { code: "42501" },
      );
      await Promise.all([
        processor.query("SELECT process_finance_recurring_expenses($1)", [
          tenant,
        ]),
        processor.query("SELECT process_finance_recurring_expenses($1)", [
          tenant,
        ]),
      ]);
      const worker = spawn(process.execPath, ["services/finance/worker.mjs"], {
        env: {
          ...process.env,
          FINANCE_WORKER_DATABASE_URL: processorUrl.href,
          FINANCE_WORKER_HEALTH_PORT: "25823",
          FINANCE_WORKER_INTERVAL_MS: "1000",
        },
        stdio: ["ignore", "ignore", "inherit"],
      });
      scenario.after(async () => {
        if (worker.exitCode !== null || worker.signalCode !== null) return;
        const exited = once(worker, "exit");
        worker.kill();
        await exited;
      });
      for (let attempt = 0; attempt < 75; attempt++) {
        assert.equal(worker.exitCode, null);
        if (
          (await fetch("http://127.0.0.1:25823/internal/health/ready").then(
            (response) => response.ok,
            () => false,
          )) &&
          (await list("", applicant, tenant)).items.length === 3
        )
          break;
        await wait(60);
      }
      assert.deepEqual(
        (await list("", applicant, tenant)).items
          .map(({ spent_on, amount, status }) => [spent_on, amount, status])
          .sort(),
        [
          ["2024-01-31", "12.35", "draft"],
          ["2024-02-29", "12.35", "draft"],
          ["2024-03-31", "12.35", "draft"],
        ],
      );
      assert.deepEqual((await list("", peer, tenant)).items, []);
      assert.equal(
        (await json(api(recurring, applicant))).items.find(
          (item) => item.id === due,
        ).next_on,
        null,
      );
      await owner.query(
        "UPDATE workspace_finance_processors SET expires_at=now()-interval '1 minute' WHERE workspace_id=$1",
        [tenant],
      );
      await assert.rejects(
        processor.query("SELECT process_finance_recurring_expenses($1)", [
          tenant,
        ]),
        { code: "42501" },
      );
    },
  );
  await t.test(
    "FIN-05 · monthly cost center budgets preserve decimal totals and delegated writes",
    async () => {
      const manager = await signIn();
      const reader = await signIn();
      const applicant = await signIn();
      const tenant = manager.workspaces.find(
        ({ name }) => name === "Studio Atlas",
      ).id;
      await owner.query(
        "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2),($1,$3)",
        [tenant, reader.id, applicant.id],
      );
      await owner.query(
        `INSERT INTO finance_workflow_policies(workspace_id,receipt_policy,cost_center_required,allow_cancel,allow_reimbursement)
       VALUES($1,'none',true,false,false)`,
        [tenant],
      );
      await owner.query(
        "INSERT INTO finance_allowed_currencies(workspace_id,currency) VALUES($1,'EUR'),($1,'USD')",
        [tenant],
      );
      await owner.query(
        "INSERT INTO finance_cost_centers(workspace_id,code,name,active) VALUES($1,'OPS','Operations',true)",
        [tenant],
      );
      await owner.query(
        "INSERT INTO finance_approver_delegations(workspace_id,user_id,expires_at,can_reimburse) VALUES($1,$2,now()+interval '1 hour',false)",
        [tenant, manager.id],
      );
      const budget = path(tenant) + "/budgets";
      const get = (actor = manager, month = "2028-04") =>
        api(budget + "?month=" + month, actor);
      const write = (value, revision = 0, actor = manager) =>
        api(budget, {
          ...actor,
          method: "PUT",
          body: {
            month: "2028-04",
            cost_center_code: "OPS",
            currency: "EUR",
            amount: value,
            revision,
          },
        });
      assert.equal((await get()).status, 403);
      await owner.query(
        `INSERT INTO finance_report_readers(workspace_id,user_id,expires_at)
       VALUES($1,$2,now()+interval '1 hour'),($1,$3,now()+interval '1 hour')`,
        [tenant, manager.id, reader.id],
      );
      await owner.query(
        `INSERT INTO workspace_module_delegations(workspace_id,user_id,module,expires_at)
       VALUES($1,$2,'finance',now()+interval '1 hour')
       ON CONFLICT(workspace_id,user_id,module) DO UPDATE SET expires_at=excluded.expires_at`,
        [tenant, manager.id],
      );
      for (const actor of [manager, reader]) {
        const stepUp = await api("auth/local/confirm", {
          ...actor,
          method: "POST",
        });
        assert.equal(stepUp.status, 204);
        actor.cookie = stepUp.headers.get("set-cookie").split(";")[0];
      }
      assert.equal((await get(applicant)).status, 403);
      assert.equal((await get(manager, "2028-13")).status, 400);
      assert.equal((await write("0.3", 0, reader)).status, 403);
      const [set, retry] = await Promise.all([
        json(write("0.30")),
        json(write("0.30")),
      ]);
      assert.deepEqual(set, { revision: 1 });
      assert.deepEqual(retry, set);
      assert.equal((await write("0.31")).status, 409);

      for (const [spent, amount, currency] of [
        ["2028-04-04", "0.10", "EUR"],
        ["2028-04-30", "0.03", "EUR"],
        ["2028-05-01", "0.12", "EUR"],
        ["2028-04-10", "0.20", "USD"],
      ]) {
        const draft = await json(
          create(
            {
              spent_on: spent,
              amount,
              currency,
              category: "Synthetic budget",
              description: "Budget receipt fixture",
            },
            { actor: applicant, tenant },
          ),
          201,
        );
        await json(
          api(path(tenant) + "/" + draft.id + "/claim", {
            ...applicant,
            method: "POST",
            key: randomUUID(),
            body: {
              revision: 1,
              approver_id: manager.id,
              cost_center_code: "OPS",
            },
          }),
          201,
        );
      }
      const totals = await json(get(reader));
      assert.equal(totals.can_manage, false);
      assert.deepEqual(totals.items, [
        {
          cost_center_code: "OPS",
          currency: "EUR",
          revision: 1,
          cap: "0.3",
          committed: "0.13",
          remaining: "0.17",
        },
      ]);
      assert.equal(
        (await api(path(secondTenant) + "/budgets?month=2028-04", manager))
          .status,
        403,
      );
      const readPolicy = (actor = manager) =>
        api(budget + "/enforcement", actor);
      const changePolicy = (enabled, revision, actor = manager) =>
        api(budget + "/enforcement", {
          ...actor,
          method: "PUT",
          body: { enabled, revision },
        });
      assert.deepEqual(await json(readPolicy()), {
        enabled: false,
        revision: 0,
        can_manage: true,
      });
      assert.equal((await readPolicy(applicant)).status, 403);
      assert.equal((await changePolicy(true, 0, reader)).status, 403);
      assert.deepEqual(await json(changePolicy(true, 0)), {
        enabled: true,
        revision: 1,
        can_manage: true,
      });
      assert.equal((await json(changePolicy(true, 0))).revision, 1);
      assert.equal((await json(readPolicy(reader))).can_manage, false);
      assert.equal((await changePolicy(false, 0)).status, 409);

      async function prepareSubmission(actor, currency = "EUR") {
        const draft = await json(
          create(
            {
              spent_on: "2028-04-04",
              amount: "0.10",
              currency,
              category: "Synthetic budget enforcement",
              description: "Concurrent budget receipt fixture",
            },
            { actor, tenant },
          ),
          201,
        );
        const key = randomUUID();
        return () =>
          api(path(tenant) + "/" + draft.id + "/claim", {
            ...actor,
            method: "POST",
            key,
            body: {
              revision: 1,
              approver_id: manager.id,
              cost_center_code: "OPS",
            },
          });
      }

      const submit = await Promise.all(
        [applicant, reader].map((actor) => prepareSubmission(actor)),
      );
      const outcomes = await Promise.all(submit.map((attempt) => attempt()));
      assert.deepEqual(outcomes.map(({ status }) => status).sort(), [201, 422]);
      assert.equal((await json(get())).items[0].committed, "0.23");
      const accepted = outcomes.findIndex(({ status }) => status === 201);
      assert.equal((await json(submit[accepted](), 201)).status, "submitted");
      const uncapped = await prepareSubmission(applicant, "USD");
      assert.equal((await uncapped()).status, 201);
      assert.equal((await json(changePolicy(false, 1))).enabled, false);
      assert.equal((await submit[1 - accepted]()).status, 201);
      assert.equal((await json(get())).items[0].committed, "0.33");
      assert.deepEqual(await json(write(null, 1)), { revision: 2 });
      assert.equal((await json(get())).items[0].cap, null);
      await owner.query(
        "DELETE FROM finance_report_readers WHERE workspace_id=$1 AND user_id=$2",
        [tenant, manager.id],
      );
      assert.equal((await get()).status, 403);
    },
  );
  await t.test(
    "FIN-05 · currency thresholds require two distinct live reviewers and preserve retry scope",
    async () => {
      const actors = [];
      for (let index = 0; index < 6; index++) actors.push(await signIn());
      const [manager, applicant, reviewer, backup, departed, reader] = actors;
      const tenant = manager.workspaces.find(
        ({ name }) => name === "Studio Atlas",
      ).id;
      const base = path(tenant);
      const settings = base + "/approval-tiers";
      await owner.query(
        "INSERT INTO memberships(workspace_id,user_id) SELECT $1,id FROM unnest($2::uuid[]) AS u(id)",
        [
          tenant,
          [applicant.id, reviewer.id, backup.id, departed.id, reader.id],
        ],
      );
      await owner.query(
        "INSERT INTO finance_workflow_policies(workspace_id,receipt_policy,cost_center_required,allow_cancel,allow_reimbursement) VALUES($1,'none',false,true,true)",
        [tenant],
      );
      await owner.query(
        "INSERT INTO finance_allowed_currencies(workspace_id,currency) VALUES($1,'EUR'),($1,'USD')",
        [tenant],
      );
      await owner.query(
        "INSERT INTO finance_approver_delegations(workspace_id,user_id,expires_at,can_reimburse) SELECT $1,id,now()+interval '1 hour',true FROM unnest($2::uuid[]) AS reviewers(id)",
        [tenant, [applicant.id, reviewer.id, backup.id, departed.id]],
      );
      await owner.query(
        "INSERT INTO finance_report_readers(workspace_id,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour'),($1,$3,now()+interval '1 hour')",
        [tenant, manager.id, reader.id],
      );
      await owner.query(
        "INSERT INTO workspace_module_delegations(workspace_id,user_id,module,expires_at) VALUES($1,$2,'finance',now()+interval '1 hour') ON CONFLICT(workspace_id,user_id,module) DO UPDATE SET expires_at=excluded.expires_at",
        [tenant, manager.id],
      );
      const configure = (revision, minimum, reviewers, actor = manager) =>
        api(settings, {
          ...actor,
          method: "PUT",
          body: { currency: "EUR", revision, minimum, reviewers },
        });
      const confirm = async (actor) => {
        const response = await api("auth/local/confirm", {
          ...actor,
          method: "POST",
        });
        assert.equal(response.status, 204);
        actor.cookie = response.headers.get("set-cookie").split(";")[0];
      };
      await owner.query(
        "UPDATE sessions SET membership_mfa=false WHERE user_id=$1",
        [manager.id],
      );
      assert.equal((await api(settings, manager)).status, 428);
      await Promise.all([manager, reviewer, backup, reader].map(confirm));
      assert.equal((await api(settings, applicant)).status, 403);
      assert.equal(
        (await api(path(secondTenant) + "/approval-tiers", manager)).status,
        403,
      );
      assert.equal(
        (await configure(0, "0.10", [backup.id], reader)).status,
        403,
      );
      assert.equal((await configure(0, "0.10", [reader.id])).status, 403);
      assert.deepEqual((await json(api(settings, manager))).rules[0], {
        currency: "EUR",
        revision: 0,
        minimum: null,
        reviewers: [],
      });

      async function prepare(amount, currency = "EUR") {
        const draft = await json(
          create({ ...fields, amount, currency }, { actor: applicant, tenant }),
          201,
        );
        const route = base + "/" + draft.id + "/claim";
        const key = randomUUID();
        return {
          id: draft.id,
          route,
          submit: () =>
            api(route, {
              ...applicant,
              method: "POST",
              key,
              body: { revision: 1, approver_id: reviewer.id },
            }),
        };
      }
      const below = await prepare("0.09");
      const candidates = [applicant.id, reviewer.id, departed.id, backup.id];
      const policies = await Promise.all([
        json(configure(0, "0.10", candidates)),
        json(configure(0, "0.10", [...candidates].reverse())),
      ]);
      assert.deepEqual(policies[0], policies[1]);
      assert.deepEqual(policies[0].rules[0], {
        currency: "EUR",
        revision: 1,
        minimum: "0.1",
        reviewers: [...candidates].sort(),
      });
      assert.deepEqual(
        (await json(api(settings, reader))).rules[0].reviewers,
        [],
      );
      assert.equal((await configure(0, "0.11", candidates)).status, 409);
      assert.equal((await json(below.submit(), 201)).approval_stage, undefined);
      const uncappedCurrency = await prepare("0.10", "USD");
      assert.equal(
        (await json(uncappedCurrency.submit(), 201)).approval_stage,
        undefined,
      );
      const claim = await prepare("0.10");
      assert.equal((await json(claim.submit(), 201)).approval_stage, 1);
      assert.equal((await api(claim.route, backup)).status, 404);
      assert.equal((await api(claim.route, reader)).status, 404);
      assert.equal((await api(claim.route, alice)).status, 403);
      assert.equal((await json(configure(1, null, []))).rules[0].minimum, null);
      await owner.query(
        "UPDATE finance_approver_delegations SET expires_at=now()-interval '1 second' WHERE workspace_id=$1 AND user_id=$2",
        [tenant, departed.id],
      );
      const decision = (
        actor,
        revision,
        key,
        reason = "Synthetic approval",
        action = "approve",
      ) =>
        api(claim.route, {
          ...actor,
          method: "PUT",
          key,
          body: { revision, action, reason },
        });
      assert.equal((await decision(applicant, 1, randomUUID())).status, 403);
      const firstKey = randomUUID();
      const firstReviews = await Promise.all([
        json(decision(reviewer, 1, firstKey)),
        json(decision(reviewer, 1, firstKey)),
      ]);
      assert.deepEqual(
        firstReviews,
        Array(2).fill({ revision: 2, approval_advanced: true }),
      );
      assert.equal(
        (await decision(reviewer, 1, firstKey, "Changed reason")).status,
        409,
      );
      assert.equal((await decision(reviewer, 2, randomUUID())).status, 404);
      assert.equal((await api(claim.route, reviewer)).status, 404);
      assert.equal((await api(claim.route, departed)).status, 404);
      const secondStage = await json(api(claim.route, backup));
      assert.equal(secondStage.approver_id, backup.id);
      assert.equal(secondStage.approval_stage, 2);
      assert.equal(secondStage.status, "submitted");
      assert.equal(secondStage.history[1].approval_advanced, true);
      const eligibleQueue = await json(api(base + "/claims", backup));
      assert.ok(eligibleQueue.items.some(({ id }) => id === claim.id));
      const notices = await json(
        api("me/notifications?source=finance&workspace=" + tenant, backup),
      );
      assert.equal(
        notices.items.filter(
          ({ resource_id, kind }) =>
            resource_id === claim.id && kind === "expense_submitted",
        ).length,
        1,
      );
      assert.equal((await decision(backup, 1, randomUUID())).status, 409);
      const accepted = await json(decision(backup, 2, randomUUID()));
      assert.equal(accepted.status, "approved");
      assert.deepEqual(
        accepted.history.map(({ status }) => status),
        ["submitted", "submitted", "approved"],
      );
      assert.equal((await json(claim.submit(), 201)).status, "approved");
      const after = await prepare("0.10");
      assert.equal((await json(after.submit(), 201)).approval_stage, undefined);
      await assert.rejects(
        runtime.query("SELECT * FROM finance_approval_tier_revisions"),
        { code: "42501" },
      );
    },
  );
  await t.test(
    "FIN-05 · delegated categories apply to new claims and preserve earlier submissions",
    async () => {
      const applicant = await signIn();
      const reviewer = await signIn();
      const tenant = applicant.workspaces.find(
        ({ name }) => name === "Studio Atlas",
      ).id;
      await owner.query(
        "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
        [tenant, reviewer.id],
      );
      await owner.query(
        `INSERT INTO finance_workflow_policies(workspace_id,receipt_policy,cost_center_required,allow_cancel,allow_reimbursement)
       VALUES($1,'none',false,false,false)`,
        [tenant],
      );
      await owner.query(
        "INSERT INTO finance_allowed_currencies(workspace_id,currency) VALUES($1,'EUR')",
        [tenant],
      );
      await owner.query(
        `INSERT INTO finance_approver_delegations(workspace_id,user_id,expires_at,can_reimburse)
       VALUES($1,$2,now()+interval '1 hour',false)`,
        [tenant, reviewer.id],
      );
      const base = path(tenant);
      const setup = {
        spent_on: "2020-06-15",
        amount: "12.5",
        currency: "EUR",
        description: "Synthetic category policy",
      };
      async function draft(category) {
        return json(
          api(base, {
            ...applicant,
            method: "POST",
            key: randomUUID(),
            body: { ...setup, category },
          }),
          201,
        );
      }
      const review = (id, key) =>
        api(base + "/" + id + "/claim", {
          ...applicant,
          method: "POST",
          key,
          body: { revision: 1, approver_id: reviewer.id },
        });
      const read = (actor) => api(base + "/categories", actor);
      const save = (actor, revision, categories) =>
        api(base + "/categories", {
          ...actor,
          method: "PUT",
          body: { revision, categories },
        });
      const original = await draft("Legacy category");
      const originalKey = randomUUID();
      await json(review(original.id, originalKey), 201);
      assert.equal((await read(alice)).status, 403);
      assert.equal((await save(reviewer, 0, ["Training"])).status, 403);
      await owner.query(
        `INSERT INTO workspace_module_delegations(workspace_id,user_id,module,expires_at)
       VALUES($1,$2,'finance',now()+interval '1 hour')
       ON CONFLICT(workspace_id,user_id,module) DO UPDATE SET expires_at=excluded.expires_at`,
        [tenant, applicant.id],
      );
      await owner.query(
        "UPDATE sessions SET membership_mfa=false WHERE user_id=$1",
        [applicant.id],
      );
      assert.equal((await save(applicant, 0, ["Training"])).status, 428);
      const confirmation = await api("auth/local/confirm", {
        ...applicant,
        method: "POST",
      });
      assert.equal(confirmation.status, 204);
      applicant.cookie = confirmation.headers.get("set-cookie").split(";")[0];
      assert.equal(
        (await save(applicant, 0, ["Training", " Training "])).status,
        400,
      );
      const [saved, retried] = await Promise.all([
        json(save(applicant, 0, ["Training"])),
        json(save(applicant, 0, ["Training"])),
      ]);
      assert.deepEqual(saved, {
        revision: 1,
        categories: ["Training"],
        can_manage: true,
      });
      assert.deepEqual(retried, saved);
      assert.deepEqual(await json(read(reviewer)), {
        ...saved,
        can_manage: false,
      });
      assert.equal((await save(applicant, 0, [])).status, 409);
      assert.equal(
        (await json(review(original.id, originalKey), 201)).category,
        "Legacy category",
      );
      const blocked = await draft("Legacy category");
      assert.equal((await review(blocked.id, randomUUID())).status, 422);
      const allowed = await draft("Training");
      assert.equal(
        (await json(review(allowed.id, randomUUID()), 201)).category,
        "Training",
      );
      await json(save(applicant, 1, []));
      await json(review(blocked.id, randomUUID()), 201);
      await owner.query(
        "DELETE FROM workspace_module_delegations WHERE workspace_id=$1 AND user_id=$2 AND module='finance'",
        [tenant, applicant.id],
      );
      assert.equal((await save(applicant, 2, ["Training"])).status, 403);
    },
  );
});
