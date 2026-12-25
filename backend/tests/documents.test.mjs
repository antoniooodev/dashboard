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

test("NOTE-05 and FILE-02 · the document list follows note and folder permissions", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "forma-documents-"));
  const origin = "http://127.0.0.1:25982";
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
  cluster = await startLocalDatabase(directory, 25981);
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
      API_PORT: "25982",
      PUBLIC_ORIGIN: origin,
      S3_ENDPOINT: "http://127.0.0.1:9",
      S3_BUCKET: "synthetic",
      S3_ACCESS_KEY_ID: "synthetic",
      S3_SECRET_ACCESS_KEY: "synthetic",
      CLAMAV_HOST: "127.0.0.1",
      CLAMAV_PORT: "9",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  const api = (path, actor, method = "GET", body) =>
    fetch(origin + "/api/v1/" + path, {
      method,
      headers: {
        origin,
        cookie: actor?.cookie ?? "",
        "content-type": "application/json",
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
  const owner = await signIn();
  const member = await signIn();
  const colleague = await signIn();
  const stranger = await signIn();
  const w = owner.workspace;
  await admin.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2),($1,$3)",
    [w, member.id, colleague.id],
  );
  const project = (
    await admin.query(
      "SELECT id FROM projects WHERE workspace_id=$1 ORDER BY name LIMIT 1",
      [w],
    )
  ).rows[0].id;
  for (const person of [owner, member])
    await admin.query(
      "INSERT INTO project_members(workspace_id,project_id,user_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
      [w, project, person.id],
    );
  await admin.query("DELETE FROM note_pages WHERE workspace_id=$1", [w]);

  const at = (minute) =>
    new Date(Date.UTC(2026, 11, 1, 9, minute)).toISOString();
  async function note(title, scope, minute, extra = {}) {
    const id = randomUUID();
    await admin.query(
      `INSERT INTO note_pages(workspace_id,id,owner_id,title,content,tags,favorite,archived,updated_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        w,
        id,
        owner.id,
        title,
        extra.content ?? "Testo sintetico",
        extra.tags ?? [],
        extra.favorite ?? false,
        extra.archived ?? false,
        at(minute),
      ],
    );
    if (scope)
      await admin.query(
        "INSERT INTO note_sharing(workspace_id,page_id,owner_id,scope,project_id,revision) VALUES($1,$2,$3,$4,$5,1)",
        [w, id, owner.id, scope, scope === "project" ? project : null],
      );
    return id;
  }
  async function folder(name, scope, classification = "internal") {
    const id = randomUUID();
    await admin.query(
      `INSERT INTO storage_folders(workspace_id,id,owner_id,name,scope,project_id,access_mode,revision,classification)
       VALUES($1,$2,$3,$4,$5,$6,'read',1,$7)`,
      [
        w,
        id,
        owner.id,
        name,
        scope,
        scope === "project" ? project : null,
        classification,
      ],
    );
    return id;
  }
  async function file(filename, folderId, minute, extra = {}) {
    const id = randomUUID();
    await admin.query(
      `INSERT INTO note_attachments(workspace_id,id,owner_id,folder_id,object_id,filename,size_bytes,digest,ready,reserved_at,trashed_at)
       VALUES($1,$2,$3,$4,gen_random_uuid(),$5,10,'synthetic',$6,$7,$8)`,
      [
        w,
        id,
        owner.id,
        folderId,
        filename,
        extra.ready ?? true,
        at(minute),
        extra.trashed ? at(minute) : null,
      ],
    );
    return id;
  }
  const secret = await note("Privata sintetica", null, 1, {
    favorite: true,
    content: "Parola segreta",
  });
  await note("Archiviata sintetica", "workspace", 2, { archived: true });
  const shared = await note("Di progetto", "project", 3, { tags: ["accesso"] });
  const everyone = await note("Per tutti", "workspace", 4);
  const personal = await folder("Solo mia", "personal");
  const common = await folder("Comune", "project");
  await file("privato.pdf", personal, 5);
  const plan = await file("piano.pdf", common, 6);
  await file("cestinato.pdf", common, 7, { trashed: true });
  await file("in-arrivo.pdf", common, 8, { ready: false });

  const base = `workspaces/${w}/documents`;
  const list = async (actor, query = "") => {
    const response = await api(base + query, actor);
    assert.equal(response.status, 200);
    return response.json();
  };
  const titles = ({ items }) => items.map(({ title }) => title);

  await t.test("each person sees only readable documents", async () => {
    assert.deepEqual(titles(await list(owner)), [
      "piano.pdf",
      "privato.pdf",
      "Per tutti",
      "Di progetto",
      "Privata sintetica",
    ]);
    assert.deepEqual(titles(await list(member)), [
      "piano.pdf",
      "Per tutti",
      "Di progetto",
    ]);
    assert.deepEqual(titles(await list(colleague)), ["Per tutti"]);
  });

  await t.test("owner details stay with the owner", async () => {
    const own = (await list(owner)).items.find(({ id }) => id === secret);
    assert.equal(own.detail.favorite, true);
    assert.equal(own.detail.scope, "private");
    const read = (await list(member)).items.find(({ id }) => id === shared);
    assert.equal(read.own, false);
    assert.equal(read.project_id, project);
    assert.equal(read.detail.scope, null);
  });

  await t.test("filters combine with permissions", async () => {
    assert.deepEqual(titles(await list(owner, "?favorite=true")), [
      "Privata sintetica",
    ]);
    assert.deepEqual(titles(await list(owner, "?kind=file")), [
      "piano.pdf",
      "privato.pdf",
    ]);
    assert.deepEqual(titles(await list(member, "?project=" + project)), [
      "piano.pdf",
      "Di progetto",
    ]);
    assert.deepEqual(titles(await list(owner, "?folder=" + common)), [
      "piano.pdf",
    ]);
    assert.deepEqual(titles(await list(member, "?folder=" + personal)), []);
    assert.deepEqual(titles(await list(owner, "?q=SEGRETA")), [
      "Privata sintetica",
    ]);
    assert.deepEqual(titles(await list(member, "?q=segreta")), []);
    assert.deepEqual(titles(await list(member, "?q=accesso")), ["Di progetto"]);
    assert.deepEqual(titles(await list(member, "?q=comune")), ["piano.pdf"]);
  });

  await t.test("restricted text never matches", async () => {
    await admin.query(
      "UPDATE note_attachments SET search_document=to_tsvector('simple','fornitore') WHERE id=$1",
      [plan],
    );
    assert.deepEqual(titles(await list(member, "?q=fornitore")), ["piano.pdf"]);
    await admin.query(
      "UPDATE storage_folders SET classification='restricted' WHERE id=$1",
      [common],
    );
    assert.deepEqual(titles(await list(member, "?q=fornitore")), []);
  });

  await t.test("a replaced file moves to its new date", async () => {
    await admin.query(
      "UPDATE note_attachments SET replaced_at=$2 WHERE id=$1",
      [plan, at(30)],
    );
    const [first] = (await list(member)).items;
    assert.equal(first.id, plan);
    assert.equal(Date.parse(first.at), Date.parse(at(30)));
  });

  await t.test("pages keep the order without gaps or repeats", async () => {
    // Equal instants cross the page limit.
    await admin.query(
      `INSERT INTO note_pages(workspace_id,id,owner_id,title,content,updated_at)
       SELECT $1,gen_random_uuid(),$2,'Serie ' || n,'',$3::timestamptz FROM generate_series(1,60) n`,
      [w, owner.id, at(20)],
    );
    const seen = [];
    let next = "";
    do {
      const page = await list(
        owner,
        next && "?before=" + encodeURIComponent(next),
      );
      assert.ok(page.items.length <= 50);
      seen.push(...page.items);
      next = page.next;
    } while (next);
    assert.equal(seen.length, 65);
    assert.equal(new Set(seen.map(({ id }) => id)).size, 65);
  });

  await t.test("access ends with membership, project and module", async () => {
    await admin.query(
      "DELETE FROM project_members WHERE workspace_id=$1 AND project_id=$2 AND user_id=$3",
      [w, project, member.id],
    );
    assert.deepEqual(titles(await list(member)), ["Per tutti"]);
    await admin.query(
      "UPDATE note_sharing SET scope='private' WHERE workspace_id=$1 AND page_id=$2",
      [w, everyone],
    );
    assert.deepEqual(titles(await list(member)), []);
    await admin.query(
      "DELETE FROM workspace_modules WHERE workspace_id=$1 AND module='notes'",
      [w],
    );
    assert.deepEqual(titles(await list(owner)), ["piano.pdf", "privato.pdf"]);
    await admin.query(
      "DELETE FROM workspace_modules WHERE workspace_id=$1 AND module='storage'",
      [w],
    );
    assert.equal((await api(base, owner)).status, 403);
  });

  await t.test("requests outside the scope fail", async () => {
    assert.equal((await api(base)).status, 401);
    assert.equal((await api(base, stranger)).status, 403);
    for (const query of [
      "kind=task",
      "project=1",
      "folder=1",
      "favorite=yes",
      "before=yesterday",
      "q=" + "a".repeat(161),
      "kind=note&kind=file",
    ])
      assert.equal((await api(base + "?" + query, owner)).status, 400, query);
  });
});
