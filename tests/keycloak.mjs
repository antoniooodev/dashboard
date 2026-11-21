// Run a disposable Keycloak and core API with an explicitly trusted local TLS certificate.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, writeFile, mkdir, cp, rm } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import pg from "pg";
import { Secret, TOTP } from "otpauth";
import { startLocalDatabase } from "../scripts/local-database.mjs";
import { deliverInvitationMail } from "../scripts/invitation-mail.mjs";
import { smtpSink } from "./helpers/smtp-sink.mjs";

if (!process.env.KEYCLOAK_HOME)
  throw new Error("Set KEYCLOAK_HOME to an unpacked Keycloak distribution.");
const root = await mkdtemp(join(tmpdir(), "dashboard-oidc-"));
const issuer = "https://localhost:54443/realms/dashboard-test",
  origin = "https://127.0.0.1:54444";
const callback = origin + "/api/v1/auth/callback",
  backchannel = "/api/v1/auth/backchannel-logout",
  subject = randomUUID(),
  otherSubject = randomUUID();
const username = "synthetic-user",
  initialPassword = randomBytes(26).toString("hex"),
  clientSecret = randomBytes(32).toString("hex");
const enrollmentUsername = "new-member",
  enrollmentEmail = enrollmentUsername + "@example.invalid",
  enrollmentSubject = randomUUID(),
  enrollmentClient = "onboarding-fixture",
  enrollmentSecret = randomBytes(32).toString("hex"),
  mailKey = randomBytes(32).toString("hex"),
  mailPassword = randomBytes(32).toString("hex");
let password = initialPassword;
const otp = new TOTP({ secret: new Secret({ size: 20 }) });
let lastOtpWindow = -1;
const children = [];
const providerLogouts = [];
const mailbox = smtpSink();
const recoveryLifespan = 10;
let cluster, gateway, db;
const cookieJar = new Map();
let ca;
function visit(
  url,
  body,
  contentType = "application/x-www-form-urlencoded",
  { method = body ? "POST" : "GET", headers = {}, sendOrigin = true } = {},
) {
  const address = new URL(url);
  assert.ok([new URL(issuer).origin, origin].includes(address.origin));
  const cookies = cookieJar.get(address.origin) || new Map();
  cookieJar.set(address.origin, cookies);
  return new Promise((resolve, reject) => {
    const req = https.request(
      address,
      {
        ca,
        method,
        headers: {
          cookie: [...cookies]
            .map(([name, value]) => name + "=" + value)
            .join("; "),
          ...(body
            ? {
                "Content-Type": contentType,
                ...(sendOrigin ? { Origin: address.origin } : {}),
              }
            : {}),
          ...headers,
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
function checkAuthorization(authorization, fresh) {
  assert.equal(authorization.searchParams.get("code_challenge_method"), "S256");
  assert.ok(authorization.searchParams.get("nonce"));
  if (fresh) {
    assert.equal(authorization.searchParams.get("max_age"), "0");
    assert.equal(authorization.searchParams.get("prompt"), "login");
  }
}
function formAction(html, id) {
  const action = html
    .match(new RegExp(`<form\\b[^>]*\\bid="${id}"[^>]*>`))?.[0]
    .match(/action="([^"]+)"/)?.[1]
    ?.replaceAll("&amp;", "&");
  assert.ok(
    action,
    "Keycloak must present " +
      id +
      ". Forms: " +
      [...html.matchAll(/<form\b[^>]*\bid="([\w-]+)"/g)]
        .map((match) => match[1])
        .join(", "),
  );
  return action;
}
async function freshOtp() {
  const windowMs = otp.period * 1000;
  if (Math.floor(Date.now() / windowMs) <= lastOtpWindow)
    await wait((lastOtpWindow + 1) * windowMs - Date.now() + 50);
  const now = Date.now();
  lastOtpWindow = Math.floor(now / windowMs);
  return otp.generate({ timestamp: now });
}
async function providerLogin(
  authorization,
  withSecondFactor,
  verifyInvalidCode = false,
  loginName = withSecondFactor ? username : "unprovisioned",
  loginPassword = withSecondFactor ? password : initialPassword,
) {
  const form = await visit(authorization.href);
  assert.equal(form.status, 200);
  let verified = await visit(
    formAction(form.html, "kc-form-login"),
    new URLSearchParams({
      username: loginName,
      password: loginPassword,
    }).toString(),
  );
  if (withSecondFactor) {
    assert.equal(verified.status, 200);
    if (verifyInvalidCode) {
      verified = await visit(
        formAction(verified.html, "kc-otp-login-form"),
        "otp=invalid",
      );
      assert.equal(verified.status, 200);
    }
    verified = await visit(
      formAction(verified.html, "kc-otp-login-form"),
      new URLSearchParams({ otp: await freshOtp() }).toString(),
    );
  }
  return verified;
}
async function followProviderRedirects(response) {
  for (let hop = 0; hop < 4 && response.location; hop++) {
    const target = new URL(response.location, issuer);
    if (target.origin !== new URL(issuer).origin) break;
    response = await visit(target.href);
  }
  return response;
}
function callbackLocation(verified) {
  assert.ok(
    [302, 303].includes(verified.status),
    "Keycloak must redirect after authentication",
  );
  assert.ok(verified.location.startsWith(callback + "?"));
  return verified.location;
}
async function authenticate(withSecondFactor, fresh = false) {
  cookieJar.delete(new URL(issuer).origin);
  const start = await visit(
    origin + "/api/v1/auth/login" + (fresh ? "?fresh=1" : ""),
  );
  assert.equal(start.status, 302);
  const authorization = new URL(start.location);
  checkAuthorization(authorization, fresh);
  const url = callbackLocation(
    await providerLogin(authorization, withSecondFactor, true),
  );
  return { result: await visit(url), url };
}

function receivedLink(recipient, accepts, after = 0) {
  const messages = mailbox.messages
    .slice(after)
    .filter((message) => message.recipient === recipient);
  for (const { data } of messages) {
    for (const part of data.split(/\r\n--[^\r\n]*\r\n/)) {
      const separator = part.indexOf("\r\n\r\n");
      if (separator === -1) continue;
      const header = part.slice(0, separator).toLowerCase();
      let body = part.slice(separator + 4);
      if (header.includes("content-transfer-encoding: base64"))
        body = Buffer.from(body, "base64").toString("utf8");
      if (header.includes("content-transfer-encoding: quoted-printable"))
        body = body
          .replace(/=\r\n/g, "")
          .replace(/=([a-f\d]{2})/gi, (_, hex) =>
            String.fromCharCode(Number.parseInt(hex, 16)),
          );
      const candidates =
        body.replaceAll("&amp;", "&").match(/https:\/\/[^\s<>"']+/g) ?? [];
      const link = candidates
        .map((candidate) => new URL(candidate))
        .find(accepts);
      if (link) return link;
    }
  }
  throw new Error(
    "Expected account link is missing from the synthetic mailbox.",
  );
}

async function setInitialPassword() {
  const tokenResponse = await visit(
    issuer + "/protocol/openid-connect/token",
    new URLSearchParams({
      grant_type: "client_credentials",
      client_id: enrollmentClient,
      client_secret: enrollmentSecret,
    }).toString(),
  );
  assert.equal(tokenResponse.status, 200);
  const headers = {
    Authorization: "Bearer " + JSON.parse(tokenResponse.html).access_token,
  };
  const account =
    new URL(issuer).origin +
    "/admin/realms/dashboard-test/users/" +
    enrollmentSubject;
  const profile = async () => {
    const response = await visit(account, undefined, undefined, { headers });
    assert.equal(response.status, 200);
    return JSON.parse(response.html);
  };
  assert.equal((await profile()).emailVerified, false);
  const issued = await visit(
    account + "/execute-actions-email?lifespan=900",
    JSON.stringify(["VERIFY_EMAIL", "UPDATE_PASSWORD"]),
    "application/json",
    { method: "PUT", headers },
  );
  assert.equal(issued.status, 204);
  const actionPath = new URL(issuer).pathname + "/login-actions/action-token";
  const first = receivedLink(
    enrollmentEmail,
    (link) =>
      link.origin === new URL(issuer).origin && link.pathname === actionPath,
  );
  cookieJar.delete(new URL(issuer).origin);
  const initial = await visit(first.href);
  assert.equal(initial.status, 200);
  assert.equal((await profile()).emailVerified, false);
  const confirmation = [...initial.html.matchAll(/href="([^"]+)"/g)]
    .map((match) => new URL(match[1].replaceAll("&amp;", "&"), issuer))
    .find(
      (link) =>
        link.origin === first.origin &&
        link.pathname === actionPath &&
        link.searchParams.has("key"),
    );
  assert.ok(confirmation, "Expected a provider confirmation link");
  const form = await followProviderRedirects(await visit(confirmation.href));
  assert.equal(form.status, 200);
  const secret = randomBytes(26).toString("hex");
  const updated = await followProviderRedirects(
    await visit(
      formAction(form.html, "kc-passwd-update-form"),
      new URLSearchParams({
        "password-new": secret,
        "password-confirm": secret,
      }).toString(),
    ),
  );
  assert.equal(updated.status, 200);
  assert.equal((await profile()).emailVerified, true);
  return secret;
}

async function requestPasswordReset(identifier) {
  cookieJar.delete(new URL(issuer).origin);
  const started = await visit(origin + "/api/v1/auth/recovery");
  assert.equal(started.status, 302);
  const authorization = new URL(started.location);
  assert.equal(authorization.origin, new URL(issuer).origin);
  assert.equal(
    authorization.pathname,
    new URL(issuer).pathname + "/protocol/openid-connect/forgot-credentials",
  );
  assert.equal(authorization.searchParams.get("redirect_uri"), callback);
  checkAuthorization(authorization, true);
  const form = await followProviderRedirects(await visit(authorization.href));
  const acknowledgement = await followProviderRedirects(
    await visit(
      formAction(form.html, "kc-reset-password-form"),
      new URLSearchParams({ username: identifier }).toString(),
    ),
  );
  assert.equal(acknowledgement.status, 200);
  assert.match(acknowledgement.html, /email.*shortly/i);
  return authorization.searchParams.get("state");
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
  mailbox.server.listen(0, "127.0.0.1");
  await once(mailbox.server, "listening");
  const imports = join(kc, "data", "import");
  await mkdir(imports, { recursive: true });
  await writeFile(
    join(imports, "dashboard-test-realm.json"),
    JSON.stringify({
      realm: "dashboard-test",
      enabled: true,
      registrationAllowed: false,
      resetPasswordAllowed: true,
      resetCredentialsFlow: "Forma password recovery",
      actionTokenGeneratedByUserLifespan: recoveryLifespan,
      authenticatorConfig: [
        {
          alias: "Fresh sign-in after reset",
          config: { "force-login": "true" },
        },
      ],
      authenticationFlows: [
        {
          alias: "Forma password recovery",
          providerId: "basic-flow",
          topLevel: true,
          builtIn: false,
          authenticationExecutions: [
            {
              authenticator: "reset-credentials-choose-user",
              requirement: "REQUIRED",
              priority: 10,
            },
            {
              authenticator: "reset-credential-email",
              requirement: "REQUIRED",
              priority: 20,
              authenticatorConfig: "Fresh sign-in after reset",
            },
            {
              authenticator: "reset-password",
              requirement: "REQUIRED",
              priority: 30,
            },
          ],
        },
      ],
      smtpServer: {
        host: "127.0.0.1",
        port: String(mailbox.server.address().port),
        from: "idp@example.invalid",
      },
      users: [
        {
          id: enrollmentSubject,
          username: enrollmentUsername,
          firstName: "New",
          lastName: "Member",
          email: enrollmentEmail,
          emailVerified: false,
          enabled: true,
        },
        {
          username: "service-account-" + enrollmentClient,
          enabled: true,
          serviceAccountClientId: enrollmentClient,
          clientRoles: { "realm-management": ["manage-users"] },
        },
        ...["invited-member", "unverified-member"].map((name) => ({
          username: name,
          firstName: "Invitation",
          lastName: "Fixture",
          email: name + "@example.invalid",
          emailVerified: name === "invited-member",
          enabled: true,
          credentials: [
            { type: "password", value: initialPassword, temporary: false },
          ],
        })),
        {
          id: otherSubject,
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
          clientId: enrollmentClient,
          secret: enrollmentSecret,
          publicClient: false,
          serviceAccountsEnabled: true,
          standardFlowEnabled: false,
          directAccessGrantsEnabled: false,
          defaultClientScopes: ["roles", "kc-admin-api"],
        },
        {
          clientId: "dashboard",
          secret: clientSecret,
          publicClient: false,
          standardFlowEnabled: true,
          directAccessGrantsEnabled: false,
          frontchannelLogout: false,
          redirectUris: [callback],
          attributes: {
            "pkce.code.challenge.method": "S256",
            "backchannel.logout.url": origin + backchannel,
            "backchannel.logout.session.required": "true",
            "post.logout.redirect.uris": origin + "/",
          },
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
      "--truststore-paths=" + crt,
      "--import-realm",
    ],
    {},
  );
  await ready(provider, issuer + "/.well-known/openid-configuration");
  const enrollmentPassword = await setInitialPassword();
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
    OIDC_ACCOUNT_ACTIONS: "keycloak",
    OIDC_ACCOUNT_RECOVERY: "keycloak",
    OIDC_BACKCHANNEL_LOGOUT: "keycloak",
    OIDC_RP_LOGOUT: "keycloak",
    OIDC_MEMBERSHIP_MFA_ACR: "workspace-membership-mfa",
    INVITATION_MAIL_TOKEN_KEY: mailKey,
    NODE_EXTRA_CA_CERTS: crt,
  });
  gateway = https.createServer(
    { key: await readFile(key), cert: ca },
    (req, res) => {
      const incomingLogout =
        req.method === "POST" && req.url === backchannel && !req.headers.origin
          ? []
          : null;
      if (incomingLogout) req.on("data", (chunk) => incomingLogout.push(chunk));
      const upstream = http.request(
        {
          hostname: "127.0.0.1",
          port: 54446,
          path: req.url,
          method: req.method,
          headers: req.headers,
        },
        (r) => {
          if (incomingLogout)
            providerLogouts.push({
              body: Buffer.concat(incomingLogout).toString(),
              status: r.statusCode,
            });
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
  assert.deepEqual(
    JSON.parse((await visit(origin + "/api/v1/auth/mode")).html),
    {
      local: false,
      canRecoverAccount: true,
    },
  );
  assert.equal(
    (await visit(origin + "/api/v1/auth/local/confirm", "confirm=1")).status,
    404,
  );
  assert.equal((await authenticate()).result.status, 403);
  const stepUp = await visit(
    origin + "/api/v1/auth/login?fresh=1&membership=1",
  );
  assert.equal(stepUp.status, 302);
  const stepUpUrl = new URL(stepUp.location);
  checkAuthorization(stepUpUrl, true);
  assert.equal(
    stepUpUrl.searchParams.get("acr_values"),
    "workspace-membership-mfa",
  );
  const securityActions = origin + "/api/v1/me/security/actions/";
  assert.equal(
    (await visit(securityActions + "password", "confirm=1")).status,
    401,
  );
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
        "SELECT count(*)::int AS n FROM sessions WHERE authenticated_at BETWEEN now()-interval '10 minutes' AND now() AND NOT membership_mfa",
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
    calendar_notices: true,
    task_assignment_notices: true,
    timezone: "UTC",
    language: "it",
    avatar_color: "violet",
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
  assert.equal(JSON.parse(detail.html).canManageCredentials, true);
  assert.equal((await visit(login.url)).status, 401);

  const boundLoginUrl = origin + "/api/v1/auth/login?fresh=1&bind=1";
  const currentCookie = cookieJar.get(origin).get("forma_session");
  assert.equal(
    (
      await visit(boundLoginUrl, undefined, undefined, {
        headers: { cookie: "" },
      })
    ).status,
    401,
  );
  const peerCookie = randomBytes(32).toString("hex");
  const hash = (value) => createHash("sha256").update(value).digest("hex");
  const bootstrap = JSON.parse(
    await readFile(join(root, "db", "database.json"), "utf8"),
  );
  const ownerConfig = {
    host: "127.0.0.1",
    port: 54445,
    database: "postgres",
    user: "local_owner",
    password: bootstrap.admin,
  };
  const sessionFixture = new pg.Client(ownerConfig);
  await sessionFixture.connect();
  try {
    const seeded = await sessionFixture.query(
      `WITH aged AS (
        UPDATE sessions SET authenticated_at=now()-interval '11 minutes'
        WHERE digest=$1 RETURNING user_id
      ) INSERT INTO sessions(user_id,digest,expires_at)
        SELECT user_id,$2,now()+interval '1 hour' FROM aged`,
      [hash(currentCookie), hash(peerCookie)],
    );
    assert.equal(seeded.rowCount, 1);
  } finally {
    await sessionFixture.end();
  }
  const revokeOtherSessions = () =>
    visit(origin + "/api/v1/me/sessions/revoke-others", "confirm=1");
  assert.equal((await revokeOtherSessions()).status, 428);
  const boundLogin = await visit(boundLoginUrl);
  assert.equal(boundLogin.status, 302);
  const boundAuthorization = new URL(boundLogin.location);
  checkAuthorization(boundAuthorization, true);
  const boundCallback = callbackLocation(
    await providerLogin(boundAuthorization, true),
  );
  const sessionProfile = (value) =>
    visit(origin + "/api/v1/me", undefined, undefined, {
      headers: { cookie: "forma_session=" + value },
    });
  assert.equal((await sessionProfile(peerCookie)).status, 200);
  assert.equal((await visit(boundCallback)).status, 302);
  assert.equal((await sessionProfile(currentCookie)).status, 401);
  const revoked = await revokeOtherSessions();
  assert.equal(revoked.status, 200);
  assert.deepEqual(JSON.parse(revoked.html), { revoked: 1 });
  assert.equal((await sessionProfile(peerCookie)).status, 401);
  assert.equal((await visit(origin + "/api/v1/me")).status, 200);

  assert.equal(
    (await visit(securityActions + "redirect", "confirm=1")).status,
    400,
  );
  async function startAction(action, expected) {
    const started = await visit(securityActions + action, "confirm=1");
    assert.equal(started.status, 201);
    const url = new URL(JSON.parse(started.html).authorizationUrl);
    checkAuthorization(url, true);
    assert.equal(url.searchParams.get("kc_action"), expected);
    return url;
  }
  await db.query(
    "INSERT INTO identities(issuer,subject,name) VALUES($1,$2,'Second synthetic user')",
    [issuer, otherSubject],
  );
  const crossAccount = await startAction("password", "UPDATE_PASSWORD");
  crossAccount.searchParams.delete("kc_action");
  cookieJar.delete(new URL(issuer).origin);
  const mismatched = callbackLocation(await providerLogin(crossAccount, false));
  assert.equal((await visit(mismatched)).status, 401);
  assert.equal(
    JSON.parse((await visit(origin + "/api/v1/me")).html).name,
    "Synthetic user",
  );

  cookieJar.delete(new URL(issuer).origin);
  const updatePassword = await startAction("password", "UPDATE_PASSWORD");
  const updateForm = await followProviderRedirects(
    await providerLogin(updatePassword, true),
  );
  assert.equal(
    updateForm.status,
    200,
    "Expected the Keycloak update-password form",
  );
  const replacementPassword = randomBytes(26).toString("hex");
  const updateCallback = callbackLocation(
    await followProviderRedirects(
      await visit(
        formAction(updateForm.html, "kc-passwd-update-form"),
        new URLSearchParams({
          "password-new": replacementPassword,
          "password-confirm": replacementPassword,
        }).toString(),
      ),
    ),
  );
  assert.equal(
    new URL(updateCallback).searchParams.get("kc_action_status"),
    "success",
  );
  password = replacementPassword;
  const coreCookies = cookieJar.get(origin);
  const previousSession = coreCookies.get("forma_session");
  coreCookies.delete("forma_session");
  assert.equal((await visit(updateCallback)).status, 401);
  coreCookies.set("forma_session", previousSession);
  assert.equal((await visit(updateCallback)).status, 302);
  assert.equal((await visit(updateCallback)).status, 401);
  const updatedSession = coreCookies.get("forma_session");
  assert.ok(previousSession !== updatedSession);
  coreCookies.set("forma_session", previousSession);
  assert.equal((await visit(origin + "/api/v1/me")).status, 401);
  coreCookies.set("forma_session", updatedSession);

  const enrollment = await startAction("authenticator", "CONFIGURE_TOTP");
  const enrollmentForm = await followProviderRedirects(
    await providerLogin(enrollment, true),
  );
  assert.equal(
    enrollmentForm.status,
    200,
    "Expected the Keycloak authenticator setup form",
  );
  const manualLink = enrollmentForm.html.match(
    /<a href="([^"]+)" id="mode-manual">/,
  )?.[1];
  assert.ok(manualLink, "Keycloak must provide manual authenticator setup");
  const manualForm = await visit(
    new URL(manualLink.replaceAll("&amp;", "&"), issuer).href,
  );
  assert.equal(manualForm.status, 200);
  const secret = manualForm.html.match(
    /name="totpSecret" value="([^"]+)"/,
  )?.[1];
  const encoded = manualForm.html.match(
    /id="kc-totp-secret-key">([^<]+)</,
  )?.[1];
  assert.ok(
    secret && encoded,
    "Keycloak must provide the synthetic enrollment secret",
  );
  const enrolled = new TOTP({
    secret: Secret.fromBase32(encoded.replace(/\s/g, "")),
  });
  const enrollmentCallback = callbackLocation(
    await followProviderRedirects(
      await visit(
        formAction(manualForm.html, "kc-totp-settings-form"),
        new URLSearchParams({
          totpSecret: secret,
          totp: enrolled.generate(),
          userLabel: "Second synthetic authenticator",
          mode: "manual",
        }).toString(),
      ),
    ),
  );
  assert.equal(
    new URL(enrollmentCallback).searchParams.get("kc_action_status"),
    "success",
  );
  assert.equal((await visit(enrollmentCallback)).status, 302);
  assert.equal((await visit(origin + "/api/v1/me")).status, 200);
  const operator = (
    await db.query("SELECT id FROM identities WHERE issuer=$1 AND subject=$2", [
      issuer,
      subject,
    ])
  ).rows[0].id;
  const workspace = randomUUID();
  const owner = new pg.Client(ownerConfig);
  await owner.connect();
  try {
    await owner.query(
      "INSERT INTO workspaces(id,name) VALUES($1,'Invitation fixture')",
      [workspace],
    );
    await owner.query(
      "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
      [workspace, operator],
    );
    await owner.query(
      "INSERT INTO workspace_invitation_managers(workspace_id,user_id) VALUES($1,$2)",
      [workspace, operator],
    );
    await owner.query(
      "CREATE ROLE test_keycloak_mail LOGIN PASSWORD '" + mailPassword + "'",
    );
    await owner.query(`
      GRANT EXECUTE ON FUNCTION pending_workspace_invitation_mail(integer),
        lock_workspace_invitation_mail(uuid,uuid), settle_workspace_invitation_mail(uuid,uuid,text)
        TO test_keycloak_mail
    `);
    await owner.query(
      "INSERT INTO workspace_invitation_mail_delegations VALUES($1,'test_keycloak_mail')",
      [workspace],
    );
    // The disposable realm exercises real TOTP without defining the deployment ACR mapping.
    await owner.query(
      "UPDATE sessions SET membership_mfa=true WHERE user_id=$1",
      [operator],
    );
  } finally {
    await owner.end();
  }
  const invitationDirectory =
    origin + "/api/v1/workspaces/" + workspace + "/admin/invitations";
  const invitationEntry = origin + "/api/v1/auth/invitation";
  const postJson = (path, body) =>
    visit(path, JSON.stringify(body), "application/json");
  async function issueInvitation(email) {
    const response = await postJson(invitationDirectory, { email });
    assert.equal(response.status, 201);
    return new URL(JSON.parse(response.html).url).hash.slice(1);
  }
  async function claimInvitation(
    token,
    loginName,
    loginPassword = initialPassword,
  ) {
    const start = await postJson(invitationEntry, { token });
    assert.equal(start.status, 201);
    const authorization = new URL(JSON.parse(start.html).authorizationUrl);
    checkAuthorization(authorization, true);
    assert.ok(
      authorization.searchParams.get("scope").split(" ").includes("email"),
    );
    cookieJar.delete(new URL(issuer).origin);
    const url = callbackLocation(
      await providerLogin(
        authorization,
        false,
        false,
        loginName,
        loginPassword,
      ),
    );
    return { url, result: await visit(url) };
  }
  const issuedEnrollment = await issueInvitation(enrollmentEmail);
  const mailDatabase = new URL(cluster.url);
  mailDatabase.username = "test_keycloak_mail";
  mailDatabase.password = mailPassword;
  assert.deepEqual(
    await deliverInvitationMail({
      NODE_ENV: "test",
      PUBLIC_ORIGIN: origin,
      INVITATION_MAIL_TOKEN_KEY: mailKey,
      INVITATION_MAIL_DATABASE_URL: mailDatabase.href,
      INVITATION_MAIL_FROM: "forma@example.invalid",
      INVITATION_SMTP_URL: "smtp://127.0.0.1:" + mailbox.server.address().port,
    }),
    { sent: 1, queued: 0, failed: 0 },
  );
  const enrollmentLink = receivedLink(
    enrollmentEmail,
    (link) => link.origin === origin && link.pathname === "/invito",
  );
  const enrollmentToken = enrollmentLink.hash.slice(1);
  assert.ok(
    enrollmentToken === issuedEnrollment,
    "SMTP must deliver the issued invitation",
  );
  cookieJar.delete(new URL(issuer).origin);
  const directLogin = await visit(origin + "/api/v1/auth/login?fresh=1");
  assert.equal(directLogin.status, 302);
  const readyWithoutMembership = callbackLocation(
    await providerLogin(
      new URL(directLogin.location),
      false,
      false,
      enrollmentUsername,
      enrollmentPassword,
    ),
  );
  assert.equal((await visit(readyWithoutMembership)).status, 403);

  const invited = await issueInvitation("invited-member@example.invalid");
  const unverified = await issueInvitation("unverified-member@example.invalid");
  assert.equal(
    (await claimInvitation(invited, "unprovisioned")).result.status,
    403,
  );
  assert.equal(
    (await claimInvitation(unverified, "unverified-member")).result.status,
    403,
  );
  const accepted = await claimInvitation(invited, "invited-member");
  assert.equal(accepted.result.status, 302);
  assert.equal((await visit(accepted.url)).status, 401);
  assert.equal(
    (await postJson(invitationEntry, { token: invited })).status,
    403,
  );
  const newMember = JSON.parse((await visit(origin + "/api/v1/me")).html);
  const unconnectedSession = cookieJar.get(origin).get("forma_session");
  assert.deepEqual(newMember.workspaces, [
    { id: workspace, name: "Invitation fixture" },
  ]);
  assert.equal((await visit(invitationDirectory)).status, 403);
  const newlyEnrolled = await claimInvitation(
    enrollmentToken,
    enrollmentUsername,
    enrollmentPassword,
  );
  assert.equal(newlyEnrolled.result.status, 302);
  assert.equal((await visit(newlyEnrolled.url)).status, 401);
  assert.equal(
    (await postJson(invitationEntry, { token: enrollmentToken })).status,
    403,
  );
  const enrolledMember = JSON.parse((await visit(origin + "/api/v1/me")).html);
  assert.equal(enrolledMember.name, "New Member");
  assert.deepEqual(enrolledMember.workspaces, [
    { id: workspace, name: "Invitation fixture" },
  ]);
  assert.equal((await visit(invitationDirectory)).status, 403);
  const previousMemberSession = cookieJar.get(origin).get("forma_session");
  const withSession = (cookie) =>
    visit(origin + "/api/v1/me", undefined, undefined, {
      headers: { Cookie: "forma_session=" + cookie },
    });
  const endSession = (body, options = {}) =>
    visit(origin + backchannel, body, undefined, {
      sendOrigin: false,
      ...options,
    });
  assert.equal((await endSession("logout_token=invalid")).status, 400);
  assert.equal((await withSession(previousMemberSession)).status, 200);
  cookieJar.delete(origin);
  assert.equal((await visit(origin + "/api/v1/me")).status, 401);
  const messagesBeforeRecovery = mailbox.messages.length;
  await requestPasswordReset("unknown-recovery-user@example.invalid");
  assert.equal(mailbox.messages.length, messagesBeforeRecovery);
  const recoveryState = await requestPasswordReset(enrollmentEmail);
  const isResetLink = (url) =>
    url.origin === new URL(issuer).origin &&
    url.pathname === new URL(issuer).pathname + "/login-actions/action-token";
  const resetLink = receivedLink(
    enrollmentEmail,
    isResetLink,
    messagesBeforeRecovery,
  );
  const resetForm = await followProviderRedirects(await visit(resetLink.href));
  const recoveredPassword = randomBytes(26).toString("hex");
  const priorSignals = providerLogouts.length;
  const completedReset = await followProviderRedirects(
    await visit(
      formAction(resetForm.html, "kc-passwd-update-form"),
      new URLSearchParams({
        "password-new": recoveredPassword,
        "password-confirm": recoveredPassword,
        "logout-sessions": "on",
      }).toString(),
    ),
  );
  if (completedReset.location?.startsWith(callback))
    await visit(completedReset.location);
  const logoutSignal = providerLogouts
    .slice(priorSignals)
    .find((notice) => notice.status === 200);
  assert.ok(
    logoutSignal,
    "Keycloak must deliver a valid logout signal over HTTPS",
  );
  assert.equal((await withSession(previousMemberSession)).status, 401);
  assert.equal((await withSession(unconnectedSession)).status, 200);
  assert.equal((await visit(origin + "/api/v1/me")).status, 401);
  const replayed = await followProviderRedirects(await visit(resetLink.href));
  assert.doesNotMatch(replayed.html, /id="kc-passwd-update-form"/);
  const returned =
    callback +
    "?" +
    new URLSearchParams({ state: recoveryState, error: "login_required" });
  const dismissed = await visit(returned);
  assert.equal(dismissed.status, 302);
  assert.equal(dismissed.location, "/");
  assert.equal((await visit(returned)).status, 401);
  assert.equal((await visit(origin + "/api/v1/me")).status, 401);

  const nextMessage = mailbox.messages.length;
  await requestPasswordReset(enrollmentEmail);
  const unusedLink = receivedLink(enrollmentEmail, isResetLink, nextMessage);
  const nextLogin = async (secret) => {
    cookieJar.delete(new URL(issuer).origin);
    const redirect = await visit(origin + "/api/v1/auth/login?fresh=1");
    assert.equal(redirect.status, 302);
    return providerLogin(
      new URL(redirect.location),
      false,
      false,
      enrollmentUsername,
      secret,
    );
  };
  const oldPassword = await nextLogin(enrollmentPassword);
  assert.equal(oldPassword.status, 200);
  assert.match(oldPassword.html, /id="kc-form-login"/);
  const freshCallback = callbackLocation(await nextLogin(recoveredPassword));
  assert.equal((await visit(freshCallback)).status, 302);
  const recoveredMember = JSON.parse((await visit(origin + "/api/v1/me")).html);
  assert.deepEqual(recoveredMember.workspaces, enrolledMember.workspaces);
  assert.equal(
    (
      await endSession(logoutSignal.body, {
        headers: { Origin: "https://other.example.invalid" },
      })
    ).status,
    403,
  );
  assert.equal((await endSession(logoutSignal.body)).status, 200);
  const tokenForm = new URLSearchParams(logoutSignal.body);
  const [header, payload, signature] = tokenForm.get("logout_token").split(".");
  tokenForm.set(
    "logout_token",
    [
      header,
      payload,
      (signature.startsWith("A") ? "B" : "A") + signature.slice(1),
    ].join("."),
  );
  assert.equal((await endSession(tokenForm.toString())).status, 400);
  assert.equal((await visit(origin + "/api/v1/me")).status, 200);
  const recoveryEvents = JSON.parse(
    (await visit(origin + "/api/v1/me/security")).html,
  ).events;
  assert.equal(
    recoveryEvents.filter(({ kind }) => kind === "session_revoked").length,
    1,
  );
  const requested = await visit(origin + "/api/v1/auth/login?fresh=1");
  const pendingState = new URL(requested.location).searchParams.get("state");
  const logout = await postJson(origin + "/api/v1/auth/logout", {
    provider: true,
    post_logout_redirect_uri: "https://other.example.invalid/",
  });
  assert.equal(logout.status, 200);
  const { providerLogoutUrl } = JSON.parse(logout.html);
  const providerEnd = new URL(providerLogoutUrl);
  assert.equal(providerEnd.origin, new URL(issuer).origin);
  assert.equal(
    providerEnd.pathname,
    new URL(issuer).pathname + "/protocol/openid-connect/logout",
  );
  assert.deepEqual(Object.fromEntries(providerEnd.searchParams), {
    client_id: "dashboard",
    post_logout_redirect_uri: origin + "/",
  });
  assert.equal((await visit(origin + "/api/v1/me")).status, 401);
  assert.equal(
    (
      await visit(callback + "?state=" + pendingState, undefined, undefined, {
        headers: { Cookie: "forma_login=" + pendingState },
      })
    ).status,
    401,
  );
  const logoutForm = await followProviderRedirects(
    await visit(providerEnd.href),
  );
  assert.equal(logoutForm.status, 200);
  assert.match(logoutForm.html, /id="kc-logout-confirm"/);
  const logoutAction = logoutForm.html.match(
    /<form\b[^>]*action="([^"]+)"/,
  )?.[1];
  const sessionCode = logoutForm.html.match(
    /name="session_code" value="([^"]+)"/,
  )?.[1];
  assert.ok(
    logoutAction && sessionCode,
    "Expected the Keycloak logout confirmation form",
  );
  const logoutConfirmation = await followProviderRedirects(
    await visit(
      new URL(logoutAction.replaceAll("&amp;", "&"), providerEnd).href,
      new URLSearchParams({
        session_code: sessionCode,
        confirmLogout: "Logout",
      }).toString(),
    ),
  );
  assert.equal(logoutConfirmation.location, origin + "/");
  const afterLogout = await visit(origin + "/api/v1/auth/login");
  const signIn = await visit(afterLogout.location);
  assert.equal(signIn.status, 200);
  assert.match(signIn.html, /id="kc-form-login"/);
  assert.equal((await withSession(unconnectedSession)).status, 200);
  assert.equal(
    (await postJson(origin + "/api/v1/auth/logout", { provider: true })).status,
    204,
  );

  const signInAgain = callbackLocation(await nextLogin(recoveredPassword));
  assert.equal((await visit(signInAgain)).status, 302);
  assert.equal(
    (await visit(origin + "/api/v1/auth/logout", "logout=1")).status,
    204,
  );
  await wait((recoveryLifespan + 1) * 1000);
  cookieJar.delete(new URL(issuer).origin);
  const expiredReset = await followProviderRedirects(
    await visit(unusedLink.href),
  );
  assert.doesNotMatch(expiredReset.html, /id="kc-passwd-update-form"/);
  assert.equal((await visit(origin + "/api/v1/me")).status, 401);
  console.log(
    "PASS real Keycloak sign-in, recovery, upstream logout and back-channel revocation, enrolment, SMTP invitation and credential actions.",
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
  if (mailbox.server.listening)
    await new Promise((resolve) => mailbox.server.close(resolve));
  await rm(root, { recursive: true, force: true });
}
