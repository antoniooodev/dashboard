// Run a disposable Keycloak and core API with an explicitly trusted local TLS certificate.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, writeFile, mkdir, cp, rm } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import pg from "pg";
import { Secret, TOTP } from "otpauth";
import { startLocalDatabase } from "../scripts/local-database.mjs";

if (!process.env.KEYCLOAK_HOME)
  throw new Error("Set KEYCLOAK_HOME to an unpacked Keycloak distribution.");
const root = await mkdtemp(join(tmpdir(), "dashboard-oidc-"));
const issuer = "https://localhost:54443/realms/dashboard-test",
  origin = "https://127.0.0.1:54444";
const callback = origin + "/api/v1/auth/callback",
  subject = randomUUID();
const username = "synthetic-user",
  password = randomBytes(26).toString("hex"),
  clientSecret = randomBytes(32).toString("hex");
const otp = new TOTP({ secret: new Secret({ size: 20 }) });
const children = [];
let cluster, gateway, db;
const cookieJar = new Map();
let ca;
function visit(url, body) {
  const address = new URL(url);
  assert.ok([new URL(issuer).origin, origin].includes(address.origin));
  const cookies = cookieJar.get(address.origin) || new Map();
  cookieJar.set(address.origin, cookies);
  return new Promise((resolve, reject) => {
    const req = https.request(
      address,
      {
        ca,
        method: body ? "POST" : "GET",
        headers: {
          cookie: [...cookies]
            .map(([name, value]) => name + "=" + value)
            .join("; "),
          ...(body
            ? {
                "Content-Type": "application/x-www-form-urlencoded",
                Origin: address.origin,
              }
            : {}),
        },
      },
      (res) => {
        for (const header of res.headers["set-cookie"] || []) {
          const pair = header.split(";")[0],
            index = pair.indexOf("=");
          cookies.set(pair.slice(0, index), pair.slice(index + 1));
        }
        let html = "";
        res.setEncoding("utf8");
        res.on("data", (part) => (html += part));
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            html,
            location: res.headers.location,
            cookies: res.headers["set-cookie"] || [],
          }),
        );
      },
    );
    req.setTimeout(8000, () =>
      req.destroy(new Error("Local HTTPS request timed out")),
    );
    req.on("error", reject);
    req.end(body);
  });
}
function launch(bin, args, env) {
  const child = spawn(bin, args, {
    env: { ...process.env, ...env },
    stdio: "ignore",
  });
  children.push(child);
  return child;
}
async function ready(child, url) {
  for (let i = 0; i < 180; i++) {
    if (child.exitCode !== null)
      throw new Error(
        "Test service exited before readiness: " + child.exitCode,
      );
    if (
      await visit(url).then(
        (r) => r.status === 200,
        () => false,
      )
    )
      return;
    await wait(500);
  }
  throw new Error("Local service readiness timed out");
}
async function authenticate(withSecondFactor, fresh = false) {
  cookieJar.delete(new URL(issuer).origin);
  const start = await visit(
    origin + "/api/v1/auth/login" + (fresh ? "?fresh=1" : ""),
  );
  assert.equal(start.status, 302);
  const authorization = new URL(start.location);
  assert.equal(authorization.searchParams.get("code_challenge_method"), "S256");
  assert.ok(authorization.searchParams.get("nonce"));
  if (fresh) {
    assert.equal(authorization.searchParams.get("max_age"), "0");
    assert.equal(authorization.searchParams.get("prompt"), "login");
  }
  const form = await visit(authorization.href);
  assert.equal(form.status, 200);
  const action = form.html
    .match(/<form\b[^>]*\bid="kc-form-login"[^>]*>/)?.[0]
    .match(/action="([^"]+)"/)?.[1];
  assert.ok(action, "Keycloak must present a login form");
  let verified = await visit(
    action.replaceAll("&amp;", "&"),
    new URLSearchParams({
      username: withSecondFactor ? username : "unprovisioned",
      password,
    }).toString(),
  );
  if (withSecondFactor) {
    assert.equal(verified.status, 200);
    const otpForm = (html) =>
      html
        .match(/<form\b[^>]*\bid="kc-otp-login-form"[^>]*>/)?.[0]
        .match(/action="([^"]+)"/)?.[1]
        ?.replaceAll("&amp;", "&");
    const action = otpForm(verified.html);
    assert.ok(action, "Keycloak must challenge for the second factor");
    const invalid = await visit(
      action,
      new URLSearchParams({ otp: "invalid" }).toString(),
    );
    assert.equal(invalid.status, 200);
    const retry = otpForm(invalid.html);
    assert.ok(retry, "Invalid code must not create a session");
    verified = await visit(
      retry,
      new URLSearchParams({ otp: otp.generate() }).toString(),
    );
  }
  assert.ok(
    [302, 303].includes(verified.status),
    "Keycloak must redirect after authentication",
  );
  assert.ok(verified.location.startsWith(callback + "?"));
  return { result: await visit(verified.location), url: verified.location };
}
try {
  const kc = join(root, "keycloak"),
    crt = join(root, "test.crt"),
    key = join(root, "test.key");
  await cp(process.env.KEYCLOAK_HOME, kc, { recursive: true });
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
      "/CN=localhost",
      "-addext",
      "subjectAltName=DNS:localhost,IP:127.0.0.1",
      "-keyout",
      key,
      "-out",
      crt,
    ],
    { stdio: "ignore" },
  );
  ca = await readFile(crt);
  const imports = join(kc, "data", "import");
  await mkdir(imports, { recursive: true });
  await writeFile(
    join(imports, "dashboard-test-realm.json"),
    JSON.stringify({
      realm: "dashboard-test",
      enabled: true,
      registrationAllowed: false,
      users: [
        {
          username: "unprovisioned",
          firstName: "Other",
          lastName: "Fixture",
          email: "other@example.invalid",
          emailVerified: true,
          enabled: true,
          credentials: [
            { type: "password", value: password, temporary: false },
          ],
        },
        {
          id: subject,
          username,
          firstName: "Synthetic",
          lastName: "User",
          email: "user@example.invalid",
          emailVerified: true,
          enabled: true,
          credentials: [
            {
              type: "otp",
              userLabel: "Synthetic authenticator",
              secretData: JSON.stringify({ value: otp.secret.base32 }),
              credentialData: JSON.stringify({
                subType: "totp",
                digits: 6,
                period: 30,
                algorithm: "HmacSHA1",
                secretEncoding: "BASE32",
              }),
            },
            { type: "password", value: password, temporary: false },
          ],
        },
      ],
      clients: [
        {
          clientId: "dashboard",
          secret: clientSecret,
          publicClient: false,
          standardFlowEnabled: true,
          directAccessGrantsEnabled: false,
          redirectUris: [callback],
          attributes: { "pkce.code.challenge.method": "S256" },
        },
      ],
    }),
    { mode: 0o600 },
  );
  const provider = launch(
    join(kc, "bin", "kc.sh"),
    [
      "start-dev",
      "--db=dev-mem",
      "--http-enabled=false",
      "--http-host=127.0.0.1",
      "--https-port=54443",
      "--hostname=https://localhost:54443",
      "--https-certificate-file=" + crt,
      "--https-certificate-key-file=" + key,
      "--import-realm",
    ],
    {},
  );
  await ready(provider, issuer + "/.well-known/openid-configuration");
  cluster = await startLocalDatabase(join(root, "db"), 54445);
  db = new pg.Client({ connectionString: cluster.url });
  await db.connect();
  const api = launch(process.execPath, ["apps/api/dist/main.js"], {
    NODE_ENV: "test",
    DASHBOARD_LOCAL: "0",
    PUBLIC_ORIGIN: origin,
    API_PORT: "54446",
    DATABASE_URL: cluster.url,
    OIDC_ISSUER: issuer,
    OIDC_CLIENT_ID: "dashboard",
    OIDC_CLIENT_SECRET: clientSecret,
    NODE_EXTRA_CA_CERTS: crt,
  });
  gateway = https.createServer(
    { key: await readFile(key), cert: ca },
    (req, res) => {
      const upstream = http.request(
        {
          hostname: "127.0.0.1",
          port: 54446,
          path: req.url,
          method: req.method,
          headers: req.headers,
        },
        (r) => {
          res.writeHead(r.statusCode, r.headers);
          r.pipe(res);
        },
      );
      upstream.on("error", () => {
        res.writeHead(503);
        res.end();
      });
      req.pipe(upstream);
    },
  );
  await new Promise((resolve, reject) =>
    gateway.once("error", reject).listen(54444, "127.0.0.1", resolve),
  );
  await ready(api, origin + "/api/v1/auth/mode");
  assert.equal(
    JSON.parse((await visit(origin + "/api/v1/auth/mode")).html).local,
    false,
  );
  assert.equal(
    (await visit(origin + "/api/v1/auth/local/confirm", "confirm=1")).status,
    404,
  );
  assert.equal((await authenticate()).result.status, 403);
  await db.query(
    "INSERT INTO identities(issuer,subject,name) VALUES($1,$2,'Synthetic user')",
    [issuer, subject],
  );
  const login = await authenticate(true, true);
  assert.equal(login.result.status, 302);
  const session = login.result.cookies.find((c) =>
    c.startsWith("forma_session="),
  );
  assert.ok(
    session && session.includes("Secure") && session.includes("HttpOnly"),
  );
  assert.equal(
    (
      await db.query(
        "SELECT count(*)::int AS n FROM sessions WHERE authenticated_at BETWEEN now()-interval '10 minutes' AND now()",
      )
    ).rows[0].n,
    1,
  );
  const me = await visit(origin + "/api/v1/me");
  assert.equal(me.status, 200);
  assert.deepEqual(JSON.parse(me.html), {
    name: "Synthetic user",
    event_reminders: true,
    task_deadline_notices: true,
    timezone: "UTC",
    version: 0,
    workspaces: [],
  });
  const inbox = await visit(origin + "/api/v1/me/notifications/security");
  assert.equal(inbox.status, 200);
  const {
    items: [notice],
  } = JSON.parse(inbox.html);
  assert.equal(notice.kind, "signed_in");
  assert.equal(notice.is_read, false);
  const detail = await visit(
    origin + "/api/v1/me/security?notice=" + notice.id,
  );
  assert.equal(detail.status, 200);
  assert.equal(JSON.parse(detail.html).selected.kind, "signed_in");
  assert.equal((await visit(login.url)).status, 401);
  assert.equal(
    (await visit(origin + "/api/v1/auth/logout", "logout=1")).status,
    204,
  );
  assert.equal((await visit(origin + "/api/v1/me")).status, 401);
  console.log(
    "PASS real Keycloak login, rejected and accepted TOTP, PKCE S256, provisioned subject, secure session, callback replay rejection and logout.",
  );
} finally {
  if (gateway) await new Promise((resolve) => gateway.close(resolve));
  for (const child of children.reverse()) {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.kill();
      await exited;
    }
  }
  if (db) await db.end();
  if (cluster) await cluster.stop();
  await rm(root, { recursive: true, force: true });
}
