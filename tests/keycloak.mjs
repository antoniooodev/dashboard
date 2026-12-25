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
import { startLocalDatabase } from "../backend/scripts/local-database.mjs";
import { deliverInvitationMail } from "../backend/scripts/invitation-mail.mjs";
import { smtpSink } from "../backend/tests/helpers/smtp-sink.mjs";
import {
  openRecoveryEmail,
  verifyRecoveryEmailInBrowser,
} from "./helpers/recovery-email-browser.mjs";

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
  verifiedEmail = "user@example.invalid",
  replacementEmail = "verified-recovery@example.invalid",
  initialPassword = randomBytes(26).toString("hex"),
  clientSecret = randomBytes(32).toString("hex");
const enrollmentUsername = "new-member",
  enrollmentEmail = enrollmentUsername + "@example.invalid",
  enrollmentSubject = randomUUID(),
  enrollmentClient = "onboarding-fixture",
  enrollmentSecret = randomBytes(32).toString("hex"),
  mailKey = randomBytes(32).toString("hex"),
  mailPassword = randomBytes(32).toString("hex");
const resetClient = "assisted-reset-fixture",
  resetSecret = randomBytes(32).toString("hex"),
  resetPrincipal = randomUUID();
const assistedResetSubjects = Object.fromEntries(
  ["local", "shared", "unverified", "out-of-scope"].map((kind) => [
    kind,
    randomUUID(),
  ]),
);
let password = initialPassword;
const otp = new TOTP({ secret: new Secret({ size: 20 }) });
let lastOtpWindow = -1;
const children = [];
const providerLogouts = [];
const mailbox = smtpSink();
const recoveryLifespan = 10;
const testBrowser = process.env.TEST_OIDC_BROWSER === "1";
let cluster, gateway, db, browser;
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

async function fixtureRealmHeaders(
  clientId = enrollmentClient,
  clientCredential = enrollmentSecret,
) {
  const tokenResponse = await visit(
    issuer + "/protocol/openid-connect/token",
    new URLSearchParams({
      grant_type: "client_credentials",
      client_id: clientId,
      client_secret: clientCredential,
    }).toString(),
  );
  assert.equal(tokenResponse.status, 200);
  return {
    Authorization: "Bearer " + JSON.parse(tokenResponse.html).access_token,
  };
}

async function setAssistedResetPermissions() {
  const headers = await fixtureRealmHeaders();
  const realm = new URL(issuer).origin + "/admin/realms/dashboard-test";
  const put = async (path, body, method) =>
    visit(path, JSON.stringify(body), "application/json", { method, headers });
  assert.equal(
    (await put(realm, { adminPermissionsEnabled: true }, "PUT")).status,
    204,
  );
  const clients = await visit(
    realm + "/clients?clientId=admin-permissions",
    undefined,
    undefined,
    { headers },
  );
  assert.equal(clients.status, 200);
  const [permissions] = JSON.parse(clients.html);
  assert.ok(permissions?.id);
  const authz = realm + "/clients/" + permissions.id + "/authz/resource-server";
  const principalPolicy = await put(
    authz + "/policy/user",
    {
      name: "Assisted reset fixture principal",
      logic: "POSITIVE",
      users: [resetPrincipal],
    },
    "POST",
  );
  assert.equal(principalPolicy.status, 201);
  const targets = await put(
    authz + "/permission/scope",
    {
      name: "Assisted reset fixture targets",
      resourceType: "Users",
      scopes: ["view", "manage"],
      resources: [
        assistedResetSubjects.local,
        assistedResetSubjects.shared,
        assistedResetSubjects.unverified,
      ],
      policies: ["Assisted reset fixture principal"],
    },
    "POST",
  );
  assert.equal(targets.status, 201);
  const serviceHeaders = await fixtureRealmHeaders(resetClient, resetSecret);
  assert.equal(
    (
      await visit(
        realm + "/users/" + assistedResetSubjects.local,
        undefined,
        undefined,
        { headers: serviceHeaders },
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await visit(
        realm + "/users/" + assistedResetSubjects["out-of-scope"],
        undefined,
        undefined,
        { headers: serviceHeaders },
      )
    ).status,
    403,
  );
}

async function verifyAssistedCredentialReset(ownerConfig, operator) {
  const resetWorkspace = randomUUID();
  const otherWorkspace = randomUUID();
  const localSession = randomBytes(32).toString("hex");
  const targetSession = randomBytes(32).toString("hex");
  const sessionDigest = (token) =>
    createHash("sha256").update(token).digest("hex");
  const owner = new pg.Client(ownerConfig);
  await owner.connect();
  try {
    await owner.query(
      "INSERT INTO workspaces(id,name,active) VALUES ($1,'Reset fixture',true),($2,'Other reset workspace',false)",
      [resetWorkspace, otherWorkspace],
    );
    const {
      rows: [{ id: localAdmin }],
    } = await owner.query(
      "SELECT id FROM identities WHERE issuer=$1 AND subject=$2",
      [issuer, otherSubject],
    );
    const accounts = {};
    for (const [kind, target] of Object.entries(assistedResetSubjects)) {
      const {
        rows: [{ id }],
      } = await owner.query(
        "INSERT INTO identities(issuer,subject,name) VALUES($1,$2,'Reset target') RETURNING id",
        [issuer, target],
      );
      accounts[kind] = id;
      await owner.query(
        "INSERT INTO platform_credential_reset_delegations VALUES($1,$2,now()+interval '1 hour')",
        [operator, id],
      );
    }
    await owner.query(
      "INSERT INTO memberships(workspace_id,user_id,active) VALUES ($1,$2,true),($1,$3,true),($1,$4,true),($5,$4,false)",
      [
        resetWorkspace,
        localAdmin,
        accounts.local,
        accounts.shared,
        otherWorkspace,
      ],
    );
    await owner.query("INSERT INTO workspace_admin_roles VALUES($1,$2)", [
      resetWorkspace,
      localAdmin,
    ]);
    await owner.query(
      "INSERT INTO workspace_member_directory_readers VALUES($1,$2,NULL)",
      [resetWorkspace, localAdmin],
    );
    await owner.query(
      "INSERT INTO workspace_credential_reset_delegations VALUES($1,$2,$3,now()+interval '1 hour'),($1,$2,$4,now()+interval '1 hour')",
      [resetWorkspace, localAdmin, accounts.local, accounts.shared],
    );
    await owner.query(
      `INSERT INTO sessions(user_id,digest,expires_at,authenticated_at,membership_mfa)
      VALUES($1,$2,now()+interval '1 hour',now()-interval '11 minutes',true),($3,$4,now()+interval '1 hour',now(),true)`,
      [
        localAdmin,
        sessionDigest(localSession),
        accounts.local,
        sessionDigest(targetSession),
      ],
    );
    const global = origin + "/api/v1/platform/credential-resets/";
    const localPath = (account) =>
      origin +
      "/api/v1/workspaces/" +
      resetWorkspace +
      "/admin/members/" +
      account +
      "/credential-reset";
    const post = (path, key, cookie, body = "{}") =>
      visit(path, body, "application/json", {
        headers: {
          "Idempotency-Key": key,
          ...(cookie ? { Cookie: "__Host-forma_session=" + cookie } : {}),
        },
      });
    const access = await visit(global + "access");
    assert.equal(access.status, 200);
    assert.deepEqual(JSON.parse(access.html), { enabled: true });
    const localDirectory = await visit(
      `${origin}/api/v1/workspaces/${resetWorkspace}/admin/members`,
      undefined,
      undefined,
      { headers: { Cookie: "__Host-forma_session=" + localSession } },
    );
    assert.equal(localDirectory.status, 200);
    const { members } = JSON.parse(localDirectory.html);
    assert.equal(
      members.find(({ id }) => id === accounts.local).canResetCredentials,
      true,
    );
    assert.equal(
      members.find(({ id }) => id === accounts.shared).canResetCredentials,
      undefined,
    );
    const from = mailbox.messages.length;
    assert.equal(
      (await post(localPath(accounts.local), randomUUID(), localSession))
        .status,
      428,
    );
    await owner.query(
      "UPDATE sessions SET authenticated_at=now() WHERE digest=$1",
      [sessionDigest(localSession)],
    );
    assert.equal(
      (await post(global + accounts.local, randomUUID(), localSession)).status,
      403,
    );
    assert.equal(
      (await post(localPath(accounts.shared), randomUUID(), localSession))
        .status,
      403,
    );
    assert.equal(
      (
        await post(
          localPath(accounts.local),
          randomUUID(),
          localSession,
          JSON.stringify({ email: "untrusted@example.invalid" }),
        )
      ).status,
      400,
    );
    assert.equal(mailbox.messages.length, from);

    const sharedKey = randomUUID();
    await owner.query(
      `INSERT INTO platform_credential_reset_attempts(actor_id,account_id,request_id,occurred_at)
      VALUES($1,$2,$3,now()-interval '20 minutes')`,
      [operator, accounts.shared, sharedKey],
    );
    const unknown = await post(global + accounts.shared, sharedKey);
    assert.equal(unknown.status, 201);
    assert.deepEqual(JSON.parse(unknown.html), { status: "delivery_unknown" });
    assert.equal(mailbox.messages.length, from);

    const localKey = randomUUID();
    const duplicate = await Promise.all([
      post(localPath(accounts.local), localKey, localSession),
      post(localPath(accounts.local), localKey, localSession),
    ]);
    assert.deepEqual(
      duplicate.map(({ status }) => status),
      [201, 201],
    );
    assert.ok(
      duplicate.some(
        (response) => JSON.parse(response.html).status === "accepted",
      ),
    );
    assert.deepEqual(
      JSON.parse(
        (await post(localPath(accounts.local), localKey, localSession)).html,
      ),
      { status: "accepted" },
    );
    assert.equal(
      (await post(global + accounts.local, randomUUID())).status,
      409,
    );
    assert.equal(mailbox.messages.length, from + 1);
    receivedLink(
      "assisted-reset-local@example.invalid",
      (link) =>
        link.origin === new URL(issuer).origin &&
        link.pathname.endsWith("/login-actions/action-token"),
      from,
    );

    if (browser) {
      const context = await browser.newContext({
        ignoreHTTPSErrors: true,
        viewport: { width: 390, height: 844 },
        colorScheme: "dark",
        reducedMotion: "reduce",
      });
      try {
        await context.addCookies([
          {
            name: "__Host-forma_session",
            value: cookieJar.get(origin).get("__Host-forma_session"),
            url: origin,
          },
        ]);
        const page = await context.newPage();
        await page.goto(origin + "/piattaforma?section=passwords");
        const reset = page.getByRole("main");
        await reset
          .getByRole("button", { name: "Usa il codice dell’account" })
          .press("Enter");
        await reset.getByLabel(/codice dell’account/).fill(accounts.shared);
        await reset
          .getByRole("button", { name: "Invia un link per la password" })
          .press("Enter");
        assert.ok(
          await reset
            .getByRole("button", { name: "Annulla", exact: true })
            .evaluate((button) => button === document.activeElement),
        );
        const { default: AxeBuilder } = await import("@axe-core/playwright");
        const audit = await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
          .analyze();
        assert.deepEqual(
          audit.violations.map(({ id }) => id),
          [],
        );
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth),
          390,
        );
        await reset
          .getByRole("button", { name: "Invia il link", exact: true })
          .press("Enter");
        await reset
          .getByRole("status")
          .filter({
            hasText: "Il link è partito verso l’indirizzo verificato",
          })
          .waitFor();
        console.log(
          "PASS Chromium assisted reset for a delegated shared account with keyboard, mobile and axe.",
        );
      } finally {
        await context.close();
      }
    } else {
      const shared = await post(global + accounts.shared, randomUUID());
      assert.equal(shared.status, 201);
      assert.deepEqual(JSON.parse(shared.html), { status: "accepted" });
    }
    for (const kind of ["unverified", "out-of-scope"]) {
      const rejected = await post(global + accounts[kind], randomUUID());
      assert.equal(rejected.status, 201);
      assert.deepEqual(JSON.parse(rejected.html), { status: "rejected" });
    }
    assert.deepEqual(
      mailbox.messages.slice(from).map(({ recipient }) => recipient),
      [
        "assisted-reset-local@example.invalid",
        "assisted-reset-shared@example.invalid",
      ],
    );
    assert.equal(
      (
        await owner.query("SELECT 1 FROM sessions WHERE digest=$1", [
          sessionDigest(targetSession),
        ])
      ).rowCount,
      1,
    );
    const { rows: outcomes } =
      await owner.query(`SELECT a.workspace_id,r.status FROM platform_credential_reset_results r
      JOIN platform_credential_reset_attempts a ON a.id=r.attempt_id ORDER BY r.occurred_at`);
    assert.deepEqual(outcomes, [
      { workspace_id: resetWorkspace, status: "accepted" },
      { workspace_id: null, status: "accepted" },
      { workspace_id: null, status: "rejected" },
      { workspace_id: null, status: "rejected" },
    ]);
  } finally {
    await owner.end();
  }
}

async function setInitialPassword() {
  const headers = await fixtureRealmHeaders();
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
      eventsEnabled: true,
      enabledEventTypes: ["UPDATE_EMAIL"],
      actionTokenGeneratedByUserLifespan: recoveryLifespan,
      webAuthnPolicyPasswordlessRpEntityName: "Forma synthetic realm",
      webAuthnPolicyPasswordlessRequireResidentKey: "Yes",
      webAuthnPolicyPasswordlessUserVerificationRequirement: "required",
      requiredActions: [
        { alias: "UPDATE_PROFILE", name: "Update Profile", priority: 40 },
        { alias: "VERIFY_EMAIL", name: "Verify Email", priority: 50 },
        { alias: "CONFIGURE_TOTP", name: "Configure OTP", priority: 54 },
        { alias: "UPDATE_PASSWORD", name: "Update Password", priority: 57 },
        {
          alias: "webauthn-register-passwordless",
          name: "Register Passkey",
          priority: 65,
        },
        {
          alias: "UPDATE_EMAIL",
          name: "Update Email",
          priority: 70,
          config: { verifyEmail: "true", max_auth_age: "0" },
        },
      ].map((action) => ({
        ...action,
        providerId: action.alias,
        enabled: true,
        defaultAction: false,
      })),
      authenticatorConfig: [
        {
          alias: "Fresh sign-in after reset",
          config: { "force-login": "true" },
        },
      ],
      authenticationFlows: [
        {
          alias: "Forma passkey sign-in",
          providerId: "basic-flow",
          topLevel: true,
          builtIn: false,
          authenticationExecutions: [
            {
              authenticator: "webauthn-authenticator-passwordless",
              requirement: "REQUIRED",
              priority: 10,
            },
          ],
        },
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
          clientRoles: { "realm-management": ["realm-admin"] },
        },
        {
          id: resetPrincipal,
          username: "service-account-" + resetClient,
          enabled: true,
          serviceAccountClientId: resetClient,
        },
        ...Object.entries(assistedResetSubjects).map(([kind, id]) => ({
          id,
          username: "assisted-reset-" + kind,
          firstName: "Reset",
          lastName: "Fixture",
          email: "assisted-reset-" + kind + "@example.invalid",
          emailVerified: kind !== "unverified",
          enabled: true,
        })),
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
          email: verifiedEmail,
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
          clientId: resetClient,
          secret: resetSecret,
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
          baseUrl: origin + "/",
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
  await setAssistedResetPermissions();
  cluster = await startLocalDatabase(join(root, "db"), 54445);
  db = new pg.Client({ connectionString: cluster.url });
  await db.connect();
  const api = launch(process.execPath, ["backend/dist/main.js"], {
    NODE_ENV: "test",
    DASHBOARD_LOCAL: "0",
    PUBLIC_ORIGIN: origin,
    API_PORT: "54446",
    DATABASE_URL: cluster.url,
    OIDC_ISSUER: issuer,
    OIDC_CLIENT_ID: "dashboard",
    OIDC_CLIENT_SECRET: clientSecret,
    OIDC_ACCOUNT_ACTIONS: "keycloak",
    OIDC_PASSKEY_ENROLLMENT: "keycloak",
    OIDC_ACCOUNT_RECOVERY: "keycloak",
    OIDC_ASSISTED_PASSWORD_RESET: "keycloak",
    OIDC_ASSISTED_RESET_CLIENT_ID: resetClient,
    OIDC_ASSISTED_RESET_CLIENT_SECRET: resetSecret,
    OIDC_RECOVERY_EMAIL_CHANGE: "keycloak",
    OIDC_BACKCHANNEL_LOGOUT: "keycloak",
    OIDC_RP_LOGOUT: "keycloak",
    OIDC_MEMBERSHIP_MFA_ACR: "workspace-membership-mfa",
    INVITATION_MAIL_TOKEN_KEY: mailKey,
    NOTIFICATION_SMTP_FROM: "forma@example.invalid",
    NOTIFICATION_SMTP_URL: "smtp://127.0.0.1:" + mailbox.server.address().port,
    NODE_EXTRA_CA_CERTS: crt,
  });
  const web = testBrowser
    ? launch(
        process.execPath,
        [
          "frontend/node_modules/next/dist/bin/next",
          "start",
          "frontend",
          "--hostname",
          "127.0.0.1",
          "--port",
          "54447",
        ],
        {},
      )
    : null;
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
          port: web && !req.url.startsWith("/api/") ? 54447 : 54446,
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
  if (web) {
    await ready(web, origin);
    const { chromium } = await import("playwright");
    browser = await chromium.launch();
  }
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
  assert.equal(
    (await visit(securityActions + "passkey", "confirm=1")).status,
    401,
  );
  const {
    rows: [{ id: platformOwnerId }],
  } = await db.query(
    "INSERT INTO identities(issuer,subject,name) VALUES($1,$2,'Synthetic user') RETURNING id",
    [issuer, subject],
  );
  const deliveryAddress = async () => {
    await db.query("BEGIN");
    try {
      await db.query("SELECT set_config('app.user_id',$1,true)", [
        platformOwnerId,
      ]);
      const { rows } = await db.query(
        "SELECT address FROM notification_verified_addresses WHERE user_id=$1",
        [platformOwnerId],
      );
      return rows[0]?.address;
    } finally {
      await db.query("ROLLBACK");
    }
  };
  const login = await authenticate(true, true);
  assert.equal(login.result.status, 302);
  assert.equal(await deliveryAddress(), verifiedEmail);
  const session = login.result.cookies.find((c) =>
    c.startsWith("__Host-forma_session="),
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
    account_id: platformOwnerId,
    name: "Synthetic user",
    event_reminders: true,
    event_reminder_minutes: 15,
    event_quiet_hours: null,
    task_deadline_notices: true,
    calendar_notices: true,
    task_assignment_notices: true,
    finance_notices: true,
    timezone: "UTC",
    language: "it",
    avatar_color: "violet",
    version: 0,
    workspaces: [],
  });
  assert.equal(
    (await visit(origin + "/api/v1/platform/ownership")).status,
    403,
  );
  if (browser) {
    const { context } = await openRecoveryEmail(
      browser,
      origin,
      cookieJar.get(origin).get("__Host-forma_session"),
    );
    await context.close();
  }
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
  assert.equal(JSON.parse(detail.html).canEnrollPasskey, true);
  assert.equal(JSON.parse(detail.html).canChangeRecoveryEmail, true);
  assert.equal((await visit(login.url)).status, 401);

  const boundLoginUrl = origin + "/api/v1/auth/login?fresh=1&bind=1";
  const currentCookie = cookieJar.get(origin).get("__Host-forma_session");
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
  const taskWorkspace = randomUUID();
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
    await sessionFixture.query(
      "INSERT INTO workspaces(id,name) VALUES($1,'Task step-up fixture')",
      [taskWorkspace],
    );
    await sessionFixture.query(
      "INSERT INTO workspace_modules(workspace_id,module) VALUES($1,'projects'),($1,'tasks')",
      [taskWorkspace],
    );
    await sessionFixture.query(
      `INSERT INTO memberships(workspace_id,user_id,may_create_projects)
       SELECT $1,user_id,true FROM sessions WHERE digest=$2`,
      [taskWorkspace, hash(currentCookie)],
    );
  } finally {
    await sessionFixture.end();
  }
  const revokeOtherSessions = () =>
    visit(origin + "/api/v1/me/sessions/revoke-others", "confirm=1");
  assert.equal((await revokeOtherSessions()).status, 428);
  const taskWorkspacePath = origin + "/api/v1/workspaces/" + taskWorkspace;
  const project = await visit(
    taskWorkspacePath + "/projects",
    JSON.stringify({
      name: "Step-up project",
      category: "Test",
      color: "blue",
    }),
    "application/json",
  );
  assert.equal(project.status, 201);
  const { id: projectId } = JSON.parse(project.html);
  const createTaskBody = JSON.stringify({
    title: "Task after provider confirmation",
    description: "The same draft is retried after the session rotates.",
    project_id: projectId,
    due: "2030-01-10",
    priority: "Media",
    share_with_project: true,
  });
  const taskCreationKey = randomUUID();
  const submitSharedTask = () =>
    visit(taskWorkspacePath + "/tasks", createTaskBody, "application/json", {
      headers: { "Idempotency-Key": taskCreationKey },
    });
  assert.equal((await submitSharedTask()).status, 428);
  const boundLogin = await visit(boundLoginUrl);
  assert.equal(boundLogin.status, 302);
  const boundAuthorization = new URL(boundLogin.location);
  checkAuthorization(boundAuthorization, true);
  const boundCallback = callbackLocation(
    await providerLogin(boundAuthorization, true),
  );
  const sessionProfile = (value) =>
    visit(origin + "/api/v1/me", undefined, undefined, {
      headers: { cookie: "__Host-forma_session=" + value },
    });
  assert.equal((await sessionProfile(peerCookie)).status, 200);
  assert.equal((await visit(boundCallback)).status, 302);
  assert.equal((await sessionProfile(currentCookie)).status, 401);
  const shared = await submitSharedTask();
  assert.equal(shared.status, 201);
  const taskId = JSON.parse(shared.html).id;
  const replayedTask = await submitSharedTask();
  assert.equal(replayedTask.status, 201);
  assert.equal(JSON.parse(replayedTask.html).id, taskId);
  const sharedDetails = await visit(
    taskWorkspacePath + "/tasks/" + taskId + "/details",
  );
  assert.equal(sharedDetails.status, 200);
  assert.equal(JSON.parse(sharedDetails.html).shared, true);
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
  const previousSession = coreCookies.get("__Host-forma_session");
  coreCookies.delete("__Host-forma_session");
  assert.equal((await visit(updateCallback)).status, 401);
  coreCookies.set("__Host-forma_session", previousSession);
  assert.equal((await visit(updateCallback)).status, 302);
  assert.equal((await visit(updateCallback)).status, 401);
  const updatedSession = coreCookies.get("__Host-forma_session");
  assert.ok(previousSession !== updatedSession);
  coreCookies.set("__Host-forma_session", previousSession);
  assert.equal((await visit(origin + "/api/v1/me")).status, 401);
  coreCookies.set("__Host-forma_session", updatedSession);

  const realmHeaders = await fixtureRealmHeaders();
  const realmAdmin = new URL(issuer).origin + "/admin/realms/dashboard-test";
  async function readRealm(path) {
    const response = await visit(realmAdmin + path, undefined, undefined, {
      headers: realmHeaders,
    });
    assert.equal(response.status, 200);
    return JSON.parse(response.html);
  }
  const emailProfile = () => readRealm("/users/" + subject);
  const emailEvents = () =>
    readRealm("/events?type=UPDATE_EMAIL&user=" + subject);
  const actionTokenPath =
    new URL(issuer).pathname + "/login-actions/action-token";
  const providerEmailLink = (link) =>
    link.origin === new URL(issuer).origin && link.pathname === actionTokenPath;
  assert.equal((await emailProfile()).email, verifiedEmail);
  assert.equal((await emailEvents()).length, 0);
  const startEmail = mailbox.messages.length;
  async function pendingLink() {
    assert.equal(await deliveryAddress(), undefined);
    const pending = await emailProfile();
    assert.equal(pending.email, verifiedEmail);
    assert.equal(pending.emailVerified, true);
    assert.equal((await emailEvents()).length, 0);
    return receivedLink(replacementEmail, providerEmailLink, startEmail);
  }
  let verificationLink;
  if (browser) {
    verificationLink = await verifyRecoveryEmailInBrowser({
      browser,
      origin,
      issuer,
      token: updatedSession,
      username,
      password,
      freshOtp,
      replacementEmail,
      pendingLink,
    });
  } else {
    const emailAction = await startAction("recovery-email", "UPDATE_EMAIL");
    const emailForm = await followProviderRedirects(
      await providerLogin(emailAction, true),
    );
    const emailed = await followProviderRedirects(
      await visit(
        formAction(emailForm.html, "kc-update-email-form"),
        new URLSearchParams({ email: replacementEmail }).toString(),
      ),
    );
    assert.equal(emailed.status, 200);
    verificationLink = await pendingLink();
    const confirmed = await followProviderRedirects(
      await visit(verificationLink.href),
    );
    assert.equal(confirmed.status, 200);
    assert.match(confirmed.html, /Email updated/i);
    assert.ok(
      [...confirmed.html.matchAll(/href="([^"]+)"/g)].some(
        ([, href]) => href === origin + "/",
      ),
      "Email confirmation can return to the Forma home URL",
    );
  }
  assert.equal((await emailProfile()).email, replacementEmail);
  assert.equal((await emailProfile()).emailVerified, true);
  assert.equal((await emailEvents()).length, 1);
  assert.equal((await visit(verificationLink.href)).status, 400);
  assert.equal((await emailEvents()).length, 1);
  assert.equal((await visit(origin + "/api/v1/me")).status, 200);
  assert.equal(coreCookies.get("__Host-forma_session"), updatedSession);
  const recoverMailbox = mailbox.messages.length;
  await requestPasswordReset(verifiedEmail);
  assert.equal(mailbox.messages.length, recoverMailbox);
  await requestPasswordReset(replacementEmail);
  receivedLink(replacementEmail, providerEmailLink, recoverMailbox);

  const emailPendingBeforeCancel = mailbox.messages.length;
  const cancelEmail = await startAction("recovery-email", "UPDATE_EMAIL");
  const cancelEmailForm = await followProviderRedirects(
    await providerLogin(cancelEmail, true),
  );
  const cancelledCallback = callbackLocation(
    await followProviderRedirects(
      await visit(
        formAction(cancelEmailForm.html, "kc-update-email-form"),
        "cancel-aia=true",
      ),
    ),
  );
  assert.equal(
    new URL(cancelledCallback).searchParams.get("kc_action_status"),
    "cancelled",
  );
  const loginCookie = coreCookies.get("__Host-forma_login");
  coreCookies.delete("__Host-forma_session");
  assert.equal((await visit(cancelledCallback)).status, 401);
  assert.equal(coreCookies.has("__Host-forma_session"), false);
  assert.equal(coreCookies.get("__Host-forma_login"), loginCookie);
  coreCookies.set("__Host-forma_session", updatedSession);
  assert.equal((await visit(cancelledCallback)).status, 302);
  assert.equal((await visit(cancelledCallback)).status, 401);
  assert.equal(await deliveryAddress(), replacementEmail);
  assert.equal((await emailProfile()).email, replacementEmail);
  assert.equal((await emailEvents()).length, 1);
  assert.equal(mailbox.messages.length, emailPendingBeforeCancel);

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
    await owner.query("SELECT bootstrap_platform_owner($1)", [platformOwnerId]);
    await owner.query(
      "UPDATE sessions SET membership_mfa=false WHERE user_id=$1",
      [operator],
    );
    assert.equal(
      JSON.parse((await visit(origin + "/api/v1/me")).html)
        .platform_ownership_role,
      "owner",
    );
    assert.equal(
      (await visit(origin + "/api/v1/platform/ownership")).status,
      428,
    );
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
      "INSERT INTO workspace_settings_audit_readers(workspace_id,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour')",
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
  const confirmedOwnership = await visit(origin + "/api/v1/platform/ownership");
  assert.equal(confirmedOwnership.status, 200);
  assert.equal(JSON.parse(confirmedOwnership.html).owner.id, platformOwnerId);
  await verifyAssistedCredentialReset(ownerConfig, operator);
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
  const auditUrl =
    origin +
    "/api/v1/workspaces/" +
    workspace +
    "/admin/settings-audit?source=invitation_security";
  const operatorCookie = cookieJar.get(origin).get("__Host-forma_session");
  const denied = await claimInvitation(invited, "unprovisioned");
  assert.equal(denied.result.status, 403);
  assert.ok(
    !denied.result.cookies.some((cookie) =>
      cookie.startsWith("__Host-forma_session="),
    ),
  );
  assert.equal((await visit(denied.url)).status, 401);
  assert.equal(
    (await claimInvitation(invited, "unprovisioned")).result.status,
    403,
  );
  assert.equal(
    (await claimInvitation(unverified, "unverified-member")).result.status,
    403,
  );
  const capacityFixture = new pg.Client(ownerConfig);
  await capacityFixture.connect();
  try {
    await capacityFixture.query(
      "INSERT INTO workspace_member_limit_events(workspace_id,revision,member_limit,actor_id) VALUES($1,1,1,$2)",
      [workspace, platformOwnerId],
    );
    const full = await claimInvitation(invited, "invited-member");
    assert.equal(full.result.status, 403);
    assert.ok(
      !full.result.cookies.some((cookie) =>
        cookie.startsWith("__Host-forma_session="),
      ),
    );
    assert.equal((await visit(full.url)).status, 401);
    assert.equal(
      (
        await capacityFixture.query(
          "SELECT count(*)::int AS used FROM memberships WHERE workspace_id=$1",
          [workspace],
        )
      ).rows[0].used,
      1,
    );
    await capacityFixture.query(
      "INSERT INTO workspace_member_limit_events(workspace_id,revision,member_limit,actor_id) VALUES($1,2,NULL,$2)",
      [workspace, platformOwnerId],
    );
  } finally {
    await capacityFixture.end();
  }
  const accepted = await claimInvitation(invited, "invited-member");
  assert.equal(accepted.result.status, 302);
  assert.equal((await visit(accepted.url)).status, 401);
  assert.equal(
    (await postJson(invitationEntry, { token: invited })).status,
    403,
  );
  const newMember = JSON.parse((await visit(origin + "/api/v1/me")).html);
  const unconnectedSession = cookieJar.get(origin).get("__Host-forma_session");
  assert.deepEqual(newMember.workspaces, [
    { id: workspace, name: "Invitation fixture" },
  ]);
  assert.equal((await visit(invitationDirectory)).status, 403);
  assert.equal((await visit(auditUrl)).status, 403);
  const signal = await visit(auditUrl, undefined, undefined, {
    headers: { Cookie: "__Host-forma_session=" + operatorCookie },
  });
  assert.equal(signal.status, 200, signal.html);
  const { events: inviteEvents, next: auditNext } = JSON.parse(signal.html);
  assert.equal(inviteEvents.length, 1);
  assert.equal(auditNext, null);
  const [inviteEvent] = inviteEvents;
  assert.deepEqual(inviteEvent, {
    source: "invitation_security",
    occurred_at: inviteEvent.occurred_at,
    actor_name: null,
    target_name: null,
    change: { reason: "verified_recipient_mismatch" },
  });
  assert.ok(Number.isFinite(Date.parse(inviteEvent.occurred_at)));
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
  const previousMemberSession = cookieJar
    .get(origin)
    .get("__Host-forma_session");
  const offboardingWorkspace = randomUUID();
  const offboardingOperator = newMember.account_id;
  const departingMember = enrolledMember.account_id;
  const offboardingOperatorDigest = createHash("sha256")
    .update(unconnectedSession)
    .digest("hex");
  const offboardingDb = new pg.Client(ownerConfig);
  await offboardingDb.connect();
  try {
    await offboardingDb.query(
      "INSERT INTO workspaces(id,name) VALUES($1,'Offboarding OIDC fixture')",
      [offboardingWorkspace],
    );
    await offboardingDb.query(
      "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2),($1,$3)",
      [offboardingWorkspace, offboardingOperator, departingMember],
    );
    await offboardingDb.query(
      "INSERT INTO workspace_member_directory_readers(workspace_id,user_id) VALUES($1,$2)",
      [offboardingWorkspace, offboardingOperator],
    );
    await offboardingDb.query(
      "INSERT INTO workspace_membership_lifecycle_grants(workspace_id,operator_id,member_id) VALUES($1,$2,$3)",
      [offboardingWorkspace, offboardingOperator, departingMember],
    );
    const delegation =
      origin +
      "/api/v1/platform/offboarding-delegations/" +
      [offboardingWorkspace, offboardingOperator, departingMember].join("/");
    const granted = await visit(
      delegation,
      JSON.stringify({
        revision: 0,
        expected_expires_at: null,
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      }),
      "application/json",
      {
        method: "PUT",
        headers: {
          Cookie: "__Host-forma_session=" + operatorCookie,
          "Idempotency-Key": randomUUID(),
        },
      },
    );
    assert.equal(granted.status, 200, granted.html);
    const localRoot = origin + "/api/v1/workspaces/" + offboardingWorkspace;
    const path =
      localRoot + "/admin/members/" + departingMember + "/offboarding";
    const scope = {
      headers: { Cookie: "__Host-forma_session=" + unconnectedSession },
    };
    assert.equal((await visit(path, undefined, undefined, scope)).status, 428);
    // The test realm uses an explicit membership marker for steps that require the deployment ACR.
    await offboardingDb.query(
      "UPDATE sessions SET membership_mfa=true,authenticated_at=now() WHERE digest=$1",
      [offboardingOperatorDigest],
    );
    const preview = await visit(path, undefined, undefined, scope);
    assert.equal(preview.status, 200, preview.html);
    const { revision, fingerprint } = JSON.parse(preview.html);
    assert.equal((await visit(localRoot + "/overview")).status, 200);
    const completed = await visit(
      path,
      JSON.stringify({
        successor_id: null,
        revision,
        fingerprint,
      }),
      "application/json",
      {
        method: "PUT",
        headers: { ...scope.headers, "Idempotency-Key": randomUUID() },
      },
    );
    assert.equal(completed.status, 200, completed.html);
    assert.equal((await visit(localRoot + "/overview")).status, 403);
    assert.equal(
      (await visit(origin + "/api/v1/workspaces/" + workspace + "/overview"))
        .status,
      200,
    );
    const after = JSON.parse((await visit(origin + "/api/v1/me")).html);
    assert.deepEqual(after.workspaces, enrolledMember.workspaces);
    console.log(
      "PASS OIDC session retains access to the independent workspace after audited offboarding.",
    );
  } finally {
    await offboardingDb.end();
  }
  const withSession = (cookie) =>
    visit(origin + "/api/v1/me", undefined, undefined, {
      headers: { Cookie: "__Host-forma_session=" + cookie },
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
        headers: { Cookie: "__Host-forma_login=" + pendingState },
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
  if (browser) {
    assert.equal((await authenticate(true, true)).result.status, 302);
    const token = cookieJar.get(origin).get("__Host-forma_session");
    const { context: passkeyContext, page: passkeyPage } =
      await openRecoveryEmail(browser, origin, token);
    try {
      const authenticator = await passkeyContext.newCDPSession(passkeyPage);
      await authenticator.send("WebAuthn.enable");
      const { authenticatorId } = await authenticator.send(
        "WebAuthn.addVirtualAuthenticator",
        {
          options: {
            protocol: "ctap2",
            transport: "internal",
            hasResidentKey: true,
            hasUserVerification: true,
            isUserVerified: true,
            automaticPresenceSimulation: true,
          },
        },
      );
      await passkeyPage
        .getByRole("button", { name: "Aggiungi una passkey" })
        .press("Enter");
      await passkeyPage.waitForURL(
        (url) => url.origin === new URL(issuer).origin,
      );
      const authorization = new URL(passkeyPage.url());
      assert.equal(
        authorization.searchParams.get("kc_action"),
        "webauthn-register-passwordless",
      );
      checkAuthorization(authorization, true);
      const loginForm = passkeyPage.locator("#kc-form-login");
      await loginForm.locator('[name="username"]').fill(username);
      await loginForm.locator('[name="password"]').fill(password);
      await loginForm.locator('[type="submit"]').click();
      const factor = passkeyPage.locator("#kc-otp-login-form");
      await factor.locator('[name="otp"]').fill(await freshOtp());
      await factor.locator('[type="submit"]').click();
      passkeyPage.once(
        "dialog",
        (dialog) => void dialog.accept("Synthetic Dashboard passkey"),
      );
      const completed = passkeyPage.waitForResponse((response) =>
        response.url().startsWith(callback + "?"),
      );
      await passkeyPage.locator("#registerWebAuthn").click();
      const result = await completed;
      assert.equal(result.status(), 302);
      assert.equal(
        new URL(result.url()).searchParams.get("kc_action_status"),
        "success",
      );
      const { credentials } = await authenticator.send(
        "WebAuthn.getCredentials",
        { authenticatorId },
      );
      assert.equal(credentials.length, 1);
      assert.equal(credentials[0].isResidentCredential, true);
      const cookies = await passkeyContext.cookies(origin);
      assert.notEqual(
        cookies.find(({ name }) => name === "__Host-forma_session")?.value,
        token,
      );
      assert.equal(
        (await passkeyContext.request.get(origin + "/api/v1/me")).status(),
        200,
      );
      const realm = new URL(issuer).origin + "/admin/realms/dashboard-test";
      const enabled = await visit(
        realm,
        JSON.stringify({ browserFlow: "Forma passkey sign-in" }),
        "application/json",
        { method: "PUT", headers: await fixtureRealmHeaders() },
      );
      assert.equal(enabled.status, 204);
      await passkeyPage.waitForURL(/\/profilo\?.*section=access/);
      await passkeyContext.clearCookies();
      assert.equal(
        (await passkeyContext.request.get(origin + "/api/v1/me")).status(),
        401,
      );
      await passkeyPage.goto(origin + "/api/v1/auth/login?fresh=1");
      const signInButton = passkeyPage.locator("#authenticateWebAuthnButton");
      await signInButton.waitFor();
      let assertedCredential;
      authenticator.once("WebAuthn.credentialAsserted", ({ credential }) => {
        assertedCredential = credential.credentialId;
      });
      const [signedIn] = await Promise.all([
        passkeyPage.waitForResponse((response) =>
          response.url().startsWith(callback + "?"),
        ),
        signInButton.click(),
      ]);
      assert.equal(signedIn.status(), 302);
      assert.equal(assertedCredential, credentials[0].credentialId);
      const profile = await passkeyContext.request.get(origin + "/api/v1/me");
      assert.equal(profile.status(), 200);
      assert.equal((await profile.json()).account_id, platformOwnerId);
      console.log(
        "PASS Chromium Dashboard passkey enrollment and clean-session sign-in with a discoverable WebAuthn credential.",
      );
    } finally {
      await passkeyContext.close();
    }
  }
  console.log(
    "PASS real Keycloak sign-in, recovery, verified recovery email change, upstream logout and back-channel revocation, enrolment, SMTP invitation and credential actions.",
  );
} finally {
  if (browser) await browser.close();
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
