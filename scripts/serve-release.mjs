import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { setTimeout as wait } from "node:timers/promises";

if (process.argv.includes("--help")) {
  console.log(
    "Start the production build with PUBLIC_ORIGIN, DATABASE_URL, OIDC_ISSUER and OIDC_CLIENT_ID. " +
      "For a Chat-enabled build, set CHAT_SERVICE_ENABLED=1 and CHAT_DATABASE_URL. " +
      "PORT defaults to 8080 and WEB_BIND_HOST to 127.0.0.1. Terminate TLS at the ingress.",
  );
  process.exit(0);
}

const env = process.env;
const origin = URL.parse(env.PUBLIC_ORIGIN ?? "");
if (origin?.protocol !== "https:" || origin.origin !== env.PUBLIC_ORIGIN) {
  throw new Error("Set PUBLIC_ORIGIN to the external HTTPS origin.");
}
for (const name of ["DATABASE_URL", "OIDC_ISSUER", "OIDC_CLIENT_ID"]) {
  if (!env[name]) throw new Error(`Configure ${name}.`);
}
if (URL.parse(env.OIDC_ISSUER)?.protocol !== "https:") {
  throw new Error("Use an HTTPS OIDC issuer.");
}
if (env.DASHBOARD_LOCAL === "1" || env.DASHBOARD_STANDALONE === "1") {
  throw new Error("Local fixtures are unavailable in the release launcher.");
}
const port = Number(env.PORT ?? 8080);
const host = env.WEB_BIND_HOST ?? "127.0.0.1";
const coreOrigin = "http://127.0.0.1:" + (env.API_PORT ?? 4311);
const chatOrigin = "http://127.0.0.1:" + (env.CHAT_PORT ?? 4331);
const apiPort = Number(env.API_PORT ?? 4311);
const chatPort = Number(env.CHAT_PORT ?? 4331);
const chatEnabled = env.CHAT_SERVICE_ENABLED === "1";
const ports = [port, apiPort, ...(chatEnabled ? [chatPort] : [])];
if (
  ports.some(
    (value) => !Number.isInteger(value) || value < 1 || value > 65535,
  ) ||
  new Set(ports).size !== ports.length ||
  !["127.0.0.1", "0.0.0.0"].includes(host)
) {
  throw new Error(
    "Configure distinct TCP ports and a supported WEB_BIND_HOST.",
  );
}
if (chatEnabled && !env.CHAT_DATABASE_URL) {
  throw new Error("Configure the restricted Chat database login.");
}

// Next.js rewrites are fixed at build time. Refuse mismatched routes.
const manifest = JSON.parse(
  await readFile("frontend/.next/routes-manifest.json", "utf8"),
);
const rewrites = Array.isArray(manifest.rewrites)
  ? manifest.rewrites
  : Object.values(manifest.rewrites).flat();
function checkRewrite(source, destination) {
  const route = rewrites.find((entry) => entry.source === source);
  const expectedHost =
    env.CUSTOM_DOMAIN_ROUTING === "1" ? RegExp.escape(origin.hostname) : null;
  if (
    route?.destination !== destination ||
    (route.has?.find((condition) => condition.type === "host")?.value ??
      null) !== expectedHost
  ) {
    throw new Error(
      `Build the web application with the configured routing for ${source}.`,
    );
  }
}
checkRewrite("/api/v1/:path*", coreOrigin + "/api/v1/:path*");
if (chatEnabled) {
  checkRewrite("/api/chat/v1/:path*", chatOrigin + "/api/chat/v1/:path*");
} else if (rewrites.some((entry) => entry.source === "/api/chat/v1/:path*")) {
  throw new Error(
    "Enable Chat or build the web application without CHAT_API_ORIGIN.",
  );
}

// Reject occupied ports before starting children so the readiness checks only
// observe services belonging to this release.
await Promise.all(
  ports.map(
    (number) =>
      new Promise((resolve, reject) => {
        const server = createServer();
        server.once("error", reject);
        server.listen(number, number === port ? host : "127.0.0.1", () =>
          server.close(resolve),
        );
      }),
  ),
);

const runtime = { ...env, NODE_ENV: "production" };
const webEnv = {
  PATH: env.PATH,
  NODE_ENV: "production",
  NEXT_TELEMETRY_DISABLED: "1",
  PUBLIC_ORIGIN: origin.origin,
  CORE_API_ORIGIN: coreOrigin,
  CUSTOM_DOMAIN_ROUTING: env.CUSTOM_DOMAIN_ROUTING,
};
if (chatEnabled) webEnv.CHAT_API_ORIGIN = chatOrigin;
const children = [];
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) child.kill("SIGTERM");
  const timer = setTimeout(() => {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null)
        child.kill("SIGKILL");
    }
  }, 8000);
  timer.unref();
}
function launch(name, args, environment, cwd) {
  const child = spawn(process.execPath, args, {
    cwd,
    env: environment,
    stdio: "inherit",
  });
  children.push(child);
  child.once("error", () => {
    console.error(`${name} could not start.`);
    stop(1);
  });
  child.once("exit", () => {
    if (!stopping) {
      console.error(`${name} stopped unexpectedly.`);
      stop(1);
    }
  });
}
async function ready(base) {
  for (let attempt = 0; attempt < 120 && !stopping; attempt++) {
    try {
      const response = await fetch(base + "/internal/health/ready", {
        signal: AbortSignal.timeout(1000),
        redirect: "error",
      });
      if (response.ok && (await response.json()).status === "ok") return true;
      await response.body?.cancel().catch(() => {});
    } catch {
      // The service may still be starting.
    }
    await wait(250);
  }
  return false;
}
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
const apiEnv = { ...runtime, API_PORT: String(apiPort) };
for (const name of Object.keys(apiEnv)) {
  if (name !== "DATABASE_URL" && name.endsWith("_DATABASE_URL"))
    delete apiEnv[name];
}
launch("Core", ["backend/dist/main.js"], apiEnv);
if (chatEnabled) {
  launch("Chat", ["backend/services/chat/server.mjs"], {
    PATH: env.PATH,
    NODE_ENV: "production",
    PUBLIC_ORIGIN: origin.origin,
    CHAT_PORT: String(chatPort),
    CHAT_DATABASE_URL: env.CHAT_DATABASE_URL,
    CHAT_PRESENCE_ENABLED: env.CHAT_PRESENCE_ENABLED,
    NODE_EXTRA_CA_CERTS: env.NODE_EXTRA_CA_CERTS,
  });
}
const readiness = await Promise.all([
  ready(coreOrigin),
  ...(chatEnabled ? [ready(chatOrigin)] : []),
]);
if (!stopping && readiness.every(Boolean)) {
  launch(
    "Web",
    [
      "node_modules/next/dist/bin/next",
      "start",
      "-H",
      host,
      "-p",
      String(port),
    ],
    webEnv,
    "frontend",
  );
} else if (!stopping) {
  console.error("Release services failed readiness.");
  stop(1);
}
