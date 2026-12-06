import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import {
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command,
  S3Client,
} from "@aws-sdk/client-s3";
import pg from "pg";
import { startLocalDatabase } from "../scripts/local-database.mjs";

test("ADM-02/07 and SRS §9.4 · offboarding commits company handover without transferring private access", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "forma-offboarding-"));
  const origin = "http://127.0.0.1:25970";
  const Bucket = "forma-offboarding-" + randomUUID();
  if (process.env.TEST_ATTACHMENTS === "1") {
    const endpoint = new URL(process.env.S3_ENDPOINT);
    assert.ok(["localhost", "127.0.0.1"].includes(endpoint.hostname));
    const storage = new S3Client({
      region: "us-east-1",
      endpoint: endpoint.href,
      forcePathStyle: true,
      credentials: {
        accessKeyId: process.env.S3_ACCESS_KEY_ID,
        secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
      },
    });
    await storage.send(new CreateBucketCommand({ Bucket }));
    t.after(async () => {
      try {
        const { Contents = [] } = await storage.send(
          new ListObjectsV2Command({ Bucket }),
        );
        if (Contents.length)
          await storage.send(
            new DeleteObjectsCommand({
              Bucket,
              Delete: { Objects: Contents.map(({ Key }) => ({ Key })) },
            }),
          );
        await storage.send(new DeleteBucketCommand({ Bucket }));
      } finally {
        storage.destroy();
      }
    });
  }
  let cluster, server, owner, provisioning, runtime;
  t.after(async () => {
    if (server?.exitCode === null && server.signalCode === null) {
      const exited = once(server, "exit");
      server.kill();
      await exited;
    }
    await Promise.all([owner?.end(), provisioning?.end(), runtime?.end()]);
    await cluster?.stop();
    await rm(directory, { recursive: true, force: true });
  });
  cluster = await startLocalDatabase(directory, 25969);
  const credentials = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const ownerUrl = new URL(cluster.url);
  ownerUrl.username = "local_owner";
  ownerUrl.password = credentials.admin;
  owner = new pg.Client({ connectionString: ownerUrl.href });
  runtime = new pg.Client({ connectionString: cluster.url });
  await Promise.all([owner.connect(), runtime.connect()]);
  const fixtureRolePassword = randomBytes(32).toString("hex");
  await owner.query(
    `CREATE ROLE offboarding_fixture_owner SUPERUSER LOGIN PASSWORD '${fixtureRolePassword}'`,
  );
  const fixtureUrl = new URL(ownerUrl);
  fixtureUrl.username = "offboarding_fixture_owner";
  fixtureUrl.password = fixtureRolePassword;
  provisioning = new pg.Client({ connectionString: fixtureUrl.href });
  await provisioning.connect();
  server = spawn(process.execPath, ["apps/api/dist/main.js"], {
    env: {
      ...process.env,
      DASHBOARD_LOCAL: "1",
      DATABASE_URL: cluster.url,
      PUBLIC_ORIGIN: origin,
      API_PORT: "25970",
      NODE_ENV: "test",
      ...(process.env.TEST_ATTACHMENTS === "1" && { S3_BUCKET: Bucket }),
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  async function api(path, actor, method = "GET", body, key = randomUUID()) {
    return fetch(origin + "/api/v1/" + path, {
      method,
      headers: {
        Origin: origin,
        Cookie: actor?.cookie ?? "",
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  async function result(pending, expected = 200) {
    const response = await pending;
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data));
    return data;
  }
  for (let attempt = 0; attempt < 100; ++attempt) {
    if (
      await api("auth/mode").then(
        (response) => response.ok,
        () => false,
      )
    )
      break;
    await wait(75);
  }
  async function signIn() {
    const response = await api("auth/local", null, "POST");
    assert.equal(response.status, 201);
    const cookie = response.headers.get("set-cookie").split(";")[0];
    const digest = createHash("sha256")
      .update(cookie.split("=")[1])
      .digest("hex");
    const profile = await result(api("me", { cookie }));
    return {
      cookie,
      digest,
      id: profile.account_id,
      workspaces: profile.workspaces,
    };
  }
  const operator = await signIn();
  const leaver = await signIn();
  const successor = await signIn();
  const outsider = await signIn();
  const memberWithoutResources = await signIn();
  const workspace = operator.workspaces[0].id;
  const other = leaver.workspaces[0].id;
  const root = `workspaces/${workspace}`;
  const member = root + "/admin/members/" + leaver.id;
  const offboarding = member + "/offboarding";
  const eventPath = root + "/calendar/events";
  const resourcesPath = root + "/calendar/resources";
  const grants = [workspace, operator.id, leaver.id];
  const delegationPath = (memberId) =>
    `platform/offboarding-delegations/${workspace}/${operator.id}/${memberId}`;
  const delegationBody = (state, expiry) => ({
    revision: state.revision,
    expected_expires_at: state.expires_at,
    expires_at: expiry,
  });
  const delegationExpiry = new Date(Date.now() + 3600000).toISOString();
  await owner.query("SELECT bootstrap_platform_owner($1)", [outsider.id]);
  await provisioning.query(
    `INSERT INTO memberships(workspace_id,user_id,may_create_projects) VALUES($1,$2,true),($1,$3,false),($1,$4,false),
      ($5,$2,false)`,
    [
      workspace,
      leaver.id,
      successor.id,
      memberWithoutResources.id,
      successor.workspaces[0].id,
    ],
  );
  await provisioning.query(
    `INSERT INTO workspace_membership_lifecycle_grants(workspace_id,operator_id,member_id) VALUES($1,$2,$3)`,
    grants,
  );
  const unassigned = { revision: 0, expires_at: null };
  await result(api(delegationPath(leaver.id), operator), 403);
  await result(api(delegationPath(randomUUID()), outsider), 404);
  assert.deepEqual(
    await result(api(delegationPath(leaver.id), outsider)),
    unassigned,
  );
  const grantBody = delegationBody(unassigned, delegationExpiry);
  await result(
    api(delegationPath(successor.id), outsider, "PUT", grantBody),
    422,
  );
  await provisioning.query(
    "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE digest=$1",
    [outsider.digest],
  );
  await result(api(delegationPath(leaver.id), outsider, "PUT", grantBody), 428);
  await provisioning.query(
    "UPDATE sessions SET authenticated_at=now() WHERE digest=$1",
    [outsider.digest],
  );
  const grantKey = randomUUID();
  const [delegated, repeatedGrant] = await Promise.all(
    Array.from({ length: 2 }, () =>
      result(
        api(delegationPath(leaver.id), outsider, "PUT", grantBody, grantKey),
      ),
    ),
  );
  assert.deepEqual(repeatedGrant, delegated);
  assert.equal(delegated.revision, 1);
  assert.equal(new Date(delegated.expires_at).toISOString(), delegationExpiry);
  await result(api(delegationPath(leaver.id), outsider, "PUT", grantBody), 409);
  await provisioning.query(
    `INSERT INTO workspace_member_directory_readers(workspace_id,user_id) VALUES($1,$2),($1,$3)`,
    [workspace, leaver.id, successor.id],
  );
  await provisioning.query(
    `INSERT INTO workspace_calendar_publishers(workspace_id,user_id) VALUES($1,$2),($1,$3)`,
    [workspace, leaver.id, successor.id],
  );
  await provisioning.query(
    `INSERT INTO workspace_membership_audit_readers(workspace_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING`,
    [workspace, operator.id],
  );
  const room = await result(
    api(resourcesPath, operator, "POST", {
      name: "Synthetic offboarding room",
      kind: "room",
      location: "",
    }),
    201,
  );
  const roomBookings = resourcesPath + "/" + room.id + "/bookings";
  const futureSlot = {
    starts_at: "2031-07-07T10:00:00Z",
    ends_at: "2031-07-07T11:00:00Z",
  };
  await result(api(roomBookings, leaver, "POST", futureSlot), 201);

  async function usesOnlyScopedRls() {
    await provisioning.query(`
      CREATE ROLE offboarding_fixture_executor NOLOGIN NOSUPERUSER NOBYPASSRLS;
      GRANT local_owner TO offboarding_fixture_executor WITH INHERIT TRUE, SET FALSE;
      ALTER FUNCTION preview_workspace_offboarding(uuid,uuid,uuid,text) OWNER TO offboarding_fixture_executor;
      ALTER FUNCTION complete_workspace_offboarding(uuid,uuid,uuid,integer,text,uuid,text) OWNER TO offboarding_fixture_executor;
      ALTER FUNCTION require_workspace_handover_before_revocation() OWNER TO offboarding_fixture_executor;
      ALTER FUNCTION remove_revoked_workspace_membership_access() OWNER TO offboarding_fixture_executor;
    `);
    const result = await provisioning.query(
      `SELECT role.rolsuper,role.rolbypassrls FROM pg_roles role JOIN pg_proc fn ON fn.proowner=role.oid
       WHERE fn.oid='complete_workspace_offboarding(uuid,uuid,uuid,integer,text,uuid,text)'::regprocedure`,
    );
    assert.deepEqual(result.rows, [{ rolsuper: false, rolbypassrls: false }]);
  }
  const { id: project } = await result(
    api(root + "/projects", leaver, "POST", {
      name: "Corporate handover project",
      category: "QA",
      color: "blue",
    }),
    201,
  );
  const projectPath = root + "/projects/" + project;
  await result(
    api(projectPath + "/members/" + successor.id, leaver, "PUT", {
      role: "delegate",
      version: 0,
    }),
  );
  const taskBody = {
    title: "Corporate task",
    project_id: project,
    due: "2099-06-08",
    priority: "Media",
  };
  const task = await result(
    api(root + "/tasks", leaver, "POST", {
      ...taskBody,
      share_with_project: true,
    }),
    201,
  );
  const closedTask = randomUUID();
  await provisioning.query(
    `INSERT INTO tasks(workspace_id,id,owner_id,project_id,title,due,priority,shared,assignee_id,completed_at)
      VALUES($1,$2,$3,$4,'Completed company task',current_date,'Media',true,$3,now())`,
    [workspace, closedTask, leaver.id, project],
  );
  const privateTask = await result(
    api(root + "/tasks", leaver, "POST", {
      ...taskBody,
      title: "Private task",
    }),
    201,
  );
  await result(
    api(`${root}/tasks/${task.id}/notes`, leaver, "PUT", {
      text: "Private editor note",
      version: 0,
    }),
  );
  const event = await result(
    api(eventPath, leaver, "POST", {
      title: "Corporate project event",
      project_id: project,
      event_day: "2099-06-08",
      participant_ids: [successor.id],
    }),
    201,
  );
  const company = await result(
    api(eventPath, leaver, "POST", {
      title: "Company event",
      visibility: "workspace",
      event_day: "2099-06-09",
    }),
    201,
  );
  const peerCompany = await result(
    api(eventPath, operator, "POST", {
      title: "Company event managed by another member",
      visibility: "workspace",
      event_day: "2099-06-10",
    }),
    201,
  );
  const peerCompanyPath = eventPath + "/" + peerCompany.id;
  const invitation = await result(api(peerCompanyPath, leaver));
  await result(
    api(peerCompanyPath + "/rsvp", leaver, "PUT", {
      response: "accepted",
      version: invitation.version,
    }),
  );
  await provisioning.query(
    "INSERT INTO workspace_invitation_managers(workspace_id,user_id) VALUES($1,$2)",
    [workspace, leaver.id],
  );
  const pendingInvite = await result(
    api(root + "/admin/invitations", leaver, "POST", {
      email: "offboarding-pending@example.invalid",
    }),
    201,
  );
  const independentInvite = await result(
    api(`workspaces/${other}/admin/invitations`, leaver, "POST", {
      email: "offboarding-independent@example.invalid",
    }),
    201,
  );
  await provisioning.query(
    "UPDATE workspace_invitations SET mail_status='queued',mail_nonce=gen_random_uuid(),mail_next_attempt_at=now() WHERE (workspace_id,id) IN (($1,$2),($3,$4))",
    [workspace, pendingInvite.id, other, independentInvite.id],
  );
  await provisioning.query(
    "DELETE FROM workspace_invitation_managers WHERE workspace_id=$1 AND user_id=$2",
    [workspace, leaver.id],
  );
  const personal = await result(
    api(eventPath, leaver, "POST", {
      title: "Personal event",
      visibility: "personal",
      event_day: "2099-06-09",
    }),
    201,
  );
  await provisioning.query(
    "DELETE FROM workspace_member_directory_readers WHERE workspace_id=$1 AND user_id=$2",
    [workspace, leaver.id],
  );
  const ended = randomUUID();
  await provisioning.query(
    `INSERT INTO calendar_events(workspace_id,id,organizer_id,title,starts_at,ends_at,time_zone)
    VALUES($1,$2,$3,'Historic timed event',now()-interval '2 hours',now()-interval '1 microsecond','UTC')`,
    [workspace, ended, leaver.id],
  );
  const folder = randomUUID();
  const privateFolder = randomUUID();
  await provisioning.query(
    `INSERT INTO storage_folders(workspace_id,id,owner_id,name,scope,project_id,access_mode,revision)
    VALUES($1,$2,$4,'Company folder','project',$5,'read',1),($1,$3,$4,'Personal folder','personal',null,'read',1)`,
    [workspace, folder, privateFolder, leaver.id, project],
  );
  const file = (folderId) =>
    `${root}/storage/folders/${folderId}/files/${randomUUID()}`;
  const companyFile = file(folder);
  const privateFile = file(privateFolder);
  const fileContent = "Synthetic offboarding storage evidence";
  if (process.env.TEST_ATTACHMENTS === "1") {
    const data = Buffer.from(fileContent).toString("base64");
    for (const [path, filename] of [
      [companyFile, "offboarding-company.txt"],
      [privateFile, "offboarding-private.txt"],
    ]) {
      const uploaded = await result(
        api(path, leaver, "PUT", { filename, data }),
      );
      assert.equal(uploaded.ready, true);
      assert.equal(await (await api(path, leaver)).text(), fileContent);
    }
  }
  const team = randomUUID();
  const otherTeam = randomUUID();
  const secondWorkspace = successor.workspaces[0].id;
  await provisioning.query(
    "INSERT INTO workspace_teams(workspace_id,id,name) VALUES($1,$2,'Handover Team'),($3,$4,'Independent Team')",
    [workspace, team, secondWorkspace, otherTeam],
  );
  await provisioning.query(
    "INSERT INTO workspace_team_members VALUES($1,$2,$3),($1,$2,$4),($5,$6,$3)",
    [workspace, team, leaver.id, successor.id, secondWorkspace, otherTeam],
  );
  const sharedNote = randomUUID();
  await provisioning.query(
    "INSERT INTO note_pages(workspace_id,id,owner_id,title,content) VALUES($1,$2,$3,'Named company note','Synthetic note')",
    [workspace, sharedNote, successor.id],
  );
  await provisioning.query(
    `INSERT INTO note_sharing(workspace_id,page_id,owner_id,scope,revision) VALUES($1,$2,$3,'named',1)`,
    [workspace, sharedNote, successor.id],
  );
  await provisioning.query("INSERT INTO note_readers VALUES($1,$2,$3,$4)", [
    workspace,
    sharedNote,
    successor.id,
    leaver.id,
  ]);
  assert.equal((await api(`${root}/notes/${sharedNote}`, leaver)).status, 200);
  const preview = (next, actor = operator) =>
    api(offboarding + (next ? "?successor=" + next : ""), actor);
  const planBody = (plan, next = successor.id) => ({
    successor_id: next,
    revision: plan.revision,
    fingerprint: plan.fingerprint,
  });
  const commit = (plan, key, next) =>
    api(offboarding, operator, "PUT", planBody(plan, next), key);
  const counts = { projects: 1, tasks: 1, events: 2, folders: 1 };
  assert.equal((await preview(undefined, outsider)).status, 403);
  assert.equal((await preview(undefined, successor)).status, 403);
  assert.equal((await api(offboarding, null)).status, 401);
  assert.equal(
    (await api(offboarding + "?successor=bad", operator)).status,
    400,
  );
  await assert.rejects(
    runtime.query("SELECT * FROM workspace_offboarding_events"),
    { code: "42501" },
  );
  await assert.rejects(
    runtime.query("SELECT * FROM workspace_offboarding_delegation_events"),
    { code: "42501" },
  );
  await assert.rejects(
    runtime.query("SELECT * FROM workspace_offboarding_calendar_archive"),
    { code: "42501" },
  );
  await assert.rejects(
    runtime.query("SELECT * FROM workspace_offboarding_resources($1,$2)", [
      workspace,
      leaver.id,
    ]),
    { code: "42501" },
  );

  await usesOnlyScopedRls();
  await provisioning.query(
    `INSERT INTO finance_workflow_policies
       (workspace_id,receipt_policy,cost_center_required,allow_cancel,allow_reimbursement)
     VALUES($1,'none',false,true,true)`,
    [workspace],
  );
  await provisioning.query(
    "INSERT INTO finance_allowed_currencies(workspace_id,currency) VALUES($1,'EUR')",
    [workspace],
  );
  await provisioning.query(
    "INSERT INTO finance_approver_delegations VALUES($1,$2,now()+interval '1 hour',true)",
    [workspace, leaver.id],
  );
  const expenses = root + "/finance/expenses";
  const expense = await result(
    api(expenses, operator, "POST", {
      spent_on: "2025-03-01",
      currency: "EUR",
      amount: "12",
      category: "Travel",
      description: "Synthetic company expense",
    }),
    201,
  );
  const expensePath = expenses + "/" + expense.id;
  const draft = await result(api(expensePath, operator));
  const claimPath = expensePath + "/claim";
  const claim = await result(
    api(claimPath, operator, "POST", {
      revision: draft.revision,
      approver_id: leaver.id,
    }),
    201,
  );
  const blocked = await result(preview(successor.id));
  assert.deepEqual(blocked.blockers, ["finance_approvals"]);
  assert.equal((await commit(blocked)).status, 409);
  await result(
    api(claimPath, operator, "PUT", {
      action: "cancel",
      revision: claim.revision,
    }),
  );
  const directoryResult = await result(api(root + "/admin/members", operator));
  assert.equal(
    directoryResult.members.find((current) => current.id === leaver.id)
      .canOffboard,
    true,
  );
  assert.equal(
    directoryResult.members.find((current) => current.id === successor.id)
      .canOffboard,
    undefined,
  );
  const info = await result(preview());
  assert.deepEqual(info.counts, counts);
  assert.equal(info.eligible, null);
  assert.equal(info.revision, 1);
  assert.deepEqual(Object.keys(info).sort(), [
    "blockers",
    "counts",
    "eligible",
    "fingerprint",
    "revision",
  ]);
  assert.deepEqual((await result(preview(outsider.id))).blockers, [
    "successor_unavailable",
  ]);
  const stale = await result(preview(successor.id));
  assert.equal(stale.eligible, true);
  await provisioning.query(
    "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE digest=$1",
    [operator.digest],
  );
  assert.equal((await preview(successor.id)).status, 428);
  assert.equal((await commit(stale)).status, 428);
  await provisioning.query(
    "UPDATE sessions SET authenticated_at=now() WHERE digest=$1",
    [operator.digest],
  );
  const directRevoke = await api(member + "/status", operator, "PUT", {
    status: "revoked",
    revision: 1,
  });
  assert.equal(directRevoke.status, 422);
  await result(
    api(member + "/status", operator, "PUT", {
      status: "suspended",
      revision: 1,
    }),
  );
  assert.equal((await commit(stale)).status, 409);
  assert.equal(
    (await api(roomBookings, successor, "POST", futureSlot)).status,
    409,
  );
  await provisioning.query(
    "DELETE FROM workspace_modules WHERE workspace_id=$1 AND module='calendar'",
    [workspace],
  );
  const disabled = await result(preview(successor.id));
  assert.deepEqual(disabled.counts, counts);
  assert.deepEqual(disabled.blockers, ["modules_unavailable"]);
  await provisioning.query(
    "INSERT INTO workspace_modules(workspace_id,module) VALUES($1,'calendar')",
    [workspace],
  );
  const plan = await result(preview(successor.id));
  assert.equal(
    (await commit(await result(preview()), randomUUID(), null)).status,
    409,
  );
  const key = randomUUID();
  const pair = await Promise.all([
    result(commit(plan, key)),
    result(commit(plan, key)),
  ]);
  assert.deepEqual(
    pair,
    Array.from({ length: 2 }, () => ({
      status: "revoked",
      revision: 3,
      counts,
    })),
  );
  assert.equal((await commit(plan, key, outsider.id)).status, 409);
  assert.equal((await commit(plan)).status, 409);
  assert.equal((await preview(successor.id)).status, 409);
  await result(api(roomBookings, successor, "POST", futureSlot), 201);
  assert.equal(
    (await api(roomBookings, leaver, "POST", futureSlot)).status,
    403,
  );

  assert.equal((await api(root + "/overview", leaver)).status, 403);
  assert.equal((await api(`${root}/search?q=Corporate`, leaver)).status, 403);
  if (process.env.TEST_ATTACHMENTS === "1") {
    assert.equal((await api(companyFile, leaver)).status, 403);
    assert.equal((await api(privateFile, leaver)).status, 403);
    assert.equal(await (await api(companyFile, successor)).text(), fileContent);
    assert.equal((await api(privateFile, successor)).status, 404);
  }
  assert.equal((await api(`${root}/notes/${sharedNote}`, leaver)).status, 403);
  assert.equal((await api(`workspaces/${other}/overview`, leaver)).status, 200);
  assert.equal(
    (
      await owner.query(
        "SELECT 1 FROM vault_terminal_departures WHERE identity_id=$1",
        [leaver.id],
      )
    ).rowCount,
    0,
  );
  assert.equal((await api(projectPath + "/team", successor)).status, 200);
  assert.equal(
    (await api(`${root}/tasks/${privateTask.id}/details`, successor)).status,
    404,
  );
  assert.deepEqual(
    await result(api(`${root}/tasks/${task.id}/notes`, successor)),
    { text: "", version: 0 },
  );
  assert.equal(
    (await api(`${eventPath}/${personal.id}`, successor)).status,
    404,
  );
  assert.equal(
    (await result(api(`${eventPath}/${event.id}`, successor)))
      .can_manage_participants,
    true,
  );
  assert.equal(
    (await result(api(`${eventPath}/${company.id}`, successor)))
      .can_manage_participants,
    true,
  );
  assert.equal(
    (await result(api(`${eventPath}/${peerCompany.id}`, operator)))
      .event_version,
    2,
  );
  const audit = await result(
    api(root + "/admin/audit?status=revoked", operator),
  );
  assert.deepEqual(audit.events[0].offboarding, counts);
  assert.equal(audit.events[0].member_id, leaver.id);
  const [access] = (
    await provisioning.query(
      `SELECT
      EXISTS (SELECT FROM project_members WHERE workspace_id=$1 AND user_id=$2) AS project_access,
      EXISTS (SELECT FROM calendar_invitations WHERE workspace_id=$1 AND user_id=$2) AS calendar_access,
      EXISTS (SELECT FROM note_readers WHERE workspace_id=$1 AND user_id=$2) AS note_access,
      EXISTS (SELECT FROM workspace_calendar_publishers WHERE workspace_id=$1 AND user_id=$2) AS publisher_access,
      EXISTS (SELECT FROM workspace_team_members WHERE workspace_id=$3 AND user_id=$2) AS independent_team_access,
      (SELECT may_create_projects FROM memberships WHERE workspace_id=$1 AND user_id=$2) AS project_creation,
      (SELECT members FROM workspace_team_events WHERE workspace_id=$1 AND team_id=$4 AND revision=2) AS team_members,
      (SELECT role FROM project_team_events WHERE workspace_id=$1 AND member_id=$2 ORDER BY revision DESC LIMIT 1) AS project_role,
      (SELECT assignee_id FROM tasks WHERE workspace_id=$1 AND id=$5) AS closed_task_assignee`,
      [workspace, leaver.id, secondWorkspace, team, closedTask],
    )
  ).rows;
  assert.deepEqual(access, {
    project_access: false,
    calendar_access: false,
    note_access: false,
    publisher_access: false,
    independent_team_access: true,
    project_creation: false,
    team_members: [successor.id],
    project_role: "removed",
    closed_task_assignee: null,
  });
  const { rows: archived } = await provisioning.query(
    `SELECT event_id,response,answered_schedule,schedule_revision,membership_revision
      FROM workspace_offboarding_calendar_archive WHERE workspace_id=$1 AND member_id=$2`,
    [workspace, leaver.id],
  );
  assert.deepEqual(
    new Set(archived.map(({ event_id }) => event_id)),
    new Set([event.id, company.id, peerCompany.id]),
  );
  assert.deepEqual(
    archived.find(({ event_id }) => event_id === peerCompany.id),
    {
      event_id: peerCompany.id,
      response: "accepted",
      answered_schedule: 1,
      schedule_revision: 1,
      membership_revision: 3,
    },
  );
  const {
    rows: [cancelledInvite],
  } = await provisioning.query(
    `SELECT cancelled_at IS NOT NULL AS cancelled,mail_status,
      mail_nonce,mail_next_attempt_at FROM workspace_invitations WHERE workspace_id=$1 AND id=$2`,
    [workspace, pendingInvite.id],
  );
  assert.deepEqual(cancelledInvite, {
    cancelled: true,
    mail_status: "discarded",
    mail_nonce: null,
    mail_next_attempt_at: null,
  });
  const {
    rows: [untouchedInvite],
  } = await provisioning.query(
    "SELECT cancelled_at,mail_status FROM workspace_invitations WHERE workspace_id=$1 AND id=$2",
    [other, independentInvite.id],
  );
  assert.deepEqual(untouchedInvite, {
    cancelled_at: null,
    mail_status: "queued",
  });
  assert.deepEqual(
    (
      await provisioning.query(
        "SELECT owner_id,assignee_id FROM tasks WHERE workspace_id=$1 AND id=$2",
        [workspace, task.id],
      )
    ).rows,
    [{ owner_id: leaver.id, assignee_id: successor.id }],
  );
  assert.deepEqual(
    (
      await provisioning.query(
        "SELECT organizer_id FROM calendar_events WHERE workspace_id=$1 AND id=$2",
        [workspace, ended],
      )
    ).rows,
    [{ organizer_id: leaver.id }],
  );
  assert.deepEqual(
    (
      await provisioning.query(
        "SELECT owner_id,revision FROM storage_folders WHERE workspace_id=$1 AND id=$2",
        [workspace, folder],
      )
    ).rows,
    [{ owner_id: successor.id, revision: 2 }],
  );
  assert.deepEqual(
    (
      await provisioning.query(
        "SELECT owner_id,revision FROM storage_folders WHERE workspace_id=$1 AND id=$2",
        [workspace, privateFolder],
      )
    ).rows,
    [{ owner_id: leaver.id, revision: 1 }],
  );
  const removal = await result(
    api(
      delegationPath(leaver.id),
      outsider,
      "PUT",
      delegationBody(delegated, null),
    ),
  );
  assert.deepEqual(removal, { revision: 2, expires_at: null });
  assert.deepEqual(
    (
      await provisioning.query(
        "SELECT revision,actor_id FROM workspace_offboarding_delegation_events WHERE workspace_id=$1 ORDER BY revision",
        [workspace],
      )
    ).rows,
    [
      { revision: 1, actor_id: outsider.id },
      { revision: 2, actor_id: outsider.id },
    ],
  );
  assert.equal((await commit(plan, key)).status, 403);
  const governanceAudit = await result(
    api("platform/governance/audit", outsider),
  );
  const [revokedGrant, issuedGrant] = governanceAudit.items;
  assert.equal(revokedGrant.kind, "offboarding_delegation_revoked");
  assert.equal(issuedGrant.kind, "offboarding_delegation_granted");
  assert.equal(revokedGrant.actor_id, outsider.id);
  assert.equal(revokedGrant.account_id, operator.id);
  assert.equal(revokedGrant.scope_id, workspace);
  assert.equal(revokedGrant.offboarding_member_id, leaver.id);
  const auditCursor = encodeURIComponent(revokedGrant.event_key);
  const earlier = await result(
    api("platform/governance/audit?after=" + auditCursor, outsider),
  );
  assert.equal(earlier.items[0].event_key, issuedGrant.event_key);

  await owner.query(
    "UPDATE memberships SET active=false WHERE user_id=$1 AND workspace_id<>$2",
    [memberWithoutResources.id, workspace],
  );
  await provisioning.query(
    "INSERT INTO workspace_membership_lifecycle_grants(workspace_id,operator_id,member_id) VALUES($1,$2,$3)",
    [workspace, operator.id, memberWithoutResources.id],
  );
  await result(
    api(delegationPath(memberWithoutResources.id), outsider, "PUT", grantBody),
  );
  const emptyPath =
    root + "/admin/members/" + memberWithoutResources.id + "/offboarding";
  const empty = await result(api(emptyPath, operator));
  const emptyKey = randomUUID();
  const revokeOnly = () =>
    api(emptyPath, operator, "PUT", planBody(empty, null), emptyKey);
  assert.deepEqual(await result(revokeOnly()), {
    status: "revoked",
    revision: 2,
    counts: { projects: 0, tasks: 0, events: 0, folders: 0 },
  });
  assert.deepEqual(await result(revokeOnly()), await result(revokeOnly()));
  await result(api(root + "/overview", memberWithoutResources), 403);
  assert.deepEqual(
    (
      await owner.query(
        "SELECT workspace_id,membership_revision FROM vault_terminal_departures WHERE identity_id=$1",
        [memberWithoutResources.id],
      )
    ).rows,
    [{ workspace_id: workspace, membership_revision: 2 }],
  );
});
