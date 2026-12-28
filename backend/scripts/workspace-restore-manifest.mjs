export class RestorePreflightError extends Error {}

const protectedWorkspaceTables = [
  "calendar_invitations",
  "calendar_project_availability_sharing",
  "calendar_resource_bookings",
  "calendar_resource_changes",
  "calendar_resources",
  "calendar_workspace_availability_sharing",
  "call_people",
  "calls",
  "chat_channel_membership_events",
  "chat_channels",
  "chat_contact_blocks",
  "chat_message_files",
  "chat_message_links",
  "chat_messages",
  "chat_message_mentions",
  "chat_participants",
  "chat_pins",
  "chat_reactions",
  "chat_threads",
  "file_transfers",
  "finance_allowed_currencies",
  "finance_approval_tier_revisions",
  "finance_approver_delegations",
  "finance_budget_enforcement_revisions",
  "finance_budget_revisions",
  "finance_category_revisions",
  "finance_claim_reopenings",
  "finance_cost_centers",
  "finance_expense_claims",
  "finance_expense_events",
  "finance_reimbursement_reconciliations",
  "finance_recurring_expenses",
  "finance_recurring_occurrences",
  "finance_report_readers",
  "finance_workflow_policies",
  "meetings",
  "meeting_action_items",
  "meeting_capture_consents",
  "meeting_recordings",
  "meeting_guest_invitations",
  "meeting_messages",
  "meeting_message_reactions",
  "meeting_minutes",
  "meeting_participants",
  "meeting_events",
  "meeting_media_jobs",
  "meeting_room_sessions",
  "memberships",
  "note_collaboration_events",
  "note_comment_mentions",
  "note_folders",
  "note_readers",
  "note_sharing",
  "note_sharing_events",
  "permanent_meeting_rooms",
  "notification_delivery_preferences",
  "notification_delivery_receipts",
  "notification_push_subscriptions",
  "platform_credential_reset_attempts",
  "platform_credential_reset_results",
  "platform_delegation_events",
  "platform_recovery_events",
  "platform_recovery_readers",
  "platform_recovery_reporters",
  "platform_workspace_audit_readers",
  "platform_workspace_operators",
  "project_delegates",
  "project_dashboard_templates",
  "project_dependencies",
  "project_members",
  "project_plan_events",
  "project_plans",
  "project_resource_allocations",
  "storage_external_links",
  "storage_file_purge_events",
  "storage_quota_levels",
  "storage_quota_notices",
  "storage_retention_delegations",
  "storage_retention_events",
  "task_relationships",
  "task_work_logs",
  "task_workflow_revisions",
  "vault_terminal_departures",
  "workspace_admin_role_events",
  "workspace_admin_roles",
  "workspace_custom_roles",
  "workspace_custom_role_grants",
  "workspace_scoped_role_events",
  "workspace_feature_flag_events",
  "workspace_operation_events",
  "workspace_operation_reviewers",
  "workspace_operation_integrity",
  "workspace_custom_domains",
  "workspace_domain_events",
  "project_guest_grants",
  "project_guest_grant_events",
  "workspace_super_admin_grants",
  "workspace_calendar_publisher_delegations",
  "workspace_calendar_publishers",
  "workspace_configuration_templates",
  "workspace_credential_reset_delegations",
  "workspace_draft_templates",
  "workspace_external_storage",
  "workspace_finance_processors",
  "workspace_holding_events",
  "workspace_holding_links",
  "workspace_invitation_mail_delegations",
  "workspace_invitation_managers",
  "workspace_invitation_security_events",
  "workspace_invitations",
  "workspace_lifecycle_events",
  "workspace_member_directory_readers",
  "workspace_branding_revisions",
  "workspace_logo_assets",
  "workspace_logo_events",
  "workspace_member_limit_events",
  "workspace_meeting_guest_access",
  "workspace_meeting_capture_policies",
  "workspace_membership_audit_readers",
  "workspace_membership_lifecycle_grants",
  "workspace_membership_status_events",
  "workspace_module_delegations",
  "workspace_notification_channels",
  "workspace_modules",
  "workspace_offboarding_calendar_archive",
  "workspace_offboarding_delegations",
  "workspace_offboarding_delegation_events",
  "workspace_offboarding_events",
  "workspace_settings_audit_readers",
  "workspace_service_credentials",
  "workspace_storage_managers",
  "workspace_storage_policies",
  "workspace_storage_quota_delegations",
  "workspace_team_departments",
  "workspace_team_managers",
  "workspace_team_members",
  "workspace_timezone_delegations",
  "workspace_timezone_settings",
  "workspaces",
].map((name) => "public." + name);
const claimedDraftsSnapshot = {
  table_name: "public.expense_drafts (claimed rows)",
  scope_column: "workspace_id",
  source: `(SELECT d.* FROM public.expense_drafts d JOIN public.finance_expense_claims c
    ON c.workspace_id=d.workspace_id AND c.draft_id=d.id)`,
};
const claimedLinesSnapshot = {
  table_name: "public.expense_lines (claimed rows)",
  scope_column: "workspace_id",
  source: `(SELECT l.* FROM public.expense_lines l JOIN public.finance_expense_claims c
    ON c.workspace_id=l.workspace_id AND c.draft_id=l.expense_id)`,
};
const claimedReceiptsSnapshot = {
  table_name: "public.note_attachments (claimed Finance receipts)",
  scope_column: "workspace_id",
  source: `(SELECT a.* FROM public.note_attachments a JOIN public.finance_expense_claims c
    ON c.workspace_id=a.workspace_id AND c.draft_id=a.expense_id
    WHERE a.ready AND a.trashed_at IS NULL)`,
};
const calendarSeriesSnapshot = {
  table_name: "public.calendar_events (series membership)",
  scope_column: "workspace_id",
  source: `(SELECT workspace_id,id,series_id,series_ordinal,series_size,series_original_day
    FROM public.calendar_events WHERE series_id IS NOT NULL)`,
};
const calendarProviderSnapshot = {
  table_name: "public.calendar_provider_sources (published snapshots)",
  scope_column: "workspace_id",
  source: `(SELECT workspace_id,user_id,provider,access_epoch,synced_at,events
    FROM public.calendar_provider_sources WHERE synced_at IS NOT NULL)`,
};
// The readings of these calendars change by themselves.
const calendarFeedSnapshot = {
  table_name: "public.calendar_feeds (connections)",
  scope_column: "workspace_id",
  source: `(SELECT workspace_id,user_id,id,provider,name,host,access_epoch,created_at
    FROM public.calendar_feeds)`,
};
const calendarSubscriptionSnapshot = {
  table_name: "public.calendar_subscriptions (addresses)",
  scope_column: "workspace_id",
  source: `(SELECT workspace_id,user_id,token_digest,access_epoch,created_at
    FROM public.calendar_subscriptions)`,
};
const taskPlanningSnapshot = {
  table_name: "public.tasks (planning metadata)",
  scope_column: "workspace_id",
  source: `(SELECT workspace_id,id,series_id,series_ordinal,series_size,milestone,estimated_minutes
    FROM public.tasks WHERE series_id IS NOT NULL OR milestone OR estimated_minutes IS NOT NULL)`,
};
const externalLinkFilesSnapshot = {
  table_name: "public.note_attachments (external link state)",
  scope_column: "workspace_id",
  source: `(SELECT a.workspace_id,a.id,a.folder_id,a.file_revision,a.external_share_generation,a.ready,a.trashed_at,a.purging
    FROM public.note_attachments a WHERE EXISTS (SELECT FROM public.storage_external_links l
      WHERE (l.workspace_id,l.folder_id,l.file_id)=(a.workspace_id,a.folder_id,a.id)))`,
};
const folderClassificationsSnapshot = {
  table_name: "public.storage_folders (classification)",
  scope_column: "workspace_id",
  source: `(SELECT workspace_id,id,classification FROM public.storage_folders
    WHERE classification<>'internal')`,
};
const folderTreeSnapshot = {
  table_name: "public.storage_folders (tree and trash)",
  scope_column: "workspace_id",
  source: `(SELECT workspace_id,id,parent_id,trashed_at,trashed_by FROM public.storage_folders
    WHERE parent_id IS NOT NULL OR trashed_at IS NOT NULL)`,
};
const offboardedResponsibilities = [
  { kind: "project", table: "projects", authority: "lead_id" },
  { kind: "task", table: "tasks", authority: "assignee_id" },
  { kind: "event", table: "calendar_events", authority: "organizer_id" },
  { kind: "folder", table: "storage_folders", authority: "owner_id" },
].map(({ kind, table, authority }) => ({
  table_name: `public.${table} (offboarding responsibilities)`,
  scope_column: "workspace_id",
  source: `(SELECT r.workspace_id,r.id,r.${authority} FROM public.${table} r
    WHERE EXISTS (SELECT FROM public.workspace_offboarding_events e
      WHERE e.workspace_id=r.workspace_id
        AND e.resources @> jsonb_build_array(jsonb_build_object('kind','${kind}','id',r.id::text))))`,
}));
const protectedWorkspaceSnapshots = [
  ...protectedWorkspaceTables,
  claimedDraftsSnapshot.table_name,
  claimedLinesSnapshot.table_name,
  claimedReceiptsSnapshot.table_name,
  calendarSeriesSnapshot.table_name,
  calendarProviderSnapshot.table_name,
  calendarFeedSnapshot.table_name,
  calendarSubscriptionSnapshot.table_name,
  taskPlanningSnapshot.table_name,
  externalLinkFilesSnapshot.table_name,
  folderClassificationsSnapshot.table_name,
  folderTreeSnapshot.table_name,
  ...offboardedResponsibilities.map(({ table_name }) => table_name),
];

async function captureFingerprints(db, tables, workspace, outside) {
  const fingerprint = {};
  for (const {
    table_name: tableName,
    scope_column: scopeColumn,
    source = tableName,
  } of tables) {
    const predicate = scopeColumn
      ? `t.${scopeColumn} ${outside ? "IS DISTINCT FROM" : "="} $1::uuid`
      : "$1::uuid IS NOT NULL";
    const {
      rows: [summary],
    } = await db.query(
      `SELECT count(*)::int AS count,
              encode(sha256(convert_to(coalesce(string_agg(content,E'\\n' ORDER BY content COLLATE "C"),''),'UTF8')),'hex') AS digest
       FROM (
         SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS content
         FROM ${source} t WHERE ${predicate}
       ) scoped`,
      [workspace],
    );
    fingerprint[tableName] = summary;
  }
  return fingerprint;
}

export async function captureWorkspaceManifest(
  db,
  workspace,
  { otherWorkspaces = false, includeObjects = false, cutover = false } = {},
) {
  await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    await db.query("SET LOCAL search_path TO pg_catalog, public");
    await db.query("SET LOCAL TIME ZONE 'UTC'");
    const { rows: tables } = await db.query(
      `
      SELECT format('%I.%I',n.nspname,c.relname) AS table_name,
             CASE WHEN c.relname='workspaces' THEN 'id'
                  WHEN EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid=c.oid
                    AND a.attname='workspace_id' AND a.atttypid='uuid'::regtype AND NOT a.attisdropped)
                  THEN 'workspace_id' END AS scope_column,
             row_security_active(c.oid) AS row_filtered,
             has_table_privilege(c.oid,'SELECT') AS readable,
             (SELECT json_agg(json_build_array(a.attname,format_type(a.atttypid,a.atttypmod),a.attnotnull) ORDER BY a.attnum)
                FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped) AS columns
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind IN ('r','p') AND NOT c.relispartition
        AND c.relname<>'chat_direct_presence'
      ORDER BY c.relname COLLATE "C"`,
    );
    const scopedTables = tables.filter(({ scope_column }) => scope_column);
    const inspectedTables = cutover ? tables : scopedTables;
    if (
      inspectedTables.some(
        ({ row_filtered, readable }) => row_filtered || !readable,
      )
    )
      throw new RestorePreflightError(
        "The recovery inventory role cannot read every required table without row filtering.",
      );
    const {
      rows: [database],
    } = await db.query(
      `
      SELECT current_setting('server_version_num')::int / 10000 AS major,
             json_build_array(inet_server_addr(),inet_server_port(),current_database()) AS endpoint,
             (SELECT json_agg(name ORDER BY name COLLATE "C") FROM public.schema_migrations) AS migrations,
             EXISTS(SELECT FROM public.workspaces WHERE id=$1::uuid) AS workspace_exists`,
      [workspace],
    );
    if (!database.workspace_exists)
      throw new RestorePreflightError(
        "The workspace is missing from a database copy.",
      );
    if (!database.migrations?.length)
      throw new RestorePreflightError(
        "The database copy has no migration ledger.",
      );

    const fingerprint = await captureFingerprints(
      db,
      cutover
        ? [
            ...scopedTables,
            claimedDraftsSnapshot,
            claimedLinesSnapshot,
            claimedReceiptsSnapshot,
            calendarSeriesSnapshot,
            calendarProviderSnapshot,
            calendarFeedSnapshot,
            calendarSubscriptionSnapshot,
            taskPlanningSnapshot,
            externalLinkFilesSnapshot,
            folderClassificationsSnapshot,
            folderTreeSnapshot,
            ...offboardedResponsibilities,
          ]
        : scopedTables,
      workspace,
      otherWorkspaces,
    );
    const outside = cutover
      ? await captureFingerprints(db, tables, workspace, true)
      : undefined;
    const objects = includeObjects
      ? (
          await db.query(
            `SELECT CASE
                WHEN folder_id IS NOT NULL THEN concat_ws('/',workspace_id,'folders',coalesce(stored_under,folder_id),coalesce(object_id,id))
                WHEN task_id IS NOT NULL THEN concat_ws('/',workspace_id,'tasks',task_id,coalesce(object_id,id))
                WHEN expense_id IS NOT NULL THEN concat_ws('/',workspace_id,'finance-receipts',expense_id,id)
                ELSE concat_ws('/',workspace_id,page_id,coalesce(object_id,id))
               END AS key,
               size_bytes AS size,digest,ready,purging,trashed_at IS NOT NULL AS trashed
             FROM public.note_attachments WHERE workspace_id=$1::uuid OR $2::boolean
             ORDER BY id`,
            [workspace, cutover],
          )
        ).rows
      : undefined;
    return {
      major: database.major,
      endpoint: database.endpoint,
      migrations: database.migrations,
      schema: inspectedTables.map(({ table_name, columns }) => [
        table_name,
        columns,
      ]),
      tables: fingerprint,
      outside,
      objects,
    };
  } finally {
    await db.query("ROLLBACK");
  }
}

export async function otherWorkspaceFingerprint(db, workspace) {
  return (
    await captureWorkspaceManifest(db, workspace, { otherWorkspaces: true })
  ).tables;
}

function requireCompatibleCopies(snapshot, current) {
  if (JSON.stringify(snapshot.endpoint) === JSON.stringify(current.endpoint))
    throw new RestorePreflightError("Use two distinct database copies.");
  if (
    snapshot.major !== current.major ||
    JSON.stringify(snapshot.migrations) !==
      JSON.stringify(current.migrations) ||
    JSON.stringify(snapshot.schema) !== JSON.stringify(current.schema)
  )
    throw new RestorePreflightError(
      "Database copies differ in PostgreSQL major, migrations or scoped table layout.",
    );
}

export function compareWorkspaceManifests(snapshot, current, workspace) {
  requireCompatibleCopies(snapshot, current);
  return {
    workspace,
    postgresMajor: snapshot.major,
    tables: Object.entries(snapshot.tables).map(([table, summary]) => ({
      table,
      snapshotRows: summary.count,
      currentRows: current.tables[table].count,
      changed: summary.digest !== current.tables[table].digest,
    })),
  };
}

export function compareCutoverManifests(current, candidate, workspace) {
  requireCompatibleCopies(current, candidate);
  if (protectedWorkspaceSnapshots.some((table) => !current.tables[table]))
    throw new RestorePreflightError(
      "An expected workspace access or policy table is missing.",
    );

  const outsideChanges = Object.keys(current.outside).filter(
    (table) =>
      current.outside[table].digest !== candidate.outside[table].digest,
  );
  const protectedChanges = protectedWorkspaceSnapshots.filter(
    (table) => current.tables[table].digest !== candidate.tables[table].digest,
  );
  const changedWorkspaceTables = Object.keys(current.tables).filter(
    (table) => current.tables[table].digest !== candidate.tables[table].digest,
  );
  return {
    workspace,
    postgresMajor: current.major,
    outsideTablesChecked: Object.keys(current.outside).length,
    protectedTablesChecked: protectedWorkspaceSnapshots.length,
    outsideChanges,
    protectedChanges,
    changedWorkspaceTables,
    valid: outsideChanges.length === 0 && protectedChanges.length === 0,
  };
}
