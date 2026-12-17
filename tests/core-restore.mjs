// Rehearse a cold physical restore on isolated synthetic clusters of the same PostgreSQL major.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";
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
import {
  captureWorkspaceManifest,
  compareCutoverManifests,
  otherWorkspaceFingerprint,
} from "../scripts/workspace-restore-manifest.mjs";

const root = await mkdtemp(join(tmpdir(), "forma-dr-"));
const source = join(root, "a"),
  target = join(root, "b"),
  backup = join(root, "snapshot"),
  candidate = join(root, "candidate");
const origin = "http://127.0.0.1:54513";
const candidateDatabasePort = 54514;
const candidateApiPort = 54515;
let apiOrigin = origin;
let cluster, isolatedSnapshot, preservedCurrent, apiProcess;
const runFile = promisify(execFile);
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
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
async function createTestBucket() {
  const Bucket = "forma-dr-" + randomUUID();
  await s3.send(new CreateBucketCommand({ Bucket }));
  buckets.push(Bucket);
  return Bucket;
}
async function readObject(Bucket, Key) {
  const { Body, ContentType } = await s3.send(
    new GetObjectCommand({ Bucket, Key }),
  );
  return { bytes: await Body.transformToByteArray(), ContentType };
}
async function verifyObject(bucket, { Key, size, digest, ContentType }) {
  const restored = await readObject(bucket, Key);
  assert.equal(restored.bytes.length, size, "Snapshot object size changed");
  assert.equal(
    sha256(restored.bytes),
    digest,
    "Snapshot object digest changed",
  );
  assert.equal(restored.ContentType, ContentType, "Snapshot MIME type changed");
}
async function launchApi(bucket, port = 54513) {
  const url = "http://127.0.0.1:" + port;
  apiProcess = spawn(process.execPath, ["apps/api/dist/main.js"], {
    env: {
      ...process.env,
      NODE_ENV: "test",
      DATABASE_URL: cluster.url,
      ...(bucket ? { S3_BUCKET: bucket } : {}),
      API_PORT: String(port),
      PUBLIC_ORIGIN: url,
      DASHBOARD_LOCAL: "1",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  for (let i = 0; i < 100; i++) {
    if (apiProcess.exitCode !== null)
      throw new Error("Restore API exited before readiness");
    if (await apiReady(url)) {
      apiOrigin = url;
      return;
    }
    await wait(100);
  }
  throw new Error("Restore API readiness timed out");
}
function apiReady(url) {
  return fetch(url + "/api/v1/auth/mode").then(
    (response) => response.ok,
    () => false,
  );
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
function api(path, token, method = "GET", body, headers = {}) {
  return fetch(apiOrigin + "/api/v1/" + path, {
    method,
    headers: {
      Origin: apiOrigin,
      Cookie: token ?? "",
      "Content-Type": "application/json",
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}
async function details(path, token) {
  const response = await api(path, token);
  assert.equal(response.status, 200, path);
  return response.json();
}
function pickFields(record, fields) {
  return Object.fromEntries(fields.map((field) => [field, record[field]]));
}
async function signup() {
  const response = await api("auth/local", null, "POST");
  assert.equal(response.status, 201);
  return response.headers.get("set-cookie").split(";")[0];
}
const digest = (token) => sha256(token.split("=")[1]);
async function ownerUrl(directory, port) {
  const keys = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const url = new URL("postgresql://127.0.0.1:" + port + "/postgres");
  url.username = "local_owner";
  url.password = keys.admin;
  return url.href;
}
async function ownerConnection(directory, port, work) {
  const db = new pg.Client({
    connectionString: await ownerUrl(directory, port),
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
    peer = await signup(),
    handoverOperator = await signup();
  const workspaces = (await (await api("me", author)).json()).workspaces;
  const first = workspaces.find((w) => w.name === "Studio Atlas").id;
  const other = workspaces.find((w) => w.name === "Laboratorio").id;
  const peerWorkspace = (await (await api("me", peer)).json()).workspaces[0].id;
  const ownerProfile = await details("me", author);
  const peerProfile = await details("me", peer);
  const handoverOperatorId = (await details("me", handoverOperator)).account_id;
  await ownerConnection(source, 54511, async (db) => {
    assert.equal(
      (
        await db.query("SELECT bootstrap_platform_owner($1) AS revision", [
          ownerProfile.account_id,
        ])
      ).rows[0].revision,
      1,
    );
  });
  const grant = await api(
    "platform/delegations/workspace_operator/" + peerProfile.account_id,
    author,
    "PUT",
    {
      scope_id: first,
      revision: 0,
      expected_expires_at: null,
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    },
    { "Idempotency-Key": randomUUID() },
  );
  assert.equal(grant.status, 200);
  const defaultsPath = "platform/workspace-defaults";
  const configured = await api(
    defaultsPath,
    author,
    "PUT",
    {
      revision: 0,
      modules: ["notes"],
      storage: null,
    },
    { "Idempotency-Key": randomUUID() },
  );
  assert.equal(configured.status, 200);
  const workspaceDefaults = await configured.json();
  const governanceAuditPath = "platform/governance/audit";
  const governanceAudit = await details(governanceAuditPath, author);
  assert.deepEqual(
    governanceAudit.items.map(({ kind }) => kind),
    ["workspace_defaults_changed", "delegation_granted", "bootstrap"],
  );
  const issuedInvitation = await api(
    "workspaces/" + first + "/admin/invitations",
    author,
    "POST",
    { email: "recovery-invite@example.invalid" },
  );
  assert.equal(issuedInvitation.status, 201);
  const invitationToken = new URL(
    (await issuedInvitation.json()).url,
  ).hash.slice(1);
  const invitationClient = new pg.Client({ connectionString: cluster.url });
  await invitationClient.connect();
  try {
    const { rows } = await invitationClient.query(
      "SELECT accept_workspace_invitation($1,$2,$3,$4,$5) AS id",
      [
        sha256(invitationToken),
        "https://identity.example.invalid",
        randomUUID(),
        "recovery-other@example.invalid",
        "Synthetic account",
      ],
    );
    assert.deepEqual(rows, [{ id: null }]);
  } finally {
    await invitationClient.end();
  }
  const invitationAuditPath =
    "workspaces/" + first + "/admin/settings-audit?source=invitation_security";
  const invitationAudit = await details(invitationAuditPath, author);
  assert.equal(invitationAudit.events.length, 1);
  assert.deepEqual(invitationAudit.events[0].change, {
    reason: "verified_recipient_mismatch",
  });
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
  const firstOverview = await (
    await api("workspaces/" + first + "/overview", author)
  ).json();
  const seedProject = firstOverview.projects[0];
  const projectDetails =
    "workspaces/" + first + "/projects/" + seedProject.id + "/details";
  const projectMetadata = {
    code: "RESTORE_QA",
    description: "Project metadata recovery fixture",
    status: "on_hold",
    starts_on: "2027-06-03",
    ends_on: "2027-06-12",
  };
  const updatedProject = await api(projectDetails, author, "PUT", {
    ...projectMetadata,
    name: seedProject.name,
    category: seedProject.category,
    color: seedProject.color,
    version: 1,
  });
  assert.equal(updatedProject.status, 200);
  const task = firstOverview.tasks.find((entry) => entry.project_id);
  const taskPath = "workspaces/" + first + "/tasks/" + task.id;
  const taskPlanning = await api(
    "workspaces/" + first + "/tasks",
    author,
    "POST",
    {
      title: "Synthetic restore recurring milestone",
      project_id: task.project_id,
      priority: "Media",
      due: "2027-06-05",
      milestone: true,
      estimated_minutes: 120,
      parent_id: task.id,
      recurrence: { frequency: "weekly", count: 2 },
    },
  );
  assert.equal(taskPlanning.status, 201);
  const rollupPath =
    "workspaces/" + first + "/projects/" + task.project_id + "/overview";
  const taskFile = taskPath + "/attachments/" + randomUUID();
  const comment = "Restore task discussion";
  const posted = await api(
    taskPath + "/comments",
    author,
    "POST",
    { body: comment },
    { "Idempotency-Key": randomUUID() },
  );
  assert.equal(posted.status, 201);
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
    assert.equal((await api(taskFile, author, "PUT", payload)).status, 200);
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
  const firstProjects = firstOverview.projects.map((p) => p.id);
  const projectPrerequisites = projectDetails.replace(
    /\/details$/,
    "/dependencies",
  );
  const projectPlanning = projectDetails.replace(/\/details$/, "/planning");
  const prerequisiteProject = firstProjects.find((id) => id !== seedProject.id);
  assert.ok(prerequisiteProject);
  const peerProjects = (
    await (await api("workspaces/" + peerWorkspace + "/overview", peer)).json()
  ).projects.map((p) => p.id);
  assert.equal(firstProjects.length, 4);
  assert.equal(peerProjects.length, 4);
  const revokedSession = "forma_session=" + randomBytes(32).toString("hex");
  const { accounts, revokedMember } = await ownerConnection(
    source,
    54511,
    async (db) => {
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
      const {
        rows: [{ id: revokedMember }],
      } = await db.query(
        "INSERT INTO identities(issuer,subject,name) VALUES('local-development',$1,'Post-snapshot member') RETURNING id",
        [randomUUID()],
      );
      await db.query(
        "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
        [first, revokedMember],
      );
      await db.query(
        "INSERT INTO workspace_membership_lifecycle_grants(workspace_id,operator_id,member_id) VALUES($1,$2,$3)",
        [first, authorId, revokedMember],
      );
      await db.query(
        "INSERT INTO sessions(digest,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour')",
        [digest(revokedSession), revokedMember],
      );
      return { accounts: [authorId, peerId], revokedMember };
    },
  );
  const overviewPath = "workspaces/" + first + "/overview";
  assert.equal((await api(overviewPath, revokedSession)).status, 200);
  const memberDirectory = "workspaces/" + first + "/admin/members";
  const beforeDirectory = await (await api(memberDirectory, author)).json();
  const collaborator = beforeDirectory.members.find(
    (row) => row.canChangeStatus && row.id !== revokedMember,
  );
  assert.ok(collaborator);
  const statusPath = memberDirectory + "/" + collaborator.id + "/status";
  const changed = await api(statusPath, author, "PUT", {
    status: "revoked",
    revision: collaborator.revision,
  });
  assert.equal(changed.status, 200);
  const auditPath = "workspaces/" + first + "/admin/audit";
  const audit = await api(auditPath, author);
  assert.equal(audit.status, 200);
  const originalAudit = await audit.json();
  assert.deepEqual(
    originalAudit.events.map((event) => event.status),
    ["revoked"],
  );
  const originalDirectory = await api(memberDirectory, author);
  assert.equal(originalDirectory.status, 200);
  const members = await originalDirectory.json();
  assert.ok(members.members.some((entry) => entry.id === accounts[1]));
  const usagePath = "workspaces/" + first + "/storage/usage";
  const calendarPath = "workspaces/" + first + "/calendar/events";
  const companyAvailability =
    "workspaces/" + first + "/calendar/workspace/availability-sharing";
  const sharedAvailability = await api(
    "workspaces/" +
      first +
      "/calendar/projects/" +
      seedProject.id +
      "/availability-sharing",
    author,
    "PUT",
    { enabled: true },
  );
  assert.equal(sharedAvailability.status, 200);
  const companyEvent = await api(calendarPath, author, "POST", {
    visibility: "workspace",
    title: "Workspace event recovery fixture",
    description: "Event description at the snapshot",
    event_day: "2027-06-04",
  });
  assert.equal(companyEvent.status, 201);
  const eventPath = calendarPath + "/" + (await companyEvent.json()).id;
  const resourcesPath = "workspaces/" + first + "/calendar/resources";
  const room = await api(resourcesPath, author, "POST", {
    name: "Synthetic restore room",
    kind: "room",
    location: "",
  });
  assert.equal(room.status, 201);
  const calendarBooking = await api(
    resourcesPath + "/" + (await room.json()).id + "/bookings",
    author,
    "POST",
    {
      starts_at: "2031-07-07T10:00:00Z",
      ends_at: "2031-07-07T11:00:00Z",
    },
    { "Idempotency-Key": randomUUID() },
  );
  assert.equal(calendarBooking.status, 201);
  const series = await api(calendarPath, author, "POST", {
    visibility: "personal",
    title: "Synthetic calendar series recovery fixture",
    event_day: "2027-06-05",
    recurrence: { frequency: "weekly", count: 2 },
  });
  assert.equal(series.status, 201);
  const expensePath = "workspaces/" + first + "/finance/expenses";
  const expenseDraft = await api(
    expensePath,
    author,
    "POST",
    {
      spent_on: "2026-11-27",
      amount: "17.25",
      currency: "EUR",
      category: "Synthetic travel",
      description: "Expense description at the snapshot",
      project_id: seedProject.id,
    },
    { "Idempotency-Key": randomUUID() },
  );
  assert.equal(expenseDraft.status, 201);
  const expenseDetails = expensePath + "/" + (await expenseDraft.json()).id;
  const originalRollup = await details(rollupPath, author);
  assert.ok(
    originalRollup.resources.tasks.some((entry) => entry.id === task.id),
  );
  assert.deepEqual(originalRollup.expenseTotals, [
    { currency: "EUR", amount: "17.25" },
  ]);
  const selectiveNote = await api(notePath, author, "POST", {
    title: "Selective canary",
    content: "Content at the snapshot",
  });
  assert.equal(selectiveNote.status, 201);
  const selectivePath = notePath + "/" + (await selectiveNote.json()).id;
  const shared = await api(selectivePath + "/sharing", author, "PUT", {
    scope: "workspace",
    revision: 0,
  });
  assert.equal(shared.status, 200);
  assert.equal((await api(selectivePath, peer)).status, 200);
  const commentsPath = selectivePath + "/comments";
  const commentBody = "Synthetic comment at the snapshot";
  const noteComment = await api(
    commentsPath,
    peer,
    "POST",
    { body: commentBody, mentions: [ownerProfile.account_id] },
    { "Idempotency-Key": randomUUID() },
  );
  assert.equal(noteComment.status, 201);
  const mentionInbox = "me/notifications?workspace=" + first + "&source=notes";
  const [unreadMention] = (await details(mentionInbox, author)).items;
  assert.equal(unreadMention.is_read, false);
  const otherNotes = "workspaces/" + peerWorkspace + "/notes";
  const otherNote = await api(otherNotes, peer, "POST", {
    title: "Independent workspace",
    content: "Independent snapshot content",
  });
  assert.equal(otherNote.status, 201);
  const otherNotePath = otherNotes + "/" + (await otherNote.json()).id;
  const selectiveFolder =
    "workspaces/" + first + "/storage/folders/" + randomUUID();
  const selectiveFileId = randomUUID();
  const selectiveFile = selectiveFolder + "/files/" + selectiveFileId;
  const selectiveFilename = "selective-file.txt";
  const selectedBytes = Buffer.from("Selective file at the snapshot");
  const otherFile = otherNotePath + "/attachments/" + randomUUID();
  const otherBytes = Buffer.from("Independent bytes after the snapshot");
  if (s3) {
    assert.equal(
      (
        await api(selectiveFolder, author, "PUT", {
          name: "Selective folder",
          scope: "workspace",
          access_mode: "read",
          revision: 0,
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await api(selectiveFile, author, "PUT", {
          filename: selectiveFilename,
          data: selectedBytes.toString("base64"),
        })
      ).status,
      200,
    );
    const accessible = await api(selectiveFile, peer);
    assert.equal(accessible.status, 200);
    assert.deepEqual(
      Buffer.from(await accessible.arrayBuffer()),
      selectedBytes,
    );
  }
  const originalUsage = s3 ? await (await api(usagePath, author)).json() : null;
  await stopApi();
  const snapshotFingerprint = await ownerConnection(source, 54511, (db) =>
    otherWorkspaceFingerprint(db, first),
  );
  await cluster.stop();
  cluster = undefined;
  const snapshotCutoff = Date.now();
  await cp(join(source, "postgres"), backup, { recursive: true });
  if (s3) {
    const objects = await s3.send(
      new ListObjectsV2Command({ Bucket: originalBucket }),
    );
    assert.equal(objects.Contents.length, 5);
    for (const { Key } of objects.Contents) {
      const path = join(root, "snapshot-" + snapshots.length);
      const { bytes, ContentType } = await readObject(originalBucket, Key);
      await writeFile(path, bytes, { mode: 0o600 });
      snapshots.push({
        Key,
        path,
        ContentType,
        size: bytes.length,
        digest: sha256(bytes),
      });
    }
  }
  const started = performance.now();
  const recoveredBucket = s3 ? await createTestBucket() : undefined;
  for (const snapshot of snapshots) {
    const { Key, path, ContentType } = snapshot;
    const Body = await readFile(path);
    assert.equal(sha256(Body), snapshot.digest, "Backup object digest changed");
    await s3.send(
      new PutObjectCommand({
        Bucket: recoveredBucket,
        Key,
        Body,
        ContentType,
      }),
    );
    await verifyObject(recoveredBucket, snapshot);
  }
  await mkdir(target);
  await cp(backup, join(target, "postgres"), { recursive: true });
  // Supply the test environment's credentials separately from the data snapshot.
  await cp(join(source, "database.json"), join(target, "database.json"));
  cluster = await startLocalDatabase(target, 54512);
  const [newAuthor, newPeer] = await ownerConnection(
    target,
    54512,
    async (db) => {
      assert.deepEqual(
        await otherWorkspaceFingerprint(db, first),
        snapshotFingerprint,
      );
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
  const recoveredDirectory = await api(memberDirectory, newAuthor);
  assert.equal(recoveredDirectory.status, 200);
  assert.deepEqual(await recoveredDirectory.json(), members);
  assert.equal((await api(memberDirectory, newPeer)).status, 403);
  if (s3) {
    const recoveredUsage = await api(usagePath, newAuthor);
    assert.equal(recoveredUsage.status, 200);
    assert.deepEqual(
      (await recoveredUsage.json()).categories,
      originalUsage.categories,
    );
    assert.equal((await api(usagePath, newPeer)).status, 403);
    assert.equal(
      await (await api(taskFile, newAuthor)).text(),
      fixture.toString(),
    );
    assert.equal((await api(taskFile, newPeer)).status, 404);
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
  assert.equal((await api(taskPath + "/comments", newPeer)).status, 404);
  const restoredComments = await (
    await api(taskPath + "/comments", newAuthor)
  ).json();
  assert.equal(restoredComments.items[0].body, comment);
  const restoredProject = await (await api(projectDetails, newAuthor)).json();
  for (const [field, value] of Object.entries(projectMetadata))
    assert.equal(restoredProject[field], value);
  assert.equal(restoredProject.version, 2);
  assert.equal(restoredProject.can_edit, true);
  assert.equal(
    (await (await api(projectDetails, newPeer)).json()).can_edit,
    false,
  );
  assert.deepEqual(
    await (await api(rollupPath, newAuthor)).json(),
    originalRollup,
  );
  assert.deepEqual(
    (await (await api(rollupPath, newPeer)).json()).resources.tasks,
    [],
  );
  const recoveredEvent = await api(eventPath, newPeer);
  assert.equal(recoveredEvent.status, 200);
  const { visibility, response, can_edit } = await recoveredEvent.json();
  assert.deepEqual(
    [visibility, response, can_edit],
    ["workspace", "pending", false],
  );
  assert.equal((await (await api(eventPath, newAuthor)).json()).can_edit, true);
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
  assert.equal((await api(auditPath, newPeer)).status, 403);
  assert.equal((await api(auditPath, newAuthor)).status, 428);
  const steppedUp = await api("auth/local/confirm", newAuthor, "POST");
  assert.equal(steppedUp.status, 204);
  const auditSession = steppedUp.headers.get("set-cookie").split(";")[0];
  const recoveredAudit = await api(auditPath, auditSession);
  assert.equal(recoveredAudit.status, 200);
  assert.deepEqual(await recoveredAudit.json(), originalAudit);
  assert.equal(
    (
      await api(statusPath, auditSession, "PUT", {
        status: "active",
        revision: collaborator.revision + 1,
      })
    ).status,
    409,
  );
  console.log(
    "PASS cold core restore, restricted API reads, private revisions, tenant isolation, suspended membership and invalidated sessions (" +
      Math.round(performance.now() - started) +
      " ms on the synthetic fixture).",
  );

  // AC-21 subset: restore selected content through the live module contracts.
  const snapshotResponse = await api(selectivePath, auditSession);
  assert.equal(snapshotResponse.status, 200);
  const snapshotNote = await snapshotResponse.json();
  assert.equal((await api(selectivePath, newPeer)).status, 200);
  assert.deepEqual(
    (await details(commentsPath, newPeer)).items.map(({ body }) => body),
    [commentBody],
  );
  const currentTeamId = randomUUID();
  const currentExpenseProject = firstOverview.projects.find(
    ({ id }) => id !== seedProject.id,
  );
  const replayResources = await Promise.all(
    [
      {
        path: projectDetails,
        fields: [
          "code",
          "name",
          "category",
          "color",
          "description",
          "status",
          "starts_on",
          "ends_on",
        ],
        changes: {
          description: "Replaced project description",
          workspace_team_id: currentTeamId,
        },
        revision: "version",
        peerWriteStatus: 403,
      },
      {
        path: taskPath + "/details",
        fields: [
          "title",
          "project_id",
          "due",
          "priority",
          "description",
          "starts_on",
          "tags",
          "checklist",
        ],
        changes: { description: "Replaced task description" },
        revision: "version",
        peerWriteStatus: 404,
      },
      {
        path: eventPath,
        fields: ["title", "description", "event_day", "last_day"],
        changes: { description: "Replaced event description" },
        revision: "event_version",
        peerWriteStatus: 403,
      },
      {
        path: expenseDetails,
        fields: ["spent_on", "amount", "currency", "category", "description"],
        changes: {
          amount: "51",
          description: "Replaced expense description",
          project_id: currentExpenseProject.id,
        },
        revision: "revision",
        peerWriteStatus: 404,
      },
    ].map(async (resource) => {
      const snapshot = await details(resource.path, auditSession);
      return { ...resource, snapshot };
    }),
  );
  let snapshotFile;
  if (s3) {
    const recovered = await api(selectiveFile, auditSession);
    assert.equal(recovered.status, 200);
    snapshotFile = Buffer.from(await recovered.arrayBuffer());
    assert.deepEqual(snapshotFile, selectedBytes);
    assert.equal((await api(selectiveFile, newPeer)).status, 200);
  }
  await stopApi();
  isolatedSnapshot = cluster;
  cluster = undefined;
  cluster = await startLocalDatabase(source, 54511);
  await launchApi(originalBucket);
  assert.equal(
    (
      await api(
        "me/notifications/notes/" +
          unreadMention.id +
          "/read?workspace=" +
          first,
        author,
        "PUT",
      )
    ).status,
    204,
  );
  assert.equal(
    (await api(projectPrerequisites + "/" + prerequisiteProject, author, "PUT"))
      .status,
    204,
  );
  const plannedBudget = { amount: "1250.5", currency: "EUR" };
  assert.equal(
    (
      await api(projectPlanning, author, "PUT", {
        revision: 0,
        budget: plannedBudget,
      })
    ).status,
    200,
  );
  const allocation = await api(projectPlanning, author, "PUT", {
    revision: 1,
    allocation: {
      member_id: accounts[0],
      starts_on: "2027-01-08",
      ends_on: "2027-01-15",
      minutes: 360,
    },
  });
  assert.equal(allocation.status, 200);
  const currentProjectPlan = await allocation.json();
  const sharedTemplateId = randomUUID();
  const sharedTemplatePath = `workspaces/${first}/templates/task/shared/${sharedTemplateId}`;
  const coedited = await api(`workspaces/${first}/notes`, author, "POST", {
    title: "Synthetic collaborative recovery page",
    content: "Previous draft",
  });
  assert.equal(coedited.status, 201);
  const coeditedPage = `workspaces/${first}/notes/${(await coedited.json()).id}`;
  assert.equal(
    (
      await api(coeditedPage + "/sharing", author, "PUT", {
        scope: "named",
        revision: 0,
        readers: [accounts[1]],
        editors: [accounts[1]],
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await api(coeditedPage + "/collaboration", peer, "PUT", {
        version: 1,
        blocks: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "Coedited body after snapshot" }],
            },
          ],
        },
      })
    ).status,
    200,
  );
  await ownerConnection(source, 54511, async (db) => {
    await db.query(
      `INSERT INTO workspace_module_delegations(workspace_id,user_id,module,expires_at)
       VALUES($1,$2,'tasks',now()+interval '1 hour') ON CONFLICT(workspace_id,user_id,module)
       DO UPDATE SET expires_at=excluded.expires_at`,
      [first, accounts[0]],
    );
    await db.query(
      "INSERT INTO platform_workspace_provisioners(operator_id,expires_at) VALUES($1,now()+interval '1 hour')",
      [ownerProfile.account_id],
    );
    await db.query(
      "INSERT INTO platform_workspace_operators(workspace_id,operator_id,expires_at) VALUES($1,$2,now()+interval '1 hour')",
      [first, ownerProfile.account_id],
    );
  });
  const publication = await api(sharedTemplatePath, author, "PUT", {
    name: "Synthetic shared recovery template",
    fields: { title: "Synthetic project checklist", priority: "Media" },
  });
  assert.equal(publication.status, 200);
  const currentSharedTemplate = await details(sharedTemplatePath, peer);
  const cloneScope = "platform/workspaces/" + first;
  const templatePath = cloneScope + "/templates";
  const { snapshot: cloneSnapshot } = await details(
    cloneScope + "/clone",
    author,
  );
  const savedTemplate = await api(
    templatePath,
    author,
    "POST",
    {
      name: "Configuration saved after snapshot",
      snapshot: cloneSnapshot,
      sections: ["timezone", "structure"],
    },
    { "Idempotency-Key": randomUUID() },
  );
  assert.equal(savedTemplate.status, 201);
  const currentTemplates = await details(templatePath, author);
  assert.equal(currentTemplates[0].id, (await savedTemplate.json()).id);
  assert.equal(
    (await api(companyAvailability, author, "PUT", { enabled: true })).status,
    200,
  );
  await ownerConnection(source, 54511, (db) =>
    db.query(
      "INSERT INTO workspace_member_limit_events(workspace_id,revision,member_limit,actor_id) VALUES($1,1,99,$2)",
      [first, accounts[0]],
    ),
  );
  const membershipAfterSnapshot = await api(
    memberDirectory + "/" + revokedMember + "/status",
    author,
    "PUT",
    {
      status: "revoked",
      revision: members.members.find(({ id }) => id === revokedMember).revision,
    },
  );
  assert.equal(membershipAfterSnapshot.status, 200);
  assert.equal((await api(overviewPath, revokedSession)).status, 403);
  const createdTeam = await api(
    "workspaces/" + first + "/teams/" + currentTeamId,
    author,
    "PUT",
    { name: "Team after the snapshot", members: [accounts[0]], revision: 0 },
  );
  assert.equal(createdTeam.status, 200);
  const currentRsvp = await details(eventPath, peer);
  assert.equal(
    (
      await api(eventPath + "/rsvp", peer, "PUT", {
        version: currentRsvp.version,
        response: "accepted",
      })
    ).status,
    200,
  );
  const taskAfterSnapshot = task.status === "in_review" ? "todo" : "in_review";
  const taskBeforeStatus = await details(taskPath + "/details", author);
  assert.equal(
    (
      await api(taskPath, author, "PATCH", {
        version: taskBeforeStatus.version,
        status: taskAfterSnapshot,
      })
    ).status,
    200,
  );
  for (const { path, fields, changes, revision } of replayResources) {
    const current = await details(path, author);
    assert.equal(
      (
        await api(path, author, "PUT", {
          ...pickFields(current, fields),
          ...changes,
          [revision === "revision" ? "revision" : "version"]: current[revision],
        })
      ).status,
      200,
      path,
    );
  }
  const revocation = await api(selectivePath + "/sharing", author, "PUT", {
    scope: "private",
    revision: 1,
  });
  assert.equal(revocation.status, 200);
  const latestSharing = await revocation.json();
  const incidentAt = Date.now();
  const damaged = await api(selectivePath, author, "PUT", {
    version: snapshotNote.version,
    title: snapshotNote.title,
    content: "Replaced source content",
    archived: false,
  });
  assert.equal(damaged.status, 200);
  const liveNote = await damaged.json();
  const otherUpdate = await api(otherNotePath, peer, "PUT", {
    version: 1,
    title: "Independent workspace",
    content: "Independent post-snapshot content",
    archived: false,
  });
  assert.equal(otherUpdate.status, 200);
  const otherLatest = await otherUpdate.json();
  const otherExpense = await api(
    "workspaces/" + peerWorkspace + "/finance/expenses",
    peer,
    "POST",
    {
      spent_on: "2026-11-27",
      amount: "12",
      currency: "EUR",
      category: "Synthetic category",
      description: "Other workspace post-snapshot expense",
    },
    { "Idempotency-Key": randomUUID() },
  );
  assert.equal(otherExpense.status, 201);
  if (s3) {
    assert.equal(
      (
        await api(selectiveFolder, author, "PUT", {
          name: "Selective folder",
          scope: "personal",
          access_mode: "read",
          revision: 1,
        })
      ).status,
      200,
    );
    assert.equal((await api(selectiveFile, peer)).status, 404);
    assert.equal(
      (
        await api(selectiveFile + "/content", author, "PATCH", {
          filename: selectiveFilename,
          data: Buffer.from("Replaced source file").toString("base64"),
          revision: 1,
          upload_id: randomUUID(),
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await api(otherFile, peer, "PUT", {
          filename: "independent.txt",
          data: otherBytes.toString("base64"),
        })
      ).status,
      200,
    );
    const hold = await ownerConnection(source, 54511, (db) =>
      db.query(
        "UPDATE workspace_storage_policies SET retention_days=0,deletion_hold=true WHERE workspace_id=$1 AND NOT deletion_hold",
        [first],
      ),
    );
    assert.equal(hold.rowCount, 1);
  }
  const outsideWorkspace = (directory, port) =>
    ownerConnection(directory, port, (db) =>
      otherWorkspaceFingerprint(db, first),
    );
  const unaffected = () => outsideWorkspace(source, 54511);
  const beforeRestore = await unaffected();
  assert.notDeepEqual(beforeRestore, snapshotFingerprint);
  const [snapshotConnection, currentConnection] = await Promise.all([
    ownerUrl(target, 54512),
    ownerUrl(source, 54511),
  ]);
  const recoveryCheck = (workspace, options, env) =>
    runFile(
      process.execPath,
      ["scripts/workspace-restore-preflight.mjs", workspace, ...options],
      { env: { ...process.env, ...env } },
    );
  const preflight = (
    workspace = first,
    current = currentConnection,
    objectEnv,
  ) =>
    recoveryCheck(workspace, objectEnv ? ["--verify-objects"] : [], {
      RESTORE_SNAPSHOT_DATABASE_URL: snapshotConnection,
      RESTORE_CURRENT_DATABASE_URL: current,
      ...objectEnv,
    });
  const { stdout } = await preflight();
  const report = JSON.parse(stdout);
  assert.equal(report.workspace, first);
  assert.ok(report.postgresMajor >= 18);
  assert.equal(report.tables.length, Object.keys(beforeRestore).length);
  const table = (name) => report.tables.find(({ table }) => table === name);
  for (const name of [
    "public.note_pages",
    "public.note_sharing",
    "public.projects",
    "public.tasks",
    "public.calendar_events",
  ])
    assert.equal(table(name).changed, true, name);
  assert.equal(table("public.note_attachments").changed, Boolean(s3));
  assert.equal(table("public.workspace_storage_policies").changed, Boolean(s3));
  assert.deepEqual(table("public.expense_drafts"), {
    table: "public.expense_drafts",
    snapshotRows: 1,
    currentRows: 1,
    changed: true,
  });
  assert.ok(!stdout.includes("Other workspace post-snapshot expense"));
  const preflightFails =
    (pattern) =>
    ({ code, stderr, stdout }) =>
      code === 1 && pattern.test(stderr) && stdout === "";
  await assert.rejects(
    preflight(randomUUID()),
    preflightFails(/workspace is missing/i),
  );
  await assert.rejects(
    preflight(first, snapshotConnection),
    preflightFails(/two distinct database copies/i),
  );
  const snapshotAlias = new URL(snapshotConnection);
  snapshotAlias.searchParams.set("application_name", "preflight_alias");
  await assert.rejects(
    preflight(first, snapshotAlias.href),
    preflightFails(/two distinct database copies/i),
  );
  await assert.rejects(
    preflight(first, cluster.url),
    preflightFails(/without row filtering/i),
  );
  await ownerConnection(source, 54511, (db) =>
    db.query(
      "ALTER TABLE expense_drafts ADD COLUMN preflight_fixture_column text",
    ),
  );
  try {
    await assert.rejects(preflight(), preflightFails(/scoped table layout/i));
  } finally {
    await ownerConnection(source, 54511, (db) =>
      db.query(
        "ALTER TABLE expense_drafts DROP COLUMN preflight_fixture_column",
      ),
    );
  }
  assert.deepEqual(await unaffected(), beforeRestore);
  console.log(
    `PASS workspace preflight compares ${report.tables.length} scoped tables and rejects incompatible copies and filtered roles.`,
  );
  const objectEnvironment = (bucket) => ({
    RESTORE_SNAPSHOT_S3_BUCKET: recoveredBucket,
    RESTORE_CURRENT_S3_BUCKET: bucket,
    RESTORE_SNAPSHOT_S3_ENDPOINT: process.env.S3_ENDPOINT,
    RESTORE_CURRENT_S3_ENDPOINT: process.env.S3_ENDPOINT,
    AWS_REGION: "us-east-1",
    AWS_PROFILE: "",
    AWS_ACCESS_KEY_ID: process.env.S3_ACCESS_KEY_ID,
    AWS_SECRET_ACCESS_KEY: process.env.S3_SECRET_ACCESS_KEY,
    AWS_SESSION_TOKEN: "",
  });
  if (s3) {
    const objectEnv = objectEnvironment(originalBucket);
    const verifyStorage = () => preflight(first, currentConnection, objectEnv);
    const checked = await verifyStorage();
    const checks = JSON.parse(checked.stdout).objects;
    assert.equal(checks.valid, true);
    assert.equal(checks.snapshot.verified, 5);
    assert.equal(checks.current.verified, 6);
    assert.ok(checks.current.trashed > 0);
    assert.equal(
      checks.current.verified,
      checks.current.published + checks.current.trashed,
    );
    assert.ok(!checked.stdout.includes(selectiveFileId));
    await assert.rejects(
      preflight(first, currentConnection, {
        ...objectEnv,
        RESTORE_CURRENT_S3_BUCKET: recoveredBucket,
      }),
      preflightFails(/two distinct object storage copies/i),
    );
    const [missing, corrupt] = snapshots;
    const changed = await readFile(corrupt.path);
    changed[0] ^= 1;
    try {
      await s3.send(
        new DeleteObjectCommand({ Bucket: recoveredBucket, Key: missing.Key }),
      );
      await s3.send(
        new PutObjectCommand({
          Bucket: recoveredBucket,
          Key: corrupt.Key,
          Body: changed,
          ContentType: corrupt.ContentType,
        }),
      );
      await assert.rejects(verifyStorage(), (error) => {
        assert.equal(error.code, 2);
        const broken = JSON.parse(error.stdout).objects;
        assert.equal(broken.valid, false);
        assert.equal(broken.snapshot.missing, 1);
        assert.equal(broken.snapshot.corrupt, 1);
        assert.equal(broken.snapshot.verified, 3);
        assert.deepEqual(broken.current, checks.current);
        assert.ok(!error.stdout.includes(missing.Key));
        assert.ok(!error.stdout.includes(corrupt.Key));
        return true;
      });
    } finally {
      for (const object of [missing, corrupt])
        await s3.send(
          new PutObjectCommand({
            Bucket: recoveredBucket,
            Key: object.Key,
            Body: await readFile(object.path),
            ContentType: object.ContentType,
          }),
        );
    }
    console.log(
      "PASS object preflight detects a missing object and same-size corruption in the workspace backup.",
    );
  }

  const inventory = (directory, port) =>
    ownerConnection(directory, port, (db) =>
      captureWorkspaceManifest(db, first),
    );
  await ownerConnection(source, 54511, async (db) => {
    await db.query(
      `INSERT INTO finance_workflow_policies(workspace_id,receipt_policy,cost_center_required,allow_cancel,allow_reimbursement,allow_reopen)
       VALUES($1,$2,false,false,true,true)`,
      [first, s3 ? "required" : "none"],
    );
    await db.query(
      "INSERT INTO finance_allowed_currencies(workspace_id,currency,max_amount) VALUES($1,'EUR',50)",
      [first],
    );
    await db.query(
      `INSERT INTO finance_approver_delegations(workspace_id,user_id,expires_at,can_reimburse)
       VALUES($1,$2,now()+interval '20 minutes',true)`,
      [first, accounts[0]],
    );
  });
  const receiptBytes = Buffer.from("Synthetic recovered receipt\n");
  async function decideRecoveryClaim(action, description) {
    const claimedDraft = await api(
      expensePath,
      peer,
      "POST",
      {
        spent_on: "2026-11-27",
        amount: "12.4",
        currency: "EUR",
        category: "Synthetic finance recovery",
        description,
      },
      { "Idempotency-Key": randomUUID() },
    );
    assert.equal(claimedDraft.status, 201);
    const draftPath = expensePath + "/" + (await claimedDraft.json()).id;
    const claimPath = draftPath + "/claim";
    const receiptPath = draftPath + "/receipts/" + randomUUID();
    if (s3) {
      const uploaded = await api(receiptPath, peer, "PUT", {
        filename: "synthetic-receipt.txt",
        data: receiptBytes.toString("base64"),
      });
      assert.equal(uploaded.status, 200);
      assert.equal((await api(receiptPath, author)).status, 404);
    }
    const submission = await api(
      claimPath,
      peer,
      "POST",
      {
        revision: 1,
        approver_id: accounts[0],
      },
      { "Idempotency-Key": randomUUID() },
    );
    assert.equal(submission.status, 201);
    const decision = await api(
      claimPath,
      author,
      "PUT",
      {
        revision: 1,
        action,
        reason: "Synthetic decision before recovery",
      },
      { "Idempotency-Key": randomUUID() },
    );
    assert.equal(decision.status, 200);
    return { claimPath, receiptPath, claim: await decision.json() };
  }
  const {
    claimPath,
    receiptPath,
    claim: approvedClaim,
  } = await decideRecoveryClaim(
    "approve",
    "Approved fixture preserved by cutover",
  );
  const reimbursed = await api(
    claimPath,
    author,
    "PUT",
    {
      revision: approvedClaim.revision,
      action: "reimburse",
      reason: "Synthetic payment captured before cutover",
    },
    { "Idempotency-Key": randomUUID() },
  );
  assert.equal(reimbursed.status, 200);
  const settledClaim = await reimbursed.json();
  const reconciliation = {
    paid_on: "2026-11-28",
    reference: "SYNTHETIC-RESTORE-PAYMENT",
  };
  assert.equal(
    (
      await api(
        claimPath + "/reconciliation",
        author,
        "PUT",
        {
          revision: settledClaim.revision,
          ...reconciliation,
        },
        { "Idempotency-Key": randomUUID() },
      )
    ).status,
    200,
  );
  const rejected = await decideRecoveryClaim(
    "reject",
    "Rejected fixture with private successor",
  );
  const successorResponse = await api(
    rejected.claimPath + "/reopen",
    peer,
    "POST",
    {
      revision: rejected.claim.revision,
    },
    { "Idempotency-Key": randomUUID() },
  );
  assert.equal(successorResponse.status, 201);
  const successor = await successorResponse.json();
  const successorPath = expensePath + "/" + successor.id;
  assert.equal(successor.has_claim, false);
  assert.equal((await api(successorPath, author)).status, 404);
  const taskWorkflowPath = `workspaces/${first}/tasks/workflow`;
  const categoryPolicyPath = expensePath + "/categories";
  const budgetPath = expensePath + "/budgets";
  const serviceCredentialsPath = `platform/workspaces/${first}/service-credentials`;
  const serviceStatusPath = `service/workspaces/${first}/status`;
  await ownerConnection(source, 54511, async (db) => {
    await db.query(
      `INSERT INTO workspace_module_delegations(workspace_id,user_id,module,expires_at)
       VALUES($1,$2,'finance',clock_timestamp()+interval '1 hour'),($1,$3,'finance',clock_timestamp()+interval '1 hour')
       ON CONFLICT(workspace_id,user_id,module) DO UPDATE SET expires_at=excluded.expires_at`,
      [first, ...accounts],
    );
    await db.query(
      "INSERT INTO finance_report_readers(workspace_id,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour')",
      [first, accounts[1]],
    );
    await db.query(
      "INSERT INTO finance_cost_centers(workspace_id,code,name,active) VALUES($1,'RESTORE','Synthetic recovery center',true)",
      [first],
    );
  });
  const workflowWrite = await api(taskWorkflowPath, author, "PUT", {
    revision: 0,
    blocked_transitions: ["cancelled:in_review"],
  });
  assert.equal(workflowWrite.status, 200);
  const currentWorkflow = await workflowWrite.json();
  const categoryWrite = await api(categoryPolicyPath, author, "PUT", {
    revision: 0,
    categories: ["Future recovery claim category"],
  });
  assert.equal(categoryWrite.status, 200);
  const currentCategoryPolicy = await categoryWrite.json();
  const budgetWrite = await api(budgetPath, peer, "PUT", {
    month: "2026-11",
    cost_center_code: "RESTORE",
    currency: "EUR",
    revision: 0,
    amount: "314.15",
  });
  assert.equal(budgetWrite.status, 200);
  const currentBudget = await details(budgetPath + "?month=2026-11", peer);
  const serviceId = randomUUID();
  const serviceIssue = await api(
    serviceCredentialsPath + "/" + serviceId,
    author,
    "PUT",
    {
      label: "Synthetic restore processor",
      minutes: 45,
    },
  );
  assert.equal(serviceIssue.status, 200);
  const service = await serviceIssue.json();
  const serviceHeaders = { Authorization: "Bearer " + service.token };
  assert.equal(
    (await api(serviceStatusPath, null, "GET", null, serviceHeaders)).status,
    200,
  );
  assert.equal(
    (await api(serviceCredentialsPath + "/" + serviceId, author, "DELETE"))
      .status,
    204,
  );
  assert.equal(
    (await api(serviceStatusPath, null, "GET", null, serviceHeaders)).status,
    401,
  );
  const retiringAccount = randomUUID();
  const handoverProject = randomUUID();
  const chatThread = randomUUID();
  await ownerConnection(source, 54511, async (db) => {
    await db.query(
      "INSERT INTO storage_folders(workspace_id,id,owner_id,name,scope,access_mode,revision,classification) VALUES($1,$2,$3,'Restricted synthetic folder','personal','read',1,'restricted')",
      [first, randomUUID(), accounts[0]],
    );
    await db.query(
      "INSERT INTO project_dashboard_templates(workspace_id,project_id,revision,actor_id,widgets) VALUES($1,$2,1,$3,ARRAY['tasks'])",
      [first, seedProject.id, accounts[0]],
    );
    await db.query(
      "INSERT INTO chat_threads(workspace_id,id,project_id,last_seq) VALUES($1,$2,$3,1)",
      [first, chatThread, seedProject.id],
    );
    await db.query(
      "INSERT INTO chat_participants(workspace_id,thread_id,user_id) VALUES($1,$2,$3),($1,$2,$4)",
      [first, chatThread, ...accounts],
    );
    await db.query(
      "INSERT INTO chat_messages(workspace_id,thread_id,seq,author_id,client_id,body) VALUES($1,$2,1,$3,$4,'Current synthetic chat message')",
      [first, chatThread, accounts[0], randomUUID()],
    );
    await db.query(
      "INSERT INTO chat_contact_blocks(workspace_id,owner_id,contact_id,revision,blocked) VALUES($1,$2,$3,1,true)",
      [first, ...accounts],
    );
    await db.query(
      "INSERT INTO calendar_provider_sources(workspace_id,user_id,provider,access_epoch,synced_at) VALUES($1,$2,'google','0:1:0',now())",
      [first, accounts[0]],
    );
    await db.query(
      "INSERT INTO identities(id,issuer,subject,name) VALUES($1,'local-development',$2,'Departing synthetic member')",
      [retiringAccount, randomUUID()],
    );
    await db.query(
      "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2),($1,$3)",
      [first, retiringAccount, handoverOperatorId],
    );
    await db.query(
      "INSERT INTO projects(workspace_id,id,name,category,color,lead_id) VALUES($1,$2,'Handover recovery fixture',$3,$4,$5)",
      [
        first,
        handoverProject,
        seedProject.category,
        seedProject.color,
        retiringAccount,
      ],
    );
    await db.query(
      "INSERT INTO project_members(workspace_id,project_id,user_id) VALUES($1,$2,$3),($1,$2,$4) ON CONFLICT DO NOTHING",
      [first, handoverProject, retiringAccount, peerProfile.account_id],
    );
    await db.query(
      "INSERT INTO workspace_membership_lifecycle_grants(workspace_id,operator_id,member_id) VALUES($1,$2,$3)",
      [first, handoverOperatorId, retiringAccount],
    );
    await db.query(
      "INSERT INTO workspace_member_directory_readers(workspace_id,user_id) VALUES($1,$2)",
      [first, handoverOperatorId],
    );
  });
  const handoverDelegationPath = `platform/offboarding-delegations/${first}/${handoverOperatorId}/${retiringAccount}`;
  const handoverGrant = await api(
    handoverDelegationPath,
    author,
    "PUT",
    {
      revision: 0,
      expected_expires_at: null,
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    },
    { "Idempotency-Key": randomUUID() },
  );
  assert.equal(handoverGrant.status, 200);
  const handoverDelegation = await handoverGrant.json();
  const governanceAuditWithHandover = await details(
    governanceAuditPath,
    author,
  );
  assert.equal(
    governanceAuditWithHandover.items[0].offboarding_member_id,
    retiringAccount,
  );
  const retirementEvent = await api(
    calendarPath,
    author,
    "POST",
    {
      title: "Synthetic company calendar archive fixture",
      visibility: "workspace",
      event_day: "2099-12-01",
    },
    { "Idempotency-Key": randomUUID() },
  );
  assert.equal(retirementEvent.status, 201);
  const { id: retirementEventId } = await retirementEvent.json();
  const handoverPath = `workspaces/${first}/admin/members/${retiringAccount}/offboarding`;
  const handoverPreview = await details(
    handoverPath + "?successor=" + peerProfile.account_id,
    handoverOperator,
  );
  assert.equal(handoverPreview.eligible, true);
  assert.deepEqual(handoverPreview.counts, {
    projects: 1,
    tasks: 0,
    events: 0,
    folders: 0,
  });
  const handedOver = await api(
    handoverPath,
    handoverOperator,
    "PUT",
    {
      successor_id: peerProfile.account_id,
      revision: handoverPreview.revision,
      fingerprint: handoverPreview.fingerprint,
    },
    { "Idempotency-Key": randomUUID() },
  );
  assert.equal(handedOver.status, 200);
  await ownerConnection(source, 54511, async (db) => {
    const { rows } = await db.query(
      "SELECT event_id,response FROM workspace_offboarding_calendar_archive WHERE workspace_id=$1 AND member_id=$2",
      [first, retiringAccount],
    );
    assert.deepEqual(rows, [
      { event_id: retirementEventId, response: "pending" },
    ]);
  });
  const handoverProjectPath = `workspaces/${first}/projects/${handoverProject}/details`;
  const handoverAuditPath = `workspaces/${first}/admin/audit?status=revoked`;
  assert.equal((await details(handoverProjectPath, peer)).can_edit, true);
  assert.deepEqual(
    (await details(handoverAuditPath, author)).events.find(
      ({ member_id }) => member_id === retiringAccount,
    ).offboarding,
    handoverPreview.counts,
  );
  const currentInventory = await inventory(source, 54511);
  await stopApi();
  await isolatedSnapshot.stop();
  isolatedSnapshot = undefined;
  await cluster.stop();
  cluster = undefined;
  await mkdir(candidate);
  await cp(join(source, "postgres"), join(candidate, "postgres"), {
    recursive: true,
  });
  await cp(join(source, "database.json"), join(candidate, "database.json"));
  const candidateBucket = s3 ? await createTestBucket() : undefined;
  const currentObjects = [];
  if (s3) {
    const { Contents } = await s3.send(
      new ListObjectsV2Command({ Bucket: originalBucket }),
    );
    for (const { Key } of Contents) {
      const { bytes, ContentType } = await readObject(originalBucket, Key);
      await s3.send(
        new PutObjectCommand({
          Bucket: candidateBucket,
          Key,
          Body: bytes,
          ContentType,
        }),
      );
      const object = {
        Key,
        ContentType,
        digest: sha256(bytes),
        size: bytes.length,
      };
      await verifyObject(candidateBucket, object);
      currentObjects.push(object);
    }
  }
  cluster = await startLocalDatabase(candidate, candidateDatabasePort);
  const candidateConnection = await ownerUrl(candidate, candidateDatabasePort);
  const candidateInventory = () => inventory(candidate, candidateDatabasePort);
  assert.deepEqual(
    (await candidateInventory()).tables,
    currentInventory.tables,
  );
  await launchApi(candidateBucket, candidateApiPort);
  assert.equal(await apiReady(origin), false);
  assert.deepEqual(await details(selectivePath, author), liveNote);

  const selectiveStarted = performance.now();
  const restored = await api(selectivePath, author, "PUT", {
    version: liveNote.version,
    title: snapshotNote.title,
    content: snapshotNote.content,
    blocks: snapshotNote.blocks,
    archived: liveNote.archived,
    tags: snapshotNote.tags,
  });
  assert.equal(restored.status, 200);
  const selectivelyRestored = await restored.json();
  assert.equal(selectivelyRestored.content, "Content at the snapshot");
  assert.equal(selectivelyRestored.version, liveNote.version + 1);
  assert.deepEqual(
    (await (await api(selectivePath + "/sharing", author)).json()).access,
    latestSharing,
  );
  assert.equal((await api(selectivePath, peer)).status, 404);
  assert.deepEqual(
    (
      await (
        await api("workspaces/" + first + "/search?q=Selective", peer)
      ).json()
    ).items,
    [],
  );
  assert.equal((await api(otherNotePath, author)).status, 403);
  assert.deepEqual(await (await api(otherNotePath, peer)).json(), otherLatest);
  for (const {
    path,
    fields,
    revision,
    snapshot,
    peerWriteStatus,
  } of replayResources) {
    const current = await details(path, author);
    const values = pickFields(snapshot, fields);
    const versionField = revision === "revision" ? "revision" : "version";
    assert.equal(
      (
        await api(path, author, "PUT", {
          ...values,
          [versionField]: snapshot[revision],
        })
      ).status,
      409,
      path,
    );
    assert.equal(
      (
        await api(path, peer, "PUT", {
          ...values,
          [versionField]: current[revision],
        })
      ).status,
      peerWriteStatus,
      path,
    );
    assert.equal(
      (
        await api(path, author, "PUT", {
          ...values,
          [versionField]: current[revision],
        })
      ).status,
      200,
      path,
    );
    const replayed = await details(path, author);
    assert.deepEqual(pickFields(replayed, fields), values, path);
    assert.equal(replayed[revision], current[revision] + 1, path);
  }
  assert.equal(
    (await details(projectDetails, author)).workspace_team.id,
    currentTeamId,
  );
  const latestOverview = await details(overviewPath, author);
  assert.equal(
    latestOverview.tasks.find(({ id }) => id === task.id).status,
    taskAfterSnapshot,
  );
  const retainedRsvp = await details(eventPath, peer);
  assert.equal(retainedRsvp.response, "accepted");
  assert.equal(retainedRsvp.version, currentRsvp.version + 1);
  const currentEvent = await details(eventPath, author);
  assert.equal(
    (
      await api(eventPath, author, "PUT", {
        version: currentEvent.event_version,
        cancelled: true,
      })
    ).status,
    200,
  );
  const cancelledEvent = await details(eventPath, author);
  const eventSnapshot = replayResources.find(({ path }) => path === eventPath);
  assert.equal(
    (
      await api(eventPath, author, "PUT", {
        ...pickFields(eventSnapshot.snapshot, eventSnapshot.fields),
        version: cancelledEvent.event_version,
      })
    ).status,
    409,
  );
  assert.deepEqual(await details(eventPath, author), cancelledEvent);
  assert.equal(
    (await details(expenseDetails, author)).project.id,
    currentExpenseProject.id,
  );
  assert.deepEqual((await details(expensePath, author)).totals, [
    { currency: "EUR", amount: "17.25" },
  ]);
  if (s3) {
    const uploadId = randomUUID();
    const replaceFile = (revision) =>
      api(selectiveFile + "/content", author, "PATCH", {
        filename: selectiveFilename,
        data: snapshotFile.toString("base64"),
        revision,
        upload_id: uploadId,
      });
    assert.equal((await replaceFile(1)).status, 409);
    assert.equal(
      await (await api(selectiveFile, author)).text(),
      "Replaced source file",
    );
    assert.equal((await replaceFile(2)).status, 200);
    assert.equal((await replaceFile(2)).status, 200);
    const restoredFile = await api(selectiveFile, author);
    assert.equal(restoredFile.status, 200);
    assert.deepEqual(
      Buffer.from(await restoredFile.arrayBuffer()),
      snapshotFile,
    );
    assert.equal((await api(selectiveFile, peer)).status, 404);
    const folderFiles = await api(selectiveFolder + "/files", author);
    assert.equal(folderFiles.status, 200);
    const { files } = await folderFiles.json();
    assert.equal(
      files.find(({ id }) => id === selectiveFileId).file_revision,
      3,
    );
    assert.equal((await api(otherFile, author)).status, 403);
    const unaffectedFile = await api(otherFile, peer);
    assert.equal(unaffectedFile.status, 200);
    assert.deepEqual(
      Buffer.from(await unaffectedFile.arrayBuffer()),
      otherBytes,
    );
  }
  assert.equal((await api(overviewPath, revokedSession)).status, 403);
  assert.equal((await api(selectivePath, revokedSession)).status, 403);
  assert.equal((await api("me", revokedSession)).status, 200);
  const selectiveDuration = Math.round(performance.now() - selectiveStarted);

  await stopApi();
  preservedCurrent = await startLocalDatabase(source, 54511);
  await ownerConnection(source, 54511, async (db) => {
    const {
      rows: [{ relpersistence }],
    } = await db.query(
      "SELECT relpersistence FROM pg_class WHERE oid='public.chat_direct_presence'::regclass",
    );
    assert.equal(relpersistence, "u");
  });
  const [servingManifest, copiedManifest] = await Promise.all([
    ownerConnection(source, 54511, (db) =>
      captureWorkspaceManifest(db, first, { cutover: true }),
    ),
    ownerConnection(candidate, candidateDatabasePort, (db) =>
      captureWorkspaceManifest(db, first, { cutover: true }),
    ),
  ]);
  assert.equal(
    servingManifest.tables["public.chat_direct_presence"],
    undefined,
  );
  assert.equal(
    copiedManifest.outside["public.chat_direct_presence"],
    undefined,
  );
  const claimedRows = "public.expense_drafts (claimed rows)";
  assert.equal(servingManifest.tables[claimedRows].count, 2);
  assert.deepEqual(
    copiedManifest.tables[claimedRows],
    servingManifest.tables[claimedRows],
  );
  copiedManifest.tables[claimedRows].digest = sha256(
    "Synthetic claimed-draft fingerprint mismatch",
  );
  const calendarSeries = "public.calendar_events (series membership)";
  const calendarProviders =
    "public.calendar_provider_sources (published snapshots)";
  assert.equal(servingManifest.tables[calendarProviders].count, 1);
  assert.deepEqual(
    copiedManifest.tables[calendarProviders],
    servingManifest.tables[calendarProviders],
  );
  copiedManifest.tables[calendarProviders].digest = sha256(
    "Synthetic external calendar snapshot mismatch",
  );
  const planning = "public.tasks (planning metadata)";
  const taskRelationships = "public.task_relationships";
  const projectRelationships = "public.project_dependencies";
  const collaborationRows = "public.note_collaboration_events";
  const sharedTemplateRows = "public.workspace_draft_templates";
  const reconciliationRows = "public.finance_reimbursement_reconciliations";
  const categoryRows = "public.finance_category_revisions";
  const budgetRows = "public.finance_budget_revisions";
  const serviceRows = "public.workspace_service_credentials";
  const workflowRows = "public.task_workflow_revisions";
  for (const table of [
    collaborationRows,
    sharedTemplateRows,
    reconciliationRows,
    categoryRows,
    budgetRows,
    serviceRows,
    workflowRows,
  ]) {
    assert.equal(servingManifest.tables[table].count, 1);
    assert.deepEqual(
      copiedManifest.tables[table],
      servingManifest.tables[table],
    );
    copiedManifest.tables[table].digest = sha256(
      "Synthetic collaboration fingerprint mismatch " + table,
    );
  }
  const projectPlanTables = {
    "public.project_plan_events": 2,
    "public.project_plans": 1,
    "public.project_resource_allocations": 1,
  };
  for (const [table, count] of Object.entries(projectPlanTables)) {
    assert.equal(servingManifest.tables[table].count, count);
    assert.deepEqual(
      copiedManifest.tables[table],
      servingManifest.tables[table],
    );
    copiedManifest.tables[table].digest = sha256(
      "Synthetic project plan fingerprint mismatch " + table,
    );
  }
  assert.equal(servingManifest.tables[projectRelationships].count, 1);
  assert.deepEqual(
    copiedManifest.tables[projectRelationships],
    servingManifest.tables[projectRelationships],
  );
  copiedManifest.tables[projectRelationships].digest = sha256(
    "Synthetic project graph fingerprint mismatch",
  );
  for (const table of [planning, taskRelationships]) {
    assert.equal(servingManifest.tables[table].count, 2);
    assert.deepEqual(
      copiedManifest.tables[table],
      servingManifest.tables[table],
    );
    copiedManifest.tables[table].digest = sha256(
      "Synthetic planning fingerprint mismatch " + table,
    );
  }
  const calendarBookings = "public.calendar_resource_bookings";
  const calendarSharing = "public.calendar_project_availability_sharing";
  const companySharing = "public.calendar_workspace_availability_sharing";
  const memberLimit = "public.workspace_member_limit_events";
  const noteMentions = "public.note_comment_mentions";
  assert.equal(servingManifest.tables[noteMentions].count, 1);
  assert.deepEqual(
    copiedManifest.tables[noteMentions],
    servingManifest.tables[noteMentions],
  );
  copiedManifest.tables[noteMentions].digest = sha256(
    "Synthetic Note mention fingerprint mismatch",
  );
  const configurationTemplates = "public.workspace_configuration_templates";
  assert.equal(servingManifest.tables[configurationTemplates].count, 1);
  assert.deepEqual(
    copiedManifest.tables[configurationTemplates],
    servingManifest.tables[configurationTemplates],
  );
  copiedManifest.tables[configurationTemplates].digest = sha256(
    "Synthetic workspace configuration template fingerprint mismatch",
  );
  assert.equal(servingManifest.tables[calendarSharing].count, 1);
  assert.deepEqual(
    copiedManifest.tables[calendarSharing],
    servingManifest.tables[calendarSharing],
  );
  copiedManifest.tables[calendarSharing].digest = sha256(
    "Synthetic availability sharing fingerprint mismatch",
  );
  for (const table of [companySharing, memberLimit]) {
    assert.equal(servingManifest.tables[table].count, 1);
    assert.deepEqual(
      copiedManifest.tables[table],
      servingManifest.tables[table],
    );
    copiedManifest.tables[table].digest = sha256(
      "Synthetic workspace policy mismatch " + table,
    );
  }
  assert.equal(servingManifest.tables[calendarBookings].count, 1);
  assert.deepEqual(
    copiedManifest.tables[calendarBookings],
    servingManifest.tables[calendarBookings],
  );
  copiedManifest.tables[calendarBookings].digest = sha256(
    "Synthetic calendar booking fingerprint mismatch",
  );
  assert.equal(servingManifest.tables[calendarSeries].count, 2);
  assert.deepEqual(
    copiedManifest.tables[calendarSeries],
    servingManifest.tables[calendarSeries],
  );
  copiedManifest.tables[calendarSeries].digest = sha256(
    "Synthetic calendar series fingerprint mismatch",
  );
  const claimedReceipts = "public.note_attachments (claimed Finance receipts)";
  assert.equal(servingManifest.tables[claimedReceipts].count, s3 ? 2 : 0);
  assert.deepEqual(
    copiedManifest.tables[claimedReceipts],
    servingManifest.tables[claimedReceipts],
  );
  const reopeningRows = "public.finance_claim_reopenings";
  assert.equal(servingManifest.tables[reopeningRows].count, 1);
  assert.deepEqual(
    copiedManifest.tables[reopeningRows],
    servingManifest.tables[reopeningRows],
  );
  copiedManifest.tables[reopeningRows].digest = sha256(
    "Synthetic reopening fingerprint mismatch",
  );
  const invitationAuditRows = "public.workspace_invitation_security_events";
  assert.equal(servingManifest.tables[invitationAuditRows].count, 1);
  assert.deepEqual(
    copiedManifest.tables[invitationAuditRows],
    servingManifest.tables[invitationAuditRows],
  );
  copiedManifest.tables[invitationAuditRows].digest = sha256(
    "Synthetic invitation security audit fingerprint mismatch",
  );
  const delegationRows = "public.platform_delegation_events";
  assert.equal(servingManifest.tables[delegationRows].count, 1);
  assert.deepEqual(
    copiedManifest.tables[delegationRows],
    servingManifest.tables[delegationRows],
  );
  copiedManifest.tables[delegationRows].digest = sha256(
    "Synthetic delegation audit fingerprint mismatch",
  );
  const handoverHistory = "public.workspace_offboarding_events";
  const handoverCalendarHistory =
    "public.workspace_offboarding_calendar_archive";
  const handoverDelegationHistory =
    "public.workspace_offboarding_delegation_events";
  const handedOverProject = "public.projects (offboarding responsibilities)";
  const vaultDepartures = "public.vault_terminal_departures";
  assert.ok(servingManifest.tables[vaultDepartures].count > 0);
  assert.deepEqual(
    copiedManifest.tables[vaultDepartures],
    servingManifest.tables[vaultDepartures],
  );
  copiedManifest.tables[vaultDepartures].digest = sha256(
    "Synthetic Vault departure fingerprint mismatch",
  );
  const chatMessages = "public.chat_messages";
  const chatThreads = "public.chat_threads";
  const chatContactBlocks = "public.chat_contact_blocks";
  assert.equal(servingManifest.tables[chatMessages].count, 1);
  assert.equal(servingManifest.tables[chatThreads].count, 1);
  assert.equal(servingManifest.tables[chatContactBlocks].count, 1);
  assert.deepEqual(
    copiedManifest.tables[chatThreads],
    servingManifest.tables[chatThreads],
  );
  assert.deepEqual(
    copiedManifest.tables[chatMessages],
    servingManifest.tables[chatMessages],
  );
  copiedManifest.tables[chatMessages].digest = sha256(
    "Synthetic chat message fingerprint mismatch",
  );
  assert.deepEqual(
    copiedManifest.tables[chatContactBlocks],
    servingManifest.tables[chatContactBlocks],
  );
  copiedManifest.tables[chatContactBlocks].digest = sha256(
    "Synthetic Chat block fingerprint mismatch",
  );
  const folderClassifications = "public.storage_folders (classification)";
  assert.equal(servingManifest.tables[folderClassifications].count, 1);
  assert.deepEqual(
    copiedManifest.tables[folderClassifications],
    servingManifest.tables[folderClassifications],
  );
  copiedManifest.tables[folderClassifications].digest = sha256(
    "Synthetic folder classification fingerprint mismatch",
  );
  const projectDashboardTemplates = "public.project_dashboard_templates";
  assert.equal(servingManifest.tables[projectDashboardTemplates].count, 1);
  assert.deepEqual(
    copiedManifest.tables[projectDashboardTemplates],
    servingManifest.tables[projectDashboardTemplates],
  );
  copiedManifest.tables[projectDashboardTemplates].digest = sha256(
    "Synthetic project dashboard template fingerprint mismatch",
  );
  for (const table of [
    handoverHistory,
    handoverCalendarHistory,
    handoverDelegationHistory,
    handedOverProject,
  ]) {
    assert.equal(
      servingManifest.tables[table].count,
      table === handoverCalendarHistory ? 2 : 1,
      table,
    );
    assert.deepEqual(
      copiedManifest.tables[table],
      servingManifest.tables[table],
    );
    copiedManifest.tables[table].digest = sha256(
      "Synthetic offboarding fingerprint mismatch " + table,
    );
  }
  const globalOwner = "public.platform_owner_seat";
  assert.deepEqual(
    copiedManifest.outside[globalOwner],
    servingManifest.outside[globalOwner],
  );
  copiedManifest.outside[globalOwner].digest = sha256(
    "Synthetic platform Owner fingerprint mismatch",
  );
  const globalDefaults = "public.platform_workspace_default_events";
  assert.equal(servingManifest.outside[globalDefaults].count, 1);
  assert.deepEqual(
    copiedManifest.outside[globalDefaults],
    servingManifest.outside[globalDefaults],
  );
  copiedManifest.outside[globalDefaults].digest = sha256(
    "Synthetic workspace default configuration fingerprint mismatch",
  );
  const changedClaim = compareCutoverManifests(
    servingManifest,
    copiedManifest,
    first,
  );
  assert.equal(changedClaim.valid, false);
  assert.deepEqual(changedClaim.protectedChanges, [
    calendarSharing,
    calendarBookings,
    companySharing,
    chatContactBlocks,
    chatMessages,
    budgetRows,
    categoryRows,
    reopeningRows,
    reconciliationRows,
    collaborationRows,
    noteMentions,
    delegationRows,
    projectDashboardTemplates,
    projectRelationships,
    ...Object.keys(projectPlanTables),
    taskRelationships,
    workflowRows,
    vaultDepartures,
    configurationTemplates,
    sharedTemplateRows,
    invitationAuditRows,
    memberLimit,
    handoverCalendarHistory,
    handoverDelegationHistory,
    handoverHistory,
    serviceRows,
    claimedRows,
    calendarSeries,
    calendarProviders,
    planning,
    folderClassifications,
    handedOverProject,
  ]);
  assert.deepEqual(changedClaim.outsideChanges, [globalOwner, globalDefaults]);
  const cutoverCheck = (includeObjects = Boolean(s3)) =>
    recoveryCheck(
      first,
      includeObjects
        ? ["--verify-cutover", "--verify-objects"]
        : ["--verify-cutover"],
      {
        RESTORE_CURRENT_DATABASE_URL: currentConnection,
        RESTORE_CANDIDATE_DATABASE_URL: candidateConnection,
        ...(includeObjects
          ? {
              ...objectEnvironment(originalBucket),
              RESTORE_CANDIDATE_S3_BUCKET: candidateBucket,
              RESTORE_CANDIDATE_S3_ENDPOINT: process.env.S3_ENDPOINT,
            }
          : {}),
      },
    );
  const purgeAuditFixture = randomUUID();
  const alterCandidate = (altered) =>
    ownerConnection(candidate, candidateDatabasePort, async (db) => {
      await db.query(
        "UPDATE workspace_storage_policies SET deletion_hold=NOT deletion_hold WHERE workspace_id=$1",
        [first],
      );
      const name = altered ? "name || ' x'" : "left(name,-2)";
      const peerModules = altered
        ? "DELETE FROM workspace_modules WHERE workspace_id=$1 AND module='finance'"
        : "INSERT INTO workspace_modules VALUES($1,'finance')";
      assert.equal((await db.query(peerModules, [peerWorkspace])).rowCount, 1);
      await db.query(`UPDATE identities SET name=${name} WHERE id=$1`, [
        revokedMember,
      ]);
      if (altered)
        await db.query(
          `INSERT INTO storage_file_purge_events(event_id,workspace_id,file_id,actor_id,source,bytes_removed)
           VALUES($1,$2,$3,$4,'storage',1)`,
          [purgeAuditFixture, first, randomUUID(), accounts[0]],
        );
      else
        await db.query(
          "DELETE FROM storage_file_purge_events WHERE event_id=$1",
          [purgeAuditFixture],
        );
      const platformGrant = altered
        ? "INSERT INTO platform_workspace_operators(workspace_id,operator_id,expires_at) VALUES($1,$2,now()+interval '1 hour')"
        : "DELETE FROM platform_workspace_operators WHERE workspace_id=$1 AND operator_id=$2";
      assert.equal(
        (await db.query(platformGrant, [first, handoverOperatorId])).rowCount,
        1,
      );
      const auditGrant = altered
        ? "INSERT INTO platform_workspace_audit_readers(workspace_id,reader_id,expires_at) VALUES($1,$2,now()+interval '1 hour')"
        : "DELETE FROM platform_workspace_audit_readers WHERE workspace_id=$1 AND reader_id=$2";
      assert.equal(
        (await db.query(auditGrant, [first, accounts[0]])).rowCount,
        1,
      );
      const recoveryGrant = altered
        ? "INSERT INTO platform_recovery_readers(workspace_id,reader_id,expires_at) VALUES($1,$2,now()+interval '1 hour')"
        : "DELETE FROM platform_recovery_readers WHERE workspace_id=$1 AND reader_id=$2";
      assert.equal(
        (await db.query(recoveryGrant, [first, accounts[0]])).rowCount,
        1,
      );
      const financeReportGrant = altered
        ? "INSERT INTO finance_report_readers(workspace_id,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour')"
        : "DELETE FROM finance_report_readers WHERE workspace_id=$1 AND user_id=$2";
      assert.equal(
        (await db.query(financeReportGrant, [first, accounts[0]])).rowCount,
        1,
      );
      const holdingLink = altered
        ? "INSERT INTO workspace_holding_links(workspace_id,revision) VALUES($1,1)"
        : "DELETE FROM workspace_holding_links WHERE workspace_id=$1";
      assert.equal((await db.query(holdingLink, [first])).rowCount, 1);
    });
  let rejectedCutover;
  await alterCandidate(true);
  try {
    await assert.rejects(cutoverCheck(false), (error) => {
      assert.equal(error.code, 2);
      const blocked = JSON.parse(error.stdout);
      rejectedCutover = blocked;
      assert.equal(blocked.valid, false);
      assert.deepEqual(blocked.outsideChanges, [
        "public.identities",
        "public.workspace_modules",
      ]);
      assert.deepEqual(blocked.protectedChanges, [
        "public.finance_report_readers",
        "public.platform_recovery_readers",
        "public.platform_workspace_audit_readers",
        "public.platform_workspace_operators",
        "public.storage_file_purge_events",
        "public.workspace_holding_links",
        "public.workspace_storage_policies",
      ]);
      assert.ok(!error.stdout.includes(revokedMember));
      assert.ok(!error.stdout.includes(peerWorkspace));
      return true;
    });
    assert.equal(await apiReady(origin), false);
  } finally {
    await alterCandidate(false);
  }
  if (s3) {
    const retainedObject = currentObjects.find(({ Key }) =>
      Key.startsWith(peerWorkspace + "/"),
    );
    assert.ok(retainedObject);
    const { Key, ContentType } = retainedObject;
    await s3.send(new DeleteObjectCommand({ Bucket: candidateBucket, Key }));
    await assert.rejects(cutoverCheck(), (error) => {
      assert.equal(error.code, 2);
      const blocked = JSON.parse(error.stdout);
      assert.equal(blocked.valid, false);
      assert.equal(blocked.objects.candidate.missing, 1);
      assert.equal(blocked.objects.current.missing, 0);
      assert.ok(!error.stdout.includes(Key));
      return true;
    });
    assert.equal(await apiReady(origin), false);
    const { bytes: Body } = await readObject(originalBucket, Key);
    await s3.send(
      new PutObjectCommand({ Bucket: candidateBucket, Key, Body, ContentType }),
    );
    await verifyObject(originalBucket, retainedObject);
  }
  const cutoverReport = JSON.parse((await cutoverCheck()).stdout);
  assert.equal(cutoverReport.valid, true);
  assert.equal(cutoverReport.workspace, first);
  assert.deepEqual(cutoverReport.outsideChanges, []);
  assert.deepEqual(cutoverReport.protectedChanges, []);
  assert.ok(cutoverReport.changedWorkspaceTables.includes("public.note_pages"));
  assert.ok(
    cutoverReport.outsideTablesChecked > Object.keys(beforeRestore).length,
  );
  if (s3) {
    assert.equal(cutoverReport.objects.valid, true);
    for (const object of currentObjects.filter(
      ({ Key }) => !Key.startsWith(first + "/"),
    ))
      await verifyObject(candidateBucket, object);
  }
  console.log(
    `PASS cutover checks ${cutoverReport.outsideTablesChecked} public tables outside the workspace and ${cutoverReport.protectedTablesChecked} workspace access and policy tables.`,
  );
  console.log(
    `PASS selective recovery of Notes, Projects, Tasks, Calendar${s3 ? ", Finance and Storage" : " and Finance"} preserves current state, access and other workspaces (${Object.keys(beforeRestore).length} tables, ${selectiveDuration} ms on the synthetic fixture).`,
  );

  const verifyServingCopy = async (noteState, fileBytes) => {
    const { taskWorkflow } = await details(
      `workspaces/${first}/overview`,
      author,
    );
    assert.deepEqual(taskWorkflow, { ...currentWorkflow, can_manage: true });
    assert.deepEqual(
      await details(categoryPolicyPath, author),
      currentCategoryPolicy,
    );
    assert.deepEqual(
      await details(budgetPath + "?month=2026-11", peer),
      currentBudget,
    );
    assert.equal(
      (await api(serviceStatusPath, null, "GET", null, serviceHeaders)).status,
      401,
    );
    assert.equal(
      (await details(coeditedPage + "/collaboration", peer)).content,
      "Coedited body after snapshot",
    );
    assert.deepEqual(
      await details(sharedTemplatePath, peer),
      currentSharedTemplate,
    );
    const [mention] = (await details(mentionInbox, author)).items;
    assert.deepEqual([mention.id, mention.is_read], [unreadMention.id, true]);
    assert.deepEqual(await details(templatePath, author), currentTemplates);
    assert.deepEqual(
      (await details(projectPrerequisites, author)).items.map(({ id }) => id),
      [prerequisiteProject],
    );
    assert.deepEqual(
      await details(projectPlanning, author),
      currentProjectPlan,
    );
    assert.deepEqual(await details(companyAvailability, author), {
      enabled: true,
    });
    assert.equal((await details(handoverProjectPath, peer)).can_edit, true);
    assert.deepEqual(
      await details(handoverDelegationPath, author),
      handoverDelegation,
    );
    assert.deepEqual(
      (await details(handoverAuditPath, author)).events.find(
        ({ member_id }) => member_id === retiringAccount,
      ).offboarding,
      handoverPreview.counts,
    );
    assert.deepEqual(await details(defaultsPath, author), workspaceDefaults);
    assert.deepEqual(
      await details(governanceAuditPath, author),
      governanceAuditWithHandover,
    );
    assert.equal((await api(governanceAuditPath, peer)).status, 403);
    assert.deepEqual(
      await details(invitationAuditPath, author),
      invitationAudit,
    );
    assert.equal((await api(invitationAuditPath, peer)).status, 403);
    const claim = await details(claimPath, peer);
    assert.equal(claim.status, "reimbursed");
    assert.equal(claim.amount, "12.4");
    assert.deepEqual(claim.history, settledClaim.history);
    assert.deepEqual(claim.reconciliation, reconciliation);
    assert.deepEqual(claim.actions, []);
    const previous = await details(rejected.claimPath, peer);
    assert.equal(previous.status, "rejected");
    assert.deepEqual(previous.history, rejected.claim.history);
    assert.deepEqual(previous.reopening, {
      can_reopen: false,
      draft_id: successor.id,
      has_claim: false,
    });
    assert.equal((await details(successorPath, peer)).amount, "12.4");
    assert.equal((await api(successorPath, author)).status, 404);
    if (s3) {
      const receipt = await api(receiptPath, author);
      assert.equal(receipt.status, 200);
      assert.deepEqual(Buffer.from(await receipt.arrayBuffer()), receiptBytes);
      assert.equal((await api(receiptPath, revokedSession)).status, 403);
      assert.deepEqual(
        (await details(successorPath + "/receipts", peer)).items,
        [],
      );
    }
    assert.deepEqual(await details(selectivePath, author), noteState);
    assert.equal((await api(selectivePath, peer)).status, 404);
    assert.deepEqual(
      (await details(commentsPath, author)).items.map(({ body }) => body),
      [commentBody],
    );
    assert.equal((await api(commentsPath, peer)).status, 404);
    assert.equal((await api(overviewPath, revokedSession)).status, 403);
    assert.equal((await api(otherNotePath, author)).status, 403);
    assert.deepEqual(await details(otherNotePath, peer), otherLatest);
    if (s3) {
      const restoredFile = await api(selectiveFile, author);
      assert.equal(restoredFile.status, 200);
      assert.deepEqual(
        Buffer.from(await restoredFile.arrayBuffer()),
        fileBytes,
      );
      const { items: versions } = await details(
        selectiveFile + "/versions",
        author,
      );
      const restoredSnapshot = fileBytes.equals(snapshotFile);
      assert.deepEqual(
        versions.map(({ version_number }) => version_number),
        restoredSnapshot ? [2, 1] : [1],
      );
      assert.equal(
        await (
          await api(selectiveFile + "/versions/" + versions[0].id, author)
        ).text(),
        restoredSnapshot ? "Replaced source file" : snapshotFile.toString(),
      );
      const matches = await details(
        "workspaces/" +
          first +
          "/search?" +
          new URLSearchParams({ type: "files", q: fileBytes.toString() }),
        author,
      );
      assert.ok(matches.items.some(({ id }) => id === selectiveFileId));
      assert.equal((await api(otherFile, author)).status, 403);
      const independentFile = await api(otherFile, peer);
      assert.equal(independentFile.status, 200);
      assert.deepEqual(
        Buffer.from(await independentFile.arrayBuffer()),
        otherBytes,
      );
      const heldFile = await api(
        folderPath + "/files/" + priorId + "/purge",
        author,
        "DELETE",
      );
      assert.equal(heldFile.status, 409);
      assert.equal(
        (await heldFile.json()).message,
        "Retention policy prevents deletion",
      );
    }
  };
  const cutoverStarted = performance.now();
  await launchApi(candidateBucket);
  assert.equal(await apiReady("http://127.0.0.1:" + candidateApiPort), false);
  await verifyServingCopy(selectivelyRestored, snapshotFile);
  const recoveredAt = Date.now();
  const cutoverDuration = Math.round(performance.now() - cutoverStarted);

  const rollbackStarted = performance.now();
  await stopApi();
  await cluster.stop();
  cluster = preservedCurrent;
  preservedCurrent = undefined;
  await launchApi(originalBucket);
  await verifyServingCopy(liveNote, Buffer.from("Replaced source file"));
  assert.deepEqual(
    (await inventory(source, 54511)).tables,
    currentInventory.tables,
  );
  assert.deepEqual(await unaffected(), beforeRestore);
  console.log(
    `PASS isolated cutover and rollback (${cutoverDuration} ms and ${Math.round(performance.now() - rollbackStarted)} ms). Synthetic recovery point age: ${incidentAt - snapshotCutoff} ms. Incident to verified service: ${recoveredAt - incidentAt} ms.`,
  );
  const reporterPassword = randomBytes(32).toString("hex");
  await ownerConnection(source, 54511, async (db) => {
    await db.query(
      `CREATE ROLE local_recovery_reporter LOGIN PASSWORD '${reporterPassword}'`,
    );
    await db.query(
      "GRANT dashboard_recovery_reporter TO local_recovery_reporter",
    );
    await db.query(
      "INSERT INTO platform_recovery_reporters(workspace_id,reporter_role,expires_at) VALUES($1,'local_recovery_reporter',now()+interval '20 minutes')",
      [first],
    );
    await db.query(
      "INSERT INTO platform_recovery_readers(workspace_id,reader_id,expires_at) VALUES($1,$2,now()+interval '20 minutes')",
      [first, accounts[0]],
    );
  });
  const reporterUrl = new URL(currentConnection);
  reporterUrl.username = "local_recovery_reporter";
  reporterUrl.password = reporterPassword;
  const record = (...args) =>
    runFile(
      process.execPath,
      ["scripts/workspace-recovery-status.mjs", ...args],
      {
        env: { ...process.env, RECOVERY_REPORT_DATABASE_URL: reporterUrl.href },
      },
    );
  const cutoverFile = join(root, "cutover.json");
  const rejectedFile = join(root, "cutover-rejected.json");
  await writeFile(cutoverFile, JSON.stringify(cutoverReport), { mode: 0o600 });
  await writeFile(rejectedFile, JSON.stringify(rejectedCutover), {
    mode: 0o600,
  });
  const backupPoint = new Date(snapshotCutoff).toISOString();
  const backupTime = new Date(snapshotCutoff + 1).toISOString();
  const failedTime = new Date(incidentAt).toISOString();
  const passedTime = new Date(recoveredAt).toISOString();
  const recordedRun = randomUUID();
  await record(
    "backup",
    first,
    randomUUID(),
    "passed",
    backupTime,
    backupPoint,
  );
  await record("backup", first, randomUUID(), "failed", failedTime);
  await record("preflight", first, randomUUID(), failedTime, rejectedFile);
  await record(
    "preflight",
    first,
    recordedRun,
    passedTime,
    cutoverFile,
    backupPoint,
  );
  await record(
    "preflight",
    first,
    recordedRun,
    passedTime,
    cutoverFile,
    backupPoint,
  );
  await assert.rejects(
    record("preflight", peerWorkspace, randomUUID(), passedTime, cutoverFile),
    /a cutover result for this workspace/,
  );
  await assert.rejects(
    record(
      "backup",
      peerWorkspace,
      randomUUID(),
      "passed",
      backupTime,
      backupPoint,
    ),
    /The recovery status could not be recorded/,
  );
  const recoveryResponse = await api("platform/recovery", author);
  assert.equal(recoveryResponse.status, 200);
  const recovery = await recoveryResponse.json();
  assert.equal(recovery.items.length, 1);
  assert.equal(recovery.items[0].id, first);
  assert.equal(recovery.items[0].backup.outcome, "failed");
  assert.equal(recovery.items[0].last_successful_backup_point_at, backupPoint);
  assert.deepEqual(recovery.items[0].restore_preflight, {
    outcome: "passed",
    occurred_at: passedTime,
    backup_point_at: backupPoint,
    objects_checked: Boolean(s3),
  });
  assert.equal((await api("platform/recovery", peer)).status, 403);
  const reports = await ownerConnection(source, 54511, (db) =>
    db.query(
      "SELECT count(*)::int AS count FROM platform_recovery_events WHERE workspace_id=$1",
      [first],
    ),
  );
  assert.equal(reports.rows[0].count, 4);
  console.log(
    "PASS recovery reporting command, latest outcomes, replay, and delegated read isolation.",
  );
} finally {
  await stopApi();
  await Promise.all([
    cluster?.stop(),
    isolatedSnapshot?.stop(),
    preservedCurrent?.stop(),
  ]);
  for (const Bucket of buckets) {
    const objects = await s3.send(new ListObjectsV2Command({ Bucket }));
    for (const { Key } of objects.Contents ?? [])
      await s3.send(new DeleteObjectCommand({ Bucket, Key }));
    await s3.send(new DeleteBucketCommand({ Bucket }));
  }
  s3?.destroy();
  await rm(root, { recursive: true, force: true });
}
