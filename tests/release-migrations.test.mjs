import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import EmbeddedPostgres from "embedded-postgres";

const exec = promisify(execFile);

test("§14.2 P0 · release migrations provision a clean schema once without local fixtures", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "forma-release-migrations-"));
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  const password = randomBytes(32).toString("hex");
  const postgres = new EmbeddedPostgres({
    databaseDir: join(directory, "postgres"),
    port,
    user: "migration_owner",
    password,
    authMethod: "scram-sha-256",
    persistent: false,
    autoRehydrateSymlinks: true,
    postgresFlags: ["-h", "127.0.0.1", "-k", directory],
    onLog() {},
  });
  t.after(async () => {
    await postgres.stop();
    await rm(directory, { recursive: true, force: true });
  });
  await postgres.initialise();
  await postgres.start();
  const db = postgres.getPgClient("postgres", "127.0.0.1");
  await db.connect();
  try {
    await db.query(
      "CREATE ROLE dashboard_runtime LOGIN NOSUPERUSER NOBYPASSRLS",
    );
    const env = {
      ...process.env,
      MIGRATIONS_DATABASE_URL: `postgresql://migration_owner:${password}@127.0.0.1:${port}/postgres`,
    };
    const run = () =>
      exec(process.execPath, ["scripts/migrate-release.mjs"], { env });
    const names = (await readdir("apps/api/migrations"))
      .filter((name) => /^\d{3}_[a-z_]+\.sql$/.test(name))
      .sort();
    // Concurrent invocations must serialize and the second must be a no-op.
    const results = await Promise.all([run(), run()]);
    assert.deepEqual(
      results.map(({ stdout }) => stdout.trim()).sort(),
      [
        `Core schema is current (${names.length} migrations, 0 applied).`,
        `Core schema is current (${names.length} migrations, ${names.length} applied).`,
      ].sort(),
    );
    assert.deepEqual(
      (
        await db.query("SELECT name FROM schema_migrations ORDER BY name")
      ).rows.map(({ name }) => name),
      names,
    );
    const {
      rows: [state],
    } = await db.query(`SELECT
      (SELECT count(*)::int FROM identities) AS identities,
      (SELECT count(*)::int FROM workspaces) AS workspaces,
      has_table_privilege('dashboard_runtime','identities','INSERT') AS can_create_identities`);
    assert.deepEqual(state, {
      identities: 0,
      workspaces: 0,
      can_create_identities: false,
    });
    await db.query(
      "INSERT INTO schema_migrations(name) VALUES('999_unknown.sql')",
    );
    await assert.rejects(run, /migration history does not match/i);
  } finally {
    await db.end();
  }
});
