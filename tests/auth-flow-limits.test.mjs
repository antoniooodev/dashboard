import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import test from "node:test";
import pg from "pg";
import { startLocalDatabase } from "../scripts/local-database.mjs";

test("AUTH-07 and SEC-01 · trusted-source auth limits are atomic and scoped", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "forma-auth-limit-"));
  const frontOrigin = "https://forma.example.test";
  const key = randomBytes(32);
  const processes = [];
  let database, owner, runtime, provider;
  t.after(async () => {
    for (const child of processes) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    if (provider?.listening) {
      provider.closeAllConnections();
      await new Promise((resolve) => provider.close(resolve));
    }
    await owner?.end();
    await runtime?.end();
    await database?.stop();
    await rm(directory, { recursive: true, force: true });
  });
  const tlsCert = join(directory, "ca.pem");
  const tlsKey = join(directory, "key.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-keyout",
      tlsKey,
      "-out",
      tlsCert,
    ],
    { stdio: "ignore" },
  );
  let issuer;
  // The isolated metadata server makes issuing an actual Forma flow deterministic.
  provider = createServer(
    { cert: await readFile(tlsCert), key: await readFile(tlsKey) },
    (req, res) => {
      if (req.url !== "/.well-known/openid-configuration") {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          issuer,
          authorization_endpoint: issuer + "/protocol/openid-connect/auth",
          token_endpoint: issuer + "/protocol/openid-connect/token",
          jwks_uri: issuer + "/protocol/openid-connect/certs",
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          code_challenge_methods_supported: ["S256"],
        }),
      );
    },
  );
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  issuer = "https://127.0.0.1:" + provider.address().port;

  database = await startLocalDatabase(directory, 55719);
  const credentials = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const ownerUrl = new URL(database.url);
  ownerUrl.username = "local_owner";
  ownerUrl.password = credentials.admin;
  owner = new pg.Client({ connectionString: ownerUrl.href });
  runtime = new pg.Client({ connectionString: database.url });
  await owner.connect();
  await runtime.connect();

  async function launch(port, enabled) {
    const env = {
      ...process.env,
      NODE_ENV: "test",
      DASHBOARD_LOCAL: "0",
      API_PORT: String(port),
      PUBLIC_ORIGIN: frontOrigin,
      OIDC_ISSUER: issuer,
      OIDC_CLIENT_ID: "forma-test",
      OIDC_CLIENT_SECRET: randomBytes(32).toString("hex"),
      DATABASE_URL: database.url,
      OIDC_ACCOUNT_RECOVERY: "keycloak",
      NODE_EXTRA_CA_CERTS: tlsCert,
    };
    delete env.AUTH_TRUSTED_CLIENT_IP_KEY;
    if (enabled) env.AUTH_TRUSTED_CLIENT_IP_KEY = key.toString("hex");
    const child = spawn(process.execPath, ["apps/api/dist/main.js"], {
      env,
      stdio: ["ignore", "ignore", "inherit"],
    });
    processes.push(child);
    const base = "http://127.0.0.1:" + port + "/api/v1/auth/";
    const call = (flow, { source, forwarding, body } = {}) =>
      fetch(base + flow, {
        redirect: "manual",
        method: flow === "invitation" ? "POST" : "GET",
        headers: {
          Origin: frontOrigin,
          ...(source === undefined ? {} : { "X-Forma-Client-IP": source }),
          ...(forwarding ? { "X-Forwarded-For": forwarding } : {}),
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(4000),
      });
    for (let attempt = 0; attempt < 100; attempt++) {
      if ((await call("mode").catch(() => null))?.ok) return call;
      if (child.exitCode !== null) break;
      await wait(50);
    }
    throw new Error("Forma API failed to start for this admission test.");
  }

  const firstSource = "192.0.2.21";
  const secondSource = "2001:db8::a";
  const unconfigured = await launch(55720, false);
  const disabledRequests = await Promise.all(
    Array.from({ length: 31 }, () =>
      unconfigured("login", { source: "invalid", forwarding: firstSource }),
    ),
  );
  assert.ok(disabledRequests.every((response) => response.status === 302));
  assert.equal(
    (await owner.query("SELECT * FROM auth_flow_rate_limits")).rowCount,
    0,
  );

  const one = await launch(55721, true);
  const two = await launch(55722, true);
  assert.equal((await one("login", { forwarding: firstSource })).status, 503);
  assert.equal(
    (await one("login", { source: "192.0.2.21, 192.0.2.22" })).status,
    503,
  );
  assert.equal((await one("login", { source: "fe80::1%en0" })).status, 503);
  assert.equal(
    (await owner.query("SELECT * FROM auth_flow_rate_limits")).rowCount,
    0,
  );

  const replies = await Promise.all(
    Array.from({ length: 32 }, (_, index) => {
      const request = index % 2 ? one : two;
      return request(index % 3 ? "login" : "login?fresh=1", {
        source: index % 2 ? firstSource : "::ffff:c000:215",
        forwarding: "198.51.100." + (index + 1),
      });
    }),
  );
  const admitted = replies.filter((response) => response.status === 302);
  const rejected = replies.filter((response) => response.status === 429);
  assert.equal(admitted.length, 30);
  assert.equal(rejected.length, 2);
  for (const response of rejected) {
    const seconds = Number(response.headers.get("retry-after"));
    assert.ok(Number.isInteger(seconds) && seconds >= 1 && seconds <= 60);
    assert.equal(response.headers.get("set-cookie"), null);
    assert.equal(response.headers.get("location"), null);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
  }
  assert.equal((await one("login", { source: secondSource })).status, 302);

  for (let index = 0; index < 10; index++) {
    const response = await one("recovery", { source: firstSource });
    assert.equal(response.status, 302);
    assert.equal(
      new URL(response.headers.get("location")).pathname,
      "/protocol/openid-connect/forgot-credentials",
    );
  }
  assert.equal((await two("recovery", { source: firstSource })).status, 429);
  const record = (
    await owner.query(
      "INSERT INTO identities(issuer, subject, name) VALUES ($1,'issuer-fixture','Fixture') RETURNING id",
      [issuer],
    )
  ).rows[0];
  const workspace = (
    await owner.query(
      "INSERT INTO workspaces(name) VALUES ('Invitation fixture') RETURNING id",
    )
  ).rows[0].id;
  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES ($1,$2)",
    [workspace, record.id],
  );
  await owner.query(
    "INSERT INTO workspace_invitation_managers(workspace_id,user_id) VALUES ($1,$2)",
    [workspace, record.id],
  );
  const invitation = randomBytes(32).toString("hex");
  await owner.query(
    "INSERT INTO workspace_invitations(workspace_id,issuer_id,recipient_email,token_digest) VALUES ($1,$2,'synthetic@example.test',$3)",
    [
      workspace,
      record.id,
      createHash("sha256").update(invitation).digest("hex"),
    ],
  );
  assert.equal(
    (
      await one("invitation", {
        source: firstSource,
        body: { token: invitation },
      })
    ).status,
    201,
  );
  for (let index = 0; index < 11; index++) {
    const response = await one("invitation", {
      source: firstSource,
      body: { token: "invalid" },
    });
    assert.equal(response.status, 400);
  }
  assert.equal(
    (
      await two("invitation", {
        source: firstSource,
        body: { token: invitation },
      })
    ).status,
    429,
  );
  assert.equal(
    (
      await two("invitation", {
        source: "2001:0db8::000a",
        body: { token: invitation },
      })
    ).status,
    201,
  );

  const digestFor = (flow, addr) =>
    createHmac("sha256", key)
      .update("forma-auth-flow-source-v1\0" + flow + "\0" + addr)
      .digest("hex");
  const counters = (
    await owner.query(
      "SELECT flow,source_digest,attempts FROM auth_flow_rate_limits",
    )
  ).rows;
  assert.deepEqual(
    counters
      .filter(
        ({ source_digest, flow }) =>
          source_digest === digestFor(flow, firstSource),
      )
      .map(({ flow, attempts }) => [flow, attempts])
      .sort(),
    [
      ["invitation", 12],
      ["login", 30],
      ["recovery", 10],
    ],
  );
  await assert.rejects(runtime.query("SELECT * FROM auth_flow_rate_limits"), {
    code: "42501",
  });
  await assert.rejects(
    runtime.query("SELECT consume_auth_flow_limit('login',$1)", [firstSource]),
    { code: "22023" },
  );

  await owner.query(
    "UPDATE auth_flow_rate_limits SET expires_at=now()-interval '1 minute' WHERE flow='login' AND source_digest=$1",
    [digestFor("login", firstSource)],
  );
  await owner.query(`INSERT INTO auth_flow_rate_limits(flow,source_digest,expires_at,attempts)
    SELECT 'login',lpad(to_hex(n),64,'0'),now()-interval '1 minute',1 FROM generate_series(1,40) n`);
  const expiredCount = async () =>
    (
      await owner.query(
        "SELECT count(*)::int AS n FROM auth_flow_rate_limits WHERE expires_at<=now()",
      )
    ).rows[0].n;
  assert.equal((await two("login", { source: firstSource })).status, 302);
  assert.equal(await expiredCount(), 8);
  assert.equal((await one("login", { source: firstSource })).status, 302);
  assert.equal(await expiredCount(), 0);
});
