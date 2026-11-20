import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import pg from "pg";
import { S3Client } from "@aws-sdk/client-s3";
import { purgeRetainedFiles } from "../scripts/storage-retention.mjs";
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
  const inboxPath = base + "/calendar/notifications";
  const history = async (token, suffix = "") => {
    const response = await api(inboxPath + suffix, token);
    assert.equal(response.status, 200);
    return (await response.json()).items.filter((row) => row.event_id === id);
  };
  const recipientHistory = await history(tokenB);
  assert.deepEqual(
    recipientHistory.map((n) => [n.kind, n.revision, n.is_read]),
    [
      ["updated", 3, false],
      ["updated", 2, true],
      ["invitation", 1, true],
    ],
  );
  const notice = recipientHistory[0];
  const mark = inboxPath + "/" + notice.id + "/read";
  assert.equal((await api(mark, tokenA, "PUT")).status, 404);
  assert.equal(
    (
      await api(
        "workspaces/" +
          second +
          "/calendar/notifications/" +
          notice.id +
          "/read",
        tokenA,
        "PUT",
      )
    ).status,
    404,
  );
  assert.equal((await api(mark, tokenB, "PUT")).status, 200);
  assert.equal((await api(mark, tokenB, "PUT")).status, 200);
  assert.ok((await history(tokenB)).every((n) => n.is_read));
  assert.deepEqual(
    (await history(tokenA)).map((n) => [n.kind, n.is_read]),
    [["cancelled", false]],
  );
  assert.deepEqual(
    (await history(tokenB, "?before=" + notice.id)).map((n) => n.revision),
    [2, 1],
  );
  assert.equal(
    (await api(inboxPath + "?before=9223372036854775808", tokenB)).status,
    400,
  );
  const paged = await api(base + "/calendar/events", tokenA, "POST", {
    ...draft,
    project_id: pid,
  });
  assert.equal(paged.status, 201);
  const pagedId = (await paged.json()).id;
  for (let version = 1; version <= 30; version++) {
    const saved = await api(
      base + "/calendar/events/" + pagedId,
      tokenA,
      "PUT",
      {
        ...draft,
        description: "Revision " + version,
        version,
      },
    );
    assert.equal(saved.status, 200);
  }
  const pageOne = await (await api(inboxPath, tokenB)).json();
  const pageTwo = await (
    await api(inboxPath + "?before=" + pageOne.next, tokenB)
  ).json();
  assert.equal(pageOne.items.length, 30);
  assert.equal(pageOne.items[0].revision, 31);
  assert.equal(pageOne.next, pageOne.items.at(-1).id);
  assert.equal(pageTwo.items[0].event_id, pagedId);
  assert.equal(pageTwo.items[0].revision, 1);
  assert.ok(
    pageOne.items.every((n) => !pageTwo.items.some((m) => m.id === n.id)),
  );
  const combined = "me/notifications?workspace=" + workspace;
  const combinedFirst = await (await api(combined, tokenB)).json();
  assert.equal(combinedFirst.items.length, 30);
  assert.equal(combinedFirst.items[0].source, "calendar");
  assert.equal(combinedFirst.items[0].resource_id, pagedId);
  const combinedCursor =
    combined + "&before=" + encodeURIComponent(combinedFirst.next);
  const combinedOlder = await (await api(combinedCursor, tokenB)).json();
  assert.equal(combinedOlder.items[0].kind, "invitation");
  assert.ok(
    combinedFirst.items.every(
      (n) => !combinedOlder.items.some((m) => m.id === n.id),
    ),
  );
  assert.equal((await member("removed", 2)).status, 200);
  assert.equal((await api(path, tokenB)).status, 404);
  assert.deepEqual(await history(tokenB), []);
  assert.equal((await api(mark, tokenB, "PUT")).status, 404);
  assert.deepEqual(await (await api(combinedCursor, tokenB)).json(), {
    items: [],
    next: null,
  });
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
  const reminders = async (token, workspaceId = w) => {
    const result = await api(
      "workspaces/" + workspaceId + "/calendar/reminders",
      token,
    );
    assert.equal(result.status, 200);
    return (await result.json()).map((row) => row.id);
  };
  const allDayRsvp = await api(path + "/rsvp", recipient, "PUT", {
    response: "accepted",
    version: (await detail(recipient)).version,
  });
  assert.equal(allDayRsvp.status, 200);
  assert.deepEqual(await reminders(recipient), []);
  const now = Math.floor(Date.now() / 1000) * 1000;
  const instant = (minutes) => new Date(now + minutes * 60_000).toISOString();
  const soon = { ...draft, starts_at: instant(10), ends_at: instant(45) };
  const reminderId = (await (await create(soon)).json()).id;
  const reminderPath = route + "/" + reminderId;
  const answer = async (response) => {
    const { version } = await (await api(reminderPath, recipient)).json();
    assert.equal(
      (
        await api(reminderPath + "/rsvp", recipient, "PUT", {
          response,
          version,
        })
      ).status,
      200,
    );
  };
  for (const response of ["pending", "tentative", "declined", "accepted"]) {
    if (response !== "pending") await answer(response);
    assert.deepEqual(
      await reminders(recipient),
      response === "accepted" ? [reminderId] : [],
    );
  }
  assert.deepEqual(await reminders(organizer), []);
  assert.deepEqual(await reminders(recipient, peerHome), []);
  const preferences = await profile(recipient);
  const savePreference = async (settings) => {
    const result = await api("me/profile", recipient, "PUT", settings);
    assert.equal(result.status, 200);
    return result.json();
  };
  const muted = await savePreference({
    ...preferences,
    event_reminders: false,
  });
  assert.deepEqual(await reminders(recipient), []);
  const legacyEdit = await savePreference({
    name: muted.name,
    timezone: muted.timezone,
    version: muted.version,
  });
  assert.equal(legacyEdit.event_reminders, false);
  assert.equal((await profile(organizer)).event_reminders, true);
  assert.equal(
    (
      await api("me/profile", recipient, "PUT", {
        ...legacyEdit,
        event_reminders: "true",
      })
    ).status,
    400,
  );
  await savePreference({ ...legacyEdit, event_reminders: true });
  assert.deepEqual(await reminders(recipient), [reminderId]);
  let revision = 1;
  for (const start of [20, -5, 5]) {
    assert.equal(
      (
        await api(reminderPath, organizer, "PUT", {
          ...soon,
          starts_at: instant(start),
          version: revision++,
        })
      ).status,
      200,
    );
    assert.deepEqual(await reminders(recipient), []);
    await answer("accepted");
    assert.deepEqual(
      await reminders(recipient),
      start === 5 ? [reminderId] : [],
    );
  }
  const laterId = (await (await create(soon)).json()).id;
  assert.equal(
    (
      await api(route + "/" + laterId + "/rsvp", recipient, "PUT", {
        version: 1,
        response: "accepted",
      })
    ).status,
    200,
  );
  assert.deepEqual(await reminders(recipient), [reminderId, laterId]);
  assert.equal(
    (
      await api(reminderPath, organizer, "PUT", {
        version: revision,
        cancelled: true,
      })
    ).status,
    200,
  );
  assert.deepEqual(await reminders(recipient), [laterId]);
  assert.equal((await role("removed", 1)).status, 200);
  assert.deepEqual(await reminders(recipient), []);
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
    assert.equal((await api(base + "/calendar/reminders", tokenA)).status, 403);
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
    assert.equal((await api(base + "/notes", tokenA)).status, 403);
    assert.equal(
      (
        await api(base + "/notes", tokenA, "POST", {
          title: "Denied",
          content: "",
        })
      ).status,
      403,
    );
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
      "INSERT INTO workspace_modules VALUES ($1,'projects'),($1,'tasks'),($1,'calendar'),($1,'notes')",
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
  const active = await mk("-28 minutes", "1 hour");
  const digest = createHash("sha256")
    .update(active.split("=")[1])
    .digest("hex");
  const lastActive = async () =>
    (
      await client.query(
        "SELECT last_active_at FROM sessions WHERE digest=$1",
        [digest],
      )
    ).rows[0].last_active_at;
  const previous = await lastActive();
  const home = (await (await api("me", tokenB)).json()).workspaces[0].id;
  const reminderPath = "workspaces/" + home + "/calendar/reminders";
  assert.equal((await api(reminderPath, active)).status, 200);
  assert.deepEqual(await lastActive(), previous);
  assert.equal(
    (await api(reminderPath, await mk("-31 minutes", "1 hour"))).status,
    401,
  );
  assert.equal((await api("me", active)).status, 200);
  assert.ok((await lastActive()) > previous);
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
test("NOTE-01/03/04 · personal pages, subpages and revisions respect owner and workspace scope", async () => {
  const tokenA = await signup(),
    tokenB = await signup();
  const [workspace, second] = (
    await (await api("me", tokenA)).json()
  ).workspaces.map((w) => w.id);
  const recipientId = (
    await client.query("SELECT user_id FROM sessions WHERE digest=$1", [
      createHash("sha256").update(tokenB.split("=")[1]).digest("hex"),
    ])
  ).rows[0].user_id;
  await client.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES ($1,$2)",
    [workspace, recipientId],
  );
  const route = "workspaces/" + workspace + "/notes";
  const draft = { title: "Personal handbook", content: "Original text" };
  const key = randomUUID();
  const create = (payload) =>
    fetch(origin + "/api/v1/" + route, {
      method: "POST",
      headers: {
        Cookie: tokenA,
        Origin: origin,
        "Idempotency-Key": key,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
  const responses = await Promise.all([create(draft), create(draft)]);
  assert.deepEqual(
    responses.map((r) => r.status),
    [201, 201],
  );
  const [page, replay] = await Promise.all(responses.map((r) => r.json()));
  assert.equal(page.id, replay.id);
  assert.equal((await create({ ...draft, title: "Different" })).status, 409);
  assert.deepEqual(
    (await (await api(route + "?q=original", tokenA)).json()).map((n) => n.id),
    [page.id],
  );
  assert.deepEqual(await (await api(route + "?q=original", tokenB)).json(), []);
  const path = route + "/" + page.id;
  for (const suffix of ["", "/export", "/versions", "/versions/1"]) {
    assert.equal((await api(path + suffix, tokenB)).status, 404);
    assert.equal(
      (await api("workspaces/" + second + "/notes/" + page.id + suffix, tokenA))
        .status,
      404,
    );
  }
  assert.deepEqual(await (await api(route, tokenB)).json(), []);
  assert.equal(
    (await api(route, tokenB, "POST", { ...draft, parent_id: page.id })).status,
    404,
  );
  const child = await api(route, tokenA, "POST", {
    ...draft,
    parent_id: page.id,
  });
  assert.equal(child.status, 201);
  assert.equal((await child.json()).parent_id, page.id);
  assert.equal(
    (
      await api(path, tokenA, "PUT", {
        ...draft,
        version: 1,
        archived: false,
        parent_id: page.id,
      })
    ).status,
    400,
  );
  const edits = await Promise.all(
    ["First writer", "Second writer"].map((content) =>
      api(path, tokenA, "PUT", {
        ...draft,
        content,
        version: 1,
        archived: false,
      }),
    ),
  );
  assert.deepEqual(edits.map((r) => r.status).sort(), [200, 409]);
  const saved = await edits.find((r) => r.status === 200).json();
  const change = (content, archived, version) =>
    api(path, tokenA, "PUT", {
      title: draft.title,
      content,
      archived,
      version,
    });
  assert.equal((await change(saved.content, false, 1)).status, 200);
  const versions = () => api(path + "/versions", tokenA).then((r) => r.json());
  assert.deepEqual(
    (await versions()).map((v) => v.version),
    [2, 1],
  );
  const previous = await (await api(path + "/versions/1", tokenA)).json();
  assert.equal(previous.content, draft.content);
  assert.equal((await change(previous.content, false, 2)).status, 200);
  assert.equal((await change(previous.content, true, 3)).status, 200);
  assert.equal(
    (await api(route, tokenA, "POST", { ...draft, parent_id: page.id })).status,
    404,
  );
  assert.equal((await change(previous.content, false, 4)).status, 200);
  assert.deepEqual(
    (await versions()).map((v) => v.version),
    [5, 4, 3, 2, 1],
  );
  const organize = {
    ...draft,
    tags: ["Delivery", "Team"],
    favorite: true,
    version: 5,
    archived: false,
  };
  assert.equal((await api(path, tokenA, "PUT", organize)).status, 200);
  assert.equal(
    (await api(path, tokenA, "PUT", { ...organize, tags: [42] })).status,
    400,
  );
  const results = await (await api(route + "?q=delivery", tokenA)).json();
  assert.deepEqual(
    results.map((n) => [n.id, n.favorite, n.tags]),
    [[page.id, true, ["Delivery", "Team"]]],
  );
  assert.deepEqual(await (await api(route + "?q=delivery", tokenB)).json(), []);
  assert.equal((await change("Legacy client update", false, 6)).status, 200);
  const latest = await (await api(path, tokenA)).json();
  assert.deepEqual(latest.tags, organize.tags);
  assert.equal(latest.favorite, true);
});
test("NOTE-02/04/05 · structured page content round-trips through revisions, export and legacy edits", async () => {
  const token = await signup();
  const wid = (await (await api("me", token)).json()).workspaces[0].id;
  const route = "workspaces/" + wid + "/notes";
  const text = (text) => ({ type: "text", text });
  const paragraph = (value) => ({ type: "paragraph", content: [text(value)] });
  const cell = (value) => ({ type: "table_cell", content: [paragraph(value)] });
  const listItem = { type: "list_item", content: [paragraph("Item")] };
  const blocks = {
    type: "doc",
    content: [
      { type: "heading", attrs: { level: 2 }, content: [text("Release")] },
      { type: "ordered_list", content: [listItem] },
      { type: "bullet_list", content: [listItem] },
      {
        type: "checklist",
        attrs: { checked: true },
        content: [text("Checked")],
      },
      { type: "blockquote", content: [paragraph("Quoted")] },
      { type: "code_block", content: [text("sample()")] },
      {
        type: "table",
        content: [
          { type: "table_row", content: [cell("A"), cell("B")] },
          { type: "table_row", content: [cell("C"), cell("D")] },
        ],
      },
      {
        type: "paragraph",
        content: [
          {
            ...text("Document"),
            marks: [
              {
                type: "link",
                attrs: { href: "https://example.invalid/guide" },
              },
            ],
          },
        ],
      },
    ],
  };
  const result = await api(route, token, "POST", {
    title: "Checklist",
    blocks,
  });
  assert.equal(result.status, 201);
  const note = await result.json();
  const path = route + "/" + note.id;
  const update = (changes) =>
    api(path, token, "PUT", {
      title: "Checklist",
      archived: false,
      version: 1,
      ...changes,
    });
  assert.match(note.content, /Checked/);
  const exportData = await (await api(path + "/export", token)).json();
  for (const part of [
    "## Release",
    "1. Item",
    "* Item",
    "- [x] Checked",
    "> Quoted",
    "```",
    "| A | B |",
    "| --- | --- |",
    "[Document](https://example.invalid/guide)",
  ])
    assert.ok(exportData.markdown.includes(part), part);
  assert.deepEqual(
    (await (await api(route + "?q=quoted", token)).json()).map((n) => n.id),
    [note.id],
  );
  assert.equal((await update({ blocks })).status, 200);
  assert.equal((await (await api(path + "/versions", token)).json()).length, 1);
  const changed = await (
    await update({ content: note.content, favorite: true })
  ).json();
  assert.deepEqual(changed.blocks, note.blocks);
  assert.equal(changed.version, 2);
  assert.equal((await update({ content: "Conflicting write" })).status, 409);
  const legacy = await (
    await update({ version: 2, content: "Legacy text" })
  ).json();
  assert.equal(legacy.blocks, null);
  const historic = await (await api(path + "/versions/1", token)).json();
  assert.deepEqual(historic.blocks, note.blocks);
  assert.equal(
    (await update({ version: 3, blocks: historic.blocks })).status,
    200,
  );
  for (const invalid of [
    {
      type: "doc",
      content: [
        { type: "image", attrs: { src: "https://example.invalid/img" } },
      ],
    },
    {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              ...text("Link"),
              marks: [
                { type: "link", attrs: { href: "data:text/plain,sample" } },
              ],
            },
          ],
        },
      ],
    },
    { type: "doc", content: [{ type: "heading", attrs: { level: 9 } }] },
    {
      type: "doc",
      content: [
        {
          type: "table",
          content: [
            { type: "table_row", content: [cell("A")] },
            { type: "table_row", content: [cell("B"), cell("C")] },
          ],
        },
      ],
    },
  ])
    assert.equal((await update({ version: 4, blocks: invalid })).status, 400);
  const unicode = await api(route, token, "POST", {
    title: "Unicode",
    blocks: { type: "doc", content: [paragraph("界".repeat(50000))] },
  });
  assert.equal(unicode.status, 201);
});
test("NOTE-03 · grants, scoped reads and immediate revocation", async () => {
  const owner = await signup();
  const wid = (await (await api("me", owner)).json()).workspaces[0].id;
  const base = "workspaces/" + wid + "/notes";
  const create = async (title, parent_id) =>
    (
      await api(base, owner, "POST", { title, content: "Manual", parent_id })
    ).json();
  const parent = await create("Private parent");
  const page = await create("Shared manual", parent.id);
  const path = base + "/" + page.id;
  const share = (scope, revision, extra = {}) =>
    api(path + "/sharing", owner, "PUT", { scope, revision, ...extra });
  assert.equal((await share("named", 0, { readers: [userB] })).status, 400);
  await client.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [wid, userB],
  );
  assert.equal((await api(path, tokenB)).status, 404);
  const settings = await (await api(path + "/sharing", owner)).json();
  assert.equal(settings.access.scope, "private");
  assert.ok(settings.people.some((p) => p.id === userB));
  assert.equal((await share("named", 0, { readers: [userB] })).status, 200);
  assert.equal((await share("named", 0, { readers: [userB] })).status, 200);
  assert.equal((await share("private", 0)).status, 409);
  const shared = await (await api(path, tokenB)).json();
  assert.deepEqual(
    [shared.owned, shared.parent_id, shared.favorite, shared.content],
    [false, null, false, "Manual"],
  );
  assert.deepEqual(
    (await (await api(base + "?q=manual", tokenB)).json()).map((n) => n.id),
    [page.id],
  );
  assert.equal((await api(path + "/export", tokenB)).status, 200);
  for (const suffix of ["/sharing", "/versions", "/versions/1"])
    assert.equal((await api(path + suffix, tokenB)).status, 404);
  assert.equal(
    (
      await api(path, tokenB, "PUT", {
        title: "Changed",
        content: "",
        archived: false,
        version: 1,
      })
    ).status,
    404,
  );
  assert.equal((await api(base + "/" + parent.id, tokenB)).status, 404);
  assert.equal((await share("workspace", 1)).status, 200);
  assert.equal((await api(path, tokenA)).status, 403);
  assert.equal((await share("private", 2)).status, 200);
  assert.equal((await api(path + "/export", tokenB)).status, 404);
  assert.deepEqual(await (await api(base, tokenB)).json(), []);
});
test("NOTE-03 · team and project audiences follow the live roster", async () => {
  const owner = await signup();
  const wid = (await (await api("me", owner)).json()).workspaces[0].id;
  const base = "workspaces/" + wid + "/notes";
  const page = await (
    await api(base, owner, "POST", { title: "Team guide", content: "Current" })
  ).json();
  const path = base + "/" + page.id;
  const config = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const admin = new pg.Client({
    host: "127.0.0.1",
    port: 54318,
    user: "local_owner",
    password: config.admin,
    database: "postgres",
  });
  await admin.connect();
  try {
    const uid = (
      await client.query("SELECT user_id FROM sessions WHERE digest=$1", [
        createHash("sha256").update(owner.split("=")[1]).digest("hex"),
      ])
    ).rows[0].user_id;
    await client.query(
      "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
      [wid, userB],
    );
    const team = randomUUID();
    const teamPath = "workspaces/" + wid + "/teams/" + team;
    const roster = (members, revision, token = owner) =>
      api(teamPath, token, "PUT", { name: "Editorial", members, revision });
    assert.equal((await roster([uid], 0, tokenB)).status, 403);
    assert.equal((await roster([uid], 0)).status, 200);
    assert.equal((await roster([uid], 0)).status, 200);
    assert.equal((await roster([uid, userB], 0)).status, 409);
    const options = await (await api(path + "/sharing", owner)).json();
    assert.ok(options.teams.some((t) => t.id === team));
    const project = options.projects[0].id;
    let revision = 0;
    for (const [scope, id, table, column] of [
      ["team", team, "workspace_team_members", "team_id"],
      ["project", project, "project_members", "project_id"],
    ]) {
      const result = await api(path + "/sharing", owner, "PUT", {
        scope,
        revision,
        [column]: id,
      });
      assert.equal(result.status, 200);
      revision++;
      assert.equal((await api(path, tokenB)).status, 404);
      if (scope === "team")
        assert.equal((await roster([uid, userB], 1)).status, 200);
      else
        await admin.query(
          "INSERT INTO " +
            table +
            "(workspace_id," +
            column +
            ",user_id) VALUES($1,$2,$3)",
          [wid, id, userB],
        );
      assert.equal((await api(path + "/export", tokenB)).status, 200);
      await admin.query(
        "UPDATE memberships SET active=false WHERE workspace_id=$1 AND user_id=$2",
        [wid, uid],
      );
      assert.equal((await api(path + "/export", tokenB)).status, 404);
      await admin.query(
        "UPDATE memberships SET active=true WHERE workspace_id=$1 AND user_id=$2",
        [wid, uid],
      );
      if (scope === "team") assert.equal((await roster([uid], 2)).status, 200);
      else
        await admin.query(
          "DELETE FROM " +
            table +
            " WHERE workspace_id=$1 AND " +
            column +
            "=$2 AND user_id=$3",
          [wid, id, userB],
        );
      assert.equal((await api(path + "/export", tokenB)).status, 404);
    }
    await admin.query(
      "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE user_id=$1",
      [uid],
    );
    assert.equal(
      (
        await api(path + "/sharing", owner, "PUT", {
          revision,
          scope: "private",
        })
      ).status,
      428,
    );
  } finally {
    await admin.end();
  }
});
test("NOTE-02 / FILE-01 · private scanned attachment lifecycle", async () => {
  const token = await signup();
  const wid = (await (await api("me", token)).json()).workspaces[0].id;
  const base = "workspaces/" + wid + "/notes";
  const note = await (
    await api(base, token, "POST", {
      title: "Attachments",
      content: "Private files",
    })
  ).json();
  const page = base + "/" + note.id;
  const files = page + "/attachments";
  const listing = await (await api(files, token)).json();
  if (!process.env.S3_ENDPOINT) {
    assert.deepEqual(listing, { enabled: false, files: [] });
    return;
  }
  assert.equal(listing.enabled, true);
  assert.deepEqual(listing.usage, {
    used_bytes: "0",
    quota_bytes: "104857600",
  });
  const path = files + "/" + randomUUID();
  const payload = {
    filename: "manual.txt",
    data: Buffer.from("Notes fixture").toString("base64"),
  };
  for (let i = 0; i < 2; i++)
    assert.equal((await api(path, token, "PUT", payload)).status, 200);
  assert.equal(
    (await api(path, token, "PUT", { ...payload, filename: "different.txt" }))
      .status,
    409,
  );
  assert.equal(
    (await api(path, token, "PUT", { ...payload, filename: "bad.html" }))
      .status,
    400,
  );
  assert.equal(await (await api(path, token)).text(), "Notes fixture");
  await client.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [wid, userB],
  );
  assert.equal(
    (
      await api(page + "/sharing", token, "PUT", {
        scope: "workspace",
        revision: 0,
      })
    ).status,
    200,
  );
  assert.equal((await api(page, tokenB)).status, 200);
  assert.equal((await api(path, tokenB)).status, 404);
  const peerFiles = await (await api(files, tokenB)).json();
  assert.deepEqual(peerFiles.files, []);
  assert.equal(peerFiles.usage, undefined);
  const shareFile = (shared, revision) =>
    api(path + "/sharing", token, "PUT", { shared, revision });
  assert.equal((await shareFile(true, 0)).status, 200);
  assert.equal(await (await api(path, tokenB)).text(), "Notes fixture");
  assert.equal((await api(path, tokenB, "DELETE")).status, 404);
  assert.equal(
    (
      await api(page + "/sharing", token, "PUT", {
        scope: "private",
        revision: 1,
      })
    ).status,
    200,
  );
  assert.equal((await api(path, tokenB)).status, 404);
  assert.equal((await shareFile(false, 1)).status, 200);
  const pngPath = files + "/" + randomUUID();
  const pixel = {
    filename: "pixel.png",
    data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC",
  };
  assert.equal(
    (await api(pngPath, token, "PUT", { ...pixel, data: payload.data })).status,
    400,
  );
  assert.equal((await api(pngPath, token, "PUT", pixel)).status, 200);
  assert.equal(
    Buffer.from(await (await api(pngPath, token)).arrayBuffer()).toString(
      "base64",
    ),
    pixel.data,
  );
  const blocked = files + "/" + randomUUID();
  const signature = [
    "X5O!P%@AP[4",
    "\\PZX54(P^)7CC)7}",
    "$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!",
    "$H+H*",
  ].join("");
  assert.equal(
    (
      await api(blocked, token, "PUT", {
        filename: "av-test.txt",
        data: Buffer.from(signature).toString("base64"),
      })
    ).status,
    400,
  );
  assert.equal((await api(blocked, token)).status, 404);
  for (const item of [path, blocked])
    assert.equal((await api(item, token, "DELETE")).status, 200);
  assert.equal((await api(path, token)).status, 404);
  const trash = (await (await api(files, token)).json()).files;
  assert.ok(trash.find((f) => f.filename === payload.filename)?.trashed_at);
  assert.equal((await api(path + "/purge", token, "DELETE")).status, 409);
  assert.equal((await api(path + "/restore", tokenB, "POST")).status, 404);
  assert.equal((await api(path + "/restore", token, "POST")).status, 201);
  assert.equal(await (await api(path, token)).text(), "Notes fixture");
  assert.equal((await api(path, token, "DELETE")).status, 200);
  const secrets = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const admin = new pg.Client({
    host: "127.0.0.1",
    port: 54318,
    user: "local_owner",
    password: secrets.admin,
    database: "postgres",
  });
  await admin.connect();
  try {
    await admin.query(
      "UPDATE workspace_storage_policies SET retention_days=0,deletion_hold=true WHERE workspace_id=$1",
      [wid],
    );
    assert.equal((await api(path + "/purge", token, "DELETE")).status, 409);
    await admin.query(
      "UPDATE workspace_storage_policies SET deletion_hold=false,quota_bytes=16 WHERE workspace_id=$1",
      [wid],
    );
    assert.equal(
      (await api(files + "/" + randomUUID(), token, "PUT", payload)).status,
      413,
    );
    await admin.query(
      "UPDATE note_attachments SET purging=true WHERE workspace_id=$1 AND id=$2",
      [wid, path.split("/").pop()],
    );
    assert.equal((await api(path + "/restore", token, "POST")).status, 404);
    assert.equal((await api(path + "/purge", token, "DELETE")).status, 200);
  } finally {
    await admin.end();
  }
  assert.deepEqual(
    (await (await api(files, token)).json()).files.map((f) => f.filename),
    ["pixel.png"],
  );
  assert.equal((await api(pngPath, token, "DELETE")).status, 200);
  assert.equal((await api(pngPath + "/purge", token, "DELETE")).status, 200);
  const contenders = [files + "/" + randomUUID(), files + "/" + randomUUID()];
  const uploads = await Promise.all(
    contenders.map((p) => api(p, token, "PUT", payload)),
  );
  assert.deepEqual(uploads.map((r) => r.status).sort(), [200, 413]);
  const winner = contenders[uploads.findIndex((r) => r.ok)];
  assert.equal((await api(winner, token, "DELETE")).status, 200);
  assert.equal((await api(winner + "/purge", token, "DELETE")).status, 200);
  assert.deepEqual((await (await api(files, token)).json()).usage, {
    used_bytes: "0",
    quota_bytes: "16",
  });
});
test("FILE-01–05 · folders enforce current read/write scope, recover replacements and share quota", async () => {
  const token = await signup();
  const [first, second] = (await (await api("me", token)).json()).workspaces;
  const root = "workspaces/" + first.id + "/storage/folders";
  const own = randomUUID(),
    folder = root + "/" + own,
    files = folder + "/files";
  if (!process.env.S3_ENDPOINT) {
    assert.equal((await api(root, token)).status, 403);
    return;
  }
  const save = (scope, access_mode, revision, project_id = null) =>
    api(folder, token, "PUT", {
      name: "Team files",
      scope,
      access_mode,
      revision,
      project_id,
    });
  assert.equal((await save("personal", "read", 0)).status, 200);
  await client.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [first.id, userB],
  );
  assert.deepEqual((await (await api(root, tokenB)).json()).folders, []);
  assert.equal((await api(files, tokenB)).status, 404);
  const search = (actor) =>
    api("workspaces/" + first.id + "/storage/search?q=Guide", actor).then((r) =>
      r.json(),
    );
  const usagePath = "workspaces/" + first.id + "/storage/usage";
  const fid = randomUUID(),
    file = files + "/" + fid;
  const payload = (t) => ({
    filename: "guide.txt",
    data: Buffer.from(t).toString("base64"),
  });
  const original = "Original bytes";
  const revised = "Revised guide";
  assert.equal((await api(file, token, "PUT", payload(original))).status, 200);
  assert.equal(await (await api(file, token)).text(), original);
  assert.equal(
    (
      await api(
        "workspaces/" + first.id + "/notes/" + own + "/attachments/" + fid,
        token,
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await api(
        "workspaces/" + second.id + "/storage/folders/" + own + "/files/" + fid,
        token,
      )
    ).status,
    404,
  );
  assert.equal((await save("workspace", "read", 1)).status, 200);
  assert.equal(await (await api(file, tokenB)).text(), original);
  assert.equal((await search(tokenB)).files[0].id, fid);
  assert.equal((await api(usagePath, tokenB)).status, 403);
  assert.equal(
    (
      await api(
        "workspaces/" + first.id + "/storage/search?q=test&after=invalid",
        token,
      )
    ).status,
    400,
  );
  const edit = { ...payload(revised), revision: 1, upload_id: randomUUID() };
  assert.equal(
    (await api(file + "/content", tokenB, "PATCH", edit)).status,
    404,
  );
  assert.equal((await api(file, tokenB, "DELETE")).status, 404);
  assert.equal((await save("workspace", "edit", 2)).status, 200);
  for (let i = 0; i < 2; i++)
    assert.equal(
      (await api(file + "/content", tokenB, "PATCH", edit)).status,
      200,
    );
  assert.equal(await (await api(file, token)).text(), revised);
  assert.equal(
    (
      await api(file + "/content", tokenB, "PATCH", {
        ...edit,
        ...payload("Stale update"),
        upload_id: randomUUID(),
      })
    ).status,
    409,
  );
  const list = await (await api(files, token)).json();
  assert.equal(list.files.find((f) => f.id === fid).file_revision, 2);
  assert.equal(Number(list.usage.used_bytes), original.length + revised.length);
  const usage = await (await api(usagePath, token)).json();
  assert.equal(
    Number(usage.days[0].used_bytes),
    original.length + revised.length,
  );
  assert.equal(usage.used_bytes, usage.days[0].used_bytes);
  const old = files + "/" + edit.upload_id;
  assert.equal((await api(old, token)).status, 404);
  assert.equal((await api(old + "/restore", token, "POST")).status, 201);
  assert.equal(await (await api(old, token)).text(), original);
  const project = (await (await api(root, token)).json()).projects[0].id;
  assert.equal((await save("project", "read", 3, project)).status, 200);
  assert.equal((await api(file, tokenB)).status, 404);
  assert.equal((await api(file, token)).status, 200);
  assert.deepEqual((await (await api(root, tokenB)).json()).folders, []);
  assert.deepEqual((await search(tokenB)).files, []);
  const changes = await Promise.all(
    ["First concurrent edit", "Second concurrent edit"].map((t) =>
      api(file + "/content", token, "PATCH", {
        ...payload(t),
        revision: 2,
        upload_id: randomUUID(),
      }),
    ),
  );
  assert.deepEqual(changes.map((r) => r.status).sort(), [200, 409]);
  assert.match(await (await api(file, token)).text(), /concurrent edit$/);
  assert.equal((await save("personal", "read", 4)).status, 200);
  assert.equal((await save("workspace", "edit", 3)).status, 409);
});
test("FILE-05 · delegated retention worker rechecks holds and resumes after interrupted storage deletion", async () => {
  const token = await signup();
  const [home, other] = (await (await api("me", token)).json()).workspaces;
  await assert.rejects(
    client.query("SELECT reserve_retained_file($1)", [home.id]),
    { code: "42501" },
  );
  if (!process.env.S3_ENDPOINT) return;
  const folder = "workspaces/" + home.id + "/storage/folders/" + randomUUID();
  assert.equal(
    (
      await api(folder, token, "PUT", {
        name: "Retention fixture",
        scope: "personal",
        access_mode: "read",
        revision: 0,
      })
    ).status,
    200,
  );
  const file = folder + "/files/" + randomUUID();
  const payload = {
    filename: "policy.txt",
    data: Buffer.from("Synthetic fixture").toString("base64"),
  };
  assert.equal((await api(file, token, "PUT", payload)).status, 200);
  assert.equal((await api(file, token, "DELETE")).status, 200);
  const secrets = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const connection = { host: "127.0.0.1", port: 54318, database: "postgres" };
  const admin = new pg.Client({
    ...connection,
    user: "local_owner",
    password: secrets.admin,
  });
  const password = randomBytes(32).toString("hex");
  const worker = new pg.Client({
    ...connection,
    user: "qa_storage_worker",
    password,
  });
  const objects = new S3Client({
    region: "us-east-1",
    endpoint: process.env.S3_ENDPOINT,
    forcePathStyle: true,
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY_ID,
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
    },
  });
  const run = (wid = home.id, bucket = process.env.S3_BUCKET) =>
    purgeRetainedFiles(worker, objects, bucket, wid, 3);
  await admin.connect();
  try {
    await admin.query(
      "CREATE ROLE qa_storage_worker LOGIN PASSWORD '" + password + "'",
    );
    await admin.query(
      "GRANT EXECUTE ON FUNCTION reserve_retained_file(uuid),lock_retained_object(uuid,uuid),finish_retained_object(uuid,uuid) TO qa_storage_worker",
    );
    await worker.connect();
    await assert.rejects(worker.query("SELECT * FROM note_attachments"), {
      code: "42501",
    });
    assert.equal(await run(), 0);
    await admin.query(
      "INSERT INTO storage_retention_delegations VALUES($1,'qa_storage_worker')",
      [home.id],
    );
    assert.equal(await run(), 0);
    await admin.query(
      "UPDATE workspace_storage_policies SET retention_days=0,deletion_hold=true WHERE workspace_id=$1",
      [home.id],
    );
    assert.equal(await run(), 0);
    await admin.query(
      "UPDATE workspace_storage_policies SET deletion_hold=false WHERE workspace_id=$1",
      [home.id],
    );
    assert.equal(await run(other.id), 0);
    await assert.rejects(run(home.id, "missing-" + randomUUID()));
    assert.equal((await api(file + "/restore", token, "POST")).status, 404);
    await admin.query(
      "UPDATE workspace_storage_policies SET deletion_hold=true WHERE workspace_id=$1",
      [home.id],
    );
    assert.equal(await run(), 0);
    await admin.query(
      "UPDATE workspace_storage_policies SET deletion_hold=false WHERE workspace_id=$1",
      [home.id],
    );
    assert.equal(await run(), 1);
    assert.equal(await run(), 0);
    assert.deepEqual(
      (await (await api(folder + "/files", token)).json()).files,
      [],
    );
    const failed = folder + "/files/" + randomUUID();
    const signature = [
      "X5O!P%@AP[4",
      "\\PZX54(P^)7CC)7}",
      "$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!",
      "$H+H*",
    ].join("");
    assert.equal(
      (
        await api(failed, token, "PUT", {
          ...payload,
          data: Buffer.from(signature).toString("base64"),
        })
      ).status,
      400,
    );
    await admin.query(
      "UPDATE note_attachments SET reserved_at=now()-interval '2 hours' WHERE workspace_id=$1 AND NOT ready",
      [home.id],
    );
    assert.equal(await run(), 0);
    await admin.query(
      "UPDATE workspace_storage_policies SET pending_retention_hours=1 WHERE workspace_id=$1",
      [home.id],
    );
    assert.equal(await run(), 1);
    const events = await admin.query(
      "SELECT worker FROM storage_retention_events WHERE workspace_id=$1",
      [home.id],
    );
    assert.deepEqual(events.rows, [
      { worker: "qa_storage_worker" },
      { worker: "qa_storage_worker" },
    ]);
    const report = await (
      await api("workspaces/" + home.id + "/storage/usage", token)
    ).json();
    assert.equal(report.used_bytes, "0");
    assert.equal(report.days[0].used_bytes, "0");
  } finally {
    await worker.end();
    await admin.end();
    objects.destroy();
  }
});
test("TASK-05 / CAL-04 · linked resources retain their live permissions across task handoff", async () => {
  const owner = await signup();
  const [home, other] = (await (await api("me", owner)).json()).workspaces;
  const base = "workspaces/" + home.id;
  await client.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [home.id, userB],
  );
  const create = async (path, body) => {
    const response = await api(path, owner, "POST", body);
    assert.equal(response.status, 201);
    return (await response.json()).id;
  };
  const project = (name) =>
    create(base + "/projects", { name, category: "QA", color: "blue" });
  const taskProject = await project("Task roster");
  const eventProject = await project("Event roster");
  const member = (pid, role, version) =>
    api(base + "/projects/" + pid + "/members/" + userB, owner, "PUT", {
      role,
      version,
    });
  for (const pid of [taskProject, eventProject])
    assert.equal((await member(pid, "member", 0)).status, 200);
  const event = await create(base + "/calendar/events", {
    title: "Review meeting schedule",
    event_day: "2027-03-28",
    project_id: eventProject,
  });
  const note = await create(base + "/notes", {
    title: "Private task notes",
    content: "Synthetic content",
  });
  const differentTenant = await create("workspaces/" + other.id + "/notes", {
    title: "Other workspace notes",
    content: "",
  });
  const id = await create(base + "/tasks", {
    project_id: taskProject,
    title: "Resources for task",
    due: "2027-03-28",
    priority: "Alta",
  });
  const task = base + "/tasks/" + id;
  const path = task + "/links";
  const candidates = (kind, actor = owner, query = "") =>
    api(path + "/candidates?kind=" + kind + query, actor);
  const entries = async (actor = owner, suffix = "") => {
    const response = await api(path + suffix, actor);
    assert.equal(response.status, 200);
    return response.json();
  };
  const add = (kind, resource_id, key = randomUUID(), actor = owner) =>
    fetch(origin + "/api/v1/" + path, {
      method: "POST",
      headers: {
        Cookie: actor,
        Origin: origin,
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body: JSON.stringify({ kind, resource_id }),
    });
  const remove = (link, actor = owner) =>
    api(path + "/" + link, actor, "DELETE");
  const shareNote = (scope, revision) =>
    api(base + "/notes/" + note + "/sharing", owner, "PUT", {
      scope,
      revision,
    });
  assert.equal((await api(path, null)).status, 401);
  assert.equal((await api(path, tokenA)).status, 403);
  assert.equal((await api(path, tokenB)).status, 404);
  assert.equal(
    (await api("workspaces/" + other.id + "/tasks/" + id + "/links", owner))
      .status,
    404,
  );
  assert.equal((await candidates("note", tokenB)).status, 404);
  assert.equal((await candidates("project")).status, 400);
  assert.equal((await candidates("note", owner, "&after=invalid")).status, 400);
  assert.equal((await add("note", differentTenant)).status, 404);
  const key = randomUUID();
  const writes = await Promise.all([
    add("note", note, key),
    add("note", note, key),
    add("note", note),
  ]);
  assert.deepEqual(
    writes.map((r) => r.status),
    [204, 204, 204],
  );
  assert.equal((await add("event", event, key)).status, 409);
  const {
    entries: [first],
  } = await entries();
  assert.equal(first.resource_id, note);
  assert.equal((await remove(first.id)).status, 204);
  assert.equal((await add("note", note, key)).status, 204);
  assert.deepEqual(await entries(), { entries: [], next: null });
  assert.equal((await add("note", note)).status, 204);
  assert.equal((await remove(first.id)).status, 204);
  assert.equal((await add("event", event)).status, 204);
  const linked = (await entries()).entries;
  const noteLink = linked.find((entry) => entry.resource_id === note);
  const eventLink = linked.find((entry) => entry.resource_id === event);
  assert.notEqual(noteLink.id, first.id);
  assert.deepEqual(
    await (await candidates("note", owner, "&q=Private+task")).json(),
    {
      entries: [],
      next: null,
    },
  );

  assert.equal(
    (await api(task + "/share", owner, "PUT", { version: 1 })).status,
    200,
  );
  assert.equal(
    (
      await api(
        base + "/projects/" + taskProject + "/assignments/" + id,
        owner,
        "PUT",
        {
          version: 2,
          assignee_id: userB,
        },
      )
    ).status,
    200,
  );
  assert.equal((await remove(eventLink.id, owner)).status, 404);
  assert.equal((await add("note", note)).status, 404);
  assert.deepEqual((await entries(tokenB)).entries, [eventLink]);
  assert.equal((await add("note", note, randomUUID(), tokenB)).status, 404);
  assert.equal((await remove(noteLink.id, tokenB)).status, 204);
  assert.equal((await shareNote("workspace", 0)).status, 200);
  assert.deepEqual(
    (await entries(tokenB)).entries.map((entry) => entry.kind).sort(),
    ["event", "note"],
  );
  assert.equal((await shareNote("private", 1)).status, 200);
  assert.equal((await member(eventProject, "removed", 1)).status, 200);
  assert.deepEqual(await entries(tokenB), { entries: [], next: null });
  assert.equal((await add("event", event, randomUUID(), tokenB)).status, 404);
  assert.equal((await entries()).entries.length, 2);

  await client.query("BEGIN");
  try {
    await client.query(
      "SELECT set_config('app.workspace_id',$1,true),set_config('app.user_id',$2,true)",
      [home.id, userB],
    );
    assert.deepEqual(
      (
        await client.query(
          "SELECT id,resource_id FROM task_links WHERE task_id=$1",
          [id],
        )
      ).rows,
      [],
    );
  } finally {
    await client.query("ROLLBACK");
  }
});

test("TASK-05 / FILE-01 · links follow file publication, parent access, trash and recovery", async () => {
  const owner = await signup();
  const [home] = (await (await api("me", owner)).json()).workspaces;
  const base = "workspaces/" + home.id;
  const overview = await (await api(base + "/overview", owner)).json();
  const path = base + "/tasks/" + overview.tasks[0].id + "/links";
  const candidates = async () =>
    (await (await api(path + "/candidates?kind=file", owner)).json()).entries;
  const list = async () => (await (await api(path, owner)).json()).entries;
  const add = (resource_id) =>
    fetch(origin + "/api/v1/" + path, {
      method: "POST",
      headers: {
        Cookie: owner,
        Origin: origin,
        "Content-Type": "application/json",
        "Idempotency-Key": randomUUID(),
      },
      body: JSON.stringify({ kind: "file", resource_id }),
    });
  if (!process.env.S3_ENDPOINT) {
    assert.deepEqual(await candidates(), []);
    assert.equal((await add(randomUUID())).status, 404);
    return;
  }
  const folder = randomUUID();
  assert.equal(
    (
      await api(base + "/storage/folders/" + folder, owner, "PUT", {
        name: "Task files",
        scope: "personal",
        access_mode: "read",
        revision: 0,
      })
    ).status,
    200,
  );
  const page = await (
    await api(base + "/notes", owner, "POST", {
      title: "Supporting page",
      content: "",
    })
  ).json();
  const payload = {
    filename: "linked.txt",
    data: Buffer.from("Reviewed attachment").toString("base64"),
  };
  for (const parent of [
    {
      route: base + "/storage/folders/" + folder + "/files",
      folder_id: folder,
      page_id: null,
    },
    {
      route: base + "/notes/" + page.id + "/attachments",
      folder_id: null,
      page_id: page.id,
    },
  ]) {
    const id = randomUUID();
    const file = parent.route + "/" + id;
    assert.equal((await add(id)).status, 404);
    assert.equal((await api(file, owner, "PUT", payload)).status, 200);
    assert.deepEqual(await candidates(), [{ id, title: payload.filename }]);
    assert.equal((await add(id)).status, 204);
    assert.deepEqual(await candidates(), []);
    const record = (await list()).find((link) => link.resource_id === id);
    assert.deepEqual(
      [record.folder_id, record.page_id],
      [parent.folder_id, parent.page_id],
    );
    assert.equal(await (await api(file, owner)).text(), "Reviewed attachment");
    assert.equal((await api(file, owner, "DELETE")).status, 200);
    assert.ok(!(await list()).some((link) => link.id === record.id));
    assert.deepEqual(await candidates(), []);
    assert.equal((await api(file + "/restore", owner, "POST")).status, 201);
    assert.ok((await list()).some((link) => link.id === record.id));
  }
  assert.equal((await list()).length, 2);
  assert.equal(
    (
      await api(base + "/notes/" + page.id, owner, "PUT", {
        title: page.title,
        content: page.content,
        archived: true,
        version: page.version,
      })
    ).status,
    200,
  );
  assert.deepEqual(
    (await list()).map((link) => link.folder_id),
    [folder],
  );
});

test("TASK-04 / §5.10 P0 · combined inbox scopes and acknowledges the latest assignment", async () => {
  const owner = await signup();
  const [home, other] = (await (await api("me", owner)).json()).workspaces;
  const root = "workspaces/" + home.id;
  const inbox = "me/notifications?workspace=" + home.id;
  await client.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [home.id, userB],
  );
  const ownerId = (
    await client.query("SELECT user_id FROM sessions WHERE digest=$1", [
      createHash("sha256").update(owner.split("=")[1]).digest("hex"),
    ])
  ).rows[0].user_id;
  const create = async (path, payload) => {
    const response = await api(root + path, owner, "POST", payload);
    assert.equal(response.status, 201);
    return (await response.json()).id;
  };
  const project = await create("/projects", {
    name: "Inbox project",
    category: "QA",
    color: "blue",
  });
  const team = root + "/projects/" + project;
  const member = (role, version) =>
    api(team + "/members/" + userB, owner, "PUT", { role, version });
  assert.equal((await member("member", 0)).status, 200);
  const event = await create("/calendar/events", {
    project_id: project,
    title: "Review",
    event_day: "2027-04-05",
  });
  const task = await create("/tasks", {
    project_id: project,
    title: "Prepare review",
    due: "2027-04-04",
    priority: "Alta",
  });
  const list = async (actor = tokenB) => {
    const response = await api(inbox, actor);
    assert.equal(response.status, 200);
    return (await response.json()).items;
  };
  const assign = (assignee_id, version) =>
    api(team + "/assignments/" + task, owner, "PUT", { assignee_id, version });
  const mark = (id, actor = tokenB, workspace = home.id) =>
    api(
      "me/notifications/assignment/" + id + "/read?workspace=" + workspace,
      actor,
      "PUT",
    );
  assert.equal((await api(inbox, null)).status, 401);
  assert.equal((await api(inbox, tokenA)).status, 403);
  assert.equal((await api(inbox + "&before=broken", tokenB)).status, 400);
  assert.equal(
    (
      await api(root + "/tasks/" + task + "/share", owner, "PUT", {
        version: 1,
      })
    ).status,
    200,
  );
  assert.deepEqual(
    (await list(owner)).filter((n) => n.source !== "deadline"),
    [],
  );
  assert.equal((await assign(userB, 2)).status, 200);
  const [notice, invitation] = await list();
  assert.deepEqual(
    [
      notice.source,
      notice.kind,
      notice.resource_id,
      notice.title,
      notice.is_read,
    ],
    ["assignment", "assigned", task, "Prepare review", false],
  );
  assert.deepEqual(
    [invitation.source, invitation.resource_id, invitation.is_read],
    ["calendar", event, false],
  );
  assert.equal((await mark(notice.id, owner)).status, 404);
  assert.equal((await mark(notice.id, owner, other.id)).status, 404);
  assert.equal((await mark(notice.id, tokenA)).status, 403);
  assert.deepEqual(
    (await Promise.all([mark(notice.id), mark(notice.id)])).map(
      (response) => response.status,
    ),
    [204, 204],
  );
  assert.deepEqual(
    (await list()).map((n) => n.is_read),
    [true, false],
  );
  assert.equal((await assign(ownerId, 3)).status, 200);
  assert.deepEqual(await list(), [invitation]);
  assert.equal((await mark(notice.id)).status, 404);
  assert.equal((await assign(userB, 4)).status, 200);
  const [newNotice] = await list();
  assert.notEqual(newNotice.id, notice.id);
  assert.equal(newNotice.is_read, false);
  assert.equal((await member("removed", 1)).status, 200);
  assert.deepEqual(await list(), []);
  assert.equal((await mark(newNotice.id)).status, 404);
});

test("TASK-02 / AUTH-06 / §5.10 P0 · deadline notices follow the recipient's date, schedule and preferences", async () => {
  const owner = await signup();
  const [home, other] = (await (await api("me", owner)).json()).workspaces;
  const base = "workspaces/" + home.id;
  const inbox = "me/notifications?workspace=" + home.id;
  const change = (path, body, actor = owner, method = "PUT") =>
    api(base + path, actor, method, body);
  const create = async (path, body) => {
    const response = await change(path, body, owner, "POST");
    assert.equal(response.status, 201);
    return (await response.json()).id;
  };
  const project = await create("/projects", {
    name: "Deadline project",
    category: "QA",
    color: "blue",
  });
  const east = "Pacific/Kiritimati";
  const west = "Pacific/Pago_Pago";
  const {
    rows: [{ today, tomorrow }],
  } = await client.query(
    "SELECT (now() AT TIME ZONE $1)::date::text AS today, ((now() AT TIME ZONE $1)::date+1)::text AS tomorrow",
    [east],
  );
  const draft = {
    project_id: project,
    title: "Review deadline",
    due: today,
    priority: "Alta",
  };
  const task = await create("/tasks", draft);
  const future = await create("/tasks", {
    ...draft,
    title: "Future deadline",
    due: tomorrow,
  });
  const oldDue = "2021-02-03";
  const overdue = await create("/tasks", {
    ...draft,
    title: "Overdue task",
    due: oldDue,
  });
  const status = (id, state, version) =>
    change("/tasks/" + id, { status: state, version }, owner, "PATCH");
  const find = async (id, actor = owner) => {
    const response = await api(inbox, actor);
    assert.equal(response.status, 200);
    return (await response.json()).items.find(
      (n) => n.source === "deadline" && n.resource_id === id,
    );
  };
  const mark = (id, actor = owner, workspace = home.id) =>
    api(
      "me/notifications/deadline/" + id + "/read?workspace=" + workspace,
      actor,
      "PUT",
    );
  const profile = async () => await (await api("me", owner)).json();
  const save = async (timezone, options = {}) => {
    const { name, version } = await profile();
    return api("me/profile", owner, "PUT", {
      name,
      version,
      timezone,
      ...options,
    });
  };

  assert.equal((await profile()).task_deadline_notices, true);
  assert.equal((await save(west)).status, 200);
  assert.equal(await find(task), undefined);
  assert.equal((await save(east)).status, 200);
  const first = await find(task);
  assert.deepEqual(
    [first.due, first.kind, first.is_read],
    [today, "due", false],
  );
  assert.equal(await find(future), undefined);
  assert.equal((await find(overdue)).kind, "overdue");
  assert.equal((await status(overdue, "cancelled", 1)).status, 200);
  assert.equal(await find(overdue), undefined);
  assert.equal((await mark(first.id, owner, other.id)).status, 404);
  assert.deepEqual(
    (await Promise.all([mark(first.id), mark(first.id)])).map((r) => r.status),
    [204, 204],
  );
  assert.equal(
    (
      await change("/tasks/" + task + "/details", {
        ...draft,
        title: "Renamed deadline",
        version: 1,
      })
    ).status,
    200,
  );
  assert.deepEqual(
    [(await find(task)).id, (await find(task)).is_read],
    [first.id, true],
  );

  assert.equal(
    (await save(east, { task_deadline_notices: "false" })).status,
    400,
  );
  assert.equal(
    (await save(east, { task_deadline_notices: false })).status,
    200,
  );
  assert.equal(await find(task), undefined);
  assert.equal((await mark(first.id)).status, 404);
  assert.equal((await save(east)).status, 200);
  assert.equal((await profile()).task_deadline_notices, false);
  assert.equal((await save(east, { task_deadline_notices: true })).status, 200);
  assert.equal((await find(task)).is_read, true);

  const newDraft = { ...draft, due: oldDue, version: 2 };
  assert.equal(
    (await change("/tasks/" + task + "/details", newDraft)).status,
    200,
  );
  const revised = await find(task);
  assert.notEqual(revised.id, first.id);
  assert.deepEqual(
    [revised.due, revised.kind, revised.is_read],
    [oldDue, "overdue", false],
  );
  assert.equal((await mark(first.id)).status, 404);
  assert.equal((await mark(revised.id)).status, 204);
  assert.equal((await status(task, "done", 3)).status, 200);
  assert.equal(await find(task), undefined);
  assert.equal((await status(task, "todo", 4)).status, 200);
  assert.equal((await find(task)).is_read, true);

  await client.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [home.id, userB],
  );
  const member = "/projects/" + project + "/members/" + userB;
  assert.equal(
    (await change(member, { role: "member", version: 0 })).status,
    200,
  );
  assert.equal(await find(task, tokenB), undefined);
  assert.equal((await mark(revised.id, tokenB)).status, 404);
  assert.equal(
    (await change("/tasks/" + task + "/share", { version: 5 })).status,
    200,
  );
  assert.equal((await find(task)).id, revised.id);
  assert.equal(
    (
      await change("/projects/" + project + "/assignments/" + task, {
        assignee_id: userB,
        version: 6,
      })
    ).status,
    200,
  );
  const reassigned = await find(task, tokenB);
  assert.notEqual(reassigned.id, revised.id);
  assert.equal(reassigned.is_read, false);
  assert.equal(await find(task), undefined);
  assert.equal((await mark(reassigned.id)).status, 404);
  assert.equal(
    (await change(member, { role: "removed", version: 1 })).status,
    200,
  );
  assert.equal(await find(task, tokenB), undefined);
  assert.equal((await mark(reassigned.id, tokenB)).status, 404);
});

test("AUTH-05 / §5.10 and §5.13 P0 · account notices are private, paged and read across sessions", async () => {
  let actor = await signup();
  const [home] = (await (await api("me", actor)).json()).workspaces;
  await client.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [home.id, userB],
  );
  const subject = (
    await client.query("SELECT user_id FROM sessions WHERE digest=$1", [
      createHash("sha256").update(actor.split("=")[1]).digest("hex"),
    ])
  ).rows[0].user_id;
  const inbox = "me/notifications/security";
  const list = async (token = actor, query = "") => {
    const response = await api(inbox + query, token);
    assert.equal(response.status, 200);
    return response.json();
  };
  const read = (id, token = actor) =>
    api(inbox + "/" + id + "/read", token, "PUT");
  const open = (id, token = actor) => api("me/security?notice=" + id, token);
  const {
    items: [first],
  } = await list();
  assert.deepEqual(Object.keys(first).sort(), [
    "id",
    "is_read",
    "kind",
    "occurred_at",
    "source",
  ]);
  assert.equal(first.source, "security");
  assert.equal(first.kind, "signed_in");
  assert.equal(first.is_read, false);
  assert.equal((await api(inbox, null)).status, 401);
  assert.equal((await api(inbox + "?before=bad", actor)).status, 400);
  assert.equal((await read(first.id, tokenB)).status, 404);
  assert.equal((await open(first.id, tokenB)).status, 404);
  assert.deepEqual(await list(tokenB, "?before=" + first.id), {
    items: [],
    next: null,
  });
  assert.equal(
    (await client.query("SELECT 1 FROM account_events")).rowCount,
    0,
  );
  assert.equal(
    (await client.query("SELECT 1 FROM account_notice_reads")).rowCount,
    0,
  );
  assert.deepEqual(
    (await Promise.all([read(first.id), read(first.id)])).map((r) => r.status),
    [204, 204],
  );

  for (let index = 0; index < 30; index++) {
    const response = await api("auth/local/confirm", actor, "POST");
    assert.equal(response.status, 204);
    actor = response.headers.get("set-cookie").split(";")[0];
  }
  const newest = await list();
  const older = await list(actor, "?before=" + newest.next);
  assert.equal(newest.items.length, 30);
  assert.equal(newest.next, newest.items.at(-1).id);
  assert.deepEqual(older.items, [{ ...first, is_read: true }]);
  const selected = await (await open(first.id)).json();
  assert.equal(selected.selected.kind, first.kind);
  assert.equal(selected.selected.occurred_at, first.occurred_at);
  assert.ok(
    selected.events.every((event) => event.id !== selected.selected.id),
  );

  const disposable = async () => {
    const token = randomBytes(32).toString("hex");
    const {
      rows: [session],
    } = await client.query(
      "INSERT INTO sessions(digest,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour') RETURNING id",
      [createHash("sha256").update(token).digest("hex"), subject],
    );
    return { id: session.id, cookie: "forma_session=" + token };
  };
  const removed = await disposable();
  const signout = await disposable();
  assert.equal(
    (await api("me/sessions/" + removed.id, actor, "DELETE")).status,
    204,
  );
  assert.equal(
    (await api("me/sessions/" + removed.id, actor, "DELETE")).status,
    404,
  );
  assert.equal((await api(inbox, removed.cookie)).status, 401);
  for (let index = 0; index < 2; index++)
    assert.equal(
      (await api("auth/logout", signout.cookie, "POST")).status,
      204,
    );
  assert.equal((await api(inbox, signout.cookie)).status, 401);
  assert.deepEqual(
    (await list()).items.slice(0, 3).map((n) => n.kind),
    ["signed_out", "session_revoked", "signed_in"],
  );
});

test("Logout revokes the server session", async () => {
  assert.equal((await api("auth/logout", tokenA, "POST")).status, 204);
  assert.equal((await api("me", tokenA)).status, 401);
  assert.equal((await api("me", tokenB)).status, 200);
});
