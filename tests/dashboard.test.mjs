import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import pg from "pg";
import { startLocalDatabase } from "../scripts/local-database.mjs";

const origin = "http://127.0.0.1:54319";
let cluster,
  directory,
  child,
  client,
  tokenA,
  tokenB,
  workspace,
  second,
  userA,
  userB;
function api(path, token, method = "GET", body, from = origin) {
  return fetch(origin + "/api/v1/" + path, {
    method,
    headers: {
      Origin: from,
      "Content-Type": "application/json",
      Cookie: token || "",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}
async function signup() {
  const response = await api("auth/local", null, "POST");
  assert.equal(response.status, 201);
  return response.headers.get("set-cookie").split(";")[0];
}
before(async () => {
  directory = await mkdtemp(join(tmpdir(), "forma-test-"));
  cluster = await startLocalDatabase(directory, 54318);
  client = new pg.Client({ connectionString: cluster.url });
  await client.connect();
  child = spawn(process.execPath, ["apps/api/dist/main.js"], {
    env: {
      ...process.env,
      DATABASE_URL: cluster.url,
      NODE_ENV: "test",
      DASHBOARD_LOCAL: "1",
      API_PORT: "54319",
      PUBLIC_ORIGIN: origin,
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  for (let i = 0; i < 100; i++) {
    if (
      await api("auth/mode").then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    await wait(100);
  }
  tokenA = await signup();
  tokenB = await signup();
  const profile = await (await api("me", tokenA)).json();
  [workspace, second] = profile.workspaces.map((w) => w.id);
  const users = await client.query(
    "SELECT user_id FROM memberships WHERE workspace_id=$1",
    [workspace],
  );
  userA = users.rows[0].user_id;
  userB = (
    await client.query("SELECT id FROM identities WHERE id<>$1", [userA])
  ).rows[0].id;
});
after(async () => {
  if (child && child.exitCode === null) {
    const done = new Promise((resolve) => child.once("exit", resolve));
    child.kill();
    await done;
  }
  if (client) await client.end();
  if (cluster) await cluster.stop();
  if (directory) await rm(directory, { recursive: true, force: true });
});

test("AC-03 · overview, mutations and RLS require both membership and correct resource scope", async () => {
  const route = "workspaces/" + workspace;
  assert.equal((await api(route + "/overview")).status, 401);
  assert.equal((await api(route + "/overview", tokenB)).status, 403);
  const data = await (await api(route + "/overview", tokenA)).json();
  assert.equal(data.projects.length, 4);
  assert.equal(data.tasks.length, 40);
  assert.equal(data.trend.length, 14);
  assert.equal((await client.query("SELECT id FROM tasks")).rowCount, 0);
  const sample = data.tasks[0];
  assert.equal(
    (
      await api(
        "workspaces/" + second + "/tasks/" + sample.id,
        tokenA,
        "PATCH",
        { done: true, version: sample.version },
      )
    ).status,
    404,
  );
  const newTask = {
    project_id: sample.project_id,
    title: "Controllo",
    due: "2026-11-18",
    priority: "Media",
  };
  assert.equal(
    (await api("workspaces/" + second + "/tasks", tokenA, "POST", newTask))
      .status,
    404,
  );
  assert.equal(
    (
      await api(
        route + "/tasks",
        tokenA,
        "POST",
        newTask,
        "https://untrusted.invalid",
      )
    ).status,
    403,
  );
});

test("AC-05 · project and task persist, counters and optimistic version reflect the write", async () => {
  const route = "workspaces/" + workspace;
  const project = await (
    await api(route + "/projects", tokenA, "POST", {
      name: "Test",
      category: "QA",
      color: "teal",
    })
  ).json();
  const draft = {
    title: "Verifica persistente",
    project_id: project.id,
    priority: "Alta",
    due: "2026-11-20",
  };
  const created = await api(route + "/tasks", tokenA, "POST", draft);
  assert.equal(created.status, 201);
  const task = await created.json();
  const change = () =>
    api(route + "/tasks/" + task.id, tokenA, "PATCH", {
      version: 1,
      done: true,
    });
  const writes = await Promise.all([change(), change()]);
  assert.deepEqual(writes.map((r) => r.status).sort(), [200, 409]);
  const result = await (await api(route + "/overview", tokenA)).json();
  assert.equal(result.projects.find((p) => p.id === project.id).completed, 1);
  assert.equal(result.tasks.find((t) => t.id === task.id).done, true);
  assert.equal(
    (
      await api(route + "/tasks", tokenA, "POST", {
        ...draft,
        due: "2026-02-31",
      })
    ).status,
    400,
  );
});

test("Private tasks remain hidden from an active same-workspace peer", async () => {
  await client.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [workspace, userB],
  );
  const response = await api("workspaces/" + workspace + "/overview", tokenB);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.ok(data.projects.length);
  assert.deepEqual(data.tasks, []);
  assert.ok(data.projects.every((p) => p.total === 0));
  assert.ok(data.trend.every((d) => d.opened === 0 && d.closed === 0));
});
test("Logout revokes the server session", async () => {
  assert.equal((await api("auth/logout", tokenA, "POST")).status, 204);
  assert.equal((await api("me", tokenA)).status, 401);
  assert.equal((await api("me", tokenB)).status, 200);
});
