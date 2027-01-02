import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import pg from "pg";
import { startLocalDatabase } from "../scripts/local-database.mjs";

test("TASK-06 and PROJ-05 · scope task trees and dependencies and materialize recurring milestones", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "forma-task-relationships-"));
  const origin = "http://127.0.0.1:25827";
  let cluster, child, provisioning;
  t.after(async () => {
    if (child?.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    await provisioning?.end();
    await cluster?.stop();
    await rm(directory, { recursive: true, force: true });
  });
  cluster = await startLocalDatabase(directory, 25826);
  const credentials = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const url = new URL(cluster.url);
  url.username = "local_owner";
  url.password = credentials.admin;
  provisioning = new pg.Client({ connectionString: url.href });
  await provisioning.connect();
  await provisioning.query(`
    CREATE ROLE task_graph_fixture_executor NOLOGIN NOSUPERUSER NOBYPASSRLS;
    GRANT local_owner TO task_graph_fixture_executor WITH INHERIT TRUE, SET FALSE;
    ALTER FUNCTION set_task_parent(uuid,uuid,uuid,uuid) OWNER TO task_graph_fixture_executor;
    ALTER FUNCTION save_task_dependency(uuid,uuid,uuid,uuid,boolean) OWNER TO task_graph_fixture_executor;
    ALTER FUNCTION change_project_dependency(uuid,uuid,uuid,boolean) OWNER TO task_graph_fixture_executor;
    ALTER FUNCTION decide_task_work_log(uuid,uuid,uuid,text,text) OWNER TO task_graph_fixture_executor;
  `);
  child = spawn(process.execPath, ["dist/main.js"], {
    env: {
      ...process.env,
      DASHBOARD_LOCAL: "1",
      NODE_ENV: "test",
      API_PORT: "25827",
      PUBLIC_ORIGIN: origin,
      DATABASE_URL: cluster.url,
      // The board counts files only where an archive is configured.
      S3_ENDPOINT: "http://127.0.0.1:1",
      S3_BUCKET: "synthetic",
      S3_ACCESS_KEY_ID: "synthetic",
      S3_SECRET_ACCESS_KEY: "synthetic",
      CLAMAV_HOST: "127.0.0.1",
      CLAMAV_PORT: "1",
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
        "Idempotency-Key": key,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  async function result(pending, expected = 200) {
    const response = await pending;
    const body = await response.text();
    assert.equal(response.status, expected, body);
    return JSON.parse(body);
  }
  for (let attempt = 0; attempt < 75; attempt++) {
    assert.equal(child.exitCode, null);
    if (
      await api("auth/mode").then(
        (response) => response.ok,
        () => false,
      )
    )
      break;
    await wait(60);
  }
  async function signIn() {
    const response = await api("auth/local", null, "POST");
    assert.equal(response.status, 201);
    const cookie = response.headers.get("set-cookie").split(";")[0];
    const profile = await result(api("me", { cookie }));
    return {
      cookie,
      id: profile.account_id,
      workspace: profile.workspaces[0].id,
    };
  }
  const author = await signIn();
  const peer = await signIn();
  const outsider = await signIn();
  const root = "workspaces/" + author.workspace;
  const overview = await result(api(root + "/overview", author));
  const project = overview.projects.find(({ can_manage }) => can_manage);
  assert.ok(project);
  await provisioning.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [author.workspace, peer.id],
  );
  await provisioning.query(
    "INSERT INTO project_members(workspace_id,project_id,user_id) VALUES($1,$2,$3)",
    [author.workspace, project.id, peer.id],
  );
  const tasks = root + "/tasks";
  const defaults = {
    project_id: project.id,
    priority: "Media",
    due: "2031-02-01",
  };
  const post = (title, extra = {}, actor = author, key) =>
    api(tasks, actor, "POST", { ...defaults, title, ...extra }, key);
  const create = (title, extra, actor, key) =>
    result(post(title, extra, actor, key), 201);
  await t.test(
    "PROJ-05 · each reader arranges the own board in each workspace",
    async () => {
      const place = (actor, workspace = author.workspace) =>
        `workspaces/${workspace}/board/layout`;
      const read = (actor, workspace) =>
        result(api(place(actor, workspace), actor));
      const save = (actor, content, revision, workspace) =>
        api(place(actor, workspace), actor, "PUT", { content, revision });
      const content = { own: [{ id: "t", root: { text: "Synthetic tree" } }] };
      const empty = { content: {}, revision: 0 };
      assert.deepEqual(await read(author), empty);
      assert.deepEqual(await result(save(author, content, 0)), { revision: 1 });
      assert.deepEqual(await read(author), { content, revision: 1 });
      // A colleague and the second workspace have nothing of it.
      assert.deepEqual(await read(peer), empty);
      await result(save(peer, { own: [] }, 0));
      assert.deepEqual(await read(author), { content, revision: 1 });
      const second = (await result(api("me", author))).workspaces.find(
        ({ id }) => id !== author.workspace,
      ).id;
      assert.deepEqual(await read(author, second), empty);
      for (const actor of [outsider, null])
        assert.ok([401, 403].includes((await api(place(), actor)).status));
      assert.equal((await save(outsider, content, 0)).status, 403);
      // Only one of two windows that read the same revision saves.
      assert.deepEqual(
        (
          await Promise.all([
            save(author, content, 1),
            save(author, { own: [] }, 1),
          ])
        )
          .map(({ status }) => status)
          .toSorted(),
        [200, 409],
      );
      assert.equal((await save(author, content, 0)).status, 409);
      for (const [wrong, revision] of [
        [[], 2],
        [null, 2],
        [content, -1],
        [content, 1.5],
        [{ text: "\u0000" }, 2],
        [{ text: "\ud800" }, 2],
        [{ "\ud800": 1 }, 2],
        [{ text: "x".repeat(1_000_000) }, 2],
      ])
        assert.ok(
          [400, 413].includes((await save(author, wrong, revision)).status),
        );
    },
  );
  await t.test(
    "TASK-06 and PROJ-05 · the board gathers only what each reader can see",
    async () => {
      const board = (actor) => api(root + "/board", actor);
      const find = ({ tasks }, id) => tasks.find((task) => task.id === id);
      const parent = await create("Board parent");
      const steps = [true, false].map((checked) => ({
        id: randomUUID(),
        text: "Step",
        checked,
      }));
      const child = await create("Board child", {
        parent_id: parent.id,
        checklist: steps,
      });
      const waiting = await create("Board waiting");
      assert.equal(
        (
          await api(
            `${tasks}/${waiting.id}/relationships/dependencies`,
            author,
            "POST",
            { task_id: child.id },
          )
        ).status,
        204,
      );
      const shared = await create("Board shared", {
        assignee_id: author.id,
        share_with_project: true,
      });
      const note = await result(
        api(root + "/notes", author, "POST", {
          title: "Board private note",
          content: "",
          parent_id: null,
          tags: [],
        }),
        201,
      );
      const linked = await api(`${tasks}/${shared.id}/links`, author, "POST", {
        kind: "note",
        resource_id: note.id,
      });
      assert.equal(linked.status, 204);
      await provisioning.query(
        `INSERT INTO workspace_modules(workspace_id,module) VALUES($1,'storage') ON CONFLICT DO NOTHING`,
        [author.workspace],
      );
      const attach = async (filename, sharedWithTask) => {
        const id = randomUUID();
        await provisioning.query(
          `INSERT INTO note_attachments(workspace_id,task_id,owner_id,id,filename,size_bytes,digest,ready,shared_with_task)
           VALUES($1,$2,$3,$4,$5,7,$6,true,$7)`,
          [
            author.workspace,
            shared.id,
            author.id,
            id,
            filename,
            "0".repeat(64),
            sharedWithTask,
          ],
        );
        return id;
      };
      const open = await attach("open.txt", true);
      await attach("own.txt", false);

      const own = await result(board(author));
      assert.equal(own.complete, true);
      assert.deepEqual(find(own, child.id).checklist, { total: 2, checked: 1 });
      assert.equal(find(own, child.id).own, true);
      const related = own.relations.map(({ kind, task_id, target_id }) =>
        [kind, task_id, target_id].join(),
      );
      assert.ok(related.includes(["parent", child.id, parent.id].join()));
      assert.ok(related.includes(["dependency", waiting.id, child.id].join()));
      assert.equal(find(own, shared.id).materials, 3);
      assert.deepEqual(
        find(own, shared.id).links.map(({ kind, title }) => [kind, title]),
        [["note", "Board private note"]],
      );

      // A lead reads the shared task and its shared file, and nothing private.
      await provisioning.query(
        "UPDATE projects SET lead_id=$3 WHERE workspace_id=$1 AND id=$2",
        [author.workspace, project.id, peer.id],
      );
      const seen = await result(board(peer));
      const task = find(seen, shared.id);
      assert.equal(task.own, false);
      assert.deepEqual(
        task.files.map(({ id }) => id),
        [open],
      );
      assert.deepEqual(task.links, []);
      assert.equal(task.materials, 1);
      for (const hidden of [parent, child, waiting])
        assert.equal(find(seen, hidden.id), undefined);
      assert.equal(
        seen.relations.some(({ task_id }) => task_id === waiting.id),
        false,
      );

      // Without its module no file is named, and other people see nothing.
      await provisioning.query(
        "DELETE FROM workspace_modules WHERE workspace_id=$1 AND module='storage'",
        [author.workspace],
      );
      const bare = find(await result(board(author)), shared.id);
      assert.deepEqual([bare.files, bare.materials], [[], 1]);
      assert.equal((await board(outsider)).status, 403);
      assert.equal((await board()).status, 401);
      await provisioning.query(
        "UPDATE memberships SET active=false WHERE workspace_id=$1 AND user_id=$2",
        [author.workspace, peer.id],
      );
      assert.equal((await board(peer)).status, 403);
      await provisioning.query(
        "UPDATE memberships SET active=true WHERE workspace_id=$1 AND user_id=$2",
        [author.workspace, peer.id],
      );
      await provisioning.query(
        "UPDATE projects SET lead_id=$3 WHERE workspace_id=$1 AND id=$2",
        [author.workspace, project.id, author.id],
      );
    },
  );
  await t.test(
    "TASK-08 · task workflows enforce live workspace transitions and revisions",
    async () => {
      const task = await create("Synthetic workflow task");
      const versioned = (actor, revision, blocked_transitions) =>
        api(tasks + "/workflow", actor, "PUT", {
          revision,
          blocked_transitions,
        });
      const transition = (body, actor = author) =>
        api(tasks + "/" + task.id, actor, "PATCH", body);
      const workflow = async (actor) =>
        (await result(api(root + "/overview", actor))).taskWorkflow;
      assert.deepEqual(await workflow(author), {
        revision: 0,
        blocked_transitions: [],
        can_manage: true,
      });
      await provisioning.query(
        `INSERT INTO workspace_module_delegations(workspace_id,user_id,module,expires_at)
         VALUES($1,$2,'tasks',now()+interval '1 hour')
         ON CONFLICT(workspace_id,user_id,module) DO UPDATE SET expires_at=excluded.expires_at`,
        [author.workspace, author.id],
      );
      await provisioning.query(
        "UPDATE sessions SET membership_mfa=false WHERE user_id=$1",
        [author.id],
      );
      assert.equal((await versioned(author, 0, ["todo:done"])).status, 428);
      assert.equal((await versioned(peer, 0, ["todo:done"])).status, 403);
      assert.equal((await versioned(outsider, 0, ["todo:done"])).status, 403);
      const confirmation = await api("auth/local/confirm", author, "POST");
      assert.equal(confirmation.status, 204);
      author.cookie = confirmation.headers.get("set-cookie").split(";")[0];
      assert.equal((await versioned(author, 0, ["todo:todo"])).status, 400);
      assert.equal(
        (await versioned(author, 0, ["todo:done", "todo:done"])).status,
        400,
      );
      const blocked = ["todo:done", "done:todo"];
      const [saved, retried] = await Promise.all([
        result(versioned(author, 0, blocked)),
        result(versioned(author, 0, [...blocked].reverse())),
      ]);
      assert.deepEqual(saved, {
        revision: 1,
        blocked_transitions: [...blocked].reverse(),
      });
      assert.deepEqual(retried, saved);
      assert.deepEqual(await workflow(peer), { ...saved, can_manage: false });
      assert.equal((await versioned(author, 0, [])).status, 409);
      assert.equal(
        (await transition({ version: 1, done: true }, peer)).status,
        404,
      );
      assert.equal((await transition({ version: 1, done: true })).status, 422);
      assert.equal(
        (await transition({ version: 1, status: "done" })).status,
        422,
      );
      await result(transition({ version: 1, status: "in_review" }));
      await result(transition({ version: 2, done: true }));
      assert.equal((await transition({ version: 3, done: false })).status, 422);
      assert.equal((await transition({ version: 2, done: false })).status, 409);
      const foreign = await result(
        api("workspaces/" + outsider.workspace + "/overview", outsider),
      );
      assert.deepEqual(foreign.taskWorkflow.blocked_transitions, []);
      assert.equal(
        (await transition({ version: 3, done: false }, outsider)).status,
        403,
      );
      assert.deepEqual(await result(versioned(author, 1, [])), {
        revision: 2,
        blocked_transitions: [],
      });
      await result(transition({ version: 3, done: false }));
      await provisioning.query(
        "UPDATE workspace_module_delegations SET expires_at=now()-interval '1 second' WHERE workspace_id=$1 AND user_id=$2 AND module='tasks'",
        [author.workspace, author.id],
      );
      assert.equal((await versioned(author, 2, blocked)).status, 403);
      const history = await provisioning.query(
        "SELECT revision,actor_id FROM task_workflow_revisions WHERE workspace_id=$1 ORDER BY revision",
        [author.workspace],
      );
      assert.deepEqual(
        history.rows,
        [1, 2].map((revision) => ({ revision, actor_id: author.id })),
      );
    },
  );
  await t.test(
    "PROJ-05 · project prerequisites use the live project scope and reject cycles",
    async () => {
      const make = (name, actor = author) =>
        result(
          api("workspaces/" + actor.workspace + "/projects", actor, "POST", {
            name,
            category: "Synthetic",
            color: "teal",
          }),
          201,
        );
      const [first, second, unrelated] = await Promise.all([
        make("Synthetic prerequisite"),
        make("Synthetic subsequent project"),
        make("Other tenant prerequisite", outsider),
      ]);
      const base = (id) => root + "/projects/" + id;
      const list = (id, actor = author, query = "") =>
        result(api(base(id) + "/dependencies" + query, actor));
      const change = (id, target, verb = "PUT", actor = author) =>
        api(base(id) + "/dependencies/" + target, actor, verb);
      const options = base(project.id) + "/dependency-options?q=prerequisite";
      assert.deepEqual(
        (await result(api(options, author))).items.map(({ id }) => id),
        [first.id],
      );
      assert.equal((await api(options, peer)).status, 404);
      assert.equal((await api(options, outsider)).status, 403);
      assert.equal((await change(project.id, unrelated.id)).status, 404);
      assert.equal((await change(project.id, project.id)).status, 409);
      assert.equal(
        (await change(project.id, first.id, "PUT", peer)).status,
        404,
      );
      assert.deepEqual(await list(project.id, peer), {
        can_manage: false,
        items: [],
        next: null,
      });
      for (let attempt = 0; attempt < 2; attempt++)
        assert.equal((await change(project.id, first.id)).status, 204);
      assert.deepEqual((await list(project.id, peer)).items, [
        { id: first.id, name: "Synthetic prerequisite", status: "active" },
      ]);
      assert.deepEqual(
        (await list(project.id, author, "?after=" + first.id)).items,
        [],
      );
      assert.deepEqual((await result(api(options, author))).items, []);
      assert.equal((await change(first.id, second.id)).status, 204);
      assert.equal((await change(second.id, project.id)).status, 409);
      assert.equal((await change(first.id, second.id, "DELETE")).status, 204);
      const racing = await Promise.all([
        change(project.id, second.id),
        change(second.id, project.id),
      ]);
      assert.deepEqual(racing.map(({ status }) => status).sort(), [204, 409]);
      assert.equal(
        (await change(project.id, first.id, "DELETE", peer)).status,
        404,
      );
      for (let attempt = 0; attempt < 2; attempt++)
        assert.equal(
          (await change(project.id, first.id, "DELETE")).status,
          204,
        );
      assert.ok(
        !(await list(project.id, author)).items.some(
          ({ id }) => id === first.id,
        ),
      );
    },
  );
  const relationships = (id) => tasks + "/" + id + "/relationships";
  const get = (id, actor = author) => result(api(relationships(id), actor));
  const parent = (id, target, expected = null) =>
    api(relationships(id) + "/parent", author, "PUT", {
      parent_id: target,
      expected_relationship_id: expected,
    });
  const depend = (id, target, key) =>
    api(
      relationships(id) + "/dependencies",
      author,
      "POST",
      { task_id: target },
      key,
    );

  const parentTask = await create("Synthetic parent");
  const retryKey = randomUUID();
  const childTask = await create(
    "Synthetic child",
    { parent_id: parentTask.id },
    author,
    retryKey,
  );
  assert.deepEqual(
    await create(
      "Synthetic child",
      { parent_id: parentTask.id },
      author,
      retryKey,
    ),
    childTask,
  );
  const childRelations = await get(childTask.id);
  assert.equal(childRelations.parent.task_id, parentTask.id);
  assert.ok(
    (await get(parentTask.id)).entries.some(
      (entry) => entry.kind === "child" && entry.task_id === childTask.id,
    ),
  );
  assert.equal((await parent(parentTask.id, childTask.id)).status, 409);
  assert.equal((await parent(childTask.id, null)).status, 409);
  assert.equal(
    (await parent(childTask.id, null, childRelations.parent.id)).status,
    200,
  );
  assert.equal(
    (await parent(childTask.id, null, childRelations.parent.id)).status,
    200,
  );
  assert.equal((await parent(childTask.id, parentTask.id)).status, 200);
  assert.equal((await depend(parentTask.id, childTask.id)).status, 409);

  const a = await create("Synthetic dependency A");
  const b = await create("Synthetic dependency B");
  const aKey = randomUUID(),
    bKey = randomUUID();
  const attempts = await Promise.all([
    depend(a.id, b.id, aKey),
    depend(b.id, a.id, bKey),
  ]);
  assert.deepEqual(attempts.map(({ status }) => status).sort(), [204, 409]);
  const [blocking, blocked, replay] = attempts[0].ok
    ? [b, a, aKey]
    : [a, b, bKey];
  const edge = (await get(blocked.id)).entries.find(
    ({ kind }) => kind === "prerequisite",
  );
  assert.equal(edge.task_id, blocking.id);
  assert.equal((await depend(blocked.id, blocking.id, replay)).status, 204);
  const deletion = relationships(blocked.id) + "/dependencies/" + edge.id;
  for (let index = 0; index < 2; index++)
    assert.equal((await api(deletion, author, "DELETE")).status, 204);
  assert.equal((await depend(blocked.id, blocking.id, replay)).status, 204);
  assert.deepEqual((await get(blocked.id)).entries, []);

  const privatePeer = await create("Synthetic private peer task", {}, peer);
  const shared = await create("Synthetic shared task", {
    share_with_project: true,
  });
  assert.equal(
    (
      await parent(
        childTask.id,
        privatePeer.id,
        (await get(childTask.id)).parent.id,
      )
    ).status,
    404,
  );
  assert.equal((await depend(shared.id, parentTask.id)).status, 404);
  assert.equal((await api(relationships(childTask.id), peer)).status, 404);
  assert.equal((await api(relationships(childTask.id), outsider)).status, 403);
  const sharedChild = await result(
    api(tasks + "/" + childTask.id + "/share", author, "PUT", { version: 1 }),
  );
  assert.equal(sharedChild.version, 2);
  assert.equal((await get(childTask.id)).parent, null);
  const rejected = await post("Synthetic unattached task", {
    parent_id: privatePeer.id,
  });
  assert.equal(rejected.status, 404);
  assert.ok(
    !(await result(api(root + "/overview", author))).tasks.some(
      ({ title }) => title === "Synthetic unattached task",
    ),
  );

  const seriesKey = randomUUID();
  const scheduled = {
    starts_on: "2031-01-31",
    milestone: true,
    estimated_minutes: 75,
    recurrence: { frequency: "monthly", count: 2 },
  };
  const series = await create(
    "Synthetic recurring milestone",
    scheduled,
    author,
    seriesKey,
  );
  assert.equal(series.count, 2);
  assert.equal(series.series_id, series.id);
  assert.deepEqual(
    await create("Synthetic recurring milestone", scheduled, author, seriesKey),
    series,
  );
  const occurrences = (
    await result(api(root + "/overview", author))
  ).tasks.filter(({ title }) => title === "Synthetic recurring milestone");
  assert.deepEqual(
    occurrences.map(({ due, milestone, estimated_minutes }) => [
      due,
      milestone,
      estimated_minutes,
    ]),
    [
      ["2031-02-01", true, 75],
      ["2031-04-01", true, 75],
    ],
  );
  const details = await result(
    api(tasks + "/" + occurrences[1].id + "/details", author),
  );
  assert.equal(details.starts_on, "2031-03-31");
  assert.equal(details.series_ordinal, 2);
  assert.equal(details.series_size, 2);
  assert.equal(details.estimated_minutes, 75);
  assert.equal(
    (await post("Synthetic invalid estimate", { estimated_minutes: 1.5 }))
      .status,
    400,
  );
  const cleared = await api(
    tasks + "/" + details.id + "/details",
    author,
    "PUT",
    { ...details, estimated_minutes: null },
  );
  assert.equal(cleared.status, 200);
  assert.equal(
    (await result(api(tasks + "/" + details.id + "/details", author)))
      .estimated_minutes,
    undefined,
  );
  assert.equal(
    (
      await post(
        "Synthetic recurring milestone",
        { ...scheduled, recurrence: { frequency: "monthly", count: 3 } },
        author,
        seriesKey,
      )
    ).status,
    409,
  );
  const projectSummary = await result(
    api(root + "/projects/" + project.id + "/overview", author),
  );
  assert.ok(
    projectSummary.resources.tasks.some(
      ({ id, milestone }) => id === series.id && milestone,
    ),
  );

  await t.test(
    "TASK-08 / PROJ-06 · personal draft templates copy allowlisted fields",
    async () => {
      const taskTemplates = root + "/templates/task";
      const projectTemplates = root + "/templates/project";
      const id = randomUUID();
      const taskTemplate = {
        name: "Synthetic onboarding template",
        fields: {
          ...defaults,
          title: "Synthetic onboarding",
          description: "Synthetic checklist",
          tags: ["Synthetic"],
          checklist: [
            { id: randomUUID(), text: "Review draft", checked: true },
          ],
          milestone: true,
          estimated_minutes: 25,
          assignee_id: peer.id,
          share_with_project: true,
        },
      };
      const saved = await result(
        api(`${taskTemplates}/${id}`, author, "PUT", taskTemplate),
      );
      assert.deepEqual(saved.fields, {
        title: taskTemplate.fields.title,
        priority: "Media",
        description: "Synthetic checklist",
        tags: ["Synthetic"],
        checklist: ["Review draft"],
        milestone: true,
        estimated_minutes: 25,
      });
      assert.deepEqual(
        await result(
          api(`${taskTemplates}/${id}`, author, "PUT", taskTemplate),
        ),
        saved,
      );
      assert.deepEqual(await result(api(taskTemplates, peer)), []);
      assert.equal((await api(taskTemplates, outsider)).status, 403);
      assert.equal(
        (
          await api(`${taskTemplates}/${id}`, author, "PUT", {
            ...taskTemplate,
            name: "New name",
          })
        ).status,
        409,
      );
      assert.equal(
        (
          await api(
            `${taskTemplates}/${randomUUID()}`,
            author,
            "PUT",
            taskTemplate,
          )
        ).status,
        409,
      );
      assert.equal(
        (await api(`${taskTemplates}/${id}`, peer, "DELETE")).status,
        204,
      );
      assert.deepEqual(await result(api(taskTemplates, author)), [saved]);
      const projectDraft = await result(
        api(`${projectTemplates}/${id}`, author, "PUT", {
          name: "Synthetic project template",
          fields: {
            name: "Synthetic project",
            category: "Internal",
            color: "violet",
            description: "Synthetic format",
            code: "PRIVATE",
            starts_on: "2027-01-01",
            workspace_team_id: peer.id,
          },
        }),
      );
      assert.deepEqual(projectDraft.fields, {
        name: "Synthetic project",
        category: "Internal",
        color: "violet",
        description: "Synthetic format",
      });
      assert.equal(
        (await api(`${taskTemplates}/${id}`, author, "DELETE")).status,
        204,
      );
      assert.deepEqual(await result(api(taskTemplates, author)), []);
    },
  );

  await t.test(
    "NOTE-06 · personal page templates preserve blocks without copying access",
    async () => {
      const base = root + "/templates/note";
      const path = base + "/" + randomUUID();
      const blocks = {
        type: "doc",
        content: [
          {
            type: "heading",
            attrs: { level: 2 },
            content: [{ type: "text", text: "Synthetic format" }],
          },
        ],
      };
      const fixture = {
        name: "Synthetic page format",
        fields: {
          title: "Synthetic page",
          blocks,
          tags: ["format"],
          parent_id: randomUUID(),
          favorite: true,
        },
      };
      const saved = await result(api(path, author, "PUT", fixture));
      assert.deepEqual(saved.fields, {
        title: fixture.fields.title,
        content: "",
        blocks,
        tags: ["format"],
      });
      assert.deepEqual(await result(api(path, author, "PUT", fixture)), saved);
      assert.deepEqual(await result(api(base, peer)), []);
      assert.equal((await api(base, outsider)).status, 403);
      assert.equal((await api(path, peer, "DELETE")).status, 204);
      assert.deepEqual(await result(api(base, author)), [saved]);
      assert.equal(
        (
          await api(base + "/" + randomUUID(), author, "PUT", {
            name: "Oversized template",
            fields: { title: "Oversized template", content: "a".repeat(20000) },
          })
        ).status,
        400,
      );
      const cut = base + "/" + randomUUID();
      const { fields } = await result(
        api(cut, author, "PUT", {
          name: "Cut emoji",
          fields: { title: "Cut emoji", content: "End \ud83d" },
        }),
      );
      assert.equal(fields.content, "End \ufffd");
      assert.equal((await api(cut, author, "DELETE")).status, 204);
      const note = await result(
        api(root + "/notes", author, "POST", saved.fields),
        201,
      );
      assert.deepEqual(note.blocks, blocks);
      assert.equal(note.parent_id, null);
      assert.equal(note.favorite, false);
      assert.equal((await api(root + "/notes/" + note.id, peer)).status, 404);
      assert.equal((await api(path, author, "DELETE")).status, 204);
      assert.deepEqual(await result(api(base, author)), []);
    },
  );
  await t.test(
    "TASK-08 / PROJ-06 · workspace templates enforce module delegation and durable revocation",
    async () => {
      const base = root + "/templates/task/shared";
      const id = randomUUID();
      const path = base + "/" + id;
      const projects = root + "/templates/project/shared";
      const taskTemplate = {
        name: "Synthetic workspace checklist",
        fields: {
          ...defaults,
          title: "Synthetic shared task",
          assignee_id: peer.id,
          share_with_project: true,
          checklist: [
            { id: randomUUID(), text: "Review finish", checked: true },
          ],
        },
      };
      await provisioning.query(
        `INSERT INTO workspace_module_delegations(workspace_id,user_id,module,expires_at)
         VALUES($1,$2,'tasks',now()+interval '1 hour'),($1,$3,'projects',now()+interval '1 hour')
         ON CONFLICT(workspace_id,user_id,module) DO UPDATE SET expires_at=excluded.expires_at`,
        [author.workspace, author.id, peer.id],
      );
      assert.deepEqual(await result(api(base, peer)), {
        items: [],
        can_publish: false,
      });
      assert.deepEqual(await result(api(projects, peer)), {
        items: [],
        can_publish: true,
      });
      assert.equal((await api(path, peer, "PUT", taskTemplate)).status, 403);
      assert.equal((await api(path, outsider)).status, 403);
      await provisioning.query(
        "UPDATE sessions SET membership_mfa=false WHERE user_id=$1",
        [author.id],
      );
      assert.equal((await api(path, author, "PUT", taskTemplate)).status, 428);
      const confirmed = await api("auth/local/confirm", author, "POST");
      assert.equal(confirmed.status, 204);
      author.cookie = confirmed.headers.get("set-cookie").split(";")[0];
      assert.deepEqual(await result(api(path, author, "PUT", taskTemplate)), {
        id,
      });
      assert.deepEqual(await result(api(path, author, "PUT", taskTemplate)), {
        id,
      });
      assert.deepEqual(await result(api(base, peer)), {
        items: [{ id, name: taskTemplate.name }],
        can_publish: false,
      });
      const read = await result(api(path, peer));
      assert.deepEqual(read.fields.checklist, ["Review finish"]);
      assert.equal(read.fields.project_id, undefined);
      assert.equal(read.fields.assignee_id, undefined);
      assert.equal(read.fields.share_with_project, undefined);
      const separateCatalog = base.replace(
        author.workspace,
        outsider.workspace,
      );
      assert.deepEqual(
        (await result(api(separateCatalog, outsider))).items,
        [],
      );
      assert.equal(
        (await api(separateCatalog + "/" + id, outsider)).status,
        404,
      );
      assert.equal((await api(path, peer, "DELETE")).status, 403);
      assert.equal((await api(path, author, "DELETE")).status, 204);
      assert.equal((await api(path, author, "DELETE")).status, 204);
      assert.equal((await api(path, peer)).status, 404);
      assert.equal((await api(path, author, "PUT", taskTemplate)).status, 409);
      const {
        rows: [removed],
      } = await provisioning.query(
        "SELECT revoked_by,fields FROM workspace_draft_templates WHERE workspace_id=$1 AND id=$2",
        [author.workspace, id],
      );
      assert.deepEqual(removed, { revoked_by: author.id, fields: null });
      await provisioning.query(
        "UPDATE workspace_module_delegations SET expires_at=now()-interval '1 second' WHERE workspace_id=$1 AND user_id=$2 AND module='tasks'",
        [author.workspace, author.id],
      );
      assert.equal((await api(path, author, "PUT", taskTemplate)).status, 403);
    },
  );

  await t.test(
    "TASK-07 · work logs separate private time and delegated reviews",
    async () => {
      const shared = await create(
        "Synthetic task with work logs",
        { share_with_project: true },
        peer,
      );
      const path = `${tasks}/${shared.id}/work-logs`;
      const response = await result(api(path, peer));
      const body = { worked_on: response.today, minutes: 45, submit: true };
      const submit = (value, key, actor = peer) =>
        api(path, actor, "POST", value, key);
      const decide = (entry, decision, actor = author) =>
        api(`${path}/${entry}/decision`, actor, "PUT", { decision });
      assert.equal(response.can_log, true);
      assert.equal(response.can_submit, true);
      const privateLog = await result(submit({ ...body, submit: false }), 201);
      const key = randomUUID();
      const [submission, replay] = await Promise.all([
        result(submit(body, key), 201),
        result(submit(body, key), 201),
      ]);
      assert.deepEqual(submission, replay);
      assert.equal((await submit({ ...body, minutes: 46 }, key)).status, 409);
      assert.equal((await submit({ ...body, minutes: 0 })).status, 400);
      assert.equal(
        (await submit({ ...body, worked_on: "2999-01-01" })).status,
        400,
      );
      assert.equal((await submit(body, randomUUID(), author)).status, 403);
      const review = await result(api(path, author));
      assert.deepEqual(
        review.entries.map(({ id }) => id),
        [submission.id],
      );
      assert.equal(review.entries[0].can_decide, true);
      const waiting = async (actor) =>
        (
          await result(api(`workspaces/${author.workspace}/attention`, actor))
        ).work_logs.items.filter(({ task_id }) => task_id === shared.id);
      const [item, ...others] = await waiting(author);
      assert.deepEqual(others, []);
      assert.equal(item.id, submission.id);
      assert.equal(item.minutes, 45);
      assert.equal(item.task_title, "Synthetic task with work logs");
      assert.deepEqual(await waiting(peer), []);
      assert.equal(
        (await api(`workspaces/${author.workspace}/attention`, outsider))
          .status,
        403,
      );
      assert.equal((await decide(submission.id, "approved", peer)).status, 404);
      assert.equal((await decide(privateLog.id, "approved")).status, 404);
      assert.equal((await api(path, outsider)).status, 403);
      await provisioning.query(
        "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
        [author.workspace, outsider.id],
      );
      assert.equal((await api(path, outsider)).status, 404);
      assert.deepEqual(await waiting(outsider), []);
      await provisioning.query(
        "UPDATE sessions SET membership_mfa=false WHERE user_id=$1",
        [author.id],
      );
      assert.equal((await decide(submission.id, "approved")).status, 428);
      await provisioning.query(
        "UPDATE sessions SET membership_mfa=true,authenticated_at=now() WHERE user_id=$1",
        [author.id],
      );
      const decisions = await Promise.all([
        decide(submission.id, "approved"),
        decide(submission.id, "rejected"),
      ]);
      assert.deepEqual(
        decisions.map(({ status }) => status).sort(),
        [200, 409],
      );
      const decided = (await result(api(path, peer))).entries.find(
        ({ id }) => id === submission.id,
      );
      assert.equal(decided.status, decisions[0].ok ? "approved" : "rejected");
      assert.deepEqual(await waiting(author), []);
      assert.equal((await decide(submission.id, decided.status)).status, 200);
      const leadTask = await create("Synthetic lead work log", {
        share_with_project: true,
      });
      const leadPath = `${tasks}/${leadTask.id}/work-logs`;
      const own = await result(api(leadPath, author, "POST", body), 201);
      assert.equal(
        (
          await api(`${leadPath}/${own.id}/decision`, author, "PUT", {
            decision: "approved",
          })
        ).status,
        404,
      );
      await provisioning.query(
        "DELETE FROM memberships WHERE workspace_id=$1 AND user_id=$2",
        [author.workspace, outsider.id],
      );
    },
  );

  await t.test(
    "PROJ-06 · project task CSV uses live visibility and safe cells",
    async () => {
      const report = root + "/projects/" + project.id + "/task-plan.csv";
      await create('=1+2 "quoted", synthetic');
      const exportResponse = await api(report, author);
      assert.equal(exportResponse.status, 200);
      assert.match(
        exportResponse.headers.get("cache-control"),
        /(?:^|,\s*)no-store(?:,|$)/,
      );
      assert.match(exportResponse.headers.get("content-type"), /^text\/csv/);
      assert.match(
        exportResponse.headers.get("content-disposition"),
        /attachment;.*\.csv/,
      );
      const csv = await exportResponse.text();
      assert.match(
        csv,
        /id,title,starts_on,due,status,priority,milestone,estimated_minutes/,
      );
      assert.ok(csv.includes('"\'=1+2 ""quoted"", synthetic"'));
      assert.ok(
        csv.includes(
          '"Synthetic recurring milestone","2031-01-31","2031-02-01","todo","Media","true","75"',
        ),
      );
      assert.ok(!csv.includes("Synthetic private peer task"));
      const peerCsv = await api(report, peer);
      assert.equal(peerCsv.status, 200);
      const peerRows = await peerCsv.text();
      assert.ok(peerRows.includes("Synthetic private peer task"));
      assert.ok(!peerRows.includes("Synthetic recurring milestone"));
      assert.equal((await api(report, outsider)).status, 403);
    },
  );

  await t.test(
    "PROJ-06 · project report includes every visible resource with live authorization",
    async () => {
      const report = root + "/projects/" + project.id + "/report.json";
      const added = [];
      for (let index = 0; index < 21; index++) {
        added.push(
          await create("Synthetic report activity " + index, {
            description: "Synthetic export description",
          }),
        );
      }
      const response = await api(report, author);
      assert.equal(response.status, 200);
      assert.match(response.headers.get("cache-control"), /no-store/);
      assert.match(
        response.headers.get("content-disposition"),
        /^attachment;.*\.json/,
      );
      const data = await response.json();
      assert.equal(data.schema_version, 1);
      assert.equal(data.project.id, project.id);
      assert.equal(
        data.resources.tasks.filter(
          (task) =>
            task.description === "Synthetic export description" &&
            added.some(({ id }) => task.id === id),
        ).length,
        21,
      );
      assert.equal(
        data.resources.tasks.some(
          ({ title }) => title === "Synthetic private peer task",
        ),
        false,
      );
      const peerData = await result(api(report, peer));
      assert.equal(
        peerData.resources.tasks.some(
          ({ title }) => title === "Synthetic private peer task",
        ),
        true,
      );
      assert.equal(
        peerData.resources.tasks.some(({ id }) => id === added[0].id),
        false,
      );
      const peerPortfolio = (
        await result(api(root + "/overview", peer))
      ).projects.find(({ id }) => id === project.id);
      assert.equal(peerPortfolio.status, data.project.status);
      assert.deepEqual(peerPortfolio.visible_progress, {
        total: peerData.progress.total,
        completed: peerData.progress.completed,
      });
      assert.equal((await api(report, outsider)).status, 403);
      const wrongWorkspace = report.replace(
        author.workspace,
        outsider.workspace,
      );
      assert.equal((await api(wrongWorkspace, outsider)).status, 404);
      await provisioning.query(
        "DELETE FROM workspace_modules WHERE workspace_id=$1 AND module='tasks'",
        [author.workspace],
      );
      const disabled = await result(api(report, author));
      assert.deepEqual(disabled.resources.tasks, []);
      const disabledPortfolio = (
        await result(api(root + "/overview", author))
      ).projects.find(({ id }) => id === project.id);
      assert.equal(disabledPortfolio.visible_progress, null);
      assert.equal(
        (await api(report.replace("report.json", "task-plan.csv"), author))
          .status,
        403,
      );
    },
  );
  await t.test(
    "PROJ-05 · planned budget and allocations require live management and fresh authentication",
    async () => {
      const plannedProject = await result(
        api(root + "/projects", author, "POST", {
          name: "Synthetic budget and allocation project",
          category: "Synthetic",
          color: "teal",
        }),
        201,
      );
      const projectBase = root + "/projects/" + plannedProject.id;
      const path = projectBase + "/planning";
      const existing = await result(api(path, author));
      assert.equal(existing.revision, 0);
      assert.equal(existing.budget, null);
      assert.equal((await api(path, peer)).status, 404);
      assert.equal((await api(path, outsider)).status, 403);
      await provisioning.query(
        "UPDATE sessions SET authenticated_at=now()-interval '1 hour' WHERE user_id=$1",
        [author.id],
      );
      const budget = {
        revision: 0,
        budget: { amount: "1200.50", currency: "EUR" },
      };
      assert.equal((await api(path, author, "PUT", budget)).status, 428);
      const confirm = await api("auth/local/confirm", author, "POST");
      assert.equal(confirm.status, 204);
      const lead = {
        ...author,
        cookie: confirm.headers.get("set-cookie").split(";")[0],
      };
      const membership = projectBase + "/members/" + peer.id;
      assert.deepEqual(
        await result(
          api(membership, lead, "PUT", { role: "member", version: 0 }),
        ),
        { version: 1 },
      );
      assert.equal((await api(path, peer)).status, 404);
      const saved = await result(api(path, lead, "PUT", budget));
      assert.equal(saved.revision, 1);
      assert.deepEqual(saved.budget, { amount: "1200.5", currency: "EUR" });
      assert.deepEqual(await result(api(path, lead, "PUT", budget)), saved);
      const allocation = {
        member_id: peer.id,
        starts_on: "2031-02-01",
        ends_on: "2031-02-28",
        minutes: 1200,
      };
      assert.equal(
        (
          await api(path, lead, "PUT", {
            revision: 1,
            allocation: { ...allocation, member_id: outsider.id },
          })
        ).status,
        404,
      );
      assert.equal(
        (
          await api(path, lead, "PUT", {
            revision: 1,
            allocation: { ...allocation, ends_on: "2031-01-31" },
          })
        ).status,
        400,
      );
      const changes = await Promise.all([
        api(path, lead, "PUT", { revision: 1, allocation }),
        api(path, lead, "PUT", {
          revision: 1,
          allocation: { ...allocation, minutes: 90 },
        }),
      ]);
      assert.deepEqual(changes.map(({ status }) => status).sort(), [200, 409]);
      const updated = await changes.find(({ ok }) => ok).json();
      assert.equal(updated.revision, 2);
      assert.equal(
        updated.roster.find(({ id }) => id === peer.id).allocation.starts_on,
        "2031-02-01",
      );
      assert.deepEqual(
        await result(
          api(membership, lead, "PUT", { role: "delegate", version: 1 }),
        ),
        { version: 2 },
      );
      assert.deepEqual(await result(api(path, peer)), updated);
      assert.deepEqual(
        await result(
          api(membership, lead, "PUT", { role: "member", version: 2 }),
        ),
        { version: 3 },
      );
      assert.equal((await api(path, peer)).status, 404);
      assert.deepEqual(
        await result(
          api(membership, lead, "PUT", { role: "removed", version: 3 }),
        ),
        { version: 4 },
      );
      assert.equal(
        (await result(api(path, lead))).roster.some(({ id }) => id === peer.id),
        false,
      );
      const setup = [author.workspace, plannedProject.id];
      assert.equal(
        (
          await provisioning.query(
            "SELECT 1 FROM project_resource_allocations WHERE workspace_id=$1 AND project_id=$2",
            setup,
          )
        ).rowCount,
        0,
      );
      assert.equal(
        (
          await provisioning.query(
            "SELECT 1 FROM project_plan_events WHERE workspace_id=$1 AND project_id=$2",
            setup,
          )
        ).rowCount,
        2,
      );
    },
  );
});
