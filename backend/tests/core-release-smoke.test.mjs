import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { promisify } from "node:util";

const exec = promisify(execFile);

async function invoke(args) {
  try {
    return {
      code: 0,
      ...(await exec(
        process.execPath,
        ["scripts/core-release-smoke.mjs", ...args],
        {
          timeout: 10_000,
        },
      )),
    };
  } catch (error) {
    if (typeof error.code !== "number") throw error;
    return { code: error.code, stdout: error.stdout, stderr: error.stderr };
  }
}

async function listen(t, handler) {
  const server = createServer(handler).listen(0, "127.0.0.1");
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  await once(server, "listening");
  return `http://127.0.0.1:${server.address().port}`;
}

function json(response, status, body) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "private, no-store",
  });
  response.end(JSON.stringify(body));
}

function publicResponse(request, response) {
  if (request.url === "/") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return response.end("<!doctype html><title>Forma</title>");
  }
  if (request.url === "/api/v1/auth/mode")
    return json(response, 200, { local: true, canRecoverAccount: false });
  response.writeHead(404).end();
}

function args(internal, ingress) {
  return ["--internal-origin", internal, "--public-origin", ingress];
}

test("§14.2 P0 · core smoke checks protected probes and public routing with GET only", async (t) => {
  const received = [];
  const internal = await listen(t, (request, response) => {
    received.push(["internal", request.method, request.url]);
    json(response, 200, { status: "ok" });
  });
  const ingress = await listen(t, (request, response) => {
    received.push(["public", request.method, request.url]);
    publicResponse(request, response);
  });
  const result = await invoke([...args(internal, ingress), "--local"]);
  assert.equal(result.code, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.version, 1);
  assert.equal(report.status, "passed");
  assert.equal(report.mode, "local");
  assert.ok(Number.isFinite(Date.parse(report.testedAt)));
  assert.equal(report.checks.length, 8);
  assert.ok(report.checks.every((check) => check.passed));
  assert.deepEqual(
    received.sort(),
    [
      ["internal", "GET", "/internal/health/live"],
      ["internal", "GET", "/internal/health/ready"],
      ["public", "GET", "/"],
      ["public", "GET", "/api/v1/auth/mode"],
      ["public", "GET", "/api/v1/internal/health/live"],
      ["public", "GET", "/api/v1/internal/health/ready"],
      ["public", "GET", "/internal/health/live"],
      ["public", "GET", "/internal/health/ready"],
    ].sort(),
  );
});

test("§14.2 P0 · core smoke detects unhealthy dependencies, public exposure, and a stalled body", async (t) => {
  const marker = "private-response-marker";
  const internal = await listen(t, (request, response) => {
    if (request.url.endsWith("/ready"))
      return json(response, 503, { status: "unavailable", marker });
    response.writeHead(200, {
      "content-type": "application/json",
      "cache-control": "no-store",
    });
    response.write('{"status":');
  });
  const ingress = await listen(t, (request, response) => {
    if (request.url === "/internal/health/live")
      return json(response, 200, { status: "ok", marker });
    if (request.url === "/api/v1/internal/health/ready")
      return response.writeHead(302, { location: `/${marker}` }).end();
    if (request.url === "/api/v1/auth/mode")
      return json(response, 200, { local: false, marker });
    assert.notEqual(request.url, `/${marker}`);
    publicResponse(request, response);
  });
  const result = await invoke([
    ...args(internal, ingress),
    "--local",
    "--timeout-ms",
    "350",
  ]);
  assert.equal(result.code, 1, result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, new RegExp(marker));
  const report = JSON.parse(result.stdout);
  assert.equal(report.status, "failed");
  assert.deepEqual(
    report.checks
      .filter(({ passed }) => !passed)
      .map(({ id, httpStatus, reason }) => [id, httpStatus, reason]),
    [
      ["public-auth-mode", 200, "response-body"],
      ["internal-live", 200, "timeout"],
      ["public-live-denied", 200, "http-status"],
      ["internal-ready", 503, "http-status"],
      ["public-api-ready-denied", 302, "http-status"],
    ],
  );
});

test("§14.2 P0 · core smoke validates origins and omits supplied credentials or arguments from errors", async () => {
  const loopback = "http://127.0.0.1:1";
  for (const input of [
    [],
    [
      ...args("https://user:private-marker@example.invalid", loopback),
      "--local",
    ],
    [...args(loopback, "https://staging.example.invalid"), "--local"],
    [...args(loopback, loopback), "--local"],
    [...args(loopback, "http://127.0.0.1:2")],
    [...args(loopback, "https://staging.example.invalid/path")],
    [...args(loopback, "https://staging.example.invalid"), "--timeout-ms", "0"],
    ["--private-marker"],
  ]) {
    const result = await invoke(input);
    assert.equal(result.code, 2);
    assert.equal(result.stdout, "");
    assert.doesNotMatch(result.stderr, /private-marker|example.invalid/);
    assert.equal(JSON.parse(result.stderr).status, "invalid-configuration");
  }
});
