import EmbeddedPostgres from "embedded-postgres";
import { access, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";

export async function startLocalDatabase(
  directory,
  port,
  {
    enableMeetingFixtures = false,
    enableMeetingWorker = enableMeetingFixtures,
    enableChat = false,
  } = {},
) {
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
  if (enableMeetingWorker && keys.meetingsWorker === undefined) {
    keys.meetingsWorker = randomBytes(32).toString("hex");
    await writeFile(credentials, JSON.stringify(keys), { mode: 0o600 });
  }
  if (enableChat && keys.chat === undefined) {
    keys.chat = randomBytes(32).toString("hex");
    await writeFile(credentials, JSON.stringify(keys), { mode: 0o600 });
  }
  if (keys.calendarFeeds === undefined) {
    keys.calendarFeeds = randomBytes(32).toString("hex");
    await writeFile(credentials, JSON.stringify(keys), { mode: 0o600 });
  }
  const data = path.resolve(directory, "postgres");
  let startupDetails = [];
  const cluster = new EmbeddedPostgres({
    databaseDir: data,
    port,
    user: "local_owner",
    password: keys.admin,
    authMethod: "scram-sha-256",
    persistent: true,
    autoRehydrateSymlinks: true,
    postgresFlags: ["-h", "127.0.0.1", "-k", path.resolve(directory)],
    onLog(message) {
      const details = message
        .split(/\r?\n/)
        .filter((line) => /\b(?:FATAL|PANIC|HINT):\s/.test(line));
      if (details.length)
        startupDetails = [...startupDetails, ...details].slice(-4);
    },
  });
  const existing = await access(path.join(data, "PG_VERSION")).then(
    () => true,
    () => false,
  );
  try {
    if (!existing) await cluster.initialise();
    await cluster.start();
  } catch (cause) {
    throw new Error(
      [
        "Local PostgreSQL could not start on port " + port + ".",
        ...startupDetails,
      ].join("\n"),
      { cause },
    );
  }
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
          new URL("../migrations/001_dashboard.sql", import.meta.url),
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
    const migrations = new URL("../migrations/", import.meta.url);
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
      if (name === "078_workspace_module_controls.sql")
        await db.query(
          `INSERT INTO workspace_module_delegations(workspace_id,user_id,module)
           SELECT d.workspace_id,d.user_id,feature.name FROM workspace_module_delegations d
           JOIN identities i ON i.id=d.user_id
           CROSS JOIN (VALUES ('finance'),('projects'),('storage'),('tasks')) feature(name)
           WHERE d.module='calendar' AND d.expires_at IS NULL AND i.issuer='local-development'
           ON CONFLICT DO NOTHING`,
        );
      if (name === "181_warehouse.sql")
        await db.query(
          `WITH operators AS (
             SELECT d.workspace_id,d.user_id FROM workspace_module_delegations d
             JOIN identities i ON i.id=d.user_id
             WHERE d.module='calendar' AND d.expires_at IS NULL AND i.issuer='local-development'
           ), enabled AS (
             INSERT INTO workspace_modules(workspace_id,module)
             SELECT DISTINCT workspace_id,'warehouse' FROM operators ON CONFLICT DO NOTHING
           ), managers AS (
             INSERT INTO stock_roles SELECT workspace_id,user_id,'manage',1 FROM operators
             RETURNING workspace_id,user_id,revision,level
           ), events AS (
             INSERT INTO stock_role_events(workspace_id,user_id,revision,actor_id,level)
             SELECT workspace_id,user_id,revision,user_id,level FROM managers
           )
           INSERT INTO workspace_module_delegations(workspace_id,user_id,module)
           SELECT workspace_id,user_id,'warehouse' FROM operators ON CONFLICT DO NOTHING`,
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
    if (enableMeetingFixtures) {
      const { rowCount } = await db.query(
        "INSERT INTO schema_migrations(name) VALUES('provision-local-meetings') ON CONFLICT DO NOTHING RETURNING name",
      );
      if (rowCount)
        await db.query(
          `WITH fixture_operators AS (
             SELECT d.workspace_id,d.user_id FROM workspace_module_delegations d
             JOIN memberships m ON m.workspace_id=d.workspace_id AND m.user_id=d.user_id
             JOIN identities i ON i.id=m.user_id JOIN workspaces w ON w.id=m.workspace_id
             WHERE d.module='calendar' AND d.expires_at IS NULL AND m.active AND m.may_create_projects
               AND i.issuer='local-development' AND i.enabled AND w.active AND w.name='Studio Atlas'
           ), enabled_fixtures AS (
             INSERT INTO workspace_modules(workspace_id,module)
             SELECT DISTINCT f.workspace_id,'meetings' FROM fixture_operators f
             WHERE workspace_module_enabled(f.workspace_id,'calendar') AND NOT EXISTS (
               SELECT FROM workspace_module_changes h WHERE h.workspace_id=f.workspace_id AND h.module='meetings'
             )
             ON CONFLICT DO NOTHING
           )
           INSERT INTO workspace_module_delegations(workspace_id,user_id,module)
           SELECT workspace_id,user_id,'meetings' FROM fixture_operators ON CONFLICT DO NOTHING`,
        );
    }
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
    // Stands for the provider, which local development does not have. The name
    // comes from the invited address.
    await db.query(`
      CREATE OR REPLACE FUNCTION accept_local_invitation(secret_digest text) RETURNS uuid
      LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
        SELECT public.accept_workspace_invitation(secret_digest,'local-development',gen_random_uuid()::text,
          i.recipient_email,initcap(translate(split_part(i.recipient_email,'@',1),'._-+','    ')))
        FROM public.workspace_invitations i WHERE i.token_digest=secret_digest
      $$;
      REVOKE ALL ON FUNCTION accept_local_invitation(text) FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION accept_local_invitation(text) TO dashboard_runtime;
    `);
    if (enableMeetingWorker) {
      if (!/^[a-f0-9]{64}$/.test(keys.meetingsWorker))
        throw new Error("Invalid local worker configuration");
      const { rowCount } = await db.query(
        "SELECT 1 FROM pg_roles WHERE rolname='local_meetings_worker'",
      );
      if (!rowCount)
        await db.query(
          "CREATE ROLE local_meetings_worker LOGIN PASSWORD '" +
            keys.meetingsWorker +
            "'",
        );
      await db.query(`
        INSERT INTO meeting_media_worker_logins VALUES ('local_meetings_worker') ON CONFLICT DO NOTHING;
        GRANT EXECUTE ON FUNCTION reconcile_meeting_media_sessions(),claim_meeting_media_job(),
          finish_meeting_media_job(uuid,uuid,boolean),lock_next_meeting_capture(),
          finish_meeting_capture(uuid,text,text,text,text),defer_meeting_capture(uuid) TO local_meetings_worker
      `);
    }
    if (enableChat) {
      if (!/^[a-f0-9]{64}$/.test(keys.chat))
        throw new Error("Invalid local Chat configuration");
      const { rowCount: roleExists } = await db.query(
        "SELECT 1 FROM pg_roles WHERE rolname='local_chat_service'",
      );
      if (!roleExists)
        await db.query(
          "CREATE ROLE local_chat_service LOGIN PASSWORD '" + keys.chat + "'",
        );
      await db.query(`
        GRANT EXECUTE ON FUNCTION list_chat_threads(uuid,text,uuid),list_chat_members(uuid,text,text),
          create_chat_thread(uuid,text,uuid,text,uuid[]),read_chat_thread(uuid,text,uuid,integer),
          send_chat_message(uuid,text,uuid,uuid,text),mark_chat_read(uuid,text,uuid,integer),
          leave_chat_group(uuid,text,uuid),chat_event_revision(uuid,text),set_chat_reaction(uuid,text,uuid,integer,text,boolean),
          search_chat_mentions(uuid,text,uuid,text),send_chat_message_with_mentions(uuid,text,uuid,uuid,text,uuid[]),
          create_chat_channel(uuid,text,uuid,text,uuid[]),list_chat_with_channels(uuid,text,uuid),
          read_chat_with_channel(uuid,text,uuid,integer),read_chat_channel_roster(uuid,text,uuid),
          change_chat_channel_roster(uuid,text,uuid,uuid,boolean,integer),
          moderate_chat_channel_message(uuid,text,uuid,integer),
          read_chat_with_files(uuid,text,uuid,integer),chat_file_option(uuid,text,uuid,text),
          read_chat_with_contact(uuid,text,uuid,integer),change_chat_contact_block(uuid,text,uuid,boolean,integer),
          read_chat_direct_presence(uuid,text,uuid),change_chat_direct_presence(uuid,text,uuid,uuid,text),prune_chat_direct_presence(),
          send_chat_message_with_files(uuid,text,uuid,uuid,text,uuid[],uuid[]),
          send_chat_message_with_reply(uuid,text,uuid,uuid,text,uuid[],uuid[],text[],uuid[],integer),
          edit_chat_message(uuid,text,uuid,integer,text),withdraw_chat_message(uuid,text,uuid,integer),
          set_chat_pin(uuid,text,uuid,integer,boolean),read_chat_with_details(uuid,text,uuid,integer),
          list_chat_with_mentions(uuid,text,uuid),search_chat_thread(uuid,text,uuid,text),
          list_chat_with_previews(uuid,text,uuid),search_chat_links(uuid,text,uuid,text),read_chat_with_links(uuid,text,uuid,integer),read_chat_with_people(uuid,text,uuid,integer),read_chat_resources(uuid,text,uuid),
          send_chat_message_with_links(uuid,text,uuid,uuid,text,uuid[],uuid[],text[],uuid[]),
          set_chat_message_link(uuid,text,uuid,integer,text,uuid,boolean)
          TO local_chat_service
      `);
      const { rowCount: provision } = await db.query(
        "INSERT INTO schema_migrations(name) VALUES('provision-local-chat') ON CONFLICT DO NOTHING RETURNING name",
      );
      if (provision)
        await db.query(`
          WITH fixture_operators AS (
            SELECT d.workspace_id,d.user_id FROM workspace_module_delegations d
            JOIN memberships m ON m.workspace_id=d.workspace_id AND m.user_id=d.user_id
            JOIN identities i ON i.id=m.user_id JOIN workspaces w ON w.id=m.workspace_id
            WHERE d.module='calendar' AND d.expires_at IS NULL AND m.active AND m.may_create_projects
              AND i.issuer='local-development' AND i.enabled AND w.active AND w.name='Studio Atlas'
          ), enabled_fixtures AS (
            INSERT INTO workspace_modules(workspace_id,module)
            SELECT DISTINCT f.workspace_id,'chat' FROM fixture_operators f
            WHERE NOT EXISTS (SELECT FROM workspace_module_changes h WHERE h.workspace_id=f.workspace_id AND h.module='chat')
            ON CONFLICT DO NOTHING
          )
          INSERT INTO workspace_module_delegations(workspace_id,user_id,module)
          SELECT workspace_id,user_id,'chat' FROM fixture_operators ON CONFLICT DO NOTHING
        `);
    }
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
    meetingsWorkerUrl: enableMeetingWorker
      ? `postgresql://local_meetings_worker:${keys.meetingsWorker}@127.0.0.1:${port}/postgres`
      : undefined,
    chatUrl: enableChat
      ? `postgresql://local_chat_service:${keys.chat}@127.0.0.1:${port}/postgres`
      : undefined,
    calendarFeedKey: keys.calendarFeeds,
    stop: () => cluster.stop(),
  };
}
