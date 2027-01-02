import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

const { Client } = createRequire(
  new URL("../backend/package.json", import.meta.url),
)("pg");

const output = join("output", "desktop", `${process.platform}-${process.arch}`);
const runtime =
  process.argv[2] ??
  join(
    output,
    (await readdir(output)).find(
      (name) =>
        name.endsWith("-unpacked") || name === "mac" || name.startsWith("mac-"),
    ),
    process.platform === "darwin"
      ? "Forma.app/Contents/Resources/runtime"
      : "resources/runtime",
  );
const node = resolve(
  runtime,
  process.platform === "win32" ? "node.exe" : "node",
);
assert.equal(
  execFileSync(node, ["--version"], { encoding: "utf8" }).trim(),
  "v24.24.0",
);
const directory = await mkdtemp(join(tmpdir(), "forma-runtime-test-"));
const key = randomBytes(32).toString("hex");
const vaultKey = randomBytes(32).toString("hex");
const environment = Object.fromEntries(
  Object.entries(process.env).filter(([name]) =>
    /^(PATH|HOME|USERPROFILE|USER|USERNAME|TMPDIR|TEMP|TMP|APPDATA|LOCALAPPDATA|SYSTEMROOT|WINDIR|COMSPEC|PROGRAMDATA|LANG|LC_ALL)$/i.test(
      name,
    ),
  ),
);
const child = spawn(node, ["scripts/desktop-standalone.mjs", directory], {
  cwd: runtime,
  env: {
    ...environment,
    FORMA_DESKTOP_KEY: key,
    FORMA_DESKTOP_VAULT_KEY: vaultKey,
  },
  stdio: ["ignore", "pipe", "pipe", "ipc"],
  windowsHide: true,
});
const exited = new Promise((resolve) => {
  child.once("exit", resolve);
  child.once("error", () => resolve(null));
});
try {
  let vault, vaultReady;
  const vaultAnswers = new Promise((resolve) => (vaultReady = resolve));
  const origin = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Bundled runtime did not start.")),
      240_000,
    );
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      if (line.startsWith("FORMA_STAGE ")) console.log(line);
      vault =
        line.match(/^FORMA_VAULT (http:\/\/localhost:\d+)$/)?.[1] ?? vault;
      if (/^FORMA_VAULT_(READY|STOPPED)$/.test(line))
        vaultReady(line === "FORMA_VAULT_READY");
      const address = line.match(
        /^FORMA_READY (http:\/\/127\.0\.0\.1:\d+)$/,
      )?.[1];
      if (address) {
        clearTimeout(timer);
        resolve(address);
      }
    });
    child.stderr.on("data", (chunk) => {
      const diagnostic = chunk
        .toString()
        .replaceAll(key, "[redacted]")
        .replaceAll(vaultKey, "[redacted]")
        .replaceAll(/\b[a-f0-9]{64}\b/gi, "[redacted]");
      if (diagnostic.trim()) console.error(diagnostic.slice(0, 4000));
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Bundled runtime exited (${code}).`));
    });
  });
  assert.equal((await fetch(origin + "/api/v1/auth/mode")).status, 403);
  const login = await fetch(origin + "/api/v1/auth/local", {
    method: "POST",
    headers: { Origin: origin, "X-Forma-Desktop-Key": key },
  });
  assert.equal(login.status, 201);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const profile = await fetch(origin + "/api/v1/me", {
    headers: { Cookie: cookie, "X-Forma-Desktop-Key": key },
  });
  assert.equal(profile.status, 200);
  assert.equal((await profile.json()).workspaces.length, 1);
  console.log(
    "PASS bundled Node runtime, private PostgreSQL and standalone account.",
  );

  // The vault answers only to the app, and the key of one service does not
  // open the other.
  assert.equal(await vaultAnswers, true, "The vault must start.");
  const visit = (path, headers = {}, method = "GET") =>
    fetch(vault + path, {
      method,
      headers: { Origin: vault, ...headers },
      redirect: "manual",
    });
  const opened = { "X-Forma-Desktop-Key": vaultKey };
  for (const path of [
    "/",
    "/en/dashboard/cassaforte",
    "/api/auth/session",
    "/api/vault/status",
    "/api/health/ready",
  ])
    for (const headers of [{}, { "X-Forma-Desktop-Key": key }])
      assert.equal((await visit(path, headers)).status, 403, path);
  assert.equal((await visit("/api/auth/local-vault", {}, "POST")).status, 403);
  assert.equal(
    (
      await fetch(origin + "/api/v1/auth/mode", {
        headers: { "X-Forma-Desktop-Key": vaultKey },
      })
    ).status,
    403,
  );
  assert.equal((await visit("/api/vault/status", opened)).status, 401);
  const session = await visit("/api/auth/local-vault", opened, "POST");
  assert.equal(session.status, 204);
  const status = await visit("/api/vault/status", {
    ...opened,
    Cookie: session.headers
      .getSetCookie()
      .map((line) => line.split(";")[0])
      .join("; "),
  });
  assert.equal(status.status, 200);
  assert.equal((await status.json()).setupRequired, true);

  // Two databases with two roles: neither service can read the other one.
  const secrets = async (name) => {
    const file = join(directory, name);
    if (process.platform !== "win32")
      assert.equal((await stat(file)).mode & 0o077, 0, name);
    return JSON.parse(await readFile(file, "utf8"));
  };
  const own = await secrets("database.json");
  const ofVault = await secrets("vault.json");
  const port = Number(
    (
      await readFile(join(directory, "postgres", "postmaster.pid"), "utf8")
    ).split("\n")[3],
  );
  const reach = async (user, secret, database) => {
    const client = new Client({
      host: "127.0.0.1",
      port,
      user,
      password: secret,
      database,
    });
    try {
      await client.connect();
      return "open";
    } catch (error) {
      return error.code;
    } finally {
      await client.end().catch(() => {});
    }
  };
  const denied = "42501";
  const dashboardRole = ["dashboard_runtime", own.runtime];
  const vaultRole = ["passwd_app", ofVault.runtime];
  assert.equal(await reach(...dashboardRole, "postgres"), "open");
  assert.equal(await reach(...dashboardRole, "vault"), denied);
  assert.equal(await reach(...vaultRole, "vault"), "open");
  assert.equal(await reach(...vaultRole, "postgres"), denied);
  console.log("PASS private vault service, key and database.");

  // The chat answers only to the app, and its role reads nothing by itself.
  const ofChat = await secrets("conversations.json");
  const chatRole = ["chat_service", ofChat.chat];
  assert.equal(await reach(...chatRole, "postgres"), "open");
  assert.equal(await reach(...chatRole, "vault"), denied);
  const reader = new Client({
    host: "127.0.0.1",
    port,
    user: chatRole[0],
    password: chatRole[1],
    database: "postgres",
  });
  reader.on("error", () => {});
  await reader.connect();
  const open = [];
  for (const table of ["sessions", "identities", "tasks", "workspaces"])
    await reader.query(`SELECT FROM ${table} LIMIT 1`).then(
      () => open.push(table),
      ({ code }) => assert.equal(code, denied, table),
    );
  await reader.end();
  assert.deepEqual(open, [], "The chat asks functions, never tables.");
  const { workspaces } = await (
    await fetch(origin + "/api/v1/me", {
      headers: { Cookie: cookie, "X-Forma-Desktop-Key": key },
    })
  ).json();
  const threads = (headers) =>
    fetch(
      `${origin}/api/chat/v1/workspaces/${workspaces[0].workspace_id ?? workspaces[0].id}/threads`,
      { headers: { Origin: origin, Cookie: cookie, ...headers } },
    );
  assert.equal((await threads({})).status, 403);
  assert.equal(
    (await threads({ "X-Forma-Desktop-Key": vaultKey })).status,
    403,
  );
  assert.equal((await threads({ "X-Forma-Desktop-Key": key })).status, 200);
  // Every service of the app listens on this computer only.
  if (process.platform === "darwin") {
    const processes = execFileSync("ps", ["-axo", "pid=,ppid="], {
      encoding: "utf8",
    })
      .trim()
      .split("\n")
      .map((line) => line.trim().split(/\s+/));
    const family = [String(child.pid)];
    for (const parent of family)
      for (const [pid, ppid] of processes)
        if (ppid === parent) family.push(pid);
    const listening = execFileSync(
      "lsof",
      ["-nP", "-a", "-p", family.join(","), "-iTCP", "-sTCP:LISTEN", "-Fn"],
      { encoding: "utf8" },
    )
      .split("\n")
      .filter((line) => line.startsWith("n"));
    assert.ok(listening.length >= 5, "The services must be found.");
    for (const address of listening)
      assert.match(address, /^n(127\.0\.0\.1|\[::1\]):/);
  }
  console.log("PASS private messages and calls, on this computer only.");
} finally {
  if (child.connected) child.send({ type: "stop" });
  await exited;
  await rm(directory, { recursive: true, force: true });
}
