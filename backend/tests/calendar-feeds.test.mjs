import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { startService } from "./helpers/local-service.mjs";

const compact = (date) => date.toISOString().replace(/[-:]|\.\d{3}/g, "");
const dayFrom = (offset) => {
  const date = new Date();
  date.setUTCHours(9, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() + offset);
  return date;
};
const calendarFile = (...events) =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Synthetic//EN",
    ...events.flatMap((lines) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"]),
    "END:VCALENDAR",
    "",
  ].join("\r\n");

test("CAL-08/09 · calendars of other services refresh by themselves and the private address follows its owner", async (t) => {
  const port = 25930;
  const outside = `http://127.0.0.1:${port + 4}`;
  let content,
    requests = 0;
  const server = createServer((request, response) => {
    requests++;
    if (request.url === "/moved.ics")
      return response.writeHead(302, { Location: "/feed.ics" }).end();
    if (request.url === "/away.ics")
      return response
        .writeHead(302, { Location: "http://127.0.0.1:1/feed.ics" })
        .end();
    if (request.url === "/page")
      return response.writeHead(200).end("<html>Sign in</html>");
    if (request.url !== "/feed.ics") return response.writeHead(404).end();
    const etag = `"${content.length}"`;
    if (request.headers["if-none-match"] === etag)
      return response.writeHead(304).end();
    response.writeHead(200, { ETag: etag }).end(content);
  });
  server.listen(port + 4, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const { owner, origin, api, person, workspace } = await startService(
    t,
    "feeds",
    port,
    { CALENDAR_FEED_TEST_ORIGIN: outside },
  );
  const w = await workspace(["projects", "calendar"]);
  const anna = await person(w, "Anna");
  const bruno = await person(w, "Bruno");
  const feeds = `workspaces/${w}/calendar/feeds`;
  const day = (offset) => dayFrom(offset).toISOString().slice(0, 10);
  const events = async (actor) =>
    (
      await api(
        actor,
        "GET",
        `workspaces/${w}/calendar/events?from=${day(0)}&to=${day(14)}`,
      )
    ).body.map(({ title, event_day, last_day }) => [
      title,
      event_day,
      last_day,
    ]);

  content = calendarFile(
    [
      "UID:one",
      "SUMMARY:Dentist",
      "DTSTART:" + compact(dayFrom(1)),
      "DTEND:" + compact(dayFrom(1)).replace("T09", "T10"),
    ],
    [
      "UID:two",
      "SUMMARY:Course",
      "RRULE:FREQ=WEEKLY",
      "EXDATE:" + compact(dayFrom(9)),
      "DTSTART:" + compact(dayFrom(-5)),
      "DURATION:PT1H",
    ],
    [
      "UID:three",
      "SUMMARY:Holiday",
      "DTSTART;VALUE=DATE:" + compact(dayFrom(3)).slice(0, 8),
      "DTEND;VALUE=DATE:" + compact(dayFrom(6)).slice(0, 8),
    ],
    ["UID:broken", "SUMMARY:No start"],
    [
      "UID:gone",
      "SUMMARY:Called off",
      "STATUS:CANCELLED",
      "DTSTART:" + compact(dayFrom(2)),
      "DURATION:PT1H",
    ],
  );
  const add = (address, id = randomUUID()) =>
    api(anna, "PUT", `${feeds}/${id}`, {
      provider: "google",
      name: "Private",
      address,
    });
  // Only addresses of public services, never this computer or its network.
  for (const address of [
    "http://calendar.example.com/feed.ics",
    "https://127.0.0.1/feed.ics",
    "https://localhost/feed.ics",
    "https://[::1]/feed.ics",
    "https://10.0.0.1/feed.ics",
    "https://calendar.example.com:8443/feed.ics",
    "https://user:secret@calendar.example.com/feed.ics",
    "file:///etc/passwd",
    outside + "/away.ics",
  ]) {
    const { status, body } = await add(address);
    assert.deepEqual([status, body.failure], [400, "address"], address);
  }
  assert.equal((await add(outside + "/none.ics")).body.failure, "refused");
  assert.equal((await add(outside + "/page")).body.failure, "content");

  const id = randomUUID();
  const { body: added, status } = await add(outside + "/moved.ics", id);
  assert.equal(status, 200);
  assert.ok(!JSON.stringify(added).includes("moved.ics"));
  const { rows } = await owner.query("SELECT address FROM calendar_feeds");
  assert.ok(!rows[0].address.toString("latin1").includes("moved.ics"));
  const expected = [
    ["Dentist", day(1), day(1)],
    ["Course", day(2), day(2)],
    ["Holiday", day(3), day(5)],
  ];
  assert.deepEqual(await events(anna), expected);
  assert.deepEqual(await events(bruno), []);

  // An open dashboard asks often, and only calendars that are not fresh are read.
  const refresh = (body = {}) => api(anna, "POST", feeds + "/refresh", body);
  const before = requests;
  assert.deepEqual((await refresh()).body, { changed: false });
  assert.equal(requests, before);
  const age = () =>
    owner.query(
      "UPDATE calendar_feeds SET checked_at=now()-interval '11 minutes'",
    );
  await age();
  assert.deepEqual((await refresh()).body, { changed: false });
  assert.equal(requests, before + 2);
  content = calendarFile([
    "UID:one",
    "SUMMARY:Dentist, moved",
    "DTSTART:" + compact(dayFrom(4)),
    "DURATION:PT1H",
  ]);
  await age();
  assert.deepEqual((await refresh()).body, { changed: true });
  assert.deepEqual(await events(anna), [["Dentist, moved", day(4), day(4)]]);
  // A service that does not answer leaves the last events and says so.
  server.close();
  server.closeAllConnections();
  await age();
  assert.deepEqual((await refresh()).body, { changed: true });
  assert.equal(
    (await api(anna, "GET", feeds)).body.feeds[0].failure,
    "network",
  );
  assert.equal((await events(anna)).length, 1);

  // The other direction: one private address for each person.
  await owner.query(
    `INSERT INTO calendar_events(workspace_id,id,organizer_id,title,description,starts_at,ends_at,time_zone,personal)
     VALUES($1,gen_random_uuid(),$2,'Budget review','',$3,$3::timestamptz+interval '1 hour','UTC',true)`,
    [w, anna.id, dayFrom(1).toISOString()],
  );
  const subscribe = async () =>
    (await api(anna, "PUT", feeds + "/subscription/address")).body.address;
  const old = await subscribe();
  const address = await subscribe();
  const read = async (url) => {
    const response = await fetch(url);
    return [response.status, await response.text()];
  };
  assert.ok(address.startsWith(origin));
  assert.equal((await read(old))[0], 404);
  const [found, text] = await read(address);
  assert.equal(found, 200);
  assert.match(text, /SUMMARY:Budget review/);
  assert.doesNotMatch(text, /Dentist/);
  await owner.query(
    "UPDATE memberships SET active=false WHERE workspace_id=$1 AND user_id=$2",
    [w, anna.id],
  );
  assert.equal((await read(address))[0], 404);
});
