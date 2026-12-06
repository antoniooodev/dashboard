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

test("ADM-04 / AUTH-08 · departments are delegated, revisioned and tenant-scoped", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "forma-departments-"));
  const origin = "http://127.0.0.1:25881";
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
  cluster = await startLocalDatabase(directory, 25880);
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
      NODE_ENV: "test",
      DASHBOARD_LOCAL: "1",
      API_PORT: "25881",
      PUBLIC_ORIGIN: origin,
    },
    stdio: ["ignore", "ignore", "inherit"],
  });

  function api(path, { cookie, method = "GET", body } = {}) {
    return fetch(origin + "/api/v1/" + path, {
      method,
      headers: {
        Origin: origin,
        ...(cookie && { Cookie: cookie }),
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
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
    const profile = await (await api("me", { cookie })).json();
    return { cookie, digest, id, workspace: profile.workspaces[0].id };
  }
  const operator = await signIn();
  const peer = await signIn();
  const workspace = operator.workspace;
  const base = (target) => "workspaces/" + target + "/teams/departments";
  const list = (actor = operator, target = workspace) =>
    api(base(target), actor);
  const save = (id, body, actor = operator, target = workspace) =>
    api(base(target) + "/" + id, { ...actor, method: "PUT", body });
  async function result(request, status = 200) {
    const response = await request;
    const body = await response.json();
    assert.equal(response.status, status, JSON.stringify(body));
    return body;
  }

  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [workspace, peer.id],
  );
  const root = randomUUID();
  const otherRoot = randomUUID();
  const childDepartment = randomUUID();
  const foreignDepartment = randomUUID();
  const rootFields = { name: "Direzione", parent_id: null, revision: 0 };
  const otherRootFields = { ...rootFields, name: "Servizi" };
  const childFields = { name: "Operazioni", parent_id: root, revision: 0 };

  await result(list({}), 401);
  await result(list(peer), 403);
  await result(list(operator, peer.workspace), 403);
  await result(save(root, rootFields, peer), 403);
  assert.deepEqual(await result(list()), []);
  for (const settings of [
    "membership_mfa=false",
    "membership_mfa=true,authenticated_at=now()-interval '11 minutes'",
  ]) {
    await owner.query("UPDATE sessions SET " + settings + " WHERE digest=$1", [
      operator.digest,
    ]);
    await result(save(root, rootFields), 428);
  }
  await owner.query(
    "UPDATE sessions SET authenticated_at=now() WHERE digest=$1",
    [operator.digest],
  );

  assert.deepEqual(await result(save(root, rootFields)), {
    id: root,
    ...rootFields,
    revision: 1,
  });
  assert.equal((await result(save(root, rootFields))).revision, 1);
  await result(save(otherRoot, otherRootFields));
  await result(save(childDepartment, childFields));
  await result(save(foreignDepartment, rootFields, peer, peer.workspace));
  await result(
    save(randomUUID(), {
      ...otherRootFields,
      name: "Esterna",
      parent_id: foreignDepartment,
    }),
    404,
  );
  await result(
    save(randomUUID(), { ...rootFields, parent_id: "not-an-id" }),
    400,
  );
  await result(save(randomUUID(), rootFields), 409);
  await result(
    save(root, { ...rootFields, parent_id: root, revision: 1 }),
    409,
  );
  await result(
    save(root, { ...rootFields, parent_id: childDepartment, revision: 1 }),
    409,
  );
  assert.deepEqual(
    (await result(list())).map(({ id, parent_id }) => [id, parent_id]),
    [
      [root, null],
      [childDepartment, root],
      [otherRoot, null],
    ],
  );
  assert.deepEqual(
    (await result(list(peer, peer.workspace))).map(({ id }) => id),
    [foreignDepartment],
  );

  const move = { name: "Operazioni nord", parent_id: otherRoot, revision: 1 };
  assert.equal((await result(save(childDepartment, move))).revision, 2);
  assert.equal((await result(save(childDepartment, move))).revision, 2);
  await result(
    save(childDepartment, { ...move, name: "Modifica obsoleta" }),
    409,
  );
  const race = await Promise.all([
    save(root, { ...rootFields, parent_id: otherRoot, revision: 1 }),
    save(otherRoot, { ...otherRootFields, parent_id: root, revision: 1 }),
  ]);
  assert.deepEqual(race.map(({ status }) => status).sort(), [200, 409]);

  assert.deepEqual(
    (
      await owner.query(
        "SELECT name,parent_id,revision,actor_id FROM workspace_department_events WHERE workspace_id=$1 AND department_id=$2 ORDER BY revision",
        [workspace, childDepartment],
      )
    ).rows,
    [
      {
        name: "Operazioni",
        parent_id: root,
        revision: 1,
        actor_id: operator.id,
      },
      {
        name: "Operazioni nord",
        parent_id: otherRoot,
        revision: 2,
        actor_id: operator.id,
      },
    ],
  );
  await runtime.query("BEGIN");
  try {
    await runtime.query(
      "SELECT set_config('app.workspace_id',$1,true),set_config('app.user_id',$2,true)",
      [workspace, operator.id],
    );
    assert.equal(
      (await runtime.query("SELECT FROM workspace_departments")).rowCount,
      3,
    );
    assert.equal(
      (
        await runtime.query(
          "SELECT FROM workspace_departments WHERE workspace_id=$1",
          [peer.workspace],
        )
      ).rowCount,
      0,
    );
    await assert.rejects(
      runtime.query("UPDATE workspace_departments SET name='Unauthorized'"),
      { code: "42501" },
    );
  } finally {
    await runtime.query("ROLLBACK");
  }
  await assert.rejects(
    runtime.query("SELECT * FROM workspace_department_events"),
    { code: "42501" },
  );

  await t.test(
    "ADM-04 · a department move preserves the team roster and audits the change",
    async () => {
      const teamsPath = "workspaces/" + workspace + "/teams";
      const auditPath =
        "workspaces/" + workspace + "/admin/settings-audit?source=team";
      const teamId = randomUUID();
      const roster = { name: "Turno diurno", members: [peer.id] };
      const saveTeam = (body, actor = operator) =>
        api(teamsPath + "/" + teamId, { ...actor, method: "PUT", body });
      const directory = teamsPath + "?includeDepartments=true";
      const createTeam = { ...roster, revision: 0, department_id: root };

      await result(api(directory, peer), 403);
      await result(api(directory, {}), 401);
      await result(
        api(
          teamsPath + "?includeDepartments=false&includeDepartments=true",
          operator,
        ),
        400,
      );
      await result(saveTeam(createTeam, peer), 403);
      await result(
        saveTeam({ ...createTeam, department_id: foreignDepartment }),
        404,
      );
      await result(saveTeam({ ...createTeam, department_id: "invalid" }), 400);
      await owner.query(
        "UPDATE sessions SET membership_mfa=false WHERE digest=$1",
        [operator.digest],
      );
      await result(saveTeam(createTeam), 428);
      await owner.query(
        "UPDATE sessions SET membership_mfa=true WHERE digest=$1",
        [operator.digest],
      );
      assert.deepEqual(await result(saveTeam(createTeam)), {
        id: teamId,
        ...createTeam,
        revision: 1,
      });
      const placement = (await result(api(directory, operator))).teams[0];
      assert.equal(placement.department_id, root);
      const profileDirectory = await result(api(teamsPath, peer));
      assert.deepEqual(profileDirectory.teams, [
        { id: teamId, ...roster, revision: 1 },
      ]);
      assert.equal(Object.hasOwn(profileDirectory, "departments"), false);
      assert.equal(
        Object.hasOwn(
          (await result(api(teamsPath, operator))).teams[0],
          "department_id",
        ),
        false,
      );

      const legacy = { ...roster, name: "Turno mattina", revision: 1 };
      assert.deepEqual(await result(saveTeam(legacy)), {
        id: teamId,
        ...legacy,
        revision: 2,
      });
      assert.equal(
        (await result(api(directory, operator))).teams[0].department_id,
        root,
      );
      const move = { ...legacy, department_id: otherRoot, revision: 2 };
      const replies = await Promise.all([
        result(saveTeam(move)),
        result(saveTeam(move)),
      ]);
      assert.deepEqual(replies, [
        { id: teamId, ...move, revision: 3 },
        { id: teamId, ...move, revision: 3 },
      ]);
      await result(saveTeam({ ...move, department_id: null }), 409);

      const department = (await result(list())).find(
        ({ id }) => id === otherRoot,
      );
      await result(save(otherRoot, { ...department, name: "Servizi interni" }));
      const cleared = await result(
        saveTeam({ ...move, department_id: null, revision: 3 }),
      );
      assert.equal(cleared.department_id, null);
      assert.equal(cleared.revision, 4);
      assert.deepEqual(cleared.members, [peer.id]);
      assert.equal(
        (await result(api(directory, operator))).teams[0].department_id,
        null,
      );

      await owner.query(
        "INSERT INTO workspace_settings_audit_readers VALUES ($1,$2,now()+interval '5 minutes') ON CONFLICT DO NOTHING",
        [workspace, operator.id],
      );
      const audit = await result(api(auditPath, operator));
      assert.deepEqual(
        audit.events.map(({ change }) => change.departmentChange),
        [
          { previousName: "Servizi interni", name: null },
          { previousName: "Direzione", name: "Servizi" },
          undefined,
          { previousName: null, name: "Direzione" },
        ],
      );
      assert.deepEqual(
        audit.events.map(({ change }) => change.memberCount),
        [1, 1, 1, 1],
      );
      assert.deepEqual(
        audit.events.map(({ change }) => change.addedMemberCount),
        [0, 0, 0, null],
      );
      await result(api(auditPath, peer), 403);
      await assert.rejects(
        runtime.query(
          "INSERT INTO workspace_team_departments VALUES($1,$2,$3)",
          [workspace, teamId, root],
        ),
        { code: "42501" },
      );
    },
  );

  await owner.query(
    "DELETE FROM workspace_team_managers WHERE workspace_id=$1 AND user_id=$2",
    [workspace, operator.id],
  );
  await result(list(), 403);
  await result(save(childDepartment, move), 403);
  await result(
    api("workspaces/" + workspace + "/teams?includeDepartments=true", operator),
    403,
  );
});
