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

test("FILE-05/07 and AC-03 · library trash pages and restores files within current folder permissions", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "forma-storage-trash-"));
  const origin = "http://127.0.0.1:25825";
  let child, cluster, owner;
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
  cluster = await startLocalDatabase(directory, 25824);
  const credentials = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const database = new URL(cluster.url);
  database.username = "local_owner";
  database.password = credentials.admin;
  owner = new pg.Client({ connectionString: database.href });
  await owner.connect();
  child = spawn(process.execPath, ["dist/main.js"], {
    env: {
      ...process.env,
      DATABASE_URL: cluster.url,
      NODE_ENV: "test",
      DASHBOARD_LOCAL: "1",
      API_PORT: "25825",
      PUBLIC_ORIGIN: origin,
      // Listing and restoring existing metadata require no object-store or scanner I/O.
      S3_ENDPOINT: "http://127.0.0.1:1",
      S3_BUCKET: "storage-trash-test",
      S3_ACCESS_KEY_ID: "synthetic",
      S3_SECRET_ACCESS_KEY: "synthetic",
      CLAMAV_HOST: "127.0.0.1",
      CLAMAV_PORT: "1",
    },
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
        (res) => res.ok,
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
    const { workspaces } = await (await api("me", { cookie })).json();
    const {
      rows: [session],
    } = await owner.query("SELECT user_id FROM sessions WHERE digest=$1", [
      digest,
    ]);
    const workspace = workspaces.find(({ name }) => name === "Studio Atlas").id;
    return { cookie, id: session.user_id, workspace };
  }

  const author = await signIn();
  const peer = await signIn();
  const workspace = author.workspace;
  const base = "workspaces/" + workspace;
  const storage = base + "/storage";
  const trashPath = storage + "/trash";
  const folderPath = (folder) => storage + "/folders/" + folder;
  const filePath = (folder, file) => folderPath(folder) + "/files/" + file;
  const trash = async (actor, query = "") => {
    const response = await api(trashPath + query, actor);
    assert.equal(response.status, 200);
    return response.json();
  };
  async function newFolder(
    name,
    scope,
    access_mode = "read",
    project_id = null,
  ) {
    const id = randomUUID();
    const response = await api(folderPath(id), author, "PUT", {
      name,
      scope,
      access_mode,
      project_id,
      revision: 0,
    });
    assert.equal(response.status, 200);
    return id;
  }
  async function seedFile(
    folder,
    filename,
    {
      ready = true,
      trashed = true,
      purging = false,
      revision = 1,
      size = 7,
    } = {},
  ) {
    const id = randomUUID();
    await owner.query(
      `INSERT INTO note_attachments(workspace_id,owner_id,folder_id,id,object_id,filename,size_bytes,digest,ready,trashed_at,purging,file_revision)
       VALUES ($1,$2,$3,$4,$4,$5,$6,$7,$8,CASE WHEN $9 THEN now() END,$10,$11)`,
      [
        workspace,
        author.id,
        folder,
        id,
        filename,
        size,
        "0".repeat(64),
        ready,
        trashed,
        purging,
        revision,
      ],
    );
    return id;
  }

  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [workspace, peer.id],
  );
  await owner.query("INSERT INTO workspace_storage_managers VALUES($1,$2)", [
    workspace,
    peer.id,
  ]);
  const {
    rows: [project],
  } = await owner.query(
    "SELECT project_id FROM project_members WHERE workspace_id=$1 AND user_id=$2 ORDER BY project_id LIMIT 1",
    [workspace, author.id],
  );
  const personal = await newFolder("Private records", "personal");
  const editors = await newFolder("Editable records", "workspace", "edit");
  const readers = await newFolder("Read-only records", "workspace");
  const projectFolder = await newFolder(
    "Project records",
    "project",
    "edit",
    project.project_id,
  );
  const active = await seedFile(editors, "Quarterly.txt", {
    trashed: false,
    revision: 2,
  });
  const pendingDeletion = await seedFile(editors, "Pending-purge.txt", {
    purging: true,
  });
  await seedFile(editors, "In-progress.txt", { ready: false, trashed: false });
  const privateFile = await seedFile(personal, "Private.txt");
  const readerFile = await seedFile(readers, "Shared-read.txt");
  const projectFile = await seedFile(projectFolder, "Project-only.txt");
  const page = await (
    await api(base + "/notes", author, "POST", { title: "Notes", content: "" })
  ).json();
  const {
    rows: [task],
  } = await owner.query(
    "SELECT id FROM tasks WHERE workspace_id=$1 AND owner_id=$2 ORDER BY id LIMIT 1",
    [workspace, author.id],
  );
  await owner.query(
    `INSERT INTO note_attachments(workspace_id,owner_id,id,filename,size_bytes,digest,ready,trashed_at,page_id,task_id)
     VALUES($1,$2,gen_random_uuid(),'Note attachment.txt',7,$3,true,now(),$4,NULL),
           ($1,$2,gen_random_uuid(),'Task attachment.txt',7,$3,true,now(),NULL,$5)`,
    [workspace, author.id, "0".repeat(64), page.id, task.id],
  );

  assert.equal((await api(trashPath)).status, 401);
  assert.equal(
    (await api("workspaces/" + peer.workspace + "/storage/trash", author))
      .status,
    403,
  );
  assert.deepEqual(await trash(peer), { files: [], next: null });
  assert.deepEqual(
    (await trash(author)).files.map(({ id }) => id).sort(),
    [privateFile, readerFile, projectFile].sort(),
  );
  assert.equal(
    (await api(filePath(editors, pendingDeletion) + "/restore", author, "POST"))
      .status,
    404,
  );
  assert.equal(
    (await api(filePath(readers, readerFile) + "/restore", peer, "POST"))
      .status,
    404,
  );
  for (const query of [
    "?after=invalid",
    "?q=x&q=y",
    "?q=%00",
    "?q=" + "x".repeat(161),
    "?scope=invalid",
  ]) {
    assert.equal((await api(trashPath + query, author)).status, 400);
  }

  const historical = await seedFile(editors, "Quarterly.txt", { size: 5 });
  assert.equal(
    (await api(filePath(editors, active), author, "DELETE")).status,
    200,
  );
  const visible = {
    id: active,
    filename: "Quarterly.txt",
    folder_id: editors,
    folder: "Editable records",
  };
  const dates = await owner.query(
    "SELECT id,trashed_at FROM note_attachments WHERE workspace_id=$1 AND id=ANY($2::uuid[]) ORDER BY id",
    [workspace, [active, historical]],
  );
  const duplicates = dates.rows.map(({ id, trashed_at }) => ({
    ...visible,
    id,
    trashed_at: trashed_at.toISOString(),
    version_number: null,
    file_revision: id === active ? 2 : 1,
    size_bytes: id === active ? 7 : 5,
    can_purge: false,
  }));
  assert.deepEqual(await trash(peer, "?q=EDITABLE&scope=workspace"), {
    files: duplicates,
    next: null,
  });
  assert.deepEqual(await trash(peer, "?q=quarterLY&scope=workspace"), {
    files: duplicates,
    next: null,
  });
  assert.deepEqual(await trash(peer, "?q=quarterLY&scope=personal"), {
    files: [],
    next: null,
  });
  assert.equal((await api(filePath(editors, active), peer)).status, 404);
  await owner.query(
    "UPDATE workspace_storage_policies SET retention_days=0 WHERE workspace_id=$1",
    [workspace],
  );
  assert.ok(
    (await trash(peer, "?q=quarterly")).files.every(
      ({ can_purge }) => can_purge,
    ),
  );
  assert.equal(
    (await api(filePath(editors, active) + "/purge?revision=1", peer, "DELETE"))
      .status,
    409,
  );
  await owner.query(
    "UPDATE workspace_storage_policies SET retention_days=30 WHERE workspace_id=$1",
    [workspace],
  );
  assert.equal(
    (await api(filePath(personal, active) + "/restore", author, "POST")).status,
    404,
  );
  const before = await (await api(storage + "/usage", author)).json();
  const outcomes = await Promise.all([
    api(filePath(editors, active) + "/restore", peer, "POST"),
    api(filePath(editors, active) + "/restore", peer, "POST"),
  ]);
  assert.deepEqual(
    outcomes.map(({ status }) => status),
    [201, 201],
  );
  assert.deepEqual(await trash(peer), {
    files: duplicates.filter(({ id }) => id === historical),
    next: null,
  });
  assert.deepEqual(
    await (await api(storage + "/search?q=quarterly", peer)).json(),
    { files: [visible], next: null },
  );
  const after = await (await api(storage + "/usage", author)).json();
  const library = (usage) =>
    usage.categories.find(({ category }) => category === "library");
  assert.equal(after.used_bytes, before.used_bytes);
  assert.equal(
    BigInt(library(after).active_bytes) - BigInt(library(before).active_bytes),
    7n,
  );
  assert.equal(
    BigInt(library(before).trash_bytes) - BigInt(library(after).trash_bytes),
    7n,
  );

  await owner.query(
    "INSERT INTO project_members(workspace_id,project_id,user_id) VALUES($1,$2,$3)",
    [workspace, project.project_id, peer.id],
  );
  assert.deepEqual(
    (await trash(peer, "?scope=project")).files.map(({ id }) => id),
    [projectFile],
  );
  await owner.query(
    "DELETE FROM project_members WHERE workspace_id=$1 AND project_id=$2 AND user_id=$3",
    [workspace, project.project_id, peer.id],
  );
  assert.deepEqual(await trash(peer, "?scope=project"), {
    files: [],
    next: null,
  });
  assert.equal(
    (await api(filePath(projectFolder, projectFile) + "/restore", peer, "POST"))
      .status,
    404,
  );

  await owner.query(
    `INSERT INTO note_attachments(workspace_id,owner_id,folder_id,id,object_id,filename,size_bytes,digest,ready,trashed_at)
     SELECT $1,$2,$3,gen_random_uuid(),gen_random_uuid(),'Batch ' || n || '.txt',7,$4,true,now()
     FROM generate_series(1,52) AS n`,
    [workspace, author.id, editors, "0".repeat(64)],
  );
  const first = await trash(peer, "?q=Batch&scope=workspace");
  assert.equal(first.files.length, 50);
  assert.equal(first.next, first.files[49].id);
  const nextQuery = "?q=Batch&scope=workspace&after=" + first.next;
  const second = await trash(peer, nextQuery);
  assert.equal(second.files.length, 2);
  assert.equal(second.next, null);
  assert.equal(
    new Set([...first.files, ...second.files].map(({ id }) => id)).size,
    52,
  );
  assert.equal(
    (
      await api(folderPath(editors), author, "PUT", {
        name: "Editable records",
        scope: "workspace",
        access_mode: "read",
        revision: 1,
      })
    ).status,
    200,
  );
  assert.deepEqual(await trash(peer, nextQuery), { files: [], next: null });
  assert.equal(
    (await api(filePath(editors, first.files[0].id) + "/restore", peer, "POST"))
      .status,
    404,
  );

  await owner.query(
    `UPDATE workspace_storage_policies SET retention_days=30,internal_retention_days=3,
      confidential_retention_days=7,restricted_retention_days=21 WHERE workspace_id=$1`,
    [workspace],
  );
  for (const [name, id, eligible] of [
    ["internal", editors, true],
    ["confidential", readers, true],
    ["restricted", personal, false],
  ]) {
    await owner.query(
      "UPDATE storage_folders SET classification=$3 WHERE workspace_id=$1 AND id=$2",
      [workspace, id, name],
    );
    const retained = await seedFile(id, "Class-" + name + ".txt");
    await owner.query(
      "UPDATE note_attachments SET trashed_at=now()-interval '8 days' WHERE workspace_id=$1 AND id=$2",
      [workspace, retained],
    );
    assert.equal(
      (await trash(author, "?q=Class-" + name)).files[0].can_purge,
      eligible,
    );
  }
  assert.deepEqual(await trash(peer, "?q=Class-restricted"), {
    files: [],
    next: null,
  });
  await owner.query(
    "UPDATE workspace_storage_policies SET deletion_hold=true WHERE workspace_id=$1",
    [workspace],
  );
  assert.ok(
    (await trash(author, "?q=Class-")).files.every(
      ({ can_purge }) => !can_purge,
    ),
  );

  await owner.query(
    "DELETE FROM workspace_modules WHERE workspace_id=$1 AND module='storage'",
    [workspace],
  );
  assert.equal((await api(trashPath, author)).status, 403);
  assert.equal(
    (await api(filePath(personal, privateFile) + "/restore", author, "POST"))
      .status,
    403,
  );
});
