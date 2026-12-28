import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";
import pg from "pg";
import { startLocalDatabase } from "../scripts/local-database.mjs";

test("Warehouse", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "forma-warehouse-"));
  const origin = "http://127.0.0.1:25982";
  let cluster, child, admin, runtime;
  t.after(async () => {
    if (child?.exitCode === null && child.signalCode === null) {
      const stopped = once(child, "exit");
      child.kill();
      await stopped;
    }
    await runtime?.end();
    await admin?.end();
    await cluster?.stop();
    await rm(directory, { recursive: true, force: true });
  });
  cluster = await startLocalDatabase(directory, 25981);
  const keys = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const adminUrl = new URL(cluster.url);
  adminUrl.username = "local_owner";
  adminUrl.password = keys.admin;
  admin = new pg.Client({ connectionString: adminUrl.href });
  await admin.connect();
  runtime = new pg.Client({ connectionString: cluster.url });
  await runtime.connect();
  child = spawn(process.execPath, ["dist/main.js"], {
    env: {
      ...process.env,
      DATABASE_URL: cluster.url,
      DASHBOARD_LOCAL: "1",
      NODE_ENV: "test",
      API_PORT: "25982",
      PUBLIC_ORIGIN: origin,
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  const api = (path, actor, method = "GET", body, key = randomUUID()) =>
    fetch(origin + "/api/v1/" + path, {
      method,
      headers: {
        origin,
        cookie: actor?.cookie ?? "",
        "content-type": "application/json",
        ...(method === "POST" && { "idempotency-key": key }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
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
    const response = await api("auth/local", null, "POST");
    assert.equal(response.status, 201);
    const cookie = response.headers.get("set-cookie").split(";")[0];
    const profile = await (await api("me", { cookie })).json();
    const named = (name) =>
      profile.workspaces.find((workspace) => workspace.name === name).id;
    return {
      cookie,
      id: profile.account_id,
      workspace: named("Studio Atlas"),
      other: named("Laboratorio"),
    };
  }
  const [manager, mover, viewer, stranger] = [
    await signIn(),
    await signIn(),
    await signIn(),
    await signIn(),
  ];
  const w = manager.workspace;
  const base = `workspaces/${w}/warehouse`;
  await admin.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2),($1,$3)",
    [w, mover.id, viewer.id],
  );
  const {
    rows: [{ id: project }],
  } = await admin.query(
    "SELECT id FROM projects WHERE workspace_id=$1 ORDER BY name LIMIT 1",
    [w],
  );
  async function call(path, actor, method, body, key) {
    const response = await api(base + path, actor, method, body, key);
    const text = await response.text();
    return { status: response.status, body: text && JSON.parse(text) };
  }
  async function ok(...args) {
    const { status, body } = await call(...args);
    assert.ok(status < 300, `${args[0]} answered ${status}`);
    return body;
  }
  const find = async (code) =>
    (await ok("/articles?q=" + code, manager)).items[0];
  const places = Object.fromEntries(
    (await ok("/places", manager)).places.map(({ id, code }) => [code, id]),
  );
  const move = (actor, body, key) =>
    call("/movements", actor, "POST", body, key);
  const box = await find("IMB-0001");
  const tape = await find("IMB-0002");
  const camera = await find("ATT-0001");
  const cable = await find("ELE-0001");

  await t.test("levels decide what each member may do", async () => {
    assert.equal((await ok("", viewer)).level, "read");
    assert.equal(
      (
        await move(viewer, {
          kind: "out",
          item_id: box.id,
          quantity: 1,
          from_place: places["B-01-1"],
        })
      ).status,
      403,
    );
    assert.equal((await call("/orders", viewer)).status, 403);
    assert.equal((await call("/counts", viewer)).status, 403);
    assert.equal((await call("/roles", viewer)).status, 403);
    // A reader sees suppliers without what they ask for.
    const [offer] = (await ok("/articles/" + box.id, viewer)).offers;
    assert.equal(offer.supplier, "Imballi Emilia");
    assert.ok(!("unit_cost" in offer));
    assert.equal(
      (await ok("/articles/" + box.id, manager)).offers[0].unit_cost,
      0.62,
    );

    const role = (level, revision, actor = manager, member = mover) =>
      call("/roles/" + member.id, actor, "PUT", { level, revision });
    assert.equal((await role("manage", 0, viewer, viewer)).status, 404);
    assert.equal((await role("move", 0)).status, 200);
    assert.equal((await role("manage", 0)).status, 409);
    assert.equal((await role("read", 0, manager, stranger)).status, 404);
    const { people } = await ok("/roles", manager);
    assert.equal(people.find(({ id }) => id === mover.id).level, "move");
    assert.equal((await ok("", mover)).level, "move");
    // Whoever hands things out sees names. Whoever only looks does not.
    assert.equal((await call("/people", viewer)).status, 403);
    assert.deepEqual(
      (await ok("/people", mover)).people
        .map(({ id }) => id)
        .includes(viewer.id),
      true,
    );
    const article = { name: "Prova", quantity: 0 };
    assert.equal((await call("/articles", mover, "POST", article)).status, 403);
    assert.equal(
      (
        await move(mover, {
          kind: "correct",
          item_id: box.id,
          quantity: 1,
          from_place: places["B-01-1"],
        })
      ).status,
      403,
    );
  });

  await t.test("another workspace stays out", async () => {
    assert.equal((await call("", stranger)).status, 403);
    assert.equal((await call("/articles?q=nastro", stranger)).status, 403);
    // The module is off in the second workspace of the manager.
    assert.equal(
      (await api(`workspaces/${manager.other}/warehouse`, manager)).status,
      403,
    );
    await admin.query(
      "INSERT INTO workspace_modules VALUES($1,'warehouse') ON CONFLICT DO NOTHING",
      [manager.other],
    );
    await admin.query("INSERT INTO stock_roles VALUES($1,$2,'manage',1)", [
      manager.other,
      manager.id,
    ]);
    const other = `workspaces/${manager.other}/warehouse`;
    const list = await (
      await api(other + "/articles?q=nastro", manager)
    ).json();
    assert.equal(list.total, 0);
    assert.equal(
      (await api(`${other}/articles/${tape.id}`, manager)).status,
      404,
    );
    // An article of the first workspace cannot move in the second one.
    const response = await api(other + "/movements", manager, "POST", {
      kind: "in",
      item_id: tape.id,
      quantity: 5,
      to_place: places["B-01-2"],
    });
    assert.equal(response.status, 422);
  });

  await t.test("the ledger cannot be written around", async () => {
    await runtime.query("BEGIN");
    await runtime.query(
      "SELECT set_config('app.user_id',$1,true),set_config('app.workspace_id',$2,true)",
      [mover.id, w],
    );
    for (const [statement, code] of [
      ["UPDATE stock_balances SET quantity=1000", "42501"],
      [
        "INSERT INTO stock_balances SELECT workspace_id,item_id,place_id,9 FROM stock_balances",
        "42501",
      ],
      ["UPDATE stock_movements SET quantity=1", "42501"],
      ["DELETE FROM stock_movements", "42501"],
      [
        "INSERT INTO stock_roles VALUES('" +
          w +
          "','" +
          mover.id +
          "','manage',9)",
        "42501",
      ],
      ["UPDATE stock_reservations SET taken=0", "42501"],
      [
        `INSERT INTO stock_movements(workspace_id,id,item_id,kind,quantity,to_place,actor_id)
         VALUES('${w}',gen_random_uuid(),'${box.id}','in',1,'${places["B-01-1"]}','${manager.id}')`,
        "42501",
      ],
    ]) {
      await runtime.query("SAVEPOINT attempt");
      await assert.rejects(runtime.query(statement), { code }, statement);
      await runtime.query("ROLLBACK TO attempt");
    }
    await runtime.query("ROLLBACK");
  });

  await t.test("a repeated request moves the goods once", async () => {
    const key = randomUUID();
    const exit = {
      kind: "out",
      item_id: box.id,
      quantity: 4,
      from_place: places["B-01-1"],
      reason: "project",
      project_id: project,
    };
    const [first, second] = await Promise.all([
      move(mover, exit, key),
      move(mover, exit, key),
    ]);
    assert.deepEqual([first.status, second.status], [201, 201]);
    assert.equal(first.body.id, second.body.id);
    assert.equal((await find("IMB-0001")).hand, 30);
    assert.equal(
      (await move(mover, { ...exit, quantity: 5 }, key)).status,
      409,
    );
    assert.equal(
      (await call("/movements/" + first.body.id + "/reverse", mover, "POST"))
        .status,
      201,
    );
    assert.equal((await find("IMB-0001")).hand, 34);
    // The mistake and its remedy both stay, and there is no second remedy.
    assert.equal(
      (await call("/movements/" + first.body.id + "/reverse", manager, "POST"))
        .status,
      409,
    );
    const { items } = await ok("/movements?article=" + box.id, viewer);
    assert.deepEqual(
      items.map(({ kind, reversed }) => [kind, reversed]),
      [
        ["in", false],
        ["out", true],
        ["in", false],
      ],
    );
    assert.equal((await ok("/articles/" + box.id, manager)).stock.per_day, 0);
  });

  await t.test("two people never take the same last pieces", async () => {
    const take = {
      kind: "out",
      item_id: tape.id,
      quantity: 12,
      from_place: places["B-01-2"],
    };
    const answers = await Promise.all([
      move(mover, take),
      move(manager, take),
      move(mover, take),
    ]);
    assert.deepEqual(
      answers.map(({ status }) => status).sort(),
      [201, 409, 409],
    );
    assert.equal((await find("IMB-0002")).hand, 6);
  });

  await t.test("a reservation keeps pieces for its project", async () => {
    const until = new Date(Date.now() + 5 * 86400000)
      .toISOString()
      .slice(0, 10);
    const reserve = (quantity, until_on = until) =>
      call("/reservations", mover, "POST", {
        project_id: project,
        until_on,
        lines: [{ item_id: tape.id, quantity }],
      });
    assert.equal((await reserve(7)).status, 422);
    assert.equal((await reserve(1, "2020-01-01")).status, 400);
    // The calendar of the database has no year zero.
    assert.equal((await reserve(1, "0000-01-01")).status, 400);
    assert.equal((await reserve(5)).status, 201);
    const taken = await find("IMB-0002");
    assert.deepEqual([taken.hand, taken.held, taken.free], [6, 5, 1]);
    const exit = {
      kind: "out",
      item_id: tape.id,
      quantity: 2,
      from_place: places["B-01-2"],
    };
    assert.equal((await move(mover, exit)).status, 422);
    assert.equal(
      (await move(mover, { ...exit, project_id: project, reason: "project" }))
        .status,
      201,
    );
    const [held] = (await ok("/articles/" + tape.id, viewer)).reservations;
    assert.equal(held.quantity, 3);
    await ok("/reservations/" + held.id, mover, "DELETE");
    assert.equal((await find("IMB-0002")).free, 4);
  });

  await t.test(
    "a loan comes back in parts, and never more than it was",
    async () => {
      const loan = await move(mover, {
        kind: "loan",
        item_id: camera.id,
        quantity: 2,
        from_place: places["A-01-1"],
        person_id: viewer.id,
        due_on: "2030-01-15",
      });
      assert.equal(loan.status, 201);
      const back = (quantity) =>
        move(mover, {
          kind: "return",
          item_id: camera.id,
          quantity,
          to_place: places["A-01-1"],
          loan_id: loan.body.id,
        });
      assert.equal((await find("ATT-0001")).lent, 2);
      assert.equal((await back(1)).status, 201);
      assert.equal((await back(2)).status, 409);
      const [open] = (await ok("/articles/" + camera.id, manager)).loans;
      assert.deepEqual(
        [open.quantity, open.person.id, open.due_on],
        [1, viewer.id, "2030-01-15"],
      );
      const lent = await ok("/articles?q=in prestito", viewer);
      assert.deepEqual(
        lent.items.map(({ code }) => code),
        ["ATT-0001"],
      );
      assert.equal(
        (
          await call(`/articles/${camera.id}/archived`, manager, "PUT", {
            version: 1,
            archived: true,
          })
        ).status,
        422,
      );
      // Somebody outside the workspace cannot receive anything.
      assert.equal(
        (
          await move(mover, {
            kind: "loan",
            item_id: camera.id,
            quantity: 1,
            from_place: places["A-01-1"],
            person_id: stranger.id,
          })
        ).status,
        422,
      );
    },
  );

  await t.test(
    "orders follow the proposals and close with the last piece",
    async () => {
      const { proposals } = await ok("/orders", manager);
      const wanted = proposals.flatMap(({ lines }) =>
        lines.map(({ item }) => item.code),
      );
      assert.deepEqual(wanted.sort(), ["ELE-0001", "IMB-0001", "IMB-0002"]);
      assert.deepEqual((await ok("/orders", mover)).proposals, []);
      const created = await ok("/orders", manager, "POST", {
        orders: proposals.map(({ supplier, lines }) => ({
          supplier,
          lines: lines.map(({ item, quantity }) => ({
            item_id: item.id,
            quantity,
          })),
        })),
      });
      assert.deepEqual(created.numbers, [1, 2]);
      assert.deepEqual((await ok("/orders", manager)).proposals, []);
      const { orders } = await ok("/orders", mover);
      // Readers of the catalogue learn nothing about the orders.
      assert.equal((await ok("", mover)).arriving, orders.length);
      assert.equal((await ok("", viewer)).arriving, 0);
      const order = orders.find(({ supplier }) => supplier === "Elettro Po");
      assert.equal(order.lines[0].unit_cost, 9.5);
      assert.equal((await find("ELE-0001")).coming, 8);
      const arrive = (quantity) =>
        call(`/orders/${order.id}/arrivals`, mover, "POST", {
          lines: [{ item_id: cable.id, quantity, place_id: places["A-02-1"] }],
        });
      assert.equal((await arrive(5)).body.closed, false);
      assert.deepEqual(
        [(await find("ELE-0001")).hand, (await find("ELE-0001")).coming],
        [5, 3],
      );
      assert.equal((await arrive(3)).body.closed, true);
      assert.equal((await arrive(1)).status, 409);
      assert.equal(
        (
          await call(
            `/orders/${orders.find(({ id }) => id !== order.id).id}/close`,
            mover,
            "POST",
          )
        ).status,
        403,
      );
    },
  );

  await t.test(
    "a count hides the balance and waits for a manager",
    async () => {
      const { id } = await ok("/counts", mover, "POST", { shelf: "B" });
      assert.equal(
        (await call("/counts", mover, "POST", { shelf: "B" })).status,
        409,
      );
      const opened = await ok("/counts/" + id, mover);
      assert.ok(!JSON.stringify(opened).includes("expected"));
      assert.equal(
        (await call(`/counts/${id}/submit`, mover, "POST")).status,
        400,
      );
      const boxes = (await find("IMB-0001")).hand;
      for (const { item, place_id } of opened.lines) {
        const { hand } = await find(item.code);
        await ok(`/counts/${id}/lines`, mover, "PUT", {
          item_id: item.id,
          place_id,
          counted: item.id === box.id ? hand - 2 : hand,
        });
      }
      // Goods keep moving while the count waits. The difference stays two.
      await move(mover, {
        kind: "out",
        item_id: box.id,
        quantity: 10,
        from_place: places["B-01-1"],
      });
      assert.equal(
        (await ok(`/counts/${id}/submit`, mover, "POST")).different,
        1,
      );
      assert.equal(
        (
          await call(`/counts/${id}/decision`, mover, "POST", {
            decision: "apply",
          })
        ).status,
        403,
      );
      const { reviews } = await ok("/counts", manager);
      assert.deepEqual(
        reviews[0].lines.map(({ item, expected, counted }) => [
          item.code,
          counted - expected,
        ]),
        [["IMB-0001", -2]],
      );
      assert.equal((await ok("", manager)).reviews, 1);
      const waits = async (actor) =>
        (await (await api(`workspaces/${w}/attention`, actor)).json()).counts;
      assert.deepEqual(
        (await waits(manager)).items.map(({ shelf, lines }) => [shelf, lines]),
        [["B", 1]],
      );
      assert.equal((await waits(mover)).total, 0);
      await ok(`/counts/${id}/decision`, manager, "POST", {
        decision: "apply",
      });
      assert.equal((await find("IMB-0001")).hand, boxes - 12);
      assert.equal(
        (
          await call(`/counts/${id}/decision`, manager, "POST", {
            decision: "apply",
          })
        ).status,
        409,
      );
    },
  );

  await t.test("an import writes everything or nothing", async () => {
    const rows = [
      {
        name: "Vite a legno M6 x 60 mm",
        code: "FER-0001",
        quantity: 150,
        place: "D-03-1",
        supplier: "Ferramenta Nord",
        unit_cost: 0.11,
        category: "Ferramenta",
      },
      {
        name: "Vite a legno M4 x 40 mm",
        quantity: 480,
        place: "D-03-1",
        category: "Ferramenta",
      },
    ];
    const wrong = [
      ...rows,
      { name: "", quantity: 1 },
      { name: "Doppio", code: "IMB-0001" },
    ];
    const checked = await ok("/import", manager, "POST", { rows: wrong });
    assert.deepEqual(
      checked.problems.map(({ row }) => row),
      [2, 3],
    );
    assert.equal(
      (await call("/import", manager, "POST", { rows: wrong, apply: true }))
        .status,
      422,
    );
    assert.equal((await call("/import", mover, "POST", { rows })).status, 403);
    const key = randomUUID();
    await ok("/import", manager, "POST", { rows, apply: true }, key);
    await ok("/import", manager, "POST", { rows, apply: true }, key);
    const found = await ok("/articles?q=viti scaffale d", viewer);
    assert.deepEqual(found.items.map(({ code }) => code).sort(), [
      "FER-0001",
      "FER-0002",
    ]);
  });

  await t.test(
    "an article changes at one version and keeps its history",
    async () => {
      const pen = await find("CAN-0001");
      const {
        id,
        version,
        name,
        code,
        barcode,
        category,
        unit,
        place_id,
        minimum,
      } = await ok("/articles/" + pen.id, manager);
      const fields = {
        version,
        name: name + " fine",
        code,
        barcode,
        category,
        unit,
        place_id,
        minimum,
        shape: "pencil",
        aliases: "stilo",
      };
      assert.equal(
        (await call("/articles/" + id, mover, "PUT", fields)).status,
        403,
      );
      await ok("/articles/" + id, manager, "PUT", fields);
      assert.equal(
        (await call("/articles/" + id, manager, "PUT", fields)).status,
        409,
      );
      assert.equal((await ok("/articles?q=stilo", viewer)).items[0].id, id);
      assert.equal(
        (await call("/places/" + place_id, manager, "DELETE")).status,
        422,
      );
      const csv = await api(base + "/movements.csv", viewer);
      assert.equal(csv.status, 200);
      assert.match(await csv.text(), /Penna a sfera blu fine/);

      // The file is written for the person who takes it.
      const me = await (await api("me", viewer)).json();
      for (const [step, [language, file, heads]] of [
        ["en", "movements", '"When","Movement","Code"'],
        ["it", "movimenti", '"Quando";"Movimento";"Codice"'],
        ["es", "movimientos", '"Cuándo";"Movimiento";"Código"'],
        ["fr", "mouvements", '"Quand";"Mouvement";"Code"'],
        ["de", "bewegungen", '"Wann";"Bewegung";"Code"'],
      ].entries()) {
        const { name, timezone } = me;
        const version = me.version + step;
        await api("me/profile", viewer, "PUT", {
          name,
          timezone,
          version,
          language,
        });
        const answer = await api(base + "/movements.csv", viewer);
        assert.equal(
          answer.headers.get("content-disposition"),
          `attachment; filename=${file}.csv`,
        );
        const text = await answer.text();
        assert.ok(text.startsWith(heads), language);
        const width = text.split("\r\n")[0].split(/[,;]/).length;
        assert.equal(width, 12);
      }
    },
  );

  await t.test("the search of the workspace finds articles too", async () => {
    const groups = async (q, actor) => {
      const path = `workspaces/${w}/search/groups?q=` + encodeURIComponent(q);
      const answer = await (await api(path, actor)).json();
      return answer.groups.find(({ type }) => type === "articles");
    };
    const { items } = await groups("fotocamra", viewer);
    assert.deepEqual(
      items.map(({ kind, code, title }) => [kind, code, title]),
      [["article", "ATT-0001", "Fotocamera mirrorless"]],
    );
    // The warehouse offers the nearest article; the general search does not.
    const partly = "lucidare fotocamera";
    const nearest = await ok(
      "/articles?q=" + encodeURIComponent(partly),
      viewer,
    );
    assert.equal(nearest.items[0].code, "ATT-0001");
    assert.deepEqual((await groups(partly, viewer)).items, []);
    const path = `workspaces/${w}/search?type=articles&q=nastro`;
    assert.equal((await (await api(path, viewer)).json()).items.length, 1);
    assert.equal((await api(path, stranger)).status, 403);
  });

  await t.test("balances agree with the ledger", async () => {
    const { rows } = await admin.query(
      `SELECT count(*)::int AS wrong FROM (
         SELECT item_id,place_id,sum(quantity) AS quantity FROM (
           SELECT item_id,to_place AS place_id,quantity FROM stock_movements WHERE workspace_id=$1 AND to_place IS NOT NULL
           UNION ALL SELECT item_id,from_place,-quantity FROM stock_movements WHERE workspace_id=$1 AND from_place IS NOT NULL
         ) moved GROUP BY item_id,place_id
       ) ledger FULL JOIN (SELECT * FROM stock_balances WHERE workspace_id=$1) kept USING(item_id,place_id)
       WHERE ledger.quantity IS DISTINCT FROM kept.quantity`,
      [w],
    );
    assert.equal(rows[0].wrong, 0);
  });
});
