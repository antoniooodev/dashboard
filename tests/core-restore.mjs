// Rehearse a cold physical restore on isolated synthetic clusters of the same PostgreSQL major.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import pg from "pg";
import {
  S3Client,
  ListObjectsV2Command,
  CreateBucketCommand,
  DeleteBucketCommand,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { startLocalDatabase } from "../scripts/local-database.mjs";

const root = await mkdtemp(join(tmpdir(), "forma-dr-"));
const source = join(root, "a"),
  target = join(root, "b"),
  backup = join(root, "snapshot");
const origin = "http://127.0.0.1:54513";
let cluster, apiProcess;
const verifyObjects = process.env.TEST_ATTACHMENTS === "1";
if (
  verifyObjects &&
  !["localhost", "127.0.0.1"].includes(
    new URL(process.env.S3_ENDPOINT).hostname,
  )
)
  throw new Error(
    "Object recovery tests require a disposable loopback S3 service.",
  );
const s3 = verifyObjects
  ? new S3Client({
      region: "us-east-1",
      forcePathStyle: true,
      endpoint: process.env.S3_ENDPOINT,
      credentials: {
        accessKeyId: process.env.S3_ACCESS_KEY_ID,
        secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
      },
    })
  : null;
const buckets = [];
const snapshots = [];
async function createTestBucket() {
  const Bucket = "forma-dr-" + randomUUID();
  await s3.send(new CreateBucketCommand({ Bucket }));
  buckets.push(Bucket);
  return Bucket;
}
async function launchApi(bucket) {
  apiProcess = spawn(process.execPath, ["apps/api/dist/main.js"], {
    env: {
      ...process.env,
      NODE_ENV: "test",
      DATABASE_URL: cluster.url,
      ...(bucket ? { S3_BUCKET: bucket } : {}),
      API_PORT: "54513",
      PUBLIC_ORIGIN: origin,
      DASHBOARD_LOCAL: "1",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  for (let i = 0; i < 100; i++) {
    if (apiProcess.exitCode !== null)
      throw new Error("Restore API exited before readiness");
    if (
      await fetch(origin + "/api/v1/auth/mode").then(
        (r) => r.ok,
        () => false,
      )
    )
      return;
    await wait(100);
  }
  throw new Error("Restore API readiness timed out");
}
async function stopApi() {
  if (
    apiProcess &&
    apiProcess.exitCode === null &&
    apiProcess.signalCode === null
  ) {
    const stopped = new Promise((resolve) => apiProcess.once("exit", resolve));
    apiProcess.kill();
    await stopped;
  }
  apiProcess = undefined;
}
function api(path, token, method = "GET", body) {
  return fetch(origin + "/api/v1/" + path, {
    method,
    headers: {
      Origin: origin,
      Cookie: token ?? "",
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}
async function signup() {
  const response = await api("auth/local", null, "POST");
  assert.equal(response.status, 201);
  return response.headers.get("set-cookie").split(";")[0];
}
const digest = (token) =>
  createHash("sha256").update(token.split("=")[1]).digest("hex");
async function ownerConnection(directory, port, work) {
  const keys = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const db = new pg.Client({
    host: "127.0.0.1",
    port,
    user: "local_owner",
    password: keys.admin,
    database: "postgres",
  });
  await db.connect();
  try {
    return await work(db);
  } finally {
    await db.end();
  }
}
try {
  cluster = await startLocalDatabase(source, 54511);
  const originalBucket = verifyObjects ? await createTestBucket() : undefined;
  await launchApi(originalBucket);
  const author = await signup(),
    peer = await signup();
  const workspaces = (await (await api("me", author)).json()).workspaces;
  const first = workspaces.find((w) => w.name === "Studio Atlas").id;
  const other = workspaces.find((w) => w.name === "Laboratorio").id;
  const peerWorkspace = (await (await api("me", peer)).json()).workspaces[0].id;
  const notePath = "workspaces/" + first + "/notes";
  const created = await api(notePath, author, "POST", {
    title: "Recovery canary",
    content: "Before revision",
  });
  assert.equal(created.status, 201);
  const { id } = await created.json();
  const fileId = randomUUID();
  const filePath = notePath + "/" + id + "/attachments/" + fileId;
  const fixture = Buffer.from("Private recovery fixture");
  const folderPath = "workspaces/" + first + "/storage/folders/" + randomUUID();
  const libraryFile = folderPath + "/files/" + randomUUID(),
    priorId = randomUUID();
  if (s3) {
    assert.equal(
      (
        await api(folderPath, author, "PUT", {
          name: "Recovery folder",
          scope: "personal",
          access_mode: "read",
          revision: 0,
        })
      ).status,
      200,
    );
    const payload = { filename: "guide.txt", data: fixture.toString("base64") };
    assert.equal((await api(libraryFile, author, "PUT", payload)).status, 200);
    assert.equal(
      (
        await api(libraryFile + "/content", author, "PATCH", {
          ...payload,
          data: Buffer.from("Replaced bytes").toString("base64"),
          revision: 1,
          upload_id: priorId,
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await api(filePath, author, "PUT", {
          filename: "recovery.txt",
          data: fixture.toString("base64"),
        })
      ).status,
      200,
    );
  }
  const blocks = {
    type: "doc",
    content: [
      {
        type: "checklist",
        attrs: { checked: true },
        content: [{ type: "text", text: "After revision" }],
      },
    ],
  };
  const saved = await api(notePath + "/" + id, author, "PUT", {
    version: 1,
    title: "Recovery canary",
    blocks,
    archived: false,
    tags: ["recovery"],
    favorite: true,
  });
  assert.equal(saved.status, 200);
  const firstProjects = (
    await (await api("workspaces/" + first + "/overview", author)).json()
  ).projects.map((p) => p.id);
  const peerProjects = (
    await (await api("workspaces/" + peerWorkspace + "/overview", peer)).json()
  ).projects.map((p) => p.id);
  assert.equal(firstProjects.length, 4);
  assert.equal(peerProjects.length, 4);
  const accounts = await ownerConnection(source, 54511, async (db) => {
    const lookup = async (token) =>
      (
        await db.query("SELECT user_id FROM sessions WHERE digest=$1", [
          digest(token),
        ])
      ).rows[0].user_id;
    const authorId = await lookup(author),
      peerId = await lookup(peer);
    await db.query(
      "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
      [first, peerId],
    );
    await db.query(
      "UPDATE memberships SET active=false WHERE workspace_id=$1 AND user_id=$2",
      [other, authorId],
    );
    return [authorId, peerId];
  });
  await stopApi();
  await cluster.stop();
  cluster = undefined;
  await cp(join(source, "postgres"), backup, { recursive: true });
  if (s3) {
    const objects = await s3.send(
      new ListObjectsV2Command({ Bucket: originalBucket }),
    );
    assert.equal(objects.Contents.length, 3);
    for (const { Key } of objects.Contents) {
      const path = join(root, "snapshot-" + snapshots.length);
      const object = await s3.send(
        new GetObjectCommand({ Bucket: originalBucket, Key }),
      );
      await writeFile(path, await object.Body.transformToByteArray(), {
        mode: 0o600,
      });
      snapshots.push({ Key, path });
    }
  }
  const started = performance.now();
  const recoveredBucket = s3 ? await createTestBucket() : undefined;
  for (const { Key, path } of snapshots)
    await s3.send(
      new PutObjectCommand({
        Bucket: recoveredBucket,
        Key,
        Body: await readFile(path),
      }),
    );
  await mkdir(target);
  await cp(backup, join(target, "postgres"), { recursive: true });
  // Supply the test environment's credentials separately from the data snapshot.
  await cp(join(source, "database.json"), join(target, "database.json"));
  cluster = await startLocalDatabase(target, 54512);
  const [newAuthor, newPeer] = await ownerConnection(
    target,
    54512,
    async (db) => {
      await db.query("BEGIN");
      try {
        await db.query("DELETE FROM sessions");
        await db.query("DELETE FROM login_flows");
        const sessions = [];
        for (const account of accounts) {
          const token = "forma_session=" + randomBytes(32).toString("hex");
          await db.query(
            "INSERT INTO sessions(digest,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour')",
            [digest(token), account],
          );
          sessions.push(token);
        }
        await db.query("COMMIT");
        return sessions;
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    },
  );
  await launchApi(recoveredBucket);
  if (s3) {
    assert.equal(
      await (await api(libraryFile, newAuthor)).text(),
      "Replaced bytes",
    );
    assert.equal((await api(libraryFile, newPeer)).status, 404);
    const previous = folderPath + "/files/" + priorId;
    assert.equal((await api(previous, newAuthor)).status, 404);
    assert.equal(
      (await api(previous + "/restore", newAuthor, "POST")).status,
      201,
    );
    assert.equal(
      await (await api(previous, newAuthor)).text(),
      fixture.toString(),
    );
    assert.equal((await api(filePath, author)).status, 401);
    assert.equal((await api(filePath, newPeer)).status, 404);
    assert.equal(
      await (await api(filePath, newAuthor)).text(),
      fixture.toString(),
    );
  }
  assert.equal((await api("me", author)).status, 401);
  assert.equal((await api("me", peer)).status, 401);
  const note = await (await api(notePath + "/" + id, newAuthor)).json();
  assert.deepEqual(note.blocks, blocks);
  assert.deepEqual(
    (await (await api(notePath + "/" + id + "/versions/2", newAuthor)).json())
      .blocks,
    blocks,
  );
  assert.deepEqual(
    [note.content, note.version, note.favorite, note.tags],
    ["After revision", 2, true, ["recovery"]],
  );
  assert.equal(
    (await (await api(notePath + "/" + id + "/versions/1", newAuthor)).json())
      .content,
    "Before revision",
  );
  assert.equal((await api(notePath + "/" + id, newPeer)).status, 404);
  assert.deepEqual(
    await (await api(notePath + "?q=recovery", newPeer)).json(),
    [],
  );
  assert.equal(
    (await api("workspaces/" + other + "/overview", newAuthor)).status,
    403,
  );
  assert.equal(
    (await api("workspaces/" + peerWorkspace + "/overview", newAuthor)).status,
    403,
  );
  for (const [w, token, expected] of [
    [first, newAuthor, firstProjects],
    [peerWorkspace, newPeer, peerProjects],
  ]) {
    assert.deepEqual(
      (
        await (await api("workspaces/" + w + "/overview", token)).json()
      ).projects.map((p) => p.id),
      expected,
    );
  }
  console.log(
    "PASS cold core restore, restricted API reads, private revisions, tenant isolation, suspended membership and invalidated sessions (" +
      Math.round(performance.now() - started) +
      " ms on the synthetic fixture).",
  );
} finally {
  await stopApi();
  if (cluster) await cluster.stop();
  for (const Bucket of buckets) {
    const objects = await s3.send(new ListObjectsV2Command({ Bucket }));
    for (const { Key } of objects.Contents ?? [])
      await s3.send(new DeleteObjectCommand({ Bucket, Key }));
    await s3.send(new DeleteBucketCommand({ Bucket }));
  }
  s3?.destroy();
  await rm(root, { recursive: true, force: true });
}
