import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const run = promisify(execFile);

async function invoke(args) {
  try {
    return {
      code: 0,
      ...(await run(
        process.execPath,
        ["scripts/vault-canary-check.mjs", ...args],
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

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "forma-vault-canary-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const marker = "forma-vault-qa-" + randomUUID().replaceAll("-", "");
  const markers = join(directory, "markers.txt");
  await writeFile(markers, marker + "\n", { mode: 0o600 });
  const files = Object.fromEntries(
    [
      "requests",
      "database",
      "logs",
      "backups",
      "browser",
      "search",
      "notifications",
      "telemetry",
      "encrypted-export",
    ].map((name) => [name, join(directory, name + ".txt")]),
  );
  await Promise.all(
    Object.values(files).map((path) => writeFile(path, "Synthetic capture\n")),
  );
  const args = [
    "--canary-file",
    markers,
    ...Object.entries(files).flatMap(([name, path]) => ["--" + name, path]),
  ];
  return { directory, marker, markers, files, args };
}

test("AC-12/20 · complete synthetic captures contain no plaintext marker", async (t) => {
  const { args } = await fixture(t);
  const { code, stdout, stderr } = await invoke(args);
  assert.equal(code, 0, stderr);
  const result = JSON.parse(stdout);
  assert.equal(result.status, "passed");
  assert.equal(result.checks.length, 9);
  assert.ok(
    result.checks.every(
      ({ files, leaks, unreadable }) =>
        files === 1 && leaks === 0 && unreadable === 0,
    ),
  );
});

test("AC-12/20 · report split and UTF-16 leaks without exposing marker or paths", async (t) => {
  const { args, directory, marker, files } = await fixture(t);
  const split = Buffer.concat([
    Buffer.alloc(64 * 1024 - 15),
    Buffer.from(marker),
  ]);
  await writeFile(files.requests, split);
  await writeFile(files.database, Buffer.from(marker, "utf16le"));
  await writeFile(
    files["encrypted-export"],
    Buffer.from(marker, "utf16le").swap16(),
  );
  const { code, stdout, stderr } = await invoke(args);
  assert.equal(code, 1, stderr);
  assert.ok(!(stdout + stderr).includes(marker));
  assert.ok(!(stdout + stderr).includes(directory));
  const result = JSON.parse(stdout);
  assert.equal(result.status, "failed");
  assert.deepEqual(
    result.checks
      .filter(({ leaks }) => leaks > 0)
      .map(({ artifact }) => artifact),
    ["requests", "database", "encrypted-export"],
  );
});

test("AC-12/20 · refuse incomplete captures and ordinary passwords as markers", async (t) => {
  const { args, directory, markers, files } = await fixture(t);
  await rm(files.logs);
  const unreadable = await invoke(args);
  assert.equal(unreadable.code, 2);
  const result = JSON.parse(unreadable.stdout);
  assert.equal(result.status, "incomplete");
  assert.equal(
    result.checks.find(({ artifact }) => artifact === "logs").unreadable,
    1,
  );
  assert.ok(!unreadable.stdout.includes(directory));
  const missing = await invoke(args.slice(0, 4));
  assert.equal(missing.code, 2);
  assert.match(missing.stderr, /Missing --database/);
  const ordinary = "ordinary test value";
  await writeFile(markers, ordinary);
  const rejected = await invoke(args);
  assert.equal(rejected.code, 2);
  assert.ok(!rejected.stderr.includes(ordinary));
});
