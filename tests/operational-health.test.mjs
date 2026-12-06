import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { startLocalDatabase } from "../scripts/local-database.mjs";

test("§14.2 P0 · internal liveness and database readiness tolerate database interruption", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "forma-health-"));
  const origin = "http://127.0.0.1:25835";
  let cluster, child;
  t.after(async () => {
    if (child?.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    await cluster?.stop();
    await rm(directory, { recursive: true, force: true });
  });

  cluster = await startLocalDatabase(directory, 25834);
  child = spawn(process.execPath, ["apps/api/dist/main.js"], {
    env: {
      ...process.env,
      API_PORT: "25835",
      PUBLIC_ORIGIN: origin,
      DATABASE_URL: cluster.url,
      DASHBOARD_LOCAL: "1",
      NODE_ENV: "test",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  const get = (path) =>
    fetch(origin + path, { signal: AbortSignal.timeout(3_000) });
  for (let attempt = 0; attempt < 100; attempt++) {
    assert.equal(child.exitCode, null);
    if (
      await get("/internal/health/live").then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    await wait(50);
  }

  async function probe(path, status, body) {
    const response = await get("/internal/health/" + path);
    assert.equal(response.status, status);
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert.deepEqual(await response.json(), body);
  }
  await probe("live", 200, { status: "ok" });
  await probe("ready", 200, { status: "ok" });
  assert.equal((await get("/api/v1/internal/health/live")).status, 404);
  assert.equal((await get("/api/v1/internal/health/ready")).status, 404);

  await cluster.stop();
  cluster = undefined;
  await probe("live", 200, { status: "ok" });
  await probe("ready", 503, { status: "unavailable" });

  cluster = await startLocalDatabase(directory, 25834);
  await probe("ready", 200, { status: "ok" });
});
