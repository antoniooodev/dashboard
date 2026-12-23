import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import pg from "pg";
import { startLocalDatabase } from "../scripts/local-database.mjs";

test("VAULT-01 and SRS §9.4 · Core reports only the exact global subject's active membership", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "forma-vault-context-"));
  const origin = "http://127.0.0.1:25865";
  const path = "/internal/vault/v1/identity";
  const token = randomBytes(32).toString("hex");
  const browserMode = process.env.TEST_VAULT_CORE_BROWSER === "1";
  const issuer = browserMode
    ? "http://127.0.0.1:55335/realms/forma-vault-preview"
    : "https://id.synthetic.test/realms/forma";
  let cluster, child, vault, owner;
  t.after(async () => {
    for (const process of [vault, child]) {
      if (process?.exitCode === null && process.signalCode === null) {
        const exited = once(process, "exit");
        process.kill();
        await exited;
      }
    }
    await owner?.end();
    await cluster?.stop();
    await rm(directory, { recursive: true, force: true });
  });
  let syntheticUser;
  if (browserMode) {
    const { users } = JSON.parse(
      await readFile("../.local/vault-preview/identities.json", "utf8"),
    );
    syntheticUser = users.find(({ username }) => username === "vault-peer");
    assert.ok(syntheticUser);
  }
  const subject = syntheticUser?.id ?? randomUUID();
  cluster = await startLocalDatabase(directory, 25864);
  const credentials = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const ownerUrl = new URL(cluster.url);
  ownerUrl.username = "local_owner";
  ownerUrl.password = credentials.admin;
  owner = new pg.Client({ connectionString: ownerUrl.href });
  await owner.connect();
  const {
    rows: [{ id }],
  } = await owner.query(
    "INSERT INTO identities(issuer,subject,name) VALUES($1,$2,'Synthetic Vault user') RETURNING id",
    [issuer, subject],
  );
  const {
    rows: [{ id: first }, { id: second }, { id: returning }],
  } = await owner.query(
    "INSERT INTO workspaces(name) VALUES('Synthetic North'),('Synthetic South'),('Synthetic Return') RETURNING id",
  );
  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$3),($2,$3)",
    [first, second, id],
  );
  child = spawn(process.execPath, ["dist/main.js"], {
    env: {
      ...process.env,
      API_PORT: "25865",
      PUBLIC_ORIGIN: origin,
      DATABASE_URL: cluster.url,
      DASHBOARD_LOCAL: "1",
      NODE_ENV: "test",
      VAULT_CORE_BRIDGE_TOKEN: token,
      VAULT_CORE_BRIDGE_ISSUER: issuer,
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  for (let attempt = 0; attempt < 100; attempt++) {
    assert.equal(child.exitCode, null);
    if (
      await fetch(origin + "/internal/health/ready").then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    await wait(50);
  }
  const resolve = (
    body,
    { authorization = "Bearer " + token, headers = {}, endpoint = path } = {},
  ) =>
    fetch(origin + endpoint, {
      method: "POST",
      headers: {
        authorization,
        "content-type": "application/json",
        ...headers,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(3_000),
    });

  const body = { issuer, subject };
  assert.equal((await resolve(body, { authorization: "" })).status, 401);
  assert.equal(
    (await resolve(body, { authorization: "Bearer " + "f".repeat(64) })).status,
    401,
  );
  assert.equal((await resolve(body, { headers: { origin } })).status, 403);
  assert.equal(
    (await resolve(body, { headers: { origin }, endpoint: "/api/v1" + path }))
      .status,
    404,
  );
  assert.equal(
    (await resolve({ ...body, issuer: "https://other.synthetic.test" })).status,
    400,
  );
  assert.equal((await resolve({ ...body, subject: " " })).status, 400);
  assert.equal((await resolve({ ...body, workspaceId: first })).status, 400);
  async function check(status, requested = body) {
    const response = await resolve(requested);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert.deepEqual(await response.json(), { status });
  }
  await check("unknown", { issuer, subject: randomUUID() });
  await check("active-member");
  await owner.query(
    "UPDATE memberships SET active=false WHERE workspace_id=$1 AND user_id=$2",
    [first, id],
  );
  await check("active-member");
  await owner.query("UPDATE workspaces SET active=false WHERE id=$1", [second]);
  await check("no-active-membership");
  await owner.query("UPDATE workspaces SET active=true WHERE id=$1", [second]);
  await check("active-member");
  await owner.query("UPDATE identities SET enabled=false WHERE id=$1", [id]);
  await check("disabled");
  await owner.query("UPDATE identities SET enabled=true WHERE id=$1", [id]);

  const revoke = (workspace) =>
    owner.query(
      "UPDATE memberships SET active=false,revoked_at=now() WHERE workspace_id=$1 AND user_id=$2",
      [workspace, id],
    );
  await revoke(first);
  await check("active-member");

  async function checkDeparture(status) {
    const response = await resolve(body);
    assert.equal(response.status, 200);
    const context = await response.json();
    assert.deepEqual(Object.keys(context).sort(), [
      "last_terminal_departure",
      "status",
    ]);
    assert.equal(context.status, status);
    assert.match(context.last_terminal_departure.id, /^[a-f0-9-]{36}$/);
    assert.ok(
      Number.isFinite(Date.parse(context.last_terminal_departure.occurred_at)),
    );
    return context.last_terminal_departure;
  }
  async function returnToWorkspace() {
    await owner.query(
      "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
      [returning, id],
    );
  }

  if (browserMode) {
    vault = spawn(process.execPath, ["backend/services/vault/preview.mjs"], {
      cwd: "..",
      env: {
        ...process.env,
        VAULT_PREVIEW_REQUIRE_LOGIN: "1",
        VAULT_CORE_ACCESS_URL: origin + path,
        VAULT_CORE_BRIDGE_TOKEN: token,
      },
      stdio: ["ignore", "ignore", "ignore"],
    });
    const vaultOrigin = "http://localhost:55336";
    let ready = false;
    for (let attempt = 0; attempt < 120; attempt++) {
      assert.equal(vault.exitCode, null);
      ready = await fetch(vaultOrigin, {
        signal: AbortSignal.timeout(2_000),
      }).then(
        (response) => response.ok,
        () => false,
      );
      if (ready) break;
      await wait(1_000);
    }
    assert.ok(ready, "Vault preview startup");
    const { chromium } = await import("playwright");
    const browser = await chromium.launch();
    try {
      async function signIn() {
        const context = await browser.newContext({ locale: "en-US" });
        const page = await context.newPage();
        const csrf = await context.request.get(vaultOrigin + "/api/auth/csrf");
        assert.equal(csrf.status(), 200);
        const { csrfToken } = await csrf.json();
        assert.ok(csrfToken);
        const login = await context.request.post(
          vaultOrigin + "/api/auth/signin/forma-vault",
          {
            form: { csrfToken, callbackUrl: vaultOrigin + "/en/dashboard" },
            headers: { origin: vaultOrigin },
            maxRedirects: 0,
          },
        );
        assert.equal(login.status(), 302);
        const location = new URL(login.headers().location, vaultOrigin);
        assert.equal(location.origin, new URL(issuer).origin);
        await page.goto(location.href);
        await page.locator("#username").fill(syntheticUser.username);
        await page.locator("#password").fill(syntheticUser.password);
        await page.locator("#kc-login").click();
        await page.waitForURL(vaultOrigin + "/en/dashboard");
        const cookie = (await context.cookies()).find(({ name }) =>
          name.endsWith("session-token"),
        );
        assert.ok(cookie);
        await context.close();
        return cookie;
      }
      const probe = async (cookie) =>
        (
          await fetch(vaultOrigin + "/api/webauthn/credentials", {
            headers: { cookie: cookie.name + "=" + cookie.value },
            signal: AbortSignal.timeout(10_000),
          })
        ).status;
      const stale = await signIn();
      assert.equal(await probe(stale), 200);
      await revoke(second);
      const departure = await checkDeparture("no-active-membership");
      await returnToWorkspace();
      assert.deepEqual(await checkDeparture("active-member"), departure);
      // The first use after returning still rejects the old session.
      assert.equal(await probe(stale), 401);
      assert.equal(await probe(await signIn()), 200);
    } finally {
      await browser.close();
    }
  } else {
    await owner.query("BEGIN");
    try {
      await revoke(second);
      await check("active-member");
    } finally {
      await owner.query("ROLLBACK");
    }
    await revoke(second);
    const departure = await checkDeparture("no-active-membership");
    await returnToWorkspace();
    assert.deepEqual(await checkDeparture("active-member"), departure);
    const {
      rows: [{ id: parallelId }],
    } = await owner.query(
      "INSERT INTO identities(issuer,subject,name) VALUES($1,$2,'Concurrent offboarding fixture') RETURNING id",
      [issuer, randomUUID()],
    );
    await owner.query(
      "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$3),($2,$3)",
      [first, second, parallelId],
    );
    const parallel = new pg.Client({ connectionString: ownerUrl.href });
    await parallel.connect();
    try {
      const terminate =
        "UPDATE memberships SET active=false,revoked_at=now() WHERE workspace_id=$1 AND user_id=$2";
      await Promise.all([
        owner.query(terminate, [first, parallelId]),
        parallel.query(terminate, [second, parallelId]),
      ]);
    } finally {
      await parallel.end();
    }
    assert.equal(
      (
        await owner.query(
          "SELECT id FROM vault_terminal_departures WHERE identity_id=$1",
          [parallelId],
        )
      ).rowCount,
      1,
    );
    const restricted = new pg.Client({ connectionString: cluster.url });
    await restricted.connect();
    try {
      await assert.rejects(
        restricted.query("SELECT * FROM vault_terminal_departures"),
        { code: "42501" },
      );
    } finally {
      await restricted.end();
    }
  }
});
