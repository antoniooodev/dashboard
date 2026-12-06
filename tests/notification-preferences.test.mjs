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

test("AUTH-06 and §5.10 · personal notice preferences filter read paths and preserve access and receipts", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "forma-notice-preferences-"));
  const origin = "http://127.0.0.1:25742";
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
  cluster = await startLocalDatabase(directory, 25741);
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
      API_PORT: "25742",
      PUBLIC_ORIGIN: origin,
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  function api(path, cookie = "", method = "GET", body, headers = {}) {
    return fetch(origin + "/api/v1/" + path, {
      method,
      headers: {
        Origin: origin,
        Cookie: cookie,
        "Content-Type": "application/json",
        ...headers,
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
  const filtered = (source, query = "") =>
    json(inbox + "&source=" + source + query, recipient.cookie);
  const calendarPage = await filtered("calendar", "&status=unread");
  assert.equal(calendarPage.items.length, 30);
  assert.ok(calendarPage.items.every((item) => item.source === "calendar"));
  assert.match(calendarPage.next, /^calendar:/);
  const calendarLastPage = await filtered(
    "calendar",
    "&status=unread&before=" + calendarPage.next,
  );
  assert.equal(calendarLastPage.items.length, 1);
  assert.equal(calendarLastPage.items[0].source, "calendar");
  assert.equal(calendarLastPage.next, null);
  assert.deepEqual(await filtered("assignment"), {
    items: [assignment],
    next: null,
  });
  assert.deepEqual(
    (await filtered("deadline")).items.map(({ source, resource_id }) => [
      source,
      resource_id,
    ]),
    [["deadline", task]],
  );
  assert.deepEqual(await filtered("all"), initial);
  for (const query of [
    "&source=security",
    "&source=calendar&source=assignment",
    "&source=deadline&before=" + calendarPage.next,
  ])
    assert.equal((await api(inbox + query, recipient.cookie)).status, 400);
  assert.deepEqual(await json(inbox + "&source=calendar", peer.cookie), {
    items: [],
    next: null,
  });
  assert.deepEqual(
    await json(
      inbox + "&source=calendar&before=" + calendarPage.next,
      peer.cookie,
    ),
    { items: [], next: null },
  );
  assert.equal(
    (
      await api(
        "me/notifications?workspace=" + foreign + "&source=calendar",
        recipient.cookie,
      )
    ).status,
    403,
  );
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
  assert.deepEqual(await filtered("assignment", "&status=unread"), {
    items: [],
    next: null,
  });
  assert.equal((await ackCalendar()).status, 200);
  assert.deepEqual(
    (await filtered("calendar", "&before=" + calendarPage.next)).items,
    calendarLastPage.items.map((item) => ({ ...item, is_read: true })),
  );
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
  assert.deepEqual(await filtered("calendar", "&before=" + calendarPage.next), {
    items: [],
    next: null,
  });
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

  await t.test(
    "FIN-03 · claim notices are private, idempotent and live-scoped",
    async () => {
      await owner.query(
        "INSERT INTO workspace_modules VALUES($1,'finance') ON CONFLICT DO NOTHING",
        [workspace],
      );
      await owner.query(
        `INSERT INTO finance_workflow_policies(workspace_id,receipt_policy,cost_center_required,allow_cancel,allow_reimbursement)
       VALUES($1,'none',false,true,false)`,
        [workspace],
      );
      await owner.query(
        "INSERT INTO finance_allowed_currencies VALUES($1,'EUR',NULL)",
        [workspace],
      );
      await owner.query(
        `INSERT INTO finance_approver_delegations(workspace_id,user_id,expires_at,can_reimburse)
       VALUES($1,$2,now()+interval '20 minutes',false)`,
        [workspace, recipient.id],
      );
      const finance = root + "/finance/expenses";
      const noticePath = inbox + "&source=finance";
      const empty = { items: [], next: null };
      const post = (path, cookie, body, key = randomUUID()) =>
        api(path, cookie, "POST", body, { "Idempotency-Key": key });
      const draft = await post(finance, organizer.cookie, {
        spent_on: "2026-11-29",
        amount: "27.19",
        currency: "EUR",
        category: "Synthetic private category",
        description: "Synthetic confidential expense description",
      });
      assert.equal(draft.status, 201);
      const { id } = await draft.json();
      const claim = finance + "/" + id + "/claim";
      const send = { revision: 1, approver_id: recipient.id };
      const receipt = randomUUID();
      for (let attempt = 0; attempt < 2; attempt++)
        assert.equal(
          (await post(claim, organizer.cookie, send, receipt)).status,
          201,
        );
      const queue = await json(noticePath, recipient.cookie);
      assert.equal(queue.items.length, 1);
      const submitted = queue.items[0];
      assert.deepEqual(Object.keys(submitted).sort(), [
        "due",
        "event_day",
        "id",
        "is_read",
        "kind",
        "occurred_at",
        "resource_id",
        "source",
        "title",
      ]);
      assert.equal(submitted.kind, "expense_submitted");
      assert.equal(submitted.resource_id, id);
      assert.equal(submitted.title, "Richiesta di rimborso");
      assert.equal(submitted.is_read, false);
      assert.deepEqual(await json(noticePath, organizer.cookie), empty);
      assert.deepEqual(await json(noticePath, peer.cookie), empty);
      const ack = (notice, caller, scope = workspace) =>
        api(
          "me/notifications/finance/" + notice + "/read?workspace=" + scope,
          caller,
          "PUT",
        );
      assert.equal((await ack(submitted.id, peer.cookie)).status, 404);
      assert.equal(
        (await ack(submitted.id, recipient.cookie, foreign)).status,
        403,
      );
      for (let attempt = 0; attempt < 2; attempt++)
        assert.equal((await ack(submitted.id, recipient.cookie)).status, 204);
      assert.equal(
        (await json(noticePath, recipient.cookie)).items[0].is_read,
        true,
      );
      assert.deepEqual(
        await json(noticePath + "&status=unread", recipient.cookie),
        empty,
      );

      assert.equal((await update(4, { finance_notices: "false" })).status, 400);
      assert.equal((await update(4, { finance_notices: false })).status, 200);
      const legacy = await (
        await update(5, { name: "Recipient legacy profile" })
      ).json();
      assert.equal(legacy.finance_notices, false);
      assert.deepEqual(await json(noticePath, recipient.cookie), empty);
      assert.equal((await ack(submitted.id, recipient.cookie)).status, 404);
      assert.equal((await api(claim, recipient.cookie)).status, 200);
      assert.equal((await update(6, { finance_notices: true })).status, 200);
      assert.equal(
        (await json(noticePath, recipient.cookie)).items[0].is_read,
        true,
      );
      assert.equal(
        (
          await api(
            claim,
            recipient.cookie,
            "PUT",
            {
              action: "approve",
              revision: 1,
              reason: "Synthetic private approval reason",
            },
            { "Idempotency-Key": randomUUID() },
          )
        ).status,
        200,
      );
      const applicant = await json(noticePath, organizer.cookie);
      assert.equal(applicant.items.length, 1);
      assert.equal(applicant.items[0].kind, "expense_approved");
      assert.equal(applicant.items[0].is_read, false);
      assert.ok(!JSON.stringify(applicant).includes("private approval"));
      await owner.query(
        "DELETE FROM finance_approver_delegations WHERE workspace_id=$1 AND user_id=$2",
        [workspace, recipient.id],
      );
      assert.deepEqual(await json(noticePath, recipient.cookie), empty);
      assert.equal((await ack(submitted.id, recipient.cookie)).status, 404);
      assert.equal((await api(claim, recipient.cookie)).status, 404);
      assert.equal((await json(noticePath, organizer.cookie)).items.length, 1);
      await owner.query(
        "DELETE FROM workspace_modules WHERE workspace_id=$1 AND module='finance'",
        [workspace],
      );
      assert.deepEqual(await json(noticePath, organizer.cookie), empty);
      assert.equal(
        (await ack(applicant.items[0].id, organizer.cookie)).status,
        403,
      );
    },
  );
});
