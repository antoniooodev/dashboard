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

test("CAL-05 and AC-08 · recurring events preserve local time, permissions and individual exceptions", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "forma-recurrence-"));
  const origin = "http://127.0.0.1:25897";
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
  cluster = await startLocalDatabase(directory, 25896);
  const keys = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const adminUrl = new URL(cluster.url);
  adminUrl.username = "local_owner";
  adminUrl.password = keys.admin;
  admin = new pg.Client({ connectionString: adminUrl.href });
  await admin.connect();
  child = spawn(process.execPath, ["apps/api/dist/main.js"], {
    env: {
      ...process.env,
      PUBLIC_ORIGIN: origin,
      NODE_ENV: "test",
      DASHBOARD_LOCAL: "1",
      API_PORT: "25897",
      DATABASE_URL: cluster.url,
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  const api = (path, actor, method = "GET", data, key) =>
    fetch(origin + "/api/v1/" + path, {
      method,
      headers: {
        origin,
        cookie: actor?.cookie ?? "",
        "content-type": "application/json",
        ...(key && { "Idempotency-Key": key }),
      },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
  for (let attempt = 0; attempt < 75; attempt++) {
    assert.equal(child.exitCode, null);
    if (
      await api("auth/mode").then(
        (response) => response.ok,
        () => false,
      )
    )
      break;
    await wait(60);
  }
  async function result(response, status = 200) {
    const finished = await response;
    assert.equal(finished.status, status);
    return finished.json();
  }
  async function signIn() {
    const response = await api("auth/local", null, "POST");
    assert.equal(response.status, 201);
    const cookie = response.headers.get("set-cookie").split(";")[0];
    const profile = await result(api("me", { cookie }));
    return {
      cookie,
      id: profile.account_id,
      workspace: profile.workspaces[0].id,
    };
  }
  const organizer = await signIn();
  const member = await signIn();
  const stranger = await signIn();
  const root = "workspaces/" + organizer.workspace;
  const calendar = root + "/calendar/events";
  const overview = await result(api(root + "/overview", organizer));
  const project = overview.projects.find(({ can_manage }) => can_manage);
  assert.ok(project);
  await admin.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [organizer.workspace, member.id],
  );
  await admin.query(
    "INSERT INTO project_members(workspace_id,project_id,user_id) VALUES($1,$2,$3)",
    [organizer.workspace, project.id, member.id],
  );
  await t.test(
    "CAL-07 · rooms and equipment serialize reservations without disclosing other members' identities",
    async () => {
      const resources = root + "/calendar/resources";
      const definition = {
        name: "Synthetic hybrid room",
        kind: "room",
        location: "First floor",
      };
      const make = (actor) => api(resources, actor, "POST", definition);
      assert.equal((await make(member)).status, 403);
      assert.equal((await make(stranger)).status, 403);
      const room = await result(make(organizer), 201);
      assert.equal((await make(organizer)).status, 409);
      assert.deepEqual(await result(api(resources, member)), {
        resources: [{ ...definition, id: room.id, active: true, revision: 1 }],
        can_manage: false,
      });
      const bookingPath = resources + "/" + room.id + "/bookings";
      const listing = bookingPath + "?from=2031-07-01&to=2031-07-02";
      const slot = {
        starts_at: "2031-07-01T10:00:00Z",
        ends_at: "2031-07-01T11:00:00Z",
      };
      const key = randomUUID();
      const attempts = await Promise.all([
        api(bookingPath, organizer, "POST", slot, key),
        api(bookingPath, member, "POST", slot, key),
      ]);
      assert.deepEqual(attempts.map(({ status }) => status).sort(), [201, 409]);
      const first = attempts[0].status === 201;
      const [booker, observer] = first
        ? [organizer, member]
        : [member, organizer];
      const booking = await attempts[first ? 0 : 1].json();
      assert.deepEqual(
        await result(api(bookingPath, booker, "POST", slot, key), 201),
        booking,
      );
      assert.equal(
        (
          await api(
            bookingPath,
            booker,
            "POST",
            { ...slot, ends_at: "2031-07-01T12:00:00Z" },
            key,
          )
        ).status,
        409,
      );
      assert.equal((await result(api(listing, booker)))[0].id, booking.id);
      assert.deepEqual(await result(api(listing, observer)), [
        {
          id: null,
          starts_at: "2031-07-01T10:00:00.000Z",
          ends_at: "2031-07-01T11:00:00.000Z",
        },
      ]);
      assert.equal((await api(listing, stranger)).status, 403);
      assert.equal(
        (
          await api(
            "workspaces/" +
              stranger.workspace +
              "/calendar/resources/" +
              room.id +
              "/bookings?from=2031-07-01&to=2031-07-02",
            stranger,
          )
        ).status,
        404,
      );
      assert.equal(
        (await api(bookingPath + "/" + booking.id, observer, "DELETE")).status,
        404,
      );
      const revise = (state) =>
        api(resources + "/" + room.id, organizer, "PUT", {
          ...definition,
          ...state,
        });
      assert.equal((await revise({ revision: 1, active: false })).status, 409);
      const adjacent = await result(
        api(
          bookingPath,
          booker,
          "POST",
          {
            starts_at: "2031-07-01T11:00:00Z",
            ends_at: "2031-07-01T12:00:00Z",
          },
          randomUUID(),
        ),
        201,
      );
      for (const id of [booking.id, booking.id, adjacent.id])
        assert.equal(
          (await api(bookingPath + "/" + id, booker, "DELETE")).status,
          204,
        );
      assert.deepEqual(await result(api(listing, observer)), []);
      assert.equal((await revise({ revision: 1, active: false })).status, 200);
      assert.equal(
        (await revise({ revision: 1, active: true, name: "Stale edit" }))
          .status,
        409,
      );
      assert.equal((await api(listing, member)).status, 404);
      assert.equal(
        (await result(api(resources, organizer))).resources[0].revision,
        2,
      );
      assert.equal(
        (await api(bookingPath, member, "POST", slot, randomUUID())).status,
        404,
      );

      const runtime = new pg.Client({ connectionString: cluster.url });
      await runtime.connect();
      try {
        await assert.rejects(
          runtime.query("SELECT * FROM calendar_resource_bookings"),
          { code: "42501" },
        );
      } finally {
        await runtime.end();
      }
      await admin.query(
        "UPDATE workspace_module_delegations SET expires_at=now() WHERE workspace_id=$1 AND user_id=$2 AND module='calendar'",
        [organizer.workspace, organizer.id],
      );
      assert.equal((await make(organizer)).status, 403);
    },
  );
  const initial = {
    kind: "timed",
    title: "Synthetic recurring review",
    description: "",
    project_id: project.id,
    visibility: "project",
    participant_ids: [member.id],
    starts_at: "2027-03-21T08:00:00Z",
    ends_at: "2027-03-21T09:00:00Z",
    time_zone: "Europe/Rome",
    recurrence: { frequency: "weekly", interval: 1, count: 4 },
  };
  const key = randomUUID();
  const [created, replay] = await Promise.all([
    result(api(calendar, organizer, "POST", initial, key), 201),
    result(api(calendar, organizer, "POST", initial, key), 201),
  ]);
  assert.deepEqual(replay, created);
  assert.equal(created.series_id, created.id);
  assert.equal(created.count, 4);
  assert.equal(
    (
      await api(
        calendar,
        organizer,
        "POST",
        { ...initial, recurrence: { frequency: "weekly", count: 3 } },
        key,
      )
    ).status,
    409,
  );
  const visible = (actor = organizer) =>
    result(api(calendar + "?from=2027-03-20&to=2027-04-15", actor)).then(
      (events) => events.filter((event) => event.series_id === created.id),
    );
  const entries = await visible(member);
  assert.equal(entries.length, 4);
  assert.deepEqual(
    entries.map(({ starts_at }) => starts_at),
    [
      "2027-03-21T08:00:00.000Z",
      "2027-03-28T07:00:00.000Z",
      "2027-04-04T07:00:00.000Z",
      "2027-04-11T07:00:00.000Z",
    ],
  );
  assert.deepEqual(
    entries.map(({ series_ordinal }) => series_ordinal),
    [1, 2, 3, 4],
  );
  assert.equal((await api(calendar + "/" + created.id, stranger)).status, 403);
  assert.equal(
    (
      await api(
        calendar + "/" + entries[1].id + "/series-cancellation",
        member,
        "PUT",
        { version: 1 },
      )
    ).status,
    403,
  );
  const changed = await result(
    api(calendar + "/" + entries[1].id, organizer, "PUT", {
      kind: "timed",
      version: 1,
      title: "Synthetic exception",
      description: "",
      starts_at: "2027-03-29T12:00:00Z",
      ends_at: "2027-03-29T13:00:00Z",
      time_zone: "Europe/Rome",
    }),
  );
  assert.equal(changed.version, 2);
  const exception = await result(api(calendar + "/" + entries[1].id, member));
  assert.equal(exception.series_original_day, "2027-03-28");
  assert.equal(exception.series_id, created.id);
  assert.equal(exception.starts_at, "2027-03-29T12:00:00.000Z");
  assert.equal((await visible())[2].starts_at, entries[2].starts_at);
  const stop = calendar + "/" + entries[1].id + "/series-cancellation";
  assert.equal((await api(stop, organizer, "PUT", { version: 1 })).status, 409);
  assert.deepEqual(await result(api(stop, organizer, "PUT", { version: 2 })), {
    cancelled: 3,
  });
  assert.deepEqual(await result(api(stop, organizer, "PUT", { version: 2 })), {
    cancelled: 0,
  });
  assert.deepEqual(
    (await visible()).map(({ cancelled }) => cancelled),
    [false, true, true, true],
  );

  await t.test(
    "CAL-05 · draft conflict checks respect RSVP, visibility and half-open time ranges",
    async () => {
      const conflicts = root + "/calendar/conflicts";
      const draft = {
        kind: "timed",
        starts_at: "2027-03-21T08:30:00Z",
        ends_at: "2027-03-21T08:45:00Z",
        time_zone: "Europe/Rome",
      };
      const check = (actor, body = draft) =>
        result(api(conflicts, actor, "POST", body));
      assert.equal((await api(conflicts, stranger, "POST", draft)).status, 403);
      assert.deepEqual(
        (await check(organizer)).events.map(({ id }) => id),
        [created.id],
      );
      assert.deepEqual(
        (await check(organizer, { ...draft, exclude_event_id: created.id }))
          .events,
        [],
      );
      assert.deepEqual(
        (
          await check(organizer, {
            ...draft,
            starts_at: "2027-03-21T09:00:00Z",
            ends_at: "2027-03-21T10:00:00Z",
          })
        ).events,
        [],
      );
      assert.deepEqual((await check(member)).events, []);
      await result(
        api(calendar + "/" + entries[0].id + "/rsvp", member, "PUT", {
          version: entries[0].version,
          response: "tentative",
        }),
      );
      assert.deepEqual(
        (await check(member)).events.map(({ id }) => id),
        [created.id],
      );
      const privateEvent = await result(
        api(calendar, organizer, "POST", {
          kind: "all_day",
          visibility: "personal",
          title: "Synthetic private conflict",
          event_day: "2027-03-28",
          last_day: "2027-03-29",
        }),
        201,
      );
      const repeat = {
        ...draft,
        recurrence: { frequency: "weekly", count: 2 },
      };
      assert.deepEqual(
        (await check(organizer, repeat)).events.map(({ id }) => id),
        [created.id, privateEvent.id],
      );
      assert.deepEqual(
        (await check(member, repeat)).events.map(({ id }) => id),
        [created.id],
      );
    },
  );

  const monthly = await result(
    api(calendar, organizer, "POST", {
      title: "Synthetic month end",
      visibility: "personal",
      kind: "all_day",
      event_day: "2030-01-31",
      last_day: "2030-02-01",
      recurrence: { frequency: "monthly", count: 2 },
    }),
    201,
  );
  const march = await result(
    api(calendar + "?from=2030-03-01&to=2030-04-02", organizer),
  );
  const next = march.find((event) => event.series_id === monthly.id);
  assert.equal(next.series_ordinal, 2);
  assert.deepEqual(
    [next.event_day, next.last_day],
    ["2030-03-31", "2030-04-01"],
  );

  const springGap = await result(
    api(calendar, organizer, "POST", {
      title: "Synthetic skipped local time",
      visibility: "personal",
      kind: "timed",
      starts_at: "2027-03-27T01:30:00Z",
      ends_at: "2027-03-27T02:00:00Z",
      time_zone: "Europe/Rome",
      recurrence: { frequency: "daily", count: 2 },
    }),
    201,
  );
  const localDays = (
    await result(api(calendar + "?from=2027-03-27&to=2027-03-30", organizer))
  ).filter((event) => event.series_id === springGap.id);
  assert.deepEqual(
    localDays.map(({ series_original_day }) => series_original_day),
    ["2027-03-27", "2027-03-29"],
  );

  const exportPath = root + "/calendar/export.ics";
  const projectExport =
    exportPath +
    "?from=2027-03-20&to=2027-04-15&visibility=project&project=" +
    project.id;
  assert.equal((await api(projectExport, stranger)).status, 403);
  const exportResponse = await api(projectExport, member);
  assert.equal(exportResponse.status, 200);
  assert.match(exportResponse.headers.get("content-type"), /^text\/calendar/);
  assert.match(
    exportResponse.headers.get("content-disposition"),
    /attachment;.*\.ics/,
  );
  const exported = await exportResponse.text();
  assert.equal(exported.match(/BEGIN:VEVENT/g)?.length, 1);
  assert.ok(exported.includes("DTSTART:20270321T080000Z"));
  assert.ok(!exported.includes("Synthetic exception"));
  assert.ok(!exported.includes("Synthetic skipped local time"));

  const unicodeTitle = "Città; " + "è".repeat(62);
  await result(
    api(calendar, organizer, "POST", {
      title: unicodeTitle,
      description: "Test, note\nEND:VEVENT",
      visibility: "personal",
      kind: "all_day",
      event_day: "2030-03-31",
      last_day: "2030-04-01",
    }),
    201,
  );
  const exportPersonal = await api(
    exportPath + "?from=2030-03-01&to=2030-04-02&visibility=personal",
    organizer,
  );
  assert.equal(exportPersonal.status, 200);
  const folded = await exportPersonal.text();
  assert.ok(
    folded.split("\r\n").every((line) => Buffer.byteLength(line) <= 75),
  );
  const unfolded = folded.replace(/\r\n /g, "");
  assert.ok(unfolded.includes("SUMMARY:Città\\; " + "è".repeat(62)));
  assert.ok(unfolded.includes("DESCRIPTION:Test\\, note\\nEND:VEVENT"));
  assert.ok(unfolded.includes("DTEND;VALUE=DATE:20300402"));
  const noPrivateEvents = await api(
    exportPath + "?from=2030-03-01&to=2030-04-02&visibility=personal",
    member,
  );
  assert.equal(noPrivateEvents.status, 200);
  assert.ok(!(await noPrivateEvents.text()).includes("BEGIN:VEVENT"));

  await result(
    api(calendar, organizer, "POST", {
      title: "Synthetic maximum civil date",
      visibility: "personal",
      event_day: "9999-12-30",
      last_day: "9999-12-31",
    }),
    201,
  );
  const maximum = await api(
    exportPath + "?from=9999-12-30&to=9999-12-31&visibility=personal",
    organizer,
  );
  assert.equal(maximum.status, 200);
  assert.match(
    await maximum.text(),
    /DTSTART;VALUE=DATE:99991230\r\nDURATION:P2D/,
  );

  await t.test(
    "CAL-06 · ICS round trip is personal, atomic and idempotent",
    async () => {
      const importPath = root + "/calendar/import.ics";
      const upload = (ics, actor = member) =>
        api(importPath, actor, "POST", { ics });
      assert.equal((await upload(folded, stranger)).status, 403);
      const roundTrips = await Promise.all([
        result(upload(folded), 201),
        result(upload(folded), 201),
      ]);
      assert.deepEqual(roundTrips.map(({ created }) => created).sort(), [0, 2]);
      assert.ok(
        roundTrips.every(({ created, existing }) => created + existing === 2),
      );
      const imported = (
        await result(api(calendar + "?from=2030-03-30&to=2030-04-04", member))
      ).filter(({ title }) => title === unicodeTitle);
      assert.equal(imported.length, 1);
      assert.equal(imported[0].visibility, "personal");
      assert.equal(imported[0].last_day, "2030-04-01");
      assert.equal(imported[0].description, "Test, note\nEND:VEVENT");
      assert.equal(
        (await api(calendar + "/" + imported[0].id, organizer)).status,
        404,
      );
      const timed = [
        "BEGIN:VEVENT",
        "UID:!import-test",
        "SUMMARY:Synthetic ICS import",
        "DTSTART;TZID=Europe/Rome:20270328T100000",
        "DURATION:PT45M",
        "ATTENDEE:mailto:example@example.invalid",
        "END:VEVENT",
        "",
      ].join("\r\n");
      const conflict = folded
        .replace("SUMMARY:Citt", "SUMMARY:Alt")
        .replace("BEGIN:VEVENT", timed + "BEGIN:VEVENT");
      assert.equal((await upload(conflict)).status, 409);
      const file = (event) =>
        "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n" + event + "END:VCALENDAR\r\n";
      assert.equal(
        (
          await upload(
            file(timed.replace("20270328T100000", "20270431T100000")),
          )
        ).status,
        400,
      );
      assert.equal(
        (
          await upload(
            file(timed.replace("DURATION", "RRULE:FREQ=DAILY\r\nDURATION")),
          )
        ).status,
        400,
      );
      const openRule = file(
        [
          "BEGIN:VEVENT",
          "UID:open-weekly-test",
          "SUMMARY:Synthetic open calendar series",
          "DTSTART;TZID=Europe/Rome:20270321T100000",
          "DURATION:PT45M",
          "RRULE:FREQ=WEEKLY",
          "END:VEVENT",
          "",
        ].join("\r\n"),
      );
      const openImport = (from, through, actor = member, ics = openRule) =>
        api(importPath, actor, "POST", { ics, open_series: { from, through } });
      assert.equal((await openImport("2027-03-21", "2028-04-04")).status, 400);
      assert.equal(
        (await openImport("2027-03-21", "2027-04-04", stranger)).status,
        403,
      );
      assert.deepEqual(
        await result(openImport("2027-03-21", "2027-04-04"), 201),
        { created: 3, existing: 0 },
      );
      assert.deepEqual(
        await result(openImport("2027-03-28", "2027-04-11"), 201),
        { created: 1, existing: 2 },
      );
      const openEvents = (
        await result(api(calendar + "?from=2027-03-21&to=2027-04-11", member))
      ).filter(({ title }) => title === "Synthetic open calendar series");
      assert.deepEqual(
        openEvents.map(({ starts_at }) => starts_at),
        [
          "2027-03-21T09:00:00.000Z",
          "2027-03-28T08:00:00.000Z",
          "2027-04-04T08:00:00.000Z",
          "2027-04-11T08:00:00.000Z",
        ],
      );
      assert.ok(
        openEvents.every(
          ({ visibility, series_id }) =>
            visibility === "personal" && !series_id,
        ),
      );
      assert.equal(
        (await api(calendar + "/" + openEvents[0].id, organizer)).status,
        404,
      );
      assert.equal(
        (
          await openImport(
            "2027-03-28",
            "2027-04-11",
            member,
            openRule.replace("PT45M", "PT60M"),
          )
        ).status,
        409,
      );
      assert.deepEqual(await result(upload(file(timed)), 201), {
        created: 1,
        existing: 0,
      });
      const timedEvents = await result(
        api(calendar + "?from=2027-03-28&to=2027-03-28", member),
      );
      const event = timedEvents.find(
        ({ title }) => title === "Synthetic ICS import",
      );
      assert.equal(event.starts_at, "2027-03-28T08:00:00.000Z");
      assert.equal(event.ends_at, "2027-03-28T08:45:00.000Z");
      assert.equal(event.time_zone, "Europe/Rome");
      assert.equal(event.response, null);

      const recurringFile = file(
        [
          "BEGIN:VEVENT",
          "UID:synthetic-recurring",
          "SUMMARY:Synthetic ICS recurring",
          "DTSTART;TZID=Europe/Rome:20270321T100000",
          "DURATION:PT1H",
          "RRULE:FREQ=WEEKLY;COUNT=4",
          "EXDATE;TZID=Europe/Rome:20270404T100000",
          "RDATE;TZID=Europe/Rome:20270418T100000",
          "END:VEVENT",
          "BEGIN:VEVENT",
          "UID:synthetic-recurring",
          "RECURRENCE-ID;TZID=Europe/Rome:20270328T100000",
          "DTSTART:20270329T120000Z",
          "DTEND:20270329T130000Z",
          "SUMMARY:Synthetic ICS moved occurrence",
          "END:VEVENT",
          "BEGIN:VEVENT",
          "UID:synthetic-recurring",
          "RECURRENCE-ID:20270411T080000Z",
          "STATUS:CANCELLED",
          "END:VEVENT",
          "",
        ].join("\r\n"),
      );
      assert.deepEqual(await result(upload(recurringFile), 201), {
        created: 3,
        existing: 0,
      });
      assert.deepEqual(await result(upload(recurringFile), 201), {
        created: 0,
        existing: 3,
      });
      const recurring = (
        await result(api(calendar + "?from=2027-03-20&to=2027-04-20", member))
      ).filter(
        ({ title }) =>
          title.startsWith("Synthetic ICS ") &&
          (title.includes("recurring") || title.includes("moved occurrence")),
      );
      assert.equal(
        new Set(recurring.map(({ series_id }) => series_id)).size,
        1,
      );
      assert.ok(
        recurring.every(
          ({ series_id, series_size }) => series_id && series_size === 3,
        ),
      );
      assert.deepEqual(
        recurring.map(({ starts_at, series_original_day }) => [
          starts_at,
          series_original_day,
        ]),
        [
          ["2027-03-21T09:00:00.000Z", "2027-03-21"],
          ["2027-03-29T12:00:00.000Z", "2027-03-28"],
          ["2027-04-18T08:00:00.000Z", "2027-04-18"],
        ],
      );
      assert.equal(
        (await upload(recurringFile.replace("COUNT=4", "COUNT=101"))).status,
        400,
      );
      assert.equal(
        (await upload(recurringFile.replace("120000Z", "123000Z"))).status,
        409,
      );

      const until = file(
        [
          "BEGIN:VEVENT",
          "UID:synthetic-until",
          "SUMMARY:Synthetic ICS until",
          "DTSTART;VALUE=DATE:20310901",
          "DTEND;VALUE=DATE:20310903",
          "RRULE:FREQ=YEARLY;UNTIL=20330901",
          "END:VEVENT",
          "",
        ].join("\r\n"),
      );
      assert.deepEqual(await result(upload(until), 201), {
        created: 3,
        existing: 0,
      });
      const final = (
        await result(api(calendar + "?from=2033-09-01&to=2033-09-05", member))
      ).find(({ title }) => title === "Synthetic ICS until");
      assert.equal(final.series_ordinal, 3);
      assert.equal(final.last_day, "2033-09-02");

      const withRange = file(
        [
          "BEGIN:VEVENT",
          "UID:synthetic-range",
          "SUMMARY:ICS Range original",
          "DTSTART;TZID=Europe/Rome:20270314T100000",
          "DURATION:PT1H",
          "RRULE:FREQ=WEEKLY;COUNT=5",
          "END:VEVENT",
          "BEGIN:VEVENT",
          "UID:synthetic-range",
          "RECURRENCE-ID;RANGE=THISANDFUTURE;TZID=Europe/Rome:20270321T100000",
          "DTSTART;TZID=Europe/Rome:20270321T120000",
          "DURATION:PT2H",
          "SUMMARY:ICS Range moved",
          "END:VEVENT",
          "BEGIN:VEVENT",
          "UID:synthetic-range",
          "RECURRENCE-ID;TZID=Europe/Rome:20270328T100000",
          "DTSTART;TZID=Europe/Rome:20270328T160000",
          "DURATION:PT30M",
          "SUMMARY:ICS Range single",
          "END:VEVENT",
          "BEGIN:VEVENT",
          "UID:synthetic-range",
          "RECURRENCE-ID;RANGE=THISANDFUTURE;TZID=Europe/Rome:20270411T100000",
          "STATUS:CANCELLED",
          "END:VEVENT",
          "",
        ].join("\r\n"),
      );
      assert.equal(
        (await upload(withRange.replace("THISANDFUTURE", "THISANDPRIOR")))
          .status,
        400,
      );
      assert.deepEqual(await result(upload(withRange), 201), {
        created: 4,
        existing: 0,
      });
      assert.deepEqual(await result(upload(withRange), 201), {
        created: 0,
        existing: 4,
      });
      const rangedEvents = (
        await result(api(calendar + "?from=2027-03-14&to=2027-04-12", member))
      ).filter(({ title }) => title.startsWith("ICS Range"));
      assert.deepEqual(
        rangedEvents.map(
          ({ title, starts_at, ends_at, series_original_day }) => [
            title,
            starts_at,
            ends_at,
            series_original_day,
          ],
        ),
        [
          [
            "ICS Range original",
            "2027-03-14T09:00:00.000Z",
            "2027-03-14T10:00:00.000Z",
            "2027-03-14",
          ],
          [
            "ICS Range moved",
            "2027-03-21T11:00:00.000Z",
            "2027-03-21T13:00:00.000Z",
            "2027-03-21",
          ],
          [
            "ICS Range single",
            "2027-03-28T14:00:00.000Z",
            "2027-03-28T14:30:00.000Z",
            "2027-03-28",
          ],
          [
            "ICS Range moved",
            "2027-04-04T10:00:00.000Z",
            "2027-04-04T12:00:00.000Z",
            "2027-04-04",
          ],
        ],
      );

      const allDayRange = file(
        [
          "BEGIN:VEVENT",
          "UID:synthetic-all-day-range",
          "SUMMARY:ICS All-day range",
          "DTSTART;VALUE=DATE:20310501",
          "RRULE:FREQ=DAILY;COUNT=3",
          "EXDATE;VALUE=DATE:20310502",
          "END:VEVENT",
          "BEGIN:VEVENT",
          "UID:synthetic-all-day-range",
          "RECURRENCE-ID;VALUE=DATE;RANGE=THISANDFUTURE:20310502",
          "DTSTART;VALUE=DATE:20310504",
          "DTEND;VALUE=DATE:20310507",
          "END:VEVENT",
          "",
        ].join("\r\n"),
      );
      assert.deepEqual(await result(upload(allDayRange), 201), {
        created: 2,
        existing: 0,
      });
      const allDayEvents = (
        await result(api(calendar + "?from=2031-05-01&to=2031-05-09", member))
      ).filter(({ title }) => title === "ICS All-day range");
      assert.deepEqual(
        allDayEvents.map(({ event_day, last_day, series_original_day }) => [
          event_day,
          last_day,
          series_original_day,
        ]),
        [
          ["2031-05-01", "2031-05-01", "2031-05-01"],
          ["2031-05-05", "2031-05-07", "2031-05-03"],
        ],
      );
    },
  );

  await t.test(
    "CAL-05 · project managers see only current, opted-in participant availability",
    async () => {
      await admin.query(`
      CREATE ROLE availability_fixture_executor NOLOGIN NOSUPERUSER NOBYPASSRLS;
      GRANT local_owner TO availability_fixture_executor WITH INHERIT TRUE, SET FALSE;
      ALTER FUNCTION check_project_calendar_availability(uuid,uuid,jsonb,uuid[],uuid) OWNER TO availability_fixture_executor;
    `);
      const projectPath = root + "/calendar/projects/" + project.id;
      const overviewPath = root + "/calendar/availability-sharing";
      const draft = {
        kind: "timed",
        starts_at: "2032-05-01T10:00:00Z",
        ends_at: "2032-05-01T11:00:00Z",
        time_zone: "UTC",
      };
      const endpoint = projectPath + "/availability";
      const lookup = (body = draft, actor = organizer) =>
        result(api(endpoint, actor, "POST", body));
      const share = (enabled, actor = member) =>
        api(projectPath + "/availability-sharing", actor, "PUT", { enabled });
      const privateEvent = await result(
        api(calendar, member, "POST", {
          ...draft,
          title: "Synthetic confidential appointment",
          visibility: "personal",
        }),
        201,
      );
      const projectsForMember = await result(api(overviewPath, member));
      assert.equal(
        projectsForMember.find(({ project_id }) => project_id === project.id)
          ?.enabled,
        false,
      );
      const ownStatus = (rows, expected) => {
        assert.equal(rows.length, 1);
        assert.deepEqual(Object.keys(rows[0]).sort(), ["id", "name", "status"]);
        assert.equal(rows[0].id, member.id);
        assert.equal(rows[0].status, expected);
      };
      ownStatus(await lookup(), "not_shared");
      assert.equal((await api(endpoint, member, "POST", draft)).status, 403);
      assert.equal((await api(endpoint, stranger, "POST", draft)).status, 403);
      assert.equal((await share(true, stranger)).status, 403);
      assert.equal(
        (
          await api(endpoint, organizer, "POST", {
            ...draft,
            participant_ids: [stranger.id],
          })
        ).status,
        400,
      );
      assert.deepEqual(await result(share(true)), { enabled: true });
      assert.deepEqual(await result(share(true)), { enabled: true });
      ownStatus(await lookup(), "busy");
      ownStatus(
        await lookup({
          ...draft,
          starts_at: "2032-05-01T11:00:00Z",
          ends_at: "2032-05-01T12:00:00Z",
        }),
        "free",
      );
      ownStatus(
        await lookup({
          ...draft,
          starts_at: "2032-04-30T10:00:00Z",
          ends_at: "2032-04-30T11:00:00Z",
          recurrence: { frequency: "daily", count: 2 },
        }),
        "busy",
      );
      assert.equal(
        (
          await api(endpoint, organizer, "POST", {
            ...draft,
            exclude_event_id: privateEvent.id,
          })
        ).status,
        404,
      );
      ownStatus(
        await lookup({
          kind: "timed",
          starts_at: "2027-03-21T08:30:00Z",
          ends_at: "2027-03-21T08:45:00Z",
          time_zone: "UTC",
          exclude_event_id: created.id,
        }),
        "free",
      );
      assert.deepEqual(await result(share(false)), { enabled: false });
      ownStatus(await lookup(), "not_shared");
      const runtime = new pg.Client({ connectionString: cluster.url });
      await runtime.connect();
      try {
        await assert.rejects(
          runtime.query("SELECT * FROM calendar_project_availability_sharing"),
          { code: "42501" },
        );
        await assert.rejects(
          runtime.query("SELECT calendar_member_is_busy(NULL,NULL,NULL,NULL)"),
          { code: "42501" },
        );
      } finally {
        await runtime.end();
      }
      await result(share(true));
      await admin.query(
        "DELETE FROM project_members WHERE workspace_id=$1 AND project_id=$2 AND user_id=$3",
        [organizer.workspace, project.id, member.id],
      );
      assert.deepEqual(await lookup(), []);
      assert.equal((await share(true)).status, 404);
      await admin.query(
        "INSERT INTO project_members(workspace_id,project_id,user_id) VALUES($1,$2,$3)",
        [organizer.workspace, project.id, member.id],
      );
      ownStatus(await lookup(), "not_shared");
    },
  );

  await t.test(
    "CAL-05 · company availability is separately consented and bound to the current organizer",
    async () => {
      await admin.query(
        "ALTER FUNCTION check_workspace_calendar_availability(uuid,uuid,jsonb,uuid[]) OWNER TO availability_fixture_executor",
      );
      const base = root + "/calendar/workspace";
      const sharing = base + "/availability-sharing";
      const occupied = {
        kind: "timed",
        starts_at: "2034-05-01T10:00:00Z",
        ends_at: "2034-05-01T11:00:00Z",
        time_zone: "UTC",
      };
      const companyFields = {
        ...occupied,
        title: "Synthetic company planning",
        description: "",
        visibility: "workspace",
      };
      const event = await result(
        api(calendar, organizer, "POST", companyFields),
        201,
      );
      await result(
        api(calendar, member, "POST", {
          ...occupied,
          title: "Private synthetic appointment",
          visibility: "personal",
        }),
        201,
      );
      const check = (actor, extra = {}, endpoint = base + "/availability") =>
        api(endpoint, actor, "POST", {
          ...occupied,
          exclude_event_id: event.id,
          ...extra,
        });
      const setConsent = (actor, enabled) =>
        api(sharing, actor, "PUT", { enabled });
      const expectStatus = async (response, expected) => {
        const [row, ...rest] = await result(response);
        assert.deepEqual(rest, []);
        assert.deepEqual(Object.keys(row).sort(), ["id", "name", "status"]);
        assert.equal(row.id, member.id);
        assert.equal(row.status, expected);
      };

      assert.deepEqual(await result(api(sharing, member)), { enabled: false });
      assert.deepEqual(
        await result(check(organizer, { participant_ids: [] })),
        [],
      );
      assert.equal(
        (await check(organizer, { exclude_event_id: undefined })).status,
        400,
      );
      assert.equal(
        (await check(organizer, { participant_ids: [stranger.id] })).status,
        400,
      );
      assert.equal(
        (await check(member, { participant_ids: [member.id] })).status,
        403,
      );
      assert.equal((await check(stranger)).status, 403);
      await expectStatus(
        check(organizer, { participant_ids: [member.id] }),
        "not_shared",
      );
      await result(
        api(calendar + "/" + event.id, organizer, "PUT", {
          ...companyFields,
          version: 1,
          participant_ids: [member.id],
        }),
      );
      await expectStatus(check(organizer), "not_shared");
      assert.deepEqual(await result(setConsent(member, true)), {
        enabled: true,
      });
      assert.deepEqual(await result(setConsent(member, true)), {
        enabled: true,
      });
      await expectStatus(check(organizer), "busy");
      await expectStatus(
        check(organizer, {
          starts_at: "2034-05-01T11:00:00Z",
          ends_at: "2034-05-01T12:00:00Z",
        }),
        "free",
      );
      assert.deepEqual(await result(api(sharing, organizer)), {
        enabled: false,
      });
      const projectPrefs = await result(
        api(root + "/calendar/availability-sharing", member),
      );
      assert.equal(
        projectPrefs.find(({ project_id }) => project_id === project.id)
          ?.enabled,
        false,
      );
      assert.deepEqual(
        await result(
          api(
            "workspaces/" +
              member.workspace +
              "/calendar/workspace/availability-sharing",
            member,
          ),
        ),
        { enabled: false },
      );
      assert.equal(
        (
          await check(
            member,
            {},
            "workspaces/" +
              member.workspace +
              "/calendar/workspace/availability",
          )
        ).status,
        404,
      );
      assert.deepEqual(await result(setConsent(member, false)), {
        enabled: false,
      });
      await expectStatus(check(organizer), "not_shared");
    },
  );
});
