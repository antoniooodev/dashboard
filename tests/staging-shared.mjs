import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chromium } from "playwright";
import { Secret, TOTP } from "otpauth";

const [accountsPath, dockerContext, evidencePath] = process.argv.slice(2);
assert.ok(
  accountsPath && dockerContext && evidencePath,
  "Provide fixture config, Docker context and evidence file paths",
);
const { origin, issuer, accounts, workspaces, startDate } = JSON.parse(
  await readFile(accountsPath, "utf8"),
);
const [owner, alpha, beta, unknown] = accounts;
const browser = await chromium.launch({ headless: true });
const client = () =>
  browser.newContext({
    extraHTTPHeaders: { "ngrok-skip-browser-warning": "1" },
  });
const evidence = { origin, checks: [], projects: [] };
function passed(label) {
  evidence.checks.push(label);
  console.log(label + " passed");
}
async function profile(ctx, expected) {
  const response = await ctx.request.get(origin + "/api/v1/me");
  assert.equal(response.status(), expected);
  return expected === 200 ? response.json() : null;
}
async function login(account, { mfa = false, invite, expected = 200 } = {}) {
  const ctx = await client();
  const page = await ctx.newPage();
  const options = { waitUntil: "domcontentloaded", timeout: 45000 };
  if (invite) {
    await page.goto(invite, options);
    await page.getByRole("button", { name: "Accedi per accettare" }).click();
  } else {
    await page.goto(
      origin + "/api/v1/auth/login" + (mfa ? "?fresh=1&membership=1" : ""),
      options,
    );
  }
  await page.locator("#username").fill(account.username);
  await page.locator("#password").fill(account.password);
  await page.locator("#kc-login").click();
  if (mfa) {
    await page
      .locator("#otp")
      .fill(new TOTP({ secret: Secret.fromBase32(account.otp) }).generate());
    await page.locator("#kc-login").click();
  }
  await page.waitForURL(
    (url) =>
      !url.pathname.startsWith("/idp/") &&
      (expected !== 200 || !url.pathname.includes("/auth/callback")),
    options,
  );
  return { ctx, page, me: await profile(ctx, expected) };
}
async function request(ctx, path, status, method = "GET", data) {
  const response = await ctx.request.fetch(origin + "/api/v1/" + path, {
    method,
    data,
    headers: { Origin: origin },
  });
  assert.equal(response.status(), status, method + " " + path);
  return response;
}
function grantProjectCreation(account, workspace, user) {
  const result = spawnSync(
    "docker",
    [
      "--context",
      dockerContext,
      "exec",
      "-i",
      "forma-staging-database-1",
      "psql",
      "-qAt",
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      "release_owner",
      "-d",
      "forma",
      "-v",
      "workspace=" + workspace.id,
      "-v",
      "user=" + user,
      "-v",
      "issuer=" + issuer,
      "-v",
      "subject=" + account.id,
    ],
    {
      encoding: "utf8",
      input: `UPDATE memberships m SET may_create_projects=true FROM identities i WHERE m.workspace_id=:'workspace'::uuid AND m.user_id=:'user'::uuid AND m.active AND i.id=m.user_id AND i.issuer=:'issuer' AND i.subject=:'subject' RETURNING m.user_id;`,
    },
  );
  assert.equal(result.status, 0, "Fixture creation grant failed");
  assert.equal(result.stdout.trim(), user);
}
async function seed(ctx, workspace) {
  const cookie = (await ctx.cookies()).find(
    ({ name }) => name === "__Host-forma_session",
  );
  assert.ok(cookie);
  const result = spawnSync(
    process.execPath,
    [
      "scripts/staging-seed-project.mjs",
      "--origin",
      origin,
      "--workspace",
      workspace.id,
      "--start-date",
      startDate,
    ],
    {
      env: { ...process.env, FORMA_STAGING_SESSION: cookie.value },
      encoding: "utf8",
      timeout: 90000,
    },
  );
  assert.equal(
    result.status,
    0,
    "Project seed failed: " + result.stderr.slice(0, 1000),
  );
  return JSON.parse(result.stdout);
}
try {
  const denied = await login(unknown, { expected: 401 });
  await denied.ctx.close();
  passed("Uninvited identity denied");
  const ordinary = await login(owner);
  const invitationPath = (workspace) =>
    "workspaces/" + workspace.id + "/admin/invitations";
  await request(ordinary.ctx, invitationPath(workspaces[0]), 428, "POST", {
    email: alpha.email,
  });
  await ordinary.ctx.close();
  passed("Invitation requires recent MFA");
  const operator = await login(owner, { mfa: true });
  passed("Real Keycloak MFA");
  const members = [];
  for (const [index, account] of [alpha, beta].entries()) {
    const workspace = workspaces[index];
    const invite = await (
      await request(operator.ctx, invitationPath(workspace), 201, "POST", {
        email: account.email,
      })
    ).json();
    if (index === 0) {
      const mismatch = await login(unknown, {
        invite: invite.url,
        expected: 401,
      });
      await mismatch.ctx.close();
      passed("Invitation email mismatch denied");
    }
    const member = await login(account, { invite: invite.url });
    assert.deepEqual(member.me.workspaces, [workspace]);
    await request(member.ctx, "auth/invitation", 403, "POST", {
      token: new URL(invite.url).hash.slice(1),
    });
    await request(member.ctx, invitationPath(workspace), 403);
    passed(account.username + " accepted single-use workspace invitation");
    grantProjectCreation(account, workspace, member.me.account_id);
    const project = await seed(member.ctx, workspace);
    const path =
      "workspaces/" +
      workspace.id +
      "/projects/" +
      project.project_id +
      "/details";
    const details = await (await request(member.ctx, path, 200)).json();
    assert.equal(details.can_edit, true);
    await request(member.ctx, path, 200, "PUT", {
      ...details,
      name: "Progetto di collaudo Forma — verifica modifica",
    });
    assert.deepEqual(await seed(member.ctx, workspace), project);
    const edited = await (await request(member.ctx, path, 200)).json();
    assert.equal(edited.name, "Progetto di collaudo Forma — verifica modifica");
    await request(member.ctx, path, 200, "PUT", {
      ...edited,
      name: details.name,
    });
    passed(account.username + " project edit and seed replay");
    await member.page
      .getByRole("navigation", { name: "Navigazione principale" })
      .getByRole("button", { name: "Progetti", exact: true })
      .click();
    await member.page
      .getByText(details.name, { exact: true })
      .filter({ visible: true })
      .first()
      .waitFor({ timeout: 30000 });
    passed(account.username + " project visible in the dashboard");
    members.push(member);
    evidence.projects.push(project);
  }
  const first = workspaces[0];
  const firstPath = "workspaces/" + first.id;
  const projectPath =
    firstPath + "/projects/" + evidence.projects[0].project_id + "/details";
  await request(members[1].ctx, firstPath + "/overview", 403);
  await request(members[1].ctx, projectPath, 403);
  await request(
    members[0].ctx,
    "workspaces/" + workspaces[1].id + "/overview",
    403,
  );
  const operatorDetails = await operator.ctx.request.get(
    origin + "/api/v1/" + projectPath,
  );
  if (operatorDetails.status() === 200)
    assert.equal((await operatorDetails.json()).can_edit, false);
  else assert.equal(operatorDetails.status(), 404);
  passed("Cross-tenant and same-tenant project privileges");
  const note = await (
    await request(members[0].ctx, firstPath + "/notes", 201, "POST", {
      title: "Collaudo storage",
      content: "Synthetic provider verification",
    })
  ).json();
  const attachment =
    firstPath + "/notes/" + note.id + "/attachments/" + randomUUID();
  const body = "Synthetic staging storage verification";
  const payload = (value) => ({
    filename: "collaudo.txt",
    data: Buffer.from(value).toString("base64"),
  });
  await request(members[0].ctx, attachment, 200, "PUT", payload(body));
  assert.equal(
    await (await request(members[0].ctx, attachment, 200)).text(),
    body,
  );
  await request(members[1].ctx, attachment, 403);
  await request(operator.ctx, attachment, 404);
  passed("Real S3 round-trip and private attachment access");
  const signature = [
    "X5O!P%@AP[4",
    "\\PZX54(P^)7CC)7}",
    "$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!",
    "$H+H*",
  ].join("");
  const blocked =
    firstPath + "/notes/" + note.id + "/attachments/" + randomUUID();
  await request(members[0].ctx, blocked, 400, "PUT", payload(signature));
  await request(members[0].ctx, blocked, 404);
  passed("Real ClamAV rejects EICAR test signature");
  const chatPath = origin + "/api/chat/v1/" + firstPath + "/threads";
  const headers = { Origin: origin };
  const created = await members[0].ctx.request.post(chatPath, {
    headers,
    data: { id: randomUUID(), members: [operator.me.account_id] },
  });
  assert.equal(created.status(), 201);
  const thread = chatPath + "/" + (await created.json()).id;
  const message = "Verifica sintetica del servizio Chat";
  const sent = await members[0].ctx.request.post(thread + "/messages", {
    headers,
    data: { id: randomUUID(), body: message },
  });
  assert.equal(sent.status(), 201);
  const received = await operator.ctx.request.get(thread);
  assert.equal(received.status(), 200);
  assert.ok(
    (await received.json()).messages.some(({ body }) => body === message),
  );
  assert.ok(
    [403, 404].includes((await members[1].ctx.request.get(thread)).status()),
  );
  passed("Real Chat delivery and cross-tenant access denial");
} finally {
  await browser.close();
  await writeFile(evidencePath, JSON.stringify(evidence, null, 2) + "\n", {
    mode: 0o600,
  });
}
