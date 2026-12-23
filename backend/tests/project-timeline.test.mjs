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

test("PROJ-03 and PROJ-04 · the project timeline follows each module's access rule", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "forma-timeline-"));
  const origin = "http://127.0.0.1:25972";
  let cluster, child, admin;
  t.after(async () => {
    if (child?.exitCode === null && child.signalCode === null) {
      const stopped = once(child, "exit");
      child.kill();
      await stopped;
    }
    await admin?.end();
    await cluster?.stop();
    await rm(directory, { recursive: true, force: true });
  });
  cluster = await startLocalDatabase(directory, 25971, { enableChat: true });
  const keys = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const adminUrl = new URL(cluster.url);
  adminUrl.username = "local_owner";
  adminUrl.password = keys.admin;
  admin = new pg.Client({ connectionString: adminUrl.href });
  await admin.connect();
  // The storage module only needs its settings here. No file is transferred.
  child = spawn(process.execPath, ["dist/main.js"], {
    env: {
      ...process.env,
      DATABASE_URL: cluster.url,
      DASHBOARD_LOCAL: "1",
      NODE_ENV: "test",
      API_PORT: "25972",
      PUBLIC_ORIGIN: origin,
      CHAT_SERVICE_ENABLED: "1",
      LOCAL_CHAT_FIXTURES: "1",
      LOCAL_MEETINGS_FIXTURES: "1",
      S3_ENDPOINT: "http://127.0.0.1:9",
      S3_BUCKET: "synthetic",
      S3_ACCESS_KEY_ID: "synthetic",
      S3_SECRET_ACCESS_KEY: "synthetic",
      CLAMAV_HOST: "127.0.0.1",
      CLAMAV_PORT: "9",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  const api = (path, actor, method = "GET", body, headers = {}) =>
    fetch(origin + "/api/v1/" + path, {
      method,
      headers: {
        origin,
        cookie: actor?.cookie ?? "",
        "content-type": "application/json",
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  for (let attempt = 0; attempt < 100; attempt++) {
    if (
      await api("auth/mode").then(
        (r) => r.ok,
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
    return {
      cookie,
      id: profile.account_id,
      workspace: profile.workspaces.find(({ name }) => name === "Studio Atlas")
        .id,
    };
  }
  const [lead, member, colleague, stranger] = [
    await signIn(),
    await signIn(),
    await signIn(),
    await signIn(),
  ];
  const w = lead.workspace;
  await admin.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2),($1,$3)",
    [w, member.id, colleague.id],
  );
  const { rows: projects } = await admin.query(
    "SELECT id FROM projects WHERE workspace_id=$1 ORDER BY name,id",
    [w],
  );
  const [project, otherProject] = projects.map(({ id }) => id);
  await admin.query(
    "UPDATE projects SET lead_id=$3 WHERE workspace_id=$1 AND id=$2",
    [w, project, lead.id],
  );
  await admin.query(
    "INSERT INTO project_members(workspace_id,project_id,user_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
    [w, project, member.id],
  );
  const base = `workspaces/${w}/projects/${project}`;
  const page = async (actor, before) => {
    const response = await api(
      base +
        "/timeline" +
        (before ? "?before=" + encodeURIComponent(before) : ""),
      actor,
    );
    assert.equal(response.status, 200);
    return response.json();
  };
  const all = async (actor) => {
    const items = [];
    let next;
    do {
      const result = await page(actor, next);
      assert.ok(result.items.length <= 40);
      items.push(...result.items);
      next = result.next;
    } while (next);
    return items;
  };
  const of = (items, kind) => items.filter((entry) => entry.kind === kind);

  const at = (minutes) =>
    new Date(Date.UTC(2026, 11, 1, 9, minutes)).toISOString();
  const [shared, thread, otherThread, claim, folder, file, meeting] =
    Array.from({ length: 7 }, randomUUID);

  // A task that the lead assigned to the member.
  await admin.query(
    `INSERT INTO tasks(workspace_id,id,owner_id,project_id,title,due,priority,shared,version,assignee_id,created_at)
     VALUES($1,$2,$3,$4,'Condivisa sintetica','2026-12-20','Alta',true,3,$5,$6)`,
    [w, shared, lead.id, project, member.id, at(1)],
  );
  await admin.query(
    `INSERT INTO assignment_events(workspace_id,project_id,task_id,version,actor_id,assignee_id,occurred_at)
     VALUES($1,$2,$3,2,$4,$5,$6)`,
    [w, project, shared, lead.id, member.id, at(2)],
  );
  await admin.query(
    `INSERT INTO task_status_history(workspace_id,task_id,task_version,actor_id,previous_status,status,changed_at)
     VALUES($1,$2,3,$3,'todo','in_review',$4)`,
    [w, shared, member.id, at(3)],
  );

  // Project messages, one of them removed, and one in another project.
  await admin.query(
    "INSERT INTO chat_threads(workspace_id,id,project_id,last_seq) VALUES($1,$2,$3,60),($1,$4,$5,1)",
    [w, thread, project, otherThread, otherProject],
  );
  await admin.query(
    "INSERT INTO chat_participants(workspace_id,thread_id,user_id) VALUES($1,$2,$3),($1,$2,$4),($1,$5,$4)",
    [w, thread, member.id, lead.id, otherThread],
  );
  await admin.query(
    `INSERT INTO chat_messages(workspace_id,thread_id,seq,author_id,client_id,body,sent_at)
     SELECT $1,$2,n,$3,gen_random_uuid(),'Messaggio ' || n,$4::timestamptz FROM generate_series(1,60) n`,
    [w, thread, member.id, at(4)],
  );
  await admin.query(
    `UPDATE chat_messages SET moderated_at=now(),moderated_by=$3 WHERE workspace_id=$1 AND thread_id=$2 AND seq=60`,
    [w, thread, lead.id],
  );
  await admin.query(
    `INSERT INTO chat_messages(workspace_id,thread_id,seq,author_id,client_id,body)
     VALUES($1,$2,1,$3,gen_random_uuid(),'Altro progetto')`,
    [w, otherThread, lead.id],
  );

  // A claim by the member that waits for the lead.
  await admin.query(
    `INSERT INTO finance_workflow_policies(workspace_id,receipt_policy,cost_center_required,allow_cancel,allow_reimbursement)
     VALUES($1,'none',false,true,true)`,
    [w],
  );
  await admin.query(
    `INSERT INTO finance_approver_delegations(workspace_id,user_id,expires_at,can_reimburse)
     VALUES($1,$2,now()+interval '1 hour',false),($1,$3,now()+interval '1 hour',false)`,
    [w, lead.id, colleague.id],
  );
  await admin.query(
    `INSERT INTO expense_drafts(workspace_id,id,owner_id,spent_on,amount,currency,category,description,project_id)
     VALUES($1,$2,$3,'2026-12-01',148.50,'EUR','Trasporti','Treno sintetico',$4)`,
    [w, claim, member.id, project],
  );
  await admin.query(
    `INSERT INTO finance_expense_claims(workspace_id,draft_id,owner_id,approver_id,draft_revision,spent_on,amount,currency,
       category,description,project_id,created_at,updated_at)
     VALUES($1,$2,$3,$4,1,'2026-12-01',148.50,'EUR','Trasporti','Treno sintetico',$5,$6,$6)`,
    [w, claim, member.id, lead.id, project, at(5)],
  );
  await admin.query(
    `INSERT INTO finance_expense_events(workspace_id,draft_id,revision,actor_id,request_id,status,occurred_at)
     VALUES($1,$2,1,$3,gen_random_uuid(),'submitted',$4)`,
    [w, claim, member.id, at(5)],
  );

  // A project file with one earlier version.
  await admin.query(
    "INSERT INTO storage_folders(workspace_id,id,name,scope,project_id,owner_id,access_mode,revision) VALUES($1,$2,'Sintetica','project',$3,$4,'edit',1)",
    [w, folder, project, lead.id],
  );
  const addFile = (id, owner, extra = [null, null, null]) =>
    admin.query(
      `INSERT INTO note_attachments(workspace_id,id,owner_id,folder_id,object_id,filename,size_bytes,digest,ready,
         reserved_at,version_of,version_number,trashed_at)
       VALUES($1,$2,$3,$4,gen_random_uuid(),'schema.pdf',10,'synthetic',true,$5,$6,$7,$8)`,
      [w, id, owner, folder, at(6), ...extra],
    );
  await addFile(file, lead.id);
  await addFile(randomUUID(), member.id, [file, 1, at(7)]);

  // A finished meeting with minutes. The colleague was never admitted.
  await admin.query(
    `INSERT INTO calendar_events(workspace_id,id,project_id,organizer_id,title,starts_at,ends_at,time_zone,meeting_only,changed_at,changed_by)
     VALUES($1,$2,$3,$4,'Punto sintetico',$5,$6,'Europe/Rome',true,$5,$4)`,
    [w, meeting, project, lead.id, at(8), at(30)],
  );
  await admin.query(
    "INSERT INTO meetings(workspace_id,id,state,started_at,ended_at) VALUES($1,$2,'ended',$3,$4)",
    [w, meeting, at(8), at(30)],
  );
  for (const [person, access] of [
    [lead, "admitted"],
    [member, "invited"],
  ]) {
    await admin.query(
      "INSERT INTO calendar_invitations(workspace_id,event_id,user_id) VALUES($1,$2,$3)",
      [w, meeting, person.id],
    );
    await admin.query(
      "INSERT INTO meeting_participants(workspace_id,meeting_id,user_id,access) VALUES($1,$2,$3,$4)",
      [w, meeting, person.id, access],
    );
  }
  await admin.query(
    "INSERT INTO meeting_minutes(workspace_id,meeting_id,revision,summary,decisions,saved_at) VALUES($1,$2,1,'','Procedere',$3)",
    [w, meeting, at(31)],
  );
  await admin.query(
    "INSERT INTO meeting_action_items(workspace_id,meeting_id,id,title) VALUES($1,$2,gen_random_uuid(),'Scrivere')",
    [w, meeting],
  );

  const leadItems = await all(lead);
  const memberItems = await all(member);

  await t.test("pages keep the order without gaps or repeats", async () => {
    assert.equal(new Set(leadItems.map(({ id }) => id)).size, leadItems.length);
    assert.deepEqual(
      leadItems.map(({ at }) => at),
      leadItems
        .map(({ at }) => at)
        .toSorted()
        .toReversed(),
    );
    // Equal instants cross the page limit.
    assert.equal(of(leadItems, "message").length, 59);
    assert.equal((await page(lead)).items.length, 40);
  });

  await t.test("tasks name the people and the change", () => {
    for (const items of [leadItems, memberItems]) {
      const own = items.filter(({ resource }) => resource.id === shared);
      assert.deepEqual(
        own.map(({ kind }) => kind),
        ["task_status", "task_assignment", "task_created"],
      );
      assert.deepEqual(own[0].detail, { from: "todo", to: "in_review" });
      assert.ok(own[0].actor && own[1].detail.assignee);
    }
    // Personal tasks of the lead stay out of the member's timeline.
    assert.ok(of(leadItems, "task_created").length > 1);
    assert.equal(of(memberItems, "task_created").length, 1);
  });

  await t.test("messages come from this project's conversation only", () => {
    const messages = of(memberItems, "message");
    assert.equal(messages.length, 59);
    assert.ok(messages.every(({ resource }) => resource.id === thread));
    assert.ok(!messages.some(({ resource }) => resource.seq === 60));
  });

  await t.test("claims reach their owner and current approver", async () => {
    for (const items of [leadItems, memberItems])
      assert.deepEqual(
        of(items, "claim").map(({ detail }) => detail),
        [{ status: "submitted", amount: "148.5", currency: "EUR" }],
      );
    await admin.query(
      "UPDATE finance_approver_delegations SET expires_at=now()-interval '1 minute' WHERE workspace_id=$1 AND user_id=$2",
      [w, lead.id],
    );
    assert.equal(of(await all(lead), "claim").length, 0);
    assert.equal(of(await all(member), "claim").length, 1);
  });

  await t.test("files show uploads and new versions", () => {
    for (const items of [leadItems, memberItems]) {
      assert.equal(of(items, "file_added").length, 1);
      const [version] = of(items, "file_version");
      assert.equal(version.resource.id, file);
      assert.equal(version.detail.version, 2);
      assert.match(version.resource.downloadPath, new RegExp(file));
    }
  });

  await t.test("minutes require admission to the meeting", () => {
    assert.deepEqual(
      of(leadItems, "meeting_minutes").map(({ detail }) => detail),
      [{ decided: true, actions: 1 }],
    );
    assert.equal(of(memberItems, "meeting_minutes").length, 0);
    const [created] = of(memberItems, "event_created");
    assert.equal(created.resource.meeting_id, meeting);
    assert.ok(created.actor);
    assert.equal(
      of(memberItems, "event_updated")[0].resource.meeting_id,
      meeting,
    );
  });

  await t.test(
    "a colleague outside the project gets no private entry",
    async () => {
      const response = await api(base + "/timeline", colleague);
      // Projects are visible in the workspace. Their contents are not.
      if (response.status === 200)
        assert.deepEqual((await response.json()).items, []);
      else assert.equal(response.status, 404);
    },
  );

  await t.test("the task list includes work assigned to others", async () => {
    const list = async (actor) => (await api(base + "/tasks", actor)).json();
    const byLead = (await list(lead)).items.find(({ id }) => id === shared);
    assert.equal(byLead.own, false);
    assert.ok(byLead.assignee);
    const mine = await list(member);
    assert.equal(mine.total, 1);
    assert.equal(mine.items[0].own, true);
  });

  await t.test("revoked membership removes the messages at once", async () => {
    const removed = await api(base + "/members/" + member.id, lead, "PUT", {
      version: 0,
      role: "removed",
    });
    assert.ok(removed.ok, await removed.text());
    const response = await api(base + "/timeline", member);
    if (response.status === 200)
      assert.equal(of((await response.json()).items, "message").length, 0);
    else assert.equal(response.status, 404);
  });

  await t.test("disabled modules contribute nothing", async () => {
    await admin.query(
      "DELETE FROM workspace_module_delegations WHERE workspace_id=$1 AND module IN ('chat','finance','meetings')",
      [w],
    );
    await admin.query(
      "DELETE FROM workspace_modules WHERE workspace_id=$1 AND module IN ('chat','finance','meetings')",
      [w],
    );
    const kinds = new Set((await all(lead)).map(({ kind }) => kind));
    for (const kind of ["message", "claim", "meeting_minutes"])
      assert.ok(!kinds.has(kind));
    assert.ok(kinds.has("task_created"));
  });

  await t.test("requests outside the scope fail", async () => {
    assert.equal((await api(base + "/timeline")).status, 401);
    assert.equal((await api(base + "/timeline", stranger)).status, 403);
    assert.equal((await api(base + "/tasks", stranger)).status, 403);
    assert.equal(
      (
        await api(
          `workspaces/${stranger.workspace}/projects/${project}/timeline`,
          stranger,
        )
      ).status,
      404,
    );
    for (const before of ["yesterday", "2026-12-01T09:00:00.000000Z~x' OR 1"])
      assert.equal(
        (
          await api(
            base + "/timeline?before=" + encodeURIComponent(before),
            lead,
          )
        ).status,
        400,
      );
    // Forged but well-formed positions only move the window.
    assert.equal(
      (
        await api(
          base +
            "/timeline?before=" +
            encodeURIComponent(
              "2020-01-01T00:00:00.000000Z~message:" + randomUUID(),
            ),
          lead,
        )
      ).status,
      200,
    );
  });
});
