import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";
import { Temporal } from "@js-temporal/polyfill";
import pg from "pg";
import { startLocalDatabase } from "../scripts/local-database.mjs";

test("CAL-06 · consented provider snapshots are session-bound, private, replaceable and revocable", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "forma-calendar-sync-"));
  const origin = "http://127.0.0.1:24980";
  const day = new Date().toISOString().slice(0, 10);
  const next = new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10);
  const following = new Date(Date.parse(day) + 2 * 86400000)
    .toISOString()
    .slice(0, 10);
  const graphMidnight = (date) =>
    Temporal.PlainDate.from(date)
      .toZonedDateTime("Europe/Paris")
      .toInstant()
      .toString()
      .slice(0, -1);
  const secret = "synthetic-calendar-client-secret";
  const accessToken = "synthetic-provider-only-access-token";
  const authors = new Map();
  const failures = [];
  let googleTitle = "Google instance";
  let graphCursor;
  let googleCursor = true;
  let onGooglePage;
  let eventRequests = 0;
  const fixture = createServer(async (req, res) => {
    function json(body) {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(body));
    }
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      if (url.pathname.endsWith("/authorize")) {
        const code = randomUUID();
        const name = url.pathname.split("/")[1];
        assert.equal(url.searchParams.get("client_id"), "synthetic-" + name);
        assert.equal(url.searchParams.get("code_challenge_method"), "S256");
        assert.equal(url.searchParams.get("prompt"), "select_account");
        assert.equal(
          url.searchParams.get("scope"),
          name === "google"
            ? "https://www.googleapis.com/auth/calendar.events.owned.readonly"
            : "https://graph.microsoft.com/Calendars.ReadBasic",
        );
        const callback = new URL(url.searchParams.get("redirect_uri"));
        assert.equal(
          callback.href,
          origin + `/api/v1/calendar/providers/${name}/callback`,
        );
        authors.set(code, {
          name,
          callback: callback.href,
          challenge: url.searchParams.get("code_challenge"),
        });
        callback.searchParams.set("state", url.searchParams.get("state"));
        callback.searchParams.set("code", code);
        res.writeHead(302, { Location: callback.href }).end();
      } else if (url.pathname.endsWith("/token")) {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = new URLSearchParams(Buffer.concat(chunks).toString());
        const code = body.get("code");
        const issued = authors.get(code);
        assert.ok(issued);
        authors.delete(code);
        assert.equal(req.method, "POST");
        assert.equal(url.pathname, `/${issued.name}/token`);
        assert.equal(body.get("redirect_uri"), issued.callback);
        assert.equal(body.get("client_secret"), secret);
        assert.equal(
          createHash("sha256")
            .update(body.get("code_verifier"))
            .digest("base64url"),
          issued.challenge,
        );
        json({
          access_token: accessToken,
          refresh_token: "synthetic-unused-refresh-token",
        });
      } else {
        assert.equal(req.headers.authorization, "Bearer " + accessToken);
        eventRequests++;
        if (url.pathname === "/calendar/v3/calendars/primary/events") {
          assert.equal(url.searchParams.get("singleEvents"), "true");
          assert.ok(
            Date.parse(url.searchParams.get("timeMin")) <
              Date.parse(url.searchParams.get("timeMax")),
          );
          await onGooglePage?.();
          const item = {
            id: "google-occurrence",
            summary: googleTitle,
            description: "Synthetic provider body that must stay outside Forma",
            start: { date: day },
            end: { date: following },
          };
          if (url.searchParams.get("pageToken")) {
            assert.equal(url.searchParams.get("pageToken"), "synthetic-next");
            json({
              timeZone: "Europe/Rome",
              items: [item, { id: "cancelled", status: "cancelled" }],
            });
          } else
            json({
              items: [item],
              timeZone: "Europe/Rome",
              ...(googleCursor && { nextPageToken: "synthetic-next" }),
            });
        } else {
          assert.equal(url.pathname, "/v1.0/me/calendarView");
          assert.match(req.headers.prefer, /ImmutableId/);
          assert.ok(url.searchParams.has("startDateTime"));
          json({
            value: [
              {
                id: "graph-instance",
                subject: "Outlook instance",
                isAllDay: true,
                originalStartTimeZone: "Romance Standard Time",
                start: { dateTime: graphMidnight(next), timeZone: "UTC" },
                end: { dateTime: graphMidnight(following), timeZone: "UTC" },
              },
            ],
            ...(graphCursor && { "@odata.nextLink": graphCursor }),
          });
        }
      }
    } catch (reason) {
      failures.push(reason);
      res.writeHead(500).end();
    }
  });
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  let cluster, child, admin;
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, "exit");
      child.kill();
      await stopped;
    }
    await new Promise((resolve) => fixture.close(resolve));
    await admin?.end();
    await cluster?.stop();
    await rm(directory, { recursive: true, force: true });
  });
  cluster = await startLocalDatabase(directory, 24979);
  child = spawn(process.execPath, ["apps/api/dist/main.js"], {
    env: {
      ...process.env,
      NODE_ENV: "test",
      DASHBOARD_LOCAL: "1",
      PUBLIC_ORIGIN: origin,
      API_PORT: "24980",
      DATABASE_URL: cluster.url,
      CALENDAR_GOOGLE_CLIENT_ID: "synthetic-google",
      CALENDAR_GOOGLE_CLIENT_SECRET: secret,
      CALENDAR_MICROSOFT_CLIENT_ID: "synthetic-microsoft",
      CALENDAR_MICROSOFT_CLIENT_SECRET: secret,
      CALENDAR_PROVIDER_TEST_ORIGIN:
        "http://127.0.0.1:" + fixture.address().port,
    },
    stdio: ["ignore", "ignore", "inherit"],
  });

  const api = (path, cookie, method = "GET") =>
    fetch(origin + "/api/v1/" + path, {
      method,
      redirect: "manual",
      headers: { Origin: origin, cookie: cookie ?? "" },
    });
  for (let attempt = 0; attempt < 75; attempt++) {
    if (
      await api("auth/mode").then(
        (response) => response.ok,
        () => false,
      )
    )
      break;
    assert.equal(child.exitCode, null);
    await wait(60);
  }
  async function signIn() {
    const response = await api("auth/local", null, "POST");
    assert.equal(response.status, 201);
    const cookie = response.headers.get("set-cookie").split(";")[0];
    return { cookie, ...(await (await api("me", cookie)).json()) };
  }
  const owner = await signIn();
  const colleague = await signIn();
  const [first, second] = owner.workspaces;
  const keys = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  admin = new pg.Client({
    host: "127.0.0.1",
    port: 24979,
    database: "postgres",
    user: "local_owner",
    password: keys.admin,
  });
  await admin.connect();
  await admin.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [first.id, colleague.account_id],
  );

  const providers = `workspaces/${first.id}/calendar/providers`;
  const eventPath = (w) =>
    `workspaces/${w}/calendar/events?from=${day}&to=${following}`;
  async function external(w = first.id, actor = owner) {
    const page = await api(eventPath(w), actor.cookie);
    assert.equal(page.status, 200);
    return (await page.json()).filter((event) => event.external_provider);
  }
  async function consent(provider) {
    const started = await api(
      `${providers}/${provider}/sync`,
      owner.cookie,
      "POST",
    );
    assert.equal(started.status, 200);
    const auth = await fetch((await started.json()).authorization_url, {
      redirect: "manual",
    });
    assert.equal(auth.status, 302);
    return auth.headers.get("location").slice((origin + "/api/v1/").length);
  }
  function outcome(response, expected) {
    assert.equal(response.status, 303);
    const location = new URL(response.headers.get("location"), origin);
    assert.equal(location.pathname, "/");
    assert.equal(location.searchParams.get("calendar_sync"), expected);
    assert.equal(location.searchParams.get("w"), first.id);
    assert.ok(!location.searchParams.has("code"));
  }
  assert.deepEqual(await external(), []);
  const expired = await consent("google");
  await admin.query(
    "UPDATE calendar_provider_sources SET flow_expires_at=now()-interval '1 second' WHERE workspace_id=$1 AND provider='google'",
    [first.id],
  );
  assert.equal((await api(expired, owner.cookie)).status, 400);
  const obsolete = await consent("google");
  const approved = await consent("google");
  assert.equal((await api(obsolete, owner.cookie)).status, 400);
  assert.equal((await api(approved, colleague.cookie)).status, 400);
  assert.equal(
    (
      await api(
        approved.replace("providers/google/", "providers/microsoft/"),
        owner.cookie,
      )
    ).status,
    400,
  );
  assert.equal(eventRequests, 0);
  outcome(await api(approved, owner.cookie), "success");
  assert.equal((await api(approved, owner.cookie)).status, 400);
  assert.equal(eventRequests, 2);
  const [firstEvent] = await external();
  assert.equal(firstEvent.title, "Google instance");
  assert.equal(firstEvent.last_day, next);
  assert.equal(firstEvent.time_zone, "Europe/Rome");
  assert.equal(firstEvent.can_edit, false);
  assert.equal(firstEvent.visibility, "personal");
  assert.equal(firstEvent.description, "");
  assert.deepEqual(await external(first.id, colleague), []);
  assert.deepEqual(await external(second.id), []);
  assert.equal(
    (
      await api(
        `workspaces/${first.id}/calendar/events/` + firstEvent.id,
        owner.cookie,
      )
    ).status,
    404,
  );
  const exported = await api(
    `workspaces/${first.id}/calendar/export.ics?from=${day}&to=${following}`,
    owner.cookie,
  );
  assert.equal(exported.status, 200);
  assert.doesNotMatch(await exported.text(), /Google instance/);

  googleTitle = "Google updated";
  googleCursor = false;
  outcome(await api(await consent("google"), owner.cookie), "success");
  assert.deepEqual(
    (await external()).map(({ id, title }) => [id, title]),
    [[firstEvent.id, "Google updated"]],
  );
  outcome(await api(await consent("microsoft"), owner.cookie), "success");
  const graph = (await external()).find(
    ({ external_provider }) => external_provider === "microsoft",
  );
  assert.equal(graph.event_day, next);
  assert.equal(graph.last_day, next);
  assert.match(graph.time_zone, /^Europe\//);

  graphCursor = "http://127.0.0.1:9/stolen";
  outcome(await api(await consent("microsoft"), owner.cookie), "failed");
  assert.deepEqual(
    (await external()).find(({ id }) => id === graph.id),
    graph,
  );
  const cancelled = new URL(await consent("google"), origin + "/api/v1/");
  cancelled.searchParams.delete("code");
  cancelled.searchParams.set("error", "access_denied");
  outcome(
    await api(
      cancelled.pathname.slice("/api/v1/".length) + cancelled.search,
      owner.cookie,
    ),
    "cancelled",
  );
  assert.equal((await external()).length, 2);

  let fetched;
  let finish;
  const blocking = new Promise((resolve) => {
    finish = resolve;
  });
  const fetching = new Promise((resolve) => {
    fetched = resolve;
  });
  onGooglePage = async () => {
    fetched();
    await blocking;
  };
  const pending = api(await consent("google"), owner.cookie);
  await Promise.race([
    fetching,
    pending.then(() => assert.fail("Callback ended before provider read")),
  ]);
  try {
    assert.equal(
      (await api(providers + "/google", owner.cookie, "DELETE")).status,
      204,
    );
  } finally {
    finish();
  }
  outcome(await pending, "failed");
  assert.deepEqual(
    (await external()).map(({ external_provider }) => external_provider),
    ["microsoft"],
  );
  assert.equal(
    (await api(providers + "/microsoft", colleague.cookie, "DELETE")).status,
    204,
  );
  assert.equal((await external()).length, 1);
  assert.equal(
    (await api(providers + "/microsoft", owner.cookie, "DELETE")).status,
    204,
  );
  assert.deepEqual(await external(), []);
  assert.deepEqual(failures, []);
});
