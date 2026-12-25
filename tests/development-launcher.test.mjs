import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const launcher = fileURLToPath(
  new URL("../scripts/develop.mjs", import.meta.url),
);

test("local startup identifies a running Forma instance and reports other listeners", async (t) => {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), "forma-launch-")),
  );
  const servers = [];
  t.after(async () => {
    await Promise.all(
      servers.map((server) => new Promise((resolve) => server.close(resolve))),
    );
    await rm(directory, { recursive: true, force: true });
  });
  async function listen() {
    const server = createServer((_request, response) => {
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ local: true }));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    servers.push(server);
    return String(server.address().port);
  }
  const [PORT, API_PORT, CHAT_PORT, PGPORT] = await Promise.all([
    listen(),
    listen(),
    listen(),
    listen(),
  ]);
  const start = () =>
    exec(process.execPath, [launcher], {
      cwd: directory,
      env: {
        ...process.env,
        NODE_ENV: "test",
        PORT,
        API_PORT,
        CHAT_PORT,
        PGPORT,
      },
    });

  await assert.rejects(
    start(),
    (error) =>
      error.code === 1 &&
      error.stderr.includes("Local ports already in use: PORT=" + PORT),
  );
  const database = join(directory, ".local", "postgres");
  await mkdir(database, { recursive: true });
  await writeFile(
    join(database, "postmaster.pid"),
    [process.pid, database, 0, PGPORT].join("\n"),
  );

  const { stdout, stderr } = await start();
  assert.equal(
    stdout.trim(),
    `Dashboard already running: http://127.0.0.1:${PORT}
To load updated server code, stop it with Ctrl+C in its window, then start it again.`,
  );
  assert.equal(stderr, "");
});
