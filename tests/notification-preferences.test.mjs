import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";
import pg from "pg";
import { startLocalDatabase } from "../scripts/local-database.mjs";

test("AUTH-06 and §5.10 · personal notice preferences filter read paths and preserve access and receipts", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "forma-notice-preferences-"));
  const origin = "http://127.0.0.1:55742";
  let cluster, child, owner;
  t.after(async () => {
    if (child?.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    await owner?.end();
    await cluster?.stop();
    await rm(directory, { recursive: true, force: true });
  });
  cluster = await startLocalDatabase(directory, 55741);
  const credentials = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const database = new URL(cluster.url);
  database.username = "local_owner";
  database.password = credentials.admin;
  owner = new pg.Client({ connectionString: database.href });
  await owner.connect();
  child = spawn(process.execPath, ["apps/api/dist/main.js"], {
    env: {
      ...process.env,
      DATABASE_URL: cluster.url,
      NODE_ENV: "test",
      DASHBOARD_LOCAL: "1",
      API_PORT: "55742",
      PUBLIC_ORIGIN: origin,
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  function api(path, cookie = "", method = "GET", body) {
    return fetch(origin + "/api/v1/" + path, {
      method,
      headers: {
        Origin: origin,
        Cookie: cookie,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  async function json(path, cookie, method, body, status = 200) {
    const response = await api(path, cookie, method, body);
    assert.equal(response.status, status, path);
    return response.json();
  }
  for (let attempt = 0; attempt < 100; attempt++) {
    if (
      await api("auth/mode").then(
        (res) => res.ok,
        () => false,
      )
    )
      break;
    await wait(100);
  }
  async function signIn() {
    const response = await api("auth/local", "", "POST");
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
    return { id, cookie, profile: await json("me", cookie) };
  }

  const organizer = await signIn();
  const recipient = await signIn();
  const peer = await signIn();
  const workspace = organizer.profile.workspaces[0].id;
  const foreign = organizer.profile.workspaces[1].id;
  for (const member of [recipient, peer])
    await owner.query(
      "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
      [workspace, member.id],
    );
  assert.equal(recipient.profile.calendar_notices, true);
  assert.equal(recipient.profile.task_assignment_notices, true);

  const root = "workspaces/" + workspace;
  const create = (path, payload) =>
    json(root + path, organizer.cookie, "POST", payload, 201);
  const read = (path) => json(root + path, recipient.cookie);
  const { id: project } = await create("/projects", {
    name: "Notification preference fixture",
    category: "QA",
    color: "blue",
  });
  const team = root + "/projects/" + project;
  await json(team + "/members/" + recipient.id, organizer.cookie, "PUT", {
    role: "member",
    version: 0,
  });

  const now = Date.now();
  const today = new Date(now).toISOString().slice(0, 10);
  const day = new Date(now + 2 * 86400000).toISOString().slice(0, 10);
  const { id: event } = await create("/calendar/events", {
    project_id: project,
    title: "Review",
    event_day: day,
  });
  const eventPath = root + "/calendar/events/" + event;
  const edit = (version) =>
    json(eventPath, organizer.cookie, "PUT", {
      title: "Review " + version,
      description: "",
      event_day: day,
      version,
    });
  for (let version = 1; version <= 30; version++) await edit(version);
  const { id: task } = await create("/tasks", {
    project_id: project,
    title: "Prepare review",
    due: today,
    priority: "Alta",
  });
  await json(root + "/tasks/" + task + "/share", organizer.cookie, "PUT", {
    version: 1,
  });
  await json(team + "/assignments/" + task, organizer.cookie, "PUT", {
    assignee_id: recipient.id,
    version: 2,
  });
  const notices = "/calendar/notifications";
  const calendar = await read(notices);
  assert.equal(calendar.items.length, 30);
  assert.equal(
    (await read(notices + "?before=" + calendar.next)).items.length,
    1,
  );
  const acknowledged = calendar.items[0];
  const inbox = "me/notifications?workspace=" + workspace;
  const list = () => json(inbox, recipient.cookie);
  const initial = await list();
  const assignment = initial.items.find(
    ({ source }) => source === "assignment",
  );
  assert.equal(assignment.resource_id, task);
  const ackAssignment = () =>
    api(
      "me/notifications/assignment/" +
        assignment.id +
        "/read?workspace=" +
        workspace,
      recipient.cookie,
      "PUT",
    );
  const ackCalendar = () =>
    api(
      root + notices + "/" + acknowledged.id + "/read",
      recipient.cookie,
      "PUT",
    );
  assert.equal((await ackAssignment()).status, 204);
  assert.equal((await ackCalendar()).status, 200);
  await edit(31);
  const overview = () => read("/overview");
  const activeOverview = await overview();
  assert.ok(activeOverview.assignments.some(({ id }) => id === task));
  assert.ok(activeOverview.invitations.some(({ id }) => id === event));
  assert.ok(activeOverview.calendarUpdates.some(({ id }) => id === event));

  const update = (version, changes) =>
    api("me/profile", recipient.cookie, "PUT", {
      name: recipient.profile.name,
      timezone: "UTC",
      version,
      ...changes,
    });
  assert.equal((await update(0, { calendar_notices: "false" })).status, 400);
  assert.equal(
    (await update(0, { task_assignment_notices: false })).status,
    200,
  );
  assert.equal((await update(0, { calendar_notices: false })).status, 409);
  assert.ok(
    (await list()).items.every(({ source }) => source !== "assignment"),
  );
  assert.ok((await read(notices)).items.length > 0);
  assert.equal((await ackAssignment()).status, 404);
  assert.deepEqual(
    await json(inbox + "&before=assignment:" + assignment.id, recipient.cookie),
    { items: [], next: null },
  );

  assert.equal((await update(1, { calendar_notices: false })).status, 200);
  const legacy = await update(2, { name: "Legacy profile update" });
  assert.equal(legacy.status, 200);
  const saved = await legacy.json();
  assert.equal(saved.calendar_notices, false);
  assert.equal(saved.task_assignment_notices, false);
  assert.deepEqual(
    (await list()).items.map(({ source }) => source),
    ["deadline"],
  );
  assert.deepEqual(await read(notices + "?before=" + calendar.next), {
    items: [],
    next: null,
  });
  assert.equal((await ackCalendar()).status, 404);
  assert.equal(
    (await api(eventPath + "/read", recipient.cookie, "PUT", { version: 32 }))
      .status,
    404,
  );
  const hiddenOverview = await overview();
  for (const source of ["assignments", "invitations", "calendarUpdates"])
    assert.deepEqual(hiddenOverview[source], []);
  assert.ok(hiddenOverview.tasks.some(({ id }) => id === task));
  assert.equal((await read("/calendar/events/" + event)).event_version, 32);
  assert.ok(
    (await json("me/notifications/security", recipient.cookie)).items.length >
      0,
  );
  assert.equal((await json("me", peer.cookie)).calendar_notices, true);
  assert.deepEqual(await json(inbox, peer.cookie), { items: [], next: null });
  assert.equal(
    (await api("me/notifications?workspace=" + foreign, recipient.cookie))
      .status,
    403,
  );

  assert.equal(
    (await update(3, { calendar_notices: true, task_assignment_notices: true }))
      .status,
    200,
  );
  const restored = await list();
  assert.equal(
    restored.items.find(({ id }) => id === assignment.id).is_read,
    true,
  );
  const history = await read(notices);
  assert.equal(
    history.items.find(({ id }) => id === acknowledged.id).is_read,
    true,
  );
  assert.equal(history.items[0].is_read, false);
  const eventState = await read("/calendar/events/" + event);
  assert.equal(
    (
      await api(eventPath + "/rsvp", recipient.cookie, "PUT", {
        response: "accepted",
        version: eventState.version,
      })
    ).status,
    200,
  );
});
