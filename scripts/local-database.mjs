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
      if (name === "043_member_directory.sql")
        await db.query(
          `INSERT INTO workspace_member_directory_readers(workspace_id,user_id)
           SELECT m.workspace_id,m.user_id FROM memberships m JOIN identities i ON i.id=m.user_id
           WHERE i.issuer='local-development' AND m.active AND m.may_create_projects
           ON CONFLICT DO NOTHING`,
        );
      if (name === "046_membership_lifecycle.sql")
        await db.query(
          `INSERT INTO workspace_membership_lifecycle_grants(workspace_id,operator_id,member_id)
           SELECT owner.workspace_id,owner.user_id,peer.user_id
           FROM memberships owner JOIN identities oi ON oi.id=owner.user_id
           JOIN memberships peer ON peer.workspace_id=owner.workspace_id
           JOIN identities pi ON pi.id=peer.user_id
           WHERE oi.issuer='local-development' AND owner.may_create_projects
             AND pi.issuer='local-development' AND pi.name='Collaboratore demo'
             AND NOT peer.may_create_projects ON CONFLICT DO NOTHING`,
        );
      if (name === "047_workspace_membership_audit.sql")
        await db.query(
          `INSERT INTO workspace_membership_audit_readers(workspace_id,user_id)
           SELECT m.workspace_id,m.user_id FROM memberships m JOIN identities i ON i.id=m.user_id
           WHERE i.issuer='local-development' AND m.active AND m.may_create_projects
           ON CONFLICT DO NOTHING`,
        );
      if (name === "050_workspace_invitations.sql")
        await db.query(
          `INSERT INTO workspace_invitation_managers(workspace_id,user_id)
           SELECT m.workspace_id,m.user_id FROM memberships m JOIN identities i ON i.id=m.user_id
           WHERE i.issuer='local-development' AND m.active AND m.may_create_projects
           ON CONFLICT DO NOTHING`,
        );
      if (name === "054_member_directory_roles.sql")
        await db.query(
          `INSERT INTO workspace_admin_roles(workspace_id,user_id)
           SELECT m.workspace_id,m.user_id FROM memberships m JOIN identities i ON i.id=m.user_id
           WHERE i.issuer='local-development' AND m.may_create_projects ON CONFLICT DO NOTHING`,
        );
      if (name === "055_calendar_publisher_administration.sql")
        await db.query(
          `INSERT INTO workspace_calendar_publisher_delegations(workspace_id,operator_id,member_id)
           SELECT g.workspace_id,g.operator_id,g.member_id FROM workspace_membership_lifecycle_grants g
           JOIN identities o ON o.id=g.operator_id JOIN identities m ON m.id=g.member_id
           WHERE o.issuer='local-development' AND m.issuer='local-development' AND m.name='Collaboratore demo'
           ON CONFLICT DO NOTHING`,
        );
      if (name === "057_storage_quota_administration.sql")
        await db.query(
          `INSERT INTO workspace_storage_quota_delegations(workspace_id,user_id,max_quota_bytes)
           SELECT m.workspace_id,m.user_id,268435456 FROM memberships m JOIN identities i ON i.id=m.user_id
           WHERE i.issuer='local-development' AND m.active AND m.may_create_projects AND EXISTS (
             SELECT FROM workspace_storage_managers g WHERE g.workspace_id=m.workspace_id AND g.user_id=m.user_id)
           ON CONFLICT DO NOTHING`,
        );
      if (name === "060_workspace_module_administration.sql")
        await db.query(
          `INSERT INTO workspace_module_delegations(workspace_id,user_id,module)
           SELECT m.workspace_id,m.user_id,feature.name FROM memberships m
           JOIN identities i ON i.id=m.user_id
           JOIN workspaces w ON w.id=m.workspace_id
           CROSS JOIN (VALUES ('calendar'),('notes')) feature(name)
           WHERE i.issuer='local-development' AND m.active AND m.may_create_projects AND w.name='Studio Atlas'
           ON CONFLICT DO NOTHING`,
        );
      if (name === "063_workspace_timezone.sql")
        await db.query(
          `INSERT INTO workspace_timezone_delegations(workspace_id,user_id)
           SELECT m.workspace_id,m.user_id FROM memberships m JOIN identities i ON i.id=m.user_id
           JOIN workspaces w ON w.id=m.workspace_id
           WHERE i.issuer='local-development' AND m.active AND m.may_create_projects AND w.name='Studio Atlas'
           ON CONFLICT DO NOTHING`,
        );
      if (name === "066_workspace_settings_audit.sql")
        await db.query(
          `INSERT INTO workspace_settings_audit_readers(workspace_id,user_id,expires_at)
           SELECT m.workspace_id,m.user_id,now()+interval '30 days'
           FROM memberships m JOIN identities i ON i.id=m.user_id
           JOIN workspaces w ON w.id=m.workspace_id
           WHERE i.issuer='local-development' AND m.active AND m.may_create_projects AND w.name='Studio Atlas'
           ON CONFLICT DO NOTHING`,
        );
      if (name === "065_expense_drafts.sql")
        await db.query(
          `INSERT INTO workspace_modules(workspace_id,module)
           SELECT DISTINCT m.workspace_id,'finance' FROM memberships m JOIN identities i ON i.id=m.user_id
           JOIN workspaces w ON w.id=m.workspace_id
           WHERE i.issuer='local-development' AND m.active AND m.may_create_projects AND w.name='Studio Atlas'
           ON CONFLICT DO NOTHING`,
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
    const calendarFixtures = await db.query(
      "INSERT INTO schema_migrations(name) VALUES('provision-local-calendar-publishers') ON CONFLICT DO NOTHING RETURNING name",
    );
    if (calendarFixtures.rowCount)
      await db.query(
        `INSERT INTO workspace_calendar_publishers(workspace_id,user_id)
         SELECT m.workspace_id,m.user_id FROM memberships m JOIN identities i ON i.id=m.user_id
         WHERE i.issuer='local-development' AND m.active AND m.may_create_projects
         ON CONFLICT DO NOTHING`,
      );
    await db.query(
      "GRANT INSERT ON workspace_calendar_publishers TO dashboard_runtime",
    );
    await db.query(
      "GRANT INSERT(workspace_id,user_id) ON workspace_admin_roles TO dashboard_runtime",
    );
    await db.query(
      "DROP POLICY IF EXISTS seed_local_admin_role ON workspace_admin_roles",
    );
    await db.query(
      `CREATE POLICY seed_local_admin_role ON workspace_admin_roles FOR INSERT WITH CHECK (
       permitted_workspace(workspace_id) AND user_id=app_user_id() AND EXISTS (
         SELECT FROM memberships m JOIN identities i ON i.id=m.user_id
         WHERE m.workspace_id=workspace_admin_roles.workspace_id AND m.user_id=app_user_id()
           AND m.may_create_projects AND i.issuer='local-development'))`,
    );
    await db.query(
      "GRANT INSERT(workspace_id,operator_id,member_id) ON workspace_calendar_publisher_delegations TO dashboard_runtime",
    );
    await db.query(
      "DROP POLICY IF EXISTS seed_local_calendar_publisher_delegation ON workspace_calendar_publisher_delegations",
    );
    await db.query(
      `CREATE POLICY seed_local_calendar_publisher_delegation ON workspace_calendar_publisher_delegations FOR INSERT WITH CHECK (
       permitted_workspace(workspace_id) AND operator_id=app_user_id() AND EXISTS (
         SELECT FROM memberships m JOIN identities i ON i.id=m.user_id
         WHERE m.workspace_id=workspace_calendar_publisher_delegations.workspace_id
           AND m.user_id=operator_id AND m.may_create_projects AND i.issuer='local-development'
       ) AND EXISTS (
         SELECT FROM memberships m JOIN identities i ON i.id=m.user_id
         WHERE m.workspace_id=workspace_calendar_publisher_delegations.workspace_id
           AND m.user_id=member_id AND NOT m.may_create_projects
           AND i.issuer='local-development' AND i.name='Collaboratore demo'))`,
    );
    await db.query(
      "DROP POLICY IF EXISTS seed_local_calendar_publisher ON workspace_calendar_publishers",
    );
    await db.query(
      `CREATE POLICY seed_local_calendar_publisher ON workspace_calendar_publishers FOR INSERT WITH CHECK (
       permitted_workspace(workspace_id) AND user_id=app_user_id() AND EXISTS (
         SELECT 1 FROM identities i JOIN memberships m ON m.user_id=i.id
         WHERE i.id=app_user_id() AND i.issuer='local-development'
           AND m.workspace_id=workspace_calendar_publishers.workspace_id AND m.may_create_projects))`,
    );
    await db.query(
      "GRANT INSERT(workspace_id,user_id) ON workspace_member_directory_readers TO dashboard_runtime",
    );
    await db.query(
      "DROP POLICY IF EXISTS seed_local_member_directory_reader ON workspace_member_directory_readers",
    );
    await db.query(
      `CREATE POLICY seed_local_member_directory_reader ON workspace_member_directory_readers FOR INSERT WITH CHECK (
       permitted_workspace(workspace_id) AND user_id=app_user_id() AND EXISTS (
         SELECT FROM identities i JOIN memberships m ON m.user_id=i.id
         WHERE i.id=app_user_id() AND i.issuer='local-development'
           AND m.workspace_id=workspace_member_directory_readers.workspace_id AND m.may_create_projects))`,
    );
    await db.query(
      "GRANT INSERT(workspace_id,operator_id,member_id) ON workspace_membership_lifecycle_grants TO dashboard_runtime",
    );
    await db.query(
      "DROP POLICY IF EXISTS seed_local_membership_lifecycle_grant ON workspace_membership_lifecycle_grants",
    );
    await db.query(
      `CREATE POLICY seed_local_membership_lifecycle_grant ON workspace_membership_lifecycle_grants FOR INSERT WITH CHECK (
       permitted_workspace(workspace_id) AND operator_id=app_user_id() AND EXISTS (
         SELECT FROM memberships m JOIN identities i ON i.id=m.user_id
         WHERE m.workspace_id=workspace_membership_lifecycle_grants.workspace_id
           AND m.user_id=operator_id AND m.may_create_projects AND i.issuer='local-development'
       ) AND EXISTS (
         SELECT FROM memberships m JOIN identities i ON i.id=m.user_id
         WHERE m.workspace_id=workspace_membership_lifecycle_grants.workspace_id
           AND m.user_id=member_id AND NOT m.may_create_projects
           AND i.issuer='local-development' AND i.name='Collaboratore demo'))`,
    );
    await db.query(
      "GRANT INSERT ON workspace_team_managers TO dashboard_runtime",
    );
    await db.query(
      "GRANT INSERT(workspace_id,user_id) ON workspace_invitation_managers TO dashboard_runtime",
    );
    await db.query(
      "DROP POLICY IF EXISTS seed_local_invitation_manager ON workspace_invitation_managers",
    );
    await db.query(
      `CREATE POLICY seed_local_invitation_manager ON workspace_invitation_managers FOR INSERT WITH CHECK (
       permitted_workspace(workspace_id) AND user_id=app_user_id() AND EXISTS (
         SELECT FROM memberships m JOIN identities i ON i.id=m.user_id
         WHERE m.workspace_id=workspace_invitation_managers.workspace_id
           AND m.user_id=app_user_id() AND m.may_create_projects AND i.issuer='local-development'))`,
    );
    await db.query(
      "GRANT INSERT(workspace_id,user_id) ON workspace_membership_audit_readers TO dashboard_runtime",
    );
    await db.query(
      "DROP POLICY IF EXISTS seed_local_membership_audit_grant ON workspace_membership_audit_readers",
    );
    await db.query(
      `CREATE POLICY seed_local_membership_audit_grant ON workspace_membership_audit_readers FOR INSERT WITH CHECK (
       permitted_workspace(workspace_id) AND user_id=app_user_id() AND EXISTS (
         SELECT FROM memberships m JOIN identities i ON i.id=m.user_id
         WHERE m.workspace_id=workspace_membership_audit_readers.workspace_id
           AND m.user_id=app_user_id() AND m.may_create_projects AND i.issuer='local-development'))`,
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
    await db.query(
      "GRANT INSERT(workspace_id,user_id,max_quota_bytes) ON workspace_storage_quota_delegations TO dashboard_runtime",
    );
    await db.query(
      "DROP POLICY IF EXISTS seed_local_storage_quota_delegation ON workspace_storage_quota_delegations",
    );
    await db.query(
      `CREATE POLICY seed_local_storage_quota_delegation ON workspace_storage_quota_delegations FOR INSERT WITH CHECK (
       permitted_workspace(workspace_id) AND user_id=app_user_id() AND max_quota_bytes=268435456 AND expires_at IS NULL AND EXISTS (
         SELECT FROM memberships m JOIN identities i ON i.id=m.user_id
         WHERE m.workspace_id=workspace_storage_quota_delegations.workspace_id
           AND m.user_id=app_user_id() AND m.may_create_projects AND i.issuer='local-development'))`,
    );
    await db.query(
      "GRANT INSERT(workspace_id,user_id,module) ON workspace_module_delegations TO dashboard_runtime",
    );
    await db.query(
      "DROP POLICY IF EXISTS seed_local_module_delegations ON workspace_module_delegations",
    );
    await db.query(
      `CREATE POLICY seed_local_module_delegations ON workspace_module_delegations FOR INSERT WITH CHECK (
       permitted_workspace(workspace_id) AND user_id=app_user_id() AND expires_at IS NULL AND EXISTS (
         SELECT FROM memberships m JOIN identities i ON i.id=m.user_id JOIN workspaces w ON w.id=m.workspace_id
         WHERE m.workspace_id=workspace_module_delegations.workspace_id AND m.user_id=app_user_id()
           AND m.may_create_projects AND i.issuer='local-development' AND w.name='Studio Atlas'))`,
    );
    await db.query("GRANT INSERT ON workspace_modules TO dashboard_runtime");
    await db.query(
      "GRANT INSERT(workspace_id,user_id) ON workspace_timezone_delegations TO dashboard_runtime",
    );
    await db.query(
      "DROP POLICY IF EXISTS seed_local_timezone_delegations ON workspace_timezone_delegations",
    );
    await db.query(
      `CREATE POLICY seed_local_timezone_delegations ON workspace_timezone_delegations FOR INSERT WITH CHECK (
       permitted_workspace(workspace_id) AND user_id=app_user_id() AND expires_at IS NULL AND EXISTS (
         SELECT FROM memberships m JOIN identities i ON i.id=m.user_id JOIN workspaces w ON w.id=m.workspace_id
         WHERE m.workspace_id=workspace_timezone_delegations.workspace_id AND m.user_id=app_user_id()
           AND m.may_create_projects AND i.issuer='local-development' AND w.name='Studio Atlas'))`,
    );
    await db.query(
      "GRANT INSERT(workspace_id,user_id,expires_at) ON workspace_settings_audit_readers TO dashboard_runtime",
    );
    await db.query(
      "DROP POLICY IF EXISTS seed_local_settings_audit_grants ON workspace_settings_audit_readers",
    );
    await db.query(
      `CREATE POLICY seed_local_settings_audit_grants ON workspace_settings_audit_readers FOR INSERT WITH CHECK (
       permitted_workspace(workspace_id) AND user_id=app_user_id() AND expires_at=now()+interval '30 days' AND EXISTS (
         SELECT FROM memberships m JOIN identities i ON i.id=m.user_id JOIN workspaces w ON w.id=m.workspace_id
         WHERE m.workspace_id=workspace_settings_audit_readers.workspace_id AND m.user_id=app_user_id()
           AND m.may_create_projects AND i.issuer='local-development' AND w.name='Studio Atlas'))`,
    );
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
