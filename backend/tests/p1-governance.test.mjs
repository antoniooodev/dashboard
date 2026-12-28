import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";
import pg from "pg";
import { startLocalDatabase } from "../scripts/local-database.mjs";

const exec = promisify(execFile);

test("P1 governance through pooled runtime and independently scoped operators", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "forma-governance-"));
  const origin = "http://127.0.0.1:25979";
  let cluster, child, db, worker;
  let dnsProof = "";
  const dns = createSocket("udp4");
  dns.on("message", (query, address) => {
    const labels = [];
    let offset = 12;
    while (query[offset]) {
      const length = query[offset++];
      labels.push(query.subarray(offset, offset + length).toString());
      offset += length;
    }
    const questionEnd = offset + 5;
    const value = Buffer.from(dnsProof);
    const matching =
      labels.join(".") === "_forma.client.example" && value.length > 0;
    const head = Buffer.from(query.subarray(0, 12));
    head.writeUInt16BE(matching ? 0x8180 : 0x8183, 2);
    head.writeUInt16BE(matching ? 1 : 0, 6);
    head.writeUInt16BE(0, 8);
    head.writeUInt16BE(0, 10);
    const record = Buffer.from([
      0xc0,
      0x0c,
      0,
      16,
      0,
      1,
      0,
      0,
      0,
      0,
      0,
      value.length + 1,
      value.length,
    ]);
    dns.send(
      Buffer.concat([
        head,
        query.subarray(12, questionEnd),
        ...(matching ? [record, value] : []),
      ]),
      address.port,
      address.address,
    );
  });
  t.after(async () => {
    dns.close();
    if (child?.exitCode === null && child.signalCode === null) {
      const stopped = once(child, "exit");
      child.kill();
      await stopped;
    }
    await Promise.all([db?.end(), worker?.end()]);
    await cluster?.stop();
    await rm(directory, { recursive: true, force: true });
  });
  dns.bind(0, "127.0.0.1");
  await once(dns, "listening");
  cluster = await startLocalDatabase(directory, 25978);
  const credentials = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const provisioning = new URL(cluster.url);
  provisioning.username = "local_owner";
  provisioning.password = credentials.admin;
  db = new pg.Client(provisioning.href);
  await db.connect();
  child = spawn(process.execPath, ["dist/main.js"], {
    env: {
      ...process.env,
      DATABASE_URL: cluster.url,
      API_PORT: "25979",
      PUBLIC_ORIGIN: origin,
      DASHBOARD_LOCAL: "1",
      NODE_ENV: "test",
      CUSTOM_DOMAIN_ROUTING: "1",
      LOCAL_CUSTOM_DOMAIN_DNS: "127.0.0.1:" + dns.address().port,
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  const api = (path, actor, method = "GET", body) =>
    fetch(origin + "/api/v1/" + path, {
      method,
      headers: {
        Origin: origin,
        Cookie: actor?.cookie ?? "",
        "Content-Type": "application/json",
        "User-Agent": actor?.ua ?? "Chrome/134.0",
        ...(method === "POST" || method === "PUT"
          ? { "Idempotency-Key": randomUUID() }
          : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  async function result(responsePromise, status = 200) {
    const response = await responsePromise;
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  }
  for (let attempt = 0; attempt < 120; attempt++) {
    if (
      await api("auth/mode").then(
        (response) => response.ok,
        () => false,
      )
    )
      break;
    await wait(50);
  }
  async function signIn() {
    const response = await api("auth/local", null, "POST");
    assert.equal(response.status, 201);
    const cookie = response.headers.get("set-cookie").split(";")[0];
    const digest = createHash("sha256")
      .update(cookie.split("=")[1])
      .digest("hex");
    const me = await result(api("me", { cookie }));
    return { cookie, digest, id: me.account_id, workspaces: me.workspaces };
  }
  const owner = await signIn();
  const delegate = await signIn();
  const lead = await signIn();
  const guest = await signIn();
  const reviewer = await signIn();
  const [target, second] = lead.workspaces;
  const platform = "platform/workspaces/" + target.id;
  const dates = () => new Date(Date.now() + 3600000).toISOString();
  await db.query("UPDATE platform_owner_seat SET owner_id=$1,revision=1", [
    owner.id,
  ]);
  await db.query(
    "INSERT INTO platform_workspace_operators(workspace_id,operator_id,expires_at) VALUES($1,$2,now()+interval '1 hour')",
    [target.id, owner.id],
  );
  await db.query(
    "INSERT INTO memberships(workspace_id,user_id,active) VALUES($1,$2,false) ON CONFLICT(workspace_id,user_id) DO UPDATE SET active=false",
    [target.id, delegate.id],
  );
  await db.query(
    "UPDATE memberships SET active=false WHERE workspace_id=$1 AND user_id=$2",
    [target.id, guest.id],
  );
  const { id: project } = await result(
    api("workspaces/" + target.id + "/projects", lead, "POST", {
      name: "Scope canary",
      category: "Synthetic",
      color: "blue",
    }),
    201,
  );
  const projectPath = "workspaces/" + target.id + "/projects/" + project;

  await t.test(
    "OWN-09 and ADM-09 · delegated and custom grants expire in one workspace",
    async () => {
      const roles = platform + "/scoped-roles";
      assert.equal((await api(roles, delegate)).status, 403);
      const superAdmin = roles + "/super-admins/" + delegate.id;
      assert.deepEqual(
        await result(
          api(superAdmin, owner, "PUT", { revision: 0, expires_at: dates() }),
        ),
        { revision: 1 },
      );
      assert.deepEqual(
        (await result(api("me", delegate))).delegated_workspaces.map(
          ({ id }) => id,
        ),
        [target.id],
      );
      assert.equal(
        (await api("workspaces/" + target.id + "/overview", delegate)).status,
        403,
      );
      assert.equal(
        (
          await api(
            "platform/workspaces/" + second.id + "/scoped-roles",
            delegate,
          )
        ).status,
        403,
      );
      const designation =
        "platform/workspace-roles/" + target.id + "/" + lead.id;
      const base = await result(api(designation, delegate));
      const nextRole = base.role === "admin" ? "user" : "admin";
      assert.deepEqual(
        await result(
          api(designation, delegate, "PUT", {
            revision: base.revision,
            role: nextRole,
          }),
        ),
        { role: nextRole, revision: base.revision + 1 },
      );
      assert.equal(
        (
          await api(roles + "/super-admins/" + lead.id, delegate, "PUT", {
            revision: 0,
            expires_at: dates(),
          })
        ).status,
        403,
      );
      assert.deepEqual(
        await result(
          api(superAdmin, owner, "PUT", { revision: 1, expires_at: null }),
        ),
        { revision: 2 },
      );
      assert.equal((await api(designation, delegate)).status, 403);
      const custom = roles + "/custom/" + randomUUID();
      await result(
        api(custom, owner, "PUT", {
          revision: 0,
          name: "Calendar steward",
          active: true,
          capabilities: ["modules.calendar"],
        }),
      );
      await db.query(
        "UPDATE memberships SET active=true WHERE workspace_id=$1 AND user_id=$2",
        [target.id, delegate.id],
      );
      await result(
        api(custom + "/accounts/" + delegate.id, owner, "PUT", {
          revision: 0,
          expires_at: dates(),
        }),
      );
      const settings = "workspaces/" + target.id + "/admin/modules";
      const access = await result(api(settings, delegate));
      assert.ok(access.modules.some((item) => item.module === "calendar"));
      await db.query(
        "UPDATE workspace_custom_role_grants SET expires_at=now()-interval '1 second' WHERE workspace_id=$1 AND account_id=$2",
        [target.id, delegate.id],
      );
      assert.equal((await api(settings, delegate)).status, 403);
      await result(
        api(designation, owner, "PUT", {
          revision: base.revision + 1,
          role: base.role,
        }),
      );
    },
  );

  await t.test(
    "SRS §3.3 · project Manager expires and Guest receives read-only scoped access",
    async () => {
      await db.query(
        "UPDATE memberships SET active=true WHERE workspace_id=$1 AND user_id=$2",
        [target.id, delegate.id],
      );
      await result(
        api(projectPath + "/members/" + delegate.id, lead, "PUT", {
          version: 0,
          role: "delegate",
          expires_at: dates(),
        }),
      );
      await result(api(projectPath + "/team", delegate));
      await db.query(
        "UPDATE project_delegates SET expires_at=now()-interval '1 second' WHERE workspace_id=$1 AND project_id=$2 AND user_id=$3",
        [target.id, project, delegate.id],
      );
      assert.equal((await api(projectPath + "/team", delegate)).status, 403);
      const guestGrant = projectPath + "/guests/" + guest.id;
      const selected = ["tasks", "notes", "calendar"];
      await result(
        api(guestGrant, lead, "PUT", {
          revision: 0,
          sections: selected,
          expires_at: dates(),
        }),
      );
      const task = {
        project_id: project,
        due: "2029-01-15",
        priority: "Media",
      };
      const { id: privateTask } = await result(
        api("workspaces/" + target.id + "/tasks", lead, "POST", {
          ...task,
          title: "private project canary",
        }),
        201,
      );
      const { id: sharedTask } = await result(
        api("workspaces/" + target.id + "/tasks", lead, "POST", {
          ...task,
          title: "shared project canary",
          share_with_project: true,
        }),
        201,
      );
      const notes = "workspaces/" + target.id + "/notes";
      const { id: privateNote } = await result(
        api(notes, lead, "POST", {
          title: "private note canary",
          content: "Personal",
        }),
        201,
      );
      const { id: sharedNote } = await result(
        api(notes, lead, "POST", {
          title: "shared note canary",
          content: "Project",
        }),
        201,
      );
      await result(
        api(notes + "/" + sharedNote + "/sharing", lead, "PUT", {
          scope: "project",
          project_id: project,
          revision: 0,
        }),
      );
      const entry = "me/guest-projects/" + target.id + "/" + project;
      assert.deepEqual(
        (await result(api("me/guest-projects", guest))).items.map(
          ({ project_id }) => project_id,
        ),
        [project],
      );
      assert.equal((await result(api("me", guest))).has_guest_projects, true);
      const content = await result(api(entry, guest));
      assert.ok(content.tasks.some(({ id }) => id === sharedTask));
      assert.ok(!content.tasks.some(({ id }) => id === privateTask));
      assert.deepEqual(
        content.notes
          .filter(({ id }) => [privateNote, sharedNote].includes(id))
          .map(({ id }) => id),
        [sharedNote],
      );
      const featurePath =
        "workspaces/" + target.id + "/admin/modules/features/project_guests";
      await result(
        api(featurePath, lead, "PUT", { revision: 0, enabled: false }),
      );
      assert.equal((await api(entry, guest)).status, 404);
      const unknown = featurePath.replace("project_guests", "%00");
      await result(
        api(unknown, lead, "PUT", { revision: 1, enabled: true }),
        400,
      );
      await result(
        api(featurePath, lead, "PUT", { revision: 1, enabled: true }),
      );
      await result(api(entry, guest));
      assert.equal(
        (await api("me/guest-projects/" + second.id + "/" + project, guest))
          .status,
        404,
      );
      assert.equal(
        (await api("workspaces/" + target.id + "/overview", guest)).status,
        403,
      );
      assert.equal(
        (
          await api(guestGrant, delegate, "PUT", {
            revision: 1,
            sections: selected,
            expires_at: null,
          })
        ).status,
        403,
      );
      await result(
        api(guestGrant, lead, "PUT", {
          revision: 1,
          sections: selected,
          expires_at: null,
        }),
      );
      assert.equal((await api(entry, guest)).status, 404);
    },
  );

  await t.test(
    "WS-07 and OWN-06 · verified DNS routing and isolated holding template",
    async () => {
      const domain = platform + "/domain";
      const { challenge } = await result(
        api(domain, owner, "PUT", { revision: 0, hostname: "client.example" }),
      );
      const entry = "workspace-entry/client.example";
      assert.equal((await api(entry)).status, 404);
      assert.equal(
        (await api(domain + "/verify", owner, "POST", { revision: 1 })).status,
        409,
      );
      dnsProof = "forma-domain=" + challenge;
      await result(
        api(domain + "/verify", owner, "POST", { revision: 1 }),
        201,
      );
      assert.deepEqual(await result(api(entry)), { workspace_id: target.id });
      assert.equal(
        (await api("platform/workspaces/" + second.id + "/domain", owner))
          .status,
        403,
      );
      assert.equal((await api(domain, delegate)).status, 403);
      await result(api(domain, owner, "PUT", { revision: 2, hostname: null }));
      assert.equal((await api(entry)).status, 404);
      const left = randomUUID(),
        right = randomUUID();
      await db.query(
        "INSERT INTO holdings(id,name,lifecycle) VALUES($1,'Synthetic north','active'),($2,'Synthetic south','active')",
        [left, right],
      );
      await db.query(
        "INSERT INTO platform_holding_operators(holding_id,operator_id,expires_at) VALUES($1,$2,now()+interval '1 hour')",
        [left, owner.id],
      );
      const holding = "platform/holdings/" + left + "/dashboard-template";
      const layout = { sections: ["planned_time", "workspaces"], revision: 0 };
      assert.deepEqual(await result(api(holding, owner, "PUT", layout)), {
        ...layout,
        revision: 1,
      });
      assert.equal((await api(holding, owner, "PUT", layout)).status, 409);
      assert.equal(
        (await api("platform/holdings/" + right + "/dashboard-template", owner))
          .status,
        403,
      );
    },
  );

  await t.test(
    "OWN-08 and WS-09 · fresh approval and completion by independent workspace authority",
    async () => {
      await db.query(
        "INSERT INTO platform_recovery_readers(workspace_id,reader_id,expires_at) VALUES($1,$2,now()+interval '1 hour'),($1,$3,now()+interval '1 hour')",
        [target.id, reviewer.id, owner.id],
      );
      const username = "synthetic_governance_reporter";
      const password = randomUUID();
      await db.query(
        "CREATE ROLE " +
          username +
          " LOGIN PASSWORD '" +
          password +
          "' IN ROLE dashboard_recovery_reporter",
      );
      await db.query(
        "INSERT INTO platform_recovery_reporters(workspace_id,reporter_role,expires_at) VALUES($1,$2,now()+interval '1 hour')",
        [target.id, username],
      );
      const workerUrl = new URL(cluster.url);
      workerUrl.username = username;
      workerUrl.password = password;
      worker = new pg.Client(workerUrl.href);
      await worker.connect();

      const id = randomUUID();
      const operation = platform + "/operations/" + id;
      const execute = (workspace, operationId, proof = null) =>
        worker.query("SELECT complete_workspace_operation($1,$2,true,$3)", [
          workspace,
          operationId,
          proof,
        ]);
      await result(api(operation, owner, "POST", { kind: "export" }), 201);
      await result(api(operation, owner, "POST", { kind: "export" }), 201);
      assert.equal(
        (await api(operation + "/review", owner, "POST", { approved: true }))
          .status,
        403,
      );
      await assert.rejects(execute(target.id, id, "a".repeat(64)), {
        code: "42501",
      });
      assert.equal(
        (
          await api(
            "platform/workspaces/" + second.id + "/operations",
            reviewer,
          )
        ).status,
        403,
      );
      assert.equal(
        (await api(operation + "/review", reviewer, "POST", { approved: true }))
          .status,
        403,
      );
      const awaiting = "platform/operations/awaiting";
      assert.equal((await api(awaiting, reviewer)).status, 403);
      assert.equal(
        (await result(api("me", reviewer))).can_review_platform_operations,
        undefined,
      );
      await db.query(
        "INSERT INTO workspace_operation_reviewers(workspace_id,reader_id,expires_at) VALUES($1,$2,now()+interval '1 hour'),($1,$3,now()+interval '1 hour')",
        [target.id, reviewer.id, owner.id],
      );
      assert.equal(
        (await result(api("me", reviewer))).can_review_platform_operations,
        true,
      );
      const [request] = (await result(api(awaiting, reviewer))).items;
      assert.deepEqual(
        [request.workspace_id, request.operation_id, request.kind],
        [target.id, id, "export"],
      );
      assert.equal(request.workspace_name, target.name);
      assert.ok(request.requested_by_name);
      assert.deepEqual((await result(api(awaiting, owner))).items, []);
      await result(
        api(operation + "/review", reviewer, "POST", { approved: true }),
        201,
      );
      assert.deepEqual((await result(api(awaiting, reviewer))).items, []);
      await assert.rejects(execute(second.id, id, "a".repeat(64)), {
        code: "42501",
      });
      await assert.rejects(execute(target.id, id, "a".repeat(64)), {
        code: "PT422",
      });
      const exportFile = join(directory, "workspace-export.json");
      await exec(
        process.execPath,
        [
          "scripts/workspace-recovery-status.mjs",
          "export",
          target.id,
          id,
          exportFile,
        ],
        {
          env: { ...process.env, RECOVERY_REPORT_DATABASE_URL: workerUrl.href },
        },
      );
      const document = await readFile(exportFile, "utf8");
      const sha = createHash("sha256").update(document).digest("hex");
      assert.equal((await stat(exportFile)).mode & 0o777, 0o600);
      assert.ok(document.includes("shared project canary"));
      assert.ok(!document.includes("private project canary"));
      assert.ok(!document.includes(second.id));
      await execute(target.id, id, sha);
      assert.equal(
        (await result(api(platform + "/operations", owner))).items[0].state,
        "completed",
      );

      const restore = randomUUID();
      const restoreRoute = platform + "/operations/" + restore;
      const evidence = randomUUID();
      const status = await result(api(platform + "/operations", reviewer));
      assert.equal(status.can_review, true);
      assert.equal("restore_evidence" in status, false);
      assert.equal(
        (await result(api(platform + "/operations", owner))).restore_evidence,
        null,
      );
      await result(
        api(platform, owner, "PUT", {
          name: target.name,
          state: "suspended",
          revision: 1,
        }),
      );
      assert.equal(
        (
          await api(restoreRoute, owner, "POST", {
            kind: "restore",
            evidence_id: evidence,
          })
        ).status,
        422,
      );
      await worker.query(
        "SELECT register_workspace_restore_evidence($1,$2,'passed',clock_timestamp(),NULL,true,$3)",
        [target.id, evidence, "b".repeat(64)],
      );
      assert.equal(
        (await result(api(platform + "/operations", owner))).restore_evidence
          .id,
        evidence,
      );
      await result(
        api(restoreRoute, owner, "POST", {
          kind: "restore",
          evidence_id: evidence,
        }),
        201,
      );
      await result(
        api(restoreRoute + "/review", reviewer, "POST", { approved: true }),
        201,
      );
      await assert.rejects(execute(target.id, restore, "c".repeat(64)), {
        code: "PT422",
      });
      await worker.query("SELECT authorize_workspace_restore($1,$2,$3)", [
        target.id,
        restore,
        "b".repeat(64),
      ]);
      await execute(target.id, restore, "b".repeat(64));
      const decommission = randomUUID();
      const exitRoute = platform + "/operations/" + decommission;
      await result(
        api(exitRoute, owner, "POST", { kind: "decommission" }),
        201,
      );
      await result(
        api(exitRoute + "/review", reviewer, "POST", { approved: true }),
        201,
      );
      await execute(target.id, decommission);
      assert.equal(
        (
          await db.query("SELECT lifecycle FROM workspaces WHERE id=$1", [
            target.id,
          ])
        ).rows[0].lifecycle,
        "archived",
      );
    },
  );

  await t.test(
    "SRS §5.13 · personal anomaly policy and minimized events",
    async () => {
      const path = "me/security/policy";
      assert.deepEqual(await result(api(path, reviewer)), {
        revision: 0,
        anomaly_notices: false,
        session_hours: 8,
      });
      const policy = { revision: 0, anomaly_notices: true, session_hours: 2 };
      await result(api(path, reviewer, "PUT", policy));
      assert.equal((await api(path, reviewer, "PUT", policy)).status, 409);
      await db.query("SELECT set_config('app.user_id',$1,false)", [
        reviewer.id,
      ]);
      try {
        for (let login = 0; login < 6; login++) {
          const {
            rows: [row],
          } = await db.query(
            "SELECT sign_in_with_security_policy('Firefox') AS hours",
          );
          assert.equal(row.hours, 2);
        }
      } finally {
        await db.query("RESET app.user_id");
      }
      const report = await result(api("me/security/activity", reviewer));
      assert.equal(report.new_browser, 1);
      assert.equal(report.sign_in_burst, 1);
      assert.equal(
        (await result(api("me/security/activity", guest))).new_browser,
        undefined,
      );
      assert.equal((await result(api(path, guest))).anomaly_notices, false);
    },
  );
});
