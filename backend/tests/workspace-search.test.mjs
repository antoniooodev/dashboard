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

test("§5.11 · grouped search follows the access rule of every module", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "forma-search-"));
  const origin = "http://127.0.0.1:25986";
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
  cluster = await startLocalDatabase(directory, 25985, { enableChat: true });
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
      API_PORT: "25986",
      PUBLIC_ORIGIN: origin,
      CHAT_SERVICE_ENABLED: "1",
      LOCAL_CHAT_FIXTURES: "1",
      LOCAL_MEETINGS_FIXTURES: "1",
      // Search only needs Meetings to be configured. No call is made.
      MEETINGS_SFU_URL: "http://127.0.0.1:9",
      MEETINGS_API_KEY: "synthetic",
      MEETINGS_API_SECRET: "synthetic-secret-for-the-search-test",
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
  const [lead, member, stranger] = [
    await signIn(),
    await signIn(),
    await signIn(),
  ];
  const w = lead.workspace;
  await admin.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [w, member.id],
  );
  const { rows: projects } = await admin.query(
    "SELECT id FROM projects WHERE workspace_id=$1 ORDER BY name,id",
    [w],
  );
  const project = projects[0].id;
  await admin.query(
    "UPDATE projects SET lead_id=$3,description='Obiettivo: quarzo  per\nil cliente' WHERE workspace_id=$1 AND id=$2",
    [w, project, lead.id],
  );
  await admin.query(
    "INSERT INTO project_members(workspace_id,project_id,user_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
    [w, project, member.id],
  );
  const [shared, own, thread, folder, file, attachment, meeting] = Array.from(
    { length: 7 },
    randomUUID,
  );
  const at = (minutes) =>
    new Date(Date.UTC(2026, 11, 1, 9, minutes)).toISOString();

  // Every resource contains the marker "quarzo".
  for (const [id, isShared, assignee] of [
    [shared, true, member.id],
    [own, false, null],
  ])
    await admin.query(
      `INSERT INTO tasks(workspace_id,id,owner_id,project_id,title,description,due,priority,shared,version,assignee_id)
       VALUES($1,$2,$3,$4,'Preparare i campioni',$5,'2026-12-20','Alta',$6,1,$7)`,
      [
        w,
        id,
        lead.id,
        project,
        "Prima parte lunga abbastanza da essere tagliata. Il QUARZO va misurato.",
        isShared,
        assignee,
      ],
    );
  const note = await api(`workspaces/${w}/notes`, lead, "POST", {
    title: "Appunti sul quarzo",
    content: "Testo senza la parola cercata",
  });
  assert.equal(note.status, 201);
  const noteId = (await note.json()).id;
  await admin.query(
    "INSERT INTO chat_threads(workspace_id,id,project_id,last_seq) VALUES($1,$2,$3,2)",
    [w, thread, project],
  );
  await admin.query(
    "INSERT INTO chat_participants(workspace_id,thread_id,user_id) VALUES($1,$2,$3)",
    [w, thread, lead.id],
  );
  await admin.query(
    `INSERT INTO chat_messages(workspace_id,thread_id,seq,author_id,client_id,body,sent_at,moderated_at,moderated_by)
     VALUES($1,$2,1,$3,gen_random_uuid(),'Il quarzo arriva domani',$4,NULL,NULL),
       ($1,$2,2,$3,gen_random_uuid(),'Quarzo rimosso',$4,now(),$3)`,
    [w, thread, lead.id, at(1)],
  );
  await admin.query(
    "INSERT INTO storage_folders(workspace_id,id,name,scope,project_id,owner_id,access_mode,revision) VALUES($1,$2,'Laboratorio','project',$3,$4,'edit',1)",
    [w, folder, project, lead.id],
  );
  await admin.query(
    `INSERT INTO note_attachments(workspace_id,id,owner_id,folder_id,task_id,object_id,filename,size_bytes,digest,ready)
     VALUES($1,$2,$3,$4,NULL,gen_random_uuid(),'quarzo.pdf',10,'synthetic',true),
       ($1,$5,$3,NULL,$6,NULL,'quarzo-foto.png',10,'synthetic',true)`,
    [w, file, lead.id, folder, attachment, shared],
  );
  await admin.query(
    `INSERT INTO calendar_events(workspace_id,id,project_id,organizer_id,title,description,starts_at,ends_at,time_zone,meeting_only,changed_at,changed_by)
     VALUES($1,$2,$3,$4,'Punto settimanale','Decidere sul quarzo',$5,$6,'Europe/Rome',true,$5,$4)`,
    [w, meeting, project, lead.id, at(8), at(30)],
  );
  await admin.query(
    "INSERT INTO meetings(workspace_id,id,state) VALUES($1,$2,'scheduled')",
    [w, meeting],
  );
  await admin.query(
    "INSERT INTO calendar_invitations(workspace_id,event_id,user_id) VALUES($1,$2,$3)",
    [w, meeting, lead.id],
  );
  await admin.query(
    "INSERT INTO meeting_participants(workspace_id,meeting_id,user_id,access) VALUES($1,$2,$3,'admitted')",
    [w, meeting, lead.id],
  );
  const event = async (title, extra = {}) => {
    const response = await api(
      `workspaces/${w}/calendar/events`,
      lead,
      "POST",
      {
        title,
        kind: "all_day",
        event_day: "2027-01-20",
        visibility: "personal",
        ...extra,
      },
    );
    assert.equal(response.status, 201, await response.clone().text());
    return (await response.json()).id;
  };
  const fair = await event("Fiera del quarzo");
  const cancelled = await event("Quarzo annullato");
  await admin.query(
    "UPDATE calendar_events SET cancelled=true WHERE workspace_id=$1 AND id=$2",
    [w, cancelled],
  );

  const groups = async (actor, q = "quarzo", workspace = w) => {
    const response = await api(
      `workspaces/${workspace}/search/groups?` + new URLSearchParams({ q }),
      actor,
    );
    assert.equal(response.status, 200);
    return Object.fromEntries(
      (await response.json()).groups.map(({ type, ...page }) => [type, page]),
    );
  };
  const ids = (page) => page.items.map(({ id }) => id).toSorted();

  await t.test("each result names its project and the text found", async () => {
    const found = await groups(lead);
    assert.deepEqual(Object.keys(found), [
      "projects",
      "tasks",
      "notes",
      "files",
      "meetings",
      "messages",
      "events",
      "articles",
    ]);
    assert.equal(
      found.projects.items[0].excerpt,
      "Obiettivo: quarzo per il cliente",
    );
    assert.deepEqual(ids(found.tasks), [shared, own].toSorted());
    assert.match(found.tasks.items[0].excerpt, /^….*QUARZO va misurato\.$/);
    assert.deepEqual(ids(found.notes), [noteId]);
    assert.equal(found.notes.items[0].excerpt, null);
    assert.equal(found.notes.items[0].project_id, null);
    const files = new Map(found.files.items.map((item) => [item.id, item]));
    assert.equal(files.get(file).folder, "Laboratorio");
    assert.equal(files.get(attachment).parent, "Preparare i campioni");
    assert.deepEqual(ids(found.meetings), [meeting]);
    assert.equal(
      new Date(found.meetings.items[0].starts_at).toISOString(),
      at(8),
    );
    assert.equal(found.messages.items.length, 1);
    assert.equal(found.messages.items[0].sequence, 1);
    assert.ok(found.messages.items[0].author);
    // The meeting is not repeated, and the cancelled event is absent.
    assert.deepEqual(ids(found.events), [fair]);
    assert.equal(found.events.items[0].event_day, "2027-01-20");
    for (const item of [
      ...found.tasks.items,
      ...found.files.items,
      ...found.meetings.items,
      ...found.messages.items,
    ])
      assert.equal(item.project_id, project);
  });

  await t.test("a colleague sees only what each module allows", async () => {
    const found = await groups(member);
    assert.deepEqual(ids(found.tasks), [shared]);
    // The attachment was not shared with the task.
    assert.deepEqual(ids(found.files), [file]);
    // Project members share its conversation.
    assert.equal(found.messages.items.length, 1);
    for (const type of ["notes", "meetings", "events"])
      assert.deepEqual(found[type], { items: [], next: null }, type);
    // Leaving the project removes its files and messages at once.
    const removed = await api(
      `workspaces/${w}/projects/${project}/members/${member.id}`,
      lead,
      "PUT",
      { version: 0, role: "removed" },
    );
    assert.ok(removed.ok, await removed.text());
    const left = await groups(member);
    assert.deepEqual(left.files.items, []);
    assert.deepEqual(left.messages.items, []);
  });

  await t.test("another workspace stays closed", async () => {
    const path = `workspaces/${w}/search/groups?q=quarzo`;
    assert.equal((await api(path, stranger)).status, 403);
    assert.equal((await api(path)).status, 401);
    for (const page of Object.values(
      await groups(stranger, "quarzo", stranger.workspace),
    ))
      assert.deepEqual(page, { items: [], next: null });
  });

  await t.test(
    "the cursor of a group continues in the typed search",
    async () => {
      for (let count = 0; count < 34; count++)
        await event("Turno marmo " + count);
      const { events } = await groups(lead, "marmo");
      assert.equal(events.items.length, 30);
      const rest = await (
        await api(
          `workspaces/${w}/search?` +
            new URLSearchParams({
              q: "marmo",
              type: "events",
              after: events.next,
            }),
          lead,
        )
      ).json();
      assert.equal(rest.next, null);
      assert.equal(
        new Set([...events.items, ...rest.items].map(({ id }) => id)).size,
        34,
      );
      // Earlier clients read "all" and do not know events.
      const all = await (
        await api(`workspaces/${w}/search?q=marmo`, lead)
      ).json();
      assert.deepEqual(all, { items: [], next: null });
    },
  );

  await t.test("a module that is off contributes no group", async () => {
    await admin.query(
      "DELETE FROM workspace_modules WHERE workspace_id=$1 AND module=ANY($2)",
      [w, ["meetings", "chat"]],
    );
    const found = await groups(lead);
    assert.equal(found.meetings, undefined);
    assert.equal(found.messages, undefined);
    // The event of a meeting leaves with its module.
    assert.deepEqual(ids(found.events), [fair]);
  });

  await t.test("blank, long or malformed text is refused", async () => {
    for (const query of ["", "?q=", "?q=%20", "?q=%00", "?q=a&q=b"])
      assert.equal(
        (await api(`workspaces/${w}/search/groups${query}`, lead)).status,
        400,
        query,
      );
    assert.equal(
      (await api(`workspaces/${w}/search/groups?q=${"a".repeat(161)}`, lead))
        .status,
      400,
    );
    for (const page of Object.values(await groups(lead, "100%_")))
      assert.deepEqual(page.items, []);
  });
});
