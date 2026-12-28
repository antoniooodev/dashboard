import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import pg from "pg";
import WebSocket from "ws";
import { startLocalDatabase } from "../scripts/local-database.mjs";

test("MEET-01–05, CAL-04 and AC-06 · internal meeting scheduling and live admission", async (t) => {
  const temp = await mkdtemp(join(tmpdir(), "forma-meetings-"));
  const origin = "http://127.0.0.1:25876";
  const apiOrigin = "http://127.0.0.1:25878";
  const media = process.env.TEST_MEETINGS_SFU_URL;
  let cluster, admin, browser, workerDb;
  const children = [];
  const captureProvider = createServer((request, response) => {
    void (async () => {
      const blocks = [];
      for await (const chunk of request) blocks.push(chunk);
      const incoming = Buffer.concat(blocks).toString();
      const path = new URL(request.url, "http://127.0.0.1").pathname;
      if (path === "/transcribe" && request.method === "POST") {
        assert.match(incoming, /Synthetic media bytes/);
        response.setHeader("Content-Type", "application/json");
        response.end(
          JSON.stringify({ text: "Synthetic approved transcript." }),
        );
        return;
      }
      if (
        path.startsWith("/recordings/") &&
        recordingStatus === "EGRESS_COMPLETE"
      ) {
        if (request.method === "DELETE") {
          objectDeleted = true;
          response.writeHead(204).end();
          return;
        }

        const output = "Synthetic media bytes";
        response.setHeader("Content-Length", Buffer.byteLength(output));
        response.setHeader("Content-Type", "video/mp4");
        response.end(request.method === "HEAD" ? undefined : output);
        return;
      }
      response.setHeader("Content-Type", "application/json");
      if (path.endsWith("/StartRoomCompositeEgress")) {
        const { roomName, fileOutputs } = JSON.parse(incoming);
        egressRoom = roomName;
        egressFile = fileOutputs[0].filepath;
        manifestDisabled = fileOutputs[0].disableManifest;
        recordingStatus = "EGRESS_ACTIVE";
      } else if (path.endsWith("/StopEgress")) {
        recordingStatus = "EGRESS_COMPLETE";
      }
      const entry = {
        egressId: "EG_synthetic",
        roomName: egressRoom,
        status: recordingStatus,
        fileResults: [{ filename: egressFile, size: "20" }],
      };
      response.end(
        JSON.stringify(
          path.endsWith("/ListEgress")
            ? { items: recordingStatus ? [entry] : [] }
            : entry,
        ),
      );
    })().catch(() => {
      response.statusCode = 500;
      response.end();
    });
  });
  let objectDeleted = false;
  let manifestDisabled;
  let recordingStatus = "",
    egressRoom = "",
    egressFile = "";
  captureProvider.listen(0, "127.0.0.1");
  await once(captureProvider, "listening");
  const captureUrl = "http://127.0.0.1:" + captureProvider.address().port;
  const captureEnv = {
    MEETINGS_RECORDING_S3_BUCKET: "recordings",
    MEETINGS_RECORDING_S3_ENDPOINT: captureUrl,
    MEETINGS_RECORDING_S3_ACCESS_KEY_ID: "capture-synthetic",
    MEETINGS_RECORDING_S3_SECRET_ACCESS_KEY: "capture-synthetic",
    MEETINGS_TRANSCRIPTION_URL: captureUrl + "/transcribe",
    MEETINGS_TRANSCRIPTION_MODEL: "synthetic",
    MEETINGS_TRANSCRIPTION_TOKEN: "synthetic",
  };
  t.after(async () => {
    await browser?.close();
    await Promise.all(
      children.map(async (child) => {
        if (child.exitCode === null && child.signalCode === null) {
          const exited = once(child, "exit");
          child.kill();
          await exited;
        }
      }),
    );
    await new Promise((resolve) => captureProvider.close(resolve));
    await workerDb?.end();
    await admin?.end();
    await cluster?.stop();
    await rm(temp, { recursive: true, force: true });
  });
  cluster = await startLocalDatabase(temp, 25877, {
    enableMeetingWorker: true,
  });
  const credentials = JSON.parse(
    await readFile(join(temp, "database.json"), "utf8"),
  );
  const url = new URL(cluster.url);
  url.username = "local_owner";
  url.password = credentials.admin;
  admin = new pg.Client({ connectionString: url.href });
  await admin.connect();
  children.push(
    spawn(process.execPath, ["dist/main.js"], {
      env: {
        ...process.env,
        ...captureEnv,
        DASHBOARD_LOCAL: "1",
        NODE_ENV: "test",
        DATABASE_URL: cluster.url,
        PUBLIC_ORIGIN: origin,
        API_PORT: "25878",
        MEETINGS_SFU_URL: media || "http://127.0.0.1:1",
        MEETINGS_API_KEY:
          process.env.TEST_MEETINGS_API_KEY || "isolated-calendar-test",
        MEETINGS_API_SECRET:
          process.env.TEST_MEETINGS_API_SECRET || randomUUID() + randomUUID(),
      },
      stdio: ["ignore", "ignore", "inherit"],
    }),
  );
  for (let attempt = 0; attempt < 100; attempt++) {
    if (
      await fetch(apiOrigin + "/api/v1/auth/mode").then(
        (response) => response.ok,
        () => false,
      )
    )
      break;
    await wait(75);
  }
  async function send(path, actor, method = "GET", data, key = randomUUID()) {
    return fetch(apiOrigin + "/api/v1/" + path, {
      method,
      headers: {
        Origin: origin,
        Cookie: actor?.cookie ?? "",
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
  }
  async function result(pending, expected = 200) {
    const response = await pending;
    const bytes = await response.text();
    assert.equal(response.status, expected, bytes);
    return bytes && JSON.parse(bytes);
  }
  async function identity() {
    const login = await send("auth/local", null, "POST");
    assert.equal(login.status, 201, await login.clone().text());
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const profile = await result(send("me", { cookie }));
    return { cookie, id: profile.account_id, workspaces: profile.workspaces };
  }
  const host = await identity(),
    guest = await identity(),
    peer = await identity(),
    outsider = await identity();
  const workspace = host.workspaces.find(
    ({ name }) => name === "Studio Atlas",
  ).id;
  const root = "workspaces/" + workspace;
  const base = root + "/meetings";
  const search = (actor, q, scope = workspace, after) => {
    const query = new URLSearchParams({ q, type: "meetings" });
    if (after) query.set("after", after);
    return send("workspaces/" + scope + "/search?" + query, actor);
  };
  await admin.query(
    "UPDATE identities SET name=CASE WHEN id=$1 THEN 'Organizzatore sintetico' ELSE 'Invitato sintetico' END WHERE id IN ($1,$2)",
    [host.id, guest.id],
  );
  await admin.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2),($1,$3)",
    [workspace, guest.id, peer.id],
  );
  assert.equal((await send(base, host)).status, 403);
  assert.deepEqual((await result(search(host, ""))).items, []);
  await admin.query(
    "INSERT INTO workspace_module_delegations(workspace_id,user_id,module) VALUES($1,$2,'meetings')",
    [workspace, host.id],
  );
  await result(
    send(root + "/admin/modules/meetings", host, "PUT", {
      enabled: true,
      revision: 0,
    }),
  );
  await result(send(base + "/participants", outsider), 403);
  const roster = await result(send(base + "/participants?q=Invitato", host));
  assert.deepEqual(roster.items, [
    { id: guest.id, name: "Invitato sintetico" },
  ]);

  const now = new Date();
  const body = {
    title: "Riunione di prova",
    agenda: "Verifica invito, calendario e sala.",
    project_id: null,
    starts_at: now.toISOString(),
    ends_at: new Date(+now + 45 * 60_000).toISOString(),
    time_zone: "UTC",
    participant_ids: [guest.id],
  };
  await result(send(base, outsider, "POST", body), 403);
  await result(send(base, peer, "POST", body), 403);
  await result(
    send(base, host, "POST", { ...body, participant_ids: [outsider.id] }),
    400,
  );
  const key = randomUUID();
  const created = await result(send(base, host, "POST", body, key), 201);
  assert.equal(
    (await result(send(base, host, "POST", body, key), 201)).id,
    created.id,
  );
  await result(
    send(base, host, "POST", { ...body, title: "Altro titolo" }, key),
    409,
  );
  const path = base + "/" + created.id;
  const event = root + "/calendar/events/" + created.id;
  assert.equal((await result(send(event, guest))).meeting_id, created.id);
  await result(send(event, peer), 404);
  await result(send(path, peer), 404);
  await result(send(path, outsider), 403);
  const match = {
    kind: "meeting",
    id: created.id,
    title: body.title,
    project_id: null,
    excerpt: null,
  };
  const [found, ...others] = (await result(search(host, "riunione"))).items;
  assert.equal(Date.parse(found.starts_at), Date.parse(body.starts_at));
  match.starts_at = found.starts_at;
  assert.deepEqual([found, ...others], [match]);
  assert.deepEqual((await result(search(guest, "verifica invito"))).items, [
    { ...match, excerpt: body.agenda },
  ]);
  assert.deepEqual((await result(search(peer, "verifica invito"))).items, []);
  await result(search(outsider, "verifica invito"), 403);
  assert.deepEqual(
    (
      await result(
        search(
          host,
          "verifica invito",
          host.workspaces.find(({ id }) => id !== workspace).id,
        ),
      )
    ).items,
    [],
  );
  assert.deepEqual(
    (
      await result(
        search(guest, "verifica invito", workspace, "5:" + created.id),
      )
    ).items,
    [],
  );
  await result(send(path + "/access", peer, "POST"), 404);
  await result(
    send(path + "/actions", guest, "POST", { action: "start", revision: 1 }),
    404,
  );
  const detail = await result(send(path, guest));
  await result(
    send(event + "/rsvp", guest, "PUT", {
      response: "accepted",
      version: detail.rsvp_version,
    }),
  );
  assert.equal((await result(send(path, guest))).response, "accepted");
  await result(
    send(root + "/admin/modules/meetings", host, "PUT", {
      enabled: false,
      revision: 1,
    }),
  );
  assert.deepEqual((await result(search(guest, "verifica invito"))).items, []);
  await result(
    send(root + "/admin/modules/meetings", host, "PUT", {
      enabled: true,
      revision: 2,
    }),
  );
  await result(send(event, host, "PUT", { version: 1, cancelled: true }), 403);

  const revised = await result(
    send(path, host, "PUT", {
      ...body,
      title: "Riunione di prova aggiornata",
      revision: 1,
    }),
  );
  assert.equal(revised.revision, 2);
  assert.equal((await result(send(event, guest))).title, revised.title);
  assert.equal((await result(send(path, guest))).response, "accepted");
  await result(send(path, host, "PUT", { ...body, revision: 1 }), 409);
  // The calendar of the database has no year zero.
  await result(
    send(path, host, "PUT", {
      ...body,
      starts_at: "0000-01-01T00:00:00.000Z",
      revision: 2,
    }),
    400,
  );
  const rescheduled = await result(
    send(path, host, "PUT", {
      ...body,
      title: revised.title,
      starts_at: new Date(+now + 60_000).toISOString(),
      revision: revised.revision,
    }),
  );
  const currentInvitation = await result(send(path, guest));
  assert.equal(currentInvitation.response, "pending");
  assert.equal((await result(send(path, host))).response, "accepted");
  await result(
    send(event + "/rsvp", guest, "PUT", {
      response: "accepted",
      version: currentInvitation.rsvp_version,
    }),
  );
  const overview = await result(send(root + "/overview", guest));
  assert.equal(overview.meetingsAvailable, true);
  assert.ok(
    overview.upcomingEvents.some(({ meeting_id }) => meeting_id === created.id),
  );
  const project = (await result(send(root + "/overview", host))).projects.find(
    ({ joined }) => joined,
  );
  const projectMeeting = await result(
    send(base, host, "POST", {
      ...body,
      title: "Riunione di progetto",
      project_id: project.id,
      participant_ids: [],
    }),
    201,
  );
  const task = await result(
    send(root + "/tasks", host, "POST", {
      title: "Attività collegata alla riunione",
      project_id: project.id,
      due: now.toISOString().slice(0, 10),
      priority: "Media",
    }),
    201,
  );
  const taskLinks = root + "/tasks/" + task.id + "/links";
  assert.ok(
    (
      await result(send(taskLinks + "/candidates?kind=meeting", host))
    ).entries.some(({ id }) => id === projectMeeting.id),
  );
  await result(
    send(taskLinks, host, "POST", {
      kind: "meeting",
      resource_id: projectMeeting.id,
    }),
    204,
  );
  assert.equal(
    (await result(send(taskLinks, host))).entries[0].meeting_id,
    projectMeeting.id,
  );
  const projectSummary = await result(
    send(root + "/projects/" + project.id + "/overview", host),
  );
  assert.ok(
    projectSummary.resources.events.some(
      ({ meeting_id }) => meeting_id === projectMeeting.id,
    ),
  );
  await result(
    send(base + "/" + projectMeeting.id + "/actions", host, "POST", {
      action: "cancel",
      revision: 1,
    }),
  );
  assert.equal(
    (await result(send(root + "/calendar/events/" + projectMeeting.id, host)))
      .cancelled,
    true,
  );
  if (!media) {
    await result(
      send(path + "/actions", host, "POST", {
        action: "start",
        revision: rescheduled.revision,
      }),
      503,
    );
    assert.equal((await result(send(path, host))).state, "scheduled");
    const worker = (workerDb = new pg.Client({
      connectionString: cluster.meetingsWorkerUrl,
    }));
    await worker.connect();
    await assert.rejects(worker.query("SELECT * FROM meeting_room_sessions"), {
      code: "42501",
    });
    const mediaId = randomUUID();
    const hostSession = createHash("sha256")
      .update(host.cookie.split("=")[1])
      .digest("hex");
    await admin.query(
      "UPDATE meetings SET state='live',started_at=now() WHERE workspace_id=$1 AND id=$2",
      [workspace, created.id],
    );
    await admin.query(
      "INSERT INTO meeting_room_sessions(id,workspace_id,meeting_id,user_id,session_digest) VALUES($1,$2,$3,$4,$5)",
      [mediaId, workspace, created.id, host.id, hostSession],
    );
    await t.test(
      "MEET-06–09 · scoped chat, minutes, guest links, recording and encrypted room mode",
      async () => {
        const message = path + "/messages/" + randomUUID();
        await result(send(path + "/messages", guest), 404);
        await result(
          send(message, host, "PUT", { body: "Synthetic collaboration" }),
          204,
        );
        await result(
          send(message, host, "PUT", { body: "Synthetic collaboration" }),
          204,
        );
        assert.equal(
          (await result(send(path + "/messages", host))).items.length,
          1,
        );
        await result(
          send(message + "/reactions/clap", host, "PUT", { active: true }),
          204,
        );
        assert.deepEqual(
          (await result(send(path + "/messages", host))).items[0].reactions,
          [{ reaction: "clap", count: 1, mine: true }],
        );
        await result(send(message, host, "DELETE"), 204);
        assert.deepEqual(
          (await result(send(path + "/messages", host))).items,
          [],
        );

        await result(send(path + "/minutes", guest), 404);
        await result(
          send(path + "/minutes", host, "PUT", {
            revision: 0,
            summary: "Synthetic summary",
            decisions: "Proceed",
          }),
          204,
        );
        await result(
          send(path + "/minutes", host, "PUT", {
            revision: 0,
            summary: "Stale",
            decisions: "",
          }),
          409,
        );
        assert.equal(
          (await result(send(path + "/minutes", host))).summary,
          "Synthetic summary",
        );

        const actionRoom = await result(
          send(base, host, "POST", {
            ...body,
            title: "Synthetic action",
            project_id: project.id,
            participant_ids: [],
          }),
          201,
        );
        await admin.query(
          "UPDATE meetings SET state='live',started_at=now() WHERE workspace_id=$1 AND id=$2",
          [workspace, actionRoom.id],
        );
        const minutes = base + "/" + actionRoom.id + "/minutes";
        await result(
          send(minutes, host, "PUT", {
            revision: 0,
            summary: "Actions",
            decisions: "",
          }),
          204,
        );
        const item = randomUUID();
        const actionTitle = "Follow up on the synthetic action";
        await result(
          send(minutes + "/actions/" + item, host, "PUT", {
            title: actionTitle,
          }),
          204,
        );
        const actionTask = {
          title: actionTitle,
          project_id: project.id,
          due: now.toISOString().slice(0, 10),
          priority: "Media",
          meeting_action: { meeting_id: actionRoom.id, item_id: item },
        };
        const conversion = () =>
          result(send(root + "/tasks", host, "POST", actionTask), 201);
        const [firstActionTask, secondActionTask] = await Promise.all([
          conversion(),
          conversion(),
        ]);
        assert.deepEqual(firstActionTask, secondActionTask);
        assert.equal(
          (await result(send(minutes, host))).actions[0].task_id,
          firstActionTask.id,
        );

        await result(
          send(path + "/guests", host, "POST", {
            label: "External fixture",
            minutes: 25,
          }),
          403,
        );
        await admin.query(
          "INSERT INTO workspace_meeting_guest_access VALUES($1)",
          [workspace],
        );
        await result(send(path + "/guests", peer), 404);
        await result(
          send(
            "workspaces/" +
              outsider.workspaces[0].id +
              "/meetings/" +
              created.id +
              "/guests",
            outsider,
          ),
          403,
        );
        const invite = await result(
          send(path + "/guests", host, "POST", {
            label: "External fixture",
            minutes: 25,
          }),
          201,
        );
        const invitationToken = invite.path.split("#")[1];
        assert.ok(invitationToken);
        const redeemed = await send("meeting-guest/redeem", null, "POST", {
          token: invitationToken,
        });
        assert.equal(redeemed.status, 204, await redeemed.text());
        const external = {
          cookie: redeemed.headers.get("set-cookie").split(";")[0],
        };
        await result(
          send("meeting-guest/redeem", null, "POST", {
            token: invitationToken,
          }),
          404,
        );
        await result(send(path + "/minutes", external), 401);
        assert.equal(
          (await result(send("meeting-guest", external))).status,
          "waiting",
        );
        await result(
          send(path + "/guests/" + invite.id, host, "PUT", { action: "admit" }),
          204,
        );
        assert.equal(
          (await result(send("meeting-guest", external))).status,
          "admitted",
        );
        await result(
          send(path + "/guests/" + invite.id, host, "PUT", {
            action: "revoke",
          }),
          204,
        );
        await result(send("meeting-guest", external), 404);
        await admin.query(
          "DELETE FROM meeting_media_jobs WHERE participant_id=$1",
          [invite.id],
        );

        const room = await result(
          send(root + "/meeting-rooms/from/" + created.id, host, "POST"),
          201,
        );
        assert.equal(
          (
            await result(
              send(root + "/meeting-rooms/from/" + created.id, host, "POST"),
              201,
            )
          ).id,
          room.id,
        );
        assert.equal(
          (await result(send(root + "/meeting-rooms/" + room.id, guest))).host,
          false,
        );
        await result(send(root + "/meeting-rooms/" + room.id, peer), 404);
        await result(
          send(root + "/meeting-rooms/" + room.id + "/open", guest, "POST"),
          404,
        );
        await result(
          send(root + "/meeting-rooms/" + room.id + "/open", host, "POST"),
          503,
        );
        assert.equal(
          (await result(send(root + "/meeting-rooms/" + room.id, host)))
            .meeting_id,
          null,
        );

        const recording = path + "/recording";
        await admin.query(
          "INSERT INTO workspace_meeting_capture_policies VALUES($1,3,true,'Synthetic participant disclosure')",
          [workspace],
        );
        await result(
          send(recording + "/actions", host, "POST", {
            action: "start",
            transcription: true,
          }),
          409,
        );
        await result(send(recording + "/consent", host, "PUT"), 204);
        await result(
          send(recording + "/actions", host, "POST", {
            action: "start",
            transcription: true,
          }),
          204,
        );
        assert.equal((await result(send(recording, host))).state, "queued");
        await result(send(recording + "/download", guest), 403);
        await result(
          send("meeting-guest/redeem", null, "POST", {
            token: invitationToken,
          }),
          404,
        );
        const captureWorker = spawn(
          process.execPath,
          ["services/meetings/recording-worker.mjs"],
          {
            env: {
              ...process.env,
              ...captureEnv,
              NODE_ENV: "test",
              MEETINGS_WORKER_DATABASE_URL: cluster.meetingsWorkerUrl,
              MEETINGS_RECORDING_WORKER_HEALTH_PORT: "25880",
              MEETINGS_SFU_URL: captureUrl,
              MEETINGS_API_KEY: "synthetic",
              MEETINGS_API_SECRET: randomUUID() + randomUUID(),
            },
            stdio: ["ignore", "ignore", "inherit"],
          },
        );
        children.push(captureWorker);
        async function waitForRecording(predicate) {
          for (let attempt = 0; attempt < 120; attempt++) {
            const state = await result(send(recording, host));
            if (predicate(state)) return state;
            await wait(100);
          }
          assert.fail("Meeting recording transition did not complete");
        }
        await waitForRecording(({ state }) => state === "recording");
        assert.equal(
          manifestDisabled,
          true,
          "MEET-08 must not leave an Egress manifest outside recording retention",
        );
        assert.ok(
          egressFile.startsWith(
            workspace + "/meeting-recordings/" + created.id + "/",
          ),
        );
        await result(
          send(recording + "/actions", host, "POST", { action: "stop" }),
          204,
        );
        await waitForRecording(({ state }) => state === "ready");
        await admin.query(
          "UPDATE meeting_recordings SET next_check=now() WHERE (workspace_id,meeting_id)=($1,$2)",
          [workspace, created.id],
        );
        assert.equal(
          (
            await waitForRecording(
              ({ transcription_state }) => transcription_state === "ready",
            )
          ).transcript,
          "Synthetic approved transcript.",
        );
        const download = await send(recording + "/download", host);
        assert.equal(download.status, 200);
        assert.equal(await download.text(), "Synthetic media bytes");
        await admin.query(
          "UPDATE meeting_recordings SET expires_at=now()-interval '1 minute',next_check=now() WHERE (workspace_id,meeting_id)=($1,$2)",
          [workspace, created.id],
        );
        await result(send(recording + "/download", host), 404);
        for (let attempt = 0; attempt < 30 && !objectDeleted; attempt++)
          await wait(100);
        assert.equal(objectDeleted, true);
        const encrypted = await result(
          send(base, host, "POST", {
            ...body,
            title: "Encrypted synthetic room",
            e2ee: true,
          }),
          201,
        );
        assert.equal(encrypted.e2ee, true);
        await admin.query(
          "UPDATE meetings SET state='live',started_at=now() WHERE workspace_id=$1 AND id=$2",
          [workspace, encrypted.id],
        );
        const encryptedPath = base + "/" + encrypted.id;
        assert.equal(
          (await result(send(encryptedPath + "/access", host, "POST"))).e2ee,
          true,
        );
        await result(send(encryptedPath + "/messages", host), 404);
        await result(
          send(encryptedPath + "/guests", host, "POST", {
            label: "External fixture",
            minutes: 25,
          }),
          409,
        );
      },
    );
    await admin.query("BEGIN");
    try {
      assert.equal(
        (
          await admin.query("DELETE FROM meeting_room_sessions WHERE id=$1", [
            mediaId,
          ])
        ).rowCount,
        1,
      );
      assert.equal(
        (
          await admin.query(
            "SELECT 1 FROM meeting_media_jobs WHERE participant_id=$1",
            [mediaId],
          )
        ).rowCount,
        1,
      );
      assert.equal(
        (await worker.query("SELECT * FROM claim_meeting_media_job()"))
          .rowCount,
        0,
      );
    } finally {
      await admin.query("ROLLBACK");
    }
    await result(send(path + "/leave", host, "POST"), 204);
    const {
      rows: [job],
    } = await worker.query("SELECT * FROM claim_meeting_media_job()");
    assert.equal(job.participant_id, mediaId);
    assert.equal(job.workspace_id, workspace);
    assert.equal(
      (await worker.query("SELECT * FROM claim_meeting_media_job()")).rowCount,
      0,
    );
    await admin.query(
      "UPDATE meeting_media_jobs SET lease_until=now() WHERE id=$1",
      [job.id],
    );
    const {
      rows: [reclaimed],
    } = await worker.query("SELECT * FROM claim_meeting_media_job()");
    assert.notEqual(reclaimed.lease_id, job.lease_id);
    assert.equal(
      (
        await worker.query(
          "SELECT finish_meeting_media_job($1,$2,true) AS finished",
          [job.id, job.lease_id],
        )
      ).rows[0].finished,
      false,
    );
    await admin.query(
      "UPDATE meeting_media_jobs SET lease_until=now() WHERE id=$1",
      [job.id],
    );
    const apiExit = once(children[0], "exit");
    children[0].kill();
    await apiExit;
    let remoteCalls = 0;
    const sfu = createServer((request, response) => {
      request.resume();
      if (request.url?.endsWith("/RemoveParticipant")) remoteCalls++;
      response.writeHead(remoteCalls === 1 ? 503 : 200, {
        "Content-Type": "application/json",
      });
      response.end("{}");
    });
    sfu.listen(0, "127.0.0.1");
    await once(sfu, "listening");
    t.after(() => sfu.close());
    children.push(
      spawn(process.execPath, ["services/meetings/worker.mjs"], {
        env: {
          ...process.env,
          MEETINGS_WORKER_DATABASE_URL: cluster.meetingsWorkerUrl,
          MEETINGS_WORKER_HEALTH_PORT: "25879",
          MEETINGS_SFU_URL: "http://127.0.0.1:" + sfu.address().port,
          MEETINGS_API_KEY: "synthetic",
          MEETINGS_API_SECRET: randomUUID() + randomUUID(),
        },
        stdio: ["ignore", "ignore", "inherit"],
      }),
    );
    for (let attempt = 0; attempt < 120; attempt++) {
      if (
        !(
          await admin.query("SELECT 1 FROM meeting_media_jobs WHERE id=$1", [
            job.id,
          ])
        ).rowCount
      )
        break;
      await wait(100);
    }
    assert.equal(remoteCalls, 2);
    assert.equal(
      (
        await admin.query("SELECT 1 FROM meeting_media_jobs WHERE id=$1", [
          job.id,
        ])
      ).rowCount,
      0,
    );
    assert.equal(
      (await fetch("http://127.0.0.1:25879/internal/health/ready")).status,
      200,
    );
    return;
  }

  await t.test(
    "MEET-03–05 and AC-07 · real Chromium media, admission, revocation and host termination",
    async () => {
      children.push(
        spawn(
          process.execPath,
          [
            "node_modules/next/dist/bin/next",
            "start",
            "-H",
            "127.0.0.1",
            "-p",
            "25876",
          ],
          {
            cwd: "../frontend",
            env: {
              ...process.env,
              NEXT_TELEMETRY_DISABLED: "1",
              CORE_API_ORIGIN: apiOrigin,
            },
            stdio: "ignore",
          },
        ),
      );
      for (let attempt = 0; attempt < 100; attempt++) {
        if (
          await fetch(origin).then(
            (response) => response.ok,
            () => false,
          )
        )
          break;
        await wait(100);
      }
      const { chromium } = await import("playwright");
      browser = await chromium.launch({
        channel: "chromium",
        args: [
          "--use-fake-device-for-media-stream",
          "--use-fake-ui-for-media-stream",
          "--auto-select-tab-capture-source-by-title=Forma Synthetic Source",
        ],
      });
      const pageFor = async (actor, viewport) => {
        const context = await browser.newContext({
          viewport,
          permissions: ["microphone", "camera"],
        });
        await context.addCookies([
          {
            name: "forma_session",
            value: actor.cookie.slice("forma_session=".length),
            url: origin,
          },
        ]);
        const page = await context.newPage();
        let signaling;
        let connectionCount = 0;
        await page.routeWebSocket(/\/api\/v1\/media\/rtc\?/, (socket) => {
          signaling = socket;
          connectionCount++;
          socket.connectToServer();
        });
        await page.goto(origin);
        const mobile = viewport.width < 640;
        const menu = page.getByRole("button", { name: "Apri navigazione" });
        if (mobile) await menu.click();
        const workspaceSelect = page.getByRole("combobox", {
          name: "Cambia workspace",
        });
        await workspaceSelect
          .locator(`option[value="${workspace}"]`)
          .waitFor({ state: "attached" });
        if ((await workspaceSelect.inputValue()) !== workspace) {
          await workspaceSelect.selectOption(workspace);
          if (mobile) await menu.click();
        }
        await page
          .getByRole("navigation", { name: "Navigazione principale" })
          .getByRole("button", { name: "Riunioni" })
          .click();
        await page
          .getByRole("button", { name: /Riunione di prova aggiornata/ })
          .click();
        return {
          page,
          async reconnect() {
            assert.ok(signaling);
            const previousCount = connectionCount;
            await signaling.close({
              code: 1012,
              reason: "Synthetic signal interruption",
            });
            for (
              let attempt = 0;
              attempt < 100 && connectionCount === previousCount;
              attempt++
            )
              await wait(100);
            assert.ok(connectionCount > previousCount);
          },
        };
      };
      const { page: presenter } = await pageFor(host, {
        width: 1366,
        height: 900,
      });
      const { page: attendee, reconnect } = await pageFor(guest, {
        width: 390,
        height: 844,
      });
      await presenter.getByRole("button", { name: "Avvia riunione" }).click();
      await presenter.getByRole("button", { name: "Entra nella sala" }).click();
      await attendee.getByRole("button", { name: "Chiedi di entrare" }).click();
      await attendee
        .getByText("In attesa di ammissione da parte dell’organizzatore.")
        .waitFor();
      await presenter
        .getByRole("button", { name: "Ammetti Invitato sintetico" })
        .click();
      await presenter.getByText("Ammesso", { exact: true }).waitFor();
      const grant = await result(send(path + "/access", guest, "POST"));
      assert.equal(grant.status, "admitted");
      await attendee.getByRole("button", { name: "Entra nella sala" }).click();
      await presenter.getByRole("button", { name: "Videocamera" }).click();
      await presenter
        .getByRole("button", { name: "Videocamera", pressed: true })
        .waitFor();
      await presenter.getByRole("button", { name: "Microfono" }).click();
      await attendee.waitForFunction(() =>
        Array.from(document.querySelectorAll("video")).some(
          (video) => video.videoWidth > 0,
        ),
      );
      await attendee.locator("audio").first().waitFor({ state: "attached" });
      const roomMessage = "Messaggio sintetico inviato nella sala";
      await presenter
        .getByRole("textbox", { name: "Messaggio alla sala" })
        .fill(roomMessage);
      await presenter.getByRole("button", { name: "Invia messaggio" }).click();
      await attendee.getByText(roomMessage, { exact: true }).waitFor();
      await attendee
        .getByRole("button", { name: "Applauso", exact: true })
        .click();
      await attendee
        .getByRole("button", { name: "Applauso 1", pressed: true })
        .waitFor();
      const localCamera = presenter
        .getByRole("figure", {
          name: "Organizzatore sintetico (tu)",
          exact: true,
        })
        .locator("video");
      const remoteCamera = attendee
        .getByRole("figure", { name: "Organizzatore sintetico", exact: true })
        .locator("video");
      const transform = (video) =>
        video.evaluate((element) => getComputedStyle(element).transform);
      const mirror = presenter.getByRole("button", {
        name: "Specchia anteprima",
      });
      assert.equal(await mirror.getAttribute("aria-pressed"), "false");
      assert.equal(await transform(localCamera), "none");
      assert.equal(await transform(remoteCamera), "none");
      const videoTrack = await remoteCamera.evaluate(
        (video) => video.srcObject.getVideoTracks()[0].id,
      );
      await mirror.click();
      assert.equal(await mirror.getAttribute("aria-pressed"), "true");
      assert.equal(await transform(localCamera), "matrix(-1, 0, 0, 1, 0, 0)");
      assert.equal(await transform(remoteCamera), "none");
      assert.equal(
        await remoteCamera.evaluate(
          (video) => video.srcObject.getVideoTracks()[0].id,
        ),
        videoTrack,
      );
      // Background blur runs in the browser with assets from /mediapipe.
      const blurToggle = presenter.getByRole("button", {
        name: "Sfoca sfondo",
      });
      await blurToggle.click();
      const blurPressed = (value) =>
        presenter.waitForFunction(
          (expected) =>
            [...document.querySelectorAll("button")]
              .find((button) => button.textContent?.includes("Sfoca sfondo"))
              ?.getAttribute("aria-pressed") === expected,
          value,
          { timeout: 20_000 },
        );
      await Promise.race([
        blurPressed("true"),
        presenter.locator(".meeting-room [role=alert]").waitFor(),
      ]);
      assert.equal(
        await presenter.locator(".meeting-room [role=alert]").count(),
        0,
        "background blur reported an error",
      );
      assert.equal(await blurToggle.getAttribute("aria-pressed"), "true");
      await blurToggle.click();
      await blurPressed("false");
      await presenter.getByText("Dispositivi", { exact: true }).click();
      const camera = presenter.getByRole("combobox", {
        name: "Ingresso video",
      });
      await camera.selectOption({ index: 1 });
      const syntheticScreen = await presenter.context().newPage();
      await syntheticScreen.setContent(
        "<title>Forma Synthetic Source</title><p>Synthetic screen sharing fixture</p>",
      );
      await presenter.bringToFront();
      const screen = presenter.getByRole("button", {
        name: "Condividi schermo",
      });
      await screen.click();
      await attendee
        .getByText("Schermo di Organizzatore sintetico")
        .waitFor({ timeout: 10_000 });
      await attendee.waitForFunction(
        () => document.querySelector(".meeting-screen video")?.videoWidth > 0,
      );
      assert.equal(
        await transform(presenter.locator(".meeting-screen video")),
        "none",
      );
      assert.equal(
        await transform(attendee.locator(".meeting-screen video")),
        "none",
      );
      await mirror.click();
      assert.equal(await mirror.getAttribute("aria-pressed"), "false");
      assert.equal(await transform(localCamera), "none");
      await screen.click();
      await presenter
        .getByRole("button", { name: "Condividi schermo", pressed: false })
        .waitFor({ timeout: 10_000 });
      await attendee
        .getByText("Schermo di Organizzatore sintetico")
        .waitFor({ state: "hidden" });
      await syntheticScreen.close();
      await reconnect();
      await attendee
        .getByRole("button", { name: "Microfono", exact: true })
        .and(attendee.locator("button:enabled"))
        .waitFor();
      const viewport = await attendee.evaluate(() => ({
        width: window.innerWidth,
        contentWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
      }));
      assert.equal(viewport.width, 390);
      assert.equal(viewport.scrollWidth, viewport.contentWidth);
      const { default: AxeBuilder } = await import("@axe-core/playwright");
      const audit = await new AxeBuilder({ page: attendee })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
        .analyze();
      assert.deepEqual(
        audit.violations.map(({ id }) => id),
        [],
      );
      await admin.query(
        "INSERT INTO workspace_meeting_guest_access VALUES($1)",
        [workspace],
      );
      const visitorInvite = await result(
        send(path + "/guests", host, "POST", {
          label: "Visitatore sintetico",
          minutes: 25,
        }),
        201,
      );
      const visitorContext = await browser.newContext();
      const visitor = await visitorContext.newPage();
      await visitor.goto(origin + visitorInvite.path);
      await visitor
        .getByText("In attesa dell’ammissione da parte dell’organizzatore.")
        .waitFor();
      await result(
        send(path + "/guests/" + visitorInvite.id, host, "PUT", {
          action: "admit",
        }),
        204,
      );
      await visitor.getByRole("button", { name: "Entra nella sala" }).click();
      await visitor
        .getByText("Visitatore sintetico (tu)", { exact: true })
        .waitFor();
      await result(
        send(path + "/guests/" + visitorInvite.id, host, "PUT", {
          action: "revoke",
        }),
        204,
      );
      await visitorContext.close();
      await presenter
        .getByRole("button", { name: "Rimuovi Invitato sintetico" })
        .click();
      await attendee
        .getByText("L’organizzatore ti ha rimosso dalla sala.")
        .waitFor();
      assert.equal(
        await attendee
          .getByRole("region", { name: "Sala audio e video" })
          .count(),
        0,
      );
      await result(send(path + "/access", guest, "POST"), 403);
      const { RoomServiceClient } = await import("livekit-server-sdk");
      const { decodeJwt } = await import("jose");
      const rooms = new RoomServiceClient(
        media,
        process.env.TEST_MEETINGS_API_KEY,
        process.env.TEST_MEETINGS_API_SECRET,
      );
      const roomName = "forma-" + created.id;
      const guestMediaId = decodeJwt(grant.token).sub;
      const guestRemains = async () =>
        (await rooms.listParticipants(roomName)).some(
          ({ identity }) => identity === guestMediaId,
        );
      for (let attempt = 0; attempt < 30 && (await guestRemains()); attempt++)
        await wait(100);
      assert.equal(await guestRemains(), false);

      const validate = (admission, actor) =>
        fetch(
          apiOrigin +
            "/api/v1/media/rtc/validate?" +
            new URLSearchParams({ access_token: admission.token }),
          { headers: { Cookie: actor.cookie } },
        );
      const old = await validate(grant, guest);
      assert.equal(old.status, 403);
      const replay = new WebSocket(
        apiOrigin.replace("http:", "ws:") +
          "/api/v1/media/rtc?" +
          new URLSearchParams({ access_token: grant.token }),
        { headers: { Cookie: guest.cookie }, handshakeTimeout: 5_000 },
      );
      const rejected = await new Promise((resolve, reject) => {
        replay.on("error", reject);
        replay.on("open", () => {
          replay.terminate();
          reject(new Error("Revoked socket was accepted"));
        });
        replay.on("unexpected-response", (_request, response) => {
          response.resume();
          resolve(response.statusCode);
        });
      });
      assert.equal(rejected, 403);
      await presenter
        .getByRole("button", { name: "Termina riunione", exact: true })
        .click();
      await presenter
        .getByRole("button", { name: "Termina per tutti" })
        .click();
      await presenter.getByText("Terminata", { exact: true }).waitFor();
      assert.equal((await result(send(path, host))).state, "ended");

      for (let attempt = 0; attempt < 30; attempt++) {
        if ((await rooms.listRooms([roomName])).length === 0) break;
        await wait(100);
      }
      assert.deepEqual(await rooms.listRooms([roomName]), []);

      const ends = Date.now() + 9_000;
      const expiring = await result(
        send(base, host, "POST", {
          ...body,
          title: "Riunione a scadenza breve",
          starts_at: new Date(ends - 60_000).toISOString(),
          ends_at: new Date(ends).toISOString(),
        }),
        201,
      );
      const scheduledPath = base + "/" + expiring.id;
      await result(
        send(scheduledPath + "/actions", host, "POST", {
          action: "start",
          revision: expiring.revision,
        }),
      );
      const closingGrant = await result(
        send(scheduledPath + "/access", host, "POST"),
      );
      assert.equal((await validate(closingGrant, host)).status, 200);
      await presenter
        .getByRole("button", { name: "Tutte le riunioni" })
        .click();
      await presenter
        .getByRole("button", { name: /Riunione a scadenza breve/ })
        .click();
      await presenter.getByRole("button", { name: "Entra nella sala" }).click();
      await presenter
        .getByText("Organizzatore sintetico (tu)", { exact: true })
        .waitFor();
      await wait(Math.max(0, ends - Date.now()) + 100);
      assert.equal((await result(send(scheduledPath, host))).state, "ended");
      assert.equal((await validate(closingGrant, host)).status, 403);
      await result(send(scheduledPath + "/access", host, "POST"), 409);
      await presenter.getByText("Terminata", { exact: true }).waitFor();
      assert.equal(
        await presenter
          .getByRole("region", { name: "Sala audio e video" })
          .count(),
        0,
      );

      await presenter
        .getByRole("navigation", { name: "Navigazione principale" })
        .getByRole("button", { name: "Agenda", exact: true })
        .click();
      await presenter.getByRole("button", { name: "Nuova riunione" }).click();
      const form = presenter.getByRole("region", { name: "Nuova riunione" });
      await form.getByLabel("Titolo").fill("Riunione pianificata dal browser");
      await form
        .getByLabel("Ordine del giorno")
        .fill("Verifica della pianificazione.");
      await form.getByRole("checkbox", { name: "Invitato sintetico" }).check();
      await form.getByRole("button", { name: "Salva riunione" }).click();
      await presenter
        .getByRole("heading", { name: "Riunione pianificata dal browser" })
        .waitFor();
      const invited = (await result(send(base, guest))).items.find(
        ({ title }) => title === "Riunione pianificata dal browser",
      );
      assert.ok(invited);
      assert.equal(
        (await result(send(root + "/calendar/events/" + invited.id, guest)))
          .meeting_id,
        invited.id,
      );

      const encryptedMeeting = await result(
        send(base, host, "POST", {
          ...body,
          title: "Sala cifrata sintetica",
          e2ee: true,
        }),
        201,
      );
      const { id: stableRoom } = await result(
        send(root + "/meeting-rooms/from/" + encryptedMeeting.id, host, "POST"),
        201,
      );
      const stablePath = root + "/meeting-rooms/" + stableRoom;
      const roomLink = () =>
        result(send(stablePath + "/open", host, "POST"), 201);
      const [opened, reopened] = await Promise.all([roomLink(), roomLink()]);
      assert.deepEqual(opened, reopened);
      assert.equal(
        (await result(send(base + "/" + opened.meeting_id, host))).e2ee,
        true,
      );
      const navigateRoom = async (page) => {
        await page.goto(
          origin +
            "/?" +
            new URLSearchParams({ w: workspace, meeting_room: stableRoom }),
        );
        await page
          .getByRole("button", { name: "Apri riunione in corso" })
          .click();
        await page
          .getByRole("heading", { name: "Sala cifrata sintetica" })
          .waitFor();
      };
      await Promise.all([navigateRoom(presenter), navigateRoom(attendee)]);
      await presenter.getByRole("button", { name: "Entra nella sala" }).click();
      await presenter.getByRole("button", { name: "Genera chiave" }).click();
      const sessionKey = await presenter
        .getByLabel("Chiave della riunione")
        .inputValue();
      assert.match(sessionKey, /^[A-Za-z0-9_-]{43}$/);
      await presenter
        .getByRole("button", { name: "Connetti audio e video" })
        .click();
      await attendee.getByRole("button", { name: "Chiedi di entrare" }).click();
      await presenter
        .getByRole("button", { name: "Ammetti Invitato sintetico" })
        .click();
      await attendee.getByRole("button", { name: "Entra nella sala" }).click();
      await attendee.getByLabel("Chiave della riunione").fill(sessionKey);
      await attendee
        .getByRole("button", { name: "Connetti audio e video" })
        .click();
      await presenter.getByRole("button", { name: "Videocamera" }).click();
      await attendee.waitForFunction(() =>
        Array.from(document.querySelectorAll("video")).some(
          (video) => video.videoWidth > 0,
        ),
      );
      assert.equal(
        await presenter
          .getByRole("heading", { name: "Chat della sala" })
          .count(),
        0,
      );
      assert.equal(
        await attendee
          .getByRole("region", { name: "Sala audio e video" })
          .locator("[role=alert]")
          .count(),
        0,
      );
      const encryptedPath = base + "/" + opened.meeting_id;
      const encryptedDetail = await result(send(encryptedPath, host));
      await result(
        send(encryptedPath + "/actions", host, "POST", {
          action: "end",
          revision: encryptedDetail.revision,
        }),
      );
    },
  );
});
