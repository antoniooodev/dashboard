import EmbeddedPostgres from "embedded-postgres";
import { access, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";

export async function startLocalDatabase(directory, port) {
  if (process.env.NODE_ENV === "production")
    throw new Error("Local development database is disabled in production.");
  process.umask(0o077);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const credentials = path.join(directory, "database.json");
  let keys;
  try {
    keys = JSON.parse(await readFile(credentials, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    keys = {
      admin: randomBytes(32).toString("hex"),
      runtime: randomBytes(32).toString("hex"),
    };
    await writeFile(credentials, JSON.stringify(keys), {
      flag: "wx",
      mode: 0o600,
    });
  }
  const data = path.resolve(directory, "postgres");
  const cluster = new EmbeddedPostgres({
    databaseDir: data,
    port,
    user: "local_owner",
    password: keys.admin,
    authMethod: "scram-sha-256",
    persistent: true,
    autoRehydrateSymlinks: true,
    postgresFlags: ["-h", "127.0.0.1", "-k", path.resolve(directory)],
    onLog: () => {},
  });
  const existing = await access(path.join(data, "PG_VERSION")).then(
    () => true,
    () => false,
  );
  if (!existing) await cluster.initialise();
  await cluster.start();
  const db = cluster.getPgClient("postgres", "127.0.0.1");
  try {
    await db.connect();
    await db.query("BEGIN");
    const { rows } = await db.query(
      "SELECT to_regclass('public.identities') AS initialized",
    );
    if (!rows[0].initialized) {
      if (!/^[a-f0-9]{64}$/.test(keys.runtime))
        throw new Error("Invalid local configuration");
      await db.query(
        "CREATE ROLE dashboard_runtime LOGIN PASSWORD '" + keys.runtime + "'",
      );
      await db.query(
        await readFile(
          new URL("../apps/api/migrations/001_dashboard.sql", import.meta.url),
          "utf8",
        ),
      );
      await db.query(
        "GRANT INSERT ON identities,workspaces,memberships TO dashboard_runtime",
      );
    }
    // The initial release predates the ledger and already has migration 001.
    await db.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations(name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
    );
    await db.query(
      "INSERT INTO schema_migrations(name) VALUES('001_dashboard.sql') ON CONFLICT DO NOTHING",
    );
    const migrations = new URL("../apps/api/migrations/", import.meta.url);
    for (const name of (await readdir(migrations))
      .filter((name) => /^\d{3}_[a-z_]+\.sql$/.test(name))
      .sort()) {
      const applied = await db.query(
        "SELECT 1 FROM schema_migrations WHERE name=$1",
        [name],
      );
      if (applied.rowCount) continue;
      await db.query(await readFile(new URL(name, migrations), "utf8"));
      if (name === "014_project_calendar.sql")
        await db.query(
          `INSERT INTO workspace_modules
           SELECT DISTINCT m.workspace_id,'calendar' FROM memberships m JOIN identities i ON i.id=m.user_id
           WHERE i.issuer='local-development' AND workspace_module_enabled(m.workspace_id,'projects')
           ON CONFLICT DO NOTHING`,
        );
      if (name === "019_private_note_pages.sql")
        await db.query(`INSERT INTO workspace_modules SELECT DISTINCT m.workspace_id,'notes'
          FROM memberships m JOIN identities i ON i.id=m.user_id WHERE i.issuer='local-development'
          ON CONFLICT DO NOTHING`);
      if (name === "023_note_attachments.sql")
        await db.query(
          "INSERT INTO workspace_modules SELECT DISTINCT m.workspace_id,'storage' FROM memberships m JOIN identities i ON i.id=m.user_id WHERE i.issuer='local-development' ON CONFLICT DO NOTHING",
        );
      if (name === "024_workspace_team_management.sql")
        await db.query(
          "INSERT INTO workspace_team_managers SELECT m.workspace_id,m.user_id FROM memberships m JOIN identities i ON i.id=m.user_id WHERE i.issuer='local-development' AND m.may_create_projects ON CONFLICT DO NOTHING",
        );
      if (name === "025_attachment_lifecycle.sql")
        await db.query(
          "INSERT INTO workspace_storage_policies(workspace_id,quota_bytes,retention_days) SELECT DISTINCT m.workspace_id,104857600,30 FROM memberships m JOIN identities i ON i.id=m.user_id WHERE i.issuer='local-development' ON CONFLICT DO NOTHING",
        );
      if (name === "027_storage_usage.sql")
        await db.query(
          "INSERT INTO workspace_storage_managers SELECT m.workspace_id,m.user_id FROM memberships m JOIN identities i ON i.id=m.user_id WHERE i.issuer='local-development' AND m.may_create_projects ON CONFLICT DO NOTHING",
        );
      await db.query("INSERT INTO schema_migrations(name) VALUES($1)", [name]);
    }
    const demoRepair = "restore-demo-project-leads.sql";
    const recorded = await db.query(
      "INSERT INTO schema_migrations(name) VALUES($1) ON CONFLICT DO NOTHING RETURNING name",
      [demoRepair],
    );
    if (recorded.rowCount)
      await db.query(
        await readFile(new URL(demoRepair, import.meta.url), "utf8"),
      );
    await db.query(
      "GRANT INSERT ON workspace_team_managers TO dashboard_runtime",
    );
    await db.query(
      "DROP POLICY IF EXISTS seed_local_team_manager ON workspace_team_managers",
    );
    await db.query(
      "CREATE POLICY seed_local_team_manager ON workspace_team_managers FOR INSERT WITH CHECK(permitted_workspace(workspace_id) AND user_id=app_user_id())",
    );
    await db.query(
      "GRANT INSERT ON workspace_storage_policies TO dashboard_runtime",
    );
    await db.query(
      "DROP POLICY IF EXISTS seed_storage_limits ON workspace_storage_policies",
    );
    await db.query(
      "CREATE POLICY seed_storage_limits ON workspace_storage_policies FOR INSERT WITH CHECK(permitted_workspace(workspace_id) AND quota_bytes=104857600 AND retention_days=30 AND NOT deletion_hold)",
    );
    await db.query(
      "GRANT INSERT ON workspace_storage_managers TO dashboard_runtime",
    );
    await db.query(
      "DROP POLICY IF EXISTS seed_storage_manager ON workspace_storage_managers",
    );
    await db.query(
      "CREATE POLICY seed_storage_manager ON workspace_storage_managers FOR INSERT WITH CHECK(permitted_workspace(workspace_id) AND user_id=app_user_id())",
    );
    await db.query("GRANT INSERT ON workspace_modules TO dashboard_runtime");
    await db.query("COMMIT");
  } catch (error) {
    await db.end();
    await cluster.stop();
    throw error;
  }
  await db.end();
  return {
    url:
      "postgresql://dashboard_runtime:" +
      keys.runtime +
      "@127.0.0.1:" +
      port +
      "/postgres",
    stop: () => cluster.stop(),
  };
}
