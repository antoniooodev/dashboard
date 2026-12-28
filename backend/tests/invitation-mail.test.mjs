import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";
import pg from "pg";
import { deliverInvitationMail } from "../scripts/invitation-mail.mjs";
import { startLocalDatabase } from "../scripts/local-database.mjs";

import { smtpSink } from "./helpers/smtp-sink.mjs";

test("AUTH-02 · invitation outbox delivers to SMTP with scoped retries and state checks", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "forma-mail-"));
  const origin = "http://127.0.0.1:24912";
  const sink = smtpSink();
  let cluster, apiProcess, mailProcess, owner, worker, runtime;
  t.after(async () => {
    if (
      apiProcess &&
      apiProcess.exitCode === null &&
      apiProcess.signalCode === null
    ) {
      const stopped = once(apiProcess, "exit");
      apiProcess.kill();
      await stopped;
    }
    if (sink.server.listening) {
      if (mailProcess?.exitCode === null && mailProcess.signalCode === null) {
        const stopped = once(mailProcess, "exit");
        mailProcess.kill();
        await stopped;
      }
      const closed = once(sink.server, "close");
      sink.server.close();
      await closed;
    }
    await Promise.all([owner?.end(), worker?.end(), runtime?.end()]);
    await cluster?.stop();
    await rm(directory, { recursive: true, force: true });
  });
  cluster = await startLocalDatabase(directory, 24911);
  const credentials = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const database = new URL(cluster.url);
  database.username = "local_owner";
  database.password = credentials.admin;
  owner = new pg.Client({ connectionString: database.href });
  await owner.connect();
  runtime = new pg.Client({ connectionString: cluster.url });
  await runtime.connect();
  const password = randomBytes(32).toString("hex");
  await owner.query(
    "CREATE ROLE test_mail_worker LOGIN PASSWORD '" + password + "'",
  );
  await owner.query(`
    GRANT EXECUTE ON FUNCTION pending_workspace_invitation_mail(integer),
      lock_workspace_invitation_mail(uuid,uuid), settle_workspace_invitation_mail(uuid,uuid,text)
      TO test_mail_worker
  `);
  database.username = "test_mail_worker";
  database.password = password;
  worker = new pg.Client({ connectionString: database.href });
  await worker.connect();
  sink.server.listen(0, "127.0.0.1");
  await once(sink.server, "listening");
  const mailEnv = {
    NODE_ENV: "test",
    PUBLIC_ORIGIN: origin,
    INVITATION_MAIL_TOKEN_KEY: randomBytes(32).toString("hex"),
    INVITATION_MAIL_DATABASE_URL: database.href,
    INVITATION_MAIL_FROM: "forma@example.invalid",
    INVITATION_SMTP_URL: "smtp://127.0.0.1:" + sink.server.address().port,
  };
  apiProcess = spawn(process.execPath, ["dist/main.js"], {
    env: {
      ...process.env,
      DATABASE_URL: cluster.url,
      NODE_ENV: "test",
      DASHBOARD_LOCAL: "1",
      API_PORT: "24912",
      PUBLIC_ORIGIN: origin,
      INVITATION_MAIL_TOKEN_KEY: mailEnv.INVITATION_MAIL_TOKEN_KEY,
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  function api(route, { method = "GET", cookie = "", body } = {}) {
    return fetch(origin + "/api/v1/" + route, {
      method,
      headers: {
        Origin: origin,
        Cookie: cookie,
        "Content-Type": "application/json",
      },
      body: body && JSON.stringify(body),
    });
  }
  for (
    let i = 0;
    i < 100 &&
    !(await api("auth/mode").then(
      (r) => r.ok,
      () => false,
    ));
    i++
  )
    await wait(100);
  const login = await api("auth/local", { method: "POST" });
  assert.equal(login.status, 201);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const [workspace, foreign] = (await (await api("me", { cookie })).json())
    .workspaces;
  const route = (id) => "workspaces/" + id + "/admin/invitations";
  const issue = async (prefix, target = workspace.id) => {
    const response = await api(route(target), {
      method: "POST",
      cookie,
      body: { email: prefix + "@example.invalid" },
    });
    assert.equal(response.status, 201);
    const invitation = await response.json();
    assert.equal(invitation.delivery, "queued");
    return invitation;
  };
  await owner.query(
    "INSERT INTO workspace_invitation_mail_delegations VALUES($1,'test_mail_worker')",
    [workspace.id],
  );
  const sent = await issue("deliver");
  const retry = await issue("retry");
  const rejected = await issue("reject");
  const cancelled = await issue("cancel");
  const expired = await issue("expired");
  const outside = await issue("outside", foreign.id);
  assert.equal(
    (
      await api(route(workspace.id) + "/" + cancelled.id, {
        method: "DELETE",
        cookie,
      })
    ).status,
    204,
  );
  await owner.query(
    "UPDATE workspace_invitations SET expires_at=now()-interval '1 second' WHERE workspace_id=$1 AND id=$2",
    [workspace.id, expired.id],
  );
  assert.equal(
    (
      await worker.query(
        "SELECT * FROM lock_workspace_invitation_mail($1,$2)",
        [foreign.id, outside.id],
      )
    ).rowCount,
    0,
  );
  await assert.rejects(
    worker.query("SELECT token_digest FROM workspace_invitations"),
    { code: "42501" },
  );
  await assert.rejects(
    runtime.query("SELECT * FROM pending_workspace_invitation_mail(1)"),
    { code: "42501" },
  );
  assert.deepEqual(await deliverInvitationMail(mailEnv), {
    sent: 1,
    queued: 1,
    failed: 1,
  });
  assert.deepEqual(sink.recipients, [
    "deliver@example.invalid",
    "retry@example.invalid",
    "reject@example.invalid",
  ]);
  assert.deepEqual(await deliverInvitationMail(mailEnv), {
    sent: 0,
    queued: 0,
    failed: 0,
  });
  await owner.query(
    "UPDATE workspace_invitations SET mail_next_attempt_at=now() WHERE workspace_id=$1 AND id=$2",
    [workspace.id, retry.id],
  );
  await Promise.all([
    deliverInvitationMail(mailEnv),
    deliverInvitationMail(mailEnv),
  ]);
  assert.equal(sink.messages.length, 2);
  for (const [message, invitation] of [
    [sink.messages[0], sent],
    [sink.messages[1], retry],
  ]) {
    const [headers, body] = message.data.split("\r\n\r\n");
    assert.ok(
      headers
        .replace(/\r\n[ \t]+/g, " ")
        .toLowerCase()
        .includes(
          "message-id: <invitation-" + invitation.id + "@example.invalid>",
        ),
    );
    assert.ok(Buffer.from(body, "base64").toString().includes(invitation.url));
  }
  const revoked = await issue("revoked");
  await owner.query(
    "UPDATE workspace_invitation_managers SET expires_at=now() WHERE workspace_id=$1",
    [workspace.id],
  );
  assert.deepEqual(await deliverInvitationMail(mailEnv), {
    sent: 0,
    queued: 0,
    failed: 0,
  });
  assert.equal(sink.messages.length, 2);
  await owner.query(
    "UPDATE workspace_invitation_managers SET expires_at=NULL WHERE workspace_id=$1",
    [workspace.id],
  );
  const history = (await (await api(route(workspace.id), { cookie })).json())
    .invitations;
  assert.deepEqual(
    Object.fromEntries(history.map(({ id, delivery }) => [id, delivery])),
    {
      [sent.id]: "sent",
      [retry.id]: "sent",
      [rejected.id]: "failed",
      [cancelled.id]: "discarded",
      [expired.id]: "discarded",
      [revoked.id]: "discarded",
    },
  );
  const record = (
    await owner.query(
      "SELECT token_digest,mail_nonce,mail_attempts FROM workspace_invitations WHERE workspace_id=$1 AND id=$2",
      [workspace.id, retry.id],
    )
  ).rows[0];
  assert.notEqual(record.token_digest, new URL(retry.url).hash.slice(1));
  assert.equal(record.mail_nonce, null);
  assert.equal(record.mail_attempts, 2);

  const scheduled = await issue("scheduled");
  const apiStopped = once(apiProcess, "exit");
  apiProcess.kill();
  await apiStopped;
  mailProcess = spawn(process.execPath, ["services/invitations/worker.mjs"], {
    env: { ...process.env, ...mailEnv, INVITATION_MAIL_HEALTH_PORT: "24913" },
    stdio: ["ignore", "ignore", "inherit"],
  });
  let delivered;
  for (let attempt = 0; attempt < 50; attempt++) {
    const {
      rows: [{ mail_nonce }],
    } = await owner.query(
      "SELECT mail_nonce FROM workspace_invitations WHERE workspace_id=$1 AND id=$2",
      [workspace.id, scheduled.id],
    );
    delivered = mail_nonce === null;
    if (delivered) break;
    await wait(100);
  }
  assert.ok(delivered);
  assert.equal(sink.messages.at(-1)?.recipient, "scheduled@example.invalid");
  // The worker is ready once its first round ends, just after the delivery.
  const ready = () =>
    fetch("http://127.0.0.1:24913/internal/health/ready").then((r) => r.status);
  for (let attempt = 0; attempt < 20 && (await ready()) !== 200; attempt++)
    await wait(100);
  assert.equal(await ready(), 200);
});
