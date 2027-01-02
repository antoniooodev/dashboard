import { spawn, execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile, access } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { setTimeout as wait } from "node:timers/promises";
import EmbeddedPostgres from "embedded-postgres";
import {
  callsAvailable,
  chatRole,
  conversationSecrets,
  mediaServerCommand,
  prepareConversations,
  setColleague,
} from "./desktop-conversations.mjs";
import {
  prepareVaultDatabase,
  vaultEnvironment,
  vaultFolder,
  vaultPackaged,
  vaultSecrets,
} from "./desktop-vault.mjs";

const exec = promisify(execFile);
const directory = path.resolve(process.argv[2] ?? "");
const key = process.env.FORMA_DESKTOP_KEY;
const vaultKey = process.env.FORMA_DESKTOP_VAULT_KEY;
const apiPort = 55391;
// The pages are built with the addresses of these two services.
const chatPort = 55392;
if (
  !process.argv[2] ||
  ![key, vaultKey].every((value) => /^[a-f0-9]{64}$/.test(value ?? ""))
)
  throw new Error("Launch the local workspace from the Forma desktop app.");
if (process.platform !== "win32") process.umask(0o077);
await mkdir(directory, { recursive: true, mode: 0o700 });

const settingsPath = path.join(directory, "database.json");
let settings;
try {
  settings = JSON.parse(await readFile(settingsPath, "utf8"));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
  settings = {
    admin: randomBytes(32).toString("hex"),
    runtime: randomBytes(32).toString("hex"),
    account: randomUUID(),
    workspace: randomUUID(),
    startDate: new Date().toISOString().slice(0, 10),
  };
  await writeFile(settingsPath, JSON.stringify(settings), {
    flag: "wx",
    mode: 0o600,
  });
}
if (
  ![settings.admin, settings.runtime].every((value) =>
    /^[a-f0-9]{64}$/.test(value),
  )
)
  throw new Error("The local database configuration is invalid.");

async function availablePort(port = 0) {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const selected = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return selected;
}
await availablePort(apiPort);
const taken = new Set([apiPort, chatPort]);
async function freePort() {
  let port;
  do port = await availablePort();
  while (taken.has(port));
  taken.add(port);
  return port;
}
const chatOrigin = await availablePort(chatPort).then(
  () => `http://127.0.0.1:${chatPort}`,
  () => undefined,
);
const postgresPort = await freePort();
const webPort = await freePort();
const origin = `http://127.0.0.1:${webPort}`;
// Another host name makes another site, so the two pages stay apart.
const vaultOrigin = (await vaultPackaged())
  ? `http://localhost:${await freePort()}`
  : undefined;
const apiOrigin = `http://127.0.0.1:${apiPort}`;
const conversations = await conversationSecrets(directory);
const mediaPort = (await callsAvailable()) ? await freePort() : undefined;
const data = path.join(directory, "postgres");
let databaseDiagnostics = [];
const cluster = new EmbeddedPostgres({
  databaseDir: data,
  port: postgresPort,
  user: "desktop_owner",
  password: settings.admin,
  authMethod: "scram-sha-256",
  persistent: true,
  autoRehydrateSymlinks: false,
  postgresFlags: [
    "-h",
    "127.0.0.1",
    ...(process.platform !== "win32" ? ["-k", ""] : []),
  ],
  onLog(message) {
    const lines = message
      .split(/\r?\n/)
      .filter((line) => /\b(FATAL|PANIC|ERROR|HINT):/.test(line));
    databaseDiagnostics = [...databaseDiagnostics, ...lines].slice(-4);
  },
});
const ownerUrl = `postgresql://desktop_owner:${settings.admin}@127.0.0.1:${postgresPort}/postgres`;
const runtimeUrl = `postgresql://dashboard_runtime:${settings.runtime}@127.0.0.1:${postgresPort}/postgres`;
// Each service receives only the key that it checks.
const {
  FORMA_DESKTOP_KEY: _key,
  FORMA_DESKTOP_VAULT_KEY: _vaultKey,
  ...inherited
} = process.env;
const env = {
  ...inherited,
  NODE_ENV: "production",
  NEXT_TELEMETRY_DISABLED: "1",
};
const wall = pathToFileURL(path.resolve("scripts/loopback-only.mjs")).href;
const children = [];
let stopping = false,
  started = false,
  shutdown,
  preparingVault,
  databaseStarted = false;
const pgLog = path.join(directory, "postgres-startup.log");
const windows = process.platform === "win32";
const binaries = createRequire(
  createRequire(import.meta.url).resolve("embedded-postgres"),
);
let pgCtl;
function control(args, timeout = 40_000) {
  return new Promise((resolve, reject) => {
    // The background postmaster can inherit pipes from pg_ctl on Windows.
    // Wait for pg_ctl itself to exit; PostgreSQL logs to pgLog independently.
    const child = spawn(pgCtl, ["-D", data, ...args], {
      stdio: "ignore",
      windowsHide: true,
    });
    const operation = args.at(-1);
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`PostgreSQL ${operation} timed out.`));
    }, timeout);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else
        reject(
          new Error(`PostgreSQL ${operation} exited (${code ?? signal}).`),
        );
    });
  });
}
async function startDatabase() {
  console.log("FORMA_STAGE Starting local PostgreSQL");
  const platform = windows ? "windows" : process.platform;
  ({ pg_ctl: pgCtl } = await import(
    pathToFileURL(
      binaries.resolve(`@embedded-postgres/${platform}-${process.arch}`),
    ).href
  ));
  // Recover a private cluster left running after an interrupted desktop process.
  const active = await control(["status"]).then(
    () => true,
    () => false,
  );
  if (active) {
    databaseStarted = true;
    await stopDatabase();
  }
  // pg_ctl uses a restricted process token on Windows and provides a graceful
  // database shutdown and readiness check on every supported operating system.
  const options = `-h 127.0.0.1 -p ${postgresPort}` + (windows ? "" : " -k ''");
  try {
    await control(
      ["-l", pgLog, "-w", "-t", "90", "-o", options, "start"],
      100_000,
    );
    databaseStarted = true;
  } catch (error) {
    databaseStarted = await control(["status"]).then(
      () => true,
      () => false,
    );
    throw error;
  }
  console.log("FORMA_STAGE Local PostgreSQL is ready");
}
async function stopDatabase() {
  if (!databaseStarted) return;
  await control(["-w", "-t", "30", "-m", "fast", "stop"]);
  databaseStarted = false;
}
function requestStop(code = 0) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  if (started) void stop();
}
async function stop() {
  if (shutdown) return shutdown;
  shutdown = (async () => {
    await preparingVault;
    await Promise.all(
      children.map(async (child) => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const exited = new Promise((resolve) => child.once("exit", resolve));
        child.kill();
        // A service can wait for connections that nobody will use again. What
        // it saved is already in the database.
        const late = setTimeout(() => child.kill("SIGKILL"), 3_000);
        await exited;
        clearTimeout(late);
      }),
    );
    await stopDatabase();
    if (process.connected) process.disconnect();
  })();
  return shutdown;
}
process.on("message", (message) => {
  if (message?.type === "stop") requestStop();
  if (message?.type === "colleague")
    void invite(message.on === true, message.language);
  if (message?.type === "voice-over" && colleague?.connected)
    colleague.send(message);
});
process.on("disconnect", () => requestStop());
process.on("SIGINT", () => requestStop());
process.on("SIGTERM", () => requestStop());

function follow(child, failed) {
  children.push(child);
  child.once("error", failed);
  child.once("exit", () => {
    if (!stopping) failed();
  });
  return child;
}
function launch(
  args,
  childEnv,
  cwd,
  { failed = () => requestStop(1), stdio = "inherit" } = {},
) {
  return follow(
    spawn(process.execPath, ["--import", wall, ...args], {
      cwd,
      env: childEnv,
      stdio,
    }),
    failed,
  );
}
/** Without one of these services the rest of the workspace goes on. */
const without = (name) => () =>
  console.error(`FORMA_ERROR ${name} stopped. The workspace goes on.`);
function startConversations(privateEnv) {
  if (!chatOrigin) return without("The chat port is in use. The chat")();
  launch(
    ["backend/services/chat/server.mjs"],
    {
      ...privateEnv,
      CHAT_PORT: String(chatPort),
      CHAT_DATABASE_URL: `postgresql://${chatRole}:${conversations.chat}@127.0.0.1:${postgresPort}/postgres`,
      CHAT_PRESENCE_ENABLED: "1",
    },
    undefined,
    { failed: without("The chat") },
  );
  if (!mediaPort) return;
  const media = mediaServerCommand(conversations, mediaPort, mediaPort);
  follow(
    spawn(media.command, media.args, {
      env: { ...inherited, ...media.env },
      stdio: "inherit",
      windowsHide: true,
    }),
    without("The media server"),
  );
}

let colleague, welcome;
let inviting = Promise.resolve();
/** The simulated colleague writes, answers and calls while it is welcome. */
function invite(on, language) {
  inviting = inviting
    .then(async () => {
      if (stopping || !chatOrigin || on === welcome) return;
      welcome = on;
      if (!on) colleague?.kill();
      const db = cluster.getPgClient("postgres", "127.0.0.1");
      await db.connect();
      try {
        await setColleague(db, conversations, settings.workspace, on);
      } finally {
        await db.end();
      }
      if (!on || stopping) return;
      const child = launch(
        ["scripts/demo/colleague.mjs"],
        {
          ...env,
          FORMA_DESKTOP_KEY: key,
          DEMO_ORIGIN: origin,
          DEMO_API: apiOrigin,
          DEMO_CHAT: chatOrigin,
          DEMO_DATABASE_URL: ownerUrl,
          DEMO_MEMORY: path.join(directory, "colleague.json"),
          DEMO_WORKSPACE: settings.workspace,
          DEMO_OWNER: settings.account,
          DEMO_PEER: conversations.colleague,
          DEMO_LANGUAGE: language,
        },
        undefined,
        {
          stdio: ["ignore", "inherit", "inherit", "ipc"],
          failed: () => {
            if (colleague === child) colleague = undefined;
          },
        },
      );
      colleague = child;
      // Only the window of the app can take part in a call.
      child.on("message", (message) => {
        if (process.connected) process.send(message);
      });
    })
    .catch((error) =>
      console.error("FORMA_ERROR The colleague: " + error.message),
    );
  return inviting;
}
/** The workspace opens without waiting for the vault, and also without it. */
async function startVault() {
  const problem = (reason) => {
    if (stopping) return;
    console.error("FORMA_ERROR The vault stopped. " + reason);
    console.log("FORMA_VAULT_STOPPED");
  };
  try {
    const secrets = await vaultSecrets(directory);
    await prepareVaultDatabase(
      async (database) => {
        const client = cluster.getPgClient(database, "127.0.0.1");
        await client.connect();
        return client;
      },
      secrets,
      ["dashboard_runtime", chatRole],
    );
    if (stopping) return;
    launch(
      ["server.js"],
      {
        ...env,
        ...vaultEnvironment({
          secrets,
          key: vaultKey,
          origin: vaultOrigin,
          dashboard: origin,
          port: postgresPort,
        }),
      },
      vaultFolder,
      { failed: () => problem("") },
    );
    await ready(vaultOrigin, "/api/health/ready", vaultKey);
    if (!stopping) console.log("FORMA_VAULT_READY");
  } catch (error) {
    problem(error.message.replaceAll(/\b[a-f0-9]{64}\b/g, "[redacted]"));
  }
}
async function request(base, endpoint, { ownKey = key, ...options } = {}) {
  return fetch(base + endpoint, {
    ...options,
    headers: { "x-forma-desktop-key": ownKey, ...options.headers },
    signal: AbortSignal.timeout(2000),
    redirect: "error",
  });
}
async function ready(base, endpoint, ownKey) {
  for (let attempt = 0; attempt < 120 && !stopping; attempt++) {
    try {
      const response = await request(base, endpoint, { ownKey });
      if (response.ok) return;
    } catch {
      /* Wait for the process to start. */
    }
    await wait(250);
  }
  throw new Error("A local application service failed readiness.");
}

try {
  if (windows) {
    // PostgreSQL's restricted token needs the actual user's SID, including on elevated Windows runners.
    const { stdout } = await exec(
      "whoami.exe",
      ["/user", "/fo", "csv", "/nh"],
      { windowsHide: true },
    );
    const sid = stdout.match(/S-\d-\d+(?:-\d+)+/)?.[0];
    if (!sid) throw new Error("Cannot resolve the Windows account SID.");
    await exec("icacls.exe", [directory, "/grant", `*${sid}:(OI)(CI)F`, "/Q"], {
      windowsHide: true,
    });
  }
  if (
    !(await access(path.join(data, "PG_VERSION")).then(
      () => true,
      () => false,
    ))
  ) {
    console.log("FORMA_STAGE Initializing local PostgreSQL");
    await cluster.initialise();
  }
  await startDatabase();
  const db = cluster.getPgClient("postgres", "127.0.0.1");
  await db.connect();
  try {
    const result = await db.query(
      "SELECT 1 FROM pg_roles WHERE rolname='dashboard_runtime'",
    );
    if (!result.rowCount)
      await db.query(
        `CREATE ROLE dashboard_runtime LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${settings.runtime}'`,
      );
  } finally {
    await db.end();
  }
  console.log("FORMA_STAGE Applying local database migrations");
  await exec(process.execPath, ["backend/scripts/migrate-release.mjs"], {
    env: { ...env, MIGRATIONS_DATABASE_URL: ownerUrl },
  });
  const owner = cluster.getPgClient("postgres", "127.0.0.1");
  await owner.connect();
  try {
    await owner.query("BEGIN");
    await owner.query(
      "INSERT INTO identities(id,issuer,subject,name) VALUES($1::uuid,'forma-desktop',$1::uuid::text,'Profilo locale') ON CONFLICT(id) DO NOTHING",
      [settings.account],
    );
    const workspace = await owner.query(
      "INSERT INTO workspaces(id,name) VALUES($1,'Workspace locale') ON CONFLICT(id) DO NOTHING RETURNING id",
      [settings.workspace],
    );
    if (workspace.rowCount) {
      await owner.query(
        "INSERT INTO memberships(workspace_id,user_id,may_create_projects) VALUES($1,$2,true)",
        [settings.workspace, settings.account],
      );
      await owner.query(
        "INSERT INTO workspace_modules(workspace_id,module) SELECT $1,module FROM unnest(ARRAY['projects','tasks','calendar','notes','finance','warehouse']) AS module",
        [settings.workspace],
      );
      await owner.query(
        "INSERT INTO workspace_calendar_publishers(workspace_id,user_id) VALUES($1,$2)",
        [settings.workspace, settings.account],
      );
      await owner.query(
        "INSERT INTO workspace_member_directory_readers(workspace_id,user_id) VALUES($1,$2)",
        [settings.workspace, settings.account],
      );
    }
    await prepareConversations(owner, conversations, settings.workspace);
    await owner.query("COMMIT");
  } catch (error) {
    await owner.query("ROLLBACK");
    throw error;
  } finally {
    await owner.end();
  }
  if (stopping) {
    await stop();
  } else {
    if (vaultOrigin) {
      preparingVault = startVault();
      console.log("FORMA_VAULT " + vaultOrigin);
    }
    const privateEnv = {
      ...env,
      FORMA_DESKTOP_KEY: key,
      PUBLIC_ORIGIN: origin,
      DASHBOARD_STANDALONE: "1",
      FORMA_DESKTOP_ACCOUNT: settings.account,
    };
    startConversations(privateEnv);
    launch(["backend/dist/main.js"], {
      ...privateEnv,
      ...(vaultOrigin && { PERSONAL_VAULT_PREVIEW_ORIGIN: vaultOrigin }),
      DATABASE_URL: runtimeUrl,
      API_PORT: String(apiPort),
      ...(chatOrigin && { CHAT_SERVICE_ENABLED: "1" }),
      ...(chatOrigin &&
        mediaPort && {
          MEETINGS_SFU_URL: `http://127.0.0.1:${mediaPort}`,
          MEETINGS_API_KEY: conversations.mediaKey,
          MEETINGS_API_SECRET: conversations.mediaSecret,
        }),
    });
    await ready(apiOrigin, "/internal/health/ready");
    launch(
      [
        "node_modules/next/dist/bin/next",
        "start",
        "-H",
        "127.0.0.1",
        "-p",
        String(webPort),
      ],
      {
        ...env,
        ...(vaultOrigin && { PERSONAL_VAULT_PREVIEW_ORIGIN: vaultOrigin }),
        PUBLIC_ORIGIN: origin,
        CORE_API_ORIGIN: apiOrigin,
      },
      "frontend",
    );
    await ready(origin, "/api/v1/auth/mode");
    const seeded = path.join(directory, "starter-project-created");
    if (
      !(await access(seeded).then(
        () => true,
        () => false,
      ))
    ) {
      const login = await request(origin, "/api/v1/auth/local", {
        method: "POST",
        headers: { Origin: origin },
      });
      const token = login.headers
        .get("set-cookie")
        ?.match(/forma_session=([a-f0-9]{64})/)?.[1];
      if (login.status !== 201 || !token)
        throw new Error("Local account sign-in failed.");
      await exec(
        process.execPath,
        [
          "scripts/staging-seed-project.mjs",
          "--origin",
          origin,
          "--workspace",
          settings.workspace,
          "--start-date",
          settings.startDate,
        ],
        {
          env: {
            ...env,
            FORMA_DESKTOP_KEY: key,
            FORMA_STAGING_SESSION: token,
          },
        },
      );
      await writeFile(seeded, "1\n", { flag: "wx", mode: 0o600 });
    }
    started = true;
    if (stopping) await stop();
    else console.log("FORMA_READY " + origin);
  }
} catch (error) {
  const pgDetails = await readFile(pgLog, "utf8").then(
    (value) =>
      value
        .split(/\r?\n/)
        .filter((line) => /\b(FATAL|PANIC|ERROR|HINT):/.test(line))
        .slice(-4)
        .join(" "),
    () => databaseDiagnostics.join(" "),
  );
  let message = `${error?.message ?? "Database service exited before readiness."} ${pgDetails}`;
  for (const secret of [
    settings.admin,
    settings.runtime,
    conversations.chat,
    conversations.mediaSecret,
    key,
    vaultKey,
  ])
    message = message.replaceAll(secret, "[redacted]");
  console.error(
    "FORMA_ERROR " + message.replaceAll(/\s+/g, " ").slice(0, 1500),
  );
  process.exitCode = 1;
  stopping = true;
  await stop().catch(() => {});
}
