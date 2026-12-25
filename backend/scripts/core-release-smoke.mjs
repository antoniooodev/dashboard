import { parseArgs } from "node:util";

const usage =
  "Usage: pnpm smoke:core --internal-origin <origin> --public-origin <origin> [--timeout-ms <milliseconds>] [--local]";

function readOrigin(value, option) {
  const url = URL.parse(value ?? "");
  if (
    !url ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error(`Provide an HTTP origin for ${option}.`);
  }
  const loopback = ["127.0.0.1", "[::1]"].includes(url.hostname);
  if (!loopback && url.protocol !== "https:") {
    throw new Error(`Use HTTPS for ${option} outside loopback.`);
  }
  return { url, loopback };
}

function configuration(args) {
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: {
        "internal-origin": { type: "string" },
        "public-origin": { type: "string" },
        "timeout-ms": { type: "string", default: "5000" },
        local: { type: "boolean" },
        help: { type: "boolean" },
      },
    }));
  } catch {
    throw new Error("Invalid command options.");
  }
  if (values.help) return null;
  const internal = readOrigin(values["internal-origin"], "--internal-origin");
  const ingress = readOrigin(values["public-origin"], "--public-origin");
  if (internal.url.origin === ingress.url.origin)
    throw new Error("Supply distinct internal and public origins.");
  const local = values.local ?? false;
  if (local && !(internal.loopback && ingress.loopback))
    throw new Error("Local fixture mode requires two loopback origins.");
  if (ingress.url.protocol !== "https:" && !local)
    throw new Error("Use HTTPS for the staging public origin.");
  const timeoutMs = Number(values["timeout-ms"]);
  if (
    !/^[0-9]+$/.test(values["timeout-ms"]) ||
    timeoutMs < 1 ||
    timeoutMs > 30_000
  )
    throw new Error("Set --timeout-ms to an integer from 1 through 30000.");
  return { internal: internal.url, ingress: ingress.url, timeoutMs, local };
}

function buildChecks({ internal, ingress, local }) {
  const checks = [
    {
      id: "public-web",
      url: new URL("/", ingress),
      contentType: "text/html",
    },
    {
      id: "public-auth-mode",
      url: new URL("/api/v1/auth/mode", ingress),
      contentType: "application/json",
      field: ["local", local],
    },
  ];
  for (const probe of ["live", "ready"]) {
    const path = `/internal/health/${probe}`;
    checks.push(
      {
        id: `internal-${probe}`,
        url: new URL(path, internal),
        contentType: "application/json",
        field: ["status", "ok"],
      },
      {
        id: `public-${probe}-denied`,
        url: new URL(path, ingress),
        denied: true,
      },
      {
        id: `public-api-${probe}-denied`,
        url: new URL(`/api/v1${path}`, ingress),
        denied: true,
      },
    );
  }
  return checks;
}

async function readJson(response) {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let length = 0;
  let json = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 4096) return null;
      json += decoder.decode(value, { stream: true });
    }
    return JSON.parse(json + decoder.decode());
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function runCheck(check, timeoutMs) {
  const signal = AbortSignal.timeout(timeoutMs);
  const result = { id: check.id };
  const fail = (reason) => ({ ...result, passed: false, reason });
  let response;
  try {
    response = await fetch(check.url, {
      signal,
      cache: "no-store",
      redirect: "manual",
    });
    result.httpStatus = response.status;
    const expectedStatuses = check.denied ? [401, 403, 404] : [200];
    if (!expectedStatuses.includes(response.status)) return fail("http-status");
    const contentType = response.headers
      .get("content-type")
      ?.split(";")[0]
      .trim()
      .toLowerCase();
    if (check.contentType && contentType !== check.contentType)
      return fail("content-type");
    if (check.field) {
      const cacheControl = response.headers.get("cache-control") ?? "";
      if (
        !cacheControl
          .toLowerCase()
          .split(",")
          .map((directive) => directive.trim())
          .includes("no-store")
      )
        return fail("cache-control");
      const [field, expected] = check.field;
      const body = await readJson(response).catch((error) => {
        if (signal.aborted) throw error;
        return null;
      });
      if (body?.[field] !== expected) return fail("response-body");
    }
    return { ...result, passed: true };
  } catch {
    return fail(signal.aborted ? "timeout" : "network");
  } finally {
    if (response?.body && !response.bodyUsed)
      await response.body.cancel().catch(() => {});
  }
}

let config;
try {
  config = configuration(process.argv.slice(2));
} catch (error) {
  console.error(
    JSON.stringify({
      version: 1,
      status: "invalid-configuration",
      reason: error.message,
    }),
  );
  process.exitCode = 2;
}

if (config === null) console.log(usage);
if (config) {
  const testedAt = new Date().toISOString();
  const checks = await Promise.all(
    buildChecks(config).map((check) => runCheck(check, config.timeoutMs)),
  );
  const passed = checks.every((check) => check.passed);
  const report = {
    version: 1,
    testedAt,
    mode: config.local ? "local" : "staging",
    status: passed ? "passed" : "failed",
    checks,
  };
  console.log(JSON.stringify(report, null, 2));
  if (!passed) process.exitCode = 1;
}
