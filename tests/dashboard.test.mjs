import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import pg from "pg";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { startLocalDatabase } from "../scripts/local-database.mjs";

const origin = "http://127.0.0.1:54319";
let cluster,
  directory,
  child,
  client,
  tokenA,
  tokenB,
  workspace,
  second,
  userA,
  userB;
function api(path, token, method = "GET", body, from = origin) {
  return fetch(origin + "/api/v1/" + path, {
    method,
    headers: {
      Origin: from,
      "Content-Type": "application/json",
      Cookie: token || "",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}
async function signup() {
  const response = await api("auth/local", null, "POST");
  assert.equal(response.status, 201);
  return response.headers.get("set-cookie").split(";")[0];
}
before(async () => {
  directory = await mkdtemp(join(tmpdir(), "forma-test-"));
  cluster = await startLocalDatabase(directory, 54318);
  client = new pg.Client({ connectionString: cluster.url });
  await client.connect();
  child = spawn(process.execPath, ["apps/api/dist/main.js"], {
    env: {
      ...process.env,
      DATABASE_URL: cluster.url,
      NODE_ENV: "test",
      DASHBOARD_LOCAL: "1",
      API_PORT: "54319",
      PUBLIC_ORIGIN: origin,
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  for (let i = 0; i < 100; i++) {
    if (
      await api("auth/mode").then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    await wait(100);
  }
  tokenA = await signup();
  tokenB = await signup();
  const profile = await (await api("me", tokenA)).json();
  [workspace, second] = profile.workspaces.map((w) => w.id);
  const subject = async (token) =>
    (
      await client.query("SELECT user_id FROM sessions WHERE digest=$1", [
        createHash("sha256").update(token.split("=")[1]).digest("hex"),
      ])
    ).rows[0].user_id;
  userA = await subject(tokenA);
  userB = await subject(tokenB);
});
after(async () => {
  if (child && child.exitCode === null) {
    const done = new Promise((resolve) => child.once("exit", resolve));
    child.kill();
    await done;
  }
  if (client) await client.end();
  if (cluster) await cluster.stop();
  if (directory) await rm(directory, { recursive: true, force: true });
});

test("Migration 012 preserves private note revisions and establishes leads only from creation receipts", async () => {
  const config = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const credentials = {
    host: "127.0.0.1",
    port: 54318,
    user: "local_owner",
    password: config.admin,
  };
  const owner = new pg.Client({ ...credentials, database: "postgres" });
  await owner.connect();
  try {
    await owner.query("CREATE DATABASE collaboration_upgrade");
  } finally {
    await owner.end();
  }
  const db = new pg.Client({
    ...credentials,
    database: "collaboration_upgrade",
  });
  await db.connect();
  try {
    const files = new URL("../apps/api/migrations/", import.meta.url);
    await db.query("BEGIN");
    for (const name of (await readdir(files))
      .filter((name) => name.endsWith(".sql") && name < "012")
      .sort()) {
      await db.query(await readFile(new URL(name, files), "utf8"));
    }
    const uid = randomUUID(),
      wid = randomUUID(),
      pid = randomUUID(),
      legacy = randomUUID(),
      demo = randomUUID(),
      tid = randomUUID();
    await db.query(
      "INSERT INTO identities(id,issuer,subject,name) VALUES($1,'local-development','qa','QA')",
      [uid],
    );
    await db.query(
      "INSERT INTO workspaces(id,name) VALUES($1,'Studio Atlas')",
      [wid],
    );
    await db.query(
      "INSERT INTO memberships(workspace_id,user_id,may_create_projects) VALUES($1,$2,true)",
      [wid, uid],
    );
    await db.query(
      "INSERT INTO projects(workspace_id,id,name,category,color) VALUES($1,$2,'One','QA','teal'),($1,$3,'Two','QA','teal')",
      [wid, pid, legacy],
    );
    await db.query(
      "INSERT INTO create_requests VALUES($1,$2,'project',$3,'synthetic',$4)",
      [wid, uid, randomUUID(), pid],
    );
    await db.query(
      "INSERT INTO tasks(workspace_id,id,project_id,owner_id,title,due,priority,note_text,note_version) VALUES($1,$2,$3,$4,'QA',current_date,'Media','Legacy private text',7)",
      [wid, tid, pid, uid],
    );
    await db.query(
      "INSERT INTO projects(workspace_id,id,name,category,color) VALUES($1,$2,'Design system','Design','violet')",
      [wid, demo],
    );
    await db.query(
      "INSERT INTO tasks(workspace_id,project_id,owner_id,title,due,priority) VALUES($1,$2,$3,'Demo',current_date,'Media')",
      [wid, demo, uid],
    );
    await db.query("COMMIT");
    await db.query("BEGIN");
    const copy = randomUUID();
    await db.query(
      "INSERT INTO projects(workspace_id,id,name,category,color) SELECT workspace_id,$2,name,category,color FROM projects WHERE id=$1",
      [demo, copy],
    );
    await db.query(
      "INSERT INTO tasks(workspace_id,project_id,owner_id,title,due,priority) SELECT workspace_id,$2,owner_id,title,due,priority FROM tasks WHERE project_id=$1",
      [demo, copy],
    );
    await db.query(
      await readFile(new URL("012_project_collaboration.sql", files), "utf8"),
    );
    assert.deepEqual(
      (
        await db.query(
          "SELECT author_id,text,version FROM task_notepads WHERE workspace_id=$1 AND task_id=$2",
          [wid, tid],
        )
      ).rows,
      [{ author_id: uid, text: "Legacy private text", version: 7 }],
    );
    assert.equal(
      (await db.query("SELECT lead_id FROM projects WHERE id=$1", [legacy]))
        .rows[0].lead_id,
      null,
    );
    assert.deepEqual(
      (await db.query("SELECT project_id,user_id FROM project_members")).rows,
      [{ project_id: pid, user_id: uid }],
    );
    const repair = await readFile(
      new URL("../scripts/restore-demo-project-leads.sql", import.meta.url),
      "utf8",
    );
    assert.equal((await db.query(repair)).rowCount, 1);
    assert.equal((await db.query(repair)).rowCount, 0);
    assert.deepEqual(
      (
        await db.query(
          "SELECT user_id FROM project_members WHERE project_id=$1",
          [demo],
        )
      ).rows,
      [{ user_id: uid }],
    );
    assert.equal(
      (await db.query("SELECT lead_id FROM projects WHERE id=$1", [copy]))
        .rows[0].lead_id,
      null,
    );
    await db.query("COMMIT");
  } finally {
    await db.end();
  }
});
test("AC-03 · overview, mutations and RLS require both membership and correct resource scope", async () => {
  const route = "workspaces/" + workspace;
  assert.equal((await api(route + "/overview")).status, 401);
  assert.equal((await api(route + "/overview", tokenB)).status, 403);
  const data = await (await api(route + "/overview", tokenA)).json();
  assert.equal(data.projects.length, 4);
  assert.equal(data.tasks.length, 40);
  assert.equal(data.trend.length, 14);
  assert.equal((await client.query("SELECT id FROM tasks")).rowCount, 0);
  const sample = data.tasks[0];
  assert.equal(
    (
      await api(
        "workspaces/" + second + "/tasks/" + sample.id,
        tokenA,
        "PATCH",
        { done: true, version: sample.version },
      )
    ).status,
    404,
  );
  const newTask = {
    project_id: sample.project_id,
    title: "Controllo",
    due: "2026-11-18",
    priority: "Media",
  };
  assert.equal(
    (await api("workspaces/" + second + "/tasks", tokenA, "POST", newTask))
      .status,
    404,
  );
  assert.equal(
    (
      await api(
        route + "/tasks",
        tokenA,
        "POST",
        newTask,
        "https://untrusted.invalid",
      )
    ).status,
    403,
  );
});

test("AC-05 · project and task persist, counters and optimistic version reflect the write", async () => {
  const route = "workspaces/" + workspace;
  const project = await (
    await api(route + "/projects", tokenA, "POST", {
      name: "Test",
      category: "QA",
      color: "teal",
    })
  ).json();
  const draft = {
    title: "Verifica persistente",
    project_id: project.id,
    priority: "Alta",
    due: "2026-11-20",
  };
  const created = await api(route + "/tasks", tokenA, "POST", draft);
  assert.equal(created.status, 201);
  const task = await created.json();
  const change = () =>
    api(route + "/tasks/" + task.id, tokenA, "PATCH", {
      version: 1,
      done: true,
    });
  const writes = await Promise.all([change(), change()]);
  assert.deepEqual(writes.map((r) => r.status).sort(), [200, 409]);
  const result = await (await api(route + "/overview", tokenA)).json();
  assert.equal(result.projects.find((p) => p.id === project.id).completed, 1);
  assert.equal(result.tasks.find((t) => t.id === task.id).done, true);
  assert.equal(
    (
      await api(route + "/tasks", tokenA, "POST", {
        ...draft,
        due: "2026-02-31",
      })
    ).status,
    400,
  );
});

test("Private tasks remain hidden from an active same-workspace peer", async () => {
  await client.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [workspace, userB],
  );
  const response = await api("workspaces/" + workspace + "/overview", tokenB);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.ok(data.projects.length);
  assert.deepEqual(data.tasks, []);
  assert.ok(data.projects.every((p) => p.total === 0));
  assert.ok(data.trend.every((d) => d.opened === 0 && d.closed === 0));
});
test("CAL-01/02/03 · all-day invitations follow the roster at creation and individual RSVP revisions", async () => {
  const base = "workspaces/" + workspace;
  const project = await (
    await api(base + "/projects", tokenA, "POST", {
      name: "Planning",
      category: "QA",
      color: "blue",
    })
  ).json();
  const route = base + "/calendar/events";
  const query = "?from=2027-03-28&to=2027-03-28";
  const list = async (token) => (await api(route + query, token)).json();
  const draft = {
    project_id: project.id,
    title: "Team planning",
    event_day: "2027-03-28",
  };
  const member = (role, version) =>
    api(base + "/projects/" + project.id + "/members/" + userB, tokenA, "PUT", {
      role,
      version,
    });
  const key = randomUUID();
  const create = (body, token = tokenA) =>
    fetch(origin + "/api/v1/" + route, {
      method: "POST",
      headers: {
        Origin: origin,
        Cookie: token,
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body: JSON.stringify(body),
    });
  assert.equal((await api(route + query, null)).status, 401);
  assert.equal(
    (await api(route + "?from=2027-03-28&to=2028-03-28", tokenA)).status,
    400,
  );
  assert.equal(
    (await create({ ...draft, event_day: "2027-02-30" })).status,
    400,
  );
  assert.equal((await api(route, tokenB, "POST", draft)).status, 403);
  assert.equal(
    (
      await api(
        "workspaces/" + second + "/calendar/events",
        tokenA,
        "POST",
        draft,
      )
    ).status,
    404,
  );
  const early = await api(route, tokenA, "POST", {
    ...draft,
    title: "Before invitation",
  });
  assert.equal(early.status, 201);
  assert.equal((await member("member", 0)).status, 200);
  assert.deepEqual(await list(tokenB), []);
  const creations = await Promise.all([create(draft), create(draft)]);
  assert.deepEqual(
    creations.map((r) => r.status),
    [201, 201],
  );
  const [{ id }, duplicate] = await Promise.all(creations.map((r) => r.json()));
  assert.equal(duplicate.id, id);
  assert.equal((await create({ ...draft, title: "Different" })).status, 409);
  const inbox = async (token) =>
    (await (await api(base + "/overview", token)).json()).invitations;
  const future = await api(route, tokenA, "POST", {
    ...draft,
    event_day: "9999-03-28",
  });
  const futureId = (await future.json()).id;
  assert.ok((await inbox(tokenB)).some((event) => event.id === futureId));
  assert.equal(
    (
      await api(route + "/" + futureId + "/rsvp", tokenB, "PUT", {
        response: "tentative",
        version: 1,
      })
    ).status,
    200,
  );
  assert.ok(!(await inbox(tokenB)).some((event) => event.id === futureId));
  assert.ok((await inbox(tokenA)).some((event) => event.id === futureId));
  const [invitation] = await list(tokenB);
  assert.equal(invitation.id, id);
  assert.equal(invitation.event_day, "2027-03-28");
  assert.deepEqual(
    await (await api(route + "?from=2027-03-29&to=2027-03-29", tokenB)).json(),
    [],
  );
  const reply = (response, version = 1) =>
    api(route + "/" + id + "/rsvp", tokenB, "PUT", { response, version });
  const responses = await Promise.all([reply("accepted"), reply("declined")]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
  const saved = await responses.find((r) => r.ok).json();
  assert.equal(saved.version, 2);
  assert.deepEqual(await (await reply(saved.response)).json(), saved);
  assert.equal(
    (await list(tokenA)).find((e) => e.id === id).response,
    "pending",
  );
  assert.deepEqual(
    await (
      await api("workspaces/" + second + "/calendar/events" + query, tokenA)
    ).json(),
    [],
  );
  assert.equal((await member("removed", 1)).status, 200);
  assert.deepEqual(await list(tokenB), []);
  assert.deepEqual(await inbox(tokenB), []);
  assert.equal((await reply("accepted", 2)).status, 404);
  assert.equal((await member("delegate", 2)).status, 200);
  assert.deepEqual(await list(tokenB), []);
  const delegated = { ...draft, title: "Delegate invitation" };
  assert.equal((await create(delegated, tokenB)).status, 201);
  assert.equal((await list(tokenB)).length, 1);
  assert.equal((await member("removed", 3)).status, 200);
  assert.equal((await member("delegate", 4)).status, 200);
  assert.equal((await create(delegated, tokenB)).status, 404);
  assert.deepEqual(await list(tokenB), []);
  assert.equal(
    (await client.query("SELECT id FROM calendar_events")).rowCount,
    0,
  );
});
test("CAL-02/03 · invited managers revise events, participants reconfirm dates and read scoped notices", async () => {
  const base = "workspaces/" + workspace;
  const { id: pid } = await (
    await api(base + "/projects", tokenA, "POST", {
      name: "Calendar changes",
      category: "QA",
      color: "blue",
    })
  ).json();
  const member = (role, version) =>
    api(base + "/projects/" + pid + "/members/" + userB, tokenA, "PUT", {
      role,
      version,
    });
  assert.equal((await member("member", 0)).status, 200);
  const draft = {
    title: "Review",
    description: "Original room",
    event_day: "9998-10-25",
  };
  const { id } = await (
    await api(base + "/calendar/events", tokenA, "POST", {
      ...draft,
      project_id: pid,
    })
  ).json();
  const path = base + "/calendar/events/" + id;
  const detail = async (token) => (await api(path, token)).json();
  const overview = async (token) =>
    (await api(base + "/overview", token)).json();
  const edit = (token, body) => api(path, token, "PUT", body);
  const respond = (response, version) =>
    api(path + "/rsvp", tokenB, "PUT", { response, version });
  const read = (version) => api(path + "/read", tokenB, "PUT", { version });
  assert.equal((await detail(tokenB)).description, draft.description);
  assert.equal(
    (await api("workspaces/" + second + "/calendar/events/" + id, tokenA))
      .status,
    404,
  );
  assert.equal((await edit(tokenB, { ...draft, version: 1 })).status, 403);
  assert.equal((await respond("accepted", 1)).status, 200);
  const edits = await Promise.all(
    ["Room A", "Room B"].map((description) =>
      edit(tokenA, { ...draft, description, version: 1 }),
    ),
  );
  assert.deepEqual(edits.map((r) => r.status).sort(), [200, 409]);
  const after = await detail(tokenB);
  assert.equal(after.event_version, 2);
  assert.equal(after.response, "accepted");
  assert.equal(after.version, 2);
  assert.ok(!(await overview(tokenA)).calendarUpdates.some((n) => n.id === id));
  assert.equal(
    (await overview(tokenB)).calendarUpdates.filter((n) => n.id === id).length,
    1,
  );
  assert.equal((await read(2)).status, 200);
  assert.equal((await read(2)).status, 200);
  assert.ok(!(await overview(tokenB)).calendarUpdates.some((n) => n.id === id));

  const moved = {
    ...draft,
    title: "Rescheduled",
    event_day: "9998-10-26",
    version: 2,
  };
  assert.equal((await edit(tokenA, moved)).status, 200);
  assert.equal((await edit(tokenA, moved)).status, 200);
  const rescheduled = await detail(tokenB);
  assert.equal(rescheduled.event_version, 3);
  assert.equal(rescheduled.response, "pending");
  assert.equal(rescheduled.version, 3);
  assert.ok(
    (await overview(tokenB)).invitations.some(
      (n) => n.id === id && n.event_day === moved.event_day,
    ),
  );
  assert.equal((await respond("accepted", 2)).status, 409);
  assert.equal((await read(2)).status, 409);
  assert.equal((await respond("accepted", 3)).status, 200);
  assert.equal(
    (await edit(tokenB, { version: 3, cancelled: true })).status,
    403,
  );
  assert.equal((await member("delegate", 1)).status, 200);
  assert.equal(
    (await edit(tokenB, { version: 2, cancelled: true })).status,
    409,
  );
  assert.equal(
    (await edit(tokenB, { version: 3, cancelled: true })).status,
    200,
  );
  assert.equal(
    (await edit(tokenB, { version: 3, cancelled: true })).status,
    200,
  );
  assert.equal((await detail(tokenA)).event_version, 4);
  assert.equal((await respond("declined", 4)).status, 409);
  assert.equal((await edit(tokenA, { ...draft, version: 4 })).status, 409);
  assert.ok(!(await overview(tokenA)).invitations.some((n) => n.id === id));
  assert.ok(
    (await overview(tokenA)).calendarUpdates.some(
      (n) => n.id === id && n.cancelled,
    ),
  );
  assert.equal((await member("removed", 2)).status, 200);
  assert.equal((await api(path, tokenB)).status, 404);
  assert.equal((await read(4)).status, 404);
  assert.equal(
    (await edit(tokenB, { version: 4, cancelled: true })).status,
    404,
  );
  assert.ok(!(await overview(tokenB)).calendarUpdates.some((n) => n.id === id));
});
test("CAL-01/02/03 · timed events use viewer days, exclusive ends and versioned schedules", async () => {
  const organizer = await signup(),
    recipient = await signup();
  const profile = async (token) => (await api("me", token)).json();
  const me = await profile(organizer),
    peer = await profile(recipient);
  const w = me.workspaces.find((x) => x.name === "Studio Atlas").id;
  const peerHome = peer.workspaces.find((x) => x.name === "Laboratorio").id;
  const {
    rows: [member],
  } = await client.query(
    "SELECT user_id FROM memberships WHERE workspace_id=$1",
    [peerHome],
  );
  await client.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [w, member.user_id],
  );
  assert.equal(
    (
      await api("me/profile", recipient, "PUT", {
        name: "Recipient",
        timezone: "Asia/Kathmandu",
        version: peer.version,
      })
    ).status,
    200,
  );
  const base = "workspaces/" + w;
  const { projects } = await (await api(base + "/overview", organizer)).json();
  const pid = projects[0].id,
    route = base + "/calendar/events";
  const role = (role, version) =>
    api(
      base + "/projects/" + pid + "/members/" + member.user_id,
      organizer,
      "PUT",
      { role, version },
    );
  assert.equal((await role("member", 0)).status, 200);
  const draft = {
    kind: "timed",
    project_id: pid,
    title: "Cross-zone handover",
    description: "",
    starts_at: "2030-01-02T18:00:00Z",
    ends_at: "2030-01-02T18:15:00Z",
    time_zone: "Europe/Rome",
  };
  const create = (changes) =>
    api(route, organizer, "POST", { ...draft, ...changes });
  for (const changes of [
    { ends_at: draft.starts_at },
    { time_zone: "Bad/Zone" },
    { event_day: "2030-01-02" },
    { starts_at: "2030-02-31T12:00:00Z" },
    { time_zone: "+02:00" },
    { kind: "all_day" },
  ])
    assert.equal((await create(changes)).status, 400);
  const key = randomUUID();
  const submit = (payload) =>
    fetch(origin + "/api/v1/" + route, {
      method: "POST",
      headers: {
        Origin: origin,
        Cookie: organizer,
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body: JSON.stringify(payload),
    });
  const created = await submit(draft);
  assert.equal(created.status, 201);
  const { id } = await created.json(),
    path = route + "/" + id;
  const replay = await submit({
    ...draft,
    starts_at: "2030-01-02T18:00:00.000Z",
  });
  assert.equal(replay.status, 201);
  assert.equal((await replay.json()).id, id);
  assert.equal((await submit({ ...draft, time_zone: "UTC" })).status, 409);
  const list = async (token, date) =>
    (await api(route + "?from=" + date + "&to=" + date, token)).json();
  assert.equal((await list(recipient, "2030-01-03")).length, 0);
  const detail = async (token) => (await api(path, token)).json();
  assert.equal((await detail(recipient)).time_zone, "Europe/Rome");
  assert.equal(
    (
      await api(path + "/rsvp", recipient, "PUT", {
        version: 1,
        response: "accepted",
      })
    ).status,
    200,
  );
  const move = { ...draft, ends_at: "2030-01-02T18:16:00Z", version: 1 };
  assert.equal((await api(path, recipient, "PUT", move)).status, 403);
  assert.equal((await api(path, organizer, "PUT", move)).status, 200);
  assert.equal((await api(path, organizer, "PUT", move)).status, 200);
  assert.equal((await detail(recipient)).response, "pending");
  assert.equal((await detail(recipient)).event_version, 2);
  assert.ok((await list(recipient, "2030-01-03")).some((e) => e.id === id));
  assert.equal((await list(organizer, "2030-01-03")).length, 0);
  assert.equal(
    (await api("workspaces/" + peerHome + "/calendar/events/" + id, recipient))
      .status,
    404,
  );
  const allDay = {
    title: draft.title,
    description: "",
    event_day: "2030-01-03",
    version: 2,
  };
  assert.equal((await api(path, organizer, "PUT", allDay)).status, 400);
  assert.equal(
    (await api(path, organizer, "PUT", { ...allDay, kind: "all_day" })).status,
    200,
  );
  assert.equal((await detail(recipient)).starts_at, null);
  assert.equal((await detail(organizer)).event_day, "2030-01-03");
  const future = await create({
    starts_at: "2090-03-01T22:00:00Z",
    ends_at: "2090-03-01T23:00:00Z",
  });
  const futureId = (await future.json()).id;
  const inbox = (await (await api(base + "/overview", recipient)).json())
    .invitations;
  assert.equal(inbox.find((n) => n.id === futureId).event_day, "2090-03-02");
  assert.equal((await role("removed", 1)).status, 200);
  assert.equal((await api(route + "/" + futureId, recipient)).status, 404);
  assert.deepEqual(await list(recipient, "2090-03-02"), []);
});
test("PROJ-02 / TASK-04 · delegation, private notes, assignments and revocation", async () => {
  const base = "workspaces/" + workspace,
    overview = async (token) => (await api(base + "/overview", token)).json();
  const createProject = async (name) =>
    (
      await (
        await api(base + "/projects", tokenA, "POST", {
          name,
          category: "QA",
          color: "blue",
        })
      ).json()
    ).id;
  const project = await createProject("Delivery team"),
    otherProject = await createProject("Separate team");
  const team = base + "/projects/" + project;
  const write = (path, token, body) => api(path, token, "PUT", body);
  const membership = (token, user, role, version) =>
    write(team + "/members/" + user, token, { role, version });
  const teamData = async (token) => (await api(team + "/team", token)).json();
  const tokenC = await signup();
  const userC = (
    await client.query("SELECT user_id FROM sessions WHERE digest=$1", [
      createHash("sha256").update(tokenC.split("=")[1]).digest("hex"),
    ])
  ).rows[0].user_id;
  await client.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [workspace, userC],
  );
  const restricted = (await overview(tokenB)).projects.find(
    (p) => p.id === project,
  );
  assert.equal(restricted.has_lead, true);
  assert.equal(restricted.can_manage, false);
  assert.equal((await api(team + "/team", tokenB)).status, 403);
  assert.equal(
    (
      await api(
        "workspaces/" + second + "/projects/" + project + "/team",
        tokenA,
      )
    ).status,
    404,
  );
  assert.equal((await membership(tokenA, userB, "delegate", 0)).status, 200);
  assert.equal((await membership(tokenB, userC, "delegate", 1)).status, 403);
  assert.equal(
    (await membership(tokenB, userA.toUpperCase(), "removed", 1)).status,
    403,
  );
  assert.equal(
    (await api(base + "/projects/" + otherProject + "/team", tokenB)).status,
    403,
  );
  assert.equal((await membership(tokenB, userC, "member", 1)).status, 200);
  assert.equal((await membership(tokenA, userB, "member", 1)).status, 409);
  assert.equal((await teamData(tokenA)).changes.length, 2);
  const { id } = await (
    await api(base + "/tasks", tokenA, "POST", {
      title: "Shared delivery",
      priority: "Alta",
      due: "2027-02-03",
      project_id: project,
    })
  ).json();
  const path = base + "/tasks/" + id;
  const assign = (token, user, version) =>
    write(team + "/assignments/" + id, token, { assignee_id: user, version });
  const notes = (token) => api(path + "/notes", token);
  assert.equal(
    (await write(path + "/notes", tokenA, { text: "Author only", version: 0 }))
      .status,
    200,
  );
  assert.equal((await assign(tokenB, userC, 1)).status, 404);
  assert.equal((await notes(tokenB)).status, 404);
  assert.equal(
    (await write(path + "/share", tokenA, { version: 1 })).status,
    200,
  );
  assert.equal(
    (await write(path + "/share", tokenA, { version: 1 })).status,
    409,
  );
  assert.equal((await (await notes(tokenB)).json()).text, "");
  assert.equal((await assign(tokenB, userC, 2)).status, 200);
  assert.equal((await assign(tokenB, userC, 2)).status, 409);
  await client.query("BEGIN");
  try {
    await client.query(
      "SELECT set_config('app.workspace_id',$1,true),set_config('app.user_id',$2,true)",
      [workspace, userB],
    );
    assert.equal(
      (await client.query("SELECT 1 FROM task_notepads WHERE task_id=$1", [id]))
        .rowCount,
      0,
    );
    await assert.rejects(
      client.query(
        "UPDATE tasks SET title='Manager edit' WHERE workspace_id=$1 AND id=$2",
        [workspace, id],
      ),
      { code: "42501" },
    );
  } finally {
    await client.query("ROLLBACK");
  }
  assert.equal(
    (await api(path, tokenA, "PATCH", { done: true, version: 3 })).status,
    404,
  );
  assert.equal(
    (
      await api(
        base + "/projects/" + otherProject + "/assignments/" + id,
        tokenA,
        "PUT",
        { assignee_id: userC, version: 3 },
      )
    ).status,
    404,
  );
  const received = await overview(tokenC);
  assert.ok(received.tasks.some((t) => t.id === id));
  assert.equal(received.assignments.filter((n) => n.id === id).length, 1);
  assert.ok(!(await overview(tokenA)).tasks.some((t) => t.id === id));
  assert.deepEqual(await (await notes(tokenC)).json(), {
    text: "",
    version: 0,
  });
  assert.equal(
    (
      await write(path + "/notes", tokenC, {
        text: "Recipient only",
        version: 0,
      })
    ).status,
    200,
  );
  assert.equal((await (await notes(tokenA)).json()).text, "Author only");
  assert.equal((await membership(tokenA, userB, "member", 2)).status, 200);
  assert.equal((await assign(tokenB, userB, 3)).status, 403);
  assert.equal((await notes(tokenB)).status, 404);
  const history = await (await api(path + "/history", tokenC)).json();
  assert.equal(
    history.entries.filter((e) => e.kind === "assignment").length,
    2,
  );
  assert.equal((await membership(tokenA, userC, "removed", 3)).status, 200);
  const revoked = await overview(tokenC);
  assert.ok(
    !revoked.tasks.some((t) => t.id === id) &&
      !revoked.assignments.some((n) => n.id === id),
  );
  assert.equal((await notes(tokenC)).status, 404);
  assert.equal((await api(path + "/history", tokenC)).status, 404);
  assert.equal(
    (await teamData(tokenA)).tasks.find((t) => t.id === id).assignee_id,
    null,
  );
  assert.equal((await membership(tokenA, userC, "member", 4)).status, 200);
  assert.equal((await notes(tokenC)).status, 404);
  const authored = await (
    await api(base + "/tasks", tokenB, "POST", {
      title: "Author handoff",
      priority: "Media",
      due: "2027-02-06",
      project_id: project,
    })
  ).json();
  const handoff = base + "/tasks/" + authored.id;
  assert.equal(
    (
      await write(handoff + "/notes", tokenB, {
        text: "Private before sharing",
        version: 0,
      })
    ).status,
    200,
  );
  assert.equal(
    (await write(handoff + "/share", tokenB, { version: 1 })).status,
    200,
  );
  const assignHandoff = (token, assignee_id, version) =>
    write(team + "/assignments/" + authored.id, token, {
      version,
      assignee_id,
    });
  assert.equal((await assignHandoff(tokenB, userC, 2)).status, 403);
  assert.equal((await assignHandoff(tokenA, userC, 2)).status, 200);
  assert.equal((await api(handoff + "/notes", tokenB)).status, 404);
  assert.deepEqual(await (await api(handoff + "/notes", tokenC)).json(), {
    text: "",
    version: 0,
  });
  assert.equal((await assignHandoff(tokenA, userB, 3)).status, 200);
  assert.deepEqual(await (await api(handoff + "/notes", tokenB)).json(), {
    text: "Private before sharing",
    version: 1,
  });
  const separate = base + "/projects/" + otherProject;
  assert.equal(
    (
      await write(separate + "/members/" + userB, tokenA, {
        role: "member",
        version: 0,
      })
    ).status,
    200,
  );
  const temporary = await (
    await api(base + "/tasks", tokenA, "POST", {
      title: "Disabled module handoff",
      priority: "Media",
      due: "2027-02-07",
      project_id: otherProject,
    })
  ).json();
  assert.equal(
    (
      await write(base + "/tasks/" + temporary.id + "/share", tokenA, {
        version: 1,
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await write(separate + "/assignments/" + temporary.id, tokenA, {
        assignee_id: userB,
        version: 2,
      })
    ).status,
    200,
  );
  const config = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const admin = new pg.Client({
    host: "127.0.0.1",
    port: 54318,
    user: "local_owner",
    database: "postgres",
    password: config.admin,
  });
  await admin.connect();
  try {
    await admin.query(
      "DELETE FROM workspace_modules WHERE workspace_id=$1 AND module='tasks'",
      [workspace],
    );
    assert.equal(
      (
        await write(separate + "/assignments/" + temporary.id, tokenA, {
          assignee_id: userA,
          version: 3,
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await write(separate + "/members/" + userB, tokenA, {
          role: "removed",
          version: 1,
        })
      ).status,
      200,
    );
  } finally {
    await admin.query(
      "INSERT INTO workspace_modules VALUES($1,'tasks') ON CONFLICT DO NOTHING",
      [workspace],
    );
    await admin.end();
  }
  assert.ok(!(await overview(tokenB)).tasks.some((t) => t.id === temporary.id));
  const stale = randomBytes(32).toString("hex");
  await client.query(
    "INSERT INTO sessions(digest,user_id,expires_at,authenticated_at) VALUES($1,$2,now()+interval '1 hour',now()-interval '15 minutes')",
    [createHash("sha256").update(stale).digest("hex"), userA],
  );
  assert.equal(
    (await membership("forma_session=" + stale, userC, "delegate", 5)).status,
    428,
  );
  assert.equal((await teamData(tokenA)).version, 5);
  const confirm = await api(
    "auth/local/confirm",
    "forma_session=" + stale,
    "POST",
  );
  assert.equal(confirm.status, 204);
  const renewed = confirm.headers.get("set-cookie").split(";")[0];
  assert.equal((await api("me", "forma_session=" + stale)).status, 401);
  assert.equal((await membership(renewed, userC, "delegate", 5)).status, 200);
  const parallel = await Promise.all([
    membership(renewed, userB, "delegate", 6),
    membership(renewed, userC, "member", 6),
  ]);
  assert.deepEqual(parallel.map((r) => r.status).sort(), [200, 409]);
  assert.equal((await api("auth/logout", renewed, "POST")).status, 204);
});
test("TASK-02/03 · owner workflow shares versions, preserves legacy completion and enforces scope", async () => {
  const base = "workspaces/" + workspace;
  const overview = async () => (await api(base + "/overview", tokenA)).json();
  const snapshot = await overview();
  assert.ok(
    snapshot.tasks.every((task) => task.done === (task.status === "done")),
  );
  const project = snapshot.projects[0];
  const created = await api(base + "/tasks", tokenA, "POST", {
    project_id: project.id,
    due: "2027-01-20",
    priority: "Urgente",
    title: "Workflow transitions",
  });
  assert.equal(created.status, 201);
  const { id } = await created.json();
  assert.equal(
    (await overview()).tasks.find((task) => task.id === id).status,
    "todo",
  );
  const path = base + "/tasks/" + id;
  let version = 1;
  const move = (body) => api(path, tokenA, "PATCH", { version, ...body });
  const expected = { status: "in_progress", version };
  assert.equal((await api(path, tokenB, "PATCH", expected)).status, 404);
  assert.equal(
    (
      await api(
        "workspaces/" + second + "/tasks/" + id,
        tokenA,
        "PATCH",
        expected,
      )
    ).status,
    404,
  );
  for (const invalid of [
    {},
    { status: null },
    { status: "unknown" },
    { status: "done", done: true },
    { status: "done", version: 0 },
  ]) {
    assert.equal((await move(invalid)).status, 400);
  }
  for (const [command, state] of [
    [{ status: "backlog" }, "backlog"],
    [{ status: "in_progress" }, "in_progress"],
    [{ done: false }, "in_progress"],
    [{ status: "in_review" }, "in_review"],
    [{ status: "done" }, "done"],
    [{ done: false }, "todo"],
    [{ done: true }, "done"],
    [{ status: "cancelled" }, "cancelled"],
    [{ status: "todo" }, "todo"],
  ]) {
    const result = await move(command);
    assert.equal(result.status, 200);
    assert.equal((await result.json()).version, ++version);
    const data = await overview();
    const current = data.tasks.find((task) => task.id === id);
    assert.equal(current.status, state);
    assert.equal(current.done, state === "done");
    assert.equal(
      data.projects.find((row) => row.id === project.id).completed,
      project.completed + Number(state === "done"),
    );
  }
  const raced = await Promise.all([
    move({ status: "in_progress" }),
    move({ status: "cancelled" }),
  ]);
  assert.deepEqual(raced.map((response) => response.status).sort(), [200, 409]);
});
test("TASK-04 · status history is atomic, private and paginated by task revision", async () => {
  const base = "workspaces/" + workspace;
  const { projects } = await (await api(base + "/overview", tokenA)).json();
  const { id } = await (
    await api(base + "/tasks", tokenA, "POST", {
      title: "Status history",
      priority: "Media",
      due: "2027-03-28",
      project_id: projects[0].id,
    })
  ).json();
  const path = base + "/tasks/" + id;
  const read = async (suffix = "") =>
    (await api(path + "/history" + suffix, tokenA)).json();
  assert.deepEqual(await read(), { entries: [], nextBefore: null });
  assert.equal((await api(path + "/history", tokenB)).status, 404);
  assert.equal((await api(path + "/history")).status, 401);
  assert.equal(
    (await api("workspaces/" + second + "/tasks/" + id + "/history", tokenA))
      .status,
    404,
  );
  assert.equal((await api(path + "/history?before=-1", tokenA)).status, 400);
  const move = (version, status) =>
    api(path, tokenA, "PATCH", { version, status });
  assert.equal((await move(1, "todo")).status, 200);
  assert.equal((await move(1, "done")).status, 409);
  assert.deepEqual(await read(), { entries: [], nextBefore: null });
  for (let version = 2; version <= 23; version++) {
    assert.equal(
      (await move(version, version % 2 === 0 ? "in_review" : "done")).status,
      200,
    );
  }
  await client.query("BEGIN");
  try {
    await client.query(
      "SELECT set_config('app.user_id',$1,true),set_config('app.workspace_id',$2,true)",
      [userA, workspace],
    );
    await client.query(
      "UPDATE tasks SET completed_at=NULL,uncompleted_status='backlog',version=version+1 WHERE workspace_id=$1 AND id=$2",
      [workspace, id],
    );
    assert.equal(
      (
        await client.query(
          "SELECT task_version FROM task_status_history WHERE workspace_id=$1 AND task_id=$2 ORDER BY task_version DESC LIMIT 1",
          [workspace, id],
        )
      ).rows[0].task_version,
      25,
    );
    await client.query(
      "UPDATE tasks SET version=version+1 WHERE workspace_id=$1 AND id=$2",
      [workspace, id],
    );
    await assert.rejects(
      client.query(
        "INSERT INTO task_status_history VALUES($1,$2,26,$3,'todo','in_progress',now())",
        [workspace, id, userA],
      ),
      { code: "42501" },
    );
  } finally {
    await client.query("ROLLBACK");
  }
  const first = await read();
  assert.equal(first.entries.length, 20);
  assert.equal(first.entries[0].version, 24);
  assert.equal(first.entries[0].previous_status, "in_review");
  assert.equal(first.entries[0].status, "done");
  assert.ok(Number.isFinite(Date.parse(first.entries[0].changed_at)));
  assert.equal(first.nextBefore, 5);
  const older = await read("?before=" + first.nextBefore);
  assert.deepEqual(
    older.entries.map((row) => row.version),
    [4, 3],
  );
  assert.equal(older.nextBefore, null);
  assert.equal((await api(path + "/history", tokenB)).status, 404);
  assert.equal(
    (await client.query("SELECT 1 FROM task_status_history")).rowCount,
    0,
  );
});
test("TASK-02 / AC-03 · task notes are private, durable and independently versioned", async () => {
  const base = "workspaces/" + workspace;
  const task = (await (await api(base + "/overview", tokenA)).json()).tasks[0];
  const resource = "/tasks/" + task.id + "/notes";
  const path = base + resource;
  const initial = { text: "", version: 0 };
  assert.deepEqual(await (await api(path, tokenA)).json(), initial);
  const payload = { text: "Synthetic first line\nSecond line", version: 0 };
  assert.equal((await api(path)).status, 401);
  for (const [url, token] of [
    [path, tokenB],
    ["workspaces/" + second + resource, tokenA],
  ]) {
    assert.equal((await api(url, token)).status, 404);
    assert.equal((await api(url, token, "PUT", payload)).status, 404);
  }
  for (const invalid of [
    { text: 123, version: 0 },
    { text: "x".repeat(10001), version: 0 },
    { text: "", version: -1 },
  ]) {
    assert.equal((await api(path, tokenA, "PUT", invalid)).status, 400);
  }
  const responses = await Promise.all([
    api(path, tokenA, "PUT", payload),
    api(path, tokenA, "PUT", payload),
  ]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
  assert.deepEqual(await (await api(path, tokenA)).json(), {
    text: payload.text,
    version: 1,
  });
  const overview = await (await api(base + "/overview", tokenA)).json();
  assert.ok(!JSON.stringify(overview).includes("Synthetic first line"));
  assert.equal(
    overview.tasks.find((t) => t.id === task.id).version,
    task.version,
  );
  assert.equal(
    (await api(path, tokenA, "PUT", { text: "", version: 1 })).status,
    200,
  );
  assert.deepEqual(await (await api(path, tokenA)).json(), {
    text: "",
    version: 2,
  });
});
test("PROJ-01 and TASK-02 · delegated creation and owner-only versioned editing", async () => {
  const base = "workspaces/" + workspace;
  const a = await (await api(base + "/overview", tokenA)).json();
  const b = await (await api(base + "/overview", tokenB)).json();
  assert.equal(a.canCreateProject, true);
  assert.equal(b.canCreateProject, false);
  assert.equal(
    (
      await api(base + "/projects", tokenB, "POST", {
        name: "Denied",
        category: "QA",
        color: "blue",
      })
    ).status,
    403,
  );
  const task = a.tasks[0];
  const path = base + "/tasks/" + task.id + "/details";
  const payload = {
    ...task,
    title: "Revised title",
    priority: "Alta",
    due: "2027-01-19",
    project_id: a.projects[1].id,
  };
  assert.equal((await api(path, tokenB, "PUT", payload)).status, 404);
  assert.equal((await api(path, tokenA, "PUT", payload)).status, 200);
  assert.equal((await api(path, tokenA, "PUT", payload)).status, 409);
  const updated = (
    await (await api(base + "/overview", tokenA)).json()
  ).tasks.find((t) => t.id === task.id);
  assert.equal(updated.title, payload.title);
  assert.equal(updated.due, payload.due);
  assert.equal(updated.project_id, payload.project_id);
  assert.equal(updated.version, task.version + 1);
});
test("AUTH-05 · personal inventory and remote revocation", async () => {
  const current = await (await api("me/security", tokenA)).json();
  assert.equal(current.sessions.length, 1);
  assert.equal(current.sessions[0].current, true);
  assert.deepEqual(
    Object.keys(current.sessions[0]).sort(),
    ["id", "created_at", "expires_at", "current", "browser_family"].sort(),
  );
  const remove = (id) => api("me/sessions/" + id, tokenA, "DELETE");
  const foreign = await (await api("me/security", tokenB)).json();
  assert.equal((await remove(foreign.sessions[0].id)).status, 404);
  assert.equal((await remove(current.sessions[0].id)).status, 409);
  const secret = randomBytes(32).toString("hex");
  const second = (
    await client.query(
      "INSERT INTO sessions(user_id,digest,expires_at) VALUES($1,$2,now()+interval '1 hour') RETURNING id",
      [userA, createHash("sha256").update(secret).digest("hex")],
    )
  ).rows[0];
  assert.equal((await api("me", "forma_session=" + secret)).status, 200);
  assert.equal((await remove(second.id)).status, 204);
  assert.equal((await api("me", "forma_session=" + secret)).status, 401);
  const after = await (await api("me/security", tokenA)).json();
  assert.equal(after.events[0].kind, "session_revoked");
  assert.equal(after.sessions.length, 1);
});

test("Create requests survive concurrent retries and reject conflicting payloads", async () => {
  for (const route of ["projects", "tasks"]) {
    const key = randomUUID();
    const projects = (
      await (await api("workspaces/" + workspace + "/overview", tokenA)).json()
    ).projects;
    const body =
      route === "projects"
        ? { name: "Retry test", category: "QA", color: "blue" }
        : {
            title: "Retry test",
            priority: "Media",
            due: "2026-12-31",
            project_id: projects[0].id,
          };
    const send = (payload) =>
      fetch(origin + "/api/v1/workspaces/" + workspace + "/" + route, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: origin,
          Cookie: tokenA,
          "Idempotency-Key": key,
        },
        body: JSON.stringify(payload),
      });
    const results = await Promise.all([send(body), send(body)]);
    assert.deepEqual(
      results.map((r) => r.status),
      [201, 201],
    );
    const records = await Promise.all(results.map((r) => r.json()));
    assert.equal(records[0].id, records[1].id);
    assert.equal(
      (
        await send({
          ...body,
          [route === "projects" ? "name" : "title"]: "Changed",
        })
      ).status,
      409,
    );
    const data = await (
      await api("workspaces/" + workspace + "/overview", tokenA)
    ).json();
    assert.equal(
      data[route].filter((row) => row.id === records[0].id).length,
      1,
    );
  }
});
test("AC-04 and AUTH-05 · workspace suspension stays local, account suspension permanently revokes prior sessions", async () => {
  const config = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const owner = new pg.Client({
    host: "127.0.0.1",
    port: 54318,
    user: "local_owner",
    database: "postgres",
    password: config.admin,
  });
  await owner.connect();
  try {
    await owner.query(
      "UPDATE memberships SET active=false WHERE user_id=$1 AND workspace_id=$2",
      [userA, workspace],
    );
    assert.equal(
      (await api("workspaces/" + workspace + "/overview", tokenA)).status,
      403,
    );
    assert.equal(
      (await api("workspaces/" + second + "/overview", tokenA)).status,
      200,
    );
    assert.equal(
      (await api("workspaces/" + workspace + "/overview", tokenB)).status,
      200,
    );
    const temporary = await signup();
    const identity = (
      await owner.query("SELECT user_id FROM sessions WHERE digest=$1", [
        createHash("sha256").update(temporary.split("=")[1]).digest("hex"),
      ])
    ).rows[0].user_id;
    await owner.query("UPDATE identities SET enabled=false WHERE id=$1", [
      identity,
    ]);
    assert.equal((await api("me", temporary)).status, 401);
    await owner.query("UPDATE identities SET enabled=true WHERE id=$1", [
      identity,
    ]);
    assert.equal((await api("me", temporary)).status, 401);
  } finally {
    await owner.end();
  }
});
test("WS-05 · disabled modules exclude projections and reject new and replayed writes", async () => {
  const config = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const owner = new pg.Client({
    host: "127.0.0.1",
    port: 54318,
    user: "local_owner",
    database: "postgres",
    password: config.admin,
  });
  await owner.connect();
  try {
    const base = "workspaces/" + second;
    const project = await (
      await api(base + "/projects", tokenA, "POST", {
        name: "Enabled",
        category: "QA",
        color: "teal",
      })
    ).json();
    const key = randomUUID();
    const create = () =>
      fetch(origin + "/api/v1/" + base + "/tasks", {
        method: "POST",
        headers: {
          Origin: origin,
          Cookie: tokenA,
          "Content-Type": "application/json",
          "Idempotency-Key": key,
        },
        body: JSON.stringify({
          title: "Scoped",
          priority: "Media",
          due: "2027-01-21",
          project_id: project.id,
        }),
      });
    const creation = await create();
    assert.equal(creation.status, 201);
    const taskPath = base + "/tasks/" + (await creation.json()).id;
    const notesPath = taskPath + "/notes";
    await owner.query(
      "DELETE FROM workspace_modules WHERE workspace_id=$1 AND module='tasks'",
      [second],
    );
    const disabled = await (await api(base + "/overview", tokenA)).json();
    assert.equal(disabled.modules.tasks, false);
    const calendarPath = base + "/calendar/events";
    const event = await api(calendarPath, tokenA, "POST", {
      project_id: project.id,
      title: "Tasks disabled",
      event_day: "9999-12-31",
    });
    assert.equal(event.status, 201);
    const eventId = (await event.json()).id;
    const calendarRange = calendarPath + "?from=9999-12-31&to=9999-12-31";
    assert.equal(
      (await (await api(calendarRange, tokenA)).json())[0].id,
      eventId,
    );
    await owner.query(
      "DELETE FROM workspace_modules WHERE workspace_id=$1 AND module='calendar'",
      [second],
    );
    assert.equal((await api(calendarRange, tokenA)).status, 403);
    const disabledEvent = calendarPath + "/" + eventId;
    assert.equal((await api(disabledEvent, tokenA)).status, 403);
    assert.equal(
      (await api(disabledEvent, tokenA, "PUT", { version: 1, cancelled: true }))
        .status,
      403,
    );
    assert.equal(
      (await api(disabledEvent + "/read", tokenA, "PUT", { version: 1 }))
        .status,
      403,
    );
    assert.deepEqual(
      (await (await api(base + "/overview", tokenA)).json()).calendarUpdates,
      [],
    );

    assert.equal(
      (
        await api(calendarPath + "/" + eventId + "/rsvp", tokenA, "PUT", {
          version: 1,
          response: "accepted",
        })
      ).status,
      403,
    );
    assert.deepEqual(
      (await (await api(base + "/overview", tokenA)).json()).invitations,
      [],
    );

    assert.equal(
      (
        await api(taskPath, tokenA, "PATCH", {
          status: "in_progress",
          version: 1,
        })
      ).status,
      403,
    );
    assert.equal((await api(notesPath, tokenA)).status, 403);
    assert.equal((await api(taskPath + "/history", tokenA)).status, 403);
    assert.equal(
      (await api(notesPath, tokenA, "PUT", { text: "", version: 0 })).status,
      403,
    );
    assert.deepEqual(disabled.tasks, []);
    assert.deepEqual(disabled.trend, []);
    assert.equal(disabled.projects[0].total, 0);
    assert.equal((await create()).status, 403);
    await owner.query("DELETE FROM workspace_modules WHERE workspace_id=$1", [
      second,
    ]);
    assert.deepEqual(
      (await (await api(base + "/overview", tokenA)).json()).projects,
      [],
    );
    assert.equal(
      (
        await api(base + "/projects", tokenA, "POST", {
          name: "Denied",
          category: "QA",
          color: "blue",
        })
      ).status,
      403,
    );
    await owner.query(
      "INSERT INTO workspace_modules VALUES ($1,'projects'),($1,'tasks'),($1,'calendar')",
      [second],
    );
    assert.equal(
      (await (await api(base + "/overview", tokenA)).json()).tasks.length,
      1,
    );
  } finally {
    await owner.end();
  }
});
test("AUTH-05 · inactive and expired sessions cannot regain access", async () => {
  const mk = async (lastActive, expires) => {
    const token = randomBytes(32).toString("hex");
    await client.query(
      "INSERT INTO sessions(user_id,digest,last_active_at,expires_at) VALUES($1,$2,now()+$3::interval,now()+$4::interval)",
      [
        userB,
        createHash("sha256").update(token).digest("hex"),
        lastActive,
        expires,
      ],
    );
    return "forma_session=" + token;
  };
  assert.equal(
    (await api("me", await mk("-31 minutes", "1 hour"))).status,
    401,
  );
  assert.equal(
    (await api("me", await mk("-2 minutes", "-1 minute"))).status,
    401,
  );
  assert.equal(
    (await api("me", await mk("-28 minutes", "1 hour"))).status,
    200,
  );
  const inventory = await (await api("me/security", tokenB)).json();
  assert.equal(inventory.sessions.length, 2);
});
test("AUTH-06 · profile updates are personal, versioned, and drive overview day boundaries", async () => {
  const values = {
    name: "Synthetic profile",
    timezone: "Pacific/Kiritimati",
    version: 0,
  };
  assert.equal(
    (
      await api("me/profile", tokenA, "PUT", {
        ...values,
        timezone: "invalid/zone",
      })
    ).status,
    400,
  );
  assert.equal((await api("me/profile", tokenA, "PUT", values)).status, 200);
  assert.equal((await api("me/profile", tokenA, "PUT", values)).status, 409);
  const saved = await (await api("me", tokenA)).json();
  assert.equal(saved.timezone, values.timezone);
  assert.equal(saved.name, values.name);
  assert.equal(saved.version, 1);
  assert.equal((await (await api("me", tokenB)).json()).version, 0);
  const day = new Intl.DateTimeFormat("sv-SE", {
    timeZone: values.timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const overview = await (
    await api("workspaces/" + second + "/overview", tokenA)
  ).json();
  assert.equal(overview.trend.at(-1).day, day);
});
test("Logout revokes the server session", async () => {
  assert.equal((await api("auth/logout", tokenA, "POST")).status, 204);
  assert.equal((await api("me", tokenA)).status, 401);
  assert.equal((await api("me", tokenB)).status, 200);
});
