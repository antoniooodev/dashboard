import { spawn } from "node:child_process";
import { startLocalDatabase } from "./local-database.mjs";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import { setTimeout as wait } from "node:timers/promises";

const port = Number(process.env.PORT || 3100),
  apiPort = Number(process.env.API_PORT || 4311);
if (process.env.NODE_ENV === "production")
  throw new Error("Use a provisioned database and OIDC for production.");
const db = await startLocalDatabase(
  path.resolve(".local"),
  Number(process.env.PGPORT || 55431),
);
const apiOrigin = "http://127.0.0.1:" + apiPort,
  origin = "http://127.0.0.1:" + port;
let savedAttachmentSettings = {};
try {
  savedAttachmentSettings = parseEnv(
    await readFile(".local/attachment-api.env", "utf8"),
  );
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
const env = {
  ...process.env,
  NODE_ENV: "development",
  DASHBOARD_LOCAL: "1",
  API_PORT: String(apiPort),
  PUBLIC_ORIGIN: origin,
  CORE_API_ORIGIN: apiOrigin,
  NEXT_TELEMETRY_DISABLED: "1",
};
const attachmentSettings = {};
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
const children = [];
let stopping = false;
async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill();
  await db.stop();
  process.exit(code);
}
function launch(args, environment = env) {
  const child = spawn(process.execPath, args, {
    env: environment,
    stdio: "inherit",
  });
  children.push(child);
  child.once("exit", (code) => void stop(code ?? 1));
}
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());
const compiler = spawn(
  process.execPath,
  ["node_modules/typescript/bin/tsc", "-p", "apps/api"],
  { env, stdio: "inherit" },
);
const code = await new Promise((resolve) => compiler.once("exit", resolve));
if (code !== 0) await stop(1);
launch(["apps/api/dist/main.js"], {
  ...env,
  ...attachmentSettings,
  INVITATION_MAIL_TOKEN_KEY: invitationMailTokenKey,
  DATABASE_URL: db.url,
});
let ready = false;
for (let attempt = 0; attempt < 100; attempt++) {
  if (
    await fetch(apiOrigin + "/api/v1/auth/mode").then(
      (r) => r.ok,
      () => false,
    )
  ) {
    ready = true;
    break;
  }
  await wait(100);
}
if (!ready) {
  console.error("Core API failed readiness.");
  await stop(1);
}
launch([
  "node_modules/next/dist/bin/next",
  "dev",
  "apps/web",
  "--webpack",
  "-H",
  "127.0.0.1",
  "-p",
  String(port),
]);
console.log("Dashboard: " + origin);
