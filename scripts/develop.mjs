import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { homedir } from "node:os";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import { setTimeout as wait } from "node:timers/promises";

const productionWeb = process.argv.includes("--production-web");
const port = Number(process.env.PORT || 3100),
  apiPort = Number(process.env.API_PORT || 4311),
  chatPort = Number(process.env.CHAT_PORT || 4331),
  postgresPort = Number(process.env.PGPORT || 55431);
if (process.env.NODE_ENV === "production")
  throw new Error("Use a provisioned database and OIDC for production.");
const apiOrigin = "http://127.0.0.1:" + apiPort,
  origin = "http://127.0.0.1:" + port;
const databaseDirectory = path.resolve(".local");
const ports = [
  ["PORT", port],
  ["API_PORT", apiPort],
  ["CHAT_PORT", chatPort],
  ["PGPORT", postgresPort],
];
const portNumbers = ports.map(([, number]) => number);
if (
  portNumbers.some(
    (number) => !Number.isInteger(number) || number < 1 || number > 65535,
  ) ||
  new Set(portNumbers).size !== portNumbers.length
)
  throw new Error(
    "PORT, API_PORT, CHAT_PORT and PGPORT must be distinct valid TCP ports.",
  );

function portInUse(number) {
  const server = createServer();
  return new Promise((resolve, reject) => {
    server.once("error", (error) => {
      if (error.code === "EADDRINUSE") resolve(true);
      else reject(error);
    });
    server.listen(number, "127.0.0.1", () =>
      server.close(() => resolve(false)),
    );
  });
}

async function localApiReady(base) {
  try {
    const response = await fetch(base + "/api/v1/auth/mode", {
      signal: AbortSignal.timeout(1200),
      redirect: "error",
    });
    return response.ok && (await response.json()).local === true;
  } catch {
    return false;
  }
}

async function usesThisDatabase() {
  try {
    const content = await readFile(
      path.join(databaseDirectory, "postgres", "postmaster.pid"),
      "utf8",
    );
    const [pid, directory, , runningPort] = content.split("\n");
    if (
      directory !== path.join(databaseDirectory, "postgres") ||
      Number(runningPort) !== postgresPort
    )
      return false;
    if (!/^[1-9][0-9]*$/.test(pid)) return false;
    process.kill(Number(pid), 0);
    return true;
  } catch {
    return false;
  }
}

const occupied = await Promise.all(portNumbers.map(portInUse));
if (
  !productionWeb &&
  occupied[0] &&
  occupied[1] &&
  occupied[3] &&
  (await usesThisDatabase())
) {
  const [webReady, apiReady] = await Promise.all([
    localApiReady(origin),
    localApiReady(apiOrigin),
  ]);
  if (webReady && apiReady) {
    console.log("Dashboard already running: " + origin);
    console.log(
      "To load updated server code, stop it with Ctrl+C in its window, then start it again.",
    );
    process.exit(0);
  }
}
const conflicts = ports
  .filter((_configuration, index) => occupied[index])
  .map(([setting, number]) => setting + "=" + number);
if (conflicts.length)
  throw new Error(
    "Local ports already in use: " +
      conflicts.join(", ") +
      ". Stop the other process or change those port settings.",
  );

async function readLocalSettings(file) {
  try {
    return parseEnv(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return {};
  }
}

const [savedAttachmentSettings, savedMeetingSettings, savedVaultSettings] =
  await Promise.all([
    readLocalSettings(".local/attachment-api.env"),
    readLocalSettings(".local/meetings-api.env"),
    readLocalSettings(".local/vault-preview.env"),
  ]);
const env = {
  ...process.env,
  NODE_ENV: "development",
  DASHBOARD_LOCAL: "1",
  API_PORT: String(apiPort),
  PUBLIC_ORIGIN: origin,
  CORE_API_ORIGIN: apiOrigin,
  CHAT_API_ORIGIN: "http://127.0.0.1:" + chatPort,
  NEXT_TELEMETRY_DISABLED: "1",
};
delete env.CHAT_DATABASE_URL;
const previewOrigin = "http://localhost:" + (env.VAULT_PREVIEW_PORT ?? 55336);
// The Vault saves its address after a first complete start. From then on it
// starts with the application, unless a copy already answers.
let startVault = false;
if (
  env.PERSONAL_VAULT_PREVIEW_ORIGIN === undefined &&
  savedVaultSettings.PERSONAL_VAULT_PREVIEW_ORIGIN === previewOrigin
) {
  env.PERSONAL_VAULT_PREVIEW_ORIGIN = previewOrigin;
  startVault = !(await portInUse(Number(new URL(previewOrigin).port)));
}
const meetingKeys = [
  "MEETINGS_SFU_URL",
  "MEETINGS_API_KEY",
  "MEETINGS_API_SECRET",
];
const meetingSettings = {};
const meetingsHealthPort = env.MEETINGS_WORKER_HEALTH_PORT;
delete env.MEETINGS_WORKER_HEALTH_PORT;
delete env.MEETINGS_WORKER_DATABASE_URL;
for (const key of meetingKeys) {
  const value = env[key] ?? savedMeetingSettings[key];
  if (value) meetingSettings[key] = value;
  delete env[key];
}
const enableMeetingFixtures = meetingKeys.every((key) => meetingSettings[key]);
const attachmentSettings = {};
const vaultBridgeSettings = {
  VAULT_CORE_BRIDGE_TOKEN: env.VAULT_CORE_BRIDGE_TOKEN,
  VAULT_CORE_BRIDGE_ISSUER: env.VAULT_CORE_BRIDGE_ISSUER,
};
delete env.VAULT_CORE_BRIDGE_TOKEN;
delete env.VAULT_CORE_BRIDGE_ISSUER;
delete env.AUTH_TRUSTED_CLIENT_IP_KEY;
const invitationMailTokenKey = env.INVITATION_MAIL_TOKEN_KEY;
for (const key of [
  "INVITATION_MAIL_TOKEN_KEY",
  "INVITATION_MAIL_DATABASE_URL",
  "INVITATION_MAIL_FROM",
  "INVITATION_SMTP_URL",
])
  delete env[key];
for (const key of [
  "S3_ENDPOINT",
  "S3_BUCKET",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
  "CLAMAV_HOST",
  "CLAMAV_PORT",
]) {
  const value = env[key] ?? savedAttachmentSettings[key];
  if (value) attachmentSettings[key] = value;
  delete env[key];
}
const { startLocalDatabase } =
  await import("../backend/scripts/local-database.mjs");
const db = await startLocalDatabase(databaseDirectory, postgresPort, {
  enableMeetingFixtures,
  enableChat: true,
});
const children = [];
let stopping = false;
let storageStarted;
async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill();
  const alive = () =>
    children.filter(
      ({ exitCode, signalCode }) => exitCode === null && !signalCode,
    );
  await Promise.race([
    Promise.all(alive().map((child) => once(child, "exit"))),
    wait(5_000),
  ]);
  // The media server waits for its calls to end. If it stayed, the next start
  // would find its port taken and leave the calls without a server.
  for (const child of alive()) child.kill("SIGKILL");
  await db.stop();
  if (storageStarted) {
    await storageStarted;
    // It takes several seconds, so it goes on after this process.
    spawn("colima", ["stop", "--profile", storageProfile], {
      detached: true,
      stdio: "ignore",
    })
      .once("error", () => undefined)
      .unref();
  }
  process.exit(code);
}
function launch(args, environment = env, required = true, cwd = undefined) {
  const child = spawn(process.execPath, args, {
    cwd,
    env: environment,
    stdio: "inherit",
  });
  children.push(child);
  child.once("exit", (code) => {
    if (required) void stop(code ?? 1);
    else if (!stopping) console.error("A background worker stopped.");
  });
}
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());
async function compile(args, environment, cwd) {
  const child = spawn(process.execPath, args, {
    cwd,
    env: environment,
    stdio: "inherit",
  });
  children.push(child);
  const code = await new Promise((resolve) => {
    child.once("exit", resolve);
    child.once("error", () => resolve(1));
  });
  if (code !== 0) await stop(1);
}
await compile(
  ["backend/node_modules/typescript/bin/tsc", "-p", "backend"],
  env,
);
const webEnv = productionWeb ? { ...env, NODE_ENV: "production" } : env;
if (productionWeb) {
  await compile(
    ["node_modules/next/dist/bin/next", "build", "--webpack"],
    webEnv,
    "frontend",
  );
}
launch(["backend/dist/main.js"], {
  ...env,
  ...attachmentSettings,
  ...meetingSettings,
  ...vaultBridgeSettings,
  LOCAL_MEETINGS_FIXTURES: enableMeetingFixtures ? "1" : "0",
  LOCAL_CHAT_FIXTURES: "1",
  CHAT_SERVICE_ENABLED: "1",
  MEETINGS_DURABLE_WORKER: enableMeetingFixtures ? "1" : "0",
  INVITATION_MAIL_TOKEN_KEY: invitationMailTokenKey,
  CALENDAR_FEED_KEY: env.CALENDAR_FEED_KEY ?? db.calendarFeedKey,
  DATABASE_URL: db.url,
});
launch(
  ["backend/services/chat/server.mjs"],
  {
    PATH: process.env.PATH,
    NODE_ENV: "development",
    PUBLIC_ORIGIN: origin,
    CHAT_PORT: String(chatPort),
    CHAT_DATABASE_URL: db.chatUrl,
    CHAT_PRESENCE_ENABLED: process.env.CHAT_PRESENCE_ENABLED ?? "1",
  },
  false,
);
if (enableMeetingFixtures) {
  launch(
    ["backend/services/meetings/worker.mjs"],
    {
      ...env,
      ...meetingSettings,
      MEETINGS_WORKER_DATABASE_URL: db.meetingsWorkerUrl,
      MEETINGS_WORKER_HEALTH_PORT: meetingsHealthPort,
    },
    false,
  );
}
if (startVault) {
  const vault = spawn(
    process.execPath,
    ["backend/services/vault/preview.mjs"],
    { env, stdio: ["ignore", "ignore", "inherit"] },
  );
  children.push(vault);
  vault.once("exit", () => {
    if (!stopping)
      console.warn("The Vault stopped. Run pnpm dev:vault to see why.");
  });
  console.log("The Vault is starting and takes about a minute.");
}
// Files need object storage and an antivirus. A saved Colima profile can hold
// both. It starts when nothing answers yet, and stops with the application.
const storageProfile = savedAttachmentSettings.LOCAL_STORAGE_PROFILE;
const storageContainers = (
  savedAttachmentSettings.LOCAL_STORAGE_CONTAINERS ?? ""
)
  .split(",")
  .filter(Boolean);
if (
  storageProfile &&
  [storageProfile, ...storageContainers].every((name) =>
    /^[a-z0-9][a-z0-9-]{0,60}$/.test(name),
  ) &&
  attachmentSettings.S3_ENDPOINT &&
  new URL(attachmentSettings.S3_ENDPOINT).hostname === "127.0.0.1" &&
  !(await portInUse(Number(new URL(attachmentSettings.S3_ENDPOINT).port)))
) {
  const run = (command, args, environment = process.env) =>
    new Promise((resolve) => {
      const child = spawn(command, args, { env: environment, stdio: "ignore" });
      child.once("error", () => resolve(false));
      child.once("exit", (code) => resolve(code === 0));
    });
  // The Docker context and the SSH settings of this computer stay as they are.
  storageStarted = run("colima", [
    "start",
    "--profile",
    storageProfile,
    "--activate=false",
    "--ssh-config=false",
  ])
    .then(
      (started) =>
        started &&
        run("docker", ["start", ...storageContainers], {
          ...process.env,
          DOCKER_HOST: `unix://${homedir()}/.colima/${storageProfile}/docker.sock`,
        }),
    )
    .then((started) => {
      if (!started && !stopping)
        console.warn("Files are off: the local storage did not start.");
    });
  console.log("The storage of files is starting and takes about a minute.");
}
// Calls need LiveKit. Use the copy on this computer when nothing answers yet.
if (enableMeetingFixtures) {
  const sfu = new URL(meetingSettings.MEETINGS_SFU_URL);
  const sfuPort = Number(sfu.port);
  if (sfu.hostname === "127.0.0.1" && !(await portInUse(sfuPort))) {
    const media = spawn(
      "livekit-server",
      [
        "--bind=127.0.0.1",
        "--node-ip=127.0.0.1",
        "--config-body=" +
          JSON.stringify({
            port: sfuPort,
            rtc: {
              tcp_port: sfuPort + 1,
              udp_port: sfuPort + 2,
              // Without these the server announces the loopback address and
              // listens only on the network. Then a browser that has not yet
              // allowed the microphone cannot connect.
              enable_loopback_candidate: true,
              interfaces: { includes: ["lo0", "lo"] },
              // Otherwise browsers would ask public servers for their address.
              // Nobody answers here. The server's own port would silence it.
              stun_servers: ["127.0.0.1:9"],
            },
            logging: { level: "warn" },
          }),
      ],
      {
        // Keys stay out of the process list.
        env: {
          PATH: process.env.PATH,
          LIVEKIT_KEYS: `${meetingSettings.MEETINGS_API_KEY}: ${meetingSettings.MEETINGS_API_SECRET}`,
        },
        stdio: "inherit",
      },
    );
    children.push(media);
    media.once("error", () =>
      console.warn(
        "Calls are off: LiveKit is not installed on this computer. Install it with: brew install livekit",
      ),
    );
    media.once("exit", () => {
      if (!stopping) console.warn("Calls are off: LiveKit stopped.");
    });
  }
}
let ready = false;
for (let attempt = 0; attempt < 100; attempt++) {
  if (await localApiReady(apiOrigin)) {
    ready = true;
    break;
  }
  await wait(100);
}
if (!ready) {
  console.error("Core API failed readiness.");
  await stop(1);
}
// Next.js resolves its packages and the meeting blur assets from its own folder.
launch(
  [
    "node_modules/next/dist/bin/next",
    productionWeb ? "start" : "dev",
    ...(productionWeb ? [] : ["--webpack"]),
    "-H",
    "127.0.0.1",
    "-p",
    String(port),
  ],
  webEnv,
  true,
  "frontend",
);
for (let attempt = 0; attempt < 100 && !stopping; attempt++) {
  if (await localApiReady(origin)) {
    console.log("Dashboard: " + origin);
    // Somebody to write with and a desk that is not empty, on local data only.
    if (env.DEMO_COLLEAGUE !== "0")
      launch(
        ["--disable-warning=ExperimentalWarning", "scripts/demo/colleague.mjs"],
        {
          PATH: process.env.PATH,
          NODE_ENV: "development",
          DEMO_ORIGIN: origin,
          DEMO_API: apiOrigin,
          DEMO_CHAT: env.CHAT_API_ORIGIN,
          DEMO_DATABASE_PORT: String(postgresPort),
        },
        false,
      );
    break;
  }
  if (attempt === 99) {
    console.error(
      "The dashboard could not reach the local Core API at " + origin + ".",
    );
    await stop(1);
  } else await wait(100);
}
