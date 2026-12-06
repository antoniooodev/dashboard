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

test("CAL-02/03 · organizer changes invitations with the event revision and live access", async (t) => {
  const directory = await mkdtemp(
    join(tmpdir(), "forma-calendar-invitations-"),
  );
  const origin = "http://127.0.0.1:55874";
  let cluster, apiProcess, owner, runtime;
  t.after(async () => {
    if (apiProcess?.exitCode === null && apiProcess.signalCode === null) {
      const exited = once(apiProcess, "exit");
      apiProcess.kill();
      await exited;
    }
    await Promise.all([owner?.end(), runtime?.end()]);
    await cluster?.stop();
    await rm(directory, { recursive: true, force: true });
  });
  cluster = await startLocalDatabase(directory, 55873);
  const credentials = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const database = new URL(cluster.url);
  database.username = "local_owner";
  database.password = credentials.admin;
  owner = new pg.Client({ connectionString: database.href });
  runtime = new pg.Client({ connectionString: cluster.url });
  await Promise.all([owner.connect(), runtime.connect()]);
  apiProcess = spawn(process.execPath, ["apps/api/dist/main.js"], {
    env: {
      ...process.env,
      DATABASE_URL: cluster.url,
      NODE_ENV: "test",
      DASHBOARD_LOCAL: "1",
      API_PORT: "55874",
      PUBLIC_ORIGIN: origin,
    },
    stdio: ["ignore", "ignore", "inherit"],
  });

  function api(path, actor, method = "GET", body, headers) {
    return fetch(origin + "/api/v1/" + path, {
      method,
      headers: {
        Origin: origin,
        Cookie: actor?.cookie ?? "",
        "Content-Type": "application/json",
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  async function result(response, status = 200) {
    const res = await response;
    const data = await res.json();
    assert.equal(res.status, status, JSON.stringify(data));
    return data;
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
    const response = await api("auth/local", null, "POST");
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
    const { workspaces } = await result(api("me", { cookie }));
    return { cookie, id, workspaces };
  }
  const lead = await signIn();
  const retained = await signIn();
  const removed = await signIn();
  const added = await signIn();
  const foreign = await signIn();
  const [workspace, second] = lead.workspaces.map(({ id }) => id);
  const root = "workspaces/" + workspace;
  const events = root + "/calendar/events";
  const project = await result(
    api(root + "/projects", lead, "POST", {
      name: "Synthetic calendar project",
      category: "QA",
      color: "blue",
    }),
    201,
  );
  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES ($1,$2),($1,$3),($1,$4)",
    [workspace, retained.id, removed.id, added.id],
  );
  function member(actor, role, version) {
    return api(
      root + "/projects/" + project.id + "/members/" + actor.id,
      lead,
      "PUT",
      { role, version },
    );
  }
  await result(member(retained, "member", 0));
  await result(member(removed, "delegate", 1));
  await result(member(added, "member", 2));
  const draft = {
    title: "Project calendar review",
    description: "Original room",
    event_day: "2099-06-08",
  };
  const event = await result(
    api(events, lead, "POST", {
      ...draft,
      project_id: project.id,
      participant_ids: [retained.id, removed.id],
    }),
    201,
  );
  const path = events + "/" + event.id;
  const participants = path + "/participants";
  const respond = (actor, response, version) =>
    api(path + "/rsvp", actor, "PUT", { response, version });
  const save = (actor, version, participant_ids, changes = {}) =>
    api(path, actor, "PUT", { ...draft, version, participant_ids, ...changes });
  const notices = async (actor, source = root + "/calendar/notifications") =>
    (await result(api(source, actor))).items.filter(
      (n) => (n.event_id ?? n.resource_id) === event.id,
    );

  const roster = await result(api(participants, lead));
  assert.equal(roster.version, 1);
  assert.deepEqual(
    new Map(
      roster.participants.map(({ id, organizer, invited }) => [
        id,
        [organizer, invited],
      ]),
    ),
    new Map([
      [lead.id, [true, true]],
      [retained.id, [false, true]],
      [removed.id, [false, true]],
      [added.id, [false, false]],
    ]),
  );
  assert.equal((await api(participants, retained)).status, 403);
  assert.equal((await api(participants, removed)).status, 403);
  assert.equal((await api(participants, added)).status, 404);
  assert.equal((await api(participants, foreign)).status, 403);
  assert.equal(
    (await api(participants.replace(workspace, second), lead)).status,
    404,
  );
  assert.equal((await save(removed, 1, [removed.id])).status, 403);
  assert.equal(
    (
      await save(lead, 1, [added.id, foreign.id], {
        title: "Invalid partial update",
      })
    ).status,
    400,
  );
  assert.equal((await result(api(path, lead))).title, draft.title);
  assert.equal((await api(path, added)).status, 404);

  await runtime.query("BEGIN");
  await runtime.query(
    "SELECT set_config('app.workspace_id',$1,true),set_config('app.user_id',$2,true)",
    [workspace, lead.id],
  );
  await assert.rejects(
    runtime.query(
      "INSERT INTO calendar_invitations(workspace_id,project_id,event_id,user_id) VALUES($1,$2,$3,$4)",
      [workspace, project.id, event.id, added.id],
    ),
    { code: "42501" },
  );
  await runtime.query("ROLLBACK");

  const oldResponse = await result(respond(removed, "accepted", 1));
  await result(respond(retained, "accepted", 1));
  const [before] = await notices(removed);
  assert.equal(before.kind, "invitation");
  const revisions = await Promise.all([
    save(lead, 1, [retained.id, added.id]),
    save(lead, 1, [retained.id]),
  ]);
  assert.deepEqual(revisions.map((r) => r.status).sort(), [200, 409]);
  const updated = await result(save(lead, 2, [retained.id, added.id]));
  assert.deepEqual(
    await result(save(lead, 1, [added.id, retained.id])),
    updated,
  );
  const retainedEvent = await result(api(path, retained));
  assert.equal(retainedEvent.response, "accepted");
  assert.equal(retainedEvent.version, 2);
  assert.equal((await api(path, removed)).status, 404);
  assert.equal(
    (await respond(removed, "declined", oldResponse.version)).status,
    404,
  );
  assert.deepEqual(await notices(removed), []);
  assert.equal(
    (
      await api(
        root + "/calendar/notifications/" + before.id + "/read",
        removed,
        "PUT",
      )
    ).status,
    404,
  );
  const [currentInvitation, ...history] = await notices(added);
  assert.deepEqual(history, []);
  assert.equal(currentInvitation.kind, "invitation");
  assert.equal(currentInvitation.revision, updated.version);
  assert.equal(currentInvitation.is_read, false);
  const [inboxNotice] = await notices(
    added,
    "me/notifications?workspace=" + workspace,
  );
  assert.equal(inboxNotice.kind, "invitation");
  assert.equal(inboxNotice.id, currentInvitation.id);
  await result(
    api(
      root + "/calendar/notifications/" + currentInvitation.id + "/read",
      added,
      "PUT",
    ),
  );
  assert.equal((await notices(added))[0].is_read, true);

  const reopened = await result(
    save(lead, updated.version, [retained.id, removed.id, added.id], {
      event_day: "2099-06-09",
    }),
  );
  const readded = await result(api(path, removed));
  assert.equal(readded.response, "pending");
  assert.equal(
    (await respond(removed, "declined", oldResponse.version)).status,
    409,
  );
  const newResponse = await result(
    respond(removed, "accepted", readded.version),
  );
  assert.equal((await result(api(path, retained))).response, "pending");
  assert.deepEqual(
    (await notices(removed)).map(({ kind, revision }) => ({ kind, revision })),
    [{ kind: "invitation", revision: reopened.version }],
  );

  await result(member(removed, "removed", 3));
  await result(member(removed, "member", 4));
  assert.equal((await api(path, removed)).status, 404);
  const rebased = await result(
    save(lead, reopened.version, [retained.id, removed.id, added.id], {
      event_day: "2099-06-09",
    }),
  );
  assert.equal(
    (await respond(removed, "tentative", newResponse.version)).status,
    409,
  );
  await result(
    api(path, lead, "PUT", { version: rebased.version, cancelled: true }),
  );
  assert.equal((await api(participants, lead)).status, 409);
  assert.equal(
    (
      await api(path, lead, "PUT", {
        version: rebased.version,
        cancelled: true,
        participant_ids: [],
      })
    ).status,
    400,
  );

  await t.test(
    "CAL-02/03 · company invitations follow current organizer, publisher and directory access",
    async () => {
      const company = {
        visibility: "workspace",
        title: "Company check-in",
        description: "",
        event_day: "2099-07-09",
      };
      const created = await result(api(events, lead, "POST", company), 201);
      const companyPath = events + "/" + created.id;
      const rosterPath = companyPath + "/participants";
      const saveCompany = (actor, version, participant_ids) =>
        api(companyPath, actor, "PUT", {
          ...company,
          version,
          participant_ids,
        });
      const reply = (actor, version, response = "accepted") =>
        api(companyPath + "/rsvp", actor, "PUT", { response, version });
      const companyNotices = async (actor) =>
        (
          await result(api(root + "/calendar/notifications", actor))
        ).items.filter(({ event_id }) => event_id === created.id);
      const initial = await result(api(rosterPath, lead));
      assert.equal(initial.version, 1);
      assert.ok(
        [lead, retained, removed, added].every((actor) =>
          initial.participants.some(
            (person) => person.id === actor.id && person.invited,
          ),
        ),
      );
      assert.ok(initial.participants.every(({ id }) => id !== foreign.id));
      assert.equal((await api(rosterPath, retained)).status, 403);
      assert.equal((await api(rosterPath, foreign)).status, 403);
      assert.equal(
        (await api(rosterPath.replace(workspace, second), lead)).status,
        404,
      );
      await result(reply(retained, 1));
      const oldReply = await result(reply(removed, 1));
      assert.ok((await companyNotices(removed)).length);
      await result(saveCompany(lead, 1, [retained.id, foreign.id]), 400);
      await result(saveCompany(lead, 1, [retained.id]));
      assert.equal(
        (await result(api(companyPath, retained))).response,
        "accepted",
      );
      const uninvited = await result(api(companyPath, removed));
      assert.equal(uninvited.visibility, "workspace");
      assert.equal(uninvited.response, null);
      await result(reply(removed, oldReply.version, "declined"), 404);
      assert.deepEqual(await companyNotices(removed), []);
      await result(saveCompany(lead, 1, [retained.id, removed.id]), 409);
      const next = await result(
        saveCompany(lead, 2, [retained.id, removed.id]),
      );
      assert.deepEqual(
        await result(saveCompany(lead, 2, [removed.id, retained.id])),
        next,
      );
      assert.equal(
        (await result(api(companyPath, removed))).response,
        "pending",
      );
      await result(reply(removed, oldReply.version, "declined"), 409);
      assert.deepEqual(
        (await companyNotices(removed)).map(({ kind, revision }) => ({
          kind,
          revision,
        })),
        [{ kind: "invitation", revision: next.version }],
      );

      await owner.query(
        "DELETE FROM workspace_member_directory_readers WHERE workspace_id=$1 AND user_id=$2",
        [workspace, lead.id],
      );
      assert.equal(
        (await result(api(companyPath, lead))).can_manage_participants,
        false,
      );
      await result(api(rosterPath, lead), 403);
      await result(saveCompany(lead, next.version, []), 403);
      await owner.query(
        "INSERT INTO workspace_member_directory_readers(workspace_id,user_id) VALUES($1,$2)",
        [workspace, lead.id],
      );
      await owner.query(
        "DELETE FROM workspace_calendar_publishers WHERE workspace_id=$1 AND user_id=$2",
        [workspace, lead.id],
      );
      await result(api(rosterPath, lead), 403);
      await result(saveCompany(lead, next.version, []), 403);
      await owner.query(
        "INSERT INTO workspace_calendar_publishers VALUES($1,$2)",
        [workspace, lead.id],
      );
    },
  );

  await t.test(
    "CAL-01/02/03 · inclusive all-day dates, RSVP and visibility",
    async () => {
      const overview = () => result(api(root + "/overview", retained));
      const day = (await overview()).metrics.tasks.dueFrom;
      const offset = (days) => {
        const date = new Date(day + "T00:00:00Z");
        date.setUTCDate(date.getUTCDate() + days);
        return date.toISOString().slice(0, 10);
      };
      const range = {
        title: "Multi-day project review",
        description: "",
        event_day: offset(-1),
        last_day: offset(1),
        project_id: project.id,
        participant_ids: [retained.id],
      };
      const headers = { "Idempotency-Key": randomUUID() };
      const create = (fields, key) => api(events, lead, "POST", fields, key);
      await result(create({ ...range, last_day: offset(-2) }), 400);
      await result(create({ ...range, last_day: "2099-02-29" }), 400);
      await result(
        create({
          kind: "timed",
          project_id: project.id,
          title: range.title,
          last_day: range.last_day,
          starts_at: day + "T09:00:00Z",
          ends_at: day + "T10:00:00Z",
          time_zone: "UTC",
        }),
        400,
      );
      const created = await result(create(range, headers), 201);
      assert.deepEqual(await result(create(range, headers), 201), created);
      await result(create({ ...range, last_day: offset(2) }, headers), 409);
      const rangePath = events + "/" + created.id;
      const detail = (actor) => result(api(rangePath, actor));
      const list = (date, actor) =>
        result(api(events + "?from=" + date + "&to=" + date, actor));
      assert.equal(
        (await list(range.event_day, retained)).some(
          (e) => e.id === created.id,
        ),
        true,
      );
      assert.equal(
        (await list(day, retained)).some((e) => e.id === created.id),
        true,
      );
      assert.equal(
        (await list(range.last_day, retained)).some((e) => e.id === created.id),
        true,
      );
      assert.equal(
        (await list(offset(2), retained)).some((e) => e.id === created.id),
        false,
      );
      assert.equal(
        (await list(day, added)).some((e) => e.id === created.id),
        false,
      );
      await result(api(rangePath.replace(workspace, second), lead), 404);
      const snapshot = await overview();
      for (const entries of [snapshot.invitations, snapshot.upcomingEvents]) {
        const ongoing = entries.find((e) => e.id === created.id);
        assert.deepEqual(
          [ongoing?.event_day, ongoing?.last_day],
          [range.event_day, range.last_day],
        );
      }

      const invite = await detail(retained);
      const rsvp = (version) =>
        api(rangePath + "/rsvp", retained, "PUT", {
          response: "accepted",
          version,
        });
      const accepted = await result(rsvp(invite.version));
      const title = "Renamed multi-day project review";
      const edit = (fields) => api(rangePath, lead, "PUT", fields);
      const { version } = await result(
        edit({
          version: 1,
          title,
          description: "",
          event_day: range.event_day,
        }),
      );
      assert.equal(version, 2);
      assert.equal((await detail(retained)).last_day, range.last_day);
      assert.equal((await detail(retained)).response, "accepted");

      const extension = { ...range, title, version, last_day: offset(2) };
      assert.deepEqual(await result(edit(extension)), { version: 3 });
      assert.deepEqual(await result(edit(extension)), { version: 3 });
      assert.equal((await detail(retained)).response, "pending");
      await result(rsvp(accepted.version), 409);
      const notices = (
        await result(api(root + "/calendar/notifications", retained))
      ).items;
      assert.ok(
        notices.some(
          (notice) => notice.event_id === created.id && notice.revision === 3,
        ),
      );

      const personal = await result(
        create({
          visibility: "personal",
          title: "Private all-day dates",
          event_day: range.event_day,
          last_day: range.last_day,
        }),
        201,
      );
      const personalPath = events + "/" + personal.id;
      await result(api(personalPath, retained), 404);
      await runtime.query("BEGIN");
      try {
        await runtime.query(
          "SELECT set_config('app.workspace_id',$1,true),set_config('app.user_id',$2,true)",
          [workspace, lead.id],
        );
        const legacyRoster = await runtime.query(
          "SELECT save_project_calendar_invitees($1,$2,$3,3,$4,'',$5,NULL,NULL,NULL) AS version",
          [workspace, created.id, [retained.id], title, range.event_day],
        );
        assert.deepEqual(legacyRoster.rows, [{ version: 3 }]);
        await runtime.query("SAVEPOINT legacy_move");
        const legacyMove = await runtime.query(
          `UPDATE calendar_events SET event_day=$3
         WHERE workspace_id=$1 AND id=$2 RETURNING event_last_day`,
          [workspace, personal.id, offset(2)],
        );
        assert.deepEqual(legacyMove.rows, [{ event_last_day: null }]);
        await runtime.query("ROLLBACK TO SAVEPOINT legacy_move");
        const legacyTimed = await runtime.query(
          `UPDATE calendar_events SET event_day=NULL,starts_at=$3,ends_at=$4,time_zone='UTC'
         WHERE workspace_id=$1 AND id=$2 RETURNING event_last_day`,
          [workspace, personal.id, day + "T09:00:00Z", day + "T10:00:00Z"],
        );
        assert.deepEqual(legacyTimed.rows, [{ event_last_day: null }]);
      } finally {
        await runtime.query("ROLLBACK");
      }
      const shrink = {
        version: 1,
        title: "Private all-day dates",
        description: "",
        event_day: range.event_day,
        last_day: range.event_day,
      };
      await result(api(personalPath, lead, "PUT", shrink));
      assert.equal(
        (await result(api(personalPath, lead))).last_day,
        range.event_day,
      );
    },
  );
});
