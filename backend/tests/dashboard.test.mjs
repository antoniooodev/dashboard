import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import pg from "pg";
import { HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { purgeRetainedFiles } from "../scripts/storage-retention.mjs";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { startLocalDatabase } from "../scripts/local-database.mjs";
import { archive, officeParts } from "./helpers/synthetic-office.mjs";
import { syntheticPdf } from "./helpers/synthetic-pdf.mjs";

const origin = "http://127.0.0.1:24319";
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
function api(path, token, method = "GET", body, from = origin, key) {
  return fetch(origin + "/api/v1/" + path, {
    method,
    headers: {
      Origin: from,
      "Content-Type": "application/json",
      Cookie: token || "",
      ...(key ? { "Idempotency-Key": key } : {}),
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
  cluster = await startLocalDatabase(directory, 24318);
  client = new pg.Client({ connectionString: cluster.url });
  await client.connect();
  child = spawn(process.execPath, ["dist/main.js"], {
    env: {
      ...process.env,
      DATABASE_URL: cluster.url,
      NODE_ENV: "test",
      DASHBOARD_LOCAL: "1",
      API_PORT: "24319",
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
    port: 24318,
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
    const files = new URL("../migrations/", import.meta.url);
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
  const mode = await api("auth/mode");
  assert.deepEqual(
    {
      csp: mode.headers.get("content-security-policy"),
      corp: mode.headers.get("cross-origin-resource-policy"),
      nosniff: mode.headers.get("x-content-type-options"),
      cache: mode.headers.get("cache-control"),
    },
    {
      csp: "default-src 'none'; frame-ancestors 'none'",
      corp: "same-origin",
      nosniff: "nosniff",
      cache: "private, no-store",
    },
  );
  assert.deepEqual(await mode.json(), {
    local: true,
    canRecoverAccount: false,
  });
  assert.equal((await api("auth/recovery")).status, 404);
  assert.equal(
    (await api("auth/backchannel-logout", null, "POST")).status,
    404,
  );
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
  const waiting = async (token) =>
    (await (await api(base + "/attention", token)).json()).invitations.items;
  // The queue carries the version that the RSVP operation expects.
  assert.equal(
    (await waiting(tokenB)).find((event) => event.id === futureId).version,
    1,
  );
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
  assert.ok(!(await waiting(tokenB)).some((event) => event.id === futureId));
  assert.ok((await inbox(tokenA)).some((event) => event.id === futureId));
  const eventDay = (offset) =>
    new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
  async function scheduleForOverview(title, day) {
    const response = await api(route, tokenA, "POST", {
      ...draft,
      title,
      event_day: day,
    });
    assert.equal(response.status, 201);
    return (await response.json()).id;
  }
  const upcomingId = await scheduleForOverview("A · Upcoming", eventDay(0));
  const outsideId = await scheduleForOverview("Outside the week", eventDay(7));
  const upcoming = async (token, inWorkspace = workspace) =>
    (
      await (await api("workspaces/" + inWorkspace + "/overview", token)).json()
    ).upcomingEvents.map(({ id }) => id);
  assert.ok((await upcoming(tokenA)).includes(upcomingId));
  assert.ok((await upcoming(tokenB)).includes(upcomingId));
  assert.ok(!(await upcoming(tokenA)).includes(outsideId));
  assert.ok(!(await upcoming(tokenA, second)).includes(upcomingId));
  assert.equal(
    (
      await api(route + "/" + upcomingId + "/rsvp", tokenB, "PUT", {
        response: "declined",
        version: 1,
      })
    ).status,
    200,
  );
  assert.ok(!(await upcoming(tokenB)).includes(upcomingId));
  assert.equal(
    (
      await api(route + "/" + upcomingId, tokenA, "PUT", {
        version: 1,
        cancelled: true,
      })
    ).status,
    200,
  );
  assert.ok(!(await upcoming(tokenA)).includes(upcomingId));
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
test("CAL-02 · a project event may invite a subset of its active roster", async () => {
  const root = "workspaces/" + workspace;
  const selected = await signup();
  const selectedId = (
    await client.query("SELECT user_id FROM sessions WHERE digest=$1", [
      createHash("sha256").update(selected.split("=")[1]).digest("hex"),
    ])
  ).rows[0].user_id;
  await client.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [workspace, selectedId],
  );
  const project = await (
    await api(root + "/projects", tokenA, "POST", {
      name: "Selected participants",
      category: "QA",
      color: "blue",
    })
  ).json();
  for (const [version, member] of [userB, selectedId].entries()) {
    assert.equal(
      (
        await api(
          root + "/projects/" + project.id + "/members/" + member,
          tokenA,
          "PUT",
          {
            role: "member",
            version,
          },
        )
      ).status,
      200,
    );
  }
  const rosterPath = "/calendar/projects/" + project.id + "/participants";
  const roster = await (await api(root + rosterPath, tokenA)).json();
  assert.deepEqual(
    new Set(roster.map(({ id }) => id)),
    new Set([userA, userB, selectedId]),
  );
  assert.deepEqual(
    roster.filter(({ organizer }) => organizer).map(({ id }) => id),
    [userA],
  );
  assert.equal((await api(root + rosterPath, tokenB)).status, 403);
  assert.equal(
    (await api("workspaces/" + second + rosterPath, tokenA)).status,
    404,
  );
  const route = root + "/calendar/events";
  const key = randomUUID();
  const create = (participant_ids) =>
    fetch(origin + "/api/v1/" + route, {
      method: "POST",
      headers: {
        Origin: origin,
        Cookie: tokenA,
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body: JSON.stringify({
        project_id: project.id,
        title: "Subset",
        event_day: "2027-03-30",
        participant_ids,
      }),
    });
  assert.equal((await create([randomUUID()])).status, 400);
  assert.equal(
    (await create([selectedId, selectedId.toUpperCase()])).status,
    400,
  );
  const created = await create([selectedId]);
  assert.equal(created.status, 201);
  const { id } = await created.json();
  assert.equal(
    (await (await create([userA, selectedId.toUpperCase()])).json()).id,
    id,
  );
  assert.equal((await create([userB])).status, 409);
  assert.equal((await api(route + "/" + id, selected)).status, 200);
  assert.equal((await api(route + "/" + id, tokenB)).status, 404);
  assert.equal(
    (await (await api(route + "/" + id, tokenA)).json()).can_edit,
    true,
  );
  const rsvp = { response: "accepted", version: 1 };
  assert.equal(
    (await api(route + "/" + id + "/rsvp", selected, "PUT", rsvp)).status,
    200,
  );
  assert.equal(
    (await api(route + "/" + id + "/rsvp", tokenB, "PUT", rsvp)).status,
    404,
  );
  const solo = await api(route, tokenA, "POST", {
    project_id: project.id,
    title: "Solo",
    event_day: "2027-03-31",
    participant_ids: [],
  });
  assert.equal(solo.status, 201);
  const soloPath = route + "/" + (await solo.json()).id;
  assert.equal((await api(soloPath, tokenA)).status, 200);
  assert.equal((await api(soloPath, selected)).status, 404);
  assert.equal(
    (
      await api(route, tokenA, "POST", {
        visibility: "workspace",
        title: "Invalid",
        event_day: "2027-03-31",
        participant_ids: [],
      })
    ).status,
    400,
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
  const olderInvite = await api(base + "/calendar/events", tokenA, "POST", {
    ...draft,
    title: "Older unread invitation",
    project_id: pid,
  });
  assert.equal(olderInvite.status, 201);
  const olderInviteId = (await olderInvite.json()).id;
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
  const unreadInbox = combined + "&status=unread";
  const unreadFirst = await (await api(unreadInbox, tokenB)).json();
  assert.equal(unreadFirst.items.length, 30);
  assert.ok(unreadFirst.items.every((notice) => !notice.is_read));
  const unreadCursor =
    unreadInbox + "&before=" + encodeURIComponent(unreadFirst.next);
  assert.deepEqual(
    (await (await api(unreadCursor, tokenB)).json()).items
      .slice(0, 2)
      .map((notice) => notice.resource_id),
    [pagedId, olderInviteId],
  );
  assert.equal(
    (await api(inboxPath + "/" + pageOne.items[0].id + "/read", tokenB, "PUT"))
      .status,
    200,
  );
  const afterRead = await (await api(unreadInbox, tokenB)).json();
  assert.ok(
    afterRead.items.some((notice) => notice.resource_id === olderInviteId),
  );
  assert.ok(
    afterRead.items.every(
      (notice) => notice.resource_id !== pagedId && !notice.is_read,
    ),
  );
  assert.ok(
    (await (await api(unreadCursor, tokenB)).json()).items.some(
      (notice) => notice.resource_id === olderInviteId,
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
  assert.deepEqual(await (await api(unreadCursor, tokenB)).json(), {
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
test("PROJ-02 / TASK-03/04 · delegation, shared task workflow, private notes, assignments and revocation", async () => {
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
  assert.ok(!(await teamData(tokenA)).tasks.some((task) => task.id === id));
  assert.ok(!(await teamData(tokenB)).tasks.some((task) => task.id === id));
  assert.equal(
    (await write(path + "/share", tokenA, { version: 1 })).status,
    200,
  );
  assert.deepEqual(
    (await teamData(tokenB)).tasks.find((task) => task.id === id),
    {
      id,
      title: "Shared delivery",
      version: 2,
      assignee_id: userA,
      status: "todo",
      priority: "Alta",
    },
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
  for (const status of ["cancelled", "done"]) {
    const task = (await teamData(tokenA)).tasks.find(
      ({ id }) => id === authored.id,
    );
    const changed = await api(handoff, tokenB, "PATCH", {
      status,
      version: task.version,
    });
    assert.equal(changed.status, 200);
    const actual = (await teamData(tokenA)).tasks.find(
      ({ id }) => id === authored.id,
    );
    assert.equal(actual.status, status);
    assert.equal(actual.priority, "Media");
  }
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
    port: 24318,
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
    assert.deepEqual((await teamData(tokenA)).tasks, []);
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
test("TASK-01/04 · explicit task sharing on creation preserves live project authority", async () => {
  const lead = await signup();
  let creator = await signup();
  const peer = await signup();
  const [home, other] = (await (await api("me", lead)).json()).workspaces;
  const base = "workspaces/" + home.id;
  const taskPath = base + "/tasks";
  const digest = (token) =>
    createHash("sha256").update(token.split("=")[1]).digest("hex");
  const userId = async (token) =>
    (
      await client.query("SELECT user_id FROM sessions WHERE digest=$1", [
        digest(token),
      ])
    ).rows[0].user_id;
  const creatorId = await userId(creator);
  const peerId = await userId(peer);
  await client.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2),($1,$3)",
    [home.id, creatorId, peerId],
  );
  const projectBody = {
    name: "Project sharing QA",
    category: "QA",
    color: "blue",
  };
  const createProject = async (target) => {
    const response = await api(
      "workspaces/" + target + "/projects",
      lead,
      "POST",
      projectBody,
    );
    assert.equal(response.status, 201);
    return (await response.json()).id;
  };
  const project = await createProject(home.id);
  const foreignProject = await createProject(other.id);
  const projectPath = base + "/projects/" + project;
  const draft = {
    title: "Share during creation",
    project_id: project,
    due: "2027-02-06",
    priority: "Media",
  };
  const create = (token, fields, key = randomUUID()) =>
    fetch(origin + "/api/v1/" + taskPath, {
      method: "POST",
      headers: {
        Origin: origin,
        Cookie: token,
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body: JSON.stringify({ ...draft, ...fields }),
    });
  const privateKey = randomUUID();
  const privateResponse = await create(creator, {}, privateKey);
  assert.equal(privateResponse.status, 201);
  const privateTask = await privateResponse.json();
  const privateRetry = await create(
    creator,
    { share_with_project: false },
    privateKey,
  );
  assert.equal(privateRetry.status, 201);
  assert.deepEqual(await privateRetry.json(), privateTask);
  assert.equal(
    (await api(taskPath + "/" + privateTask.id + "/details", lead)).status,
    404,
  );
  assert.equal(
    (await create(creator, { share_with_project: "true" })).status,
    400,
  );
  assert.equal(
    (
      await create(lead, {
        project_id: foreignProject,
        share_with_project: true,
      })
    ).status,
    404,
  );

  const sharedDraft = { share_with_project: true };
  const sharedKey = randomUUID();
  assert.equal((await create(creator, sharedDraft, sharedKey)).status, 403);
  const setMember = (id, role, version) =>
    api(projectPath + "/members/" + id, lead, "PUT", { role, version });
  assert.equal((await setMember(creatorId, "member", 0)).status, 200);
  assert.equal((await setMember(peerId, "member", 1)).status, 200);

  const config = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const owner = new pg.Client({
    host: "127.0.0.1",
    port: 24318,
    user: "local_owner",
    database: "postgres",
    password: config.admin,
  });
  await owner.connect();
  try {
    await owner.query(
      "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE digest=$1",
      [digest(creator)],
    );
    assert.equal((await create(creator, sharedDraft, sharedKey)).status, 428);
    assert.equal(
      (
        await owner.query(
          "SELECT FROM tasks WHERE workspace_id=$1 AND project_id=$2",
          [home.id, project],
        )
      ).rowCount,
      1,
    );
    assert.equal(
      (
        await owner.query(
          "SELECT FROM create_requests WHERE workspace_id=$1 AND request_id=$2",
          [home.id, sharedKey],
        )
      ).rowCount,
      0,
    );
    const confirmation = await api("auth/local/confirm", creator, "POST");
    assert.equal(confirmation.status, 204);
    creator = confirmation.headers.get("set-cookie").split(";")[0];
    const attempts = await Promise.all([
      create(creator, sharedDraft, sharedKey),
      create(creator, sharedDraft, sharedKey),
    ]);
    assert.deepEqual(
      attempts.map(({ status }) => status),
      [201, 201],
    );
    const [task, retried] = await Promise.all(
      attempts.map((response) => response.json()),
    );
    assert.deepEqual(task, retried);
    assert.notEqual(task.id, privateTask.id);
    const resource = taskPath + "/" + task.id;
    const details = await (await api(resource + "/details", lead)).json();
    assert.equal(details.shared, true);
    assert.equal(details.version, 2);
    assert.equal((await api(resource + "/details", peer)).status, 404);
    assert.equal((await create(creator, {}, sharedKey)).status, 409);
    const events = await owner.query(
      "SELECT version,actor_id,previous_assignee,assignee_id FROM assignment_events WHERE workspace_id=$1 AND task_id=$2",
      [home.id, task.id],
    );
    assert.deepEqual(events.rows, [
      {
        version: 2,
        actor_id: creatorId,
        previous_assignee: null,
        assignee_id: creatorId,
      },
    ]);
    assert.equal(
      (
        await api(resource + "/notes", creator, "PUT", {
          text: "Creator's private notes",
          version: 0,
        })
      ).status,
      200,
    );
    assert.deepEqual(await (await api(resource + "/notes", lead)).json(), {
      text: "",
      version: 0,
    });
    assert.equal(
      (
        await api(projectPath + "/assignments/" + task.id, lead, "PUT", {
          assignee_id: peerId,
          version: 2,
        })
      ).status,
      200,
    );
    assert.deepEqual(await (await api(resource + "/notes", peer)).json(), {
      text: "",
      version: 0,
    });
    assert.equal((await create(creator, sharedDraft, sharedKey)).status, 404);
    assert.equal((await setMember(creatorId, "removed", 2)).status, 200);
    assert.equal((await create(creator, sharedDraft, sharedKey)).status, 403);
    await owner.query(
      "DELETE FROM workspace_modules WHERE workspace_id=$1 AND module='tasks'",
      [home.id],
    );
    assert.equal((await create(lead, sharedDraft)).status, 403);
  } finally {
    await owner.end();
  }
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
  assert.equal(current.canManageCredentials, false);
  assert.equal(current.canChangeRecoveryEmail, undefined);
  assert.equal(
    (await api("me/security/actions/password", tokenA, "POST")).status,
    404,
  );
  assert.equal(
    (await api("me/security/actions/recovery-email", tokenA, "POST")).status,
    404,
  );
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

test("§5.13 · personal security activity returns only the account's recent counts", async () => {
  const [first, second] = await Promise.all([signup(), signup()]);
  const [a, b] = await Promise.all(
    [first, second].map(
      async (token) => (await (await api("me", token)).json()).account_id,
    ),
  );
  await client.query("BEGIN");
  try {
    await client.query("SELECT set_config('app.user_id',$1,true)", [a]);
    await client.query(
      `INSERT INTO account_events(user_id,kind,occurred_at) VALUES
        ($1,'session_revoked',now()-interval '29 days'),
        ($1,'session_revoked',now()-interval '31 days'),
        ($1,'signed_in',now()+interval '1 hour')`,
      [a],
    );
    await client.query("SELECT set_config('app.user_id',$1,true)", [b]);
    await client.query(
      "INSERT INTO account_events(user_id,kind,occurred_at) VALUES($1,'signed_out',now()-interval '1 minute')",
      [b],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
  const path = "me/security/activity";
  assert.equal((await api(path)).status, 401);
  const response = await api(path + "?account=" + b, first);
  assert.equal(response.status, 200);
  const { starts_at, ends_at, ...counts } = await response.json();
  assert.equal(
    Date.parse(ends_at) - Date.parse(starts_at),
    720 * 60 * 60 * 1000,
  );
  assert.deepEqual(counts, { signed_in: 1, signed_out: 0, session_revoked: 1 });
  const other = await (await api(path, second)).json();
  assert.equal(other.signed_in, 1);
  assert.equal(other.signed_out, 1);
  assert.equal(other.session_revoked, 0);
});

test("AUTH-05 and AUTH-08 · bulk session revocation requires fresh authentication and preserves one current session", async () => {
  const token = await signup();
  const tokenDigest = (cookie) =>
    createHash("sha256").update(cookie.split("=")[1]).digest("hex");
  const {
    rows: [{ user_id: account }],
  } = await client.query("SELECT user_id FROM sessions WHERE digest=$1", [
    tokenDigest(token),
  ]);
  const seedSession = async () => {
    const cookie = "forma_session=" + randomBytes(32).toString("hex");
    await client.query(
      `INSERT INTO sessions(user_id,digest,expires_at,authenticated_at)
       VALUES($1,$2,now()+interval '1 hour',now())`,
      [account, tokenDigest(cookie)],
    );
    return cookie;
  };
  const peer = await seedSession();
  const other = await seedSession();
  const idle = await seedSession();
  const revoke = (cookie, from = origin) =>
    api("me/sessions/revoke-others", cookie, "POST", undefined, from);
  const config = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const owner = new pg.Client({
    host: "127.0.0.1",
    port: 24318,
    user: "local_owner",
    database: "postgres",
    password: config.admin,
  });
  await owner.connect();
  try {
    await owner.query(
      "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE digest=$1",
      [tokenDigest(token)],
    );
    await owner.query(
      "UPDATE sessions SET last_active_at=now()-interval '31 minutes' WHERE digest=$1",
      [tokenDigest(idle)],
    );
    assert.equal((await revoke(null)).status, 401);
    assert.equal(
      (await revoke(token, "https://unrelated.example.invalid")).status,
      403,
    );
    assert.equal((await revoke(token)).status, 428);
    assert.equal((await api("me", peer)).status, 200);
    assert.equal((await api("me", other)).status, 200);
    await owner.query(
      "UPDATE sessions SET authenticated_at=now() WHERE digest=$1",
      [tokenDigest(token)],
    );
  } finally {
    await owner.end();
  }
  const results = await Promise.all([revoke(token), revoke(peer)]);
  assert.deepEqual(results.map(({ status }) => status).sort(), [200, 401]);
  const winner = results.findIndex(({ status }) => status === 200);
  assert.deepEqual(await results[winner].json(), { revoked: 2 });
  const remaining = winner === 0 ? token : peer;
  assert.equal((await api("me", winner === 0 ? peer : token)).status, 401);
  assert.equal((await api("me", other)).status, 401);
  assert.equal((await api("me", idle)).status, 401);
  assert.equal((await api("me", tokenB)).status, 200);
  assert.deepEqual(await (await revoke(remaining)).json(), { revoked: 0 });
  const security = await (await api("me/security", remaining)).json();
  assert.equal(security.sessions.length, 1);
  assert.equal(security.sessions[0].current, true);
  assert.equal(
    security.events.filter((event) => event.kind === "session_revoked").length,
    1,
  );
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
    port: 24318,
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
    port: 24318,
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
    assert.deepEqual(
      (await (await api(base + "/overview", tokenA)).json()).upcomingEvents,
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
test("NOTE-01/03/04/05 · personal pages, search and revisions respect owner and workspace scope", async () => {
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
  const childPage = await child.json();
  assert.equal(childPage.parent_id, page.id);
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
  const queryIds = async (path, token) => {
    const response = await api(path, token);
    assert.equal(response.status, 200);
    return (await response.json()).map((note) => note.id);
  };
  assert.deepEqual(await queryIds(route + "?q=original", tokenA), [
    childPage.id,
  ]);
  const archivedQuery = "?q=ORIGINAL&archived=true";
  assert.deepEqual(await queryIds(route + archivedQuery, tokenA), [page.id]);
  assert.deepEqual(await queryIds(route + archivedQuery, tokenB), []);
  assert.deepEqual(
    await queryIds("workspaces/" + second + "/notes" + archivedQuery, tokenA),
    [],
  );
  assert.deepEqual(await queryIds(route + "?archived=true", tokenA), [page.id]);
  assert.equal(
    (await api(route + "?q=original&archived=invalid", tokenA)).status,
    400,
  );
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
test("NOTE-01 / AC-03/05 · note moves preserve subtrees and reject cycles, stale writes and foreign pages", async () => {
  const owner = await signup();
  const [local, other] = (await (await api("me", owner)).json()).workspaces.map(
    ({ id }) => id,
  );
  const base = `workspaces/${local}/notes`;
  await client.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [local, userB],
  );
  async function create(title, parent_id = null, from = base, token = owner) {
    const response = await api(from, token, "POST", {
      title,
      content: title,
      parent_id,
    });
    assert.equal(response.status, 201);
    return response.json();
  }
  const parent = await create("Starting page");
  const child = await create("Child page", parent.id);
  const descendant = await create("Grandchild page", child.id);
  const destination = await create("New location");
  const archived = await create("Archived destination");
  const peer = await create("Peer destination", null, base, tokenB);
  const foreign = await create(
    "Other workspace destination",
    null,
    `workspaces/${other}/notes`,
  );
  const move = (page, parent_id, version = 1, token = owner) =>
    api(base + "/" + page.id + "/parent", token, "PUT", { parent_id, version });
  const detail = async (page, token = owner) =>
    (await api(base + "/" + page.id, token)).json();
  assert.equal((await move(parent, undefined)).status, 400);
  assert.equal((await move(parent, destination.id, 0)).status, 400);
  assert.equal((await move(parent, parent.id)).status, 409);
  assert.equal((await move(parent, descendant.id)).status, 409);
  assert.equal((await move(parent, peer.id)).status, 404);
  assert.equal((await move(parent, foreign.id)).status, 404);
  assert.equal(
    (
      await api(base + "/" + archived.id, owner, "PUT", {
        title: archived.title,
        content: archived.content,
        archived: true,
        version: archived.version,
      })
    ).status,
    200,
  );
  assert.equal((await move(parent, archived.id)).status, 404);
  assert.equal((await move(archived, destination.id, 2)).status, 409);
  assert.equal(
    (
      await api(base + "/" + parent.id + "/sharing", owner, "PUT", {
        scope: "workspace",
        revision: 0,
      })
    ).status,
    200,
  );
  assert.equal((await move(parent, peer.id, 1, tokenB)).status, 404);
  const first = await move(parent, destination.id);
  assert.equal(first.status, 200);
  const moved = await first.json();
  assert.equal(moved.parent_id, destination.id);
  assert.equal(moved.version, 2);
  assert.equal(moved.content, parent.content);
  assert.equal((await move(parent, destination.id)).status, 200);
  assert.equal((await move(parent, null)).status, 409);
  assert.equal((await detail(child)).parent_id, parent.id);
  assert.equal((await detail(descendant)).parent_id, child.id);
  const shared = await detail(parent, tokenB);
  assert.equal(shared.title, parent.title);
  assert.equal(shared.parent_id, null);
  for (const privatePage of [destination, child, descendant])
    assert.equal((await api(base + "/" + privatePage.id, tokenB)).status, 404);
  const history = await (
    await api(base + "/" + parent.id + "/versions", owner)
  ).json();
  assert.deepEqual(
    history.map(({ version }) => version),
    [2, 1],
  );
  const detached = await move(parent, null, 2);
  assert.equal(detached.status, 200);
  assert.equal((await detached.json()).parent_id, null);

  const left = await create("Left page");
  const right = await create("Right page");
  const race = await Promise.all([move(left, right.id), move(right, left.id)]);
  assert.deepEqual(race.map(({ status }) => status).sort(), [200, 409]);
  const links = await Promise.all([detail(left), detail(right)]);
  assert.equal(links.filter(({ parent_id }) => parent_id !== null).length, 1);
});

test("NOTE-03/06 · grants, scoped reads, comments and immediate revocation", async () => {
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
  const comments = path + "/comments";
  const mentions = comments + "/mention-options?q=";
  const notation = "me/notifications?workspace=" + wid + "&source=notes";
  const candidateName = (
    await client.query("SELECT name FROM identities WHERE id=$1", [userB])
  ).rows[0].name;
  const candidateQuery = mentions + encodeURIComponent(candidateName);
  const post = (actor, text, key = randomUUID()) =>
    api(comments, actor, "POST", { body: text }, origin, key);
  const share = (scope, revision, extra = {}) =>
    api(path + "/sharing", owner, "PUT", { scope, revision, ...extra });
  assert.equal((await share("named", 0, { readers: [userB] })).status, 400);
  await client.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [wid, userB],
  );
  assert.equal((await api(path, tokenB)).status, 404);
  assert.equal((await api(comments, tokenB)).status, 404);
  assert.equal((await api(candidateQuery, tokenB)).status, 404);
  assert.deepEqual((await (await api(candidateQuery, owner)).json()).items, []);
  assert.equal((await post(tokenB, "Private comment")).status, 404);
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
  const key = randomUUID();
  const message = "Synthetic reader comment";
  const published = await post(tokenB, message, key);
  assert.equal(published.status, 201);
  const receipt = await published.json();
  assert.deepEqual(await (await post(tokenB, message, key)).json(), receipt);
  assert.equal((await post(tokenB, "Changed comment", key)).status, 409);
  const listed = await (await api(comments, owner)).json();
  assert.deepEqual(
    listed.items.map(({ id, body }) => [id, body]),
    [[receipt.id, message]],
  );
  assert.deepEqual(
    (await (await api(comments + "?before=" + receipt.id, tokenB)).json())
      .items,
    [],
  );
  assert.ok(
    (await (await api(candidateQuery, owner)).json()).items.some(
      ({ id }) => id === userB,
    ),
  );
  const withMention = {
    body: "Synthetic comment with a mention",
    mentions: [userB],
  };
  const mentionKey = randomUUID();
  assert.equal(
    (
      await api(
        comments,
        owner,
        "POST",
        { ...withMention, mentions: [userB, userA] },
        origin,
        mentionKey,
      )
    ).status,
    422,
  );
  assert.equal(
    (await api(comments, owner, "POST", withMention, origin, mentionKey))
      .status,
    201,
  );
  assert.equal(
    (await api(comments, owner, "POST", withMention, origin, mentionKey))
      .status,
    201,
  );
  assert.equal(
    (
      await api(
        comments,
        owner,
        "POST",
        { body: withMention.body },
        origin,
        mentionKey,
      )
    ).status,
    409,
  );
  const mentionItems = (await (await api(notation, tokenB)).json()).items;
  assert.equal(mentionItems.length, 1);
  const [mention] = mentionItems;
  assert.deepEqual(
    [mention.resource_id, mention.title, mention.kind, mention.is_read],
    [page.id, page.title, "note_mention", false],
  );
  const acknowledge =
    "me/notifications/notes/" + mention.id + "/read?workspace=" + wid;
  assert.deepEqual((await (await api(notation, owner)).json()).items, []);
  assert.equal((await api(acknowledge, owner, "PUT")).status, 404);
  assert.equal((await api(acknowledge, tokenB, "PUT")).status, 204);
  assert.equal((await api(acknowledge, tokenB, "PUT")).status, 204);
  assert.deepEqual(
    (await (await api(notation + "&status=unread", tokenB)).json()).items,
    [],
  );
  assert.equal((await api(comments, tokenA)).status, 403);
  const ownerWorkspaces = (await (await api("me", owner)).json()).workspaces;
  assert.equal(
    (await api(comments.replace(wid, ownerWorkspaces[1].id), owner)).status,
    404,
  );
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
  assert.equal((await api(acknowledge, tokenB, "PUT")).status, 404);
  assert.deepEqual((await (await api(notation, tokenB)).json()).items, []);
  assert.equal((await api(comments, tokenB)).status, 404);
  assert.equal((await post(tokenB, message, key)).status, 404);
  assert.equal((await api(path + "/export", tokenB)).status, 404);
  assert.deepEqual(await (await api(base, tokenB)).json(), []);
  assert.deepEqual(
    await (await api(base + "?q=manual&archived=false", tokenB)).json(),
    [],
  );
});
test("ADM-04 / AUTH-08 / NOTE-03 · authorized workspace team updates control live note audiences", async () => {
  const owner = await signup();
  const [wid, anotherWorkspace] = (
    await (await api("me", owner)).json()
  ).workspaces.map(({ id }) => id);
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
    port: 24318,
    user: "local_owner",
    password: config.admin,
    database: "postgres",
  });
  await admin.connect();
  try {
    const ownerDigest = createHash("sha256")
      .update(owner.split("=")[1])
      .digest("hex");
    const uid = (
      await client.query("SELECT user_id FROM sessions WHERE digest=$1", [
        ownerDigest,
      ])
    ).rows[0].user_id;
    await client.query(
      "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
      [wid, userB],
    );
    const team = randomUUID();
    const teamsPath = "workspaces/" + wid + "/teams";
    const teamPath = teamsPath + "/" + team;
    const roster = (members, revision, token = owner) =>
      api(teamPath, token, "PUT", { name: "Editorial", members, revision });
    assert.equal((await roster([uid], 0, tokenB)).status, 403);
    assert.equal(
      (await (await api("workspaces/" + wid + "/overview", owner)).json())
        .canManageWorkspaceTeams,
      true,
    );
    assert.equal(
      (await (await api("workspaces/" + wid + "/overview", tokenB)).json())
        .canManageWorkspaceTeams,
      false,
    );
    assert.equal(
      (await api("workspaces/" + anotherWorkspace + "/teams", tokenB)).status,
      403,
    );
    await admin.query(
      "UPDATE sessions SET membership_mfa=false WHERE digest=$1",
      [ownerDigest],
    );
    assert.equal((await roster([uid], 0)).status, 428);
    await admin.query(
      "UPDATE sessions SET membership_mfa=true, authenticated_at=now()-interval '11 minutes' WHERE digest=$1",
      [ownerDigest],
    );
    assert.equal((await roster([uid], 0)).status, 428);
    await admin.query(
      "UPDATE sessions SET authenticated_at=now() WHERE digest=$1",
      [ownerDigest],
    );
    assert.equal((await roster([userA], 0)).status, 400);
    await assert.rejects(
      client.query(
        "INSERT INTO workspace_teams(workspace_id,id,name) VALUES($1,$2,'Unprotected')",
        [wid, team],
      ),
      { code: "42501" },
    );
    assert.equal((await roster([uid], 0)).status, 200);
    assert.equal((await roster([uid], 0)).status, 200);
    assert.equal((await roster([uid, userB], 0)).status, 409);
    const options = await (await api(path + "/sharing", owner)).json();
    assert.ok(options.teams.some((t) => t.id === team));
    const concurrentPath = teamsPath + "/" + randomUUID();
    const competing = await Promise.all(
      ["Research", "Editorial support"].map((name) =>
        api(concurrentPath, owner, "PUT", { name, members: [], revision: 0 }),
      ),
    );
    assert.deepEqual(competing.map((res) => res.status).sort(), [200, 409]);
    const savedTeam = await competing.find((res) => res.ok).json();
    assert.equal(
      (
        await api(concurrentPath, owner, "PUT", {
          ...savedTeam,
          members: [uid],
        })
      ).status,
      403,
    );
    const project = options.projects[0].id;
    const candidateName = (
      await client.query("SELECT name FROM identities WHERE id=$1", [userB])
    ).rows[0].name;
    const mentions =
      path + "/comments/mention-options?q=" + encodeURIComponent(candidateName);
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
      assert.deepEqual((await (await api(mentions, owner)).json()).items, []);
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
      assert.ok(
        (await (await api(mentions, owner)).json()).items.some(
          ({ id }) => id === userB,
        ),
      );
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
      assert.deepEqual((await (await api(mentions, owner)).json()).items, []);
    }
    assert.deepEqual(
      (
        await admin.query(
          "SELECT revision,actor_id FROM workspace_team_events WHERE workspace_id=$1 AND team_id=$2 ORDER BY revision",
          [wid, team],
        )
      ).rows,
      [1, 2, 3].map((revision) => ({ revision, actor_id: uid })),
    );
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
    await admin.query(
      "UPDATE sessions SET authenticated_at=now() WHERE digest=$1",
      [ownerDigest],
    );
    await admin.query(
      "DELETE FROM workspace_team_managers WHERE workspace_id=$1 AND user_id=$2",
      [wid, uid],
    );
    assert.equal((await roster([uid, userB], 3)).status, 403);
    assert.equal((await (await api(teamsPath, owner)).json()).canManage, false);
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
    port: 24318,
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
    assert.equal(
      (await api(path + "/purge?revision=2", token, "DELETE")).status,
      409,
    );
    const tokenDigest = createHash("sha256")
      .update(token.split("=")[1])
      .digest("hex");
    await admin.query(
      "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE digest=$1",
      [tokenDigest],
    );
    assert.equal(
      (await api(path + "/purge?revision=1", token, "DELETE")).status,
      428,
    );
    await admin.query(
      "UPDATE sessions SET authenticated_at=now() WHERE digest=$1",
      [tokenDigest],
    );
    assert.equal(
      (await api(path + "/purge?revision=1", token, "DELETE")).status,
      200,
    );
    assert.equal(
      (await api(path + "/purge?revision=1", token, "DELETE")).status,
      200,
    );
    assert.deepEqual(
      (
        await admin.query(
          `SELECT e.source,e.bytes_removed,e.actor_id=s.user_id AS actor_matches
       FROM storage_file_purge_events e JOIN sessions s ON s.digest=$3
       WHERE e.workspace_id=$1 AND e.file_id=$2`,
          [wid, path.split("/").pop(), tokenDigest],
        )
      ).rows,
      [
        {
          source: "notes",
          bytes_removed: Buffer.from(payload.data, "base64").length,
          actor_matches: true,
        },
      ],
    );
    await assert.rejects(
      client.query("DELETE FROM storage_file_purge_events"),
      { code: "42501" },
    );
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
test(
  "FILE-01/03/07 · PDF uploads, replacements and indexing preserve attachment access",
  { skip: !process.env.S3_ENDPOINT },
  async () => {
    const owner = await signup();
    const [home, other] = (await (await api("me", owner)).json()).workspaces;
    const root = "workspaces/" + home.id;
    const create = async (path, body) => {
      const response = await api(root + path, owner, "POST", body);
      assert.equal(response.status, 201);
      return (await response.json()).id;
    };
    const page =
      "/notes/" +
      (await create("/notes", {
        title: "PDF reference",
        content: "Synthetic attachments",
      }));
    const project = await create("/projects", {
      name: "PDF references",
      category: "QA",
      color: "blue",
    });
    const task =
      "/tasks/" +
      (await create("/tasks", {
        project_id: project,
        title: "Attach a PDF",
        due: "2027-03-28",
        priority: "Media",
      }));
    const folder = root + "/storage/folders/" + randomUUID();
    assert.equal(
      (
        await api(folder, owner, "PUT", {
          name: "PDF references",
          scope: "personal",
          access_mode: "read",
          revision: 0,
        })
      ).status,
      200,
    );
    await client.query(
      "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
      [home.id, userB],
    );

    const pdf = syntheticPdf();
    const revision = syntheticPdf("Replacement PDF");
    const payload = (bytes) => ({
      filename: "reference.PDF",
      data: bytes.toString("base64"),
    });
    const download = async (path, actor, bytes) => {
      const response = await api(path, actor);
      assert.equal(response.status, 200);
      assert.match(
        response.headers.get("content-type"),
        /^application\/pdf(?:;|$)/,
      );
      assert.match(
        response.headers.get("content-disposition"),
        /^attachment; filename=(?:"reference\.PDF"|reference\.PDF)$/,
      );
      assert.equal(response.headers.get("x-content-type-options"), "nosniff");
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
    };
    const noteFile = root + page + "/attachments/" + randomUUID();
    const taskFile = root + task + "/attachments/" + randomUUID();
    const libraryFile = folder + "/files/" + randomUUID();
    for (const path of [noteFile, taskFile, libraryFile]) {
      assert.equal(
        (await api(path, owner, "PUT", payload(pdf.subarray(0, -6)))).status,
        400,
      );
      assert.equal((await api(path, owner)).status, 404);
      assert.equal((await api(path, owner, "PUT", payload(pdf))).status, 200);
      await download(path, owner, pdf);
      assert.equal((await api(path, tokenB)).status, 404);
      assert.equal((await api(path, tokenA)).status, 403);
      assert.equal(
        (await api(path.replace(home.id, other.id), owner)).status,
        404,
      );
    }

    const search = async (term, actor = owner, wid = home.id) => {
      const result = await api(
        "workspaces/" + wid + "/storage/search?q=" + encodeURIComponent(term),
        actor,
      );
      assert.equal(result.status, 200);
      return (await result.json()).files.map(({ id }) => id);
    };
    const libraryId = libraryFile.split("/").pop();
    assert.deepEqual(await search("Synthetic"), [libraryId]);
    assert.deepEqual(await search("Synthetic", tokenB), []);
    assert.deepEqual(await search("Synthetic", owner, other.id), []);
    assert.equal(
      (
        await api(root + page + "/sharing", owner, "PUT", {
          scope: "workspace",
          revision: 0,
        })
      ).status,
      200,
    );
    assert.equal((await api(root + page, tokenB)).status, 200);
    assert.equal((await api(noteFile, tokenB)).status, 404);
    assert.equal(
      (
        await api(noteFile + "/sharing", owner, "PUT", {
          shared: true,
          revision: 0,
        })
      ).status,
      200,
    );
    await download(noteFile, tokenB, pdf);

    const edit = { ...payload(revision), revision: 1, upload_id: randomUUID() };
    for (let attempt = 0; attempt < 2; attempt++)
      assert.equal(
        (await api(libraryFile + "/content", owner, "PATCH", edit)).status,
        200,
      );
    await download(libraryFile, owner, revision);
    assert.deepEqual(await search("Synthetic"), []);
    assert.deepEqual(await search("Replacement"), [libraryId]);
    const classify = (classification, revision) =>
      api(folder, owner, "PUT", {
        name: "PDF references",
        scope: "personal",
        access_mode: "read",
        classification,
        revision,
      });
    assert.equal((await classify("restricted", 1)).status, 200);
    assert.deepEqual(await search("Replacement"), []);
    assert.equal(
      (await api(libraryFile + "/search-index", owner, "PUT")).status,
      403,
    );
    assert.equal((await classify("confidential", 2)).status, 200);
    assert.deepEqual(
      await (await api(libraryFile + "/search-index", owner, "PUT")).json(),
      { indexed: true },
    );
    assert.deepEqual(await search("Replacement"), [libraryId]);

    // Office documents are found by their words, and only when they are whole.
    for (const kind of ["docx", "xlsx", "pptx"]) {
      const id = randomUUID();
      const put = (bytes) =>
        api(`${folder}/files/${id}`, owner, "PUT", {
          filename: "plan." + kind,
          data: bytes.toString("base64"),
        });
      const word = "Quokka" + kind;
      assert.equal((await put(Buffer.from("PK\x03\x04"))).status, 400);
      assert.equal(
        (await put(archive(officeParts[kind](word)))).status,
        200,
        kind,
      );
      assert.deepEqual(await search(word), [id]);
    }
  },
);

test("FILE-01–07 · folders enforce scope, recover versions, index text and share quota", async () => {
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
  const search = async (actor, scope, workspace = first.id, q = "Guide") => {
    const params = new URLSearchParams({ q });
    if (scope) params.set("scope", scope);
    const response = await api(
      "workspaces/" + workspace + "/storage/search?" + params,
      actor,
    );
    assert.equal(response.status, 200);
    return response.json();
  };
  const usagePath = "workspaces/" + first.id + "/storage/usage";
  const globalSearch = async (actor, workspace, q) => {
    const response = await api(
      "workspaces/" +
        workspace +
        "/search?" +
        new URLSearchParams({ type: "files", q }),
      actor,
    );
    assert.equal(response.status, 200);
    return (await response.json()).items.map(({ id }) => id);
  };
  const fid = randomUUID(),
    file = files + "/" + fid;
  const payload = (t) => ({
    filename: "guide.txt",
    data: Buffer.from(t).toString("base64"),
  });
  const original = "Original bytes";
  const revised = "Revised draft";
  assert.equal((await api(file, token, "PUT", payload(original))).status, 200);
  assert.equal(await (await api(file, token)).text(), original);
  assert.equal((await search(token, "personal")).files[0].id, fid);
  assert.equal(
    (await search(token, "personal", first.id, original)).files[0].id,
    fid,
  );
  assert.deepEqual(await globalSearch(token, first.id, original), [fid]);
  assert.deepEqual(await globalSearch(tokenB, first.id, original), []);
  assert.deepEqual(await globalSearch(token, second.id, original), []);
  const credentials = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const owner = new pg.Client({
    host: "127.0.0.1",
    port: 24318,
    database: "postgres",
    user: "local_owner",
    password: credentials.admin,
  });
  await owner.connect();
  try {
    await owner.query(
      "UPDATE note_attachments SET search_document=NULL WHERE workspace_id=$1 AND id=$2",
      [first.id, fid],
    );
  } finally {
    await owner.end();
  }
  assert.deepEqual(await globalSearch(token, first.id, original), []);
  for (let attempt = 0; attempt < 2; attempt++)
    assert.deepEqual(
      await (await api(file + "/search-index", token, "PUT")).json(),
      { indexed: true },
    );
  assert.deepEqual(await globalSearch(token, first.id, original), [fid]);
  assert.deepEqual((await search(tokenB, "personal")).files, []);
  assert.deepEqual((await search(token, "personal", second.id)).files, []);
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
  assert.deepEqual(await globalSearch(tokenB, first.id, original), [fid]);
  assert.equal((await api(file + "/search-index", tokenB, "PUT")).status, 404);
  assert.equal((await search(tokenB)).files[0].id, fid);
  assert.equal((await search(tokenB, "workspace")).files[0].id, fid);
  assert.deepEqual((await search(tokenB, "personal")).files, []);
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
  assert.equal(
    (
      await api(
        "workspaces/" + first.id + "/storage/search?q=Guide&scope=unknown",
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
  assert.equal((await api(file + "/versions", tokenB)).status, 404);
  assert.equal((await save("workspace", "edit", 2)).status, 200);
  for (let i = 0; i < 2; i++)
    assert.equal(
      (await api(file + "/content", tokenB, "PATCH", edit)).status,
      200,
    );
  assert.equal(await (await api(file, token)).text(), revised);
  assert.deepEqual(await globalSearch(token, first.id, original), []);
  assert.deepEqual(await globalSearch(tokenB, first.id, revised), [fid]);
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
  const versions = file + "/versions";
  const archived = versions + "/" + edit.upload_id;
  const history = await (await api(versions, tokenB)).json();
  assert.deepEqual(
    history.items.map(({ id, version_number }) => [id, version_number]),
    [[edit.upload_id, 1]],
  );
  assert.equal(history.next, null);
  assert.deepEqual(
    (await (await api(versions + "?before=1", token)).json()).items,
    [],
  );
  assert.equal((await api(versions + "?before=0", token)).status, 400);
  assert.equal(await (await api(archived, tokenB)).text(), original);
  assert.equal((await api(old, token)).status, 404);
  assert.equal((await api(old + "/restore", token, "POST")).status, 201);
  assert.equal(await (await api(old, token)).text(), original);
  assert.equal((await api(archived, token)).status, 404);
  assert.deepEqual(await globalSearch(token, first.id, original), [
    edit.upload_id,
  ]);
  const project = (await (await api(root, token)).json()).projects[0].id;
  assert.equal((await save("project", "read", 3, project)).status, 200);
  assert.equal((await api(file, tokenB)).status, 404);
  assert.equal((await api(file, token)).status, 200);
  assert.deepEqual((await (await api(root, tokenB)).json()).folders, []);
  assert.deepEqual((await search(tokenB)).files, []);
  assert.deepEqual((await search(tokenB, "project")).files, []);
  assert.ok(
    (await search(token, "project")).files.some(({ id }) => id === fid),
  );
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
  const [retained] = (await (await api(versions, token)).json()).items;
  assert.equal(retained.version_number, 2);
  assert.equal((await api(versions, tokenB)).status, 404);
  assert.equal((await api(versions + "/" + retained.id, tokenB)).status, 404);
  const prior = await (await api(versions + "/" + retained.id, token)).text();
  assert.equal(prior, revised);
  assert.equal(
    (
      await api(file + "/content", token, "PATCH", {
        ...payload(prior),
        revision: 3,
        upload_id: randomUUID(),
      })
    ).status,
    200,
  );
  assert.equal(await (await api(file, token)).text(), revised);
  assert.deepEqual(
    (await (await api(versions, token)).json()).items.map(
      ({ version_number }) => version_number,
    ),
    [3, 2],
  );
  assert.equal((await save("personal", "read", 4)).status, 200);
  assert.equal((await save("workspace", "edit", 3)).status, 409);

  const markdownId = randomUUID();
  const markdown = files + "/" + markdownId;
  const markdownBody = (text) => ({
    filename: "guide.md",
    data: Buffer.from(text).toString("base64"),
  });
  assert.equal(
    (await api(markdown, token, "PUT", markdownBody("bad\0text"))).status,
    400,
  );
  assert.equal(
    (await api(markdown, token, "PUT", { filename: "guide.md", data: "/w==" }))
      .status,
    400,
  );
  const plainText = "# Indigo persimmon\n\nSynthetic Markdown content";
  assert.equal(
    (await api(markdown, token, "PUT", markdownBody(plainText))).status,
    200,
  );
  const downloaded = await api(markdown, token);
  assert.match(downloaded.headers.get("content-disposition"), /^attachment/);
  assert.equal(await downloaded.text(), plainText);
  assert.deepEqual(await globalSearch(token, first.id, "indigo persimmon"), [
    markdownId,
  ]);
  assert.deepEqual(
    await globalSearch(tokenB, first.id, "indigo persimmon"),
    [],
  );
  assert.deepEqual(
    await globalSearch(token, second.id, "indigo persimmon"),
    [],
  );
  assert.equal((await save("workspace", "read", 5)).status, 200);
  assert.deepEqual(await globalSearch(tokenB, first.id, "indigo persimmon"), [
    markdownId,
  ]);
  assert.equal(
    (
      await api(markdown + "/content", token, "PATCH", {
        ...markdownBody("# Amber quince"),
        revision: 1,
        upload_id: randomUUID(),
      })
    ).status,
    200,
  );
  assert.deepEqual(
    await globalSearch(tokenB, first.id, "indigo persimmon"),
    [],
  );
  assert.deepEqual(await globalSearch(tokenB, first.id, "amber quince"), [
    markdownId,
  ]);
  assert.equal((await save("personal", "read", 6)).status, 200);
  assert.deepEqual(await globalSearch(tokenB, first.id, "amber quince"), []);
});
test("FILE-06/07 · external links and content search follow publication and folder classification", async () => {
  if (!process.env.S3_ENDPOINT) return;
  let token = await signup();
  const {
    workspaces: [first, other],
    account_id: issuer,
  } = await (await api("me", token)).json();
  const folderId = randomUUID();
  const fileId = randomUUID();
  const folder = `workspaces/${first.id}/storage/folders/${folderId}`;
  const file = folder + "/files/" + fileId;
  const links = file + "/external-links";
  const save = (scope, revision, classification, actor = token) =>
    api(folder, actor, "PUT", {
      name: "Synthetic share folder",
      scope,
      revision,
      classification,
      access_mode: scope === "personal" ? "read" : "edit",
    });
  const content = (text) => ({
    filename: "guide.txt",
    data: Buffer.from(text).toString("base64"),
  });
  const issue = (id = randomUUID(), actor = token) =>
    api(links + "/" + id, actor, "PUT", { minutes: 45 });
  const revoke = (id) => api(links + "/" + id, token, "DELETE");
  const redeem = (url, workspace = first.id, from = origin) =>
    api(
      "storage/shared-download",
      null,
      "POST",
      { workspace, token: url.split(".").at(-1) },
      from,
    );
  async function createLink(id) {
    const response = await issue(id);
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.match(body.url, /^\/condivisione-file#/);
    return body;
  }
  await client.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [first.id, userB],
  );
  assert.equal((await save("workspace", 0)).status, 200);
  assert.equal(
    (await api(file, token, "PUT", content("Original shared bytes"))).status,
    200,
  );
  assert.equal((await issue()).status, 404);
  const credentials = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const owner = new pg.Client({
    host: "127.0.0.1",
    port: 24318,
    database: "postgres",
    user: "local_owner",
    password: credentials.admin,
  });
  await owner.connect();
  try {
    await owner.query(
      "INSERT INTO workspace_external_storage(workspace_id) VALUES($1)",
      [first.id],
    );
    assert.equal((await issue(randomUUID(), tokenB)).status, 404);
    await owner.query(
      "UPDATE sessions SET membership_mfa=false WHERE user_id=$1",
      [issuer],
    );
    assert.equal((await issue()).status, 428);
    const confirmed = await api("auth/local/confirm", token, "POST");
    assert.equal(confirmed.status, 204);
    token = confirmed.headers.get("set-cookie").split(";")[0];
    const id = randomUUID();
    const [left, right] = await Promise.all([issue(id), issue(id)]);
    const results = await Promise.all([left.json(), right.json()]);
    assert.deepEqual([left.status, right.status], [200, 200]);
    assert.equal(results.filter(({ url }) => url).length, 1);
    const { url } = results.find(({ url }) => url);
    const download = await redeem(url);
    assert.equal(download.status, 200);
    assert.equal(await download.text(), "Original shared bytes");
    assert.equal(download.headers.get("cache-control"), "private, no-store");
    assert.equal((await redeem(url, other.id)).status, 404);
    assert.equal(
      (await redeem(url, first.id, "http://127.0.0.1:29999")).status,
      403,
    );
    assert.deepEqual(
      (await (await api(links, token)).json()).items.map(({ id }) => id),
      [id],
    );
    await assert.rejects(
      client.query("SELECT token_digest FROM storage_external_links"),
      { code: "42501" },
    );
    assert.equal((await revoke(id)).status, 204);
    assert.equal((await revoke(id)).status, 204);
    assert.equal((await redeem(url)).status, 404);

    const replaced = await createLink();
    assert.equal(
      (
        await api(file + "/content", token, "PATCH", {
          ...content("Replacement shared bytes"),
          revision: 1,
          upload_id: randomUUID(),
        })
      ).status,
      200,
    );
    assert.equal((await redeem(replaced.url)).status, 404);
    const trashed = await createLink();
    assert.equal((await api(file, token, "DELETE")).status, 200);
    assert.equal((await redeem(trashed.url)).status, 404);
    assert.equal((await api(file + "/restore", token, "POST")).status, 201);
    assert.equal((await redeem(trashed.url)).status, 404);
    const expired = await createLink();
    await owner.query(
      "UPDATE storage_external_links SET issued_at=now()-interval '2 hours',expires_at=now()-interval '1 hour' WHERE workspace_id=$1 AND id=$2",
      [first.id, expired.id],
    );
    assert.equal((await redeem(expired.url)).status, 404);
    const withdrawn = await createLink();
    await owner.query(
      "DELETE FROM workspace_external_storage WHERE workspace_id=$1",
      [first.id],
    );
    await owner.query(
      "INSERT INTO workspace_external_storage(workspace_id) VALUES($1)",
      [first.id],
    );
    assert.equal((await redeem(withdrawn.url)).status, 404);

    const search = (workspace, query, actor = token) =>
      api(
        "workspaces/" +
          workspace +
          "/search?" +
          new URLSearchParams({ q: query, type: "files" }),
        actor,
      );
    const indexed = await search(first.id, "Replacement shared bytes", tokenB);
    assert.equal(indexed.status, 200);
    assert.deepEqual(
      (await indexed.json()).items.map(({ id }) => id),
      [fileId],
    );
    const classified = await createLink();
    assert.equal(
      (await save("workspace", 1, "restricted", tokenB)).status,
      403,
    );
    assert.equal((await save("workspace", 1, "public")).status, 400);
    assert.equal((await save("workspace", 1, "restricted")).status, 200);
    assert.equal((await save("workspace", 1, "confidential")).status, 409);
    assert.equal((await redeem(classified.url)).status, 404);
    assert.equal((await issue()).status, 404);
    assert.equal((await api(file + "/search-index", token, "PUT")).status, 403);
    const replacement = {
      ...content("Restricted synthetic content"),
      revision: 2,
      upload_id: randomUUID(),
    };
    assert.equal(
      (await api(file + "/content", token, "PATCH", replacement)).status,
      200,
    );
    const currentFiles = (await (await api(folder + "/files", tokenB)).json())
      .files;
    assert.equal(currentFiles.find(({ id }) => id === fileId).indexed, false);
    const unpublishedIndex = await owner.query(
      "SELECT count(*)::int AS count FROM note_attachments WHERE workspace_id=$1 AND folder_id=$2 AND search_document IS NOT NULL",
      [first.id, folderId],
    );
    assert.equal(unpublishedIndex.rows[0].count, 0);
    assert.deepEqual(
      (
        await (
          await search(first.id, "Restricted synthetic content", tokenB)
        ).json()
      ).items,
      [],
    );
    assert.deepEqual(
      (await (await search(other.id, "guide.txt")).json()).items,
      [],
    );
    assert.deepEqual(
      (await (await search(first.id, "guide.txt", tokenB)).json()).items.map(
        ({ id }) => id,
      ),
      [fileId],
    );
    assert.equal(
      await (await api(file, tokenB)).text(),
      "Restricted synthetic content",
    );
    assert.equal((await save("workspace", 2)).status, 200);
    assert.equal((await issue()).status, 404);
    assert.equal((await save("workspace", 2, "confidential")).status, 200);
    assert.equal((await issue()).status, 404);
    assert.equal((await api(file + "/search-index", token, "PUT")).status, 200);
    assert.deepEqual(
      (
        await (
          await search(first.id, "Restricted synthetic content", tokenB)
        ).json()
      ).items.map(({ id }) => id),
      [fileId],
    );
    assert.equal((await save("workspace", 3, "internal")).status, 200);
    assert.equal((await redeem(classified.url)).status, 404);
    const audit = await owner.query(
      "SELECT classification FROM storage_folder_events WHERE workspace_id=$1 AND folder_id=$2 ORDER BY revision",
      [first.id, folderId],
    );
    assert.deepEqual(
      audit.rows.map(({ classification }) => classification),
      ["internal", "restricted", "confidential", "internal"],
    );
    const scope = await createLink();
    assert.equal((await save("personal", 4)).status, 200);
    assert.equal((await redeem(scope.url)).status, 404);
    assert.equal((await issue()).status, 404);
  } finally {
    await owner.end();
  }
});
test("FILE-05/07 · delegated retention worker rechecks class policy and holds and resumes after interrupted storage deletion", async () => {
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
        classification: "confidential",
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
  const connection = { host: "127.0.0.1", port: 24318, database: "postgres" };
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
      "UPDATE workspace_storage_policies SET retention_days=0,confidential_retention_days=10,deletion_hold=true WHERE workspace_id=$1",
      [home.id],
    );
    assert.equal(await run(), 0);
    await admin.query(
      "UPDATE workspace_storage_policies SET deletion_hold=false WHERE workspace_id=$1",
      [home.id],
    );
    assert.equal(await run(other.id), 0);
    assert.equal(await run(), 0);
    assert.equal((await api(file + "/purge", token, "DELETE")).status, 409);
    await admin.query(
      "UPDATE note_attachments SET trashed_at=now()-interval '11 days' WHERE workspace_id=$1 AND id=$2",
      [home.id, file.split("/").pop()],
    );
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
    const overview = await (
      await api("workspaces/" + home.id + "/overview", token)
    ).json();
    const task = overview.tasks[0].id;
    const taskFileId = randomUUID();
    const taskFile =
      "workspaces/" + home.id + "/tasks/" + task + "/attachments/" + taskFileId;
    const head = () =>
      objects.send(
        new HeadObjectCommand({
          Bucket: process.env.S3_BUCKET,
          Key: [home.id, "tasks", task, taskFileId].join("/"),
        }),
      );
    assert.equal((await api(taskFile, token, "PUT", payload)).status, 200);
    assert.ok((await head()).ContentLength > 0);
    assert.equal((await api(taskFile, token, "DELETE")).status, 200);
    assert.equal(await run(), 1);
    await assert.rejects(
      head(),
      (failure) => failure.$metadata?.httpStatusCode === 404,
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
  const list = async (actor = tokenB, status) => {
    const response = await api(
      status ? inbox + "&status=" + status : inbox,
      actor,
    );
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
  assert.equal((await api(inbox + "&status=unread", tokenA)).status, 403);
  assert.equal((await api(inbox + "&before=broken", tokenB)).status, 400);
  assert.equal((await api(inbox + "&status=read", tokenB)).status, 400);
  assert.equal(
    (await api(inbox + "&status=unread&status=all", tokenB)).status,
    400,
  );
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
  assert.deepEqual(await list(tokenB, "all"), await list());
  assert.deepEqual(await list(tokenB, "unread"), [invitation]);
  assert.equal((await assign(ownerId, 3)).status, 200);
  assert.deepEqual(await list(), [invitation]);
  assert.equal((await mark(notice.id)).status, 404);
  assert.equal((await assign(userB, 4)).status, 200);
  const [newNotice] = await list();
  assert.notEqual(newNotice.id, notice.id);
  assert.equal(newNotice.is_read, false);
  assert.equal((await member("removed", 1)).status, 200);
  assert.deepEqual(await list(), []);
  assert.deepEqual(await list(tokenB, "unread"), []);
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
  const find = async (id, actor = owner, onlyUnread = false) => {
    const response = await api(
      onlyUnread ? inbox + "&status=unread" : inbox,
      actor,
    );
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
  assert.deepEqual(await find(task, owner, true), first);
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
  assert.equal(await find(task, owner, true), undefined);

  assert.equal(
    (await save(east, { task_deadline_notices: "false" })).status,
    400,
  );
  assert.equal(
    (await save(east, { task_deadline_notices: false })).status,
    200,
  );
  assert.equal(await find(task), undefined);
  assert.equal(await find(task, owner, true), undefined);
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
  assert.deepEqual(await find(task, owner, true), revised);
  assert.equal((await mark(first.id)).status, 404);
  assert.equal((await mark(revised.id)).status, 204);
  assert.equal(await find(task, owner, true), undefined);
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
  assert.equal((await api(inbox + "?status=unread", null)).status, 401);
  assert.equal((await api(inbox + "?status=read", actor)).status, 400);
  assert.equal((await api(inbox + "?before=bad", actor)).status, 400);
  assert.equal((await read(first.id, tokenB)).status, 404);
  assert.equal((await open(first.id, tokenB)).status, 404);
  assert.deepEqual(await list(tokenB, "?before=" + first.id), {
    items: [],
    next: null,
  });
  assert.deepEqual(await list(tokenB, "?status=unread&before=" + first.id), {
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
  assert.deepEqual(await list(actor, "?status=all"), newest);
  for (let index = 0; index < 2; index++) {
    const response = await api("auth/local/confirm", actor, "POST");
    assert.equal(response.status, 204);
    actor = response.headers.get("set-cookie").split(";")[0];
  }
  const latest = await list();
  assert.equal((await read(latest.items[0].id)).status, 204);
  const unread = await list(actor, "?status=unread");
  assert.equal(unread.items.length, 30);
  assert.ok(unread.items.every((notice) => !notice.is_read));
  assert.equal(unread.items[0].id, latest.items[1].id);
  assert.equal(unread.next, unread.items.at(-1).id);
  assert.equal((await read(unread.next)).status, 204);
  const unreadOlder = await list(actor, "?status=unread&before=" + unread.next);
  assert.equal(unreadOlder.items.length, 1);
  assert.equal(unreadOlder.items[0].is_read, false);
  assert.equal(unreadOlder.next, null);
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

test("TASK-01/02 · task metadata supports old clients, versioned edits and current assignment", async () => {
  const owner = await signup();
  const [home, other] = (await (await api("me", owner)).json()).workspaces;
  const base = "workspaces/" + home.id;
  await client.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [home.id, userB],
  );
  const project = await api(base + "/projects", owner, "POST", {
    name: "Metadata project",
    category: "QA",
    color: "blue",
  });
  assert.equal(project.status, 201);
  const { id: project_id } = await project.json();
  const core = {
    title: "Task metadata",
    project_id,
    due: "2028-03-04",
    priority: "Media",
  };
  const checklist = [
    { id: randomUUID(), text: "Review notes", checked: false },
    { id: randomUUID(), text: "Validate results", checked: true },
  ];
  const metadata = {
    description: "First line\nSecond line",
    starts_on: "2028-02-29",
    tags: ["QA", "Release"],
    checklist,
  };
  const create = (body, key = randomUUID()) =>
    fetch(origin + "/api/v1/" + base + "/tasks", {
      method: "POST",
      headers: {
        Origin: origin,
        Cookie: owner,
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body: JSON.stringify(body),
    });
  const legacyKey = randomUUID();
  const legacyCreation = await create(core, legacyKey);
  assert.equal(legacyCreation.status, 201);
  const legacyTask = await legacyCreation.json();
  const defaults = {
    description: "",
    starts_on: null,
    tags: [],
    checklist: [],
  };
  assert.deepEqual(
    await (
      await create({ ...core, ...defaults, workspace_team_id: null }, legacyKey)
    ).json(),
    legacyTask,
  );
  const legacy = await (
    await api(base + "/tasks/" + legacyTask.id + "/details", owner)
  ).json();
  for (const [field, value] of Object.entries(defaults))
    assert.deepEqual(legacy[field], value);
  const key = randomUUID();
  const draft = { ...core, ...metadata };
  const response = await create(draft, key);
  assert.equal(response.status, 201);
  const { id } = await response.json();
  const path = base + "/tasks/" + id + "/details";
  assert.deepEqual(await (await create(draft, key)).json(), { id });
  assert.equal((await create({ ...draft, tags: ["Other"] }, key)).status, 409);
  const get = async (actor = owner) => {
    const result = await api(path, actor);
    assert.equal(result.status, 200);
    return result.json();
  };
  assert.deepEqual(await get(), { ...draft, id, shared: false, version: 1 });
  assert.equal((await api(path, tokenB)).status, 404);
  assert.equal(
    (await api("workspaces/" + other.id + "/tasks/" + id + "/details", owner))
      .status,
    404,
  );
  const write = (body, actor = owner) => api(path, actor, "PUT", body);
  for (const invalid of [
    { starts_on: "2027-02-29" },
    { starts_on: "0000-01-01" },
    { starts_on: "2028-03-05" },
    { tags: ["QA", "qa"] },
    { tags: ["invalid,tag"] },
    { checklist: [{ ...checklist[0], checked: "false" }] },
    { checklist: [checklist[0], checklist[0]] },
    { description: "x".repeat(4001) },
  ])
    assert.equal(
      (await write({ ...core, ...invalid, version: 1 })).status,
      400,
    );
  assert.equal(
    (await write({ ...core, due: "2028-02-28", version: 1 })).status,
    400,
  );
  assert.equal(
    (await write({ ...core, title: "Legacy update", version: 1 })).status,
    200,
  );
  assert.deepEqual(await get(), {
    ...draft,
    title: "Legacy update",
    id,
    shared: false,
    version: 2,
  });
  const contenders = await Promise.all(
    ["One", "Two"].map((description) =>
      write({
        ...core,
        description,
        due: "2028-02-28",
        starts_on: null,
        checklist: [{ ...checklist[0], checked: true }],
        version: 2,
      }),
    ),
  );
  assert.deepEqual(
    contenders.map((result) => result.status).sort(),
    [200, 409],
  );
  const latest = await get();
  assert.equal(latest.starts_on, null);
  assert.equal(latest.version, 3);
  assert.deepEqual(latest.tags, metadata.tags);
  assert.deepEqual(latest.checklist, [{ ...checklist[0], checked: true }]);

  const team = base + "/projects/" + project_id;
  assert.equal(
    (
      await api(team + "/members/" + userB, owner, "PUT", {
        role: "member",
        version: 0,
      })
    ).status,
    200,
  );
  assert.equal(
    (await api(base + "/tasks/" + id + "/share", owner, "PUT", { version: 3 }))
      .status,
    200,
  );
  assert.equal(
    (
      await api(team + "/assignments/" + id, owner, "PUT", {
        assignee_id: userB,
        version: 4,
      })
    ).status,
    200,
  );
  assert.equal(
    (await write({ ...core, description: "Manager edit", version: 5 })).status,
    404,
  );
  const {
    rows: [{ user_id: ownerId }],
  } = await client.query("SELECT user_id FROM sessions WHERE digest=$1", [
    createHash("sha256").update(owner.split("=")[1]).digest("hex"),
  ]);
  await client.query("BEGIN");
  try {
    await client.query(
      "SELECT set_config('app.workspace_id',$1,true),set_config('app.user_id',$2,true)",
      [home.id, ownerId],
    );
    await assert.rejects(
      client.query(
        "UPDATE tasks SET description='Manager edit' WHERE workspace_id=$1 AND id=$2",
        [home.id, id],
      ),
      { code: "42501" },
    );
  } finally {
    await client.query("ROLLBACK");
  }
  assert.equal((await get(tokenB)).description, latest.description);
  assert.equal(
    (
      await write(
        {
          ...core,
          description: "Assignee edit",
          tags: [],
          checklist: [],
          version: 5,
        },
        tokenB,
      )
    ).status,
    200,
  );
  const edited = await get(tokenB);
  assert.deepEqual(
    [edited.description, edited.tags, edited.checklist],
    ["Assignee edit", [], []],
  );
  assert.equal(
    (
      await api(team + "/members/" + userB, owner, "PUT", {
        role: "removed",
        version: 1,
      })
    ).status,
    200,
  );
  assert.equal((await api(path, tokenB)).status, 404);
});

test("TASK-02 · comments and separately shared attachments follow live task access", async () => {
  const owner = await signup();
  const [home, other] = (await (await api("me", owner)).json()).workspaces;
  const base = "workspaces/" + home.id;
  await client.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [home.id, userB],
  );
  const project = await api(base + "/projects", owner, "POST", {
    name: "Conversation project",
    category: "QA",
    color: "blue",
  });
  assert.equal(project.status, 201);
  const { id: project_id } = await project.json();
  const created = await api(base + "/tasks", owner, "POST", {
    title: "Review task",
    project_id,
    due: "2027-08-01",
    priority: "Media",
  });
  assert.equal(created.status, 201);
  const { id } = await created.json();
  const task = base + "/tasks/" + id;
  const comments = task + "/comments";
  const files = task + "/attachments";
  const fileId = randomUUID();
  const file = files + "/" + fileId;
  const team = base + "/projects/" + project_id;
  const roster = (role, version) =>
    api(team + "/members/" + userB, owner, "PUT", { role, version });
  const post = (body, actor = owner, key = randomUUID()) =>
    fetch(origin + "/api/v1/" + comments, {
      method: "POST",
      headers: {
        Origin: origin,
        Cookie: actor,
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body: JSON.stringify({ body }),
    });
  const key = randomUUID();
  const attempts = await Promise.all([
    post("First comment", owner, key),
    post("First comment", owner, key),
  ]);
  assert.deepEqual(
    attempts.map((r) => r.status),
    [201, 201],
  );
  const [first, retry] = await Promise.all(attempts.map((r) => r.json()));
  assert.equal(first.id, retry.id);
  assert.equal((await post("Different text", owner, key)).status, 409);
  assert.equal((await post("   ")).status, 400);
  assert.equal((await api(comments, tokenB)).status, 404);
  assert.equal((await post("No private access", tokenB)).status, 404);
  assert.equal(
    (await api("workspaces/" + other.id + "/tasks/" + id + "/comments", owner))
      .status,
    404,
  );
  for (let index = 1; index <= 20; index++)
    assert.equal((await post("Additional comment " + index)).status, 201);
  const page = await (await api(comments, owner)).json();
  assert.equal(page.items.length, 20);
  const previous = await (
    await api(comments + "?before=" + page.next, owner)
  ).json();
  assert.deepEqual(
    previous.items.map((comment) => comment.id),
    [first.id],
  );

  const payload = {
    filename: "review.txt",
    data: Buffer.from("Task attachment fixture").toString("base64"),
  };
  const storage = Boolean(process.env.S3_ENDPOINT);
  if (storage) {
    assert.equal((await api(file, owner, "PUT", payload)).status, 200);
    assert.equal((await api(file, owner, "PUT", payload)).status, 200);
    assert.equal(
      await (await api(file, owner)).text(),
      "Task attachment fixture",
    );
  } else {
    assert.deepEqual(await (await api(files, owner)).json(), {
      enabled: false,
      files: [],
    });
    assert.equal((await api(file, owner, "PUT", payload)).status, 404);
  }
  assert.equal((await api(files, tokenB)).status, 404);
  assert.equal((await api(file, tokenB)).status, 404);
  assert.equal(
    (
      await api(
        "workspaces/" + other.id + "/tasks/" + id + "/attachments/" + fileId,
        owner,
      )
    ).status,
    404,
  );
  assert.equal((await roster("member", 0)).status, 200);
  assert.equal(
    (await api(task + "/share", owner, "PUT", { version: 1 })).status,
    200,
  );
  assert.equal(
    (
      await api(team + "/assignments/" + id, owner, "PUT", {
        assignee_id: userB,
        version: 2,
      })
    ).status,
    200,
  );
  assert.equal((await post("Reply after assignment", tokenB)).status, 201);
  assert.equal(
    (await (await api(comments, owner)).json()).items[0].body,
    "Reply after assignment",
  );
  assert.equal((await post("Manager follow-up", owner)).status, 201);
  assert.equal(
    (await (await api(comments, tokenB)).json()).items[0].body,
    "Manager follow-up",
  );
  if (storage) {
    assert.deepEqual((await (await api(files, tokenB)).json()).files, []);
    assert.equal((await api(file, tokenB)).status, 404);
    assert.equal(
      (await api(files + "/" + randomUUID(), owner, "PUT", payload)).status,
      404,
    );
    const share = (shared, revision, actor = owner) =>
      api(file + "/sharing", actor, "PUT", { shared, revision });
    assert.equal((await share(true, 0)).status, 200);
    assert.equal((await share(true, 0, tokenB)).status, 404);
    assert.equal(
      await (await api(file, tokenB)).text(),
      "Task attachment fixture",
    );
    assert.equal(
      (await (await api(files, tokenB)).json()).files[0].can_manage,
      false,
    );
    assert.equal((await api(file, tokenB, "DELETE")).status, 200);
    assert.equal((await api(file, owner)).status, 200);
    assert.equal((await share(false, 0)).status, 409);
    assert.equal((await share(false, 1)).status, 200);
    assert.equal((await api(file, tokenB)).status, 404);
    assert.equal((await share(true, 2)).status, 200);
    assert.equal((await api(file, owner, "DELETE")).status, 200);
    assert.equal((await api(file, tokenB)).status, 404);
    assert.equal((await api(file + "/restore", owner, "POST")).status, 201);
    assert.equal((await api(file, tokenB)).status, 404);
    assert.equal((await share(true, 4)).status, 200);
  }
  assert.equal((await roster("removed", 1)).status, 200);
  assert.equal((await api(comments, tokenB)).status, 404);
  assert.equal((await post("No access after revocation", tokenB)).status, 404);
  assert.equal((await api(files, tokenB)).status, 404);
  assert.equal((await api(file, tokenB)).status, 404);
});

test("PROJ-01 · project details preserve legacy creation and require the current lead and revision", async () => {
  const lead = await signup();
  const [home, other] = (await (await api("me", lead)).json()).workspaces;
  const base = "workspaces/" + home.id + "/projects";
  await client.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [home.id, userB],
  );
  const core = { name: "Project metadata", category: "QA", color: "blue" };
  const metadata = {
    code: "qa_17",
    description: "Scope and delivery",
    status: "planned",
    starts_on: "2028-02-29",
    ends_on: "2028-03-03",
  };
  const create = (body, key, path = base) =>
    fetch(origin + "/api/v1/" + path, {
      method: "POST",
      headers: {
        Origin: origin,
        Cookie: lead,
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body: JSON.stringify(body),
    });
  const legacyKey = randomUUID();
  const legacy = await create(core, legacyKey);
  assert.equal(legacy.status, 201);
  const { id: legacyId } = await legacy.json();
  const defaults = {
    description: "",
    status: "active",
    starts_on: null,
    ends_on: null,
  };
  assert.deepEqual(
    await (await create({ ...core, ...defaults }, legacyKey)).json(),
    { id: legacyId },
  );
  const auto = await (
    await api(base + "/" + legacyId + "/details", lead)
  ).json();
  assert.equal(auto.code, "PRJ-" + legacyId.replaceAll("-", "").toUpperCase());
  assert.equal(auto.status, "active");
  const key = randomUUID();
  const created = await create({ ...core, ...metadata }, key);
  assert.equal(created.status, 201);
  const { id } = await created.json();
  assert.deepEqual(
    await (await create({ ...core, ...metadata, code: "QA_17" }, key)).json(),
    { id },
  );
  assert.equal(
    (await create({ ...core, ...metadata, code: "QA_18" }, key)).status,
    409,
  );
  const failedKey = randomUUID();
  assert.equal((await create({ ...core, ...metadata }, failedKey)).status, 409);
  const retried = await create(
    { ...core, ...metadata, code: "QA_18" },
    failedKey,
  );
  assert.equal(retried.status, 201);
  assert.equal(
    (
      await create(
        { ...core, ...metadata },
        randomUUID(),
        "workspaces/" + other.id + "/projects",
      )
    ).status,
    201,
  );
  const path = base + "/" + id + "/details";
  const get = async (actor = lead) => {
    const response = await api(path, actor);
    assert.equal(response.status, 200);
    return response.json();
  };
  const original = await get();
  assert.deepEqual(original, {
    id,
    ...core,
    ...metadata,
    code: "QA_17",
    shape: null,
    version: 1,
    lead_name: "Studio",
    workspace_team: null,
    can_edit: true,
  });
  assert.equal((await get(tokenB)).can_edit, false);
  assert.equal((await api(path, tokenA)).status, 403);
  assert.equal(
    (await api("workspaces/" + other.id + "/projects/" + id + "/details", lead))
      .status,
    404,
  );
  const team = base + "/" + id;
  const write = (body, actor = lead) =>
    api(path, actor, "PUT", { ...core, ...metadata, version: 1, ...body });
  assert.equal((await write({}, tokenB)).status, 403);
  assert.equal(
    (
      await api(team + "/members/" + userB, lead, "PUT", {
        role: "delegate",
        version: 0,
      })
    ).status,
    200,
  );
  assert.equal((await get(tokenB)).can_edit, false);
  assert.equal((await write({}, tokenB)).status, 403);
  await client.query("BEGIN");
  try {
    await client.query(
      "SELECT set_config('app.workspace_id',$1,true),set_config('app.user_id',$2,true)",
      [home.id, userB],
    );
    assert.equal(
      (
        await client.query(
          "UPDATE projects SET description='Denied' WHERE workspace_id=$1 AND id=$2",
          [home.id, id],
        )
      ).rowCount,
      0,
    );
  } finally {
    await client.query("ROLLBACK");
  }
  for (const invalid of [
    { status: "unknown" },
    { code: "invalid code" },
    { starts_on: "2027-02-29" },
    { ends_on: "2028-02-28" },
    { description: "x".repeat(4001) },
  ])
    assert.equal((await write(invalid)).status, 400);
  assert.equal((await write({ code: "qa_18" })).status, 409);
  const races = await Promise.all(
    ["on_hold", "completed"].map((status) => write({ status })),
  );
  assert.deepEqual(races.map((response) => response.status).sort(), [200, 409]);
  assert.equal((await get()).version, 2);
  assert.equal(
    (await write({ starts_on: null, ends_on: null, version: 2 })).status,
    200,
  );
  const final = await get();
  assert.deepEqual(
    [final.starts_on, final.ends_on, final.version],
    [null, null, 3],
  );
  // The solid is optional. Leaving it out of a change keeps it.
  for (const [change, expected] of [
    [
      { color: "rose", shape: "sales-chart", version: 3 },
      ["rose", "sales-chart"],
    ],
    [{ color: "earth", version: 4 }, ["earth", "sales-chart"]],
    [{ color: "sky", shape: null, version: 5 }, ["sky", null]],
  ]) {
    assert.equal((await write(change)).status, 200);
    const { color, shape } = await get();
    assert.deepEqual([color, shape], expected);
  }
  for (const invalid of [
    { color: "yellow" },
    { shape: "" },
    { shape: "Portal" },
    { shape: "../portal" },
    { shape: ["portal"] },
  ])
    assert.equal((await write({ version: 6, ...invalid })).status, 400);
  const shapedKey = randomUUID();
  const shaped = { ...core, name: "Shaped project", shape: "portal" };
  const { id: shapedId } = await (await create(shaped, shapedKey)).json();
  assert.deepEqual(await (await create(shaped, shapedKey)).json(), {
    id: shapedId,
  });
  assert.equal(
    (await create({ ...shaped, shape: "ring" }, shapedKey)).status,
    409,
  );
  const listed = await (
    await api("workspaces/" + home.id + "/overview", lead)
  ).json();
  assert.equal(
    listed.projects.find((project) => project.id === shapedId).shape,
    "portal",
  );
  assert.equal((await (await api(team + "/team", lead)).json()).version, 1);
});

test("PROJ-01 · workspace team metadata follows current team visibility and project revisions", async () => {
  const lead = await signup();
  const [home, other] = (await (await api("me", lead)).json()).workspaces;
  const root = "workspaces/" + home.id + "/projects";
  const alternatives = "workspaces/" + other.id + "/projects/team-options";
  const team = { id: randomUUID(), name: "Project team fixture" };
  const hiddenTeam = { id: randomUUID(), name: "Second internal team fixture" };
  const foreignTeam = { id: randomUUID(), name: "Foreign team fixture" };
  const form = { name: "Scope test project", category: "QA", color: "teal" };
  const create = (fields, key = randomUUID(), actor = lead) =>
    fetch(origin + "/api/v1/" + root, {
      method: "POST",
      headers: {
        Origin: origin,
        Cookie: actor,
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body: JSON.stringify({ ...form, ...fields }),
    });
  const {
    rows: [{ user_id: leadId }],
  } = await client.query("SELECT user_id FROM sessions WHERE digest=$1", [
    createHash("sha256").update(lead.split("=")[1]).digest("hex"),
  ]);
  const config = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const owner = new pg.Client({
    host: "127.0.0.1",
    port: 24318,
    user: "local_owner",
    password: config.admin,
    database: "postgres",
  });
  await owner.connect();
  try {
    await owner.query(
      "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
      [home.id, userB],
    );
    await owner.query(
      `INSERT INTO workspace_teams(workspace_id,id,name)
       VALUES ($1,$2,$3),($1,$4,$5),($6,$7,$8)`,
      [
        home.id,
        team.id,
        team.name,
        hiddenTeam.id,
        hiddenTeam.name,
        other.id,
        foreignTeam.id,
        foreignTeam.name,
      ],
    );
    assert.equal((await api(root + "/team-options", null)).status, 401);
    assert.equal((await api(alternatives, tokenB)).status, 403);
    assert.deepEqual(
      await (await api(root + "/team-options", tokenB)).json(),
      [],
    );
    assert.deepEqual(await (await api(root + "/team-options", lead)).json(), [
      team,
      hiddenTeam,
    ]);
    assert.deepEqual(await (await api(alternatives, lead)).json(), [
      foreignTeam,
    ]);
    assert.equal((await create({ workspace_team_id: "invalid" })).status, 400);
    assert.equal(
      (await create({ workspace_team_id: team.id }, randomUUID(), tokenB))
        .status,
      403,
    );

    const key = randomUUID();
    assert.equal(
      (await create({ workspace_team_id: foreignTeam.id }, key)).status,
      404,
    );
    const response = await create({ workspace_team_id: team.id }, key);
    assert.equal(response.status, 201);
    const { id } = await response.json();
    const replay = await create(
      { workspace_team_id: team.id.toUpperCase() },
      key,
    );
    assert.equal(replay.status, 201);
    assert.deepEqual(await replay.json(), { id });
    assert.equal(
      (await create({ workspace_team_id: hiddenTeam.id }, key)).status,
      409,
    );

    const path = root + "/" + id + "/details";
    const read = async (actor = lead) => {
      const detail = await api(path, actor);
      assert.equal(detail.status, 200);
      return detail.json();
    };
    const project = await read();
    const update = (fields, actor = lead) =>
      api(path, actor, "PUT", {
        ...form,
        code: project.code,
        description: "",
        status: "active",
        starts_on: null,
        ends_on: null,
        version: 1,
        ...fields,
      });
    assert.deepEqual(project.workspace_team, team);
    assert.equal((await read(tokenB)).workspace_team, null);
    assert.equal(
      (await update({ workspace_team_id: null }, tokenB)).status,
      403,
    );
    assert.equal(
      (await update({ workspace_team_id: foreignTeam.id })).status,
      404,
    );

    await owner.query(
      "INSERT INTO workspace_team_members(workspace_id,team_id,user_id) VALUES($1,$2,$3)",
      [home.id, team.id, userB],
    );
    assert.deepEqual((await read(tokenB)).workspace_team, team);
    assert.equal((await api(root + "/" + id + "/team", tokenB)).status, 403);
    assert.equal(
      (await (await api(root + "/" + id + "/team", lead)).json()).version,
      0,
    );

    await owner.query(
      "DELETE FROM workspace_team_managers WHERE workspace_id=$1 AND user_id=$2",
      [home.id, leadId],
    );
    assert.deepEqual(
      await (await api(root + "/team-options", lead)).json(),
      [],
    );
    assert.equal((await read()).workspace_team, null);
    assert.equal(
      (await create({ workspace_team_id: team.id }, key)).status,
      404,
    );
    assert.equal(
      (await create({ workspace_team_id: hiddenTeam.id })).status,
      404,
    );
    assert.equal(
      (await update({ workspace_team_id: hiddenTeam.id })).status,
      404,
    );
    await client.query("BEGIN");
    try {
      await client.query(
        "SELECT set_config('app.workspace_id',$1,true),set_config('app.user_id',$2,true)",
        [home.id, leadId],
      );
      await assert.rejects(
        client.query(
          "UPDATE projects SET workspace_team_id=$3 WHERE workspace_id=$1 AND id=$2",
          [home.id, id, hiddenTeam.id],
        ),
        { code: "PT404" },
      );
    } finally {
      await client.query("ROLLBACK");
    }

    assert.equal(
      (await update({ description: "Existing client without a team field" }))
        .status,
      200,
    );
    assert.deepEqual((await read(tokenB)).workspace_team, team);
    assert.equal((await update({ workspace_team_id: null })).status, 409);
    assert.equal(
      (await update({ workspace_team_id: null, version: 2 })).status,
      200,
    );
    assert.equal((await read(tokenB)).workspace_team, null);
    assert.equal((await read()).version, 3);

    await owner.query(
      "DELETE FROM workspace_modules WHERE workspace_id=$1 AND module='projects'",
      [home.id],
    );
    assert.equal((await api(root + "/team-options", lead)).status, 403);
    assert.equal((await api(path, lead)).status, 403);
    assert.equal(
      (await update({ workspace_team_id: null, version: 3 })).status,
      403,
    );
  } finally {
    await owner.end();
  }
});

test("PROJ-03/04 · project progress and resources use live visibility before counting", async () => {
  const lead = await signup();
  const [home, other] = (await (await api("me", lead)).json()).workspaces;
  const root = "workspaces/" + home.id;
  await client.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [home.id, userB],
  );
  const create = async (path, body) => {
    const response = await api(root + path, lead, "POST", body);
    assert.equal(response.status, 201);
    return (await response.json()).id;
  };
  const project = await create("/projects", {
    name: "Resource rollup",
    category: "QA",
    color: "blue",
  });
  const projectPath = root + "/projects/" + project;
  const target = projectPath + "/overview";
  const task = (title) =>
    create("/tasks", {
      title,
      project_id: project,
      priority: "Alta",
      due: "2027-08-04",
    });
  const done = await task("Completed work");
  const cancelled = await task("Cancelled work");
  const action = async (id, status) =>
    api(root + "/tasks/" + id, lead, "PATCH", { version: 1, status });
  assert.equal((await action(done, "done")).status, 200);
  assert.equal((await action(cancelled, "cancelled")).status, 200);
  const privateNote = await create("/notes", {
    title: "Private linked note",
    content: "Protected text",
  });
  const projectNote = await create("/notes", {
    title: "Shared project note",
    content: "Project text",
  });
  const team = projectPath + "/members/" + userB;
  assert.equal(
    (await api(team, lead, "PUT", { role: "member", version: 0 })).status,
    200,
  );
  assert.equal(
    (
      await api(root + "/notes/" + projectNote + "/sharing", lead, "PUT", {
        scope: "project",
        project_id: project,
        revision: 0,
      })
    ).status,
    200,
  );
  const linked = await fetch(
    origin + "/api/v1/" + root + "/tasks/" + done + "/links",
    {
      method: "POST",
      headers: {
        Cookie: lead,
        Origin: origin,
        "Content-Type": "application/json",
        "Idempotency-Key": randomUUID(),
      },
      body: JSON.stringify({ kind: "note", resource_id: privateNote }),
    },
  );
  assert.equal(linked.status, 204);
  const event = await create("/calendar/events", {
    title: "Project review",
    project_id: project,
    event_day: "2027-08-04",
  });
  const fileId = randomUUID();
  if (process.env.S3_ENDPOINT) {
    const folder = root + "/storage/folders/" + randomUUID();
    assert.equal(
      (
        await api(folder, lead, "PUT", {
          name: "Rollup folder",
          scope: "project",
          project_id: project,
          access_mode: "read",
          revision: 0,
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await api(folder + "/files/" + fileId, lead, "PUT", {
          filename: "review.txt",
          data: Buffer.from("Project rollup fixture").toString("base64"),
        })
      ).status,
      200,
    );
  }
  const read = async (actor) => {
    const response = await api(target, actor);
    assert.equal(response.status, 200);
    return response.json();
  };
  const own = await read(lead);
  assert.deepEqual(own.progress, { completed: 1, total: 1, percentage: 100 });
  assert.ok(
    own.resources.tasks.some((entry) => entry.id === done && entry.editable),
  );
  assert.deepEqual(
    own.resources.notes.map((entry) => entry.id).sort(),
    [privateNote, projectNote].sort(),
  );
  assert.ok(
    own.resources.events.some(
      (entry) => entry.id === event && entry.day === "2027-08-04",
    ),
  );
  if (process.env.S3_ENDPOINT)
    assert.ok(own.resources.files.some((entry) => entry.id === fileId));
  assert.ok(own.activity.length > 0);
  const peer = await read(tokenB);
  assert.deepEqual(peer.progress, { completed: 0, total: 0, percentage: 0 });
  assert.deepEqual(peer.resources.tasks, []);
  assert.deepEqual(
    peer.resources.notes.map((entry) => entry.id),
    [projectNote],
  );
  assert.doesNotMatch(
    JSON.stringify(peer),
    /Private linked note|Completed work/,
  );
  assert.ok(peer.resources.events.some((entry) => entry.id === event));
  assert.equal(
    (
      await api(
        "workspaces/" + other.id + "/projects/" + project + "/overview",
        lead,
      )
    ).status,
    404,
  );
  assert.equal((await api(target, tokenA)).status, 403);
  assert.equal(
    (await api(team, lead, "PUT", { role: "removed", version: 1 })).status,
    200,
  );
  const revoked = await read(tokenB);
  assert.deepEqual(revoked.resources.notes, []);
  assert.deepEqual(revoked.resources.events, []);
  assert.deepEqual(revoked.resources.files, []);
});

test("CAL-01/02 / AC-03/04/05 · personal events stay private through calendar, reminder and task-link reads", async () => {
  const publisher = await signup();
  const [home, other] = (await (await api("me", publisher)).json()).workspaces;
  await client.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES ($1,$3),($2,$3)",
    [home.id, other.id, userB],
  );
  const root = "workspaces/" + home.id;
  const route = root + "/calendar/events";
  const room = await (await api(root + "/overview", tokenB)).json();
  assert.equal(room.canPublishWorkspaceEvent, false);
  assert.equal(
    room.projects.some((project) => project.can_manage),
    false,
  );
  const day = "2027-09-04";
  const draft = {
    visibility: "personal",
    title: "Private calendar appointment",
    description: "Organizer only",
    event_day: day,
  };
  for (const fields of [
    { project_id: randomUUID() },
    { participant_ids: [] },
  ]) {
    const invalid = await api(route, tokenB, "POST", { ...draft, ...fields });
    assert.equal(invalid.status, 400);
  }
  const key = randomUUID();
  const create = (body) =>
    fetch(origin + "/api/v1/" + route, {
      method: "POST",
      headers: {
        Origin: origin,
        Cookie: tokenB,
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body: JSON.stringify(body),
    });
  const results = await Promise.all([create(draft), create(draft)]);
  assert.deepEqual(
    results.map((result) => result.status),
    [201, 201],
  );
  const [{ id }, retry] = await Promise.all(
    results.map((result) => result.json()),
  );
  assert.equal(retry.id, id);
  assert.equal(
    (await create({ ...draft, title: "Different request" })).status,
    409,
  );
  const path = route + "/" + id;
  const detail = await (await api(path, tokenB)).json();
  assert.deepEqual(
    [
      detail.visibility,
      detail.project_id,
      detail.response,
      detail.version,
      detail.can_edit,
    ],
    ["personal", null, null, null, true],
  );
  const range = route + "?from=" + day + "&to=" + day;
  assert.ok(
    (await (await api(range, tokenB)).json()).some((row) => row.id === id),
  );
  assert.ok(
    !(await (await api(range, publisher)).json()).some((row) => row.id === id),
  );
  assert.equal((await api(path, publisher)).status, 404);
  assert.equal(
    (await api(path, publisher, "PUT", { version: 1, cancelled: true })).status,
    404,
  );
  assert.equal(
    (await api(`workspaces/${other.id}/calendar/events/${id}`, tokenB)).status,
    404,
  );
  assert.equal(
    (
      await api(path + "/rsvp", tokenB, "PUT", {
        response: "accepted",
        version: 1,
      })
    ).status,
    404,
  );
  assert.equal(
    (await api(path + "/read", tokenB, "PUT", { version: 1 })).status,
    404,
  );
  assert.equal(
    (
      await api(path, tokenB, "PUT", {
        ...draft,
        visibility: "workspace",
        version: 1,
      })
    ).status,
    400,
  );

  const publisherId = (
    await client.query("SELECT user_id FROM sessions WHERE digest=$1", [
      createHash("sha256").update(publisher.split("=")[1]).digest("hex"),
    ])
  ).rows[0].user_id;
  await client.query("BEGIN");
  try {
    await client.query(
      "SELECT set_config('app.workspace_id',$1,true),set_config('app.user_id',$2,true)",
      [home.id, publisherId],
    );
    assert.equal(
      (await client.query("SELECT id FROM calendar_events WHERE id=$1", [id]))
        .rowCount,
      0,
    );
    assert.equal(
      (
        await client.query(
          "SELECT id FROM visible_task_link_targets WHERE id=$1",
          [id],
        )
      ).rowCount,
      0,
    );
    await client.query("SELECT set_config('app.user_id',$1,true)", [userB]);
    assert.equal(
      (
        await client.query(
          "SELECT id FROM visible_task_link_targets WHERE id=$1",
          [id],
        )
      ).rowCount,
      1,
    );
  } finally {
    await client.query("ROLLBACK");
  }

  const [first, secondEdit] = await Promise.all(
    ["First revision", "Second revision"].map((title) =>
      api(path, tokenB, "PUT", { ...draft, title, version: 1 }),
    ),
  );
  assert.deepEqual([first.status, secondEdit.status].sort(), [200, 409]);
  const cancel = { version: 2, cancelled: true };
  assert.equal((await api(path, tokenB, "PUT", cancel)).status, 200);
  assert.equal((await api(path, tokenB, "PUT", cancel)).status, 200);
  assert.equal((await (await api(path, tokenB)).json()).cancelled, true);
  assert.ok(
    !(
      await (await api(root + "/calendar/notifications", tokenB)).json()
    ).items.some((row) => row.event_id === id),
  );
  const overview = await (await api(root + "/overview", tokenB)).json();
  assert.ok(!overview.invitations.some((row) => row.id === id));
  assert.ok(!overview.calendarUpdates.some((row) => row.id === id));

  const now = Math.floor(Date.now() / 1000) * 1000;
  const planned = await api(route, tokenB, "POST", {
    visibility: "personal",
    title: "Private timed reminder",
    kind: "timed",
    starts_at: new Date(now + 300_000).toISOString(),
    ends_at: new Date(now + 600_000).toISOString(),
    time_zone: "Europe/Rome",
  });
  assert.equal(planned.status, 201);
  const { id: reminderId } = await planned.json();
  const containsReminder = async (token) =>
    (await (await api(root + "/calendar/reminders", token)).json()).some(
      (item) => item.id === reminderId,
    );
  assert.ok(await containsReminder(tokenB));
  assert.ok(!(await containsReminder(publisher)));
  const containsUpcoming = async (token) =>
    (await (await api(root + "/overview", token)).json()).upcomingEvents.some(
      (item) => item.id === reminderId,
    );
  assert.ok(await containsUpcoming(tokenB));
  assert.ok(!(await containsUpcoming(publisher)));
  const { name, timezone, version } = await (await api("me", tokenB)).json();
  const mute = await api("me/profile", tokenB, "PUT", {
    name,
    timezone,
    version,
    event_reminders: false,
  });
  assert.equal(mute.status, 200);
  assert.ok(!(await containsReminder(tokenB)));
  const unmute = await api("me/profile", tokenB, "PUT", {
    ...(await mute.json()),
    event_reminders: true,
  });
  assert.equal(unmute.status, 200);
  assert.ok(await containsReminder(tokenB));
  const savedProfile = await unmute.json();
  const updateReminder = (profile, preferences) =>
    api("me/profile", tokenB, "PUT", { ...profile, ...preferences });
  const shortWindow = await updateReminder(savedProfile, {
    event_reminder_minutes: 1,
  });
  assert.equal(shortWindow.status, 200);
  assert.ok(!(await containsReminder(tokenB)));
  const newProfile = await shortWindow.json();
  assert.equal(
    (
      await updateReminder(newProfile, {
        event_quiet_hours: { start: "08:00", end: "08:00" },
      })
    ).status,
    400,
  );
  assert.equal(
    (await updateReminder(newProfile, { event_reminder_minutes: 1441 })).status,
    400,
  );
  const {
    rows: [{ hour }],
  } = await client.query(
    "SELECT extract(hour FROM now() AT TIME ZONE $1)::int AS hour",
    [timezone],
  );
  const time = (hour) => `${String((hour + 24) % 24).padStart(2, "0")}:00`;
  const quietHours = { start: time(hour - 1), end: time(hour + 2) };
  const quiet = await updateReminder(newProfile, {
    event_reminder_minutes: 45,
    event_quiet_hours: quietHours,
  });
  assert.equal(quiet.status, 200);
  const quietProfile = await quiet.json();
  assert.deepEqual(quietProfile.event_quiet_hours, quietHours);
  assert.ok(!(await containsReminder(tokenB)));
  assert.ok(await containsUpcoming(tokenB));
  const legacy = await updateReminder(
    { name, timezone, version: quietProfile.version },
    {},
  );
  assert.equal(legacy.status, 200);
  const retained = await legacy.json();
  assert.deepEqual(retained.event_quiet_hours, quietHours);
  assert.equal(retained.event_reminder_minutes, 45);
  assert.ok(!(await containsReminder(tokenB)));
  assert.equal(
    (await updateReminder(retained, { event_quiet_hours: null })).status,
    200,
  );
  assert.ok(await containsReminder(tokenB));
  const timedPath = route + "/" + reminderId;
  assert.equal(
    (await api(timedPath, tokenB, "PUT", { version: 1, cancelled: true }))
      .status,
    200,
  );
  assert.ok(!(await containsReminder(tokenB)));
  assert.ok(!(await containsUpcoming(tokenB)));
});

test("CAL-01/02 · workspace events require a publisher grant and live workspace access", async () => {
  const organizer = await signup();
  const [home, other] = (await (await api("me", organizer)).json()).workspaces;
  const root = "workspaces/" + home.id;
  const late = await signup();
  const identity = async (token) =>
    (
      await client.query("SELECT user_id FROM sessions WHERE digest=$1", [
        createHash("sha256").update(token.split("=")[1]).digest("hex"),
      ])
    ).rows[0].user_id;
  const joinWorkspace = (id) =>
    client.query(
      "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
      [home.id, id],
    );
  await joinWorkspace(userB);
  const calendar = root + "/calendar/events";
  const day = "2027-09-05";
  const draft = {
    visibility: "workspace",
    title: "Company review",
    event_day: day,
    description: "",
  };
  const overview = async (actor) =>
    await (await api(root + "/overview", actor)).json();
  assert.equal((await overview(organizer)).canPublishWorkspaceEvent, true);
  assert.equal((await overview(tokenB)).canPublishWorkspaceEvent, false);
  assert.equal((await api(calendar, tokenB, "POST", draft)).status, 403);
  assert.equal(
    (
      await api(calendar, organizer, "POST", {
        ...draft,
        project_id: randomUUID(),
      })
    ).status,
    400,
  );
  const published = await api(calendar, organizer, "POST", draft);
  assert.equal(published.status, 201);
  const { id } = await published.json();
  const path = calendar + "/" + id;
  const detail = async (actor) => {
    const response = await api(path, actor);
    assert.equal(response.status, 200);
    return response.json();
  };
  const invitation = await detail(tokenB);
  assert.deepEqual(
    [
      invitation.visibility,
      invitation.project_id,
      invitation.response,
      invitation.can_edit,
    ],
    ["workspace", null, "pending", false],
  );
  assert.ok(
    (await overview(tokenB)).invitations.some(
      (entry) => entry.id === id && entry.project_id === null,
    ),
  );
  assert.equal(
    (
      await api(path + "/rsvp", tokenB, "PUT", {
        response: "accepted",
        version: invitation.version,
      })
    ).status,
    200,
  );
  assert.equal((await api(path, late)).status, 403);
  const lateId = await identity(late);
  await joinWorkspace(lateId);
  const lateView = await detail(late);
  assert.equal(lateView.response, null);
  const listing = await (
    await api(calendar + "?from=" + day + "&to=" + day, late)
  ).json();
  assert.ok(listing.some((entry) => entry.id === id));
  assert.equal(
    (
      await api(path + "/rsvp", late, "PUT", {
        response: "accepted",
        version: 1,
      })
    ).status,
    404,
  );
  assert.equal(
    (await api("workspaces/" + other.id + "/calendar/events/" + id, organizer))
      .status,
    404,
  );
  assert.equal(
    (
      await api(path, organizer, "PUT", {
        ...draft,
        title: "Revised company review",
        version: 1,
      })
    ).status,
    200,
  );
  assert.equal((await detail(late)).title, "Revised company review");
  const cancel = { version: 2, cancelled: true };
  assert.equal((await api(path, organizer, "PUT", cancel)).status, 200);
  assert.equal((await api(path, organizer, "PUT", cancel)).status, 200);
  assert.equal((await detail(tokenB)).cancelled, true);
  const history = async (actor) => {
    const response = await api(root + "/calendar/notifications", actor);
    assert.equal(response.status, 200);
    return (await response.json()).items.filter((row) => row.event_id === id);
  };
  assert.deepEqual(
    (await history(tokenB)).map((row) => row.kind),
    ["cancelled", "updated", "invitation"],
  );
  assert.deepEqual(await history(late), []);

  const config = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const admin = new pg.Client({
    host: "127.0.0.1",
    port: 24318,
    database: "postgres",
    user: "local_owner",
    password: config.admin,
  });
  await admin.connect();
  try {
    await admin.query(
      "DELETE FROM workspace_calendar_publishers WHERE workspace_id=$1 AND user_id=$2",
      [home.id, await identity(organizer)],
    );
    assert.equal((await detail(organizer)).can_edit, false);
    assert.equal((await api(path, organizer, "PUT", cancel)).status, 403);
    await admin.query(
      "UPDATE memberships SET active=false WHERE workspace_id=$1 AND user_id=$2",
      [home.id, lateId],
    );
    assert.equal((await api(path, late)).status, 403);
    await admin.query(
      "DELETE FROM workspace_modules WHERE workspace_id=$1 AND module='calendar'",
      [home.id],
    );
    assert.equal((await api(path, tokenB)).status, 403);
  } finally {
    await admin.end();
  }
});

test("OWN-06 · project dashboard templates require live membership and publication authority", async () => {
  let publisher = await signup();
  const member = await signup();
  const profile = await (await api("me", publisher)).json();
  const [home, other] = profile.workspaces;
  const memberId = (await (await api("me", member)).json()).account_id;
  const project = (
    await (await api("workspaces/" + home.id + "/overview", publisher)).json()
  ).projects[0].id;
  const path = (workspace) =>
    `workspaces/${workspace}/projects/${project}/overview-template`;
  const read = (actor) => api(path(home.id), actor);
  const publish = (actor, widgets, revision) =>
    api(path(home.id), actor, "PUT", { widgets, revision });
  const credentials = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const admin = new pg.Client({
    host: "127.0.0.1",
    port: 24318,
    database: "postgres",
    user: "local_owner",
    password: credentials.admin,
  });
  await admin.connect();
  try {
    assert.equal((await read(member)).status, 403);
    await admin.query(
      "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
      [home.id, memberId],
    );
    assert.equal((await read(member)).status, 404);
    await admin.query(
      "INSERT INTO project_members(workspace_id,project_id,user_id) VALUES($1,$2,$3)",
      [home.id, project, memberId],
    );
    assert.deepEqual(await (await read(member)).json(), {
      widgets: null,
      revision: 0,
      can_publish: false,
    });
    const widgets = ["projects", "tasks"];
    assert.equal((await publish(member, widgets, 0)).status, 403);
    await assert.rejects(
      client.query("INSERT INTO project_dashboard_templates DEFAULT VALUES"),
      { code: "42501" },
    );
    await admin.query(
      "UPDATE sessions SET membership_mfa=false WHERE user_id=$1",
      [profile.account_id],
    );
    assert.equal((await publish(publisher, widgets, 0)).status, 428);
    const confirmed = await api("auth/local/confirm", publisher, "POST");
    assert.equal(confirmed.status, 204);
    publisher = confirmed.headers.get("set-cookie").split(";")[0];
    const replies = await Promise.all([
      publish(publisher, widgets, 0),
      publish(publisher, ["events"], 0),
    ]);
    assert.deepEqual(replies.map(({ status }) => status).sort(), [200, 409]);
    const saved = await replies.find(({ ok }) => ok).json();
    assert.deepEqual(await (await read(member)).json(), {
      ...saved,
      can_publish: false,
    });
    assert.deepEqual(
      await (await publish(publisher, saved.widgets, 0)).json(),
      saved,
    );
    assert.equal((await api(path(other.id), publisher)).status, 404);
    await admin.query(
      "DELETE FROM project_members WHERE workspace_id=$1 AND project_id=$2 AND user_id=$3",
      [home.id, project, memberId],
    );
    assert.equal((await read(member)).status, 404);
    assert.deepEqual(await (await publish(publisher, null, 1)).json(), {
      widgets: null,
      revision: 2,
      can_publish: true,
    });
  } finally {
    await admin.end();
  }
});

test("DASH-03 / §5.12 P0 · metrics follow current workload, civil dates and storage delegation", async () => {
  const owner = await signup(),
    peer = await signup();
  const profile = await (await api("me", owner)).json();
  const [home, other] = profile.workspaces;
  const zone = "Pacific/Kiritimati";
  assert.equal(
    (
      await api("me/profile", owner, "PUT", {
        name: profile.name,
        timezone: zone,
        version: profile.version,
      })
    ).status,
    200,
  );
  const base = "workspaces/" + home.id;
  const getOverview = async (token) => {
    const response = await api(base + "/overview", token);
    assert.equal(response.status, 200);
    return response.json();
  };
  const baseline = await getOverview(owner);
  assert.deepEqual(baseline.metrics.members, {
    registered: 2,
    active: 2,
    suspended: 0,
    revoked: 0,
  });
  assert.equal(baseline.metrics.pendingInvitations, 0);
  const inviteRoute = base + "/admin/invitations";
  const invitation = await api(inviteRoute, owner, "POST", {
    email: "metric-invite@example.invalid",
  });
  assert.equal(invitation.status, 201);
  const { id: pendingId, url: inviteUrl, code } = await invitation.json();
  assert.equal((await getOverview(owner)).metrics.pendingInvitations, 1);
  // The holder of the link reads who invites them and where, before signing in.
  const card = (token) => api("auth/invitation/details", "", "POST", { token });
  const secret = new URL(inviteUrl).hash.slice(1);
  const details = await card(secret);
  assert.equal(details.status, 200);
  const { expiresAt, ...told } = await details.json();
  assert.ok(new Date(expiresAt) > new Date());
  assert.deepEqual(Object.keys(told).sort(), ["email", "inviter", "workspace"]);
  assert.equal(told.workspace, home.name);
  assert.equal(told.email, "m•••@example.invalid");
  assert.equal((await card("0".repeat(64))).status, 403);
  assert.equal((await card("short")).status, 400);
  // The short code opens the same invitation as the link.
  assert.match(code, /^[0-9A-HJKMNP-TV-Z]{8}$/);
  const read = await card(code);
  assert.equal(read.status, 200);
  assert.deepEqual(await read.json(), { ...told, expiresAt });
  assert.equal((await card("00000000")).status, 403);
  assert.equal((await card(code.toLowerCase() + "i")).status, 400);
  assert.equal(
    (await api(inviteRoute + "/" + pendingId, owner, "DELETE")).status,
    204,
  );
  assert.equal((await card(secret)).status, 403);
  assert.equal((await card(code)).status, 403);
  // Local development has no provider, so the invitation makes the account.
  const accept = (token) => api("auth/invitation", "", "POST", { token });
  const second = await api(inviteRoute, owner, "POST", {
    email: "ada.newcomer@example.invalid",
  });
  const { code: usable, url: usableUrl } = await second.json();
  assert.equal((await accept(code)).status, 403);
  const accepted = await accept(usable);
  assert.equal(accepted.status, 201);
  assert.deepEqual(await accepted.json(), { authorizationUrl: "/" });
  const newcomer = accepted.headers.get("set-cookie").split(";")[0];
  const joined = await (await api("me", newcomer)).json();
  assert.equal(joined.name, "Ada Newcomer");
  assert.deepEqual(
    joined.workspaces.map(({ id }) => id),
    [home.id],
  );
  assert.equal((await api(inviteRoute, newcomer)).status, 403);
  // It works once, by either way.
  assert.equal((await accept(usable)).status, 403);
  assert.equal((await accept(new URL(usableUrl).hash.slice(1))).status, 403);
  assert.equal((await getOverview(owner)).metrics.pendingInvitations, 0);
  const { dueFrom, dueThrough } = baseline.metrics.tasks;
  const shift = (day, days) => {
    const date = new Date(day + "T12:00:00Z");
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  };
  assert.equal(
    dueFrom,
    new Intl.DateTimeFormat("sv-SE", {
      timeZone: zone,
      dateStyle: "short",
    }).format(new Date(baseline.metrics.snapshotAt)),
  );
  assert.equal(dueThrough, shift(dueFrom, 6));
  const create = async (due) => {
    const response = await api(base + "/tasks", owner, "POST", {
      project_id: baseline.projects[0].id,
      title: "Metric scope fixture",
      due,
      priority: "Media",
    });
    assert.equal(response.status, 201);
    return (await response.json()).id;
  };
  await create(shift(dueFrom, -1));
  await create(dueFrom);
  await create(dueThrough);
  await create(shift(dueThrough, 1));
  for (const status of ["done", "cancelled"]) {
    const id = await create(dueFrom);
    assert.equal(
      (await api(base + "/tasks/" + id, owner, "PATCH", { version: 1, status }))
        .status,
      200,
    );
  }
  const latest = await getOverview(owner);
  assert.equal(latest.metrics.projects, latest.projects.length);
  assert.deepEqual(latest.metrics.tasks, {
    open: baseline.metrics.tasks.open + 4,
    completed: baseline.metrics.tasks.completed + 1,
    dueSoon: baseline.metrics.tasks.dueSoon + 2,
    dueFrom,
    dueThrough,
  });
  assert.equal((await api(base + "/overview", peer)).status, 403);
  const {
    rows: [session],
  } = await client.query("SELECT user_id FROM sessions WHERE digest=$1", [
    createHash("sha256").update(peer.split("=")[1]).digest("hex"),
  ]);
  await client.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [home.id, session.user_id],
  );
  const peerView = await getOverview(peer);
  assert.equal(peerView.metrics.projects, latest.metrics.projects);
  assert.deepEqual(
    [
      peerView.metrics.tasks.open,
      peerView.metrics.tasks.completed,
      peerView.metrics.tasks.dueSoon,
    ],
    [0, 0, 0],
  );
  assert.equal(peerView.metrics.storage, null);
  assert.equal(peerView.metrics.members, null);
  assert.equal(peerView.metrics.pendingInvitations, null);
  const layoutPath = base + "/overview/layout";
  const layout = { widgets: ["deadlines", "activity"], revision: 0 };
  const firstLayout = await api(layoutPath, owner, "PUT", layout);
  assert.equal(firstLayout.status, 200);
  const persistedLayout = { ...layout, revision: 1 };
  assert.deepEqual(await firstLayout.json(), persistedLayout);
  assert.deepEqual((await getOverview(owner)).layout, persistedLayout);
  assert.deepEqual((await getOverview(peer)).layout, baseline.layout);
  assert.deepEqual(
    (await (await api(`workspaces/${other.id}/overview`, owner)).json()).layout,
    baseline.layout,
  );
  assert.equal(
    (
      await api(layoutPath, owner, "PUT", {
        ...layout,
        widgets: ["activity", "activity"],
      })
    ).status,
    400,
  );
  assert.deepEqual(
    await (await api(layoutPath, owner, "PUT", layout)).json(),
    persistedLayout,
  );
  const conflictingLayouts = await Promise.all([
    api(layoutPath, owner, "PUT", { widgets: [], revision: 1 }),
    api(layoutPath, owner, "PUT", { widgets: ["projects"], revision: 1 }),
  ]);
  assert.deepEqual(
    conflictingLayouts.map((response) => response.status).sort(),
    [200, 409],
  );
  const cards = [
    "stock",
    "states",
    "load",
    "progress",
    "spending",
    "rhythm",
    "time",
    "space",
    "people",
  ];
  const arranged = await api(layoutPath, owner, "PUT", {
    widgets: cards,
    revision: 2,
  });
  assert.deepEqual(await arranged.json(), { widgets: cards, revision: 3 });
  assert.equal(
    (
      await api(layoutPath, owner, "PUT", {
        widgets: ["states", "unknown"],
        revision: 3,
      })
    ).status,
    400,
  );

  const report = `${base}/overview/reports?from=${dueFrom}&through=${dueThrough}&project=${baseline.projects[0].id}`;
  const scoped = await api(report, owner);
  assert.equal(scoped.status, 200);
  const totals = await scoped.json();
  assert.ok(totals.created >= 6);
  assert.ok(totals.completed >= 1);
  assert.ok(totals.scheduled >= 4);
  assert.deepEqual(await (await api(report, peer)).json(), {
    created: 0,
    completed: 0,
    scheduled: 0,
    estimated_minutes: "0",
  });
  const grouped = await api(report + "&group=day", owner);
  assert.equal(grouped.status, 200);
  const { daily, ...groupedTotals } = await grouped.json();
  assert.deepEqual(groupedTotals, totals);
  assert.equal(daily[0].day, dueFrom);
  assert.equal(daily.at(-1).day, dueThrough);
  assert.equal(
    daily.length,
    (Date.parse(dueThrough) - Date.parse(dueFrom)) / 86400000 + 1,
  );
  for (const field of ["created", "completed", "scheduled"])
    assert.equal(
      daily.reduce((sum, day) => sum + day[field], 0),
      totals[field],
    );
  assert.equal(
    daily.reduce((sum, day) => sum + BigInt(day.estimated_minutes), 0n),
    BigInt(totals.estimated_minutes),
  );
  const peerDaily = (await (await api(report + "&group=day", peer)).json())
    .daily;
  assert.equal(peerDaily.length, daily.length);
  assert.ok(
    peerDaily.every(
      (day) =>
        !day.created &&
        !day.completed &&
        !day.scheduled &&
        day.estimated_minutes === "0",
    ),
  );
  assert.equal((await api(report + "&group=month", owner)).status, 400);
  assert.equal(
    (await api(`${report}&team=${randomUUID()}`, owner)).status,
    404,
  );
  assert.equal(
    (
      await api(
        `${base}/overview/reports?from=2026-02-31&through=${dueThrough}`,
        owner,
      )
    ).status,
    400,
  );
  assert.equal(
    (await api(report.replace(home.id, other.id), peer)).status,
    403,
  );
  assert.equal(
    (await api("workspaces/" + other.id + "/overview", peer)).status,
    403,
  );
  if (latest.modules.storage) {
    const usage = await (await api(base + "/storage/usage", owner)).json();
    assert.deepEqual(latest.metrics.storage, {
      usedBytes: usage.used_bytes,
      quotaBytes: usage.quota_bytes,
    });
    assert.equal((await api(base + "/storage/usage", peer)).status, 403);
  } else {
    assert.equal(latest.metrics.storage, null);
  }
});

test("WS-05 and ADM-06 · delegated module changes revoke access and restore existing resources", async () => {
  const operator = await signup(),
    peer = await signup();
  const [home, alternate] = (await (await api("me", operator)).json())
    .workspaces;
  const base = "workspaces/" + home.id;
  const settings = base + "/admin/modules";
  const list = (token = operator, path = settings) => api(path, token);
  const toggle = (module, enabled, revision, token = operator) =>
    api(settings + "/" + module, token, "PUT", { enabled, revision });
  const configuration = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const db = new pg.Client({
    host: "127.0.0.1",
    port: 24318,
    user: "local_owner",
    password: configuration.admin,
    database: "postgres",
  });
  const sessionDigest = (token) =>
    createHash("sha256").update(token.split("=")[1]).digest("hex");
  await db.connect();
  try {
    await db.query(
      "INSERT INTO memberships(workspace_id,user_id) SELECT $1,user_id FROM sessions WHERE digest=$2",
      [home.id, sessionDigest(peer)],
    );
    assert.equal((await list(null)).status, 401);
    assert.equal((await list(peer)).status, 403);
    assert.equal(
      (await list(peer, "workspaces/" + alternate.id + "/admin/modules"))
        .status,
      403,
    );
    assert.equal((await toggle("notes", false, 0, peer)).status, 403);
    const modules = [
      "calendar",
      "finance",
      "notes",
      "projects",
      "storage",
      "tasks",
      "warehouse",
    ];
    assert.deepEqual(
      (await (await list()).json()).modules,
      modules.map((module) => ({
        module,
        enabled: true,
        revision: 0,
        can_enable: true,
      })),
    );
    assert.equal((await toggle("unknown", false, 0)).status, 400);
    const note = await api(base + "/notes", operator, "POST", {
      title: "Workspace module canary",
      content: "Private sample",
    });
    assert.equal(note.status, 201);
    const notePath = base + "/notes/" + (await note.json()).id;
    const event = await api(base + "/calendar/events", operator, "POST", {
      title: "Workspace module event",
      event_day: "2027-03-28",
      visibility: "workspace",
    });
    assert.equal(event.status, 201);
    const eventPath = base + "/calendar/events/" + (await event.json()).id;
    assert.equal((await api(eventPath, peer)).status, 200);
    const search = async () =>
      (
        await (
          await api(base + "/search?q=module%20canary&type=notes", operator)
        ).json()
      ).items;
    assert.equal((await search()).length, 1);
    const attempts = await Promise.all([
      toggle("calendar", false, 0),
      toggle("calendar", false, 0),
    ]);
    assert.deepEqual(
      attempts.map((response) => response.status),
      [200, 200],
    );
    for (const response of attempts)
      assert.equal((await response.json()).revision, 1);
    assert.equal((await toggle("calendar", true, 0)).status, 409);
    assert.equal((await api(eventPath, peer)).status, 403);
    assert.equal((await toggle("notes", false, 0)).status, 200);
    assert.equal((await api(notePath, operator)).status, 403);
    assert.deepEqual(await search(), []);
    assert.equal((await toggle("notes", true, 1)).status, 200);
    assert.equal((await api(notePath, operator)).status, 200);
    assert.equal((await toggle("calendar", true, 1)).status, 200);
    assert.equal((await api(eventPath, peer)).status, 200);

    const overview = async (workspace = home.id) =>
      (await api("workspaces/" + workspace + "/overview", operator)).json();
    const before = await overview();
    const alternateModules = (await overview(alternate.id)).modules;
    const projectPath =
      base + "/projects/" + before.projects[0].id + "/details";
    assert.equal((await api(projectPath, operator)).status, 200);
    assert.ok(before.tasks.length);
    const financePath = base + "/finance/expenses";
    const draft = await fetch(origin + "/api/v1/" + financePath, {
      method: "POST",
      headers: {
        Origin: origin,
        Cookie: operator,
        "Content-Type": "application/json",
        "Idempotency-Key": randomUUID(),
      },
      body: JSON.stringify({
        spent_on: "2026-11-28",
        amount: "12.25",
        currency: "EUR",
        category: "Travel",
        description: "Private finance draft",
      }),
    });
    assert.equal(draft.status, 201);
    const draftPath = financePath + "/" + (await draft.json()).id;
    assert.equal((await toggle("finance", false, 0, peer)).status, 403);
    assert.equal((await toggle("finance", false, 0)).status, 200);
    assert.equal((await api(draftPath, operator)).status, 403);
    assert.equal((await api(financePath, operator)).status, 403);
    assert.equal((await toggle("finance", true, 1)).status, 200);
    assert.equal((await api(draftPath, operator)).status, 200);

    assert.equal((await api(base + "/warehouse", peer)).status, 200);
    assert.equal((await toggle("warehouse", false, 0)).status, 200);
    assert.equal((await api(base + "/warehouse", peer)).status, 403);
    assert.equal((await toggle("warehouse", true, 1)).status, 200);
    assert.equal((await api(base + "/warehouse", peer)).status, 200);

    const storagePath = base + "/storage/folders";
    const storageBefore = await api(storagePath, operator);
    assert.equal(storageBefore.status, before.modules.storage ? 200 : 403);
    assert.equal((await toggle("storage", false, 0)).status, 200);
    assert.equal((await api(storagePath, operator)).status, 403);
    assert.equal((await toggle("storage", true, 1)).status, 200);
    assert.equal(
      (await api(storagePath, operator)).status,
      storageBefore.status,
    );

    assert.equal((await toggle("tasks", false, 0)).status, 200);
    assert.deepEqual((await overview()).tasks, []);
    assert.equal((await toggle("projects", false, 0)).status, 200);
    const suspended = await overview();
    assert.deepEqual(suspended.projects, []);
    assert.equal(suspended.modules.calendar, false);
    assert.equal((await api(projectPath, operator)).status, 403);
    assert.equal((await api(eventPath, peer)).status, 403);
    assert.equal((await api(notePath, operator)).status, 200);
    assert.equal((await api(draftPath, operator)).status, 200);
    assert.equal((await toggle("tasks", true, 1)).status, 422);
    const storedCalendar = (await (await list()).json()).modules.find(
      ({ module }) => module === "calendar",
    );
    assert.deepEqual(storedCalendar, {
      module: "calendar",
      enabled: true,
      revision: 2,
      can_enable: false,
    });
    assert.equal((await toggle("projects", true, 1)).status, 200);
    assert.equal((await api(eventPath, peer)).status, 200);
    assert.equal((await toggle("tasks", true, 1)).status, 200);
    assert.deepEqual((await overview()).tasks, before.tasks);
    assert.equal((await api(projectPath, operator)).status, 200);
    assert.deepEqual((await overview(alternate.id)).modules, alternateModules);

    await db.query("UPDATE sessions SET membership_mfa=false WHERE digest=$1", [
      sessionDigest(operator),
    ]);
    assert.equal((await list()).status, 428);
    assert.equal((await toggle("calendar", false, 2)).status, 428);
    await db.query("UPDATE sessions SET membership_mfa=true WHERE digest=$1", [
      sessionDigest(operator),
    ]);
    await db.query(
      "UPDATE workspace_module_delegations SET expires_at=now() WHERE workspace_id=$1 AND module='notes'",
      [home.id],
    );
    assert.deepEqual(
      (await (await list()).json()).modules.map(({ module }) => module),
      modules.filter((module) => module !== "notes"),
    );
    assert.equal((await toggle("notes", false, 2)).status, 403);
    const audit = await db.query(
      "SELECT module,revision,enabled FROM workspace_module_changes WHERE workspace_id=$1 ORDER BY module,revision",
      [home.id],
    );
    assert.deepEqual(
      audit.rows,
      modules.flatMap((module) => [
        { module, revision: 1, enabled: false },
        { module, revision: 2, enabled: true },
      ]),
    );
    await assert.rejects(client.query("DELETE FROM workspace_module_changes"), {
      code: "42501",
    });
  } finally {
    await db.end();
  }
});

test("§5.11 P0 · workspace search filters live permissions before pagination", async () => {
  const owner = await signup();
  const [home, alternate] = (await (await api("me", owner)).json()).workspaces;
  const base = "workspaces/" + home.id;
  const marker = "SearchNeedle_42";
  const find = (actor, options) =>
    api(base + "/search?" + new URLSearchParams(options), actor);
  await client.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [home.id, userB],
  );
  const project = await api(base + "/projects", owner, "POST", {
    name: "Catalog project",
    category: "QA",
    color: "blue",
    code: marker,
  });
  assert.equal(project.status, 201);
  const projectId = (await project.json()).id;
  const task = await api(base + "/tasks", owner, "POST", {
    title: "Unlisted task",
    project_id: projectId,
    due: "2027-08-15",
    priority: "Media",
    tags: [marker],
  });
  assert.equal(task.status, 201);
  const taskId = (await task.json()).id;
  const note = await api(base + "/notes", owner, "POST", {
    title: "Unlisted page",
    content: marker,
  });
  assert.equal(note.status, 201);
  const noteId = (await note.json()).id;
  if (process.env.S3_ENDPOINT) {
    for (const parent of ["notes/" + noteId, "tasks/" + taskId]) {
      const fileId = randomUUID();
      const path = base + "/" + parent + "/attachments/" + fileId;
      assert.equal(
        (
          await api(path, owner, "PUT", {
            filename: marker + ".txt",
            data: Buffer.from("Search fixture").toString("base64"),
          })
        ).status,
        200,
      );
      const fileResults = await (
        await find(owner, { q: marker, type: "files" })
      ).json();
      assert.equal(
        fileResults.items.find((item) => item.id === fileId).downloadPath,
        "/api/v1/" + path,
      );
      assert.equal(await (await api(path, owner)).text(), "Search fixture");
      assert.equal((await api(path, tokenB)).status, 404);
    }
    assert.deepEqual(
      (await (await find(tokenB, { q: marker, type: "files" })).json()).items,
      [],
    );
  }
  const kinds = (result) => result.items.map((entry) => entry.kind);
  const own = await find(owner, { q: marker.toLowerCase() });
  assert.equal(own.status, 200);
  assert.deepEqual(kinds(await own.json()), [
    "project",
    "task",
    "note",
    ...(process.env.S3_ENDPOINT ? ["file", "file"] : []),
  ]);
  assert.deepEqual(kinds(await (await find(tokenB, { q: marker })).json()), [
    "project",
  ]);
  assert.equal(
    (await api("workspaces/" + alternate.id + "/search", tokenB)).status,
    403,
  );
  assert.equal((await find(owner, { type: "vault" })).status, 400);
  assert.equal((await find(owner, { after: "invalid" })).status, 400);
  assert.equal((await find(owner, { q: "\0" })).status, 400);
  assert.deepEqual((await (await find(owner, { q: "%" })).json()).items, []);
  const before = await (await find(owner, { type: "tasks" })).json();
  assert.equal(before.items.length, 30);
  assert.ok(before.next);
  const after = await (
    await find(owner, { type: "tasks", after: before.next })
  ).json();
  assert.ok(after.items.length > 0);
  assert.ok(
    after.items.every(
      (entry) => !before.items.some((first) => entry.id === first.id),
    ),
  );
  assert.equal(
    (await find(owner, { type: "notes", after: before.next })).status,
    400,
  );
  const grant = base + "/notes/" + noteId + "/sharing";
  assert.equal(
    (await api(grant, owner, "PUT", { scope: "workspace", revision: 0 }))
      .status,
    200,
  );
  assert.deepEqual(kinds(await (await find(tokenB, { q: marker })).json()), [
    "project",
    "note",
  ]);
  assert.equal(
    (await api(grant, owner, "PUT", { scope: "private", revision: 1 })).status,
    200,
  );
  assert.deepEqual(kinds(await (await find(tokenB, { q: marker })).json()), [
    "project",
  ]);
});

test("ADM-01 / §5.12 · delegated membership inventory is isolated and rechecks grants", async () => {
  const manager = await signup(),
    peer = await signup();
  const [home, alternate] = (await (await api("me", manager)).json())
    .workspaces;
  const managerId = (
    await client.query("SELECT user_id FROM sessions WHERE digest=$1", [
      createHash("sha256").update(manager.split("=")[1]).digest("hex"),
    ])
  ).rows[0].user_id;
  const peerId = (
    await client.query("SELECT user_id FROM sessions WHERE digest=$1", [
      createHash("sha256").update(peer.split("=")[1]).digest("hex"),
    ])
  ).rows[0].user_id;
  const route = "workspaces/" + home.id + "/admin/members";
  const overview = "workspaces/" + home.id + "/overview";
  const config = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const owner = new pg.Client({
    host: "127.0.0.1",
    port: 24318,
    user: "local_owner",
    password: config.admin,
    database: "postgres",
  });
  await owner.connect();
  try {
    await owner.query(
      "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
      [home.id, peerId],
    );
    await owner.query("INSERT INTO workspace_team_managers VALUES($1,$2)", [
      home.id,
      peerId,
    ]);
    await owner.query(
      `WITH seeded AS (
         INSERT INTO identities(issuer,subject,name)
         SELECT 'directory-test',gen_random_uuid()::text,'Inventory fixture ' || n
         FROM generate_series(1,54) n RETURNING id,name
       )
       INSERT INTO memberships(workspace_id,user_id,active)
       SELECT $1,id,name<>'Inventory fixture 54' FROM seeded`,
      [home.id],
    );
    const team = randomUUID(),
      emptyTeam = randomUUID(),
      otherTeam = randomUUID();
    await owner.query(
      "INSERT INTO workspace_teams(workspace_id,id,name) VALUES ($1,$2,'Delivery'),($1,$3,'Empty'),($4,$5,'Alternate team')",
      [home.id, team, emptyTeam, alternate.id, otherTeam],
    );
    await owner.query(
      `INSERT INTO workspace_team_members(workspace_id,team_id,user_id)
       SELECT m.workspace_id,$2,m.user_id FROM memberships m
       JOIN identities i ON i.id=m.user_id WHERE m.workspace_id=$1 AND i.issuer='directory-test'`,
      [home.id, team],
    );
    await owner.query(
      `INSERT INTO workspace_admin_roles(workspace_id,user_id)
       SELECT m.workspace_id,m.user_id FROM memberships m JOIN identities i ON i.id=m.user_id
       WHERE m.workspace_id=$1 AND i.issuer='directory-test' AND i.name='Inventory fixture 54'`,
      [home.id],
    );
    const unscoped = await client.query(
      "SELECT count(*)::int AS visible FROM workspace_member_directory",
    );
    assert.equal(unscoped.rows[0].visible, 0);
    assert.equal((await api(route)).status, 401);
    assert.equal((await api(route, peer)).status, 403);
    assert.equal(
      (await api("workspaces/" + alternate.id + "/admin/members", peer)).status,
      403,
    );
    const capabilities = async (token) =>
      (await (await api(overview, token)).json()).canReadMemberDirectory;
    assert.equal(await capabilities(manager), true);
    assert.equal(await capabilities(peer), false);
    const first = await (await api(route, manager)).json();
    assert.deepEqual(first.counts, {
      registered: 57,
      active: 56,
      suspended: 1,
      revoked: 0,
    });
    assert.equal(first.members.length, 50);
    assert.equal(first.next, first.members.at(-1).id);
    assert.deepEqual(first.teams, [
      { id: team, name: "Delivery" },
      { id: emptyTeam, name: "Empty" },
    ]);
    const teamPath = route + "?team=" + team;
    const teamFirst = await (await api(teamPath, manager)).json();
    assert.deepEqual(teamFirst.counts, first.counts);
    assert.equal(teamFirst.members.length, 50);
    const teamNext = await (
      await api(teamPath + "&after=" + teamFirst.next, manager)
    ).json();
    assert.equal(teamNext.members.length, 4);
    assert.equal(teamNext.next, null);
    assert.ok(
      [...teamFirst.members, ...teamNext.members].every(({ name }) =>
        name.startsWith("Inventory fixture "),
      ),
    );
    assert.deepEqual(
      (await (await api(route + "?team=" + emptyTeam, manager)).json()).members,
      [],
    );
    assert.equal(
      (await api(route + "?team=" + otherTeam, manager)).status,
      404,
    );
    assert.equal((await api(teamPath, peer)).status, 403);
    assert.deepEqual(Object.keys(first.members[0]).sort(), [
      "canChangeStatus",
      "id",
      "name",
      "revision",
      "role",
      "status",
    ]);
    const second = await (
      await api(route + "?after=" + first.next, manager)
    ).json();
    assert.equal(second.members.length, 7);
    assert.equal(second.next, null);
    assert.equal(
      new Set([...first.members, ...second.members].map((row) => row.id)).size,
      57,
    );
    const filtered = await (
      await api(
        teamPath + "&status=suspended&role=admin&q=FIXTURE%2054",
        manager,
      )
    ).json();
    assert.deepEqual(filtered.counts, first.counts);
    assert.deepEqual(
      filtered.members.map(({ name, status, role }) => [name, status, role]),
      [["Inventory fixture 54", "suspended", "admin"]],
    );
    assert.deepEqual(
      (
        await (
          await api(teamPath + "&role=user&q=FIXTURE%2054", manager)
        ).json()
      ).members,
      [],
    );
    assert.deepEqual(
      (await (await api(route + "?q=%25", manager)).json()).members,
      [],
    );
    for (const invalid of [
      "status=invited",
      "after=wrong",
      "q=%00",
      "team=wrong",
      "role=owner",
    ]) {
      assert.equal((await api(route + "?" + invalid, manager)).status, 400);
    }
    const other = await (
      await api("workspaces/" + alternate.id + "/admin/members", manager)
    ).json();
    assert.deepEqual(other.counts, {
      registered: 1,
      active: 1,
      suspended: 0,
      revoked: 0,
    });
    await owner.query(
      "UPDATE workspace_member_directory_readers SET expires_at=now()-interval '1 second' WHERE workspace_id=$1 AND user_id=$2",
      [home.id, managerId],
    );
    assert.equal(
      (await api(teamPath + "&after=" + teamFirst.next, manager)).status,
      403,
    );
    assert.equal(await capabilities(manager), false);
    await owner.query(
      "UPDATE workspace_member_directory_readers SET expires_at=NULL WHERE workspace_id=$1 AND user_id=$2",
      [home.id, managerId],
    );
    await owner.query(
      "DELETE FROM workspace_member_directory_readers WHERE workspace_id=$1 AND user_id=$2",
      [home.id, managerId],
    );
    assert.equal((await api(route, manager)).status, 403);
    assert.equal(
      (await api("workspaces/" + alternate.id + "/admin/members", manager))
        .status,
      200,
    );
  } finally {
    await owner.end();
  }
});

test("ADM-05 / FILE-04 · delegated usage reconciles category and lifecycle byte totals", async () => {
  const manager = await signup();
  const [home, other] = (await (await api("me", manager)).json()).workspaces;
  const root = "workspaces/" + home.id;
  const usagePath = root + "/storage/usage";
  if (!process.env.S3_ENDPOINT) {
    assert.equal((await api(usagePath, manager)).status, 403);
    return;
  }
  await client.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [home.id, userB],
  );
  const note = await api(root + "/notes", tokenB, "POST", {
    title: "Private note fixture",
    content: "Private note content",
  });
  assert.equal(note.status, 201);
  const noteId = (await note.json()).id;
  const taskId = (await (await api(root + "/overview", manager)).json())
    .tasks[0].id;
  const folderId = randomUUID();
  const folder = root + "/storage/folders/" + folderId;
  assert.equal(
    (
      await api(folder, manager, "PUT", {
        name: "Breakdown fixture",
        scope: "personal",
        access_mode: "read",
        revision: 0,
      })
    ).status,
    200,
  );
  const noteFile = root + "/notes/" + noteId + "/attachments/" + randomUUID();
  const taskFile = root + "/tasks/" + taskId + "/attachments/" + randomUUID();
  const libraryFile = folder + "/files/" + randomUUID();
  const payload = (body) => ({
    filename: "usage-fixture.txt",
    data: Buffer.from(body).toString("base64"),
  });
  assert.equal(
    (await api(noteFile, tokenB, "PUT", payload("note"))).status,
    200,
  );
  assert.equal(
    (await api(taskFile, manager, "PUT", payload("task trash"))).status,
    200,
  );
  assert.equal((await api(taskFile, manager, "DELETE")).status, 200);
  assert.equal(
    (await api(libraryFile, manager, "PUT", payload("library bytes"))).status,
    200,
  );
  assert.equal((await api(noteFile, manager)).status, 404);
  assert.equal((await api(usagePath, tokenB)).status, 403);
  assert.equal(
    (await api("workspaces/" + other.id + "/storage/usage", tokenB)).status,
    403,
  );

  const {
    rows: [{ user_id: managerId }],
  } = await client.query("SELECT user_id FROM sessions WHERE digest=$1", [
    createHash("sha256").update(manager.split("=")[1]).digest("hex"),
  ]);
  const config = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const admin = new pg.Client({
    host: "127.0.0.1",
    port: 24318,
    user: "local_owner",
    password: config.admin,
    database: "postgres",
  });
  await admin.connect();
  try {
    await admin.query(
      "INSERT INTO note_attachments(workspace_id,folder_id,owner_id,id,filename,size_bytes,digest,object_id) VALUES($1,$2,$3,$4,'pending.txt',7,$5,gen_random_uuid())",
      [home.id, folderId, managerId, randomUUID(), "0".repeat(64)],
    );
    await admin.query(
      "UPDATE note_attachments SET purging=true WHERE workspace_id=$1 AND id=$2",
      [home.id, taskFile.split("/").at(-1)],
    );
    const response = await api(usagePath, manager);
    assert.equal(response.status, 200);
    const usage = await response.json();
    const category = (category, active, reserved, trash) => ({
      category,
      used_bytes: String(active + reserved + trash),
      active_bytes: String(active),
      reserved_bytes: String(reserved),
      trash_bytes: String(trash),
    });
    assert.deepEqual(usage.categories, [
      category("notes", 4, 0, 0),
      category("tasks", 0, 0, 10),
      category("library", 13, 7, 0),
    ]);
    assert.equal(usage.used_bytes, "34");
    assert.equal(usage.days[0].used_bytes, usage.used_bytes);
    assert.equal(
      (await (await api(root + "/overview", manager)).json()).metrics.storage
        .usedBytes,
      usage.used_bytes,
    );
    assert.doesNotMatch(
      JSON.stringify(usage),
      /usage-fixture|Private note|pending\.txt/,
    );
    const otherUsage = await (
      await api("workspaces/" + other.id + "/storage/usage", manager)
    ).json();
    assert.deepEqual(
      otherUsage.categories,
      ["notes", "tasks", "library"].map((kind) => category(kind, 0, 0, 0)),
    );

    await admin.query(
      "DELETE FROM workspace_storage_managers WHERE workspace_id=$1 AND user_id=$2",
      [home.id, managerId],
    );
    assert.equal((await api(usagePath, manager)).status, 403);
    assert.equal((await api(libraryFile, manager)).status, 200);
    assert.equal(
      (await api("workspaces/" + other.id + "/storage/usage", manager)).status,
      200,
    );
  } finally {
    await admin.end();
  }
});

test("ADM-02 / AUTH-08 / AC-04 · delegated membership status is versioned, audited and workspace-local", async () => {
  let operator = await signup();
  const member = await signup();
  const outsider = await signup();
  const [home, alternate] = (await (await api("me", operator)).json())
    .workspaces;
  const originalWorkspaces = (await (await api("me", member)).json())
    .workspaces;
  const sessionDigest = (token) =>
    createHash("sha256").update(token.split("=")[1]).digest("hex");
  const identity = async (token) =>
    (
      await client.query("SELECT user_id FROM sessions WHERE digest=$1", [
        sessionDigest(token),
      ])
    ).rows[0].user_id;
  const operatorId = await identity(operator);
  const memberId = await identity(member);
  const outsiderId = await identity(outsider);
  const base = "workspaces/" + home.id;
  const directoryPath = base + "/admin/members";
  const statusPath = directoryPath + "/" + memberId + "/status";
  const change = (status, revision, actor = operator) =>
    api(statusPath, actor, "PUT", { status, revision });
  const inspect = async () =>
    (await (await api(directoryPath, operator)).json()).members.find(
      (row) => row.id === memberId,
    );
  const config = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const owner = new pg.Client({
    host: "127.0.0.1",
    port: 24318,
    database: "postgres",
    user: "local_owner",
    password: config.admin,
  });
  await owner.connect();
  try {
    await owner.query(
      "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
      [home.id, memberId],
    );
    await owner.query(
      "INSERT INTO workspace_member_directory_readers(workspace_id,user_id) VALUES($1,$2)",
      [home.id, memberId],
    );
    assert.equal((await change("suspended", 1)).status, 403);
    assert.equal((await change("suspended", 1, member)).status, 403);
    await owner.query(
      "DELETE FROM workspace_member_directory_readers WHERE workspace_id=$1 AND user_id=$2",
      [home.id, memberId],
    );
    await owner.query(
      "INSERT INTO workspace_membership_lifecycle_grants(workspace_id,operator_id,member_id) VALUES($1,$2,$3)",
      [home.id, operatorId, memberId],
    );
    assert.equal((await inspect()).canChangeStatus, true);
    assert.equal(
      (
        await api(
          directoryPath + "/" + operatorId + "/status",
          operator,
          "PUT",
          { status: "suspended", revision: 1 },
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await api(
          directoryPath + "/" + outsiderId + "/status",
          operator,
          "PUT",
          { status: "suspended", revision: 1 },
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await api(
          "workspaces/" +
            alternate.id +
            "/admin/members/" +
            memberId +
            "/status",
          operator,
          "PUT",
          { status: "suspended", revision: 1 },
        )
      ).status,
      403,
    );
    assert.equal((await change("removed", 1)).status, 400);
    await assert.rejects(
      client.query(
        "UPDATE memberships SET active=false WHERE workspace_id=$1 AND user_id=$2",
        [home.id, memberId],
      ),
      { code: "42501" },
    );
    const sql =
      "SELECT outcome FROM change_membership_status($1,$2,false,1,$3)";
    assert.equal(
      (await client.query(sql, [home.id, memberId, sessionDigest(operator)]))
        .rows[0].outcome,
      "denied",
    );
    await owner.query(
      "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE digest=$1",
      [sessionDigest(operator)],
    );
    assert.equal((await change("suspended", 1)).status, 428);
    await client.query("BEGIN");
    try {
      await client.query(
        "SELECT set_config('app.workspace_id',$1,true),set_config('app.user_id',$2,true)",
        [home.id, operatorId],
      );
      assert.equal(
        (await client.query(sql, [home.id, memberId, sessionDigest(operator)]))
          .rows[0].outcome,
        "denied",
      );
    } finally {
      await client.query("ROLLBACK");
    }
    const confirmed = await api("auth/local/confirm", operator, "POST");
    assert.equal(confirmed.status, 204);
    operator = confirmed.headers.get("set-cookie").split(";")[0];
    await owner.query(
      "UPDATE sessions SET membership_mfa=false WHERE digest=$1",
      [sessionDigest(operator)],
    );
    assert.equal((await change("suspended", 1)).status, 428);
    const verified = await api("auth/local/confirm", operator, "POST");
    assert.equal(verified.status, 204);
    operator = verified.headers.get("set-cookie").split(";")[0];

    const note = await api(base + "/notes", member, "POST", {
      title: "Membership revocation fixture",
      content: "Synthetic note",
    });
    assert.equal(note.status, 201);
    const notePath = base + "/notes/" + (await note.json()).id;
    let file;
    if (process.env.S3_ENDPOINT) {
      file = notePath + "/attachments/" + randomUUID();
      assert.equal(
        (
          await api(file, member, "PUT", {
            filename: "membership.txt",
            data: Buffer.from("Synthetic bytes").toString("base64"),
          })
        ).status,
        200,
      );
      assert.equal((await api(file, member)).status, 200);
    }
    const attempts = await Promise.all([
      change("suspended", 1),
      change("suspended", 1),
    ]);
    for (const result of attempts) {
      assert.equal(result.status, 200);
      assert.deepEqual(await result.json(), {
        status: "suspended",
        revision: 2,
      });
    }
    assert.equal((await inspect()).status, "suspended");
    for (const path of [
      base + "/overview",
      base + "/search",
      notePath,
      ...(file ? [file] : []),
    ])
      assert.equal((await api(path, member)).status, 403);
    assert.deepEqual(
      (await (await api("me", member)).json()).workspaces,
      originalWorkspaces,
    );
    assert.equal(
      (
        await api(
          "workspaces/" + originalWorkspaces[0].id + "/overview",
          member,
        )
      ).status,
      200,
    );
    assert.equal((await api(notePath, operator)).status, 404);

    assert.equal((await change("active", 1)).status, 409);
    const restored = await change("active", 2);
    assert.equal(restored.status, 200);
    assert.deepEqual(await restored.json(), { status: "active", revision: 3 });
    assert.equal((await api(notePath, member)).status, 200);
    if (file) assert.equal((await api(file, member)).status, 200);
    assert.equal((await change("suspended", 1)).status, 409);

    await owner.query(
      "UPDATE workspace_membership_lifecycle_grants SET expires_at=now()-interval '1 second' WHERE workspace_id=$1 AND operator_id=$2 AND member_id=$3",
      [home.id, operatorId, memberId],
    );
    assert.equal((await inspect()).canChangeStatus, false);
    assert.equal((await change("suspended", 3)).status, 403);
    await owner.query(
      "UPDATE workspace_membership_lifecycle_grants SET expires_at=NULL WHERE workspace_id=$1 AND operator_id=$2 AND member_id=$3",
      [home.id, operatorId, memberId],
    );
    await owner.query(
      "INSERT INTO workspace_team_managers(workspace_id,user_id) VALUES($1,$2)",
      [home.id, memberId],
    );
    assert.equal((await inspect()).canChangeStatus, false);
    assert.equal((await change("suspended", 3)).status, 403);
    await owner.query(
      "DELETE FROM workspace_team_managers WHERE workspace_id=$1 AND user_id=$2",
      [home.id, memberId],
    );
    await owner.query(
      "DELETE FROM workspace_membership_lifecycle_grants WHERE workspace_id=$1 AND operator_id=$2 AND member_id=$3",
      [home.id, operatorId, memberId],
    );
    assert.equal((await change("suspended", 3)).status, 403);

    const audit = await owner.query(
      "SELECT actor_id,revision,active FROM workspace_membership_status_events WHERE workspace_id=$1 AND member_id=$2 ORDER BY revision",
      [home.id, memberId],
    );
    assert.deepEqual(audit.rows, [
      { actor_id: operatorId, revision: 2, active: false },
      { actor_id: operatorId, revision: 3, active: true },
    ]);
    await assert.rejects(
      client.query("SELECT * FROM workspace_membership_status_events"),
      { code: "42501" },
    );
  } finally {
    await owner.end();
  }
});

test("ADM-07 / AUTH-08 / SEC-07 · membership audit reads require a live scoped grant and fresh MFA", async () => {
  const operator = await signup();
  let auditor = await signup();
  const [home, other] = (await (await api("me", operator)).json()).workspaces;
  const primary = "workspaces/" + home.id;
  const alternate = "workspaces/" + other.id;
  const directoryPath = primary + "/admin/members";
  const route = primary + "/admin/audit";
  const tokenDigest = (token) =>
    createHash("sha256").update(token.split("=")[1]).digest("hex");
  const identity = async (token) =>
    (
      await client.query("SELECT user_id FROM sessions WHERE digest=$1", [
        tokenDigest(token),
      ])
    ).rows[0].user_id;
  const operatorId = await identity(operator);
  const auditorId = await identity(auditor);
  const initial = await (await api(route, operator)).json();
  assert.deepEqual(initial, { events: [], next: null });
  const { members } = await (await api(directoryPath, operator)).json();
  const subject = members.find((entry) => entry.canChangeStatus);
  assert.ok(subject);
  const statusPath = directoryPath + "/" + subject.id + "/status";
  const change = (status, revision, actor = operator) =>
    api(statusPath, actor, "PUT", { status, revision });

  const config = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const owner = new pg.Client({
    host: "127.0.0.1",
    port: 24318,
    database: "postgres",
    user: "local_owner",
    password: config.admin,
  });
  await owner.connect();
  try {
    await owner.query(
      "DELETE FROM workspace_membership_audit_readers WHERE workspace_id=$1 AND user_id=$2",
      [home.id, operatorId],
    );
    await owner.query(
      "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
      [home.id, auditorId],
    );
    assert.equal((await api(route, operator)).status, 403);
    assert.equal((await api(route, auditor)).status, 403);
    assert.equal((await api(route)).status, 401);
    await owner.query(
      "INSERT INTO workspace_membership_audit_readers(workspace_id,user_id) VALUES($1,$2)",
      [home.id, auditorId],
    );
    const overview = await (await api(primary + "/overview", auditor)).json();
    assert.equal(overview.canReadMembershipAudit, true);
    assert.equal(overview.canReadMemberDirectory, false);
    assert.equal((await api(directoryPath, auditor)).status, 403);
    assert.equal((await change("suspended", 1, auditor)).status, 403);

    for (let revision = 1; revision <= 52; revision++) {
      const next = revision % 2 ? "suspended" : "active";
      const updated = await change(next, revision);
      assert.equal(updated.status, 200);
      assert.deepEqual(await updated.json(), {
        status: next,
        revision: revision + 1,
      });
    }
    const first = await (await api(route, auditor)).json();
    assert.equal(first.events.length, 50);
    assert.ok(first.next);
    assert.equal(first.events[0].revision, 53);
    assert.equal(first.events[0].status, "active");
    assert.equal(first.events[0].actor_id, operatorId);
    assert.equal(first.events[0].member_id, subject.id);
    assert.equal(first.events[0].member_name, subject.name);
    assert.deepEqual(Object.keys(first.events[0]).sort(), [
      "actor_id",
      "actor_name",
      "member_id",
      "member_name",
      "occurred_at",
      "revision",
      "status",
    ]);
    assert.ok(Number.isFinite(Date.parse(first.events[0].occurred_at)));
    assert.equal((await change("suspended", 53)).status, 200);
    const earlier = route + "?before=" + encodeURIComponent(first.next);
    const second = await (await api(earlier, auditor)).json();
    assert.deepEqual(
      second.events.map((item) => item.revision),
      [3, 2],
    );
    assert.equal(second.next, null);
    assert.equal(
      new Set([...first.events, ...second.events].map((item) => item.revision))
        .size,
      52,
    );
    const filtered = await (
      await api(route + "?status=suspended", auditor)
    ).json();
    assert.equal(filtered.events.length, 27);
    assert.ok(filtered.events.every((event) => event.status === "suspended"));
    assert.equal((await api(route + "?status=invalid", auditor)).status, 400);
    assert.equal((await api(route + "?before=broken", auditor)).status, 400);
    assert.equal((await api(alternate + "/admin/audit", auditor)).status, 403);
    assert.equal(
      (
        await api(
          alternate + "/admin/audit?before=" + encodeURIComponent(first.next),
          operator,
        )
      ).status,
      400,
    );
    assert.deepEqual(
      await (await api(alternate + "/admin/audit", operator)).json(),
      { events: [], next: null },
    );

    await owner.query(
      "UPDATE sessions SET membership_mfa=false WHERE digest=$1",
      [tokenDigest(auditor)],
    );
    assert.equal((await api(earlier, auditor)).status, 428);
    const refreshed = await api("auth/local/confirm", auditor, "POST");
    assert.equal(refreshed.status, 204);
    auditor = refreshed.headers.get("set-cookie").split(";")[0];
    assert.equal((await api(earlier, auditor)).status, 200);
    await owner.query(
      "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE digest=$1",
      [tokenDigest(auditor)],
    );
    assert.equal((await api(route, auditor)).status, 428);
    await owner.query(
      "UPDATE workspace_membership_audit_readers SET expires_at=now()-interval '1 second' WHERE workspace_id=$1 AND user_id=$2",
      [home.id, auditorId],
    );
    assert.equal((await api(earlier, auditor)).status, 403);
    await owner.query(
      "DELETE FROM workspace_membership_audit_readers WHERE workspace_id=$1 AND user_id=$2",
      [home.id, auditorId],
    );
    assert.equal((await api(route, auditor)).status, 403);

    await owner.query(
      "INSERT INTO workspace_membership_audit_readers(workspace_id,user_id) VALUES($1,$2)",
      [home.id, subject.id],
    );
    assert.equal((await change("active", 54)).status, 403);
    await assert.rejects(
      client.query(
        "SELECT * FROM read_workspace_membership_audit($1,$2,NULL,NULL,NULL)",
        [home.id, tokenDigest(auditor)],
      ),
      { code: "42501" },
    );
    await assert.rejects(
      client.query(
        "DELETE FROM workspace_membership_status_events WHERE workspace_id=$1",
        [home.id],
      ),
      { code: "42501" },
    );
  } finally {
    await owner.end();
  }
});

test("ADM-02 / ADM-07 / AC-04 · terminal revocation preserves the audit and other workspaces", async () => {
  const operator = await signup();
  const member = await signup();
  const [home, otherOperatorWorkspace] = (
    await (await api("me", operator)).json()
  ).workspaces;
  const otherWorkspaces = (await (await api("me", member)).json()).workspaces;
  const key = (token) =>
    createHash("sha256").update(token.split("=")[1]).digest("hex");
  const identity = async (token) =>
    (
      await client.query("SELECT user_id FROM sessions WHERE digest=$1", [
        key(token),
      ])
    ).rows[0].user_id;
  const operatorId = await identity(operator);
  const memberId = await identity(member);
  const root = "workspaces/" + home.id;
  const directoryPath = root + "/admin/members";
  const auditPath = root + "/admin/audit";
  const statusPath = directoryPath + "/" + memberId + "/status";
  const change = (status, revision, actor = operator) =>
    api(statusPath, actor, "PUT", { status, revision });
  const config = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const owner = new pg.Client({
    host: "127.0.0.1",
    port: 24318,
    database: "postgres",
    user: "local_owner",
    password: config.admin,
  });
  await owner.connect();
  try {
    await owner.query(
      "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
      [home.id, memberId],
    );
    assert.equal((await change("revoked", 1)).status, 403);
    assert.equal((await change("revoked", 1, member)).status, 403);
    await owner.query(
      "INSERT INTO workspace_membership_lifecycle_grants(workspace_id,operator_id,member_id) VALUES($1,$2,$3)",
      [home.id, operatorId, memberId],
    );
    assert.equal(
      (
        await api(
          "workspaces/" +
            otherOperatorWorkspace.id +
            "/admin/members/" +
            memberId +
            "/status",
          operator,
          "PUT",
          { status: "revoked", revision: 1 },
        )
      ).status,
      403,
    );
    const note = await api(root + "/notes", member, "POST", {
      title: "Revocation fixture",
      content: "Scoped synthetic note",
    });
    assert.equal(note.status, 201);
    const notePath = root + "/notes/" + (await note.json()).id;
    let file;
    if (process.env.S3_ENDPOINT) {
      file = notePath + "/attachments/" + randomUUID();
      assert.equal(
        (
          await api(file, member, "PUT", {
            filename: "revocation.txt",
            data: Buffer.from("Synthetic file").toString("base64"),
          })
        ).status,
        200,
      );
    }
    assert.equal((await change("suspended", 1)).status, 200);
    assert.equal((await change("revoked", 1)).status, 409);
    await owner.query(
      "UPDATE sessions SET membership_mfa=false WHERE digest=$1",
      [key(operator)],
    );
    assert.equal((await change("revoked", 2)).status, 428);
    await owner.query(
      "UPDATE sessions SET membership_mfa=true WHERE digest=$1",
      [key(operator)],
    );
    const duplicate = await Promise.all([
      change("revoked", 2),
      change("revoked", 2),
    ]);
    for (const result of duplicate) {
      assert.equal(result.status, 200);
      assert.deepEqual(await result.json(), { status: "revoked", revision: 3 });
    }
    for (const status of ["active", "suspended"])
      assert.equal((await change(status, 3)).status, 409);
    await assert.rejects(
      owner.query(
        "UPDATE memberships SET active=true,revoked_at=NULL WHERE workspace_id=$1 AND user_id=$2",
        [home.id, memberId],
      ),
      { code: "23514" },
    );

    const revoked = await (
      await api(directoryPath + "?status=revoked", operator)
    ).json();
    assert.deepEqual(revoked.counts, {
      registered: 3,
      active: 2,
      suspended: 0,
      revoked: 1,
    });
    assert.deepEqual(
      revoked.members.map(({ id, status, revision, canChangeStatus }) => [
        id,
        status,
        revision,
        canChangeStatus,
      ]),
      [[memberId, "revoked", 3, false]],
    );
    assert.deepEqual(
      (await (await api(directoryPath + "?status=suspended", operator)).json())
        .members,
      [],
    );
    for (const path of [
      root + "/overview",
      root + "/search",
      notePath,
      ...(file ? [file] : []),
    ])
      assert.equal((await api(path, member)).status, 403);
    assert.deepEqual(
      (await (await api("me", member)).json()).workspaces,
      otherWorkspaces,
    );
    assert.equal(
      (await api("workspaces/" + otherWorkspaces[0].id + "/overview", member))
        .status,
      200,
    );

    const logged = await (await api(auditPath, operator)).json();
    assert.deepEqual(
      logged.events.map((event) => [
        event.actor_id,
        event.member_id,
        event.status,
        event.revision,
      ]),
      [
        [operatorId, memberId, "revoked", 3],
        [operatorId, memberId, "suspended", 2],
      ],
    );
    const report = await (
      await api(auditPath + "?status=revoked", operator)
    ).json();
    assert.deepEqual(report.events, [logged.events[0]]);
    await client.query("BEGIN");
    try {
      await client.query(
        "SELECT set_config('app.workspace_id',$1,true),set_config('app.user_id',$2,true)",
        [home.id, operatorId],
      );
      const legacyAudit = await client.query(
        "SELECT status FROM read_workspace_membership_audit($1,$2,NULL,NULL,NULL)",
        [home.id, key(operator)],
      );
      assert.deepEqual(legacyAudit.rows, [{ status: "suspended" }]);
      const legacyChange = await client.query(
        "SELECT outcome FROM change_membership_status($1,$2,true,3,$3)",
        [home.id, memberId, key(operator)],
      );
      assert.equal(legacyChange.rows[0].outcome, "conflict");
    } finally {
      await client.query("ROLLBACK");
    }
    const demo = (
      await (await api(directoryPath, operator)).json()
    ).members.find((row) => row.name === "Collaboratore demo");
    const direct = await api(
      directoryPath + "/" + demo.id + "/status",
      operator,
      "PUT",
      { status: "revoked", revision: demo.revision },
    );
    assert.equal(direct.status, 200);
    assert.deepEqual(await direct.json(), {
      status: "revoked",
      revision: demo.revision + 1,
    });
  } finally {
    await owner.end();
  }
});

test("AUTH-02 / ADM-01/02 · invitation issuance, listing and cancellation stay in the workspace", async () => {
  const operator = await signup();
  const peer = await signup();
  const [home, other] = (await (await api("me", operator)).json()).workspaces;
  const root = "workspaces/" + home.id;
  const route = root + "/admin/invitations";
  const email = "Invitee+QA@example.invalid";
  const sessionDigest = (token) =>
    createHash("sha256").update(token.split("=")[1]).digest("hex");
  const peerIdentity = (
    await client.query("SELECT user_id FROM sessions WHERE digest=$1", [
      sessionDigest(peer),
    ])
  ).rows[0].user_id;
  await client.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [home.id, peerIdentity],
  );
  assert.equal((await api(route, peer)).status, 403);
  assert.equal((await api(route, peer, "POST", { email })).status, 403);
  assert.equal(
    (await api(route, operator, "POST", { email: "wrong" })).status,
    400,
  );
  const attempts = await Promise.all([
    api(route, operator, "POST", { email }),
    api(route, operator, "POST", { email }),
  ]);
  assert.deepEqual(attempts.map((result) => result.status).sort(), [201, 409]);
  const issued = await attempts.find((result) => result.status === 201).json();
  const url = new URL(issued.url);
  assert.equal(url.origin, origin);
  assert.equal(url.pathname, "/invito");
  assert.match(url.hash, /^#[0-9a-f]{64}$/);
  const secret = url.hash.slice(1);
  const secretDigest = createHash("sha256").update(secret).digest("hex");
  assert.equal(
    (
      await client.query(
        "SELECT can_start_workspace_invitation($1) AS allowed",
        [secretDigest],
      )
    ).rows[0].allowed,
    true,
  );
  assert.equal(
    (await api("auth/invitation", null, "POST", { token: "0".repeat(64) }))
      .status,
    403,
  );
  const listing = await (await api(route, operator)).json();
  assert.equal(listing.pending, 1);
  assert.deepEqual(Object.keys(listing.invitations[0]).sort(), [
    "email",
    "expiresAt",
    "id",
    "issuedAt",
    "status",
  ]);
  assert.equal(listing.invitations[0].email, email.toLowerCase());
  assert.equal(listing.invitations[0].status, "pending");
  assert.equal(
    Date.parse(listing.invitations[0].expiresAt) -
      Date.parse(listing.invitations[0].issuedAt),
    86_400_000,
  );
  assert.equal(
    (
      await api(
        "workspaces/" + other.id + "/admin/invitations/" + issued.id,
        operator,
        "DELETE",
      )
    ).status,
    404,
  );
  assert.equal(
    (await api(route + "/" + issued.id, operator, "DELETE")).status,
    204,
  );
  assert.equal(
    (
      await client.query(
        "SELECT can_start_workspace_invitation($1) AS allowed",
        [secretDigest],
      )
    ).rows[0].allowed,
    false,
  );
  assert.equal(
    (await (await api(route, operator)).json()).invitations[0].status,
    "cancelled",
  );
  const next = await api(route, operator, "POST", { email });
  assert.equal(next.status, 201);
  const { id, url: expirationLink } = await next.json();
  const config = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const owner = new pg.Client({
    host: "127.0.0.1",
    port: 24318,
    database: "postgres",
    user: "local_owner",
    password: config.admin,
  });
  await owner.connect();
  try {
    await owner.query(
      "UPDATE workspace_invitations SET expires_at=now()-interval '1 second' WHERE workspace_id=$1 AND id=$2",
      [home.id, id],
    );
    const expired = await (await api(route, operator)).json();
    assert.equal(expired.pending, 0);
    assert.equal(
      expired.invitations.find((invitation) => invitation.id === id).status,
      "expired",
    );
    const canStart = async (link) =>
      (
        await client.query(
          "SELECT can_start_workspace_invitation($1) AS allowed",
          [
            createHash("sha256")
              .update(new URL(link).hash.slice(1))
              .digest("hex"),
          ],
        )
      ).rows[0].allowed;
    assert.equal(await canStart(expirationLink), false);
    const replacement = await api(route, operator, "POST", { email });
    assert.equal(replacement.status, 201);
    const { url: replacementLink } = await replacement.json();
    assert.equal(await canStart(replacementLink), true);
    const overview = async () =>
      (await api(root + "/overview", operator)).json();
    assert.equal((await overview()).metrics.pendingInvitations, 1);
    await owner.query(
      "UPDATE sessions SET membership_mfa=false WHERE digest=$1",
      [sessionDigest(operator)],
    );
    assert.equal((await api(route, operator)).status, 428);
    const stale = await overview();
    assert.equal(stale.metrics.pendingInvitations, null);
    assert.ok(stale.metrics.members);
    await owner.query(
      "DELETE FROM workspace_invitation_managers g USING sessions s WHERE g.workspace_id=$1 AND g.user_id=s.user_id AND s.digest=$2",
      [home.id, sessionDigest(operator)],
    );
    assert.equal(await canStart(replacementLink), false);
    assert.equal((await api(route, operator)).status, 403);
    await assert.rejects(
      client.query("SELECT token_digest FROM workspace_invitations"),
      { code: "42501" },
    );
  } finally {
    await owner.end();
  }
});

test("ADM-01/07 · invitation filters and cursors apply to the complete authorized inventory", async () => {
  const operator = await signup();
  const peer = await signup();
  const [home, other] = (await (await api("me", operator)).json()).workspaces;
  const route = (workspace) => "workspaces/" + workspace + "/admin/invitations";
  const sessionDigest = (token) =>
    createHash("sha256").update(token.split("=")[1]).digest("hex");
  const config = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const owner = new pg.Client({
    host: "127.0.0.1",
    port: 24318,
    database: "postgres",
    user: "local_owner",
    password: config.admin,
  });
  await owner.connect();
  try {
    const {
      rows: [{ operator_id: operatorId, peer_id: peerId }],
    } = await owner.query(
      `SELECT (SELECT user_id FROM sessions WHERE digest=$1) AS operator_id,
        (SELECT user_id FROM sessions WHERE digest=$2) AS peer_id`,
      [sessionDigest(operator), sessionDigest(peer)],
    );
    await owner.query(
      "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
      [home.id, peerId],
    );
    await owner.query(
      "INSERT INTO workspace_invitation_managers(workspace_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING",
      [other.id, operatorId],
    );
    await owner.query(
      `INSERT INTO workspace_invitations(
         workspace_id,issuer_id,recipient_email,token_digest,issued_at,expires_at,
         accepted_at,accepted_by,cancelled_at)
       SELECT $1,$2::uuid,'inventory-' || n || '@example.invalid',encode(sha256(gen_random_uuid()::text::bytea),'hex'),
         now()-interval '3 hours' + CASE WHEN n<=51 THEN interval '2 hours' ELSE interval '1 hour' END,
         CASE WHEN n<=51 THEN now()+interval '1 hour' ELSE now()-interval '1 hour' END,
         CASE WHEN n=104 THEN now()-interval '90 minutes' END,
         CASE WHEN n=104 THEN $2::uuid END,
         CASE WHEN n=105 THEN now()-interval '90 minutes' END
       FROM generate_series(1,105) AS n`,
      [home.id, operatorId],
    );

    async function list(status, before) {
      const search = new URLSearchParams({ status });
      if (before) search.set("before", before);
      const response = await api(route(home.id) + "?" + search, operator);
      assert.equal(response.status, 200);
      return response.json();
    }

    const first = await list("all");
    assert.equal(first.pending, 51);
    assert.equal(first.invitations.length, 50);
    assert.ok(first.invitations.every((item) => item.status === "pending"));
    assert.ok(first.next);
    const defaultResponse = await api(route(home.id), operator);
    assert.deepEqual(await defaultResponse.json(), first);
    const next = await list("all", first.next);
    const last = await list("all", next.next);
    const entries = [
      ...first.invitations,
      ...next.invitations,
      ...last.invitations,
    ];
    assert.equal(new Set(entries.map((entry) => entry.id)).size, 105);
    assert.deepEqual(
      entries.map((entry) => entry.id),
      (
        await owner.query(
          "SELECT id FROM workspace_invitations WHERE workspace_id=$1 ORDER BY issued_at DESC,id DESC",
          [home.id],
        )
      ).rows.map((entry) => entry.id),
    );
    assert.equal(next.pending, 51);
    assert.equal(last.pending, 51);
    assert.equal(last.next, null);

    const expired = await list("expired");
    assert.equal(expired.pending, 51);
    assert.equal(expired.invitations.length, 50);
    assert.ok(expired.invitations.every((item) => item.status === "expired"));
    const expiredTail = await list("expired", expired.next);
    assert.equal(expiredTail.invitations.length, 2);
    assert.ok(
      expiredTail.invitations.every((item) => item.status === "expired"),
    );
    assert.equal(expiredTail.next, null);
    for (const status of ["accepted", "cancelled"]) {
      const filtered = await list(status);
      assert.equal(filtered.pending, 51);
      assert.deepEqual(
        filtered.invitations.map((item) => item.status),
        [status],
      );
      assert.equal(filtered.next, null);
    }

    const pending = await list("pending");
    await owner.query(
      "UPDATE workspace_invitations SET expires_at=now()-interval '1 minute' WHERE workspace_id=$1 AND id=$2",
      [home.id, pending.invitations.at(-1).id],
    );
    const pendingTail = await list("pending", pending.next);
    assert.equal(pendingTail.pending, 50);
    assert.equal(pendingTail.invitations.length, 1);
    assert.equal(pendingTail.next, null);

    const cursorQuery = "&before=" + first.next;
    assert.equal(
      (await api(route(home.id) + "?status=all" + cursorQuery, peer)).status,
      403,
    );
    assert.equal(
      (await api(route(other.id) + "?status=all" + cursorQuery, operator))
        .status,
      400,
    );
    const empty = await api(route(other.id) + "?status=expired", operator);
    assert.equal(empty.status, 200);
    assert.deepEqual(await empty.json(), {
      pending: 0,
      invitations: [],
      next: null,
    });
    for (const search of [
      "?status=all&status=expired",
      "?status=invalid",
      "?before=invalid",
      "?status=expired" + cursorQuery,
      "?before=" +
        Buffer.from([home.id, "all", randomUUID()].join(":")).toString(
          "base64url",
        ),
    ])
      assert.equal((await api(route(home.id) + search, operator)).status, 400);
    await owner.query(
      "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE digest=$1",
      [sessionDigest(operator)],
    );
    assert.equal(
      (await api(route(home.id) + "?status=all" + cursorQuery, operator))
        .status,
      428,
    );
    await owner.query(
      "UPDATE workspace_invitation_managers SET expires_at=now()-interval '1 second' WHERE workspace_id=$1 AND user_id=$2",
      [home.id, operatorId],
    );
    assert.equal(
      (await api(route(home.id) + "?status=all" + cursorQuery, operator))
        .status,
      403,
    );
  } finally {
    await owner.end();
  }
});

test("AUTH-06 · profile language and avatar are personal and survive legacy writes", async () => {
  const user = await signup();
  const peer = await signup();
  const baseline = await (await api("me", user)).json();
  const standard = {
    name: baseline.name,
    timezone: baseline.timezone,
    version: baseline.version,
  };
  assert.deepEqual(
    [baseline.language, baseline.avatar_color],
    ["en", "violet"],
  );
  for (const language of ["pt", "EN", "en-GB", "", null, ["it"]])
    assert.equal(
      (await api("me/profile", user, "PUT", { ...standard, language })).status,
      400,
      JSON.stringify(language),
    );
  assert.equal(
    (
      await api("me/profile", user, "PUT", {
        ...standard,
        avatar_color: "custom",
      })
    ).status,
    400,
  );
  const preferences = { ...standard, language: "it", avatar_color: "teal" };
  const writes = await Promise.all([
    api("me/profile", user, "PUT", preferences),
    api("me/profile", user, "PUT", preferences),
  ]);
  assert.deepEqual(
    writes.map((response) => response.status).sort(),
    [200, 409],
  );
  const update = await api("me/profile", user, "PUT", {
    name: "Legacy profile",
    timezone: baseline.timezone,
    version: baseline.version + 1,
  });
  assert.equal(update.status, 200);
  const changed = await (await api("me", user)).json();
  assert.deepEqual(
    [changed.name, changed.language, changed.avatar_color],
    ["Legacy profile", "it", "teal"],
  );
  for (const [step, language] of ["es", "fr", "de", "en"].entries()) {
    const answer = await api("me/profile", user, "PUT", {
      name: "Legacy profile",
      timezone: baseline.timezone,
      version: baseline.version + 2 + step,
      language,
    });
    assert.equal(answer.status, 200, language);
    assert.equal((await (await api("me", user)).json()).language, language);
  }
  const unchanged = await (await api("me", peer)).json();
  assert.deepEqual(
    [unchanged.language, unchanged.avatar_color],
    ["en", "violet"],
  );
});

test("Logout revokes the server session", async () => {
  assert.equal((await api("auth/logout", tokenA, "POST")).status, 204);
  assert.equal((await api("me", tokenA)).status, 401);
  assert.equal((await api("me", tokenB)).status, 200);
});
