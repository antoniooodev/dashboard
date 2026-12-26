import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";
import pg from "pg";
import { generateVAPIDKeys } from "web-push";
import { startLocalDatabase } from "../scripts/local-database.mjs";
import { smtpSink } from "./helpers/smtp-sink.mjs";

test("SRS §5.10 P1 · deliver authorized workspace email, digest and push with quiet hours and revocation", async (t) => {
  const directory = await mkdtemp(
    join(tmpdir(), "forma-notification-delivery-"),
  );
  const origin = "http://127.0.0.1:25872";
  const sink = smtpSink();
  let child, worker, cluster, admin, pool;
  t.after(async () => {
    for (const process of [child, worker]) {
      if (process?.exitCode === null && process.signalCode === null) {
        const stopped = once(process, "exit");
        process.kill();
        await stopped;
      }
    }
    await pool?.end();
    await admin?.end();
    await cluster?.stop();
    if (sink.server.listening) {
      const closed = once(sink.server, "close");
      sink.server.close();
      await closed;
    }
    await rm(directory, { recursive: true, force: true });
  });
  cluster = await startLocalDatabase(directory, 25871);
  const credentials = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const adminUrl = new URL(cluster.url);
  adminUrl.username = "local_owner";
  adminUrl.password = credentials.admin;
  admin = new pg.Client({ connectionString: adminUrl.href });
  await admin.connect();
  sink.server.listen(0, "127.0.0.1");
  await once(sink.server, "listening");
  const vapid = generateVAPIDKeys();
  const testEnv = {
    NODE_ENV: "test",
    DASHBOARD_LOCAL: "1",
    PUBLIC_ORIGIN: origin,
    API_PORT: "25872",
    DATABASE_URL: cluster.url,
    NOTIFICATION_SMTP_FROM: "forma@example.invalid",
    NOTIFICATION_SMTP_URL: "smtp://127.0.0.1:" + sink.server.address().port,
    NOTIFICATION_VAPID_CONTACT: "mailto:forma@example.invalid",
    NOTIFICATION_VAPID_PUBLIC_KEY: vapid.publicKey,
    NOTIFICATION_VAPID_PRIVATE_KEY: vapid.privateKey,
  };
  Object.assign(process.env, testEnv);
  ({ pool } = await import("../dist/database.js"));
  const { deliverNotificationBatch } =
    await import("../dist/notification-delivery.js");
  const { notificationTransports } =
    await import("../dist/notification-providers.js");
  child = spawn(process.execPath, ["dist/main.js"], {
    env: { ...process.env, ...testEnv },
    stdio: ["ignore", "ignore", "inherit"],
  });
  async function api(path, actor, method = "GET", body) {
    return fetch(origin + "/api/v1/" + path, {
      method,
      headers: {
        Origin: origin,
        Cookie: actor?.cookie ?? "",
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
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
  async function signIn(address) {
    const response = await api("auth/local", null, "POST");
    assert.equal(response.status, 201);
    const cookie = response.headers.get("set-cookie").split(";")[0];
    const digest = createHash("sha256")
      .update(cookie.split("=")[1])
      .digest("hex");
    const { workspaces } = await (await api("me", { cookie })).json();
    const {
      rows: [{ id }],
    } = await admin.query(
      "SELECT user_id AS id FROM sessions WHERE digest=$1",
      [digest],
    );
    await admin.query(
      "INSERT INTO notification_verified_addresses VALUES($1,$2)",
      [id, address],
    );
    await admin.query(
      "UPDATE profile_preferences SET timezone='UTC' WHERE user_id=$1",
      [id],
    );
    return { cookie, id, digest, workspace: workspaces[0].id };
  }
  const owner = await signIn("retry-owner@example.invalid");
  const peer = await signIn("peer@example.invalid");
  const workspace = owner.workspace;
  await admin.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [workspace, peer.id],
  );
  const settings = (id = workspace) =>
    "me/notifications/delivery?workspace=" + id;
  const device = "me/notifications/delivery/push?workspace=" + workspace;
  const inbox = "me/notifications";
  const { items: initialDeadlines } = await (
    await api(inbox + "?source=deadline&workspace=" + workspace, owner)
  ).json();
  for (const notice of initialDeadlines) {
    assert.equal(
      (
        await api(
          inbox + "/deadline/" + notice.id + "/read?workspace=" + workspace,
          owner,
          "PUT",
        )
      ).status,
      204,
    );
  }
  const preference = (mode = "instant", quiet = null, digestAt = 0) => ({
    email_mode: mode,
    quiet_start: quiet?.[0] ?? null,
    quiet_end: quiet?.[1] ?? null,
    digest_at: digestAt,
  });
  assert.equal((await api(settings(peer.workspace), owner)).status, 403);
  assert.equal((await api(settings(), owner, "PUT", preference())).status, 403);
  await admin.query(
    "INSERT INTO workspace_notification_channels VALUES($1,true,true)",
    [workspace],
  );
  const available = await (await api(settings(), owner)).json();
  assert.equal(available.email_available, true);
  assert.equal(available.push_key, vapid.publicKey);
  assert.equal(available.email_mode, "off");
  assert.equal(
    (await api(settings(), owner, "PUT", preference("instant", [1, 1]))).status,
    400,
  );
  const subscription = {
    endpoint: "https://fcm.googleapis.com/fcm/send/synthetic",
    keys: {
      p256dh: generateVAPIDKeys().publicKey,
      auth: randomBytes(16).toString("base64url"),
    },
  };
  assert.equal(
    (
      await api(device, owner, "PUT", {
        ...subscription,
        endpoint: "https://127.0.0.1/private",
      })
    ).status,
    400,
  );
  assert.equal((await api(device, owner, "PUT", subscription)).status, 200);

  const {
    rows: [{ minute, day }],
  } = await admin.query(
    `SELECT extract(hour FROM now() AT TIME ZONE 'UTC')::integer*60 +
      extract(minute FROM now() AT TIME ZONE 'UTC')::integer AS minute,
      (now() AT TIME ZONE 'UTC')::date::text AS day`,
  );
  assert.equal((await api(settings(), peer, "PUT", preference())).status, 200);
  assert.equal(
    (
      await api(
        settings(),
        owner,
        "PUT",
        preference("instant", minute > 2 ? [minute - 1, 2] : [1430, 30]),
      )
    ).status,
    200,
  );
  const {
    rows: [project],
  } = await admin.query(
    "SELECT id FROM projects WHERE workspace_id=$1 LIMIT 1",
    [workspace],
  );
  const createTask = async (label) => {
    const response = await api(
      "workspaces/" + workspace + "/tasks",
      owner,
      "POST",
      {
        title: label,
        project_id: project.id,
        due: day,
        priority: "Media",
      },
    );
    assert.equal(response.status, 201);
    return (await response.json()).id;
  };
  const sensitive = "Confidential projected amount 948321";
  const first = await createTask(sensitive);
  const transport = notificationTransports(origin);
  const pushed = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    if (String(url) !== subscription.endpoint)
      return originalFetch(url, options);
    pushed.push({ url, options });
    return new Response(null, { status: 201 });
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const due = () =>
    admin.query(
      "UPDATE notification_delivery_preferences SET next_check=now()",
    );
  assert.equal(await deliverNotificationBatch(transport), 2);
  assert.equal(pushed.length, 0);
  assert.deepEqual(sink.recipients, []);
  assert.equal((await api(settings(), owner, "PUT", preference())).status, 200);
  await deliverNotificationBatch(transport);
  assert.deepEqual(sink.recipients, ["retry-owner@example.invalid"]);
  assert.equal(sink.messages.length, 0);
  assert.equal(pushed.length, 1);
  assert.equal(pushed[0].options.redirect, "error");
  assert.equal(
    new Headers(pushed[0].options.headers).get("Content-Encoding"),
    "aes128gcm",
  );
  assert.ok(pushed[0].options.body.byteLength > 20);
  assert.ok(
    !Buffer.from(pushed[0].options.body).includes(Buffer.from(sensitive)),
  );
  await due();
  await Promise.all([
    deliverNotificationBatch(transport),
    deliverNotificationBatch(transport),
  ]);
  assert.equal(sink.messages.length, 1);
  assert.equal(pushed.length, 1);
  assert.match(sink.messages[0].data, /Subject: Forma alerts/);
  assert.match(sink.messages[0].data, /notifications=1/);
  assert.ok(!sink.messages[0].data.includes(sensitive));
  assert.ok(!sink.messages[0].data.includes(first));

  assert.equal((await api(device, peer, "DELETE")).status, 204);
  assert.equal(
    (await (await api(settings(), owner)).json()).push_enabled,
    true,
  );
  assert.equal((await api(device, owner, "DELETE")).status, 204);
  assert.equal(
    (await api(settings(), owner, "PUT", preference("digest"))).status,
    200,
  );
  await admin.query(
    "UPDATE notification_delivery_preferences SET email_since=now()-interval '2 days' WHERE user_id=$1",
    [owner.id],
  );
  // The next message follows the language that the person has just chosen.
  const { name, version } = await (await api("me", owner)).json();
  assert.equal(
    (
      await api("me/profile", owner, "PUT", {
        name,
        timezone: "UTC",
        version,
        language: "es",
      })
    ).status,
    200,
  );
  await createTask("Second sensitive record");
  await createTask("Third sensitive record");
  await due();
  await deliverNotificationBatch(transport);
  assert.equal(sink.messages.length, 2);
  assert.match(sink.messages[1].data, /Subject: Avisos de Forma/);
  assert.match(sink.messages[1].data, /2 avisos nuevos/);
  await createTask("Wait for the next digest");
  await due();
  await deliverNotificationBatch(transport);
  assert.equal(sink.messages.length, 2);
  assert.equal(pushed.length, 1);

  await api(settings(), owner, "PUT", preference());
  await api(device, owner, "PUT", subscription);
  await createTask("Revoked before delivery");
  await admin.query(
    "UPDATE memberships SET active=false WHERE workspace_id=$1 AND user_id=$2",
    [workspace, owner.id],
  );
  assert.equal((await api(settings(), owner)).status, 403);
  await due();
  await deliverNotificationBatch(transport);
  assert.equal(sink.messages.length, 2);
  assert.equal(pushed.length, 1);
  assert.equal(
    (
      await admin.query(
        "SELECT 1 FROM notification_delivery_preferences WHERE user_id=$1",
        [owner.id],
      )
    ).rowCount,
    0,
  );
  worker = spawn(process.execPath, ["services/notifications/worker.mjs"], {
    env: {
      ...process.env,
      ...testEnv,
      NOTIFICATION_WORKER_HEALTH_PORT: "25873",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  const healthy = () =>
    originalFetch("http://127.0.0.1:25873/internal/health/ready").then(
      (response) => response.ok,
      () => false,
    );
  for (let attempt = 0; attempt < 50 && !(await healthy()); attempt++)
    await wait(100);
  assert.equal(await healthy(), true);
});
